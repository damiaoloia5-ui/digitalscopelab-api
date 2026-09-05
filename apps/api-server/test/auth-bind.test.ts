import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes, mockEmail } from '../src/modules/auth/providers/registry'
import {
  allowResend,
  extractSessionCookie,
  getLatestCode,
  loginAndGetCookie,
  resetDatabase,
} from './helpers'

/** 身份绑定 / 解绑 / 资料 */

const app = createApp()

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

async function sendBindCode(
  channel: 'SMS' | 'EMAIL',
  target: string,
  cookie: string,
): Promise<string> {
  if (channel === 'SMS') {
    const response = await request(app)
      .post('/api/v1/auth/sms/bind-send')
      .set('Cookie', cookie)
      .send({ phone: target })
    expect(response.status).toBe(200)
    return getLatestCode(target)
  }
  const response = await request(app)
    .post('/api/v1/auth/email/send')
    .set('Cookie', cookie)
    .send({ email: target })
  expect(response.status).toBe(200)
  for (let index = mockEmail.outbox.length - 1; index >= 0; index -= 1) {
    const message = mockEmail.outbox[index]
    if (message !== undefined && message.target === target) return message.code
  }
  throw new Error(`Mock 邮箱发件箱中没有 ${target} 的验证码`)
}

describe('POST /api/v1/auth/identities/bind', () => {
  it('登录用户绑定新手机号（BIND 用途验证码）', async () => {
    // 微信登录创建的用户（无手机号）
    const qr = await request(app).post('/api/v1/auth/wechat/qrcode')
    const ticket = qr.body.data.ticket as string
    await request(app).post('/api/v1/auth/wechat/mock/confirm').send({ ticket })
    const wechatLogin = await request(app).post('/api/v1/auth/wechat/poll').send({ ticket })
    const cookie = extractSessionCookie(wechatLogin.headers)
    expect(cookie).toMatch(/^dsl_session=/)

    const phone = '13922223333'
    const code = await sendBindCode('SMS', phone, cookie)
    const bind = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', cookie)
      .send({ provider: 'PHONE', identifier: phone, code })
    expect(bind.status).toBe(200)
    expect(bind.body.data.identities.map((item: { provider: string }) => item.provider)).toEqual(
      expect.arrayContaining(['WECHAT', 'PHONE']),
    )
  })

  it('身份已属于其他账户时返回 409', async () => {
    const ownerCookie = await loginAndGetCookie(app, '13933334444')
    const phone = '13955556666'
    const code = await sendBindCode('SMS', phone, ownerCookie)
    const bind = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', ownerCookie)
      .send({ provider: 'PHONE', identifier: phone, code })
    expect(bind.status).toBe(200)

    // 另一个用户尝试绑定同一手机号
    const otherCookie = await loginAndGetCookie(app, '13977778888')
    await allowResend(phone)
    const codeAgain = await sendBindCode('SMS', phone, otherCookie)
    const conflict = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', otherCookie)
      .send({ provider: 'PHONE', identifier: phone, code: codeAgain })
    expect(conflict.status).toBe(409)
    expect(conflict.body.error.code).toBe('CONFLICT')
  })

  it('绑定邮箱（EMAIL 渠道验证码）与错误验证码拒绝', async () => {
    const cookie = await loginAndGetCookie(app, '13999990000')
    const email = 'student@example.com'

    const wrong = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', cookie)
      .send({ provider: 'EMAIL', identifier: email, code: '000000' })
    expect(wrong.status).toBe(401)

    const code = await sendBindCode('EMAIL', email, cookie)
    const bind = await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', cookie)
      .send({ provider: 'EMAIL', identifier: email, code })
    expect(bind.status).toBe(200)

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    const emailIdentity = me.body.data.identities.find(
      (item: { provider: string }) => item.provider === 'EMAIL',
    )
    expect(emailIdentity.identifier).toBe('s***@example.com')
  })
})

describe('DELETE /api/v1/auth/identities/:id', () => {
  it('解绑最后一个可登录身份被拒绝', async () => {
    const cookie = await loginAndGetCookie(app, '13811110000')
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    const phoneIdentity = me.body.data.identities.find(
      (item: { provider: string }) => item.provider === 'PHONE',
    )

    const response = await request(app)
      .delete(`/api/v1/auth/identities/${phoneIdentity.id}`)
      .set('Cookie', cookie)
    expect(response.status).toBe(409)
    expect(response.body.error.message).toContain('最后一个')
  })

  it('存在其他可登录身份时允许解绑（含密码随 PHONE 身份移除）', async () => {
    const cookie = await loginAndGetCookie(app, '13822220000')

    // 直接以 WECHAT 身份补充（模拟用户曾绑定微信）
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    await prisma.authIdentity.create({
      data: {
        userId: me.body.data.user.id,
        provider: 'WECHAT',
        identifier: 'mock-openid-manual',
        verifiedAt: new Date(),
      },
    })

    const refreshed = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    const phoneIdentity = refreshed.body.data.identities.find(
      (item: { provider: string }) => item.provider === 'PHONE',
    )

    const response = await request(app)
      .delete(`/api/v1/auth/identities/${phoneIdentity.id}`)
      .set('Cookie', cookie)
    expect(response.status).toBe(200)

    const after = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    expect(after.body.data.identities.map((item: { provider: string }) => item.provider)).toEqual([
      'WECHAT',
    ])
  })

  it('解绑他人身份返回 404', async () => {
    const cookieA = await loginAndGetCookie(app, '13833330000')
    const cookieB = await loginAndGetCookie(app, '13844440000')
    const meB = await request(app).get('/api/v1/auth/me').set('Cookie', cookieB)
    const identityB = meB.body.data.identities[0]

    const response = await request(app)
      .delete(`/api/v1/auth/identities/${identityB.id}`)
      .set('Cookie', cookieA)
    expect(response.status).toBe(404)
  })
})

describe('PATCH /api/v1/auth/profile', () => {
  it('更新昵称并在 /me 生效', async () => {
    const cookie = await loginAndGetCookie(app, '13855550000')

    const response = await request(app)
      .patch('/api/v1/auth/profile')
      .set('Cookie', cookie)
      .send({ displayName: '图表设计师' })
    expect(response.status).toBe(200)

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    expect(me.body.data.user.displayName).toBe('图表设计师')
  })

  it('昵称超长返回 400', async () => {
    const cookie = await loginAndGetCookie(app, '13866660000')
    const response = await request(app)
      .patch('/api/v1/auth/profile')
      .set('Cookie', cookie)
      .send({ displayName: 'x'.repeat(25) })
    expect(response.status).toBe(400)
  })
})
