import { migrateV1ToV2, parseDocumentV2 } from './schema-v2'
import type { DiagramDocumentV2 } from './semantics'
import { CURRENT_DOCUMENT_VERSION } from './types'
import type { DiagramDocumentLegacy } from './types'

/**
 * 文档版本迁移注册表（R5 真实实现，ADR-010）。
 *
 * 语义：migrations[N] 把版本 N 的文档升级为版本 N+1。
 * 当前：1 → 2（平铺 nodes/edges → semantic + 双 notation 视图）。
 */

type MigrationFunction = (raw: Record<string, unknown>) => Record<string, unknown>

const migrations: Record<number, MigrationFunction> = {
  1: (raw) =>
    migrateV1ToV2(raw as unknown as DiagramDocumentLegacy) as unknown as Record<string, unknown>,
}

export const SUPPORTED_INPUT_VERSIONS = new Set<number>([1, CURRENT_DOCUMENT_VERSION])

/** 把任意受支持版本迁移到当前版本（v2 恒等）；非法版本抛可读错误 */
export function migrateRawDocument(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('文档不是对象结构')
  }

  const record = raw as Record<string, unknown>
  const version = typeof record.version === 'number' ? record.version : Number.NaN
  if (Number.isNaN(version)) {
    throw new Error('文档缺少有效的 version 字段，无法迁移')
  }
  if (!SUPPORTED_INPUT_VERSIONS.has(version)) {
    if (version > CURRENT_DOCUMENT_VERSION) {
      throw new Error(
        `文档版本 ${version} 高于当前程序支持的 ${CURRENT_DOCUMENT_VERSION}，请升级 DigitalScope Diagram`,
      )
    }
    throw new Error(
      `不支持从版本 ${version} 迁移，受支持输入：${[...SUPPORTED_INPUT_VERSIONS].join(' / ')}`,
    )
  }

  let current: Record<string, unknown> = record
  let step = version
  while (step < CURRENT_DOCUMENT_VERSION) {
    const migrate = migrations[step]
    if (migrate === undefined) {
      throw new Error(`缺少从版本 ${step} 的迁移路径`)
    }
    current = migrate(current)
    step = typeof current.version === 'number' ? current.version : step + 1
  }
  return current
}

/** 便捷入口：任意受支持版本 → 当前 v2 文档（迁移 + v2 校验） */
export function migrateDocument(raw: unknown): DiagramDocumentV2 {
  return parseDocumentV2(migrateRawDocument(raw))
}
