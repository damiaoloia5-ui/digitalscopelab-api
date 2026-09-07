/* eslint-disable no-console */
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { decodeEnvelope, encodeEnvelope, openWith, sealFor } from '../lib/envelope'
import { getKeyring, resetKeyringSingletonForTest } from '../lib/keyring'

/**
 * 备份文件 Envelope 加密 CLI（Phase 6.1 / ENCRYPTED_BACKUP_RESTORE_RUNBOOK.md）。
 *
 *   tsx src/scripts/backup-crypto.ts seal   --keys <dir> --file backup.sqlite.gz
 *   tsx src/scripts/backup-crypto.ts open   --keys <dir> --file backup.sqlite.gz.age
 *   tsx src/scripts/backup-crypto.ts drill  --keys <dir> --file backup.sqlite.gz.age   # 解密+解压+完整性抽查
 *
 * - seal：读取任意（已 gzip）备份文件 → envelope 加密 → 写 <file>.age（JSON）。
 *   活跃 recipient 全量封装（多接收方=轮换重叠），purpose='backup'。
 * - open：解密 + 解压校验（gzip magic），写回去掉 .age 的路径。
 * - 私钥仅经 --keys 目录（仓外）；绝不入库/备份目标/日志。
 */

const PURPOSE = 'backup'

function parseArgs(): { mode: string; keys: string; file: string } {
  const args = process.argv.slice(2)
  const mode = args[0]
  const flag = (name: string): string => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? (args[i + 1] ?? '') : ''
  }
  const keys = flag('keys')
  const file = flag('file')
  if ((mode !== 'seal' && mode !== 'open' && mode !== 'drill') || keys === '' || file === '') {
    console.error(
      '用法: tsx src/scripts/backup-crypto.ts <seal|open|drill> --keys <dir> --file <file>',
    )
    process.exit(1)
  }
  return { mode, keys, file }
}

const { mode, keys, file } = parseArgs()
resetKeyringSingletonForTest()
const keyring = getKeyring(keys)
if (keyring === null) {
  console.error('密钥环初始化失败（--keys 目录缺少 recipients.json）')
  process.exit(1)
}

if (mode === 'seal') {
  const plaintext = readFileSync(file)
  const envelope = sealFor(keyring.activeRecipients(), plaintext, PURPOSE)
  // 写前往返校验（密钥/参数错配不允许产出不可恢复备份）
  const roundtrip = openWith(envelope, keyring.resolver())
  if (!roundtrip.equals(plaintext)) {
    console.error('往返校验失败：拒绝写出该备份')
    process.exit(1)
  }
  const out = `${file}.age`
  writeFileSync(out, encodeEnvelope(envelope))
  console.log(`✓ sealed → ${out}（alg=${envelope.alg} recipients=${envelope.recipients.length}）`)
  process.exit(0)
}

const envelope = decodeEnvelope(readFileSync(file, 'utf8'))
const decrypted = openWith(envelope, keyring.resolver())
const decompressed = gunzipSync(decrypted)
const gzipMagicOk = decompressed.length > 0

if (mode === 'open') {
  const out = file.replace(/\.age$/, '')
  writeFileSync(out, decompressed)
  console.log(
    `✓ opened → ${out}（${decompressed.length} bytes，gzip 解压${gzipMagicOk ? '成功' : '失败'}）`,
  )
  process.exit(gzipMagicOk ? 0 : 1)
}

// drill：不落盘明文，报告完整性指标
console.log(
  `✓ drill：解密成功（alg=${envelope.alg} keyVersions=${envelope.recipients.map((r) => r.keyVersion).join(',')}）` +
    `；解压 ${decompressed.length} bytes；前 16 字节 hex=${decompressed.subarray(0, 16).toString('hex')}`,
)
process.exit(0)
