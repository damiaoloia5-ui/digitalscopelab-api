import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearCaptchaDevAnswers } from '../src/modules/auth/captcha.service'
import { pickDevCode } from '../src/modules/auth/auth.service'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'

/**
 * AUTH-V2 A5/C1：后台登录加固。
 * - 陌生设备二次验证：密码正确但设备不受信 + 已绑邮箱 → 401 deviceChallenge + DEVICE 码；
 *   device-verify 通过 → 会话 + 受信设备 Cookie；受信设备复登免挑战；
 * - 未绑邮箱管理员：诚实降级放行（并直接登记当前设备）；
 * - 忘记密码：forgot 恒 200 通用文案（存在性防护）→ reset 换密码 + 吊销会话。
 */

const app = createApp()

const testPassword = process.env.DSL_TEST_PASSWORD ?? 'Passw0rd123'
const testPasswordNext = process.env.DSL_TEST_PASSWORD_NEXT ?? 'Fresh12345'

const ADMIN_EMAIL = 'boss.dev@example.com'
const ADMIN_NO_EMAIL = 'plain_boss'

async function createAdmin(username: string, email?: string): Promise<string> {
  const reg = await request(app)
    .post('/api/v1/auth/username/register')
    .send({ username, password: testPassword })
  const userId = reg.body.data.user.id as string
  await prisma.user.update({ where: { id: userId }, data: { role: 'ADMIN' } })
  if (email !== undefined) {
    // 绑定邮箱：BIND 用途验证码（mock 通道 devCode）
    const regCookie = cookieOf(reg, 'dsl_session') ?? ''
    const send = await request(app)
      .post('/api/v1/auth/email/send')
      .set('Cookie', regCookie)
      .send({ email })
    const code = (send.body.data as { devCode?: string }).devCode
    await request(app)
      .post('/api/v1/auth/identities/bind')
      .set('Cookie', regCookie)
      .send({ provider: 'EMAIL', identifier: email, code })
    // 绑定发码会让同目标 60s 冷却吞掉后续 DEVICE/RESET 发送——夹具清除（业务上绑定与挑战间隔远超 60s）
    await prisma.verificationCode.deleteMany({ where: { target: email } })
    clearMockOutboxes()
  }
  return userId
}

async function resetFixtures(): Promise<void> {
  const usernames = ['boss_dev', 'plain_boss', 'ghost_reset']
  const identities = await prisma.authIdentity.findMany({
    where: {
      OR: [
        { provider: 'USERNAME', identifier: { in: usernames } },
        { provider: 'EMAIL', identifier: ADMIN_EMAIL },
      ],
    },
    select: { userId: true },
  })
  const userIds = [...new Set(identities.map((item) => item.userId))]
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.trustedDevice.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.authIdentity.deleteMany({
    where: {
      OR: [
        { provider: 'USERNAME', identifier: { in: usernames } },
        { provider: 'EMAIL', identifier: ADMIN_EMAIL },
      ],
    },
  })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.verificationCode.deleteMany({ where: { target: ADMIN_EMAIL } })
}

function cookieOf(res: request.Response, name: string): string | undefined {
  const setCookies = (res.headers['set-cookie'] ?? []) as string[]
  return setCookies.find((item) => item.startsWith(`${name}=`))?.split(';')[0]
}

beforeEach(async () => {
  clearMockOutboxes()
  clearCaptchaDevAnswers()
  await resetFixtures()
  await prisma.loginAttempt.deleteMany()
  await prisma.captchaChallenge.deleteMany()
  resetEnvCacheForTest()
})

describe('后台陌生设备二次验证（A5/C1）', () => {
  it('绑邮箱管理员：新设备 → 401 挑战 + DEVICE 码 → verify 通过 → 受信 Cookie；复登免挑战', async () => {
    await createAdmin('boss_dev', ADMIN_EMAIL)

    const login = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'boss_dev', password: testPassword, scope: 'admin' })
    expect(login.status).toBe(401)
    expect(login.body.error.details?.deviceChallenge).toBe(true)
    expect(login.body.error.details?.maskedEmail).toContain('***')
    // 无会话下发
    expect(cookieOf(login, 'dsl_session')).toBeUndefined()

    const code = pickDevCode(ADMIN_EMAIL)
    expect(code).toMatch(/^\d{6}$/)

    const wrongCode = await request(app)
      .post('/api/v1/auth/admin/device-verify')
      .send({
        username: 'boss_dev',
        password: testPassword,
        code: '000000' === code ? '111111' : '000000',
      })
    expect(wrongCode.status).toBe(401)

    // 验证码尝试计数内重取原码提交
    const verify = await request(app)
      .post('/api/v1/auth/admin/device-verify')
      .send({ username: 'boss_dev', password: testPassword, code })
    expect(verify.status).toBe(200)
    expect(verify.body.data.user.role).toBe('ADMIN')
    const deviceCookie = cookieOf(verify, 'dsl_device')
    const sessionCookie = cookieOf(verify, 'dsl_session')
    expect(deviceCookie).toBeDefined()
    expect(sessionCookie).toBeDefined()

    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', sessionCookie ?? '')
    expect(me.status).toBe(200)

    // 受信设备复登：密码正确即通过，无挑战
    const relogin = await request(app)
      .post('/api/v1/auth/username/login')
      .set('Cookie', deviceCookie ?? '')
      .send({ username: 'boss_dev', password: testPassword, scope: 'admin' })
    expect(relogin.status).toBe(200)
  })

  it('未绑邮箱管理员：诚实降级放行（直接登记当前设备，留审计日志）', async () => {
    await createAdmin(ADMIN_NO_EMAIL)

    const login = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: ADMIN_NO_EMAIL, password: testPassword, scope: 'admin' })
    expect(login.status).toBe(200)
    expect(cookieOf(login, 'dsl_device')).toBeDefined()
  })

  it('device-verify 密码错误 → 401 且计失败；非管理员 → 403', async () => {
    await createAdmin('boss_dev', ADMIN_EMAIL)

    const badPassword = await request(app)
      .post('/api/v1/auth/admin/device-verify')
      .send({ username: 'boss_dev', password: testPasswordNext, code: '123456' })
    expect(badPassword.status).toBe(401)

    // 普通用户无权走后台设备验证
    await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'ghost_reset', password: testPassword })
    const notAdmin = await request(app)
      .post('/api/v1/auth/admin/device-verify')
      .send({ username: 'ghost_reset', password: testPassword, code: '123456' })
    expect(notAdmin.status).toBe(403)
  })
})

describe('忘记密码邮箱重置（C1）', () => {
  it('forgot 恒 200 通用文案；reset 换密码 + 旧密码失效 + 会话吊销', async () => {
    await createAdmin('boss_dev', ADMIN_EMAIL)
    // 预置一个会话验证重置后被吊销
    const preLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'boss_dev', password: testPassword })
    const preSession = cookieOf(preLogin, 'dsl_session')

    const ghost = await request(app)
      .post('/api/v1/auth/password/forgot')
      .send({ username: 'ghost_reset' })
    expect(ghost.status).toBe(200)
    expect(ghost.body.message).toBe('若该账号已绑定邮箱，验证码已发送')

    const forgot = await request(app)
      .post('/api/v1/auth/password/forgot')
      .send({ username: 'boss_dev' })
    expect(forgot.status).toBe(200)

    const code = pickDevCode(ADMIN_EMAIL)
    expect(code).toMatch(/^\d{6}$/)

    const wrong = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({
        username: 'boss_dev',
        code: '000000' === code ? '111111' : '000000',
        newPassword: testPasswordNext,
      })
    expect(wrong.status).toBe(401)

    const reset = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ username: 'boss_dev', code, newPassword: testPasswordNext })
    expect(reset.status).toBe(200)

    const oldLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'boss_dev', password: testPassword })
    expect(oldLogin.status).toBe(401)

    const newLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'boss_dev', password: testPasswordNext })
    expect(newLogin.status).toBe(200)

    // 重置前签发的会话已吊销
    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', preSession ?? '')
    expect(me.status).toBe(401)
  })

  it('后台密码连错 3 次 → captchaRequired（图形码挑战联动）', async () => {
    await createAdmin(ADMIN_NO_EMAIL)
    for (let i = 0; i < 3; i += 1) {
      const fail = await request(app)
        .post('/api/v1/auth/username/login')
        .send({ username: ADMIN_NO_EMAIL, password: testPasswordNext, scope: 'admin' })
      expect(fail.status).toBe(401)
    }
    const third = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: ADMIN_NO_EMAIL, password: testPasswordNext, scope: 'admin' })
    expect(third.body.error.code).toBe('CAPTCHA_REQUIRED')
  })
})
