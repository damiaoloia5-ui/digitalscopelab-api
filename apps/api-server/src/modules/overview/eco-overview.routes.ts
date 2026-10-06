import { Router } from 'express'

import { APP_VERSION } from '@digitalscopelab/config'
import { prisma } from '../../lib/prisma'
import { logger } from '../../lib/logger'
import { getEnv } from '../../config/env'
import { getMainPrisma, mainConfigured } from '../main-cms/main.client'
import { getBlogPrisma, blogConfigured } from '../blog/blog.client'
import { proxyIntelligence } from '../intelligence/intelligence.proxy'
import { fetchToolsManifest } from '../tools-analytics/manifest.service'
import { getToolsAnalyticsOverview } from '../tools-analytics/tools-analytics.service'

import { requireAdmin } from '../../middleware/auth'
import { sendSuccess } from '../../lib/response'

/**
 * W1.1 Phase 1 / Task C：Admin System Overview（生态健康概览）。
 * 只读、六面状态卡（Diagram/Blog/Tools/Intelligence/API/Database）；
 * 单源失败=灰态不阻塞其他卡；60 秒进程内缓存；不替代监控系统。
 */

export interface EcoOverviewCard {
  id: 'diagram' | 'blog' | 'tools' | 'intelligence' | 'api' | 'database'
  /** up=正常 / degraded=部分可用或数据陈旧 / unknown=无法判断（未配置等） */
  status: 'up' | 'degraded' | 'unknown'
  /** 卡片主数据（产品面各自语义） */
  detail: string
  /** 补充指标（可选） */
  metrics?: Record<string, string | number>
  asOf: string
}

export interface EcoOverview {
  cards: EcoOverviewCard[]
  cachedAt: string
}

const CACHE_TTL_MS = 60_000
let cached: { at: number; data: EcoOverview } | null = null

async function diagramCard(): Promise<EcoOverviewCard> {
  try {
    const [projectCount] = await Promise.all([prisma.project.count()])
    return {
      id: 'diagram',
      status: 'up',
      detail: `${projectCount} 个项目`,
      metrics: { projects: projectCount },
      asOf: new Date().toISOString(),
    }
  } catch (error) {
    logger.warn('eco-overview: diagram 查询失败', { err: error })
    return { id: 'diagram', status: 'degraded', detail: 'SQLite 不可达', asOf: new Date().toISOString() }
  }
}

async function blogCard(): Promise<EcoOverviewCard> {
  if (!blogConfigured()) {
    return { id: 'blog', status: 'unknown', detail: 'BLOG_DATABASE_URL 未配置', asOf: new Date().toISOString() }
  }
  try {
    const blogPrisma = getBlogPrisma()
    const [published, total] = await Promise.all([
      blogPrisma.post.count({ where: { status: 'PUBLISHED' } }),
      blogPrisma.post.count(),
    ])
    return {
      id: 'blog',
      status: 'up',
      detail: `${published}/${total} 篇已发布`,
      metrics: { published, total },
      asOf: new Date().toISOString(),
    }
  } catch (error) {
    logger.warn('eco-overview: blog 查询失败', { err: error })
    return { id: 'blog', status: 'degraded', detail: 'dsl_blog 不可达', asOf: new Date().toISOString() }
  }
}

async function toolsCard(): Promise<EcoOverviewCard> {
  const manifest = await fetchToolsManifest()
  let dataSource = 'unknown'
  let trendInfo = ''
  try {
    const overview = await getToolsAnalyticsOverview()
    dataSource = overview.dataSource
    const today = overview.today
    if (today !== null) {
      trendInfo = ` · 今日 PV ${today.pageViews}/UV ${today.estimatedVisitors}`
    }
  } catch {
    /* analytics 未配置（MAIN_DATABASE_URL 缺失）→ 只报 manifest 面 */
  }
  if (manifest === null) {
    return {
      id: 'tools',
      status: dataSource === 'live' ? 'degraded' : 'unknown',
      detail: `清单不可达 · 数据源 ${dataSource}${trendInfo}`,
      asOf: new Date().toISOString(),
    }
  }
  return {
    id: 'tools',
    status: 'up',
    detail: `${manifest.count} 个工具（v${manifest.version}，构建 ${manifest.buildTime}）· 数据源 ${dataSource}${trendInfo}`,
    metrics: { tools: manifest.count, version: manifest.version, buildTime: manifest.buildTime, dataSource },
    asOf: new Date().toISOString(),
  }
}

async function intelligenceCard(): Promise<EcoOverviewCard> {
  const baseUrl = process.env.INTELLIGENCE_BASE_URL
  const token = process.env.INTELLIGENCE_SERVICE_TOKEN
  if (baseUrl === undefined || baseUrl.length === 0 || token === undefined || token.length === 0) {
    return {
      id: 'intelligence',
      status: 'unknown',
      detail: 'INTELLIGENCE_BASE_URL/TOKEN 未配置',
      asOf: new Date().toISOString(),
    }
  }
  try {
    const result = await proxyIntelligence({ baseUrl, serviceToken: token }, 'GET', '/overview')
    if (result.status !== 200) {
      return {
        id: 'intelligence',
        status: 'degraded',
        detail: `上游 ${result.status}`,
        asOf: new Date().toISOString(),
      }
    }
    const body = result.body as {
      data?: {
        sources?: { active?: number; total?: number }
        sourceHealth?: Array<{ lastFetchedAt?: string; health?: string }>
      }
    }
    const sources = body.data?.sources
    const activeSources = sources?.active ?? sources?.total ?? 0
    const healthList = body.data?.sourceHealth ?? []
    const lastFetch = healthList
      .map((s) => s.lastFetchedAt)
      .filter((t): t is string => typeof t === 'string')
      .sort()
      .pop()
    const failedCount = healthList.filter((s) => s.health === 'FAILED' || s.health === 'FUSED').length
    const status: EcoOverviewCard['status'] = failedCount === 0 ? 'up' : 'degraded'
    return {
      id: 'intelligence',
      status,
      detail: `${activeSources} 个活跃源${failedCount > 0 ? ` · ${failedCount} 个异常` : ''}${lastFetch !== undefined ? ` · 最近采集 ${lastFetch.slice(0, 16)}Z` : ''}`,
      metrics: { activeSources, failedSources: failedCount },
      asOf: new Date().toISOString(),
    }
  } catch (error) {
    logger.warn('eco-overview: intelligence 代理失败', { err: error })
    return { id: 'intelligence', status: 'degraded', detail: '代理不可达', asOf: new Date().toISOString() }
  }
}

async function apiCard(): Promise<EcoOverviewCard> {
  return {
    id: 'api',
    status: 'up',
    detail: `v${APP_VERSION} · uptime ${Math.floor(process.uptime())}s`,
    metrics: { version: APP_VERSION, uptimeSeconds: Math.floor(process.uptime()) },
    asOf: new Date().toISOString(),
  }
}

async function databaseCard(): Promise<EcoOverviewCard> {
  try {
    await prisma.$queryRaw`SELECT 1`
    let mainStatus = 'unknown'
    if (mainConfigured()) {
      await getMainPrisma().$queryRaw`SELECT 1`
      mainStatus = 'up'
    }
    return {
      id: 'database',
      status: 'up',
      detail: `SQLite up · dsl_main ${mainStatus}`,
      asOf: new Date().toISOString(),
    }
  } catch (error) {
    logger.warn('eco-overview: database 检查失败', { err: error })
    return { id: 'database', status: 'degraded', detail: '连接失败', asOf: new Date().toISOString() }
  }
}

async function buildEcoOverview(): Promise<EcoOverview> {
  const cards = await Promise.all([
    diagramCard(),
    blogCard(),
    toolsCard(),
    intelligenceCard(),
    apiCard(),
    databaseCard(),
  ])
  return { cards, cachedAt: new Date().toISOString() }
}

export const ecoOverviewRouter = Router()
ecoOverviewRouter.use(requireAdmin())
ecoOverviewRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

ecoOverviewRouter.get('/', async (_req, res, next) => {
  try {
    if (cached !== null && Date.now() - cached.at < CACHE_TTL_MS) {
      sendSuccess(res, cached.data)
      return
    }
    const data = await buildEcoOverview()
    cached = { at: Date.now(), data }
    sendSuccess(res, data)
  } catch (error) {
    next(error)
  }
})

/** 仅供测试：清空缓存 */
export function __resetEcoOverviewCacheForTest(): void {
  cached = null
}
