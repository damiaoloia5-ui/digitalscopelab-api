import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { loginAndGetCookie } from './helpers'

/**
 * Blog 互动层契约（BLOG-INTERACTIVITY 2026-10-01）：
 * 评论（两级嵌套+审核制+限流）+ 留言板（全站级）+ 公告（时间范围）。
 */

const app = createApp()
const blog = getBlogPrisma()

async function resetInteractivity(): Promise<void> {
  await blog.comment.deleteMany()
  await blog.guestbookEntry.deleteMany()
  await blog.announcement.deleteMany()
}

async function createPublishedPost(slug: string): Promise<string> {
  const category = await blog.category.upsert({
    where: { slug: 'engineering' },
    create: { name: 'Engineering', slug: 'engineering' },
    update: {},
  })
  const post = await blog.post.upsert({
    where: { locale_slug: { locale: 'zh-CN', slug } },
    create: {
      slug,
      title: `测试文章 ${slug}`,
      locale: 'zh-CN',
      status: 'PUBLISHED',
      publishedAt: new Date(),
      categoryId: category.id,
      content: '# 内容',
    },
    update: { status: 'PUBLISHED' },
  })
  return post.id
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetInteractivity()
  await resetPlatform()
  process.env.BLOG_PREVIEW_API = ''
  process.env.BLOG_PREVIEW_TOKEN = ''
  resetEnvCacheForTest()
})

async function loginAdmin(_app: unknown, phone: string): Promise<string> {
  const cookie = await loginAndGetCookie(app, phone)
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  return cookie
}

async function resetPlatform(): Promise<void> {
  await prisma.adminActionLog.deleteMany()
  await prisma.session.deleteMany()
  await prisma.verificationCode.deleteMany()
  await prisma.authIdentity.deleteMany()
  await prisma.user.deleteMany()
}

describe('评论（文章级）', () => {
  it('发评论 → PENDING 待审 → 公开端不显示', async () => {
    await createPublishedPost('comment-test')

    const res = await request(app)
      .post('/api/v1/blog/posts/comment-test/comments')
      .send({ authorName: '张三', authorEmail: 'z@test.com', content: '好文章！' })
    if (res.status !== 200) console.log('POST comments resp:', JSON.stringify(res.body))
    expect(res.status).toBe(200)

    const list = await request(app).get('/api/v1/blog/posts/comment-test/comments')
    expect(list.status).toBe(200)
    expect(list.body.data).toEqual([])
  })

  it('管理员批准后公开端显示；支持两级嵌套', async () => {
    const cookie = await loginAdmin(app, '13822221001')
    const postId = await createPublishedPost('nested-test')

    const top = await request(app)
      .post('/api/v1/blog/posts/nested-test/comments')
      .send({ authorName: '李四', content: '顶级评论' })
    const topId = top.body.data.id

    // 回复顶级评论
    await request(app)
      .post('/api/v1/blog/posts/nested-test/comments')
      .send({ authorName: '王五', content: '回复李四', parentCommentId: topId })

    // 批准两条
    const adminList = await request(app)
      .get('/api/v1/admin/blog/comments?status=PENDING')
      .set('Cookie', cookie)
    expect(adminList.body.data.total).toBe(2)
    for (const item of adminList.body.data.items) {
      const approve = await request(app)
        .post(`/api/v1/admin/blog/comments/${item.id}/moderate`)
        .set('Cookie', cookie)
        .send({ action: 'approve' })
      expect(approve.status).toBe(200)
    }

    // 公开端：嵌套结构
    const publicList = await request(app).get('/api/v1/blog/posts/nested-test/comments')
    const comments = publicList.body.data
    expect(comments).toHaveLength(1)
    expect(comments[0].authorName).toBe('李四')
    expect(comments[0].replies).toHaveLength(1)
    expect(comments[0].replies[0].authorName).toBe('王五')

    void postId
  })

  it('博主回复自动 APPROVED 且带标记', async () => {
    const cookie = await loginAdmin(app, '13822221002')
    await createPublishedPost('admin-reply-test')

    const comment = await request(app)
      .post('/api/v1/blog/posts/admin-reply-test/comments')
      .send({ authorName: '读者', content: '请问有源码吗？' })
    const commentId = comment.body.data.id

    await request(app)
      .post(`/api/v1/admin/blog/comments/${commentId}/moderate`)
      .set('Cookie', cookie)
      .send({ action: 'approve' })

    const reply = await request(app)
      .post(`/api/v1/admin/blog/comments/${commentId}/reply`)
      .set('Cookie', cookie)
      .send({ content: '源码在 GitHub，链接见文末。' })
    expect(reply.status).toBe(200)

    const list = await request(app).get('/api/v1/blog/posts/admin-reply-test/comments')
    const top = list.body.data[0]
    expect(top.replies).toHaveLength(1)
    expect(top.replies[0].isAdminReply).toBe(true)
    expect(top.replies[0].authorName).toBe('博主')
  })
})

describe('留言板（全站级）', () => {
  it('写留言→待审→批准→展示', async () => {
    const cookie = await loginAdmin(app, '13822221003')

    const write = await request(app)
      .post('/api/v1/blog/guestbook')
      .send({ authorName: '访客甲', content: '站点不错！' })
    expect(write.status).toBe(200)

    const before = await request(app).get('/api/v1/blog/guestbook')
    expect(before.body.data.total).toBe(0)

    const adminList = await request(app)
      .get('/api/v1/admin/blog/guestbook?status=PENDING')
      .set('Cookie', cookie)
    expect(adminList.body.data.total).toBe(1)

    await request(app)
      .post(`/api/v1/admin/blog/guestbook/${adminList.body.data.items[0].id}/moderate`)
      .set('Cookie', cookie)
      .send({ action: 'approve' })

    const after = await request(app).get('/api/v1/blog/guestbook')
    expect(after.body.data.total).toBe(1)
    expect(after.body.data.items[0].authorName).toBe('访客甲')
  })
})

describe('公告', () => {
  it('创建→公开端活跃→停用→不显示', async () => {
    const cookie = await loginAdmin(app, '13822221004')

    await request(app)
      .post('/api/v1/admin/blog/announcements')
      .set('Cookie', cookie)
      .send({ title: '新功能上线', content: '评论功能已开放', level: 'UPDATE' })

    const active = await request(app).get('/api/v1/blog/announcements/active')
    expect(active.status).toBe(200)
    expect(active.body.data.title).toBe('新功能上线')
    expect(active.body.data.level).toBe('UPDATE')

    // 停用
    const list = await request(app).get('/api/v1/admin/blog/announcements').set('Cookie', cookie)
    const id = list.body.data.items[0].id
    await request(app)
      .patch(`/api/v1/admin/blog/announcements/${id}`)
      .set('Cookie', cookie)
      .send({ isActive: false })

    const inactive = await request(app).get('/api/v1/blog/announcements/active')
    expect(inactive.body.data).toBeNull()
  })
})
