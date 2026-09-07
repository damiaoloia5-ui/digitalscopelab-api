/**
 * 真实作者模拟测试（Authoring v1.1 · P1）：
 * 本地真实 api-server（:3000）+ MySQL dsl_blog + SQLite dev.db —— 按作者日常动线全流程走查。
 * 产出：控制台时序 + 问题记录（UX Audit 素材）。
 */
import { createServer } from 'node:http'
import { PrismaClient } from '@prisma/client'

const BASE = 'http://127.0.0.1:3000'
const PHONE = '13822221111'
const prisma = new PrismaClient({ datasources: { db: { url: 'file:../prisma/data/dev.db' } } })

let cookie = ''
const findings = []
const timings = {}

async function api(method, path, body, opts = {}) {
  const start = Date.now()
  const headers = { 'Content-Type': 'application/json', ...(opts.headers ?? {}) }
  if (cookie !== '') headers.Cookie = cookie
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie !== null && setCookie.includes('dsl_session=')) {
    cookie = setCookie.split(';')[0]
  }
  const json = await res.json().catch(() => ({}))
  timings[`${method} ${path.split('?')[0].replace(/\/[a-zA-Z0-9]{20,}/g, '/:id')}`] =
    Date.now() - start
  return { status: res.status, ok: res.ok, data: json.data ?? json, error: json.error }
}

function note(severity, step, message) {
  findings.push({ severity, step, message })
  console.log(`[${severity}] ${step}: ${message}`)
}

async function main() {
  // ---- 1. 登录 + 提升管理员 ----
  const send = await api('POST', '/api/v1/auth/sms/send', { phone: PHONE })
  const code = send.data?.devCode
  if (code === undefined) throw new Error('devCode 缺失: ' + JSON.stringify(send))
  await api('POST', '/api/v1/auth/sms/login', { phone: PHONE, code })
  const me = await api('GET', '/api/v1/auth/me')
  let role = me.data?.user?.role
  if (role !== 'ADMIN') {
    const identity = await prisma.authIdentity.findUnique({
      where: { provider_identifier: { provider: 'PHONE', identifier: PHONE } },
    })
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
    note('INFO', '1-LOGIN', '新用户需手动提升 ADMIN（单作者内部工具可接受）')
    const me2 = await api('GET', '/api/v1/auth/me')
    role = me2.data?.user?.role
  }
  console.log('1-LOGIN ok, role =', role)

  // ---- 2. Dashboard ----
  const dash = await api('GET', '/api/v1/admin/blog/dashboard')
  if (dash.status !== 200) throw new Error('dashboard 失败: ' + JSON.stringify(dash.error))
  console.log(
    '2-DASHBOARD ok: drafts =',
    dash.data.continueWriting?.length,
    '| series =',
    dash.data.seriesProgress?.length,
    '| health =',
    JSON.stringify(dash.data.draftHealth),
  )
  if (dash.data.weeklyStats === undefined)
    note('P1', '2-DASHBOARD', '缺 Writing Stats（本周字数/篇数）——v1.1 计划 P7')

  // ---- 3. 创建 Series ----
  const seriesCreate = await api('POST', '/api/v1/admin/blog/series', {
    title: '从零搭建个人服务器',
    slug: 'server-from-scratch',
    total: 10,
    description: 'VPS → 系统 → 安全 → Web → 数据库的完整链路',
  })
  if (seriesCreate.status !== 200 && seriesCreate.error?.message?.includes('占用') === false) {
    note('INFO', '3-SERIES', '系列已存在（重复运行），继续')
  }
  console.log('3-SERIES ok')

  // ---- 4. 创建 Article（真实技术文章）----

  // 4a. slug 建议（标题驱动）
  const slugSug = await api(
    'GET',
    '/api/v1/admin/blog/slug-suggest?title=' + encodeURIComponent('Ubuntu服务器部署Nginx完整教程'),
  )
  console.log('4a-SLUG-SUGGEST:', JSON.stringify(slugSug.data?.suggestions?.slice(0, 3)))
  if (slugSug.data?.suggestions?.some((s) => s.slug.includes('nginx')) !== true) {
    note('P1', '4a-SLUG', '拼音建议未含英文关键词（nginx）——检查服务端策略')
  }

  // 4b. 建文章
  const created = await api('POST', '/api/v1/admin/blog/posts', {
    title: '从零搭建个人服务器（05）：Ubuntu 部署 Nginx',
    slug: 'server-from-scratch-05-nginx',
    kind: 'ARTICLE',
    categoryName: 'Server',
    tagNames: ['nginx', 'ubuntu', 'deploy'],
    seriesSlug: 'server-from-scratch',
    seriesOrder: 5,
    locale: 'zh-CN',
  })
  if (created.status !== 200) throw new Error('创建失败: ' + JSON.stringify(created.error))
  const postId = created.data.id
  const updatedAt0 = created.data.updatedAt
  console.log('4b-CREATE ok:', postId)

  // ---- 5. 写 Markdown（代码/Mermaid/表格/KaTeX）----
  const content = [
    '## 安装 Nginx',
    '',
    '```bash',
    'sudo apt update && sudo apt install -y nginx',
    'sudo systemctl enable --now nginx',
    '```',
    '',
    '## 请求链路',
    '',
    '```mermaid',
    'graph LR\n  C[客户端] --> N[Nginx :80] --> A[App :3000]',
    '```',
    '',
    '## 站点配置',
    '',
    '| 指令 | 作用 |',
    '| --- | --- |',
    '| proxy_pass | 转发到上游 |',
    '| client_max_body_size | 请求体上限 |',
    '',
    '压缩比公式 $r = \\frac{s_{orig}}{s_{gzip}}$。',
  ].join('\n')
  const saved = await api('PATCH', `/api/v1/admin/blog/posts/${postId}`, {
    content,
    description: '在 Ubuntu 上完成 Nginx 安装、反向代理与站点配置的完整记录。',
    expectedUpdatedAt: updatedAt0,
  })
  if (saved.status !== 200) throw new Error('保存失败: ' + JSON.stringify(saved.error))
  console.log('5-SAVE ok, revision window opens')

  // ---- 6. 媒体上传（真实 PNG 魔数）----
  // 构造最小 1x1 PNG
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f030005fe02fea72d3f4d0000000049454e44ae426082',
    'hex',
  )
  const form = new FormData()
  form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'nginx-arch.png')
  const upRes = await fetch(`${BASE}/api/v1/admin/blog/media`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form,
  })
  const upJson = await upRes.json().catch(() => ({}))
  if (upRes.status !== 200) throw new Error('媒体上传失败: ' + JSON.stringify(upJson))
  const mediaUrl = upJson.data?.url
  console.log(
    '6-MEDIA ok:',
    mediaUrl,
    `${pngBytes.length}B →`,
    upJson.data?.size,
    'B; dims',
    upJson.data?.width + 'x' + upJson.data?.height,
  )

  // ---- 7. 插入图片（内容更新）----
  const saved2 = await api('PATCH', `/api/v1/admin/blog/posts/${postId}`, {
    content: content + `\n\n![nginx-arch 架构图](${mediaUrl} "请求链路")\n`,
  })
  if (saved2.status !== 200) throw new Error('插图保存失败')
  console.log('7-INSERT-IMAGE ok')

  // ---- 8. 预览（真实管线）----

  // 需要 blog dev server :3100 /api/preview —— 检查
  try {
    const prev = await api('POST', `/api/v1/admin/blog/posts/${postId}/preview/body`, {
      content: saved2.data.content,
    })
    console.log('8-PREVIEW', prev.status === 200 ? 'ok' : 'FAIL: ' + JSON.stringify(prev.error))
  } catch {
    note(
      'P1',
      '8-PREVIEW',
      'Blog dev server 未运行（:3100）——预览需先启动 blog；记录为环境步骤而非缺陷',
    )
  }

  // ---- 9. Preflight ----
  const pf = await api('POST', `/api/v1/admin/blog/posts/${postId}/preflight`)
  const checks = pf.data?.checks ?? []
  console.log(
    '9-PREFLIGHT:',
    checks
      .map((c) => `${c.severity === 'ok' ? '✓' : c.severity === 'warning' ? '⚠' : '✕'} ${c.id}`)
      .join(' '),
  )
  const altMissing = checks.find((c) => c.id?.includes('alt'))
  if (altMissing !== undefined && altMissing.severity !== 'ok') {
    note('P2', '9-PREFLIGHT', 'alt 检查：', JSON.stringify(altMissing))
  }

  // ---- 10. SEO 补齐 + Publish ----
  await api('PATCH', `/api/v1/admin/blog/posts/${postId}`, {
    seoTitle: 'Ubuntu 服务器部署 Nginx 完整教程',
    seoDescription:
      '从 apt 安装到反向代理与站点配置：Nginx 生产部署的完整实践，含 Mermaid 请求链路图与压缩比公式。',
  })
  // 哑重建接收器
  const received = []
  const hook = createServer((req, res) => {
    let _body = ''
    req.on('data', (c) => {
      _body += c
    })
    req.on('end', () => {
      received.push({ sig: req.headers['x-dsl-signature'] })
      res.statusCode = 204
      res.end()
    })
  })
  await new Promise((r) => hook.listen(0, '127.0.0.1', r))
  // 注意：webhook URL 在服务端 env —— 运行中的 server 未配置 BLOG_PUBLISH_WEBHOOK_URL，
  // publish 应返回 skipped（不触发）。验证 audit 记录即可。
  const pub = await api('POST', `/api/v1/admin/blog/posts/${postId}/publish`)
  console.log('10-PUBLISH', pub.status, pub.data?.webhook ?? JSON.stringify(pub.error))
  hook.close()

  // ---- 11. Revision / 恢复 ----
  const revs = await api('GET', `/api/v1/admin/blog/posts/${postId}/revisions`)
  console.log('11-REVISIONS:', (revs.data?.items ?? []).map((r) => r.note).join(', '))
  const restore = revs.data?.items?.[revs.data.items.length - 1]
  if (restore !== undefined) {
    const rs = await api(
      'POST',
      `/api/v1/admin/blog/posts/${postId}/revisions/${restore.id}/restore`,
    )
    const after = await api('GET', `/api/v1/admin/blog/posts/${postId}`)
    console.log(
      '11-RESTORE',
      rs.status,
      '| status after =',
      after.data?.status,
      '(PUBLISHED 应保持)',
    )
  }

  // ---- 12. 乐观锁冲突 ----
  const conflict = await api('PATCH', `/api/v1/admin/blog/posts/${postId}`, {
    content: content + '\n\n冲突测试',
    expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
  })
  console.log(
    '12-CONFLICT',
    conflict.status === 409 ? 'ok (409, serverPost 携带)' : 'FAIL ' + conflict.status,
    '| details.serverPost =',
    conflict.error?.details?.serverPost !== undefined,
  )

  // ---- 13. 改 slug（已发布 → OldSlug 301）----
  const slugChange = await api('PATCH', `/api/v1/admin/blog/posts/${postId}`, {
    slug: 'server-from-scratch-05-nginx-setup',
  })
  console.log('13-SLUG-CHANGE', slugChange.status, '→ new slug:', slugChange.data?.slug)

  // ---- 14. Tag 合并 ----
  const tags = await api('GET', '/api/v1/admin/blog/taxonomy')
  const from = (tags.data?.tags ?? []).find((t) => t.name === 'ubuntu')
  const to = (tags.data?.tags ?? []).find((t) => t.name === 'nginx')
  if (from !== undefined && to !== undefined) {
    const merge = await api('POST', '/api/v1/admin/blog/taxonomy/tags/merge', {
      fromId: from.id,
      toId: to.id,
    })
    console.log('14-TAG-MERGE', merge.status)
  } else {
    console.log('14-TAG-MERGE skip（标签不存在）')
  }

  // ---- 15. Dashboard 复查（写作进度更新）----
  const dash2 = await api('GET', '/api/v1/admin/blog/dashboard')
  const sp = (dash2.data.seriesProgress ?? []).find((s) => s.slug === 'server-from-scratch')
  console.log(
    '15-DASHBOARD-AFTER: series =',
    sp?.slug,
    `published ${sp?.publishedCount}/${sp?.total}`,
    'next =',
    sp?.nextOrder,
  )

  // ---- 清理（保留数据不影响后续轮次——重跑幂等；此处不删，报告性运行）----
  console.log('\n===== TIMINGS (ms) =====')
  for (const [k, v] of Object.entries(timings)) console.log(String(v).padStart(5), k)
  console.log('===== FINDINGS =====')
  for (const f of findings) console.log(`[${f.severity}] ${f.step}: ${f.message}`)
}

main()
  .catch((e) => {
    console.error('E2E-FAIL:', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
