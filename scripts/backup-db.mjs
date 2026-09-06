#!/usr/bin/env node
/**
 * SQLite 备份（在线安全备份 + gzip + 轮转）。
 *
 * 用法：node scripts/backup-db.mjs [数据库文件路径] [备份目录] [保留份数=7]
 * 路径解析顺序（仓库 / Release 工件两种布局都能跑）：
 *   1. 显式参数
 *   2. DATABASE_URL（file: 相对路径按 prisma/schema.prisma 所在目录解析，与 Prisma 一致）
 *   3. 仓库默认 apps/api-server/prisma/data/dev.db
 * 原理：SQLite `VACUUM INTO` 生成在线一致性快照（等价 .backup），随后 gzip 压缩轮转。
 *       无外部 CLI 依赖（跨平台，生产 Linux 同样适用）。
 */
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import path from 'node:path'

function resolveDatabasePath(explicit) {
  if (explicit !== undefined) return explicit
  const url = process.env.DATABASE_URL
  if (typeof url === 'string' && url.startsWith('file:')) {
    let target = url.slice('file:'.length).replace(/\?.*$/, '')
    if (!path.isAbsolute(target)) {
      // Prisma 约定：相对路径相对 schema.prisma 所在目录
      const schemaDir = existsSync('prisma/schema.prisma')
        ? path.resolve('prisma')
        : path.resolve('api-server/prisma') // Release 工件：脚本在 bundle 根 scripts/ 下运行
      target = path.join(schemaDir, target)
    }
    return target
  }
  return 'apps/api-server/prisma/data/dev.db'
}

const args = process.argv.slice(2)
const databasePath = resolveDatabasePath(args[0])
const backupDir = args[1] ?? 'backups'
const keep = Number.parseInt(args[2] ?? '7', 10)

if (!existsSync(databasePath)) {
  console.error(`数据库文件不存在：${databasePath}（可用参数或 DATABASE_URL 指定）`)
  process.exit(1)
}
mkdirSync(backupDir, { recursive: true })

// @prisma/client 解析：Release 布局在 api-server/node_modules；仓库布局在 apps/api-server
function resolvePrismaClient() {
  const candidates = [
    path.resolve('api-server/node_modules/@prisma/client'),
    path.resolve('apps/api-server/node_modules/@prisma/client'),
    path.resolve('node_modules/@prisma/client'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return createRequire(path.join(candidate, 'noop.js'))
  }
  return createRequire(path.resolve('package.json'))
}
const clientRequire = resolvePrismaClient()
const { PrismaClient } = clientRequire('@prisma/client')

const prisma = new PrismaClient({
  datasourceUrl: `file:${path.resolve(databasePath)}`,
})

const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const snapshotPath = path.resolve(backupDir, `db-${timestamp}.snapshot`)

try {
  // VACUUM INTO 不接受绑定参数，路径由本脚本生成（无注入面）
  await prisma.$executeRawUnsafe(`VACUUM INTO '${snapshotPath.replace(/\\/g, '/')}'`)

  const compressed = gzipSync((await import('node:fs')).readFileSync(snapshotPath))
  const finalPath = path.join(backupDir, `db-${timestamp}.sqlite.gz`)
  writeFileSync(finalPath, compressed)
  unlinkSync(snapshotPath)

  // 轮转：按名称排序（含时间戳）淘汰最旧
  const backups = readdirSync(backupDir)
    .filter((name) => name.startsWith('db-') && name.endsWith('.sqlite.gz'))
    .sort()
  for (const stale of backups.slice(0, Math.max(0, backups.length - keep))) {
    unlinkSync(path.join(backupDir, stale))
  }

  console.log(
    JSON.stringify({
      ok: true,
      backup: finalPath,
      sizeBytes: compressed.length,
      kept: Math.min(backups.length + 1, keep),
      timestamp,
    }),
  )
} finally {
  await prisma.$disconnect()
}
