import type { ColumnTypeAst, ParseResult, TableConstraintAst } from './ast'

/**
 * ER 中间模型：Parser AST 与 DiagramDocument 之间的稳定领域表示。
 * 供 P4 转换为 DiagramDocument，也可独立用于分析（如关系计数）。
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

export interface ErRelation {
  /** 外键所在实体（“多”端） */
  sourceEntity: string
  sourceFields: string[]
  /** 被引用实体（“一”端） */
  targetEntity: string
  targetFields: string[]
  name?: string
  onDelete?: string
  onUpdate?: string
}

export interface ErModel {
  entities: ErEntity[]
  relations: ErRelation[]
}

export interface ToErModelOptions {
  /**
   * 引用了不存在的外键目标表时：true 追加 issue 并保留关系（渲染时指向空实体由上层决定），
   * false 追加 issue 并丢弃该关系。默认 false。
   */
  keepDanglingRelations?: boolean
}

export interface ErModelResult {
  model: ErModel
  issues: string[]
}

export function astToErModel(
  parseResult: ParseResult,
  options: ToErModelOptions = {},
): ErModelResult {
  const issues: string[] = []
  const model: ErModel = { entities: [], relations: [] }

  const entityNames = new Set(parseResult.statements.map((statement) => statement.table))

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

    const entity: ErEntity = { name: statement.table, comment: statement.comment, fields }
    model.entities.push(entity)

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
      applyRelation(model, issues, entityNames, options, {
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
      applyRelation(model, issues, entityNames, options, {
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
  options: ToErModelOptions,
  relation: ErRelation,
): void {
  if (!entityNames.has(relation.targetEntity)) {
    issues.push(
      `外键 ${relation.sourceEntity}(${relation.sourceFields.join(', ')}) 引用了未定义的表 ${relation.targetEntity}`,
    )
    if (options.keepDanglingRelations !== true) return
  }
  if (relation.sourceFields.length === 0) {
    issues.push(`外键 ${relation.sourceEntity} → ${relation.targetEntity} 缺少列，已忽略`)
    return
  }
  model.relations.push(relation)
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

function collectSingleColumnUniques(constraints: TableConstraintAst[]): Set<string> {
  const keys = new Set<string>()
  for (const constraint of constraints) {
    if (
      (constraint.kind === 'unique' || constraint.kind === 'index') &&
      constraint.columns.length === 1
    ) {
      keys.add(constraint.columns[0] as string)
    }
  }
  return keys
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
