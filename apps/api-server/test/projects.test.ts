import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  erModelToDocument,
  parseSqlToErModel,
  serializeDocument,
} from '@digitalscopelab/diagram-core'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { loginAndGetCookie } from './helpers'

/** 云端项目与图表：CRUD、所有权、软删、文档校验 */

const app = createApp()

const SAMPLE_SQL = `
  CREATE TABLE users (id BIGINT PRIMARY KEY, name VARCHAR(50) NOT NULL);
  CREATE TABLE orders (
    id BIGINT PRIMARY KEY,
    user_id BIGINT,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );
`

async function resetDatabase(): Promise<void> {
  await prisma.diagram.deleteMany()
  await prisma.project.deleteMany()
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.authIdentity.deleteMany()
  await prisma.user.deleteMany()
}

async function setupUser(phone: string): Promise<string> {
  return loginAndGetCookie(app, phone)
}

async function createProject(cookie: string, name: string): Promise<string> {
  const response = await request(app).post('/api/v1/projects').set('Cookie', cookie).send({ name })
  expect(response.status).toBe(201)
  return response.body.data.id as string
}

/** 把 v2 样例转回 v1 历史结构（云端迁移兼容测试用） */
function toLegacyV1(document: {
  semantic: {
    entities: Array<{
      id: string
      name: string
      comment?: string
      fields: Array<Record<string, unknown>>
    }>
    relations: Array<{
      id: string
      sourceEntityId: string
      sourceFieldIds: string[]
      targetEntityId: string
      targetFieldIds: string[]
    }>
  }
}): Record<string, unknown> {
  return {
    version: 1,
    type: 'ER',
    nodes: document.semantic.entities.map((entity) => ({
      id: entity.id,
      kind: 'er-entity',
      position: { x: 0, y: 0 },
      data: { name: entity.name, fields: entity.fields },
    })),
    edges: document.semantic.relations.map((relation) => ({
      id: relation.id,
      kind: 'er-relation',
      source: { nodeId: relation.sourceEntityId, fieldIds: relation.sourceFieldIds },
      target: { nodeId: relation.targetEntityId, fieldIds: relation.targetFieldIds },
    })),
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: { direction: 'LR', snapToGrid: true },
    metadata: {
      name: 'v1',
      createdAt: '2026-09-05T00:00:00.000Z',
      updatedAt: '2026-09-05T00:00:00.000Z',
      source: 'cloud',
    },
  }
}

function sampleDocument(): Record<string, unknown> {
  return JSON.parse(
    serializeDocument(erModelToDocument(parseSqlToErModel(SAMPLE_SQL).model, { name: '用户订单' })),
  ) as Record<string, unknown>
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('项目 CRUD 与所有权', () => {
  it('未登录全部 401', async () => {
    expect((await request(app).get('/api/v1/projects')).status).toBe(401)
    expect((await request(app).post('/api/v1/projects').send({ name: 'x' })).status).toBe(401)
    expect((await request(app).delete('/api/v1/projects/any')).status).toBe(401)
  })

  it('创建 / 列表（分页与搜索）/ 重命名 / 删除', async () => {
    const cookie = await setupUser('13811110001')
    await createProject(cookie, '毕业设计')
    await createProject(cookie, '课程作业')
    await createProject(cookie, '实验报告')

    const list = await request(app).get('/api/v1/projects').set('Cookie', cookie)
    expect(list.status).toBe(200)
    expect(list.body.data.total).toBe(3)
    expect(list.body.data.items).toHaveLength(3)

    const searched = await request(app).get('/api/v1/projects?search=毕业').set('Cookie', cookie)
    expect(searched.body.data.total).toBe(1)
    expect(searched.body.data.items[0].name).toBe('毕业设计')

    const paged = await request(app).get('/api/v1/projects?page=2&pageSize=2').set('Cookie', cookie)
    expect(paged.body.data.items).toHaveLength(1)

    const projectId = list.body.data.items[0].id
    const renamed = await request(app)
      .patch(`/api/v1/projects/${projectId}`)
      .set('Cookie', cookie)
      .send({ name: '毕设数据库' })
    expect(renamed.status).toBe(200)
    expect(renamed.body.data.name).toBe('毕设数据库')

    const removed = await request(app).delete(`/api/v1/projects/${projectId}`).set('Cookie', cookie)
    expect(removed.status).toBe(200)
    const after = await request(app).get('/api/v1/projects').set('Cookie', cookie)
    expect(after.body.data.total).toBe(2)
  })

  it('越权访问他人项目一律 404（不泄露存在性）', async () => {
    const cookieA = await setupUser('13811110002')
    const cookieB = await setupUser('13811110003')
    const projectId = await createProject(cookieA, 'A 的项目')

    expect(
      (await request(app).get(`/api/v1/projects/${projectId}/diagrams`).set('Cookie', cookieB))
        .status,
    ).toBe(404)
    expect(
      (
        await request(app)
          .patch(`/api/v1/projects/${projectId}`)
          .set('Cookie', cookieB)
          .send({ name: 'hijack' })
      ).status,
    ).toBe(404)
    expect(
      (await request(app).delete(`/api/v1/projects/${projectId}`).set('Cookie', cookieB)).status,
    ).toBe(404)
  })
})

describe('图表 CRUD 与文档校验', () => {
  it('保存 / 读取 / 更新 / 删除，文档经校验往返一致', async () => {
    const cookie = await setupUser('13811110004')
    const projectId = await createProject(cookie, '选课系统')

    const created = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: '选课 ER 图', document: sampleDocument() })
    expect(created.status).toBe(201)
    expect(created.body.data.title).toBe('选课 ER 图')
    expect(created.body.data.version).toBe(2)
    const diagramId = created.body.data.id as string

    const loaded = await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)
    expect(loaded.status).toBe(200)
    expect(loaded.body.data.document.version).toBe(2)
    expect(loaded.body.data.document.semantic.entities).toHaveLength(2)
    expect(loaded.body.data.document.semantic.relations).toHaveLength(1)

    // 更新标题与文档（改名 + 增加一个表）
    const updated = await request(app)
      .patch(`/api/v1/diagrams/${diagramId}`)
      .set('Cookie', cookie)
      .send({ title: '选课系统 ER（新）', document: sampleDocument() })
    expect(updated.status).toBe(200)
    expect(updated.body.data.title).toBe('选课系统 ER（新）')

    // 项目内列表计数
    const list = await request(app)
      .get(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
    expect(list.body.data.items).toHaveLength(1)

    // 删除后读取 404
    expect(
      (await request(app).delete(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)).status,
    ).toBe(200)
    expect(
      (await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)).status,
    ).toBe(404)
  })

  it('非法文档结构被边界拒绝（400）', async () => {
    const cookie = await setupUser('13811110005')
    const projectId = await createProject(cookie, '非法测试')

    const bad = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: 'x', document: { hello: 'world' } })
    expect(bad.status).toBe(400)

    expect(bad.body.error.code).toBe('VALIDATION_ERROR')

    // 关系引用不存在的实体 → 400
    const document = sampleDocument() as Parameters<typeof toLegacyV1>[0]
    const badEdge = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({
        title: 'x',
        document: {
          ...document,
          semantic: {
            ...document.semantic,
            relations: [
              ...document.semantic.relations,
              {
                id: 'relation-x',
                sourceEntityId: 'entity-missing',
                sourceFieldIds: ['entity-orders--f-user_id'],
                targetEntityId: 'entity-users',
                targetFieldIds: ['entity-users--f-id'],
                cardinality: '1:N',
                sourceParticipation: 'partial',
                targetParticipation: 'partial',
                inferred: true,
                attributeFieldIds: [],
              },
            ],
          },
        },
      })
    expect(badEdge.status).toBe(400)

    // v1 历史结构经迁移合法（云端兼容）
    const legacy = toLegacyV1(sampleDocument() as Parameters<typeof toLegacyV1>[0])
    const legacySaved = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: '历史 v1', document: legacy })
    expect(legacySaved.status).toBe(201)
    expect(legacySaved.body.data.version).toBe(2)
    expect(legacySaved.body.data.document.semantic.entities).toHaveLength(2)
  })

  it('他人图表 404', async () => {
    const cookieA = await setupUser('13811110006')
    const cookieB = await setupUser('13811110007')
    const projectId = await createProject(cookieA, 'A')
    const created = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookieA)
      .send({ title: 'd', document: sampleDocument() })
    const diagramId = created.body.data.id as string

    expect(
      (await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookieB)).status,
    ).toBe(404)
    expect(
      (
        await request(app)
          .patch(`/api/v1/diagrams/${diagramId}`)
          .set('Cookie', cookieB)
          .send({ title: 'steal' })
      ).status,
    ).toBe(404)
  })

  it('删除项目连带软删图表', async () => {
    const cookie = await setupUser('13811110008')
    const projectId = await createProject(cookie, '连带')
    const created = await request(app)
      .post(`/api/v1/projects/${projectId}/diagrams`)
      .set('Cookie', cookie)
      .send({ title: 'd', document: sampleDocument() })
    const diagramId = created.body.data.id as string

    await request(app).delete(`/api/v1/projects/${projectId}`).set('Cookie', cookie)
    expect(
      (await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)).status,
    ).toBe(404)
    expect((await request(app).get('/api/v1/projects').set('Cookie', cookie)).body.data.total).toBe(
      0,
    )
  })
})
