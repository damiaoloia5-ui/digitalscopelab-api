import { createServer, type Server } from 'node:http'
import { createHmac } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { loginAndGetCookie } from './helpers'

/**
 * Phase 8F 契约：Blog 发布重建 Webhook（HMAC + 时间戳防重放）
 * 与真实管线预览代理（api-server → Blog 受保护端点）。
 */

const app = createApp()
const blog = getBlogPrisma()

async function resetDatabase(): Promise<void> {
  await prisma.adminActionLog.deleteMany()
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.authIdentity.deleteMany()
  await prisma.user.deleteMany()
  await blog.revision.deleteMany()
  await blog.oldSlug.deleteMany()
  await blog.postTag.deleteMany()
  await blog.seriesItem.deleteMany()
  await blog.post.deleteMany()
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

/** 哑重建接收器：校验签名格式并记录 */
let rebuildServer: Server | null = null
let rebuildPort = 0
const rebuildReceived: Array<{ timestamp: string; signature: string; body: unknown }> = []

/** 哑预览端点：校验令牌头并返回管线输出（模拟 Blog renderMarkdown） */
let previewServer: Server | null = null
let previewPort = 0
const previewTokens: Array<string | undefined> = []

afterAll(async () => {
  await new Promise<void>((resolve) => rebuildServer?.close(() => resolve()))
  await new Promise<void>((resolve) => previewServer?.close(() => resolve()))
})

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
  process.env.BLOG_PUBLISH_WEBHOOK_URL = ''
  process.env.BLOG_PUBLISH_WEBHOOK_SECRET = ''
  process.env.BLOG_PREVIEW_API = ''
  process.env.BLOG_PREVIEW_TOKEN = ''
  resetEnvCacheForTest()
})

async function createDraft(cookie: string, slug: string) {
  const created = await request(app)
    .post('/api/v1/admin/blog/posts')
    .set('Cookie', cookie)
    .send({
      title: `Webhook 测试 ${slug}`,
      slug,
      kind: 'ARTICLE',
      content: '# 标题\n\n**加粗** 与 `code`。',
      categoryName: 'Server',
    })
  expect(created.status).toBe(200)
  return created.body.data as { id: string }
}

describe('发布重建 Webhook（HMAC + 时间戳防重放）', () => {
  it('发布后向重建端点发送带有效签名的请求；审计记录 webhook 状态', async () => {
    rebuildServer = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString()
      })
      req.on('end', () => {
        rebuildReceived.push({
          timestamp: req.headers['x-dsl-timestamp'] as string,
          signature: req.headers['x-dsl-signature'] as string,
          body: JSON.parse(body),
        })
        res.statusCode = 204
        res.end()
      })
    })
    await new Promise<void>((resolve) => rebuildServer?.listen(0, '127.0.0.1', resolve))
    rebuildPort = (rebuildServer.address() as { port: number }).port

    const secret = 'test-rebuild-secret'
    process.env.BLOG_PUBLISH_WEBHOOK_URL = `http://127.0.0.1:${rebuildPort}/api/rebuild`
    process.env.BLOG_PUBLISH_WEBHOOK_SECRET = secret
    resetEnvCacheForTest()

    const cookie = await loginAdmin('13822220401')
    const draft = await createDraft(cookie, 'webhook-publish-test')

    const publish = await request(app)
      .post(`/api/v1/admin/blog/posts/${draft.id}/publish`)
      .set('Cookie', cookie)
    expect(publish.status).toBe(200)

    // v1.1 / Audit #4：publish 响应携带 webhook 状态（重建已触发）
    expect((publish.body.data as { webhook: string }).webhook).toBe('webhook 204')

    // 接收器收到：时间戳新鲜 + 签名 = HMAC(secret, `${ts}:${body}`)
    expect(rebuildReceived.length).toBe(1)
    const received = rebuildReceived[0]
    const timestamp = Number(received?.timestamp)
    expect(Math.abs(Date.now() / 1000 - timestamp)).toBeLessThan(60)
    const rawBody = JSON.stringify(received?.body)
    const expected = createHmac('sha256', secret)
      .update(`${received?.timestamp}:${rawBody}`)
      .digest('hex')
    expect(received?.signature).toBe(`sha256=${expected}`)

    // 审计 detail 记录 webhook 状态
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const publishLog = (logs.body.data.items as Array<{ action: string; detail: string }>).find(
      (item) => item.action === 'blog.post.publish',
    )
    expect(publishLog?.detail).toContain('webhook 204')
  })

  it('Webhook 未配置时发布成功且状态为 skipped', async () => {
    const cookie = await loginAdmin('13822220402')
    const draft = await createDraft(cookie, 'webhook-skipped-test')
    const publish = await request(app)
      .post(`/api/v1/admin/blog/posts/${draft.id}/publish`)
      .set('Cookie', cookie)
    expect(publish.status).toBe(200)
    // webhook 字段：未配置 → skipped（内容已发布，重建未触发）
    expect((publish.body.data as { webhook: string }).webhook).toBe('skipped')

    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const publishLog = (logs.body.data.items as Array<{ action: string; detail: string }>).find(
      (item) => item.action === 'blog.post.publish',
    )
    expect(publishLog?.detail).toContain('skipped')
  })
})

describe('真实管线预览代理', () => {
  it('携带 X-Preview-Token 调用 Blog 端点并透传渲染结果；未配置时 503', async () => {
    // 未配置 → 503（明确服务未配置，不静默）
    const cookie = await loginAdmin('13822220403')
    const draft = await createDraft(cookie, 'preview-proxy-test')
    const unconfigured = await request(app)
      .get(`/api/v1/admin/blog/posts/${draft.id}/preview`)
      .set('Cookie', cookie)
    expect(unconfigured.status).toBe(503)

    // 哑预览端点
    previewServer = createServer((req, res) => {
      const token = req.headers['x-preview-token']
      previewTokens.push(Array.isArray(token) ? token[0] : token)
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          html: '<h2 id="标题">标题</h2><p><strong>加粗</strong> 与 <code>code</code>（Shiki 双主题渲染）</p>',
          toc: [{ id: '标题', title: '标题', level: 2 }],
          readingMinutes: 1,
          hasMath: false,
          hasMermaid: false,
        }),
      )
    })
    await new Promise<void>((resolve) => previewServer?.listen(0, '127.0.0.1', resolve))
    previewPort = (previewServer.address() as { port: number }).port

    process.env.BLOG_PREVIEW_API = `http://127.0.0.1:${previewPort}/api/preview`
    process.env.BLOG_PREVIEW_TOKEN = 'test-preview-token'
    resetEnvCacheForTest()

    const preview = await request(app)
      .get(`/api/v1/admin/blog/posts/${draft.id}/preview`)
      .set('Cookie', cookie)
    expect(preview.status).toBe(200)
    expect((preview.body.data as { html: string }).html).toContain('Shiki')
    expect(previewTokens[0]).toBe('test-preview-token')
  })
})
