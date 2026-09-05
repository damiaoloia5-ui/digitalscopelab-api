import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

/**
 * Vitest globalSetup：为就绪探针测试准备独立的 SQLite 测试库。
 * 通过 prisma db push 同步结构（P0 为空 Schema，仅建立数据库文件）。
 */

const apiServerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function setup(): void {
  const databaseUrl = process.env.DATABASE_URL ?? 'file:./data/test.db'
  execSync('npx prisma db push --skip-generate', {
    cwd: apiServerDir,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: databaseUrl },
  })
}

export default setup
