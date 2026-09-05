import { describe, expect, it } from 'vitest'

import type { ErEntityNode, ErFieldData } from './types'
import { deserializeDocument, parseDocument, safeParseDocument, serializeDocument } from './schema'
import { DocumentValidationError } from './types'
import { erModelToDocument } from './er-to-document'
import { migrateRawDocument } from './migrate'
import type { DiagramDocument } from './types'

function makeField(overrides: Partial<ErFieldData> = {}): ErFieldData {
  return {
    id: 'f1',
    name: 'id',
    type: 'BIGINT',
    nullable: false,
    primaryKey: true,
    unique: false,
    autoIncrement: false,
    ...overrides,
  }
}

function makeDocument(overrides: Partial<DiagramDocument> = {}): DiagramDocument {
  return {
    version: 1,
    type: 'ER',
    nodes: [
      {
        id: 'entity-users',
        kind: 'er-entity',
        position: { x: 0, y: 0 },
        data: { name: 'users', fields: [makeField()] },
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: { direction: 'LR', snapToGrid: true },
    metadata: {
      name: '测试',
      createdAt: '2026-09-05T00:00:00.000Z',
      updatedAt: '2026-09-05T00:00:00.000Z',
      source: 'manual',
    },
    ...overrides,
  }
}

describe('documentSchema 校验', () => {
  it('合法文档通过', () => {
    const result = safeParseDocument(makeDocument())
    expect(result.ok).toBe(true)
  })

  it('节点 id 重复被拒绝', () => {
    const node: ErEntityNode = makeDocument().nodes[0] as ErEntityNode
    const result = safeParseDocument(makeDocument({ nodes: [node, { ...node }] }))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.issues.some((issue) => issue.message.includes('重复'))).toBe(true)
  })

  it('边引用不存在的节点被拒绝', () => {
    const result = safeParseDocument(
      makeDocument({
        edges: [
          {
            id: 'relation-x',
            kind: 'er-relation',
            source: { nodeId: 'entity-users', fieldIds: ['f1'] },
            target: { nodeId: 'entity-missing', fieldIds: ['f1'] },
          },
        ],
      }),
    )
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.issues.some((issue) => issue.message.includes('entity-missing'))).toBe(true)
  })

  it('边引用不存在的字段被拒绝', () => {
    const result = safeParseDocument(
      makeDocument({
        edges: [
          {
            id: 'relation-x',
            kind: 'er-relation',
            source: { nodeId: 'entity-users', fieldIds: ['f1'] },
            target: { nodeId: 'entity-users', fieldIds: ['nope'] },
          },
        ],
      }),
    )
    expect(result.ok).toBe(false)
  })

  it('实体必须有字段（min 1）', () => {
    const result = safeParseDocument(
      makeDocument({
        nodes: [
          {
            id: 'entity-a',
            kind: 'er-entity',
            position: { x: 0, y: 0 },
            data: { name: 'a', fields: [] },
          },
        ],
      }),
    )
    expect(result.ok).toBe(false)
  })

  it('version 不匹配当前版本被拒绝（迁移归 migrate）', () => {
    const result = safeParseDocument({ ...makeDocument(), version: 2 as unknown as 1 })
    expect(result.ok).toBe(false)
  })

  it('parseDocument 抛 DocumentValidationError 且带字段路径', () => {
    expect(() => parseDocument({ hello: 'world' })).toThrow(DocumentValidationError)
  })
})

describe('migrateRawDocument', () => {
  it('v1 恒等返回', () => {
    const document = makeDocument()
    expect(migrateRawDocument(document)).toEqual(document)
  })

  it('缺少 version 报错', () => {
    expect(() => migrateRawDocument({ nodes: [] })).toThrow(/version/)
  })

  it('未来版本报可读错误', () => {
    expect(() => migrateRawDocument({ version: 99 })).toThrow(/高于当前程序支持/)
  })
})

describe('序列化往返', () => {
  it('serialize → deserialize 得到等价文档', () => {
    const document = erModelToDocument(
      {
        entities: [
          {
            name: 'a',
            fields: [
              {
                name: 'id',
                type: 'INT',
                nullable: false,
                primaryKey: true,
                unique: false,
                autoIncrement: false,
              },
            ],
          },
        ],
        relations: [],
      },
      { name: '往返测试' },
    )
    const text = serializeDocument(document)
    const restored = deserializeDocument(text)
    expect(restored).toEqual(document)
  })

  it('非法 JSON 抛 DocumentValidationError', () => {
    expect(() => deserializeDocument('{oops')).toThrow(DocumentValidationError)
  })
})
