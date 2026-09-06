import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../src/app'
import { logger } from '../src/lib/logger'
import { loginAndGetCookie, resetDatabase } from './helpers'

/** 日志隐私（G3 / 审计 H20）：管理端搜索等 query 不得把 PII 原文写进日志 */

const app = createApp()
const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined)

beforeEach(async () => {
  await resetDatabase()
  infoSpy.mockClear()
})

describe('请求日志 query 脱敏', () => {
  it('?search=13800138000 日志不得包含手机号原文', async () => {
    const cookie = await loginAndGetCookie(app, '13901012001')
    await request(app)
      .get('/api/v1/admin/users')
      .query({ search: '13800138000' })
      .set('Cookie', cookie)

    const logged = infoSpy.mock.calls.map((call) => JSON.stringify(call)).join('\n')
    expect(logged).not.toContain('13800138000')
    expect(logged).toContain('searchPresent')
  })

  it('?search=test@example.com 不得包含完整 Email 原文', async () => {
    const cookie = await loginAndGetCookie(app, '13901012002')
    await request(app)
      .get('/api/v1/admin/users')
      .query({ search: 'test@example.com' })
      .set('Cookie', cookie)

    const logged = infoSpy.mock.calls.map((call) => JSON.stringify(call)).join('\n')
    expect(logged).not.toContain('test@example.com')
  })

  it('?phone=13800138000 键名命中敏感模式 → [REDACTED]', async () => {
    await request(app).get('/api/v1/health/ready').query({ phone: '13800138000' })
    const logged = infoSpy.mock.calls.map((call) => JSON.stringify(call)).join('\n')
    expect(logged).not.toContain('13800138000')
  })
})
