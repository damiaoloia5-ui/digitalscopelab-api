import { z } from 'zod'

import type { DiagramDocumentV2 } from './semantics'
import { migrateDocument } from './migrate'
import { DocumentValidationError } from './types'
import type { DiagramDocumentLegacy, DocumentValidationIssue } from './types'

/**
 * DiagramDocument v1 zod schema。
 *
 * 结构性约束（跨字段/跨集合）在 superRefine 中校验：
 * - 节点 id / 字段 id 唯一；
 * - 边引用的 nodeId / fieldId 必须存在；
 * - 文档 version 必须等于当前版本（迁移由 migrateDocument 负责，校验只认最新）。
 */

const pointSchema = z.object({ x: z.number(), y: z.number() })
const sizeSchema = z.object({ width: z.number().positive(), height: z.number().positive() })

const foreignKeySchema = z.object({
  targetTable: z.string().min(1),
  targetColumn: z.string(),
  targetNodeId: z.string().optional(),
  targetFieldId: z.string().optional(),
})

const fieldSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string().min(1),
  nullable: z.boolean(),
  primaryKey: z.boolean(),
  unique: z.boolean(),
  autoIncrement: z.boolean().default(false),
  defaultValue: z.string().optional(),
  comment: z.string().optional(),
  foreignKey: foreignKeySchema.optional(),
})

const entityNodeSchema = z.object({
  id: z.string().min(1),
  kind: z.literal('er-entity'),
  position: pointSchema,
  size: sizeSchema.optional(),
  data: z.object({
    name: z.string().min(1),
    comment: z.string().optional(),
    fields: z.array(fieldSchema).min(1),
  }),
})

const relationEdgeSchema = z.object({
  id: z.string().min(1),
  kind: z.literal('er-relation'),
  source: z.object({ nodeId: z.string().min(1), fieldIds: z.array(z.string().min(1)).min(1) }),
  target: z.object({ nodeId: z.string().min(1), fieldIds: z.array(z.string().min(1)).min(1) }),
  name: z.string().optional(),
  onDelete: z.string().optional(),
  onUpdate: z.string().optional(),
})

export const documentSchema = z
  .object({
    version: z.literal(1),
    type: z.literal('ER'),
    nodes: z.array(entityNodeSchema),
    edges: z.array(relationEdgeSchema),
    viewport: z.object({
      x: z.number(),
      y: z.number(),
      zoom: z.number().positive().max(10),
    }),
    settings: z.object({
      direction: z.enum(['LR', 'TB']),
      snapToGrid: z.boolean(),
    }),
    metadata: z.object({
      name: z.string().min(1).default('未命名图表'),
      createdAt: z.string().min(1),
      updatedAt: z.string().min(1),
      source: z.enum(['sql-import', 'manual', 'import', 'cloud']),
    }),
  })
  .superRefine((value, ctx) => {
    // 节点 id 唯一
    const nodeIds = new Set<string>()
    const fieldIdsByNode = new Map<string, Set<string>>()
    for (const node of value.nodes) {
      if (nodeIds.has(node.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['nodes'],
          message: `节点 id 重复：${node.id}`,
        })
      }
      nodeIds.add(node.id)
      const fieldIds = new Set<string>()
      for (const field of node.data.fields) {
        if (fieldIds.has(field.id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['nodes'],
            message: `节点 ${node.id} 内字段 id 重复：${field.id}`,
          })
        }
        fieldIds.add(field.id)
      }
      fieldIdsByNode.set(node.id, fieldIds)
    }

    // 边引用存在性
    for (const edge of value.edges) {
      for (const [endpointName, endpoint] of [
        ['source', edge.source],
        ['target', edge.target],
      ] as const) {
        const fields = fieldIdsByNode.get(endpoint.nodeId)
        if (fields === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['edges'],
            message: `边 ${edge.id} 的 ${endpointName} 引用了不存在的节点 ${endpoint.nodeId}`,
          })
          continue
        }
        for (const fieldId of endpoint.fieldIds) {
          if (!fields.has(fieldId)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['edges'],
              message: `边 ${edge.id} 的 ${endpointName} 引用了节点 ${endpoint.nodeId} 上不存在的字段 ${fieldId}`,
            })
          }
        }
      }
    }
  })

export type DocumentSchemaOutput = z.infer<typeof documentSchema>

export type LegacySafeParseResult =
  { ok: true; document: DiagramDocumentLegacy } | { ok: false; issues: DocumentValidationIssue[] }

/** v1 结构校验（迁移源） */
export function safeParseLegacyDocument(raw: unknown): LegacySafeParseResult {
  const parsed = documentSchema.safeParse(raw)
  if (parsed.success) {
    return { ok: true, document: parsed.data as DiagramDocumentLegacy }
  }
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  }
}

/** 序列化为稳定 JSON（v1/v2 通用） */
export function serializeDocument(document: DiagramDocumentLegacy | DiagramDocumentV2): string {
  return JSON.stringify(document, null, 2)
}

/** v1 结构校验（迁移源；抛 DocumentValidationError） */
export function parseLegacyDocument(raw: unknown): DiagramDocumentLegacy {
  const result = safeParseLegacyDocument(raw)
  if (!result.ok) throw new DocumentValidationError(result.issues)
  return result.document
}

/** 反序列化（任意受支持版本 → 当前 v2） */
export function deserializeDocument(text: string): DiagramDocumentV2 {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new DocumentValidationError([{ path: '(root)', message: '不是合法的 JSON 文本' }])
  }
  return migrateDocument(raw)
}
