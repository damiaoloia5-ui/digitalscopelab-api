/**
 * Tools 访问日志聚合入库（Round-2 §13/§17，离线运维脚本）。
 *
 * 用法：
 *   pnpm --filter @digitalscopelab/api-server exec tsx scripts/tools-analytics-ingest.mts <access.log 路径>
 *
 * 部署语义（Staging/Production 才会发生，本地仅样例）：
 *   Nginx access log → 本脚本（date-scoped 幂等 upsert）→ Admin Tools 模块展示。
 *   数据源标记由 TOOLS_ANALYTICS_SOURCE 控制（local-sample / live），
 *   接入真实部署日志时须同时配置 TOOLS_ANALYTICS_SALT（随机值）。
 *
 * 隐私契约：脚本只读取日志文件、只写聚合计数；不打印任何 IP / UA，
 * 不存储原始事件（详见 ADMIN_DATA_VISIBILITY_CONTRACT.md）。
 */
import { readFileSync } from 'node:fs'

import { PrismaClient } from '@prisma-main/client'

import { getEnv } from '../src/config/env'
import { aggregateAccessEntries } from '../src/modules/tools-analytics/aggregate'
import { parseAccessLog } from '../src/modules/tools-analytics/log-parser'

const argv = process.argv.slice(2)
if (argv.length < 1 || argv.length > 2) {
  console.error('用法: tsx scripts/tools-analytics-ingest.mts <access.log 路径>')
  process.exit(2)
}
const [logPath] = argv
const { mainDatabaseUrl, toolsAnalyticsSalt, toolsAnalyticsSource } = getEnv()
if (mainDatabaseUrl === null) {
  console.error('缺少 MAIN_DATABASE_URL（dsl_main）——Tools Analytics 未配置')
  process.exit(2)
}

const content = readFileSync(logPath, 'utf8')
const parsed = parseAccessLog(content)
const aggregated = aggregateAccessEntries(parsed.entries, { salt: toolsAnalyticsSalt })

const client = new PrismaClient({ datasources: { db: { url: mainDatabaseUrl } } })

try {
  for (const row of aggregated) {
    await client.toolDailyAggregate.upsert({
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
  const dates = [...new Set(aggregated.map((row) => row.date))].sort()
  console.log(
    JSON.stringify(
      {
        source: toolsAnalyticsSource,
        parsedEntries: parsed.entries.length,
        invalidLines: parsed.invalidLines,
        rowsWritten: aggregated.length,
        dates,
      },
      null,
      2,
    ),
  )
} finally {
  await client.$disconnect()
}
