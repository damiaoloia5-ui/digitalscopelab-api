import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/auth.providers'
import { extractSessionCookie, resetDatabase } from './helpers'

/** 事件采集：游客/登录上报、校验、admin 聚合 */

const app = createApp()

beforeEach(async () => {
  clearMockOutboxes()
  await prisma.analyticsEvent.deleteMany()
  await resetDatabase()
})

describe('POST /api/v1/analytics/events', () => {
  it('游客可批量上报并写入', async () => {
    const response = await request(app)
      .post('/api/v1/analytics/events')
      .send({
        events: [
          { type: 'page_view', visitorId: 'visitor-abc-123456' },
          { type: 'diagram_generated', props: { entities: 4 }, visitorId: 'visitor-abc-123456' },
        ],
      })
    expect(response.status).toBe(200)
    expect(response.body.data.accepted).toBe(2)
    expect(await prisma.analyticsEvent.count()).toBe(2)
  })

  it('未知事件类型 400', async () => {
    const response = await request(app)
      .post('/api/v1/analytics/events')
      .send({ events: [{ type: 'do_something_evil' }] })
    expect(response.status).toBe(400)
  })

  it('空批次 400；超过 20 条 400', async () => {
    expect((await request(app).post('/api/v1/analytics/events').send({ events: [] })).status).toBe(
      400,
    )
    const tooMany = Array.from({ length: 21 }, () => ({ type: 'page_view' }))
    expect(
      (await request(app).post('/api/v1/analytics/events').send({ events: tooMany })).status,
    ).toBe(400)
  })
})

describe('GET /api/v1/admin/analytics', () => {
  it('按日聚合并要求管理员', async () => {
    // 普通用户 403
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13844440001' })
    const login = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13844440001', code: await code('13844440001') })
    const cookie = extractSessionCookie(login.headers)
    expect((await request(app).get('/api/v1/admin/analytics').set('Cookie', cookie)).status).toBe(
      403,
    )

    await prisma.user.updateMany({ where: { role: 'USER' }, data: { role: 'ADMIN' } })
    await request(app)
      .post('/api/v1/analytics/events')
      .send({ events: [{ type: 'page_view' }, { type: 'page_view' }, { type: 'export_png' }] })

    const response = await request(app).get('/api/v1/admin/analytics?days=7').set('Cookie', cookie)
    expect(response.status).toBe(200)
    expect(response.body.data.totals.page_view).toBe(2)
    expect(response.body.data.totals.export_png).toBe(1)
    expect(response.body.data.days).toHaveLength(7)
  })
})

async function code(phone: string): Promise<string> {
  const { mockSmsProvider } = await import('../src/modules/auth/auth.providers')
  for (let index = mockSmsProvider.outbox.length - 1; index >= 0; index -= 1) {
    const message = mockSmsProvider.outbox[index]
    if (message !== undefined && message.target === phone) return message.code
  }
  throw new Error('no code')
}
