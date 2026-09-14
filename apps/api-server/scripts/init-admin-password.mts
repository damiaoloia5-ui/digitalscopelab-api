/**
 * 管理员密码初始化 / 轮换（离线运维脚本，RC05）。
 *
 * 用法：
 *   pnpm --filter @digitalscopelab/api-server exec tsx scripts/init-admin-password.mts <手机号> [--rotate]
 *
 * 安全契约（RC05 §15–§17）：
 * - 密码仅经隐藏 stdin 读取两遍（terminal=false 的 readline 不回显），
 *   绝不出现在 argv / environment / stdout / stderr / 日志 / Git；
 * - 密码策略：最少 12 字符、最多 128 字符（与服务端 zod 上限一致），
 *   不强制字符种类组合（允许 passphrase）；
 * - credentialHash 为空 → INITIALIZE；已存在 → 默认 NO CHANGE，
 *   仅 `--rotate` 且人工输入 YES 才允许覆盖；
 * - 写入前显示目标环境摘要（脱敏）并要求交互式输入 YES 确认；
 * - 非交互环境（无 TTY）默认拒绝执行。
 *
 * 依赖既有运行时：hashPassword（argon2id，OWASP 参数）与 AuthIdentity.credentialHash 字段，
 * 不修改任何 API runtime 代码，不涉及 schema migration。
 */
import { Writable } from 'node:stream'
import readline from 'node:readline/promises'

import { PrismaClient } from '@prisma/client'

import { hashPassword } from '../src/lib/password'

export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128

export interface InitArgs {
  phone: string
  rotate: boolean
}

export function parseArgs(argv: readonly string[]): InitArgs | { error: string } {
  const positional: string[] = []
  let rotate = false
  for (const arg of argv) {
    if (arg === '--rotate') {
      rotate = true
      continue
    }
    positional.push(arg)
  }
  const phone = positional[0]
  if (phone === undefined || !/^1[3-9]\d{9}$/.test(phone)) {
    return { error: '用法：tsx scripts/init-admin-password.mts <手机号> [--rotate]' }
  }
  return { phone, rotate }
}

export function validatePasswordPolicy(
  password: string,
): { ok: true } | { ok: false; reason: string } {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      reason: `密码至少需要 ${PASSWORD_MIN_LENGTH} 个字符（允许 passphrase，不强制字符组合）`,
    }
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: `密码最多 ${PASSWORD_MAX_LENGTH} 个字符` }
  }
  return { ok: true }
}

/** 手机号脱敏：保留前 3 后 4 */
export function maskPhone(phone: string): string {
  return phone.length === 11 ? `${phone.slice(0, 3)}****${phone.slice(7)}` : '***'
}

/** 数据库标识脱敏：仅保留足够识别环境的信息，绝不泄露凭据 */
export function maskDatabaseUrl(url: string | undefined): string {
  if (url === undefined || url.length === 0) return '(DATABASE_URL 未设置)'
  if (url.startsWith('file:')) {
    const path = url.slice('file:'.length)
    const base = path.replaceAll('\\', '/').split('/').pop() ?? ''
    return `file:…/${base}`
  }
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//***@${parsed.host}${parsed.pathname}`
  } catch {
    return `(无法解析的 DATABASE_URL，长度 ${url.length})`
  }
}

export type Operation = 'INITIALIZE' | 'ROTATE' | 'NO_CHANGE'

export interface ScriptIo {
  /** 隐藏输入（不回显）；prompt 由实现负责显示 */
  readHidden(prompt: string): Promise<string>
  /** 普通回显输入（确认等） */
  readLine(prompt: string): Promise<string>
  print(line: string): void
}

export interface ScriptDb {
  findPhoneIdentity(
    phone: string,
  ): Promise<{ userId: string; credentialHash: string | null } | null>
  updateCredentialHash(phone: string, hash: string): Promise<void>
}

/** 可注入哈希函数（单测用纯替身；生产默认 argon2id） */
export type HashFn = (password: string) => Promise<string>

export async function runInit(
  args: InitArgs,
  io: ScriptIo,
  db: ScriptDb,
  hash: HashFn = hashPassword,
): Promise<number> {
  const identity = await db.findPhoneIdentity(args.phone)
  if (identity === null) {
    io.print(
      `未找到手机号为 ${maskPhone(args.phone)} 的 PHONE 身份。请先让该账户登录一次以创建身份，或运行 promote-admin.mts 检查手机号。`,
    )
    return 1
  }

  const operation: Operation =
    identity.credentialHash === null ? 'INITIALIZE' : args.rotate ? 'ROTATE' : 'NO_CHANGE'

  io.print('================ 目标确认 ================')
  io.print(`Environment:        node ${process.version}`)
  io.print(`Database identifier: ${maskDatabaseUrl(process.env.DATABASE_URL)}`)
  io.print(`Target identity:    ${maskPhone(args.phone)} (userId ${identity.userId.slice(0, 8)}…)`)
  io.print(`Current credential: ${identity.credentialHash === null ? 'NOT SET' : 'SET'}`)
  io.print(`Operation:          ${operation}`)
  io.print('=========================================')

  if (operation === 'NO_CHANGE') {
    io.print('该身份已存在密码凭据，本次不做任何变更。如需覆盖请加 --rotate 后重跑。')
    return 0
  }

  const first = await io.readHidden(
    `请输入${operation === 'ROTATE' ? '新' : ''}密码（≥${PASSWORD_MIN_LENGTH} 字符，输入不回显）：`,
  )
  const firstCheck = validatePasswordPolicy(first)
  if (!firstCheck.ok) {
    io.print(`✗ ${firstCheck.reason}`)
    return 1
  }
  const second = await io.readHidden('请再输入一遍密码（确认一致）：')
  if (first !== second) {
    io.print('✗ 两次输入不一致，未做任何变更。')
    return 1
  }

  io.print('即将写入密码哈希（argon2id）。此操作会覆盖该身份的登录密码。')
  const confirm = (await io.readLine('确认请输入 YES（其他任意输入取消）：')).trim()
  if (confirm !== 'YES') {
    io.print('✗ 未确认，未做任何变更。')
    return 1
  }

  const hashValue = await hash(first)
  await db.updateCredentialHash(args.phone, hashValue)
  io.print(
    `✓ 已${operation === 'ROTATE' ? '轮换' : '初始化'} ${maskPhone(args.phone)} 的密码凭据。`,
  )
  io.print('请妥善保管密码；登录后可通过 PUT /api/v1/auth/password 自助修改。')
  return 0
}

/* ---------------- 直跑入口（测试导入时跳过） ---------------- */

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const parsed = parseArgs(argv)
  if ('error' in parsed) {
    console.error(parsed.error)
    process.exit(1)
  }
  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    console.error('非交互环境（无 TTY）默认拒绝执行；自动化模式如确有需要须另行设计。')
    process.exit(2)
  }

  // terminal=false 的 readline 不回显输入；output 指向空流兜底，密码不落 stdout/stderr
  const muted = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  })
  const io: ScriptIo = {
    async readHidden(prompt) {
      process.stdout.write(prompt)
      const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: false })
      try {
        return await rl.question('')
      } finally {
        rl.close()
        process.stdout.write('\n')
      }
    },
    async readLine(prompt) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      try {
        return await rl.question(prompt)
      } finally {
        rl.close()
      }
    },
    print(line) {
      console.log(line)
    },
  }

  const prisma = new PrismaClient()
  const db: ScriptDb = {
    async findPhoneIdentity(phone) {
      const identity = await prisma.authIdentity.findUnique({
        where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
        select: { userId: true, credentialHash: true },
      })
      return identity
    },
    async updateCredentialHash(phone, hashValue) {
      await prisma.authIdentity.update({
        where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
        data: { credentialHash: hashValue },
      })
    },
  }

  try {
    const code = await runInit(parsed, io, db)
    process.exitCode = code
  } finally {
    await prisma.$disconnect()
  }
}

const invokedScript = process.argv[1]?.replaceAll('\\', '/')
if (invokedScript !== undefined && invokedScript.endsWith('scripts/init-admin-password.mts')) {
  void main()
}
