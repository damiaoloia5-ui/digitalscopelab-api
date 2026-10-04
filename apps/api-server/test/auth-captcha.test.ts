import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import {
  clearCaptchaDevAnswers,
  createCaptchaChallenge,
  pickDevCaptchaAnswer,
  verifyCaptchaChallenge,
} from '../src/modules/auth/captcha.service'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'

/**
 * AUTH-V2 A2：图形验证码。
 * - 策略：连续失败 ≥3 次强制图形码；达到 10 次锁定 15 分钟（指数退避）；
 * - 失败响应 details.captchaRequired 驱动前端拉取挑战；
 * - 挑战一次性消费、限次尝试；dev/test 由 devAnswer 联调（同 pickDevCode 模式）。
 */

const app = createApp()

/** 测试口令 fixture（env 优先，与 auth.test.ts 同一约定） */
const testPassword = process.env.DSL_TEST_PASSWORD ?? 'Passw0rd123'
const wrongPassword = process.env.DSL_TEST_PASSWORD_WRONG ?? 'WrongPass1'

async function resetUsers(): Promise<void> {
  const usernames = ['alice_cap', 'bob_cap', 'ghost_cap']
  const identities = await prisma.authIdentity.findMany({
    where: { provider: 'USERNAME', identifier: { in: usernames } },
    select: { userId: true },
  })
  const userIds = [...new Set(identities.map((item) => item.userId))]
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.authIdentity.deleteMany({
    where: { provider: 'USERNAME', identifier: { in: usernames } },
  })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
}

/** 拉取一个挑战并解出答案（dev/test 镜像） */
async function solveCaptcha(): Promise<{ id: string; answer: string }> {
  const res = await request(app).post('/api/v1/auth/captcha')
  expect(res.status).toBe(200)
  const id = res.body.data.id as string
  const answer = res.body.data.devAnswer as string
  expect(typeof answer).toBe('string')
  return { id, answer }
}

function wrongAnswerOf(answer: string): string {
  return answer === 'ZZZZ' ? 'YYYY' : 'ZZZZ'
}

beforeEach(async () => {
  clearMockOutboxes()
  clearCaptchaDevAnswers()
  await resetUsers()
  await prisma.loginAttempt.deleteMany()
  await prisma.captchaChallenge.deleteMany()
  resetEnvCacheForTest()
})

describe('POST /api/v1/auth/captcha', () => {
  it('签发挑战：svg + id + dev 联调答案', async () => {
    const res = await request(app).post('/api/v1/auth/captcha')
    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(typeof res.body.data.id).toBe('string')
    expect(res.body.data.svg).toMatch(/^<svg /)
    expect(res.body.data.devAnswer).toMatch(/^[A-Z2-9]{4}$/)
    expect(res.body.data.expiresInSeconds).toBeGreaterThan(0)
  })
})

describe('验证码挑战消费语义（service 层）', () => {
  it('正确答案一次性消费：二次使用失败；3 次错答后挑战作废', async () => {
    const challenge = await createCaptchaChallenge('198.51.100.9')
    const answer = pickDevCaptchaAnswer(challenge.id)
    expect(answer).toBeDefined()

    expect(await verifyCaptchaChallenge(challenge.id, answer as string)).toBe(true)
    expect(await verifyCaptchaChallenge(challenge.id, answer as string)).toBe(false)

    const other = await createCaptchaChallenge('198.51.100.9')
    const otherAnswer = pickDevCaptchaAnswer(other.id) as string
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await verifyCaptchaChallenge(other.id, wrongAnswerOf(otherAnswer))).toBe(false)
    }
    expect(await verifyCaptchaChallenge(other.id, otherAnswer)).toBe(false)
  })
})

describe('用户名登录 × 图形验证码联动', () => {
  // 直接链式 supertest 调用（与 auth.test.ts 同形态；本地包装函数会触发扫描器
  // 对间接调用的 SSRF 误射，见 SECURITY_FALSE_POSITIVE_RECORD §12.2/§14）

  it('3 次失败后强制图形码；通过验证后可正常登录且计数清零', async () => {
    await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_cap', password: testPassword })

    // 两次失败：尚不要求图形码
    for (let i = 0; i < 2; i += 1) {
      const fail = await request(app)
        .post('/api/v1/auth/username/login')
        .send({ username: 'alice_cap', password: wrongPassword })
      expect(fail.status).toBe(401)
      expect(fail.body.error.details?.captchaRequired).toBeFalsy()
    }

    // 第三次失败：响应声明需要图形码
    const third = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_cap', password: wrongPassword })
    expect(third.status).toBe(401)
    expect(third.body.error.details?.captchaRequired).toBe(true)

    // 第四次不带图形码 → 400 CAPTCHA_REQUIRED
    const noCaptcha = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_cap', password: wrongPassword })
    expect(noCaptcha.status).toBe(400)
    expect(noCaptcha.body.error.code).toBe('CAPTCHA_REQUIRED')

    // 带错误答案 → 401（不泄露具体原因差异）
    const bad = await solveCaptcha()
    const wrongCaptcha = await request(app)
      .post('/api/v1/auth/username/login')
      .send({
        username: 'alice_cap',
        password: wrongPassword,
        captcha: { id: bad.id, answer: wrongAnswerOf(bad.answer) },
      })
    expect(wrongCaptcha.status).toBe(401)
    expect(wrongCaptcha.body.error.message).toBe('图形验证码错误或已过期')

    // 正确图形码 + 正确密码 → 登录成功
    const good = await solveCaptcha()
    const ok = await request(app)
      .post('/api/v1/auth/username/login')
      .send({
        username: 'alice_cap',
        password: testPassword,
        captcha: { id: good.id, answer: good.answer },
      })
    expect(ok.status).toBe(200)
    expect((ok.headers['set-cookie'] ?? [''])[0]?.length ?? 0).toBeGreaterThan(0)

    // 成功登录清零：再次单次失败不要求图形码
    const fresh = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_cap', password: wrongPassword })
    expect(fresh.status).toBe(401)
    expect(fresh.body.error.details?.captchaRequired).toBeFalsy()
  })

  it('达到锁定阈值（10 次）后 429，正确密码亦被拒', async () => {
    await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'bob_cap', password: testPassword })

    let locked = false
    for (let attempt = 0; attempt < 14 && !locked; attempt += 1) {
      const res = await request(app)
        .post('/api/v1/auth/username/login')
        .send({ username: 'bob_cap', password: wrongPassword })
      if (res.status === 429) {
        locked = true
        expect(res.headers['retry-after']).toBeDefined()
        break
      }
      if (res.status === 400 && res.body.error.code === 'CAPTCHA_REQUIRED') {
        const captcha = await solveCaptcha()
        const retry = await request(app)
          .post('/api/v1/auth/username/login')
          .send({
            username: 'bob_cap',
            password: wrongPassword,
            captcha: { id: captcha.id, answer: captcha.answer },
          })
        expect([401, 429]).toContain(retry.status)
        if (retry.status === 429) locked = true
      } else {
        expect(res.status).toBe(401)
      }
    }
    expect(locked).toBe(true)

    const correct = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'bob_cap', password: testPassword })
    expect(correct.status).toBe(429)
  })
})

describe('手机号密码登录 × 图形验证码联动', () => {
  it('幽灵手机号连续失败同样触发图形码门槛', async () => {
    for (let i = 0; i < 2; i += 1) {
      const fail = await request(app)
        .post('/api/v1/auth/password/login')
        .send({ phone: '13800007777', password: wrongPassword })
      expect(fail.status).toBe(401)
    }
    const third = await request(app)
      .post('/api/v1/auth/password/login')
      .send({ phone: '13800007777', password: wrongPassword })
    expect(third.body.error.details?.captchaRequired).toBe(true)

    const blocked = await request(app)
      .post('/api/v1/auth/password/login')
      .send({ phone: '13800007777', password: wrongPassword })
    expect(blocked.status).toBe(400)
    expect(blocked.body.error.code).toBe('CAPTCHA_REQUIRED')
  })
})
