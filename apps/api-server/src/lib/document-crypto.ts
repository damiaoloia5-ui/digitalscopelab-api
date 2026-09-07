import { getEnv } from '../config/env'
import { decodeEnvelope, encodeEnvelope, openWith, sealFor } from './envelope'
import { getKeyring } from './keyring'

/**
 * Diagram 私有文档静态加密（Phase 6.1 / ENCRYPTION_ARCHITECTURE.md）。
 *
 * 双读双写策略（迁移期，§12）：
 * - 写：DSL_ENCRYPT_DIAGRAM_DOCUMENTS=true 且密钥环可用 → 新数据只写
 *   encDocument（document 列置空占位，回滚经 reverse-migration 脚本恢复明文）；
 *   未配置密钥环 → 维持 legacy 明文路径（开发/测试零依赖）。
 * - 读：encDocument 非空 → 解密；documentEncryptedAt 非空但 encDocument 空 →
 *   拒绝降级明文（防篡改回滚攻击）；否则读 legacy 明文列。
 * - envelope AAD purpose = 'diagram-document'（防跨用途移植）。
 */

const PURPOSE = 'diagram-document'

export function encryptionAvailable(): boolean {
  const env = getEnv()
  return env.encryptDiagramDocuments && env.dslKeysDir !== null
}

/** 加密序列化文档；不可用时返回 null（调用方走 legacy 路径） */
export function sealDocument(serialized: string): string | null {
  if (!encryptionAvailable()) return null
  const keyring = getKeyring(getEnv().dslKeysDir)
  if (keyring === null) return null
  const envelope = sealFor(keyring.activeRecipients(), Buffer.from(serialized, 'utf8'), PURPOSE)
  return encodeEnvelope(envelope)
}

export interface StoredDocumentRow {
  document: string
  encDocument: string | null
  documentEncryptedAt: Date | null
}

/**
 * 双读：优先密文；标记已加密但密文缺失 → 拒绝降级（数据完整性优先于可用性）；
 * 其余读 legacy 明文（迁移期兼容）。
 */
export function openStoredDocument(row: StoredDocumentRow): string {
  if (row.encDocument !== null && row.encDocument.length > 0) {
    const keyring = getKeyring(getEnv().dslKeysDir)
    if (keyring === null) {
      throw new Error('图表已加密但本实例未配置密钥环（DSL_KEYS_DIR）')
    }
    const plaintext = openWith(decodeEnvelope(row.encDocument), keyring.resolver())
    return plaintext.toString('utf8')
  }
  if (row.documentEncryptedAt !== null) {
    throw new Error('图表加密标记与密文不一致（疑似篡改或损坏），拒绝降级读取')
  }
  return row.document
}

/** 持久化字段构造：加密开启 → 只写密文列；否则 legacy */
export function documentWriteFields(serialized: string): {
  document: string
  encDocument?: string | null
  documentEncryptedAt?: Date | null
} {
  const sealed = sealDocument(serialized)
  if (sealed === null) return { document: serialized }
  return {
    document: '',
    encDocument: sealed,
    documentEncryptedAt: new Date(),
  }
}
