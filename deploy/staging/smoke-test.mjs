#!/usr/bin/env node
/**
 * Staging/Production 冒烟测试：对运行中的部署做端到端健康验证。
 *
 * 用法：node deploy/staging/smoke-test.mjs [BASE_URL=http://localhost:3000]
 * 检查项：API 索引、存活、就绪（数据库）、统一信封、请求 ID、404 结构。
 */
const baseUrl = process.argv[2] ?? 'http://localhost:3000'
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

if (failures.length > 0) {
  console.error(`\\n冒烟失败（${failures.length} 项）：${failures.join('、')}`)
  process.exit(1)
}
console.log('\\n冒烟全部通过 ✓')
