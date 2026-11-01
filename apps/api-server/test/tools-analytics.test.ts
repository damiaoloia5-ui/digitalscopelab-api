import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixtureManifest } from './tools-manifest.fixture'
import type * as ManifestService from '../src/modules/tools-analytics/manifest.service'

vi.mock('../src/modules/tools-analytics/manifest.service', async (importOriginal) => ({
  ...(await importOriginal<typeof ManifestService>()),
  fetchToolsManifest: async () => fixtureManifest,
}))

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { getMainPrisma } from '../src/modules/main-cms/main.client'
import {
  getToolsAnalyticsOverview,
  getToolsUsageReport,
  ingestAccessLog,
} from '../src/modules/tools-analytics/tools-analytics.service'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Tools Analytics（Round-2 §11–§17）：
 * - ingest 幂等（重跑同一日志结果不变）
 * - Admin 端点鉴权（401 未登录 / 200 管理员）
 * - overview/usage 口径（LOCAL_SAMPLE 标记、top tools、404）
 * 数据用确定性样例日志（__fixtures__/access-sample.log）。
 */

const __dirname = dirname(fileURLToPath(import.meta.url))
const app = createApp()
const main = getMainPrisma()

/** SMS 登录后提权为 ADMIN（沿用 admin.test.ts 的 loginAdmin 模式） */
async function loginAdmin(phone: string): Promise<string> {
  const cookie = await loginAndGetCookie(app, phone)
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: phone } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  return cookie
}

function loadFixture(): string {
  return readFileSync(
    join(__dirname, '../src/modules/tools-analytics/__fixtures__/access-sample.log'),
    'utf8',
  )
}

beforeEach(async () => {
  await resetPlatformDatabase()
  await main.toolDailyAggregate.deleteMany()
  await main.toolAnalyticsIngest.deleteMany()
})

afterAll(async () => {
  await main.toolDailyAggregate.deleteMany()
  await main.toolAnalyticsIngest.deleteMany()
})

describe('ingestAccessLog', () => {
  it('rejects a truncated replay instead of silently reducing or retaining contradictory daily groups', async () => {
    await ingestAccessLog(loadFixture())
    const before = await main.toolDailyAggregate.findMany()
    const truncated = loadFixture()
      .split('\n')
      .find((line) => line.includes('GET /tools/json'))!
    await expect(ingestAccessLog(truncated)).rejects.toThrow('完整 UTC 日期')
    expect(await main.toolDailyAggregate.findMany()).toEqual(before)
  })
  it('records manifest provenance, refuses unknown-source mixing and fails closed without a valid manifest', async () => {
    const result = await ingestAccessLog(loadFixture(), fixtureManifest)
    expect(result.manifestHash).toMatch(/^[a-f0-9]{64}$/)
    const receipt = await main.toolAnalyticsIngest.findFirstOrThrow()
    expect(receipt.manifestHash).toBe(result.manifestHash)
    expect(receipt.manifestJson).toBe(JSON.stringify(fixtureManifest))
    expect(receipt.dataSource).toBe('LOCAL_SAMPLE')
    await main.toolDailyAggregate.updateMany({ data: { dataSource: 'LIVE' } })
    await expect(ingestAccessLog(loadFixture(), fixtureManifest)).rejects.toThrow('隔离数据库')
    expect(await main.toolAnalyticsIngest.count()).toBe(1)
    await expect(
      ingestAccessLog(loadFixture(), { ...fixtureManifest, count: 999 }),
    ).rejects.toThrow('manifest')
  })
  it('writes day aggregates and is idempotent on rerun', async () => {
    const first = await ingestAccessLog(loadFixture())
    expect(first.dates).toEqual(['2026-09-27', '2026-09-28'])
    expect(first.invalidLines).toBe(1)

    const rowsAfterFirst = await main.toolDailyAggregate.findMany({ orderBy: { date: 'asc' } })
    expect(rowsAfterFirst.length).toBeGreaterThan(0)

    // 重跑同一日志：全量 upsert，行数与数值不变（幂等）
    await ingestAccessLog(loadFixture())
    const rowsAfterSecond = await main.toolDailyAggregate.findMany({ orderBy: { date: 'asc' } })
    expect(rowsAfterSecond).toEqual(rowsAfterFirst)
  })

  it('never stores raw IPs or user agents', async () => {
    await ingestAccessLog(loadFixture())
    const rows = await main.toolDailyAggregate.findMany()
    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain('203.0.113.7')
    expect(serialized).not.toContain('198.51.100.24')
    expect(serialized).not.toContain('Mozilla')
    expect(serialized).not.toContain('Googlebot')
  })
})

describe('getToolsAnalyticsOverview', () => {
  it('does not call historical rows today or yesterday, and preserves source independently of freshness', async () => {
    await ingestAccessLog(loadFixture(), fixtureManifest)
    const old = await getToolsAnalyticsOverview(new Date('2026-11-01T00:00:00Z'))
    expect(old.today).toBeNull()
    expect(old.yesterday).toBeNull()
    expect(old.dataSource).toBe('LOCAL_SAMPLE')
    expect(old.topTools).toEqual([])
    expect(old.coverage.lastDate).toBe('2026-09-28')
    expect(old.trend7d.at(-1)?.date).toBe('2026-11-01')
  })
  it('reports LOCAL_SAMPLE source, top tools, and 404 count from the fixture', async () => {
    await ingestAccessLog(loadFixture())
    const overview = await getToolsAnalyticsOverview(new Date('2026-09-28T12:00:00Z'))

    expect(overview.dataSource).toBe('LOCAL_SAMPLE')
    expect(overview.coverage).toEqual({ firstDate: '2026-09-27', lastDate: '2026-09-28' })
    // 锚定最后数据日：today=28 日（PV13），yesterday=27 日（PV13）
    expect(overview.today).toMatchObject({ date: '2026-09-28', pageViews: 13, notFound: 1 })
    expect(overview.yesterday).toMatchObject({ date: '2026-09-27', pageViews: 13, notFound: 0 })
    // 30 天窗口 26 PV：top = home 与 json 各 5
    const top = overview.topTools[0]
    expect(top?.pageViews).toBe(5)
    expect(overview.topTools.map((tool) => tool.toolSlug)).toContain('json')
    expect(overview.topTools.map((tool) => tool.toolSlug)).toContain('home')
    expect(overview.notFound30d).toBe(1)
    expect(overview.trend7d.length).toBe(7)
    expect(overview.trend30d.length).toBe(30)
    // 方法论说明必须明确「估算、非账号级」
    expect(overview.methodology).toContain('估算')
    expect(overview.methodology).toContain('非账号级')
  })
})

describe('getToolsUsageReport', () => {
  it('aggregates per-tool usage with device split', async () => {
    await ingestAccessLog(loadFixture())
    const report = await getToolsUsageReport(30, new Date('2026-09-28T12:00:00Z'))
    expect(report.dataSource).toBe('LOCAL_SAMPLE')
    const json = report.rows.find((row) => row.toolSlug === 'json')
    expect(json).toMatchObject({ pageViews: 5 })
    // 27 日 mobile json×2（203.0.113.41）+ 28 日 desktop json×2（203.0.113.7）+ 27 日 desktop×1（.24）
    expect(json?.deviceSplit).toEqual({ mobile: 2, desktop: 3, unknown: 0 })
  })
})

describe('admin endpoints', () => {
  it('rejects anonymous access (401) and serves admins (200)', async () => {
    const anonymous = await request(app).get('/api/v1/admin/tools/analytics')
    expect(anonymous.status).toBe(401)

    const cookie = await loginAdmin('13833330005')
    const result = await request(app).get('/api/v1/admin/tools/analytics').set('Cookie', cookie)
    expect(result.status).toBe(200)
    expect(result.body.success).toBe(true)
    expect(result.body.data.dataSource).toBe('UNKNOWN')

    const usage = await request(app).get('/api/v1/admin/tools/usage?days=7').set('Cookie', cookie)
    expect(usage.status).toBe(200)
    expect(usage.body.data.days).toBe(7)
  })
})
