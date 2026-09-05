import { formatDuration, redactSensitive, truncate } from '@digitalscopelab/utils'
import type { RequestHandler } from 'express'

import { logger } from '../lib/logger'

/**
 * 访问日志：在响应完成时输出 method / path / status / duration / requestId。
 * 查询参数经过脱敏（token、password 等键会被掩码），超长路径截断。
 */
export function requestLogger(): RequestHandler {
  return (req, res, next) => {
    const startedAt = performance.now()

    res.on('finish', () => {
      const elapsedMs = performance.now() - startedAt
      const queryKeys = Object.keys(req.query)

      logger.info('http_request', {
        requestId: req.requestId,
        method: req.method,
        path: truncate(req.path, 512),
        ...(queryKeys.length > 0 ? { query: redactSensitive(req.query) } : {}),
        status: res.statusCode,
        durationMs: Math.round(elapsedMs * 10) / 10,
        duration: formatDuration(elapsedMs),
      })
    })

    next()
  }
}
