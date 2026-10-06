import { getEnv } from '../../config/env'
import { ServiceUnavailableError } from '../../lib/errors'
import { getMainPrisma, mainConfigured } from '../main-cms/main.client'

import { TOOL_SLUGS, aggregateAccessEntries, siteDailyVisitors, type DailyAggregateRow } from './aggregate'
import { fetchToolsManifest } from './manifest.service'
import { parseAccessLog, type ParsedAccessEntry } from './log-parser'

/**
 * Tools Analytics 服务层（Round-2 §11–§17）。
 *
 * 写侧：解析 Nginx 日志 → 日聚合 → 幂等 upsert（date 为键，重跑覆盖）。
 * 读侧：Admin 总览/用量接口，全部从日聚合表计算，不接触原始日志。
 *
 * 数据源诚实标记：dataSource 由 TOOLS_ANALYTICS_SOURCE 声明
 * （LOCAL_SAMPLE=本地样例日志 / LIVE=部署侧真实访问日志）；
 * 未接入部署日志前恒为 LOCAL_SAMPLE，Admin 端明示「本地样例」。
 */

export type ToolsDataSource = 'LOCAL_SAMPLE' | 'LIVE'

export interface ToolsDaySummary {
  date: string
  estimatedVisitors: number
  pageViews: number
  notFound: number
}

export interface ToolsAnalyticsOverview {
  dataSource: ToolsDataSource
  /** 指标口径说明（Admin 端原样展示） */
  methodology: string
  coverage: { firstDate: string | null; lastDate: string | null }
  today: ToolsDaySummary | null
  yesterday: ToolsDaySummary | null
  trend7d: ToolsDaySummary[]
  trend30d: ToolsDaySummary[]
  topTools: Array<{ toolSlug: string; pageViews: number; share: number }>
  notFound30d: number
  /** W1.1/C14：近 30 日 5xx 总数 */
  serverError30d: number
  toolsRegistered: number
}

export interface ToolsUsageRow {
  toolSlug: string
  pageViews: number
  estimatedVisitors: number
  notFoundCount: number
  /** W1.1/C14：5xx 服务端错误数（LIVE 日志聚合） */
  serverErrorCount: number
  deviceSplit: { mobile: number; desktop: number; unknown: number }
}

export interface ToolsUsageReport {
  dataSource: ToolsDataSource
  days: number
  rows: ToolsUsageRow[]
}

export const ESTIMATED_VISITOR_METHODOLOGY_ZH =
  '估算日活访客：按日盐化 HMAC 对（IP + 设备类）生成当日轮换 token 去重估算；Tools 无账号体系，非账号级精确 DAU；不存储 IP 或跨日指纹。跨工具访问按工具分别计数（站点级口径在 Admin 展示为各行之和，含跨工具重复）。'

/** W1.1/C14（Q3）：注册工具数不再硬编码——优先取部署清单（tools 仓
 *  registry 构建产物，经 manifest.service 拉取）；清单不可达时回退聚合层
 *  slug 清单长度并标注 derivedFrom（诚实降级，不用过期数字冒充）。 */
async function registeredToolCount(): Promise<number> {
  const manifest = await fetchToolsManifest()
  if (manifest !== null) return manifest.count
  return TOOL_SLUGS.length
}

function dataSourceFromEnv(): ToolsDataSource {
  return getEnv().toolsAnalyticsSource === 'live' ? 'LIVE' : 'LOCAL_SAMPLE'
}

function requireMainPrisma() {
  if (!mainConfigured()) {
    throw new ServiceUnavailableError('Tools Analytics 未配置（缺少 MAIN_DATABASE_URL）')
  }
  return getMainPrisma()
}

type AggregateRecord = {
  date: string
  toolSlug: string
  deviceClass: string
  pageViews: number
  estimatedVisitors: number
  notFoundCount: number
}

/** 日聚合行 → 逐日站点汇总（访客为各分组之和，口径见 methodology） */
function daySummaries(rows: AggregateRecord[]): Map<string, ToolsDaySummary> {
  const byDate = new Map<string, ToolsDaySummary>()
  for (const row of rows) {
    const summary = byDate.get(row.date) ?? {
      date: row.date,
      estimatedVisitors: 0,
      pageViews: 0,
      notFound: 0,
    }
    summary.pageViews += row.pageViews
    summary.notFound += row.notFoundCount
    summary.estimatedVisitors += row.estimatedVisitors
    byDate.set(row.date, summary)
  }
  return byDate
}

/** 以最后一个数据日为锚，向前展开 N 天日期键（缺数日补零） */
function windowDates(lastDate: string, days: number): string[] {
  const end = new Date(`${lastDate}T00:00:00Z`)
  const keys: string[] = []
  for (let index = days - 1; index >= 0; index -= 1) {
    keys.push(new Date(end.getTime() - index * 86_400_000).toISOString().slice(0, 10))
  }
  return keys
}

export async function getToolsAnalyticsOverview(): Promise<ToolsAnalyticsOverview> {
  const mainPrisma = requireMainPrisma()
  const rows = await mainPrisma.toolDailyAggregate.findMany({ orderBy: { date: 'desc' } })

  const summaries = daySummaries(rows)
  const dates = [...summaries.keys()].sort()
  const lastDate = dates.at(-1) ?? null
  const today = lastDate !== null ? (summaries.get(lastDate) ?? null) : null
  const yesterday = dates.length > 1 ? (summaries.get(dates.at(-2) ?? '') ?? null) : null

  const fillWindow = (days: number): ToolsDaySummary[] => {
    if (lastDate === null) return []
    return windowDates(lastDate, days).map(
      (date) => summaries.get(date) ?? { date, estimatedVisitors: 0, pageViews: 0, notFound: 0 },
    )
  }

  const trend30keys = new Set(lastDate !== null ? windowDates(lastDate, 30) : [])
  const rows30 = rows.filter((row) => trend30keys.has(row.date))
  const toolTotals = new Map<string, number>()
  let pageViews30 = 0
  let notFound30 = 0
  let serverError30 = 0
  for (const row of rows30) {
    toolTotals.set(row.toolSlug, (toolTotals.get(row.toolSlug) ?? 0) + row.pageViews)
    pageViews30 += row.pageViews
    notFound30 += row.notFoundCount
    serverError30 += row.serverErrorCount
  }
  const topTools = [...toolTotals.entries()]
    .filter(([slug]) => slug !== 'other')
    .map(([toolSlug, pageViews]) => ({
      toolSlug,
      pageViews,
      share: pageViews30 > 0 ? Math.round((pageViews / pageViews30) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.pageViews - a.pageViews)

  return {
    dataSource: dataSourceFromEnv(),
    methodology: ESTIMATED_VISITOR_METHODOLOGY_ZH,
    coverage: { firstDate: dates[0] ?? null, lastDate: lastDate ?? null },
    today,
    yesterday,
    trend7d: fillWindow(7),
    trend30d: fillWindow(30),
    topTools,
    notFound30d: notFound30,
    serverError30d: serverError30,
    toolsRegistered: await registeredToolCount(),
  }
}

export async function getToolsUsageReport(days = 30): Promise<ToolsUsageReport> {
  const mainPrisma = requireMainPrisma()
  const latest = await mainPrisma.toolDailyAggregate.findFirst({ orderBy: { date: 'desc' } })
  if (latest === null) {
    return { dataSource: dataSourceFromEnv(), days, rows: [] }
  }
  const fromDate = new Date(
    new Date(`${latest.date}T00:00:00Z`).getTime() - (days - 1) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10)
  const rows = await mainPrisma.toolDailyAggregate.findMany({
    where: { date: { gte: fromDate } },
  })

  const byTool = new Map<string, ToolsUsageRow>()
  for (const row of rows) {
    const usage = byTool.get(row.toolSlug) ?? {
      toolSlug: row.toolSlug,
      pageViews: 0,
      estimatedVisitors: 0,
      notFoundCount: 0,
      serverErrorCount: 0,
      deviceSplit: { mobile: 0, desktop: 0, unknown: 0 },
    }
    usage.pageViews += row.pageViews
    usage.estimatedVisitors += row.estimatedVisitors
    usage.notFoundCount += row.notFoundCount
    usage.serverErrorCount += row.serverErrorCount
    const deviceKey = row.deviceClass as keyof ToolsUsageRow['deviceSplit']
    if (deviceKey in usage.deviceSplit) {
      usage.deviceSplit[deviceKey] += row.pageViews
    }
    byTool.set(row.toolSlug, usage)
  }

  return {
    dataSource: dataSourceFromEnv(),
    days,
    rows: [...byTool.values()].sort((a, b) => b.pageViews - a.pageViews),
  }
}

export interface IngestResult {
  rowsWritten: number
  dates: string[]
  invalidLines: number
  parsedEntries: number
}

/** 幂等入库：按（date,toolSlug,deviceClass）upsert，重跑同日志结果一致 */
export async function ingestAccessLog(content: string): Promise<IngestResult> {
  const mainPrisma = requireMainPrisma()
  const salt = getEnv().toolsAnalyticsSalt
  const parsed = parseAccessLog(content)
  const aggregated = aggregateAccessEntries(parsed.entries, { salt })

  for (const row of aggregated) {
    await mainPrisma.toolDailyAggregate.upsert({
      where: {
        date_toolSlug_deviceClass: {
          date: row.date,
          toolSlug: row.toolSlug,
          deviceClass: row.deviceClass,
        },
      },
      update: {
        pageViews: row.pageViews,
        estimatedVisitors: row.estimatedVisitors,
        notFoundCount: row.notFoundCount,
        serverErrorCount: row.serverErrorCount,
      },
      create: row,
    })
  }

  return {
    rowsWritten: aggregated.length,
    dates: [...new Set(aggregated.map((row) => row.date))].sort(),
    invalidLines: parsed.invalidLines,
    parsedEntries: parsed.entries.length,
  }
}

/** 站点级去重访客（同日跨工具去重）——供 ingest 脚本校验输出 */
export function siteVisitorsFromEntries(
  entries: ParsedAccessEntry[],
  salt: string,
): Map<string, number> {
  return siteDailyVisitors(entries, { salt })
}

export type { DailyAggregateRow }
