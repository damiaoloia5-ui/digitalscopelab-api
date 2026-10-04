import type { Response } from 'express'

import { getEnv } from '../../config/env'
import { randomToken, sha256Hex } from '../../lib/crypto'
import { prisma } from '../../lib/prisma'
import { DEVICE_COOKIE_NAME, DEVICE_MAX_PER_USER, DEVICE_TRUST_TTL_DAYS } from './auth.policy'

export { DEVICE_COOKIE_NAME }

/**
 * 受信设备（AUTH-V2 A5/C1）：后台陌生设备二次验证通过后登记。
 *
 * - Cookie 携带随机原始令牌，库存 sha256 哈希（与会话同构）；
 * - 信任期 90 天；每用户最多 5 台（超出淘汰 lastSeenAt 最早者）；
 * - 令牌哈希唯一——同浏览器复登复用同一条记录（upsert by tokenHash）。
 */

const TRUST_TTL_MS = DEVICE_TRUST_TTL_DAYS * 24 * 3_600_000

/** 有效受信设备 → 设备记录 id；无效/无 Cookie → null */
export async function findTrustedDeviceId(
  userId: string,
  rawToken: string | undefined,
): Promise<string | null> {
  if (rawToken === undefined || rawToken.length === 0) return null
  const record = await prisma.trustedDevice.findUnique({
    where: { tokenHash: sha256Hex(rawToken) },
    select: { id: true, userId: true, expiresAt: true },
  })
  if (record === null || record.userId !== userId) return null
  if (record.expiresAt.getTime() <= Date.now()) {
    await prisma.trustedDevice.delete({ where: { id: record.id } }).catch(() => undefined)
    return null
  }
  await prisma.trustedDevice
    .update({ where: { id: record.id }, data: { lastSeenAt: new Date() } })
    .catch(() => undefined)
  return record.id
}

/** 登记受信设备并下发 Cookie（90 天）；超出上限淘汰最早失联设备 */
export async function trustDevice(
  res: Response,
  userId: string,
  userAgent?: string,
): Promise<void> {
  const token = randomToken(32)
  const expiresAt = new Date(Date.now() + TRUST_TTL_MS)

  await prisma.trustedDevice.create({
    data: { userId, tokenHash: sha256Hex(token), userAgent: userAgent?.slice(0, 200), expiresAt },
  })

  const devices = await prisma.trustedDevice.findMany({
    where: { userId },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true },
  })
  if (devices.length > DEVICE_MAX_PER_USER) {
    const evict = devices.slice(DEVICE_MAX_PER_USER).map((item) => item.id)
    await prisma.trustedDevice.deleteMany({ where: { id: { in: evict } } })
  }

  res.cookie(DEVICE_COOKIE_NAME, token, {
    httpOnly: true,
    secure: getEnv().isProductionLike,
    sameSite: 'lax',
    path: '/api/v1/auth',
    maxAge: TRUST_TTL_MS,
  })
}
