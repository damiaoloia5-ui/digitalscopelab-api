import { Router } from 'express'

import { APP_VERSION } from '@digitalscopelab/config'
import { API_ERROR_CODES } from '@digitalscopelab/types'

import { getEnv } from '../config/env'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { sendFailure, sendSuccess } from '../lib/response'

/**
 * 健康检查。
 *
 * - GET /        存活探针：进程可用即返回 200，不依赖数据库；
 * - GET /ready   就绪探针：实际连接数据库执行 SELECT 1，失败返回 503。
 *
 * 同时挂载于根路径 /health（供 Nginx / 负载均衡直接探测）
 * 与 /api/v1/health（遵循 API 版本化路径）。
 */
export const healthRouter = Router()

healthRouter.get('/', (_req, res) => {
  sendSuccess(res, {
    status: 'ok',
    service: 'api-server',
    version: APP_VERSION,
    environment: getEnv().nodeEnv,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
  })
})

healthRouter.get('/ready', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`
  } catch (error) {
    logger.error(
      'readiness_check_failed',
      { requestId: req.requestId },
      error instanceof Error ? error : undefined,
    )
    sendFailure(res, API_ERROR_CODES.SERVICE_UNAVAILABLE, '服务暂不可用：数据库连接失败', {
      status: 503,
      details: { checks: { database: 'down' as const } },
    })
    return
  }

  sendSuccess(res, { status: 'ok', checks: { database: 'up' as const } })
})
