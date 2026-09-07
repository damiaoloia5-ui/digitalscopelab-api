#!/usr/bin/env node
/**
 * 生产构建产物校验（api 仓范围，ADR-026 拆分后）：api-server dist 扫描。
 *
 * 禁止出现：localhost / 127.0.0.1 / digitalscopelab.example / mock-provider 端点
 * 任一违规 → 退出码 1（CI/打包前置门禁）。
 *
 * 说明：前端 bundle / 运行时 config.js 校验已随仓拆分迁移至
 * digitalscopelab-diagram 与 digitalscopelab-admin 各自的
 * verify-production-build 脚本（本仓不再持有前端产物）。
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()

const FORBIDDEN_EVERYWHERE = [
  { pattern: /https?:\/\/(?:[a-z0-9-]+\.)*localhost(?::\d+)?/i, label: 'localhost URL' },
  { pattern: /https?:\/\/127\.0\.0\.1(?::\d+)?/i, label: '127.0.0.1 URL' },
  { pattern: /digitalscopelab\.example/i, label: 'digitalscopelab.example' },
  { pattern: /mock-provider/i, label: 'mock-provider endpoint' },
]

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
  const targets = ['apps/api-server/dist']

  for (const target of targets) {
    const dir = path.join(ROOT, target)
    if (!existsSync(dir)) {
      violations.push(`缺少构建产物目录：${target}（先执行 pnpm build）`)
      continue
    }
    for (const file of walk(dir)) {
      const text = readFileSync(file, 'utf8')
      for (const rule of FORBIDDEN_EVERYWHERE) {
        if (rule.pattern.test(text)) {
          violations.push(`${path.relative(ROOT, file)} 含禁止内容：${rule.label}`)
        }
      }
    }
  }

  if (violations.length > 0) fail(violations)
  console.log(JSON.stringify({ ok: true, scanned: targets }, null, 2))
}

main()
