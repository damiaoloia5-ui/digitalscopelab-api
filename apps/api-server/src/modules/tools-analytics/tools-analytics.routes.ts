import { Router } from 'express'
import { z } from 'zod'

import { sendSuccess } from '../../lib/response'
import { requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'

import { getToolsAnalyticsOverview, getToolsUsageReport } from './tools-analytics.service'

/**
 * /api/v1/admin/tools —— Tools 运营/分析（Round-2 §11）。
 * 只读日聚合：usage visibility / operational health / analytics；
 * 不管理工具逻辑与配置（工具注册表归代码所有），无写端点。
 */

const usageQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
})

export const toolsAdminRouter = Router()
toolsAdminRouter.use(requireAdmin())
toolsAdminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

toolsAdminRouter.get('/analytics', async (_req, res, next) => {
  try {
    sendSuccess(res, await getToolsAnalyticsOverview())
  } catch (error) {
    next(error)
  }
})

toolsAdminRouter.get('/usage', validate({ query: usageQuerySchema }), async (req, res, next) => {
  try {
    const query = req.validated?.query as { days: number }
    sendSuccess(res, await getToolsUsageReport(query.days))
  } catch (error) {
    next(error)
  }
})
