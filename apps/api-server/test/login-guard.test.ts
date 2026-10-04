import { beforeEach, describe, expect, it } from 'vitest'

import { prisma } from '../src/lib/prisma'
import { PersistentLoginGuard } from '../src/modules/auth/login-guard'
import { resetPlatformDatabase } from './helpers'

/**
 * 持久化 LoginGuard（Phase 6.1 + AUTH-V2 A2：3 错出图形码 / 10 错锁定）。
 * “重启安全”以新建实例复用同一 SQLite 库验证。
 */

const PHONE = '13800009999'
const IP = '203.0.113.7'
/** AUTH-V2 后锁定阈值（LOGIN_LOCK_THRESHOLD） */
const LOCK_THRESHOLD = 10

describe('PersistentLoginGuard', () => {
  beforeEach(async () => {
    await resetPlatformDatabase()
  })

  it('未达锁定阈值时允许登录（双维度均通过）', async () => {
    const guard = new PersistentLoginGuard()
    for (let attempt = 0; attempt < LOCK_THRESHOLD - 1; attempt += 1) {
      await guard.recordFailure(PHONE, IP)
      expect((await guard.check(PHONE, IP)).allowed).toBe(true)
    }
  })

  it('AUTH-V2 A2：连续失败 ≥3 → captchaRequired；<3 不要求', async () => {
    const guard = new PersistentLoginGuard()
    await guard.recordFailure(PHONE, null)
    await guard.recordFailure(PHONE, null)
    expect((await guard.check(PHONE, null)).captchaRequired).toBe(false)

    await guard.recordFailure(PHONE, null)
    expect((await guard.check(PHONE, null)).captchaRequired).toBe(true)
  })

  it('账号维度达到阈值后锁定指定时长；成功登录清零', async () => {
    const guard = new PersistentLoginGuard()
    for (let attempt = 0; attempt < LOCK_THRESHOLD; attempt += 1) {
      await guard.recordFailure(PHONE, null)
    }

    const locked = await guard.check(PHONE, '198.51.100.1')
    expect(locked.allowed).toBe(false)

    await guard.reset(PHONE, null)
    const after = await guard.check(PHONE, null)
    expect(after.allowed).toBe(true)
    expect(after.captchaRequired).toBe(false)
  })

  it('IP 维度锁定：换账号同 IP 仍被拒', async () => {
    const guard = new PersistentLoginGuard()
    // LOCK_THRESHOLD 次失败来自不同账号、同一 IP
    for (let i = 0; i < LOCK_THRESHOLD; i += 1) {
      await guard.recordFailure(`1380000${String(1000 + i)}`, IP)
    }

    const other = await guard.check('13900001111', IP)
    expect(other.allowed).toBe(false)
    // 无 IP 参与的纯账号检查不受影响
    expect((await guard.check('13900001111', null)).allowed).toBe(true)
  })

  it('重启安全：新实例（同库）仍处于锁定状态', async () => {
    const first = new PersistentLoginGuard()
    for (let attempt = 0; attempt < LOCK_THRESHOLD; attempt += 1) {
      await first.recordFailure(PHONE, null)
    }

    const restarted = new PersistentLoginGuard()
    expect((await restarted.check(PHONE, null)).allowed).toBe(false)
  })

  it('指数退避：连续锁定周期逐次翻倍（封顶前）', async () => {
    let now = Date.now()
    const guard = new PersistentLoginGuard({ lockMs: 60_000, now: () => now })

    const lockSeconds = async (): Promise<number> => {
      const result = await guard.check(PHONE, null)
      if (result.allowed) throw new Error('应处于锁定')
      return result.retryAfterSeconds
    }

    for (let attempt = 0; attempt < LOCK_THRESHOLD; attempt += 1) {
      await guard.recordFailure(PHONE, null)
    }
    const first = await lockSeconds() // 60s

    now += first * 1000 + 1000 // 解锁后再次连续失败
    for (let attempt = 0; attempt < LOCK_THRESHOLD; attempt += 1) {
      await guard.recordFailure(PHONE, null)
    }
    const second = await lockSeconds()

    expect(second).toBeGreaterThan(first)
    expect([120, 240, 480].map((s) => s)).toContain(second)
  })

  it('计数持久化在 LoginAttempt 表（非进程内存）', async () => {
    const guard = new PersistentLoginGuard()
    for (let attempt = 0; attempt < 3; attempt += 1) await guard.recordFailure(PHONE, null)

    const rows = await prisma.loginAttempt.findMany({ where: { subjectType: 'PHONE' } })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.failures).toBe(3)
    expect(rows[0]?.subject).toBe(`PHONE:${PHONE}`)
  })
})
