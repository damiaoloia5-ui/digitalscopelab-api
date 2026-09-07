import { createHash, timingSafeEqual } from 'node:crypto'

import { Router } from 'express'

import { getEnv } from '../../config/env'
import { AuthorizationError } from '../../lib/errors'
import { sendSuccess } from '../../lib/response'
import { currentUser, requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import {
  deleteService,
  deleteUpdate,
  getMainCmsOverview,
  getPublishedBundle,
  listPublishRecords,
  listServices,
  listTools,
  listUpdates,
  publishMain,
  serviceInputSchema,
  toolGroupInputSchema,
  toolInputSchema,
  updateInputSchema,
  upsertService,
  upsertTool,
  upsertToolGroup,
  upsertUpdate,
} from './main.service'

/**
 * Main CMS 端点（Ecosystem v1 / Phase 4，ADR-022）：
 * - /api/v1/admin/main/*：管理端（requireAdmin + no-store；工作表 = 草稿）；
 * - /api/v1/cms/main/published：构建期快照读取（X-CMS-Token，供 main 仓
 *   vite-ssg 构建拉取；非管理员会话，独立令牌）。
 * MAIN_DATABASE_URL 未配置时各端点 503，不影响 Diagram 主服务。
 */

export const mainAdminRouter = Router()
mainAdminRouter.use(requireAdmin())
mainAdminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

mainAdminRouter.get('/overview', async (_req, res, next) => {
  try {
    sendSuccess(res, await getMainCmsOverview())
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.get('/services', async (_req, res, next) => {
  try {
    sendSuccess(res, { items: await listServices() })
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.put('/services', validate({ body: serviceInputSchema }), async (req, res, next) => {
  try {
    const input = req.validated?.body as Parameters<typeof upsertService>[1]
    await upsertService(currentUser(req).id, input)
    sendSuccess(res, { items: await listServices() })
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.delete('/services/:id', async (req, res, next) => {
  try {
    await deleteService(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { items: await listServices() })
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.get('/tools', async (_req, res, next) => {
  try {
    sendSuccess(res, await listTools())
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.put(
  '/tool-groups',
  validate({ body: toolGroupInputSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof upsertToolGroup>[1]
      await upsertToolGroup(currentUser(req).id, input)
      sendSuccess(res, await listTools())
    } catch (error) {
      next(error)
    }
  },
)

mainAdminRouter.put('/tools', validate({ body: toolInputSchema }), async (req, res, next) => {
  try {
    const input = req.validated?.body as Parameters<typeof upsertTool>[1]
    await upsertTool(currentUser(req).id, input)
    sendSuccess(res, await listTools())
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.get('/updates', async (_req, res, next) => {
  try {
    sendSuccess(res, { items: await listUpdates() })
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.put('/updates', validate({ body: updateInputSchema }), async (req, res, next) => {
  try {
    const input = req.validated?.body as Parameters<typeof upsertUpdate>[1]
    await upsertUpdate(currentUser(req).id, input)
    sendSuccess(res, { items: await listUpdates() })
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.delete('/updates/:id', async (req, res, next) => {
  try {
    await deleteUpdate(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { items: await listUpdates() })
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.post('/publish', async (req, res, next) => {
  try {
    sendSuccess(res, await publishMain(currentUser(req).id))
  } catch (error) {
    next(error)
  }
})

mainAdminRouter.get('/publish-records', async (_req, res, next) => {
  try {
    sendSuccess(res, { items: await listPublishRecords() })
  } catch (error) {
    next(error)
  }
})

/** 构建期快照读取（令牌鉴权，供 main 仓 provider 构建拉取） */
export const mainCmsPublicRouter = Router()

/**
 * Token 比对（Phase 6.1）：sha256 摘要后 timingSafeEqual（等长摘要，长度不等
 * 天然安全）；轮换期双值（CURRENT + NEXT）任一命中即通过。
 */
export function isValidCmsReadToken(provided: string, env: ReturnType<typeof getEnv>): boolean {
  const candidates = [env.cmsReadToken, env.cmsReadTokenNext].filter(
    (value): value is string => value !== null && value.length > 0,
  )
  const providedHash = createHash('sha256').update(provided, 'utf8').digest()
  return candidates.some((candidate) => {
    const expectedHash = createHash('sha256').update(candidate, 'utf8').digest()
    return timingSafeEqual(providedHash, expectedHash)
  })
}

mainCmsPublicRouter.get('/published', async (req, res, next) => {
  try {
    const token = req.header('X-CMS-Token')
    if (token === undefined || !isValidCmsReadToken(token, getEnv())) {
      throw new AuthorizationError('无效的 CMS 读取令牌')
    }
    const bundle = await getPublishedBundle()
    sendSuccess(res, { bundle, fetchedAt: new Date().toISOString() })
  } catch (error) {
    next(error)
  }
})
