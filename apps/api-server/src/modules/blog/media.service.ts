import { createHash, randomBytes } from 'node:crypto'

import { access, mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getEnv } from '../../config/env'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors'

import { logAdminAction } from '../admin/audit'
import { getBlogPrisma } from './blog.client'

/**
 * Blog Authoring v1：Media 媒体库服务。
 *
 * - 存储：MEDIA_DIR（默认 data/media，相对运行目录）+ 32 位随机 hex 文件名，
 *   key 即 URL 的一部分（公读端 /api/v1/media/:key）；
 * - 安全：扩展名白名单（SVG 明确拒绝）+ 魔数校验（防伪装）+ 8MB 上限；
 * - 尺寸：PNG / JPEG / GIF 头部自解析（无外部依赖）；hash=sha256 供去重提示；
 * - 引用：refCount = 正文 LIKE 计数 + 封面引用计数；被引用的媒体禁止删除（409）。
 */

/** 上传大小上限（8MB，与路由层 busboy limits 保持一致） */
export const MEDIA_UPLOAD_LIMIT_BYTES = 8 * 1024 * 1024

export const MEDIA_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'] as const
export type MediaExtension = (typeof MEDIA_EXTENSIONS)[number]

const EXTENSION_MIME: Record<MediaExtension, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

export interface MediaItem {
  id: string
  fileName: string
  url: string
  mimeType: string
  width: number | null
  height: number | null
  size: number
  alt: string | null
  caption: string | null
  refCount: number
  createdAt: string
}

interface MediaRecord {
  id: string
  fileName: string
  storageKey: string
  mimeType: string
  width: number | null
  height: number | null
  size: number
  alt: string | null
  caption: string | null
  createdAt: Date
}

export function getMediaDir(): string {
  const configured = getEnv().mediaDir
  return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured)
}

export function mediaPublicUrl(storageKey: string): string {
  return `/api/v1/media/${storageKey}`
}

export function mediaContentTypeFor(storageKey: string): string | null {
  const extension = storageKey.split('.').pop() ?? ''
  const entry = Object.entries(EXTENSION_MIME).find(([ext]) => ext === extension)
  return entry?.[1] ?? null
}

/* ---------------- 魔数与尺寸解析 ---------------- */

/** 魔数校验：扩展名声明与文件头不符 → null（AVIF 同时接受 avif/avis 品牌） */
export function sniffImageMime(data: Buffer, extension: MediaExtension): string | null {
  const expected = EXTENSION_MIME[extension]
  const startsWith = (prefix: number[], offset = 0): boolean =>
    prefix.every((byte, index) => data[offset + index] === byte)
  const ascii = (offset: number, length: number): string =>
    data.subarray(offset, offset + length).toString('latin1')

  switch (extension) {
    case 'png':
      return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? expected : null
    case 'jpg':
    case 'jpeg':
      return startsWith([0xff, 0xd8, 0xff]) ? expected : null
    case 'gif':
      return ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a' ? expected : null
    case 'webp':
      return ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP' ? expected : null
    case 'avif':
      return ascii(4, 4) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 4)) ? expected : null
    default:
      return null
  }
}

/** PNG / JPEG / GIF 头部尺寸解析（自实现，~60 行；其余格式返回 null） */
export function parseImageSize(
  data: Buffer,
  mimeType: string,
): { width: number; height: number } | null {
  try {
    if (mimeType === 'image/png' && data.length >= 24) {
      return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    }
    if (mimeType === 'image/gif' && data.length >= 10) {
      return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) }
    }
    if (mimeType === 'image/jpeg') {
      // 扫描段结构寻找 SOFn（帧头）：FF D8 后逐段跳转
      let offset = 2
      while (offset + 9 < data.length) {
        if (data[offset] !== 0xff) {
          offset += 1
          continue
        }
        const marker = data[offset + 1] ?? 0
        if ([0x01, 0xd8, 0xd9].includes(marker)) {
          offset += 2
          continue
        }
        const length = data.readUInt16BE(offset + 2)
        // SOF0-15 中除 C4(DHT)/C8(JPG)/CC(DAC) 外均携带尺寸
        const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
        if (isSof) {
          return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) }
        }
        offset += 2 + length
      }
      return null
    }
    return null
  } catch {
    return null
  }
}

/* ---------------- CRUD ---------------- */

function toMediaItem(record: MediaRecord, refCount: number): MediaItem {
  return {
    id: record.id,
    fileName: record.fileName,
    url: mediaPublicUrl(record.storageKey),
    mimeType: record.mimeType,
    width: record.width,
    height: record.height,
    size: record.size,
    alt: record.alt,
    caption: record.caption,
    refCount,
    createdAt: record.createdAt.toISOString(),
  }
}

/** 引用计数：正文 LIKE（URL 出现次数按文章数计）+ 封面关系 */
async function countReferences(blog: ReturnType<typeof getBlogPrisma>, media: MediaRecord) {
  const url = mediaPublicUrl(media.storageKey)
  const [contentRefs, coverRefs] = await Promise.all([
    blog.post.count({ where: { content: { contains: url } } }),
    blog.post.count({ where: { coverId: media.id } }),
  ])
  return contentRefs + coverRefs
}

export async function uploadMedia(
  adminId: string,
  input: { fileName: string; data: Buffer },
): Promise<MediaItem & { duplicate: boolean; hash: string }> {
  const blog = getBlogPrisma()
  const extension = (input.fileName.split('.').pop() ?? '').toLowerCase()

  if (extension === 'svg') {
    throw new ValidationError('SVG 因安全风险被明确拒绝（仅支持 png/jpg/jpeg/gif/webp/avif）')
  }
  if (!(MEDIA_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new ValidationError(
      `不支持的图片格式「${extension || '(无扩展名)'}」（仅支持 png/jpg/jpeg/gif/webp/avif）`,
    )
  }
  if (input.data.length === 0) {
    throw new ValidationError('文件内容为空')
  }
  if (input.data.length > MEDIA_UPLOAD_LIMIT_BYTES) {
    throw new ValidationError('文件超过 8MB 上限')
  }

  const mimeType = sniffImageMime(input.data, extension as MediaExtension)
  if (mimeType === null) {
    throw new ValidationError('文件内容与扩展名不符（魔数校验失败）')
  }

  const storageKey = `${randomBytes(16).toString('hex')}.${extension}`
  const hash = createHash('sha256').update(input.data).digest('hex')
  const { width, height } = parseImageSize(input.data, mimeType) ?? {
    width: null,
    height: null,
  }

  const mediaDir = getMediaDir()
  await mkdir(mediaDir, { recursive: true })
  await writeFile(path.join(mediaDir, storageKey), input.data)

  const duplicate = await blog.media.count({ where: { hash } })
  const created = await blog.media.create({
    data: {
      fileName: input.fileName,
      storageKey,
      mimeType,
      width,
      height,
      size: input.data.length,
      hash,
    },
  })

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.media.upload',
    targetType: 'blog.media',
    targetId: created.id,
    detail: {
      storageKey,
      mimeType,
      size: input.data.length,
      width,
      height,
      duplicate: duplicate > 0,
    },
  })

  return {
    ...toMediaItem(created, 0),
    duplicate: duplicate > 0,
    hash,
  }
}

export interface MediaListQuery {
  q?: string
  type?: 'image' | 'gif' | 'svg'
  page: number
  pageSize: number
}

export async function listMedia(query: MediaListQuery): Promise<{
  items: MediaItem[]
  total: number
  page: number
  pageSize: number
}> {
  const blog = getBlogPrisma()
  const where = {
    ...(query.q !== undefined && query.q.length > 0
      ? { OR: [{ fileName: { contains: query.q } }, { alt: { contains: query.q } }] }
      : {}),
    ...(query.type === 'gif'
      ? { mimeType: 'image/gif' }
      : query.type === 'svg'
        ? { mimeType: 'image/svg+xml' } // 上传端明确拒绝 SVG，此过滤位恒为空集（保留占位）
        : query.type === 'image'
          ? {
              AND: [
                { mimeType: { startsWith: 'image/' } },
                { mimeType: { notIn: ['image/gif', 'image/svg+xml'] } },
              ],
            }
          : {}),
  }

  const [records, total] = await Promise.all([
    blog.media.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    blog.media.count({ where }),
  ])

  const items = await Promise.all(
    records.map(async (record) => toMediaItem(record, await countReferences(blog, record))),
  )
  return { items, total, page: query.page, pageSize: query.pageSize }
}

export async function updateMedia(
  adminId: string,
  id: string,
  input: { alt?: string | null; caption?: string | null },
): Promise<MediaItem> {
  const blog = getBlogPrisma()
  const existing = await blog.media.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('媒体不存在')

  const updated = await blog.media.update({
    where: { id },
    data: {
      ...(input.alt !== undefined ? { alt: input.alt } : {}),
      ...(input.caption !== undefined ? { caption: input.caption } : {}),
    },
  })
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.media.update',
    targetType: 'blog.media',
    targetId: id,
    detail: { fields: Object.keys(input) },
  })
  return toMediaItem(updated, await countReferences(blog, updated))
}

export async function deleteMedia(adminId: string, id: string): Promise<void> {
  const blog = getBlogPrisma()
  const existing = await blog.media.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('媒体不存在')

  const refCount = await countReferences(blog, existing)
  if (refCount > 0) {
    throw new ConflictError(`媒体仍被 ${refCount} 篇文章引用，无法删除`, {
      details: { refCount },
    })
  }

  await blog.media.delete({ where: { id } })
  await unlink(path.join(getMediaDir(), existing.storageKey)).catch(() => undefined)

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.media.delete',
    targetType: 'blog.media',
    targetId: id,
    detail: { storageKey: existing.storageKey },
  })
}

/** 公读端使用：key 对应文件是否可读（严格正则已在路由层把关） */
export async function mediaFileExists(storageKey: string): Promise<boolean> {
  try {
    await access(path.join(getMediaDir(), storageKey))
    return true
  } catch {
    return false
  }
}
