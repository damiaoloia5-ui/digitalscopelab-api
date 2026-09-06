#!/usr/bin/env node
/**
 * 运行时配置校验（G1 / ADR-018）：
 * - Production config.js：必须包含 https://api.digitalscopelab.com，environment=production
 * - Staging config.staging.js：不得引用生产 API/域名，environment=staging（占位符由部署方替换）
 * 用法：node scripts/verify-release-config.mjs [bundleWebDir]
 *   bundleWebDir 缺省校验源码 apps/<app>/public（构建前门禁）；传入 Release 的 web 目录校验工件。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const PROD_API = 'https://api.digitalscopelab.com'
const PROD_DOMAINS = [
  'api.digitalscopelab.com',
  'diagram.digitalscopelab.com',
  'admin.digitalscopelab.com',
  'digitalscopelab.com',
]

const target = process.argv[2]
const roots = target
  ? ['main-web', 'diagram-web', 'admin-web'].map((app) => ({ app, dir: path.join(target, app) }))
  : ['main-web', 'diagram-web', 'admin-web'].map((app) => ({
      app,
      dir: path.join('apps', app, 'public'),
    }))

const violations = []
for (const { app, dir } of roots) {
  const prod = path.join(dir, 'config.js')
  const staging = path.join(dir, 'config.staging.js')
  if (!existsSync(prod)) {
    violations.push(`${app}: 缺少 config.js`)
    continue
  }
  const prodText = readFileSync(prod, 'utf8')
  if (!prodText.includes(PROD_API)) violations.push(`${app}/config.js 缺少生产 API 地址`)
  if (!prodText.includes("environment: 'production'")) {
    violations.push(`${app}/config.js environment 必须为 production`)
  }
  if (existsSync(staging)) {
    const stagingText = readFileSync(staging, 'utf8')
    for (const domain of PROD_DOMAINS) {
      if (stagingText.includes(domain) && !stagingText.includes(`<${domain}`)) {
        violations.push(`${app}/config.staging.js 引用了生产域名 ${domain}`)
      }
    }
    if (!stagingText.includes("environment: 'staging'")) {
      violations.push(`${app}/config.staging.js environment 必须为 staging`)
    }
  } else {
    violations.push(`${app}: 缺少 config.staging.js 模板`)
  }
}

if (violations.length > 0) {
  console.error(JSON.stringify({ ok: false, violations }, null, 2))
  process.exit(1)
}
console.log(JSON.stringify({ ok: true, checked: roots.map((r) => r.app) }, null, 2))
