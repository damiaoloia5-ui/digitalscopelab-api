import type {
  ColumnDefinitionAst,
  ColumnTypeAst,
  CreateTableStatementAst,
  DefaultValueAst,
  ForeignKeyReference,
  ParseIssue,
  ParseIssueCategory,
  ParseIssueSeverity,
  ParseResult,
  ReferenceOption,
  TableConstraintAst,
} from './ast'
import { tokenize, type Token } from './tokenizer'

/**
 * MySQL CREATE TABLE 递归下降解析器。
 *
 * 设计要点：
 * - 非致命错误恢复：单条语句解析失败时记录 issue（行列）并跳到下一个 `;` 继续；
 * - 非 CREATE TABLE 语句（INSERT/DROP/ALTER…）按 SQL-MESSAGE-UX-01 分类跳过并记录
 *   （ignored-dml / dump-directive 为 info，schema-gap 为 warning，语法错误为 fatal）；
 * - 不追求覆盖全部 MySQL 语法，目标是真实课设/建库脚本的高质量子集。
 */

const CONSTRAINT_STARTERS = new Set([
  'PRIMARY',
  'UNIQUE',
  'FOREIGN',
  'CONSTRAINT',
  'KEY',
  'INDEX',
  'FULLTEXT',
  'SPATIAL',
  'CHECK',
  'EXCLUDE',
])

const REFERENCE_OPTIONS: Record<string, ReferenceOption> = {
  CASCADE: 'CASCADE',
  'SET NULL': 'SET NULL',
  RESTRICT: 'RESTRICT',
  'NO ACTION': 'NO ACTION',
  'SET DEFAULT': 'SET DEFAULT',
}

/** SQL-MESSAGE-UX-01：issue 元数据（severity/category/messageKey/params） */
export interface ParseIssueMeta {
  severity?: ParseIssueSeverity
  category?: ParseIssueCategory
  messageKey?: string
  params?: Record<string, string | number>
}

/** 非结构 DML：对 ER 提取无影响，info 级折叠呈现 */
const DML_KEYWORDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE', 'TRUNCATE'])

/** mysqldump / 客户端会话指令：对 ER 提取无影响，info 级折叠呈现 */
const DUMP_DIRECTIVE_KEYWORDS = new Set([
  'SET',
  'LOCK',
  'UNLOCK',
  'DELIMITER',
  'START',
  'COMMIT',
  'ROLLBACK',
  'BEGIN',
  'USE',
  'CALL',
  'ANALYZE',
  'OPTIMIZE',
  'FLUSH',
  'RESET',
  'PURGE',
  'SHOW',
  'DESCRIBE',
  'DESC',
  'EXPLAIN',
  'GRANT',
  'REVOKE',
  'GO', // SQL Server 批处理分隔符
])

/** 改变结构但 0.13 不支持的语句：warning 级（schema-gap），不冒充成功 */
const SCHEMA_GAP_KEYWORDS = new Set(['DROP', 'RENAME', 'CREATE', 'ALTER', 'COMMENT'])

class ParseError extends Error {
  readonly meta: ParseIssueMeta

  constructor(
    readonly token: Token,
    message: string,
    meta: ParseIssueMeta = {},
  ) {
    super(message)
    this.name = 'ParseError'
    this.meta = meta
  }
}

export class SqlParser {
  private readonly tokens: Token[]
  private pos = 0
  private readonly issues: ParseIssue[] = []
  private readonly statements: CreateTableStatementAst[] = []
  private readonly statementsByName = new Map<string, CreateTableStatementAst>()

  constructor(source: string) {
    this.tokens = tokenize(source)
  }

  parse(): ParseResult {
    while (this.peek().type !== 'eof') {
      try {
        this.parseStatement()
      } catch (error) {
        if (error instanceof ParseError) {
          this.issues.push({
            message: error.message,
            messageKey: error.meta.messageKey ?? 'sql.issueSyntax',
            params: error.meta.params,
            line: error.token.line,
            column: error.token.column,
            severity: error.meta.severity ?? 'fatal',
            category: error.meta.category ?? 'syntax',
          })
        } else {
          this.issues.push({
            message: '解析器内部错误',
            messageKey: 'sql.issueInternal',
            line: this.peek().line,
            column: this.peek().column,
            severity: 'fatal',
            category: 'syntax',
          })
        }
        this.recoverToStatementEnd()
      }
    }
    return { statements: this.statements, issues: this.issues }
  }

  /* ---------------- 语句层 ---------------- */

  private parseStatement(): void {
    this.skipSemis()

    // 语句前注释无法附着（tokenizer 丢弃），忽略
    if (this.peek().type === 'eof') return

    if (this.peek().upper === 'ALTER') {
      this.parseAlterTable()
      return
    }

    // DROP TABLE [IF EXISTS]：清理性语句，对 ER 结构无影响——静默跳过（info）
    if (this.peek().upper === 'DROP') {
      this.parseDropStatement()
      return
    }

    // COMMENT ON（PG/Oracle）：真实注释元数据——挂到表/列
    if (this.peek().upper === 'COMMENT') {
      this.parseCommentOn()
      return
    }

    if (this.peek().upper !== 'CREATE') {
      const startToken = this.peek()
      const keyword = startToken.upper || startToken.value || '未知语句'
      // SQL-MESSAGE-UX-01：按语句性质分类——DML/dump 指令为 info（安全忽略），
      // 结构性语句（DROP/CREATE VIEW 等）为 warning（schema-gap，不冒充成功）。
      const category: ParseIssueCategory = DML_KEYWORDS.has(keyword)
        ? 'ignored-dml'
        : DUMP_DIRECTIVE_KEYWORDS.has(keyword)
          ? 'dump-directive'
          : SCHEMA_GAP_KEYWORDS.has(keyword)
            ? 'schema-gap'
            : 'syntax'
      const severity: ParseIssueSeverity = category === 'syntax' ? 'fatal' : 'info'
      this.skipNonStructuralStatement()
      this.issues.push({
        message: `已跳过不支持的语句（${keyword}…），仅支持 CREATE TABLE / ALTER TABLE ADD`,
        messageKey: 'sql.issueSkippedStatement',
        params: { keyword },
        line: startToken.line,
        column: startToken.column,
        severity: category === 'schema-gap' ? 'warning' : severity,
        category,
      })
      return
    }

    const startToken = this.next() // CREATE

    // CREATE [OR REPLACE] [TEMPORARY|TEMP|GLOBAL|LOCAL|CACHED|MEMORY] ...
    for (;;) {
      const upper = this.peek().upper
      if (upper === 'OR') {
        this.next()
        this.expectIdent('REPLACE')
        continue
      }
      if (
        upper === 'TEMPORARY' ||
        upper === 'TEMP' ||
        upper === 'GLOBAL' ||
        upper === 'LOCAL' ||
        upper === 'CACHED' ||
        upper === 'MEMORY'
      ) {
        this.next()
        continue
      }
      break
    }

    // CREATE [UNIQUE|FULLTEXT|SPATIAL] INDEX name ON table (cols) —— 挂到既有表
    if (this.isIndexCreate()) {
      this.parseCreateIndex(startToken)
      return
    }

    // CREATE DATABASE/SCHEMA —— 环境语句，info 跳过
    if (this.peek().upper === 'DATABASE' || this.peek().upper === 'SCHEMA') {
      this.skipStatementAsInfo(startToken, 'CREATE DATABASE')
      return
    }

    // CREATE PROCEDURE/FUNCTION/TRIGGER/EVENT/VIEW —— 例程/视图：warning 跳过，
    // 例程体跳到 END 后的分号（体内分号不再引发级联错误）
    if (this.isRoutineCreate()) {
      this.parseRoutineCreate(startToken)
      return
    }

    if (this.peek().upper !== 'TABLE') {
      throw new ParseError(
        this.peek(),
        '仅支持 CREATE TABLE 语句（CREATE VIEW/DATABASE 等不支持）',
        {
          severity: 'warning',
          category: 'schema-gap',
          messageKey: 'sql.issueCreateNonTable',
        },
      )
    }
    this.next() // TABLE
    if (this.peek().upper === 'IF') {
      // IF NOT EXISTS
      this.next()
      this.expectIdent('NOT')
      this.expectIdent('EXISTS')
    }

    const qualifiedName = this.readQualifiedName()
    if (qualifiedName === null) {
      throw new ParseError(this.peek(), '缺少表名', { messageKey: 'sql.issueMissingTableName' })
    }

    // CREATE TABLE ... LIKE / AS SELECT 不支持
    if (this.peek().type === 'punct' && this.peek().value !== '(') {
      throw new ParseError(this.peek(), '不支持 CREATE TABLE LIKE / AS SELECT 形式', {
        severity: 'warning',
        category: 'schema-gap',
        messageKey: 'sql.issueCreateLike',
      })
    }
    this.expectPunct('(')

    const columns: ColumnDefinitionAst[] = []
    const constraints: TableConstraintAst[] = []

    for (;;) {
      this.skipSemis()
      if (this.isPunct(')')) break
      if (this.peek().type === 'eof') {
        throw new ParseError(this.peek(), '语句未闭合：缺少右括号', {
          messageKey: 'sql.issueUnclosedParen',
        })
      }

      if (this.looksLikeConstraint()) {
        const constraint = this.parseTableConstraint()
        if (constraint !== null) constraints.push(constraint)
      } else {
        columns.push(this.parseColumnDefinition())
      }

      if (this.isPunct(',')) {
        this.next()
        continue
      }
      break
    }
    this.expectPunct(')')

    const comment = this.parseTableOptions()

    const statement: CreateTableStatementAst = {
      table: qualifiedName.split('.').pop() ?? qualifiedName,
      qualifiedName,
      comment,
      columns,
      constraints,
      span: {
        startLine: startToken.line,
        startColumn: startToken.column,
        endLine: this.prev().line,
        endColumn: this.prev().column,
      },
    }

    // 重复 CREATE TABLE：按 MySQL 语义后者生效，但明确告警用户
    if (this.statementsByName.has(statement.table)) {
      this.issues.push({
        message: `表 ${statement.table} 被重复定义（以最后一次为准）`,
        messageKey: 'sql.issueDuplicateTable',
        params: { table: statement.table },
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'compatibility',
      })
      const previousIndex = this.statements.findIndex((item) => item.table === statement.table)
      if (previousIndex >= 0) this.statements.splice(previousIndex, 1)
    }

    this.statements.push(statement)
    this.statementsByName.set(statement.table, statement)
  }

  /* ---------------- 方言兼容语句（SQL-COMPAT） ---------------- */

  /** DROP TABLE/DATABASE/SCHEMA [IF EXISTS]：清理性语句，对 ER 无影响 → info 跳过；
   *  DROP INDEX（SQL-COMPAT-01）走专用分支：真正删除对应索引约束。 */
  private parseDropStatement(): void {
    const startToken = this.next() // DROP
    const objectType = this.peek().upper
    if (objectType === 'INDEX') {
      this.parseDropIndex(startToken)
      return
    }
    if (objectType === 'TABLE' || objectType === 'DATABASE' || objectType === 'SCHEMA') {
      this.next()
    }
    if (this.peek().upper === 'IF') {
      this.next()
      this.expectIdent('EXISTS')
    }
    this.recoverToStatementEnd()
    this.issues.push({
      message: `已跳过清理语句（DROP ${objectType}…），不影响实体提取`,
      messageKey: 'sql.issueDropSkipped',
      params: { keyword: objectType },
      line: startToken.line,
      column: startToken.column,
      severity: 'info',
      category: 'dump-directive',
    })
  }

  /**
   * DROP INDEX（SQL-COMPAT-01）：
   * - MySQL：DROP INDEX <name> ON <table>——按名删除既有 index/unique 约束；
   * - PG：DROP INDEX [IF EXISTS] <name>（无 ON）——全表按名查找删除；
   * - 找不到目标（表/索引不存在）→ warning / schema-gap，不冒充成功。
   */
  private parseDropIndex(startToken: Token): void {
    this.next() // INDEX
    if (this.peek().upper === 'IF') {
      this.next()
      this.expectIdent('EXISTS')
    }
    const nameToken = this.peek()
    if (nameToken.type !== 'ident') {
      this.recoverToStatementEnd()
      this.issues.push({
        message: 'DROP INDEX 后缺少索引名，已跳过',
        messageKey: 'sql.issueDropIndexNotFound',
        params: { name: '' },
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
      return
    }
    const name = this.next().value

    const warnMissing = (message: string, params: Record<string, string>): void => {
      this.issues.push({
        message,
        messageKey: 'sql.issueDropIndexNotFound',
        params,
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
    }

    if (this.peek().upper === 'ON') {
      this.next()
      const qualified = this.readQualifiedName()
      this.recoverToStatementEnd()
      if (qualified === null) {
        warnMissing(`DROP INDEX ${name}：缺少表名，已跳过`, { name })
        return
      }
      const table = qualified.split('.').pop() ?? qualified
      const statement = this.statementsByName.get(table)
      if (statement === undefined) {
        this.issues.push({
          message: `DROP INDEX ${name} 指向未定义的表 ${table}，已跳过`,
          messageKey: 'sql.issueDropIndexNoTable',
          params: { name, table },
          line: startToken.line,
          column: startToken.column,
          severity: 'warning',
          category: 'schema-gap',
        })
        return
      }
      if (!this.removeIndexConstraint(statement, name)) {
        warnMissing(`DROP INDEX ${name}：表 ${table} 上未找到该索引，已跳过`, { name })
      }
      return
    }

    // PG 形态（无 ON）：跨表按名查找（首个匹配即删除——索引名在 schema 内唯一）
    this.recoverToStatementEnd()
    for (const statement of this.statements) {
      if (this.removeIndexConstraint(statement, name)) return
    }
    warnMissing(`DROP INDEX ${name}：未找到对应索引，已跳过`, { name })
  }

  /** 从表约束中按名删除 index/unique 约束（返回是否删除） */
  private removeIndexConstraint(statement: CreateTableStatementAst, name: string): boolean {
    const index = statement.constraints.findIndex(
      (constraint) =>
        (constraint.kind === 'index' || constraint.kind === 'unique') && constraint.name === name,
    )
    if (index < 0) return false
    statement.constraints.splice(index, 1)
    return true
  }

  /** COMMENT ON TABLE t IS '…' / COMMENT ON COLUMN t.c IS '…'（PG/Oracle）→ 挂注释 */
  private parseCommentOn(): void {
    const startToken = this.next() // COMMENT
    const bail = (message: string): void => {
      this.recoverToStatementEnd()
      this.issues.push({
        message,
        messageKey: 'sql.issueCommentOn',
        line: startToken.line,
        column: startToken.column,
        severity: 'info',
        category: 'dump-directive',
      })
    }
    if (this.peek().upper !== 'ON') {
      bail('COMMENT ON 语法不完整，已跳过')
      return
    }
    this.next()
    const isTable = this.peek().upper === 'TABLE'
    const isColumn = this.peek().upper === 'COLUMN'
    if (!isTable && !isColumn) {
      bail('仅支持 COMMENT ON TABLE / COLUMN，已跳过')
      return
    }
    this.next()
    const qualified = this.readQualifiedName()
    if (qualified === null || this.peek().upper !== 'IS') {
      bail('COMMENT ON 语法不完整，已跳过')
      return
    }
    this.next()
    const text = this.peek()
    if (text.type !== 'string') {
      bail('COMMENT ON 注释应为字符串，已跳过')
      return
    }
    this.next()
    this.recoverToStatementEnd()
    if (isTable) {
      const table = qualified.split('.').pop() ?? qualified
      const statement = this.statementsByName.get(table)
      if (statement !== undefined) statement.comment ??= unescapeString(text.value)
      return
    }
    const parts = qualified.split('.')
    const column = parts.pop() ?? ''
    const table = parts.pop() ?? ''
    const target = this.statementsByName.get(table)?.columns.find((item) => item.name === column)
    if (target !== undefined) target.comment ??= unescapeString(text.value)
  }

  /** CREATE [UNIQUE|FULLTEXT|SPATIAL] INDEX 判定（lookahead，不消费） */
  private isIndexCreate(): boolean {
    const upper = this.peek().upper
    if (upper === 'INDEX') return true
    if (upper === 'UNIQUE' || upper === 'FULLTEXT' || upper === 'SPATIAL') {
      return this.tokens[this.pos + 1]?.upper === 'INDEX'
    }
    return false
  }

  /** CREATE [UNIQUE] INDEX name ON table (cols) → 挂到既有表 */
  private parseCreateIndex(startToken: Token): void {
    const unique = this.peek().upper === 'UNIQUE'
    if (unique || this.peek().upper === 'FULLTEXT' || this.peek().upper === 'SPATIAL') this.next()
    this.next() // INDEX
    const indexName = this.peek().type === 'ident' ? this.next().value : undefined
    if (this.peek().upper !== 'ON') {
      this.recoverToStatementEnd()
      this.issues.push({
        message: 'CREATE INDEX 缺少 ON 子句，已跳过',
        messageKey: 'sql.issueCreateIndex',
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
      return
    }
    this.next() // ON
    const qualified = this.readQualifiedName()
    if (qualified === null) {
      this.recoverToStatementEnd()
      return
    }
    const columns = this.isPunct('(') ? this.readColumnList() : []
    this.skipIndexOptions()
    this.recoverToStatementEnd()
    const table = qualified.split('.').pop() ?? qualified
    const statement = this.statementsByName.get(table)
    if (statement === undefined) {
      this.issues.push({
        message: `CREATE INDEX 指向未定义的表 ${table}，已跳过`,
        messageKey: 'sql.issueCreateIndexNoTable',
        params: { table },
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
      return
    }
    statement.constraints.push({ kind: unique ? 'unique' : 'index', name: indexName, columns })
  }

  /** 例程/视图判定（含 DEFINER= 前缀，lookahead 不消费） */
  private isRoutineCreate(): boolean {
    let look = this.pos
    let token: Token | undefined = this.tokens[look]
    if (token?.upper === 'DEFINER') {
      look += 1
      if (this.tokens[look]?.value === '=') {
        look += 1
        const ROUTINE_HEADS = ['PROCEDURE', 'FUNCTION', 'TRIGGER', 'EVENT', 'VIEW']
        for (;;) {
          const current: Token | undefined = this.tokens[look]
          if (current === undefined || current.type === 'eof') break
          if (ROUTINE_HEADS.includes(current.upper)) break
          look += 1
        }
      }
      token = this.tokens[look]
    }
    if (token?.upper === 'AGGREGATE') token = this.tokens[look + 1]
    const upper = token?.upper ?? ''
    return (
      upper === 'PROCEDURE' ||
      upper === 'FUNCTION' ||
      upper === 'TRIGGER' ||
      upper === 'EVENT' ||
      upper === 'VIEW'
    )
  }

  /** 例程/视图跳过：例程体（BEGIN…END 内含分号）跳到 END，不引发级联错误 */
  private parseRoutineCreate(startToken: Token): void {
    let kind = '视图'
    if (this.peek().upper === 'DEFINER') {
      this.next()
      if (this.isPunct('=')) this.next()
      const ROUTINE_HEADS = ['PROCEDURE', 'FUNCTION', 'TRIGGER', 'EVENT', 'VIEW']
      for (;;) {
        const current = this.peek()
        if (current.type === 'eof') break
        if (current.type === 'ident' && ROUTINE_HEADS.includes(current.upper)) break
        this.next()
      }
    }
    if (this.peek().upper === 'AGGREGATE') this.next()
    const upper = this.peek().upper
    if (upper === 'PROCEDURE' || upper === 'FUNCTION' || upper === 'TRIGGER' || upper === 'EVENT') {
      kind = '存储例程'
      this.next()
      this.recoverToRoutineEnd()
    } else {
      this.recoverToStatementEnd()
    }
    this.issues.push({
      message: `已跳过${kind}定义（对 ER 实体提取无影响）`,
      messageKey: 'sql.issueRoutineSkipped',
      params: { kind },
      line: startToken.line,
      column: startToken.column,
      severity: 'info',
      category: 'dump-directive',
    })
  }

  /** 例程体恢复：匹配块关键字与 END，容忍体内分号与 DELIMITER ;; 结尾 */
  private recoverToRoutineEnd(): void {
    let depth = 0
    while (this.peek().type !== 'eof') {
      const token = this.next()
      if (token.type !== 'ident') continue
      if (
        token.upper === 'BEGIN' ||
        token.upper === 'CASE' ||
        token.upper === 'IF' ||
        token.upper === 'LOOP' ||
        token.upper === 'REPEAT' ||
        token.upper === 'WHILE'
      ) {
        depth += 1
      } else if (token.upper === 'END') {
        depth -= 1
        if (depth <= 0) {
          if (this.isPunct(';')) {
            this.next()
            if (this.isPunct(';')) this.next()
          }
          return
        }
      }
    }
  }

  /** 语句起始关键字（保守跳过的停点——无分号语句如 GO 不吞下一条） */
  private static readonly STATEMENT_STARTERS = new Set([
    'CREATE',
    'ALTER',
    'DROP',
    'COMMENT',
    'INSERT',
    'UPDATE',
    'DELETE',
    'REPLACE',
    'MERGE',
    'TRUNCATE',
    'SET',
    'LOCK',
    'UNLOCK',
    'USE',
    'GRANT',
    'REVOKE',
    'CALL',
    'SHOW',
    'DESCRIBE',
    'DESC',
    'EXPLAIN',
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
    'START',
    'DELIMITER',
    'GO',
    'ANALYZE',
    'OPTIMIZE',
    'FLUSH',
    'RESET',
    'PURGE',
  ])

  /** 非结构语句保守跳过：消费到 ';'（含）或下一语句起始关键字（不含） */
  private skipNonStructuralStatement(): void {
    // 先消费语句首 token（保证至少前进）
    if (this.peek().type !== 'eof') this.next()
    while (this.peek().type !== 'eof') {
      if (this.isPunct(';')) {
        this.next()
        return
      }
      const next = this.peek()
      if (next.type === 'ident' && SqlParser.STATEMENT_STARTERS.has(next.upper)) return
      this.next()
    }
  }

  /** 环境性语句整体跳过（info） */
  private skipStatementAsInfo(startToken: Token, what: string): void {
    this.recoverToStatementEnd()
    this.issues.push({
      message: `已跳过${what}语句（对 ER 实体提取无影响）`,
      messageKey: 'sql.issueSkippedStatement',
      params: { keyword: what },
      line: startToken.line,
      column: startToken.column,
      severity: 'info',
      category: 'dump-directive',
    })
  }

  /**
   * ALTER TABLE ... ADD（product-driven 子集）：
   * ADD PRIMARY KEY / ADD UNIQUE [KEY] / ADD [CONSTRAINT x] FOREIGN KEY ... REFERENCES ...
   * 其他 ALTER 形式记 issue 后跳过。
   */
  private parseAlterTable(): void {
    const startToken = this.next() // ALTER
    this.expectIdent('TABLE')
    const tableName = this.readQualifiedName()
    if (tableName === null)
      throw new ParseError(this.peek(), 'ALTER TABLE 后缺少表名', {
        messageKey: 'sql.issueAlterMissingName',
      })
    const table = tableName.split('.').pop() ?? tableName
    const statement = this.statementsByName.get(table)
    if (statement === undefined) {
      throw new ParseError(startToken, `ALTER TABLE ${table}：找不到对应的 CREATE TABLE`, {
        severity: 'warning',
        category: 'schema-gap',
        messageKey: 'sql.issueAlterNoTable',
        params: { table },
      })
    }

    // ALTER TABLE ... DROP（SQL-COMPAT-01）：DROP [COLUMN] c 真正删除列并清理引用它的
    // 约束；DROP INDEX/KEY name 删除索引；其余 DROP 形态（PRIMARY/FOREIGN KEY 等）info 跳过
    if (this.peek().upper === 'DROP') {
      this.parseAlterDropClause(startToken, table, statement)
      return
    }

    // ALTER TABLE ... MODIFY/ALTER COLUMN 修改（PG: ALTER COLUMN x TYPE ... / SET ... / DROP ...；
    // MySQL: MODIFY [COLUMN] coldef）——SQL-COMPAT-01：新定义整体生效（注释未提及时沿用）
    if (this.peek().upper === 'MODIFY' || this.peek().upper === 'ALTER') {
      this.next() // MODIFY / ALTER
      if (this.peek().upper === 'COLUMN') this.next()
      const name = this.readIdentifier('列名')
      // PG 形态：ALTER COLUMN x TYPE varchar(50) / SET NOT NULL / SET DEFAULT ... / DROP NOT NULL
      if (this.peek().upper === 'TYPE') this.next()
      if (this.peek().upper === 'SET' || this.peek().upper === 'DROP') {
        const patch = this.parseColumnAlterAction()
        this.recoverToStatementEnd()
        this.applyColumnAlterPatch(statement, name, patch, startToken)
        return
      }
      const updated = this.parseColumnDefinitionFromName(name)
      this.recoverToStatementEnd()
      this.applyModifyColumn(statement, name, updated, startToken)
      return
    }

    // ALTER TABLE ... CHANGE [COLUMN] old new <coldef>（MySQL 重命名）
    if (this.peek().upper === 'CHANGE') {
      this.next()
      if (this.peek().upper === 'COLUMN') this.next()
      const oldName = this.readIdentifier('原列名')
      const newName = this.readIdentifier('新列名')
      const updated = this.parseColumnDefinitionFromName(newName)
      this.recoverToStatementEnd()
      const index = statement.columns.findIndex((item) => item.name === oldName)
      if (index >= 0) {
        updated.comment ??= statement.columns[index]?.comment
        statement.columns[index] = updated
        // 重命名传播：表级约束中的旧列名同步改写（MySQL 列改名后 FK/索引引用跟随）
        if (oldName !== newName) {
          for (const constraint of statement.constraints) {
            constraint.columns = constraint.columns.map((column) =>
              column === oldName ? newName : column,
            )
          }
        }
      } else {
        statement.columns.push(updated)
      }
      return
    }

    if (this.peek().upper !== 'ADD') {
      const unsupported = this.peek().upper
      this.recoverToStatementEnd()
      this.issues.push({
        message: `ALTER TABLE ${table} 使用了暂不支持的子句（${unsupported}…），已跳过`,
        messageKey: 'sql.issueAlterUnsupported',
        params: { table, clause: unsupported },
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
      return
    }
    this.next() // ADD

    // ADD CONSTRAINT <name> DEFAULT <value> FOR <col> [WITH VALUES]（SQL Server 默认约束）→ 跳过
    {
      const save = this.pos
      let defaultName: string | undefined
      if (this.peek().upper === 'CONSTRAINT') {
        this.next()
        if (this.peek().type === 'ident' && !CONSTRAINT_STARTERS.has(this.peek().upper)) {
          defaultName = this.next().value
        }
      }
      if (this.peek().upper === 'DEFAULT') {
        this.next()
        this.parseDefaultValue()
        if (this.peek().upper === 'FOR') {
          this.next()
          this.next() // 列名
          if (this.peek().upper === 'WITH') {
            this.next()
            if (this.peek().upper === 'VALUES') this.next()
          }
          this.recoverToStatementEnd()
          this.issues.push({
            message: `已跳过默认值约束${defaultName ? `（${defaultName}）` : ''}（列默认值以列定义为准）`,
            messageKey: 'sql.issueDefaultConstraintSkipped',
            params: defaultName ? { name: defaultName } : undefined,
            line: startToken.line,
            column: startToken.column,
            severity: 'info',
            category: 'dump-directive',
          })
          return
        }
      }
      this.pos = save // 回退：不是 DEFAULT 约束，走正常 ADD 流程
    }

    // ADD CONSTRAINT <name> ...
    let explicitName: string | undefined
    if (this.peek().upper === 'CONSTRAINT') {
      this.next()
      if (this.peek().type === 'ident' && !CONSTRAINT_STARTERS.has(this.peek().upper)) {
        explicitName = this.next().value
      }
    }

    if (this.peek().upper === 'PRIMARY') {
      this.next()
      if (this.peek().upper === 'KEY') this.next()
      const columns = this.readColumnList()
      this.skipIndexOptions()
      // 列级 PK 标志同步
      const pkSet = new Set(columns)
      for (const column of statement.columns) {
        if (pkSet.has(column.name)) {
          column.primaryKey = true
          column.nullable = false
        }
      }
      statement.constraints.push({ kind: 'primaryKey', name: explicitName, columns })
      return
    }

    if (this.peek().upper === 'UNIQUE') {
      this.next()
      if (this.peek().upper === 'KEY' || this.peek().upper === 'INDEX') this.next()
      const name = this.maybeIndexName() ?? explicitName
      const columns = this.readColumnList()
      this.skipIndexOptions()
      statement.constraints.push({ kind: 'unique', name, columns })
      return
    }

    if (
      this.peek().upper === 'FOREIGN' ||
      this.peek().upper === 'KEY' ||
      this.peek().upper === 'INDEX'
    ) {
      // ADD FOREIGN KEY / ADD KEY(普通索引)/ ADD INDEX——索引名保留（DROP INDEX 按名对账）
      if (this.peek().upper === 'KEY' || this.peek().upper === 'INDEX') {
        this.next()
        const name = this.maybeIndexName() ?? explicitName
        const columns = this.readColumnList()
        this.skipIndexOptions()
        statement.constraints.push({ kind: 'index', name, columns })
        return
      }
      this.next() // FOREIGN
      this.expectIdent('KEY')
      const name =
        this.peek().type === 'ident' && !CONSTRAINT_STARTERS.has(this.peek().upper)
          ? this.next().value
          : explicitName
      const columns = this.readColumnList()
      this.expectIdent('REFERENCES')
      const reference = this.parseReference()
      statement.constraints.push({
        kind: 'foreignKey',
        name,
        columns,
        reference,
        span: {
          startLine: startToken.line,
          startColumn: startToken.column,
          endLine: this.prev().line,
          endColumn: this.prev().column,
        },
      })
      return
    }

    // 其他 ADD 形式（如 ADD COLUMN）：按列定义处理（可选名称 COLUMN）
    if (this.peek().upper === 'COLUMN') this.next()
    statement.columns.push(this.parseColumnDefinition())
  }

  /** 以给定列名起头解析完整列定义（MODIFY/CHANGE 复用） */
  private parseColumnDefinitionFromName(name: string): ColumnDefinitionAst {
    const type = this.parseColumnType()
    const column: ColumnDefinitionAst = {
      name,
      type,
      nullable: true,
      autoIncrement: false,
      primaryKey: false,
      unique: false,
      span: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
    }
    // 复用主循环：临时把当前 token 流当作列选项序列
    return this.continueColumnOptions(column)
  }

  /**
   * ALTER TABLE ... DROP 子句分发（SQL-COMPAT-01）：
   * - DROP [COLUMN] <col>：删除列；引用该列的索引类约束剔除该列（空则整条删除），
   *   含该列的外键整条删除（外键不能悬空引用不存在的列）；
   * - DROP INDEX/KEY <name>：按名删除 index/unique 约束；
   * - DROP PRIMARY KEY / FOREIGN KEY / CONSTRAINT / CHECK：暂不支持 → info 跳过（不冒充成功）。
   */
  private parseAlterDropClause(
    startToken: Token,
    table: string,
    statement: CreateTableStatementAst,
  ): void {
    this.next() // DROP
    const clause = this.peek().upper

    if (clause === 'INDEX' || clause === 'KEY') {
      this.next()
      const name = this.readIdentifier('索引名')
      this.recoverToStatementEnd()
      if (!this.removeIndexConstraint(statement, name)) {
        this.issues.push({
          message: `ALTER TABLE ${table}：索引 ${name} 不存在，DROP INDEX 未生效`,
          messageKey: 'sql.issueAlterDropIndexMissing',
          params: { table, name },
          line: startToken.line,
          column: startToken.column,
          severity: 'warning',
          category: 'schema-gap',
        })
      }
      return
    }

    const isColumnForm =
      clause === 'COLUMN' ||
      (clause !== 'PRIMARY' &&
        clause !== 'FOREIGN' &&
        clause !== 'CONSTRAINT' &&
        clause !== 'CHECK' &&
        clause !== 'EXCLUDE')
    if (isColumnForm && this.peek().type === 'ident') {
      if (clause === 'COLUMN') this.next()
      const name = this.readIdentifier('列名')
      this.recoverToStatementEnd()
      const index = statement.columns.findIndex((item) => item.name === name)
      if (index < 0) {
        this.issues.push({
          message: `ALTER TABLE ${table}：列 ${name} 不存在，DROP COLUMN 未生效`,
          messageKey: 'sql.issueAlterColumnMissing',
          params: { table, column: name },
          line: startToken.line,
          column: startToken.column,
          severity: 'warning',
          category: 'schema-gap',
        })
        return
      }
      statement.columns.splice(index, 1)
      const kept: TableConstraintAst[] = []
      for (const constraint of statement.constraints) {
        if (constraint.kind === 'foreignKey') {
          // 含该列的外键整条删除（外键不能悬空引用不存在的列）
          if (!constraint.columns.includes(name)) kept.push(constraint)
          continue
        }
        if (
          constraint.kind === 'primaryKey' ||
          constraint.kind === 'unique' ||
          constraint.kind === 'index'
        ) {
          const remaining = constraint.columns.filter((column) => column !== name)
          if (remaining.length > 0) kept.push({ ...constraint, columns: remaining })
          continue
        }
        kept.push(constraint)
      }
      statement.constraints = kept
      return
    }

    // 其余 DROP 形态：info 跳过（清理性子句，不回放）
    this.recoverToStatementEnd()
    this.issues.push({
      message: `已跳过 ALTER TABLE ${table} 的 DROP ${clause} 子句（暂不支持，不影响既有实体提取）`,
      messageKey: 'sql.issueAlterDropSkipped',
      params: { table, clause },
      line: startToken.line,
      column: startToken.column,
      severity: 'info',
      category: 'dump-directive',
    })
  }

  /** PG 列级 ALTER 动作：SET NOT NULL / SET DEFAULT v / DROP NOT NULL / DROP DEFAULT */
  private parseColumnAlterAction():
    { nullable: boolean } | { defaultValue: ColumnDefinitionAst['defaultValue'] } {
    const isSet = this.next().upper === 'SET' // 消费 SET / DROP
    const keyword = this.next().upper
    if (isSet && keyword === 'NOT') {
      this.expectIdent('NULL')
      return { nullable: false }
    }
    if (isSet && keyword === 'DEFAULT') {
      return { defaultValue: this.parseDefaultValue() }
    }
    if (!isSet && keyword === 'NOT') {
      this.expectIdent('NULL')
      return { nullable: true }
    }
    if (!isSet && keyword === 'DEFAULT') {
      return { defaultValue: undefined }
    }
    throw new ParseError(this.prev(), '期望 SET/DROP 后跟 NOT NULL 或 DEFAULT', {
      messageKey: 'sql.issueAlterAction',
    })
  }

  /** PG 列级动作应用（列不存在 → warning / schema-gap） */
  private applyColumnAlterPatch(
    statement: CreateTableStatementAst,
    name: string,
    patch: ReturnType<SqlParser['parseColumnAlterAction']>,
    startToken: Token,
  ): void {
    const target = statement.columns.find((item) => item.name === name)
    if (target === undefined) {
      this.issues.push({
        message: `ALTER TABLE ${statement.table}：列 ${name} 不存在，ALTER COLUMN 未生效`,
        messageKey: 'sql.issueAlterColumnMissing',
        params: { table: statement.table, column: name },
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
      return
    }
    if ('nullable' in patch) target.nullable = patch.nullable
    else target.defaultValue = patch.defaultValue
  }

  /**
   * MODIFY 应用（SQL-COMPAT-01）：MySQL 语义——新定义整体替换旧列
   * （类型/约束/默认值全以新定义为准），仅注释在新定义未提及时沿用（0.13 既定行为）。
   */
  private applyModifyColumn(
    statement: CreateTableStatementAst,
    name: string,
    updated: ColumnDefinitionAst,
    startToken: Token,
  ): void {
    const index = statement.columns.findIndex((item) => item.name === name)
    if (index < 0) {
      this.issues.push({
        message: `ALTER TABLE ${statement.table}：列 ${name} 不存在，MODIFY 未生效`,
        messageKey: 'sql.issueAlterColumnMissing',
        params: { table: statement.table, column: name },
        line: startToken.line,
        column: startToken.column,
        severity: 'warning',
        category: 'schema-gap',
      })
      return
    }
    updated.comment ??= statement.columns[index]?.comment
    statement.columns[index] = updated
  }

  /* ---------------- 列定义 ---------------- */

  private looksLikeConstraint(): boolean {
    const token = this.peek()
    if (token.type !== 'ident') return false
    return CONSTRAINT_STARTERS.has(token.upper)
  }

  private parseColumnDefinition(): ColumnDefinitionAst {
    const start = this.peek()
    const name = this.readIdentifier('列名')
    const type = this.parseColumnType()

    const column: ColumnDefinitionAst = {
      name,
      type,
      nullable: true,
      autoIncrement: false,
      primaryKey: false,
      unique: false,
      span: { startLine: start.line, startColumn: start.column, endLine: 0, endColumn: 0 },
    }

    return this.continueColumnOptions(column)
  }

  /** 列选项循环（parseColumnDefinition / parseColumnDefinitionFromName 共用） */
  private continueColumnOptions(column: ColumnDefinitionAst): ColumnDefinitionAst {
    for (;;) {
      const token = this.peek()

      if (this.isPunct(',') || this.isPunct(')') || this.isPunct(';')) break
      if (token.type === 'eof') break

      if (token.type === 'ident') {
        switch (token.upper) {
          case 'NOT': {
            this.next()
            if (this.peek().upper === 'FOR') {
              this.next()
              if (this.peek().upper === 'REPLICATION') this.next()
              continue
            }
            if (this.peek().upper === 'ENFORCED') {
              this.next()
              continue
            }
            this.expectIdent('NULL')
            column.nullable = false
            continue
          }
          case 'NULL': {
            this.next()
            column.nullable = true
            continue
          }
          case 'DEFAULT': {
            this.next()
            column.defaultValue = this.parseDefaultValue()
            continue
          }
          case 'AUTO_INCREMENT': {
            this.next()
            column.autoIncrement = true
            continue
          }
          case 'PRIMARY': {
            this.next()
            if (this.peek().upper === 'KEY') this.next()
            column.primaryKey = true
            column.nullable = false
            continue
          }
          case 'UNIQUE': {
            this.next()
            if (this.peek().upper === 'KEY') this.next()
            column.unique = true
            continue
          }
          case 'KEY': {
            this.next()
            column.unique = true
            continue
          }
          case 'COMMENT': {
            this.next()
            const text = this.peek()
            if (text.type !== 'string')
              throw new ParseError(text, 'COMMENT 后应为字符串', {
                messageKey: 'sql.issueCommentString',
              })
            this.next()
            column.comment = unescapeString(text.value)
            continue
          }
          case 'ON': {
            // ON UPDATE CURRENT_TIMESTAMP [(n)]
            this.next()
            this.expectIdent('UPDATE')
            this.expectCurrentTimestamp()
            continue
          }
          case 'COLLATE': {
            this.next()
            this.next() // 排序规则名
            continue
          }
          case 'CHARACTER': {
            this.next()
            if (this.peek().upper === 'SET') this.next()
            this.next() // 字符集名
            continue
          }
          case 'CHARSET': {
            this.next()
            this.next()
            continue
          }
          case 'REFERENCES': {
            this.next()
            column.foreignKeyReference = this.parseReference()
            continue
          }
          case 'CHECK': {
            this.next()
            this.skipParenthesized()
            continue
          }
          case 'GENERATED': {
            this.next()
            this.expectIdent('ALWAYS')
            this.expectIdent('AS')
            this.skipParenthesized()
            if (this.peek().upper === 'STORED' || this.peek().upper === 'VIRTUAL') this.next()
            continue
          }
          case 'AS': {
            this.next()
            this.skipParenthesized()
            if (this.peek().upper === 'STORED' || this.peek().upper === 'VIRTUAL') this.next()
            continue
          }
          case 'FIRST': {
            // ALTER 列位置（MODIFY/CHANGE ... FIRST）：位置语义不回放，消费即可
            this.next()
            continue
          }
          case 'AFTER': {
            this.next()
            this.next() // 参照列名
            continue
          }
          case 'COLUMN_FORMAT':
          case 'STORAGE':
          case 'SRID': {
            this.next()
            this.next()
            continue
          }
          case 'BINARY': {
            this.next()
            continue
          }
          case 'AUTOINCREMENT': {
            // SQLite：PRIMARY KEY AUTOINCREMENT
            this.next()
            column.autoIncrement = true
            continue
          }
          case 'INVISIBLE':
          case 'VISIBLE':
          case 'ENFORCED':
          case 'ROWGUIDCOL':
          case 'SPARSE': {
            this.next()
            continue
          }
          case 'IDENTITY': {
            // SQL Server：IDENTITY(1,1)
            this.next()
            if (this.isPunct('(')) {
              this.next()
              this.readUnsignedInteger('IDENTITY 种子')
              if (this.isPunct(',')) {
                this.next()
                this.readUnsignedInteger('IDENTITY 增量')
              }
              this.expectPunct(')')
            }
            column.autoIncrement = true
            continue
          }
          case 'FOR': {
            // NOT FOR REPLICATION 的后半（NOT 分支已消费 NOT）
            this.next()
            if (this.peek().upper === 'REPLICATION') this.next()
            continue
          }
          case 'WITH': {
            // WITH VALUES（ALTER 默认约束尾缀）/ WITH FILLFACTOR=..
            this.next()
            if (this.peek().upper === 'VALUES') {
              this.next()
              continue
            }
            // WITH (opt=..) 或 WITH opt=..
            if (this.isPunct('(')) {
              this.skipParenthesized()
              continue
            }
            this.skipIndexOptions()
            continue
          }
          default: {
            throw new ParseError(token, `无法识别的列选项「${token.value}」`, {
              severity: 'warning',
              category: 'schema-gap',
              messageKey: 'sql.issueUnknownColumnOption',
              params: { option: token.value },
            })
          }
        }
      }

      if (token.type === 'punct' && token.value === '=') {
        this.next()
        this.next()
        continue
      }

      throw new ParseError(token, `意外的记号「${token.value || token.type}」`, {
        messageKey: 'sql.issueUnexpectedToken',
        params: { token: token.value || token.type },
      })
    }

    column.span.endLine = this.prev().line
    column.span.endColumn = this.prev().column
    return column
  }

  private parseColumnType(): ColumnTypeAst {
    const base = this.peek()
    if (base.type !== 'ident')
      throw new ParseError(base, '缺少列类型', { messageKey: 'sql.issueMissingColumnType' })

    let name = this.next().upper

    // 多词类型：DOUBLE PRECISION / CHARACTER VARYING / NATIONAL CHAR/VARCHAR
    if (name === 'DOUBLE' && this.peek().upper === 'PRECISION') {
      this.next()
      name = 'DOUBLE PRECISION'
    } else if (name === 'NATIONAL') {
      const next = this.next().upper
      name = `NATIONAL ${next}`
    } else if (name === 'CHARACTER' && this.peek().upper === 'VARYING') {
      this.next()
      name = 'VARCHAR'
    } else if (name === 'LONG' && this.peek().upper === 'VARCHAR') {
      this.next()
      name = 'MEDIUMTEXT'
    }

    const type: ColumnTypeAst = { name }

    if (this.isPunct('(')) {
      this.next()
      if (name === 'ENUM' || name === 'SET') {
        const values: string[] = []
        for (;;) {
          const value = this.peek()
          if (value.type === 'string') {
            this.next()
            values.push(unescapeString(value.value))
          } else if (value.type === 'ident') {
            this.next()
            values.push(value.value)
          }
          if (this.isPunct(',')) {
            this.next()
            continue
          }
          break
        }
        type.values = values
        this.expectPunct(')')
      } else if (this.peek().type === 'ident' && this.peek().upper === 'MAX') {
        // SQL Server：NVARCHAR(MAX) / VARCHAR(MAX)——MAX 非数字长度
        this.next()
        this.expectPunct(')')
      } else {
        const length = this.readUnsignedInteger('类型长度')
        type.length = length
        if (this.isPunct(',')) {
          this.next()
          type.scale = this.readUnsignedInteger('小数位')
        }
        this.expectPunct(')')
        // TIMESTAMP(6) 之类括号后仍可跟 CURRENT_TIMESTAMP
      }
    }

    for (;;) {
      const next = this.peek()
      if (next.type === 'ident' && next.upper === 'UNSIGNED') {
        this.next()
        type.unsigned = true
        continue
      }
      if (next.type === 'ident' && next.upper === 'ZEROFILL') {
        this.next()
        type.zerofill = true
        continue
      }
      break
    }

    return type
  }

  private parseDefaultValue(): DefaultValueAst {
    const token = this.peek()

    if (token.type === 'string') {
      this.next()
      return { kind: 'literal', value: unescapeString(token.value) }
    }
    if (token.type === 'number') {
      this.next()
      return { kind: 'literal', value: token.value }
    }
    if (token.type === 'punct' && token.value === '-') {
      this.next()
      const value = this.peek()
      if (value.type !== 'number')
        throw new ParseError(value, '负号后应为数字', { messageKey: 'sql.issueNegativeNumber' })
      this.next()
      return { kind: 'literal', value: `-${value.value}` }
    }
    if (token.type === 'ident') {
      if (token.upper === 'NULL') {
        this.next()
        return { kind: 'null' }
      }
      if (token.upper === 'TRUE' || token.upper === 'FALSE') {
        this.next()
        return { kind: 'literal', value: token.upper === 'TRUE' ? '1' : '0' }
      }
      if (token.upper === 'CURRENT_TIMESTAMP') {
        const precision = this.expectCurrentTimestamp()
        return { kind: 'currentTimestamp', precision }
      }
      if (token.upper === 'CURRENT_DATE' || token.upper === 'CURRENT_TIME') {
        this.next()
        this.skipOptionalParens()
        return { kind: 'expression', value: token.upper }
      }
      // 先消费该标识符，再看后随括号/字符串
      this.next()
      // NOW()/CURDATE()/uuid() 等函数默认值：消费括号并按表达式记录
      if (this.isPunct('(')) {
        this.next()
        if (!this.isPunct(')')) {
          // 函数参数兜底（CURRENT_TIMESTAMP(6) 已在上面专门处理）
          this.skipParenthesizedFromInside()
        } else {
          this.next()
        }
        return { kind: 'expression', value: token.upper }
      }
      // 位串默认 b'0'/B'1'：ident b + 紧随字符串
      if ((token.value === 'b' || token.value === 'B') && this.peek().type === 'string') {
        const bits = this.next()
        return { kind: 'literal', value: `b'${bits.value}'` }
      }
      // 其他裸标识按字面值处理
      return { kind: 'literal', value: token.value }
    }
    if (this.isPunct('(')) {
      return { kind: 'expression', value: this.captureParenthesized() }
    }

    throw new ParseError(token, '无法解析 DEFAULT 值', { messageKey: 'sql.issueDefaultValue' })
  }

  /** 消费 CURRENT_TIMESTAMP [(n)]，返回精度 */
  private expectCurrentTimestamp(): number | undefined {
    this.expectIdent('CURRENT_TIMESTAMP')
    if (this.isPunct('(')) {
      this.next()
      const precision = this.readUnsignedInteger('精度')
      this.expectPunct(')')
      return precision
    }
    return undefined
  }

  /* ---------------- 表级约束 ---------------- */

  private parseTableConstraint(): TableConstraintAst | null {
    const start = this.peek()
    let explicitName: string | undefined
    let sawConstraintKeyword = false

    if (this.peek().upper === 'CONSTRAINT') {
      this.next()
      sawConstraintKeyword = true
      // CONSTRAINT <name> 或直接跟约束类型
      if (this.peek().type === 'ident' && !CONSTRAINT_STARTERS.has(this.peek().upper)) {
        explicitName = this.next().value
      }
    }

    const keyword = this.peek().upper

    if (keyword === 'PRIMARY') {
      this.next()
      if (this.peek().upper === 'KEY') this.next()
      const columns = this.readColumnList()
      this.skipIndexOptions()
      return { kind: 'primaryKey', name: explicitName, columns }
    }

    if (keyword === 'UNIQUE') {
      this.next()
      if (this.peek().upper === 'KEY' || this.peek().upper === 'INDEX') this.next()
      const name = this.maybeIndexName() ?? explicitName
      const columns = this.readColumnList()
      this.skipIndexOptions()
      return { kind: 'unique', name, columns }
    }

    if (
      keyword === 'KEY' ||
      keyword === 'INDEX' ||
      keyword === 'FULLTEXT' ||
      keyword === 'SPATIAL'
    ) {
      if (keyword === 'FULLTEXT' || keyword === 'SPATIAL') {
        this.next()
        if (this.peek().upper === 'KEY' || this.peek().upper === 'INDEX') this.next()
      } else {
        this.next()
      }
      const name = this.maybeIndexName() ?? explicitName
      const columns = this.readColumnList()
      this.skipIndexOptions()
      return { kind: 'index', name, columns }
    }

    if (keyword === 'FOREIGN') {
      this.next()
      this.expectIdent('KEY')
      const name =
        this.peek().type === 'ident' && !CONSTRAINT_STARTERS.has(this.peek().upper)
          ? this.next().value
          : undefined
      const columns = this.readColumnList()
      this.expectIdent('REFERENCES')
      const reference = this.parseReference()
      return {
        kind: 'foreignKey',
        name: name ?? explicitName,
        columns,
        reference,
        span: {
          startLine: start.line,
          startColumn: start.column,
          endLine: this.prev().line,
          endColumn: this.prev().column,
        },
      }
    }

    if (keyword === 'CHECK' || keyword === 'EXCLUDE') {
      this.next()
      this.skipParenthesized()
      if (this.peek().upper === 'NOT') {
        this.next()
        if (this.peek().upper === 'ENFORCED') this.next()
      } else if (this.peek().upper === 'ENFORCED') {
        this.next()
      }
      return null
    }

    if (sawConstraintKeyword) {
      throw new ParseError(
        this.peek(),
        'CONSTRAINT 后缺少约束类型（PRIMARY KEY/UNIQUE/FOREIGN KEY/CHECK）',
      )
    }

    throw new ParseError(this.peek(), '无法解析的表级定义', {
      messageKey: 'sql.issueTableDefinition',
    })
  }

  private parseReference(): ForeignKeyReference {
    const tableName = this.readQualifiedName()
    if (tableName === null)
      throw new ParseError(this.peek(), 'REFERENCES 后缺少表名', {
        messageKey: 'sql.issueReferencesName',
      })

    const reference: ForeignKeyReference = { table: tableName, columns: [] }
    if (this.isPunct('(')) {
      reference.columns = this.readColumnList()
    }

    for (;;) {
      const next = this.peek()
      if (next.type === 'ident' && next.upper === 'MATCH') {
        this.next()
        this.next()
        continue
      }
      if (next.type === 'ident' && next.upper === 'ON') {
        this.next()
        const action = this.next()
        if (action.upper !== 'DELETE' && action.upper !== 'UPDATE') {
          throw new ParseError(action, 'ON 后应为 DELETE 或 UPDATE', {
            messageKey: 'sql.issueOnAction',
          })
        }
        let option: ReferenceOption
        if (this.peek().upper === 'SET') {
          this.next()
          const second = this.next().upper
          if (second !== 'NULL' && second !== 'DEFAULT') {
            throw new ParseError(this.prev(), 'SET 后应为 NULL 或 DEFAULT', {
              messageKey: 'sql.issueOnSetAction',
            })
          }
          option = REFERENCE_OPTIONS[`SET ${second}`] ?? 'SET NULL'
        } else {
          const word = this.next().upper
          option = REFERENCE_OPTIONS[word] ?? 'RESTRICT'
        }
        if (action.upper === 'DELETE') reference.onDelete = option
        else reference.onUpdate = option
        continue
      }
      break
    }

    return reference
  }

  /** 索引名（可选）：ident 后紧跟 '(' 才视为名字 */
  private maybeIndexName(): string | undefined {
    if (this.peek().type === 'ident') {
      const save = this.pos
      const name = this.next().value
      if (this.isPunct('(')) return name
      this.pos = save
      return undefined
    }
    return undefined
  }

  /** 读取索引列列表：col(10) ASC/DESC, `a`, b(8) DESC */
  private readColumnList(): string[] {
    this.expectPunct('(')
    const columns: string[] = []
    for (;;) {
      const name = this.readIdentifier('列名')
      columns.push(name)
      if (this.isPunct('(')) {
        this.next()
        this.readUnsignedInteger('索引前缀长度')
        this.expectPunct(')')
      }
      if (this.peek().upper === 'ASC' || this.peek().upper === 'DESC') this.next()
      if (this.isPunct(',')) {
        this.next()
        continue
      }
      break
    }
    this.expectPunct(')')
    return columns
  }

  private skipIndexOptions(): void {
    // USING BTREE / HASH / KEY_BLOCK_SIZE = n / COMMENT 'x' / VISIBLE / INVISIBLE
    for (;;) {
      const next = this.peek()
      if (next.type === 'ident' && next.upper === 'USING') {
        this.next()
        this.next()
        continue
      }
      if (next.type === 'ident' && next.upper === 'KEY_BLOCK_SIZE') {
        this.next()
        if (this.isPunct('=')) this.next()
        this.next()
        continue
      }
      if (next.type === 'ident' && next.upper === 'COMMENT') {
        this.next()
        this.next()
        continue
      }
      if (next.type === 'ident' && (next.upper === 'VISIBLE' || next.upper === 'INVISIBLE')) {
        this.next()
        continue
      }
      // SQL Server：NONCLUSTERED/CLUSTERED、INCLUDE (cols)、WITH (opts)
      if (next.type === 'ident' && (next.upper === 'NONCLUSTERED' || next.upper === 'CLUSTERED')) {
        this.next()
        continue
      }
      if (next.type === 'ident' && next.upper === 'INCLUDE') {
        this.next()
        if (this.isPunct('(')) this.skipParenthesized()
        continue
      }
      if (next.type === 'ident' && next.upper === 'WITH') {
        this.next()
        if (this.isPunct('(')) this.skipParenthesized()
        continue
      }
      // PG：USING btree (col opclass...) 的 opclass 已由 readColumnList 覆盖
      break
    }
  }

  /* ---------------- 表选项 ---------------- */

  /** 解析右括号后的表选项直到 ; 或 EOF，返回表注释 */
  private parseTableOptions(): string | undefined {
    let comment: string | undefined
    for (;;) {
      const token = this.peek()
      if (token.type === 'eof') break
      if (this.isPunct(';')) {
        this.next()
        break
      }

      if (token.upper === 'COMMENT') {
        this.next()
        if (this.isPunct('=')) this.next()
        const text = this.peek()
        if (text.type === 'string') {
          this.next()
          comment = unescapeString(text.value)
          continue
        }
        throw new ParseError(text, '表 COMMENT 应为字符串', {
          messageKey: 'sql.issueCommentString',
        })
      }

      // 常规选项：ident [= value | (value)]；连写选项（DEFAULT CHARSET=utf8mb4）同样处理
      if (token.type === 'ident') {
        this.next()
        if (this.isPunct('=')) {
          this.next()
          this.skipOptionValue()
        } else if (this.isPunct('(')) {
          this.skipParenthesized()
        } else if (
          this.peek().type === 'ident' ||
          this.peek().type === 'string' ||
          this.peek().type === 'number'
        ) {
          // 形如 AUTO_INCREMENT 10 / DEFAULT CHARSET utf8mb4
          this.next()
        }
        continue
      }

      // 其他记号（意外符号）：跳过
      this.next()
    }
    return comment
  }

  private skipOptionValue(): void {
    const token = this.peek()
    if (token.type === 'ident' || token.type === 'string' || token.type === 'number') {
      this.next()
      return
    }
    if (this.isPunct('(')) {
      this.skipParenthesized()
    }
  }

  /* ---------------- 基础工具 ---------------- */

  private peek(): Token {
    return this.tokens[this.pos] ?? (this.tokens[this.tokens.length - 1] as Token)
  }

  private prev(): Token {
    return this.tokens[Math.max(0, this.pos - 1)] as Token
  }

  private next(): Token {
    const token = this.peek()
    if (token.type !== 'eof') this.pos += 1
    return token
  }

  private isPunct(value: string): boolean {
    const token = this.peek()
    return token.type === 'punct' && token.value === value
  }

  private expectPunct(value: string): void {
    if (!this.isPunct(value)) {
      const token = this.peek()
      if (token.type === 'eof') {
        throw new ParseError(token, `语句未闭合：缺少「${value}」`, {
          messageKey: 'sql.issueUnclosedExpect',
          params: { value },
        })
      }
      throw new ParseError(token, `期望「${value}」`, {
        messageKey: 'sql.issueExpectPunct',
        params: { value },
      })
    }
    this.next()
  }

  private expectIdent(upper: string): void {
    const token = this.peek()
    if (token.type !== 'ident' || token.upper !== upper) {
      throw new ParseError(token, `期望关键字 ${upper}`, {
        messageKey: 'sql.issueExpectKeyword',
        params: { keyword: upper },
      })
    }
    this.next()
  }

  private readIdentifier(what: string): string {
    const token = this.peek()
    if (token.type !== 'ident')
      throw new ParseError(token, `期望${what}`, {
        messageKey: 'sql.issueExpect',
        params: { what },
      })
    return this.next().value
  }

  private readQualifiedName(): string | null {
    if (this.peek().type !== 'ident') return null
    let name = this.next().value
    while (this.isPunct('.')) {
      this.next()
      const part = this.peek()
      if (part.type !== 'ident') break
      name += `.${this.next().value}`
    }
    return name
  }

  private readUnsignedInteger(what: string): number {
    const token = this.peek()
    if (token.type !== 'number' || !/^\d+$/.test(token.value)) {
      throw new ParseError(token, `期望${what}（数字）`, {
        messageKey: 'sql.issueExpectNumber',
        params: { what },
      })
    }
    this.next()
    return Number(token.value)
  }

  /** 已消费一个 '(' 后跳到匹配 ')'（用于默认值函数兜底） */
  private skipParenthesizedFromInside(): void {
    let depth = 1
    while (depth > 0) {
      const token = this.next()
      if (token.type === 'eof') throw new ParseError(token, '括号未闭合')
      if (token.type === 'punct' && token.value === '(') depth += 1
      if (token.type === 'punct' && token.value === ')') depth -= 1
    }
  }

  private skipParenthesized(): void {
    this.expectPunct('(')
    let depth = 1
    while (depth > 0) {
      const token = this.next()
      if (token.type === 'eof') throw new ParseError(token, '括号未闭合')
      if (token.type === 'punct' && token.value === '(') depth += 1
      if (token.type === 'punct' && token.value === ')') depth -= 1
    }
  }

  private captureParenthesized(): string {
    this.expectPunct('(')
    let depth = 1
    let text = ''
    while (depth > 0) {
      const token = this.next()
      if (token.type === 'eof') throw new ParseError(token, '括号未闭合')
      if (token.type === 'punct' && token.value === '(') depth += 1
      if (token.type === 'punct' && token.value === ')') {
        depth -= 1
        if (depth === 0) break
      }
      text += token.value
      if (token.type === 'ident' || token.type === 'string') text += ' '
    }
    return text.trim()
  }

  private skipOptionalParens(): void {
    if (this.isPunct('(')) this.skipParenthesized()
  }

  private skipSemis(): void {
    while (this.isPunct(';')) this.next()
  }

  private recoverToStatementEnd(): void {
    while (this.peek().type !== 'eof' && !this.isPunct(';')) {
      this.next()
    }
    if (this.isPunct(';')) this.next()
  }
}

/** 反转义常见 SQL 字符串转义 */
function unescapeString(value: string): string {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
}

export function parseSql(source: string): ParseResult {
  return new SqlParser(source).parse()
}
