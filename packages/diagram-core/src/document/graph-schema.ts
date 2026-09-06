import type { GraphConnection, GraphElement, GraphDiagramType } from './graph'
import {
  CLASS_CONNECTION_KINDS,
  CLASS_ELEMENT_KINDS,
  DIAGRAM_TYPES,
  FLOWCHART_CONNECTION_KINDS,
  FLOWCHART_ELEMENT_KINDS,
  SEQUENCE_CONNECTION_KINDS,
  SEQUENCE_ELEMENT_KINDS,
  connectionDataSchemaFor,
  elementDataSchemaFor,
} from './graph'
import {
  ACTIVITY_CONNECTION_KINDS,
  ACTIVITY_ELEMENT_KINDS,
  ARCHITECTURE_CONNECTION_KINDS,
  ARCHITECTURE_ELEMENT_KINDS,
  DFD_CONNECTION_KINDS,
  DFD_ELEMENT_KINDS,
  FUNCTIONAL_MODULE_CONNECTION_KINDS,
  FUNCTIONAL_MODULE_ELEMENT_KINDS,
  USE_CASE_CONNECTION_KINDS,
  USE_CASE_ELEMENT_KINDS,
} from './diagram-types-extra'

/**
 * 三种新图种的文档构造器（空白 / 示例）与 Schema 严格校验。
 * Schema-v2 在 discriminated union 层按 type 选择 semantic 结构，
 * 这里提供每图种最终形状的最小重复构造器。
 */

export const CLASS_ELEMENT_KIND_SET = new Set<string>(CLASS_ELEMENT_KINDS)
export const CLASS_CONNECTION_KIND_SET = new Set<string>(CLASS_CONNECTION_KINDS)
export const SEQUENCE_ELEMENT_KIND_SET = new Set<string>(SEQUENCE_ELEMENT_KINDS)
export const SEQUENCE_CONNECTION_KIND_SET = new Set<string>(SEQUENCE_CONNECTION_KINDS)
export const FLOWCHART_ELEMENT_KIND_SET = new Set<string>(FLOWCHART_ELEMENT_KINDS)
export const FLOWCHART_CONNECTION_KIND_SET = new Set<string>(FLOWCHART_CONNECTION_KINDS)

export interface GraphDocumentIssue {
  path: string
  message: string
}

export type GraphParseResult =
  | { ok: true; elements: GraphElement[]; connections: GraphConnection[] }
  | { ok: false; issues: GraphDocumentIssue[] }

export function parseGraphDocument(
  type: GraphDiagramTypeLike,
  rawSemantic: unknown,
): GraphParseResult {
  const issues: GraphDocumentIssue[] = []
  if (!DIAGRAM_TYPES.includes(type as never)) {
    return { ok: false, issues: [{ path: 'type', message: `未知图种：${String(type)}` }] }
  }

  const raw = (rawSemantic ?? {}) as { elements?: unknown[]; connections?: unknown[] }
  const elements = raw.elements
  const connections = raw.connections

  if (!Array.isArray(elements)) {
    return { ok: false, issues: [{ path: 'semantic.elements', message: 'elements 必须是数组' }] }
  }
  if (!Array.isArray(connections)) {
    return {
      ok: false,
      issues: [{ path: 'semantic.connections', message: 'connections 必须是数组' }],
    }
  }

  const elementIds = new Set<string>()
  const parsedElements: GraphElement[] = []

  ;(elements ?? []).forEach((rawElement, index) => {
    const element = rawElement as { id?: unknown; kind?: unknown; data?: { name?: unknown } } | null
    if (typeof element?.id !== 'string' || element.id.length === 0) {
      issues.push({ path: `semantic.elements[${index}]`, message: '元素缺少有效 id' })
      return
    }
    if (elementIds.has(element.id)) {
      issues.push({ path: `semantic.elements[${index}]`, message: `元素 id 重复：${element.id}` })
      return
    }
    const kind = element.kind
    if (typeof kind !== 'string' || !kindSetFor(type).has(kind)) {
      issues.push({
        path: `semantic.elements[${index}]`,
        message: `图种 ${type} 不支持元素类型：${String(kind)}`,
      })
      return
    }
    const name = (element as { data?: { name?: unknown } }).data?.name
    if (typeof name !== 'string' || name.length === 0) {
      issues.push({ path: `semantic.elements[${index}]`, message: '元素名称不能为空' })
      return
    }
    // 类型化 data 校验：Record<string,unknown> 只是底层承载，正式入口按图种 schema 收紧
    const dataResult = elementDataSchemaFor(type as GraphDiagramType).safeParse(
      (element as { data?: Record<string, unknown> }).data ?? {},
    )
    if (!dataResult.success) {
      for (const issue of dataResult.error.issues.slice(0, 3)) {
        issues.push({
          path: `semantic.elements[${index}].data.${issue.path.join('.')}`,
          message: issue.message,
        })
      }
      return
    }
    elementIds.add(element.id as string)
    parsedElements.push({
      id: element.id as string,
      kind: kind as string,
      data: (element as { data?: Record<string, unknown> }).data ?? {},
    })
  })

  ;(connections ?? []).forEach((rawConnection, index) => {
    const connection = rawConnection as {
      id?: unknown
      kind?: unknown
      sourceElementId?: unknown
      targetElementId?: unknown
      data?: Record<string, unknown>
    } | null
    if (typeof connection?.id !== 'string' || connection.id.length === 0) {
      issues.push({ path: `semantic.connections[${index}]`, message: '连线缺少有效 id' })
      return
    }
    const kind = connection.kind
    if (typeof kind !== 'string' || !connectionKindSetFor(type).has(kind)) {
      issues.push({
        path: `semantic.connections[${index}]`,
        message: `图种 ${type} 不支持连线类型：${String(kind)}`,
      })
      return
    }
    const source = connection.sourceElementId
    const target = connection.targetElementId
    if (typeof source !== 'string' || !elementIds.has(source)) {
      issues.push({ path: `semantic.connections[${index}]`, message: '连线起点引用了不存在的元素' })
      return
    }
    if (typeof target !== 'string' || !elementIds.has(target)) {
      issues.push({ path: `semantic.connections[${index}]`, message: '连线终点引用了不存在的元素' })
      return
    }
    const connectionDataResult = connectionDataSchemaFor(type as GraphDiagramType).safeParse(
      (connection as { data?: Record<string, unknown> }).data ?? {},
    )
    if (!connectionDataResult.success) {
      for (const issue of connectionDataResult.error.issues.slice(0, 3)) {
        issues.push({
          path: `semantic.connections[${index}].data.${issue.path.join('.')}`,
          message: issue.message,
        })
      }
    }
  })

  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    elements: parsedElements,
    connections: (connections ?? []).map((rawConnection) => {
      const connection = rawConnection as {
        id: string
        kind: string
        sourceElementId: string
        targetElementId: string
        data?: Record<string, unknown>
      }
      return {
        id: connection.id,
        kind: connection.kind,
        sourceElementId: connection.sourceElementId,
        targetElementId: connection.targetElementId,
        data: connection.data ?? {},
      }
    }),
  }
}

type GraphDiagramTypeLike = (typeof DIAGRAM_TYPES)[number]

const KIND_SETS: Record<string, Set<string>> = {
  UML_CLASS: CLASS_ELEMENT_KIND_SET,
  UML_SEQUENCE: SEQUENCE_ELEMENT_KIND_SET,
  FLOWCHART: FLOWCHART_ELEMENT_KIND_SET,
  UML_USE_CASE: new Set<string>(USE_CASE_ELEMENT_KINDS),
  UML_ACTIVITY: new Set<string>(ACTIVITY_ELEMENT_KINDS),
  DFD: new Set<string>(DFD_ELEMENT_KINDS),
  ARCHITECTURE: new Set<string>(ARCHITECTURE_ELEMENT_KINDS),
  FUNCTIONAL_MODULE: new Set<string>(FUNCTIONAL_MODULE_ELEMENT_KINDS),
}

const CONNECTION_KIND_SETS: Record<string, Set<string>> = {
  UML_CLASS: CLASS_CONNECTION_KIND_SET,
  UML_SEQUENCE: SEQUENCE_CONNECTION_KIND_SET,
  FLOWCHART: FLOWCHART_CONNECTION_KIND_SET,
  UML_USE_CASE: new Set<string>(USE_CASE_CONNECTION_KINDS),
  UML_ACTIVITY: new Set<string>(ACTIVITY_CONNECTION_KINDS),
  DFD: new Set<string>(DFD_CONNECTION_KINDS),
  ARCHITECTURE: new Set<string>(ARCHITECTURE_CONNECTION_KINDS),
  FUNCTIONAL_MODULE: new Set<string>(FUNCTIONAL_MODULE_CONNECTION_KINDS),
}

function kindSetFor(type: string): Set<string> {
  return KIND_SETS[type] ?? FLOWCHART_ELEMENT_KIND_SET
}

function connectionKindSetFor(type: string): Set<string> {
  return CONNECTION_KIND_SETS[type] ?? FLOWCHART_CONNECTION_KIND_SET
}
