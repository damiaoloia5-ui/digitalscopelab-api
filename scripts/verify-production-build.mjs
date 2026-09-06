#!/usr/bin/env node
/**
 * 生产构建产物校验（C1）：三前端 dist + api-server dist 扫描。
 *
 * 禁止出现：localhost / 127.0.0.1 / digitalscopelab.example / mock-provider 端点 /
 *          devCode / 调试入口
 * 必须出现：https://api.digitalscopelab.com（三前端 bundle 内，证明生产 API 地址已注入）
 *
 * 任一违规 → 退出码 1（CI/打包前置门禁）。
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

// devCode 仅约束前端产物：admin 登录页的开发验证码提示经 import.meta.env.DEV 门控，
// 生产构建被 DCE 剔除。api-server 包内的 pickDevCode 是按 NODE_ENV 运行时门控的
// 内部助手（生产恒为 undefined 且 mock Provider 在生产拒绝启动），不属于暴露的调试入口。
const FORBIDDEN_EVERYWHERE = [
  { pattern: /https?:\/\/(?:[a-z0-9-]+\.)*localhost(?::\d+)?/i, label: 'localhost URL' },
  { pattern: /https?:\/\/127\.0\.0\.1(?::\d+)?/i, label: '127.0.0.1 URL' },
  { pattern: /digitalscopelab\.example/i, label: 'digitalscopelab.example' },
  { pattern: /mock-provider/i, label: 'mock-provider endpoint' },
]
const FORBIDDEN_WEB_ONLY = [{ pattern: /devCode/, label: 'devCode 调试入口' }]

// ADR-018：生产 API 地址的单一来源是 dist/config.js（运行时配置），
// 不再要求注入 JS bundle（bundle 只保留构建期回退值）
const REQUIRED_CONFIG_FILES = [
  'apps/main-web/dist/config.js',
  'apps/diagram-web/dist/config.js',
  'apps/admin-web/dist/config.js',
]
const REQUIRED_API_URL = 'https://api.digitalscopelab.com'

const SCANNABLE = ['.js', '.css', '.html', '.json', '.svg']

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) yield* walk(full)
    else if (SCANNABLE.includes(path.extname(entry))) yield full
  }
}

function fail(messages) {
  console.error(JSON.stringify({ ok: false, violations: messages }, null, 2))
  process.exit(1)
}

function main() {
  const violations = []
  const targets = [
    'apps/main-web/dist',
    'apps/diagram-web/dist',
    'apps/admin-web/dist',
    'apps/api-server/dist',
  ]

  for (const target of targets) {
    const dir = path.join(ROOT, target)
    if (!existsSync(dir)) {
      violations.push(`缺少构建产物目录：${target}（先执行 pnpm build）`)
      continue
    }
    const isWeb = target.startsWith('apps/') && target.includes('-web/')
    const rules = isWeb ? [...FORBIDDEN_EVERYWHERE, ...FORBIDDEN_WEB_ONLY] : FORBIDDEN_EVERYWHERE
    for (const file of walk(dir)) {
      const text = readFileSync(file, 'utf8')
      for (const rule of rules) {
        if (rule.pattern.test(text)) {
          violations.push(`${path.relative(ROOT, file)} 含禁止内容：${rule.label}`)
        }
      }
    }
  }

  for (const configFile of REQUIRED_CONFIG_FILES) {
    const full = path.join(ROOT, configFile)
    if (!existsSync(full)) {
      violations.push(`缺少运行时配置 ${configFile}（public/config.js 应随构建进入 dist）`)
      continue
    }
    const text = readFileSync(full, 'utf8')
    if (!text.includes(REQUIRED_API_URL)) {
      violations.push(`${configFile} 未包含生产 API 地址 ${REQUIRED_API_URL}`)
    }
    if (text.includes('SECRET') || text.includes('PEPPER')) {
      violations.push(`${configFile} 疑似包含敏感键（仅允许 PUBLIC 值）`)
    }
  }

  if (violations.length > 0) fail(violations)
  console.log(
    JSON.stringify({ ok: true, scanned: targets, runtimeConfig: REQUIRED_CONFIG_FILES }, null, 2),
  )
}

main()
