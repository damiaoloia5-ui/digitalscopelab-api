import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'

import { openRebuildRouter } from '../src/modules/open/open-rebuild.routes'

/**
 * Open 重建接收端契约（ADR-030；与 main-rebuild 同族）——
 * 未配置 501 / CURRENT ✓ / NEXT ✓ / 第三方 401 / 过期 401 / 未来 401 /
 * 篡改 401 / 重放 401 / 白名单外命令字符 500。
 */
vi.mock('../src/modules/open/deployment.service', () => ({
  enqueueOpenDeployment: async () => ({ id: 123 }),
}))

const CURRENT = 'open-rebuild-secret-current'
const NEXT = 'open-rebuild-secret-next'
/** 成功命令：无参数、路径无空格、必成功退出（Windows hostname / Unix true） */
const OK_CMD = process.platform === 'win32' ? 'C:/Windows/System32/hostname.exe' : '/bin/true'

function sign(secret: string, ts: number | string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${ts}:${rawBody}`).digest('hex')}`
}

let unique = 0
function freshBody(): string {
  unique += 1
  return JSON.stringify({ reason: 'test', n: unique })
}

function app(): express.Express {
  const server = express()
  server.use('/hooks/open', openRebuildRouter)
  return server
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /api/v1/hooks/open/rebuild', () => {
  it('未配置 → 501', async () => {
    vi.stubEnv('OPEN_REBUILD_SECRET', '')
    vi.stubEnv('OPEN_REBUILD_COMMAND', '')
    const res = await request(app()).post('/hooks/open/rebuild').send('{}')
    expect(res.status).toBe(501)
  })

  it('CURRENT 签名 → 200', async () => {
    vi.stubEnv('OPEN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('OPEN_REBUILD_SECRET_NEXT', '')
    vi.stubEnv('OPEN_REBUILD_COMMAND', OK_CMD)
    const ts = Math.floor(Date.now() / 1000)
    const body = freshBody()
    const res = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(CURRENT, ts, body))
      .set('content-type', 'application/json')
      .send(body)
    expect(res.status).toBe(202)
    expect(res.body.status).toBe('QUEUED')
  })

  it('NEXT 签名（轮换重叠期）→ 200；第三方 secret → 401', async () => {
    vi.stubEnv('OPEN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('OPEN_REBUILD_SECRET_NEXT', NEXT)
    vi.stubEnv('OPEN_REBUILD_COMMAND', OK_CMD)
    const ts = Math.floor(Date.now() / 1000)
    const bodyNext = freshBody()
    const resNext = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(NEXT, ts, bodyNext))
      .set('content-type', 'application/json')
      .send(bodyNext)
    expect(resNext.status).toBe(202)
    const bodyOld = freshBody()
    const resOld = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign('retired', ts, bodyOld))
      .set('content-type', 'application/json')
      .send(bodyOld)
    expect(resOld.status).toBe(401)
  })

  it('过期（-301s）与未来（+301s）时间戳 → 401', async () => {
    vi.stubEnv('OPEN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('OPEN_REBUILD_COMMAND', OK_CMD)
    for (const delta of [-301, 301]) {
      const ts = Math.floor(Date.now() / 1000) + delta
      const body = freshBody()
      const res = await request(app())
        .post('/hooks/open/rebuild')
        .set('x-dsl-timestamp', String(ts))
        .set('x-dsl-signature', sign(CURRENT, ts, body))
        .set('content-type', 'application/json')
        .send(body)
      expect(res.status).toBe(401)
    }
  })

  it('同签名重放 → 401；篡改 body → 401', async () => {
    vi.stubEnv('OPEN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('OPEN_REBUILD_COMMAND', OK_CMD)
    const ts = Math.floor(Date.now() / 1000)
    const body = freshBody()
    const signature = sign(CURRENT, ts, body)
    const first = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', signature)
      .set('content-type', 'application/json')
      .send(body)
    expect(first.status).toBe(202)
    const replay = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', signature)
      .set('content-type', 'application/json')
      .send(body)
    expect(replay.status).toBe(401)

    const tampered = freshBody()
    const resTamper = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', signature)
      .set('content-type', 'application/json')
      .send(tampered)
    expect(resTamper.status).toBe(401)
  })

  it('旧命令配置不再执行，签名请求只进入持久队列', async () => {
    vi.stubEnv('OPEN_REBUILD_SECRET', CURRENT)
    vi.stubEnv('OPEN_REBUILD_COMMAND', '/bin/sh -c "echo hacked"')
    const ts = Math.floor(Date.now() / 1000)
    const body = freshBody()
    const res = await request(app())
      .post('/hooks/open/rebuild')
      .set('x-dsl-timestamp', String(ts))
      .set('x-dsl-signature', sign(CURRENT, ts, body))
      .set('content-type', 'application/json')
      .send(body)
    expect(res.status).toBe(202)
    expect(res.body.status).toBe('QUEUED')
  })

  it('GET → 405', async () => {
    const res = await request(app()).get('/hooks/open/rebuild')
    expect(res.status).toBe(405)
  })
})
