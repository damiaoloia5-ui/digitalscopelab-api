import { Router } from 'express'
import { z } from 'zod'

import { sendSuccess } from '../../lib/response'
import { prisma } from '../../lib/prisma'
import { optionalAuth } from '../../middleware/auth'
import { validate } from '../../middleware/validate'

/**
 * /api/v1/analytics —— 轻量事件采集（P11）。
 *
 * - 游客可上报（userId 从会话可选解析）；visitorId 标识匿名访客；
 * - 批量 ≤20 条/次，受全局限流保护；
 * - 只存类型与受限属性，绝不采集敏感信息。
 */

export const ANALYTICS_EVENT_TYPES = [
  'page_view',
  'parse_success',
  'parse_failure',
  'diagram_created',
  'diagram_generated',
  'diagram_opened',
  'diagram_saved',
  'diagram_exported',
  'export_png',
  'export_svg',
  'export_json',
  'save_cloud',
  'login_success',
] as const

/** 事件级 props 白名单：禁止客户端提交任意键值（PII/SQL 原文防泄漏） */
const EVENT_PROP_WHITELIST: Record<(typeof ANALYTICS_EVENT_TYPES)[number], readonly string[]> = {
  page_view: ['page'],
  parse_success: ['diagramType', 'entities', 'relations', 'durationMs'],
  parse_failure: ['diagramType', 'issues'],
  diagram_created: ['diagramType'],
  diagram_generated: ['diagramType', 'entities', 'relations', 'connections'],
  diagram_opened: ['diagramType', 'source'],
  diagram_saved: ['diagramType', 'mode', 'elementCount', 'connectionCount'],
  diagram_exported: ['diagramType', 'exportType', 'elementCount', 'connectionCount'],
  export_png: ['diagramType'],
  export_svg: ['diagramType'],
  export_json: ['diagramType'],
  save_cloud: ['mode', 'diagramType'],
  login_success: ['method'],
}

const MAX_PROPS_CHARS = 500
const MAX_BATCH = 20

function sanitizeProps(
  type: (typeof ANALYTICS_EVENT_TYPES)[number],
  props?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (props === undefined) return undefined
  const allowed = EVENT_PROP_WHITELIST[type]
  const output: Record<string, unknown> = {}
  for (const key of allowed) {
    const value = props[key]
    if (value === undefined) continue
    if (typeof value === 'string') {
      output[key] = value.length > 64 ? value.slice(0, 64) : value
    } else if (typeof value === 'number') {
      output[key] = Number.isFinite(value) ? value : 0
    } else if (typeof value === 'boolean') {
      output[key] = value
    }
  }
  return Object.keys(output).length > 0 ? output : undefined
}

const eventSchema = z.object({
  type: z.enum(ANALYTICS_EVENT_TYPES),
  props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  visitorId: z.string().min(8).max(64).optional(),
  occurredAt: z.string().datetime().optional(),
})

const batchSchema = z.object({ events: z.array(eventSchema).min(1).max(MAX_BATCH) })

export const analyticsRouter = Router()

analyticsRouter.post(
  '/events',
  optionalAuth(),
  validate({ body: batchSchema }),
  async (req, res, next) => {
    try {
      const { events } = req.validated?.body as {
        events: Array<{
          type: (typeof ANALYTICS_EVENT_TYPES)[number]
          props?: Record<string, unknown>
          visitorId?: string
        }>
      }
      const userId = req.user?.id

      await prisma.analyticsEvent.createMany({
        data: events.map((event) => ({
          type: event.type,
          props: (() => {
            const sanitized = sanitizeProps(event.type, event.props)
            return sanitized === undefined
              ? undefined
              : JSON.stringify(sanitized).slice(0, MAX_PROPS_CHARS)
          })(),
          userId: userId ?? null,
          visitorId: event.visitorId ?? null,
        })),
      })

      sendSuccess(res, { accepted: events.length })
    } catch (error) {
      next(error)
    }
  },
)

/** 管理端聚合：GET /admin/analytics?days=14 */
export async function aggregateEvents(days: number) {
  const since = new Date()
  since.setUTCHours(0, 0, 0, 0)
  since.setUTCDate(since.getUTCDate() - (days - 1))

  // SQLite 聚合下推（Prisma 以 epoch 毫秒整数存 DATETIME）：
  // datetime(createdAt/1000,'unixepoch') 转回 UTC 日期，避免高基数取回全量行
  const rows = await prisma.$queryRawUnsafe<Array<{ day: string; type: string; count: bigint }>>(
    `SELECT substr(datetime(createdAt / 1000, 'unixepoch'), 1, 10) AS day, type, COUNT(*) AS count
     FROM AnalyticsEvent
     WHERE createdAt >= ?
     GROUP BY day, type
     ORDER BY day`,
    since.getTime(),
  )

  const dayMap = new Map<string, Map<string, number>>()
  for (let index = 0; index < days; index += 1) {
    const date = new Date(since)
    date.setDate(since.getDate() + index)
    dayMap.set(date.toISOString().slice(0, 10), new Map())
  }

  const totals = new Map<string, number>()
  for (const row of rows) {
    const day = dayMap.get(row.day)
    if (day === undefined) continue
    const count = Number(row.count)
    day.set(row.type, (day.get(row.type) ?? 0) + count)
    totals.set(row.type, (totals.get(row.type) ?? 0) + count)
  }

  return {
    days: [...dayMap.entries()].map(([date, counts]) => ({
      date,
      counts: Object.fromEntries(counts),
    })),
    totals: Object.fromEntries(totals),
  }
}
