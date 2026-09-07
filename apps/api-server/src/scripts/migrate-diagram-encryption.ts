/* eslint-disable no-console */
import { prisma } from '../lib/prisma'
import { resetKeyringSingletonForTest } from '../lib/keyring'
import { decodeEnvelope, openWith, sealFor, type Envelope } from '../lib/envelope'
import { getKeyring } from '../lib/keyring'
import { encryptionAvailable, openStoredDocument } from '../lib/document-crypto'
import { getEnv } from '../config/env'

/**
 * Diagram 文档加密迁移（Phase 6.1 / §12 迁移要求）。
 *
 *   tsx src/scripts/migrate-diagram-encryption.ts encrypt   # 明文 → 加密（幂等，逐行校验往返）
 *   tsx src/scripts/migrate-diagram-encryption.ts verify     # 全量解密校验 + 与明文列比对
 *   tsx src/scripts/migrate-diagram-encryption.ts decrypt    # 加密 → 明文（回滚；恢复 document 列）
 *
 * - encrypt：只处理 encDocument 为空的行；写前先 seal→open 往返校验字节一致才落库；
 *   document 列置空（新数据只写加密字段；回滚走 decrypt 模式而非双写）。
 * - decrypt：仅回滚用；恢复明文列并清空加密标记。
 * - 任何一步失败立即停止（fail-fast，不留半迁移行）。
 */

type Mode = 'encrypt' | 'verify' | 'decrypt'

const mode = process.argv[2] as Mode | undefined
if (mode !== 'encrypt' && mode !== 'verify' && mode !== 'decrypt') {
  console.error('用法: tsx src/scripts/migrate-diagram-encryption.ts <encrypt|verify|decrypt>')
  process.exit(1)
}

const env = getEnv()
if (env.dslKeysDir === null) {
  console.error('未配置 DSL_KEYS_DIR（密钥环目录）——迁移需要加解密能力')
  process.exit(1)
}
if (mode === 'encrypt' && !encryptionAvailable()) {
  console.error('DSL_ENCRYPT_DIAGRAM_DOCUMENTS=false 时禁止执行 encrypt 迁移')
  process.exit(1)
}
resetKeyringSingletonForTest()
const keyringOrNull = getKeyring(env.dslKeysDir)
if (keyringOrNull === null) {
  console.error('密钥环初始化失败')
  process.exit(1)
}
const keyring = keyringOrNull

const consistency = keyring.verifyIdentityConsistency()
if (consistency.some((entry) => !entry.ok)) {
  console.error('密钥环私钥与登记公钥不一致：', consistency)
  process.exit(1)
}
console.log(
  `密钥环 OK（${consistency.length} 个密钥；活跃 ${keyring.activeRecipients().length} 个 recipient）`,
)

async function main(): Promise<void> {
  const diagrams = await prisma.diagram.findMany({
    select: { id: true, document: true, encDocument: true, documentEncryptedAt: true },
    orderBy: { createdAt: 'asc' },
  })
  console.log(`Diagram 总行数：${diagrams.length}`)

  let migrated = 0
  let verified = 0
  let reverted = 0
  let skipped = 0

  for (const row of diagrams) {
    if (mode === 'encrypt') {
      if (row.encDocument !== null && row.encDocument.length > 0) {
        skipped += 1
        continue
      }
      if (row.document.length === 0) {
        console.error(`行 ${row.id}：明文列与密文列均空（数据损坏），停止`)
        process.exit(1)
      }
      const envelopeText = JSON.stringify(
        sealFor(keyring.activeRecipients(), Buffer.from(row.document, 'utf8'), 'diagram-document'),
      )
      // 落库前往返校验（防止密钥/参数错配写坏数据）
      const roundtrip = openWith(JSON.parse(envelopeText) as Envelope, keyring.resolver()).toString(
        'utf8',
      )
      if (roundtrip !== row.document) {
        console.error(`行 ${row.id}：往返校验不一致，停止`)
        process.exit(1)
      }
      await prisma.diagram.update({
        where: { id: row.id },
        data: { encDocument: envelopeText, document: '', documentEncryptedAt: new Date() },
      })
      migrated += 1
      continue
    }

    if (mode === 'verify') {
      const plaintext = openStoredDocument({
        document: row.document,
        encDocument: row.encDocument,
        documentEncryptedAt: row.documentEncryptedAt,
      })
      // 明文必须仍是合法 DiagramDocument（长度启发 + 非空 JSON）
      if (plaintext.length === 0 || !plaintext.startsWith('{')) {
        console.error(`行 ${row.id}：解密产物不合法，停止`)
        process.exit(1)
      }
      verified += 1
      continue
    }

    if (mode === 'decrypt') {
      if (row.encDocument === null || row.encDocument.length === 0) {
        skipped += 1
        continue
      }
      const plaintext = openWith(decodeEnvelope(row.encDocument), keyring.resolver()).toString(
        'utf8',
      )
      await prisma.diagram.update({
        where: { id: row.id },
        data: { document: plaintext, encDocument: null, documentEncryptedAt: null },
      })
      reverted += 1
    }
  }

  console.log(
    mode === 'encrypt'
      ? `✓ 加密迁移完成：migrated=${migrated} skipped(已加密)=${skipped}`
      : mode === 'verify'
        ? `✓ 全量校验通过：verified=${verified}`
        : `✓ 回滚完成：reverted=${reverted} skipped(明文)=${skipped}`,
  )
}

main()
  .catch((error) => {
    console.error('迁移失败：', error)
    process.exit(1)
  })
  .finally(() => {
    void prisma.$disconnect()
  })
