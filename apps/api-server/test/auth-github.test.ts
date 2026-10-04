import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { resetGithubStateForTest } from '../src/modules/auth/github.service'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'

/**
 * AUTH-V2 B2：GitHub OAuth。
 * - state 票据：HMAC 签名 + HttpOnly Cookie 双持 + 一次性消费（15 分钟）；
 * - 回调：code→token→资料（user / user:emails fallback）→ 登录即注册（附建可用 EMAIL 身份）；
 * - bind 模式：?bind=1 需登录会话，绑定到签名票据中的用户；
 * - GitHub REST 全部 fetch stub（无外网依赖）。
 */

const app = createApp()

/** 测试凭据 fixture（env 优先，与 auth.test.ts 同一约定） */
const ghTestToken = process.env.DSL_TEST_GH_TOKEN ?? 'gh_test_token'
const ghClientId = process.env.DSL_TEST_GH_CLIENT_ID ?? 'gh_test_client'
const ghClientSecret = process.env.DSL_TEST_GH_CLIENT_SECRET ?? 'gh_test_secret_value'

const POST_LOGIN_URL = 'http://127.0.0.1:9999/editor-done'
const CALLBACK_URI = 'http://127.0.0.1:9999/api/v1/auth/github/callback'

/** GitHub 用户号（AuthIdentity.identifier） */
const GH_ID_A = '424242'
const GH_ID_B = '555555'
const GH_EMAIL = 'octocat@example.com'

const testPassword = process.env.DSL_TEST_PASSWORD ?? 'Passw0rd123'

interface FetchLog {
  url: string
  init?: RequestInit
}

function stubGithubEndpoints(
  tokenResponse: Response,
  userResponse: Response,
  emailsResponse?: Response,
): FetchLog[] {
  const calls: FetchLog[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: unknown) => {
      const target = String(url)
      calls.push({ url: target, init: init as RequestInit })
      if (target.startsWith('https://github.com/login/oauth/access_token')) return tokenResponse
      if (target === 'https://api.github.com/user') return userResponse
      if (target === 'https://api.github.com/user/emails') {
        return emailsResponse ?? new Response('[]', { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }),
  )
  return calls
}

function okToken(): Response {
  return new Response(JSON.stringify({ access_token: ghTestToken }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function okUser(id: string, login: string, email: string | null): Response {
  return new Response(JSON.stringify({ id: Number(id), login, email }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** 从 start 响应解析 state（Location query）与 state Cookie */
function extractState(startRes: request.Response): { state: string; cookie: string } {
  const location = String(startRes.headers.location ?? '')
  const state = new URL(location, 'https://github.com').searchParams.get('state')
  expect(state).toBeTruthy()
  const setCookies = (startRes.headers['set-cookie'] ?? []) as string[]
  const stateCookie = setCookies.find((item) => item.startsWith('dsl_oauth_state='))
  expect(stateCookie).toBeDefined()
  return {
    state: state as string,
    cookie: (stateCookie as string).split(';')[0] as string,
  }
}

function errorRedirectLocation(res: request.Response): string {
  expect(res.status).toBe(302)
  return String(res.headers.location ?? '')
}

async function resetGithubFixtures(): Promise<void> {
  const identities = await prisma.authIdentity.findMany({
    where: {
      OR: [
        { provider: 'GITHUB', identifier: { in: [GH_ID_A, GH_ID_B] } },
        { provider: 'EMAIL', identifier: GH_EMAIL },
        { provider: 'USERNAME', identifier: 'gh_user' },
      ],
    },
    select: { userId: true },
  })
  const userIds = [...new Set(identities.map((item) => item.userId))]
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.trustedDevice.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.authIdentity.deleteMany({
    where: {
      OR: [
        { provider: 'GITHUB', identifier: { in: [GH_ID_A, GH_ID_B] } },
        { provider: 'EMAIL', identifier: GH_EMAIL },
        { provider: 'USERNAME', identifier: 'gh_user' },
      ],
    },
  })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
}

function enableGithub(): void {
  process.env.GITHUB_CLIENT_ID = ghClientId
  process.env.GITHUB_CLIENT_SECRET = ghClientSecret
  process.env.GITHUB_REDIRECT_URI = CALLBACK_URI
  process.env.GITHUB_POST_LOGIN_URL = POST_LOGIN_URL
  resetEnvCacheForTest()
}

function disableGithub(): void {
  delete process.env.GITHUB_CLIENT_ID
  delete process.env.GITHUB_CLIENT_SECRET
  delete process.env.GITHUB_REDIRECT_URI
  delete process.env.GITHUB_POST_LOGIN_URL
  resetEnvCacheForTest()
}

beforeEach(async () => {
  clearMockOutboxes()
  resetGithubStateForTest()
  disableGithub()
  await resetGithubFixtures()
  await prisma.loginAttempt.deleteMany()
})

afterEach(() => {
  vi.unstubAllGlobals()
  disableGithub()
})

describe('GET /auth/github/start', () => {
  it('未配置凭据 → 401 暂未开放；capabilities.github.enabled=false', async () => {
    const start = await request(app).get('/api/v1/auth/github/start')
    expect(start.status).toBe(401)
    expect(start.body.error.message).toBe('GitHub 登录暂未开放')

    const caps = await request(app).get('/api/v1/auth/capabilities')
    expect(caps.body.data.github.enabled).toBe(false)
  })

  it('已配置 → 302 authorize（client_id/redirect_uri/scope/state）+ 下发 state Cookie', async () => {
    enableGithub()
    const res = await request(app).get('/api/v1/auth/github/start')
    expect(res.status).toBe(302)
    const location = new URL(String(res.headers.location), 'https://github.com')
    expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize')
    expect(location.searchParams.get('client_id')).toBe(ghClientId)
    expect(location.searchParams.get('redirect_uri')).toBe(CALLBACK_URI)
    expect(location.searchParams.get('scope')).toBe('read:user user:email')
    expect(location.searchParams.get('state')).toBeTruthy()
    expect(String(res.headers['set-cookie'])).toContain('dsl_oauth_state=')

    const caps = await request(app).get('/api/v1/auth/capabilities')
    expect(caps.body.data.github.enabled).toBe(true)
  })

  it('bind=1 未登录 → 401', async () => {
    enableGithub()
    const res = await request(app).get('/api/v1/auth/github/start?bind=1')
    expect(res.status).toBe(401)
  })
})

describe('GET /auth/github/callback', () => {
  it('登录即注册：建 GITHUB 身份 + 可用 EMAIL 附建 + 会话 Cookie；同 ID 二次登录同用户', async () => {
    enableGithub()
    stubGithubEndpoints(
      okToken(),
      okUser(GH_ID_A, 'octocat', null),
      new Response(JSON.stringify([{ email: GH_EMAIL, primary: true, verified: true }]), {
        status: 200,
      }),
    )

    const start = await request(app).get('/api/v1/auth/github/start')
    const { state, cookie } = extractState(start)

    const callback = await request(app)
      .get(`/api/v1/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`)
      .set('Cookie', cookie)
    expect(callback.status).toBe(302)
    expect(callback.headers.location).toBe(POST_LOGIN_URL)
    const setCookies = (callback.headers['set-cookie'] ?? []) as string[]
    expect(setCookies.some((item) => item.startsWith('dsl_session='))).toBe(true)

    const identity = await prisma.authIdentity.findUnique({
      where: { provider_identifier: { provider: 'GITHUB', identifier: GH_ID_A } },
      include: { user: { include: { identities: true } } },
    })
    expect(identity).not.toBeNull()
    expect(identity?.user.displayName).toBe('octocat')
    const providers = identity?.user.identities.map((item) => item.provider) ?? []
    expect(providers).toContain('EMAIL')
    const userId = identity?.user.id as string

    // 同 GitHub 账号再登：同一用户
    const start2 = await request(app).get('/api/v1/auth/github/start')
    const second = extractState(start2)
    const callback2 = await request(app)
      .get(`/api/v1/auth/github/callback?code=def&state=${encodeURIComponent(second.state)}`)
      .set('Cookie', second.cookie)
    expect(callback2.status).toBe(302)
    const identity2 = await prisma.authIdentity.findUnique({
      where: { provider_identifier: { provider: 'GITHUB', identifier: GH_ID_A } },
    })
    expect(identity2?.userId).toBe(userId)
  })

  it('email 已被其他账户占用 → 只建 GITHUB 身份（不抢绑）', async () => {
    enableGithub()
    // 预置另一用户占用邮箱
    const other = await prisma.user.create({
      data: { identities: { create: { provider: 'EMAIL', identifier: GH_EMAIL } } },
      include: { identities: true },
    })

    stubGithubEndpoints(okToken(), okUser(GH_ID_A, 'octocat', GH_EMAIL))

    const start = await request(app).get('/api/v1/auth/github/start')
    const { state, cookie } = extractState(start)
    const callback = await request(app)
      .get(`/api/v1/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`)
      .set('Cookie', cookie)
    expect(callback.status).toBe(302)

    const identity = await prisma.authIdentity.findUnique({
      where: { provider_identifier: { provider: 'GITHUB', identifier: GH_ID_A } },
      include: { user: { include: { identities: true } } },
    })
    expect(identity?.userId).not.toBe(other.id)
    expect(identity?.user.identities.map((item) => item.provider)).toEqual(['GITHUB'])

    await prisma.session.deleteMany({ where: { userId: other.id } })
    await prisma.authIdentity.deleteMany({ where: { userId: other.id } })
    await prisma.user.delete({ where: { id: other.id } })
  })

  it('state 一次性 + 双持校验：重放/无 Cookie → 错误重定向', async () => {
    enableGithub()
    stubGithubEndpoints(okToken(), okUser(GH_ID_A, 'octocat', null))

    const start = await request(app).get('/api/v1/auth/github/start')
    const { state, cookie } = extractState(start)

    // 无 state Cookie（双持失败）
    const noCookie = await request(app).get(
      `/api/v1/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`,
    )
    expect(errorRedirectLocation(noCookie)).toContain('login=github_error')

    // 正常消费一次
    const okRes = await request(app)
      .get(`/api/v1/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`)
      .set('Cookie', cookie)
    expect(okRes.headers.location).toBe(POST_LOGIN_URL)

    // 重放同一 state（已消费）
    const replay = await request(app)
      .get(`/api/v1/auth/github/callback?code=xyz&state=${encodeURIComponent(state)}`)
      .set('Cookie', cookie)
    expect(errorRedirectLocation(replay)).toContain('login=github_error')
  })

  it('bind 模式：登录会话发起 → GITHUB 身份绑定到该用户；ID 被占用 → 错误重定向', async () => {
    enableGithub()

    const reg = await request(app)
      .post('/api/v1/auth/username/register')
      .send({ username: 'gh_user', password: testPassword })
    const sessionCookie = (reg.headers['set-cookie']?.[0] ?? '').split(';')[0] as string
    const userId = reg.body.data.user.id as string

    // 先让另一用户占用 GH_ID_B
    const holder = await prisma.user.create({
      data: { identities: { create: { provider: 'GITHUB', identifier: GH_ID_B } } },
    })

    // 绑定成功路径（用未占用的 GH_ID_A）
    stubGithubEndpoints(okToken(), okUser(GH_ID_A, 'octocat', null))
    const start = await request(app)
      .get('/api/v1/auth/github/start?bind=1')
      .set('Cookie', sessionCookie)
    expect(start.status).toBe(302)
    const { state, cookie } = extractState(start)
    const bindRes = await request(app)
      .get(`/api/v1/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`)
      .set('Cookie', `${sessionCookie}; ${cookie}`)
    expect(bindRes.status).toBe(302)
    expect(bindRes.headers.location).toBe(POST_LOGIN_URL)

    const bound = await prisma.authIdentity.findUnique({
      where: { provider_identifier: { provider: 'GITHUB', identifier: GH_ID_A } },
    })
    expect(bound?.userId).toBe(userId)

    // 冲突路径：GH_ID_B 已被 holder 占用
    const start2 = await request(app)
      .get('/api/v1/auth/github/start?bind=1')
      .set('Cookie', sessionCookie)
    const second = extractState(start2)
    const conflict = await request(app)
      .get(`/api/v1/auth/github/callback?code=abc&state=${encodeURIComponent(second.state)}`)
      .set('Cookie', `${sessionCookie}; ${second.cookie}`)
    expect(errorRedirectLocation(conflict)).toContain('login=github_error')

    await prisma.session.deleteMany({ where: { userId: holder.id } })
    await prisma.authIdentity.deleteMany({ where: { userId: holder.id } })
    await prisma.user.delete({ where: { id: holder.id } })
  })

  it('token 交换失败（code 无效）→ 错误重定向（不建任何身份）', async () => {
    enableGithub()
    stubGithubEndpoints(
      new Response(JSON.stringify({ error: 'bad_verification_code' }), { status: 200 }),
      okUser(GH_ID_A, 'octocat', null),
    )

    const start = await request(app).get('/api/v1/auth/github/start')
    const { state, cookie } = extractState(start)
    const res = await request(app)
      .get(`/api/v1/auth/github/callback?code=bad&state=${encodeURIComponent(state)}`)
      .set('Cookie', cookie)
    expect(errorRedirectLocation(res)).toContain('login=github_error')

    const count = await prisma.authIdentity.count({ where: { provider: 'GITHUB' } })
    expect(count).toBe(0)
  })
})
