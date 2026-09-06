#!/usr/bin/env node
/**
 * 备份恢复演练：最近一次备份 → 恢复到临时库 → Prisma 校验完整性。
 *
 * 用法：node scripts/restore-rehearsal.mjs [备份目录=backups]
 * 退出码 0 = 演练成功。真实生产恢复流程见 deploy/production/RUNBOOK.md。
 */
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import { tmpdir } from 'node:os'

const backupDir = process.argv[2] ?? 'backups'
if (!existsSync(backupDir)) {
  console.error(`备份目录不存在：${backupDir}`)
  process.exit(1)
}

const backups = readdirSync(backupDir)
  .filter((name) => name.startsWith('db-') && name.endsWith('.sqlite.gz'))
  .sort()
const latest = backups.at(-1)
if (latest === undefined) {
  console.error('备份目录中没有可用备份')
  process.exit(1)
}

const workDir = mkdtempSync(path.join(tmpdir(), 'dsl-restore-'))
const restoredDb = path.join(workDir, 'restored.db')

// @prisma/client 解析（双布局）：Release 工件 = <bundle>/api-server/node_modules；
// 仓库 = apps/api-server/node_modules。禁止假设仓库原始路径。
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
const { PrismaClient } = resolvePrismaClient()('@prisma/client')

try {
  writeFileSync(restoredDb, gunzipSync(readFileSync(path.join(backupDir, latest))))

  const prisma = new PrismaClient({ datasourceUrl: `file:${restoredDb}` })
  try {
    const integrity = await prisma.$queryRawUnsafe('PRAGMA integrity_check')
    const integrityText = JSON.stringify(integrity)
    if (!integrityText.includes('ok')) {
      throw new Error(`完整性校验失败：${integrityText}`)
    }

    const tables = await prisma.$queryRawUnsafe(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('User','Project','Diagram','AnalyticsEvent')",
    )
    const tableNames = tables.map((row) => row.name)
    const required = ['User', 'Project', 'Diagram', 'AnalyticsEvent']
    const missing = required.filter((name) => !tableNames.includes(name))
    if (missing.length > 0) {
      throw new Error(`恢复库缺少核心表：${missing.join(', ')}`)
    }

    const userRows = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS count FROM User')
    const userCount = Number(userRows[0]?.count ?? 0)

    console.log(
      JSON.stringify({
        ok: true,
        backup: latest,
        integrity: 'ok',
        tables: required,
        userCount,
      }),
    )
  } finally {
    await prisma.$disconnect()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}

// Windows 下 Prisma engine 异步关闭与 rmSync 存在竞态：临时目录交给系统清理
setTimeout(() => {
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch {
    // 清理失败不影响演练结论
  }
  process.exit(process.exitCode ?? 0)
}, 300)
