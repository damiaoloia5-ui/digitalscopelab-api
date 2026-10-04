import { prisma } from '../../lib/prisma'
import { CAPTCHA_THRESHOLD, LOGIN_LOCK_MS, LOGIN_LOCK_THRESHOLD } from './auth.policy'

/**
 * 密码登录暴力破解防护（Phase 6.1 升级：进程内 Map → SQLite 持久化）。
 *
 * - 双维度：账号（PHONE:<手机号> / USERNAME:<用户名>）与来源 IP（IP:<地址>）各自计数，
 *   任一锁定即拒绝；
 * - AUTH-V2 A2：连续失败 ≥ CAPTCHA_THRESHOLD（3）→ captchaRequired=true，
 *   由路由层强制图形验证码；达到 LOGIN_LOCK_THRESHOLD（10）→ 锁定；
 * - 指数退避：连续锁定 streak 递增，lockMs * 2^(streak-1)，封顶 LOCK_MAX_MS；
 * - 重启安全：计数在库，进程重启不清零；
 * - 不永久锁死：成功登录 reset 双维度记录；锁定自然过期后可重试（防 DoS 账号）。
 * - 过期清理：交由既有 maintenance 定期删除 lastFailureAt 过旧行。
 */

export interface PersistentLoginGuardOptions {
  maxAttempts?: number
  lockMs?: number
  now?: () => number
}

export type LoginGuardResult = {
  allowed: boolean
  retryAfterSeconds: number
  /** 双维度最大连续失败 ≥ 阈值：登录请求必须附带有效图形验证码 */
  captchaRequired: boolean
}

/** 指数退避封顶：24h（超过即长期封禁面，靠人工/限流兜底） */
const LOCK_MAX_MS = 24 * 60 * 60_000
/** 退避上限幂（lockMs << 19 ≈ 24h@15min 基数） */
const MAX_STREAK = 20

type AttemptRow = {
  failures: number
  lockStreak: number
  lockedUntil: Date | null
}

export class PersistentLoginGuard {
  private readonly maxAttempts: number
  private readonly lockMs: number
  private readonly now: () => number

  constructor(options: PersistentLoginGuardOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? LOGIN_LOCK_THRESHOLD
    this.lockMs = options.lockMs ?? LOGIN_LOCK_MS
    this.now = options.now ?? Date.now
  }

  /** 账号维度 subject */
  static phoneSubject(phone: string): string {
    return `PHONE:${phone}`
  }

  /** IP 维度 subject */
  static ipSubject(ip: string): string {
    return `IP:${ip}`
  }

  private lockDurationMs(streak: number): number {
    const exp = Math.min(Math.max(streak, 1), MAX_STREAK) - 1
    return Math.min(this.lockMs * 2 ** exp, LOCK_MAX_MS)
  }

  private async readRow(subjectType: 'PHONE' | 'IP', subject: string): Promise<AttemptRow | null> {
    return prisma.loginAttempt.findUnique({
      where: { subjectType_subject: { subjectType, subject } },
      select: { failures: true, lockStreak: true, lockedUntil: true },
    })
  }

  /** 任一维度锁定即拒绝（返回最长剩余等待）；并计算双维度最大失败数判定图形码要求 */
  async check(phone: string, ip: string | null): Promise<LoginGuardResult> {
    const subjects: Array<['PHONE' | 'IP', string]> = [
      ['PHONE', PersistentLoginGuard.phoneSubject(phone)],
    ]
    if (ip !== null && ip.length > 0) subjects.push(['IP', PersistentLoginGuard.ipSubject(ip)])

    let worstRetry = 0
    let maxFailures = 0
    const nowMs = this.now()
    for (const [type, subject] of subjects) {
      const row = await this.readRow(type, subject)
      if (row !== null) {
        maxFailures = Math.max(maxFailures, row.failures)
        if (row.lockedUntil !== null) {
          const remain = row.lockedUntil.getTime() - nowMs
          if (remain > 0) worstRetry = Math.max(worstRetry, remain)
        }
      }
    }
    return {
      allowed: worstRetry <= 0,
      retryAfterSeconds: worstRetry > 0 ? Math.ceil(worstRetry / 1000) : 0,
      captchaRequired: maxFailures >= CAPTCHA_THRESHOLD,
    }
  }

  async recordFailure(phone: string, ip: string | null): Promise<void> {
    await this.upsertFailure('PHONE', PersistentLoginGuard.phoneSubject(phone))
    if (ip !== null && ip.length > 0) {
      await this.upsertFailure('IP', PersistentLoginGuard.ipSubject(ip))
    }
  }

  private async upsertFailure(subjectType: 'PHONE' | 'IP', subject: string): Promise<void> {
    const existing = await this.readRow(subjectType, subject)
    const failures = (existing?.failures ?? 0) + 1
    const nowMs = this.now()
    let lockStreak = existing?.lockStreak ?? 0
    let lockedUntil: Date | null = existing?.lockedUntil ?? null

    if (failures >= this.maxAttempts) {
      lockStreak += 1
      lockedUntil = new Date(nowMs + this.lockDurationMs(lockStreak))
      await prisma.loginAttempt.upsert({
        where: { subjectType_subject: { subjectType, subject } },
        create: {
          subjectType,
          subject,
          failures: 0,
          lockStreak,
          lockedUntil,
          lastFailureAt: new Date(nowMs),
        },
        update: { failures: 0, lockStreak, lockedUntil, lastFailureAt: new Date(nowMs) },
      })
      return
    }

    await prisma.loginAttempt.upsert({
      where: { subjectType_subject: { subjectType, subject } },
      create: {
        subjectType,
        subject,
        failures,
        lockStreak: 0,
        lockedUntil: null,
        lastFailureAt: new Date(nowMs),
      },
      update: { failures, lastFailureAt: new Date(nowMs) },
    })
  }

  /** 成功登录：清双维度（不永久锁死） */
  async reset(phone: string, ip: string | null): Promise<void> {
    await prisma.loginAttempt.deleteMany({
      where: {
        OR: [
          { subjectType: 'PHONE', subject: PersistentLoginGuard.phoneSubject(phone) },
          ...(ip !== null && ip.length > 0
            ? [{ subjectType: 'IP' as const, subject: PersistentLoginGuard.ipSubject(ip) }]
            : []),
        ],
      },
    })
  }
}

/** 旧接口兼容别名（进程内实现已退役；测试如引用请迁移到 PersistentLoginGuard） */
export const LoginGuard = PersistentLoginGuard
