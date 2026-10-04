import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import { getEnv } from '../../config/env'
import { AuthenticationError } from '../../lib/errors'

/**
 * GitHub OAuth（AUTH-V2 B2）。
 *
 * - state 防 CSRF：HMAC 签名短期票据存 Cookie（15 分钟、一次性 nonce），
 *   不建表（进程内已消费集合 + 过期清扫，单进程部署语义充分）；
 * - 换 token / 取用户资料：GitHub REST（fetch，10s 超时）；
 * - 回调成功后 302 回编辑器；失败 302 带 login=github_error（不渲染 HTML）。
 */

export const GITHUB_STATE_COOKIE = 'dsl_oauth_state'
export const GITHUB_STATE_TTL_SECONDS = 15 * 60

const GITHUB_TOKEN_ENDPOINT = 'https://github.com/login/oauth/access_token'
const GITHUB_USER_ENDPOINT = 'https://api.github.com/user'
const GITHUB_EMAILS_ENDPOINT = 'https://api.github.com/user/emails'
const GITHUB_TIMEOUT_MS = 10_000

export interface GithubStatePayload {
  /** 一次性随机数 */
  n: string
  /** login=登录/注册；bind=绑定到当前用户 */
  m: 'login' | 'bind'
  /** bind 模式：目标用户 ID */
  u?: string
  /** 过期时间（epoch ms） */
  e: number
}

export interface GithubProfile {
  /** GitHub 平台用户 ID（AuthIdentity.identifier） */
  id: string
  login: string
  /** 主认证邮箱（可能为 null：未公开且 user:email 无 primary verified） */
  email: string | null
}

/* ---------------- state 票据 ---------------- */

const consumedNonces = new Map<string, number>()

function hmac(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url')
}

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

export function issueGithubState(
  mode: 'login' | 'bind',
  userId?: string,
): {
  state: string
  maxAgeSeconds: number
} {
  const payload: GithubStatePayload = {
    n: randomBytes(16).toString('hex'),
    m: mode,
    ...(userId !== undefined ? { u: userId } : {}),
    e: Date.now() + GITHUB_STATE_TTL_SECONDS * 1000,
  }
  const body = toBase64Url(JSON.stringify(payload))
  return {
    state: `${body}.${hmac(getEnv().authPepper, body)}`,
    maxAgeSeconds: GITHUB_STATE_TTL_SECONDS,
  }
}

/** 校验并一次性消费：签名错/过期/已用 → null */
export function consumeGithubState(state: string | undefined): GithubStatePayload | null {
  if (state === undefined || state.length === 0) return null
  const separator = state.lastIndexOf('.')
  if (separator <= 0) return null
  const body = state.slice(0, separator)
  const signature = state.slice(separator + 1)
  const expected = hmac(getEnv().authPepper, body)
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  let payload: GithubStatePayload
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as GithubStatePayload
  } catch {
    return null
  }
  if (
    typeof payload.n !== 'string' ||
    (payload.m !== 'login' && payload.m !== 'bind') ||
    typeof payload.e !== 'number' ||
    payload.e <= Date.now() ||
    consumedNonces.has(payload.n)
  ) {
    return null
  }
  // bind 模式必须携带目标用户
  if (payload.m === 'bind' && (payload.u === undefined || payload.u.length === 0)) return null

  consumedNonces.set(payload.n, payload.e)
  if (consumedNonces.size > 500) {
    const now = Date.now()
    for (const [nonce, expiresAt] of consumedNonces) {
      if (expiresAt <= now) consumedNonces.delete(nonce)
    }
  }
  return payload
}

/** 测试辅助：清空已消费 nonce 集合 */
export function resetGithubStateForTest(): void {
  consumedNonces.clear()
}

/* ---------------- GitHub REST ---------------- */

export async function exchangeGithubCode(input: {
  code: string
  clientId: string
  clientSecret: string
  redirectUri: string
}): Promise<string> {
  let response: Response
  try {
    response = await fetch(GITHUB_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: input.code,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        redirect_uri: input.redirectUri,
      }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    })
  } catch {
    throw new AuthenticationError('GitHub 授权失败（网络/超时）')
  }
  if (!response.ok) throw new AuthenticationError('GitHub 授权失败')
  const data = (await response.json().catch(() => null)) as { access_token?: string } | null
  if (data?.access_token === undefined || data.access_token.length === 0) {
    throw new AuthenticationError('GitHub 授权失败（code 无效或已使用）')
  }
  return data.access_token
}

interface GithubUserResponse {
  id?: number
  login?: string
  email?: string | null
}

interface GithubEmailItem {
  email?: string
  primary?: boolean
  verified?: boolean
}

export async function fetchGithubProfile(token: string): Promise<GithubProfile> {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
  }
  let userResponse: Response
  try {
    userResponse = await fetch(GITHUB_USER_ENDPOINT, {
      headers,
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    })
  } catch {
    throw new AuthenticationError('获取 GitHub 用户资料失败')
  }
  if (!userResponse.ok) throw new AuthenticationError('获取 GitHub 用户资料失败')
  const user = (await userResponse.json().catch(() => null)) as GithubUserResponse | null
  if (user?.id === undefined || user.login === undefined) {
    throw new AuthenticationError('GitHub 用户资料不完整')
  }

  let email = user.email ?? null
  if (email === null) {
    // 未公开邮箱 → user:email scope 拉 primary verified
    try {
      const emailsResponse = await fetch(GITHUB_EMAILS_ENDPOINT, {
        headers,
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      })
      if (emailsResponse.ok) {
        const emails = (await emailsResponse.json().catch(() => [])) as GithubEmailItem[]
        email =
          emails.find((item) => item.primary === true && item.verified === true)?.email ?? null
      }
    } catch {
      // 邮箱拉取失败不阻断登录（GITHUB 身份已足够）
    }
  }

  return { id: String(user.id), login: user.login, email }
}
