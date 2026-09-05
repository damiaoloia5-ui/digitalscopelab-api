import { describe, expect, it } from 'vitest'

import type { DiagramDocumentLegacy, ErEntityNode, ErFieldData } from './types'
import {
  deserializeDocument,
  parseLegacyDocument,
  safeParseLegacyDocument,
  serializeDocument,
} from './schema'
import { DocumentValidationError } from './types'
import { erModelToDocumentLegacy } from './er-to-document'
import { migrateRawDocument } from './migrate'

/** v1 schema（迁移源校验）+ 反序列化升级到 v2 */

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

function makeDocument(overrides: Partial<DiagramDocumentLegacy> = {}): DiagramDocumentLegacy {
  return {
    version: 1 as const,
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

describe('v1 schema（迁移源）校验', () => {
  it('合法 v1 文档通过', () => {
    const result = safeParseLegacyDocument(makeDocument())
    expect(result.ok).toBe(true)
  })

  it('节点 id 重复被拒绝', () => {
    const node: ErEntityNode = makeDocument().nodes[0] as ErEntityNode
    const result = safeParseLegacyDocument(makeDocument({ nodes: [node, { ...node }] }))
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(
        result.issues.some((issue: { message: string }) => issue.message.includes('重复')),
      ).toBe(true)
  })

  it('边引用不存在的节点被拒绝', () => {
    const result = safeParseLegacyDocument(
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
      expect(
        result.issues.some((issue: { message: string }) =>
          issue.message.includes('entity-missing'),
        ),
      ).toBe(true)
  })

  it('实体必须有字段（min 1）', () => {
    const result = safeParseLegacyDocument(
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

  it('parseLegacyDocument 抛 DocumentValidationError 且带字段路径', () => {
    expect(() => parseLegacyDocument({ hello: 'world' })).toThrow(DocumentValidationError)
  })
})

describe('deserializeDocument（任意版本 → v2）', () => {
  it('v2 输入恒等往返', () => {
    const v2 = deserializeDocument(JSON.stringify(makeDocument())) // v1 → v2
    const restored = deserializeDocument(JSON.stringify(v2))
    expect(restored.version).toBe(2)
    expect(restored).toEqual(v2)
  })

  it('非法 JSON 抛 DocumentValidationError', () => {
    expect(() => deserializeDocument('{oops')).toThrow(DocumentValidationError)
  })

  it('版本过高报可读错误', () => {
    expect(() => deserializeDocument(JSON.stringify({ version: 99 }))).toThrow(/高于当前程序支持/)
  })
})

describe('serializeDocument（v1/v2 通用）', () => {
  it('v1 文档可序列化（迁移管线）', () => {
    const text = serializeDocument(makeDocument())
    expect(typeof text).toBe('string')
    expect(migrateRawDocument(JSON.parse(text))).toMatchObject({ version: 2 })
  })

  it('legacy erModelToDocument 产物可序列化', () => {
    const legacy = erModelToDocumentLegacy({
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
    })
    expect(JSON.parse(serializeDocument(legacy)).version).toBe(1)
  })
})
