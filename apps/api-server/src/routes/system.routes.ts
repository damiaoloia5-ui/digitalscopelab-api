import { Router } from 'express'

import { APP_VERSION } from '@digitalscopelab/config'

import { getEnv } from '../config/env'
import { sendSuccess } from '../lib/response'

/**
 * 系统信息接口。
 * 只暴露安全的运行时元信息，严禁返回数据库地址、路径、Secret 等内容。
 */
export const systemRouter = Router()

systemRouter.get('/info', (_req, res) => {
  sendSuccess(res, {
    service: 'api-server',
    version: APP_VERSION,
    environment: getEnv().nodeEnv,
    nodeVersion: process.version,
    uptimeSeconds: Math.floor(process.uptime()),
  })
})
