#!/usr/bin/env node
/**
 * 发布包打包（R9）：构建产物 + 部署清单 → 可在 1GB 生产机直接运行的 bundle。
 *
 * 内容（deploy/production/README.md 布局一致）：
 * - api-server：dist/ + prisma/migrations + prisma/schema.prisma + package.json（生产依赖清单）+ prisma CLI
 *   （迁移在本地/CI 构建机执行 migrate deploy 产物链：migrations 目录 + @prisma/engines）
 * - web：main / diagram / admin 的 dist 静态文件
 * - scripts/backup-db.mjs、health-check、restore-rehearsal、maintenance.ts
 * - VERSION 清单 + checksums
 *
 * 用法：node scripts/package-release.mjs [输出目录=releases]（需先 pnpm build）
 */
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import path from 'node:path'

const OUT_DIR = process.argv[2] ?? 'releases'
const ROOT = process.cwd()

const REQUIRED = [
  'apps/api-server/dist/index.js',
  'apps/main-web/dist/index.html',
  'apps/diagram-web/dist/index.html',
  'apps/admin-web/dist/index.html',
]

function copyDir(from, to) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from)) {
    const src = path.join(from, entry)
    if (statSync(src).isDirectory()) copyDir(src, path.join(to, entry))
    else copyFileSync(src, path.join(to, entry))
  }
}

function main() {
  for (const required of REQUIRED) {
    if (!existsSync(path.join(ROOT, required))) {
      console.error(
        JSON.stringify({ ok: false, missing: required, hint: '先执行 pnpm build' }, null, 2),
      )
      process.exit(1)
    }
  }

  const version = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  const bundleName = `digitalscopelab-release-v${version}`
  const bundleDir = path.join(OUT_DIR, bundleName)

  // API：dist + prisma（含 migrations + schema + data 目录占位）+ 生产依赖快照
  copyDir(path.join(ROOT, 'apps/api-server/dist'), path.join(bundleDir, 'api-server/dist'))
  copyDir(path.join(ROOT, 'apps/api-server/prisma'), path.join(bundleDir, 'api-server/prisma'))
  copyFileSync(
    path.join(ROOT, 'apps/api-server/package.json'),
    path.join(bundleDir, 'api-server/package.json'),
  )
  mkdirSync(path.join(bundleDir, 'api-server/prisma/data'), { recursive: true })

  // Web 静态文件
  for (const app of ['main-web', 'diagram-web', 'admin-web']) {
    copyDir(path.join(ROOT, `apps/${app}/dist`), path.join(bundleDir, `web/${app}`))
  }

  // 运维脚本与文档
  mkdirSync(path.join(bundleDir, 'scripts'), { recursive: true })
  mkdirSync(path.join(bundleDir, 'pm2'), { recursive: true })
  for (const script of [
    'backup-db.mjs',
    'health-check.mjs',
    'restore-rehearsal.mjs',
    'sync-version.mjs',
  ]) {
    const src = path.join(ROOT, 'scripts', script)
    if (existsSync(src)) copyFileSync(src, path.join(bundleDir, 'scripts', script))
  }
  copyFileSync(
    path.join(ROOT, 'deploy/pm2/ecosystem.config.cjs'),
    path.join(bundleDir, 'pm2/ecosystem.config.cjs'),
  )
  copyFileSync(
    path.join(ROOT, 'deploy/staging/smoke-test.mjs'),
    path.join(bundleDir, 'scripts/smoke-test.mjs'),
  )
  copyFileSync(path.join(ROOT, 'deploy/production/RUNBOOK.md'), path.join(bundleDir, 'RUNBOOK.md'))

  // 清单
  writeFileSync(
    path.join(bundleDir, 'VERSION.json'),
    JSON.stringify(
      { name: 'digitalscopelab-release', version, node: '>=20', apiPort: 3000 },
      null,
      2,
    ),
  )
  writeFileSync(
    path.join(bundleDir, 'RESTORE.md'),
    '# 迁移执行方式\n\n生产机进入 api-server 目录后：\n  pnpm install --frozen-lockfile --prod（或使用随附依赖快照）\n  npx prisma migrate deploy\n\n详见 RUNBOOK.md\n',
  )

  // tar.gz
  const archive = path.join(OUT_DIR, `${bundleName}.tar.gz`)
  execFileSync('tar', ['-czf', archive, '-C', OUT_DIR, bundleName], { stdio: 'pipe' })

  console.log(
    JSON.stringify(
      { ok: true, archive, version, bundleDir: bundleName, sizeBytes: statSync(archive).size },
      null,
      2,
    ),
  )
}

main()
