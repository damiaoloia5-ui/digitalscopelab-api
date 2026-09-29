import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/** Admin Logs 分页+过滤（P3-1 闭环）：cursor 延续 + product/action 组合 + 边界 */

const app = createApp()

async function reset(): Promise<void> {
  await resetPlatformDatabase()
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

async function seedLogs(n: number): Promise<void> {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' } })
  if (admin === null) throw new Error('no admin user for seed')
  for (let i = 0; i < n; i += 1) {
    await prisma.adminActionLog.create({
      data: {
        adminId: admin.id,
        product: i % 2 === 0 ? 'blog' : 'main',
        action: i % 3 === 0 ? 'post.publish' : 'post.update',
        targetType: 'post',
        targetId: `post-${i}`,
        detail: `seed log ${i}`,
      },
    })
  }
}

async function logs(cookie: string, query = '') {
  return request(app).get(`/api/v1/admin/logs${query}`).set('Cookie', cookie)
}

describe('GET /admin/logs 分页+过滤（P3-1）', () => {
  beforeEach(async () => {
    clearMockOutboxes()
    await reset()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('无过滤：默认 50 条 + total + nextCursor 确定性延续', async () => {
    const cookie = await loginAdmin('13833333401')
    await seedLogs(55)
    const first = await logs(cookie)
    expect(first.status).toBe(200)
    const data = first.body.data as { items: unknown[]; nextCursor: string | null; total: number }
    expect(data.items).toHaveLength(50)
    expect(data.total).toBe(55)
    expect(data.nextCursor).not.toBeNull()

    const second = await logs(cookie, `?before=${encodeURIComponent(data.nextCursor!)}`)
    expect(second.status).toBe(200)
    const page2 = second.body.data as { items: unknown[]; nextCursor: string | null }
    expect(page2.items).toHaveLength(5)
    expect(page2.nextCursor).toBeNull()
  })

  it('product 过滤：仅返回匹配产品', async () => {
    const cookie = await loginAdmin('13833333401')
    await seedLogs(10)
    const res = await logs(cookie, '?product=blog&pageSize=100')
    expect(res.status).toBe(200)
    const data = res.body.data as { items: Array<{ product: string }>; total: number }
    expect(data.items.length).toBe(5)
    expect(data.total).toBe(5)
    for (const item of data.items) expect(item.product).toBe('blog')
  })

  it('action 过滤：仅返回匹配动作', async () => {
    const cookie = await loginAdmin('13833333401')
    await seedLogs(9)
    const res = await logs(cookie, '?action=post.publish&pageSize=100')
    expect(res.status).toBe(200)
    const data = res.body.data as { items: Array<{ action: string }>; total: number }
    expect(data.items.length).toBeGreaterThan(0)
    for (const item of data.items) expect(item.action).toBe('post.publish')
  })

  it('组合过滤：product + action 交集', async () => {
    const cookie = await loginAdmin('13833333401')
    await seedLogs(12)
    const res = await logs(cookie, '?product=main&action=post.update&pageSize=100')
    expect(res.status).toBe(200)
    const data = res.body.data as {
      items: Array<{ product: string; action: string }>
      total: number
    }
    for (const item of data.items) {
      expect(item.product).toBe('main')
      expect(item.action).toBe('post.update')
    }
  })

  it('空页：before 早于全部记录 → 空数组+null cursor', async () => {
    const cookie = await loginAdmin('13833333401')
    await seedLogs(3)
    const res = await logs(cookie, '?before=2020-01-01T00:00:00.000Z')
    expect(res.status).toBe(200)
    const data = res.body.data as { items: unknown[]; nextCursor: string | null }
    expect(data.items).toHaveLength(0)
    expect(data.nextCursor).toBeNull()
  })

  it('无效查询：pageSize=0 → 400', async () => {
    const cookie = await loginAdmin('13833333401')
    const res = await logs(cookie, '?pageSize=0')
    expect(res.status).toBe(400)
  })

  it('无效查询：pageSize=999 → 400（max 100）', async () => {
    const cookie = await loginAdmin('13833333401')
    const res = await logs(cookie, '?pageSize=999')
    expect(res.status).toBe(400)
  })

  it('未登录 → 401', async () => {
    const res = await request(app).get('/api/v1/admin/logs')
    expect(res.status).toBe(401)
  })
})
