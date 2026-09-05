import { describe, expect, it } from 'vitest'

import { parseSqlToErModel } from '../sql'
import { erModelToDocumentLegacy } from './er-to-document'
import { parseLegacyDocument as parseDocumentV1, serializeDocument } from './schema'

import { migrateDocument, migrateRawDocument, SUPPORTED_INPUT_VERSIONS } from './migrate'
import { migrateV1ToV2, parseDocumentV2, safeParseDocumentV2 } from './schema-v2'
import type { DiagramDocumentV2 } from './semantics'
import { erSemanticOf } from './semantics'

const SQL = `
  CREATE TABLE dept (id BIGINT PRIMARY KEY, name VARCHAR(50) NOT NULL);
  CREATE TABLE emp (
    id BIGINT PRIMARY KEY,
    dept_id BIGINT NOT NULL,
    badge_no VARCHAR(32) NOT NULL UNIQUE,
    FOREIGN KEY (dept_id) REFERENCES dept (id)
  );
`

function buildV1() {
  return parseDocumentV1(erModelToDocumentLegacy(parseSqlToErModel(SQL).model, { name: '迁移源' }))
}

describe('migrateV1ToV2', () => {
  it('实体/字段/关系语义无损迁移，id 保持', () => {
    const v1 = buildV1()
    const v2 = migrateV1ToV2(v1)

    expect(v2.version).toBe(2)
    expect(erSemanticOf(v2).entities.map((entity) => entity.name)).toEqual(['dept', 'emp'])
    expect(erSemanticOf(v2).entities[0]?.fields[0]?.id).toBe(v1.nodes[0]?.data.fields[0]?.id)
    expect(erSemanticOf(v2).relations).toHaveLength(1)
    expect(erSemanticOf(v2).relations[0]).toMatchObject({
      sourceEntityId: 'entity-emp',
      targetEntityId: 'entity-dept',
      cardinality: '1:N',
      sourceParticipation: 'total',
      inferred: true,
    })
  })

  it('v1 坐标进入 relational 视图；Chen 视图为空待自动布局', () => {
    const v2 = migrateV1ToV2(buildV1())
    expect(Object.keys(v2.views.relational.positions)).toHaveLength(2)
    expect(v2.views.chen.positions).toEqual({})
    expect(v2.settings.notation).toBe('relational')
  })

  it('v2 结构通过 schema 校验（含超参一致性）', () => {
    const v2 = migrateV1ToV2(buildV1())
    expect(() => parseDocumentV2(v2)).not.toThrow()
  })

  it('迁移结果可再次序列化往返（云端长期保存）', () => {
    const v2 = migrateV1ToV2(buildV1())
    const restored = parseDocumentV2(JSON.parse(serializeV2(v2)))
    expect(restored).toEqual(v2)
  })
})

describe('migrateRawDocument / migrateDocument', () => {
  it('v1 JSON → 当前 v2（真实迁移而非恒等）', () => {
    const v1 = buildV1()
    const migrated = migrateRawDocument(JSON.parse(serializeDocument(v1)))
    expect((migrated as { version: number }).version).toBe(2)
    expect(() => parseDocumentV2(migrated)).not.toThrow()
  })

  it('migrateDocument 直接返回校验后的 v2 文档', () => {
    const v2 = migrateDocument(JSON.parse(serializeDocument(buildV1())))
    expect(erSemanticOf(v2).entities.length).toBe(2)
  })

  it('v2 输入恒等（无重复迁移）', () => {
    const v2 = migrateV1ToV2(buildV1())
    expect(migrateDocument(v2)).toEqual(v2)
  })

  it('未知版本报可读错误', () => {
    expect(() => migrateRawDocument({ version: 99 })).toThrow(/高于当前程序支持/)
    expect(() => migrateRawDocument({ version: 0 })).toThrow(/不支持从版本/)
    expect(() => migrateRawDocument({})).toThrow(/version/)
  })
})

describe('schema-v2 校验', () => {
  it('跨集合引用违规被拒绝', () => {
    const v2 = migrateV1ToV2(buildV1())
    const broken: DiagramDocumentV2 = JSON.parse(JSON.stringify(v2))
    erSemanticOf(broken).relations[0]!.sourceEntityId = 'missing-entity'
    const result = safeParseDocumentV2(broken)
    expect(result.ok).toBe(false)
  })

  it('复合关系两端字段数不匹配被拒绝', () => {
    const v2 = migrateV1ToV2(buildV1())
    const broken: DiagramDocumentV2 = JSON.parse(JSON.stringify(v2))
    erSemanticOf(broken).relations[0]!.sourceFieldIds = [
      'entity-emp--f-id',
      'entity-emp--f-dept_id',
    ]
    const result = safeParseDocumentV2(broken)
    expect(result.ok).toBe(false)
  })

  it('SUPPORTED_INPUT_VERSIONS = {1, 2}', () => {
    expect([...SUPPORTED_INPUT_VERSIONS].sort()).toEqual([1, 2])
  })
})

function serializeV2(document: DiagramDocumentV2): string {
  return JSON.stringify(document)
}
