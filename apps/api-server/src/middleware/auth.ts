import type { Request, RequestHandler } from 'express'

import { parseCookies } from '../lib/cookies'
import { AuthenticationError, AuthorizationError } from '../lib/errors'
import { SESSION_COOKIE_NAME } from '../modules/auth/auth.policy'
import { getAuthUser, type AuthUser } from '../modules/auth/session.service'
import type { RequestUser } from '../types/express'

/**
 * 认证与授权中间件。
 * requireAuth：校验会话 Cookie，注入 req.user（id/role）与 req.sessionToken。
 * requireAdmin：requireAuth 之上校验 ADMIN 角色。
 */

async function loadRequestUser(req: Request): Promise<AuthUser | null> {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME]
  if (token === undefined || token.length === 0) return null

  const authUser = await getAuthUser(token)
  if (authUser === null) return null

  req.user = authUser
  req.sessionToken = token
  return authUser
}

export function requireAuth(): RequestHandler {
  return async (req, _res, next) => {
    try {
      const authUser = await loadRequestUser(req)
      if (authUser === null) throw new AuthenticationError()
      next()
    } catch (error) {
      next(error)
    }
  }
}

/** 可选认证：有有效会话则注入 req.user；匿名放行（analytics 等游客可用端点） */
export function optionalAuth(): RequestHandler {
  return async (req, _res, next) => {
    try {
      await loadRequestUser(req)
    } catch {
      // 匿名放行
    }
    next()
  }
}

export function requireAdmin(): RequestHandler {
  return async (req, _res, next) => {
    try {
      const authUser = await loadRequestUser(req)
      if (authUser === null) throw new AuthenticationError()
      if (authUser.role !== 'ADMIN') throw new AuthorizationError('需要管理员权限')
      next()
    } catch (error) {
      next(error)
    }
  }
}

/** 在 requireAuth 之后的路由中安全获取当前用户（类型收窄 + 运行时兜底） */
export function currentUser(req: Request): RequestUser {
  if (req.user === undefined) throw new AuthenticationError()
  return req.user
}
