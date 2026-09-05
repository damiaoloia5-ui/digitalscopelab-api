import type { ColumnTypeAst, CreateTableStatementAst, ParseResult, TableConstraintAst } from './ast'

/**
 * ER 中间模型：Parser AST 与 DiagramDocument 之间的稳定领域表示。
 *
 * R4 语义升级：
 * - 普通 KEY/INDEX 不再误判 UNIQUE（仅 UNIQUE/UNIQUE KEY 具唯一语义）；
 * - 关系完整性校验（source/target 列存在、复合 FK 列数匹配、目标非候选键告警）；
 * - 保守语义推断（cardinality / participation / inferred 标记，用户可改）。
 */

export interface ErField {
  name: string
  /** 规范化显示类型，如 VARCHAR(255)、DECIMAL(10,2)、INT UNSIGNED */
  type: string
  nullable: boolean
  primaryKey: boolean
  unique: boolean
  foreignKey?: { targetTable: string; targetColumn: string }
  defaultValue?: string
  autoIncrement: boolean
  comment?: string
}

export interface ErEntity {
  name: string
  comment?: string
  fields: ErField[]
}

export type ErCardinality = '1:1' | '1:N' | 'M:N'

export interface ErRelation {
  /** 外键所在实体（子/引用端） */
  sourceEntity: string
  sourceFields: string[]
  /** 被引用实体（父/被引用端） */
  targetEntity: string
  targetFields: string[]
  name?: string
  onDelete?: string
  onUpdate?: string
  /** 基数（FK 列集合本身唯一 → 1:1；否则 1:N。M:N 由用户/关联表策略产生） */
  cardinality: ErCardinality
  /** 子端参与：FK 全 NOT NULL → total，否则 partial */
  sourceParticipation: 'total' | 'partial'
  /** 父端参与：SQL 无法推断，保守 partial */
  targetParticipation: 'total' | 'partial'
  /** true = SQL 保守推断的默认值；用户修改语义后置 false */
  inferred: boolean
}

export interface ErModel {
  entities: ErEntity[]
  relations: ErRelation[]
}

export interface ErModelResult {
  model: ErModel
  issues: string[]
}

export function astToErModel(parseResult: ParseResult): ErModelResult {
  const issues: string[] = []
  const model: ErModel = { entities: [], relations: [] }

  const entityNames = new Set(parseResult.statements.map((statement) => statement.table))
  const statementsByName = new Map(
    parseResult.statements.map((statement) => [statement.table, statement] as const),
  )

  for (const statement of parseResult.statements) {
    const tablePks = collectPrimaryKeys(statement.constraints)
    const uniqueColumns = collectSingleColumnUniques(statement.constraints)

    const fields: ErField[] = statement.columns.map((column) => {
      const pk = column.primaryKey || tablePks.has(column.name)
      return {
        name: column.name,
        type: formatType(column.type),
        nullable: pk ? false : column.nullable,
        primaryKey: pk,
        unique: column.unique || uniqueColumns.has(column.name),
        foreignKey: undefined,
        defaultValue: formatDefault(column.defaultValue),
        autoIncrement: column.autoIncrement,
        comment: column.comment,
      }
    })

    model.entities.push({ name: statement.table, comment: statement.comment, fields })

    const fieldIndex = new Map(fields.map((field) => [field.name, field]))

    // 表级外键
    for (const constraint of statement.constraints) {
      if (constraint.kind !== 'foreignKey') continue
      // 单列外键回填字段指向（供渲染端点锚定）
      if (constraint.columns.length === 1) {
        const sourceField = fieldIndex.get(constraint.columns[0] as string)
        if (sourceField !== undefined) {
          sourceField.foreignKey = {
            targetTable: constraint.reference.table,
            targetColumn: constraint.reference.columns[0] ?? '',
          }
        }
      }
      applyRelation(model, issues, entityNames, statementsByName, statement, {
        sourceEntity: statement.table,
        sourceFields: constraint.columns,
        targetEntity: constraint.reference.table,
        targetFields: constraint.reference.columns,
        name: constraint.name,
        onDelete: constraint.reference.onDelete,
        onUpdate: constraint.reference.onUpdate,
      })
    }

    // 列级 REFERENCES
    for (const column of statement.columns) {
      const reference = column.foreignKeyReference
      if (reference === undefined) continue
      const field = fieldIndex.get(column.name)
      if (field !== undefined) {
        field.foreignKey = {
          targetTable: reference.table,
          targetColumn: reference.columns[0] ?? '',
        }
      }
      applyRelation(model, issues, entityNames, statementsByName, statement, {
        sourceEntity: statement.table,
        sourceFields: [column.name],
        targetEntity: reference.table,
        targetFields: reference.columns,
        onDelete: reference.onDelete,
        onUpdate: reference.onUpdate,
      })
    }
  }

  return { model, issues }
}

function applyRelation(
  model: ErModel,
  issues: string[],
  entityNames: Set<string>,
  statementsByName: Map<string, CreateTableStatementAst>,
  sourceStatement: CreateTableStatementAst,
  partial: {
    sourceEntity: string
    sourceFields: string[]
    targetEntity: string
    targetFields: string[]
    name?: string
    onDelete?: string
    onUpdate?: string
  },
): void {
  const { sourceEntity, sourceFields, targetEntity, targetFields } = partial

  if (!entityNames.has(targetEntity)) {
    issues.push(`外键 ${sourceEntity}(${sourceFields.join(', ')}) 引用了未定义的表 ${targetEntity}`)
    return
  }
  if (sourceFields.length === 0) {
    issues.push(`外键 ${sourceEntity} → ${targetEntity} 缺少列，已忽略`)
    return
  }

  // 完整性校验：source 列存在 / 数量匹配 / 目标列存在
  const sourceColumnNames = new Set(sourceStatement.columns.map((column) => column.name))
  for (const field of sourceFields) {
    if (!sourceColumnNames.has(field)) {
      issues.push(`外键列 ${field} 在表 ${sourceEntity} 中不存在，关系已忽略`)
      return
    }
  }
  if (sourceFields.length !== targetFields.length) {
    issues.push(
      `复合外键列数不匹配：${sourceEntity}(${sourceFields.join(', ')}) → ${targetEntity}(${targetFields.join(', ')})，关系已忽略`,
    )
    return
  }
  const targetStatement = statementsByName.get(targetEntity)
  if (targetStatement !== undefined) {
    const targetColumnNames = new Set(targetStatement.columns.map((column) => column.name))
    for (const field of targetFields) {
      if (!targetColumnNames.has(field)) {
        issues.push(`外键目标列 ${targetEntity}.${field} 不存在，关系已忽略`)
        return
      }
    }
    // 非候选键引用：告警但保留（部分 dump 依赖 MySQL 宽松行为）
    if (!isUniqueColumnSet(targetStatement, targetFields)) {
      issues.push(
        `提示：${targetEntity}(${targetFields.join(', ')}) 不是主键或唯一键，外键引用可能不规范（关系已保留）`,
      )
    }
  }

  // 保守语义推断（inferred=true，用户可改）
  const fkColumnsUnique = isUniqueColumnSet(sourceStatement, sourceFields)
  const fkColumnsNullable = sourceFields.every((name) => {
    const column = sourceStatement.columns.find((candidate) => candidate.name === name)
    return column?.nullable === true
  })

  model.relations.push({
    ...partial,
    cardinality: fkColumnsUnique ? '1:1' : '1:N',
    sourceParticipation: fkColumnsNullable ? 'partial' : 'total',
    targetParticipation: 'partial',
    inferred: true,
  })
}

function collectPrimaryKeys(constraints: TableConstraintAst[]): Set<string> {
  const keys = new Set<string>()
  for (const constraint of constraints) {
    if (constraint.kind === 'primaryKey') {
      for (const column of constraint.columns) keys.add(column)
    }
  }
  return keys
}

/**
 * 单列唯一语义来源：UNIQUE / UNIQUE KEY 约束。
 * 普通 KEY / INDEX 只是索引，不具备唯一语义（R4 回归修复）。
 */
function collectSingleColumnUniques(constraints: TableConstraintAst[]): Set<string> {
  const keys = new Set<string>()
  for (const constraint of constraints) {
    if (constraint.kind === 'unique' && constraint.columns.length === 1) {
      keys.add(constraint.columns[0] as string)
    }
  }
  return keys
}

/** 列集合是否整体具备唯一性（表级 PK/UNIQUE 匹配 或 单列级 PK/UNIQUE 标志） */
function isUniqueColumnSet(
  statement: {
    constraints: TableConstraintAst[]
    columns: Array<{ name: string; primaryKey?: boolean; unique?: boolean }>
  },
  columns: string[],
): boolean {
  const sorted = [...columns].sort().join(',')
  for (const constraint of statement.constraints) {
    if (constraint.kind === 'primaryKey' || constraint.kind === 'unique') {
      if ([...constraint.columns].sort().join(',') === sorted) return true
    }
  }
  if (columns.length === 1) {
    const column = statement.columns.find((candidate) => candidate.name === columns[0])
    if (column?.primaryKey === true || column?.unique === true) return true
  }
  return false
}

export function formatType(type: ColumnTypeAst): string {
  let text = type.name
  if (type.values !== undefined) {
    text += `(${type.values.map((value) => `'${value}'`).join(', ')})`
  } else if (type.length !== undefined) {
    text += type.scale !== undefined ? `(${type.length},${type.scale})` : `(${type.length})`
  }
  if (type.unsigned) text += ' UNSIGNED'
  return text
}

function formatDefault(
  value:
    | { kind: 'literal'; value: string }
    | { kind: 'null' }
    | { kind: 'currentTimestamp'; precision?: number }
    | { kind: 'expression'; value: string }
    | undefined,
): string | undefined {
  if (value === undefined) return undefined
  switch (value.kind) {
    case 'literal':
      return value.value
    case 'null':
      return 'NULL'
    case 'currentTimestamp':
      return value.precision !== undefined
        ? `CURRENT_TIMESTAMP(${value.precision})`
        : 'CURRENT_TIMESTAMP'
    case 'expression':
      return `(${value.value})`
  }
}
