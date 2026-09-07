import { createHmac } from 'node:crypto'

/**
 * DSL Webhook 签名约定（Phase 6.1 统一）：
 * - 签名载荷 `${timestamp}:${rawBody}`（Unix 秒），头 X-DSL-Timestamp +
 *   X-DSL-Signature: sha256=HMAC-SHA256；
 * - 接收端 ±5 分钟时间窗（TIMESTAMP_WINDOW_SECONDS）防重放；
 * - 比对一律 timingSafeEqual（hex 等长前置检查）。
 * Blog 接收端（src/app/api/rebuild/route.ts）为该约定的参照实现。
 */

export const WEBHOOK_TIMESTAMP_WINDOW_SECONDS = 300

export function signDslWebhook(
  secret: string,
  timestamp: string,
  rawBody: string,
): { 'X-DSL-Timestamp': string; 'X-DSL-Signature': string } {
  const signature = createHmac('sha256', secret).update(`${timestamp}:${rawBody}`).digest('hex')
  return { 'X-DSL-Timestamp': timestamp, 'X-DSL-Signature': `sha256=${signature}` }
}

/** 时间戳新鲜度（接收端防重放窗口） */
export function isFreshWebhookTimestamp(timestamp: string, nowMs = Date.now()): boolean {
  const value = Number(timestamp)
  return (
    Number.isFinite(value) && Math.abs(nowMs / 1000 - value) <= WEBHOOK_TIMESTAMP_WINDOW_SECONDS
  )
}
