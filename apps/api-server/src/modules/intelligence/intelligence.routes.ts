import { Router, type RequestHandler } from 'express'

import { requireAdmin } from '../../middleware/auth'
import { proxyIntelligence, isJobKind } from './intelligence.proxy'

/**
 * Admin Intelligence 运营面（Phase 6.8 P1-1）。
 *
 * Admin 浏览器 → Core API（requireAdmin 会话）→ X-Service-Token → intelligence
 * server(127.0.0.1:3200)。Core API 不复制业务逻辑，仅认证代理。
 * 未配置 INTELLIGENCE_BASE_URL / INTELLIGENCE_SERVICE_TOKEN → 503（模块停用，
 * 与 blog/main 未配置数据库时行为一致）。
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function bridgeConfig(): { baseUrl: string; serviceToken: string } | null {
  const baseUrl = process.env.INTELLIGENCE_BASE_URL
  const serviceToken = process.env.INTELLIGENCE_SERVICE_TOKEN
  if (baseUrl === undefined || baseUrl.length === 0) return null
  if (serviceToken === undefined || serviceToken.length === 0) return null
  return { baseUrl, serviceToken }
}

export function createIntelligenceAdminRouter(
  /** 测试注入点：生产恒为 requireAdmin（会话 + ADMIN 角色） */
  authMiddleware: RequestHandler = requireAdmin(),
): Router {
  const router = Router()
  router.use(authMiddleware)

  router.use((req, res, next) => {
    const config = bridgeConfig()
    if (config === null) {
      res.status(503).json({
        error: {
          code: 'INTELLIGENCE_NOT_CONFIGURED',
          message:
            'Intelligence 运营面未配置（INTELLIGENCE_BASE_URL / INTELLIGENCE_SERVICE_TOKEN）',
        },
      })
      return
    }
    ;(req as unknown as { intelConfig: typeof config }).intelConfig = config
    next()
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function configOf(req: any): { baseUrl: string; serviceToken: string } {
    return (req as { intelConfig: { baseUrl: string; serviceToken: string } }).intelConfig
  }

  router.get('/overview', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/overview')
    res.status(result.status).json(result.body)
  })

  router.get('/articles', async (req, res) => {
    const query: Record<string, string> = {}
    for (const key of ['page', 'pageSize', 'status']) {
      const value = req.query[key]
      if (typeof value === 'string' && value.length > 0) query[key] = value
    }
    const result = await proxyIntelligence(configOf(req), 'GET', '/articles', query)
    res.status(result.status).json(result.body)
  })

  router.post('/articles/:id/moderate', async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'id 必须为正整数' } })
      return
    }
    const result = await proxyIntelligence(
      configOf(req),
      'POST',
      `/articles/${id}/moderate`,
      undefined,
      req.body,
    )
    res.status(result.status).json(result.body)
  })

  router.get('/jobs', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/jobs')
    res.status(result.status).json(result.body)
  })

  router.post('/jobs/:kind/trigger', async (req, res) => {
    const kind = req.params.kind
    if (typeof kind !== 'string' || !isJobKind(kind)) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'kind 必须为 FETCH|ENRICH|SCORE|TREND|BRIEF' },
      })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'POST', `/jobs/${kind}/trigger`)
    res.status(result.status).json(result.body)
  })

  router.get('/briefs', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/briefs')
    res.status(result.status).json(result.body)
  })

  router.post('/briefs/generate', async (req, res) => {
    const result = await proxyIntelligence(
      configOf(req),
      'POST',
      '/briefs/generate',
      undefined,
      req.body,
    )
    res.status(result.status).json(result.body)
  })

  router.get('/briefs/:date', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'GET', `/briefs/${date}`)
    res.status(result.status).json(result.body)
  })

  router.patch('/briefs/:date', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(
      configOf(req),
      'PATCH',
      `/briefs/${date}`,
      undefined,
      req.body,
    )
    res.status(result.status).json(result.body)
  })

  router.post('/briefs/:date/publish', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'POST', `/briefs/${date}/publish`)
    res.status(result.status).json(result.body)
  })

  router.post('/briefs/:date/unpublish', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'POST', `/briefs/${date}/unpublish`)
    res.status(result.status).json(result.body)
  })

  router.get('/insights', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/insights')
    res.status(result.status).json(result.body)
  })

  return router
}
