import type { RequestHandler } from 'express'

import { API_ERROR_CODES } from '@digitalscopelab/types'

import { getEnv } from '../config/env'
import { sendFailure } from '../lib/response'
import { prisma } from '../lib/prisma'

/**
 * 运行时防护中间件（P12）：
 *
 * 1. 维护模式：SiteConfig.maintenanceMode=true 时，非管理端点返回 503（30s 缓存）；
 * 2. Origin 纵深校验：状态变更请求若携带 Origin，必须在 CORS 白名单内（SameSite=Lax 之上的双保险）。
 */

const MAINTENANCE_EXEMPT = new Set([
  '/health',
  '/health/ready',
  '/api/v1/health',
  '/api/v1/health/ready',
  '/api/v1/admin',
])

let maintenanceCache: { value: boolean; checkedAt: number } | undefined
const MAINTENANCE_CACHE_MS = 30_000

async function isMaintenanceMode(): Promise<boolean> {
  const now = Date.now()
  if (maintenanceCache !== undefined && now - maintenanceCache.checkedAt < MAINTENANCE_CACHE_MS) {
    return maintenanceCache.value
  }
  let value = false
  try {
    const record = await prisma.siteConfig.findUnique({ where: { key: 'maintenanceMode' } })
    value = record?.value === 'true'
  } catch {
    value = false // 数据库不可用时放行（健康检查负责暴露故障）
  }
  maintenanceCache = { value, checkedAt: now }
  return value
}

/** 测试辅助：清除维护模式缓存 */
export function resetMaintenanceCache(): void {
  maintenanceCache = undefined
}

export function runtimeGuard(): RequestHandler {
  return async (req, res, next) => {
    try {
      // 维护模式：管理端点与健康检查豁免
      const exempt =
        MAINTENANCE_EXEMPT.has(req.path) ||
        req.path === '/api/v1/admin' ||
        req.path.startsWith('/api/v1/admin/')
      if (!exempt && (await isMaintenanceMode())) {
        sendFailure(res, API_ERROR_CODES.SERVICE_UNAVAILABLE, '系统维护中，请稍后再试', {
          status: 503,
        })
        return
      }

      // Origin 纵深校验（仅状态变更请求；无 Origin 的服务端调用放行）
      const mutation = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS'
      if (mutation) {
        const origin = req.headers.origin
        if (origin !== undefined && !getEnv().corsOrigins.includes(origin)) {
          sendFailure(res, API_ERROR_CODES.AUTHORIZATION_ERROR, '请求来源不被允许', { status: 403 })
          return
        }
      }

      next()
    } catch (error) {
      next(error)
    }
  }
}
