import { z } from 'zod'

import { DIAGRAM_TYPES, connectionDataSchemaFor, elementDataSchemaFor } from './graph'
import {
  migrateGraphToSequence,
  sequenceSemanticSchema,
  validateSequenceSemantic,
} from './sequence'
import {
  CLASS_CONNECTION_KIND_SET,
  CLASS_ELEMENT_KIND_SET,
  FLOWCHART_CONNECTION_KIND_SET,
  FLOWCHART_ELEMENT_KIND_SET,
} from './graph-schema'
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

const ELEMENT_KIND_SETS = {
  UML_CLASS: CLASS_ELEMENT_KIND_SET,
  FLOWCHART: FLOWCHART_ELEMENT_KIND_SET,
  UML_USE_CASE: new Set<string>(USE_CASE_ELEMENT_KINDS),
  UML_ACTIVITY: new Set<string>(ACTIVITY_ELEMENT_KINDS),
  DFD: new Set<string>(DFD_ELEMENT_KINDS),
  ARCHITECTURE: new Set<string>(ARCHITECTURE_ELEMENT_KINDS),
  FUNCTIONAL_MODULE: new Set<string>(FUNCTIONAL_MODULE_ELEMENT_KINDS),
} as const

const CONNECTION_KIND_SETS = {
  UML_CLASS: CLASS_CONNECTION_KIND_SET,
  FLOWCHART: FLOWCHART_CONNECTION_KIND_SET,
  UML_USE_CASE: new Set<string>(USE_CASE_CONNECTION_KINDS),
  UML_ACTIVITY: new Set<string>(ACTIVITY_CONNECTION_KINDS),
  DFD: new Set<string>(DFD_CONNECTION_KINDS),
  ARCHITECTURE: new Set<string>(ARCHITECTURE_CONNECTION_KINDS),
  FUNCTIONAL_MODULE: new Set<string>(FUNCTIONAL_MODULE_CONNECTION_KINDS),
} as const
import type { DiagramDocumentV2, ErDocumentV2 } from './semantics'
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

const graphElementSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
})

const graphConnectionSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  sourceElementId: z.string().min(1),
  targetElementId: z.string().min(1),
  data: z.record(z.string(), z.unknown()).default({}),
})

const erRelationSemanticsSchema = z.object({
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

const documentV2BaseSchema = z
  .object({
    version: z.literal(2),
    type: z.enum(DIAGRAM_TYPES),
    semantic: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('er'),
        entities: z.array(entitySemanticsSchema),
        relations: z.array(erRelationSemanticsSchema),
        junctionPolicy: z.enum(['auto', 'keep-entity', 'convert-relation']).default('auto'),
        junctionOverrides: z
          .record(z.string(), z.enum(['auto', 'keep-entity', 'convert-relation']))
          .default({}),
      }),
      z.object({
        kind: z.literal('graph'),
        elements: z.array(graphElementSchema),
        connections: z.array(graphConnectionSchema),
      }),
      sequenceSemanticSchema,
    ]),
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
      /** DFD 层级（Context/0/1/2…；仅 DFD 文档使用） */
      dfdLevel: z.number().int().min(0).max(9).optional(),
    }),
  })
  .superRefine((value, ctx) => {
    if (value.type === 'UML_SEQUENCE') {
      if (value.semantic.kind === 'sequence') {
        // 仅 error 级阻断校验（warning/info 留给编辑器提示层，不拒绝文档）
        for (const issue of validateSequenceSemantic(value.semantic)
          .filter((item) => item.severity === 'error')
          .slice(0, 10)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['semantic'],
            message: `[${issue.severity}] ${issue.message}`,
          })
        }
      }
      return
    }
    if (value.type !== 'ER') {
      validateGraphSemanticInContext(value.type, value.semantic, ctx)
      return
    }

    const semantic = value.semantic
    if (semantic.kind !== 'er') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['semantic', 'kind'],
        message: "图种 ER 的 semantic.kind 必须是 'er'",
      })
      return
    }

    const entityIds = new Set<string>()
    const fieldIdsByEntity = new Map<string, Set<string>>()

    for (const entity of semantic.entities) {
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

    for (const relation of semantic.relations) {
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

/** v2 早期（R5–R10）ER 文档的 semantic 没有 kind 判别字段——解析前注入，保证既有草稿/云端数据可原样加载 */
function normalizeLegacyV2Semantic(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const record = raw as Record<string, unknown>
  const semantic = record.semantic
  if (semantic === null || typeof semantic !== 'object' || Array.isArray(semantic)) return raw

  if (record.type === 'ER' && !('kind' in semantic)) {
    return { ...record, semantic: { kind: 'er', ...semantic } }
  }
  // v0.11 的 UML_SEQUENCE 使用自由 graph 语义 → 升级为专用 sequence 语义（C3）
  if (record.type === 'UML_SEQUENCE' && (semantic as { kind?: unknown }).kind === 'graph') {
    const graph = semantic as unknown as Parameters<typeof migrateGraphToSequence>[0]
    return { ...record, semantic: migrateGraphToSequence(graph) }
  }
  return raw
}

export const documentV2Schema = z.preprocess(normalizeLegacyV2Semantic, documentV2BaseSchema)

export type DocumentV2Input = z.infer<typeof documentV2Schema>

/** 图种分支校验：kind 白名单 + 元素/连线 id 唯一 + 引用存在 */
function validateGraphSemanticInContext(
  diagramType:
    | 'UML_CLASS'
    | 'UML_USE_CASE'
    | 'UML_ACTIVITY'
    | 'FLOWCHART'
    | 'DFD'
    | 'ARCHITECTURE'
    | 'FUNCTIONAL_MODULE',
  semanticRaw: unknown,
  ctx: z.RefinementCtx,
): void {
  const semantic = semanticRaw as {
    kind?: string
    elements?: Array<{ id: string; kind: string; data: { name?: unknown } }>
    connections?: Array<{
      id: string
      kind: string
      sourceElementId: string
      targetElementId: string
      data?: Record<string, unknown>
    }>
  }

  if (semantic.kind !== 'graph') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['semantic', 'kind'],
      message: `图种 ${diagramType} 的 semantic.kind 必须是 graph`,
    })
    return
  }

  const kindSet = ELEMENT_KIND_SETS[diagramType]
  const connectionKindSet = CONNECTION_KIND_SETS[diagramType]

  const elementIds = new Set<string>()
  semantic.elements?.forEach((element, index) => {
    if (elementIds.has(element.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['semantic', 'elements'],
        message: `元素 id 重复：${element.id}`,
      })
      return
    }
    elementIds.add(element.id)
    if (!kindSet.has(element.kind)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['semantic', 'elements', index],
        message: `图种 ${diagramType} 不支持元素类型：${element.kind}`,
      })
    }
    if (typeof element.data?.name !== 'string' || element.data.name.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['semantic', 'elements', index],
        message: '元素名称不能为空',
      })
    }
    // 类型化 data 校验（与 parseGraphDocument 同源；import/cloud/server 共用这道闸）
    const dataResult = elementDataSchemaFor(diagramType).safeParse(element.data ?? {})
    if (!dataResult.success) {
      for (const issue of dataResult.error.issues.slice(0, 3)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['semantic', 'elements', index, 'data', ...issue.path.map(String)],
          message: issue.message,
        })
      }
    }
  })

  semantic.connections?.forEach((connection, index) => {
    if (!connectionKindSet.has(connection.kind)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['semantic', 'connections', index],
        message: `图种 ${diagramType} 不支持连线类型：${connection.kind}`,
      })
    }
    if (
      !elementIds.has(connection.sourceElementId) ||
      !elementIds.has(connection.targetElementId)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['semantic', 'connections', index],
        message: `连线 ${connection.id} 引用了不存在的元素`,
      })
    }
    const connectionDataResult = connectionDataSchemaFor(diagramType).safeParse(
      connection.data ?? {},
    )
    if (!connectionDataResult.success) {
      for (const issue of connectionDataResult.error.issues.slice(0, 3)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['semantic', 'connections', index, 'data', ...issue.path.map(String)],
          message: issue.message,
        })
      }
    }
  })
}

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
export function migrateV1ToV2(v1: DiagramDocumentV1): ErDocumentV2 {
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
    semantic: { kind: 'er', entities, relations, junctionPolicy: 'auto', junctionOverrides: {} },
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
