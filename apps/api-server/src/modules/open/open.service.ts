import { z } from 'zod'
import type { Prisma } from '@prisma-open/client'

import { getEnv } from '../../config/env'
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors'
import { logger } from '../../lib/logger'
import { signDslWebhook } from '../../lib/webhook'

import { logAdminAction } from '../admin/audit'
import { getOpenPrisma } from './open.client'
import { buildStorageKey, removeArtifactFile, removeOpenTree } from './artifact-storage'

/**
 * Open 开源台领域服务（ADR-030，2026-10-03）。
 *
 * - 内容级 locale 独立（Blog 条款同族）：zhCN 必填、enUS 允许空串=未提供，
 *   公开站 en 树不机器假翻译；
 * - 公开态 = Project.status=PUBLISHED + Release.status=PUBLISHED 实时装配
 *   （无快照表，逐项目/逐版本发布语义）；
 * - 发布不变式在服务端强制：项目上架必须有 ≥1 已上架版本且该版本 ≥1 文件
 *   ——公开站上永远"有点可下"（铁律 12）；
 * - 影响公开态的管理变更完成后自动触发重建 Webhook（fire-and-forget，
 *   triggerOpenRebuild 永不抛错）；另有手动 POST /admin/open/rebuild。
 */

export interface LocalizedText {
  zhCN: string
  enUS: string
}

const localizedTextSchema = z.object({
  zhCN: z.string().trim().min(1, 'zhCN 不能为空（英文可缺省，中文必填）'),
  enUS: z.string().trim().max(20_000).default(''),
})

export const OPEN_PLATFORMS = [
  'windows',
  'macos',
  'linux',
  'web',
  'cli',
  'script',
  'source',
] as const

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/
/** 相对路径：字母数字段 + / 分隔；禁 .. 与首尾 / */
const SOURCE_PATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*){0,9}$/

export const projectCreateSchema = z.object({
  slug: z.string().trim().regex(SLUG_PATTERN, 'slug 仅允许小写字母/数字/连字符（字母或数字开头）'),
  name: z.string().trim().min(1).max(80),
  tagline: localizedTextSchema,
  description: localizedTextSchema,
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  platforms: z.array(z.enum(OPEN_PLATFORMS)).max(7).default([]),
  license: z.string().trim().min(1).max(40).default('MIT'),
  repoUrl: z
    .string()
    .trim()
    .url()
    .max(300)
    .refine((value) => value.startsWith('https://'), 'repoUrl 必须为 https:// 外部仓库地址')
    .nullish(),
  featured: z.boolean().default(false),
  order: z.number().int().min(0).max(999).default(0),
})

export const projectPatchSchema = projectCreateSchema.partial()

export const releaseCreateSchema = z.object({
  version: z
    .string()
    .trim()
    .regex(VERSION_PATTERN, 'version 须为语义版本，如 1.0.0 / 0.3.0-beta.1'),
  channel: z.enum(['STABLE', 'BETA']).default('STABLE'),
  changelog: localizedTextSchema.nullish(),
})

export const releasePatchSchema = z.object({
  channel: z.enum(['STABLE', 'BETA']).optional(),
  changelog: localizedTextSchema.nullish(),
})

export const sourceFileInputSchema = z.object({
  path: z
    .string()
    .trim()
    .max(200)
    .regex(SOURCE_PATH_PATTERN, 'path 须为相对路径（段内仅字母/数字/._-，禁 ..）')
    .refine((value) => !value.includes('..'), 'path 不允许包含 ..'),
  language: z
    .string()
    .trim()
    .max(30)
    .regex(/^[a-z0-9+#.-]+$/i, 'language 仅允许字母/数字/+/#/.//-'),
  content: z.string().max(512 * 1024, '单个源码文件不超过 512KB'),
  order: z.number().int().min(0).max(9999).default(0),
})

export type ProjectCreateInput = z.infer<typeof projectCreateSchema>
export type ProjectPatchInput = z.infer<typeof projectPatchSchema>
export type ReleaseCreateInput = z.infer<typeof releaseCreateSchema>
export type ReleasePatchInput = z.infer<typeof releasePatchSchema>
export type SourceFileInput = z.infer<typeof sourceFileInputSchema>

/* ---------------- LocalizedText JSON 列读写（对齐 main-cms 容错模式） ---------------- */

const INVALID_LOCALIZED_FALLBACK: LocalizedText = {
  zhCN: '（数据格式异常，请重新编辑保存）',
  enUS: '(malformed data, re-edit to fix)',
}

function parseLocalized(value: string, field: string): LocalizedText {
  let json: unknown
  try {
    json = JSON.parse(value)
  } catch {
    throw new ValidationError(`${field} 不是合法的 LocalizedText JSON`)
  }
  if (
    typeof json !== 'object' ||
    json === null ||
    typeof (json as Record<string, unknown>).zhCN !== 'string'
  ) {
    throw new ValidationError(`${field} 缺少 zhCN 字段`)
  }
  const record = json as Record<string, unknown>
  return { zhCN: String(record.zhCN), enUS: typeof record.enUS === 'string' ? record.enUS : '' }
}

function parseLocalizedSafe(value: string, field: string, rowId: string): LocalizedText {
  try {
    return parseLocalized(value, field)
  } catch (error) {
    logger.warn('open_localized_fallback', {
      field,
      rowId,
      reason: error instanceof ValidationError ? error.message : 'unknown',
    })
    return INVALID_LOCALIZED_FALLBACK
  }
}

function parseJsonArraySafe(value: string | null, field: string, rowId: string): string[] {
  if (value === null) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    logger.warn('open_json_fallback', { field, rowId })
    return []
  }
}

const localizedJson = (value: LocalizedText): string => JSON.stringify(value)

/* ---------------- 重建 Webhook（发送端） ---------------- */

/**
 * 触发前台重建（HMAC 签名，与 Main/Blog 同约定）。
 * 绝不抛错：Webhook 失败只记日志——数据已落库，重建可经手动 /admin/open/rebuild 重试。
 */
export async function triggerOpenRebuild(reason: string): Promise<void> {
  const env = getEnv()
  if (env.openPublishWebhookUrl === null) return
  const secret = env.openPublishWebhookSecretNext ?? env.openPublishWebhookSecret
  if (secret === null) return

  const payload = JSON.stringify({ reason, triggeredAt: new Date().toISOString() })
  const headers = signDslWebhook(secret, String(Math.floor(Date.now() / 1000)), payload)
  try {
    const response = await fetch(env.openPublishWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: payload,
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      logger.warn('open_rebuild_webhook_failed', { reason, status: response.status })
      return
    }
    logger.info('open_rebuild_webhook_sent', { reason })
  } catch (error) {
    logger.warn('open_rebuild_webhook_error', {
      reason,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/* ---------------- 项目 ---------------- */

interface ReleaseWithArtifacts {
  id: string
  version: string
  channel: string
  changelog: string | null
  status: string
  publishedAt: Date | null
  createdAt: Date
  updatedAt: Date
  artifacts: Array<{
    id: string
    filename: string
    storageKey: string
    size: number
    sha256: string
    platform: string | null
    downloadCount: number
    createdAt: Date
  }>
}

interface ProjectRow {
  id: string
  slug: string
  name: string
  tagline: string
  description: string
  tags: string | null
  platforms: string | null
  license: string
  repoUrl: string | null
  status: string
  featured: boolean
  order: number
  createdAt: Date
  updatedAt: Date
  releases?: ReleaseWithArtifacts[]
}

function toReleaseItem(release: ReleaseWithArtifacts) {
  return {
    id: release.id,
    version: release.version,
    channel: release.channel,
    changelog:
      release.changelog === null
        ? null
        : parseLocalizedSafe(release.changelog, 'changelog', release.id),
    status: release.status,
    publishedAt: release.publishedAt?.toISOString() ?? null,
    createdAt: release.createdAt.toISOString(),
    artifacts: release.artifacts.map((artifact) => ({
      id: artifact.id,
      filename: artifact.filename,
      size: artifact.size,
      sha256: artifact.sha256,
      platform: artifact.platform,
      downloadCount: artifact.downloadCount,
      createdAt: artifact.createdAt.toISOString(),
    })),
  }
}

function toProjectDetail(row: ProjectRow) {
  const releases = row.releases ?? []
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: parseLocalizedSafe(row.tagline, 'tagline', row.id),
    description: parseLocalizedSafe(row.description, 'description', row.id),
    tags: parseJsonArraySafe(row.tags, 'tags', row.id),
    platforms: parseJsonArraySafe(row.platforms, 'platforms', row.id),
    license: row.license,
    repoUrl: row.repoUrl,
    status: row.status,
    featured: row.featured,
    order: row.order,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    releases: releases.map(toReleaseItem),
    releaseCount: releases.length,
    artifactCount: releases.reduce((sum, release) => sum + release.artifacts.length, 0),
    totalDownloads: releases.reduce(
      (sum, release) =>
        sum + release.artifacts.reduce((inner, artifact) => inner + artifact.downloadCount, 0),
      0,
    ),
    latestVersion: releases[0]?.version ?? null,
  }
}

const RELEASE_INCLUDE: Prisma.OpenProjectInclude = {
  releases: {
    orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
    include: { artifacts: { orderBy: { createdAt: 'asc' } } },
  },
}

export async function listProjects() {
  const open = getOpenPrisma()
  const rows = (await open.openProject.findMany({
    orderBy: [{ order: 'asc' }, { updatedAt: 'desc' }],
    include: RELEASE_INCLUDE,
  })) as unknown as ProjectRow[]
  return rows.map(toProjectDetail)
}

export async function getProject(id: string) {
  const open = getOpenPrisma()
  const row = (await open.openProject.findUnique({
    where: { id },
    include: {
      ...RELEASE_INCLUDE,
      sourceFiles: { orderBy: [{ order: 'asc' }, { path: 'asc' }] },
    },
  })) as unknown as
    | (ProjectRow & {
        sourceFiles: Array<{
          id: string
          path: string
          language: string
          content: string
          order: number
        }>
      })
    | null
  if (row === null) throw new NotFoundError('项目不存在')
  return {
    ...toProjectDetail(row),
    sourceFiles: row.sourceFiles.map((file) => ({
      id: file.id,
      path: file.path,
      language: file.language,
      content: file.content,
      order: file.order,
    })),
  }
}

function projectWriteData(input: ProjectCreateInput) {
  return {
    slug: input.slug,
    name: input.name,
    tagline: localizedJson(input.tagline),
    description: localizedJson(input.description),
    tags: JSON.stringify(input.tags),
    platforms: JSON.stringify(input.platforms),
    license: input.license,
    repoUrl: input.repoUrl ?? null,
    featured: input.featured,
    order: input.order,
  }
}

export async function createProject(adminId: string, input: ProjectCreateInput) {
  const open = getOpenPrisma()
  const row = await open.openProject
    .create({ data: projectWriteData(input) })
    .catch((error: unknown) => {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new ConflictError(`slug 已存在：${input.slug}`)
      }
      throw error
    })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.project.create',
    targetType: 'open.project',
    targetId: row.slug,
  })
  return getProject(row.id)
}

export async function updateProject(adminId: string, id: string, input: ProjectPatchInput) {
  const open = getOpenPrisma()
  const existing = await open.openProject.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('项目不存在')

  const data: Record<string, unknown> = {}
  if (input.slug !== undefined) data.slug = input.slug
  if (input.name !== undefined) data.name = input.name
  if (input.tagline !== undefined) data.tagline = localizedJson(input.tagline)
  if (input.description !== undefined) data.description = localizedJson(input.description)
  if (input.tags !== undefined) data.tags = JSON.stringify(input.tags)
  if (input.platforms !== undefined) data.platforms = JSON.stringify(input.platforms)
  if (input.license !== undefined) data.license = input.license
  if (input.repoUrl !== undefined) data.repoUrl = input.repoUrl ?? null
  if (input.featured !== undefined) data.featured = input.featured
  if (input.order !== undefined) data.order = input.order

  // 不变式：已有版本后禁止改 slug——发行包 storageKey/磁盘目录按旧 slug 落位
  //（open/<slug>/<version>/...），改名会让既有下载全部失联（ADR-030 复查修复）
  if (input.slug !== undefined && input.slug !== existing.slug) {
    const releaseCount = await open.openRelease.count({ where: { projectId: id } })
    if (releaseCount > 0) {
      throw new ConflictError(
        '项目已有发行版本，禁止修改 slug（下载路径稳定性）；如需更换请新建项目',
      )
    }
  }

  await open.openProject.update({ where: { id }, data }).catch((error: unknown) => {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      throw new ConflictError(`slug 已存在：${String(data.slug)}`)
    }
    throw error
  })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.project.update',
    targetType: 'open.project',
    targetId: existing.slug,
  })
  const detail = await getProject(id)
  // slug 或介绍内容变化影响公开 URL/页面 → 已上架项目触发重建
  if (existing.status === 'PUBLISHED') {
    void triggerOpenRebuild('project.update')
  }
  return detail
}

export async function deleteProject(adminId: string, id: string) {
  const open = getOpenPrisma()
  const existing = (await open.openProject.findUnique({
    where: { id },
    include: RELEASE_INCLUDE,
  })) as unknown as ProjectRow | null
  if (existing === null) throw new NotFoundError('项目不存在')

  await open.openProject.delete({ where: { id } })
  await removeOpenTree(existing.slug)
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.project.delete',
    targetType: 'open.project',
    targetId: existing.slug,
  })
  if (existing.status === 'PUBLISHED') {
    void triggerOpenRebuild('project.delete')
  }
}

/* ---------------- 项目上下架（发布不变式） ---------------- */

export async function publishProject(adminId: string, id: string) {
  const open = getOpenPrisma()
  const row = (await open.openProject.findUnique({
    where: { id },
    include: RELEASE_INCLUDE,
  })) as unknown as ProjectRow | null
  if (row === null) throw new NotFoundError('项目不存在')

  const publishedReleases = row.releases?.filter((release) => release.status === 'PUBLISHED') ?? []
  const withArtifacts = publishedReleases.filter((release) => release.artifacts.length > 0)
  const issues: string[] = []
  if (parseLocalizedSafe(row.tagline, 'tagline', row.id).zhCN.trim() === '') {
    issues.push('缺少中文标语（tagline.zhCN）')
  }
  if (parseLocalizedSafe(row.description, 'description', row.id).zhCN.trim() === '') {
    issues.push('缺少中文介绍（description.zhCN）')
  }
  if (!SLUG_PATTERN.test(row.slug)) issues.push(`slug 非法：${row.slug}`)
  if (withArtifacts.length === 0) {
    issues.push('至少需要 1 个已上架版本且该版本至少有 1 个发行包（公开站必须"有点可下"）')
  }
  if (issues.length > 0) {
    throw new ValidationError(
      `项目上架校验失败（${issues.length} 项）：\n  - ${issues.join('\n  - ')}`,
    )
  }

  await open.openProject.update({ where: { id }, data: { status: 'PUBLISHED' } })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.project.publish',
    targetType: 'open.project',
    targetId: row.slug,
  })
  void triggerOpenRebuild('project.publish')
  return getProject(id)
}

export async function unpublishProject(adminId: string, id: string) {
  const open = getOpenPrisma()
  const existing = await open.openProject.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('项目不存在')
  await open.openProject.update({ where: { id }, data: { status: 'DRAFT' } })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.project.unpublish',
    targetType: 'open.project',
    targetId: existing.slug,
  })
  if (existing.status === 'PUBLISHED') {
    void triggerOpenRebuild('project.unpublish')
  }
  return getProject(id)
}

/* ---------------- 版本（Release） ---------------- */

export async function createRelease(adminId: string, projectId: string, input: ReleaseCreateInput) {
  const open = getOpenPrisma()
  const project = await open.openProject.findUnique({ where: { id: projectId } })
  if (project === null) throw new NotFoundError('项目不存在')

  const release = await open.openRelease
    .create({
      data: {
        projectId,
        version: input.version,
        channel: input.channel,
        changelog: input.changelog ? localizedJson(input.changelog) : null,
      },
    })
    .catch((error: unknown) => {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new ConflictError(`版本号已存在：${project.slug}@${input.version}`)
      }
      throw error
    })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.release.create',
    targetType: 'open.release',
    targetId: `${project.slug}@${release.version}`,
  })
  return getProject(projectId)
}

export async function updateRelease(adminId: string, releaseId: string, input: ReleasePatchInput) {
  const open = getOpenPrisma()
  const existing = await open.openRelease.findUnique({ where: { id: releaseId } })
  if (existing === null) throw new NotFoundError('版本不存在')

  const data: Record<string, unknown> = {}
  if (input.channel !== undefined) data.channel = input.channel
  if (input.changelog !== undefined) {
    data.changelog = input.changelog ? localizedJson(input.changelog) : null
  }
  await open.openRelease.update({ where: { id: releaseId }, data })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.release.update',
    targetType: 'open.release',
    targetId: existing.version,
  })
  // changelog/channel 都影响公开页面（更新说明与稳定/测试徽章）→ 已上架版本触发重建
  if (
    existing.status === 'PUBLISHED' &&
    (input.changelog !== undefined || input.channel !== undefined)
  ) {
    void triggerOpenRebuild('release.update')
  }
  return getProject(existing.projectId)
}

export async function deleteRelease(adminId: string, releaseId: string) {
  const open = getOpenPrisma()
  const existing = await open.openRelease.findUnique({
    where: { id: releaseId },
    include: { project: { select: { id: true, slug: true } } },
  })
  if (existing === null) throw new NotFoundError('版本不存在')

  await assertProjectStaysDownloadable(open, existing.projectId, { releaseId })

  await open.openRelease.delete({ where: { id: releaseId } })
  await removeOpenTree(`${existing.project.slug}/${existing.version}`)
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.release.delete',
    targetType: 'open.release',
    targetId: `${existing.project.slug}@${existing.version}`,
  })
  if (existing.status === 'PUBLISHED') {
    void triggerOpenRebuild('release.delete')
  }
  return getProject(existing.project.id)
}

export async function publishRelease(adminId: string, releaseId: string) {
  const open = getOpenPrisma()
  const existing = await open.openRelease.findUnique({
    where: { id: releaseId },
    include: { artifacts: { select: { id: true } } },
  })
  if (existing === null) throw new NotFoundError('版本不存在')
  if (existing.artifacts.length === 0) {
    throw new ValidationError('版本上架前至少需要上传 1 个发行包')
  }

  await open.openRelease.update({
    where: { id: releaseId },
    data: { status: 'PUBLISHED', publishedAt: existing.publishedAt ?? new Date() },
  })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.release.publish',
    targetType: 'open.release',
    targetId: existing.version,
  })
  void triggerOpenRebuild('release.publish')
  return getProject(existing.projectId)
}

export async function unpublishRelease(adminId: string, releaseId: string) {
  const open = getOpenPrisma()
  const existing = await open.openRelease.findUnique({ where: { id: releaseId } })
  if (existing === null) throw new NotFoundError('版本不存在')

  await assertProjectStaysDownloadable(open, existing.projectId, { releaseId })

  await open.openRelease.update({ where: { id: releaseId }, data: { status: 'DRAFT' } })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.release.unpublish',
    targetType: 'open.release',
    targetId: existing.version,
  })
  if (existing.status === 'PUBLISHED') {
    void triggerOpenRebuild('release.unpublish')
  }
  return getProject(existing.projectId)
}

/* ---------------- 发行包（Artifact） ---------------- */

/**
 * 「有点可下」不变式守卫（ADR-030 复查修复）：
 * 项目处于 PUBLISHED 时，任何会使公开可下载版本数归零的操作（下架/删除
 * 最后一个可下版本、删除其最后一个发行包）一律 409——公开站上永远
 * "有点可下"。下架项目本身不受限（那是显式的整店关闭）。
 */
async function assertProjectStaysDownloadable(
  open: ReturnType<typeof getOpenPrisma>,
  projectId: string,
  removing: { releaseId?: string; artifactId?: string },
): Promise<void> {
  const project = await open.openProject.findUnique({
    where: { id: projectId },
    select: { status: true },
  })
  if (project?.status !== 'PUBLISHED') return

  const releases = await open.openRelease.findMany({
    where: { projectId, status: 'PUBLISHED' },
    include: { artifacts: { select: { id: true } } },
  })
  const remains = releases.some(
    (release) =>
      release.id !== removing.releaseId &&
      release.artifacts.some((artifact) => artifact.id !== removing.artifactId),
  )
  if (!remains) {
    throw new ConflictError(
      '该操作会让已上架项目失去全部可下载版本——请先下架项目，或保留至少一个可下载版本',
    )
  }
}

export async function attachArtifact(
  adminId: string,
  releaseId: string,
  stored: { storageKey: string; size: number; sha256: string },
  filename: string,
  platform: string | null,
) {
  const open = getOpenPrisma()
  const release = await open.openRelease.findUnique({
    where: { id: releaseId },
    include: { project: { select: { slug: true } } },
  })
  if (release === null) throw new NotFoundError('版本不存在')

  await open.openArtifact
    .create({
      data: {
        releaseId,
        filename,
        storageKey: stored.storageKey,
        size: stored.size,
        sha256: stored.sha256,
        platform,
      },
    })
    .catch((error: unknown) => {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new ConflictError(`该版本已存在同名文件：${filename}`)
      }
      throw error
    })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.artifact.upload',
    targetType: 'open.release',
    targetId: `${release.project.slug}@${release.version}`,
    detail: { filename, size: stored.size, sha256: stored.sha256 },
  })
  if (release.status === 'PUBLISHED') {
    void triggerOpenRebuild('artifact.upload')
  }
  return getProject(release.projectId)
}

export async function detachArtifact(adminId: string, artifactId: string) {
  const open = getOpenPrisma()
  const artifact = await open.openArtifact.findUnique({
    where: { id: artifactId },
    include: { release: { select: { id: true, status: true, projectId: true } } },
  })
  if (artifact === null) throw new NotFoundError('发行包不存在')

  await assertProjectStaysDownloadable(open, artifact.release.projectId, { artifactId })

  await open.openArtifact.delete({ where: { id: artifactId } })
  await removeArtifactFile(artifact.storageKey)
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.artifact.delete',
    targetType: 'open.artifact',
    targetId: artifact.filename,
  })
  if (artifact.release.status === 'PUBLISHED') {
    void triggerOpenRebuild('artifact.delete')
  }
  return getProject(artifact.release.projectId)
}

/* ---------------- 源码文件（SourceFile） ---------------- */

export async function createSourceFile(adminId: string, projectId: string, input: SourceFileInput) {
  const open = getOpenPrisma()
  const project = await open.openProject.findUnique({ where: { id: projectId } })
  if (project === null) throw new NotFoundError('项目不存在')

  await open.openSourceFile.create({ data: { projectId, ...input } }).catch((error: unknown) => {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      throw new ConflictError(`源码路径已存在：${input.path}`)
    }
    throw error
  })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.source-file.create',
    targetType: 'open.project',
    targetId: project.slug,
    detail: { path: input.path },
  })
  if (project.status === 'PUBLISHED') {
    void triggerOpenRebuild('source-file.create')
  }
  return getProject(projectId)
}

export async function updateSourceFile(adminId: string, fileId: string, input: SourceFileInput) {
  const open = getOpenPrisma()
  const existing = await open.openSourceFile.findUnique({ where: { id: fileId } })
  if (existing === null) throw new NotFoundError('源码文件不存在')

  await open.openSourceFile
    .update({
      where: { id: fileId },
      data: {
        path: input.path,
        language: input.language,
        content: input.content,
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
        throw new ConflictError(`源码路径已存在：${input.path}`)
      }
      throw error
    })
  const project = await open.openProject.findUnique({ where: { id: existing.projectId } })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.source-file.update',
    targetType: 'open.project',
    targetId: project?.slug ?? '?',
    detail: { path: input.path },
  })
  if (project?.status === 'PUBLISHED') {
    void triggerOpenRebuild('source-file.update')
  }
  return existing.projectId
}

export async function deleteSourceFile(adminId: string, fileId: string) {
  const open = getOpenPrisma()
  const existing = await open.openSourceFile.findUnique({ where: { id: fileId } })
  if (existing === null) throw new NotFoundError('源码文件不存在')
  const project = await open.openProject.findUnique({ where: { id: existing.projectId } })
  await open.openSourceFile.delete({ where: { id: fileId } })
  await logAdminAction({
    adminId,
    product: 'open',
    action: 'open.source-file.delete',
    targetType: 'open.project',
    targetId: project?.slug ?? '?',
    detail: { path: existing.path },
  })
  if (project?.status === 'PUBLISHED') {
    void triggerOpenRebuild('source-file.delete')
  }
  return project !== null ? getProject(project.id) : null
}

/* ---------------- 公开装配（CMS 快照 / 下载解析） ---------------- */

export interface OpenPublishedBundle {
  projects: ReturnType<typeof toPublicProject>[]
  publishedAt: string
}

function toPublicProject(row: ProjectRow) {
  // 纵深防御（ADR-030 复查修复）：只装配"可下"的版本（PUBLISHED 且 ≥1 文件）；
  // 正常路径下发布不变式已保证不会出现无文件版本，此处兜底异常/历史数据
  const releases = (row.releases ?? []).filter(
    (release) => release.status === 'PUBLISHED' && release.artifacts.length > 0,
  )
  const mapped = releases.map(toReleaseItem)
  return {
    slug: row.slug,
    name: row.name,
    tagline: parseLocalizedSafe(row.tagline, 'tagline', row.id),
    description: parseLocalizedSafe(row.description, 'description', row.id),
    tags: parseJsonArraySafe(row.tags, 'tags', row.id),
    platforms: parseJsonArraySafe(row.platforms, 'platforms', row.id),
    license: row.license,
    repoUrl: row.repoUrl,
    featured: row.featured,
    order: row.order,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    totalDownloads: mapped.reduce(
      (sum, release) => sum + release.artifacts.reduce((inner, a) => inner + a.downloadCount, 0),
      0,
    ),
    releases: mapped,
  }
}

/** 公开态全量（构建期快照唯一来源；仅 PUBLISHED 项目/版本，含聚合计数） */
export async function getPublishedOpenBundle(): Promise<OpenPublishedBundle> {
  const open = getOpenPrisma()
  const rows = (await open.openProject.findMany({
    where: { status: 'PUBLISHED' },
    orderBy: [{ order: 'asc' }, { updatedAt: 'desc' }],
    include: { ...RELEASE_INCLUDE, sourceFiles: { orderBy: [{ order: 'asc' }, { path: 'asc' }] } },
  })) as unknown as (ProjectRow & {
    sourceFiles: Array<{ path: string; language: string; content: string; order: number }>
  })[]
  return {
    // 与 toPublicProject 同一"可下"口径：无可下版本的项目不进公开面
    projects: rows
      .filter((row) =>
        (row.releases ?? []).some(
          (release) => release.status === 'PUBLISHED' && release.artifacts.length > 0,
        ),
      )
      .map((row) => ({
        ...toPublicProject(row),
        sourceFiles: row.sourceFiles.map((file) => ({
          path: file.path,
          language: file.language,
          content: file.content,
          order: file.order,
        })),
      })),
    publishedAt: new Date().toISOString(),
  }
}

export interface DownloadResolution {
  artifactId: string
  storageKey: string
  filename: string
}

/** 下载解析：仅公开态（PUBLISHED 项目 + PUBLISHED 版本）可下 */
export async function resolvePublicDownload(
  slug: string,
  version: string,
  filename: string,
): Promise<DownloadResolution> {
  const open = getOpenPrisma()
  const artifact = await open.openArtifact.findFirst({
    where: {
      filename,
      storageKey: buildStorageKey(slug, version, filename),
      release: { status: 'PUBLISHED', project: { slug, status: 'PUBLISHED' } },
    },
  })
  if (artifact === null) throw new NotFoundError('发行包不存在（或未公开）')
  return { artifactId: artifact.id, storageKey: artifact.storageKey, filename: artifact.filename }
}

export async function incrementDownloadCount(artifactId: string): Promise<void> {
  const open = getOpenPrisma()
  await open.openArtifact
    .update({ where: { id: artifactId }, data: { downloadCount: { increment: 1 } } })
    .catch((error: unknown) => {
      logger.warn('open_download_count_failed', { artifactId })
      throw error
    })
}

/** 管理端统计（Overview 卡片） */
export async function getOpenOverview() {
  const open = getOpenPrisma()
  const [projects, releases, artifacts] = await Promise.all([
    open.openProject.findMany({ select: { status: true } }),
    open.openRelease.findMany({ select: { status: true } }),
    open.openArtifact.findMany({ select: { size: true, downloadCount: true } }),
  ])
  return {
    projects: {
      total: projects.length,
      published: projects.filter((item) => item.status === 'PUBLISHED').length,
      draft: projects.filter((item) => item.status === 'DRAFT').length,
    },
    releases: {
      total: releases.length,
      published: releases.filter((item) => item.status === 'PUBLISHED').length,
    },
    artifacts: {
      total: artifacts.length,
      totalBytes: artifacts.reduce((sum, item) => sum + item.size, 0),
      totalDownloads: artifacts.reduce((sum, item) => sum + item.downloadCount, 0),
    },
  }
}
