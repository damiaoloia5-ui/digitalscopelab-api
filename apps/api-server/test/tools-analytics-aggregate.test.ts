import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  aggregateAccessEntries,
  deviceClassOf,
  siteDailyVisitors,
  slugForPath,
  visitorToken,
} from '../src/modules/tools-analytics/aggregate'
import { parseAccessLog } from '../src/modules/tools-analytics/log-parser'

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
