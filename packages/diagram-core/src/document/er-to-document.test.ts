import { describe, expect, it } from 'vitest'

import { parseSqlToErModel } from '../sql'

import { erModelToDocument } from './er-to-document'
import { parseDocument } from './schema'

const SQL = `
  CREATE TABLE dept (id BIGINT PRIMARY KEY, name VARCHAR(50) NOT NULL);
  CREATE TABLE emp (
    id BIGINT PRIMARY KEY,
    dept_id BIGINT,
    CONSTRAINT fk FOREIGN KEY (dept_id) REFERENCES dept (id) ON DELETE SET NULL
  );
`

describe('erModelToDocument', () => {
  const result = parseSqlToErModel(SQL)
  const document = erModelToDocument(result.model, { name: '组织架构' })

  it('产出的文档通过 schema 校验', () => {
    expect(() => parseDocument(document)).not.toThrow()
  })

  it('实体与字段完整、id 唯一且稳定', () => {
    expect(document.nodes.map((node) => node.data.name)).toEqual(['dept', 'emp'])
    const ids = document.nodes.map((node) => node.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids[0]).toBe('entity-dept')

    const emp = document.nodes[1]
    const deptIdField = emp?.data.fields.find((field) => field.name === 'dept_id')
    expect(deptIdField?.id).toBe('entity-emp--f-dept_id')
  })

  it('同名实体自动去重 id', () => {
    const doc2 = erModelToDocument({
      entities: [
        {
          name: 't',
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
        {
          name: 't',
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
    expect(doc2.nodes.map((node) => node.id)).toEqual(['entity-t', 'entity-t-2'])
    expect(() => parseDocument(doc2)).not.toThrow()
  })

  it('关系解析为边并回填字段外键指向', () => {
    expect(document.edges).toHaveLength(1)
    const edge = document.edges[0]
    expect(edge?.source).toEqual({ nodeId: 'entity-emp', fieldIds: ['entity-emp--f-dept_id'] })
    expect(edge?.target).toEqual({ nodeId: 'entity-dept', fieldIds: ['entity-dept--f-id'] })
    expect(edge?.onDelete).toBe('SET NULL')

    const emp = document.nodes[1]
    const deptIdField = emp?.data.fields.find((field) => field.name === 'dept_id')
    expect(deptIdField?.foreignKey).toMatchObject({
      targetTable: 'dept',
      targetNodeId: 'entity-dept',
      targetFieldId: 'entity-dept--f-id',
    })
  })

  it('网格初始位置不重叠且视口为默认', () => {
    const positions = new Set(document.nodes.map((node) => `${node.position.x},${node.position.y}`))
    expect(positions.size).toBe(document.nodes.length)
    expect(document.viewport).toEqual({ x: 0, y: 0, zoom: 1 })
    expect(document.metadata).toMatchObject({ name: '组织架构', source: 'sql-import' })
  })

  it('自引用关系正确', () => {
    const doc3 = erModelToDocument(
      parseSqlToErModel(
        `CREATE TABLE emp (id BIGINT PRIMARY KEY, manager_id BIGINT, FOREIGN KEY (manager_id) REFERENCES emp (id))`,
      ).model,
    )
    expect(doc3.edges).toHaveLength(1)
    expect(doc3.edges[0]?.source.nodeId).toBe(doc3.edges[0]?.target.nodeId)
    expect(() => parseDocument(doc3)).not.toThrow()
  })
})
