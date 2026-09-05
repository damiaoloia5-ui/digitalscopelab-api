import { erSemanticOf } from './semantics'
import type { DiagramDocumentV2, ErRelationSemantics, ErSemanticModel } from './semantics'
import type { DiagramDocumentLegacy } from './types'

/**
 * Relational 视图投影（R5）：semantic + views.relational → v1 形状节点/边。
 * 现有关系型渲染器（ErCanvas/路由/度量/导出）零改动复用；
 * 坐标写入通过 positionOf / withPosition 双向桥接。
 */

export interface RelationalProjection {
  nodes: DiagramDocumentLegacy['nodes']
  edges: DiagramDocumentLegacy['edges']
}

export function positionOf(
  document: DiagramDocumentV2,
  elementId: string,
): { x: number; y: number } {
  return document.views.relational.positions[elementId] ?? { x: 0, y: 0 }
}

/** 生成 v1 形状投影（节点坐标取自 relational 视图；字段外键指向由关系推导） */
export function projectRelational(document: DiagramDocumentV2): RelationalProjection {
  const semantic = erSemanticOf(document)
  const fkByField = new Map<string, { targetNodeId: string; targetFieldId: string }>()
  for (const relation of semantic.relations) {
    if (relation.sourceFieldIds.length === 1 && relation.targetFieldIds.length === 1) {
      fkByField.set(relation.sourceFieldIds[0] as string, {
        targetNodeId: relation.targetEntityId,
        targetFieldId: relation.targetFieldIds[0] as string,
      })
    }
  }

  const nodes = semantic.entities.map((entity) => ({
    id: entity.id,
    kind: 'er-entity' as const,
    position: positionOf(document, entity.id),
    data: {
      name: entity.name,
      ...(entity.comment !== undefined ? { comment: entity.comment } : {}),
      fields: entity.fields.map((field) => ({
        id: field.id,
        name: field.name,
        type: field.type,
        nullable: field.nullable,
        primaryKey: field.primaryKey,
        unique: field.unique,
        autoIncrement: field.autoIncrement,
        ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
        ...(field.comment !== undefined ? { comment: field.comment } : {}),
        ...(fkByField.has(field.id)
          ? {
              foreignKey: {
                targetTable: entityNameOf(semantic, fkByField.get(field.id)?.targetNodeId ?? ''),
                targetColumn: fieldNameOf(semantic, fkByField.get(field.id)?.targetFieldId ?? ''),
                targetNodeId: fkByField.get(field.id)?.targetNodeId,
                targetFieldId: fkByField.get(field.id)?.targetFieldId,
              },
            }
          : {}),
      })),
    },
  }))

  const edges = semantic.relations.map((relation) => ({
    id: relation.id,
    kind: 'er-relation' as const,
    source: { nodeId: relation.sourceEntityId, fieldIds: relation.sourceFieldIds },
    target: { nodeId: relation.targetEntityId, fieldIds: relation.targetFieldIds },
    ...(relation.name !== undefined ? { name: relation.name } : {}),
    ...(relation.onDelete !== undefined ? { onDelete: relation.onDelete } : {}),
    ...(relation.onUpdate !== undefined ? { onUpdate: relation.onUpdate } : {}),
  }))

  return { nodes, edges }
}

function entityNameOf(semantic: ErSemanticModel, entityId: string): string {
  return semantic.entities.find((entity) => entity.id === entityId)?.name ?? ''
}

function fieldNameOf(semantic: ErSemanticModel, fieldId: string): string {
  for (const entity of semantic.entities) {
    const field = entity.fields.find((candidate) => candidate.id === fieldId)
    if (field !== undefined) return field.name
  }
  return ''
}

/** 供导出复用：投影 → v1 形状完整文档（viewport 取当前 relational 视口） */
export function projectRelationalDocument(
  document: DiagramDocumentV2,
): DiagramDocumentLegacy & { relationSemantics: Map<string, ErRelationSemantics> } {
  const projection = projectRelational(document)
  return {
    version: 1,
    type: 'ER',
    nodes: projection.nodes,
    edges: projection.edges,
    viewport: { ...document.views.relational.viewport },
    settings: { direction: document.settings.direction, snapToGrid: document.settings.snapToGrid },
    metadata: { ...document.metadata },
    relationSemantics: new Map(
      erSemanticOf(document).relations.map((relation) => [relation.id, relation]),
    ),
  }
}
