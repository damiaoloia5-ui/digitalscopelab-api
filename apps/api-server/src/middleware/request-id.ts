import { randomUUID } from 'node:crypto'

import type { RequestHandler } from 'express'

const REQUEST_ID_HEADER = 'x-request-id'
const REQUEST_ID_PATTERN = /^[\w.-]{8,64}$/

/**
 * 请求 ID 中间件：
 * 接受客户端传入的合法请求 ID（8-64 位安全字符），否则生成 UUID。
 * 每个响应都会通过 X-Request-Id 头返回，日志全程携带以便追踪。
 */
export function requestId(): RequestHandler {
  return (req, res, next) => {
    const headerValue = req.headers[REQUEST_ID_HEADER]
    const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue
    const id =
      candidate !== undefined && REQUEST_ID_PATTERN.test(candidate) ? candidate : randomUUID()

    req.requestId = id
    res.setHeader('X-Request-Id', id)
    next()
  }
}
