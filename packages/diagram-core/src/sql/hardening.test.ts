import { describe, expect, it } from 'vitest'

import { parseSql } from './parser'
import { astToErModel } from './er-model'

/** R4 SQL Parser 加固：普通索引不误判 UNIQUE、ALTER TABLE、复合 FK、语义推断、重复表 */

describe('普通 KEY 不再误判 UNIQUE', () => {
  it('KEY idx_department_id 是普通索引，department_id.unique === false', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE users (
          id INT PRIMARY KEY,
          department_id INT,
          KEY idx_department_id (department_id)
        );
      `),
    )
    const departmentId = result.model.entities[0]?.fields.find(
      (field) => field.name === 'department_id',
    )
    expect(departmentId?.unique).toBe(false)
    expect(result.issues).toEqual([])
  })

  it('UNIQUE KEY 才具有唯一语义', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE users (
          id INT PRIMARY KEY,
          email VARCHAR(100),
          UNIQUE KEY uk_email (email)
        );
      `),
    )
    const email = result.model.entities[0]?.fields.find((field) => field.name === 'email')
    expect(email?.unique).toBe(true)
  })
})

describe('ALTER TABLE ADD 支持', () => {
  it('ALTER TABLE ADD PRIMARY KEY', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT NOT NULL);
      ALTER TABLE t ADD PRIMARY KEY (id);
    `)
    expect(result.issues).toEqual([])
    const constraint = result.statements[0]?.constraints[0]
    expect(constraint).toMatchObject({ kind: 'primaryKey', columns: ['id'] })
    expect(result.statements[0]?.columns[0]).toMatchObject({ primaryKey: true, nullable: false })
  })

  it('ALTER TABLE ADD CONSTRAINT ... UNIQUE KEY', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT, code VARCHAR(20));
      ALTER TABLE t ADD CONSTRAINT uk_code UNIQUE KEY uk_code (code);
    `)
    expect(result.issues).toEqual([])
    expect(result.statements[0]?.constraints[0]).toMatchObject({
      kind: 'unique',
      name: 'uk_code',
      columns: ['code'],
    })
  })

  it('ALTER TABLE ADD FOREIGN KEY（MySQL Dump 常见形态）', () => {
    const result = parseSql(`
      CREATE TABLE orders (
        id BIGINT PRIMARY KEY,
        user_id BIGINT NOT NULL
      );
      CREATE TABLE users (id BIGINT PRIMARY KEY);
      ALTER TABLE orders ADD CONSTRAINT fk_orders_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE;
    `)
    expect(result.issues).toEqual([])
    const er = astToErModel(result)
    expect(er.model.relations).toHaveLength(1)
    expect(er.model.relations[0]).toMatchObject({
      sourceEntity: 'orders',
      targetEntity: 'users',
      onDelete: 'CASCADE',
      name: 'fk_orders_user',
    })
  })

  it('ALTER TABLE 无对应 CREATE TABLE → issue', () => {
    const result = parseSql(`ALTER TABLE missing ADD PRIMARY KEY (id);`)
    expect(result.statements).toHaveLength(0)
    expect(result.issues[0]?.message).toContain('找不到对应的 CREATE TABLE')
  })

  it('ALTER DROP COLUMN 真正删除列（SQL-COMPAT-01 语义升级），不产生噪声', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT, memo VARCHAR(50));
      ALTER TABLE t DROP COLUMN memo;
    `)
    expect(result.statements).toHaveLength(1)
    expect(result.statements[0]?.columns.map((column) => column.name)).toEqual(['id'])
    expect(result.issues).toEqual([])
  })
})

describe('复合 FK 校验', () => {
  it('合法复合 FK 通过且基数按列集合唯一性推断', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE order_items (
          order_id BIGINT NOT NULL,
          product_id BIGINT NOT NULL,
          quantity INT,
          PRIMARY KEY (order_id, product_id),
          FOREIGN KEY (order_id, product_id)
            REFERENCES orders (order_id, product_id)
        );
        CREATE TABLE orders (
          order_id BIGINT NOT NULL,
          product_id BIGINT NOT NULL,
          PRIMARY KEY (order_id, product_id)
        );
      `),
    )
    expect(result.model.relations).toHaveLength(1)
    expect(result.model.relations[0]?.cardinality).toBe('1:1') // FK 列集合 = PK → 1:1
    expect(result.model.relations[0]?.sourceParticipation).toBe('total')
  })

  it('复合 FK 列数不匹配 → 忽略并告警', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE a (
          x INT, y INT,
          FOREIGN KEY (x, y) REFERENCES b (id)
        );
        CREATE TABLE b (id BIGINT PRIMARY KEY);
      `),
    )
    expect(result.model.relations).toHaveLength(0)
    expect(result.issues[0]).toContain('列数不匹配')
  })

  it('FK 目标列不存在 → 忽略并告警', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE a (x INT, FOREIGN KEY (x) REFERENCES b (nope));
        CREATE TABLE b (id BIGINT PRIMARY KEY);
      `),
    )
    expect(result.model.relations).toHaveLength(0)
    expect(result.issues[0]).toContain('不存在')
  })

  it('目标列非候选键 → 告警但保留关系', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE a (x INT, FOREIGN KEY (x) REFERENCES b (normal_col));
        CREATE TABLE b (id BIGINT PRIMARY KEY, normal_col INT);
      `),
    )
    expect(result.model.relations).toHaveLength(1)
    expect(result.issues.some((issue) => issue.includes('不规范')).valueOf()).toBe(true)
  })
})

describe('语义保守推断', () => {
  it('普通 FK → 1:N；FK 列 UNIQUE → 1:1；nullable → partial', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE dept (id BIGINT PRIMARY KEY);
        CREATE TABLE emp (
          id BIGINT PRIMARY KEY,
          dept_id BIGINT NOT NULL,
          badge_no VARCHAR(32) NOT NULL UNIQUE,
          FOREIGN KEY (dept_id) REFERENCES dept (id)
        );
        CREATE TABLE badge (
          badge_no VARCHAR(32) PRIMARY KEY,
          emp_badge VARCHAR(32) NOT NULL UNIQUE,
          FOREIGN KEY (emp_badge) REFERENCES emp (badge_no)
        );
      `),
    )
    expect(result.issues).toEqual([])
    const deptRel = result.model.relations.find((rel) => rel.targetEntity === 'dept')
    expect(deptRel).toMatchObject({
      cardinality: '1:N',
      sourceParticipation: 'total',
      targetParticipation: 'partial',
      inferred: true,
    })
    const badgeRel = result.model.relations.find((rel) => rel.targetEntity === 'emp')
    expect(badgeRel?.cardinality).toBe('1:1')
  })

  it('nullable FK → partial 参与', () => {
    const result = astToErModel(
      parseSql(`
        CREATE TABLE p (id BIGINT PRIMARY KEY);
        CREATE TABLE c (
          id BIGINT PRIMARY KEY,
          p_id BIGINT NULL,
          FOREIGN KEY (p_id) REFERENCES p (id)
        );
      `),
    )
    expect(result.model.relations[0]?.sourceParticipation).toBe('partial')
  })
})

describe('重复表告警', () => {
  it('重复 CREATE TABLE 输出 issue 且后者生效', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT, v1 VARCHAR(10));
      CREATE TABLE t (id INT PRIMARY KEY, v2 VARCHAR(20));
    `)
    expect(result.statements).toHaveLength(1)
    expect(result.statements[0]?.columns.map((column) => column.name)).toEqual(['id', 'v2'])
    expect(result.issues[0]?.message).toContain('重复定义')
  })
})
