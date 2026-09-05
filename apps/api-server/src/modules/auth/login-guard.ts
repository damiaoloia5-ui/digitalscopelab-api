import { LOGIN_LOCK_MS, LOGIN_LOCK_THRESHOLD } from './auth.policy'

/**
 * 密码登录暴力破解防护：进程内失败计数 + 锁定（单进程部署，重启即清零可接受，
 * 服务器级仍有全局限流兜底；P12 复核是否需要持久化）。
 */

export interface LoginGuardOptions {
  maxAttempts?: number
  lockMs?: number
  now?: () => number
}

export type LoginGuardResult = { allowed: true } | { allowed: false; retryAfterSeconds: number }

export class LoginGuard {
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>()
  private readonly maxAttempts: number
  private readonly lockMs: number
  private readonly now: () => number

  constructor(options: LoginGuardOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? LOGIN_LOCK_THRESHOLD
    this.lockMs = options.lockMs ?? LOGIN_LOCK_MS
    this.now = options.now ?? Date.now
  }

  check(key: string): LoginGuardResult {
    const record = this.failures.get(key)
    if (record === undefined) return { allowed: true }
    if (record.lockedUntil > this.now()) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((record.lockedUntil - this.now()) / 1000),
      }
    }
    if (record.lockedUntil !== 0 && record.lockedUntil <= this.now()) {
      this.failures.delete(key)
    }
    return { allowed: true }
  }

  recordFailure(key: string): void {
    const record = this.failures.get(key) ?? { count: 0, lockedUntil: 0 }
    record.count += 1
    if (record.count >= this.maxAttempts) {
      record.lockedUntil = this.now() + this.lockMs
      record.count = 0
    }
    this.failures.set(key, record)
  }

  reset(key: string): void {
    this.failures.delete(key)
  }
}
