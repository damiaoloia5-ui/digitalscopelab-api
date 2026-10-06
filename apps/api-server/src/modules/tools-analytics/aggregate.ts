import { createHmac } from 'node:crypto'

import type { ParsedAccessEntry } from './log-parser'

/**
 * 访问日志 → 按日聚合（Round-2 §13–§17）。
 *
 * 隐私契约（不可破坏）：
 * - 永不采集/存储用户输入内容（JSON/JWT/正则等工具输入不出浏览器，日志里也没有）；
 * - 不存原始 IP——仅用「日盐化 HMAC(IP+设备类)」token 做当日近似去重，
 *   盐按日轮换，跨日不可关联，不构成持久指纹；
 * - 只输出日聚合计数，无用户画像、无会话、无行为序列。
 */

/** 与 Tools 仓 TOOL_REGISTRY slug 一一对应（§13：URL 路径识别工具） */
export const TOOL_SLUGS: readonly string[] = [
  'json',
  'jwt',
  'base64',
  'uuid',
  'regex',
  'markdown',
  'timestamp',
  'cron',
  'yaml',
  'url',
  'hash',
] as const

export interface DailyAggregateRow {
  /** YYYY-MM-DD */
  date: string
  toolSlug: string
  deviceClass: 'mobile' | 'desktop' | 'unknown'
  pageViews: number
  estimatedVisitors: number
  notFoundCount: number
  /** W1.1/C14：5xx 服务端错误数（按日×工具×设备类分桶） */
  serverErrorCount: number
}

export interface AggregateOptions {
  /** 访客 token HMAC 密钥（部署侧配置；缺省用文档化的开发盐保证确定性） */
  salt?: string
}

export const DEFAULT_DEV_SALT = 'dsl-tools-analytics-dev-salt'

/** 静态资产后缀：聚合排除（§17） */
const ASSET_EXTENSIONS = new Set([
  'js',
  'mjs',
  'css',
  'map',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'woff',
  'woff2',
  'ttf',
  'txt',
  'xml',
  'webmanifest',
])

/** 健康检查/探活路径：聚合排除 */
const HEALTH_PATHS = new Set(['/health', '/healthz', '/ping', '/favicon.ico'])

const BOT_UA_RE =
  /\b(bot|crawler|spider|slurp|bingpreview|facebookexternalhit|curl|wget|python-requests|headlesschrome|lighthouse|monitor|uptime)\b/i

/** UA 粗分类（§15：coarse device class） */
export function deviceClassOf(userAgent: string): 'mobile' | 'desktop' | 'unknown' {
  if (userAgent.length === 0 || userAgent === '-') return 'unknown'
  if (/Mobile|Android|iPhone|iPad|iPod/i.test(userAgent)) return 'mobile'
  return 'desktop'
}

/** 页面路径 → 工具 slug（home=首页；other=未匹配页面；null=排除项：资产/健康检查） */
export function slugForPath(path: string): string | null {
  const clean = path.split('?')[0]?.split('#')[0] ?? ''
  if (clean === '/' || clean === '/index.html') return 'home'
  if (HEALTH_PATHS.has(clean)) return null
  const match = clean.match(/^\/tools\/([a-z0-9-]+)\/?$/)
  if (match === null) {
    // 非工具页：静态资产排除，其余页面归 other
    const segments = clean.split('/').filter((segment) => segment.length > 0)
    const last = segments.length > 0 ? (segments[segments.length - 1] ?? '') : ''
    const extension = last.includes('.') ? (last.split('.').pop() ?? '') : ''
    if (extension.length > 0 && ASSET_EXTENSIONS.has(extension)) return null
    return 'other'
  }
  const slug = match[1] ?? ''
  return TOOL_SLUGS.includes(slug) ? slug : 'other'
}

/**
 * 日盐化访客 token：HMAC(salt+date, ip|deviceClass) 截断。
 * 同一访客当日稳定、跨日轮换不可关联；仅在聚合过程内存中存在，不落盘。
 */
export function visitorToken(salt: string, date: string, ip: string, deviceClass: string): string {
  return createHmac('sha256', `${salt}:${date}`).update(`${ip}|${deviceClass}`).digest('hex')
}

/** UTC Date → YYYY-MM-DD（聚合按 UTC 日切分；部署侧日志时区在解析时已归一 UTC） */
export function utcDateKey(timestamp: Date): string {
  return timestamp.toISOString().slice(0, 10)
}

function isNoise(entry: ParsedAccessEntry): boolean {
  if (HEALTH_PATHS.has(entry.path.split('?')[0] ?? '')) return true
  if (BOT_UA_RE.test(entry.userAgent)) return true
  return false
}

/**
 * 聚合：解析后的访问条目 → 按日×工具×设备类的聚合计数。
 * 幂等：输出为「该批日志的完整聚合结果」，入库按 (date,toolSlug,deviceClass)
 * upsert 覆盖——同一天重跑同一日志得到相同结果（§16）。
 */
export function aggregateAccessEntries(
  entries: ParsedAccessEntry[],
  options: AggregateOptions = {},
): DailyAggregateRow[] {
  const salt = options.salt ?? DEFAULT_DEV_SALT
  const key = (date: string, slug: string, device: string) => `${date}|${slug}|${device}`
  const buckets = new Map<
    string,
    {
      date: string
      toolSlug: string
      deviceClass: DailyAggregateRow['deviceClass']
      pageViews: number
      notFoundCount: number
      serverErrorCount: number
      visitors: Set<string>
    }
  >()

  for (const entry of entries) {
    if (entry.method !== 'GET' && entry.method !== 'HEAD') continue
    if (isNoise(entry)) continue
    const slug = slugForPath(entry.path)
    if (slug === null) continue
    const date = utcDateKey(entry.timestamp)
    const device = deviceClassOf(entry.userAgent)
    const bucketKey = key(date, slug, device)
    const bucket = buckets.get(bucketKey) ?? {
      date,
      toolSlug: slug,
      deviceClass: device,
      pageViews: 0,
      notFoundCount: 0,
      serverErrorCount: 0,
      visitors: new Set<string>(),
    }
    bucket.pageViews += 1
    if (entry.status === 404) bucket.notFoundCount += 1
    if (entry.status >= 500 && entry.status <= 599) bucket.serverErrorCount += 1
    bucket.visitors.add(visitorToken(salt, date, entry.ip, device))
    buckets.set(bucketKey, bucket)
  }

  return [...buckets.values()]
    .map((bucket) => ({
      date: bucket.date,
      toolSlug: bucket.toolSlug,
      deviceClass: bucket.deviceClass,
      pageViews: bucket.pageViews,
      estimatedVisitors: bucket.visitors.size,
      notFoundCount: bucket.notFoundCount,
      serverErrorCount: bucket.serverErrorCount,
    }))
    .sort((a, b) =>
      a.date === b.date ? a.toolSlug.localeCompare(b.toolSlug) : a.date.localeCompare(b.date),
    )
}

/**
 * 站点级估算日活：同一 UTC 日跨工具/设备去重（token 同盐同日稳定，
 * 跨工具访问同一 token 只计一次）。
 */
export function siteDailyVisitors(
  entries: ParsedAccessEntry[],
  options: AggregateOptions = {},
): Map<string, number> {
  const salt = options.salt ?? DEFAULT_DEV_SALT
  const byDate = new Map<string, Set<string>>()
  for (const entry of entries) {
    if (entry.method !== 'GET' && entry.method !== 'HEAD') continue
    if (isNoise(entry)) continue
    if (slugForPath(entry.path) === null) continue
    const date = utcDateKey(entry.timestamp)
    const device = deviceClassOf(entry.userAgent)
    const tokens = byDate.get(date) ?? new Set<string>()
    tokens.add(visitorToken(salt, date, entry.ip, device))
    byDate.set(date, tokens)
  }
  const result = new Map<string, number>()
  for (const [date, tokens] of byDate) result.set(date, tokens.size)
  return result
}
