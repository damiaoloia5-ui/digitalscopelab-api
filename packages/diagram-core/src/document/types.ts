/**
 * DiagramDocument v1 领域类型（ADR-002）。
 *
 * 这是持久化的核心数据格式，独立于任何渲染框架：
 * - 渲染层（Vue SVG 组件）只做 Document → 视图投影；
 * - 编辑操作以命令（Command）作用于 Document；
 * - 云端/草稿/导入导出一律存本结构（JSON）。
 *
 * type 与 kind 是开放判别字段：当前只有 ER，未来增加 UML 等类型时
 * 在 schema 层扩展判别联合，不改外层结构。
 */

export const CURRENT_DOCUMENT_VERSION = 2 as const

/** 图类型（开放集合，当前仅 ER） */
/** v1（Legacy）文档类型——v1 时代只有 ER 一种图 */
export type LegacyDiagramType = 'ER'

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface DocumentViewport {
  /** 画布平移（世界坐标） */
  x: number
  y: number
  /** 缩放系数，1 = 100% */
  zoom: number
}

export interface DocumentSettings {
  /** 布局方向偏好（自动布局使用） */
  direction: 'LR' | 'TB'
  /** 网格吸附开关 */
  snapToGrid: boolean
}

export interface DocumentMetadata {
  name: string
  createdAt: string
  updatedAt: string
  /** 文档来源 */
  source: 'sql-import' | 'manual' | 'import' | 'cloud' | 'migration'
}

/* ---------------- ER 节点与边 ---------------- */

export interface ErForeignKeyTarget {
  /** 引用实体名（冗余保存，防止节点删除后语义丢失） */
  targetTable: string
  targetColumn: string
  /** 已解析到节点时的引用（编辑器维护） */
  targetNodeId?: string
  targetFieldId?: string
}

export interface ErFieldData {
  id: string
  name: string
  /** 规范化显示类型，如 VARCHAR(255) */
  type: string
  nullable: boolean
  primaryKey: boolean
  unique: boolean
  autoIncrement: boolean
  defaultValue?: string
  comment?: string
  foreignKey?: ErForeignKeyTarget
}

export interface ErEntityNodeData {
  name: string
  comment?: string
  fields: ErFieldData[]
}

export interface ErEntityNode {
  id: string
  kind: 'er-entity'
  position: Point
  /** 缺省由渲染器按内容计算；手动调整或布局后记录 */
  size?: Size
  data: ErEntityNodeData
}

export interface ErEndpointRef {
  nodeId: string
  fieldIds: string[]
}

export interface ErRelationEdge {
  id: string
  kind: 'er-relation'
  /** 外键侧（“多”端） */
  source: ErEndpointRef
  /** 被引用侧（“一”端） */
  target: ErEndpointRef
  name?: string
  onDelete?: string
  onUpdate?: string
}

export type DiagramNode = ErEntityNode
export type DiagramEdge = ErRelationEdge

/** v1 历史结构（迁移源；当前文档为 v2，见 semantics.ts） */
export interface DiagramDocumentLegacy {
  version: 1
  type: LegacyDiagramType
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  viewport: DocumentViewport
  settings: DocumentSettings
  metadata: DocumentMetadata
}

export interface DocumentValidationIssue {
  path: string
  message: string
}

export class DocumentValidationError extends Error {
  constructor(readonly issues: DocumentValidationIssue[]) {
    super(
      `DiagramDocument 校验失败：\n${issues.map((issue) => `  - ${issue.path || '(root)'}: ${issue.message}`).join('\n')}`,
    )
    this.name = 'DocumentValidationError'
  }
}

import type { DiagramDocumentV2 } from './semantics'

/** 当前文档类型（v2）；v1 历史结构见 DiagramDocumentLegacy */
export type DiagramDocument = DiagramDocumentV2
