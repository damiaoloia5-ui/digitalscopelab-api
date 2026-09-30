import { createServer, type Server } from 'node:http'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Blog Authoring v1 契约（Phase B-H 服务端）：
 * Dashboard 聚合 / 发布预检 / 乐观锁 / slug 建议 / 未保存草稿预览 / AI 状态。
 */

const app = createApp()
const blog = getBlogPrisma()

async function resetDatabase(): Promise<void> {
  await resetPlatformDatabase()

  await blog.revision.deleteMany()
  await blog.oldSlug.deleteMany()
  await blog.postTag.deleteMany()
  await blog.seriesItem.deleteMany()
  await blog.media.deleteMany()
  await blog.post.deleteMany()
  await blog.series.deleteMany()
  await blog.category.deleteMany()
  await blog.tag.deleteMany()
  await blog.project.deleteMany()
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

interface CreatedPost {
  id: string
  slug: string
  updatedAt: string
}

async function createPost(cookie: string, input: Record<string, unknown>): Promise<CreatedPost> {
  const created = await request(app)
    .post('/api/v1/admin/blog/posts')
    .set('Cookie', cookie)
    .send({ title: 'Authoring 测试文章', ...input })
  expect(created.status).toBe(200)
  return created.body.data as CreatedPost
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
  process.env.BLOG_PREVIEW_API = ''
  process.env.BLOG_PREVIEW_TOKEN = ''
  resetEnvCacheForTest()
})

describe('Dashboard 聚合', () => {
  it('继续写作 / 最近发布 / 系列进度 / 草稿健康度', async () => {
    const cookie = await loginAdmin('13822221001')

    await request(app)
      .post('/api/v1/admin/blog/series')
      .set('Cookie', cookie)
      .send({ title: '服务器系列', slug: 'server-series', total: 5 })

    const publishedPost = await createPost(cookie, {
      title: '第一篇：安装',
      slug: 'series-post-1',
      seriesSlug: 'server-series',
      seriesOrder: 1,
      content: '# 第一篇正文',
    })
    await request(app)
      .post(`/api/v1/admin/blog/posts/${publishedPost.id}/publish`)
      .set('Cookie', cookie)

    const draftPost = await createPost(cookie, {
      title: '第三篇：调优',
      slug: 'series-post-3',
      seriesSlug: 'server-series',
      seriesOrder: 3,
      content: '# 第三篇正文内容',
    })

    // 陈旧草稿：更新时间回拨 16 天
    const stalePost = await createPost(cookie, { title: 'Stale Draft', slug: 'stale-draft' })
    await blog.$executeRaw`UPDATE \`Post\` SET \`updatedAt\` = ${new Date(
      Date.now() - 16 * 24 * 60 * 60 * 1000,
    )} WHERE \`id\` = ${stalePost.id}`

    // SEO 齐全的草稿：不计入 missingSeo
    await createPost(cookie, {
      title: 'SEO Ready Draft',
      slug: 'seo-ready-draft',
      seoTitle: 'SEO 标题',
      seoDescription: 'SEO 描述内容',
    })

    const dashboard = await request(app).get('/api/v1/admin/blog/dashboard').set('Cookie', cookie)
    expect(dashboard.status).toBe(200)
    const data = dashboard.body.data as {
      continueWriting: Array<{
        id: string
        wordCount: number
        status: string
        editAt: string | null
      }>
      recentPublished: Array<{ id: string; slug: string; publishedAt: string | null }>
      seriesProgress: Array<{
        slug: string
        total: number
        publishedCount: number
        publishedOrders: number[]
        nextSequentialOrder: number
        missingOrders: number[]
        writingOrders: Array<{ order: number; title: string; id: string }>
      }>
      draftHealth: { stale: number; missingSeo: number; unpublished: number }
      weeklyStats: { postsStarted: number; postsPublished: number; wordsWritten: number }
    }

    // 继续写作：草稿按更新时间倒序，wordCount = content 长度估算
    const continueItem = data.continueWriting.find((item) => item.id === draftPost.id)
    expect(continueItem).toBeDefined()
    expect(continueItem?.wordCount).toBe('# 第三篇正文内容'.length)
    expect(continueItem?.status).toBe('DRAFT')
    expect(data.continueWriting.every((item) => item.status === 'DRAFT')).toBe(true)

    // 最近发布
    expect(data.recentPublished.some((item) => item.id === publishedPost.id)).toBe(true)
    expect(data.recentPublished[0]?.publishedAt).not.toBeNull()

    // 系列进度：已发布 [1]、写作中 [1 的自动译稿, 3] → next=4（max+1）、缺失 [2]。
    // BLOG-TRANSLATION 同步（人工查验 #7）：zh 发布自动开出 en-US 译稿草稿，
    // 其系列归属（order 1）随原文复制——占用即待办（翻译第一篇），语义正确。
    const series = data.seriesProgress.find((item) => item.slug === 'server-series')
    expect(series).toBeDefined()
    expect(series?.total).toBe(5)
    expect(series?.publishedCount).toBe(1)
    expect(series?.publishedOrders).toEqual([1])
    expect(series?.nextSequentialOrder).toBe(4)
    expect(series?.missingOrders).toEqual([2])
    expect(
      series?.writingOrders.map(({ order, title }: { order: number; title: string }) => ({
        order,
        title,
      })),
    ).toEqual([
      { order: 1, title: '第一篇：安装' },
      { order: 3, title: '第三篇：调优' },
    ])

    // 草稿健康度：4 个 DRAFT（含自动译稿），1 个 stale（译稿为新建不陈旧），3 个缺 SEO
    expect(data.draftHealth.unpublished).toBe(4)
    expect(data.draftHealth.stale).toBe(1)
    expect(data.draftHealth.missingSeo).toBe(3)

    // weeklyStats：本周新建 5 篇（含自动译稿）、发布 1 篇；stalePost 的 updatedAt 已回拨 16 天，
    // 字数只计本周更新的 4 篇（approximateWordCount：CJK 字符 + latin 词×1.6）
    //   publishedPost '# 第一篇正文' → 5；自动译稿拷贝同内容 → 5；
    //   draftPost '# 第三篇正文内容' → 7；其余空内容 → 0
    expect(data.weeklyStats.postsStarted).toBe(5)
    expect(data.weeklyStats.postsPublished).toBe(1)
    expect(data.weeklyStats.wordsWritten).toBe(17)
  })

  it('seriesProgress：已占用 2-5 → 下一篇 6、缺失 [1]（Audit #2 语义）', async () => {
    const cookie = await loginAdmin('13822221008')

    await request(app)
      .post('/api/v1/admin/blog/series')
      .set('Cookie', cookie)
      .send({ title: '缺口系列', slug: 'gap-series', total: 7 })

    for (const order of [2, 3, 4, 5]) {
      const created = await createPost(cookie, {
        title: `缺口系列 ${order}`,
        slug: `gap-post-${order}`,
        seriesSlug: 'gap-series',
        seriesOrder: order,
      })
      if (order === 5) continue
      await request(app)
        .post(`/api/v1/admin/blog/posts/${created.id}/publish`)
        .set('Cookie', cookie)
    }

    const dashboard = await request(app).get('/api/v1/admin/blog/dashboard').set('Cookie', cookie)
    const series = (
      dashboard.body.data as {
        seriesProgress: Array<{
          slug: string
          publishedOrders: number[]
          nextSequentialOrder: number
          missingOrders: number[]
        }>
      }
    ).seriesProgress.find((item) => item.slug === 'gap-series')
    expect(series?.publishedOrders).toEqual([2, 3, 4])
    expect(series?.nextSequentialOrder).toBe(6)
    expect(series?.missingOrders).toEqual([1])
  })

  it('匿名访问 → 401', async () => {
    const anonymous = await request(app).get('/api/v1/admin/blog/dashboard')
    expect(anonymous.status).toBe(401)
  })
})

describe('乐观锁（expectedUpdatedAt）', () => {
  it('匹配 → 200；过期 → 409 并返回 serverPost；缺省 → 兼容旧行为', async () => {
    const cookie = await loginAdmin('13822221002')
    const post = await createPost(cookie, { slug: 'optimistic-lock-post', content: '# v0' })
    const staleUpdatedAt = post.updatedAt

    // 匹配的 expectedUpdatedAt → 成功
    const ok = await request(app)
      .patch(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
      .send({ content: '# v1', expectedUpdatedAt: staleUpdatedAt })
    expect(ok.status).toBe(200)
    expect((ok.body.data as { content: string }).content).toBe('# v1')

    // 用过期时间再次提交 → 409，error.details 携带最新 serverPost
    const conflict = await request(app)
      .patch(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
      .send({ content: '# v2', expectedUpdatedAt: staleUpdatedAt })
    expect(conflict.status).toBe(409)
    const details = conflict.body.error.details as {
      serverPost: { id: string; content: string }
      reason: string
    }
    expect(details.reason).toBe('conflict')
    expect(details.serverPost.id).toBe(post.id)
    expect(details.serverPost.content).toBe('# v1')

    // 不带 expectedUpdatedAt → 直接成功（向后兼容）
    const legacy = await request(app)
      .patch(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
      .send({ content: '# v3' })
    expect(legacy.status).toBe(200)

    // 非法 ISO → 400
    const invalid = await request(app)
      .patch(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
      .send({ content: '# v4', expectedUpdatedAt: 'not-a-date' })
    expect(invalid.status).toBe(400)
  })
})

describe('slug 建议', () => {
  it('中英混合技术标题：词表映射优先，拼音仅限短碎片（Audit #3 验收样例）', async () => {
    const cookie = await loginAdmin('13822221003')

    const suggest = await request(app)
      .get('/api/v1/admin/blog/slug-suggest')
      .query({ title: 'Ubuntu服务器部署Nginx完整教程', locale: 'zh-CN' })
      .set('Cookie', cookie)
    expect(suggest.status).toBe(200)
    const suggestions = (
      suggest.body.data as {
        suggestions: Array<{ slug: string; available: boolean; source: string }>
      }
    ).suggestions
    expect(suggestions.length).toBe(3)
    // 候选一：词表映射 + 英文词按原顺序（≤48 字符、无整句拼音）
    expect(suggestions[0]?.slug).toBe('ubuntu-server-deploy-nginx-full-tutorial')
    expect(suggestions[0]?.source).toBe('pinyin')
    for (const item of suggestions) {
      expect(item.slug.length).toBeLessThanOrEqual(48)
      expect(item.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    }
    expect(suggestions.every((item) => item.available)).toBe(true)
    // 关键词覆盖：server / nginx / tutorial 均在首个候选中
    expect(suggestions[0]?.slug).toContain('server')
    expect(suggestions[0]?.slug).toContain('nginx')
    expect(suggestions[0]?.slug).toContain('tutorial')

    // 占用第一个候选 → available 翻转
    await createPost(cookie, { slug: 'ubuntu-server-deploy-nginx-full-tutorial' })
    const again = await request(app)
      .get('/api/v1/admin/blog/slug-suggest')
      .query({ title: 'Ubuntu服务器部署Nginx完整教程' })
      .set('Cookie', cookie)
    const second = (again.body.data as { suggestions: Array<{ slug: string; available: boolean }> })
      .suggestions
    expect(second[0]?.available).toBe(false)
    expect(second[1]?.available).toBe(true)
  })

  it('「从零」类虚词保留在候选一、候选二去虚词；未命中词表短片段取全拼', async () => {
    const cookie = await loginAdmin('13822221009')

    const suggest = await request(app)
      .get('/api/v1/admin/blog/slug-suggest')
      .query({ title: '从零搭建个人服务器', locale: 'zh-CN' })
      .set('Cookie', cookie)
    const suggestions = (
      suggest.body.data as { suggestions: Array<{ slug: string; source: string }> }
    ).suggestions
    // 候选一：from-scratch-build-geren-server（个人 未命中词表 → 全拼整段）
    expect(suggestions[0]?.slug).toBe('from-scratch-build-geren-server')
    expect(suggestions[0]?.slug.length).toBeLessThanOrEqual(48)
    // 候选二：去掉 from-scratch 虚词
    expect(suggestions[1]?.slug).toBe('build-geren-server')
    expect(suggestions.some((item) => !item.slug.includes('from-scratch'))).toBe(true)
  })

  it('英文标题 → 英文词候选；空结果回退 post-<yyyymmdd>', async () => {
    const cookie = await loginAdmin('13822221004')

    const english = await request(app)
      .get('/api/v1/admin/blog/slug-suggest')
      .query({ title: 'MySQL Performance Guide', locale: 'en-US' })
      .set('Cookie', cookie)
    const enSuggestions = (
      english.body.data as { suggestions: Array<{ slug: string; source: string }> }
    ).suggestions
    expect(enSuggestions[0]?.slug).toBe('mysql-performance-guide')
    expect(enSuggestions[0]?.source).toBe('en')
    expect(enSuggestions.length).toBe(3)

    const fallback = await request(app)
      .get('/api/v1/admin/blog/slug-suggest')
      .query({ title: '！！！？？？' })
      .set('Cookie', cookie)
    const fallbackSuggestions = (
      fallback.body.data as { suggestions: Array<{ slug: string; source: string }> }
    ).suggestions
    expect(fallbackSuggestions.length).toBe(1)
    expect(fallbackSuggestions[0]?.slug).toMatch(/^post-\d{8}$/)
    expect(fallbackSuggestions[0]?.source).toBe('fallback')
  })
})

describe('发布预检（只读）', () => {
  it('输出 error/warning/ok 三级检查，且不修改数据', async () => {
    const cookie = await loginAdmin('13822221005')

    const other = await createPost(cookie, { title: '占用 slug', slug: 'taken-slug' })
    expect(other.id).toBeTruthy()

    const post = await createPost(cookie, {
      slug: 'preflight-post',
      description: '太短',
      content:
        '# 一级标题\n\n![](http://img.example/a.png)\n\n[空链接]()\n\n### 三级标题\n\n![有 alt](http://img.example/b.png)',
    })

    const preflight = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/preflight`)
      .set('Cookie', cookie)
    expect(preflight.status).toBe(200)
    const checks = (
      preflight.body.data as { checks: Array<{ id: string; severity: string; detail: string }> }
    ).checks
    const byId = new Map(checks.map((check) => [check.id, check]))

    expect(byId.get('title')?.severity).toBe('ok')
    expect(byId.get('description')?.severity).toBe('error')
    expect(byId.get('category')?.severity).toBe('warning')
    expect(byId.get('tags')?.severity).toBe('warning')
    expect(byId.get('image-alt')?.severity).toBe('warning')
    expect(byId.get('image-alt')?.detail).toContain('1 张图片缺少 alt')
    expect(byId.get('empty-link')?.severity).toBe('error')
    expect(byId.get('heading-level')?.severity).toBe('warning')
    expect(byId.get('cover-og')?.severity).toBe('ok')

    // slug 当前可用 → ok；候选 slug 查重：占用 → error，未占用 → ok（改 slug 先预检不落库）
    expect(byId.get('slug')?.severity).toBe('ok')
    const clash = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/preflight`)
      .set('Cookie', cookie)
      .send({ slug: 'taken-slug' })
    const clashChecks = (clash.body.data as { checks: Array<{ id: string; severity: string }> })
      .checks
    expect(clashChecks.find((check) => check.id === 'slug')?.severity).toBe('error')
    const fresh = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/preflight`)
      .set('Cookie', cookie)
      .send({ slug: 'fresh-candidate-slug' })
    expect(
      (fresh.body.data as { checks: Array<{ id: string; severity: string }> }).checks.find(
        (check) => check.id === 'slug',
      )?.severity,
    ).toBe('ok')
    // 预检不落库：文章 slug 未被候选值覆盖
    const detailAfter = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
    expect((detailAfter.body.data as { slug: string }).slug).toBe('preflight-post')

    // 预检是只读操作：正文与描述不被改动
    const detail = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
    expect((detail.body.data as { description: string | null }).description).toBe('太短')

    // 不存在的文章 → 404
    const missing = await request(app)
      .post('/api/v1/admin/blog/posts/nonexistent/preflight')
      .set('Cookie', cookie)
    expect(missing.status).toBe(404)
  })
})

describe('未保存草稿预览（POST /posts/:id/preview/body）', () => {
  let previewServer: Server | null = null
  const received: string[] = []

  afterAll(async () => {
    await new Promise<void>((resolve) => previewServer?.close(() => resolve()))
  })

  it('以 body.content（而非已保存内容）走 Blog 渲染管线；未配置时 503', async () => {
    const cookie = await loginAdmin('13822221006')
    const post = await createPost(cookie, { slug: 'preview-body-post', content: '# 已保存内容' })

    // 未配置预览端点 → 503
    const unconfigured = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/preview/body`)
      .set('Cookie', cookie)
      .send({ content: '# 未保存草稿内容' })
    expect(unconfigured.status).toBe(503)

    previewServer = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString()
      })
      req.on('end', () => {
        received.push((JSON.parse(body) as { content: string }).content)
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            html: '<h2>未保存草稿内容</h2>',
            toc: [],
            readingMinutes: 1,
            hasMath: false,
            hasMermaid: false,
          }),
        )
      })
    })
    await new Promise<void>((resolve) => previewServer?.listen(0, '127.0.0.1', resolve))
    const port = (previewServer.address() as { port: number }).port

    process.env.BLOG_PREVIEW_API = `http://127.0.0.1:${port}/api/preview`
    process.env.BLOG_PREVIEW_TOKEN = 'authoring-preview-token'
    resetEnvCacheForTest()

    const preview = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/preview/body`)
      .set('Cookie', cookie)
      .send({ content: '# 未保存草稿内容' })
    expect(preview.status).toBe(200)
    expect((preview.body.data as { html: string }).html).toContain('未保存草稿内容')
    expect(received.at(-1)).toBe('# 未保存草稿内容')

    // 文章不存在 → 404
    const missing = await request(app)
      .post('/api/v1/admin/blog/posts/nonexistent/preview/body')
      .set('Cookie', cookie)
      .send({ content: '# x' })
    expect(missing.status).toBe(404)
  })
})

describe('AI 能力状态', () => {
  it('未配置 Provider 时恒为本地建议', async () => {
    const cookie = await loginAdmin('13822221007')
    const status = await request(app).get('/api/v1/admin/blog/ai/status').set('Cookie', cookie)
    expect(status.status).toBe(200)
    const data = status.body.data as { enabled: boolean; capabilities: string[]; note: string }
    expect(data.enabled).toBe(false)
    expect(data.capabilities.length).toBeGreaterThan(0)
    expect(data.note).toContain('未配置 AI Provider')
  })
})
