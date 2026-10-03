/**
 * Vitest setupFile：在任何被测模块导入前提供确定性的环境变量。
 */
import { resolveMysqlTestUrl } from './mysql-test-url'

process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'file:./data/test.db'
process.env.CORS_ORIGINS = process.env.CORS_ORIGINS ?? 'http://localhost:5173'
process.env.LOG_LEVEL = 'error'
// 测试需要密集调用认证端点，放宽认证端点限流（服务级策略上限仍生效）
process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX ?? '1000'
// Blog CMS 写侧测试库（本机开发容器 dsl-mysql-dev:3316；无 MySQL 的环境
// 该变量指向不可达地址时，blog-admin 测试会显式失败而非静默跳过）
process.env.BLOG_DATABASE_URL =
  process.env.BLOG_DATABASE_URL ?? resolveMysqlTestUrl('dsl_blog_test')
// Main CMS 测试库（同容器）
process.env.MAIN_DATABASE_URL =
  process.env.MAIN_DATABASE_URL ?? resolveMysqlTestUrl('dsl_main_test')
// Open 开源台测试库（同容器；ADR-030）
process.env.OPEN_DATABASE_URL =
  process.env.OPEN_DATABASE_URL ?? resolveMysqlTestUrl('dsl_open_test')
