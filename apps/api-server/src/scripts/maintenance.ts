import { z } from 'zod'

import { prisma } from '../lib/prisma'

/**
 * 数据保留与维护脚本（R3）。
 *
 * 用法：
 *   npx tsx src/scripts/maintenance.ts --dry-run   仅打印将删除的数量
 *   npx tsx src/scripts/maintenance.ts             分批真实执行
 *
 * 策略（在 schema 层面集中定义，便于调整）：
 * - VerificationCode：30 天（含已消费/过期）
 * - Session（过期）：14 天
 * - AnalyticsEvent：90 天
 * - 软删除 Project/Diagram：30 天后物理清理（级联：先 Diagram 后 Project）
 * - AdminActionLog：365 天
 *
 * 物理清理后可选执行 incremental_vacuum（WAL 模式下回收页），不做每日全量 VACUUM。
 */

const retentionSchema = z.object({
  dryRun: z.boolean().default(true),
})

const RETENTION = {
  verificationCodeDays: 30,
  expiredSessionDays: 14,
  analyticsDays: 90,
  softDeletedDays: 30,
  adminActionLogDays: 365,
} as const

const BATCH_SIZE = 500

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 3_600_000)
}

interface CleanupPlan {
  verificationCodes: number
  expiredSessions: number
  analyticsEvents: number
  softDeletedDiagrams: number
  softDeletedProjects: number
  adminActionLogs: number
  staleLoginAttempts: number
}

async function buildPlan(): Promise<CleanupPlan> {
  const verificationCutoff = daysAgo(RETENTION.verificationCodeDays)
  const sessionCutoff = daysAgo(RETENTION.expiredSessionDays)
  const analyticsCutoff = daysAgo(RETENTION.analyticsDays)
  const softDeleteCutoff = daysAgo(RETENTION.softDeletedDays)
  const adminLogCutoff = daysAgo(RETENTION.adminActionLogDays)

  const [
    verificationCodes,
    expiredSessions,
    analyticsEvents,
    softDeletedDiagrams,
    softDeletedProjects,
    adminActionLogs,
    staleLoginAttempts,
  ] = await Promise.all([
    prisma.verificationCode.count({ where: { createdAt: { lt: verificationCutoff } } }),
    prisma.session.count({ where: { expiresAt: { lt: sessionCutoff } } }),
    prisma.analyticsEvent.count({ where: { createdAt: { lt: analyticsCutoff } } }),
    prisma.diagram.count({
      where: { deletedAt: { lt: softDeleteCutoff }, NOT: { deletedAt: null } },
    }),
    prisma.project.count({
      where: { deletedAt: { lt: softDeleteCutoff }, NOT: { deletedAt: null } },
    }),
    prisma.adminActionLog.count({ where: { createdAt: { lt: adminLogCutoff } } }),
    // Phase 6.1：过期的暴力破解计数（锁定早已自然过期，仅清陈旧记录）
    prisma.loginAttempt.count({ where: { lastFailureAt: { lt: daysAgo(30) } } }),
  ])

  return {
    verificationCodes,
    expiredSessions,
    analyticsEvents,
    softDeletedDiagrams,
    softDeletedProjects,
    adminActionLogs,
    staleLoginAttempts,
  }
}

async function deleteInBatches(
  count: number,
  fetchIds: () => Promise<string[]>,
  deleteByIds: (ids: string[]) => Promise<number>,
): Promise<number> {
  let deleted = 0
  while (deleted < count) {
    const ids = await fetchIds()
    if (ids.length === 0) break
    const removed = await deleteByIds(ids)
    deleted += removed
    if (removed === 0) break
  }
  return deleted
}

async function execute(plan: CleanupPlan): Promise<CleanupPlan> {
  const executed: CleanupPlan = {
    verificationCodes: 0,
    expiredSessions: 0,
    analyticsEvents: 0,
    softDeletedDiagrams: 0,
    softDeletedProjects: 0,
    adminActionLogs: 0,
    staleLoginAttempts: 0,
  }

  // 顺序执行（出错即中止，不做大事务）
  executed.verificationCodes = await deleteInBatches(
    plan.verificationCodes,
    () =>
      prisma.verificationCode
        .findMany({
          where: { createdAt: { lt: daysAgo(RETENTION.verificationCodeDays) } },
          select: { id: true },
          take: BATCH_SIZE,
        })
        .then((rows: Array<{ id: string }>) => rows.map((row) => row.id)),
    (ids: string[]) =>
      prisma.verificationCode
        .deleteMany({ where: { id: { in: ids } } })
        .then((r: { count: number }) => r.count),
  )

  executed.expiredSessions = await deleteInBatches(
    plan.expiredSessions,
    () =>
      prisma.session
        .findMany({
          where: { expiresAt: { lt: daysAgo(RETENTION.expiredSessionDays) } },
          select: { id: true },
          take: BATCH_SIZE,
        })
        .then((rows: Array<{ id: string }>) => rows.map((row) => row.id)),
    (ids: string[]) =>
      prisma.session
        .deleteMany({ where: { id: { in: ids } } })
        .then((r: { count: number }) => r.count),
  )

  executed.analyticsEvents = await deleteInBatches(
    plan.analyticsEvents,
    () =>
      prisma.analyticsEvent
        .findMany({
          where: { createdAt: { lt: daysAgo(RETENTION.analyticsDays) } },
          select: { id: true },
          take: BATCH_SIZE,
        })
        .then((rows: Array<{ id: string }>) => rows.map((row) => row.id)),
    (ids: string[]) =>
      prisma.analyticsEvent
        .deleteMany({ where: { id: { in: ids } } })
        .then((r: { count: number }) => r.count),
  )

  // 软删除物理清理：先 Diagram 后 Project
  executed.softDeletedDiagrams = await deleteInBatches(
    plan.softDeletedDiagrams,
    () =>
      prisma.diagram
        .findMany({
          where: {
            deletedAt: { lt: daysAgo(RETENTION.softDeletedDays) },
            NOT: { deletedAt: null },
          },
          select: { id: true },
          take: BATCH_SIZE,
        })
        .then((rows: Array<{ id: string }>) => rows.map((row) => row.id)),
    (ids: string[]) =>
      prisma.diagram
        .deleteMany({ where: { id: { in: ids } } })
        .then((r: { count: number }) => r.count),
  )

  executed.softDeletedProjects = await deleteInBatches(
    plan.softDeletedProjects,
    () =>
      prisma.project
        .findMany({
          where: {
            deletedAt: { lt: daysAgo(RETENTION.softDeletedDays) },
            NOT: { deletedAt: null },
          },
          select: { id: true },
          take: BATCH_SIZE,
        })
        .then((rows: Array<{ id: string }>) => rows.map((row) => row.id)),
    (ids: string[]) =>
      prisma.project
        .deleteMany({ where: { id: { in: ids } } })
        .then((r: { count: number }) => r.count),
  )

  executed.adminActionLogs = await deleteInBatches(
    plan.adminActionLogs,
    () =>
      prisma.adminActionLog
        .findMany({
          where: { createdAt: { lt: daysAgo(RETENTION.adminActionLogDays) } },
          select: { id: true },
          take: BATCH_SIZE,
        })
        .then((rows: Array<{ id: string }>) => rows.map((row) => row.id)),
    (ids: string[]) =>
      prisma.adminActionLog
        .deleteMany({ where: { id: { in: ids } } })
        .then((r: { count: number }) => r.count),
  )

  executed.staleLoginAttempts = await prisma.loginAttempt
    .deleteMany({
      where: { lastFailureAt: { lt: daysAgo(30) } },
    })
    .then((r: { count: number }) => r.count)

  return executed
}

/** SQLite 加固：WAL + busy_timeout + foreign_keys（幂等，可重复执行） */
/** PRAGMA 行结果可能含 BigInt（如 page_size）——日志 JSON 化前统一转字符串 */
function jsonifyRows(rows: unknown): unknown {
  return JSON.parse(
    JSON.stringify(rows, (_key, value) => (typeof value === 'bigint' ? value.toString() : value)),
  )
}

export async function applySqlitePragmas(): Promise<Record<string, unknown>> {
  const results: Record<string, unknown> = {}
  try {
    // SQLite PRAGMA 经由查询接口执行（execute 不允许返回结果）
    const journal = await prisma.$queryRawUnsafe('PRAGMA journal_mode=WAL')
    results.journalMode = jsonifyRows(journal)
    await prisma.$queryRawUnsafe('PRAGMA busy_timeout=5000')
    await prisma.$queryRawUnsafe('PRAGMA foreign_keys=ON')
    const fk = await prisma.$queryRawUnsafe('PRAGMA foreign_keys')
    results.foreignKeys = jsonifyRows(fk)
    results.ok = true
  } catch (error) {
    results.ok = false
    results.error = error instanceof Error ? error.message : String(error)
  }
  return results
}

async function main(): Promise<void> {
  const args = retentionSchema.parse({ dryRun: process.argv.includes('--dry-run') })

  if (args.dryRun) {
    const plan = await buildPlan()
    // CLI 工具的标准输出（非服务日志）
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          retentionDays: RETENTION,
          wouldDelete: plan,
          hint: '去掉 --dry-run 执行真实清理（分批、出错即停）',
        },
        null,
        2,
      ),
    )
    return
  }

  const plan = await buildPlan()
  const executed = await execute(plan)
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ mode: 'execute', planned: plan, deleted: executed }, null, 2))
}

// CLI 入口独立文件（maintenance-cli.ts）：本模块被 tsup 打包进 dist/index.js
// （applySqlitePragmas 共享），任何 auto-run 守卫都会在服务启动时误执行维护。
export { buildPlan, execute, main as runMaintenance, RETENTION }
