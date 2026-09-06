import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { prisma } from '../src/lib/prisma'
import { createApp } from '../src/app'
import { loginAndGetCookie, resetDatabase } from './helpers'

/**
 * 云端读取兼容（G3 / 审计 M28）：getDiagram 统一 deserializeDocument——
 * v1 ER / 旧 v2 ER（无 kind）/ v0.11 sequence graph 均在服务端升级为当前文档；
 * 损坏数据返回明确 400 而非任意 JSON。GET 不回写数据库（读取即兼容，不迁移存储）。
 */

const app = createApp()

const V1_ER = {
  version: 1,
  type: 'ER',
  nodes: [
    {
      id: 'e1',
      kind: 'er-entity',
      position: { x: 0, y: 0 },
      data: {
        name: 'user',
        fields: [
          {
            id: 'f1',
            name: 'id',
            type: 'INTEGER',
            nullable: false,
            primaryKey: true,
            unique: true,
            autoIncrement: true,
          },
        ],
      },
    },
  ],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  settings: { direction: 'LR', snapToGrid: true },
  metadata: {
    name: 'v1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
}

const V2_ER_NO_KIND = {
  version: 2,
  type: 'ER',
  semantic: {
    entities: [
      {
        id: 'e1',
        name: 'user',
        weak: false,
        fields: [
          {
            id: 'f1',
            name: 'id',
            type: 'INTEGER',
            nullable: false,
            primaryKey: true,
            unique: true,
            autoIncrement: false,
            attributeKind: 'normal',
          },
        ],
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
    name: 'v2-legacy',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    source: 'manual',
  },
}

const V011_SEQUENCE_GRAPH = {
  version: 2,
  type: 'UML_SEQUENCE',
  semantic: {
    kind: 'graph',
    elements: [
      { id: 'a', kind: 'participant', data: { name: 'A' } },
      { id: 'b', kind: 'participant', data: { name: 'B' } },
    ],
    connections: [
      {
        id: 'm1',
        kind: 'message',
        sourceElementId: 'a',
        targetElementId: 'b',
        data: { label: 'hi', order: 0 },
      },
    ],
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
    name: 'v011-seq',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    source: 'manual',
  },
}

async function seedProjectWithRawDocument(
  phone: string,
  title: string,
  rawDocument: string,
): Promise<{ cookie: string; diagramId: string }> {
  const cookie = await loginAndGetCookie(app, phone)
  const project = await request(app)
    .post('/api/v1/projects')
    .set('Cookie', cookie)
    .send({ name: 'P' })
  const projectId = project.body.data.id as string
  // 直接落库绕过写入校验，模拟历史版本数据
  const diagram = await prisma.diagram.create({
    data: {
      projectId,
      title,
      type: 'ER',
      document: rawDocument,
      version: 1,
    },
  })
  return { cookie, diagramId: diagram.id }
}

beforeEach(async () => {
  await resetDatabase()
})

describe('getDiagram 读取兼容（服务端 deserialize）', () => {
  it('v1 ER 文档读取时升级为当前版本', async () => {
    const { cookie, diagramId } = await seedProjectWithRawDocument(
      '13901013001',
      'v1',
      JSON.stringify(V1_ER),
    )
    const response = await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)
    expect(response.status).toBe(200)
    expect(response.body.data.document.version).toBe(2)
    expect(response.body.data.document.semantic.kind).toBe('er')
  })

  it('旧 v2 ER（无 kind）读取时注入判别字段', async () => {
    const { cookie, diagramId } = await seedProjectWithRawDocument(
      '13901013002',
      'v2-legacy',
      JSON.stringify(V2_ER_NO_KIND),
    )
    const response = await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)
    expect(response.status).toBe(200)
    expect(response.body.data.document.semantic.kind).toBe('er')
  })

  it('v0.11 sequence graph 读取时升级为专用语义', async () => {
    const { cookie, diagramId } = await seedProjectWithRawDocument(
      '13901013003',
      'seq',
      JSON.stringify(V011_SEQUENCE_GRAPH),
    )
    const response = await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)
    expect(response.status).toBe(200)
    expect(response.body.data.document.semantic.kind).toBe('sequence')
  })

  it('损坏数据返回明确 400 而非任意 JSON', async () => {
    const { cookie, diagramId } = await seedProjectWithRawDocument(
      '13901013004',
      'broken',
      '{ this is not json',
    )
    const response = await request(app).get(`/api/v1/diagrams/${diagramId}`).set('Cookie', cookie)
    expect(response.status).toBe(400)
    expect(response.body.error?.message ?? '').toMatch(/无法解析|损坏|更高版本/)
  })

  it('GET 不回写：读取后数据库原文保持不变（读取即兼容，不迁移存储）', async () => {
    const seeded = await seedProjectWithRawDocument(
      '13901013005',
      'v1-again',
      JSON.stringify(V1_ER),
    )
    const before = await prisma.diagram.findUnique({ where: { id: seeded.diagramId } })
    await request(app).get(`/api/v1/diagrams/${seeded.diagramId}`).set('Cookie', seeded.cookie)
    const after = await prisma.diagram.findUnique({ where: { id: seeded.diagramId } })
    expect(after?.document).toBe(before?.document)
  })
})
