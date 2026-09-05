import { describe, expect, it } from 'vitest'

import { LoginGuard } from '../src/modules/auth/login-guard'

describe('LoginGuard', () => {
  it('未达阈值时允许登录', () => {
    const now = 1_000_000
    const guard = new LoginGuard({ now: () => now })

    for (let attempt = 0; attempt < 4; attempt += 1) {
      guard.recordFailure('user-a')
      expect(guard.check('user-a').allowed).toBe(true)
    }
  })

  it('达到阈值后锁定指定时长', () => {
    let now = 1_000_000
    const guard = new LoginGuard({ lockMs: 15 * 60_000, now: () => now })

    for (let attempt = 0; attempt < 5; attempt += 1) guard.recordFailure('user-a')

    const locked = guard.check('user-a')
    expect(locked.allowed).toBe(false)
    if (!locked.allowed) expect(locked.retryAfterSeconds).toBe(15 * 60)

    now += 15 * 60_000 + 1
    expect(guard.check('user-a').allowed).toBe(true)
  })

  it('成功登录后清零计数', () => {
    const guard = new LoginGuard({ now: () => 1_000_000 })

    for (let attempt = 0; attempt < 4; attempt += 1) guard.recordFailure('user-a')
    guard.reset('user-a')

    for (let attempt = 0; attempt < 4; attempt += 1) guard.recordFailure('user-a')
    expect(guard.check('user-a').allowed).toBe(true)
  })

  it('不同目标互不影响', () => {
    const guard = new LoginGuard({ now: () => 1_000_000 })

    for (let attempt = 0; attempt < 5; attempt += 1) guard.recordFailure('user-a')
    expect(guard.check('user-b').allowed).toBe(true)
  })
})
