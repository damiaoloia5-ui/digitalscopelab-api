import type { Response } from 'express'

import { getEnv } from '../../config/env'
import { randomToken, sha256Hex } from '../../lib/crypto'
import { prisma } from '../../lib/prisma'
import { SESSION_COOKIE_NAME } from './auth.policy'

/**
 * 会话服务（ADR-005）：服务端 Session 表 + HttpOnly Cookie。
 * Cookie：HttpOnly + Secure(staging/production) + SameSite=Lax + Path=/。
 */
/** lastSeenAt 最小写间隔（写放大治理） */
const SESSION_TOUCH_INTERVAL_MS = 10 * 60_000

export interface AuthUser {
  id: string
  role: string
}

export async function createSession(userId: string): Promise<string> {
  const env = getEnv()
  const token = randomToken(32)
  const expiresAt = new Date(Date.now() + env.sessionTtlHours * 3_600_000)
  await prisma.session.create({
    data: { tokenHash: sha256Hex(token), userId, expiresAt },
  })
  await enforceSessionCap(userId)
  return token
}

/**
 * 单用户会话上限（Phase 6.1）：超出 env.sessionMaxPerUser 时淘汰最旧
 * （lastSeenAt 最早者）。防止长期重复登录导致会话无限累积。
 */
async function enforceSessionCap(userId: string): Promise<void> {
  const env = getEnv()
  const sessions = await prisma.session.findMany({
    where: { userId },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true },
  })
  if (sessions.length <= env.sessionMaxPerUser) return
  const evict = sessions.slice(env.sessionMaxPerUser).map((s) => s.id)
  await prisma.session.deleteMany({ where: { id: { in: evict } } })
}

/** 登出该用户全部设备（Phase 6.1：logout all devices） */
export async function destroyAllSessions(userId: string): Promise<number> {
  const result = await prisma.session.deleteMany({ where: { userId } })
  return result.count
}

export async function getAuthUser(token: string): Promise<AuthUser | null> {
  const session = await prisma.session.findUnique({
    where: { tokenHash: sha256Hex(token) },
    include: { user: { select: { id: true, role: true, status: true } } },
  })

  if (session === null) return null
  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined)
    return null
  }
  if (session.user.status !== 'ACTIVE') return null

  // 写放大治理：lastSeenAt 每 10 分钟最多写一次；滑动续期仅在剩余不足一半时执行
  const env = getEnv()
  const fullTtlMs = env.sessionTtlHours * 3_600_000
  const now = Date.now()
  const remaining = session.expiresAt.getTime() - now
  const touchDue = now - session.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS
  const renewDue = remaining < fullTtlMs / 2

  if (touchDue || renewDue) {
    await prisma.session
      .update({
        where: { id: session.id },
        data: {
          ...(touchDue ? { lastSeenAt: new Date(now) } : {}),
          ...(renewDue ? { expiresAt: new Date(now + fullTtlMs) } : {}),
        },
      })
      .catch(() => undefined)
  }

  return { id: session.user.id, role: session.user.role }
}

export async function destroySession(token: string): Promise<void> {
  await prisma.session.delete({ where: { tokenHash: sha256Hex(token) } }).catch(() => undefined)
}

export function setSessionCookie(res: Response, token: string): void {
  const env = getEnv()
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.isProductionLike,
    sameSite: 'lax',
    path: '/',
    maxAge: env.sessionTtlHours * 3_600_000,
  })
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, { path: '/' })
}
