import { describe, expect, it } from 'vitest'

import { hashPassword, verifyPassword } from '../src/lib/password'

describe('password (argon2id)', () => {
  it('哈希与校验往返', async () => {
    const hash = await hashPassword('diagram2026')
    expect(hash).not.toContain('diagram2026')
    await expect(verifyPassword(hash, 'diagram2026')).resolves.toBe(true)
    await expect(verifyPassword(hash, 'wrong-pass-1')).resolves.toBe(false)
  })

  it('相同密码每次哈希结果不同（加盐）', async () => {
    const first = await hashPassword('same-password-1')
    const second = await hashPassword('same-password-1')
    expect(first).not.toBe(second)
  })
})
