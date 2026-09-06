import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { loginAndGetCookie } from './helpers'

/** Blog CMS 写侧契约（Ecosystem v1 / Phase 3，ADR-022）：鉴权、状态机、审计 */

const app = createApp()
const blog = getBlogPrisma()

async function resetDatabase(): Promise<void> {
  await prisma.adminActionLog.deleteMany()
  await prisma.siteConfig.deleteMany()
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.authIdentity.deleteMany()
  await prisma.user.deleteMany()

  await blog.revision.deleteMany()
  await blog.oldSlug.deleteMany()
  await blog.postTag.deleteMany()
  await blog.seriesItem.deleteMany()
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

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('Blog 管理端点鉴权', () => {
  it('匿名 → 401；普通用户 → 403', async () => {
    const anonymous = await request(app).get('/api/v1/admin/blog/overview')
    expect(anonymous.status).toBe(401)

    const userCookie = await loginAndGetCookie(app, '13822220201')
    const forbidden = await request(app)
      .get('/api/v1/admin/blog/overview')
      .set('Cookie', userCookie)
    expect(forbidden.status).toBe(403)
  })
})

describe('Blog 文章生命周期：草稿 → 更新 → 发布 → 审计', () => {
  it('创建草稿（分类/标签 upsert）→ 更新 → 发布 → 下线，全程审计 product=blog', async () => {
    const cookie = await loginAdmin('13822220202')

    // 创建草稿
    const created = await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({
        title: '测试文章：MySQL 与 Prisma',
        slug: 'test-post-mysql-prisma',
        kind: 'ARTICLE',
        description: '一篇测试文章',
        content: '# 标题\n\n正文 **Markdown**。',
        categoryName: 'Database',
        tagNames: ['mysql', 'prisma'],
        locale: 'zh-CN',
      })
    expect(created.status).toBe(200)
    const post = created.body.data as {
      id: string
      slug: string
      status: string
      category: { slug: string } | null
      tags: string[]
    }
    expect(post.status).toBe('DRAFT')
    expect(post.slug).toBe('test-post-mysql-prisma')
    expect(post.category?.slug).toBe('database')
    expect(post.tags).toEqual(['mysql', 'prisma'])

    // 更新（改 slug → OldSlug 登记）
    const updated = await request(app)
      .patch(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
      .send({ slug: 'renamed-test-post', content: '# 新内容' })
    expect(updated.status).toBe(200)
    expect((updated.body.data as { slug: string }).slug).toBe('renamed-test-post')
    expect(await blog.oldSlug.count({ where: { postId: post.id } })).toBe(1)

    // 发布（快照 Revision + publishedAt；Authoring v1 起内容更新还会写 autosave 轻量历史）
    const published = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/publish`)
      .set('Cookie', cookie)
    expect(published.status).toBe(200)
    expect((published.body.data as { status: string }).status).toBe('PUBLISHED')
    expect(
      await blog.revision.count({ where: { postId: post.id, note: 'publish-snapshot' } }),
    ).toBe(1)

    // 重复发布 → 409
    const republish = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/publish`)
      .set('Cookie', cookie)
    expect(republish.status).toBe(409)

    // 下线 → DRAFT
    const unpublished = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/unpublish`)
      .set('Cookie', cookie)
    expect(unpublished.status).toBe(200)
    expect((unpublished.body.data as { status: string }).status).toBe('DRAFT')

    // 统一审计：全部 product=blog
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const items = logs.body.data.items as Array<{ product: string; action: string }>
    const blogActions = items.filter((item) => item.product === 'blog').map((item) => item.action)
    expect(blogActions).toContain('blog.post.create')
    expect(blogActions).toContain('blog.post.update')
    expect(blogActions).toContain('blog.post.publish')
    expect(blogActions).toContain('blog.post.unpublish')
  })

  it('slug 冲突 → 409；缺失标题 → 400', async () => {
    const cookie = await loginAdmin('13822220203')

    const first = await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({ title: 'Duplicate Slug' })
    expect(first.status).toBe(200)

    const dup = await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({ title: 'Duplicate Slug' })
    expect(dup.status).toBe(409)

    const invalid = await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({ kind: 'ARTICLE' })
    expect(invalid.status).toBe(400)
  })
})

describe('Blog 总览与分类体系', () => {
  it('总览计数与分类/标签管理', async () => {
    const cookie = await loginAdmin('13822220204')

    await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({ title: 'Overview Post', categoryName: 'Cat-A', tagNames: ['t1'] })

    const overview = await request(app).get('/api/v1/admin/blog/overview').set('Cookie', cookie)
    expect(overview.status).toBe(200)
    const data = overview.body.data as {
      posts: { total: number; draft: number }
      categories: number
      tags: number
    }
    expect(data.posts.total).toBe(1)
    expect(data.posts.draft).toBe(1)
    expect(data.categories).toBe(1)
    expect(data.tags).toBe(1)

    const taxonomy = await request(app).get('/api/v1/admin/blog/taxonomy').set('Cookie', cookie)
    expect(taxonomy.status).toBe(200)
    const categories = (
      taxonomy.body.data as { categories: Array<{ name: string; postCount: number }> }
    ).categories
    expect(categories[0]?.name).toBe('Cat-A')
    expect(categories[0]?.postCount).toBe(1)
  })

  it('系列管理：创建、总集数、不存在的系列报 400', async () => {
    const cookie = await loginAdmin('13822220205')

    const created = await request(app)
      .post('/api/v1/admin/blog/series')
      .set('Cookie', cookie)
      .send({ title: '从零搭建服务器', slug: 'server-from-scratch', total: 7 })
    expect(created.status).toBe(200)
    const series = (
      created.body.data as { items: Array<{ slug: string; total: number; publishedCount: number }> }
    ).items.find((entry) => entry.slug === 'server-from-scratch')
    expect(series?.total).toBe(7)

    const bad = await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({ title: 'Series Post', seriesSlug: 'bu-cun-zai' })
    expect(bad.status).toBe(400)
  })
})
