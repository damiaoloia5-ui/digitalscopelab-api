import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'

import { maskPhone } from '@digitalscopelab/utils'

import { getEnv } from '../../config/env'
import {
  AuthenticationError,
  AuthorizationError,
  CaptchaRequiredError,
  RateLimitError,
} from '../../lib/errors'
import { logger } from '../../lib/logger'
import { prisma } from '../../lib/prisma'
import { sendFailure, sendSuccess } from '../../lib/response'
import { currentUser, requireAuth } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { CN_PHONE_PATTERN, PASSWORD_PATTERN } from './auth.policy'
import {
  createCaptchaChallenge,
  pickDevCaptchaAnswer,
  verifyCaptchaChallenge,
} from './captcha.service'
import {
  assertUserActive,
  bindIdentity,
  bindWechatTicket,
  findUserByPhone,
  loginByPhoneWithCode,
  loginByUsernamePassword,
  loginByWechatTicket,
  pickDevCode,
  registerByUsername,
  sendVerificationCode,
  setPassword,
  toPublicIdentity,
  toPublicUser,
  unbindIdentity,
  updateDisplayName,
  verifyPasswordForUser,
} from './auth.service'
import { LoginGuard, type LoginGuardResult } from './login-guard'
import { SESSION_COOKIE_NAME } from './auth.policy'
import {
  clearSessionCookie,
  createSession,
  destroyAllSessions,
  destroySession,
  setSessionCookie,
} from './session.service'
import { parseCookies } from '../../lib/cookies'
import { resolveEmailProvider, resolveSmsProvider, resolveWechatFlow } from './providers/registry'

/**
 * /api/v1/auth —— 认证路由（R2 加固版）。
 *
 * - 登录验证码（LOGIN）：游客可请求；
 * - 绑定验证码（BIND）/ 密码验证码（PASSWORD）：必须已登录；
 * - 渠道判别：SMS 端点只收手机号、EMAIL 端点只收邮箱（discriminated union）；
 * - 微信票据一次性消费；capabilities 公开返回各登录方式可用性（前端隐藏禁用入口）。
 */

const loginGuard = new LoginGuard()

/**
 * 登录会话轮换（Phase 6.1）：登录成功重建会话前，销毁请求携带的既有会话
 * （会话固定防护：旧 token 无论有效性一律作废）。幂等，无 Cookie 时为空操作。
 */
async function rotateIncomingSession(req: import('express').Request): Promise<void> {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME]
  if (token !== undefined && token.length > 0) await destroySession(token)
}

const phoneSchema = z.string().regex(CN_PHONE_PATTERN, '手机号格式不正确')
const emailSchema = z.string().email('邮箱格式不正确')
const passwordSchema = z.string().regex(PASSWORD_PATTERN, '密码需 8-128 位且包含字母和数字')
const codeSchema = z.string().regex(/^\d{6}$/, '验证码为 6 位数字')
const ticketSchema = z.object({ ticket: z.string().min(16).max(64) })
const captchaSchema = z.object({
  id: z.string().min(1).max(64),
  answer: z.string().min(1).max(8),
})

/**
 * AUTH-V2 A2：LoginGuard 判定连续失败 ≥3 次后，密码登录必须附带有效图形验证码
 * （挑战一次性消费）。锁定（≥10 次）仍由 guard.check 前置拒绝。
 */
async function enforceCaptcha(
  guard: LoginGuardResult,
  captcha: { id: string; answer: string } | undefined,
): Promise<void> {
  if (!guard.captchaRequired) return
  if (captcha === undefined) {
    throw new CaptchaRequiredError()
  }
  const valid = await verifyCaptchaChallenge(captcha.id, captcha.answer)
  if (!valid) {
    throw new AuthenticationError('图形验证码错误或已过期', {
      details: { captchaRequired: true },
    })
  }
}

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

/* ---------------- 公开端点（豁免认证限流） ---------------- */

/** 图形验证码挑战（AUTH-V2 A2）：3 次登录失败后前端拉取；服务端按 IP 小时限额 */
authRouter.post('/captcha', async (req, res, next) => {
  try {
    const challenge = await createCaptchaChallenge(req.ip)
    logger.info('captcha_issued', { requestId: req.requestId })
    const devAnswer = pickDevCaptchaAnswer(challenge.id)
    sendSuccess(res, { ...challenge, ...(devAnswer !== undefined ? { devAnswer } : {}) })
  } catch (error) {
    next(error)
  }
})

/** 各登录方式可用性（前端 capability detection） */
authRouter.get('/capabilities', (_req, res, next) => {
  try {
    const sms = resolveSmsProvider().status
    const wechat = resolveWechatFlow().status
    const email = resolveEmailProvider().status
    sendSuccess(res, {
      sms: { enabled: sms.enabled, mock: sms.mock, selection: sms.selection, state: sms.state },
      wechat: {
        enabled: wechat.enabled,
        mock: wechat.mock,
        selection: wechat.selection,
        state: wechat.state,
      },
      email: {
        enabled: email.enabled,
        mock: email.mock,
        selection: email.selection,
        state: email.state,
      },
    })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/wechat/qrcode', (_req, res, next) => {
  try {
    const { flow, status } = resolveWechatFlow()
    if (!status.enabled || flow === null) throw new AuthenticationError('微信登录暂未开放')
    const record = flow.createTicket('login')
    sendSuccess(res, {
      ticket: record.ticket,
      qrPayload: record.qrPayload,
      expiresInSeconds: 300,
      mock: status.mock,
    })
  } catch (error) {
    next(error)
  }
})

authRouter.post('/wechat/poll', validate({ body: ticketSchema }), async (req, res, next) => {
  try {
    const { ticket } = req.validated?.body as { ticket: string }
    const { flow, status } = resolveWechatFlow()
    if (!status.enabled || flow === null) throw new AuthenticationError('微信登录暂未开放')

    const record = flow.lookupTicket(ticket)
    if (record === null || record.mode !== 'login') {
      throw new AuthenticationError('二维码已失效或已被使用，请刷新后重试')
    }
    if (record.openid === undefined) {
      sendSuccess(res, { status: 'pending' })
      return
    }
    const user = await loginByWechatTicket(ticket)
    await rotateIncomingSession(req)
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

// Mock 模拟确认：仅非生产环境且 Provider 为 Mock 时挂载
if (resolveWechatFlow().status.mock && getEnv().nodeEnv !== 'production') {
  authRouter.post('/wechat/mock/confirm', validate({ body: ticketSchema }), (req, res, next) => {
    try {
      const { ticket } = req.validated?.body as { ticket: string }
      const confirmed = resolveWechatFlow().flow?.confirmTicket(ticket) ?? false
      sendSuccess(res, { confirmed })
    } catch (error) {
      next(error)
    }
  })
}

authRouter.use(buildAuthRateLimiter())

/* ---------------- 登录验证码（LOGIN，游客可请求） ---------------- */

authRouter.post(
  '/sms/send',
  validate({ body: z.object({ phone: phoneSchema }) }),
  async (req, res, next) => {
    try {
      const { phone } = req.validated?.body as { phone: string }
      const result = await sendVerificationCode({
        channel: 'SMS',
        target: phone,
        purpose: 'LOGIN',
        requestIp: req.ip,
      })

      const devCode = pickDevCode(phone)
      logger.info('sms_code_sent', { target: maskPhone(phone), requestId: req.requestId })
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
    } catch (error) {
      next(error)
    }
  },
)

authRouter.post(
  '/sms/login',
  validate({ body: z.object({ phone: phoneSchema, code: codeSchema }) }),
  async (req, res, next) => {
    try {
      const { phone, code } = req.validated?.body as { phone: string; code: string }
      const user = await loginByPhoneWithCode(phone, code)
      await rotateIncomingSession(req)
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
  },
)

authRouter.post(
  '/password/login',
  validate({
    body: z.object({
      phone: phoneSchema,
      password: z.string().min(1).max(128),
      captcha: captchaSchema.optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const { phone, password, captcha } = req.validated?.body as {
        phone: string
        password: string
        captcha?: { id: string; answer: string }
      }

      const guard = await loginGuard.check(phone, req.ip ?? null)
      if (!guard.allowed) {
        res.set('Retry-After', String(guard.retryAfterSeconds))
        throw new RateLimitError('失败次数过多，请稍后重试')
      }
      await enforceCaptcha(guard, captcha)

      const user = await findUserByPhone(phone)
      const valid = user !== null && (await verifyPasswordForUser(user, phone, password))
      if (!valid || user === null) {
        await loginGuard.recordFailure(phone, req.ip ?? null)
        const after = await loginGuard.check(phone, req.ip ?? null)
        throw new AuthenticationError('手机号或密码错误', {
          details: { captchaRequired: after.captchaRequired },
        })
      }

      assertUserActive(user)
      await loginGuard.reset(phone, req.ip ?? null)
      await rotateIncomingSession(req)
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

/* ---------------- AUTH-V2 〇-0：用户名+密码（本轮唯一前台注册/登录入口） ---------------- */

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(24)
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{2,23}$/, '用户名需 3-24 位字母/数字/下划线，且以字母开头')

authRouter.post(
  '/username/register',
  validate({
    body: z.object({
      username: usernameSchema,
      password: z.string().regex(PASSWORD_PATTERN, '密码需 8-128 位且包含字母和数字'),
      displayName: z.string().trim().max(40).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as {
        username: string
        password: string
        displayName?: string
      }
      const user = await registerByUsername(input)
      await rotateIncomingSession(req)
      const token = await createSession(user.id)
      setSessionCookie(res, token)
      logger.info('user_registered', {
        userId: user.id,
        method: 'username',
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

authRouter.post(
  '/username/login',
  validate({
    body: z.object({
      username: usernameSchema,
      password: z.string().min(1).max(128),
      /** 登录场景：'admin' = 管理后台登录，要求 ADMIN 角色（普通用户仅可登前台） */
      scope: z.enum(['admin']).optional(),
      captcha: captchaSchema.optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const { username, password, scope, captcha } = req.validated?.body as {
        username: string
        password: string
        scope?: 'admin'
        captcha?: { id: string; answer: string }
      }

      const guardKey = `username:${username}`
      const guard = await loginGuard.check(guardKey, req.ip ?? null)
      if (!guard.allowed) {
        res.set('Retry-After', String(guard.retryAfterSeconds))
        throw new RateLimitError('失败次数过多，请稍后重试')
      }
      await enforceCaptcha(guard, captcha)

      try {
        const user = await loginByUsernamePassword(username, password)
        // 权限边界（用户裁定）：后台登录仅限管理员；密码已验证正确，
        // 用 AuthorizationError（403）拒绝——不计入登录失败次数
        if (scope === 'admin' && user.role !== 'ADMIN') {
          await loginGuard.reset(guardKey, req.ip ?? null)
          throw new AuthorizationError('该账号不是管理员，无权登录后台')
        }
        await loginGuard.reset(guardKey, req.ip ?? null)
        await rotateIncomingSession(req)
        const token = await createSession(user.id)
        setSessionCookie(res, token)
        logger.info('user_logged_in', {
          userId: user.id,
          method: 'username',
          requestId: req.requestId,
        })
        sendSuccess(res, {
          user: toPublicUser(user),
          identities: user.identities.map(toPublicIdentity),
        })
      } catch (error) {
        if (error instanceof AuthenticationError) {
          await loginGuard.recordFailure(guardKey, req.ip ?? null)
          if (error.details === undefined) {
            const after = await loginGuard.check(guardKey, req.ip ?? null)
            throw new AuthenticationError(error.message, {
              details: { captchaRequired: after.captchaRequired },
            })
          }
        }
        throw error
      }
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

/** 登出全部设备（Phase 6.1：吊销该用户所有会话；当前设备 Cookie 一并清除） */
authRouter.post('/logout-all', requireAuth(), async (req, res, next) => {
  try {
    const userId = currentUser(req).id
    const revoked = await destroyAllSessions(userId)
    clearSessionCookie(res)
    logger.info('user_logged_out_all_devices', { userId, revoked, requestId: req.requestId })
    sendSuccess(res, { loggedOut: true, revokedSessions: revoked })
  } catch (error) {
    next(error)
  }
})

/* ---------------- 以下端点全部需要登录 ---------------- */

authRouter.put(
  '/password',
  requireAuth(),
  validate({
    body: z
      .object({
        newPassword: passwordSchema,
        currentPassword: z.string().min(1).max(128).optional(),
        smsCode: codeSchema.optional(),
        emailCode: codeSchema.optional(),
      })
      .refine(
        (value) =>
          value.currentPassword !== undefined ||
          value.smsCode !== undefined ||
          value.emailCode !== undefined,
        { message: '需提供当前密码或验证码' },
      ),
  }),
  async (req, res, next) => {
    try {
      const body = req.validated?.body as {
        newPassword: string
        currentPassword?: string
        smsCode?: string
        emailCode?: string
      }
      await setPassword({ userId: currentUser(req).id, ...body })
      logger.info('user_password_set', { userId: currentUser(req).id, requestId: req.requestId })
      sendSuccess(res, { updated: true }, { message: '密码已更新' })
    } catch (error) {
      next(error)
    }
  },
)

/** 密码首设验证码（PASSWORD 用途，需登录） */
authRouter.post(
  '/password/send-code',
  requireAuth(),
  validate({ body: z.object({ phone: phoneSchema }) }),
  async (req, res, next) => {
    try {
      const { phone } = req.validated?.body as { phone: string }
      const result = await sendVerificationCode({
        channel: 'SMS',
        target: phone,
        purpose: 'PASSWORD',
        requestIp: req.ip,
      })
      logger.info('sms_code_sent', {
        target: maskPhone(phone),
        purpose: 'PASSWORD',
        requestId: req.requestId,
      })
      const devCode = pickDevCode(phone)
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
    } catch (error) {
      next(error)
    }
  },
)

/** 绑定手机号验证码（BIND 用途，需登录） */
authRouter.post(
  '/sms/bind-send',
  requireAuth(),
  validate({ body: z.object({ phone: phoneSchema }) }),
  async (req, res, next) => {
    try {
      const { phone } = req.validated?.body as { phone: string }
      const result = await sendVerificationCode({
        channel: 'SMS',
        target: phone,
        purpose: 'BIND',
        requestIp: req.ip,
      })
      logger.info('sms_code_sent', {
        target: maskPhone(phone),
        purpose: 'BIND',
        requestId: req.requestId,
      })
      const devCode = pickDevCode(phone)
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
    } catch (error) {
      next(error)
    }
  },
)

/** 绑定邮箱验证码（BIND 用途，需登录） */
authRouter.post(
  '/email/send',
  requireAuth(),
  validate({ body: z.object({ email: emailSchema }) }),
  async (req, res, next) => {
    try {
      const { email } = req.validated?.body as { email: string }
      const result = await sendVerificationCode({
        channel: 'EMAIL',
        target: email,
        purpose: 'BIND',
        requestIp: req.ip,
      })
      logger.info('email_code_sent', { requestId: req.requestId })
      const devCode = pickDevCode(email)
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
    } catch (error) {
      next(error)
    }
  },
)

authRouter.post(
  '/identities/bind',
  requireAuth(),
  validate({
    body: z.discriminatedUnion('provider', [
      z.object({ provider: z.literal('PHONE'), identifier: phoneSchema, code: codeSchema }),
      z.object({ provider: z.literal('EMAIL'), identifier: emailSchema, code: codeSchema }),
    ]),
  }),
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
  validate({
    body: z.object({
      displayName: z.string().trim().min(1, '昵称不能为空').max(24, '昵称最长 24 个字符'),
    }),
  }),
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

/* ---------------- 微信绑定（需登录） ---------------- */

authRouter.post('/wechat/bind/qrcode', requireAuth(), (req, res, next) => {
  try {
    const { flow, status } = resolveWechatFlow()
    if (!status.enabled || flow === null) throw new AuthenticationError('微信登录暂未开放')
    const record = flow.createTicket('bind', currentUser(req).id)
    sendSuccess(res, {
      ticket: record.ticket,
      qrPayload: record.qrPayload,
      expiresInSeconds: 300,
      mock: status.mock,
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
      const { flow, status } = resolveWechatFlow()
      if (!status.enabled || flow === null) throw new AuthenticationError('微信登录暂未开放')

      const record = flow.lookupTicket(ticket)
      if (record === null || record.mode !== 'bind') {
        throw new AuthenticationError('二维码已失效或已被使用，请刷新后重试')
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
