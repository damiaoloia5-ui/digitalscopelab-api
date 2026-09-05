import { hash, verify } from '@node-rs/argon2'

/**
 * 密码哈希：argon2id（OWASP 推荐 m=19456 KiB, t=2, p=1）。
 * 仅 PHONE 身份的 credentialHash 使用；验证码不使用本模块（验证码为短生命周期值，用 sha256+PEPPER）。
 */

const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 }

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS)
}

export function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  return verify(passwordHash, password)
}
