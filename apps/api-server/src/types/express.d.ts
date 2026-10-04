import 'express'

/**
 * Express Request 类型扩展：
 * - requestId：请求 ID 中间件写入的唯一请求标识；
 * - validated：validate 中间件写入的校验后的 body / query / params；
 * - user / sessionToken：requireAuth / requireAdmin 中间件注入的当前用户；
 * - rawBody：全局 express.json verify 捕获的原始字节（HMAC webhook 验签用）。
 */

export interface ValidatedRequestData {
  body?: unknown
  query?: unknown
  params?: unknown
}

export interface RequestUser {
  id: string
  role: string
}

declare module 'express-serve-static-core' {
  interface Request {
    requestId: string
    validated?: ValidatedRequestData
    user?: RequestUser
    sessionToken?: string
    rawBody?: string
  }
}
