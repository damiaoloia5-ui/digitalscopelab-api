import { APP_VERSION } from '@digitalscopelab/config'
import { z } from 'zod'

import { getEnv } from '../../config/env'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors'
import { hashPassword } from '../../lib/password'
import { prisma } from '../../lib/prisma'

import { logAdminAction } from './audit'

/**
 * 管理后台领域服务（P10）：运营数据、用户管理、审计。
 *
 * 安全约束：
 * - 路由层 requireAdmin 把关（本服务不再重复检查）；
 * - Round-2 §9 数据可见性契约：管理员面返回完整业务标识（手机号/邮箱/
 *   微信 union id）——管理与排障需要真实值（W1.1/C11 对齐注释与行为）；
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

/* ---------------- 用户完整画像（ADMIN-V2 #4：操作历史时间线） ---------------- */

export interface AdminUserTimelineEntry {
  at: string
  type: 'registered' | 'login' | 'logout' | 'admin_action' | 'project_created' | 'session_started'
  detail: string
  metadata?: Record<string, unknown>
}

export interface AdminUserDetailData extends AdminUserItem {
  /** 活跃会话（当前在线设备） */
  activeSessions: Array<{
    id: string
    lastSeenAt: string
    expiresAt: string
    createdAt: string
  }>
  /** 从注册到最后的完整操作时间线（按时间倒序） */
  timeline: AdminUserTimelineEntry[]
  timelineTotal: number
}

export async function getUserDetail(userId: string): Promise<AdminUserDetailData> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      identities: true,
      _count: { select: { projects: { where: { deletedAt: null } } } },
    },
  })
  if (user === null) throw new NotFoundError('用户不存在')

  const [sessions, adminLogs, projects] = await Promise.all([
    prisma.session.findMany({
      where: { userId },
      orderBy: { lastSeenAt: 'desc' },
      take: 20,
      select: { id: true, lastSeenAt: true, expiresAt: true, createdAt: true },
    }),
    prisma.adminActionLog.findMany({
      where: { adminId: userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        action: true,
        product: true,
        targetType: true,
        targetId: true,
        detail: true,
        createdAt: true,
      },
    }),
    prisma.project.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, name: true, createdAt: true },
    }),
  ])

  // 时间线聚合（倒序合并三类事件）
  const timeline: AdminUserTimelineEntry[] = []

  // 注册
  timeline.push({
    at: user.createdAt.toISOString(),
    type: 'registered',
    detail: `注册（${
      user.identities.length > 0 ? user.identities.map((i) => i.provider).join(' + ') : '未知方式'
    }）`,
  })

  // 管理操作
  for (const log of adminLogs) {
    timeline.push({
      at: log.createdAt.toISOString(),
      type: 'admin_action',
      detail: `[${log.product}] ${log.action}`,
      metadata: { targetId: log.targetId, detail: log.detail },
    })
  }

  // 项目创建
  for (const project of projects) {
    timeline.push({
      at: project.createdAt.toISOString(),
      type: 'project_created',
      detail: `创建项目「${project.name}」`,
    })
  }

  // 会话（近似登录时间线）
  for (const session of sessions) {
    timeline.push({
      at: session.createdAt.toISOString(),
      type: 'session_started',
      detail: '新会话（登录或新设备）',
    })
  }

  timeline.sort((a, b) => b.at.localeCompare(a.at))

  return {
    ...toAdminUserItem(user),
    activeSessions: sessions.map((s) => ({
      id: s.id,
      lastSeenAt: s.lastSeenAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
    })),
    timeline,
    timelineTotal: timeline.length,
  }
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

/** 重置用户登录密码（用户数据处理）：仅支持账号密码（USERNAME）登录方式；
 *  重置后吊销该用户全部会话（旧凭据全线失效）。 */
export async function resetUserPassword(
  adminId: string,
  userId: string,
  newPassword: string,
): Promise<{ ok: true }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { identities: true },
  })
  if (user === null) throw new NotFoundError('用户不存在')
  const usernameIdentity = user.identities.find((item) => item.provider === 'USERNAME')
  if (usernameIdentity === undefined) {
    throw new ValidationError('该用户没有账号密码登录方式（无 USERNAME 身份），无法重置')
  }

  await prisma.$transaction([
    prisma.authIdentity.update({
      where: { id: usernameIdentity.id },
      data: { credentialHash: await hashPassword(newPassword) },
    }),
    prisma.session.deleteMany({ where: { userId } }),
    logAdminAction({
      adminId,
      action: 'user.password.reset',
      targetType: 'user',
      targetId: userId,
    }),
  ])
  return { ok: true }
}

/** 删除用户及其全部数据（用户数据处理，不可恢复）：
 *  会话、登录身份、云端项目与图表随用户级联清理；审计日志保留（合规留痕）。
 *  护栏：不能删除自己；不能删除 ADMIN 账号。 */
export async function deleteUser(adminId: string, userId: string): Promise<{ ok: true }> {
  const user = await prisma.user.findUnique({ where: { id: userId } })
  if (user === null) throw new NotFoundError('用户不存在')
  if (user.id === adminId) throw new ValidationError('不能删除自己')
  if (user.role === 'ADMIN') {
    throw new ValidationError('不能删除管理员账号（先移交/降级后再处理）')
  }

  await prisma.$transaction([
    prisma.session.deleteMany({ where: { userId } }),
    prisma.trustedDevice.deleteMany({ where: { userId } }),
    prisma.diagram.deleteMany({ where: { project: { userId } } }),
    prisma.project.deleteMany({ where: { userId } }),
    prisma.authIdentity.deleteMany({ where: { userId } }),
    prisma.user.delete({ where: { id: userId } }),
    logAdminAction({
      adminId,
      action: 'user.delete',
      targetType: 'user',
      targetId: userId,
      detail: JSON.stringify({ displayName: user.displayName }),
    }),
  ])
  return { ok: true }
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
  const hasMore = records.length === safePageSize && total > safePageSize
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
    // Round-2 §9 数据可见性契约：已认证管理员可见完整业务标识（手机号/邮箱/微信
    // union id），不再 138****1234 式脱敏——管理/排障需要真实值；
    // 凭据类（密码哈希等）任何情况下不进 Admin（见 ADMIN_DATA_VISIBILITY_CONTRACT.md）。
    identities: user.identities.map((identity) => ({
      provider: identity.provider,
      identifier: identity.identifier,
    })),
    projectCount: user._count?.projects ?? 0,
  }
}

/** 项目属主展示（§9：完整标识 + 渠道前缀，管理员排障需要真实值） */
function ownerLabel(identities: Array<{ provider: string; identifier: string }>): string {
  const phone = identities.find((identity) => identity.provider === 'PHONE')
  if (phone !== undefined) return `手机 ${phone.identifier}`
  const wechat = identities.find((identity) => identity.provider === 'WECHAT')
  if (wechat !== undefined) return `微信 ${wechat.identifier}`
  const email = identities.find((identity) => identity.provider === 'EMAIL')
  if (email !== undefined) return `邮箱 ${email.identifier}`
  return '未知'
}
