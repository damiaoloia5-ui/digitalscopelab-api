import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { loginAndGetCookie } from './helpers'

/**
 * Blog Authoring v1：Revision 历史（列表/详情/恢复/diff）与自动存档节流。
 */

const app = createApp()
const blog = getBlogPrisma()

async function resetDatabase(): Promise<void> {
  await prisma.adminActionLog.deleteMany()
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

async function createPost(cookie: string, input: Record<string, unknown>) {
  const created = await request(app)
    .post('/api/v1/admin/blog/posts')
    .set('Cookie', cookie)
    .send({ title: 'Revision 测试文章', ...input })
  expect(created.status).toBe(200)
  return created.body.data as { id: string }
}

async function patchContent(cookie: string, id: string, content: string) {
  const patched = await request(app)
    .patch(`/api/v1/admin/blog/posts/${id}`)
    .set('Cookie', cookie)
    .send({ content })
  expect(patched.status).toBe(200)
  return patched.body.data as { id: string; content: string; status: string }
}

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

describe('自动存档（autosave 节流）', () => {
  it('内容实质变化且距上一条 autosave 超 5 分钟才落档', async () => {
    const cookie = await loginAdmin('13822221101')
    const post = await createPost(cookie, { slug: 'autosave-post', content: '# v0' })

    // 第一次内容变化 → autosave
    await patchContent(cookie, post.id, '# v1')
    expect(await blog.revision.count({ where: { postId: post.id, note: 'autosave' } })).toBe(1)

    // 5 分钟内的第二次变化 → 不再落档
    await patchContent(cookie, post.id, '# v2')
    expect(await blog.revision.count({ where: { postId: post.id, note: 'autosave' } })).toBe(1)

    // 回拨上一条 autosave 6 分钟 → 再次落档
    const last = await blog.revision.findFirst({
      where: { postId: post.id, note: 'autosave' },
      orderBy: { createdAt: 'desc' },
    })
    expect(last).not.toBeNull()
    await blog.$executeRaw`UPDATE \`Revision\` SET \`createdAt\` = ${new Date(
      Date.now() - 6 * 60 * 1000,
    )} WHERE \`id\` = ${last?.id}`
    await patchContent(cookie, post.id, '# v3')
    expect(await blog.revision.count({ where: { postId: post.id, note: 'autosave' } })).toBe(2)

    // 内容无实质变化（元数据更新）→ 不落档
    const before = await blog.revision.count({ where: { postId: post.id } })
    await request(app)
      .patch(`/api/v1/admin/blog/posts/${post.id}`)
      .set('Cookie', cookie)
      .send({ title: 'Revision 测试文章（改名）' })
    expect(await blog.revision.count({ where: { postId: post.id } })).toBe(before)
  })
})

describe('Revision 列表 / 详情 / 恢复 / diff', () => {
  it('restore 恢复工作内容但不改变 PUBLISHED 状态，并写 note=restore + 审计', async () => {
    const cookie = await loginAdmin('13822221102')
    const post = await createPost(cookie, { slug: 'restore-post', content: '# 线上版本 v1' })

    // 发布 → publish-snapshot
    const published = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/publish`)
      .set('Cookie', cookie)
    expect(published.status).toBe(200)

    // 等待跨毫秒边界，确保 autosave 与 publish-snapshot 的 createdAt 严格递增
    await new Promise((resolve) => setTimeout(resolve, 25))

    // 继续编辑（autosave v2）
    await patchContent(cookie, post.id, '# 草稿版本 v2')

    // 列表：按时间倒序，autosave 在最前；含摘要字段
    const list = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}/revisions`)
      .set('Cookie', cookie)
    expect(list.status).toBe(200)
    const items = (
      list.body.data as {
        items: Array<{ id: string; note: string; contentLength: number; contentHead: string }>
      }
    ).items
    expect(items.length).toBe(2)
    expect(items[0]?.note).toBe('autosave')
    expect(items[0]?.contentHead).toContain('草稿版本 v2')
    expect(items[0]?.contentLength).toBe('# 草稿版本 v2'.length)
    expect(items[1]?.note).toBe('publish-snapshot')

    // 详情：返回完整内容
    const detail = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}/revisions/${items[1]?.id}`)
      .set('Cookie', cookie)
    expect(detail.status).toBe(200)
    expect((detail.body.data as { content: string }).content).toBe('# 线上版本 v1')

    // 恢复 publish-snapshot：工作内容回到 v1，但状态保持 PUBLISHED
    const restore = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/revisions/${items[1]?.id}/restore`)
      .set('Cookie', cookie)
    expect(restore.status).toBe(200)
    const restored = restore.body.data as { content: string; status: string }
    expect(restored.content).toBe('# 线上版本 v1')
    expect(restored.status).toBe('PUBLISHED')

    // note='restore' 的新 Revision + 审计
    expect(await blog.revision.count({ where: { postId: post.id, note: 'restore' } })).toBe(1)
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const actions = (logs.body.data.items as Array<{ action: string; product: string }>)
      .filter((item) => item.product === 'blog')
      .map((item) => item.action)
    expect(actions).toContain('blog.post.restore')
  })

  it('diff 输出行级 add/del/ctx（自实现 LCS）', async () => {
    const cookie = await loginAdmin('13822221103')
    const post = await createPost(cookie, { slug: 'diff-post', content: '# 差异测试' })

    const first = await blog.revision.create({
      data: {
        postId: post.id,
        note: 'manual',
        content: '第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行\n第九行\n第十行',
      },
    })
    const second = await blog.revision.create({
      data: {
        postId: post.id,
        note: 'manual',
        content:
          '第一行\n第二行（修改）\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行\n第九行\n第十行\n新增一行',
      },
    })

    const diff = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}/revisions/diff`)
      .query({ from: first.id, to: second.id })
      .set('Cookie', cookie)
    expect(diff.status).toBe(200)
    const data = diff.body.data as {
      from: { id: string; contentLength: number }
      to: { id: string; contentLength: number }
      diff: Array<{ type: string; fromLine: number | null; toLine: number | null; text: string }>
    }
    expect(data.from.id).toBe(first.id)
    expect(data.to.id).toBe(second.id)
    expect(data.from.contentLength).toBe(first.content.length)

    const types = data.diff.map((line) => line.type)
    expect(types).toContain('del')
    expect(types).toContain('add')
    expect(types).toContain('ctx')

    // 第二行被改写 → del 旧行 + add 新行；行号 1 起始
    const del = data.diff.find((line) => line.type === 'del')
    expect(del?.text).toBe('第二行')
    expect(del?.fromLine).toBe(2)
    expect(del?.toLine).toBeNull()
    const add = data.diff.find((line) => line.type === 'add')
    expect(add?.text).toBe('第二行（修改）')
    expect(add?.toLine).toBe(2)
    expect(add?.fromLine).toBeNull()

    // 上下文裁剪：变更只发生在第 2 行与第 11 行，中间第 5-8 行远离变更被裁掉
    expect(data.diff.some((line) => line.type === 'ctx' && line.text === '第四行')).toBe(true)
    expect(data.diff.some((line) => line.type === 'ctx' && line.text === '第七行')).toBe(false)

    // from/to 不属于该文章 → 404
    const missing = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}/revisions/diff`)
      .query({ from: 'nonexistent', to: second.id })
      .set('Cookie', cookie)
    expect(missing.status).toBe(404)
  })

  it('不存在的文章/Revision → 404', async () => {
    const cookie = await loginAdmin('13822221104')
    const post = await createPost(cookie, { slug: 'missing-revision-post', content: '# x' })

    const list = await request(app)
      .get('/api/v1/admin/blog/posts/nonexistent/revisions')
      .set('Cookie', cookie)
    expect(list.status).toBe(404)

    const detail = await request(app)
      .get(`/api/v1/admin/blog/posts/${post.id}/revisions/nonexistent`)
      .set('Cookie', cookie)
    expect(detail.status).toBe(404)

    const restore = await request(app)
      .post(`/api/v1/admin/blog/posts/${post.id}/revisions/nonexistent/restore`)
      .set('Cookie', cookie)
    expect(restore.status).toBe(404)
  })
})
