import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Blog 双语译稿契约（BLOG-TRANSLATION）：
 * 一篇博客 = 中文形态 + 英文形态（translationGroupId 关联、同 slug 双 locale），
 * 中文发布后一键复制出 en-US DRAFT 译稿供人工翻译，杜绝机器假翻译直接上线。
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
  translationGroupId: string | null
}

async function createPost(cookie: string, input: Record<string, unknown>): Promise<CreatedPost> {
  const created = await request(app)
    .post('/api/v1/admin/blog/posts')
    .set('Cookie', cookie)
    .send({ title: '译稿测试文章', ...input })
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

describe('双语译稿', () => {
  it('中文发布后创建英文译稿：同 slug / 同组 / DRAFT / 元数据复制', async () => {
    const cookie = await loginAdmin('13822221001')

    await request(app)
      .post('/api/v1/admin/blog/series')
      .set('Cookie', cookie)
      .send({ title: '译稿系列', slug: 'translation-series', total: 3 })

    const source = await createPost(cookie, {
      slug: 'bilingual-post',
      locale: 'zh-CN',
      content: '# 中文正文',
      description: '中文摘要',
      // taxonomy slugify 仅处理 ASCII（中文归一为空 slug 会互相碰撞），
      // 这里用 ASCII 名称，等价于 taxonomy 端点落库的真实形态
      categoryName: 'Engineering',
      tagNames: ['architecture', 'release'],
      seriesSlug: 'translation-series',
      seriesOrder: 2,
      version: '1.2.0',
      milestone: 'v1.2',
      releaseUrl: 'https://github.com/example/repo/releases/tag/v1.2.0',
    })

    const translated = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'en-US' })

    expect(translated.status).toBe(200)
    const draft = translated.body.data as {
      id: string
      slug: string
      locale: string
      status: string
      pinned: boolean
      content: string
      category: { name: string } | null
      tags: string[]
      seriesSlug: string | null
      seriesOrder: number | null
      version: string | null
      translationGroupId: string | null
    }
    expect(draft.id).not.toBe(source.id)
    expect(draft.slug).toBe('bilingual-post')
    expect(draft.locale).toBe('en-US')
    expect(draft.status).toBe('DRAFT')
    expect(draft.pinned).toBe(false)
    expect(draft.content).toBe('# 中文正文')
    expect(draft.category?.name).toBe('Engineering')
    expect(draft.tags).toEqual(['architecture', 'release'])
    expect(draft.seriesSlug).toBe('translation-series')
    expect(draft.seriesOrder).toBe(2)
    expect(draft.version).toBe('1.2.0')
    expect(draft.translationGroupId).toBeTruthy()

    // 源文章回填同一 translationGroupId（写侧权威链接）
    const sourceAfter = await request(app)
      .get(`/api/v1/admin/blog/posts/${source.id}`)
      .set('Cookie', cookie)
    expect(sourceAfter.status).toBe(200)
    expect(sourceAfter.body.data.translationGroupId).toBe(draft.translationGroupId)
  })

  it('同一译文语言只允许一份：重复创建 → 409', async () => {
    const cookie = await loginAdmin('13822221001')
    const source = await createPost(cookie, { slug: 'dup-translate', locale: 'zh-CN' })

    const first = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'en-US' })
    expect(first.status).toBe(200)

    // 从源文章再次创建，或从译稿反向创建，均应命中同组冲突
    const second = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'en-US' })
    expect(second.status).toBe(409)

    const draftId = (first.body.data as { id: string }).id
    const reverse = await request(app)
      .post(`/api/v1/admin/blog/posts/${draftId}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'zh-CN' })
    expect(reverse.status).toBe(409)
  })

  it('目标语言与原文相同 → 400', async () => {
    const cookie = await loginAdmin('13822221001')
    const source = await createPost(cookie, { slug: 'same-locale', locale: 'zh-CN' })

    const res = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'zh-CN' })
    expect(res.status).toBe(400)
  })

  it('slug 已被目标语言其他文章占用 → 409', async () => {
    const cookie = await loginAdmin('13822221001')
    await createPost(cookie, { slug: 'clash-slug', locale: 'en-US' })
    const source = await createPost(cookie, { slug: 'clash-slug', locale: 'zh-CN' })

    const res = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'en-US' })
    expect(res.status).toBe(409)
  })

  it('同 slug 双 locale 直接建稿不再互斥；zh 发布自动同步译稿并走完整发布链路', async () => {
    const cookie = await loginAdmin('13822221001')

    // 旧全局 slug 唯一已放宽为 (locale, slug)：同 slug 的 zh / en 各自可建
    const zhPost = await createPost(cookie, { slug: 'paired-slug', locale: 'zh-CN' })
    const enPost = await createPost(cookie, { slug: 'paired-slug', locale: 'en-US' })
    expect(zhPost.id).not.toBe(enPost.id)

    // BLOG-TRANSLATION 同步（人工查验 #7）：中文发布即自动开出英文译稿草稿
    const source = await createPost(cookie, { slug: 'lifecycle', locale: 'zh-CN', content: '正文' })
    const publishedZh = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/publish`)
      .set('Cookie', cookie)
    expect(publishedZh.status).toBe(200)

    // 自动译稿已存在：同 slug、en-US、DRAFT、与源同组
    const autoDraftRow = await blog.post.findFirst({
      where: { slug: 'lifecycle', locale: 'en-US' },
    })
    expect(autoDraftRow).not.toBeNull()
    expect(autoDraftRow?.status).toBe('DRAFT')
    expect(autoDraftRow?.translationGroupId).not.toBeNull()
    const draft = {
      id: autoDraftRow?.id as string,
      updatedAt: (autoDraftRow?.updatedAt as Date).toISOString(),
      translationGroupId: autoDraftRow?.translationGroupId as string | null,
    }

    // 自动同步后再手动创建 → 409（同一译文语言只允许一份）
    const manualAfterAuto = await request(app)
      .post(`/api/v1/admin/blog/posts/${source.id}/translations`)
      .set('Cookie', cookie)
      .send({ targetLocale: 'en-US' })
    expect(manualAfterAuto.status).toBe(409)

    // 译稿走正常编辑（人工翻译）+ 发布链路
    const edited = await request(app)
      .patch(`/api/v1/admin/blog/posts/${draft.id}`)
      .set('Cookie', cookie)
      .send({
        title: 'English Title',
        content: '# English body',
        expectedUpdatedAt: draft.updatedAt,
      })
    expect(edited.status).toBe(200)

    const published = await request(app)
      .post(`/api/v1/admin/blog/posts/${draft.id}/publish`)
      .set('Cookie', cookie)
    expect(published.status).toBe(200)
    expect(published.body.data.status).toBe('PUBLISHED')

    // 双语形态均已发布：公开端按 locale 过滤后同 slug 对照成立
    const zhRow = await blog.post.findUnique({ where: { id: source.id } })
    const enRow = await blog.post.findUnique({ where: { id: draft.id } })
    expect(zhRow?.status).toBe('PUBLISHED')
    expect(enRow?.status).toBe('PUBLISHED')
    expect(zhRow?.slug).toBe(enRow?.slug)
    expect(zhRow?.translationGroupId).toBe(draft.translationGroupId)
    expect(enRow?.translationGroupId).toBe(draft.translationGroupId)
  })
})
