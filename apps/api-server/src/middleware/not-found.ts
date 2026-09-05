import { API_ERROR_CODES } from '@digitalscopelab/types'
import type { RequestHandler } from 'express'

import { sendFailure } from '../lib/response'

/** 未匹配路由统一返回 404 结构 */
export function notFound(): RequestHandler {
  return (req, res) => {
    sendFailure(res, API_ERROR_CODES.NOT_FOUND, `请求的资源不存在：${req.method} ${req.path}`, {
      status: 404,
    })
  }
}
