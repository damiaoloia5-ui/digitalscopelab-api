/**
 * security-hardening.test.ts 的环境前置（必须作为该测试文件的第一个 import）。
 *
 * vitest 的静态 import 按出现顺序执行；lib/prisma 等模块在 import 期即调用
 * getEnv() 并缓存。因此 Phase 6.1 的测试环境变量（DSL_KEYS_DIR /
 * SESSION_MAX_PER_USER / CMS token 双值）必须在本模块内先设置，才能被后续
 * import 的模块看到。密钥环为 mkdtemp 临时生成，无任何持久凭据字面量。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

import { generateX25519KeyPair } from '../src/lib/envelope'

const keysDir = mkdtempSync(path.join(os.tmpdir(), 'dsl-sec-test-'))
{
  const pair = generateX25519KeyPair()
  mkdirSync(keysDir, { recursive: true })
  writeFileSync(
    path.join(keysDir, 'recipients.json'),
    JSON.stringify({
      keys: [
        {
          keyId: 'test-v1',
          keyVersion: 1,
          createdAt: new Date().toISOString(),
          active: true,
          publicKey: pair.publicKey.toString('base64'),
        },
      ],
    }),
  )
  writeFileSync(path.join(keysDir, 'identity.v1.key'), `${pair.privateKey.toString('base64')}\n`)
  writeFileSync(path.join(keysDir, 'lookup.key'), `${randomBytes(32).toString('base64')}\n`)
}

process.env.DSL_KEYS_DIR = keysDir
process.env.SESSION_MAX_PER_USER = '3'

export const securityTestKeysDir = keysDir
