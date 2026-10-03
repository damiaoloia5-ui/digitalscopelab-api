import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { resolveMysqlTestUrl } from './mysql-test-url'

/**
 * Vitest globalSetup：
 * - 为就绪探针测试准备独立的 SQLite 测试库（prisma db push）；
 * - 为 Blog CMS 写侧测试准备独立的 MySQL 测试库 dsl_blog_test / dsl_main_test /
 *   dsl_open_test（blog 镜像 schema / main schema / open schema db push；
 *   本机开发容器 3316）。
 *
 * 稳定化（Phase 4）：schema 与目标库地址未变时跳过 db push——
 * 连续重跑测试不再反复对共享 MySQL 容器做 DDL 推送，
 * 消除由此引入的偶发连接/锁抖动。指纹标记落在 gitignore 的
 * prisma/data/ 下；schema 变更或切换测试库后自动恢复推送。
 */

const apiServerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const SQLITE_URL = () => process.env.DATABASE_URL ?? 'file:./data/test.db'
const BLOG_URL = () => process.env.BLOG_DATABASE_URL ?? resolveMysqlTestUrl('dsl_blog_test')
const MAIN_URL = () => process.env.MAIN_DATABASE_URL ?? resolveMysqlTestUrl('dsl_main_test')
const OPEN_URL = () => process.env.OPEN_DATABASE_URL ?? resolveMysqlTestUrl('dsl_open_test')

function fingerprint(): string {
  const parts: string[] = [SQLITE_URL(), BLOG_URL(), MAIN_URL(), OPEN_URL()]
  for (const schema of [
    'prisma/schema.prisma',
    'prisma-blog/schema.prisma',
    'prisma-main/schema.prisma',
    'prisma-open/schema.prisma',
  ]) {
    const text = readFileSync(path.join(apiServerDir, schema))
    parts.push(`${schema}:${createHash('sha256').update(text).digest('hex')}`)
  }
  return createHash('sha256').update(parts.join('\n')).digest('hex')
}

const MARKER_FILE = path.join(apiServerDir, 'prisma', 'data', '.test-schema-fingerprint')

export function setup(): void {
  const current = fingerprint()
  if (existsSync(MARKER_FILE) && readFileSync(MARKER_FILE, 'utf8').trim() === current) {
    console.log('[global-setup] schema 与测试库地址未变，跳过 db push')
    return
  }

  // --accept-data-loss：三个目标均为一次性测试库（dsl_blog_test / dsl_main_test /
  // test.db），唯一索引重建等 DDL 触发的 Prisma 数据丢失警告在此可安全放行
  execSync('npx prisma db push --skip-generate --accept-data-loss', {
    cwd: apiServerDir,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: SQLITE_URL() },
  })
  execSync(
    'npx prisma db push --skip-generate --accept-data-loss --schema prisma-blog/schema.prisma',
    {
      cwd: apiServerDir,
      stdio: 'inherit',
      env: { ...process.env, BLOG_DATABASE_URL: BLOG_URL() },
    },
  )
  execSync(
    'npx prisma db push --skip-generate --accept-data-loss --schema prisma-main/schema.prisma',
    {
      cwd: apiServerDir,
      stdio: 'inherit',
      env: { ...process.env, MAIN_DATABASE_URL: MAIN_URL() },
    },
  )
  execSync(
    'npx prisma db push --skip-generate --accept-data-loss --schema prisma-open/schema.prisma',
    {
      cwd: apiServerDir,
      stdio: 'inherit',
      env: { ...process.env, OPEN_DATABASE_URL: OPEN_URL() },
    },
  )

  // 全部推送成功后才落标记：失败/中断的运行不会跳过下一次推送
  writeFileSync(MARKER_FILE, `${current}\n`)
}

export default setup
