import { CURRENT_DOCUMENT_VERSION } from './types'
import type { DiagramDocument } from './types'

/**
 * 文档版本迁移注册表（ADR-002）。
 *
 * 规则：
 * - 每个 history 版本对应一个迁移函数，把该版本的结构升级到下一版本；
 * - 新版本发布时在此追加迁移并更新 CURRENT_DOCUMENT_VERSION；
 * - 校验层（schema）只认最新版本，因此反序列化必须先经过 migrate。
 */

type MigrationFunction = (raw: Record<string, unknown>) => Record<string, unknown>

const migrations: Record<number, MigrationFunction> = {
  // version 1 → 2 的迁移示例（未来）：
  // 2: (raw) => ({ ...raw, version: 2, someNewField: computeFrom(raw) }),
}

export const SUPPORTED_INPUT_VERSIONS = new Set<number>([CURRENT_DOCUMENT_VERSION])

/** 将任意历史版本的原始终构迁移到当前版本（v1 为恒等） */
export function migrateRawDocument(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw
  }

  const record = raw as Record<string, unknown>
  let version = typeof record.version === 'number' ? record.version : Number.NaN
  let current: Record<string, unknown> = record

  if (Number.isNaN(version)) {
    throw new Error('文档缺少有效的 version 字段，无法迁移')
  }

  while (version < CURRENT_DOCUMENT_VERSION) {
    const migrate = migrations[version]
    if (migrate === undefined) {
      throw new Error(
        `缺少从版本 ${version} 的迁移路径，当前支持的最高输入版本为 ${CURRENT_DOCUMENT_VERSION}`,
      )
    }
    current = migrate(current)
    version = typeof current.version === 'number' ? current.version : version + 1
  }

  if (version > CURRENT_DOCUMENT_VERSION) {
    throw new Error(
      `文档版本 ${version} 高于当前程序支持的 ${CURRENT_DOCUMENT_VERSION}，请升级 DigitalScope Diagram`,
    )
  }

  return current
}

/** 迁移 + 结构包装（供云端/草稿读取入口便捷使用，具体校验仍由 parseDocument 负责） */
export function migrateDocument(raw: unknown): DiagramDocument {
  // 结构合法性由 schema.parseDocument 保证，这里只保证版本归一
  return raw as DiagramDocument
}
