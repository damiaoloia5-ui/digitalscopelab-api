import { Router } from 'express'
import { z } from 'zod'

import { sendSuccess } from '../../lib/response'
import { prisma } from '../../lib/prisma'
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
  'diagram_generated',
  'export_png',
  'export_svg',
  'export_json',
  'save_cloud',
  'login_success',
] as const

const MAX_PROPS_CHARS = 500
const MAX_BATCH = 20

const eventSchema = z.object({
  type: z.enum(ANALYTICS_EVENT_TYPES),
  props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  visitorId: z.string().min(8).max(64).optional(),
  occurredAt: z.string().datetime().optional(),
})

const batchSchema = z.object({ events: z.array(eventSchema).min(1).max(MAX_BATCH) })

export const analyticsRouter = Router()

analyticsRouter.post('/events', validate({ body: batchSchema }), async (req, res, next) => {
  try {
    const { events } = req.validated?.body as {
      events: Array<{ type: string; props?: Record<string, unknown>; visitorId?: string }>
    }
    const userId = req.user?.id

    await prisma.analyticsEvent.createMany({
      data: events.map((event) => ({
        type: event.type,
        props:
          event.props === undefined
            ? undefined
            : JSON.stringify(event.props).slice(0, MAX_PROPS_CHARS),
        userId: userId ?? null,
        visitorId: event.visitorId ?? null,
      })),
    })

    sendSuccess(res, { accepted: events.length })
  } catch (error) {
    next(error)
  }
})

/** 管理端聚合：GET /admin/analytics?days=14 */
export async function aggregateEvents(days: number) {
  const since = new Date()
  since.setHours(0, 0, 0, 0)
  since.setDate(since.getDate() - (days - 1))

  const grouped = await prisma.analyticsEvent.groupBy({
    by: ['type', 'createdAt'],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
  })

  // 按日聚合
  const dayMap = new Map<string, Map<string, number>>()
  for (let index = 0; index < days; index += 1) {
    const date = new Date(since)
    date.setDate(since.getDate() + index)
    dayMap.set(dateKey(date), new Map())
  }

  const totals = new Map<string, number>()
  for (const group of grouped) {
    const key = dateKey(group.createdAt)
    const day = dayMap.get(key)
    if (day === undefined) continue
    const count = group._count._all
    day.set(group.type, (day.get(group.type) ?? 0) + count)
    totals.set(group.type, (totals.get(group.type) ?? 0) + count)
  }

  return {
    days: [...dayMap.entries()].map(([date, counts]) => ({
      date,
      counts: Object.fromEntries(counts),
    })),
    totals: Object.fromEntries(totals),
  }
}

function dateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
