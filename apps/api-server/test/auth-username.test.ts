import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'

/**
 * AUTH-V2 〇-0（本轮最小范围）：用户名+密码注册/登录。
 * 前台后台本轮唯一的注册登录方式；验证码/微信通道保留但不在本轮 UI 暴露。
 */

const app = createApp()

async function resetUsers(): Promise<void> {
  const usernames = [
    'alice_dev',
    'bob_test',
    'admin',
    'root',
    'root2',
    '1badname',
    'ok',
    'boss_admin',
  ]
  const identities = await prisma.authIdentity.findMany({
    where: { provider: 'USERNAME', identifier: { in: usernames } },
    select: { userId: true },
  })
  const userIds = [...new Set(identities.map((item) => item.userId))]
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.trustedDevice.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.authIdentity.deleteMany({
    where: { provider: 'USERNAME', identifier: { in: usernames } },
  })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetUsers()
  // PersistentLoginGuard 落库（LoginAttempt）：清掉历史失败计数，避免跨测试连错锁定
  await prisma.loginAttempt.deleteMany()
  process.env.BLOG_PREVIEW_API = ''
  process.env.BLOG_PREVIEW_TOKEN = ''
  resetEnvCacheForTest()
})

describe('用户名注册 /auth/username/register', () => {
  it('注册成功：建用户+USERNAME 身份（argon2id）+自动登录', async () => {
    const res = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: 'Passw0rd123', displayName: '爱丽丝' })

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.data.user.displayName).toBe('爱丽丝')
    expect(res.body.data.user.role).toBe('USER')
    const setCookie = res.headers['set-cookie']?.[0] ?? ''
    expect(setCookie.length).toBeGreaterThan(0)

    const me = await request(app).get('/api/v1/auth/me').set('Cookie', setCookie)
    expect(me.status).toBe(200)
    expect(me.body.data.user.displayName).toBe('爱丽丝')
    const providers = (me.body.data.identities as Array<{ provider: string }>).map(
      (item) => item.provider,
    )
    expect(providers).toContain('USERNAME')
  })

  it('昵称缺省=用户名；密码不含数字 → 400', async () => {
    const ok = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'bob_test', password: 'Password123' })
    expect(ok.status).toBe(200)
    expect(ok.body.data.user.displayName).toBe('bob_test')

    const weak = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'ok_user', password: 'onlyletters' })
    expect(weak.status).toBe(400)
  })

  it('用户名校验：数字开头/过短 → 400；保留字 → 409；重复注册 → 409', async () => {
    const badStart = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: '1badname', password: 'Passw0rd123' })
    expect(badStart.status).toBe(400)

    const reserved = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'admin', password: 'Passw0rd123' })
    expect(reserved.status).toBe(409)

    await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: 'Passw0rd123' })
    const dup = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: 'Other12345' })
    expect(dup.status).toBe(409)
  })
})

describe('用户名登录 /auth/username/login', () => {
  it('正确凭据登录成功；错误密码/不存在用户名 → 401 同文案（不泄露存在性）', async () => {
    await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: 'Passw0rd123' })

    const ok = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_dev', password: 'Passw0rd123' })
    expect(ok.status).toBe(200)
    expect(ok.body.data.user.displayName).toBe('alice_dev')

    // LoginGuard 按用户名维度计数：错误密码与幽灵用户名分开测，避免连错触发锁定
    const wrong = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_dev', password: 'WrongPass1' })
    expect(wrong.status).toBe(401)
    expect(wrong.body.error.message).toBe('用户名或密码不正确')

    const ghost = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'ghost_user', password: 'Whatever1' })
    expect(ghost.status).toBe(401)
    expect(ghost.body.error.message).toBe('用户名或密码不正确')
  })

  it('登录轮换会话（旧会话 Cookie 在登录成功后失效）', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: 'Passw0rd123' })
    const oldCookie = reg.headers['set-cookie']?.[0] ?? ''

    const relogin = await request(app)
      .post('/api/v1/auth/username/login')
      .set('Cookie', oldCookie)
      .send({ username: 'alice_dev', password: 'Passw0rd123' })
    expect(relogin.status).toBe(200)

    const meOld = await request(app).get('/api/v1/auth/me').set('Cookie', oldCookie)
    expect(meOld.status).toBe(401)
  })

  it('权限边界：scope=admin 时 USER 被拒（403 不发会话），ADMIN 放行；无 scope 前台照常', async () => {
    // 普通用户注册（USER 角色）
    await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: 'Passw0rd123' })

    // 后台登录被拒：403 + 明确文案 + 不下发会话 Cookie
    const denied = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_dev', password: 'Passw0rd123', scope: 'admin' })
    expect(denied.status).toBe(403)
    expect(denied.body.error.message).toBe('该账号不是管理员，无权登录后台')
    expect(denied.headers['set-cookie']).toBeUndefined()

    // 拒绝不计入登录失败（紧接着的正确密码前台登录不被限流）
    const frontLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_dev', password: 'Passw0rd123' })
    expect(frontLogin.status).toBe(200)

    // 管理员：用例内自建（resetUsers 会清掉种子账号）——注册后提权 ADMIN
    const adminReg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'boss_admin', password: 'Passw0rd123' })
    expect(adminReg.status).toBe(200)
    await prisma.user.update({
      where: { id: adminReg.body.data.user.id },
      data: { role: 'ADMIN' },
    })
    const adminLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'boss_admin', password: 'Passw0rd123', scope: 'admin' })
    expect(adminLogin.status).toBe(200)
    expect(adminLogin.body.data.user.role).toBe('ADMIN')
  })
})

describe('AUTH-V2 A3：USERNAME 用户设置/修改密码（PUT /auth/password）', () => {
  const testPassword = process.env.DSL_TEST_PASSWORD ?? 'Passw0rd123'
  const testPasswordNext = process.env.DSL_TEST_PASSWORD_NEXT ?? 'Fresh12345'
  const testPasswordWrong = process.env.DSL_TEST_PASSWORD_WRONG ?? 'NotTheOld1'

  it('当前密码验证通过后替换；旧密码失效、新密码可登录', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'alice_dev', password: testPassword })
    const cookie = reg.headers['set-cookie']?.[0] ?? ''

    const change = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ currentPassword: testPassword, newPassword: testPasswordNext })
    expect(change.status).toBe(200)

    const oldLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_dev', password: testPassword })
    expect(oldLogin.status).toBe(401)

    const newLogin = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'alice_dev', password: testPasswordNext })
    expect(newLogin.status).toBe(200)
  })

  it('当前密码错误 → 401 且密码未变；未登录 → 401', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'bob_test', password: testPassword })
    const cookie = reg.headers['set-cookie']?.[0] ?? ''

    const wrong = await request(app)
      .put('/api/v1/auth/password')
      .set('Cookie', cookie)
      .send({ currentPassword: testPasswordWrong, newPassword: testPasswordNext })
    expect(wrong.status).toBe(401)

    const stillOld = await request(app)
      .post('/api/v1/auth/username/login')
      .send({ username: 'bob_test', password: testPassword })
    expect(stillOld.status).toBe(200)

    const anon = await request(app)
      .put('/api/v1/auth/password')
      .send({ currentPassword: testPassword, newPassword: testPasswordNext })
    expect(anon.status).toBe(401)
  })
})
