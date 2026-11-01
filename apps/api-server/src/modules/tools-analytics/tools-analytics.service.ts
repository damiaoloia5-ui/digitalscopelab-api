import { createHash } from 'node:crypto'
import { getEnv } from '../../config/env'
import { ServiceUnavailableError } from '../../lib/errors'
import { getMainPrisma, mainConfigured } from '../main-cms/main.client'

import { aggregateAccessEntries, siteDailyVisitors, type DailyAggregateRow } from './aggregate'
import { fetchToolsManifest, validateManifest, type ToolsManifest } from './manifest.service'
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

export type ToolsDataSource = 'LOCAL_SAMPLE' | 'LIVE' | 'UNKNOWN'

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
  toolsRegistered: number | null
  manifest: ToolsManifest | null
  lastIngestAt: string | null
  freshness: 'FRESH' | 'STALE' | 'UNKNOWN'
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
  manifest: ToolsManifest | null
}

export const ESTIMATED_VISITOR_METHODOLOGY_ZH =
  '估算日活访客：按日盐化 HMAC 对（IP + 设备类）生成当日轮换 token 去重估算；Tools 无账号体系，非账号级精确 DAU；不存储 IP 或跨日指纹。跨工具访问按工具分别计数（站点级口径在 Admin 展示为各行之和，含跨工具重复）。'

/** 写入来源在导入时冻结；读取时不能用当前环境变量重新标记旧数据。 */
function dataSourceFromEnv(): ToolsDataSource {
  return getEnv().toolsAnalyticsSource === 'live' ? 'LIVE' : 'LOCAL_SAMPLE'
}

function sourceFromRows(rows: Array<{ dataSource: string }>): ToolsDataSource {
  const sources = new Set(rows.map((row) => row.dataSource))
  if (sources.size !== 1) return 'UNKNOWN'
  const source = [...sources][0]
  return source === 'LIVE' || source === 'LOCAL_SAMPLE' ? source : 'UNKNOWN'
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

export async function getToolsAnalyticsOverview(now = new Date()): Promise<ToolsAnalyticsOverview> {
  const mainPrisma = requireMainPrisma()
  const rows = await mainPrisma.toolDailyAggregate.findMany({ orderBy: { date: 'desc' } })

  const summaries = daySummaries(rows)
  const dates = [...summaries.keys()].sort()
  const lastDate = dates.at(-1) ?? null
  const todayKey = now.toISOString().slice(0, 10)
  const yesterdayKey = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
  const today = summaries.get(todayKey) ?? null
  const yesterday = summaries.get(yesterdayKey) ?? null

  const fillWindow = (days: number): ToolsDaySummary[] => {
    return windowDates(todayKey, days).map(
      (date) => summaries.get(date) ?? { date, estimatedVisitors: 0, pageViews: 0, notFound: 0 },
    )
  }

  const trend30keys = new Set(windowDates(todayKey, 30))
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

  const manifest = await fetchToolsManifest()
  const lastIngest = await mainPrisma.toolAnalyticsIngest.findFirst({
    orderBy: { createdAt: 'desc' },
  })
  return {
    dataSource: sourceFromRows(rows),
    methodology: ESTIMATED_VISITOR_METHODOLOGY_ZH,
    coverage: { firstDate: dates[0] ?? null, lastDate: lastDate ?? null },
    today,
    yesterday,
    trend7d: fillWindow(7),
    trend30d: fillWindow(30),
    topTools,
    notFound30d: notFound30,
    serverError30d: serverError30,
    toolsRegistered: manifest?.count ?? null,
    manifest,
    lastIngestAt: lastIngest?.createdAt.toISOString() ?? null,
    freshness:
      lastDate === null || lastIngest === null
        ? 'UNKNOWN'
        : lastDate < yesterdayKey ||
            now.getTime() - lastIngest.createdAt.getTime() > 36 * 60 * 60_000
          ? 'STALE'
          : 'FRESH',
  }
}

export async function getToolsUsageReport(days = 30, now = new Date()): Promise<ToolsUsageReport> {
  const mainPrisma = requireMainPrisma()
  const latest = await mainPrisma.toolDailyAggregate.findFirst({ orderBy: { date: 'desc' } })
  if (latest === null) {
    return { dataSource: 'UNKNOWN', days, rows: [], manifest: await fetchToolsManifest() }
  }
  const fromDate = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  const rows = await mainPrisma.toolDailyAggregate.findMany({
    where: { date: { gte: fromDate, lte: now.toISOString().slice(0, 10) } },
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
    dataSource: sourceFromRows(rows),
    manifest: await fetchToolsManifest(),
    days,
    rows: [...byTool.values()].sort((a, b) => b.pageViews - a.pageViews),
  }
}

export interface IngestResult {
  rowsWritten: number
  dates: string[]
  invalidLines: number
  parsedEntries: number
  manifestHash: string
  dataSource: ToolsDataSource
}

/** 幂等入库：按（date,toolSlug,deviceClass）upsert，重跑同日志结果一致 */
export async function ingestAccessLog(
  content: string,
  suppliedManifest?: ToolsManifest,
): Promise<IngestResult> {
  const mainPrisma = requireMainPrisma()
  const salt = getEnv().toolsAnalyticsSalt
  const parsed = parseAccessLog(content)
  const manifest =
    suppliedManifest === undefined ? await fetchToolsManifest() : validateManifest(suppliedManifest)
  if (manifest === null)
    throw new ServiceUnavailableError('可信 Tools manifest 不可用，拒绝写入统计')
  const dataSource = dataSourceFromEnv()
  const manifestJson = JSON.stringify(manifest)
  const manifestHash = createHash('sha256').update(manifestJson).digest('hex')
  const history = await mainPrisma.toolDailyAggregate.findMany({ select: { toolSlug: true } })
  const toolSlugs = [
    ...new Set([...manifest.tools.map((tool) => tool.slug), ...history.map((row) => row.toolSlug)]),
  ]
  const aggregated = aggregateAccessEntries(parsed.entries, { salt, toolSlugs })
  const dates = [...new Set(aggregated.map((row) => row.date))].sort()
  await mainPrisma.$transaction(
    async (tx) => {
      // A database is one provenance boundary. Never relabel existing samples as LIVE.
      const incompatible = await tx.toolDailyAggregate.count({
        where: { dataSource: { not: dataSource } },
      })
      if (incompatible > 0)
        throw new ServiceUnavailableError('统计库包含其他来源或未核验旧数据，请使用隔离数据库')
      const existing = await tx.toolDailyAggregate.findMany({ where: { date: { in: dates } } })
      for (const previous of existing) {
        const next = aggregated.find(
          (row) =>
            row.date === previous.date &&
            row.toolSlug === previous.toolSlug &&
            row.deviceClass === previous.deviceClass,
        )
        if (
          !next ||
          next.pageViews < previous.pageViews ||
          next.notFoundCount < previous.notFoundCount ||
          next.serverErrorCount < previous.serverErrorCount ||
          next.estimatedVisitors < previous.estimatedVisitors
        )
          throw new ServiceUnavailableError(
            '日志缺失已有分组或计数减少；请合并轮转日志后按完整 UTC 日期重放',
          )
      }
      for (const row of aggregated) {
        await tx.toolDailyAggregate.upsert({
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
            dataSource,
            manifestHash,
          },
          create: { ...row, dataSource, manifestHash },
        })
      }
      await tx.toolAnalyticsIngest.create({
        data: {
          logHash: createHash('sha256').update(content).digest('hex'),
          manifestHash,
          manifestJson,
          dataSource,
          datesJson: JSON.stringify(dates),
          rowsWritten: aggregated.length,
        },
      })
    },
    { isolationLevel: 'Serializable' },
  )

  return {
    rowsWritten: aggregated.length,
    dates,
    manifestHash,
    dataSource,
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
