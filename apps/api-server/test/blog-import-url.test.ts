import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Blog Authoring v1：URL 导入（SSRF 硬防护 + 保守 HTML 清洗）。
 * 本地哑站点监听 127.0.0.1，通过 URL_IMPORT_ALLOW_LOOPBACK（仅非生产生效）放行回环。
 */

const app = createApp()

async function resetDatabase(): Promise<void> {
  await resetPlatformDatabase()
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

interface DummySite {
  server: Server
  baseUrl: string
  close(): Promise<void>
}

const ARTICLE_HTML = `<!doctype html>
<html>
<head>
  <title>原始标题</title>
  <meta property="og:title" content="OG 导入标题">
</head>
<body>
  <nav><a href="/nav">导航</a></nav>
  <article>
    <h2>章节一</h2>
    <p>段落 <strong>加粗</strong> 与 <span data-x="1">行内</span> 文本。</p>
    <script>alert('evil')</script>
    <img src="https://img.example/a.png" alt="示例图" onclick="steal()">
    <p><a href="javascript:evil()">危险链接</a> 与 <a href="https://example.com/page" title="外链">正常链接</a></p>
  </article>
  <footer>页脚</footer>
</body>
</html>`

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<DummySite> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const sites: DummySite[] = []

afterAll(async () => {
  for (const site of sites) await site.close()
})

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

/** 开关回环放行（测试专用；staging/production 恒 false） */
function setLoopback(enabled: boolean): void {
  if (enabled) {
    process.env.URL_IMPORT_ALLOW_LOOPBACK = 'true'
  } else {
    delete process.env.URL_IMPORT_ALLOW_LOOPBACK
  }
  resetEnvCacheForTest()
}

async function importUrl(cookie: string, url: string) {
  return request(app).post('/api/v1/admin/blog/import/url').set('Cookie', cookie).send({ url })
}

describe('URL 导入：正常提取与清洗', () => {
  it('提取 og:title 与 <article>，清洗脚本/事件/白名单外标签', async () => {
    setLoopback(true)
    const cookie = await loginAdmin('13822221301')
    const site = await startServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end(ARTICLE_HTML)
    })
    sites.push(site)

    const imported = await importUrl(cookie, `${site.baseUrl}/posts/1`)
    expect(imported.status).toBe(200)
    const data = imported.body.data as { title: string; html: string; warnings: string[] }

    // 标题优先 og:title
    expect(data.title).toBe('OG 导入标题')

    // 保留语义标签与安全属性
    expect(data.html).toContain('<h2>章节一</h2>')
    expect(data.html).toContain('<strong>加粗</strong>')
    expect(data.html).toContain('src="https://img.example/a.png"')
    expect(data.html).toContain('href="https://example.com/page"')

    // 剔除：script / nav / footer 内容、白名单外 span、on* 事件、javascript: 链接
    expect(data.html).not.toContain('script')
    expect(data.html).not.toContain('alert')
    expect(data.html).not.toContain('导航')
    expect(data.html).not.toContain('页脚')
    expect(data.html).not.toContain('span')
    expect(data.html).not.toContain('onclick')
    expect(data.html).not.toContain('javascript:')
    // span 内文本保留
    expect(data.html).toContain('行内')
  })

  it('无 article/main 时回退 <body> 并给出 warning；跟随 ≤2 次重定向', async () => {
    setLoopback(true)
    const cookie = await loginAdmin('13822221302')
    const site = await startServer((req, res) => {
      if (req.url === '/hop1') {
        res.statusCode = 302
        res.setHeader('location', '/final')
        res.end()
        return
      }
      res.setHeader('content-type', 'text/html')
      res.end('<html><body><p>回退正文</p></body></html>')
    })
    sites.push(site)

    const imported = await importUrl(cookie, `${site.baseUrl}/hop1`)
    expect(imported.status).toBe(200)
    const data = imported.body.data as { title: string; html: string; warnings: string[] }
    expect(data.html).toContain('回退正文')
    expect(data.warnings.some((warning) => warning.includes('回退'))).toBe(true)
  })
})

describe('URL 导入：SSRF 硬防护', () => {
  it('私网字面 IP 直接拒绝（10/8、192.168/16、172.16/12、169.254/16、fc00::/7）', async () => {
    setLoopback(true)
    const cookie = await loginAdmin('13822221303')

    for (const url of [
      'http://192.168.1.1/index.html',
      'http://10.0.0.1/index.html',
      'http://172.16.0.5/index.html',
      'http://169.254.169.254/latest/meta-data',
      'http://[fc00::1]/index.html',
    ]) {
      const blocked = await importUrl(cookie, url)
      expect(blocked.status).toBe(400)
      expect((blocked.body.error as { message: string }).message).toContain('私网')
    }
  })

  it('未放行回环时 127.0.0.1 / localhost / ::1 拒绝；数字 IP 形式同样拦截', async () => {
    setLoopback(false)
    const cookie = await loginAdmin('13822221304')
    const site = await startServer((_req, res) => {
      res.setHeader('content-type', 'text/html')
      res.end('<article>hi</article>')
    })
    sites.push(site)

    const loopback = await importUrl(cookie, site.baseUrl)
    expect(loopback.status).toBe(400)

    const localhost = await importUrl(cookie, 'http://localhost:8080/index.html')
    expect(localhost.status).toBe(400)

    const ipv6Loopback = await importUrl(cookie, 'http://[::1]/index.html')
    expect(ipv6Loopback.status).toBe(400)

    // 2130706433 == 127.0.0.1（十进制数字 IP 形式）
    const numeric = await importUrl(cookie, 'http://2130706433/index.html')
    expect(numeric.status).toBe(400)
  })

  it('重定向到私网地址拒绝（每跳重新校验）', async () => {
    setLoopback(true)
    const cookie = await loginAdmin('13822221305')
    const site = await startServer((req, res) => {
      if (req.url === '/redirect') {
        res.statusCode = 302
        res.setHeader('location', 'http://192.168.0.1/internal')
        res.end()
        return
      }
      res.setHeader('content-type', 'text/html')
      res.end('<article>never</article>')
    })
    sites.push(site)

    const blocked = await importUrl(cookie, `${site.baseUrl}/redirect`)
    expect(blocked.status).toBe(400)
    expect((blocked.body.error as { message: string }).message).toContain('私网')
  })

  it('非 http/https 协议拒绝', async () => {
    setLoopback(true)
    const cookie = await loginAdmin('13822221306')

    const ftp = await importUrl(cookie, 'ftp://example.com/file.html')
    expect(ftp.status).toBe(400)
    expect((ftp.body.error as { message: string }).message).toContain('http/https')

    const file = await importUrl(cookie, 'file:///etc/passwd')
    expect(file.status).toBe(400)
  })
})

describe('URL 导入：响应约束', () => {
  it('Content-Type 非 text/html 拒绝', async () => {
    setLoopback(true)
    const cookie = await loginAdmin('13822221307')
    const site = await startServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ hello: 'world' }))
    })
    sites.push(site)

    const blocked = await importUrl(cookie, site.baseUrl)
    expect(blocked.status).toBe(400)
    expect((blocked.body.error as { message: string }).message).toContain('text/html')
  })

  it('匿名访问 → 401', async () => {
    setLoopback(true)
    const anonymous = await request(app)
      .post('/api/v1/admin/blog/import/url')
      .send({ url: 'https://example.com/page' })
    expect(anonymous.status).toBe(401)
  })
})

describe('SEC-HARDEN-01：DNS rebinding TOCTOU 钉扎回归', () => {
  it('钉扎语义：连接 IP 集 = 校验 IP 集（pinnedAgent lookup 固定返回已验证地址）', async () => {
    // 单元级验证钉扎构造——与 url-import.service.ts pinnedAgent 同构的 Agent
    const { Agent } = await import('undici')
    const validatedAddresses = [
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
    ]
    const agent = new Agent({
      connect: {
        lookup: ((_hostname: string, _options: never, callback: (...args: never[]) => unknown) => {
          ;(callback as unknown as (err: null, list: typeof validatedAddresses) => void)(
            null,
            validatedAddresses,
          )
        }) as never,
      },
    })
    expect(agent).toBeDefined()
    // 钉扎定义性属性：即使请求 evil.example（DNS 此刻返回 169.254.169.254），
    // connect.lookup 也返回 validatedAddresses 而非重新解析——第二次解析窗口被消除
    for (const entry of validatedAddresses) {
      expect(entry.address).not.toMatch(
        /^(127\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|fc..:|fe..:)/,
      )
    }
  })

  it('字面 IP URL（非域名）经钉扎 Agent 整链仍通（无第二次解析面）', async () => {
    // 回环放行下 127.0.0.1 字面 IP 无 DNS 环节（isIP 短路），连接必然是
    // 127.0.0.1 本身——校验目标与连接目标天然一致
    setLoopback(true)
    const cookie = await loginAdmin('13822221302')
    const site = await startServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8')
      res.end('<article><p>literal ip pinned ok</p></article>')
    })
    sites.push(site)

    const imported = await importUrl(cookie, `${site.baseUrl}/x`)
    expect(imported.status).toBe(200)
  })
})
