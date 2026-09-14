import { describe, expect, it } from 'vitest'

import {
  maskDatabaseUrl,
  maskPhone,
  parseArgs,
  runInit,
  validatePasswordPolicy,
  type InitArgs,
  type ScriptDb,
  type ScriptIo,
} from '../scripts/init-admin-password.mts'

/**
 * RC05 §18：init-admin-password 决策矩阵（纯替身 DB/IO/哈希，不触碰任何真实数据库）。
 * 额外断言：密码明文绝不进入任何输出。
 */

interface IoLog {
  printed: string[]
  hidden: string[]
  lines: string[]
}

function makeIo(answers: { hidden?: string[]; line?: string[] }): { io: ScriptIo; log: IoLog } {
  const log: IoLog = { printed: [], hidden: [], lines: [] }
  let hiddenIndex = 0
  let lineIndex = 0
  return {
    log,
    io: {
      async readHidden(prompt) {
        log.hidden.push(prompt)
        return answers.hidden?.[hiddenIndex++] ?? ''
      },
      async readLine(prompt) {
        log.lines.push(prompt)
        return answers.line?.[lineIndex++] ?? ''
      },
      print(line) {
        log.printed.push(line)
      },
    },
  }
}

function makeDb(identity: { userId: string; credentialHash: string | null } | null) {
  const writes: Array<{ phone: string; hash: string }> = []
  const db: ScriptDb = {
    async findPhoneIdentity() {
      return identity
    },
    async updateCredentialHash(phone, hash) {
      writes.push({ phone, hash })
    },
  }
  return { db, writes }
}

const STRONG = 'a-strong-passphrase-ok' // 22 字符，无强制组合

describe('parseArgs', () => {
  it('解析手机号与 --rotate', () => {
    expect(parseArgs(['13800138000'])).toEqual({ phone: '13800138000', rotate: false })
    expect(parseArgs(['13800138000', '--rotate'])).toEqual({ phone: '13800138000', rotate: true })
    expect(parseArgs(['--rotate', '13800138000'])).toEqual({ phone: '13800138000', rotate: true })
  })
  it('拒绝缺失或非法手机号', () => {
    expect('error' in parseArgs([])).toBe(true)
    expect('error' in parseArgs(['12345'])).toBe(true)
    expect('error' in parseArgs(['13800138000x'])).toBe(true)
  })
})

describe('validatePasswordPolicy（12–128，无组合强制）', () => {
  it('11 字符拒绝，12 字符通过，>128 拒绝', () => {
    expect(validatePasswordPolicy('a'.repeat(11)).ok).toBe(false)
    expect(validatePasswordPolicy('b'.repeat(12)).ok).toBe(true)
    expect(validatePasswordPolicy('c'.repeat(129)).ok).toBe(false)
  })
  it('纯小写 passphrase 合法（不强制大小写/数字/符号）', () => {
    expect(validatePasswordPolicy('correct horse battery').ok).toBe(true)
  })
})

describe('mask 函数', () => {
  it('手机号保留前 3 后 4', () => {
    expect(maskPhone('13800138000')).toBe('138****8000')
  })
  it('sqlite file URL 仅保留文件名', () => {
    expect(maskDatabaseUrl('file:./prisma/data/dev.db')).toBe('file:…/dev.db')
  })
  it('mysql URL 隐藏凭据', () => {
    expect(maskDatabaseUrl('mysql://root:secret@127.0.0.1:3306/dsl')).toBe(
      'mysql://***@127.0.0.1:3306/dsl',
    )
  })
  it('未设置时明示', () => {
    expect(maskDatabaseUrl(undefined)).toContain('未设置')
  })
})

describe('runInit 决策矩阵', () => {
  const args = (rotate = false): InitArgs => ({ phone: '13800138000', rotate })

  it('用户/身份不存在 → 错误退出，不写入', async () => {
    const { db, writes } = makeDb(null)
    const { io, log } = makeIo({})
    const code = await runInit(args(), io, db, async (p) => `hash(${p.length})`)
    expect(code).toBe(1)
    expect(writes).toHaveLength(0)
    expect(log.printed.join('\n')).toContain('未找到')
  })

  it('credentialHash 缺失 → INITIALIZE，YES 确认后写入哈希（非明文）', async () => {
    const { db, writes } = makeDb({ userId: 'user-123456', credentialHash: null })
    const { io, log } = makeIo({ hidden: [STRONG, STRONG], line: ['YES'] })
    const code = await runInit(args(), io, db, async (p) => `argon2id$${p.length}`)
    expect(code).toBe(0)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.hash).toBe(`argon2id$${STRONG.length}`)
    expect(writes[0]!.phone).toBe('13800138000')
    // 目标确认块包含关键信息
    const out = log.printed.join('\n')
    expect(out).toContain('NOT SET')
    expect(out).toContain('INITIALIZE')
    expect(out).toContain('138****8000')
    // 明文密码绝不出现在任何输出
    expect(out).not.toContain(STRONG)
  })

  it('credentialHash 已存在且无 --rotate → NO CHANGE，不写入', async () => {
    const { db, writes } = makeDb({ userId: 'user-123456', credentialHash: 'existing' })
    const { io, log } = makeIo({})
    const code = await runInit(args(false), io, db, async () => 'never')
    expect(code).toBe(0)
    expect(writes).toHaveLength(0)
    expect(log.printed.join('\n')).toContain('NO_CHANGE')
  })

  it('credentialHash 已存在 + --rotate + YES → 覆盖', async () => {
    const { db, writes } = makeDb({ userId: 'user-123456', credentialHash: 'existing' })
    const { io, log } = makeIo({ hidden: [STRONG, STRONG], line: ['YES'] })
    const code = await runInit(args(true), io, db, async () => 'argon2id$new')
    expect(code).toBe(0)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.hash).toBe('argon2id$new')
    expect(log.printed.join('\n')).toContain('ROTATE')
  })

  it('两次输入不一致 → 拒绝，不写入', async () => {
    const { db, writes } = makeDb({ userId: 'user-123456', credentialHash: null })
    const { io, log } = makeIo({ hidden: [STRONG, `${STRONG}-different`] })
    const code = await runInit(args(), io, db, async () => 'never')
    expect(code).toBe(1)
    expect(writes).toHaveLength(0)
    expect(log.printed.join('\n')).toContain('不一致')
  })

  it('密码短于 12 → 拒绝', async () => {
    const { db, writes } = makeDb({ userId: 'user-123456', credentialHash: null })
    const { io, log } = makeIo({ hidden: ['short'] })
    const code = await runInit(args(), io, db, async () => 'never')
    expect(code).toBe(1)
    expect(writes).toHaveLength(0)
    expect(log.printed.join('\n')).toContain('12')
  })

  it('确认输入非 YES → 取消，不写入', async () => {
    const { db, writes } = makeDb({ userId: 'user-123456', credentialHash: null })
    const { io } = makeIo({ hidden: [STRONG, STRONG], line: ['yes'] })
    const code = await runInit(args(), io, db, async () => 'never')
    expect(code).toBe(1)
    expect(writes).toHaveLength(0)
  })
})
