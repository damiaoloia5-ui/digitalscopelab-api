import { createServer, type Server } from 'node:http'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getMainPrisma } from '../src/modules/main-cms/main.client'
import { isEcosystemProductUrl } from '../src/modules/main-cms/main.service'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Main CMS 写侧契约（Ecosystem v1 / Phase 4，ADR-022）：
 * 双语不变式（URL 白名单/featured 1-3/外键）、发布快照、Webhook HMAC、令牌读取。
 */

const app = createApp()
const main = getMainPrisma()

/** 本地哑 Webhook 接收器：校验签名并记录收到的 payload */
let webhookServer: Server | null = null
let webhookPort = 0
const received: Array<{ signature: string | undefined; payload: unknown }> = []

async function startWebhookReceiver(): Promise<void> {
  webhookServer = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString()
    })
    req.on('end', () => {
      const header = req.headers['x-dsl-signature']
      received.push({
        signature: Array.isArray(header) ? header[0] : header,
        payload: JSON.parse(body),
      })
      res.statusCode = 204
      res.end()
    })
  })
  await new Promise<void>((resolve) => webhookServer?.listen(0, '127.0.0.1', resolve))
  webhookPort = (webhookServer.address() as { port: number }).port
}

async function resetDatabase(): Promise<void> {
  await resetPlatformDatabase()

  await main.mainPublishRecord.deleteMany()
  await main.mainPublishedSnapshot.deleteMany()
  await main.mainUpdate.deleteMany()
  await main.mainTool.deleteMany()
  await main.mainToolGroup.deleteMany()
  await main.mainService.deleteMany()
}

async function loginAdmin(phone: string): Promise<string> {
  const cookie = await loginAndGetCookie(app, phone)
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  return cookie
}

/** 三个满足不变式的最小服务条目（featured 恰为 1） */
function validService(id: string, featured: boolean) {
  return {
    id,
    name: `Service ${id}`,
    tagline: { zhCN: '标语', enUS: 'Tagline' },
    description: { zhCN: '描述', enUS: 'Description' },
    url: `https://${id}.digitalscopelab.com`,
    category: 'product',
    status: 'online',
    featured,
    order: 1,
  }
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
  process.env.MAIN_PUBLISH_WEBHOOK_URL = ''
  process.env.MAIN_PUBLISH_WEBHOOK_SECRET = ''
  resetEnvCacheForTest()
})

afterAll(async () => {
  await new Promise<void>((resolve) => webhookServer?.close(() => resolve()))
})

describe('Main CMS 内容不变式', () => {
  it('非法 URL（假地址）→ 400；双语缺失 → 400', async () => {
    const cookie = await loginAdmin('13822220301')

    const badUrl = await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('evil', true), url: 'https://example.com/not-ours' })
    expect(badUrl.status).toBe(400)

    const badLocale = await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('evil2', true), name: { zhCN: '只有中文', enUS: '' } })
    expect(badLocale.status).toBe(400)
  })

  it('Phase 6.8（D-2）：URL 域后缀 allowlist —— 默认拒 staging/伪造，配置后纳管', async () => {
    const cookie = await loginAdmin('13822220310')

    // 默认（生产语义）：staging 三级域被拒
    const stagingDefault = await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('svc-st', true), url: 'https://svc-st.test.digitalscopelab.com' })
    expect(stagingDefault.status).toBe(400)

    // 配置 staging 后缀 → 同一 URL 通过
    process.env.MAIN_URL_ALLOWED_SUFFIXES = 'digitalscopelab.com,test.digitalscopelab.com'
    resetEnvCacheForTest()
    const stagingAllowed = await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('svc-st', true), url: 'https://svc-st.test.digitalscopelab.com' })
    expect(stagingAllowed.status).toBe(200)
    delete process.env.MAIN_URL_ALLOWED_SUFFIXES
    resetEnvCacheForTest()
  })

  it('发布校验：featured 必须 1-3、更新日志外键存在', async () => {
    const cookie = await loginAdmin('13822220302')

    // 两个条目都不设 featured（0 个，越界）
    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send(validService('alpha', false))
    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send(validService('beta', false))

    const badPublish = await request(app).post('/api/v1/admin/main/publish').set('Cookie', cookie)
    expect(badPublish.status).toBe(400)
    expect(JSON.stringify(badPublish.body)).toContain('featured')

    // 引用不存在的 serviceId → 写入即被拒（外键不变式在入口执行）
    const badUpdate = await request(app)
      .put('/api/v1/admin/main/updates')
      .set('Cookie', cookie)
      .send({
        id: 'bad-ref',
        date: '2026-09-06',
        type: 'release',
        title: { zhCN: 't', enUS: 't' },
        summary: { zhCN: 's', enUS: 's' },
        serviceId: 'not-exist',
      })
    expect(badUpdate.status).toBe(400)

    // 恰好 1 个 featured 后发布成功
    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('beta', true) })
    const good = await request(app).post('/api/v1/admin/main/publish').set('Cookie', cookie)
    expect(good.status).toBe(200)
  })
})

describe('Main CMS 发布链与快照读取', () => {
  it('合法内容 → 发布成功 → 令牌读取快照；无令牌 403', async () => {
    const cookie = await loginAdmin('13822220303')

    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send(validService('diagram', true))
    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('blog', false), category: 'tool', status: 'beta' })

    const publish = await request(app).post('/api/v1/admin/main/publish').set('Cookie', cookie)
    expect(publish.status).toBe(200)
    expect((publish.body.data as { status: string }).status).toBe('PUBLISHED')
    expect((publish.body.data as { webhook: string }).webhook).toBe('skipped')

    // 快照读取：令牌鉴权
    const denied = await request(app).get('/api/v1/cms/main/published')
    expect(denied.status).toBe(403)

    const allowed = await request(app)
      .get('/api/v1/cms/main/published')
      .set('X-CMS-Token', process.env.CMS_READ_TOKEN ?? 'dev-cms-read-token')
    expect(allowed.status).toBe(200)
    const bundle = (allowed.body.data as { bundle: { services: Array<{ id: string }> } }).bundle
    expect(bundle.services.map((service) => service.id).sort()).toEqual(['blog', 'diagram'])

    // 审计 product=main
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const items = logs.body.data.items as Array<{ product: string; action: string }>
    expect(items.some((item) => item.product === 'main' && item.action === 'main.publish')).toBe(
      true,
    )
  })

  it('可见性过滤：HIDDEN 服务的动态不入公开快照；生态级动态与服务全量不受影响', async () => {
    const cookie = await loginAdmin('13822220304')

    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send(validService('diagram', true))
    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send({ ...validService('ghost', false), visibility: 'HIDDEN' })

    const putUpdate = (id: string, serviceId: string | null) =>
      request(app)
        .put('/api/v1/admin/main/updates')
        .set('Cookie', cookie)
        .send({
          id,
          date: '2026-10-04',
          type: 'release',
          title: { zhCN: 't', enUS: 't' },
          summary: { zhCN: 's', enUS: 's' },
          serviceId,
        })
    await putUpdate('u-public', 'diagram')
    await putUpdate('u-hidden', 'ghost')
    await putUpdate('u-ecosystem', null)

    const publish = await request(app).post('/api/v1/admin/main/publish').set('Cookie', cookie)
    expect(publish.status).toBe(200)

    const allowed = await request(app)
      .get('/api/v1/cms/main/published')
      .set('X-CMS-Token', process.env.CMS_READ_TOKEN ?? 'dev-cms-read-token')
    expect(allowed.status).toBe(200)
    const bundle = allowed.body.data as {
      bundle: {
        services: Array<{ id: string }>
        updates: Array<{ id: string }>
      }
    }
    // HIDDEN 服务本身仍入 bundle（消费端按 visibility 自行过滤），
    // 但其动态被快照排除；serviceId=null 的生态级动态保留
    expect(bundle.bundle.services.map((service) => service.id).sort()).toEqual([
      'diagram',
      'ghost',
    ])
    expect(bundle.bundle.updates.map((update) => update.id).sort()).toEqual([
      'u-ecosystem',
      'u-public',
    ])
  })

  it('Webhook：HMAC 签名送达哑接收器；失败响应 → 记录 FAILED', async () => {
    await startWebhookReceiver()
    process.env.MAIN_PUBLISH_WEBHOOK_URL = `http://127.0.0.1:${webhookPort}/rebuild`
    process.env.MAIN_PUBLISH_WEBHOOK_SECRET = 'test-webhook-secret'
    resetEnvCacheForTest()

    const cookie = await loginAdmin('13822220304')
    await request(app)
      .put('/api/v1/admin/main/services')
      .set('Cookie', cookie)
      .send(validService('hooked', true))

    const publish = await request(app).post('/api/v1/admin/main/publish').set('Cookie', cookie)
    expect(publish.status).toBe(200)
    expect((publish.body.data as { webhook: string }).webhook).toContain('webhook 204')

    expect(received.length).toBe(1)
    expect(received[0]?.signature).toMatch(/^sha256=[0-9a-f]{64}$/)

    // 指向必然 500 的接收器 → 发布失败并记录 FAILED
    received.length = 0
    const failing = createServer((_req, res) => {
      res.statusCode = 500
      res.end('boom')
    })
    await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', resolve))
    const failingPort = (failing.address() as { port: number }).port
    process.env.MAIN_PUBLISH_WEBHOOK_URL = `http://127.0.0.1:${failingPort}/rebuild`
    resetEnvCacheForTest()

    const failed = await request(app).post('/api/v1/admin/main/publish').set('Cookie', cookie)
    expect(failed.status).toBe(409)
    const records = await request(app)
      .get('/api/v1/admin/main/publish-records')
      .set('Cookie', cookie)
    const list = (records.body.data as { items: Array<{ status: string }> }).items
    expect(list.some((record) => record.status === 'FAILED')).toBe(true)

    await new Promise<void>((resolve) => failing.close(() => resolve()))
  })
})

describe('Main CMS 读路径容错（QA-B1）', () => {
  it('畸形 LocalizedText 行（直插 DB）不炸列表：updates/services/tools 降级占位 + 200', async () => {
    const cookie = await loginAdmin('13822220304')

    // 模拟绕过写校验的坏行（运维直插/历史迁移残留）：title/summary 为纯字符串
    await main.mainUpdate.create({
      data: {
        id: 'qa-bad-update',
        date: '2026-09-29',
        type: 'announcement',
        title: 'plain-string-not-json',
        summary: 'also-plain',
      },
    })
    await main.mainToolGroup.create({
      data: { id: 'qa-bad-group', label: 'plain-label', description: 'plain-desc', order: 99 },
    })
    await main.mainTool.create({
      data: {
        id: 'qa-bad-tool',
        name: 'QA Bad Tool',
        groupId: 'qa-bad-group',
        status: 'ACTIVE',
        visibility: 'PUBLIC',
        tagline: 'plain-tagline',
        order: 99,
      },
    })

    const updates = await request(app).get('/api/v1/admin/main/updates').set('Cookie', cookie)
    expect(updates.status).toBe(200)
    const badUpdate = (
      updates.body.data.items as Array<{ id: string; title: { zhCN: string } }>
    ).find((row) => row.id === 'qa-bad-update')
    expect(badUpdate).toBeDefined()
    expect(badUpdate?.title.zhCN).toContain('数据格式异常')

    const tools = await request(app).get('/api/v1/admin/main/tools').set('Cookie', cookie)
    expect(tools.status).toBe(200)
    const badTool = (
      tools.body.data.tools as Array<{ id: string; tagline: { zhCN: string } }>
    ).find((row) => row.id === 'qa-bad-tool')
    expect(badTool?.tagline.zhCN).toContain('数据格式异常')

    const services = await request(app).get('/api/v1/admin/main/services').set('Cookie', cookie)
    expect(services.status).toBe(200)
  })

  it('写路径仍严格：非法 LocalizedText 输入 → 400（不因读容错放松）', async () => {
    const cookie = await loginAdmin('13822220305')
    const res = await request(app)
      .put('/api/v1/admin/main/updates')
      .set('Cookie', cookie)
      .send({
        id: 'should-fail',
        date: '2026-09-29',
        type: 'announcement',
        title: { zhCN: '', enUS: 'only en' },
        summary: { zhCN: '中文', enUS: 'english' },
      })
    expect(res.status).toBe(400)
  })
})

describe('isEcosystemProductUrl（D-2 域后缀校验器）', () => {
  const PROD = ['digitalscopelab.com']
  const STAGING = ['digitalscopelab.com', 'test.digitalscopelab.com']

  it('生产默认：生态子域 ✓；伪造/外域/深路径/http ✗', () => {
    expect(isEcosystemProductUrl('https://blog.digitalscopelab.com', PROD)).toBe(true)
    expect(isEcosystemProductUrl('https://blog.digitalscopelab.com/', PROD)).toBe(true)
    expect(isEcosystemProductUrl('https://blog.digitalscopelab.com/posts', PROD)).toBe(false)
    expect(isEcosystemProductUrl('http://blog.digitalscopelab.com', PROD)).toBe(false)
    expect(isEcosystemProductUrl('https://example.com', PROD)).toBe(false)
    expect(isEcosystemProductUrl('not-a-url', PROD)).toBe(false)
  })

  it('边界攻击：后缀伪装域被拒（非 wildcard 信任）', () => {
    expect(isEcosystemProductUrl('https://blog.digitalscopelab.com.attacker.io', PROD)).toBe(false)
    expect(isEcosystemProductUrl('https://digitalscopelab.com.evil.net', STAGING)).toBe(false)
    expect(isEcosystemProductUrl('https://evil.test.digitalscopelab.com.fake', STAGING)).toBe(false)
  })

  it('staging 后缀：三级产品域 ✓（未配置时仍拒）', () => {
    expect(isEcosystemProductUrl('https://blog.test.digitalscopelab.com', PROD)).toBe(false)
    expect(isEcosystemProductUrl('https://blog.test.digitalscopelab.com', STAGING)).toBe(true)
    expect(isEcosystemProductUrl('https://test.digitalscopelab.com', STAGING)).toBe(true)
  })
})
