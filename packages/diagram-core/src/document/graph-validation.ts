import type { GraphSemanticModel, GraphDiagramType } from './graph'
import {
  validateActivity,
  validateArchitecture,
  validateDfd,
  validateFunctionalModule,
  validateUseCase,
} from './diagram-types-extra'

/**
 * 图种级领域校验（F1）。
 * 输出 ERROR / WARNING / INFO；编辑器据级别提示，不把 WARNING 变成不可保存。
 */

export type ValidationSeverity = 'error' | 'warning' | 'info'

export interface GraphIssue {
  severity: ValidationSeverity
  message: string
  elementId?: string
  connectionId?: string
}

export interface GraphValidationInput {
  diagramType: GraphDiagramType
  semantic: GraphSemanticModel
}

const MULTIPLICITY_PATTERN = /^(\d+\.\.\d+|\d+\.\.\*|\d+|\*)$/

export function validateGraphDiagram(input: GraphValidationInput): GraphIssue[] {
  switch (input.diagramType) {
    case 'UML_CLASS':
      return validateClass(input.semantic)
    case 'UML_USE_CASE':
      return validateUseCase(input.semantic)
    case 'UML_ACTIVITY':
      return validateActivity(input.semantic)
    case 'DFD':
      return validateDfd(input.semantic)
    case 'ARCHITECTURE':
      return validateArchitecture(input.semantic)
    case 'FUNCTIONAL_MODULE':
      return validateFunctionalModule(input.semantic)
    default:
      return validateFlowchart(input.semantic)
  }
}

function validateClass(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  const ids = new Set(semantic.elements.map((element) => element.id))

  // 引用有效性
  for (const connection of semantic.connections) {
    if (!ids.has(connection.sourceElementId)) {
      issues.push({
        severity: 'error',
        message: `关系 ${connection.id} 的起点不存在`,
        connectionId: connection.id,
      })
    }
    if (!ids.has(connection.targetElementId)) {
      issues.push({
        severity: 'error',
        message: `关系 ${connection.id} 的终点不存在`,
        connectionId: connection.id,
      })
    }
    if (
      connection.sourceElementId === connection.targetElementId &&
      connection.kind !== 'dependency'
    ) {
      issues.push({
        severity: 'warning',
        message: `${connection.kind} 不建议自环（依赖除外）`,
        connectionId: connection.id,
      })
    }
    if (connection.kind === 'inheritance' || connection.kind === 'realization') {
      // 继承环检测
      const cycle = hasConnectionCycle(semantic, connection.kind)
      if (cycle) {
        issues.push({ severity: 'error', message: `${connection.kind} 关系存在环` })
      }
    }
    for (const field of ['sourceMultiplicity', 'targetMultiplicity'] as const) {
      const value = connection.data[field]
      if (typeof value === 'string' && value.length > 0 && !MULTIPLICITY_PATTERN.test(value)) {
        issues.push({
          severity: 'warning',
          message: `多重性格式应为 1 / 0..1 / * / 1..* 等（当前：${value}）`,
          connectionId: connection.id,
        })
      }
    }
  }

  for (const element of semantic.elements) {
    if (element.kind === 'interface') {
      const attributes = (element.data.attributes ?? []) as Array<{ isStatic?: boolean }>
      const methods = (element.data.methods ?? []) as Array<{ isStatic?: boolean }>
      const badMembers = [...attributes, ...methods]
      if (badMembers.some((member) => member.isStatic === true)) {
        issues.push({
          severity: 'warning',
          message: '接口成员通常不应为 static',
          elementId: element.id,
        })
      }
    }
  }

  return issues
}

function validateFlowchart(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  const ids = new Set(semantic.elements.map((element) => element.id))
  const startCount = semantic.elements.filter((element) => element.kind === 'start').length
  const endCount = semantic.elements.filter((element) => element.kind === 'end').length

  if (startCount === 0) issues.push({ severity: 'warning', message: '流程图缺少起点（Start）' })
  if (endCount === 0) issues.push({ severity: 'warning', message: '流程图缺少终点（End）' })

  for (const element of semantic.elements) {
    if (element.kind === 'decision') {
      const outgoing = semantic.connections.filter((c) => c.sourceElementId === element.id)
      if (outgoing.length < 2) {
        issues.push({
          severity: 'warning',
          message: '决策节点应有两个及以上出边',
          elementId: element.id,
        })
      }
      const unlabeled = outgoing.filter(
        (c) => typeof c.data.label !== 'string' || c.data.label.length === 0,
      )
      if (outgoing.length >= 2 && unlabeled.length > 0) {
        issues.push({
          severity: 'info',
          message: '决策分支建议标注 yes / no 等标签',
          elementId: element.id,
        })
      }
    }
  }

  for (const connection of semantic.connections) {
    if (!ids.has(connection.sourceElementId) || !ids.has(connection.targetElementId)) {
      issues.push({
        severity: 'error',
        message: `流程连线 ${connection.id} 引用了不存在的节点`,
        connectionId: connection.id,
      })
    }
  }

  return issues
}

export function hasConnectionCycle(semantic: GraphSemanticModel, kind: string): boolean {
  const edges = semantic.connections
    .filter((connection) => connection.kind === kind)
    .map((connection) => [connection.sourceElementId, connection.targetElementId] as const)

  const graph = new Map<string, string[]>()
  for (const [source, target] of edges) {
    const list = graph.get(source) ?? []
    list.push(target)
    graph.set(source, list)
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()

  function walk(node: string): boolean {
    if (visiting.has(node)) return true
    if (visited.has(node)) return false
    visiting.add(node)
    for (const next of graph.get(node) ?? []) {
      if (walk(next)) return true
    }
    visiting.delete(node)
    visited.add(node)
    return false
  }

  for (const node of graph.keys()) {
    if (walk(node)) return true
  }
  return false
}
