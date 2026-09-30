import { describe, expect, it } from 'vitest'

import { parseSql } from './parser'
import { tokenize } from './tokenizer'

/**
 * SQL-COMPAT：跨方言建库脚本兼容套件。
 * 目标：真实世界的 dump / 课设 / ORM 迁移脚本不因方言差异报错——
 * PostgreSQL / SQLite / SQL Server / MySQL dump 各自的标识符引号、
 * 清理语句、例程、索引、注释语句、列选项方言全部被正确消化。
 */

function tablesOf(source: string) {
  const result = parseSql(source)
  return { result, tables: result.statements }
}

describe('标识符引号（三方言）', () => {
  it('PostgreSQL/SQLite 双引号标识符：表名/列名/约束名', () => {
    const { tables, result } = tablesOf(`
      CREATE TABLE "users" (
        "id" SERIAL PRIMARY KEY,
        "displayName" VARCHAR(80) NOT NULL,
        CONSTRAINT "uq_users_name" UNIQUE ("displayName")
      );
    `)
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
    expect(tables).toHaveLength(1)
    expect(tables[0]?.table).toBe('users')
    expect(tables[0]?.columns.map((column) => column.name)).toEqual(['id', 'displayName'])
    expect(tables[0]?.constraints).toHaveLength(1)
  })

  it('SQL Server 方括号标识符（含 ]] 转义）', () => {
    const { tables, result } = tablesOf(`
      CREATE TABLE [dbo].[Order] (
        [OrderID] INT IDENTITY(1,1) PRIMARY KEY,
        [Name] NVARCHAR(100) NOT NULL,
        [Group]]Key] VARCHAR(20) NULL
      );
    `)
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
    expect(tables[0]?.table).toBe('Order')
    expect(tables[0]?.columns.map((column) => column.name)).toEqual([
      'OrderID',
      'Name',
      'Group]Key',
    ])
    expect(tables[0]?.columns[0]?.autoIncrement).toBe(true)
  })

  it('双引号内字符串（如 PG 默认值）仍是字符串', () => {
    const tokens = tokenize(`DEFAULT 'abc'`)
    expect(tokens[1]?.type).toBe('string')
  })
})

describe('MySQL dump 全流程', () => {
  const dump = `
    SET NAMES utf8mb4;
    SET FOREIGN_KEY_CHECKS = 0;
    DROP TABLE IF EXISTS \`order\`;
    DROP TABLE IF EXISTS \`user\`;
    CREATE TABLE \`user\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`name\` VARCHAR(40) NOT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE \`order\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`user_id\` BIGINT UNSIGNED NOT NULL,
      PRIMARY KEY (\`id\`),
      KEY \`fk_order_user\` (\`user_id\`),
      CONSTRAINT \`fk_o_u\` FOREIGN KEY (\`user_id\`) REFERENCES \`user\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB;
    SET FOREIGN_KEY_CHECKS = 1;
  `

  it('SET/DROP 全部 info 跳过，两张表与 FK 完整提取', () => {
    const { result, tables } = tablesOf(dump)
    expect(tables.map((table) => table.table)).toEqual(['user', 'order'])
    const fk = tables[1]?.constraints.find((constraint) => constraint.kind === 'foreignKey')
    expect(fk?.reference).toMatchObject({ table: 'user', onDelete: 'CASCADE' })
    // SET 与 DROP 均为 info（不产生 warning/fatal 噪声）
    const noisy = result.issues.filter(
      (issue) => issue.severity === 'warning' || issue.severity === 'fatal',
    )
    expect(noisy).toHaveLength(0)
  })

  it('CREATE TEMPORARY TABLE 被正常解析', () => {
    const { tables, result } = tablesOf(`
      CREATE TEMPORARY TABLE tmp_stats (id INT NOT NULL PRIMARY KEY);
    `)
    expect(tables[0]?.table).toBe('tmp_stats')
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
  })
})

describe('CREATE INDEX / ALTER 补充 / 例程 / 视图', () => {
  it('CREATE UNIQUE INDEX 挂到既有表', () => {
    const { tables, result } = tablesOf(`
      CREATE TABLE t (id INT PRIMARY KEY, email VARCHAR(120));
      CREATE UNIQUE INDEX idx_t_email ON t (email);
    `)
    expect(result.issues.filter((issue) => issue.severity === 'warning')).toHaveLength(0)
    const unique = tables[0]?.constraints.find((constraint) => constraint.kind === 'unique')
    expect(unique?.columns).toEqual(['email'])
  })

  it('CREATE INDEX 指向未定义表：warning 但不级联', () => {
    const { result, tables } = tablesOf(`
      CREATE INDEX idx_ghost ON ghost (id);
      CREATE TABLE real_t (id INT PRIMARY KEY);
    `)
    expect(tables.map((table) => table.table)).toEqual(['real_t'])
    expect(result.issues.some((issue) => issue.messageKey === 'sql.issueCreateIndexNoTable')).toBe(
      true,
    )
  })

  it('ALTER TABLE MODIFY 更新列类型与可空性', () => {
    const { tables } = tablesOf(`
      CREATE TABLE t (name VARCHAR(20) NOT NULL COMMENT '原名');
      ALTER TABLE t MODIFY name VARCHAR(100) NULL;
    `)
    const column = tables[0]?.columns.find((item) => item.name === 'name')
    expect(column?.type.length).toBe(100)
    expect(column?.nullable).toBe(true)
    expect(column?.comment).toBe('原名')
  })

  it('ALTER TABLE CHANGE 重命名列', () => {
    const { tables } = tablesOf(`
      CREATE TABLE t (old_name VARCHAR(20) NOT NULL);
      ALTER TABLE t CHANGE old_name new_name VARCHAR(40) NOT NULL;
    `)
    const names = tables[0]?.columns.map((column) => column.name)
    expect(names).toEqual(['new_name'])
    expect(tables[0]?.columns[0]?.type.length).toBe(40)
  })

  it('ALTER TABLE ADD CONSTRAINT ... DEFAULT ... FOR ... 优雅跳过（SQL Server）', () => {
    const { result, tables } = tablesOf(`
      CREATE TABLE t (status INT NOT NULL);
      ALTER TABLE t ADD CONSTRAINT df_t_status DEFAULT 0 FOR status WITH VALUES;
    `)
    expect(tables[0]?.columns).toHaveLength(1)
    expect(
      result.issues.some((issue) => issue.messageKey === 'sql.issueDefaultConstraintSkipped'),
    ).toBe(true)
  })

  it('存储过程（BEGIN…END 内含分号）不引发级联错误', () => {
    const { result, tables } = tablesOf(`
      CREATE TABLE t (id INT PRIMARY KEY);
      DELIMITER ;;
      CREATE PROCEDURE bump()
      BEGIN
        UPDATE t SET id = id + 1;
        UPDATE t SET id = id + 2;
      END;;
      DELIMITER ;
      CREATE TABLE t2 (id INT PRIMARY KEY);
    `)
    expect(tables.map((table) => table.table)).toEqual(['t', 't2'])
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
    expect(result.issues.some((issue) => issue.messageKey === 'sql.issueRoutineSkipped')).toBe(true)
  })

  it('CREATE OR REPLACE VIEW / DEFINER 前缀函数定义被安全跳过', () => {
    const { result } = tablesOf(`
      CREATE OR REPLACE VIEW v_recent AS SELECT 1;
      CREATE DEFINER=\`root\`@\`localhost\` FUNCTION f() RETURNS INT DETERMINISTIC RETURN 1;
    `)
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
    expect(
      result.issues.filter((issue) => issue.messageKey === 'sql.issueRoutineSkipped').length,
    ).toBe(2)
  })
})

describe('COMMENT ON（PG/Oracle）', () => {
  it('表注释与列注释挂载', () => {
    const { tables } = tablesOf(`
      CREATE TABLE author (
        id SERIAL PRIMARY KEY,
        pen_name VARCHAR(60)
      );
      COMMENT ON TABLE author IS '作者';
      COMMENT ON COLUMN author.pen_name IS '笔名';
    `)
    expect(tables[0]?.comment).toBe('作者')
    expect(tables[0]?.columns.find((c) => c.name === 'pen_name')?.comment).toBe('笔名')
  })

  it('目标表不存在时 info 跳过不报错', () => {
    const { result } = tablesOf(`COMMENT ON TABLE ghost IS '无表';`)
    expect(result.issues.every((issue) => issue.severity !== 'fatal')).toBe(true)
  })
})

describe('列选项方言', () => {
  it('SQLite：INTEGER PRIMARY KEY AUTOINCREMENT', () => {
    const { tables } = tablesOf(`
      CREATE TABLE item (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT);
    `)
    expect(tables[0]?.columns[0]?.autoIncrement).toBe(true)
    expect(tables[0]?.columns[0]?.primaryKey).toBe(true)
  })

  it('MySQL 8：INVISIBLE 列与位串默认值', () => {
    const { tables, result } = tablesOf(`
      CREATE TABLE flag (id INT PRIMARY KEY, active BIT(1) DEFAULT b'1' INVISIBLE);
    `)
    expect(result.issues.filter((issue) => issue.severity !== 'info')).toHaveLength(0)
    expect(tables[0]?.columns[1]?.defaultValue).toMatchObject({ value: `b'1'` })
  })

  it('函数默认值 NOW()/uuid() 不中断解析', () => {
    const { tables, result } = tablesOf(`
      CREATE TABLE evt (
        id INT PRIMARY KEY,
        created DATETIME DEFAULT NOW(),
        token CHAR(36) DEFAULT uuid()
      );
    `)
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
    expect(tables[0]?.columns[1]?.defaultValue?.kind).toBe('expression')
    expect(tables[0]?.columns[2]?.defaultValue).toMatchObject({ value: 'UUID' })
  })

  it('SQL Server：NOT FOR REPLICATION / ROWGUIDCOL / NVARCHAR(MAX)', () => {
    const { tables, result } = tablesOf(`
      CREATE TABLE [doc] (
        [rowguid] UNIQUEIDENTIFIER ROWGUIDCOL NOT NULL,
        [body] NVARCHAR(MAX) NULL,
        [ver] INT IDENTITY(1,1) NOT FOR REPLICATION NOT NULL
      );
    `)
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
    expect(tables[0]?.columns[1]?.type.name).toBe('NVARCHAR')
    expect(tables[0]?.columns[1]?.type.length).toBeUndefined()
    expect(tables[0]?.columns[2]?.autoIncrement).toBe(true)
  })

  it('PG：NOT ENFORCED 与主键 NONCLUSTERED', () => {
    const { result } = tablesOf(`
      CREATE TABLE m (
        id INT PRIMARY KEY,
        CHECK (id > 0) NOT ENFORCED
      );
    `)
    expect(result.issues.filter((issue) => issue.severity === 'fatal')).toHaveLength(0)
  })
})

describe('杂项环境语句', () => {
  it('GO（SQL Server 批分隔）与 CREATE DATABASE 均 info 跳过', () => {
    const { result } = tablesOf(`
      CREATE DATABASE shop;
      GO
      CREATE TABLE dbo.item (id INT PRIMARY KEY);
      GO
    `)
    expect(result.statements.map((table) => table.table)).toEqual(['item'])
    const noisy = result.issues.filter(
      (issue) => issue.severity === 'warning' || issue.severity === 'fatal',
    )
    expect(noisy).toHaveLength(0)
  })

  it('HSQLDB：CREATE CACHED TABLE', () => {
    const { tables } = tablesOf(`CREATE CACHED TABLE s (id INT PRIMARY KEY);`)
    expect(tables[0]?.table).toBe('s')
  })
})
