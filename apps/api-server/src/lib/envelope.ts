import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

/**
 * Envelope Encryption（Phase 6.1 / ENCRYPTION_ARCHITECTURE.md）。
 *
 * 构造：标准 KEM-DEM（与 age 同族，全部使用 Node 内置、经广泛审计的原语，
 * 零第三方依赖、零自研密码原语）：
 *
 *   plaintext ──随机 DEK(32B)──> AEAD(DEM) ──> ciphertext
 *   DEK ──X25519 ephemeral ECDH + HKDF-SHA256 ──> KEK ──> AEAD ──> wrappedKey
 *
 * - KEM：ephemeral X25519 + 接收方 X25519 公钥 → ECDH shared →
 *   HKDF-SHA256(salt=epk||recipientPub, info=KEM_INFO) → 32B KEK。
 * - DEM（内容）： ChaCha20-Poly1305（12B nonce，Node 内置 AEAD；
 *   备选 AES-256-GCM）。DEK 包装同用 AEAD。
 * - 多接收方：同一 DEK 分别按每个 recipient 公钥包装（age stanza 模型）。
 * - AAD 绑定 envelope 版本 + 用途（防密文跨用途移植）。
 *
 * 密钥文件（私钥）永不入库、永不入 Git、永不进日志（见 keyring.ts）。
 */

export const ENVELOPE_VERSION = 1
export const DEFAULT_CONTENT_ALG = 'CHACHA20-POLY1305' as const
export const AES_256_GCM = 'AES-256-GCM' as const
export type ContentAlg = typeof DEFAULT_CONTENT_ALG | typeof AES_256_GCM

const KEM_INFO = Buffer.from('digitalscopelab/envelope/kem/v1', 'utf8')
const DEK_WRAP_INFO = Buffer.from('digitalscopelab/envelope/dek-wrap/v1', 'utf8')
const DEK_BYTES = 32
const NONCE_BYTES = 12
const AUTH_TAG_BYTES = 16

/** X25519 密钥对（原始字节形态，便于文件存储与测试生成） */
export interface RawKeyPair {
  publicKey: Buffer // 32B raw X25519 public key
  privateKey: Buffer // 32B raw X25519 private key
}

export function generateX25519KeyPair(): RawKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  return {
    publicKey: Buffer.from(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)),
    privateKey: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32)),
  }
}

function keyObjectFromRaw(
  publicKey?: Buffer,
  privateKey?: Buffer,
): {
  publicKey?: import('node:crypto').KeyObject
  privateKey?: import('node:crypto').KeyObject
} {
  const out: {
    publicKey?: import('node:crypto').KeyObject
    privateKey?: import('node:crypto').KeyObject
  } = {}
  if (publicKey !== undefined) {
    out.publicKey = createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), publicKey]),
      format: 'der',
      type: 'spki',
    })
  }
  if (privateKey !== undefined) {
    out.privateKey = createPrivateKey({
      key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), privateKey]),
      format: 'der',
      type: 'pkcs8',
    })
  }
  return out
}

function aeadSeal(
  alg: ContentAlg,
  key: Buffer,
  plaintext: Buffer,
  aad: Buffer,
): {
  nonce: Buffer
  ciphertext: Buffer
} {
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv(
    alg === AES_256_GCM ? 'aes-256-gcm' : 'chacha20-poly1305',
    key,
    nonce,
  ) as import('node:crypto').CipherGCM
  cipher.setAAD(aad)
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
  return { nonce, ciphertext: ct }
}

function aeadOpen(
  alg: ContentAlg,
  key: Buffer,
  nonce: Buffer,
  ciphertext: Buffer,
  aad: Buffer,
): Buffer {
  if (nonce.length !== NONCE_BYTES) throw new Error('envelope: nonce 长度非法')
  if (ciphertext.length < AUTH_TAG_BYTES) throw new Error('envelope: 密文过短')
  const decipher = createDecipheriv(
    alg === AES_256_GCM ? 'aes-256-gcm' : 'chacha20-poly1305',
    key,
    nonce,
  ) as import('node:crypto').DecipherGCM
  decipher.setAAD(aad)
  const body = ciphertext.subarray(0, ciphertext.length - AUTH_TAG_BYTES)
  const tag = ciphertext.subarray(ciphertext.length - AUTH_TAG_BYTES)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()])
}

function deriveKek(
  ephemeralPrivate: import('node:crypto').KeyObject,
  recipientPublic: Buffer,
): Buffer {
  const shared = diffieHellman({
    privateKey: ephemeralPrivate,
    publicKey: keyObjectFromRaw(recipientPublic).publicKey!,
  })
  const salt = Buffer.concat([keyObjectFromRawEphemeralPub(ephemeralPrivate), recipientPublic])
  return Buffer.from(hkdfSync('sha256', shared, salt, KEM_INFO, DEK_BYTES))
}

/** 从 ephemeral 私钥取配套公钥 raw（salt 构造用） */
function keyObjectFromRawEphemeralPub(privateKey: import('node:crypto').KeyObject): Buffer {
  // X25519 pkcs8 私钥可导出 public：JWK 提取
  const jwk = privateKey.export({ format: 'jwk' }) as { x?: string }
  if (typeof jwk.x !== 'string') throw new Error('envelope: ephemeral 公钥导出失败')
  return Buffer.from(jwk.x, 'base64url')
}

export interface EnvelopeRecipient {
  /** 密钥标识（keyring 内唯一） */
  keyId: string
  /** 密钥版本（轮换：v1/v2/…，解密路由用） */
  keyVersion: number
  /** X25519 ephemeral 公钥（base64） */
  epk: string
  /** DEK 包装（base64 nonce||ct||tag） */
  wrappedKey: string
}

export interface Envelope {
  v: number
  /** 内容 AEAD 算法 */
  alg: ContentAlg
  /** KEM 标识 */
  kem: 'X25519-HKDF-SHA256'
  /** AAD 用途绑定（如 'diagram-document' / 'backup'） */
  purpose: string
  recipients: EnvelopeRecipient[]
  nonce: string
  ciphertext: string
}

function envelopeAad(purpose: string): Buffer {
  return Buffer.from(`digitalscopelab/envelope/v${ENVELOPE_VERSION}:${purpose}`, 'utf8')
}

export interface SealRecipientPublic {
  keyId: string
  keyVersion: number
  publicKey: Buffer
}

/** 加密：为若干接收方公钥封装（至少一个）。返回可 JSON 序列化的 envelope。 */
export function sealFor(
  recipients: readonly SealRecipientPublic[],
  plaintext: Buffer,
  purpose: string,
  options?: { alg?: ContentAlg },
): Envelope {
  if (recipients.length === 0) throw new Error('envelope: 至少需要一个接收方公钥')
  const alg = options?.alg ?? DEFAULT_CONTENT_ALG
  const dek = randomBytes(DEK_BYTES)
  const aad = envelopeAad(purpose)
  const { nonce, ciphertext } = aeadSeal(alg, dek, plaintext, aad)

  const ephemeral = generateKeyPairSync('x25519')
  const wrappedList: EnvelopeRecipient[] = recipients.map((recipient) => {
    const kek = deriveKek(ephemeral.privateKey, recipient.publicKey)
    const wrapSaltAad = Buffer.concat([DEK_WRAP_INFO, Buffer.from(recipient.keyId, 'utf8')])
    const wrapped = aeadSeal(DEFAULT_CONTENT_ALG, kek, dek, wrapSaltAad)
    return {
      keyId: recipient.keyId,
      keyVersion: recipient.keyVersion,
      epk: keyObjectFromRawEphemeralPub(ephemeral.privateKey).toString('base64'),
      wrappedKey: Buffer.concat([wrapped.nonce, wrapped.ciphertext]).toString('base64'),
    }
  })

  return {
    v: ENVELOPE_VERSION,
    alg,
    kem: 'X25519-HKDF-SHA256',
    purpose,
    recipients: wrappedList,
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

export interface IdentityResolver {
  /** 按 keyId 找到私钥；找不到返回 undefined（继续尝试其它 recipient） */
  (keyId: string): { keyVersion: number; privateKey: Buffer } | undefined
}

/** 解密：按 envelope.recipients 逐一尝试本地私钥。失败抛错（含篡改/密钥不符）。 */
export function openWith(envelope: Envelope, resolveIdentity: IdentityResolver): Buffer {
  if (envelope.v !== ENVELOPE_VERSION) throw new Error(`envelope: 不支持的版本 v${envelope.v}`)
  if (envelope.kem !== 'X25519-HKDF-SHA256')
    throw new Error(`envelope: 未知 KEM ${String(envelope.kem)}`)
  const aad = envelopeAad(envelope.purpose)
  const nonce = Buffer.from(envelope.nonce, 'base64')

  let lastError: Error | undefined
  for (const recipient of envelope.recipients) {
    const identity = resolveIdentity(recipient.keyId)
    if (identity === undefined) continue
    try {
      const epkPublic = Buffer.from(recipient.epk, 'base64')
      const kek = deriveKekForRaw(identity.privateKey, epkPublic)
      const wrappedRaw = Buffer.from(recipient.wrappedKey, 'base64')
      const wrapNonce = wrappedRaw.subarray(0, NONCE_BYTES)
      const wrapCt = wrappedRaw.subarray(NONCE_BYTES)
      const dek = aeadOpen(
        DEFAULT_CONTENT_ALG,
        kek,
        wrapNonce,
        wrapCt,
        Buffer.concat([DEK_WRAP_INFO, Buffer.from(recipient.keyId, 'utf8')]),
      )
      return aeadOpen(envelope.alg, dek, nonce, Buffer.from(envelope.ciphertext, 'base64'), aad)
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  throw new Error(
    `envelope: 无法解密（无匹配私钥或密文校验失败${lastError === undefined ? '' : `；最后错误：${lastError.message}`})`,
  )
}

/** 从 raw 私钥推导 KEK（与 seal 侧 deriveKek 对称：salt=epk||recipientPub） */
function deriveKekForRaw(privateKeyRaw: Buffer, recipientEpk: Buffer): Buffer {
  const priv = keyObjectFromRaw(undefined, privateKeyRaw).privateKey!
  const myPub = publicFromPrivate(privateKeyRaw)
  const shared = diffieHellman({
    privateKey: priv,
    publicKey: keyObjectFromRaw(recipientEpk).publicKey!,
  })
  const salt = Buffer.concat([recipientEpk, myPub])
  return Buffer.from(hkdfSync('sha256', shared, salt, KEM_INFO, DEK_BYTES))
}

/** X25519 raw 私钥 → raw 公钥 */
export function publicFromPrivate(privateKeyRaw: Buffer): Buffer {
  const priv = keyObjectFromRaw(undefined, privateKeyRaw).privateKey!
  return keyObjectFromRawEphemeralPub(priv)
}

/* ---------------- 可查询敏感字段的 lookup hash ---------------- */

/**
 * HMAC-SHA-256(normalizedValue, dedicatedLookupKey)。
 * 用于 phone/email 等需等值查询的字段：确定性、不可逆、键控——
 * 禁止用可逆确定性加密当搜索键（ENCRYPTION_ARCHITECTURE.md §lookup）。
 */
export function lookupHash(normalizedValue: string, lookupKey: Buffer): string {
  if (lookupKey.length !== DEK_BYTES) throw new Error('lookup: 密钥长度必须为 32 字节')
  return createHmac('sha256', lookupKey).update(normalizedValue, 'utf8').digest('hex')
}

/** 常数时间比较两个等长 hex 串（长度不等安全返回 false） */
export function fixedTimeEqualsHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
  } catch {
    return false
  }
}

/** envelope 序列化/反序列化（存储为 TEXT 列） */
export function encodeEnvelope(envelope: Envelope): string {
  return JSON.stringify(envelope)
}

export function decodeEnvelope(text: string): Envelope {
  const parsed = JSON.parse(text) as Envelope
  if (parsed.v !== ENVELOPE_VERSION || !Array.isArray(parsed.recipients)) {
    throw new Error('envelope: 格式非法')
  }
  return parsed
}
