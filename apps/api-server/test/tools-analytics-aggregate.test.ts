import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  aggregateAccessEntries as aggregate,
  deviceClassOf,
  siteDailyVisitors,
  slugForPath as classify,
  visitorToken,
} from '../src/modules/tools-analytics/aggregate'
import { parseAccessLog } from '../src/modules/tools-analytics/log-parser'
import { fixtureManifest } from './tools-manifest.fixture'

const toolSlugs = fixtureManifest.tools.map((tool) => tool.slug)
const slugForPath = (path: string) => classify(path, toolSlugs)
const aggregateAccessEntries = (entries: Parameters<typeof aggregate>[0]) =>
  aggregate(entries, { toolSlugs })

const __dirname = dirname(fileURLToPath(import.meta.url))

function fixtureEntries() {
  return parseAccessLog(
    readFileSync(
      join(__dirname, '../src/modules/tools-analytics/__fixtures__/access-sample.log'),
      'utf8',
    ),
  ).entries
}

type Rows = ReturnType<typeof aggregateAccessEntries>

function rowOf(rows: Rows, date: string, slug: string, device: string) {
  return rows.find(
    (row) => row.date === date && row.toolSlug === slug && row.deviceClass === device,
  )
}

describe('slugForPath', () => {
  it('maps home, tool pages, and unknown pages', () => {
    expect(slugForPath('/')).toBe('home')
    expect(slugForPath('/index.html')).toBe('home')
    expect(slugForPath('/tools/json')).toBe('json')
    expect(slugForPath('/tools/jwt/')).toBe('jwt')
    expect(slugForPath('/tools/unknown-tool')).toBe('other')
  })

  it('excludes static assets and health endpoints', () => {
    expect(slugForPath('/assets/index-B3f8.js')).toBeNull()
    expect(slugForPath('/assets/index-C9a1.css')).toBeNull()
    expect(slugForPath('/favicon.svg')).toBeNull()
    expect(slugForPath('/favicon.ico')).toBeNull()
    expect(slugForPath('/health')).toBeNull()
  })

  it('ignores query strings', () => {
    expect(slugForPath('/tools/json?x=1')).toBe('json')
  })

  it('has no locale dimension — Tools 双语为客户端切换，URL 无语言标记（§17 诚实省略）', () => {
    expect(slugForPath('/tools/json?lang=en')).toBe('json')
  })
})

describe('deviceClassOf', () => {
  it('coarse-classifies UA without storing the UA', () => {
    expect(deviceClassOf('Mozilla/5.0 (iPhone; ...) Mobile Safari')).toBe('mobile')
    expect(deviceClassOf('Mozilla/5.0 (Linux; Android 14) Chrome Mobile')).toBe('mobile')
    expect(deviceClassOf('Mozilla/5.0 (Windows NT 10.0) Chrome')).toBe('desktop')
    expect(deviceClassOf('')).toBe('unknown')
    expect(deviceClassOf('-')).toBe('unknown')
  })
})

describe('visitorToken', () => {
  it('is stable within a day for the same visitor and differs across days (daily-rotating salt)', () => {
    const salt = 'test-salt'
    const day1 = visitorToken(salt, '2026-09-27', '198.51.100.24', 'desktop')
    const day1Again = visitorToken(salt, '2026-09-27', '198.51.100.24', 'desktop')
    const day2 = visitorToken(salt, '2026-09-28', '198.51.100.24', 'desktop')
    expect(day1).toBe(day1Again)
    expect(day1).not.toBe(day2)
  })

  it('never contains the raw IP', () => {
    const token = visitorToken('test-salt', '2026-09-28', '198.51.100.24', 'desktop')
    expect(token).not.toContain('198.51.100.24')
    expect(token).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('aggregateAccessEntries（§17 确定性样例）', () => {
  const rows = aggregateAccessEntries(fixtureEntries())

  it('excludes static assets, bots, curl, health checks, and non-GET methods', () => {
    // 资产请求（.30）从不产生任何行；Googlebot/curl/HealthChecker/POST 均不计数
    const totalPV = rows.reduce((sum, row) => sum + row.pageViews, 0)
    expect(totalPV).toBe(26) // 13（28 日）+ 13（27 日）
  })

  it('same visitor same day is deduplicated per bucket（PV 计数、访客去重）', () => {
    // 203.0.113.7 同日访问 json 两次：PV=2、估算访客=1
    const json = rowOf(rows, '2026-09-28', 'json', 'desktop')
    expect(json).toMatchObject({ pageViews: 2, estimatedVisitors: 1 })
    // home：.7 早晚各一次 + .24 一次 → PV=3、访客=2（同访客去重生效）
    const home = rowOf(rows, '2026-09-28', 'home', 'desktop')
    expect(home).toMatchObject({ pageViews: 3, estimatedVisitors: 2 })
  })

  it('counts different tools separately', () => {
    // 27 日 203.0.113.41（mobile）：jwt×1、json×2
    expect(rowOf(rows, '2026-09-27', 'jwt', 'mobile')).toMatchObject({
      pageViews: 1,
      estimatedVisitors: 1,
    })
    expect(rowOf(rows, '2026-09-27', 'json', 'mobile')).toMatchObject({
      pageViews: 2,
      estimatedVisitors: 1,
    })
  })

  it('classifies device from UA coarsely', () => {
    expect(rowOf(rows, '2026-09-28', 'uuid', 'mobile')).toBeDefined()
    expect(rowOf(rows, '2026-09-28', 'regex', 'desktop')).toBeDefined()
  })

  it('counts 404 responses on the unmatched-page bucket', () => {
    expect(rowOf(rows, '2026-09-28', 'other', 'desktop')).toMatchObject({
      pageViews: 1,
      notFoundCount: 1,
    })
  })

  it('aggregates each UTC day separately', () => {
    const dates = [...new Set(rows.map((row) => row.date))].sort()
    expect(dates).toEqual(['2026-09-27', '2026-09-28'])
  })

  it('is deterministic (rerun returns identical rows)', () => {
    expect(aggregateAccessEntries(fixtureEntries())).toEqual(rows)
  })
})

describe('siteDailyVisitors', () => {
  it('deduplicates visitors across tools per day（站点级口径）', () => {
    const visitors = siteDailyVisitors(fixtureEntries(), { salt: 'test-salt' })
    expect(visitors.get('2026-09-28')).toBe(4)
    expect(visitors.get('2026-09-27')).toBe(4)
  })
})

describe('W1.1/C14：5xx 分桶与 slug 清单补齐', () => {
  const LOG = [
    '203.0.113.9 - - [06/Oct/2026:01:00:00 +0000] "GET /tools/json HTTP/1.1" 500 512 "-" "Mozilla/5.0 Chrome"',
    '203.0.113.9 - - [06/Oct/2026:01:00:30 +0000] "GET /tools/json HTTP/1.1" 503 512 "-" "Mozilla/5.0 Chrome"',
    '203.0.113.9 - - [06/Oct/2026:01:01:00 +0000] "GET /tools/yaml HTTP/1.1" 200 512 "-" "Mozilla/5.0 Chrome"',
    '203.0.113.9 - - [06/Oct/2026:01:01:30 +0000] "GET /tools/url HTTP/1.1" 200 512 "-" "Mozilla/5.0 Chrome"',
    '203.0.113.9 - - [06/Oct/2026:01:02:00 +0000] "GET /tools/hash HTTP/1.1" 404 512 "-" "Mozilla/5.0 Chrome"',
    '203.0.113.9 - - [06/Oct/2026:01:02:30 +0000] "GET /tools/nonexistent HTTP/1.1" 500 512 "-" "Mozilla/5.0 Chrome"',
  ].join('\n')
  const rows = aggregateAccessEntries(parseAccessLog(LOG).entries)

  it('5xx 计入 serverErrorCount（json=2：500+503）', () => {
    const json = rowOf(rows, '2026-10-06', 'json', 'desktop')
    expect(json?.serverErrorCount).toBe(2)
    expect(json?.pageViews).toBe(2)
    expect(json?.notFoundCount).toBe(0)
  })

  it('404 仍计 notFoundCount，不混入 5xx（hash：404=1/5xx=0）', () => {
    const hash = rowOf(rows, '2026-10-06', 'hash', 'desktop')
    expect(hash?.notFoundCount).toBe(1)
    expect(hash?.serverErrorCount).toBe(0)
  })

  it('V2 三工具 slug（yaml/url/hash）进各自桶而非 other', () => {
    expect(rowOf(rows, '2026-10-06', 'yaml', 'desktop')).toBeDefined()
    expect(rowOf(rows, '2026-10-06', 'url', 'desktop')).toBeDefined()
    expect(rowOf(rows, '2026-10-06', 'hash', 'desktop')).toBeDefined()
    const other = rowOf(rows, '2026-10-06', 'other', 'desktop')
    expect(other?.serverErrorCount).toBe(1) // 未注册 slug 的 500 归 other
  })

  it('new tools classify from the supplied manifest without changing the classifier', () => {
    expect(classify('/tools/new-tool', ['new-tool'])).toBe('new-tool')
    expect(classify('/tools/new-tool', [])).toBe('other')
    expect(classify('/tools/retired', ['retired'])).toBe('retired')
  })
})
