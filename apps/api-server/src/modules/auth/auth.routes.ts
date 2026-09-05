import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'

import { maskPhone } from '@digitalscopelab/utils'

import { getEnv } from '../../config/env'
import { AuthenticationError, RateLimitError } from '../../lib/errors'
import { logger } from '../../lib/logger'
import { prisma } from '../../lib/prisma'
import { sendFailure, sendSuccess } from '../../lib/response'
import { validate } from '../../middleware/validate'
import { currentUser, requireAuth } from '../../middleware/auth'
import { CN_PHONE_PATTERN, PASSWORD_PATTERN } from './auth.policy'
import { mockSmsProvider } from './auth.providers'
import { isWechatProviderMock, wechatTicketFlow } from './wechat.provider'
import {
  bindIdentity,
  bindWechatTicket,
  findUserByPhone,
  loginByPhoneWithCode,
  loginByWechatTicket,
  pickDevCode,
  sendVerificationCode,
  setPassword,
  toPublicIdentity,
  toPublicUser,
  unbindIdentity,
  updateDisplayName,
  verifyPasswordForUser,
  assertUserActive,
} from './auth.service'
import { LoginGuard } from './login-guard'
import {
  clearSessionCookie,
  createSession,
  destroySession,
  setSessionCookie,
} from './session.service'

/**
 * /api/v1/auth —— 认证路由（P1：短信验证码 / 手机密码；P2 增加微信与绑定）。
 */

const loginGuard = new LoginGuard()

const phoneSchema = z.string().regex(CN_PHONE_PATTERN, '手机号格式不正确')
const passwordSchema = z.string().regex(PASSWORD_PATTERN, '密码需 8-128 位且包含字母和数字')

const sendCodeSchema = z.object({
  phone: phoneSchema,
  purpose: z.enum(['LOGIN', 'BIND']).default('LOGIN'),
})
const smsLoginSchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/, '验证码为 6 位数字'),
})
const passwordLoginSchema = z.object({ phone: phoneSchema, password: z.string().min(1).max(128) })
const setPasswordSchema = z
  .object({
    newPassword: passwordSchema,
    currentPassword: z.string().min(1).max(128).optional(),
    smsCode: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
  })
  .refine((value) => value.currentPassword !== undefined || value.smsCode !== undefined, {
    message: '需提供当前密码或短信验证码',
  })

function buildAuthRateLimiter() {
  const env = getEnv()
  return rateLimit({
    windowMs: env.authRateLimitWindowMs,
    limit: env.authRateLimitMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.set('Retry-After', String(Math.ceil(env.authRateLimitWindowMs / 1000)))
      sendFailure(res, 'RATE_LIMITED', '认证相关请求过于频繁，请稍后重试', { status: 429 })
    },
  })
}

export const authRouter = Router()

const emailSchema = z.string().email('邮箱格式不正确')
const WECHAT_TICKET_TTL_SECONDS = 300

const emailSendSchema = z.object({ email: emailSchema })
const bindSchema = z.object({
  provider: z.enum(['PHONE', 'EMAIL']),
  identifier: z.union([phoneSchema, emailSchema]),
  code: z.string().regex(/^\d{6}$/, '验证码为 6 位数字'),
})
const profileSchema = z.object({
  displayName: z.string().trim().min(1, '昵称不能为空').max(24, '昵称最长 24 个字符'),
})
const ticketSchema = z.object({ ticket: z.string().min(16).max(64) })

// 微信扫码的取票与轮询端点豁免认证限流：票据为 32 字节随机值、轮询只读，
// 施加 20 次/分钟的严格限流会与正常轮询节奏冲突（仍受全局限流保护）。
authRouter.post('/wechat/qrcode', async (_req, res, next) => {
  try {
    const record = wechatTicketFlow.createTicket('login')
    sendSuccess(res, {
      ticket: record.ticket,
      qrPayload: record.qrPayload,
      expiresInSeconds: WECHAT_TICKET_TTL_SECONDS,
      mock: isWechatProviderMock,
    })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/wechat/bind/qrcode', requireAuth(), async (req, res, next) => {
  try {
    const record = wechatTicketFlow.createTicket('bind', currentUser(req).id)
    sendSuccess(res, {
      ticket: record.ticket,
      qrPayload: record.qrPayload,
      expiresInSeconds: WECHAT_TICKET_TTL_SECONDS,
      mock: isWechatProviderMock,
    })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/wechat/poll', validate({ body: ticketSchema }), async (req, res, next) => {
  try {
    const { ticket } = req.validated?.body as { ticket: string }
    const record = wechatTicketFlow.lookupTicket(ticket)
    if (record === null || record.mode !== 'login') {
      throw new AuthenticationError('二维码已失效，请刷新后重试')
    }
    if (record.openid === undefined) {
      sendSuccess(res, { status: 'pending' })
      return
    }
    const user = await loginByWechatTicket(ticket)
    const token = await createSession(user.id)
    setSessionCookie(res, token)
    logger.info('user_logged_in', { userId: user.id, method: 'wechat', requestId: req.requestId })
    sendSuccess(res, {
      status: 'confirmed',
      user: toPublicUser(user),
      identities: user.identities.map(toPublicIdentity),
    })
  } catch (error) {
    next(error)
  }
})

authRouter.post(
  '/wechat/bind/poll',
  requireAuth(),
  validate({ body: ticketSchema }),
  async (req, res, next) => {
    try {
      const { ticket } = req.validated?.body as { ticket: string }
      const record = wechatTicketFlow.lookupTicket(ticket)
      if (record === null || record.mode !== 'bind') {
        throw new AuthenticationError('二维码已失效，请刷新后重试')
      }
      if (record.openid === undefined) {
        sendSuccess(res, { status: 'pending' })
        return
      }
      const user = await bindWechatTicket(ticket, currentUser(req).id)
      logger.info('identity_bound', {
        userId: user.id,
        provider: 'WECHAT',
        requestId: req.requestId,
      })
      sendSuccess(res, { status: 'bound', identities: user.identities.map(toPublicIdentity) })
    } catch (error) {
      next(error)
    }
  },
)

// Mock 模拟确认：仅在非生产环境且 Provider 为 Mock 时挂载，禁止伪装真实微信
if (isWechatProviderMock && getEnv().nodeEnv !== 'production') {
  authRouter.post('/wechat/mock/confirm', validate({ body: ticketSchema }), (req, res, next) => {
    try {
      const { ticket } = req.validated?.body as { ticket: string }
      const confirmed = wechatTicketFlow.confirmTicket(ticket)
      sendSuccess(res, { confirmed })
    } catch (error) {
      next(error)
    }
  })
}

authRouter.use(buildAuthRateLimiter())

authRouter.post('/sms/send', validate({ body: sendCodeSchema }), async (req, res, next) => {
  try {
    const body = req.validated?.body as { phone: string; purpose: 'LOGIN' | 'BIND' }
    const result = await sendVerificationCode({
      channel: 'SMS',
      target: body.phone,
      purpose: body.purpose,
      requestIp: req.ip,
    })

    // 仅开发环境返回验证码，便于本地联调（Mock 渠道）
    const devCode =
      getEnv().nodeEnv === 'development'
        ? pickDevCode(mockSmsProvider.outbox, body.phone)
        : undefined

    logger.info('sms_code_sent', { target: maskPhone(body.phone), requestId: req.requestId })
    sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/sms/login', validate({ body: smsLoginSchema }), async (req, res, next) => {
  try {
    const { phone, code } = req.validated?.body as { phone: string; code: string }
    const user = await loginByPhoneWithCode(phone, code)
    const token = await createSession(user.id)
    setSessionCookie(res, token)
    logger.info('user_logged_in', { userId: user.id, method: 'sms', requestId: req.requestId })
    sendSuccess(res, {
      user: toPublicUser(user),
      identities: user.identities.map(toPublicIdentity),
    })
  } catch (error) {
    next(error)
  }
})

authRouter.post(
  '/password/login',
  validate({ body: passwordLoginSchema }),
  async (req, res, next) => {
    try {
      const { phone, password } = req.validated?.body as { phone: string; password: string }

      const guard = loginGuard.check(phone)
      if (!guard.allowed) {
        res.set('Retry-After', String(guard.retryAfterSeconds))
        throw new RateLimitError('失败次数过多，请稍后重试')
      }

      const user = await findUserByPhone(phone)
      const valid = user !== null && (await verifyPasswordForUser(user, phone, password))
      if (!valid || user === null) {
        loginGuard.recordFailure(phone)
        throw new AuthenticationError('手机号或密码错误')
      }

      assertUserActive(user)
      loginGuard.reset(phone)
      const token = await createSession(user.id)
      setSessionCookie(res, token)
      logger.info('user_logged_in', {
        userId: user.id,
        method: 'password',
        requestId: req.requestId,
      })
      sendSuccess(res, {
        user: toPublicUser(user),
        identities: user.identities.map(toPublicIdentity),
      })
    } catch (error) {
      next(error)
    }
  },
)

authRouter.get('/me', requireAuth(), async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: currentUser(req).id },
      include: { identities: true },
    })
    if (user === null) throw new AuthenticationError()
    sendSuccess(res, {
      user: toPublicUser(user),
      identities: user.identities.map(toPublicIdentity),
    })
  } catch (error) {
    next(error)
  }
})

authRouter.put(
  '/password',
  requireAuth(),
  validate({ body: setPasswordSchema }),
  async (req, res, next) => {
    try {
      const body = req.validated?.body as {
        newPassword: string
        currentPassword?: string
        smsCode?: string
      }
      await setPassword({ userId: currentUser(req).id, ...body })
      logger.info('user_password_set', { userId: currentUser(req).id, requestId: req.requestId })
      sendSuccess(res, { updated: true }, { message: '密码已更新' })
    } catch (error) {
      next(error)
    }
  },
)

authRouter.post('/logout', requireAuth(), async (req, res, next) => {
  try {
    if (req.sessionToken !== undefined) await destroySession(req.sessionToken)
    clearSessionCookie(res)
    logger.info('user_logged_out', { userId: currentUser(req).id, requestId: req.requestId })
    sendSuccess(res, { loggedOut: true })
  } catch (error) {
    next(error)
  }
})

/* ---------------- P2：邮箱 / 身份绑定 / 资料 ---------------- */

authRouter.post('/email/send', validate({ body: emailSendSchema }), async (req, res, next) => {
  try {
    const { email } = req.validated?.body as { email: string }
    const result = await sendVerificationCode({
      channel: 'EMAIL',
      target: email,
      purpose: 'BIND',
      requestIp: req.ip,
    })
    logger.info('email_code_sent', { target: email, requestId: req.requestId })
    sendSuccess(res, result)
  } catch (error) {
    next(error)
  }
})

authRouter.post(
  '/identities/bind',
  requireAuth(),
  validate({ body: bindSchema }),
  async (req, res, next) => {
    try {
      const body = req.validated?.body as {
        provider: 'PHONE' | 'EMAIL'
        identifier: string
        code: string
      }
      const user = await bindIdentity({ userId: currentUser(req).id, ...body })
      logger.info('identity_bound', {
        userId: user.id,
        provider: body.provider,
        requestId: req.requestId,
      })
      sendSuccess(res, { identities: user.identities.map(toPublicIdentity) })
    } catch (error) {
      next(error)
    }
  },
)

authRouter.delete('/identities/:id', requireAuth(), async (req, res, next) => {
  try {
    await unbindIdentity(currentUser(req).id, String(req.params.id))
    logger.info('identity_unbound', { userId: currentUser(req).id, requestId: req.requestId })
    sendSuccess(res, { unbound: true })
  } catch (error) {
    next(error)
  }
})

authRouter.patch(
  '/profile',
  requireAuth(),
  validate({ body: profileSchema }),
  async (req, res, next) => {
    try {
      const { displayName } = req.validated?.body as { displayName: string }
      await updateDisplayName(currentUser(req).id, displayName)
      sendSuccess(res, { updated: true })
    } catch (error) {
      next(error)
    }
  },
)
