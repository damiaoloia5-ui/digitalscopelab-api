import request from 'supertest'
import express, { type RequestHandler } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../src/app'
import { createIntelligenceAdminRouter } from '../src/modules/intelligence/intelligence.routes'
import { isJobKind } from '../src/modules/intelligence/intelligence.proxy'
import { prisma } from '../src/lib/prisma'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Phase 6.8 P1-1：Admin Intelligence 运营面（认证代理）契约。
 *
 * 分两层：
 * 1) 主应用鉴权层（真实 requireAdmin）：匿名 401——不涉及上游转发
 *    （避免与本机测试基建的偶发交互）。
 * 2) 代理行为层（独立 express 挂载 + 直通鉴权 + fetch stub）：503 / token
 *    透传 / kind 白名单 / date 校验 / 状态映射 / 脱敏 —— 确定性无网络。
 */
const TOKEN = 'test-intelligence-service-token'
const UPSTREAM_BASE = 'http://127.0.0.1:3200'

const realApp = createApp()

/** QA-B2：登入并把该手机号提为 ADMIN（会话真正穿透双层 requireAdmin） */
async function loginAdminAndGetCookie(phone = '13822220401'): Promise<string> {
  const cookie = await loginAndGetCookie(realApp, phone)
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  return cookie
}

let upstreamCalls: Array<{ url: string; method: string; token: string | undefined }> = []
let upstreamStatus = 200
let upstreamBody: unknown = { ok: true }

function stubUpstreamFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      upstreamCalls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        token: (init?.headers as Record<string, string> | undefined)?.['X-Service-Token'],
      })
      return new Response(JSON.stringify(upstreamBody), {
        status: upstreamStatus,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

/** 直通鉴权 + 独立挂载：只测代理逻辑 */
const passthrough: RequestHandler = (_req, _res, next) => {
  next()
}
function bridgeApp(): express.Express {
  const server = express()
  server.use('/admin/intelligence', createIntelligenceAdminRouter(passthrough))
  return server
}

beforeEach(() => {
  upstreamCalls = []
  upstreamStatus = 200
  upstreamBody = { ok: true }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('鉴权层（真实 requireAdmin，主应用）', () => {
  it('匿名 → 401', async () => {
    await resetPlatformDatabase()
    const anonymous = await request(realApp).get('/api/v1/admin/intelligence/overview')
    expect(anonymous.status).toBe(401)
  })

  it('QA-B2 回归：ADMIN 会话不得悬挂——默认 authMiddleware 必须是 requireAdmin() 调用产物', async () => {
    await resetPlatformDatabase()
    // 关键路径：匿名时 401 来自 adminRouter（外层 requireAdmin），带 ADMIN 会话才会
    // 进入本路由自身的 authMiddleware。历史上这里误把工厂当中间件（缺 ()），
    // 请求永久悬挂且无任何日志。任何非 2xx 都可接受，唯独不能挂起。
    vi.stubEnv('INTELLIGENCE_BASE_URL', 'http://127.0.0.1:3299')
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', 'qa-token')
    stubUpstreamFetch()
    const cookie = await loginAdminAndGetCookie()
    const res = await request(realApp)
      .get('/api/v1/admin/intelligence/overview')
      .set('Cookie', cookie)
      .timeout(3000)
    expect([200, 401, 403, 502]).toContain(res.status)
    vi.unstubAllEnvs()
  })
})

describe('代理行为层（直通鉴权 + fetch stub）', () => {
  it('未配置 BASE_URL/TOKEN → 503（模块停用语义）', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', '')
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', '')
    const res = await request(bridgeApp()).get('/admin/intelligence/overview')
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('INTELLIGENCE_NOT_CONFIGURED')
  })

  it('已配置 → 转发并携带 X-Service-Token；响应无 token 痕迹（QA-B3：标准信封包裹）', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', UPSTREAM_BASE)
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    stubUpstreamFetch()
    const res = await request(bridgeApp()).get('/admin/intelligence/overview')
    expect(res.status).toBe(200)
    // QA-B3：上游裸体 {ok:true} 必须包进 {success,data} 信封（admin api-client 解 .data）
    expect(res.body.success).toBe(true)
    expect(res.body.data.ok).toBe(true)
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0]?.url).toBe(`${UPSTREAM_BASE}/api/v1/admin/intelligence/overview`)
    expect(upstreamCalls[0]?.token).toBe(TOKEN)
    expect(JSON.stringify(res.body)).not.toContain(TOKEN)
  })

  it('jobs kind 白名单：BRIEF ✓ 转发；EXEC ❌ 400（不触上游）', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', UPSTREAM_BASE)
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    stubUpstreamFetch()
    const app = bridgeApp()
    const ok = await request(app).post('/admin/intelligence/jobs/BRIEF/trigger')
    expect(ok.status).toBe(200)
    expect(upstreamCalls[0]?.url).toBe(
      `${UPSTREAM_BASE}/api/v1/admin/intelligence/jobs/BRIEF/trigger`,
    )
    const bad = await request(app).post('/admin/intelligence/jobs/EXEC/trigger')
    expect(bad.status).toBe(400)
    expect(upstreamCalls).toHaveLength(1)
  })

  it('briefs date 校验 → 400；合法 date → 转发 publish', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', UPSTREAM_BASE)
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    stubUpstreamFetch()
    const app = bridgeApp()
    const bad = await request(app).post('/admin/intelligence/briefs/2026-9-8/publish')
    expect(bad.status).toBe(400)
    const ok = await request(app).post('/admin/intelligence/briefs/2026-09-08/publish')
    expect(ok.status).toBe(200)
    expect(upstreamCalls[0]?.url).toBe(
      `${UPSTREAM_BASE}/api/v1/admin/intelligence/briefs/2026-09-08/publish`,
    )
  })

  it('articles 查询参数白名单透传', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', UPSTREAM_BASE)
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    stubUpstreamFetch()
    const res = await request(bridgeApp()).get(
      '/admin/intelligence/articles?page=2&pageSize=10&status=INGESTED&evil=drop',
    )
    expect(res.status).toBe(200)
    expect(upstreamCalls[0]?.url).toContain('page=2')
    expect(upstreamCalls[0]?.url).toContain('status=INGESTED')
    expect(upstreamCalls[0]?.url).not.toContain('evil')
  })

  it('上游 4xx 状态码原样映射', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', UPSTREAM_BASE)
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    stubUpstreamFetch()
    upstreamStatus = 409
    upstreamBody = { error: { code: 'ALREADY_PUBLISHED' } }
    const res = await request(bridgeApp()).post('/admin/intelligence/briefs/2026-09-08/publish')
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('ALREADY_PUBLISHED')
  })

  it('上游不可达 → 502 且错误脱敏（不含上游地址）', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', 'http://127.0.0.1:1')
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    const res = await request(bridgeApp()).get('/admin/intelligence/overview')
    expect(res.status).toBe(502)
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1')
    expect(res.body.error.code).toBe('INTELLIGENCE_UPSTREAM_UNAVAILABLE')
  })

  it('sources CRUD 透传（V0.14 #4）：GET/POST/PATCH/DELETE 转发与 id 校验', async () => {
    vi.stubEnv('INTELLIGENCE_BASE_URL', UPSTREAM_BASE)
    vi.stubEnv('INTELLIGENCE_SERVICE_TOKEN', TOKEN)
    stubUpstreamFetch()
    const app = bridgeApp()

    const list = await request(app).get('/admin/intelligence/sources')
    expect(list.status).toBe(200)
    expect(upstreamCalls[0]?.url).toBe(`${UPSTREAM_BASE}/api/v1/admin/intelligence/sources`)

    const created = await request(app)
      .post('/admin/intelligence/sources')
      .send({ code: 'new-feed', name: 'New Feed', type: 'RSS', tier: 'T2' })
    expect(created.status).toBe(200)
    expect(upstreamCalls[1]?.method).toBe('POST')

    const patched = await request(app)
      .patch('/admin/intelligence/sources/3')
      .send({ isActive: false })
    expect(patched.status).toBe(200)
    expect(upstreamCalls[2]?.url).toBe(
      `${UPSTREAM_BASE}/api/v1/admin/intelligence/sources/3`,
    )

    const badId = await request(app).patch('/admin/intelligence/sources/abc').send({})
    expect(badId.status).toBe(400)
    expect(upstreamCalls).toHaveLength(3)

    const removed = await request(app).delete('/admin/intelligence/sources/3')
    expect(removed.status).toBe(200)
    expect(upstreamCalls[3]?.method).toBe('DELETE')
  })
})

describe('isJobKind', () => {
  it('白名单：FETCH/ENRICH/SCORE/TREND/BRIEF ✓；其它 ✗', () => {
    expect(isJobKind('FETCH')).toBe(true)
    expect(isJobKind('BRIEF')).toBe(true)
    expect(isJobKind('DELETE')).toBe(false)
    expect(isJobKind('fetch')).toBe(false)
  })
})
