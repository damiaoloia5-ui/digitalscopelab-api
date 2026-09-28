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
      throw new ParseError(
        startToken,
        `已跳过不支持的语句（${keyword}…），仅支持 CREATE TABLE / ALTER TABLE ADD`,
        {
          severity: category === 'schema-gap' ? 'warning' : severity,
          category,
          messageKey: 'sql.issueSkippedStatement',
          params: { keyword },
        },
      )
    }

    const startToken = this.next() // CREATE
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
      // ADD FOREIGN KEY / ADD KEY(普通索引跳过)
      if (this.peek().upper === 'KEY' || this.peek().upper === 'INDEX') {
        this.next()
        this.maybeIndexName()
        const columns = this.readColumnList()
        this.skipIndexOptions()
        statement.constraints.push({ kind: 'index', columns })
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

    // 列选项循环
    for (;;) {
      const token = this.peek()

      if (this.isPunct(',') || this.isPunct(')')) break
      if (token.type === 'eof') break

      if (token.type === 'ident') {
        switch (token.upper) {
          case 'NOT': {
            this.next()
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
      // 其他裸标识（如 DEFAULT b'0' 之外的关键字值）按表达式处理
      this.next()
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
