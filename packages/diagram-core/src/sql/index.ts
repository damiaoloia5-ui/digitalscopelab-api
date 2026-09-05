/**
 * SQL（MySQL DDL）→ ER 模型解析入口（ADR-006）。
 */

import type { ParseIssue } from './ast'
import type { ErModelResult } from './er-model'
import { astToErModel } from './er-model'
import { parseSql } from './parser'

export { parseSql } from './parser'
export { astToErModel, formatType } from './er-model'
export type {
  ErEntity,
  ErField,
  ErModel,
  ErRelation,
  ErModelResult,
  ToErModelOptions,
} from './er-model'
export type {
  ColumnDefinitionAst,
  ColumnTypeAst,
  CreateTableStatementAst,
  DefaultValueAst,
  ForeignKeyReference,
  ParseIssue,
  ParseResult,
  ReferenceOption,
  SourceSpan,
  TableConstraintAst,
} from './ast'
export { tokenize } from './tokenizer'
export type { Token, TokenType } from './tokenizer'

export interface SqlToErResult extends ErModelResult {
  /** 词法/语法层问题（含行列定位） */
  parseIssues: ParseIssue[]
}

/** 一步到位：SQL 文本 → ER 模型（含解析与转换两层问题） */
export function parseSqlToErModel(source: string): SqlToErResult {
  const parseResult = parseSql(source)
  const erResult = astToErModel(parseResult)
  return { model: erResult.model, issues: erResult.issues, parseIssues: parseResult.issues }
}
