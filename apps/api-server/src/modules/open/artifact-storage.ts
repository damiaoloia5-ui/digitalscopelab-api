import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { getEnv } from '../../config/env'
import { NotFoundError, PayloadTooLargeError, ValidationError } from '../../lib/errors'

/**
 * Open 发行包文件存储（ADR-030）：
 * - 落盘位置：${MEDIA_DIR}/open/<slug>/<version>/<filename>（storageKey 即该相对路径）；
 * - filename 白名单 ^[A-Za-z0-9][A-Za-z0-9._-]*$（无路径成分，无穿越面）；
 * - 上传流式计算 sha256 与 size（不整包进内存，支持大安装包；
 *   超限以生成器中断 + 临时文件清理收尾，busboy fileSize 兜底截断同样判失败）；
 * - 删除 best-effort（DB 记录为准；磁盘残留不阻塞业务）。
 */

/** 纯文件名（无任何路径成分；不以点/连字符开头防隐藏文件与参数样式名） */
export const ARTIFACT_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/

export function artifactUploadLimitBytes(): number {
  return getEnv().openArtifactMaxMb * 1024 * 1024
}

/** MEDIA_DIR 根（与 Blog 媒体库同根，open 子目录隔离） */
function mediaRoot(): string {
  return path.resolve(getEnv().mediaDir)
}

/** storageKey → 绝对路径（含路径穿越纵深校验：解析结果必须仍在 open 根内）。
 * storageKey 自带 open/ 前缀（buildStorageKey），故基准=mediaRoot 而非
 * mediaRoot/open——否则磁盘落在 media/open/open/…，与 nginx /_open_dl/ alias
 * 及 X-Accel 剥离前缀错位（2026-10-04 生产首验发现：api 自存自取自洽、
 * 测试未暴露，经 nginx 的 /dl/ 404）。 */
export function artifactAbsolutePath(storageKey: string): string {
  const openRoot = path.join(mediaRoot(), 'open')
  const absolute = path.resolve(mediaRoot(), storageKey)
  if (!absolute.startsWith(openRoot + path.sep)) {
    throw new ValidationError('storageKey 非法（越出 open 存储根）')
  }
  return absolute
}

/** 组装 storageKey（slug/version 已由路由正则锁定；filename 在此二次校验） */
export function buildStorageKey(slug: string, version: string, filename: string): string {
  if (!ARTIFACT_FILENAME_PATTERN.test(filename) || filename.includes('..')) {
    throw new ValidationError('filename 仅允许字母/数字/点/下划线/连字符（无路径成分）')
  }
  return `open/${slug}/${version}/${filename}`
}

export interface StoredArtifact {
  storageKey: string
  size: number
  sha256: string
}

/** 流式落盘：busboy file stream → 临时 .part 文件 → 完整后改名目标名 */
export async function storeArtifactStream(
  stream: Readable,
  slug: string,
  version: string,
  filename: string,
): Promise<StoredArtifact> {
  const storageKey = buildStorageKey(slug, version, filename)
  const target = artifactAbsolutePath(storageKey)
  const tempPath = `${target}.part-${Date.now()}`
  const limit = artifactUploadLimitBytes()

  await mkdir(path.dirname(target), { recursive: true })

  const hash = createHash('sha256')
  let size = 0
  let truncated = false
  // busboy fileSize 截断事件（路由层已设同值 limit，此为第二道兜底）
  stream.on('limit', () => {
    truncated = true
  })

  try {
    await pipeline(
      stream,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          size += chunk.length
          hash.update(chunk)
          if (size > limit) {
            truncated = true
            break
          }
          yield chunk
        }
        if (truncated) return
      },
      createWriteStream(tempPath),
    )
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    if (truncated) {
      throw new PayloadTooLargeError(`发行包超过 ${getEnv().openArtifactMaxMb}MB 上限`)
    }
    throw error instanceof ValidationError ? error : new ValidationError('发行包写入失败')
  }
  if (truncated) {
    await unlink(tempPath).catch(() => undefined)
    throw new PayloadTooLargeError(`发行包超过 ${getEnv().openArtifactMaxMb}MB 上限`)
  }

  await rename(tempPath, target)
  return { storageKey, size, sha256: hash.digest('hex') }
}

/** 单文件删除（best-effort：ENOENT 静默） */
export async function removeArtifactFile(storageKey: string): Promise<void> {
  try {
    await unlink(artifactAbsolutePath(storageKey))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

/** 项目/版本目录递归清理（best-effort：DB 记录已删，磁盘残留由运维清理） */
export async function removeOpenTree(relative: string): Promise<void> {
  try {
    await rm(artifactAbsolutePath(relative), { recursive: true, force: true })
  } catch {
    // 吞掉：不因磁盘清理失败阻塞删除流程
  }
}

/** 下载用：确认文件存在并返回绝对路径 */
export async function ensureArtifactFile(storageKey: string): Promise<string> {
  const absolute = artifactAbsolutePath(storageKey)
  const info = await stat(absolute).catch(() => null)
  if (info === null || !info.isFile()) throw new NotFoundError('发行包文件缺失（请联系管理员）')
  return absolute
}
