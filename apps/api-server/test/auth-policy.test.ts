import { beforeEach, describe, expect, it } from 'vitest'

import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { sendVerificationCode } from '../src/modules/auth/auth.service'

/**
 * 验证码发送策略单元测试（直接调用服务并注入时钟，保证确定性）。
 */

const PHONE = '13711112222'

async function resetDatabase(): Promise<void> {
  await prisma.verificationCode.deleteMany()
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('sendVerificationCode 策略', () => {
  it('24 小时内超过单目标上限后拒绝', async () => {
    let clock = new Date('2026-09-05T10:00:00Z')

    for (let index = 0; index < 10; index += 1) {
      // 每次推进 61 秒避开冷却
      clock = new Date(clock.getTime() + 61_000)
      await sendVerificationCode({ channel: 'SMS', target: PHONE, purpose: 'LOGIN', now: clock })
    }

    clock = new Date(clock.getTime() + 61_000)
    await expect(
      sendVerificationCode({ channel: 'SMS', target: PHONE, purpose: 'LOGIN', now: clock }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('同 IP 1 小时内超过上限后拒绝', async () => {
    let clock = new Date('2026-09-05T10:00:00Z')
    const ip = '203.0.113.9'

    // 用不同手机号排除单目标限制
    for (let index = 0; index < 20; index += 1) {
      clock = new Date(clock.getTime() + 61_000)
      await sendVerificationCode({
        channel: 'SMS',
        target: `1370000${String(1000 + index).slice(-4)}`,
        purpose: 'LOGIN',
        requestIp: ip,
        now: clock,
      })
    }

    clock = new Date(clock.getTime() + 61_000)
    await expect(
      sendVerificationCode({
        channel: 'SMS',
        target: '13799998888',
        purpose: 'LOGIN',
        requestIp: ip,
        now: clock,
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })
})
