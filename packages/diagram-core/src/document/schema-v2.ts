import { z } from 'zod'

import type { DiagramDocumentV2 } from './semantics'
import type { DiagramDocumentLegacy as DiagramDocumentV1 } from './types'
import { CURRENT_DOCUMENT_VERSION, DocumentValidationError } from './types'

/**
 * DiagramDocument v2 schema 与校验（R5 / ADR-010）。
 */

const positionSchema = z.object({ x: z.number(), y: z.number() })

const fieldSemanticsSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string().min(1),
  nullable: z.boolean(),
  primaryKey: z.boolean(),
  unique: z.boolean(),
  autoIncrement: z.boolean(),
  defaultValue: z.string().optional(),
  comment: z.string().optional(),
  attributeKind: z.enum(['normal', 'key', 'multivalued', 'derived']).default('normal'),
  compositeChildren: z.array(z.string()).optional(),
  compositeParent: z.string().optional(),
})

const entitySemanticsSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  comment: z.string().optional(),
  fields: z.array(fieldSemanticsSchema).min(1),
  weak: z.boolean().default(false),
})

const relationSemanticsSchema = z.object({
  id: z.string().min(1),
  sourceEntityId: z.string().min(1),
  sourceFieldIds: z.array(z.string().min(1)).min(1),
  targetEntityId: z.string().min(1),
  targetFieldIds: z.array(z.string().min(1)).min(1),
  name: z.string().optional(),
  onDelete: z.string().optional(),
  onUpdate: z.string().optional(),
  cardinality: z.enum(['1:1', '1:N', 'M:N']),
  sourceParticipation: z.enum(['total', 'partial']).default('partial'),
  targetParticipation: z.enum(['total', 'partial']).default('partial'),
  inferred: z.boolean().default(true),
  attributeFieldIds: z.array(z.string()).default([]),
})

const notationViewSchema = z.object({
  positions: z.record(z.string(), positionSchema),
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number().positive().max(10) }),
})

export const documentV2Schema = z
  .object({
    version: z.literal(2),
    type: z.literal('ER'),
    semantic: z.object({
      entities: z.array(entitySemanticsSchema),
      relations: z.array(relationSemanticsSchema),
      junctionPolicy: z.enum(['auto', 'keep-entity', 'convert-relation']).default('auto'),
      junctionOverrides: z
        .record(z.string(), z.enum(['auto', 'keep-entity', 'convert-relation']))
        .default({}),
    }),
    views: z.object({
      relational: notationViewSchema,
      chen: notationViewSchema,
    }),
    settings: z.object({
      direction: z.enum(['LR', 'TB']),
      snapToGrid: z.boolean(),
      notation: z.enum(['relational', 'chen']).default('relational'),
      chen: z
        .object({
          direction: z.enum(['LR', 'TB']).default('LR'),
          attributeSpread: z.number().min(0.5).max(3).default(1),
        })
        .default({ direction: 'LR', attributeSpread: 1 }),
    }),
    metadata: z.object({
      name: z.string().min(1).default('未命名图表'),
      createdAt: z.string().min(1),
      updatedAt: z.string().min(1),
      source: z.enum(['sql-import', 'manual', 'import', 'cloud', 'migration']),
    }),
  })
  .superRefine((value, ctx) => {
    const entityIds = new Set<string>()
    const fieldIdsByEntity = new Map<string, Set<string>>()

    for (const entity of value.semantic.entities) {
      if (entityIds.has(entity.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['semantic', 'entities'],
          message: `实体 id 重复：${entity.id}`,
        })
      }
      entityIds.add(entity.id)
      const fieldIds = new Set<string>()
      for (const field of entity.fields) {
        if (fieldIds.has(field.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['semantic', 'entities'],
            message: `实体 ${entity.id} 字段 id 重复：${field.id}`,
          })
        }
        fieldIds.add(field.id)
      }
      fieldIdsByEntity.set(entity.id, fieldIds)
    }

    for (const relation of value.semantic.relations) {
      for (const [roleName, entityId, fieldIds] of [
        ['source', relation.sourceEntityId, relation.sourceFieldIds],
        ['target', relation.targetEntityId, relation.targetFieldIds],
      ] as const) {
        const fields = fieldIdsByEntity.get(entityId)
        if (fields === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['semantic', 'relations'],
            message: `关系 ${relation.id} 的 ${roleName} 引用不存在的实体 ${entityId}`,
          })
          continue
        }
        for (const fieldId of fieldIds) {
          if (!fields.has(fieldId)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['semantic', 'relations'],
              message: `关系 ${relation.id} 的 ${roleName} 引用不存在的字段 ${fieldId}`,
            })
          }
        }
      }
      if (relation.sourceFieldIds.length !== relation.targetFieldIds.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['semantic', 'relations'],
          message: `关系 ${relation.id} 两端字段数不匹配`,
        })
      }
    }
  })

export type DocumentV2Input = z.infer<typeof documentV2Schema>

export function safeParseDocumentV2(
  raw: unknown,
):
  | { ok: true; document: DiagramDocumentV2 }
  | { ok: false; issues: Array<{ path: string; message: string }> } {
  const parsed = documentV2Schema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, document: parsed.data as DiagramDocumentV2 }
  }
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  }
}

export function parseDocumentV2(raw: unknown): DiagramDocumentV2 {
  const result = safeParseDocumentV2(raw)
  if (!result.ok) throw new DocumentValidationError(result.issues)
  return result.document
}

/* ---------------- v1 → v2 迁移 ---------------- */

/**
 * v1（nodes/edges 平铺）→ v2（semantic + views）无损迁移：
 * - entity 节点 → semantic.entities（fields 语义 + Chen 默认 attributeKind）；
 * - relation 边 → semantic.relations（外键语义 + 保守 cardinality/participation）；
 * - v1 节点坐标/视口 → views.relational；Chen 视图坐标为空（首次打开时自动布局）；
 * - 字段冗余 foreignKey（targetTable/targetColumn）在 v2 中由关系推导，迁移时丢弃显示用副本。
 */
export function migrateV1ToV2(v1: DiagramDocumentV1): DiagramDocumentV2 {
  const entityIds = new Map<string, string>() // v1 node id → 保留同 id
  const fieldIds = new Map<string, string>() // `${nodeId}:${fieldId}` → field id（保留原 fieldId）

  const entities = v1.nodes.map((node) => {
    entityIds.set(node.id, node.id)
    const fields = node.data.fields.map((field) => {
      fieldIds.set(`${node.id}:${field.id}`, field.id)
      return {
        id: field.id,
        name: field.name,
        type: field.type,
        nullable: field.nullable,
        primaryKey: field.primaryKey,
        unique: field.unique,
        autoIncrement: field.autoIncrement,
        ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
        ...(field.comment !== undefined ? { comment: field.comment } : {}),
        attributeKind: field.primaryKey ? ('key' as const) : ('normal' as const),
      }
    })
    return {
      id: node.id,
      name: node.data.name,
      ...(node.data.comment !== undefined ? { comment: node.data.comment } : {}),
      fields,
      weak: false,
    }
  })

  const relations = v1.edges.map((edge) => {
    const relationId = edge.id
    const cardinality = inferCardinalityFromV1(v1, edge.source.nodeId, edge.source.fieldIds)
    return {
      id: relationId,
      sourceEntityId: edge.source.nodeId,
      sourceFieldIds: edge.source.fieldIds,
      targetEntityId: edge.target.nodeId,
      targetFieldIds: edge.target.fieldIds,
      ...(edge.name !== undefined ? { name: edge.name } : {}),
      ...(edge.onDelete !== undefined ? { onDelete: edge.onDelete } : {}),
      ...(edge.onUpdate !== undefined ? { onUpdate: edge.onUpdate } : {}),
      cardinality,
      sourceParticipation: inferParticipationFromV1(v1, edge.source.nodeId, edge.source.fieldIds),
      targetParticipation: 'partial' as const,
      inferred: true,
      attributeFieldIds: [],
    }
  })

  const relationalPositions: Record<string, { x: number; y: number }> = {}
  for (const node of v1.nodes) {
    relationalPositions[node.id] = { ...node.position }
  }

  return {
    version: 2,
    type: 'ER',
    semantic: { entities, relations, junctionPolicy: 'auto', junctionOverrides: {} },
    views: {
      relational: { positions: relationalPositions, viewport: { ...v1.viewport } },
      chen: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
    },
    settings: {
      direction: v1.settings.direction,
      snapToGrid: v1.settings.snapToGrid,
      notation: 'relational',
      chen: { direction: 'LR', attributeSpread: 1 },
    },
    metadata: { ...v1.metadata, source: 'migration' },
  }
}

function inferCardinalityFromV1(
  v1: DiagramDocumentV1,
  sourceNodeId: string,
  sourceFieldIds: string[],
): '1:1' | '1:N' {
  const node = v1.nodes.find((candidate) => candidate.id === sourceNodeId)
  if (node === undefined) return '1:N'
  const fieldSet = new Set(sourceFieldIds)
  // FK 列集合构成 PK/UNIQUE → 1:1（与 v1 渲染期推断保持一致：单字段 pk 或 unique）
  const allKey = node.data.fields
    .filter((field) => field.primaryKey || field.unique)
    .map((field) => field.id)
  if (
    allKey.length > 0 &&
    allKey.every((id) => fieldSet.has(id)) &&
    sourceFieldIds.length === allKey.length
  ) {
    return '1:1'
  }
  return '1:N'
}

function inferParticipationFromV1(
  v1: DiagramDocumentV1,
  sourceNodeId: string,
  sourceFieldIds: string[],
): 'total' | 'partial' {
  const node = v1.nodes.find((candidate) => candidate.id === sourceNodeId)
  if (node === undefined) return 'partial'
  const fields = node.data.fields.filter((field) => sourceFieldIds.includes(field.id))
  if (fields.length === 0) return 'partial'
  return fields.every((field) => !field.nullable) ? 'total' : 'partial'
}

export const CURRENT_VERSION = CURRENT_DOCUMENT_VERSION
