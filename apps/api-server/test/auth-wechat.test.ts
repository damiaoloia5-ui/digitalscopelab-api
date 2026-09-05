import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import type { WechatBindPollData, WechatQrData } from '@digitalscopelab/types'

import { createApp } from '../src/app'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { extractSessionCookie, loginAndGetCookie, resetDatabase } from './helpers'

/** 微信扫码（Mock Provider 全链路）：登录与绑定 */

const app = createApp()

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

async function createLoginTicket(): Promise<WechatQrData> {
  const response = await request(app).post('/api/v1/auth/wechat/qrcode')
  expect(response.status).toBe(200)
  expect(response.body.data.mock).toBe(true)
  return response.body.data as WechatQrData
}

async function confirmTicket(ticket: string): Promise<void> {
  const response = await request(app).post('/api/v1/auth/wechat/mock/confirm').send({ ticket })
  expect(response.status).toBe(200)
  expect(response.body.data.confirmed).toBe(true)
}

describe('微信扫码登录（Mock）', () => {
  it('完整链路：取票 → pending → 模拟确认 → confirmed 并建立会话', async () => {
    const qr = await createLoginTicket()

    const pending = await request(app).post('/api/v1/auth/wechat/poll').send({ ticket: qr.ticket })
    expect(pending.status).toBe(200)
    expect(pending.body.data).toEqual({ status: 'pending' })

    await confirmTicket(qr.ticket)

    const confirmed = await request(app)
      .post('/api/v1/auth/wechat/poll')
      .send({ ticket: qr.ticket })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.data.status).toBe('confirmed')
    expect(confirmed.body.data.user.displayName).toMatch(/^微信用户/)
    expect(confirmed.body.data.identities).toHaveLength(1)
    expect(confirmed.body.data.identities[0].provider).toBe('WECHAT')
    // openid 不出现在响应中（脱敏）
    expect(confirmed.text).not.toContain('mock-openid-')

    const cookie = extractSessionCookie(confirmed.headers)
    expect(cookie).toMatch(/^dsl_session=/)

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    expect(me.status).toBe(200)
    expect(me.body.data.identities[0].provider).toBe('WECHAT')
  })

  it('无效票据返回 401', async () => {
    const response = await request(app)
      .post('/api/v1/auth/wechat/poll')
      .send({ ticket: 'definitely-not-a-real-ticket-00' })
    expect(response.status).toBe(401)
  })
})

describe('微信绑定（Mock）', () => {
  it('登录用户绑定微信，身份附加到当前账户', async () => {
    const cookie = await loginAndGetCookie(app, '13911112222')

    const qrResponse = await request(app)
      .post('/api/v1/auth/wechat/bind/qrcode')
      .set('Cookie', cookie)
    expect(qrResponse.status).toBe(200)
    const qr = qrResponse.body.data as WechatQrData

    await confirmTicket(qr.ticket)

    const poll = await request(app)
      .post('/api/v1/auth/wechat/bind/poll')
      .set('Cookie', cookie)
      .send({ ticket: qr.ticket })
    const data = poll.body.data as WechatBindPollData
    expect(data.status).toBe('bound')

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie)
    expect(me.body.data.identities.map((item: { provider: string }) => item.provider)).toEqual(
      expect.arrayContaining(['PHONE', 'WECHAT']),
    )
  })

  it('未登录不能发起绑定票据', async () => {
    const response = await request(app).post('/api/v1/auth/wechat/bind/qrcode')
    expect(response.status).toBe(401)
  })
})
