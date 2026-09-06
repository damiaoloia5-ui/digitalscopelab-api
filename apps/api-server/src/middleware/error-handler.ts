import type { ErrorRequestHandler } from 'express'
import { ZodError } from 'zod'

import { getEnv } from '../config/env'
import { PayloadTooLargeError, AppError, InternalServerError, ValidationError } from '../lib/errors'
import { logger } from '../lib/logger'
import { sendFailure } from '../lib/response'

/**
 * 统一错误处理（全链路最后一个中间件）。
 *
 * - AppError 按自身状态码返回；其余错误统一视为 INTERNAL_ERROR；
 * - 非 expose 的错误对客户端隐藏原始信息（如堆栈、数据库报错）；
 * - 仅 development 在 details 中附带堆栈用于调试；
 * - 原始错误始终完整进入服务端日志（含请求 ID）。
 */
export function errorHandler(): ErrorRequestHandler {
  return (error, req, res, _next) => {
    const normalized = normalizeError(error)

    logger.error(
      'request_failed',
      {
        requestId: req.requestId,
        method: req.method,
        path: req.path,
        code: normalized.code,
        status: normalized.statusCode,
      },
      error instanceof Error && !(error instanceof AppError) ? error : normalized,
    )

    const { nodeEnv } = getEnv()
    let details: unknown = normalized.details

    if (!normalized.expose) {
      details =
        normalized.statusCode >= 500 && nodeEnv === 'development'
          ? { stack: normalized.stack }
          : undefined
    }

    sendFailure(
      res,
      normalized.code,
      normalized.expose ? normalized.message : '服务器内部错误，请稍后重试',
      {
        status: normalized.statusCode,
        details,
      },
    )
  }
}

function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error

  if (error instanceof ZodError) {
    return new ValidationError('请求参数校验失败', {
      details: {
        fields: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    })
  }

  // express.json() 对非法 JSON 抛出的 SyntaxError
  if (error instanceof SyntaxError && 'body' in error) {
    return new ValidationError('请求体不是合法的 JSON')
  }

  // body-parser 的 HTTP 错误（如 PayloadTooLargeError.status=413 / entity.too.large）：
  // 尊重其 4xx 状态而不是误报 500（G2 冒烟发现）
  if (
    error !== null &&
    typeof error === 'object' &&
    typeof (error as { status?: unknown }).status === 'number'
  ) {
    const status = (error as { status: number }).status
    if (status >= 400 && status < 500) {
      const type = (error as { type?: unknown }).type
      if (status === 413 || type === 'entity.too.large') {
        return new PayloadTooLargeError()
      }
      return new ValidationError(error instanceof Error ? error.message : `HTTP ${status}`)
    }
  }

  return new InternalServerError(error instanceof Error ? error.message : String(error))
}
