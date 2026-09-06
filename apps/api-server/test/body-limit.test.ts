import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { loginAndGetCookie, resetDatabase } from './helpers'

/**
 * 请求体三层链（G2 / 审计 B4）：
 *   Nginx client_max_body_size 3m >= Express BODY_LIMIT 3mb >= 业务文档 2MiB
 * 集成测试覆盖 Express 与业务两层；Nginx 层由部署配置与冒烟脚本保障。
 */

const app = createApp()

beforeEach(async () => {
  await resetDatabase()
})

/** 构造合法 ER 文档（填充字段把 JSON 撑到目标字节量） */
function erDocumentOf(targetBytes: number): Record<string, unknown> {
  const filler = 'x'.repeat(Math.max(0, targetBytes))
  return {
    version: 2,
    type: 'ER',
    semantic: {
      kind: 'er',
      entities: [
        {
          id: 'e1',
          name: 'big',
          fields: [
            {
              id: 'f1',
              name: 'pad',
              type: filler,
              nullable: true,
              primaryKey: false,
              unique: false,
              autoIncrement: false,
              attributeKind: 'normal',
            },
          ],
          weak: false,
        },
      ],
      relations: [],
      junctionPolicy: 'auto',
      junctionOverrides: {},
    },
    views: {
      relational: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
      chen: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
    },
    settings: {
      direction: 'LR',
      snapToGrid: true,
      notation: 'relational',
      chen: { direction: 'LR', attributeSpread: 1 },
    },
    metadata: {
      name: '大文档',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: 'manual',
    },
  }
}

describe('请求体三层链（业务 2MiB / Express 3mb）', () => {
  it.each([
    ['900KB', 900 * 1024],
    ['约 1.5MB', 1536 * 1024],
    ['接近 2MiB', 2 * 1024 * 1024 - 4096],
  ])('%s 文档保存成功', async (_label, bytes) => {
    const cookie = await loginAndGetCookie(app, '13901001001')
    const project = await request(app)
      .post('/api/v1/projects')
      .set('Cookie', cookie)
      .send({ name: 'P' })
    const projectId = project.body.data.id as string

    const response = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: '大图', document: erDocumentOf(bytes) })

    expect(response.status).toBe(201)
    expect(response.body.success).toBe(true)
  })

  it('超过业务限制（2MiB + 合理余量）→ 业务层明确错误（非 413/500）', async () => {
    const cookie = await loginAndGetCookie(app, '13901001002')
    const project = await request(app)
      .post('/api/v1/projects')
      .set('Cookie', cookie)
      .send({ name: 'P' })
    const projectId = project.body.data.id as string

    const response = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: '超限', document: erDocumentOf(2 * 1024 * 1024 + 64 * 1024) })

    expect([400, 413]).toContain(response.status)
    expect(response.status).not.toBe(500)
    expect(response.body.error?.message ?? '').toMatch(/过大|超过/)
  })

  it('超过 Express 硬限制（4MB）→ 413（body-parser 错误正确映射，非 500）', async () => {
    const cookie = await loginAndGetCookie(app, '13901001003')

    const response = await request(app)
      .post('/api/v1/projects')
      .set('Cookie', cookie)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ name: 'P', pad: 'x'.repeat(4 * 1024 * 1024) }))

    expect(response.status).toBe(413)
    expect(response.body.error?.message ?? '').toMatch(/大小上限/)
  })
})
