import { describe, expect, it } from 'vitest'
import { erSemanticOf } from './semantics'

import { parseSqlToErModel } from '../sql'

import { erModelToDocument, erModelToDocumentLegacy } from './er-to-document'
import { parseDocumentV2 } from './schema-v2'

const SQL = `
  CREATE TABLE dept (id BIGINT PRIMARY KEY, name VARCHAR(50) NOT NULL);
  CREATE TABLE emp (
    id BIGINT PRIMARY KEY,
    dept_id BIGINT,
    CONSTRAINT fk FOREIGN KEY (dept_id) REFERENCES dept (id) ON DELETE SET NULL
  );
`

describe('erModelToDocumentLegacy（v1，迁移源）', () => {
  it('保持 v1 结构与稳定 id', () => {
    const legacy = erModelToDocumentLegacy(parseSqlToErModel(SQL).model, { name: '组织架构' })
    expect(legacy.version).toBe(1)
    expect(legacy.nodes.map((node: { data: { name: string } }) => node.data.name)).toEqual([
      'dept',
      'emp',
    ])
    expect(legacy.nodes[0]?.id).toBe('entity-dept')
  })
})

describe('erModelToDocument（v2 主入口）', () => {
  const document = erModelToDocument(parseSqlToErModel(SQL).model, { name: '组织架构' })

  it('产出的文档通过 v2 校验', () => {
    expect(() => parseDocumentV2(document)).not.toThrow()
  })

  it('语义实体与字段完整、id 唯一稳定', () => {
    expect(erSemanticOf(document).entities.map((entity) => entity.name)).toEqual(['dept', 'emp'])
    const ids = erSemanticOf(document).entities.map((entity) => entity.id)
    expect(new Set(ids).size).toBe(ids.length)

    const emp = erSemanticOf(document).entities[1]
    const deptIdField = emp?.fields.find((field) => field.name === 'dept_id')
    expect(deptIdField?.id).toBe('entity-emp--f-dept_id')
  })

  it('关系语义来自 SQL 推断（cardinality/participation/inferred）', () => {
    const relation = erSemanticOf(document).relations[0]
    expect(relation).toMatchObject({
      sourceEntityId: 'entity-emp',
      sourceFieldIds: ['entity-emp--f-dept_id'],
      targetEntityId: 'entity-dept',
      targetFieldIds: ['entity-dept--f-id'],
      cardinality: '1:N',
      sourceParticipation: 'partial', // dept_id 可空
      inferred: true,
    })
  })

  it('relational 视图有网格初始位，Chen 视图为空待布局', () => {
    expect(Object.keys(document.views.relational.positions)).toHaveLength(2)
    expect(document.views.chen.positions).toEqual({})
  })

  it('自引用关系正确', () => {
    const doc2 = erModelToDocument(
      parseSqlToErModel(
        `CREATE TABLE emp (id BIGINT PRIMARY KEY, manager_id BIGINT, FOREIGN KEY (manager_id) REFERENCES emp (id))`,
      ).model,
    )
    const relation = erSemanticOf(doc2).relations[0]
    expect(relation?.sourceEntityId).toBe(relation?.targetEntityId)
    expect(() => parseDocumentV2(doc2)).not.toThrow()
  })
})
