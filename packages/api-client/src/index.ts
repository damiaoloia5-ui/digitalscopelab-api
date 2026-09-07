import type { ApiFailure, ApiSuccess } from '@digitalscopelab/types'

/**
 * 统一 API 客户端。
 *
 * - 自动携带 Cookie 会话（credentials: include，开发环境经 Vite 代理同源）；
 * - 成功返回解包后的 data；失败抛出 ApiClientError（code/status/details）；
 * - 网络异常归一为 NETWORK_ERROR。
 */

export class ApiClientError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: unknown

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message)
    this.name = 'ApiClientError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export interface ApiClientConfig {
  /** API 基地址，空串 = 同源 */
  baseUrl?: string
}

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface ApiClient {
  get<TData>(path: string): Promise<TData>
  post<TData>(path: string, body?: unknown): Promise<TData>
  put<TData>(path: string, body?: unknown): Promise<TData>
  patch<TData>(path: string, body?: unknown): Promise<TData>
  delete<TData>(path: string): Promise<TData>
}

export function createApiClient(config: ApiClientConfig = {}): ApiClient {
  const baseUrl = (config.baseUrl ?? '').replace(/\/+$/, '')

  async function request<TData>(method: ApiMethod, path: string, body?: unknown): Promise<TData> {
    let response: Response
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        credentials: 'include',
        headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new ApiClientError('NETWORK_ERROR', '网络异常，请稍后重试', 0)
    }

    let payload: unknown = null
    const text = await response.text()
    if (text.length > 0) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    }

    const failure = payload as ApiFailure | null
    if (!response.ok || failure?.success === false) {
      throw new ApiClientError(
        failure?.error?.code ?? 'HTTP_ERROR',
        failure?.error?.message ?? `请求失败（HTTP ${response.status}）`,
        response.status,
        failure?.error?.details,
      )
    }

    return (payload as ApiSuccess<TData>).data
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    patch: (path, body) => request('PATCH', path, body),
    delete: (path) => request('DELETE', path),
  }
}
