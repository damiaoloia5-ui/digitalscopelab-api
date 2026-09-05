/**
 * Vitest setupFile：在任何被测模块导入前提供确定性的环境变量。
 */

process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'file:./data/test.db'
process.env.CORS_ORIGINS = process.env.CORS_ORIGINS ?? 'http://localhost:5173'
process.env.LOG_LEVEL = 'error'
