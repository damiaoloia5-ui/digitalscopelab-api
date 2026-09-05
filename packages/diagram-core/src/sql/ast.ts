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

export interface ParseIssue {
  message: string
  line: number
  column: number
}

export interface ParseResult {
  statements: CreateTableStatementAst[]
  /** 非致命问题：无法解析的语句会被跳过并在此记录（含行列） */
  issues: ParseIssue[]
}
