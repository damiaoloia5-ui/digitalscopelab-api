import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { ResendEmailProvider } from '../src/modules/auth/providers/registry'

/**
 * AUTH-V2 B1：邮箱验证码登录（国际轨）。
 * - 登录即注册：与短信同构（EMAIL 通道 × LOGIN 用途），冷却/限额/一次性语义复用；
 * - resend Provider：REST 真实实现（fetch stub 验证），发送失败不落库；
 * - capabilities：email 通道按 selection 反映 mock/configured。
 */

const app = createApp()

const TEST_EMAIL = 'dev.cap@example.com'
const TEST_EMAIL_B = 'dev.cap2@example.com'

async function resetEmailUsers(): Promise<void> {
  const identities = await prisma.authIdentity.findMany({
    where: { provider: 'EMAIL', identifier: { in: [TEST_EMAIL, TEST_EMAIL_B] } },
    select: { userId: true },
  })
  const userIds = [...new Set(identities.map((item) => item.userId))]
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.authIdentity.deleteMany({
    where: { provider: 'EMAIL', identifier: { in: [TEST_EMAIL, TEST_EMAIL_B] } },
  })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
}

beforeEach(async () => {
  clearMockOutboxes()
  delete process.env.EMAIL_PROVIDER
  delete process.env.RESEND_API_KEY
  delete process.env.RESEND_FROM
  await resetEmailUsers()
  await prisma.verificationCode.deleteMany({
    where: { target: { in: [TEST_EMAIL, TEST_EMAIL_B] } },
  })
  resetEnvCacheForTest()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('邮箱验证码登录（Mock 通道，默认）', () => {
  it('登录即注册：发码 → 登录建 EMAIL 身份 + 会话；同邮箱二次登录同用户', async () => {
    const send = await request(app)
      .post('/api/v1/auth/email/login-send')
      .send({ email: TEST_EMAIL })
    expect(send.status).toBe(200)
    const firstCode = (send.body.data as { devCode?: string }).devCode
    expect(firstCode).toMatch(/^\d{6}$/)

    const login = await request(app)
      .post('/api/v1/auth/email/login')
      .send({ email: TEST_EMAIL, code: firstCode })
    expect(login.status).toBe(200)
    expect(login.body.data.user.displayName).toContain('dev.cap')
    expect((login.headers['set-cookie'] ?? [''])[0]?.length ?? 0).toBeGreaterThan(0)
    const providers = (login.body.data.identities as Array<{ provider: string }>).map(
      (item) => item.provider,
    )
    expect(providers).toContain('EMAIL')
    const userId = login.body.data.user.id as string

    // 同邮箱再登（登录即注册不得建第二个账号）；清发送记录绕开 60s 冷却
    await prisma.verificationCode.deleteMany({ where: { target: TEST_EMAIL } })
    const send2 = await request(app)
      .post('/api/v1/auth/email/login-send')
      .send({ email: TEST_EMAIL })
    const secondCode = (send2.body.data as { devCode?: string }).devCode
    expect(secondCode).toMatch(/^\d{6}$/)
    const login2 = await request(app)
      .post('/api/v1/auth/email/login')
      .send({ email: TEST_EMAIL, code: secondCode })
    expect(login2.status).toBe(200)
    expect(login2.body.data.user.id).toBe(userId)
  })

  it('错误验证码 401；验证码一次性（复用 401）；发送冷却 429', async () => {
    const send = await request(app)
      .post('/api/v1/auth/email/login-send')
      .send({ email: TEST_EMAIL })
    const code = send.body.data.devCode as string

    const wrongCode = code === '000000' ? '111111' : '000000'
    const fail = await request(app)
      .post('/api/v1/auth/email/login')
      .send({ email: TEST_EMAIL, code: wrongCode })
    expect(fail.status).toBe(401)

    const ok = await request(app).post('/api/v1/auth/email/login').send({ email: TEST_EMAIL, code })
    expect(ok.status).toBe(200)

    const reuse = await request(app)
      .post('/api/v1/auth/email/login')
      .send({ email: TEST_EMAIL, code })
    expect(reuse.status).toBe(401)

    const cooldown = await request(app)
      .post('/api/v1/auth/email/login-send')
      .send({ email: TEST_EMAIL })
    expect(cooldown.status).toBe(429)
  })
})

describe('ResendEmailProvider（B1 真实实现）', () => {
  it('resolveEmailProvider：resend+凭据齐备 → configured；凭据缺失 → env 校验 fail-fast 拒绝启动', async () => {
    const { resolveEmailProvider } = await import('../src/modules/auth/providers/registry')

    process.env.EMAIL_PROVIDER = 'resend'
    process.env.RESEND_API_KEY = 're_test_key'
    process.env.RESEND_FROM = 'DigitalScopeLab <noreply@digitalscopelab.com>'
    resetEnvCacheForTest()
    const ready = resolveEmailProvider()
    expect(ready.status.state).toBe('configured')
    expect(ready.status.enabled).toBe(true)
    expect(ready.provider).not.toBeNull()

    // 凭据缺失：生产守卫前移到 env 解析（ADR-019 fail-fast），不会进入“配置可用实际空实现”态
    delete process.env.RESEND_API_KEY
    resetEnvCacheForTest()
    expect(() => resolveEmailProvider()).toThrow(/RESEND_API_KEY/)

    delete process.env.EMAIL_PROVIDER
    delete process.env.RESEND_FROM
    resetEnvCacheForTest()
  })

  it('REST 调用形态：Bearer 凭据 + from/to/subject；2xx 通过', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const stub = vi.fn(async (url: unknown, init?: unknown) => {
      calls.push({ url: String(url), init: (init ?? {}) as RequestInit })
      return new Response('{"id":"msg_1"}', { status: 200 })
    })
    vi.stubGlobal('fetch', stub)

    const provider = new ResendEmailProvider('re_test_key', 'noreply@digitalscopelab.com')
    await provider.sendVerificationCode(TEST_EMAIL_B, '123456')

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.resend.com/emails')
    const headers = new Headers(calls[0]?.init.headers)
    expect(headers.get('Authorization')).toBe('Bearer re_test_key')
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      from: string
      to: string[]
      subject: string
      text: string
    }
    expect(body.from).toBe('noreply@digitalscopelab.com')
    expect(body.to).toEqual([TEST_EMAIL_B])
    expect(body.text).toContain('123456')
  })

  it('非 2xx → 抛错且不落库（发送失败不消耗冷却/限额）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"message":"invalid from"}', { status: 422 })),
    )
    process.env.EMAIL_PROVIDER = 'resend'
    process.env.RESEND_API_KEY = 're_test_key'
    process.env.RESEND_FROM = 'noreply@digitalscopelab.com'
    resetEnvCacheForTest()

    const res = await request(app)
      .post('/api/v1/auth/email/login-send')
      .send({ email: TEST_EMAIL_B })
    expect(res.status).toBeGreaterThanOrEqual(500)

    const rows = await prisma.verificationCode.count({ where: { target: TEST_EMAIL_B } })
    expect(rows).toBe(0)

    delete process.env.EMAIL_PROVIDER
    delete process.env.RESEND_API_KEY
    delete process.env.RESEND_FROM
    resetEnvCacheForTest()
  })
})

describe('capabilities：email 通道状态反映 selection', () => {
  it('默认 mock → enabled+mock；resend+凭据 → enabled+configured', async () => {
    const mockCaps = await request(app).get('/api/v1/auth/capabilities')
    expect(mockCaps.status).toBe(200)
    expect(mockCaps.body.data.email.enabled).toBe(true)
    expect(mockCaps.body.data.email.state).toBe('mock')

    process.env.EMAIL_PROVIDER = 'resend'
    process.env.RESEND_API_KEY = 're_test_key'
    process.env.RESEND_FROM = 'noreply@digitalscopelab.com'
    resetEnvCacheForTest()
    const resendCaps = await request(app).get('/api/v1/auth/capabilities')
    expect(resendCaps.body.data.email.state).toBe('configured')
    expect(resendCaps.body.data.email.enabled).toBe(true)

    delete process.env.EMAIL_PROVIDER
    delete process.env.RESEND_API_KEY
    delete process.env.RESEND_FROM
    resetEnvCacheForTest()
  })
})
