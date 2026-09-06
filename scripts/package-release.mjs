#!/usr/bin/env node
/**
 * 发布包打包（C1 修正版）：构建产物 + 部署清单 → 可独立部署的 bundle。
 *
 * 关键修正（相对 v0.11 版本）：
 * 1. prisma/data 只保留空目录 + .gitkeep——绝不打包 dev.db/test.db/WAL/SHM；
 * 2. api-server/package.json 生成"自包含发布清单"：剥离 workspace:* 依赖
 *    （@digitalscopelab/* 已由 tsup noExternal 内联进 dist），保留真实运行时依赖，
 *    追加 prisma CLI（migrate deploy 需要）——解压后 pnpm install --prod 即可运行；
 * 3. 打包前硬审计：bundle 内出现 DB/.env/私钥/node_modules/coverage/.git 直接失败；
 * 4. maintenance 运行时入口（dist/scripts/maintenance.js）随包携带。
 *
 * 用法：node scripts/package-release.mjs [输出目录=releases]（需先 pnpm build）
 */
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import path from 'node:path'

const OUT_DIR = process.argv[2] ?? 'releases'
const ROOT = process.cwd()

const REQUIRED = [
  'apps/api-server/dist/index.js',
  'apps/api-server/dist/scripts/maintenance-cli.js',
  'apps/main-web/dist/index.html',
  'apps/diagram-web/dist/index.html',
  'apps/admin-web/dist/index.html',
]

/** 复制目录，支持按文件排除（数据库等） */
function copyDir(from, to, { exclude = () => false } = {}) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from)) {
    const src = path.join(from, entry)
    if (statSync(src).isDirectory()) copyDir(src, path.join(to, entry), { exclude })
    else if (!exclude(src)) copyFileSync(src, path.join(to, entry))
  }
}

function* walkFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) yield* walkFiles(full)
    else yield full
  }
}

/** 生成自包含 api-server 发布清单 */
function buildReleasePackageJson(original) {
  const pkg = JSON.parse(JSON.stringify(original))
  delete pkg.devDependencies
  const deps = { ...(pkg.dependencies ?? {}) }
  // workspace 包已内联进 dist（tsup noExternal），残留 workspace:* 引用会让独立安装失败
  for (const name of Object.keys(deps)) {
    if (name.startsWith('@digitalscopelab/')) delete deps[name]
  }
  // migrate deploy 需要 prisma CLI；发布包把它放进生产依赖（版本取 devDependencies 中锁定版本）
  const prismaCliVersion = original.devDependencies?.prisma
  if (prismaCliVersion === undefined) throw new Error('api-server devDependencies 缺少 prisma CLI')
  deps.prisma = prismaCliVersion
  pkg.dependencies = deps
  pkg.scripts = {
    start: 'node dist/index.js',
    migrate: 'prisma migrate deploy',
    generate: 'prisma generate',
    maintenance: 'node dist/scripts/maintenance-cli.js',
  }
  return pkg
}

/** pnpm 10/11 默认阻止依赖构建脚本；allowlist 的新家是 pnpm-workspace.yaml
 *  （package.json 的 pnpm 字段自 pnpm 11 起不再读取）——随包携带。 */
function buildReleasePnpmWorkspaceYaml() {
  // 不写注释：pnpm 内置 YAML 解析器对含全角括号的中文注释报 bad indentation
  return [
    'onlyBuiltDependencies:',
    '  - prisma',
    '  - "@prisma/client"',
    '  - "@prisma/engines"',
    '  - "@node-rs/argon2"',
    '',
  ].join('\n')
}

/** 硬审计：DB/env/密钥/开发垃圾零容忍，输出文件清单计数 */
function auditBundle(bundleDir) {
  const counts = { db: 0, env: 0, secret: 0, nodeModules: 0, coverage: 0, git: 0, totalFiles: 0 }
  const violations = []
  for (const file of walkFiles(bundleDir)) {
    counts.totalFiles += 1
    const rel = path.relative(bundleDir, file).replaceAll('\\', '/')
    const base = path.basename(rel)
    if (/\.(db|sqlite|sqlite3)$/i.test(base) || /-(wal|shm)$/i.test(base)) {
      counts.db += 1
      violations.push(`数据库文件：${rel}`)
    }
    if (base.startsWith('.env') && base !== '.env.example' && base !== '.env.production.example') {
      counts.env += 1
      violations.push(`环境变量文件：${rel}`)
    }
    if (rel.includes('node_modules/')) {
      counts.nodeModules += 1
      violations.push(`node_modules：${rel}`)
    }
    if (rel.startsWith('coverage/') || rel.includes('/coverage/')) {
      counts.coverage += 1
      violations.push(`coverage：${rel}`)
    }
    if (rel.startsWith('.git/') || rel.includes('/.git/')) {
      counts.git += 1
      violations.push(`git 元数据：${rel}`)
    }
    if (/\.(js|mjs|cjs|json|pem|key|txt)$/i.test(base)) {
      const head = readFileSync(file, 'utf8').slice(0, 4096)
      if (/-----BEGIN (RSA |EC |OPENSSH |PGP |)?PRIVATE KEY-----/.test(head)) {
        counts.secret += 1
        violations.push(`私钥材料：${rel}`)
      }
    }
  }
  return { counts, violations }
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
  if (existsSync(bundleDir)) rmSync(bundleDir, { recursive: true, force: true })

  // API：dist（含 maintenance 入口）+ prisma（migrations + schema；数据库文件排除）
  copyDir(path.join(ROOT, 'apps/api-server/dist'), path.join(bundleDir, 'api-server/dist'))
  copyDir(path.join(ROOT, 'apps/api-server/prisma'), path.join(bundleDir, 'api-server/prisma'), {
    exclude: (src) =>
      statSync(src).isFile() &&
      (/\.(db|sqlite|sqlite3)$/i.test(path.basename(src)) ||
        /-(wal|shm)$/i.test(path.basename(src))),
  })
  mkdirSync(path.join(bundleDir, 'api-server/prisma/data'), { recursive: true })
  writeFileSync(path.join(bundleDir, 'api-server/prisma/data/.gitkeep'), '')
  copyFileSync(path.join(ROOT, '.env.example'), path.join(bundleDir, 'api-server/.env.example'))
  const originalPkg = JSON.parse(
    readFileSync(path.join(ROOT, 'apps/api-server/package.json'), 'utf8'),
  )
  writeFileSync(
    path.join(bundleDir, 'api-server/package.json'),
    JSON.stringify(buildReleasePackageJson(originalPkg), null, 2) + '\n',
  )
  writeFileSync(
    path.join(bundleDir, 'api-server/pnpm-workspace.yaml'),
    buildReleasePnpmWorkspaceYaml(),
  )
  // 可复现安装（审计 H13）：在 bundle 的 api-server 内生成独立 lockfile——
  // 发布清单的 semver 范围被冻结为具体版本，`pnpm install --prod --frozen-lockfile`
  // 两个月后安装结果一致。
  execFileSync('pnpm', ['install', '--prod', '--lockfile-only'], {
    cwd: path.join(bundleDir, 'api-server'),
    stdio: 'pipe',
    shell: process.platform === 'win32',
  })

  // Web 静态文件
  for (const app of ['main-web', 'diagram-web', 'admin-web']) {
    copyDir(path.join(ROOT, `apps/${app}/dist`), path.join(bundleDir, `web/${app}`))
  }

  // 运维脚本与部署配置
  mkdirSync(path.join(bundleDir, 'scripts'), { recursive: true })
  for (const script of [
    'backup-db.mjs',
    'health-check.mjs',
    'restore-rehearsal.mjs',
    'sync-version.mjs',
  ]) {
    copyFileSync(path.join(ROOT, 'scripts', script), path.join(bundleDir, 'scripts', script))
  }
  copyFileSync(
    path.join(ROOT, 'deploy/staging/smoke-test.mjs'),
    path.join(bundleDir, 'scripts/smoke-test.mjs'),
  )
  mkdirSync(path.join(bundleDir, 'pm2'), { recursive: true })
  copyFileSync(
    path.join(ROOT, 'deploy/pm2/ecosystem.config.cjs'),
    path.join(bundleDir, 'pm2/ecosystem.config.cjs'),
  )
  mkdirSync(path.join(bundleDir, 'nginx'), { recursive: true })
  copyFileSync(
    path.join(ROOT, 'deploy/nginx/digitalscopelab.conf.example'),
    path.join(bundleDir, 'nginx/digitalscopelab.conf.example'),
  )
  copyFileSync(path.join(ROOT, 'deploy/production/RUNBOOK.md'), path.join(bundleDir, 'RUNBOOK.md'))

  // 版本清单
  writeFileSync(
    path.join(bundleDir, 'VERSION.json'),
    JSON.stringify(
      { name: 'digitalscopelab-release', version, node: '>=20', apiPort: 3000 },
      null,
      2,
    ),
  )

  // Staging 配置校验（ADR-018）：staging 模板不得引用生产 API（防 Staging→Production 串环境）
  for (const app of ['main-web', 'diagram-web', 'admin-web']) {
    const stagingConfig = path.join(bundleDir, `web/${app}/config.staging.js`)
    if (existsSync(stagingConfig)) {
      const text = readFileSync(stagingConfig, 'utf8')
      if (text.includes('api.digitalscopelab.com')) {
        rmSync(bundleDir, { recursive: true, force: true })
        console.error(
          JSON.stringify(
            { ok: false, violation: `web/${app}/config.staging.js 引用了生产 API 地址` },
            null,
            2,
          ),
        )
        process.exit(1)
      }
    }
  }

  // 硬审计（失败即中止并清理，不产出工件）
  const { counts, violations } = auditBundle(bundleDir)
  if (violations.length > 0) {
    rmSync(bundleDir, { recursive: true, force: true })
    console.error(JSON.stringify({ ok: false, audit: counts, violations }, null, 2))
    process.exit(1)
  }

  // tar.gz
  const archive = path.join(OUT_DIR, `${bundleName}.tar.gz`)
  execFileSync('tar', ['-czf', archive, '-C', OUT_DIR, bundleName], { stdio: 'pipe' })

  console.log(
    JSON.stringify(
      {
        ok: true,
        archive,
        version,
        bundleDir: bundleName,
        sizeBytes: statSync(archive).size,
        audit: counts,
      },
      null,
      2,
    ),
  )
}

main()
