import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes, mockSmsProvider } from '../src/modules/auth/auth.providers'

/**
 * 认证全流程集成测试（Mock 短信渠道）。
 * 验证码从 Mock 发件箱读取，不依赖任何外部服务。
 */

const app = createApp()

async function resetDatabase(): Promise<void> {
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.authIdentity.deleteMany()
  await prisma.user.deleteMany()
}

async function getLatestCode(phone: string): Promise<string> {
  for (let index = mockSmsProvider.outbox.length - 1; index >= 0; index -= 1) {
    const message = mockSmsProvider.outbox[index]
    if (message !== undefined && message.target === phone) return message.code
  }
  throw new Error(`Mock 发件箱中没有 ${phone} 的验证码`)
}

function extractSessionCookie(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie']
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : []
  const cookie = list.find((item: string) => item.startsWith('dsl_session='))
  return cookie?.split(';')[0] ?? ''
}

async function loginAndGetCookie(phone: string): Promise<string> {
  await request(app).post('/api/v1/auth/sms/send').send({ phone })
  const login = await request(app)
    .post('/api/v1/auth/sms/login')
    .send({ phone, code: await getLatestCode(phone) })
  const cookie = extractSessionCookie(login.headers)
  if (cookie.length === 0) throw new Error('登录未返回会话 Cookie')
  await allowResend(phone)
  return cookie
}

/** 将该手机号最近的发送记录回退 120 秒，绕开 60s 冷却以便测试再次发送 */
async function allowResend(phone: string): Promise<void> {
  await prisma.verificationCode.updateMany({
    where: { target: phone },
    data: { createdAt: new Date(Date.now() - 120_000) },
  })
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('POST /api/v1/auth/sms/send', () => {
  it('接受合法手机号并返回有效期信息（测试环境不回显验证码）', async () => {
    const response = await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800001111' })

    expect(response.status).toBe(200)
    expect(response.body.data).toEqual({ expiresInSeconds: 300, resendAfterSeconds: 60 })
    expect(response.body.data.devCode).toBeUndefined()
    expect(mockSmsProvider.outbox).toHaveLength(1)
  })

  it('非法手机号返回 400 字段级错误', async () => {
    const response = await request(app).post('/api/v1/auth/sms/send').send({ phone: '12345' })

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('60 秒冷却期内重复发送返回 429', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800001111' })
    const second = await request(app).post('/api/v1/auth/sms/send').send({ phone: '13800001111' })

    expect(second.status).toBe(429)
    expect(second.body.error.code).toBe('RATE_LIMITED')
  })
})

describe('POST /api/v1/auth/sms/login', () => {
  it('验证码通过后自动创建账户并设置会话 Cookie', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13900002222' })
    const response = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13900002222', code: await getLatestCode('13900002222') })

    expect(response.status).toBe(200)
    expect(response.body.data.user.displayName).toBe('用户2222')
    expect(response.body.data.user.role).toBe('USER')

    const cookie = extractSessionCookie(response.headers)
    expect(cookie).toMatch(/^dsl_session=/)
    const setCookieHeader = String(response.headers['set-cookie'] ?? '')
    expect(setCookieHeader).toContain('HttpOnly')
    expect(setCookieHeader).toContain('SameSite=Lax')
    expect(setCookieHeader).toContain('Path=/')
  })

  it('错误验证码返回 401，且连续 5 次后锁定该验证码', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13900003333' })
    const correctCode = await getLatestCode('13900003333')

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await request(app)
        .post('/api/v1/auth/sms/login')
        .send({ phone: '13900003333', code: '000000' === correctCode ? '111111' : '000000' })
      expect(wrong.status).toBe(401)
    }

    const locked = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13900003333', code: correctCode })
    expect(locked.status).toBe(401)
    expect(locked.body.error.message).toContain('尝试次数过多')
  })

  it('验证码一次性：消费后不能重复使用', async () => {
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13900004444' })
    const code = await getLatestCode('13900004444')

    const first = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13900004444', code })
    expect(first.status).toBe(200)

    const replay = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13900004444', code })
    expect(replay.status).toBe(401)
  })
})

describe('GET /api/v1/auth/me', () => {
  it('无会话返回 401', async () => {
    const response = await request(app).get('/api/v1/auth/me')

    expect(response.status).toBe(401)
    expect(response.body.error.code).toBe('AUTHENTICATION_ERROR')
  })

  it('携带会话返回用户与脱敏身份', async () => {
    const cookie = await loginAndGetCookie('13900005555')
    const response = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)

    expect(response.status).toBe(200)
    expect(response.body.data.user.id).toBeTruthy()
    expect(response.body.data.identities).toHaveLength(1)
    expect(response.body.data.identities[0].identifier).toBe('139****5555')
    expect(response.text).not.toContain('13900005555')
  })
})

describe('密码设置与密码登录', () => {
  const phone = '13900006666'

  it('首次设置密码需要短信验证码，之后可用密码登录', async () => {
    const cookie = await loginAndGetCookie(phone)

    // 未提供验证码 → schema 层拒绝（需提供当前密码或短信验证码）
    const noCode = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: 'diagram2026' })
    expect(noCode.status).toBe(400)
    expect(noCode.body.error.code).toBe('VALIDATION_ERROR')

    // 提供验证码 → 成功
    await request(app).post('/api/v1/auth/sms/send').send({ phone })
    const set = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: 'diagram2026', smsCode: await getLatestCode(phone) })
    expect(set.status).toBe(200)

    // 密码登录
    const login = await request(app)
      .post('/api/v1/auth/password/login')
      .send({ phone, password: 'diagram2026' })
    expect(login.status).toBe(200)
    expect(login.body.data.identities[0].hasPassword).toBe(true)

    // me 中手机号仍脱敏
    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', extractSessionCookie(login.headers))
    expect(me.body.data.identities[0].identifier).toBe('139****6666')
  })

  it('错误密码返回 401，连续 5 次后锁定', async () => {
    const lockPhone = '13900008888'
    const cookie = await loginAndGetCookie(lockPhone)
    await request(app).post('/api/v1/auth/sms/send').send({ phone: lockPhone })
    await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: 'diagram2026', smsCode: await getLatestCode(lockPhone) })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await request(app)
        .post('/api/v1/auth/password/login')
        .send({ phone: lockPhone, password: 'wrong-pass-1' })
      expect(wrong.status).toBe(401)
    }

    const locked = await request(app)
      .post('/api/v1/auth/password/login')
      .send({ phone: lockPhone, password: 'diagram2026' })
    expect(locked.status).toBe(429)
  })

  it('修改密码需要校验当前密码', async () => {
    const cookie = await loginAndGetCookie(phone)
    await request(app).post('/api/v1/auth/sms/send').send({ phone })
    await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: 'diagram2026', smsCode: await getLatestCode(phone) })

    const wrongCurrent = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: 'diagram2027', currentPassword: 'not-the-old-1' })
    expect(wrongCurrent.status).toBe(401)

    const correct = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: 'diagram2027', currentPassword: 'diagram2026' })
    expect(correct.status).toBe(200)

    const relogin = await request(app)
      .post('/api/v1/auth/password/login')
      .send({ phone, password: 'diagram2027' })
    expect(relogin.status).toBe(200)
  })

  it('未登录设置密码返回 401', async () => {
    const response = await request(app)
      .put('/api/v1/auth/password')
      .send({ newPassword: 'diagram2026', smsCode: '123456' })
    expect(response.status).toBe(401)
  })
})

describe('POST /api/v1/auth/logout', () => {
  it('登出后原会话失效', async () => {
    const cookie = await loginAndGetCookie('13900007777')

    const logout = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie)
    expect(logout.status).toBe(200)

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    expect(me.status).toBe(401)
  })
})
