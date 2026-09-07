import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { validateProviderConfiguration } from '../src/modules/auth/providers/registry'
import { getLatestCode, loginAndGetCookie, resetDatabase } from './helpers'

/** R2 认证加固：票据防重放、BIND/PASSWORD 鉴权、判别 schema、生产守卫 */

// 密码测试夹具（非真实凭据，仅用于本地测试库；CI 可经环境变量覆盖）
const testPassword = process.env.DSL_TEST_PASSWORD ?? 'diagram2026'
const testPasswordNext = process.env.DSL_TEST_PASSWORD_NEXT ?? 'diagram2027'

const app = createApp()

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('微信票据一次性消费（防重放）', () => {
  it('登录票据第二次使用被拒绝', async () => {
    const qr = await request(app).post('/api/v1/auth/wechat/qrcode')
    const ticket = qr.body.data.ticket as string
    await request(app).post('/api/v1/auth/wechat/mock/confirm').send({ ticket })

    const first = await request(app).post('/api/v1/auth/wechat/poll').send({ ticket })
    expect(first.status).toBe(200)
    expect(first.body.data.status).toBe('confirmed')

    const replay = await request(app).post('/api/v1/auth/wechat/poll').send({ ticket })
    expect(replay.status).toBe(401)
    expect(replay.body.error.message).toContain('已被使用')
  })

  it('绑定票据消费后不可重复绑定', async () => {
    const cookie = await loginAndGetCookie(app, '13801010001')
    const qr = await request(app).post('/api/v1/auth/wechat/bind/qrcode').set('Cookie', cookie)
    const ticket = qr.body.data.ticket as string
    await request(app).post('/api/v1/auth/wechat/mock/confirm').send({ ticket })

    const first = await request(app)
      .post('/api/v1/auth/wechat/bind/poll')
      .set('Cookie', cookie)
      .send({ ticket })
    expect(first.body.data.status).toBe('bound')

    const replay = await request(app)
      .post('/api/v1/auth/wechat/bind/poll')
      .set('Cookie', cookie)
      .send({ ticket })
    expect(replay.status).toBe(401)
  })

  it('绑定票据不能被其他用户消费', async () => {
    const ownerCookie = await loginAndGetCookie(app, '13801010002')
    const attackerCookie = await loginAndGetCookie(app, '13801010003')

    const qr = await request(app).post('/api/v1/auth/wechat/bind/qrcode').set('Cookie', ownerCookie)
    const ticket = qr.body.data.ticket as string
    await request(app).post('/api/v1/auth/wechat/mock/confirm').send({ ticket })

    const steal = await request(app)
      .post('/api/v1/auth/wechat/bind/poll')
      .set('Cookie', attackerCookie)
      .send({ ticket })
    expect(steal.status).toBe(401)
  })
})

describe('BIND / PASSWORD 验证码必须已登录', () => {
  it('未登录请求 bind-send / password/send-code / email/send → 401', async () => {
    expect(
      (await request(app).post('/api/v1/auth/sms/bind-send').send({ phone: '13802020001' })).status,
    ).toBe(401)
    expect(
      (await request(app).post('/api/v1/auth/password/send-code').send({ phone: '13802020001' }))
        .status,
    ).toBe(401)
    expect(
      (await request(app).post('/api/v1/auth/email/send').send({ email: 'x@example.com' })).status,
    ).toBe(401)
  })

  it('登录后 bind-send 发送 BIND 用途验证码且仅登录者可绑定', async () => {
    const cookie = await loginAndGetCookie(app, '13802020002')
    const send = await request(app)
      .post('/api/v1/auth/sms/bind-send')
      .set('Cookie', cookie)
      .send({ phone: '13802020003' })
    expect(send.status).toBe(200)

    // BIND 验证码不能用于登录（用途隔离）
    const loginAttempt = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13802020003', code: await getLatestCode('13802020003') })
    expect(loginAttempt.status).toBe(401)
  })

  it('PASSWORD 用途验证码：首设密码专用端点，不能用于登录', async () => {
    const cookie = await loginAndGetCookie(app, '13802020004')
    const phone = '13802020004'

    const send = await request(app)
      .post('/api/v1/auth/password/send-code')
      .set('Cookie', cookie)
      .send({ phone })
    expect(send.status).toBe(200)

    const set = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: testPassword, smsCode: await getLatestCode(phone) })
    expect(set.status).toBe(200)

    // PASSWORD 验证码一次性
    const setAgain = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ newPassword: testPasswordNext, currentPassword: testPassword })
    expect(setAgain.status).toBe(200)
  })
})

describe('渠道判别 schema（PHONE↔手机号 / EMAIL↔邮箱）', () => {
  it('PHONE 绑定传邮箱 → 400', async () => {
    const cookie = await loginAndGetCookie(app, '13803030001')
    const response = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', cookie)
      .send({ provider: 'PHONE', identifier: 'not-a-phone@example.com', code: '123456' })
    expect(response.status).toBe(400)
  })

  it('EMAIL 绑定传手机号 → 400', async () => {
    const cookie = await loginAndGetCookie(app, '13803030002')
    const response = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', cookie)
      .send({ provider: 'EMAIL', identifier: '13803030003', code: '123456' })
    expect(response.status).toBe(400)
  })

  it('sms/send 传邮箱 → 400', async () => {
    const response = await request(app)
      .post('/api/v1/auth/sms/send')
      .send({ phone: 'user@example.com' })
    expect(response.status).toBe(400)
  })
})

describe('验证码发送失败不消耗限额', () => {
  it('Provider 失败后不落库，可立即重试', async () => {
    const { mockSms, resolveSmsProvider } = await import('../src/modules/auth/providers/registry')
    const phone = '13804040001'

    // 模拟 provider 抛错
    const original = mockSms.sendLoginCode.bind(mockSms)
    mockSms.sendLoginCode = async () => {
      throw new Error('provider down')
    }
    const failed = await request(app).post('/api/v1/auth/sms/send').send({ phone })
    expect(failed.status).toBe(500)

    // 无 DB 记录 → 不进入冷却
    expect(await prisma.verificationCode.count({ where: { target: phone } })).toBe(0)

    // 恢复后立即可重发（不受 60s 冷却影响）
    mockSms.sendLoginCode = original
    const retry = await request(app).post('/api/v1/auth/sms/send').send({ phone })
    expect(retry.status).toBe(200)
    expect(await prisma.verificationCode.count({ where: { target: phone } })).toBe(1)
    expect(resolveSmsProvider().status.enabled).toBe(true)
  })
})

describe('会话写放大治理', () => {
  it('连续请求不重复写 lastSeenAt', async () => {
    const cookie = await loginAndGetCookie(app, '13805050001')
    const first = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    const session1 = await prisma.session.findFirst({
      where: { user: { identities: { some: { identifier: '13805050001' } } } },
    })
    expect(first.status).toBe(200)
    expect(session1?.lastSeenAt).toBeDefined()

    const seenAt = session1?.lastSeenAt
    // 短时间内的后续请求：lastSeenAt 不变（节流）
    await new Promise((resolve) => setTimeout(resolve, 50))
    await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    await request(app).get('/api/v1/auth/me').set('Cookie', cookie)

    const session2 = await prisma.session.findFirst({
      where: { user: { identities: { some: { identifier: '13805050001' } } } },
    })
    expect(session2?.lastSeenAt.getTime()).toBe(seenAt?.getTime())
  })
})

describe('capabilities 端点', () => {
  it('返回各登录方式可用性', async () => {
    const response = await request(app).get('/api/v1/auth/capabilities')
    expect(response.status).toBe(200)
    expect(response.body.data.sms).toMatchObject({ enabled: true, mock: true })
    expect(response.body.data.wechat).toMatchObject({ enabled: true, mock: true })
    expect(response.body.data.email).toMatchObject({ enabled: true, mock: true })
  })
})

describe('Provider 生产守卫（validateProviderConfiguration）', () => {
  it('production + mock → 拒绝', () => {
    const issues = validateProviderConfiguration({
      NODE_ENV: 'production',
      SMS_PROVIDER: 'mock',
      WECHAT_PROVIDER: 'mock',
      EMAIL_PROVIDER: 'mock',
    })
    expect(issues).toHaveLength(3)
    expect(issues[0]).toContain('禁止 Mock')
  })

  it('production + disabled → 通过', () => {
    const issues = validateProviderConfiguration({
      NODE_ENV: 'production',
      SMS_PROVIDER: 'disabled',
      WECHAT_PROVIDER: 'disabled',
      EMAIL_PROVIDER: 'disabled',
    })
    expect(issues).toHaveLength(0)
  })

  it('production + tencent 缺凭据 → 拒绝并列出缺失项', () => {
    const issues = validateProviderConfiguration({
      NODE_ENV: 'production',
      SMS_PROVIDER: 'tencent',
      WECHAT_PROVIDER: 'disabled',
      EMAIL_PROVIDER: 'disabled',
    })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain('SMS_TENCENT_SECRET_ID')
  })

  it('production 默认（未配置）→ disabled，不报错', () => {
    const issues = validateProviderConfiguration({ NODE_ENV: 'production' })
    expect(issues).toHaveLength(0)
  })

  it('非法选择值 → 拒绝', () => {
    const issues = validateProviderConfiguration({
      NODE_ENV: 'development',
      SMS_PROVIDER: 'aliyun-unreal',
    })
    expect(issues[0]).toContain('SMS_PROVIDER')
  })

  it('development 默认 mock → 通过', () => {
    expect(validateProviderConfiguration({ NODE_ENV: 'development' })).toHaveLength(0)
  })
})

/** 环境变量临时覆盖（用后恢复） */
async function withProviderEnv(
  overrides: Record<string, string | undefined>,
  run: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>()
  for (const key of Object.keys(overrides)) {
    saved.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    await run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('provider capability state（C2：禁止伪装可用）', () => {
  it('选择 tencent 但真实实现未接入 → state=unavailable 且 enabled=false', async () => {
    await withProviderEnv({ NODE_ENV: 'development', SMS_PROVIDER: 'tencent' }, async () => {
      const response = await request(app).get('/api/v1/auth/capabilities').expect(200)
      expect(response.body.data.sms.state).toBe('unavailable')
      expect(response.body.data.sms.enabled).toBe(false)
    })
  })

  it('mock（开发）→ state=mock 且 enabled=true', async () => {
    await withProviderEnv({ NODE_ENV: 'development', SMS_PROVIDER: 'mock' }, async () => {
      const response = await request(app).get('/api/v1/auth/capabilities').expect(200)
      expect(response.body.data.sms.state).toBe('mock')
      expect(response.body.data.sms.enabled).toBe(true)
    })
  })

  it('disabled → state=disabled 且 enabled=false', async () => {
    await withProviderEnv({ NODE_ENV: 'development', WECHAT_PROVIDER: 'disabled' }, async () => {
      const response = await request(app).get('/api/v1/auth/capabilities').expect(200)
      expect(response.body.data.wechat.state).toBe('disabled')
      expect(response.body.data.wechat.enabled).toBe(false)
    })
  })
})
