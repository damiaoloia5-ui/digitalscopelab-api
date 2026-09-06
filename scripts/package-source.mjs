#!/usr/bin/env node
/**
 * 源码包打包（R9）：排除 node_modules / dist / .env* / 数据库 / 备份 / 日志 / 缓存 / .git / releases，
 * 并做密钥安全检查（含 .env / 私钥文件 / 疑似硬编码 Secret 模式）。任何命中直接失败。
 *
 * 用法：node scripts/package-source.mjs [输出目录=releases]
 */
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

const OUT_DIR = process.argv[2] ?? 'releases'
const ROOT = process.cwd()

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.git',
  'backups',
  'releases',
  'tmp',
  '.vite',
  '.cache',
  'logs',
  '.vscode',
])
const EXCLUDED_FILES = new Set(['pnpm-lock.yaml.sha256', 'tsconfig.tsbuildinfo', '.vscode.zip'])
const EXCLUDED_FILE_PATTERNS = [
  /\.zip$/,
  /^\.env($|\.)/,
  /\.db(-journal|-wal|-shm)?$/,
  /\.sqlite($|\.)/,
  /\.log$/,
  /\.tsbuildinfo$/,
  /\.tar\.gz$/,
]

function shouldExcludeDir(name) {
  return EXCLUDED_DIRS.has(name)
}

const ENV_TEMPLATE_ALLOWLIST = /^\.env(\.\w+)?\.example$/

function shouldExcludeFile(name) {
  if (ENV_TEMPLATE_ALLOWLIST.test(name)) return false
  if (EXCLUDED_FILES.has(name)) return true
  return EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(name))
}

function collectFiles(dir, base = dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (shouldExcludeDir(entry)) continue
      collectFiles(full, base, acc)
    } else if (stat.isFile()) {
      if (shouldExcludeFile(entry)) continue
      acc.push({ abs: full, rel: path.relative(base, full) })
    }
  }
  return acc
}

function readHead(filePath, bytes = 8192) {
  const fd = openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = readSync(fd, buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

/** 已知的开发占位值（非真实密钥）——安全检查白名单 */
const KNOWN_DEV_VALUES = new Set([
  'development-only-pepper-change-me',
  'release-candidate-pepper-0.9.0',
  'real-random-pepper-32bytes-0001',
  'unit-test-pepper-0123456789abcdef',
  'not-the-old-1',
  'wrong-pass-1',
])

/** 密钥安全检查：源码包绝不包含 .env / 私钥 / secret 命名文件与硬编码特征值 */
function safetyCheck(files) {
  const issues = []
  for (const file of files) {
    const lower = file.rel.toLowerCase()
    const base = path.basename(lower)
    const isEnvTemplate = /^\.env(\.\w+)?\.example$/.test(base)
    if (!isEnvTemplate && (/^\.env($|\.)/.test(base) || /\.env\./.test(lower))) {
      issues.push(`包含 env 文件：${file.rel}`)
      continue
    }
    if (/(private[_-]?key|id_rsa|id_ed25519|\.pem$|\.p12$)/.test(lower)) {
      issues.push(`疑似私钥文件：${file.rel}`)
      continue
    }
    if (/\.(ts|js|mjs|json)$/.test(lower)) {
      const head = readHead(file.abs)
      const pattern =
        /(?:SECRET|PASSWORD|TOKEN|API[_-]?KEY|PEPPER)\s*[:=]\s*['"]([A-Za-z0-9+/=_-]{12,})['"]/gi
      for (const match of head.matchAll(pattern)) {
        const value = match[1]
        if (value !== undefined && !KNOWN_DEV_VALUES.has(value)) {
          issues.push(`疑似硬编码密钥：${file.rel}（${match[0]?.slice(0, 40)}…）`)
        }
      }
    }
  }
  return issues
}

function tarCzf(fileList, tarPath) {
  const listPath = `${tarPath}.list`
  writeFileSync(listPath, fileList.map((f) => f.rel.replaceAll('\\', '/')).join('\n'))
  try {
    execFileSync('tar', ['--exclude-vcs', '-czf', tarPath, '-T', listPath], {
      stdio: 'pipe',
      cwd: ROOT,
    })
  } finally {
    unlinkSync(listPath)
  }
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true })
  const files = collectFiles(ROOT)

  const issues = safetyCheck(files)
  if (issues.length > 0) {
    console.error(JSON.stringify({ ok: false, stage: 'safety-check', issues }, null, 2))
    process.exit(1)
  }

  const version = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
  const tarPath = path.join(OUT_DIR, `digitalscopelab-source-v${version}.tar.gz`)
  tarCzf(files, tarPath)

  console.log(
    JSON.stringify({
      ok: true,
      archive: tarPath,
      sizeBytes: statSync(tarPath).size,
      fileCount: files.length,
      version,
    }),
  )
}

main()
