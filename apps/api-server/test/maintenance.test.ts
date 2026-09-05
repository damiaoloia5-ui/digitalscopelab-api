import { beforeEach, describe, expect, it } from 'vitest'

import { prisma } from '../src/lib/prisma'
import { buildPlan, execute, RETENTION } from '../src/scripts/maintenance'
import { applySqlitePragmas } from '../src/scripts/maintenance'
import { clearMockOutboxes } from '../src/modules/auth/providers/registry'
import { resetDatabase } from './helpers'

/** 数据生命周期：retention 计划与分批清理 */

beforeEach(async () => {
  clearMockOutboxes()
  await resetDatabase()
})

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 3_600_000)
}

describe('buildPlan / execute', () => {
  it('空库 dry-run 计划全零', async () => {
    const plan = await buildPlan()
    expect(plan).toMatchObject({
      verificationCodes: 0,
      expiredSessions: 0,
      analyticsEvents: 0,
      softDeletedDiagrams: 0,
      softDeletedProjects: 0,
      adminActionLogs: 0,
    })
  })

  it('过期数据进入计划并被分批清理', async () => {
    // 造过期数据
    await prisma.verificationCode.create({
      data: {
        channel: 'SMS',
        target: '13800000001',
        purpose: 'LOGIN',
        codeHash: 'x',
        createdAt: daysAgo(RETENTION.verificationCodeDays + 5),
        expiresAt: daysAgo(1),
      },
    })
    await prisma.analyticsEvent.create({
      data: { type: 'page_view', createdAt: daysAgo(RETENTION.analyticsDays + 5) },
    })
    const user = await prisma.user.create({ data: { displayName: 'u' } })
    await prisma.session.create({
      data: {
        tokenHash: 'expired',
        userId: user.id,
        expiresAt: daysAgo(RETENTION.expiredSessionDays + 5),
      },
    })
    await prisma.adminActionLog.create({
      data: {
        adminId: user.id,
        action: 'user.ban',
        targetType: 'user',
        createdAt: daysAgo(RETENTION.adminActionLogDays + 5),
      },
    })
    const project = await prisma.project.create({
      data: { userId: user.id, name: '旧项目', deletedAt: daysAgo(RETENTION.softDeletedDays + 5) },
    })
    await prisma.diagram.create({
      data: {
        projectId: project.id,
        title: '旧图',
        document: '{}',
        deletedAt: daysAgo(RETENTION.softDeletedDays + 5),
      },
    })

    const plan = await buildPlan()
    expect(plan.verificationCodes).toBe(1)
    expect(plan.analyticsEvents).toBe(1)
    expect(plan.expiredSessions).toBe(1)
    expect(plan.adminActionLogs).toBe(1)
    expect(plan.softDeletedProjects).toBe(1)
    expect(plan.softDeletedDiagrams).toBe(1)

    const executed = await execute(plan)
    expect(executed).toEqual(plan)

    // 清理后计划归零
    const after = await buildPlan()
    expect(after.verificationCodes).toBe(0)
    expect(after.analyticsEvents).toBe(0)
    expect(after.expiredSessions).toBe(0)
    expect(after.adminActionLogs).toBe(0)
    expect(after.softDeletedProjects).toBe(0)
    expect(after.softDeletedDiagrams).toBe(0)
  })

  it('保留期内数据不被清理', async () => {
    await prisma.verificationCode.create({
      data: {
        channel: 'SMS',
        target: '13800000002',
        purpose: 'LOGIN',
        codeHash: 'x',
        createdAt: daysAgo(RETENTION.verificationCodeDays - 5),
        expiresAt: daysAgo(-1),
      },
    })
    const plan = await buildPlan()
    expect(plan.verificationCodes).toBe(0)
  })
})

describe('applySqlitePragmas', () => {
  it('WAL + foreign_keys 生效', async () => {
    const result = await applySqlitePragmas()
    expect(result.ok).toBe(true)
    expect(JSON.stringify(result.journalMode)).toContain('wal')
    expect(
      JSON.stringify(result.foreignKeys, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)),
    ).toContain('1')
  })
})
