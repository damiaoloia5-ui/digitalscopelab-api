import cors from 'cors'
import express, { type Express } from 'express'
import helmet from 'helmet'

import { getEnv } from './config/env'
import { errorHandler } from './middleware/error-handler'
import { buildCorsOptions } from './middleware/cors'
import { notFound } from './middleware/not-found'
import { createApiRateLimiter } from './middleware/rate-limit'
import { runtimeGuard } from './middleware/runtime-guard'
import { requestId } from './middleware/request-id'
import { requestLogger } from './middleware/request-logger'
import { apiV1Router, healthRouter } from './routes'

/**
 * 构建 Express 应用（不监听端口，便于 supertest 直接测试）。
 * 中间件顺序即安全边界顺序：请求 ID → 安全头 → CORS → 限流 → 解析 → 访问日志 → 路由。
 */
export function createApp(): Express {
  const env = getEnv()

  const app = express()
  app.disable('x-powered-by')

  if (env.trustProxy) app.set('trust proxy', 1)

  app.use(requestId())
  app.use(helmet())
  app.use(cors(buildCorsOptions(env.corsOrigins)))
  app.use(createApiRateLimiter({ windowMs: env.rateLimitWindowMs, max: env.rateLimitMax }))
  // verify 捕获原始字节：HMAC webhook（main/open rebuild）按原始 body 签名——
  // 路由级 express.text 无法重读已被 json 消费的流（body-parser _body 守卫），
  // 2026-10-04 生产实测 application/json 恒 401 的根因。
  app.use(
    express.json({
      limit: env.bodyLimit,
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8')
      },
    }),
  )
  app.use(requestLogger())
  app.use(runtimeGuard())

  app.use('/api/v1', apiV1Router)
  app.use('/health', healthRouter)

  app.use(notFound())
  app.use(errorHandler())

  return app
}
