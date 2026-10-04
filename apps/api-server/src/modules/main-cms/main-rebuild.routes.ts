import { Router } from 'express'
import express from 'express'
import { createHmac, timingSafeEqual } from 'node:crypto'

import { logger } from '../../lib/logger'
import { runArgv } from '../../lib/run-command'
import { WEBHOOK_TIMESTAMP_WINDOW_SECONDS } from '../../lib/webhook'

/**
 * Main 重建触发接收端（Phase 6.8 P1-2，方案 A）。
 *
 * 背景：main 为纯静态 SSG（vite-ssg），Admin「发布」经 api 发出 HMAC webhook
 * （main.service.ts signDslWebhook），但生态内此前无接收端——发布链断在
 * 「快照已更新、重建未触发」。本端点提供仓内可审计、本地可测试的接收契约：
 *
 * - POST /api/v1/hooks/main/rebuild
 * - 鉴权：X-DSL-Timestamp（Unix 秒）+ X-DSL-Signature:
 *   sha256=HMAC-SHA256(secret, `${timestamp}:${rawBody}`)，窗口 ±300s；
 *   CURRENT（MAIN_REBUILD_SECRET）/ NEXT（MAIN_REBUILD_SECRET_NEXT）双读；
 *   同签名窗口内防重放（进程内 Map）；
 * - 未配置 → 501（不开放无签名重建）；
 * - 执行 MAIN_REBUILD_COMMAND（运维 env 注入的固定 argv 命令，白名单字符集
 *   校验后交 runArgv 以 `shell:false` 执行——请求内容不参与 argv；
 *   需要管道/重定向请包装为脚本文件）。
 *   拓扑上接收端与 api 同机时，MAIN_PUBLISH_WEBHOOK_URL 指向
 *   http://127.0.0.1:3000/api/v1/hooks/main/rebuild。
 */
const ALLOWED_COMMAND_CHARS = /^[A-Za-z0-9_\-./:\\ ]+$/
const seenSignatures = new Map<string, number>()

function pruneSeen(): void {
  const now = Date.now()
  for (const [key, expiresAt] of seenSignatures) {
    if (expiresAt <= now) seenSignatures.delete(key)
  }
}

function verifySignature(
  secret: string,
  timestamp: string,
  rawBody: string,
  signature: string,
): boolean {
  const expected = createHmac('sha256', secret).update(`${timestamp}:${rawBody}`).digest('hex')
  const provided = signature.startsWith('sha256=') ? signature.slice('sha256='.length) : ''
  if (provided.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(provided, 'hex'))
}

function freshTimestamp(timestamp: string): boolean {
  const value = Number(timestamp)
  return (
    Number.isFinite(value) &&
    Math.abs(Date.now() / 1000 - value) <= WEBHOOK_TIMESTAMP_WINDOW_SECONDS
  )
}

export const mainRebuildRouter = Router()

// HMAC 规范体 = 发送方签名的原始字符串：本路由以 text 模式捕获原始 body
// （全局 express.json 已在更外层，路由级 text 中间件覆盖之）
mainRebuildRouter.use(express.text({ type: '*/*', limit: '64kb' }))

mainRebuildRouter.post('/rebuild', async (req, res) => {
  const secret = process.env.MAIN_REBUILD_SECRET
  const secretNext = process.env.MAIN_REBUILD_SECRET_NEXT
  const command = process.env.MAIN_REBUILD_COMMAND
  if (
    secret === undefined ||
    secret.length === 0 ||
    command === undefined ||
    command.length === 0
  ) {
    res.status(501).json({
      error: {
        code: 'NOT_CONFIGURED',
        message: 'main rebuild 未配置（MAIN_REBUILD_SECRET / MAIN_REBUILD_COMMAND）',
      },
    })
    return
  }

  const timestamp = String(req.get('x-dsl-timestamp') ?? '')
  const signature = String(req.get('x-dsl-signature') ?? '')
  // 优先取全局 json verify 捕获的原始字节（与 open-rebuild 同修复，2026-10-04）
  const rawBody = req.rawBody ?? (typeof req.body === 'string' ? req.body : '')

  pruneSeen()
  const replayKey = `${timestamp}:${signature}`
  const signatureOk =
    verifySignature(secret, timestamp, rawBody, signature) ||
    (secretNext !== undefined &&
      secretNext.length > 0 &&
      verifySignature(secretNext, timestamp, rawBody, signature))
  if (!freshTimestamp(timestamp) || !signatureOk || seenSignatures.has(replayKey)) {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: '签名无效、时间戳过期或重放请求' },
    })
    return
  }
  seenSignatures.set(replayKey, Date.now() + WEBHOOK_TIMESTAMP_WINDOW_SECONDS * 1000)

  // 命令白名单：只允许路径/参数安全字符集（显式拒绝一切 shell 元字符语义）
  if (!ALLOWED_COMMAND_CHARS.test(command)) {
    res.status(500).json({
      error: {
        code: 'INVALID_COMMAND_CONFIG',
        message: 'MAIN_REBUILD_COMMAND 含白名单外字符（无 shell 执行契约：包装为脚本文件后调用）',
      },
    })
    return
  }
  const [file, ...args] = command.trim().split(/\s+/)
  if (file === undefined || file.length === 0) {
    res.status(500).json({
      error: { code: 'INVALID_COMMAND_CONFIG', message: 'MAIN_REBUILD_COMMAND 为空' },
    })
    return
  }

  const result = await runArgv(file, args, { timeoutMs: 15 * 60_000 })
  if (result.code !== 0) {
    logger.error('[main-rebuild] 重建命令执行失败', {
      code: result.code,
      stderr: result.stderr.slice(0, 500),
    })
    res.status(500).json({
      error: { code: 'REBUILD_FAILED', message: '重建命令执行失败（详见服务端日志）' },
    })
    return
  }
  res.json({ status: 'ok', rebuiltAt: new Date().toISOString() })
})

mainRebuildRouter.get('/rebuild', (_req, res) => {
  res.status(405).json({
    error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST（受保护重建触发）' },
  })
})
