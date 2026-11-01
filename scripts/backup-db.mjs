#!/usr/bin/env node
/**
 * SQLite 备份（在线安全备份 + gzip + Envelope 加密 + 轮转）。
 *
 * 用法：node scripts/backup-db.mjs [数据库文件路径] [备份目录] [保留份数=7]
 * 路径解析顺序（仓库 / Release 工件两种布局都能跑）：
 *   1. 显式参数
 *   2. DATABASE_URL（file: 相对路径按 prisma/schema.prisma 所在目录解析，与 Prisma 一致）
 *   3. 仓库默认 apps/api-server/prisma/data/dev.db
 * 原理：SQLite `VACUUM INTO` 生成在线一致性快照（等价 .backup），gzip 压缩，
 *       随后 Envelope 加密（Phase 6.1：DSL_KEYS_DIR 配置时输出 *.sqlite.gz.dslenc，
 *       密钥与备份分离；未配置密钥环时明确降级为明文并在输出标记——生产
 *       应配置密钥环，见 ENCRYPTED_BACKUP_RESTORE_RUNBOOK.md）。
 *       无外部 CLI 依赖（跨平台，生产 Linux 同样适用）。
 */
import { createRequire } from 'node:module'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { gzipSync } from 'node:zlib'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

function sealIfConfigured(gzPath) {
  const keysDir = process.env.DSL_KEYS_DIR
  if (keysDir === undefined || keysDir.length === 0) {
    return { encrypted: false, file: gzPath }
  }
  // 复用 api-server 加密实现（tsx 入口；仓库/工件两种布局）
  const entry = [
    'apps/api-server/src/scripts/backup-crypto.ts',
    'api-server/dist/scripts/backup-crypto.js',
  ]
    .map((rel) => path.resolve(rel))
    .find((abs) => existsSync(abs))
  if (entry === undefined) {
    console.error('DSL_KEYS_DIR 已配置但未找到 backup-crypto 入口（先构建或使用仓库布局）')
    throw new Error('backup-crypto entry missing')
  }
  const isTs = entry.endsWith('.ts')
  const command = isTs ? process.execPath : process.execPath
  const args = isTs
    ? [
        path.resolve('apps/api-server/node_modules/tsx/dist/cli.mjs'),
        entry,
        'seal',
        '--keys',
        keysDir,
        '--file',
        gzPath,
      ]
    : [entry, 'seal', '--keys', keysDir, '--file', gzPath]
  const result = spawnSync(command, args, { stdio: 'inherit', env: process.env })
  if (result.status !== 0) {
    throw new Error('备份加密失败；清理临时明文，保留上一份完整备份')
  }
  unlinkSync(gzPath)
  return { encrypted: true, file: `${gzPath}.dslenc` }
}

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
if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('保留份数必须为正整数')

// Phase 6.7 审计修复（fail-closed）：生产环境未配置密钥环时禁止产生明文备份——
// 直接非零退出，不落任何产物。开发/测试环境保留显式明文降级（输出中标记）。
const isProductionEnv =
  process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production'
const keysConfigured =
  typeof process.env.DSL_KEYS_DIR === 'string' && process.env.DSL_KEYS_DIR.length > 0
if (isProductionEnv && !keysConfigured) {
  console.error(
    '[backup] 拒绝执行：NODE_ENV/APP_ENV=production 且未配置 DSL_KEYS_DIR——' +
      '生产备份必须使用密钥环加密（Envelope *.dslenc）。配置 /etc/digitalscopelab/keys 后重试；' +
      '开发/测试环境请显式 unset NODE_ENV 或设置 DSL_KEYS_DIR。',
  )
  process.exit(1)
}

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
const staging = mkdtempSync(path.resolve(backupDir, '.pending-'))
const snapshotPath = path.join(staging, `db-${timestamp}.snapshot`)

try {
  // VACUUM INTO 不接受绑定参数，路径由本脚本生成（无注入面）
  await prisma.$executeRawUnsafe(
    `VACUUM INTO '${snapshotPath.replace(/\\/g, '/').replace(/'/g, "''")}'`,
  )

  const compressed = gzipSync((await import('node:fs')).readFileSync(snapshotPath))
  const gzPath = path.join(staging, `db-${timestamp}.sqlite.gz`)
  writeFileSync(gzPath, compressed, { mode: 0o600 })
  unlinkSync(snapshotPath)

  const finalArtifact = sealIfConfigured(gzPath)
  const finalPath = path.join(backupDir, path.basename(finalArtifact.file))
  renameSync(finalArtifact.file, finalPath)

  // 轮转：按名称排序（含时间戳）淘汰最旧（.dslenc 与明文一并纳入清理）
  const backups = readdirSync(backupDir)
    .filter(
      (name) =>
        name.startsWith('db-') &&
        (name.endsWith('.sqlite.gz') || name.endsWith('.sqlite.gz.dslenc')),
    )
    .sort()
  for (const stale of backups.slice(0, Math.max(0, backups.length - keep))) {
    unlinkSync(path.join(backupDir, stale))
  }

  console.log(
    JSON.stringify({
      ok: true,
      backup: finalPath,
      encrypted: finalArtifact.encrypted,
      sizeBytes: compressed.length,
      kept: Math.min(backups.length, keep),
      timestamp,
    }),
  )
} finally {
  for (const name of readdirSync(staging)) unlinkSync(path.join(staging, name))
  rmdirSync(staging)
  await prisma.$disconnect()
}
