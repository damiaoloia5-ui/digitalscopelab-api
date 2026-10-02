import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { APP_VERSION } from '@digitalscopelab/config'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/** 管理后台：角色矩阵、用户封禁、审计、脱敏 */

const app = createApp()

async function resetDatabase(): Promise<void> {
  await resetPlatformDatabase()
}

async function loginAdmin(phone: string): Promise<string> {
  const cookie = await loginAndGetCookie(app, phone)
  await prisma.authIdentity.updateMany({
    where: { provider: 'PHONE', identifier: phone },
    data: {},
  })
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  return cookie
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('角色矩阵：普通用户访问 admin API 一律 403，匿名 401', () => {
  const endpoints: Array<[string, string, string]> = [
    ['GET', '/api/v1/admin/overview', ''],
    ['GET', '/api/v1/admin/users', ''],
    ['GET', '/api/v1/admin/projects', ''],
    ['GET', '/api/v1/admin/logs', ''],
    ['GET', '/api/v1/admin/system', ''],
    ['GET', '/api/v1/admin/config', ''],
  ]

  it('匿名 → 401', async () => {
    for (const [method, path] of endpoints) {
      const response = await request(app)[method.toLowerCase() as 'get'](path)
      expect(response.status).toBe(401)
    }
  })

  it('普通用户 → 403', async () => {
    const cookie = await loginAndGetCookie(app, '13822220001')
    for (const [method, path] of endpoints) {
      const response = await request(app)[method.toLowerCase() as 'get'](path).set('Cookie', cookie)
      expect(response.status).toBe(403)
      expect(response.body.error.code).toBe('AUTHORIZATION_ERROR')
    }
  })

  it('管理员 → 200', async () => {
    const cookie = await loginAdmin('13822220002')
    for (const [method, path] of endpoints) {
      const response = await request(app)[method.toLowerCase() as 'get'](path).set('Cookie', cookie)
      expect(response.status).toBe(200)
    }
  })
})

describe('总览与用户管理', () => {
  it('overview 统计数字正确', async () => {
    await loginAndGetCookie(app, '13822220003') // 用户 1
    await loginAdmin('13822220004') // 用户 2（管理员）
    await loginAndGetCookie(app, '13822220005') // 用户 3

    const cookie = await loginAndGetCookie(app, '13822220004')
    const overview = await request(app).get('/api/v1/admin/overview').set('Cookie', cookie)
    expect(overview.body.data.users.total).toBe(3)
    expect(overview.body.data.users.createdToday).toBe(3)
    expect(overview.body.data.sessions.active).toBeGreaterThanOrEqual(1)
  })

  it('用户列表展示完整业务标识（§9 可见性契约），搜索可用', async () => {
    await loginAndGetCookie(app, '13833330001')
    const cookie = await loginAdmin('13833330002')

    const list = await request(app).get('/api/v1/admin/users').set('Cookie', cookie)
    expect(list.body.data.total).toBe(2)
    const identifiers = JSON.stringify(list.body.data)
    // Round-2 §9：已认证管理员可见完整手机号（不再 138****0001 式脱敏）
    expect(identifiers).toContain('13833330001')

    const searched = await request(app)
      .get('/api/v1/admin/users?search=13833330001')
      .set('Cookie', cookie)
    expect(searched.body.data.total).toBe(1)
  })

  it('封禁用户：吊销会话、记录审计、禁止自封', async () => {
    const adminCookie = await loginAdmin('13833330003')
    const targetCookie = await loginAndGetCookie(app, '13833330004')
    const targetId = (await request(app).get('/api/v1/auth/me').set('Cookie', targetCookie)).body
      .data.user.id

    // 自封禁止
    const adminId = (await request(app).get('/api/v1/auth/me').set('Cookie', adminCookie)).body.data
      .user.id
    const self = await request(app)
      .patch(`/api/v1/admin/users/${adminId}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'BANNED' })
    expect(self.status).toBe(400)

    // 封禁他人
    const ban = await request(app)
      .patch(`/api/v1/admin/users/${targetId}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'BANNED' })
    expect(ban.status).toBe(200)
    expect(ban.body.data.status).toBe('BANNED')

    // 目标用户会话被吊销 + 新登录被拒
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', targetCookie)).status).toBe(401)
    await request(app).post('/api/v1/auth/sms/send').send({ phone: '13833330004' })
    const login = await request(app)
      .post('/api/v1/auth/sms/login')
      .send({ phone: '13833330004', code: await getCode('13833330004') })
    expect(login.status).toBe(401)
    expect(login.body.error.message).toContain('禁用')

    // 审计记录
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', adminCookie)
    expect(logs.body.data.items[0].action).toBe('user.ban')
  })
})

describe('管理员自我保护', () => {
  it('管理员封禁自己被拒绝（400，自封禁检查优先）', async () => {
    const adminCookie = await loginAdmin('13833331001')
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', adminCookie)
    const response = await request(app)
      .patch(`/api/v1/admin/users/${me.body.data.user.id}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'BANNED' })
    expect(response.status).toBe(400)
    expect(response.body.error.message).toContain('不能封禁自己')
  })

  it('存在另一位管理员时可以封禁对方（最后活跃管理员保护不误伤）', async () => {
    const first = await loginAdmin('13833331002')
    const second = await loginAdmin('13833331003')
    const meFirst = await request(app).get('/api/v1/auth/me').set('Cookie', first)
    const response = await request(app)
      .patch(`/api/v1/admin/users/${meFirst.body.data.user.id}/status`)
      .set('Cookie', second)
      .send({ status: 'BANNED' })
    expect(response.status).toBe(200)
  })
})

describe('响应安全头', () => {
  it('admin 接口返回 Cache-Control: no-store', async () => {
    const cookie = await loginAdmin('13833331200')
    const response = await request(app).get('/api/v1/admin/overview').set('Cookie', cookie)
    expect(response.headers['cache-control']).toBe('no-store')
  })
})

describe('站点配置与系统状态', () => {
  it('非白名单配置键被拒绝（400）', async () => {
    const cookie = await loginAdmin('13833331100')
    const response = await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ evilKey: 'value' })
    expect(response.status).toBe(400)
    expect(response.body.error.message).toContain('不支持的配置键')
  })

  it('maintenanceMode 只接受 true/false', async () => {
    const cookie = await loginAdmin('13833331101')
    const response = await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ maintenanceMode: 'yes' })
    expect(response.status).toBe(400)
  })

  it('维护模式变更即时生效（缓存主动失效）', async () => {
    const cookie = await loginAdmin('13833331102')
    const put = await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ maintenanceMode: 'true' })
    expect(put.status).toBe(200)

    // 立即请求业务端点 → 503（不等 30s）
    const blocked = await request(app).get('/api/v1')
    expect(blocked.status).toBe(503)

    await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ maintenanceMode: 'false' })
    expect((await request(app).get('/api/v1')).status).toBe(200)
  })

  it('配置写入读取 + 审计；系统状态含内存与 DB', async () => {
    const cookie = await loginAdmin('13833330005')

    const put = await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ maintenanceMode: 'false', siteNotice: '' })
    expect(put.status).toBe(200)
    expect(put.body.data.maintenanceMode).toBe('false')

    const get = await request(app).get('/api/v1/admin/config').set('Cookie', cookie)
    expect(get.body.data.siteNotice).toBe('')

    const invalidKey = await request(app)
      .put('/api/v1/admin/config')
      .set('Cookie', cookie)
      .send({ 'Bad Key!': 'x' })
    expect(invalidKey.status).toBe(400)

    const system = await request(app).get('/api/v1/admin/system').set('Cookie', cookie)
    expect(system.body.data.database.status).toBe('up')
    expect(system.body.data.memory.rssMb).toBeGreaterThan(0)
    expect(system.body.data.version).toBe(APP_VERSION)
  })
})

async function getCode(phone: string): Promise<string> {
  const { mockSms } = await import('../src/modules/auth/providers/registry')
  for (let index = mockSms.outbox.length - 1; index >= 0; index -= 1) {
    const message = mockSms.outbox[index]
    if (message !== undefined && message.target === phone) return message.code
  }
  throw new Error('no code')
}

describe('用户数据处理：重置密码 / 删除用户', () => {
  /** 临时测试账号的口令 fixture（用例内即建即弃，非真实凭据） */
  const RESET_PASSWORD_OLD = 'Passw0rd123'
  const RESET_PASSWORD_NEW = 'NewPassw0rd456'

  it('重置密码：更新 USERNAME 凭据 + 吊销全部会话 + 审计；无 USERNAME 身份 → 400', async () => {
    const adminCookie = await loginAdmin('13833330003')

    // 建一个账号密码用户（带活跃会话）
    const reg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'reset_me_1', password: RESET_PASSWORD_OLD })
    const userCookie = reg.headers['set-cookie']?.[0] ?? ''
    const userId = reg.body.data.user.id

    // 重置
    const reset = await request(app)
      .patch(`/api/v1/admin/users/${userId}/password`)
      .set('Cookie', adminCookie)
      .send({ newPassword: RESET_PASSWORD_NEW })
    expect(reset.status).toBe(200)
    expect(reset.body.data.ok).toBe(true)

    // 旧会话被吊销
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', userCookie)).status).toBe(401)
    // 旧密码失效、新密码可登（前台）
    expect(
      (
        await request(app)
          .post('/api/v1/auth/username/login')
          .send({ username: 'reset_me_1', password: RESET_PASSWORD_OLD })
      ).status,
    ).toBe(401)
    expect(
      (
        await request(app)
          .post('/api/v1/auth/username/login')
          .send({ username: 'reset_me_1', password: RESET_PASSWORD_NEW })
      ).status,
    ).toBe(200)

    // 审计
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', adminCookie)
    expect(logs.body.data.items[0].action).toBe('user.password.reset')

    // 无 USERNAME 身份（纯手机号用户）→ 400
    const phoneCookie = await loginAndGetCookie(app, '13833330004')
    const phoneId = (await request(app).get('/api/v1/auth/me').set('Cookie', phoneCookie)).body
      .data.user.id
    const noIdentity = await request(app)
      .patch(`/api/v1/admin/users/${phoneId}/password`)
      .set('Cookie', adminCookie)
      .send({ newPassword: RESET_PASSWORD_NEW })
    expect(noIdentity.status).toBe(400)

    // 参数校验：短密码 → 400
    const short = await request(app)
      .patch(`/api/v1/admin/users/${userId}/password`)
      .set('Cookie', adminCookie)
      .send({ newPassword: 'short' })
    expect(short.status).toBe(400)
  })

  it('删除用户：级联清理会话/身份/项目/图表 + 审计；不可删自己与 ADMIN', async () => {
    const adminCookie = await loginAdmin('13833330003')
    const adminId = (await request(app).get('/api/v1/auth/me').set('Cookie', adminCookie)).body.data
      .user.id

    // 建目标用户 + 项目 + 图表（云端数据）
    const reg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'delete_me_1', password: RESET_PASSWORD_OLD })
    const userId = reg.body.data.user.id
    const project = await prisma.project.create({
      data: { userId, name: '待删项目', deletedAt: null },
    })
    await prisma.diagram.create({
      data: { projectId: project.id, title: '待删图表', document: '{"version":1}' },
    })

    // 护栏：删自己 / 删 ADMIN
    const self = await request(app)
      .delete(`/api/v1/admin/users/${adminId}`)
      .set('Cookie', adminCookie)
    expect(self.status).toBe(400)
    const anotherAdminCookie = await loginAdmin('13833331001')
    const anotherAdminId = (
      await request(app).get('/api/v1/auth/me').set('Cookie', anotherAdminCookie)
    ).body.data.user.id
    const delAdmin = await request(app)
      .delete(`/api/v1/admin/users/${anotherAdminId}`)
      .set('Cookie', adminCookie)
    expect(delAdmin.status).toBe(400)

    // 删除普通用户
    const del = await request(app)
      .delete(`/api/v1/admin/users/${userId}`)
      .set('Cookie', adminCookie)
    expect(del.status).toBe(200)

    // 级联验证
    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull()
    expect(await prisma.authIdentity.count({ where: { userId } })).toBe(0)
    expect(await prisma.session.count({ where: { userId } })).toBe(0)
    expect(await prisma.project.count({ where: { userId } })).toBe(0)
    expect(await prisma.diagram.count({ where: { projectId: project.id } })).toBe(0)

    // 审计保留
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', adminCookie)
    expect(logs.body.data.items[0].action).toBe('user.delete')

    // 不存在的用户 → 404
    const ghost = await request(app)
      .delete(`/api/v1/admin/users/${userId}`)
      .set('Cookie', adminCookie)
    expect(ghost.status).toBe(404)
  })
})
