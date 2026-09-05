import type { CorsOptions } from 'cors'

/**
 * CORS 白名单：只允许环境变量 CORS_ORIGINS 中显式声明的来源。
 * - 非浏览器请求（无 Origin 头，如服务端调用与健康检查）不受影响；
 * - 白名单外的来源不返回 Access-Control-Allow-Origin，由浏览器侧拦截。
 * 禁止在任何环境使用通配符 Origin。
 */
export function buildCorsOptions(allowedOrigins: readonly string[]): CorsOptions {
  return {
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) callback(null, true)
      else callback(null, false)
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  }
}
