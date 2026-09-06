import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { resetEnvCacheForTest } from '../src/config/env'
import { prisma } from '../src/lib/prisma'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { getBlogPrisma } from '../src/modules/blog/blog.client'
import { MEDIA_UPLOAD_LIMIT_BYTES } from '../src/modules/blog/media.service'
import { loginAndGetCookie } from './helpers'

/**
 * Blog Authoring v1：Media 媒体库（上传安全 / 列表引用计数 / 删除保护 / 公读端）。
 * MEDIA_DIR 指向临时目录，测试结束清理。
 */

const mediaRoot = path.join(tmpdir(), `dsl-media-test-${randomUUID()}`)
process.env.MEDIA_DIR = mediaRoot
resetEnvCacheForTest()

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
  await blog.media.deleteMany()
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

afterAll(() => {
  rmSync(mediaRoot, { recursive: true, force: true })
})

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

/** 1x1 PNG（魔数 + IHDR 尺寸可解析） */
const PNG_BUFFER = Buffer.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a, // PNG 签名
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52, // IHDR
  0x00,
  0x00,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x01, // width=1 height=1（偏移 16/20）
  0x08,
  0x06,
  0x00,
  0x00,
  0x00,
  0x00,
  0x00,
  0x00,
  0x0a,
  0x49,
  0x44,
  0x41,
  0x54,
  0x78,
  0x9c,
  0x63,
  0x00,
  0x01,
  0x00,
  0x00,
  0x05,
  0x00,
  0x01,
  0x0d,
  0x0a,
  0x2d,
  0xb4, // IDAT CRC
  0x00,
  0x00,
  0x00,
  0x00,
  0x49,
  0x45,
  0x4e,
  0x44,
  0xae,
  0x42,
  0x60,
  0x82, // IEND
])

/** 2x3 GIF89a（魔数 + 逻辑屏幕尺寸） */
const GIF_BUFFER = Buffer.concat([
  Buffer.from('GIF89a', 'latin1'),
  Buffer.from([0x02, 0x00, 0x03, 0x00]),
  Buffer.alloc(16, 0),
])

/** JPEG（FFD8FF + APP0 + SOF0: 高 100 宽 200） */
const JPEG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x01, 0x01, 0x11,
  0x00, 0xff, 0xd9,
])

interface UploadedMedia {
  id: string
  fileName: string
  url: string
  mimeType: string
  width: number | null
  height: number | null
  size: number
  refCount: number
  duplicate: boolean
}

async function upload(cookie: string, buffer: Buffer, fileName: string): Promise<request.Response> {
  return request(app)
    .post('/api/v1/admin/blog/media')
    .set('Cookie', cookie)
    .attach('file', buffer, fileName)
}

describe('媒体上传安全', () => {
  it('PNG 上传成功（魔数/尺寸/hash 去重提示）；公读端可访问', async () => {
    const cookie = await loginAdmin('13822221201')

    const uploaded = await upload(cookie, PNG_BUFFER, 'cover.png')
    expect(uploaded.status).toBe(200)
    const media = uploaded.body.data as UploadedMedia
    expect(media.mimeType).toBe('image/png')
    expect(media.width).toBe(1)
    expect(media.height).toBe(1)
    expect(media.size).toBe(PNG_BUFFER.length)
    expect(media.refCount).toBe(0)
    expect(media.duplicate).toBe(false)
    expect(media.url).toMatch(/^\/api\/v1\/media\/[a-f0-9]{32}\.png$/)

    // 审计
    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const actions = (logs.body.data.items as Array<{ action: string }>).map((item) => item.action)
    expect(actions).toContain('blog.media.upload')

    // 公读：200 + 正确 Content-Type + immutable 缓存 + 原始字节
    const publicRead = await request(app).get(media.url)
    expect(publicRead.status).toBe(200)
    expect(publicRead.headers['content-type']).toBe('image/png')
    expect(publicRead.headers['cache-control']).toContain('immutable')
    expect(Buffer.compare(publicRead.body, PNG_BUFFER)).toBe(0)

    // 同一文件再传 → duplicate 提示
    const again = await upload(cookie, PNG_BUFFER, 'cover-copy.png')
    expect(again.status).toBe(200)
    expect((again.body.data as UploadedMedia).duplicate).toBe(true)
  })

  it('GIF/JPEG 魔数与尺寸解析', async () => {
    const cookie = await loginAdmin('13822221202')

    const gif = await upload(cookie, GIF_BUFFER, 'anim.gif')
    expect(gif.status).toBe(200)
    const gifMedia = gif.body.data as UploadedMedia
    expect(gifMedia.mimeType).toBe('image/gif')
    expect(gifMedia.width).toBe(2)
    expect(gifMedia.height).toBe(3)

    const jpeg = await upload(cookie, JPEG_BUFFER, 'photo.jpg')
    expect(jpeg.status).toBe(200)
    const jpegMedia = jpeg.body.data as UploadedMedia
    expect(jpegMedia.mimeType).toBe('image/jpeg')
    expect(jpegMedia.width).toBe(200)
    expect(jpegMedia.height).toBe(100)
  })

  it('SVG 明确拒绝；魔数不符拒绝；超限 413；非 multipart 拒绝', async () => {
    const cookie = await loginAdmin('13822221203')

    const svg = await upload(cookie, Buffer.from('<svg onload="alert(1)"></svg>'), 'evil.svg')
    expect(svg.status).toBe(400)
    expect((svg.body.error as { message: string }).message).toContain('SVG')

    const fake = await upload(cookie, Buffer.from('this is not a png at all'), 'fake.png')
    expect(fake.status).toBe(400)
    expect((fake.body.error as { message: string }).message).toContain('魔数')

    const oversized = await upload(
      cookie,
      Buffer.concat([PNG_BUFFER, Buffer.alloc(MEDIA_UPLOAD_LIMIT_BYTES)]),
      'big.png',
    )
    expect(oversized.status).toBe(413)

    const notMultipart = await request(app)
      .post('/api/v1/admin/blog/media')
      .set('Cookie', cookie)
      .send({ fileName: 'x.png' })
    expect(notMultipart.status).toBe(400)
  })
})

describe('媒体列表 / 维护 / 删除', () => {
  it('q 与 type 过滤；alt/caption 更新带审计', async () => {
    const cookie = await loginAdmin('13822221204')

    await upload(cookie, PNG_BUFFER, 'hero-cover.png')
    await upload(cookie, GIF_BUFFER, 'loading-anim.gif')

    const all = await request(app).get('/api/v1/admin/blog/media').set('Cookie', cookie)
    expect(all.status).toBe(200)
    expect((all.body.data as { total: number }).total).toBe(2)

    const byName = await request(app)
      .get('/api/v1/admin/blog/media')
      .query({ q: 'hero' })
      .set('Cookie', cookie)
    expect((byName.body.data as { total: number }).total).toBe(1)

    const gifs = await request(app)
      .get('/api/v1/admin/blog/media')
      .query({ type: 'gif' })
      .set('Cookie', cookie)
    const gifItems = (gifs.body.data as { items: UploadedMedia[] }).items
    expect(gifItems.length).toBe(1)
    expect(gifItems[0]?.mimeType).toBe('image/gif')

    const images = await request(app)
      .get('/api/v1/admin/blog/media')
      .query({ type: 'image' })
      .set('Cookie', cookie)
    expect((images.body.data as { total: number }).total).toBe(1) // gif 不计入 image

    // alt/caption 维护
    const first = (
      (await request(app).get('/api/v1/admin/blog/media').set('Cookie', cookie)).body.data as {
        items: UploadedMedia[]
      }
    ).items.find((item) => item.fileName === 'hero-cover.png')
    expect(first).toBeDefined()
    const patched = await request(app)
      .patch(`/api/v1/admin/blog/media/${first?.id}`)
      .set('Cookie', cookie)
      .send({ alt: '首页封面', caption: '2026 春季封面' })
    expect(patched.status).toBe(200)
    expect((patched.body.data as { alt: string | null }).alt).toBe('首页封面')

    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const actions = (logs.body.data.items as Array<{ action: string }>).map((item) => item.action)
    expect(actions).toContain('blog.media.update')
  })

  it('被文章引用 → 删除 409；解除引用后可删除，公读端 404', async () => {
    const cookie = await loginAdmin('13822221205')

    const uploaded = await upload(cookie, PNG_BUFFER, 'referenced.png')
    const media = uploaded.body.data as UploadedMedia

    // 建立引用：文章正文包含媒体 URL
    const created = await request(app)
      .post('/api/v1/admin/blog/posts')
      .set('Cookie', cookie)
      .send({
        title: '引用媒体的文章',
        slug: 'media-ref-post',
        content: `封面图：![封面](${media.url})`,
      })
    expect(created.status).toBe(200)
    const postId = (created.body.data as { id: string }).id

    const listed = await request(app)
      .get('/api/v1/admin/blog/media')
      .query({ q: 'referenced' })
      .set('Cookie', cookie)
    expect(
      ((listed.body.data as { items: UploadedMedia[] }).items[0] as UploadedMedia).refCount,
    ).toBe(1)

    const blocked = await request(app)
      .delete(`/api/v1/admin/blog/media/${media.id}`)
      .set('Cookie', cookie)
    expect(blocked.status).toBe(409)
    expect((blocked.body.error as { details: { refCount: number } }).details.refCount).toBe(1)

    // 解除引用 → 删除成功，文件与公读端一并消失
    await request(app)
      .patch(`/api/v1/admin/blog/posts/${postId}`)
      .set('Cookie', cookie)
      .send({ content: '# 引用已移除' })
    const deleted = await request(app)
      .delete(`/api/v1/admin/blog/media/${media.id}`)
      .set('Cookie', cookie)
    expect(deleted.status).toBe(200)

    const gone = await request(app).get(media.url)
    expect(gone.status).toBe(404)

    const logs = await request(app).get('/api/v1/admin/logs').set('Cookie', cookie)
    const actions = (logs.body.data.items as Array<{ action: string }>).map((item) => item.action)
    expect(actions).toContain('blog.media.delete')

    const missing = await request(app)
      .delete(`/api/v1/admin/blog/media/${media.id}`)
      .set('Cookie', cookie)
    expect(missing.status).toBe(404)
  })
})

describe('媒体公读端安全', () => {
  it('严格 key 正则：路径穿越 / 非 hex / 不存在 → 404，无需鉴权', async () => {
    // 未登录也可访问（公读）
    const anonymous = await request(app).get('/api/v1/media/aaaa')
    expect(anonymous.status).toBe(404)

    // 路径穿越（%2e%2e%2f 编码与字面形式）→ 404
    const traversal = await request(app).get('/api/v1/media/..%2f..%2f..%2fetc%2fpasswd')
    expect(traversal.status).toBe(404)

    // 32 位非 hex + 合法扩展 → 404
    const nonHex = await request(app).get('/api/v1/media/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz.png')
    expect(nonHex.status).toBe(404)

    // 合法格式但不存在 → 404
    const absent = await request(app).get('/api/v1/media/0123456789abcdef0123456789abcdef.png')
    expect(absent.status).toBe(404)

    // hex 但扩展名不在白名单 → 404
    const badExt = await request(app).get('/api/v1/media/0123456789abcdef0123456789abcdef.svg')
    expect(badExt.status).toBe(404)
  })
})
