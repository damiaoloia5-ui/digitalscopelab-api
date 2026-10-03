import path from 'node:path'

import { Router } from 'express'

import { getEnv } from '../../config/env'
import { NotFoundError } from '../../lib/errors'
import { createApiRateLimiter } from '../../middleware/rate-limit'

import { ensureArtifactFile } from './artifact-storage'
import { incrementDownloadCount, resolvePublicDownload } from './open.service'

/**
 * Open 公开下载端点（ADR-030）：
 * - GET /api/v1/open/dl/:slug/:version/:filename（匿名；生产经 open.* 域名
 *   nginx /dl/ 反代到达此处，URL 形如 https://open.digitalscopelab.com/dl/...）；
 * - 专用限流 60 次/分/IP（独立于全局 limiter——下载是本产品最热的匿名端点）；
 * - 计数 fire-and-forget（失败仅记日志，不影响下载）；
 * - 生产（OPEN_DL_X_ACCEL=true）：X-Accel-Redirect 交 nginx internal location
 *   /_open_dl/ 吐文件（Node 不扛二进制流）；开发/测试：res.sendFile。
 */

const DOWNLOAD_PARAMS_PATTERN = {
  slug: /^[a-z0-9][a-z0-9-]{0,79}$/,
  version: /^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/,
  filename: /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/,
} as const

const DOWNLOAD_RATE_LIMIT_WINDOW_MS = 60_000
const DOWNLOAD_RATE_LIMIT_MAX = 60

export const openDownloadRouter = Router()

openDownloadRouter.use(
  createApiRateLimiter({
    windowMs: DOWNLOAD_RATE_LIMIT_WINDOW_MS,
    max: DOWNLOAD_RATE_LIMIT_MAX,
  }),
)

openDownloadRouter.get('/dl/:slug/:version/:filename', async (req, res, next) => {
  try {
    const slug = String(req.params.slug ?? '')
    const version = String(req.params.version ?? '')
    const filename = String(req.params.filename ?? '')
    if (
      !DOWNLOAD_PARAMS_PATTERN.slug.test(slug) ||
      !DOWNLOAD_PARAMS_PATTERN.version.test(version) ||
      !DOWNLOAD_PARAMS_PATTERN.filename.test(filename)
    ) {
      throw new NotFoundError('发行包不存在')
    }

    const resolution = await resolvePublicDownload(slug, version, filename)
    // 计数不阻塞下载；失败只在服务端日志留痕
    void incrementDownloadCount(resolution.artifactId).catch(() => undefined)

    const absolute = await ensureArtifactFile(resolution.storageKey)

    if (getEnv().openDlXAccel) {
      // 生产路径：nginx location /_open_dl/ { internal; alias <MEDIA_DIR>/open/; }
      res.set('X-Accel-Redirect', `/_open_dl/${resolution.storageKey.slice('open/'.length)}`)
      res.set('Content-Disposition', `attachment; filename="${path.basename(filename)}"`)
      res.status(200).end()
      return
    }

    // 开发/测试路径：Express 直接吐文件（Content-Type/Range 由 sendFile 处理）
    res.download(absolute, path.basename(filename), (error) => {
      if (error !== undefined && !res.headersSent) {
        next(new NotFoundError('发行包读取失败'))
      }
    })
  } catch (error) {
    next(error)
  }
})
