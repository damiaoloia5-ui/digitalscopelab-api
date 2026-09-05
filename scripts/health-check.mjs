#!/usr/bin/env node
/**
 * 轻量健康监控：探测 /health 与 /health/ready，采样本机磁盘与内存。
 * 输出单行 JSON，适合 cron 记录或喂给告警脚本。
 *
 * 用法：node scripts/health-check.mjs [BASE_URL=http://localhost:3000]
 */
import { execSync } from 'node:child_process'

const baseUrl = process.argv[2] ?? 'http://localhost:3000'

async function probe(path) {
  const startedAt = Date.now()
  try {
    const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(5000) })
    let body = null
    try {
      body = await response.json()
    } catch {
      // 非 JSON
    }
    return { ok: response.ok, status: response.status, latencyMs: Date.now() - startedAt, body }
  } catch (error) {
    return { ok: false, status: 0, latencyMs: Date.now() - startedAt, error: String(error) }
  }
}

function sampleDisk() {
  try {
    // POSIX: 输出 KB;若失败（如 Windows 无 df）返回 null
    const output = execSync(`df -k ${process.cwd()} | tail -1`, { encoding: 'utf8' }).trim()
    const parts = output.split(/\\s+/)
    const total = Number(parts[1]) * 1024
    const used = Number(parts[2]) * 1024
    return { totalBytes: total, usedBytes: used, usedRatio: used / total }
  } catch {
    return null
  }
}

function sampleMemory() {
  const usage = process.memoryUsage()
  return {
    rssMb: Math.round(usage.rss / 1024 / 1024),
    heapUsedMb: Math.round(usage.heapUsed / 1024 / 1024),
  }
}

const [liveness, readiness, disk] = await Promise.all([
  probe('/health'),
  probe('/health/ready'),
  Promise.resolve(sampleDisk()),
])

const result = {
  timestamp: new Date().toISOString(),
  baseUrl,
  liveness: { ok: liveness.ok, status: liveness.status, latencyMs: liveness.latencyMs },
  readiness: {
    ok: readiness.ok,
    status: readiness.status,
    database: readiness.body?.data?.checks?.database ?? null,
  },
  host: { disk, memory: sampleMemory(), pid: process.pid },
  healthy: liveness.ok && readiness.ok,
}

console.log(JSON.stringify(result))
process.exit(result.healthy ? 0 : 1)
