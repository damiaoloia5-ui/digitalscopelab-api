import { APP_VERSION } from '@digitalscopelab/config'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { createApp } from '../src/app'

const app = createApp()

describe('GET /health（存活探针）', () => {
  it('返回统一成功结构与服务信息', async () => {
    const response = await request(app).get('/health')

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      success: true,
      data: {
        status: 'ok',
        service: 'api-server',
        version: APP_VERSION,
        environment: 'test',
      },
      message: null,
    })
    expect(typeof response.body.data.timestamp).toBe('string')
    expect(typeof response.body.data.uptimeSeconds).toBe('number')
  })

  it('响应携带服务端生成的请求 ID 头', async () => {
    const response = await request(app).get('/health')

    expect(response.headers['x-request-id']).toMatch(/^[\w-]{36}$/)
  })

  it('回显合法的客户端请求 ID', async () => {
    const response = await request(app).get('/health').set('x-request-id', 'client-req-0001')

    expect(response.headers['x-request-id']).toBe('client-req-0001')
  })

  it('拒绝非法格式的客户端请求 ID 并改为自行生成', async () => {
    const response = await request(app)
      .get('/health')
      .set('x-request-id', '<script>alert(1)</script>')

    expect(response.headers['x-request-id']).not.toContain('script')
    expect(response.headers['x-request-id']).toMatch(/^[\w-]{36}$/)
  })
})

describe('GET /health/ready（就绪探针）', () => {
  it('数据库可用时返回就绪状态', async () => {
    const response = await request(app).get('/health/ready')

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      success: true,
      data: { status: 'ok', checks: { database: 'up' } },
    })
  })
})

describe('GET /api/v1（API 索引）', () => {
  it('返回服务名、版本与可用端点列表', async () => {
    const response = await request(app).get('/api/v1')

    expect(response.status).toBe(200)
    expect(response.body.data.name).toBe('DigitalScopeLab API')
    expect(response.body.data.version).toBe(APP_VERSION)

    const paths: string[] = response.body.data.endpoints.map(
      (endpoint: { path: string }) => endpoint.path,
    )
    expect(paths).toContain('/api/v1/health')
    expect(paths).toContain('/api/v1/health/ready')
    expect(paths).toContain('/api/v1/system/info')
  })
})

describe('GET /api/v1/system/info', () => {
  it('返回系统元信息且不泄露数据库地址', async () => {
    const response = await request(app).get('/api/v1/system/info')

    expect(response.status).toBe(200)
    expect(response.body.data).toMatchObject({
      service: 'api-server',
      version: APP_VERSION,
      environment: 'test',
    })
    expect(response.body.data.nodeVersion).toMatch(/^v\d+\./)
    expect(response.text).not.toContain('DATABASE_URL')
    expect(response.text).not.toContain('.db')
  })
})

describe('未知路由', () => {
  it('返回统一 404 失败结构', async () => {
    const response = await request(app).get('/api/v1/definitely-missing')

    expect(response.status).toBe(404)
    expect(response.body.success).toBe(false)
    expect(response.body.data).toBeNull()
    expect(response.body.error.code).toBe('NOT_FOUND')
    expect(response.body.error.message).toContain('/api/v1/definitely-missing')
  })
})

describe('CORS 白名单', () => {
  it('白名单内 Origin 获得允许响应头', async () => {
    const response = await request(app).get('/health').set('Origin', 'http://localhost:5173')

    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173')
    expect(response.headers['access-control-expose-headers']).toContain('X-Request-Id')
  })

  it('白名单外 Origin 不获得允许响应头', async () => {
    const response = await request(app).get('/health').set('Origin', 'https://evil.example')

    expect(response.headers['access-control-allow-origin']).toBeUndefined()
  })
})
