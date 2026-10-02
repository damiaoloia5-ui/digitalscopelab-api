import { Router } from 'express'

import { getConfig } from '../modules/admin/admin.service'
import { sendSuccess } from '../lib/response'

/**
 * 公开站点配置（站点公告全站横幅，BLOG-INTERACTIVITY 补全轮）。
 *
 * 只暴露两个本身就是公开语义的键：
 * - siteNotice：平台公告文案（空串 = 无公告，前端不渲染横幅）
 * - maintenanceMode：维护位布尔（供前台展示提示；实际拦截在 runtimeGuard）
 *
 * 30s 内存缓存：公开站每次页面加载都会来取，避免横幅打穿数据库。
 */
export const siteConfigRouter = Router()

interface PublicSiteConfig {
  siteNotice: string
  maintenanceMode: boolean
}

let cache: { at: number; data: PublicSiteConfig } | null = null
const CACHE_TTL_MS = 30_000

function readThroughCache(): Promise<PublicSiteConfig> {
  if (cache !== null && Date.now() - cache.at < CACHE_TTL_MS) return Promise.resolve(cache.data)
  return getConfig().then((config) => {
    cache = {
      at: Date.now(),
      data: {
        siteNotice: config.siteNotice ?? '',
        maintenanceMode: config.maintenanceMode === 'true',
      },
    }
    return cache.data
  })
}

/** 测试辅助：清缓存 */
export function resetSiteConfigCache(): void {
  cache = null
}

siteConfigRouter.get('/', async (_req, res, next) => {
  readThroughCache()
    .then((data) => sendSuccess(res, data))
    .catch((error: unknown) => next(error))
})
