import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { loginAndGetCookie } from './helpers'

/** Phase 2 契约：产品命名空间别名 + 审计 product 维度（ADR-022） */

const app = createApp()

async function resetDatabase(): Promise<void> {
  await prisma.adminActionLog.deleteMany()
  await prisma.siteConfig.deleteMany()
  await prisma.diagram.deleteMany()
  await prisma.project.deleteMany()
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.authIdentity.deleteMany()
  await prisma.user.deleteMany()
}

async function loginAdmin(phone: string): Promise<string> {
  const cookie = await loginAndGetCookie(app, phone)
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  return cookie
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('产品命名空间 /api/v1/admin/diagram/*（与旧路径同构）', () => {
  it('匿名 → 401；普通用户 → 403', async () => {
    const anonymous = await request(app).get('/api/v1/admin/diagram/projects')
    expect(anonymous.status).toBe(401)

    const userCookie = await loginAndGetCookie(app, '13822220101')
    const forbidden = await request(app)
      .get('/api/v1/admin/diagram/projects')
      .set('Cookie', userCookie)
    expect(forbidden.status).toBe(403)
    expect(forbidden.body.error.code).toBe('AUTHORIZATION_ERROR')
  })

  it('管理员 → 200，且响应体与旧路径一致；no-store 生效', async () => {
    const cookie = await loginAdmin('13822220102')

    const [namespaced, legacy] = await Promise.all([
      request(app).get('/api/v1/admin/diagram/projects').set('Cookie', cookie),
      request(app).get('/api/v1/admin/projects').set('Cookie', cookie),
    ])
    expect(namespaced.status).toBe(200)
    expect(namespaced.headers['cache-control']).toBe('no-store')
    expect(namespaced.body.data).toEqual(legacy.body.data)

    const analytics = await request(app)
      .get('/api/v1/admin/diagram/analytics?days=7')
      .set('Cookie', cookie)
    expect(analytics.status).toBe(200)
    expect(analytics.body.data.days).toHaveLength(7)
  })
})

describe('审计 product 维度', () => {
  it('平台写操作入库 product=platform；列表接口返回 product 字段', async () => {
    const cookie = await loginAdmin('13822220103')

    const put = await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ siteNotice: 'audit-product-test' })
    expect(put.status).toBe(200)

    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    expect(logs.status).toBe(200)
    const items = logs.body.data.items as Array<{ product: string; action: string }>
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]?.action).toBe('config.update')
    expect(items[0]?.product).toBe('platform')
  })
})
