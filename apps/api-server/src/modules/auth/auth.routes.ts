import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'

import { maskPhone } from '@digitalscopelab/utils'

import { getEnv } from '../../config/env'
import {
  AuthenticationError,
  AuthorizationError,
  CaptchaRequiredError,
  ConflictError,
  RateLimitError,
  ValidationError,
} from '../../lib/errors'
import { logger } from '../../lib/logger'
import { prisma } from '../../lib/prisma'
import { sendFailure, sendSuccess } from '../../lib/response'
import { currentUser, optionalAuth, requireAuth } from '../../middleware/auth'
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
  loginByEmailWithCode,
  loginByPhoneWithCode,
  loginByUsernamePassword,
  loginByWechatTicket,
  maskIdentifier,
  pickDevCode,
  registerByUsername,
  resetUsernamePassword,
  sendVerificationCode,
  setPassword,
  toPublicIdentity,
  toPublicUser,
  unbindIdentity,
  updateDisplayName,
  verifyCode,
  verifyPasswordForUser,
} from './auth.service'
import { LoginGuard, type LoginGuardResult } from './login-guard'
import { DEVICE_COOKIE_NAME, findTrustedDeviceId, trustDevice } from './device.service'
import { SESSION_COOKIE_NAME } from './auth.policy'
import {
  clearSessionCookie,
  createSession,
  destroyAllSessions,
  destroySession,
  setSessionCookie,
} from './session.service'
import { parseCookies } from '../../lib/cookies'
import {
  resolveEmailProvider,
  resolveGithubOAuth,
  resolveSmsProvider,
  resolveWechatFlow,
} from './providers/registry'
import {
  GITHUB_STATE_COOKIE,
  consumeGithubState,
  exchangeGithubCode,
  fetchGithubProfile,
  issueGithubState,
} from './github.service'
import { loginByGithubProfile, bindGithubIdentity } from './auth.service'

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
      github: { enabled: resolveGithubOAuth() !== null },
    })
  } catch (error) {
    next(error)
  }
})

/* ---------------- AUTH-V2 B2：GitHub OAuth ---------------- */

function githubRedirectUri(): string {
  return (
    process.env.GITHUB_REDIRECT_URI ?? 'https://api.digitalscopelab.com/api/v1/auth/github/callback'
  )
}

function githubPostLoginUrl(failed: boolean): string {
  const base = process.env.GITHUB_POST_LOGIN_URL ?? 'https://diagram.digitalscopelab.com/editor/'
  if (!failed) return base
  return `${base}${base.includes('?') ? '&' : '?'}login=github_error`
}

/** 发起 OAuth：默认登录/注册；?bind=1 且已登录 → 绑定模式（state 携带用户） */
authRouter.get('/github/start', optionalAuth(), (req, res, next) => {
  try {
    const config = resolveGithubOAuth()
    if (config === null) throw new AuthenticationError('GitHub 登录暂未开放')
    const bind = req.query.bind === '1'
    if (bind && req.user === undefined) throw new AuthenticationError()

    const { state, maxAgeSeconds } = issueGithubState(
      bind ? 'bind' : 'login',
      bind ? req.user?.id : undefined,
    )
    res.cookie(GITHUB_STATE_COOKIE, state, {
      httpOnly: true,
      secure: getEnv().isProductionLike,
      sameSite: 'lax',
      path: '/api/v1/auth/github/callback',
      maxAge: maxAgeSeconds * 1000,
    })
    const authorizeUrl =
      `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(config.clientId)}` +
      `&redirect_uri=${encodeURIComponent(githubRedirectUri())}` +
      `&scope=${encodeURIComponent('read:user user:email')}` +
      `&state=${encodeURIComponent(state)}`
    logger.info('github_oauth_started', {
      mode: bind ? 'bind' : 'login',
      requestId: req.requestId,
    })
    res.redirect(302, authorizeUrl)
  } catch (error) {
    next(error)
  }
})

/** OAuth 回调：state 票据一次性校验 → 换 token → 取资料 → 登录/注册或绑定 → 302 回编辑器 */
authRouter.get('/github/callback', async (req, res, next) => {
  const failRedirect = (): void => {
    res.clearCookie(GITHUB_STATE_COOKIE, { path: '/api/v1/auth/github/callback' })
    res.redirect(302, githubPostLoginUrl(true))
  }
  try {
    const config = resolveGithubOAuth()
    if (config === null) throw new AuthenticationError('GitHub 登录暂未开放')

    const code = typeof req.query.code === 'string' ? req.query.code : undefined
    const queryState = typeof req.query.state === 'string' ? req.query.state : undefined
    if (code === undefined) {
      failRedirect()
      return
    }
    // state 必须同时存在于 URL 与 HttpOnly Cookie（CSRF 双持）且未被消费；
    // 先比对再消费——被拒绝的请求不得烧掉合法票据
    const cookieState = parseCookies(req.headers.cookie)[GITHUB_STATE_COOKIE]
    if (cookieState === undefined || cookieState !== queryState) {
      failRedirect()
      return
    }
    const payload = consumeGithubState(queryState)
    if (payload === null) {
      failRedirect()
      return
    }
    res.clearCookie(GITHUB_STATE_COOKIE, { path: '/api/v1/auth/github/callback' })

    const token = await exchangeGithubCode({
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: githubRedirectUri(),
    })
    const profile = await fetchGithubProfile(token)

    if (payload.m === 'bind' && payload.u !== undefined) {
      // 绑定目标用户在 start 时经登录会话写入签名票据，回调时无须再次持会话
      await bindGithubIdentity(payload.u, {
        githubId: profile.id,
        login: profile.login,
        email: null,
      })
      logger.info('identity_bound', {
        userId: payload.u,
        provider: 'GITHUB',
        requestId: req.requestId,
      })
      res.redirect(302, githubPostLoginUrl(false))
      return
    }

    const user = await loginByGithubProfile({
      githubId: profile.id,
      login: profile.login,
      email: profile.email,
    })
    await rotateIncomingSession(req)
    const sessionToken = await createSession(user.id)
    setSessionCookie(res, sessionToken)
    logger.info('user_logged_in', {
      userId: user.id,
      method: 'github',
      requestId: req.requestId,
    })
    res.redirect(302, githubPostLoginUrl(false))
  } catch (error) {
    if (error instanceof AuthenticationError || error instanceof ConflictError) {
      failRedirect()
      return
    }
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

        // AUTH-V2 A5/C1：后台登录陌生设备二次验证（邮箱降级）。
        // 密码已验证——失败计数清零后判定设备；未绑邮箱的管理员诚实降级放行
        //（避免把唯一管理员锁死），并留审计日志。
        if (scope === 'admin') {
          const deviceToken = parseCookies(req.headers.cookie)[DEVICE_COOKIE_NAME]
          const trustedDeviceId = await findTrustedDeviceId(user.id, deviceToken)
          if (trustedDeviceId === null) {
            const emailIdentity = user.identities.find((item) => item.provider === 'EMAIL')
            if (emailIdentity !== undefined) {
              await sendVerificationCode({
                channel: 'EMAIL',
                target: emailIdentity.identifier,
                purpose: 'DEVICE',
                requestIp: req.ip,
              })
              logger.warn('admin_device_challenge_issued', {
                userId: user.id,
                requestId: req.requestId,
              })
              sendFailure(res, 'AUTHENTICATION_ERROR', '新设备登录需要邮箱验证码二次验证', {
                status: 401,
                details: {
                  deviceChallenge: true,
                  maskedEmail: maskIdentifier('EMAIL', emailIdentity.identifier),
                },
              })
              return
            }
            logger.warn('admin_device_challenge_skipped_no_email', {
              userId: user.id,
              requestId: req.requestId,
            })
          }
        }

        await rotateIncomingSession(req)
        const token = await createSession(user.id)
        setSessionCookie(res, token)
        if (scope === 'admin') {
          // 受信设备在「验证通过」时登记：无邮箱降级路径直接信任当前设备
          const deviceToken = parseCookies(req.headers.cookie)[DEVICE_COOKIE_NAME]
          if ((await findTrustedDeviceId(user.id, deviceToken)) === null) {
            await trustDevice(res, user.id, req.headers['user-agent'])
          }
        }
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

/* ---------------- AUTH-V2 B1：邮箱验证码登录（国际轨，游客可请求） ---------------- */

authRouter.post(
  '/email/login-send',
  validate({ body: z.object({ email: emailSchema }) }),
  async (req, res, next) => {
    try {
      const { email } = req.validated?.body as { email: string }
      const result = await sendVerificationCode({
        channel: 'EMAIL',
        target: email,
        purpose: 'LOGIN',
        requestIp: req.ip,
      })
      logger.info('email_code_sent', { purpose: 'LOGIN', requestId: req.requestId })
      const devCode = pickDevCode(email)
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
    } catch (error) {
      next(error)
    }
  },
)

authRouter.post(
  '/email/login',
  validate({ body: z.object({ email: emailSchema, code: codeSchema }) }),
  async (req, res, next) => {
    try {
      const { email, code } = req.validated?.body as { email: string; code: string }
      const user = await loginByEmailWithCode(email, code)
      await rotateIncomingSession(req)
      const token = await createSession(user.id)
      setSessionCookie(res, token)
      logger.info('user_logged_in', { userId: user.id, method: 'email', requestId: req.requestId })
      sendSuccess(res, {
        user: toPublicUser(user),
        identities: user.identities.map(toPublicIdentity),
      })
    } catch (error) {
      next(error)
    }
  },
)

/* ---------------- AUTH-V2 A5/C1：后台陌生设备二次验证 / 忘记密码邮箱重置 ---------------- */

/** 设备二次验证完成：复核密码 + DEVICE 用途邮箱码 → 会话 + 登记受信设备 */
authRouter.post(
  '/admin/device-verify',
  validate({
    body: z.object({
      username: usernameSchema,
      password: z.string().min(1).max(128),
      code: codeSchema,
      captcha: captchaSchema.optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const { username, password, code, captcha } = req.validated?.body as {
        username: string
        password: string
        code: string
        captcha?: { id: string; answer: string }
      }

      const guardKey = `username:${username}`
      const guard = await loginGuard.check(guardKey, req.ip ?? null)
      if (!guard.allowed) {
        res.set('Retry-After', String(guard.retryAfterSeconds))
        throw new RateLimitError('失败次数过多，请稍后重试')
      }
      await enforceCaptcha(guard, captcha)

      const user = await loginByUsernamePassword(username, password)
      if (user.role !== 'ADMIN') {
        throw new AuthorizationError('该账号不是管理员，无权登录后台')
      }
      const emailIdentity = user.identities.find((item) => item.provider === 'EMAIL')
      if (emailIdentity === undefined) {
        throw new AuthenticationError('该账号未绑定邮箱，无法完成新设备验证')
      }

      try {
        await verifyCode({
          channel: 'EMAIL',
          target: emailIdentity.identifier,
          purpose: 'DEVICE',
          code,
        })
      } catch (error) {
        if (error instanceof AuthenticationError) {
          await loginGuard.recordFailure(guardKey, req.ip ?? null)
        }
        throw error
      }

      await loginGuard.reset(guardKey, req.ip ?? null)
      await rotateIncomingSession(req)
      const token = await createSession(user.id)
      setSessionCookie(res, token)
      await trustDevice(res, user.id, req.headers['user-agent'])
      logger.info('admin_device_verified', { userId: user.id, requestId: req.requestId })
      sendSuccess(res, {
        user: toPublicUser(user),
        identities: user.identities.map(toPublicIdentity),
      })
    } catch (error) {
      next(error)
    }
  },
)

/**
 * 忘记密码（C1 邮箱降级）：按用户名请求 RESET 验证码。
 * 响应恒为通用成功文案——不泄露账号存在性/是否绑邮箱（目标级冷却错误吞掉，
 * IP 级限流由全局 authRateLimiter 兜底）。
 */
authRouter.post(
  '/password/forgot',
  validate({ body: z.object({ username: usernameSchema }) }),
  async (req, res, next) => {
    try {
      const { username } = req.validated?.body as { username: string }
      const identity = await prisma.authIdentity.findUnique({
        where: { provider_identifier: { provider: 'USERNAME', identifier: username } },
        include: { user: { include: { identities: true } } },
      })
      if (identity !== null) {
        const emailIdentity = identity.user.identities.find((item) => item.provider === 'EMAIL')
        if (emailIdentity !== undefined) {
          try {
            await sendVerificationCode({
              channel: 'EMAIL',
              target: emailIdentity.identifier,
              purpose: 'RESET',
              requestIp: req.ip,
            })
            logger.info('email_code_sent', { purpose: 'RESET', requestId: req.requestId })
          } catch {
            // 发送失败/冷却不改变响应（存在性预言防护）
          }
        }
      }
      sendSuccess(res, { sent: true }, { message: '若该账号已绑定邮箱，验证码已发送' })
    } catch (error) {
      next(error)
    }
  },
)

/** 忘记密码重置：RESET 验证码 + 新密码（替换 USERNAME 密码并吊销全部会话） */
authRouter.post(
  '/password/reset',
  validate({
    body: z.object({
      username: usernameSchema,
      code: codeSchema,
      newPassword: passwordSchema,
    }),
  }),
  async (req, res, next) => {
    try {
      const body = req.validated?.body as {
        username: string
        code: string
        newPassword: string
      }
      await resetUsernamePassword(body)
      await loginGuard.reset(`username:${body.username}`, req.ip ?? null)
      logger.info('user_password_reset', { requestId: req.requestId })
      sendSuccess(res, { reset: true }, { message: '密码已重置，请使用新密码登录' })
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

/**
 * 密码首设/重置验证码（AUTH-V2 C1 邮箱降级）：免 body——发送到已绑定身份，
 * EMAIL 优先、PHONE 回退；两者皆无 → 400 诚实提示（前端只持脱敏标识符，
 * 不应回传完整手机号/邮箱）。
 */
authRouter.post('/password/send-bound-code', requireAuth(), async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: currentUser(req).id },
      include: { identities: true },
    })
    if (user === null) throw new AuthenticationError()

    const emailIdentity = user.identities.find((item) => item.provider === 'EMAIL')
    const phoneIdentity = user.identities.find((item) => item.provider === 'PHONE')

    if (emailIdentity !== undefined) {
      const result = await sendVerificationCode({
        channel: 'EMAIL',
        target: emailIdentity.identifier,
        purpose: 'PASSWORD',
        requestIp: req.ip,
      })
      logger.info('email_code_sent', { purpose: 'PASSWORD', requestId: req.requestId })
      const devCode = pickDevCode(emailIdentity.identifier)
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
      return
    }
    if (phoneIdentity !== undefined) {
      const result = await sendVerificationCode({
        channel: 'SMS',
        target: phoneIdentity.identifier,
        purpose: 'PASSWORD',
        requestIp: req.ip,
      })
      logger.info('sms_code_sent', {
        target: maskPhone(phoneIdentity.identifier),
        purpose: 'PASSWORD',
        requestId: req.requestId,
      })
      const devCode = pickDevCode(phoneIdentity.identifier)
      sendSuccess(res, { ...result, ...(devCode !== undefined ? { devCode } : {}) })
      return
    }
    throw new ValidationError('请先绑定手机号或邮箱后再设置密码')
  } catch (error) {
    next(error)
  }
})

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
