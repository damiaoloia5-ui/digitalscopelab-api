import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { resolveMysqlTestUrl } from './mysql-test-url'

/**
 * Vitest globalSetup：
 * - 为就绪探针测试准备独立的 SQLite 测试库（prisma db push）；
 * - 为 Blog CMS 写侧测试准备独立的 MySQL 测试库 dsl_blog_test
 *   （blog 镜像 schema db push；本机开发容器 3316）。
 */

const apiServerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function setup(): void {
  const databaseUrl = process.env.DATABASE_URL ?? 'file:./data/test.db'
  execSync('npx prisma db push --skip-generate', {
    cwd: apiServerDir,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: databaseUrl },
  })

  const blogDatabaseUrl = process.env.BLOG_DATABASE_URL ?? resolveMysqlTestUrl('dsl_blog_test')
  execSync('npx prisma db push --skip-generate --schema prisma-blog/schema.prisma', {
    cwd: apiServerDir,
    stdio: 'inherit',
    env: { ...process.env, BLOG_DATABASE_URL: blogDatabaseUrl },
  })

  const mainDatabaseUrl = process.env.MAIN_DATABASE_URL ?? resolveMysqlTestUrl('dsl_main_test')
  execSync('npx prisma db push --skip-generate --schema prisma-main/schema.prisma', {
    cwd: apiServerDir,
    stdio: 'inherit',
    env: { ...process.env, MAIN_DATABASE_URL: mainDatabaseUrl },
  })
}

export default setup
