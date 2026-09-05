import { describe, expect, it } from 'vitest'

import { astToErModel } from './er-model'
import { parseSqlToErModel } from './index'
import { parseSql } from './parser'

const SAMPLE = `
  CREATE TABLE dept (
    id BIGINT PRIMARY KEY,
    name VARCHAR(50) NOT NULL UNIQUE
  );

  CREATE TABLE emp (
    id BIGINT PRIMARY KEY,
    name VARCHAR(50) NOT NULL,
    dept_id BIGINT,
    manager_id BIGINT,
    CONSTRAINT fk_emp_dept FOREIGN KEY (dept_id) REFERENCES dept (id) ON DELETE SET NULL,
    CONSTRAINT fk_emp_manager FOREIGN KEY (manager_id) REFERENCES emp (id)
  );
`

describe('astToErModel', () => {
  const result = astToErModel(parseSql(SAMPLE))
  const model = result.model

  it('实体与字段完整', () => {
    expect(model.entities.map((entity) => entity.name)).toEqual(['dept', 'emp'])
    const dept = model.entities[0]
    expect(dept?.fields).toHaveLength(2)
    expect(dept?.fields[0]).toMatchObject({
      name: 'id',
      primaryKey: true,
      nullable: false,
      type: 'BIGINT',
    })
    expect(dept?.fields[1]).toMatchObject({ unique: true })
  })

  it('表级主键标记到字段且可空性归一（PK 隐式 NOT NULL）', () => {
    const emp = model.entities[1]
    expect(emp?.fields[0]).toMatchObject({ name: 'id', primaryKey: true, nullable: false })
  })

  it('外键转换为关系（含自引用）', () => {
    expect(model.relations).toHaveLength(2)
    const deptRelation = model.relations[0]
    expect(deptRelation).toMatchObject({
      sourceEntity: 'emp',
      sourceFields: ['dept_id'],
      targetEntity: 'dept',
      targetFields: ['id'],
      onDelete: 'SET NULL',
      name: 'fk_emp_dept',
    })
    const selfRelation = model.relations[1]
    expect(selfRelation).toMatchObject({
      sourceEntity: 'emp',
      targetEntity: 'emp',
    })
  })

  it('字段上的外键指向', () => {
    const deptId = model.entities[1]?.fields.find((field) => field.name === 'dept_id')
    expect(deptId?.foreignKey).toEqual({ targetTable: 'dept', targetColumn: 'id' })
  })

  it('类型格式化', () => {
    const result2 = astToErModel(
      parseSql(`CREATE TABLE t (
        price DECIMAL(10,2) UNSIGNED NOT NULL,
        status ENUM('on', 'off'),
        count INT UNSIGNED
      )`),
    )
    const fields = result2.model.entities[0]?.fields ?? []
    expect(fields[0]?.type).toBe('DECIMAL(10,2) UNSIGNED')
    expect(fields[1]?.type).toBe("ENUM('on', 'off')")
    expect(fields[2]?.type).toBe('INT UNSIGNED')
  })

  it('引用不存在的表：默认丢弃并记录 issue', () => {
    const result3 = astToErModel(
      parseSql(`CREATE TABLE a (id INT, oid INT, FOREIGN KEY (oid) REFERENCES missing (id))`),
    )
    expect(result3.model.relations).toHaveLength(0)
    expect(result3.issues[0]).toContain('missing')
  })

  it('引用不存在的表：keepDanglingRelations 保留', () => {
    const result4 = astToErModel(
      parseSql(`CREATE TABLE a (id INT, oid INT, FOREIGN KEY (oid) REFERENCES missing (id))`),
      { keepDanglingRelations: true },
    )
    expect(result4.model.relations).toHaveLength(1)
    expect(result4.issues).toHaveLength(1)
  })

  it('单列唯一索引标记 unique，多列不标记', () => {
    const result5 = astToErModel(
      parseSql(`CREATE TABLE t (
        a INT,
        b INT,
        c INT,
        UNIQUE KEY uk_a (a),
        KEY idx_bc (b, c)
      )`),
    )
    const fields = result5.model.entities[0]?.fields ?? []
    expect(fields[0]?.unique).toBe(true)
    expect(fields[1]?.unique).toBe(false)
    expect(fields[2]?.unique).toBe(false)
  })
})

describe('parseSqlToErModel 组合入口', () => {
  it('同时返回解析层与转换层问题', () => {
    const result = parseSqlToErModel(`
      INSERT INTO x VALUES (1);
      CREATE TABLE a (id INT, FOREIGN KEY (oid) REFERENCES missing (id));
    `)
    expect(result.parseIssues).toHaveLength(1)
    expect(result.issues).toHaveLength(1)
    expect(result.model.entities).toHaveLength(1)
  })
})
