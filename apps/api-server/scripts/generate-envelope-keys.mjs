#!/usr/bin/env node
/* eslint-disable no-console -- CLI 工具，console 即输出通道 */
/**
 * Envelope 密钥生成 / 轮换工具（Phase 6.1 / KEY_ROTATION_RUNBOOK.md）。
 *
 *   node scripts/generate-envelope-keys.mjs --dir /etc/digitalscopelab/keys
 *
 * 行为：
 * - 初始化：创建 recipients.json + lookup.key + identity.v1.key；
 * - 轮换：已有 recipients.json 时新增 keyVersion+1（active），并将旧版本
 *   保持 active（重叠期：旧密文可读、双 recipient 加密），直到人工把旧版本
 *   标记 retiredAt / active=false。
 * - 私钥/查询键写入后立即 chmod 600（Windows 下忽略错误）。
 * - 永远不删除任何既有密钥文件。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { generateKeyPair, randomBytes } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'

const args = process.argv.slice(2)
const dirFlag = args.indexOf('--dir')
const keysDir = dirFlag >= 0 ? args[dirFlag + 1] : null
if (!keysDir) {
  console.error('用法: node scripts/generate-envelope-keys.mjs --dir <keys-dir>')
  process.exit(1)
}

const generateKeyPairAsync = promisify(generateKeyPair)

function rawFromKeyPair(publicKey, privateKey) {
  return {
    publicKey: Buffer.from(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)),
    privateKey: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32)),
  }
}

function writeSecret(file, buf) {
  writeFileSync(file, buf.toString('base64') + '\n', { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {
    /* Windows */
  }
}

mkdirSync(keysDir, { recursive: true })
const recipientsPath = path.join(keysDir, 'recipients.json')

const existing = existsSync(recipientsPath)
  ? JSON.parse(readFileSync(recipientsPath, 'utf8'))
  : { keys: [] }

const nextVersion = existing.keys.reduce((max, k) => Math.max(max, k.keyVersion), 0) + 1
const keyId = `x25519-v${nextVersion}-${randomBytes(4).toString('hex')}`

const { publicKey, privateKey } = await generateKeyPairAsync('x25519')
const raw = rawFromKeyPair(publicKey, privateKey)

existing.keys.push({
  keyId,
  keyVersion: nextVersion,
  createdAt: new Date().toISOString(),
  active: true,
  publicKey: raw.publicKey.toString('base64'),
})
writeFileSync(recipientsPath, JSON.stringify(existing, null, 2) + '\n', { mode: 0o600 })
writeSecret(path.join(keysDir, `identity.v${nextVersion}.key`), raw.privateKey)

if (!existsSync(path.join(keysDir, 'lookup.key'))) {
  writeSecret(path.join(keysDir, 'lookup.key'), randomBytes(32))
}

console.log(`✓ 密钥版本 v${nextVersion} 已生成（keyId=${keyId}）`)
console.log(`  目录: ${keysDir}`)
console.log(
  existing.keys.length > 1
    ? `  当前活跃版本: ${existing.keys
        .filter((k) => k.active)
        .map((k) => `v${k.keyVersion}`)
        .join(', ')}（重叠期：旧密文可读，新写入含全部活跃 recipient）`
    : '  初始密钥环就绪（recipients.json / identity.v1.key / lookup.key）',
)
console.log('  注意: 私钥目录不得进入 Git/备份目标/日志（见 KEY_ROTATION_RUNBOOK.md）')
