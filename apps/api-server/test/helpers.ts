import request from 'supertest'
import type { Express } from 'express'

import { prisma } from '../src/lib/prisma'
import { mockSms } from '../src/modules/auth/providers/registry'

/** 认证集成测试共享助手（Mock 短信渠道，无外部依赖） */

export function extractSessionCookie(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie']
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : []
  const cookie = list.find((item: string) => item.startsWith('dsl_session='))
  return cookie?.split(';')[0] ?? ''
}

/**
 * 平台侧（SQLite）全量清理——FK 安全顺序。
 * 必须覆盖所有引用 User 的表（analyticsEvent/adminActionLog/diagram→project/
 * session/authIdentity），否则跨文件/跨轮次残留会让 user.deleteMany() 外键违规。
 * 测试文件请统一复用本函数，不要自带局部变体（Phase 4 稳定化决策）。
 */
export async function resetPlatformDatabase(): Promise<void> {
  await prisma.analyticsEvent.deleteMany()
  await prisma.adminActionLog.deleteMany()
  await prisma.siteConfig.deleteMany()
  await prisma.diagram.deleteMany()
  await prisma.project.deleteMany()
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.captchaChallenge.deleteMany()
  await prisma.authIdentity.deleteMany()
  // AUTH-V2 A5：受信设备（FK → User，须先清）
  await prisma.trustedDevice.deleteMany()
  await prisma.user.deleteMany()
  // Phase 6.1：暴力破解计数（无外键，独立清理）
  await prisma.loginAttempt.deleteMany()
}

/** 兼容别名：既有测试文件按 resetDatabase 导入 */
export const resetDatabase = resetPlatformDatabase

export async function getLatestCode(phone: string): Promise<string> {
  for (let index = mockSms.outbox.length - 1; index >= 0; index -= 1) {
    const message = mockSms.outbox[index]
    if (message !== undefined && message.target === phone) return message.code
  }
  throw new Error(`Mock 发件箱中没有 ${phone} 的验证码`)
}

/** 将该手机号最近的发送记录回退 120 秒，绕开 60s 冷却以便测试再次发送 */
export async function allowResend(phone: string): Promise<void> {
  await prisma.verificationCode.updateMany({
    where: { target: phone },
    data: { createdAt: new Date(Date.now() - 120_000) },
  })
}

export async function loginAndGetCookie(app: Express, phone: string): Promise<string> {
  await request(app).post('/api/v1/auth/sms/send').send({ phone })
  const login = await request(app)
    .post('/api/v1/auth/sms/login')
    .send({ phone, code: await getLatestCode(phone) })
  const cookie = extractSessionCookie(login.headers)
  if (cookie.length === 0) throw new Error('登录未返回会话 Cookie')
  await allowResend(phone)
  return cookie
}
