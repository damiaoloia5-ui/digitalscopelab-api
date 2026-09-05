import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { resetMaintenanceCache } from '../src/middleware/runtime-guard'
import { loginAndGetCookie, resetDatabase } from './helpers'

/** 运行时防护：维护模式与 Origin 纵深校验 */

const app = createApp()

beforeEach(async () => {
  clearMockOutboxes()
  resetMaintenanceCache()
  await prisma.siteConfig.deleteMany()
  await resetDatabase()
})

describe('维护模式', () => {
  it('开启后业务端点 503，健康检查与管理端点豁免', async () => {
    // 先准备管理员会话（维护模式开启后无法再登录）
    const adminCookie = await loginAndGetCookie(app, '13812340001')
    const identity = await prisma.authIdentity.findUnique({
      where: { provider_identifier: { provider: 'PHONE', identifier: '13812340001' } },
    })
    if (identity !== null) {
      await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
    }

    await prisma.siteConfig.create({ data: { key: 'maintenanceMode', value: 'true' } })
    resetMaintenanceCache()

    expect((await request(app).get('/api/v1')).status).toBe(503)
    expect(
      (await request(app).post('/api/v1/auth/sms/send').send({ phone: '13812340000' })).status,
    ).toBe(503)
    expect((await request(app).get('/health')).status).toBe(200)
    expect((await request(app).get('/health/ready')).status).toBe(200)
    expect(
      (await request(app).get('/api/v1/admin/overview').set('Cookie', adminCookie)).status,
    ).toBe(200)

    // 关闭后恢复（缓存 30s TTL，测试直接重置）
    await prisma.siteConfig.update({ where: { key: 'maintenanceMode' }, data: { value: 'false' } })
    resetMaintenanceCache()
    expect((await request(app).get('/api/v1')).status).toBe(200)
  })
})

describe('Origin 纵深校验', () => {
  it('白名单外 Origin 的状态变更请求 403', async () => {
    const response = await request(app)
      .post('/api/v1/analytics/events')
      .set('Origin', 'https://evil.example')
      .send({ events: [{ type: 'page_view' }] })
    expect(response.status).toBe(403)
  })

  it('白名单内 Origin 与无 Origin（服务端调用）放行', async () => {
    const allowed = await request(app)
      .post('/api/v1/analytics/events')
      .set('Origin', 'http://localhost:5173')
      .send({ events: [{ type: 'page_view' }] })
    expect(allowed.status).toBe(200)

    const noOrigin = await request(app)
      .post('/api/v1/analytics/events')
      .send({ events: [{ type: 'page_view' }] })
    expect(noOrigin.status).toBe(200)
  })
})
