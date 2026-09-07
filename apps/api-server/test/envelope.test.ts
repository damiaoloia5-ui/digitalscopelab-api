import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

import { beforeEach, describe, expect, it } from 'vitest'

import {
  decodeEnvelope,
  encodeEnvelope,
  generateX25519KeyPair,
  lookupHash,
  openWith,
  publicFromPrivate,
  sealFor,
  type Envelope,
} from '../src/lib/envelope'
import { Keyring, resetKeyringSingletonForTest } from '../src/lib/keyring'

/**
 * Envelope 加密单元（Phase 6.1 §11 安全测试矩阵）。
 * 密钥全部测试内临时生成（不入任何持久凭据）；keyring 目录直接构造文件，
 * 与 scripts/generate-envelope-keys.mjs 产物同构。
 */

interface KeyMaterial {
  keyId: string
  keyVersion: number
  publicKey: Buffer
  privateKey: Buffer
}

function writeKeyring(dir: string, keys: KeyMaterial[]): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, 'recipients.json'),
    JSON.stringify(
      {
        keys: keys.map((key) => ({
          keyId: key.keyId,
          keyVersion: key.keyVersion,
          createdAt: new Date().toISOString(),
          active: true,
          publicKey: key.publicKey.toString('base64'),
        })),
      },
      null,
      2,
    ),
  )
  for (const key of keys) {
    writeFileSync(
      path.join(dir, `identity.v${key.keyVersion}.key`),
      `${key.privateKey.toString('base64')}\n`,
    )
  }
  writeFileSync(path.join(dir, 'lookup.key'), `${randomBytes(32).toString('base64')}\n`)
}

function makeKeysMaterial(count: number): KeyMaterial[] {
  return Array.from({ length: count }, (_, index) => {
    const pair = generateX25519KeyPair()
    return {
      keyId: `test-x25519-v${index + 1}`,
      keyVersion: index + 1,
      publicKey: pair.publicKey,
      privateKey: pair.privateKey,
    }
  })
}

function makeKeysDir(count = 1): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsl-envelope-test-'))
  writeKeyring(dir, makeKeysMaterial(count))
  return dir
}

describe('envelope: seal/open roundtrip', () => {
  it('往返一致（默认 ChaCha20-Poly1305）', () => {
    const recipient = generateX25519KeyPair()
    const plaintext = Buffer.from('{"kind":"ER","tables":[]}', 'utf8')
    const envelope = sealFor(
      [{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }],
      plaintext,
      'diagram-document',
    )
    expect(envelope.alg).toBe('CHACHA20-POLY1305')
    expect(envelope.recipients).toHaveLength(1)
    const opened = openWith(envelope, (keyId) =>
      keyId === 'k1' ? { keyVersion: 1, privateKey: recipient.privateKey } : undefined,
    )
    expect(opened.equals(plaintext)).toBe(true)
  })

  it('AES-256-GCM 备选算法往返一致', () => {
    const recipient = generateX25519KeyPair()
    const plaintext = Buffer.from('x'.repeat(10_000))
    const envelope = sealFor(
      [{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }],
      plaintext,
      'backup',
      { alg: 'AES-256-GCM' },
    )
    expect(envelope.alg).toBe('AES-256-GCM')
    const opened = openWith(envelope, () => ({ keyVersion: 1, privateKey: recipient.privateKey }))
    expect(opened.equals(plaintext)).toBe(true)
  })

  it('JSON 序列化往返（TEXT 列存储形态）', () => {
    const recipient = generateX25519KeyPair()
    const plaintext = Buffer.from('serialize-me', 'utf8')
    const text = encodeEnvelope(
      sealFor([{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }], plaintext, 'p'),
    )
    const opened = openWith(decodeEnvelope(text), () => ({
      keyVersion: 1,
      privateKey: recipient.privateKey,
    }))
    expect(opened.toString('utf8')).toBe('serialize-me')
  })
})

describe('envelope: 攻击面', () => {
  it('密文被篡改 → 拒绝（AEAD 认证失败）', () => {
    const recipient = generateX25519KeyPair()
    const envelope = sealFor(
      [{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }],
      Buffer.from('secret-diagram'),
      'diagram-document',
    )
    const tampered: Envelope = {
      ...envelope,
      ciphertext: Buffer.from(
        Buffer.from(envelope.ciphertext, 'base64').map((byte, i) => (i === 0 ? byte ^ 0xff : byte)),
      ).toString('base64'),
    }
    expect(() =>
      openWith(tampered, () => ({ keyVersion: 1, privateKey: recipient.privateKey })),
    ).toThrow(/无法解密/)
  })

  it('错误密钥 → 拒绝', () => {
    const recipient = generateX25519KeyPair()
    const other = generateX25519KeyPair()
    const envelope = sealFor(
      [{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }],
      Buffer.from('secret'),
      'p',
    )
    expect(() =>
      openWith(envelope, () => ({ keyVersion: 1, privateKey: other.privateKey })),
    ).toThrow(/无法解密/)
  })

  it('AAD 用途绑定：跨 purpose 移植密文 → 拒绝', () => {
    const recipient = generateX25519KeyPair()
    const envelope = sealFor(
      [{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }],
      Buffer.from('backup-blob'),
      'backup',
    )
    const smuggled: Envelope = { ...envelope, purpose: 'diagram-document' }
    expect(() =>
      openWith(smuggled, () => ({ keyVersion: 1, privateKey: recipient.privateKey })),
    ).toThrow(/无法解密/)
  })

  it('wrappedKey 篡改 → 拒绝', () => {
    const recipient = generateX25519KeyPair()
    const envelope = sealFor(
      [{ keyId: 'k1', keyVersion: 1, publicKey: recipient.publicKey }],
      Buffer.from('secret'),
      'p',
    )
    const raw = Buffer.from(envelope.recipients[0]!.wrappedKey, 'base64')
    raw[0] = (raw[0] ?? 0) ^ 0x01
    const tampered: Envelope = {
      ...envelope,
      recipients: [{ ...envelope.recipients[0]!, wrappedKey: raw.toString('base64') }],
    }
    expect(() =>
      openWith(tampered, () => ({ keyVersion: 1, privateKey: recipient.privateKey })),
    ).toThrow(/无法解密/)
  })
})

describe('envelope: 多接收方与密钥轮换', () => {
  it('多 recipient：任一私钥可解（轮换重叠期）', () => {
    const v1 = generateX25519KeyPair()
    const v2 = generateX25519KeyPair()
    const envelope = sealFor(
      [
        { keyId: 'v1', keyVersion: 1, publicKey: v1.publicKey },
        { keyId: 'v2', keyVersion: 2, publicKey: v2.publicKey },
      ],
      Buffer.from('rotate-me'),
      'backup',
    )
    expect(envelope.recipients).toHaveLength(2)
    for (const identity of [v1, v2]) {
      expect(
        openWith(envelope, (keyId) =>
          keyId === 'v1' || keyId === 'v2'
            ? { keyVersion: 1, privateKey: identity.privateKey }
            : undefined,
        ).toString('utf8'),
      ).toBe('rotate-me')
    }
  })

  it('旧 keyVersion 密文在新版本加入后仍可解；新写入用新版本', () => {
    const v1 = generateX25519KeyPair()
    const sealedV1 = sealFor(
      [{ keyId: 'v1', keyVersion: 1, publicKey: v1.publicKey }],
      Buffer.from('old-data'),
      'p',
    )
    const v2 = generateX25519KeyPair()
    const sealedV2 = sealFor(
      [{ keyId: 'v2', keyVersion: 2, publicKey: v2.publicKey }],
      Buffer.from('new-data'),
      'p',
    )
    expect(sealedV2.recipients[0]!.keyVersion).toBe(2)
    expect(sealedV1.recipients[0]!.keyVersion).toBe(1)
    expect(
      openWith(sealedV1, (id) =>
        id === 'v1' ? { keyVersion: 1, privateKey: v1.privateKey } : undefined,
      ).toString('utf8'),
    ).toBe('old-data')
    expect(
      openWith(sealedV2, (id) =>
        id === 'v2' ? { keyVersion: 2, privateKey: v2.privateKey } : undefined,
      ).toString('utf8'),
    ).toBe('new-data')
  })
})

describe('keyring: 文件形态', () => {
  beforeEach(() => {
    resetKeyringSingletonForTest()
  })

  it('keyring 目录结构：recipients.json/identity.v*.key/lookup.key；私钥公钥一致', () => {
    const dir = makeKeysDir(1)
    expect(existsSync(path.join(dir, 'recipients.json'))).toBe(true)
    expect(existsSync(path.join(dir, 'identity.v1.key'))).toBe(true)
    expect(existsSync(path.join(dir, 'lookup.key'))).toBe(true)

    const keyring = new Keyring({ keysDir: dir })
    expect(keyring.activeRecipients()).toHaveLength(1)
    expect(keyring.verifyIdentityConsistency().every((entry) => entry.ok)).toBe(true)
    expect(keyring.lookupKey().length).toBe(32)
  })

  it('多版本 keyring：活跃 recipient 覆盖全部版本；旧身份可解旧密文', () => {
    const dir = makeKeysDir(2)
    const keyring = new Keyring({ keysDir: dir })
    expect(keyring.activeRecipients().length).toBe(2)

    const recipients = keyring.activeRecipients()
    const sealedWithV1Only = sealFor(
      recipients.filter((r) => r.keyVersion === 1),
      Buffer.from('legacy'),
      'p',
    )
    expect(openWith(sealedWithV1Only, keyring.resolver()).toString('utf8')).toBe('legacy')
  })

  it('私钥泄漏面：recipients.json 不含私钥材料', () => {
    const dir = makeKeysDir(1)
    const text = readFileSync(path.join(dir, 'recipients.json'), 'utf8')
    const priv = readFileSync(path.join(dir, 'identity.v1.key'), 'utf8').trim()
    expect(priv.length).toBeGreaterThan(40)
    expect(text).not.toContain(priv)
    expect(text).not.toContain('privateKey')
  })
})

describe('lookup hash（可查询敏感字段）', () => {
  it('同值同键确定；不同值/不同键不同；非可逆形态', () => {
    const keyA = Buffer.alloc(32, 7)
    const keyB = Buffer.alloc(32, 9)
    const h1 = lookupHash('+8613800001111', keyA)
    const h2 = lookupHash('+8613800001111', keyA)
    expect(h1).toBe(h2)
    expect(h1).toMatch(/^[0-9a-f]{64}$/)
    expect(lookupHash('+8613800002222', keyA)).not.toBe(h1)
    expect(lookupHash('+8613800001111', keyB)).not.toBe(h1)
    expect(h1).not.toContain('138')
  })

  it('publicFromPrivate 与 generate 输出一致（身份校验基础）', () => {
    const pair = generateX25519KeyPair()
    expect(publicFromPrivate(pair.privateKey).equals(pair.publicKey)).toBe(true)
  })
})
