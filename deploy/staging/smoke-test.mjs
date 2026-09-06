#!/usr/bin/env node
/**
 * Staging/Production 冒烟测试：对运行中的部署做端到端健康验证。
 *
 * 用法：node smoke-test.mjs [API_BASE_URL] [MAIN_URL] [DIAGRAM_URL] [ADMIN_URL]
 *       后三个缺省从 API 域名推导（www→apex 约定不猜：缺省跳过静态检查）。
 * 检查项：API 索引/存活/就绪/统一信封/请求 ID/404 结构/安全头；
 *         CORS 允许与拒绝来源；OPTIONS 预检；请求体上限行为；静态站点与运行时配置。
 */
const baseUrl = process.argv[2] ?? 'http://localhost:3000'
const mainUrl = process.argv[3] ?? ''
const diagramUrl = process.argv[4] ?? ''
const adminUrl = process.argv[5] ?? ''
const failures = []

async function check(name, fn) {
  try {
    await fn()
    console.log(`✓ ${name}`)
  } catch (error) {
    failures.push(name)
    console.error(`✗ ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

await check('GET /api/v1 返回索引与版本', async () => {
  const response = await fetch(`${baseUrl}/api/v1`)
  assert(response.ok, `status ${response.status}`)
  const payload = await response.json()
  assert(payload.success === true, '缺少 success 信封')
  assert(typeof payload.data.version === 'string' && payload.data.version.length > 0, '缺少版本')
})

await check('GET /health 存活探针', async () => {
  const response = await fetch(`${baseUrl}/health`)
  assert(response.ok, `status ${response.status}`)
  const payload = await response.json()
  assert(payload.data?.status === 'ok', 'status 不为 ok')
})

await check('GET /health/ready 数据库可用', async () => {
  const response = await fetch(`${baseUrl}/health/ready`)
  assert(response.ok, `status ${response.status}`)
  const payload = await response.json()
  assert(payload.data?.checks?.database === 'up', '数据库不可用')
})

await check('请求 ID 头存在且合法', async () => {
  const response = await fetch(`${baseUrl}/health`, {
    headers: { 'x-request-id': 'smoke-test-0001' },
  })
  assert(
    response.headers.get('x-request-id') === 'smoke-test-0001',
    `x-request-id 回显错误：${response.headers.get('x-request-id')}`,
  )
})

await check('未知路由返回统一 404 结构', async () => {
  const response = await fetch(`${baseUrl}/api/v1/__not_exists__`)
  assert(response.status === 404, `status ${response.status}`)
  const payload = await response.json()
  assert(payload.success === false && payload.error?.code === 'NOT_FOUND', '错误结构不统一')
})

await check('安全头（Helmet）生效', async () => {
  const response = await fetch(`${baseUrl}/health`)
  assert(response.headers.get('x-content-type-options') === 'nosniff', '缺少 nosniff')
})

/* ---------------- CORS 双向与预检（G2 增强） ---------------- */

const allowedOrigin = mainUrl || diagramUrl || adminUrl
if (allowedOrigin.length > 0) {
  await check(`CORS：允许来源 ${allowedOrigin}`, async () => {
    const response = await fetch(`${baseUrl}/health`, {
      method: 'OPTIONS',
      headers: { Origin: allowedOrigin, 'Access-Control-Request-Method': 'GET' },
    })
    const allowOrigin = response.headers.get('access-control-allow-origin')
    assert(
      allowOrigin === allowedOrigin,
      `allow-origin=${allowOrigin ?? '(无)'}，期望 ${allowedOrigin}`,
    )
  })

  await check('CORS：不受信来源被拒绝（无 allow-origin 回显）', async () => {
    const response = await fetch(`${baseUrl}/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil-smoke-test.example.net',
        'Access-Control-Request-Method': 'GET',
      },
    })
    const allowOrigin = response.headers.get('access-control-allow-origin')
    assert(
      allowOrigin === null || allowOrigin === '' || !allowOrigin.includes('evil-smoke-test'),
      `不受信来源被回显：${allowOrigin}`,
    )
  })

  await check('OPTIONS 预检返回 2xx', async () => {
    const response = await fetch(`${baseUrl}/api/v1/auth/capabilities`, {
      method: 'OPTIONS',
      headers: { Origin: allowedOrigin, 'Access-Control-Request-Method': 'GET' },
    })
    assert(response.status >= 200 && response.status < 300, `status ${response.status}`)
  })
}

/* ---------------- 请求体上限行为（G2：三层链冒烟） ---------------- */

await check('请求体超限返回 413（HTTP 层硬限制生效）', async () => {
  // 4MB 载荷 > Express 3mb；业务层 2MiB 校验在 413 之前触发与否取决于顺序，
  // 但二者都不应 5xx/超时
  const big = 'x'.repeat(4 * 1024 * 1024)
  const response = await fetch(`${baseUrl}/api/v1/analytics/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: allowedOrigin || 'https://digitalscopelab.com',
    },
    body: JSON.stringify({ events: [{ type: 'page_view' }], pad: big }),
  })
  assert(
    response.status === 413 || response.status === 400,
    `status ${response.status}（期望 413 或 400）`,
  )
  assert(response.status < 500, `服务错误：${response.status}`)
})

/* ---------------- 静态站点与运行时配置（G2：传入 URL 才检查） ---------------- */

async function checkStaticSite(name, url) {
  await check(`${name} 静态首页可访问（${url}）`, async () => {
    const response = await fetch(url)
    assert(response.ok, `status ${response.status}`)
    const html = await response.text()
    assert(html.includes('<div id="app">'), '缺少应用挂载点')
  })
  await check(`${name} 运行时配置存在且为 JS`, async () => {
    const response = await fetch(new URL('/config.js', url))
    assert(response.ok, `status ${response.status}`)
    const text = await response.text()
    assert(text.includes('__DIGITALSCOPE_CONFIG__'), '缺少 window.__DIGITALSCOPE_CONFIG__')
    assert(!text.includes('SECRET') && !text.includes('PEPPER'), '疑似包含敏感键')
  })
}

if (mainUrl.length > 0) await checkStaticSite('Main', mainUrl)
if (diagramUrl.length > 0) await checkStaticSite('Diagram', diagramUrl)
if (adminUrl.length > 0) await checkStaticSite('Admin', adminUrl)

if (failures.length > 0) {
  console.error(`\\n冒烟失败（${failures.length} 项）：${failures.join('、')}`)
  process.exit(1)
}
console.log('\\n冒烟全部通过 ✓')
