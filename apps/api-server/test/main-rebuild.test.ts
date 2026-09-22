import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'

import { mainRebuildRouter } from '../src/modules/main-cms/main-rebuild.routes'

/**
 * Phase 6.8 P1-2：Main 重建接收端契约——
 * 未配置 501 / CURRENT ✓ / NEXT ✓ / 旧第三方 401 / 过期 401 / 未来 401 /
 * 篡改 401 / 重放 401 / 白名单外命令字符 500。
 */
const CURRENT = 'main-rebuild-secret-current'
const NEXT = 'main-rebuild-secret-next'
/** 成功命令：无参数、路径无空格、必成功退出（Windows hostname / Unix true） */
const OK_CMD = process.platform === 'win32' ? 'C:/Windows/System32/hostname.exe' : '/bin/true'

function sign(secret: string, ts: number | string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${ts}:${rawBody}`).digest('hex')}`
}

let unique = 0
function freshBody(): string {
  unique += 1
  return JSON.stringify({ type: 'main-rebuild', n: unique })
}

function app(): express.Express {
  const server = express()
  // 接收端路由自带 text 中间件；外层不再挂 json，保持与挂载语义一致
  server.use('/hooks/main', mainRebuildRouter)
  return server
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /api/v1/hooks/main/rebuild', () => {
  it('未配置 → 501', async () => {
    vi.stubEnv('MAIN_REBUILD_SECRET', '')
    vi.stubEnv('MAIN_REBUILD_COMMAND', '')
    const res = await request(app()).post('/hooks/main/rebuild').send('{}')
    expect(res.status).toBe(501)
  })

  it('CURRENT 签名 → 200', async () => {
    vi.stubEnv('MAIN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('MAIN_REBUILD_SECRET_NEXT', '')
    vi.stubEnv('MAIN_REBUILD_COMMAND', OK_CMD)
    const ts = Math.floor(Date.now() / 1000)
    const body = freshBody()
    const res = await request(app())
      .post('/hooks/main/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(CURRENT, ts, body))
      .set('content-type', 'application/json')
      .send(body)
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('ok')
  })

  it('NEXT 签名（轮换重叠期）→ 200；第三方 secret → 401', async () => {
    vi.stubEnv('MAIN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('MAIN_REBUILD_SECRET_NEXT', NEXT)
    vi.stubEnv('MAIN_REBUILD_COMMAND', OK_CMD)
    const ts = Math.floor(Date.now() / 1000)
    const bodyNext = freshBody()
    const resNext = await request(app())
      .post('/hooks/main/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(NEXT, ts, bodyNext))
      .set('content-type', 'application/json')
      .send(bodyNext)
    expect(resNext.status).toBe(200)
    const bodyOld = freshBody()
    const resOld = await request(app())
      .post('/hooks/main/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign('retired', ts, bodyOld))
      .set('content-type', 'application/json')
      .send(bodyOld)
    expect(resOld.status).toBe(401)
  })

  it('过期（-301s）与未来（+301s）时间戳 → 401', async () => {
    vi.stubEnv('MAIN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('MAIN_REBUILD_COMMAND', OK_CMD)
    for (const delta of [-301, 301]) {
      const ts = Math.floor(Date.now() / 1000) + delta
      const body = freshBody()
      const res = await request(app())
        .post('/hooks/main/rebuild')
        .set('x-dsl-timestamp', String(ts))
        .set('x-dsl-signature', sign(CURRENT, ts, body))
        .set('content-type', 'application/json')
        .send(body)
      expect(res.status).toBe(401)
    }
  })

  it('篡改 body → 401；重放 → 401', async () => {
    vi.stubEnv('MAIN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('MAIN_REBUILD_SECRET_NEXT', '')
    vi.stubEnv('MAIN_REBUILD_COMMAND', OK_CMD)
    const ts = Math.floor(Date.now() / 1000)
    const signed = freshBody()
    const resTamper = await request(app())
      .post('/hooks/main/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(CURRENT, ts, signed))
      .set('content-type', 'application/json')
      .send(freshBody())
    expect(resTamper.status).toBe(401)

    const body = freshBody()
    const headers = {
      'x-dsl-timestamp': String(ts),
      'x-dsl-signature': sign(CURRENT, ts, body),
      'content-type': 'application/json',
    }
    const first = await request(app()).post('/hooks/main/rebuild').set(headers).send(body)
    expect(first.status).toBe(200)
    const replay = await request(app()).post('/hooks/main/rebuild').set(headers).send(body)
    expect(replay.status).toBe(401)
  })

  it('命令含 shell 元字符（白名单外）→ 500 拒绝执行', async () => {
    vi.stubEnv('MAIN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('MAIN_REBUILD_COMMAND', `${OK_CMD}; rm -rf /`)
    const ts = Math.floor(Date.now() / 1000)
    const body = freshBody()
    const res = await request(app())
      .post('/hooks/main/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(CURRENT, ts, body))
      .set('content-type', 'application/json')
      .send(body)
    expect(res.status).toBe(500)
    expect(res.body.error.code).toBe('INVALID_COMMAND_CONFIG')
  })

  it('GET → 405', async () => {
    const res = await request(app()).get('/hooks/main/rebuild')
    expect(res.status).toBe(405)
  })
})
