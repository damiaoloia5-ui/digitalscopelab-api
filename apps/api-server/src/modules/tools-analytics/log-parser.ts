/**
 * Nginx combined 访问日志解析器（Round-2 §13/§17）。
 *
 * 目标格式（Nginx combined，部署拓扑中 Tools 为纯静态站，访问日志是
 * 唯一无需前端改造即可获得的信号源）：
 *   IP - - [dd/Mon/yyyy:HH:mm:ss +zzzz] "METHOD /path HTTP/x" status bytes "referer" "UA"
 *
 * 解析只提取聚合所需的最小字段；解析失败的行计入 invalid 计数而非抛错
 * （单行脏数据不阻断整批聚合）。本模块纯数据变换，无任何进程/命令调用。
 */

export interface ParsedAccessEntry {
  ip: string
  /** 请求时刻（UTC） */
  timestamp: Date
  method: string
  path: string
  status: number
  userAgent: string
}

export interface ParseResult {
  entries: ParsedAccessEntry[]
  invalidLines: number
}

const LINE_RE =
  /^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+)(?: [^"]*)?" (\d{3}) \S+ "[^"]*" "([^"]*)"$/

const TIME_RE = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/

const MONTHS: ReadonlyMap<string, number> = new Map([
  ['Jan', 0],
  ['Feb', 1],
  ['Mar', 2],
  ['Apr', 3],
  ['May', 4],
  ['Jun', 5],
  ['Jul', 6],
  ['Aug', 7],
  ['Sep', 8],
  ['Oct', 9],
  ['Nov', 10],
  ['Dec', 11],
])

/** 解析 "29/Sep/2026:08:03:12 +0000" 为 UTC Date；非法输入返回 null */
export function parseNginxTimestamp(raw: string): Date | null {
  const match = raw.match(TIME_RE)
  if (match === null) return null
  const [, day, mon, year, hour, minute, second, zoneSign, zoneHours, zoneMinutes] = match
  if (
    day === undefined ||
    mon === undefined ||
    year === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined ||
    zoneSign === undefined ||
    zoneHours === undefined ||
    zoneMinutes === undefined
  ) {
    return null
  }
  const month = MONTHS.get(mon)
  if (month === undefined) return null
  const offsetMinutes = (Number(zoneHours) * 60 + Number(zoneMinutes)) * (zoneSign === '-' ? -1 : 1)
  const parts = [Number(year), month, Number(day), Number(hour), Number(minute), Number(second)]
  if (parts.some((value) => !Number.isFinite(value))) return null
  const [y, mo, d, h, mi, s] = parts as [number, number, number, number, number, number]
  const utcMillis = Date.UTC(y, mo, d, h, mi, s) - offsetMinutes * 60_000
  const date = new Date(utcMillis)
  return Number.isNaN(date.getTime()) ? null : date
}

export function parseAccessLog(content: string): ParseResult {
  const entries: ParsedAccessEntry[] = []
  let invalidLines = 0

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const match = line.match(LINE_RE)
    if (match === null) {
      invalidLines += 1
      continue
    }
    const [, ip, rawTime, method, rawPath, statusText, userAgent] = match
    if (
      ip === undefined ||
      rawTime === undefined ||
      method === undefined ||
      rawPath === undefined ||
      statusText === undefined ||
      userAgent === undefined
    ) {
      invalidLines += 1
      continue
    }
    const timestamp = parseNginxTimestamp(rawTime)
    const status = Number(statusText)
    if (timestamp === null || !Number.isInteger(status) || status < 100) {
      invalidLines += 1
      continue
    }
    entries.push({ ip, timestamp, method, path: rawPath, status, userAgent })
  }

  return { entries, invalidLines }
}
