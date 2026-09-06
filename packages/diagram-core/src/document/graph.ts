import { z } from 'zod'

import {
  activityConnectionDataSchema,
  activityElementDataSchema,
  architectureConnectionDataSchema,
  architectureElementDataSchema,
  dfdConnectionDataSchema,
  dfdElementDataSchema,
  functionalModuleConnectionDataSchema,
  functionalModuleElementDataSchema,
  useCaseConnectionDataSchema,
  useCaseElementDataSchema,
} from './diagram-types-extra'

import type { SequenceSemanticModel } from './sequence'
import type { DiagramDocumentV2, ErSemanticModel } from './semantics'

/**
 * 通用图形语义模型（F1 / ADR-013）：
 * UML 类图 / UML 时序图 / 流程图共享的节点-连线语义层。
 * ER 不迁移到该模型（保持既有 entities/relations 语义与全部测试），新图种一律使用本模型。
 * 元素几何数据完全由 kind 判别；坐标始终存在 views.<notation>.positions（与 ER 一致）。
 */

/* ---------------- 图种与元素种类注册表 ---------------- */

export const DIAGRAM_TYPES = [
  'ER',
  'UML_CLASS',
  'UML_SEQUENCE',
  'UML_USE_CASE',
  'UML_ACTIVITY',
  'FLOWCHART',
  'DFD',
  'ARCHITECTURE',
  'FUNCTIONAL_MODULE',
] as const
export type DiagramType = (typeof DIAGRAM_TYPES)[number]

/** 使用通用图形平台的图种（UML_SEQUENCE 自 C3 起使用专用语义模型，不在此列） */
export const GRAPH_DIAGRAM_TYPES = [
  'UML_CLASS',
  'UML_USE_CASE',
  'UML_ACTIVITY',
  'FLOWCHART',
  'DFD',
  'ARCHITECTURE',
  'FUNCTIONAL_MODULE',
] as const
export type GraphDiagramType = (typeof GRAPH_DIAGRAM_TYPES)[number]

/** UML 类图元素种类 */
export const CLASS_ELEMENT_KINDS = ['class', 'interface', 'enum', 'abstract-class'] as const
export type ClassElementKind = (typeof CLASS_ELEMENT_KINDS)[number]

/** 类图连线种类（UML 关系） */
export const CLASS_CONNECTION_KINDS = [
  'inheritance',
  'realization',
  'association',
  'directed-association',
  'aggregation',
  'composition',
  'dependency',
] as const
export type ClassConnectionKind = (typeof CLASS_CONNECTION_KINDS)[number]

/** 时序图元素/连线种类 */
export const SEQUENCE_ELEMENT_KINDS = ['actor', 'participant'] as const
export type SequenceElementKind = (typeof SEQUENCE_ELEMENT_KINDS)[number]

export const SEQUENCE_CONNECTION_KINDS = ['message', 'return', 'self-message'] as const
export type SequenceConnectionKind = (typeof SEQUENCE_CONNECTION_KINDS)[number]

/** 流程图元素种类 */
export const FLOWCHART_ELEMENT_KINDS = [
  'start',
  'end',
  'process',
  'decision',
  'input',
  'output',
  'document',
  'connector',
] as const
export type FlowchartElementKind = (typeof FLOWCHART_ELEMENT_KINDS)[number]

export const FLOWCHART_CONNECTION_KINDS = ['flow'] as const
export type FlowchartConnectionKind = (typeof FLOWCHART_CONNECTION_KINDS)[number]

/* ---------------- 类图数据结构 ---------------- */

export const VISIBILITIES = ['public', 'private', 'protected', 'package'] as const
export type Visibility = (typeof VISIBILITIES)[number]

export const classAttributeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string().optional(),
  visibility: z.enum(VISIBILITIES).default('public'),
  isStatic: z.boolean().default(false),
})

export const classMethodSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  returnType: z.string().optional(),
  parameters: z
    .array(
      z.object({ id: z.string().min(1), name: z.string().min(1), type: z.string().optional() }),
    )
    .default([]),
  visibility: z.enum(VISIBILITIES).default('public'),
  isStatic: z.boolean().default(false),
  isAbstract: z.boolean().default(false),
})

export const classElementDataSchema = z.object({
  name: z.string().min(1),
  attributes: z.array(classAttributeSchema).default([]),
  methods: z.array(classMethodSchema).default([]),
})

export type ClassAttribute = z.infer<typeof classAttributeSchema>
export type ClassMethod = z.infer<typeof classMethodSchema>
export type ClassElementData = z.infer<typeof classElementDataSchema>

export const classConnectionDataSchema = z.object({
  label: z.string().optional(),
  /** 关联端多重性，如 1 / 0..1 / * / 1..* / 0..* */
  sourceMultiplicity: z.string().optional(),
  targetMultiplicity: z.string().optional(),
})

export type ClassConnectionData = z.infer<typeof classConnectionDataSchema>

/* ---------------- 时序图数据结构 ---------------- */

export const sequenceElementDataSchema = z.object({
  name: z.string().min(1),
  stereotype: z.string().optional(),
})

export type SequenceElementData = z.infer<typeof sequenceElementDataSchema>

export const sequenceConnectionDataSchema = z.object({
  label: z.string().min(1),
  /** 消息在时间轴上的序号（0-based，重建布局时按该序号排 Y） */
  order: z.number().int().min(0),
})

export type SequenceConnectionData = z.infer<typeof sequenceConnectionDataSchema>

/* ---------------- 流程图数据结构 ---------------- */

export const flowchartElementDataSchema = z.object({
  name: z.string().min(1),
})

export type FlowchartElementData = z.infer<typeof flowchartElementDataSchema>

export const flowchartConnectionDataSchema = z.object({
  /** 决策分支标签，如 yes / no */
  label: z.string().optional(),
})

export type FlowchartConnectionData = z.infer<typeof flowchartConnectionDataSchema>

/* ---------------- 通用元素 / 连线 ---------------- */

const ELEMENT_DATA_SCHEMAS: Record<GraphDiagramType, z.ZodTypeAny> = {
  UML_CLASS: classElementDataSchema,
  FLOWCHART: flowchartElementDataSchema,
  UML_USE_CASE: useCaseElementDataSchema,
  UML_ACTIVITY: activityElementDataSchema,
  DFD: dfdElementDataSchema,
  ARCHITECTURE: architectureElementDataSchema,
  FUNCTIONAL_MODULE: functionalModuleElementDataSchema,
}

const CONNECTION_DATA_SCHEMAS: Record<GraphDiagramType, z.ZodTypeAny> = {
  UML_CLASS: classConnectionDataSchema,
  FLOWCHART: flowchartConnectionDataSchema,
  UML_USE_CASE: useCaseConnectionDataSchema,
  UML_ACTIVITY: activityConnectionDataSchema,
  DFD: dfdConnectionDataSchema,
  ARCHITECTURE: architectureConnectionDataSchema,
  FUNCTIONAL_MODULE: functionalModuleConnectionDataSchema,
}

export const graphElementSchema = z
  .object({
    id: z.string().min(1),
    kind: z.string().min(1),
    data: z.record(z.string(), z.unknown()),
  })
  .superRefine((element, ctx) => {
    // 按 document type 校验 data 与 kind 在 schema-v2 判别层完成（此处仅结构性校验）
    if (typeof element.kind !== 'string' || element.kind.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['kind'], message: 'kind 不能为空' })
    }
  })

export const graphConnectionSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  sourceElementId: z.string().min(1),
  targetElementId: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
})

export interface GraphElement {
  id: string
  kind: string
  data: Record<string, unknown>
}

export interface GraphConnection {
  id: string
  kind: string
  sourceElementId: string
  targetElementId: string
  data: Record<string, unknown>
}

export interface GraphSemanticModel {
  /** 语义分支判别（与 ErSemanticModel.kind='er' 对应） */
  kind: 'graph'
  elements: GraphElement[]
  connections: GraphConnection[]
}

/** 工厂：带类型推断的元素/连线构造（生成器与编辑器共用） */
export function newGraphElement(
  kind: string,
  data: Record<string, unknown>,
  id: string,
): GraphElement {
  return { id, kind, data }
}

export function newGraphConnection(
  kind: string,
  sourceElementId: string,
  targetElementId: string,
  data: Record<string, unknown>,
  id: string,
): GraphConnection {
  return { id, kind, sourceElementId, targetElementId, data }
}

/* ---------------- 类型守卫（收敛 Document semantic 判别） ---------------- */

export function isGraphDocument(
  document: DiagramDocumentV2,
): document is DiagramDocumentV2 & { type: GraphDiagramType; semantic: GraphSemanticModel } {
  return (
    (GRAPH_DIAGRAM_TYPES as readonly string[]).includes(document.type) &&
    document.semantic.kind === 'graph'
  )
}

export function isSequenceDocument(
  document: DiagramDocumentV2,
): document is DiagramDocumentV2 & { type: 'UML_SEQUENCE'; semantic: SequenceSemanticModel } {
  return document.type === 'UML_SEQUENCE' && document.semantic.kind === 'sequence'
}

export function isErDocument(
  document: DiagramDocumentV2,
): document is DiagramDocumentV2 & { type: 'ER'; semantic: ErSemanticModel } {
  return document.type === 'ER' && document.semantic.kind === 'er'
}

export function elementDataSchemaFor(diagramType: GraphDiagramType): z.ZodTypeAny {
  return ELEMENT_DATA_SCHEMAS[diagramType]
}

export function connectionDataSchemaFor(diagramType: GraphDiagramType): z.ZodTypeAny {
  return CONNECTION_DATA_SCHEMAS[diagramType] as z.ZodTypeAny
}

/* ---------------- 五新图种（C4–C8，ADR-017） ---------------- */

export {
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
  activityConnectionDataSchema,
  activityElementDataSchema,
  architectureConnectionDataSchema,
  architectureElementDataSchema,
  dfdConnectionDataSchema,
  dfdElementDataSchema,
  functionalModuleConnectionDataSchema,
  functionalModuleElementDataSchema,
  sampleActivitySemantic,
  sampleArchitectureSemantic,
  sampleDfdSemantic,
  sampleFunctionalModuleSemantic,
  sampleUseCaseSemantic,
  useCaseConnectionDataSchema,
  useCaseElementDataSchema,
  validateActivity,
  validateArchitecture,
  validateDfd,
  validateFunctionalModule,
  validateUseCase,
} from './diagram-types-extra'

/* ---------------- 每图种校验 ---------------- */

export { validateGraphDiagram } from './graph-validation'
export type { GraphValidationInput } from './graph-validation'
