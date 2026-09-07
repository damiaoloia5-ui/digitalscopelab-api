import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { publicFromPrivate, type IdentityResolver, type SealRecipientPublic } from './envelope'

/**
 * 密钥环（Phase 6.1 / KEY_ROTATION_RUNBOOK.md）。
 *
 * 目录布局（生产：/etc/digitalscopelab/keys/，root:服务账户 0600；
 * 本地开发：DSL_KEYS_DIR 指向仓外任意目录——私钥永不入 Git/库/产物/日志）：
 *
 *   recipients.json     # 公钥登记（可审计、非机密）：
 *                      # { keys: [{ keyId, keyVersion, createdAt, active, retiredAt?, publicKey }] }
 *   identity.v<N>.key   # 各版本 X25519 私钥（32B raw，base64 文本一行，0600）
 *   lookup.key          # 等值查询 HMAC 键（32B base64，0600）
 *
 * 轮换：新增 keyVersion+1（generate-keys 工具），写路径立即用新 key（active 最高版本），
 * 旧私钥保留至旧密文全部迁移后 retired。
 */

export interface RecipientKeyRecord {
  keyId: string
  keyVersion: number
  createdAt: string
  active: boolean
  retiredAt?: string
  /** X25519 raw 公钥 base64 */
  publicKey: string
}

export interface KeyringConfig {
  keysDir: string
}

export class Keyring {
  private readonly recipientsCache = new Map<string, RecipientKeyRecord>()
  private readonly identitiesCache = new Map<string, Buffer>()
  private lookupKeyCache: Buffer | null = null
  private loaded = false

  constructor(private readonly config: KeyringDir) {}

  private ensureLoaded(): void {
    if (this.loaded) return
    const recipientsPath = path.join(this.config.keysDir, 'recipients.json')
    if (!existsSync(recipientsPath)) {
      throw new Error(
        `keyring: 未找到 ${recipientsPath}（用 scripts/generate-envelope-keys.mjs 初始化）`,
      )
    }
    const parsed = JSON.parse(readFileSync(recipientsPath, 'utf8')) as {
      keys?: RecipientKeyRecord[]
    }
    for (const record of parsed.keys ?? []) {
      if (typeof record.keyId !== 'string' || typeof record.keyVersion !== 'number') {
        throw new Error('keyring: recipients.json 记录非法')
      }
      this.recipientsCache.set(record.keyId, record)
    }
    this.loaded = true
  }

  /** 全部活跃接收方（seal 目标；多 recipient=轮换重叠期） */
  activeRecipients(): SealRecipientPublic[] {
    this.ensureLoaded()
    const result: SealRecipientPublic[] = []
    for (const record of this.recipientsCache.values()) {
      if (record.active && record.retiredAt === undefined) {
        result.push({
          keyId: record.keyId,
          keyVersion: record.keyVersion,
          publicKey: Buffer.from(record.publicKey, 'base64'),
        })
      }
    }
    if (result.length === 0) throw new Error('keyring: 无活跃接收方公钥')
    return result
  }

  /** 指定 keyId 的身份（私钥）；无该身份返回 undefined */
  identity(keyId: string): { keyVersion: number; privateKey: Buffer } | undefined {
    this.ensureLoaded()
    const cached = this.identitiesCache.get(keyId)
    if (cached !== undefined) {
      return { keyVersion: this.recipientsCache.get(keyId)?.keyVersion ?? 0, privateKey: cached }
    }
    const record = this.recipientsCache.get(keyId)
    if (record === undefined) return undefined
    const identityPath = path.join(this.config.keysDir, `identity.v${record.keyVersion}.key`)
    if (!existsSync(identityPath)) return undefined
    const privateKey = Buffer.from(readFileSync(identityPath, 'utf8').trim(), 'base64')
    this.identitiesCache.set(keyId, privateKey)
    return { keyVersion: record.keyVersion, privateKey }
  }

  /** envelope.openWith 的适配器 */
  resolver(): IdentityResolver {
    return (keyId) => this.identity(keyId)
  }

  /** 等值查询 HMAC 键（phone/email lookup hash 专用，与加解密密钥隔离） */
  lookupKey(): Buffer {
    if (this.lookupKeyCache !== null) return this.lookupKeyCache
    const lookupPath = path.join(this.config.keysDir, 'lookup.key')
    if (!existsSync(lookupPath)) {
      throw new Error(`keyring: 未找到 ${lookupPath}`)
    }
    this.lookupKeyCache = Buffer.from(readFileSync(lookupPath, 'utf8').trim(), 'base64')
    return this.lookupKeyCache
  }

  /** 校验私钥与登记公钥一致（防目录配错；keygen 与测试用） */
  verifyIdentityConsistency(): { keyId: string; ok: boolean }[] {
    this.ensureLoaded()
    return [...this.recipientsCache.values()].map((record) => {
      const identity = this.identity(record.keyId)
      if (identity === undefined) return { keyId: record.keyId, ok: false }
      const derived = publicFromPrivate(identity.privateKey).toString('base64')
      return { keyId: record.keyId, ok: derived === record.publicKey }
    })
  }
}

interface KeyringDir {
  keysDir: string
}

/** 进程级单例（按 env.keysDir）；未配置返回 null（加密特性关闭） */
let keyringSingleton: Keyring | null | undefined

export function getKeyring(keysDir: string | null): Keyring | null {
  if (keysDir === null || keysDir.length === 0) return null
  if (keyringSingleton === undefined) {
    keyringSingleton = new Keyring({ keysDir })
  }
  return keyringSingleton
}

/** 测试辅助：重置单例（换 keysDir 后重建） */
export function resetKeyringSingletonForTest(): void {
  keyringSingleton = undefined
}
