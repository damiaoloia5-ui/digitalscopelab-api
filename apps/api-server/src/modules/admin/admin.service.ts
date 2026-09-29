import { APP_VERSION } from '@digitalscopelab/config'
import { maskEmail, maskPhone } from '@digitalscopelab/utils'
import { z } from 'zod'

import { getEnv } from '../../config/env'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors'
import { prisma } from '../../lib/prisma'

import { logAdminAction } from './audit'

/**
 * 管理后台领域服务（P10）：运营数据、用户管理、审计。
 *
 * 安全约束：
 * - 路由层 requireAdmin 把关（本服务不再重复检查）；
 * - 一切展示遵循脱敏原则（手机号/邮箱/openid 均脱敏）；
 * - 管理员写操作全部记录 AdminActionLog。
 */

export interface AdminOverviewData {
  users: { total: number; createdToday: number; banned: number }
  projects: { total: number; createdToday: number }
  diagrams: {
    total: number
    createdToday: number
    byType: Array<{ type: string; count: number }>
  }
  sessions: { active: number }
}

export interface AdminUserItem {
  id: string
  displayName: string | null
  role: string
  status: string
  createdAt: string
  identities: Array<{ provider: string; identifier: string }>
  projectCount: number
}

export interface AdminActionLogItem {
  id: string
  adminId: string
  adminName: string | null
  product: string
  action: string
  targetType: string
  targetId: string | null
  detail: string | null
  createdAt: string
}

export interface AdminSystemData {
  version: string
  environment: string
  nodeVersion: string
  uptimeSeconds: number
  memory: { rssMb: number; heapUsedMb: number }
  database: { status: 'up' | 'down'; sizeBytes: number | null }
}

export async function getOverview(): Promise<AdminOverviewData> {
  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)

  const [
    usersTotal,
    usersToday,
    banned,
    projectsTotal,
    projectsToday,
    diagramsTotal,
    diagramsToday,
    sessionsActive,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { createdAt: { gte: startOfDay } } }),
    prisma.user.count({ where: { status: 'BANNED' } }),
    prisma.project.count({ where: { deletedAt: null } }),
    prisma.project.count({ where: { deletedAt: null, createdAt: { gte: startOfDay } } }),
    prisma.diagram.count({ where: { deletedAt: null } }),
    prisma.diagram.count({ where: { deletedAt: null, createdAt: { gte: startOfDay } } }),
    prisma.session.count({ where: { expiresAt: { gt: new Date() } } }),
  ])
  const diagramsByType = await prisma.diagram.groupBy({
    by: ['type'],
    where: { deletedAt: null },
    _count: { _all: true },
  })

  return {
    users: { total: usersTotal, createdToday: usersToday, banned },
    projects: { total: projectsTotal, createdToday: projectsToday },
    diagrams: {
      total: diagramsTotal,
      createdToday: diagramsToday,
      byType: diagramsByType
        .map((row) => ({ type: row.type, count: row._count._all }))
        .sort((a, b) => b.count - a.count),
    },
    sessions: { active: sessionsActive },
  }
}

export async function listUsers(input: { page: number; pageSize: number; search?: string }) {
  const where =
    input.search !== undefined && input.search.length > 0
      ? {
          OR: [
            { displayName: { contains: input.search } },
            { identities: { some: { identifier: { contains: input.search } } } },
          ],
        }
      : {}

  const [records, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: {
        identities: true,
        _count: { select: { projects: { where: { deletedAt: null } } } },
      },
    }),
    prisma.user.count({ where }),
  ])

  return {
    items: records.map(toAdminUserItem),
    total,
    page: input.page,
    pageSize: input.pageSize,
  }
}

export async function getUser(userId: string): Promise<AdminUserItem> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      identities: true,
      _count: { select: { projects: { where: { deletedAt: null } } } },
    },
  })
  if (user === null) throw new NotFoundError('用户不存在')
  return toAdminUserItem(user)
}

export async function setUserStatus(
  adminId: string,
  userId: string,
  status: 'ACTIVE' | 'BANNED',
): Promise<AdminUserItem> {
  const user = await prisma.user.findUnique({ where: { id: userId } })
  if (user === null) throw new NotFoundError('用户不存在')
  if (user.id === adminId) throw new ValidationError('不能封禁自己')

  // 最后一位活跃管理员保护：封禁后至少保留一位可用 ADMIN
  if (status === 'BANNED' && user.role === 'ADMIN') {
    const activeAdmins = await prisma.user.count({
      where: { role: 'ADMIN', status: 'ACTIVE', id: { not: userId } },
    })
    if (activeAdmins === 0) {
      throw new ConflictError('不能封禁最后一位活跃管理员（将导致后台失去访问入口）')
    }
  }

  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { status } }),
    // 封禁即吊销全部会话
    ...(status === 'BANNED' ? [prisma.session.deleteMany({ where: { userId } })] : []),
    logAdminAction({
      adminId,
      action: status === 'BANNED' ? 'user.ban' : 'user.unban',
      targetType: 'user',
      targetId: userId,
    }),
  ])

  return getUser(userId)
}

export async function listProjects(input: { page: number; pageSize: number }) {
  const [records, total] = await Promise.all([
    prisma.project.findMany({
      where: { deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: {
        user: { include: { identities: true } },
        _count: { select: { diagrams: { where: { deletedAt: null } } } },
      },
    }),
    prisma.project.count({ where: { deletedAt: null } }),
  ])

  return {
    items: records.map((project) => ({
      id: project.id,
      name: project.name,
      ownerLabel: ownerLabel(project.user.identities),
      diagramCount: project._count.diagrams,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
    })),
    total,
    page: input.page,
    pageSize: input.pageSize,
  }
}

export interface ActionLogsPage {
  items: AdminActionLogItem[]
  /** 确定性延续游标（下页传 ?before=createdAt ISO；null=无更多） */
  nextCursor: string | null
  /** 过滤条件下的总计数（受 maxCount 上限保护） */
  total: number
}

export interface ActionLogsQuery {
  product?: string
  action?: string
  /** 上页返回的 nextCursor（ISO 时间戳，取 createdAt 严格早于此的记录） */
  before?: string
  pageSize: number
}

/** Logs 分页过滤器（product/action 组合；Prisma 参数化，无外部拼接） */
function logsWhere(query: ActionLogsQuery) {
  const where: { product?: string; action?: string } = {}
  if (query.product !== undefined && query.product.length > 0) where.product = query.product
  if (query.action !== undefined && query.action.length > 0) where.action = query.action
  return where
}

export async function listActionLogsPaged(query: ActionLogsQuery): Promise<ActionLogsPage> {
  const safePageSize = Math.min(Math.max(1, query.pageSize), 100)
  const where = logsWhere(query)
  const before =
    query.before !== undefined && /^\d{4}-\d{2}-\d{2}T/.test(query.before)
      ? new Date(query.before)
      : null

  const records = await prisma.adminActionLog.findMany({
    where:
      before !== null && !Number.isNaN(before.getTime())
        ? { ...where, createdAt: { lt: before } }
        : where,
    orderBy: { createdAt: 'desc' },
    take: safePageSize,
  })

  // 过滤条件下的总计数（保护上限：审计日志理论不超 100k）
  const total = await prisma.adminActionLog.count({ where })

  const adminIds = [...new Set(records.map((record) => record.adminId))]
  const admins = await prisma.user.findMany({
    where: { id: { in: adminIds } },
    select: { id: true, displayName: true },
  })
  const adminNames = new Map(admins.map((admin) => [admin.id, admin.displayName]))

  const items: AdminActionLogItem[] = records.map((record) => ({
    id: record.id,
    adminId: record.adminId,
    adminName: adminNames.get(record.adminId) ?? null,
    product: record.product,
    action: record.action,
    targetType: record.targetType,
    targetId: record.targetId,
    detail: record.detail,
    createdAt: record.createdAt.toISOString(),
  }))

  const last = records[records.length - 1]
  const hasMore = records.length === safePageSize && (total > safePageSize)
  return {
    items,
    nextCursor: hasMore && last !== undefined ? last.createdAt.toISOString() : null,
    total,
  }
}

export async function listActionLogs(limit: number): Promise<AdminActionLogItem[]> {
  const records = await prisma.adminActionLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
  })
  const adminIds = [...new Set(records.map((record) => record.adminId))]
  const admins = await prisma.user.findMany({
    where: { id: { in: adminIds } },
    select: { id: true, displayName: true },
  })
  const adminNames = new Map(admins.map((admin) => [admin.id, admin.displayName]))

  return records.map((record) => ({
    id: record.id,
    adminId: record.adminId,
    adminName: adminNames.get(record.adminId) ?? null,
    product: record.product,
    action: record.action,
    targetType: record.targetType,
    targetId: record.targetId,
    detail: record.detail,
    createdAt: record.createdAt.toISOString(),
  }))
}

export async function getSystemStatus(): Promise<AdminSystemData> {
  let databaseUp = true
  let sizeBytes: number | null = null
  try {
    await prisma.$queryRaw`SELECT 1`
    const page = await prisma.$queryRaw<
      Array<{ page_size: number; page_count: number }>
    >`SELECT page_size, page_count FROM pragma_page_size(), pragma_page_count()`
    const first = page[0]
    if (first !== undefined) sizeBytes = Number(first.page_size) * Number(first.page_count)
  } catch {
    databaseUp = false
  }

  const memory = process.memoryUsage()
  return {
    version: APP_VERSION,
    environment: getEnv().nodeEnv,
    nodeVersion: process.version,
    uptimeSeconds: Math.floor(process.uptime()),
    memory: {
      rssMb: Math.round(memory.rss / 1024 / 1024),
      heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024),
    },
    database: { status: databaseUp ? 'up' : 'down', sizeBytes },
  }
}

/** 正式支持的站点配置键白名单（新增配置必须在此声明 schema） */
export const SITE_CONFIG_KEYS = ['maintenanceMode', 'siteNotice'] as const
export type SiteConfigKey = (typeof SITE_CONFIG_KEYS)[number]

const SITE_CONFIG_VALUE_SCHEMA: Record<SiteConfigKey, z.ZodType<string>> = {
  maintenanceMode: z.enum(['true', 'false']),
  siteNotice: z.string().max(200),
}

export async function getConfig(): Promise<Record<string, string>> {
  const records = await prisma.siteConfig.findMany({
    where: { key: { in: [...SITE_CONFIG_KEYS] } },
  })
  return Object.fromEntries(records.map((record) => [record.key, record.value]))
}

export async function setConfig(
  adminId: string,
  entries: Record<string, string>,
): Promise<Record<string, string>> {
  for (const [key, value] of Object.entries(entries)) {
    if (!(SITE_CONFIG_KEYS as readonly string[]).includes(key)) {
      throw new ValidationError(`不支持的配置键：${key}（白名单：${SITE_CONFIG_KEYS.join(' / ')}）`)
    }
    const schema = SITE_CONFIG_VALUE_SCHEMA[key as SiteConfigKey]
    const parsed = schema.safeParse(value)
    if (!parsed.success) {
      throw new ValidationError(
        `配置 ${key} 的值不合法：${parsed.error.issues[0]?.message ?? '格式错误'}`,
      )
    }
    await prisma.siteConfig.upsert({
      where: { key },
      update: { value: parsed.data },
      create: { key, value: parsed.data },
    })
  }
  await logAdminAction({
    adminId,
    action: 'config.update',
    targetType: 'config',
    detail: { keys: Object.keys(entries) },
  })
  return getConfig()
}

function toAdminUserItem(user: {
  id: string
  displayName: string | null
  role: string
  status: string
  createdAt: Date
  identities: Array<{ provider: string; identifier: string }>
  _count?: { projects: number }
}): AdminUserItem {
  return {
    id: user.id,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    identities: user.identities.map((identity) => ({
      provider: identity.provider,
      identifier: maskIdentifier(identity.provider, identity.identifier),
    })),
    projectCount: user._count?.projects ?? 0,
  }
}

function maskIdentifier(provider: string, identifier: string): string {
  if (provider === 'PHONE') return maskPhone(identifier)
  if (provider === 'EMAIL') return maskEmail(identifier)
  return identifier.length > 8 ? `${identifier.slice(0, 4)}****${identifier.slice(-2)}` : '****'
}

function ownerLabel(identities: Array<{ provider: string; identifier: string }>): string {
  const phone = identities.find((identity) => identity.provider === 'PHONE')
  if (phone !== undefined) return maskPhone(phone.identifier)
  const wechat = identities.find((identity) => identity.provider === 'WECHAT')
  if (wechat !== undefined) return `微信 ${maskIdentifier('WECHAT', wechat.identifier)}`
  const email = identities.find((identity) => identity.provider === 'EMAIL')
  if (email !== undefined) return maskEmail(email.identifier)
  return '未知'
}
