import { z } from 'zod'

import { getEnv } from '../../config/env'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors'
import { logger } from '../../lib/logger'
import { signDslWebhook } from '../../lib/webhook'

import { logAdminAction } from '../admin/audit'
import { getMainPrisma } from './main.client'

/**
 * Main CMS 领域服务（Ecosystem v1 / Phase 4，ADR-022）。
 *
 * - 内容边界：只管理 main 站真正需要后台改变的内容（产品矩阵/工具/更新日志）；
 * - 双语不变式在服务端复刻 main 仓 config.spec.ts（URL 域白名单/枚举/
 *   featured 1-3/双语非空）——「禁止假 URL」是产品级硬约束；
 * - 工作表即草稿；Publish = 全量校验 → 快照 → HMAC 签名 Webhook → 记录
 *   （Publishing/Published/Failed）；仅 Publish 触发正式发布。
 */

export interface LocalizedText {
  zhCN: string
  enUS: string
}

export interface ServiceLinks {
  docs?: string
  repo?: string
  changelog?: string
}

const localizedTextSchema = z.object({
  zhCN: z.string().trim().min(1, '双语字段 zhCN 不能为空'),
  enUS: z.string().trim().min(1, '双语字段 enUS 不能为空'),
})

const SERVICE_CATEGORIES = ['product', 'tool', 'service', 'project'] as const
/** 公开可见性（Phase 8C）：status（交付状态）与 visibility（公开可见性）是两个独立维度 */
const VISIBILITIES = ['PUBLIC', 'HIDDEN', 'INTERNAL'] as const
const SERVICE_STATUS = ['online', 'beta', 'development', 'maintenance', 'offline'] as const
const UPDATE_TYPES = ['release', 'milestone', 'post', 'announcement'] as const

/**
 * 产品级硬约束（main 仓 config.spec.ts 同源）：URL 必须是配置允许的生态域后缀下的子域，禁止假地址。
 * Phase 6.8 staging 清理（D-2）：后缀由 MAIN_URL_ALLOWED_SUFFIXES 提供
 * （默认 digitalscopelab.com = 生产原语义；staging 显式追加 test.digitalscopelab.com）。
 * 非 wildcard 信任——仅信任配置内后缀，且要求 https + 至少一层子域 + 路径仅限根。
 */
export function isEcosystemProductUrl(
  url: string,
  suffixes: readonly string[] = getEnv().mainUrlAllowedSuffixes,
): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.pathname !== '/' && parsed.pathname !== '') return false
  const host = parsed.hostname.toLowerCase()
  // 保持原单标签语义：host 必须恰为 <单标签>.<配置后缀>（原正则 [a-z0-9-]+\.digitalscopelab\.com 同义）——
  // 多级子域需把上一级后缀写进配置（如 test.digitalscopelab.com），防止默认后缀误纳未声明的中间层
  return suffixes.some((suffix) => {
    if (!host.endsWith(`.${suffix}`)) return false
    const label = host.slice(0, host.length - suffix.length - 1)
    return /^[a-z0-9-]+$/.test(label)
  })
}

const URL_RULE_MESSAGE =
  'url 必须是 https://<sub>.<生态配置允许域> 形式的生态子域（MAIN_URL_ALLOWED_SUFFIXES）'

function parseLocalized(value: string, field: string): LocalizedText {
  let json: unknown
  try {
    json = JSON.parse(value)
  } catch {
    throw new ValidationError(`${field} 不是合法的 LocalizedText JSON`)
  }
  const parsed = localizedTextSchema.safeParse(json)
  if (!parsed.success) {
    throw new ValidationError(`${field}: ${parsed.error.issues[0]?.message ?? '双语字段非法'}`)
  }
  return parsed.data
}

/**
 * 读路径容错版（QA-B1）：单个行的畸形双语字段不再炸掉整个列表——
 * 降级为占位 LocalizedText 并记警告（数据修复由管理端 upsert 重写完成）。
 * 写路径（upsert 输入）仍走 zod 严格校验，不放松。
 */
const INVALID_LOCALIZED_FALLBACK: LocalizedText = {
  zhCN: '（数据格式异常，请重新编辑保存）',
  enUS: '(malformed data, re-edit to fix)',
}

function parseLocalizedSafe(value: string, field: string, rowId: string): LocalizedText {
  try {
    return parseLocalized(value, field)
  } catch (error) {
    logger.warn('main_cms_localized_fallback', {
      field,
      rowId,
      reason: error instanceof ValidationError ? error.message : 'unknown',
    })
    return INVALID_LOCALIZED_FALLBACK
  }
}

/** 读路径 JSON 列容错（QA-B1 同族）：畸形 tags/links/highlights 降级为 null + 警告 */
function parseJsonColumnSafe<T>(value: string, field: string, rowId: string): T | null {
  try {
    return JSON.parse(value) as T
  } catch {
    logger.warn('main_cms_json_fallback', { field, rowId })
    return null
  }
}

export const serviceInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9-]+$/, 'id 仅允许小写字母/数字/连字符'),
  name: z.string().trim().min(1).max(80),
  shortName: z.string().trim().max(40).nullish(),
  tagline: localizedTextSchema,
  description: localizedTextSchema,
  url: z
    .string()
    .trim()
    .refine((value) => isEcosystemProductUrl(value), URL_RULE_MESSAGE)
    .nullish(),
  category: z.enum(SERVICE_CATEGORIES),
  status: z.enum(SERVICE_STATUS),
  version: z.string().trim().max(40).nullish(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).nullish(),
  highlights: z.array(localizedTextSchema).max(8).nullish(),
  icon: z.string().trim().max(40).nullish(),
  links: z
    .object({
      docs: z
        .string()
        .trim()
        .refine((v) => isEcosystemProductUrl(v), URL_RULE_MESSAGE)
        .optional(),
      repo: z.string().trim().url().max(200).optional(),
      changelog: z
        .string()
        .trim()
        .refine((v) => isEcosystemProductUrl(v), URL_RULE_MESSAGE)
        .optional(),
    })
    .nullish(),
  since: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}$/, "since 必须是 'YYYY-MM'")
    .nullish(),
  visibility: z.enum(VISIBILITIES).default('PUBLIC'),
  featured: z.boolean(),
  order: z.number().int().min(0).max(999),
})

export const toolGroupInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9-]+$/),
  label: localizedTextSchema,
  description: localizedTextSchema,
  order: z.number().int().min(0).max(999),
})

export const toolInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z0-9-]+$/),
  groupId: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(80),
  status: z.enum(SERVICE_STATUS),
  tagline: localizedTextSchema,
  visibility: z.enum(VISIBILITIES).default('PUBLIC'),
  order: z.number().int().min(0).max(999),
})

export const updateInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date 必须是 YYYY-MM-DD'),
  type: z.enum(UPDATE_TYPES),
  title: localizedTextSchema,
  summary: localizedTextSchema,
  serviceId: z.string().trim().nullish(),
  version: z.string().trim().max(40).nullish(),
  url: z
    .string()
    .trim()
    .refine((v) => isEcosystemProductUrl(v), URL_RULE_MESSAGE)
    .nullish(),
})

export type ServiceInput = z.infer<typeof serviceInputSchema>
export type ToolGroupInput = z.infer<typeof toolGroupInputSchema>
export type ToolInput = z.infer<typeof toolInputSchema>
export type UpdateInput = z.infer<typeof updateInputSchema>

function localizedJson(value: LocalizedText): string {
  return JSON.stringify(value)
}

/* ---------------- 内容 CRUD（工作表 = 草稿） ---------------- */

export async function listServices() {
  const main = getMainPrisma()
  const rows = await main.mainService.findMany({ orderBy: { order: 'asc' } })
  return rows.map((row) => ({
    ...row,
    // name 是品牌名（不本地化，纯字符串）；tags/links 为 JSON 列
    tagline: parseLocalizedSafe(row.tagline, 'tagline', row.id),
    description: parseLocalizedSafe(row.description, 'description', row.id),
    tags: row.tags === null ? null : parseJsonColumnSafe<string[]>(row.tags, 'tags', row.id),
    links:
      row.links === null ? null : parseJsonColumnSafe<ServiceLinks>(row.links, 'links', row.id),
    highlights:
      row.highlights === null
        ? null
        : (parseJsonColumnSafe<LocalizedText[]>(row.highlights, 'highlights', row.id)?.map(
            (entry, index) =>
              parseLocalizedSafe(JSON.stringify(entry), `highlights[${index}]`, row.id),
          ) ?? null),
  }))
}

export async function upsertService(adminId: string, input: ServiceInput) {
  const main = getMainPrisma()
  await main.mainService
    .upsert({
      where: { id: input.id },
      create: {
        id: input.id,
        name: input.name,
        shortName: input.shortName ?? null,
        tagline: localizedJson(input.tagline),
        description: localizedJson(input.description),
        url: input.url ?? null,
        category: input.category,
        status: input.status,
        version: input.version ?? null,
        tags: input.tags ? JSON.stringify(input.tags) : null,
        highlights: input.highlights ? JSON.stringify(input.highlights) : null,
        icon: input.icon ?? null,
        links: input.links ? JSON.stringify(input.links) : null,
        since: input.since ?? null,
        visibility: input.visibility,
        featured: input.featured,
        order: input.order,
      },
      update: {
        name: input.name,
        shortName: input.shortName ?? null,
        tagline: localizedJson(input.tagline),
        description: localizedJson(input.description),
        url: input.url ?? null,
        category: input.category,
        status: input.status,
        version: input.version ?? null,
        tags: input.tags ? JSON.stringify(input.tags) : null,
        highlights: input.highlights ? JSON.stringify(input.highlights) : null,
        icon: input.icon ?? null,
        links: input.links ? JSON.stringify(input.links) : null,
        since: input.since ?? null,
        visibility: input.visibility,
        featured: input.featured,
        order: input.order,
      },
    })
    .catch((error: unknown) => {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new ConflictError(`服务 id 已存在：${input.id}`)
      }
      throw error
    })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.service.upsert',
    targetType: 'main.service',
    targetId: input.id,
  })
}

export async function deleteService(adminId: string, id: string) {
  const main = getMainPrisma()
  const existing = await main.mainService.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('服务条目不存在')
  const updates = await main.mainUpdate.count({ where: { serviceId: id } })
  if (updates > 0) {
    throw new ConflictError(`该服务仍被 ${updates} 条更新日志引用（先解除引用再删除）`)
  }
  await main.mainService.delete({ where: { id } })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.service.delete',
    targetType: 'main.service',
    targetId: id,
  })
}

export async function listTools() {
  const main = getMainPrisma()
  const [groups, tools] = await Promise.all([
    main.mainToolGroup.findMany({ orderBy: { order: 'asc' } }),
    main.mainTool.findMany({ orderBy: { order: 'asc' } }),
  ])
  return {
    groups: groups.map((row) => ({
      ...row,
      label: parseLocalizedSafe(row.label, 'label', row.id),
      description: parseLocalizedSafe(row.description, 'description', row.id),
    })),
    tools: tools.map((row) => ({
      ...row,
      // name 是品牌名（纯字符串）
      tagline: parseLocalizedSafe(row.tagline, 'tagline', row.id),
    })),
  }
}

export async function upsertToolGroup(adminId: string, input: ToolGroupInput) {
  const main = getMainPrisma()
  await main.mainToolGroup.upsert({
    where: { id: input.id },
    create: {
      id: input.id,
      label: localizedJson(input.label),
      description: localizedJson(input.description),
      order: input.order,
    },
    update: {
      label: localizedJson(input.label),
      description: localizedJson(input.description),
      order: input.order,
    },
  })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.tool-group.upsert',
    targetType: 'main.tool-group',
    targetId: input.id,
  })
}

export async function upsertTool(adminId: string, input: ToolInput) {
  const main = getMainPrisma()
  const group = await main.mainToolGroup.findUnique({ where: { id: input.groupId } })
  if (group === null) throw new ValidationError(`工具分组不存在：${input.groupId}`)
  await main.mainTool.upsert({
    where: { id: input.id },
    create: {
      id: input.id,
      groupId: input.groupId,
      name: input.name,
      status: input.status,
      tagline: localizedJson(input.tagline),
      visibility: input.visibility,
      order: input.order,
    },
    update: {
      groupId: input.groupId,
      name: input.name,
      status: input.status,
      tagline: localizedJson(input.tagline),
      visibility: input.visibility,
      order: input.order,
    },
  })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.tool.upsert',
    targetType: 'main.tool',
    targetId: input.id,
  })
}

export async function listUpdates() {
  const main = getMainPrisma()
  const rows = await main.mainUpdate.findMany({ orderBy: { date: 'desc' } })
  return rows.map((row) => ({
    ...row,
    title: parseLocalizedSafe(row.title, 'title', row.id),
    summary: parseLocalizedSafe(row.summary, 'summary', row.id),
  }))
}

export async function upsertUpdate(adminId: string, input: UpdateInput) {
  const main = getMainPrisma()
  if (input.serviceId != null) {
    const service = await main.mainService.findUnique({ where: { id: input.serviceId } })
    if (service === null) throw new ValidationError(`serviceId 不存在：${input.serviceId}`)
  }
  const data = {
    date: input.date,
    type: input.type,
    title: localizedJson(input.title),
    summary: localizedJson(input.summary),
    serviceId: input.serviceId ?? null,
    version: input.version ?? null,
    url: input.url ?? null,
  }
  await main.mainUpdate.upsert({
    where: { id: input.id },
    create: { id: input.id, ...data },
    update: data,
  })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.update.upsert',
    targetType: 'main.update',
    targetId: input.id,
  })
}

export async function deleteUpdate(adminId: string, id: string) {
  const main = getMainPrisma()
  const existing = await main.mainUpdate.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('更新条目不存在')
  await main.mainUpdate.delete({ where: { id } })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.update.delete',
    targetType: 'main.update',
    targetId: id,
  })
}

/* ---------------- 发布：校验 → 快照 → Webhook → 记录 ---------------- */

export interface MainContentBundle {
  services: Array<{
    id: string
    name: string
    shortName: string | null
    tagline: LocalizedText
    description: LocalizedText
    url: string | null
    category: string
    status: string
    version: string | null
    tags: string[] | null
    highlights: LocalizedText[] | null
    icon: string | null
    links: ServiceLinks | null
    since: string | null
    visibility: string
    featured: boolean
    order: number
  }>
  toolGroups: Array<{ id: string; label: LocalizedText; description: LocalizedText; order: number }>
  tools: Array<{
    id: string
    groupId: string
    name: string
    status: string
    tagline: LocalizedText
    visibility: string
    order: number
  }>
  updates: Array<{
    id: string
    date: string
    type: string
    title: LocalizedText
    summary: LocalizedText
    serviceId: string | null
    version: string | null
    url: string | null
  }>
  publishedAt: string
}

/** 全量不变式校验（复刻 main config.spec.ts） */
async function validateForPublish(): Promise<MainContentBundle> {
  const [services, tools, updates] = await Promise.all([listServices(), listTools(), listUpdates()])
  const groups = tools.groups

  const issues: string[] = []
  if (services.length === 0) issues.push('服务矩阵为空（至少需要 1 条）')
  for (const service of services) {
    if (service.status === 'development' && service.visibility === 'PUBLIC') {
      issues.push(
        `服务 ${service.id} 处于 development 但 visibility=PUBLIC（未上线产品必须 HIDDEN）`,
      )
    }
    if (!VISIBILITIES.includes(service.visibility as (typeof VISIBILITIES)[number])) {
      issues.push(`服务 ${service.id} visibility 非法：${service.visibility}`)
    }
  }
  for (const tool of tools.tools) {
    if (tool.status === 'development' && tool.visibility === 'PUBLIC') {
      issues.push(`工具 ${tool.id} 处于 development 但 visibility=PUBLIC（未上线工具必须 HIDDEN）`)
    }
  }
  const featured = services.filter((service) => service.featured && service.visibility === 'PUBLIC')
  if (featured.length < 1 || featured.length > 3) {
    issues.push(`公开可见的 featured 服务数量必须为 1–3，当前 ${featured.length}`)
  }
  for (const service of services) {
    if (!SERVICE_CATEGORIES.includes(service.category as (typeof SERVICE_CATEGORIES)[number])) {
      issues.push(`服务 ${service.id} category 非法：${service.category}`)
    }
    if (!SERVICE_STATUS.includes(service.status as (typeof SERVICE_STATUS)[number])) {
      issues.push(`服务 ${service.id} status 非法：${service.status}`)
    }
    if (service.url !== null && !isEcosystemProductUrl(service.url)) {
      issues.push(`服务 ${service.id} url 非生态子域：${service.url}`)
    }
  }
  const serviceIds = new Set(services.map((service) => service.id))
  for (const update of updates) {
    if (update.serviceId !== null && !serviceIds.has(update.serviceId)) {
      issues.push(`更新 ${update.id} 引用了不存在的 serviceId：${update.serviceId}`)
    }
  }
  // 公开快照可见性过滤：HIDDEN/INTERNAL 服务的动态不入 bundle（serviceId=null
  // 的生态级动态不受影响）。校验仍基于全量数据（悬空引用须报错），
  // 过滤只发生在快照组装——管理端始终可见全量。
  const publicServiceIds = new Set(
    services.filter((service) => service.visibility === 'PUBLIC').map((service) => service.id),
  )
  const publishableUpdates = updates.filter(
    (update) => update.serviceId === null || publicServiceIds.has(update.serviceId),
  )
  const groupIds = new Set(groups.map((group) => group.id))
  for (const tool of tools.tools) {
    if (!groupIds.has(tool.groupId)) {
      issues.push(`工具 ${tool.id} 引用了不存在的分组：${tool.groupId}`)
    }
  }
  if (issues.length > 0) {
    throw new ValidationError(`发布校验失败（${issues.length} 项）：\n  - ${issues.join('\n  - ')}`)
  }

  return {
    services: services.map((service) => ({
      id: service.id,
      name: service.name,
      shortName: service.shortName,
      tagline: service.tagline,
      description: service.description,
      url: service.url,
      category: service.category,
      status: service.status,
      version: service.version,
      tags: service.tags,
      highlights: service.highlights,
      icon: service.icon,
      links: service.links,
      since: service.since,
      visibility: service.visibility,
      featured: service.featured,
      order: service.order,
    })),
    toolGroups: groups.map((group) => ({
      id: group.id,
      label: group.label,
      description: group.description,
      order: group.order,
    })),
    tools: tools.tools.map((tool) => ({
      id: tool.id,
      groupId: tool.groupId,
      name: tool.name,
      status: tool.status,
      tagline: tool.tagline,
      visibility: tool.visibility,
      order: tool.order,
    })),
    updates: publishableUpdates.map((update) => ({
      id: update.id,
      date: update.date,
      type: update.type,
      title: update.title,
      summary: update.summary,
      serviceId: update.serviceId,
      version: update.version,
      url: update.url,
    })),
    publishedAt: new Date().toISOString(),
  }
}

export async function publishMain(adminId: string) {
  const main = getMainPrisma()
  const env = getEnv()

  // 1. 全量校验（失败即拒绝发布，工作草稿不受影响）
  const bundle = await validateForPublish()

  const record = await main.mainPublishRecord.create({
    data: { status: 'PUBLISHING', trigger: 'admin.publish' },
  })

  // 2. 快照（构建期唯一读取源）
  await main.mainPublishedSnapshot.upsert({
    where: { id: 'published' },
    create: { id: 'published', data: JSON.stringify(bundle) },
    update: { data: JSON.stringify(bundle) },
  })

  // 3. Webhook（HMAC-SHA256 签名；未配置视为本地发布成功）
  let webhookStatus = 'skipped'
  if (env.mainPublishWebhookUrl !== null) {
    try {
      const payload = JSON.stringify({
        publishedAt: bundle.publishedAt,
        recordId: record.id,
        services: bundle.services.length,
        updates: bundle.updates.length,
      })
      // Phase 6.1：签名覆盖 `${timestamp}:${body}` + X-DSL-Timestamp（接收端 ±5min 防重放）；
      // 签名密钥轮换期优先 NEXT（接收端双读 CURRENT+NEXT，见 KEY_ROTATION_RUNBOOK.md）。
      const secret = env.mainPublishWebhookSecretNext ?? env.mainPublishWebhookSecret ?? ''
      const webhookHeaders = signDslWebhook(secret, String(Math.floor(Date.now() / 1000)), payload)
      const response = await fetch(env.mainPublishWebhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...webhookHeaders,
        },
        body: payload,
        signal: AbortSignal.timeout(10_000),
      })
      webhookStatus = `webhook ${response.status}`
      if (!response.ok) {
        await main.mainPublishRecord.update({
          where: { id: record.id },
          data: {
            status: 'FAILED',
            detail: `${webhookStatus} ${await response.text().catch(() => '')}`.slice(0, 500),
            completedAt: new Date(),
          },
        })
        throw new ConflictError(`发布 Webhook 失败（${webhookStatus}）；快照已更新但重建未触发`)
      }
    } catch (error) {
      if (error instanceof ConflictError) throw error
      await main.mainPublishRecord.update({
        where: { id: record.id },
        data: {
          status: 'FAILED',
          detail: `webhook error: ${error instanceof Error ? error.message : String(error)}`.slice(
            0,
            500,
          ),
          completedAt: new Date(),
        },
      })
      throw new ConflictError('发布 Webhook 异常；快照已更新但重建未触发（见发布记录）')
    }
  }

  await main.mainPublishRecord.update({
    where: { id: record.id },
    data: { status: 'PUBLISHED', detail: webhookStatus, completedAt: new Date() },
  })
  await logAdminAction({
    adminId,
    product: 'main',
    action: 'main.publish',
    targetType: 'main.snapshot',
    targetId: 'published',
    detail: { recordId: record.id, webhook: webhookStatus },
  })
  logger.info('main_cms_published', { recordId: record.id, webhook: webhookStatus })

  return { recordId: record.id, status: 'PUBLISHED', webhook: webhookStatus, bundle }
}

export async function getPublishedBundle(): Promise<MainContentBundle | null> {
  const main = getMainPrisma()
  const snapshot = await main.mainPublishedSnapshot.findUnique({ where: { id: 'published' } })
  if (snapshot === null) return null
  return JSON.parse(snapshot.data) as MainContentBundle
}

export async function listPublishRecords(limit = 20) {
  const main = getMainPrisma()
  const rows = await main.mainPublishRecord.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
  })
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    trigger: row.trigger,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  }))
}

export async function getMainCmsOverview() {
  const [services, tools, updates, records, snapshot] = await Promise.all([
    listServices(),
    listTools(),
    listUpdates(),
    listPublishRecords(1),
    getPublishedBundle(),
  ])
  return {
    counts: {
      services: services.length,
      toolGroups: tools.groups.length,
      tools: tools.tools.length,
      updates: updates.length,
    },
    lastPublish: records[0] ?? null,
    hasPublishedSnapshot: snapshot !== null,
    publishedAt: snapshot?.publishedAt ?? null,
  }
}
