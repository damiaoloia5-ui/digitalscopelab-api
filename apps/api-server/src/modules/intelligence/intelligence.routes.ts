import { Router, type Request, type RequestHandler, type Response } from 'express'

import { requireAdmin } from '../../middleware/auth'
import { sendFailure, sendSuccess } from '../../lib/response'
import { isJobKind, proxyIntelligence, type ProxyResult } from './intelligence.proxy'

/**
 * Admin Intelligence 运营面（Phase 6.8 P1-1）。
 *
 * Admin 浏览器 → Core API（requireAdmin 会话）→ X-Service-Token → intelligence
 * server(127.0.0.1:3200)。Core API 不复制业务逻辑，仅认证代理。
 * 未配置 INTELLIGENCE_BASE_URL / INTELLIGENCE_SERVICE_TOKEN → 503（模块停用，
 * 与 blog/main 未配置数据库时行为一致）。
 */

/**
 * QA-B3：代理响应统一包进 /api/v1 标准信封（{success,data} / {success,error}）。
 * 上游 intelligence server 成功体为裸 JSON、失败体为 {error:{code,message}}——
 * 过去直接透传，admin api-client（解 .data）拿到 undefined → 页面「加载失败」。
 */
function sendProxyResult(res: Response, result: ProxyResult): void {
  if (result.status >= 200 && result.status < 300) {
    sendSuccess(res, result.body, { status: result.status })
    return
  }
  const upstreamError = (result.body as { error?: { code?: string; message?: string } } | null)
    ?.error
  sendFailure(
    res,
    (upstreamError?.code ?? 'INTELLIGENCE_UPSTREAM_UNAVAILABLE') as never,
    upstreamError?.message ?? 'intelligence 上游服务错误',
    { status: result.status },
  )
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

interface IntelligenceBridgeConfig {
  baseUrl: string
  serviceToken: string
}

/**
 * 桥接配置随请求传递（中间件注入，替代历史上的 req 双重断言）。
 * Express 官方扩充模式：全局 Request 增加可选 intelConfig 字段。
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      intelConfig?: IntelligenceBridgeConfig
    }
  }
}

function bridgeConfig(): IntelligenceBridgeConfig | null {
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
    req.intelConfig = config
    next()
  })

  /** 中间件已保证 intelConfig 存在；防御性兜底（理论不可达） */
  function configOf(req: Request): IntelligenceBridgeConfig {
    const config = req.intelConfig
    if (config === undefined) throw new Error('intelConfig 未注入（桥接中间件被跳过）')
    return config
  }

  router.get('/overview', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/overview')
    sendProxyResult(res, result)
  })

  router.get('/articles', async (req, res) => {
    const query: Record<string, string> = {}
    for (const key of ['page', 'pageSize', 'status']) {
      const value = req.query[key]
      if (typeof value === 'string' && value.length > 0) query[key] = value
    }
    const result = await proxyIntelligence(configOf(req), 'GET', '/articles', query)
    sendProxyResult(res, result)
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
    sendProxyResult(res, result)
  })

  router.get('/jobs', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/jobs')
    sendProxyResult(res, result)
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
    sendProxyResult(res, result)
  })

  router.get('/briefs', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/briefs')
    sendProxyResult(res, result)
  })

  router.post('/briefs/generate', async (req, res) => {
    const result = await proxyIntelligence(
      configOf(req),
      'POST',
      '/briefs/generate',
      undefined,
      req.body,
    )
    sendProxyResult(res, result)
  })

  router.get('/briefs/:date', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'GET', `/briefs/${date}`)
    sendProxyResult(res, result)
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
    sendProxyResult(res, result)
  })

  router.post('/briefs/:date/publish', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'POST', `/briefs/${date}/publish`)
    sendProxyResult(res, result)
  })

  router.post('/briefs/:date/unpublish', async (req, res) => {
    const date = req.params.date ?? ''
    if (!DATE_RE.test(date)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'date 须为 YYYY-MM-DD' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'POST', `/briefs/${date}/unpublish`)
    sendProxyResult(res, result)
  })

  router.get('/insights', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/insights')
    sendProxyResult(res, result)
  })

  // ---- Sources CRUD 透传（V0.14 #4：sources 结束 seed-only）----

  router.get('/sources', async (req, res) => {
    const result = await proxyIntelligence(configOf(req), 'GET', '/sources')
    sendProxyResult(res, result)
  })

  router.post('/sources', async (req, res) => {
    const result = await proxyIntelligence(
      configOf(req),
      'POST',
      '/sources',
      undefined,
      req.body,
    )
    sendProxyResult(res, result)
  })

  router.patch('/sources/:id', async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'id 必须为正整数' } })
      return
    }
    const result = await proxyIntelligence(
      configOf(req),
      'PATCH',
      `/sources/${id}`,
      undefined,
      req.body,
    )
    sendProxyResult(res, result)
  })

  router.delete('/sources/:id', async (req, res) => {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'id 必须为正整数' } })
      return
    }
    const result = await proxyIntelligence(configOf(req), 'DELETE', `/sources/${id}`)
    sendProxyResult(res, result)
  })

  return router
}
