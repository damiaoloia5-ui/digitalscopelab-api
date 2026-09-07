import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiClientError, createApiClient } from './index'

function mockFetchOnce(status: number, body: unknown) {
  return vi.fn().mockResolvedValue(
    new Response(body === undefined ? '' : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('createApiClient', () => {
  it('成功响应自动解包 data 字段', async () => {
    const fetchMock = mockFetchOnce(200, { success: true, data: { value: 42 }, message: null })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const client = createApiClient()
    await expect(client.get('/api/v1/health')).resolves.toEqual({ value: 42 })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/health',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    )
  })

  it('POST 携带 JSON 请求体与头', async () => {
    const fetchMock = mockFetchOnce(200, { success: true, data: { ok: 1 }, message: null })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const client = createApiClient({ baseUrl: 'https://api.example.com/' })
    await client.post('/api/v1/auth/sms/login', { phone: '13800000000', code: '123456' })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/auth/sms/login',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ phone: '13800000000', code: '123456' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
  })

  it('失败响应抛出携带 code/status/details 的 ApiClientError', async () => {
    globalThis.fetch = mockFetchOnce(401, {
      success: false,
      data: null,
      error: { code: 'AUTHENTICATION_ERROR', message: '未登录或凭证已失效' },
    }) as unknown as typeof fetch

    const client = createApiClient()
    const error = await client.get('/api/v1/auth/me').catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(ApiClientError)
    const apiError = error as ApiClientError
    expect(apiError.code).toBe('AUTHENTICATION_ERROR')
    expect(apiError.status).toBe(401)
    expect(apiError.message).toBe('未登录或凭证已失效')
  })

  it('网络异常归一为 NETWORK_ERROR', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch

    const client = createApiClient()
    const error = await client.get('/api/v1/health').catch((thrown: unknown) => thrown)

    expect(error).toBeInstanceOf(ApiClientError)
    expect((error as ApiClientError).code).toBe('NETWORK_ERROR')
    expect((error as ApiClientError).status).toBe(0)
  })
})
