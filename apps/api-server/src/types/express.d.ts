import 'express'

/**
 * Express Request 类型扩展：
 * - requestId：请求 ID 中间件写入的唯一请求标识；
 * - validated：validate 中间件写入的校验后的 body / query / params。
 */

export interface ValidatedRequestData {
  body?: unknown
  query?: unknown
  params?: unknown
}

declare module 'express-serve-static-core' {
  interface Request {
    requestId: string
    validated?: ValidatedRequestData
  }
}
