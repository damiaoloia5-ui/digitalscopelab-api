/** MySQL DDL 解析结果 AST 类型（ADR-006：解析器与 UI 完全解耦） */

export interface SourceSpan {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface ColumnTypeAst {
  /** 基础类型名（大写），如 VARCHAR / INT / DECIMAL / ENUM */
  name: string
  /** 长度或精度 */
  length?: number
  /** 小数位 */
  scale?: number
  /** ENUM / SET 的可选值 */
  values?: string[]
  unsigned?: boolean
  zerofill?: boolean
}

export type DefaultValueAst =
  | { kind: 'literal'; value: string }
  | { kind: 'null' }
  | { kind: 'currentTimestamp'; precision?: number }
  | { kind: 'expression'; value: string }

export interface ColumnDefinitionAst {
  name: string
  type: ColumnTypeAst
  /** SQL 缺省为可空；显式 NOT NULL 时为 false */
  nullable: boolean
  defaultValue?: DefaultValueAst
  autoIncrement: boolean
  /** 列级 PRIMARY KEY */
  primaryKey: boolean
  /** 列级 UNIQUE */
  unique: boolean
  comment?: string
  /** 列级 REFERENCES（转换为关系时合并进表级 FK 语义） */
  foreignKeyReference?: ForeignKeyReference
  span: SourceSpan
}

export type ReferenceOption = 'CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION' | 'SET DEFAULT'

export interface ForeignKeyReference {
  table: string
  columns: string[]
  onDelete?: ReferenceOption
  onUpdate?: ReferenceOption
}

export type TableConstraintAst =
  | { kind: 'primaryKey'; name?: string; columns: string[] }
  | { kind: 'unique'; name?: string; columns: string[] }
  | { kind: 'index'; name?: string; columns: string[] }
  | {
      kind: 'foreignKey'
      name?: string
      columns: string[]
      reference: ForeignKeyReference
      span: SourceSpan
    }

export interface CreateTableStatementAst {
  /** 可能带库名前缀时仅取表名 */
  table: string
  /** 原始限定名（如 db.user） */
  qualifiedName: string
  comment?: string
  columns: ColumnDefinitionAst[]
  constraints: TableConstraintAst[]
  span: SourceSpan
}

/** SQL-MESSAGE-UX-01：问题严重度——fatal=解析失败/语法错误（红色）；warning=结构语义缺口（琥珀）；info=安全忽略（折叠） */
export type ParseIssueSeverity = 'fatal' | 'warning' | 'info'

/** 问题类别：syntax=语法；schema-gap=暂不支持的 schema 语义（v0.14）；ignored-dml=非结构 DML；
 *  dump-directive=mysqldump/客户端指令；compatibility=兼容性提示（重复定义等） */
export type ParseIssueCategory =
  'syntax' | 'schema-gap' | 'ignored-dml' | 'dump-directive' | 'compatibility'

export interface ParseIssue {
  /** 中文兜底文案（diagram-core 自包含；UI 层优先按 messageKey 走词典） */
  message: string
  /** 词典键（sql.* 命名空间）——UI 双语呈现的数据源 */
  messageKey: string
  params?: Record<string, string | number>
  line: number
  column: number
  severity: ParseIssueSeverity
  category: ParseIssueCategory
}

export interface ParseResult {
  statements: CreateTableStatementAst[]
  /** 非致命问题：无法解析的语句会被跳过并在此记录（含行列） */
  issues: ParseIssue[]
}
