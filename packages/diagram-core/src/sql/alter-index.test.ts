import { describe, expect, it } from 'vitest'

import { parseSql } from './parser'
import { astToErModel } from './er-model'

/**
 * SQL-COMPAT-01（V0.14 DEFERRED #1）：ALTER MODIFY/CHANGE/DROP 与 CREATE/DROP INDEX
 * 完整解析并映射到 ER 模型变更——
 * 列类型变更、列重命名、列删除（连带约束清理）、索引增删按名对账。
 * 未支持语句维持既有 schema-gap / info 分类不冒充成功。
 */

function singleTable(source: string) {
  const result = parseSql(source)
  return { result, table: result.statements[0] }
}

describe('ALTER TABLE MODIFY COLUMN（改类型/约束）', () => {
  it('MODIFY COLUMN 完整替换列定义：类型 + 约束生效', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (code VARCHAR(20) NULL, memo TEXT);
      ALTER TABLE t MODIFY COLUMN code VARCHAR(64) NOT NULL UNIQUE;
    `)
    expect(result.issues).toEqual([])
    const code = table?.columns.find((column) => column.name === 'code')
    expect(code).toMatchObject({
      type: { name: 'VARCHAR', length: 64 },
      nullable: false,
      unique: true,
    })
  })

  it('MODIFY 按新定义重置 AUTO_INCREMENT/DEFAULT（MySQL 整体替换语义）', () => {
    const { table } = singleTable(`
      CREATE TABLE t (n INT DEFAULT 7 AUTO_INCREMENT);
      ALTER TABLE t MODIFY n BIGINT NOT NULL;
    `)
    const column = table?.columns[0]
    expect(column).toMatchObject({
      name: 'n',
      type: { name: 'BIGINT' },
      nullable: false,
      autoIncrement: false,
    })
    expect(column?.defaultValue).toBeUndefined()
  })

  it('MODIFY 注释未提及时沿用（0.13 既定行为保持）', () => {
    const { table } = singleTable(`
      CREATE TABLE t (name VARCHAR(20) NOT NULL COMMENT '原名');
      ALTER TABLE t MODIFY name VARCHAR(100) NULL;
    `)
    expect(table?.columns[0]?.comment).toBe('原名')
  })

  it('MODIFY 支持 FIRST/AFTER 位置后缀（位置不回放，定义生效）', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT, b INT);
      ALTER TABLE t MODIFY a VARCHAR(30) AFTER b;
    `)
    expect(result.issues).toEqual([])
    expect(table?.columns[0]?.type.name).toBe('VARCHAR')
  })

  it('MODIFY 不存在的列 → warning / schema-gap（带定位与词典键）', () => {
    const { result } = singleTable(`
      CREATE TABLE t (a INT);
      ALTER TABLE t MODIFY ghost VARCHAR(30);
    `)
    expect(result.statements[0]?.columns).toHaveLength(1)
    const issue = result.issues[0]
    expect(issue).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueAlterColumnMissing',
      line: 3,
    })
    expect(issue?.params).toEqual({ table: 't', column: 'ghost' })
  })

  it('PG 形态：ALTER COLUMN x SET NOT NULL / SET DEFAULT / DROP NOT NULL / DROP DEFAULT', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT NULL, b INT NULL DEFAULT 5);
      ALTER TABLE t ALTER COLUMN a TYPE varchar(40);
      ALTER TABLE t ALTER COLUMN a SET NOT NULL;
      ALTER TABLE t ALTER COLUMN b SET DEFAULT 9;
    `)
    expect(result.issues).toEqual([])
    expect(table?.columns[0]).toMatchObject({
      type: { name: 'VARCHAR', length: 40 },
      nullable: false,
    })
    expect(table?.columns[1]?.defaultValue).toEqual({ kind: 'literal', value: '9' })
  })

  it('PG 形态：ALTER COLUMN 不存在的列 → warning / schema-gap', () => {
    const { result } = singleTable(`
      CREATE TABLE t (a INT);
      ALTER TABLE t ALTER COLUMN ghost SET NOT NULL;
    `)
    expect(result.issues[0]).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueAlterColumnMissing',
    })
  })
})

describe('ALTER TABLE CHANGE COLUMN（重命名 + 改定义）', () => {
  it('CHANGE COLUMN old new：改名并替换定义，注释沿用', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (old_name VARCHAR(20) NOT NULL COMMENT '备注');
      ALTER TABLE t CHANGE COLUMN old_name new_name VARCHAR(40) NOT NULL;
    `)
    expect(result.issues).toEqual([])
    expect(table?.columns).toHaveLength(1)
    expect(table?.columns[0]).toMatchObject({
      name: 'new_name',
      type: { length: 40 },
      nullable: false,
      comment: '备注',
    })
  })

  it('CHANGE 后续引用新列名（重命名对 FK 列生效——FK 约束列同步改写）', () => {
    const { result } = singleTable(`
      CREATE TABLE child (
        id INT PRIMARY KEY,
        parent_ref INT NOT NULL,
        CONSTRAINT fk_c FOREIGN KEY (parent_ref) REFERENCES parent (id)
      );
      ALTER TABLE child CHANGE COLUMN parent_ref parent_id INT NOT NULL;
    `)
    expect(result.issues).toEqual([])
    const fk = result.statements[0]?.constraints.find(
      (constraint) => constraint.kind === 'foreignKey',
    )
    expect(fk?.columns).toEqual(['parent_id'])
  })
})

describe('ALTER TABLE DROP COLUMN（列删除 + 约束清理）', () => {
  it('DROP COLUMN 删除列', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (id INT, memo VARCHAR(50));
      ALTER TABLE t DROP COLUMN memo;
    `)
    expect(result.issues).toEqual([])
    expect(table?.columns.map((column) => column.name)).toEqual(['id'])
  })

  it('DROP 关键字省略（MySQL 简写 DROP c）同样生效', () => {
    const { table } = singleTable(`
      CREATE TABLE t (id INT, memo VARCHAR(50));
      ALTER TABLE t DROP memo;
    `)
    expect(table?.columns.map((column) => column.name)).toEqual(['id'])
  })

  it('删除参与普通索引的列：索引剔除该列，仍保留其余列', () => {
    const { table } = singleTable(`
      CREATE TABLE t (a INT, b INT, c INT, KEY idx_ab (a, b));
      ALTER TABLE t DROP COLUMN b;
    `)
    const index = table?.constraints.find((constraint) => constraint.kind === 'index')
    expect(index?.columns).toEqual(['a'])
  })

  it('删除索引唯一组成列：索引整条删除；含该列的外键整条删除', () => {
    const { result } = singleTable(`
      CREATE TABLE parent (id INT PRIMARY KEY);
      CREATE TABLE t (
        id INT,
        tag VARCHAR(20),
        KEY idx_tag (tag),
        CONSTRAINT fk_t FOREIGN KEY (tag) REFERENCES parent (id)
      );
      ALTER TABLE t DROP COLUMN tag;
    `)
    const table = result.statements.find((statement) => statement.table === 't')
    expect(table?.constraints).toHaveLength(0)
    // ER 模型：关系随 FK 一并消失
    const er = astToErModel(result)
    expect(er.model.relations).toHaveLength(0)
  })

  it('DROP COLUMN 后 ER 字段同步消失', () => {
    const { result } = singleTable(`
      CREATE TABLE t (id INT PRIMARY KEY, memo VARCHAR(50));
      ALTER TABLE t DROP COLUMN memo;
    `)
    const er = astToErModel(result)
    expect(er.model.entities[0]?.fields.map((field) => field.name)).toEqual(['id'])
  })

  it('DROP COLUMN 不存在的列 → warning / schema-gap（带定位）', () => {
    const { result } = singleTable(`
      CREATE TABLE t (id INT);
      ALTER TABLE t DROP COLUMN ghost;
    `)
    const issue = result.issues[0]
    expect(issue).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueAlterColumnMissing',
      line: 3,
    })
  })
})

describe('索引增删对账（ALTER ADD INDEX / DROP INDEX / CREATE INDEX / DROP INDEX ON）', () => {
  it('ALTER TABLE ADD INDEX idx (cols)：索引名保留', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT, b INT);
      ALTER TABLE t ADD INDEX idx_ab (a, b);
    `)
    expect(result.issues).toEqual([])
    expect(table?.constraints).toEqual([{ kind: 'index', name: 'idx_ab', columns: ['a', 'b'] }])
  })

  it('ALTER TABLE DROP INDEX idx：按名删除', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT, b INT, KEY idx_ab (a, b));
      ALTER TABLE t DROP INDEX idx_ab;
    `)
    expect(result.issues).toEqual([])
    expect(table?.constraints).toHaveLength(0)
  })

  it('ALTER TABLE DROP KEY idx（MySQL 同义词）按名删除 UNIQUE 索引', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT, UNIQUE KEY uk_a (a));
      ALTER TABLE t DROP KEY uk_a;
    `)
    expect(result.issues).toEqual([])
    expect(table?.constraints).toHaveLength(0)
  })

  it('ALTER TABLE DROP INDEX 不存在的索引 → warning / schema-gap', () => {
    const { result } = singleTable(`
      CREATE TABLE t (a INT);
      ALTER TABLE t DROP INDEX idx_ghost;
    `)
    expect(result.issues[0]).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueAlterDropIndexMissing',
    })
  })

  it('CREATE INDEX → DROP INDEX idx ON t 往返对账（MySQL 形态）', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT, b INT);
      CREATE INDEX idx_b ON t (b);
      DROP INDEX idx_b ON t;
    `)
    expect(result.issues).toEqual([])
    expect(table?.constraints.filter((constraint) => constraint.kind === 'index')).toHaveLength(0)
  })

  it('DROP INDEX idx ON 未定义表 → warning / schema-gap 不级联', () => {
    const result = parseSql(`
      DROP INDEX idx_ghost ON ghost;
      CREATE TABLE real (id INT PRIMARY KEY);
    `)
    expect(result.statements.map((statement) => statement.table)).toEqual(['real'])
    expect(result.issues[0]).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueDropIndexNoTable',
      params: { name: 'idx_ghost', table: 'ghost' },
    })
  })

  it('PG 形态 DROP INDEX name（无 ON）跨表按名删除', () => {
    const { table, result } = singleTable(`
      CREATE TABLE t (a INT);
      CREATE TABLE u (b INT);
      CREATE INDEX idx_u_b ON u (b);
      DROP INDEX idx_u_b;
    `)
    expect(result.issues).toEqual([])
    expect(table?.constraints.filter((constraint) => constraint.kind === 'index')).toHaveLength(0)
    const u = result.statements.find((statement) => statement.table === 'u')
    expect(u?.constraints).toHaveLength(0)
  })

  it('DROP INDEX 找不到目标 → warning / schema-gap（不冒充成功）', () => {
    const result = parseSql(`
      CREATE TABLE t (a INT);
      DROP INDEX idx_nothing;
    `)
    expect(result.issues[0]).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueDropIndexNotFound',
      params: { name: 'idx_nothing' },
    })
  })

  it('删除 UNIQUE 索引后 ER 字段 unique 标志随之消失', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT PRIMARY KEY, email VARCHAR(80));
      CREATE UNIQUE INDEX uk_email ON t (email);
      DROP INDEX uk_email ON t;
    `)
    const er = astToErModel(result)
    expect(er.model.entities[0]?.fields.find((field) => field.name === 'email')?.unique).toBe(false)
  })
})

describe('既有分类保持（未支持语句不冒充成功）', () => {
  it('DROP TABLE / DROP DATABASE 仍为 info / dump-directive', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT);
      DROP TABLE IF EXISTS t;
      DROP DATABASE IF EXISTS legacy;
    `)
    const issues = result.issues.filter((issue) => issue.messageKey === 'sql.issueDropSkipped')
    expect(issues).toHaveLength(2)
    for (const issue of issues) {
      expect(issue.severity).toBe('info')
      expect(issue.category).toBe('dump-directive')
    }
  })

  it('ALTER TABLE DROP PRIMARY KEY 仍为 info 跳过（不冒充成功）', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT PRIMARY KEY);
      ALTER TABLE t DROP PRIMARY KEY;
    `)
    const issue = result.issues[0]
    expect(issue).toMatchObject({
      severity: 'info',
      category: 'dump-directive',
      messageKey: 'sql.issueAlterDropSkipped',
    })
    expect(issue?.params).toEqual({ table: 't', clause: 'PRIMARY' })
    // 列与主键约束保留（未支持不回放）
    expect(result.statements[0]?.columns).toHaveLength(1)
  })

  it('ALTER TABLE RENAME COLUMN 等其他子句仍走 schema-gap warning', () => {
    const result = parseSql(`
      CREATE TABLE t (id INT);
      ALTER TABLE t RENAME COLUMN id TO uid;
    `)
    expect(result.issues[0]).toMatchObject({
      severity: 'warning',
      category: 'schema-gap',
      messageKey: 'sql.issueAlterUnsupported',
    })
  })
})
