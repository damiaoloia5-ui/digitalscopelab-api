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
import {
  findUserByPhone,
  loginByPhoneWithCode,
  pickDevCode,
  sendVerificationCode,
  setPassword,
  toPublicIdentity,
  toPublicUser,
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

const sendCodeSchema = z.object({ phone: phoneSchema })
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
authRouter.use(buildAuthRateLimiter())

authRouter.post('/sms/send', validate({ body: sendCodeSchema }), async (req, res, next) => {
  try {
    const { phone } = req.validated?.body as { phone: string }
    const result = await sendVerificationCode({
      channel: 'SMS',
      target: phone,
      purpose: 'LOGIN',
      requestIp: req.ip,
    })

    // 仅开发环境返回验证码，便于本地联调（Mock 渠道）
    const devCode =
      getEnv().nodeEnv === 'development' ? pickDevCode(mockSmsProvider.outbox, phone) : undefined

    logger.info('sms_code_sent', { target: maskPhone(phone), requestId: req.requestId })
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
