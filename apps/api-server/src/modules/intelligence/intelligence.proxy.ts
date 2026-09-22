/**
 * Intelligence 代理核心（Phase 6.8 P1-1）。
 *
 * 定位：Core API 只是 **authenticated proxy / orchestration boundary**——
 * 不复制 Intelligence 业务逻辑；浏览器永不持有 service token。
 *
 * 安全要点：
 * - INTELLIGENCE_SERVICE_TOKEN 仅存服务端 env，只发往 INTELLIGENCE_BASE_URL
 *   （默认 127.0.0.1:3200，不对公网）；
 * - 上游错误信息脱敏（绝不回传上游 URL/token/内部堆栈）；
 * - 15s 超时；非 2xx 状态码原样映射（保留 4xx 语义），网络错误 → 502。
 */
export interface ProxyDeps {
  baseUrl: string
  serviceToken: string
  fetchImpl?: typeof fetch
}

const UPSTREAM_TIMEOUT_MS = 15_000

export interface ProxyResult {
  status: number
  body: unknown
}

export async function proxyIntelligence(
  deps: ProxyDeps,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  upstreamPath: string,
  query?: Record<string, string>,
  body?: unknown,
): Promise<ProxyResult> {
  const url = new URL(
    `${deps.baseUrl.replace(/\/+$/, '')}/api/v1/admin/intelligence${upstreamPath}`,
  )
  if (query !== undefined) {
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  }
  try {
    const res = await (deps.fetchImpl ?? fetch)(url.toString(), {
      method,
      headers: {
        'content-type': 'application/json',
        'X-Service-Token': deps.serviceToken,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    const text = await res.text()
    let parsed: unknown = text
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = { raw: text.slice(0, 500) }
    }
    return { status: res.status, body: parsed }
  } catch (err) {
    // 脱敏：不回传 err.message（可能含上游地址）；仅分类
    const reason = err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'unreachable'
    return {
      status: 502,
      body: { error: { code: 'INTELLIGENCE_UPSTREAM_UNAVAILABLE', message: reason } },
    }
  }
}

/** 触发作业 kind 白名单（与 intelligence server admin.routes 一致） */
export const JOB_KINDS = ['FETCH', 'ENRICH', 'SCORE', 'TREND', 'BRIEF'] as const
export type JobKind = (typeof JOB_KINDS)[number]

export function isJobKind(value: string): value is JobKind {
  return (JOB_KINDS as readonly string[]).includes(value)
}
