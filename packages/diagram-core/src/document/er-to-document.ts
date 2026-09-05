import type { ErModel } from '../sql/er-model'

import { migrateV1ToV2 } from './schema-v2'
import type { DiagramDocumentV2 } from './semantics'
import type {
  DiagramDocumentLegacy,
  ErEntityNode,
  ErFieldData,
  ErRelationEdge,
  Point,
} from './types'

/**
 * ER 中间模型 → DiagramDocument v1。
 *
 * - 实体名生成稳定节点 id（同名表自动加序号，保证唯一）；
 * - 未布局文档使用紧凑网格初始位置（渲染不重叠的最小保证；正式布局由布局器负责）；
 * - 关系端点解析为 nodeId + fieldId；字段上的外键指向同时回填 targetNodeId。
 */

const GRID_COLUMNS = 6
const GRID_GAP_X = 360
const GRID_GAP_Y = 320
const GRID_ORIGIN_X = 80
const GRID_ORIGIN_Y = 80

function slugIdentifier(name: string): string {
  const slug = name
    .trim()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug.length > 0 ? slug : 'node'
}

export function createId(prefix: string, name: string, used: Set<string>): string {
  const base = `${prefix}-${slugIdentifier(name)}`
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  let index = 2
  for (;;) {
    const candidate = `${base}-${index}`
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
    index += 1
  }
}

export function createFieldId(nodeId: string, fieldName: string): string {
  return `${nodeId}--f-${slugIdentifier(fieldName)}`
}

function gridPosition(index: number): Point {
  const column = index % GRID_COLUMNS
  const row = Math.floor(index / GRID_COLUMNS)
  return { x: GRID_ORIGIN_X + column * GRID_GAP_X, y: GRID_ORIGIN_Y + row * GRID_GAP_Y }
}

export interface ToDocumentOptions {
  name?: string
  now?: () => string
}

export function erModelToDocumentLegacy(
  model: ErModel,
  options: ToDocumentOptions = {},
): DiagramDocumentLegacy {
  const now = options.now ?? (() => new Date().toISOString())
  const timestamp = now()
  const usedIds = new Set<string>()

  // 实体 → 节点
  const nodes: ErEntityNode[] = model.entities.map((entity, index) => {
    const nodeId = createId('entity', entity.name, usedIds)
    const fields: ErFieldData[] = entity.fields.map((field) => ({
      id: createFieldId(nodeId, field.name),
      name: field.name,
      type: field.type,
      nullable: field.nullable,
      primaryKey: field.primaryKey,
      unique: field.unique,
      autoIncrement: field.autoIncrement,
      ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
      ...(field.comment !== undefined ? { comment: field.comment } : {}),
      ...(field.foreignKey !== undefined
        ? {
            foreignKey: {
              targetTable: field.foreignKey.targetTable,
              targetColumn: field.foreignKey.targetColumn,
            },
          }
        : {}),
    }))
    return {
      id: nodeId,
      kind: 'er-entity',
      position: gridPosition(index),
      data: {
        name: entity.name,
        ...(entity.comment !== undefined ? { comment: entity.comment } : {}),
        fields,
      },
    }
  })

  // 名称 → 节点/字段索引（重名实体已被 createId 去重，业务名可能重复：
  // 关系解析取第一个匹配实体）
  const nodeByName = new Map<string, ErEntityNode>()
  for (const node of nodes) {
    if (!nodeByName.has(node.data.name)) nodeByName.set(node.data.name, node)
  }

  const fieldIdBy = (node: ErEntityNode, fieldName: string): string | undefined => {
    const field = node.data.fields.find((item) => item.name === fieldName)
    return field?.id
  }

  // 关系 → 边
  const usedEdgeIds = new Set<string>()
  const edges: ErRelationEdge[] = []
  for (const relation of model.relations) {
    const sourceNode = nodeByName.get(relation.sourceEntity)
    const targetNode = nodeByName.get(relation.targetEntity)
    if (sourceNode === undefined || targetNode === undefined) continue

    const sourceFieldIds = relation.sourceFields
      .map((name) => fieldIdBy(sourceNode, name))
      .filter((id): id is string => id !== undefined)
    const targetFieldIds = relation.targetFields
      .map((name) => fieldIdBy(targetNode, name))
      .filter((id): id is string => id !== undefined)
    if (sourceFieldIds.length === 0 || targetFieldIds.length === 0) continue

    let edgeId = `relation-${sourceNode.id}-to-${targetNode.id}`
    if (usedEdgeIds.has(edgeId)) {
      let index = 2
      while (usedEdgeIds.has(`${edgeId}-${index}`)) index += 1
      edgeId = `${edgeId}-${index}`
    }
    usedEdgeIds.add(edgeId)

    edges.push({
      id: edgeId,
      kind: 'er-relation',
      source: { nodeId: sourceNode.id, fieldIds: sourceFieldIds },
      target: { nodeId: targetNode.id, fieldIds: targetFieldIds },
      ...(relation.name !== undefined ? { name: relation.name } : {}),
      ...(relation.onDelete !== undefined ? { onDelete: relation.onDelete } : {}),
      ...(relation.onUpdate !== undefined ? { onUpdate: relation.onUpdate } : {}),
    })

    // 字段外键指向回填（单列关系）
    if (sourceFieldIds.length === 1 && targetFieldIds.length === 1) {
      const sourceField = sourceNode.data.fields.find((item) => item.id === sourceFieldIds[0])
      if (sourceField !== undefined) {
        sourceField.foreignKey = {
          targetTable: targetNode.data.name,
          targetColumn:
            targetNode.data.fields.find((item) => item.id === targetFieldIds[0])?.name ?? '',
          targetNodeId: targetNode.id,
          targetFieldId: targetFieldIds[0],
        }
      }
    }
  }

  return {
    version: 1 as const,
    type: 'ER',
    nodes,
    edges,
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: { direction: 'LR', snapToGrid: true },
    metadata: {
      name: options.name ?? '未命名 ER 图',
      createdAt: timestamp,
      updatedAt: timestamp,
      source: 'sql-import',
    },
  }
}

/* ---------------- v2 主入口（R5） ---------------- */

/** ER 模型 → DiagramDocument v2（semantic + 关系网格初始位 + 空 Chen 视图） */
export function erModelToDocument(
  model: ErModel,
  options: ToDocumentOptions = {},
): DiagramDocumentV2 {
  const legacy = erModelToDocumentLegacy(model, options)
  return migrateV1ToV2(legacy)
}
