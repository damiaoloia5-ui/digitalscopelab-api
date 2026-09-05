/**
 * Vitest setupFile：在任何被测模块导入前提供确定性的环境变量。
 */

process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'file:./data/test.db'
process.env.CORS_ORIGINS = process.env.CORS_ORIGINS ?? 'http://localhost:5173'
process.env.LOG_LEVEL = 'error'
// 测试需要密集调用认证端点，放宽认证端点限流（服务级策略上限仍生效）
process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX ?? '1000'
