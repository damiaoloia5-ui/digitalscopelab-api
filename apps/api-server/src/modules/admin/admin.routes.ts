import { Router } from 'express'
import { z } from 'zod'

import { aggregateEvents } from '../analytics/analytics.routes'

import { sendSuccess } from '../../lib/response'
import { currentUser, requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import {
  deleteUser,
  getConfig,
  getOverview,
  getSystemStatus,
  getUser,
  getUserDetail,
  listActionLogsPaged,
  listProjects,
  listUsers,
  resetUserPassword,
  setConfig,
  setUserStatus,
} from './admin.service'

/**
 * /api/v1/admin —— 管理后台（P10）。全部端点 requireAdmin，普通用户 403。
 */

const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})
const usersQuerySchema = pageQuerySchema.extend({
  search: z.string().trim().max(60).optional(),
})
const statusSchema = z.object({ status: z.enum(['ACTIVE', 'BANNED']) })
const passwordResetSchema = z.object({ newPassword: z.string().min(8).max(128) })
const configSchema = z.record(z.string(), z.string())

export const adminRouter = Router()
adminRouter.use(requireAdmin())
// 敏感接口禁止浏览器/代理缓存
adminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

adminRouter.get('/overview', async (_req, res, next) => {
  try {
    sendSuccess(res, await getOverview())
  } catch (error) {
    next(error)
  }
})

adminRouter.get('/users', validate({ query: usersQuerySchema }), async (req, res, next) => {
  try {
    const query = req.validated?.query as { page: number; pageSize: number; search?: string }
    sendSuccess(res, await listUsers(query))
  } catch (error) {
    next(error)
  }
})

adminRouter.get('/users/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await getUser(String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

/** 用户完整画像（ADMIN-V2 #4）：基本信息+活跃会话+操作时间线 */
adminRouter.get('/users/:id/detail', async (req, res, next) => {
  try {
    sendSuccess(res, await getUserDetail(String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

adminRouter.patch('/users/:id/status', validate({ body: statusSchema }), async (req, res, next) => {
  try {
    const { status } = req.validated?.body as { status: 'ACTIVE' | 'BANNED' }
    const user = await setUserStatus(currentUser(req).id, String(req.params.id), status)
    sendSuccess(res, user)
  } catch (error) {
    next(error)
  }
})

/** 用户数据处理：重置登录密码（吊销全部会话） */
adminRouter.patch(
  '/users/:id/password',
  validate({ body: passwordResetSchema }),
  async (req, res, next) => {
    try {
      const { newPassword } = req.validated?.body as { newPassword: string }
      sendSuccess(
        res,
        await resetUserPassword(currentUser(req).id, String(req.params.id), newPassword),
      )
    } catch (error) {
      next(error)
    }
  },
)

/** 用户数据处理：删除用户及其全部数据（不可恢复；护栏见 service） */
adminRouter.delete('/users/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await deleteUser(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

adminRouter.get('/projects', validate({ query: pageQuerySchema }), async (req, res, next) => {
  try {
    const query = req.validated?.query as { page: number; pageSize: number }
    sendSuccess(res, await listProjects(query))
  } catch (error) {
    next(error)
  }
})

const LogsQuerySchema = z.object({
  product: z.string().trim().max(32).optional(),
  action: z.string().trim().max(64).optional(),
  before: z.string().trim().optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
})

adminRouter.get('/logs', async (req, res, next) => {
  try {
    const parsed = LogsQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'invalid logs query (product/action/before/pageSize)',
        },
      })
      return
    }
    sendSuccess(res, await listActionLogsPaged(parsed.data))
  } catch (error) {
    next(error)
  }
})

adminRouter.get('/system', async (_req, res, next) => {
  try {
    sendSuccess(res, await getSystemStatus())
  } catch (error) {
    next(error)
  }
})

adminRouter.get(
  '/analytics',
  validate({ query: z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }) }),
  async (req, res, next) => {
    try {
      const { days } = req.validated?.query as { days: number }
      sendSuccess(res, await aggregateEvents(days))
    } catch (error) {
      next(error)
    }
  },
)

adminRouter.get('/config', async (_req, res, next) => {
  try {
    sendSuccess(res, await getConfig())
  } catch (error) {
    next(error)
  }
})

adminRouter.put('/config', validate({ body: configSchema }), async (req, res, next) => {
  try {
    const entries = req.validated?.body as Record<string, string>
    const result = await setConfig(currentUser(req).id, entries)
    // 维护模式变更即时生效（不等 30s 缓存过期）
    if ('maintenanceMode' in entries) {
      const { resetMaintenanceCache } = await import('../../middleware/runtime-guard')
      resetMaintenanceCache()
    }
    sendSuccess(res, result)
  } catch (error) {
    next(error)
  }
})

/**
 * /api/v1/admin/diagram/*（Phase 2 产品命名空间别名）：
 * 与 /api/v1/admin/{projects,analytics} 完全同构，供 admin-web Diagram 模块的
 * 数据访问层使用；旧路径长期保留（兼容契约，ADR-022 Phase 2）。
 */
export const diagramAdminRouter = Router()
diagramAdminRouter.use(requireAdmin())
diagramAdminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

diagramAdminRouter.get(
  '/projects',
  validate({ query: pageQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.validated?.query as { page: number; pageSize: number }
      sendSuccess(res, await listProjects(query))
    } catch (error) {
      next(error)
    }
  },
)

diagramAdminRouter.get(
  '/analytics',
  validate({ query: z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }) }),
  async (req, res, next) => {
    try {
      const { days } = req.validated?.query as { days: number }
      sendSuccess(res, await aggregateEvents(days))
    } catch (error) {
      next(error)
    }
  },
)
