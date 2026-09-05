import { API_ERROR_CODES } from '@digitalscopelab/types'
import { rateLimit } from 'express-rate-limit'
import type { RequestHandler } from 'express'

import { sendFailure } from '../lib/response'

export interface RateLimitConfig {
  windowMs: number
  max: number
}

/**
 * 全局限流：超出阈值返回统一 429 结构与 Retry-After 头。
 * 阈值由环境变量 RATE_LIMIT_WINDOW_MS / RATE_LIMIT_MAX 控制。
 */
export function createApiRateLimiter(config: RateLimitConfig): RequestHandler {
  return rateLimit({
    windowMs: config.windowMs,
    limit: config.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.set('Retry-After', String(Math.ceil(config.windowMs / 1000)))
      sendFailure(res, API_ERROR_CODES.RATE_LIMITED, '请求过于频繁，请稍后重试', { status: 429 })
    },
  })
}
