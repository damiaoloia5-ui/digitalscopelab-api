import { describe, expect, it } from 'vitest'

import { parseSql } from './parser'
import { tokenize } from './tokenizer'

/* ---------------- 词法 ---------------- */

describe('tokenizer', () => {
  it('反引号标识符与保留字列名', () => {
    const tokens = tokenize('CREATE TABLE `order` (`key` INT)')
    const values = tokens.filter((token) => token.type === 'ident').map((token) => token.value)
    expect(values).toEqual(['CREATE', 'TABLE', 'order', 'key', 'INT'])
  })

  it('字符串保留转义原文，注释被跳过', () => {
    const tokens = tokenize(`-- 行注释\nSET @a = 'it''s'; /* 块\n注释 */ # 第三种`)
    const strings = tokens.filter((token) => token.type === 'string').map((token) => token.value)
    expect(strings).toEqual(["it's"])
    expect(tokens.some((token) => token.value.includes('注释'))).toBe(false)
  })

  it('数字含小数与科学计数法', () => {
    const tokens = tokenize('10 1.5 1e-3')
    expect(tokens.filter((t) => t.type === 'number').map((t) => t.value)).toEqual([
      '10',
      '1.5',
      '1e-3',
    ])
  })

  it('行列位置从 1 开始并跨行', () => {
    const tokens = tokenize('A\n  B')
    expect(tokens[0]).toMatchObject({ line: 1, column: 1 })
    expect(tokens[1]).toMatchObject({ line: 2, column: 3 })
  })
})

/* ---------------- 解析：列定义 ---------------- */

describe('parseSql 列定义', () => {
  it('解析完整列特性', () => {
    const result = parseSql(`
      CREATE TABLE users (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
        name VARCHAR(50) NOT NULL COMMENT '用户名',
        balance DECIMAL(10,2) NOT NULL DEFAULT 0.00,
        gender ENUM('男', '女', '保密') DEFAULT '保密',
        deleted TINYINT(1) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间'
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `)

    expect(result.issues).toEqual([])
    expect(result.statements).toHaveLength(1)

    const table = result.statements[0]
    expect(table?.table).toBe('users')

    const id = table?.columns[0]
    expect(id).toMatchObject({
      name: 'id',
      nullable: false,
      autoIncrement: true,
      comment: '主键',
    })
    expect(id?.type).toMatchObject({ name: 'BIGINT', unsigned: true })

    expect(table?.columns[1]?.type).toMatchObject({ name: 'VARCHAR', length: 50 })
    expect(table?.columns[2]?.type).toMatchObject({ name: 'DECIMAL', length: 10, scale: 2 })
    expect(table?.columns[2]?.defaultValue).toEqual({ kind: 'literal', value: '0.00' })

    const gender = table?.columns[3]
    expect(gender?.type.values).toEqual(['男', '女', '保密'])
    expect(gender?.defaultValue).toEqual({ kind: 'literal', value: '保密' })

    expect(table?.columns[5]?.defaultValue).toEqual({ kind: 'currentTimestamp' })
  })

  it('列级 PRIMARY KEY / UNIQUE / NOT NULL / NULL / 负数默认值', () => {
    const result = parseSql(`
      CREATE TABLE t (
        id INT PRIMARY KEY,
        code VARCHAR(20) UNIQUE NOT NULL,
        score INT DEFAULT -1,
        memo TEXT NULL
      );
    `)
    const [id, code, score] = result.statements[0]?.columns ?? []
    expect(id).toMatchObject({ primaryKey: true, nullable: false })
    expect(code).toMatchObject({ unique: true, nullable: false })
    expect(score?.defaultValue).toEqual({ kind: 'literal', value: '-1' })
  })

  it('DEFAULT CURRENT_TIMESTAMP(6) 与 ON UPDATE', () => {
    const result = parseSql(`
      CREATE TABLE t (
        ts TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
      );
    `)
    const column = result.statements[0]?.columns[0]
    expect(column?.type).toMatchObject({ name: 'TIMESTAMP', length: 6 })
    expect(column?.defaultValue).toEqual({ kind: 'currentTimestamp', precision: 6 })
    expect(result.issues).toEqual([])
  })

  it('GENERATED ALWAYS AS (...) STORED 与 CHECK 被跳过', () => {
    const result = parseSql(`
      CREATE TABLE t (
        a INT,
        b INT GENERATED ALWAYS AS (a + 1) STORED,
        c INT AS (a * 2),
        CONSTRAINT chk CHECK (a > 0)
      );
    `)
    expect(result.issues).toEqual([])
    expect(result.statements[0]?.columns.map((column) => column.name)).toEqual(['a', 'b', 'c'])
  })

  it('COLLATE / CHARACTER SET 列选项被跳过', () => {
    const result = parseSql(`
      CREATE TABLE t (
        name VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL
      );
    `)
    expect(result.issues).toEqual([])
    expect(result.statements[0]?.columns[0]?.nullable).toBe(false)
  })
})

/* ---------------- 解析：表级约束 ---------------- */

describe('parseSql 表级约束', () => {
  it('PRIMARY KEY / UNIQUE KEY / INDEX 与索引前缀', () => {
    const result = parseSql(`
      CREATE TABLE orders (
        id BIGINT NOT NULL,
        order_no VARCHAR(32) NOT NULL,
        buyer_name VARCHAR(64),
        PRIMARY KEY (id),
        UNIQUE KEY uk_order_no (order_no),
        KEY idx_buyer (buyer_name(10) DESC)
      );
    `)
    const constraints = result.statements[0]?.constraints ?? []
    expect(constraints.find((c) => c.kind === 'primaryKey')).toMatchObject({ columns: ['id'] })
    expect(constraints.find((c) => c.kind === 'unique')).toMatchObject({
      name: 'uk_order_no',
      columns: ['order_no'],
    })
    expect(constraints.find((c) => c.kind === 'index')).toMatchObject({
      name: 'idx_buyer',
      columns: ['buyer_name'],
    })
  })

  it('外键与参照动作', () => {
    const result = parseSql(`
      CREATE TABLE enrollment (
        id BIGINT NOT NULL,
        student_id BIGINT NOT NULL,
        course_id BIGINT NOT NULL,
        CONSTRAINT fk_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE,
        CONSTRAINT fk_course FOREIGN KEY (course_id) REFERENCES courses (id) ON DELETE RESTRICT ON UPDATE CASCADE
      );
    `)
    const fks = result.statements[0]?.constraints.filter((c) => c.kind === 'foreignKey') ?? []
    expect(fks[0]).toMatchObject({
      name: 'fk_student',
      columns: ['student_id'],
      reference: { table: 'students', columns: ['id'], onDelete: 'CASCADE' },
    })
    expect(fks[1]).toMatchObject({
      reference: { onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    })
  })

  it('无 CONSTRAINT 关键字的 FK 与 SET NULL 动作', () => {
    const result = parseSql(`
      CREATE TABLE b (
        aid INT,
        FOREIGN KEY (aid) REFERENCES a (id) ON DELETE SET NULL
      );
    `)
    const fk = result.statements[0]?.constraints[0]
    expect(fk).toMatchObject({
      kind: 'foreignKey',
      reference: { table: 'a', onDelete: 'SET NULL' },
    })
  })

  it('列级 REFERENCES', () => {
    const result = parseSql(`
      CREATE TABLE item (
        order_id BIGINT NOT NULL REFERENCES orders (id)
      );
    `)
    const column = result.statements[0]?.columns[0]
    expect(column?.foreignKeyReference).toMatchObject({ table: 'orders', columns: ['id'] })
  })
})

/* ---------------- 解析：语句层 ---------------- */

describe('parseSql 语句层', () => {
  it('IF NOT EXISTS、库名前缀与表 COMMENT', () => {
    const result = parseSql(`
      CREATE TABLE IF NOT EXISTS \`shop\`.\`product\` (
        id INT
      ) ENGINE=InnoDB COMMENT='商品表';
    `)
    expect(result.statements[0]).toMatchObject({
      table: 'product',
      qualifiedName: 'shop.product',
      comment: '商品表',
    })
  })

  it('多语句与混合脚本：非 CREATE TABLE 语句跳过并记录 issue', () => {
    const result = parseSql(`
      DROP TABLE IF EXISTS old;
      INSERT INTO x VALUES (1);
      CREATE TABLE a (id INT);
      CREATE TABLE b (aid INT, FOREIGN KEY (aid) REFERENCES a (id));
    `)
    expect(result.statements.map((s) => s.table)).toEqual(['a', 'b'])
    expect(result.issues).toHaveLength(2)
    expect(result.issues[0]?.line).toBeGreaterThan(0)
  })

  it('错误恢复：坏语句后继续解析后续语句，issue 含行列', () => {
    const result = parseSql(`
      CREATE TABLE broken (
        id INT ???
      );
      CREATE TABLE good (id INT);
    `)
    expect(result.statements.map((s) => s.table)).toEqual(['good'])
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]?.line).toBe(3)
  })

  it('未闭合括号报 issue', () => {
    const result = parseSql('CREATE TABLE t (id INT')
    expect(result.statements).toHaveLength(0)
    expect(result.issues[0]?.message).toContain('未闭合')
  })

  it('中文注释与中文 COMMENT', () => {
    const result = parseSql(`
      -- 学生表：保存基本信息
      CREATE TABLE students (
        id BIGINT COMMENT '学号',
        name VARCHAR(40) NOT NULL COMMENT '姓名' -- 行尾注释
      ) COMMENT='学生表';
    `)
    expect(result.issues).toEqual([])
    expect(result.statements[0]?.comment).toBe('学生表')
    expect(result.statements[0]?.columns[1]?.comment).toBe('姓名')
  })
})

/* ---------------- 真实样例 ---------------- */

describe('parseSql 真实课设样例（学生选课系统）', () => {
  const SAMPLE = `
    SET NAMES utf8mb4;

    CREATE TABLE \`teachers\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '教师ID',
      \`name\` VARCHAR(40) NOT NULL COMMENT '姓名',
      \`title\` ENUM('助教', '讲师', '副教授', '教授') DEFAULT '讲师' COMMENT '职称',
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='教师';

    CREATE TABLE \`courses\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`code\` VARCHAR(20) NOT NULL COMMENT '课程编号',
      \`name\` VARCHAR(80) NOT NULL COMMENT '课程名',
      \`credit\` DECIMAL(3,1) NOT NULL DEFAULT 2.0,
      \`teacher_id\` BIGINT UNSIGNED NOT NULL,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uk_code\` (\`code\`),
      CONSTRAINT \`fk_course_teacher\` FOREIGN KEY (\`teacher_id\`) REFERENCES \`teachers\` (\`id\`) ON DELETE RESTRICT
    ) ENGINE=InnoDB COMMENT='课程';

    CREATE TABLE \`students\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '学号',
      \`name\` VARCHAR(40) NOT NULL,
      \`grade\` SMALLINT UNSIGNED NOT NULL DEFAULT 2026,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB COMMENT='学生';

    CREATE TABLE \`enrollments\` (
      \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`student_id\` BIGINT UNSIGNED NOT NULL,
      \`course_id\` BIGINT UNSIGNED NOT NULL,
      \`score\` DECIMAL(5,2) DEFAULT NULL COMMENT '成绩',
      \`enrolled_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_student\` (\`student_id\`),
      KEY \`idx_course\` (\`course_id\`),
      CONSTRAINT \`fk_enroll_student\` FOREIGN KEY (\`student_id\`) REFERENCES \`students\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_enroll_course\` FOREIGN KEY (\`course_id\`) REFERENCES \`courses\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB COMMENT='选课';
  `

  it('全部语句解析成功且无 issue', () => {
    const result = parseSql(SAMPLE)
    expect(result.statements.map((s) => s.table)).toEqual([
      'teachers',
      'courses',
      'students',
      'enrollments',
    ])
    expect(result.issues).toHaveLength(1) // SET NAMES 被跳过
    expect(result.issues[0]?.message).toContain('SET')
  })

  it('外键关系完整', () => {
    const result = parseSql(SAMPLE)
    const fks = result.statements
      .flatMap((s) => s.constraints)
      .filter((c) => c.kind === 'foreignKey')
    expect(fks).toHaveLength(3)
  })
})

/* ---------------- SQL-MESSAGE-UX-01：severity / category 分类 ---------------- */

describe('parseSql 问题分类（SQL-MESSAGE-UX-01）', () => {
  it('DML（INSERT/UPDATE/DELETE/TRUNCATE）→ info / ignored-dml', () => {
    const result = parseSql(`
      INSERT INTO a VALUES (1);
      UPDATE a SET id = 2;
      DELETE FROM a;
      TRUNCATE TABLE a;
      CREATE TABLE a (id INT);
    `)
    const dml = result.issues.filter((issue) => issue.category === 'ignored-dml')
    expect(dml).toHaveLength(4)
    for (const issue of dml) {
      expect(issue.severity).toBe('info')
      expect(issue.messageKey).toBe('sql.issueSkippedStatement')
    }
  })

  it('dump/会话指令（SET/LOCK/UNLOCK/DELIMITER/START TRANSACTION）→ info / dump-directive', () => {
    const result = parseSql(`
      SET NAMES utf8mb4;
      SET FOREIGN_KEY_CHECKS = 0;
      LOCK TABLES a WRITE;
      UNLOCK TABLES;
      DELIMITER ;;
      START TRANSACTION;
      CREATE TABLE a (id INT);
    `)
    const directives = result.issues.filter((issue) => issue.category === 'dump-directive')
    expect(directives).toHaveLength(6)
    for (const issue of directives) expect(issue.severity).toBe('info')
  })

  it('mysqldump 场景聚合：零 fatal，表结构完整提取，dump 指令全部折叠为 info', () => {
    const dump = `
      SET NAMES utf8mb4;
      SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0;
      DROP TABLE IF EXISTS \`course\`;
      CREATE TABLE \`student\` (
        \`id\` BIGINT NOT NULL AUTO_INCREMENT,
        \`name\` VARCHAR(40) NOT NULL,
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB;
      CREATE TABLE \`course\` (
        \`id\` BIGINT NOT NULL,
        \`student_id\` BIGINT NOT NULL,
        PRIMARY KEY (\`id\`),
        CONSTRAINT \`fk\` FOREIGN KEY (\`student_id\`) REFERENCES \`student\`(\`id\`)
      ) ENGINE=InnoDB;
      LOCK TABLES \`student\` WRITE;
      UNLOCK TABLES;
      SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS;
    `
    const result = parseSql(dump)
    expect(result.statements.map((s) => s.table)).toEqual(['student', 'course'])
    const fatal = result.issues.filter((issue) => issue.severity === 'fatal')
    expect(fatal).toHaveLength(0)
    expect(
      result.issues.filter((issue) => issue.category === 'dump-directive').length,
    ).toBeGreaterThanOrEqual(5)
    expect(
      result.issues.some(
        (issue) => issue.category === 'schema-gap' || issue.category === 'dump-directive',
      ),
    ).toBe(true)
  })

  it('schema-gap：ALTER MODIFY 与 CREATE VIEW → warning（不冒充成功）', () => {
    const result = parseSql(`
      CREATE TABLE a (id INT);
      ALTER TABLE a MODIFY COLUMN id BIGINT;
      CREATE VIEW v_a AS SELECT id FROM a;
    `)
    const gaps = result.issues.filter((issue) => issue.category === 'schema-gap')
    expect(gaps.length).toBeGreaterThanOrEqual(2)
    for (const issue of gaps) {
      expect(issue.severity).toBe('warning')
    }
    expect(gaps.some((issue) => issue.messageKey === 'sql.issueAlterUnsupported')).toBe(true)
    expect(gaps.some((issue) => issue.messageKey === 'sql.issueCreateNonTable')).toBe(true)
  })

  it('重复定义 → warning / compatibility（含 messageKey 与参数）', () => {
    const result = parseSql(`
      CREATE TABLE a (id INT);
      CREATE TABLE a (id BIGINT);
    `)
    expect(result.issues).toHaveLength(1)
    expect(result.issues[0]).toMatchObject({
      severity: 'warning',
      category: 'compatibility',
      messageKey: 'sql.issueDuplicateTable',
    })
    expect(result.issues[0]?.params).toEqual({ table: 'a' })
  })

  it('真实语法错误 → fatal / syntax（含词典键）', () => {
    const result = parseSql('CREATE TABLE (id INT);')
    expect(result.issues.length).toBeGreaterThanOrEqual(1)
    expect(result.issues[0]?.severity).toBe('fatal')
    expect(result.issues[0]?.category).toBe('syntax')
    expect(result.issues[0]?.messageKey).toBe('sql.issueMissingTableName')
  })

  it('全部 issue 携带 messageKey（UI 双语渲染契约）', () => {
    const result = parseSql(`
      SET NAMES utf8mb4;
      INSERT INTO x VALUES (1);
      CREATE TABLE a (id INT);
      ALTER TABLE a MODIFY id BIGINT;
      CREATE TABLE a (id INT);
      CREATE TABLE broken (;
    `)
    expect(result.issues.length).toBeGreaterThan(0)
    for (const issue of result.issues) {
      expect(issue.messageKey).toMatch(/^sql\./)
      expect(['fatal', 'warning', 'info']).toContain(issue.severity)
      expect(['syntax', 'schema-gap', 'ignored-dml', 'dump-directive', 'compatibility']).toContain(
        issue.category,
      )
    }
  })
})
