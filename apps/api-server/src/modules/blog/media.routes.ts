import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { Router } from 'express'

import { NotFoundError } from '../../lib/errors'
import { getMediaDir, mediaContentTypeFor } from './media.service'

/**
 * 媒体公读路由（Blog Authoring v1）：GET /api/v1/media/:key。
 *
 * - 无需管理员鉴权（公读，供 Blog 前端 <img> 直连）；
 * - 路径穿越防护：key 严格匹配 ^[a-f0-9]{32}\.(png|jpg|jpeg|gif|webp|avif)$
 *   （32 位小写 hex + 白名单扩展名，不含任何路径分隔符）；
 * - 不可变缓存策略：内容寻址 key（随机 hex）永不复用 → immutable 一年。
 */
export const mediaPublicRouter = Router()

const MEDIA_KEY_PATTERN = /^[a-f0-9]{32}\.(png|jpg|jpeg|gif|webp|avif)$/

mediaPublicRouter.get('/:key', async (req, res, next) => {
  try {
    const key = String(req.params.key ?? '')
    if (!MEDIA_KEY_PATTERN.test(key)) {
      throw new NotFoundError('媒体不存在')
    }

    const contentType = mediaContentTypeFor(key)
    if (contentType === null) throw new NotFoundError('媒体不存在')

    // 纵深防御（LAUNCH B5 处置）：key 已被上方白名单正则锁定（32 位 hex +
    // 扩展名，无任何路径分隔符），此处再显式校验解析结果仍在媒体根目录内——
    // 即便未来放宽 key 规则也不会越出受限目录（CWE-22 双保险）
    const mediaRoot = path.resolve(getMediaDir())
    const filePath = path.resolve(mediaRoot, key)
    if (!filePath.startsWith(mediaRoot + path.sep)) throw new NotFoundError('媒体不存在')
    const info = await stat(filePath).catch(() => null)
    if (info === null || !info.isFile()) throw new NotFoundError('媒体不存在')

    res.set('Content-Type', contentType)
    res.set('Cache-Control', 'public, max-age=31536000, immutable')
    // Blog 与管理台跨域消费（无凭证），显式放开资源策略
    res.set('Cross-Origin-Resource-Policy', 'cross-origin')
    res.status(200)

    const stream = createReadStream(filePath)
    stream.on('error', () => {
      if (!res.headersSent) {
        next(new NotFoundError('媒体不存在'))
      } else {
        res.end()
      }
    })
    stream.pipe(res)
  } catch (error) {
    next(error)
  }
})
