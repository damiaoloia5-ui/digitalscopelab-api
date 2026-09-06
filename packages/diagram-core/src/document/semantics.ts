import type { ErCardinality } from '../sql/er-model'

import type { DiagramType, GraphDiagramType, GraphSemanticModel } from './graph'
import type { SequenceSemanticModel } from './sequence'

/**
 * ER 语义模型（R5 / ADR-010）：一份语义数据，两种 notation 视图（Relational / Chen）。
 *
 * 设计不变量：
 * 1. 实体/字段/关系语义只有一份（semantic），Relational 与 Chen 视图只是布局投影；
 * 2. 视图状态（坐标/视口）按 notation 分开保存，切换不互相覆盖；
 * 3. 关系语义（名称/基数/参与）可人工编辑（inferred=false），SQL 推断只是默认值；
 * 4. Chen 专属语义（弱实体/属性种类/关联表策略）挂在实体与字段上，同样单一来源。
 */

export type Participation = 'total' | 'partial'

/** Chen 属性种类 */
export type AttributeKind = 'normal' | 'key' | 'multivalued' | 'derived'

export interface ErFieldSemantics {
  id: string
  name: string
  type: string
  nullable: boolean
  primaryKey: boolean
  unique: boolean
  autoIncrement: boolean
  defaultValue?: string
  comment?: string
  /** 陈氏图属性种类（key 由 primaryKey 推导显示，此处存 multivalued/derived 人工标记） */
  attributeKind: AttributeKind
  /** 复合属性子属性（Chen）：父属性挂子属性 id 列表 */
  compositeChildren?: string[]
  /** 复合属性的父属性 id */
  compositeParent?: string
}

export interface ErEntitySemantics {
  id: string
  name: string
  comment?: string
  fields: ErFieldSemantics[]
  /** 陈氏图：弱实体（双矩形）——仅强结构证据或人工标记 */
  weak: boolean
}

export interface ErRelationSemantics {
  id: string
  sourceEntityId: string
  sourceFieldIds: string[]
  targetEntityId: string
  targetFieldIds: string[]
  /** 关系名（如 ENROLLS / 选修）；SQL 只能给默认值，通常需人工编辑 */
  name?: string
  onDelete?: string
  onUpdate?: string
  cardinality: ErCardinality
  sourceParticipation: Participation
  targetParticipation: Participation
  /** 语义是否仍为 SQL 推断默认值（人工编辑后 false） */
  inferred: boolean
  /** 关系自身的属性（Chen relationship attributes；来源：关联表 payload 字段） */
  attributeFieldIds: string[]
}

/** 关联表（junction）表示策略 */
export type JunctionPolicy = 'auto' | 'keep-entity' | 'convert-relation'

export interface ErSemanticModel {
  /** 语义分支判别（v2 早期 ER 文档由解析层注入） */
  kind: 'er'
  entities: ErEntitySemantics[]
  relations: ErRelationSemantics[]
  /** 关联表策略（auto=保守自动；per-entity 覆盖） */
  junctionPolicy: JunctionPolicy
  junctionOverrides: Record<string, JunctionPolicy>
}

export interface ViewportState {
  x: number
  y: number
  zoom: number
}

/** 单个 notation 视图的布局状态 */
export interface NotationViewState {
  /** 元素坐标（entity/relation/attribute 共用 id 空间） */
  positions: Record<string, { x: number; y: number }>
  viewport: ViewportState
}

export interface ErViewStates {
  relational: NotationViewState
  chen: NotationViewState
}

export type NotationId = 'relational' | 'chen'

/** 陈氏图属性自动布局模式 */
export interface ChenLayoutOptions {
  direction: 'LR' | 'TB'
  /** 属性环绕 owner 的半径缩放 */
  attributeSpread: number
}

export interface DiagramDocumentV2Settings {
  direction: 'LR' | 'TB'
  snapToGrid: boolean
  notation: NotationId
  chen: ChenLayoutOptions
}

export interface DiagramDocumentV2Metadata {
  name: string
  createdAt: string
  updatedAt: string
  source: 'sql-import' | 'manual' | 'import' | 'cloud' | 'migration'
  /** DFD 层级（Context/0/1/2…；仅 DFD 文档使用） */
  dfdLevel?: number
}

/** 语义判别联合：ER（实体/字段/关系）/ 通用图形（元素/连线）/ 时序专用（参与者/消息/激活/片段） */
export type DiagramSemantic = ErSemanticModel | GraphSemanticModel | SequenceSemanticModel

export interface DiagramDocumentV2 {
  version: 2
  type: DiagramType
  semantic: DiagramSemantic
  views: ErViewStates
  settings: DiagramDocumentV2Settings
  metadata: DiagramDocumentV2Metadata
}

/** ER 图文档（type 收窄 + semantic 收窄） */
export type ErDocumentV2 = DiagramDocumentV2 & { type: 'ER'; semantic: ErSemanticModel }

/** 通用图形图种文档（类图/用例/活动/流程/DFD/架构/功能结构） */
export type GraphDocumentV2 = DiagramDocumentV2 & {
  type: GraphDiagramType
  semantic: GraphSemanticModel
}

/** UML 时序图文档（专用语义模型，C3） */
export type SequenceDocumentV2 = DiagramDocumentV2 & {
  type: 'UML_SEQUENCE'
  semantic: SequenceSemanticModel
}

/** 运行时收窄：ER 专用投影/命令在非 ER 文档上立刻失败（可读错误而非静默错乱） */
export function erSemanticOf(document: DiagramDocumentV2): ErSemanticModel {
  if (document.semantic.kind === 'er') return document.semantic
  throw new Error('该操作仅适用于 ER 图文档')
}

/** 运行时收窄：图形图种专用逻辑入口 */
export function graphSemanticOf(document: DiagramDocumentV2): GraphSemanticModel {
  if (document.semantic.kind === 'graph') return document.semantic
  throw new Error('该操作仅适用于类图/时序图/流程图文档')
}
