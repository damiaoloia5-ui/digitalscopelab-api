import { randomUUID } from 'node:crypto'

import { pinyin } from 'pinyin-pro'

import { getEnv } from '../../config/env'
import { logger } from '../../lib/logger'
import { signDslWebhook } from '../../lib/webhook'

import type {
  BlogCategoryItem,
  BlogOverviewData,
  BlogPostDetail,
  BlogPostKind,
  BlogPostListItem,
  BlogPostStatus,
  BlogSeriesItem,
  BlogTagItem,
} from '@digitalscopelab/types'
import type { Prisma } from '@prisma-blog/client'

import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../lib/errors'

import { logAdminAction } from '../admin/audit'
import { getBlogPrisma } from './blog.client'

/**
 * Blog CMS 领域服务（Ecosystem v1 / Phase 3，ADR-022）。
 *
 * - 写侧：DigitalScope Admin 专用（路由层 requireAdmin 把关）；
 * - 读侧公开端不经本模块（blog 仓库经自己的 Prisma Client 直读 dsl_blog）；
 * - 全部写操作记录统一审计（product='blog'）；
 * - slug 算法与 blog 仓库 fixtures 保持一致（跨仓契约：内容交换格式）。
 */

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

const POST_KINDS: BlogPostKind[] = ['ARTICLE', 'NOTE', 'DEVLOG']

function assertKind(kind: BlogPostKind | undefined): void {
  if (kind !== undefined && !POST_KINDS.includes(kind)) throw new ValidationError('非法的内容类型')
}

interface PostListItemRecord {
  id: string
  kind: string
  locale: string
  translationGroupId: string | null
  title: string
  slug: string
  description: string | null
  status: string
  scheduledAt: Date | null
  featured: boolean
  pinned: boolean
  publishedAt: Date | null
  updatedAt: Date
  editAt: Date | null
  category: { name: string; slug: string } | null
  tags: Array<{ tag: { name: string; slug: string } }>
}

function toListItem(post: PostListItemRecord): BlogPostListItem {
  return {
    id: post.id,
    kind: post.kind as BlogPostKind,
    locale: post.locale,
    translationGroupId: post.translationGroupId,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    title: post.title,
    slug: post.slug,
    description: post.description,
    status: post.status as BlogPostStatus,
    category: post.category,
    tags: post.tags.map((entry) => entry.tag.name),
    featured: post.featured,
    pinned: post.pinned,
    publishedAt: post.publishedAt?.toISOString() ?? null,
    updatedAt: post.updatedAt.toISOString(),
    editAt: post.editAt?.toISOString() ?? null,
  }
}

const POST_LIST_INCLUDE = {
  category: { select: { name: true, slug: true } },
  tags: {
    orderBy: { order: 'asc' },
    include: { tag: { select: { name: true, slug: true } } },
  },
} as const

export async function getBlogOverview(): Promise<BlogOverviewData> {
  const blog = getBlogPrisma()
  const [
    total,
    published,
    draft,
    archived,
    series,
    projects,
    categories,
    tags,
    byKindRows,
    byLocaleRows,
  ] = await Promise.all([
    blog.post.count(),
    blog.post.count({ where: { status: 'PUBLISHED' } }),
    blog.post.count({ where: { status: 'DRAFT' } }),
    blog.post.count({ where: { status: 'ARCHIVED' } }),
    blog.series.count(),
    blog.project.count(),
    blog.category.count(),
    blog.tag.count(),
    blog.post.groupBy({ by: ['kind'], _count: { _all: true } }),
    blog.post.groupBy({ by: ['locale'], _count: { _all: true } }),
  ])

  const byKind: BlogOverviewData['byKind'] = {}
  for (const row of byKindRows) byKind[row.kind as BlogPostKind] = row._count._all
  const byLocale: Record<string, number> = {}
  for (const row of byLocaleRows) byLocale[row.locale] = row._count._all

  return {
    posts: { total, published, draft, archived },
    byKind,
    byLocale,
    series,
    projects,
    categories,
    tags,
  }
}

export interface BlogPostListQuery {
  page: number
  pageSize: number
  status?: BlogPostStatus
  kind?: BlogPostKind
  locale?: string
  q?: string
}

export async function listBlogPosts(query: BlogPostListQuery) {
  const blog = getBlogPrisma()
  const where: Prisma.PostWhereInput = {
    ...(query.status !== undefined ? { status: query.status } : {}),
    ...(query.kind !== undefined ? { kind: query.kind } : {}),
    ...(query.locale !== undefined ? { locale: query.locale } : {}),
    ...(query.q !== undefined && query.q.length > 0
      ? { OR: [{ title: { contains: query.q } }, { slug: { contains: query.q } }] }
      : {}),
  }
  const [records, total] = await Promise.all([
    blog.post.findMany({
      where,
      orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: POST_LIST_INCLUDE,
    }),
    blog.post.count({ where }),
  ])
  return {
    items: records.map(toListItem),
    total,
    page: query.page,
    pageSize: query.pageSize,
  }
}

export async function getBlogPost(id: string): Promise<BlogPostDetail> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({
    where: { id },
    include: {
      ...POST_LIST_INCLUDE,
      seriesItems: { include: { series: { select: { slug: true } } } },
    },
  })
  if (post === null) throw new NotFoundError('文章不存在')

  const seriesEntry = post.seriesItems[0]
  return {
    ...toListItem(post),
    content: post.content,
    seoTitle: post.seoTitle,
    seoDescription: post.seoDescription,
    seriesSlug: seriesEntry?.series.slug ?? null,
    seriesOrder: seriesEntry?.order ?? null,
    projectId: post.projectId,
    version: post.version,
    milestone: post.milestone,
    releaseUrl: post.releaseUrl,
  }
}

export interface BlogPostWriteInput {
  title?: string
  slug?: string
  kind?: BlogPostKind
  locale?: string
  description?: string | null
  content?: string
  categoryName?: string | null
  tagNames?: string[]
  seriesSlug?: string | null
  seriesOrder?: number | null
  featured?: boolean
  pinned?: boolean
  version?: string | null
  milestone?: string | null
  releaseUrl?: string | null
  seoTitle?: string | null
  seoDescription?: string | null
  /** 乐观锁：客户端持有的 updatedAt（ISO）；与服务端不一致时 409（Blog Authoring v1） */
  expectedUpdatedAt?: string
}

function parseSlug(input: BlogPostWriteInput): string {
  const slug = slugify(input.slug ?? input.title ?? '')
  if (slug.length === 0) throw new ValidationError('无法从标题推导 slug，请显式填写')
  return slug
}

export async function createBlogPost(
  adminId: string,
  input: BlogPostWriteInput,
): Promise<BlogPostDetail> {
  if (input.title === undefined || input.title.length === 0) {
    throw new ValidationError('标题不能为空')
  }
  assertKind(input.kind)
  const blog = getBlogPrisma()
  const slug = parseSlug(input)
  const relations = await resolveTaxonomy(input)

  const post = await blog.post
    .create({
      data: {
        title: input.title,
        slug,
        kind: input.kind ?? 'ARTICLE',
        locale: input.locale ?? 'zh-CN',
        description: input.description ?? null,
        content: input.content ?? '',
        status: 'DRAFT',
        featured: input.featured ?? false,
        pinned: input.pinned ?? false,
        version: input.version ?? null,
        milestone: input.milestone ?? null,
        releaseUrl: input.releaseUrl ?? null,
        seoTitle: input.seoTitle ?? null,
        seoDescription: input.seoDescription ?? null,
        ...(relations.categoryConnectId !== null
          ? { category: { connect: { id: relations.categoryConnectId } } }
          : {}),
        ...(relations.tagCreates.length > 0 ? { tags: { create: relations.tagCreates } } : {}),
        ...(relations.series !== null
          ? {
              seriesItems: {
                create: { seriesId: relations.series.id, order: input.seriesOrder ?? 999 },
              },
            }
          : {}),
      },
    })
    .catch(mapSlugConflict(`slug 已被占用：${slug}`))

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.create',
    targetType: 'blog.post',
    targetId: post.id,
    detail: { slug, kind: post.kind },
  })
  return getBlogPost(post.id)
}

/**
 * BLOG-TRANSLATION：为既有 Post 创建对侧语言译稿（一篇博客双形态工作流）。
 *
 * 约定（公开端同 slug 对照已就绪，写侧补齐创建通道）：
 * - 译稿与原文共享同一 slug（(locale, slug) 复合唯一下合法）——
 *   发布后语言切换器自动获得精确互跳；
 * - 共享同一 translationGroupId（写侧权威链接：同组 = 同一篇文章的双语形态）；
 * - 译稿以 DRAFT 落库，内容为原文拷贝——供人工翻译改写，绝不机器假翻译发布；
 * - 复制分类/标签/系列归属与 devlog 元数据，标题/描述待译（保留原文作起点）。
 */
export async function createBlogPostTranslation(
  adminId: string,
  id: string,
  targetLocale = 'en-US',
): Promise<BlogPostDetail> {
  if (targetLocale !== 'en-US' && targetLocale !== 'zh-CN') {
    throw new ValidationError('目标语言仅支持 en-US / zh-CN')
  }
  const blog = getBlogPrisma()
  const source = await blog.post.findUnique({
    where: { id },
    include: {
      category: { select: { name: true, slug: true } },
      tags: { orderBy: { order: 'asc' }, include: { tag: { select: { name: true, slug: true } } } },
      seriesItems: { take: 1, include: { series: { select: { slug: true } } } },
    },
  })
  if (source === null) throw new NotFoundError('文章不存在')
  if (source.locale === targetLocale) {
    throw new ValidationError(`目标语言与原文相同（${targetLocale}）`)
  }

  const groupId = source.translationGroupId ?? `tr-${randomUUID()}`
  if (source.translationGroupId === null) {
    await blog.post.update({ where: { id }, data: { translationGroupId: groupId } })
  }

  const existing = await blog.post.findFirst({
    where: { translationGroupId: groupId, locale: targetLocale },
    select: { id: true },
  })
  if (existing !== null) {
    throw new ConflictError(`该文章已有 ${targetLocale} 译稿（${existing.id}）`)
  }
  const slugTaken = await blog.post.findFirst({
    where: { slug: source.slug, locale: targetLocale },
    select: { id: true },
  })
  if (slugTaken !== null) {
    throw new ConflictError(`slug 已被 ${targetLocale} 文章占用：${source.slug}`)
  }

  // 关系按 slug 预解析为标量外键（Prisma checked-create 对动态嵌套 connect
  // 的类型收窄过严，运行时合法但过不了类型检查——改为扁平 id 组装）
  const categoryRow =
    source.category !== null
      ? await blog.category.findUnique({
          where: { slug: source.category.slug },
          select: { id: true },
        })
      : null
  const tagSlugs = source.tags.map((item) => item.tag.slug)
  const tagRows =
    tagSlugs.length > 0
      ? await blog.tag.findMany({
          where: { slug: { in: tagSlugs } },
          select: { id: true, slug: true },
        })
      : []
  const tagIdBySlug = new Map(tagRows.map((row) => [row.slug, row.id]))
  const tagLinks = source.tags.flatMap((item) => {
    const tagId = tagIdBySlug.get(item.tag.slug)
    return tagId === undefined ? [] : [{ tagId, order: item.order }]
  })
  const seriesEntry = source.seriesItems[0]
  const seriesRow =
    seriesEntry !== undefined
      ? await blog.series.findUnique({
          where: { slug: seriesEntry.series.slug },
          select: { id: true },
        })
      : null

  const draft = await blog.post.create({
    data: {
      title: source.title,
      slug: source.slug,
      kind: source.kind,
      locale: targetLocale,
      translationGroupId: groupId,
      description: source.description,
      content: source.content,
      status: 'DRAFT',
      featured: source.featured,
      pinned: false,
      version: source.version,
      milestone: source.milestone,
      releaseUrl: source.releaseUrl,
      ...(categoryRow !== null ? { categoryId: categoryRow.id } : {}),
      ...(tagLinks.length > 0 ? { tags: { create: tagLinks } } : {}),
      ...(seriesRow !== null && seriesEntry !== undefined
        ? { seriesItems: { create: { seriesId: seriesRow.id, order: seriesEntry.order } } }
        : {}),
    },
  })

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.translate',
    targetType: 'blog.post',
    targetId: draft.id,
    detail: { sourceId: id, slug: draft.slug, locale: targetLocale },
  })
  return getBlogPost(draft.id)
}

export async function updateBlogPost(
  adminId: string,
  id: string,
  input: BlogPostWriteInput,
): Promise<BlogPostDetail> {
  const blog = getBlogPrisma()
  const existing = await blog.post.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('文章不存在')
  assertKind(input.kind)

  // 乐观锁（Blog Authoring v1）：expectedUpdatedAt 与服务端不一致 → 409，
  // details 携带最新 BlogPostDetail 供前端提示刷新/覆盖
  if (input.expectedUpdatedAt !== undefined) {
    const expected = new Date(input.expectedUpdatedAt)
    if (Number.isNaN(expected.getTime())) {
      throw new ValidationError('expectedUpdatedAt 不是合法的 ISO 时间')
    }
    if (existing.updatedAt.getTime() !== expected.getTime()) {
      throw new ConflictError('文章已被其他会话修改，请刷新后重试', {
        details: { serverPost: await getBlogPost(id), reason: 'conflict' },
      })
    }
  }

  const relations = await resolveTaxonomy(input)
  const nextSlug = input.slug !== undefined ? slugify(input.slug) : existing.slug

  await blog.post
    .update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.slug !== undefined ? { slug: nextSlug } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.locale !== undefined ? { locale: input.locale } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.content !== undefined ? { content: input.content, editAt: new Date() } : {}),
        ...(input.featured !== undefined ? { featured: input.featured } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        ...(input.version !== undefined ? { version: input.version } : {}),
        ...(input.milestone !== undefined ? { milestone: input.milestone } : {}),
        ...(input.releaseUrl !== undefined ? { releaseUrl: input.releaseUrl } : {}),
        ...(input.seoTitle !== undefined ? { seoTitle: input.seoTitle } : {}),
        ...(input.seoDescription !== undefined ? { seoDescription: input.seoDescription } : {}),
        ...(input.categoryName !== undefined
          ? relations.categoryConnectId !== null
            ? { category: { connect: { id: relations.categoryConnectId } } }
            : { category: { disconnect: true } }
          : {}),
        ...(input.tagNames !== undefined
          ? { tags: { deleteMany: {}, create: relations.tagCreates } }
          : {}),
        ...(input.seriesSlug !== undefined
          ? relations.series !== null
            ? {
                seriesItems: {
                  deleteMany: {},
                  create: { seriesId: relations.series.id, order: input.seriesOrder ?? 999 },
                },
              }
            : { seriesItems: { deleteMany: {} } }
          : {}),
      },
    })
    .catch(mapSlugConflict('slug 已被占用'))

  // slug 变更登记旧地址（301 兼容由 blog 公开端 OldSlug 承担）
  if (nextSlug !== existing.slug) {
    await blog.oldSlug
      .create({ data: { oldSlug: existing.slug, postId: id } })
      .catch(() => undefined)
  }

  // Blog Authoring v1：内容有实质变化时自动写轻量历史（note='autosave'，
  // 不进审计）；距上一条 autosave 超过 5 分钟才落一条，避免历史爆炸
  if (input.content !== undefined && input.content !== existing.content) {
    const lastAutosave = await blog.revision.findFirst({
      where: { postId: id, note: 'autosave' },
      orderBy: { createdAt: 'desc' },
    })
    const elapsed =
      lastAutosave === null
        ? Number.POSITIVE_INFINITY
        : Date.now() - lastAutosave.createdAt.getTime()
    if (elapsed > 5 * 60_000) {
      await blog.revision.create({
        data: { postId: id, content: input.content, note: 'autosave' },
      })
    }
  }

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.update',
    targetType: 'blog.post',
    targetId: id,
    detail: { slugChanged: nextSlug !== existing.slug },
  })
  return getBlogPost(id)
}

/** 解析分类/标签/系列写关系：分类与标签按名称 upsert，系列必须已存在 */
async function resolveTaxonomy(input: BlogPostWriteInput): Promise<{
  categoryConnectId: string | null
  tagCreates: Array<{
    tag: { connectOrCreate: { where: { slug: string }; create: { name: string; slug: string } } }
    order: number
  }>
  series: { id: string } | null
}> {
  const blog = getBlogPrisma()
  const result: Awaited<ReturnType<typeof resolveTaxonomy>> = {
    categoryConnectId: null,
    tagCreates: [],
    series: null,
  }

  if (
    input.categoryName !== undefined &&
    input.categoryName !== null &&
    input.categoryName.length > 0
  ) {
    const slug = slugify(input.categoryName)
    const category = await blog.category.upsert({
      where: { slug },
      create: { name: input.categoryName, slug },
      update: {},
    })
    result.categoryConnectId = category.id
  }

  if (input.tagNames !== undefined) {
    result.tagCreates = [
      ...new Set(input.tagNames.map((name) => name.trim()).filter((name) => name.length > 0)),
    ].map((name, index) => {
      const slug = slugify(name)
      return {
        tag: {
          connectOrCreate: {
            where: { slug },
            create: { name, slug },
          },
        },
        order: index,
      }
    })
  }

  if (input.seriesSlug != null) {
    const series = await blog.series.findUnique({ where: { slug: input.seriesSlug } })
    if (series === null) {
      throw new ValidationError(`系列不存在：${input.seriesSlug}（请先在系列页创建）`)
    }
    result.series = { id: series.id }
  }

  return result
}

/** Phase 8F：发布后触发 Blog 重建（HMAC-SHA256 + 时间戳防重放；失败记录，不回滚发布） */
async function triggerBlogRebuild(publishContext: {
  postId: string
  slug: string
  publishedAt: string
}): Promise<string> {
  const { blogPublishWebhookUrl, blogPublishWebhookSecret, blogPublishWebhookSecretNext } = getEnv()
  if (blogPublishWebhookUrl === null || blogPublishWebhookSecret === null) {
    return 'skipped'
  }
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const rawBody = JSON.stringify(publishContext)
  // Phase 6.1：轮换期签名优先 NEXT（接收端双读 CURRENT+NEXT）；统一走 lib/webhook 约定
  const webhookHeaders = signDslWebhook(
    blogPublishWebhookSecretNext ?? blogPublishWebhookSecret,
    timestamp,
    rawBody,
  )
  try {
    const response = await fetch(blogPublishWebhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...webhookHeaders,
      },
      body: rawBody,
      signal: AbortSignal.timeout(10_000),
    })
    const webhook = `webhook ${response.status}`
    if (!response.ok) {
      logger.warn('blog_rebuild_webhook_failed', { ...publishContext, webhook })
      return `${webhook}（重建未确认，请检查 Blog 服务端日志）`
    }
    return webhook
  } catch (error) {
    logger.warn('blog_rebuild_webhook_error', {
      ...publishContext,
      error: error instanceof Error ? error.message : String(error),
    })
    return 'webhook error（重建未触发）'
  }
}

/** 发布响应：文章详情 + webhook 状态（v1.1 / Audit #4，供 Publish 成功视图展示） */
export type BlogPostPublishResult = BlogPostDetail & { webhook: string }

export async function publishBlogPost(adminId: string, id: string): Promise<BlogPostPublishResult> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({ where: { id } })
  if (post === null) throw new NotFoundError('文章不存在')
  if (post.status === 'PUBLISHED') throw new ConflictError('文章已处于发布状态')

  // 发布前快照当前内容为 Revision（可回溯）
  await blog.revision.create({
    data: { postId: id, content: post.content, note: 'publish-snapshot' },
  })
  const publishedAt = post.publishedAt ?? new Date()
  await blog.post.update({
    where: { id },
    data: { status: 'PUBLISHED', publishedAt },
  })

  // BLOG-TRANSLATION 同步（人工查验 #7）：中文发布即自动开出英文译稿草稿
  // （原文拷贝 + 元数据，供人工翻译改写；绝不机器翻译发布）。已有译稿/
  // slug 冲突等预期冲突静默跳过，任何失败都不阻断发布本身。
  let autoTranslationId: string | null = null
  if (post.locale === 'zh-CN') {
    autoTranslationId = await ensureTranslationDraftQuiet(adminId, id, 'en-US')
  }

  const webhook = await triggerBlogRebuild({
    postId: id,
    slug: post.slug,
    publishedAt: publishedAt.toISOString(),
  })

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.publish',
    targetType: 'blog.post',
    targetId: id,
    detail: { slug: post.slug, webhook, autoTranslationId },
  })
  return { ...(await getBlogPost(id)), webhook }
}

/** 发布链路内的译稿保障：预期冲突（已存在/同语言/slug 占用）返回 null 不抛错 */
async function ensureTranslationDraftQuiet(
  adminId: string,
  sourceId: string,
  targetLocale: 'en-US' | 'zh-CN',
): Promise<string | null> {
  try {
    const draft = await createBlogPostTranslation(adminId, sourceId, targetLocale)
    return draft.id
  } catch {
    return null
  }
}

/** Blog 管线渲染结果（Phase 8F 契约，与 blog 仓预览端点一致） */
export interface BlogRenderResult {
  html: string
  toc: unknown
  readingMinutes: number
  hasMath: boolean
  hasMermaid: boolean
}

/** Phase 8F：经 Blog 受保护端点用其 remark/rehype 管线渲染任意 Markdown 源文 */
export async function renderBlogPreview(content: string): Promise<BlogRenderResult> {
  const { blogPreviewApi, blogPreviewToken } = getEnv()
  if (blogPreviewApi === null || blogPreviewToken === null) {
    throw new ServiceUnavailableError(
      'Blog 预览未配置（缺少 BLOG_PREVIEW_API / BLOG_PREVIEW_TOKEN）',
    )
  }
  const response = await fetch(`${blogPreviewApi.replace(/\/$/, '')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Preview-Token': blogPreviewToken },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) {
    throw new ServiceUnavailableError(`Blog 预览服务返回 ${response.status}`)
  }
  return (await response.json()) as BlogRenderResult
}

/** Phase 8F：真实管线预览 —— 渲染已保存文章内容 */
export async function previewBlogPost(id: string): Promise<BlogRenderResult> {
  const post = await getBlogPrisma().post.findUnique({ where: { id } })
  if (post === null) throw new NotFoundError('文章不存在')
  return renderBlogPreview(post.content)
}

export async function unpublishBlogPost(adminId: string, id: string): Promise<BlogPostDetail> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({ where: { id } })
  if (post === null) throw new NotFoundError('文章不存在')
  if (post.status !== 'PUBLISHED') throw new ConflictError('仅已发布文章可下线')

  await blog.post.update({ where: { id }, data: { status: 'DRAFT' } })
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.unpublish',
    targetType: 'blog.post',
    targetId: id,
  })
  return getBlogPost(id)
}

/* ---------------- 定时发布（ADMIN-V2 #3 P0，对标参考博客） ---------------- */

export async function scheduleBlogPost(
  adminId: string,
  id: string,
  scheduledAt: Date,
): Promise<BlogPostDetail> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({ where: { id } })
  if (post === null) throw new NotFoundError('文章不存在')
  if (post.status === 'PUBLISHED') throw new ConflictError('文章已发布，不能转为定时')
  if (scheduledAt.getTime() <= Date.now()) {
    throw new ValidationError('定时发布时间必须在未来')
  }

  await blog.post.update({
    where: { id },
    data: { status: 'SCHEDULED', scheduledAt },
  })
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.schedule',
    targetType: 'blog.post',
    targetId: id,
    detail: { scheduledAt: scheduledAt.toISOString() },
  })
  return getBlogPost(id)
}

/** 到期扫描：SCHEDULED 且 scheduledAt ≤ now → PUBLISHED（幂等；由路由层定期调或手动触发） */
export async function publishDueScheduledPosts(adminId: string): Promise<number> {
  const blog = getBlogPrisma()
  const due = await blog.post.findMany({
    where: { status: 'SCHEDULED', scheduledAt: { lte: new Date() } },
    select: { id: true, slug: true },
  })
  for (const post of due) {
    await blog.post.update({
      where: { id: post.id },
      data: { status: 'PUBLISHED', publishedAt: new Date() },
    })
    await logAdminAction({
      adminId,
      product: 'blog',
      action: 'blog.post.publish.scheduled',
      targetType: 'blog.post',
      targetId: post.id,
      detail: { slug: post.slug, auto: true },
    })
  }
  return due.length
}

function mapSlugConflict(message: string) {
  return (error: unknown) => {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      throw new ConflictError(message)
    }
    throw error
  }
}

export async function listBlogSeries(): Promise<BlogSeriesItem[]> {
  const blog = getBlogPrisma()
  const series = await blog.series.findMany({
    orderBy: { updatedAt: 'desc' },
    include: {
      items: {
        orderBy: { order: 'asc' },
        include: {
          post: { select: { id: true, title: true, status: true, updatedAt: true } },
        },
      },
    },
  })
  return series.map((entry) => ({
    id: entry.id,
    title: entry.title,
    slug: entry.slug,
    description: entry.description,
    total: entry.total,
    publishedCount: entry.items.filter((item) => item.post.status === 'PUBLISHED').length,
    updatedAt: entry.updatedAt.toISOString(),
    chapters: entry.items.map((item) => ({
      postId: item.post.id,
      title: item.post.title,
      order: item.order,
      status: item.post.status as BlogPostStatus,
      updatedAt: item.post.updatedAt.toISOString(),
    })),
  }))
}

export async function createBlogSeries(
  adminId: string,
  input: { title: string; slug?: string; description?: string | null; total?: number },
): Promise<void> {
  const blog = getBlogPrisma()
  const slug = slugify(input.slug ?? input.title)
  if (slug.length === 0) throw new ValidationError('无法从标题推导 slug，请显式填写')
  const series = await blog.series
    .create({
      data: {
        title: input.title,
        slug,
        description: input.description ?? null,
        total: input.total ?? 0,
      },
    })
    .catch(mapSlugConflict(`系列 slug 已被占用：${slug}`))
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.series.create',
    targetType: 'blog.series',
    targetId: series.id,
    detail: { slug },
  })
}

export async function updateBlogSeries(
  adminId: string,
  id: string,
  input: { title?: string; description?: string | null; total?: number },
): Promise<void> {
  const blog = getBlogPrisma()
  const existing = await blog.series.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('系列不存在')
  await blog.series.update({
    where: { id },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.total !== undefined ? { total: input.total } : {}),
    },
  })
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.series.update',
    targetType: 'blog.series',
    targetId: id,
  })
}

export async function listBlogTaxonomy(): Promise<{
  categories: BlogCategoryItem[]
  tags: BlogTagItem[]
}> {
  const blog = getBlogPrisma()
  const [categories, tags] = await Promise.all([
    blog.category.findMany({
      orderBy: [{ order: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { posts: true } } },
    }),
    blog.tag.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { posts: true } } },
    }),
  ])
  return {
    categories: categories.map((entry) => ({
      id: entry.id,
      name: entry.name,
      slug: entry.slug,
      description: entry.description,
      order: entry.order,
      postCount: entry._count.posts,
    })),
    tags: tags.map((entry) => ({
      id: entry.id,
      name: entry.name,
      slug: entry.slug,
      description: entry.description,
      postCount: entry._count.posts,
    })),
  }
}

export async function updateBlogTaxonomy(
  adminId: string,
  kind: 'category' | 'tag',
  id: string,
  input: { name?: string; description?: string | null; order?: number },
): Promise<void> {
  const blog = getBlogPrisma()
  if (kind === 'category') {
    const existing = await blog.category.findUnique({ where: { id } })
    if (existing === null) throw new NotFoundError('分类不存在')
    await blog.category
      .update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name, slug: slugify(input.name) } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.order !== undefined ? { order: input.order } : {}),
        },
      })
      .catch(mapSlugConflict('分类 slug 已被占用'))
    await logAdminAction({
      adminId,
      product: 'blog',
      action: 'blog.category.update',
      targetType: 'blog.category',
      targetId: id,
    })
  } else {
    const existing = await blog.tag.findUnique({ where: { id } })
    if (existing === null) throw new NotFoundError('标签不存在')
    await blog.tag
      .update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name, slug: slugify(input.name) } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
      })
      .catch(mapSlugConflict('标签 slug 已被占用'))
    await logAdminAction({
      adminId,
      product: 'blog',
      action: 'blog.tag.update',
      targetType: 'blog.tag',
      targetId: id,
    })
  }
}

/* ---------------- Taxonomy 扩展（Blog Authoring v1 Phase H） ---------------- */

/** 标签 slug：latin 直接 slugify；纯中文名回退拼音（与文章 slug 建议同口径） */
function tagSlugOf(name: string): string {
  const direct = slugify(name)
  if (direct.length > 0) return direct
  return slugify(
    pinyin(name, { toneType: 'none', type: 'string', nonZh: 'consecutive' }).replace(/\s+/g, '-'),
  )
}

/** 显式创建标签（此前标签仅随文章保存隐式创建） */
export async function createBlogTag(
  adminId: string,
  input: { name: string; description?: string | null },
): Promise<void> {
  const blog = getBlogPrisma()
  const name = input.name.trim()
  if (name.length === 0) throw new ValidationError('标签名不能为空')
  const slug = tagSlugOf(name)
  if (slug.length === 0) throw new ValidationError('无法从标签名推导 slug，请显式填写')

  const tag = await blog.tag
    .create({ data: { name, slug, description: input.description ?? null } })
    .catch(mapSlugConflict(`标签 slug 已被占用：${slug}`))
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.tag.create',
    targetType: 'blog.tag',
    targetId: tag.id,
    detail: { slug },
  })
}

/**
 * 合并标签（Phase H）：from 的全部文章引用改挂 to（同文章重复引用去重保序），
 * 随后删除 from。事务保证 引用迁移 + 旧标签删除 原子完成。
 */
export async function mergeBlogTags(
  adminId: string,
  input: { fromId: string; toId: string },
): Promise<{ movedPosts: number }> {
  const blog = getBlogPrisma()
  if (input.fromId === input.toId) throw new ValidationError('源标签与目标标签不能相同')

  const [from, to] = await Promise.all([
    blog.tag.findUnique({ where: { id: input.fromId } }),
    blog.tag.findUnique({ where: { id: input.toId } }),
  ])
  if (from === null) throw new NotFoundError('源标签不存在')
  if (to === null) throw new NotFoundError('目标标签不存在')

  const movedPosts = await blog.$transaction(async (tx) => {
    // 1) 找出仅挂在 from 上的文章（同时挂两个标签的文章稍后直接删 from 引用即可）
    const fromLinks = await tx.postTag.findMany({
      where: { tagId: from.id },
      include: { post: { select: { id: true } } },
    })
    const postIdsWithTo = new Set(
      (
        await tx.postTag.findMany({
          where: { tagId: to.id },
          select: { postId: true },
        })
      ).map((link) => link.postId),
    )
    const movable = fromLinks.filter((link) => !postIdsWithTo.has(link.post.id))

    // 2) 迁移可移动引用：占位 order 保持原值（去重后与 to 既有引用可能撞 order，
    //    仅为展示排序，无唯一约束，不影响正确性）
    if (movable.length > 0) {
      await tx.postTag.createMany({
        data: movable.map((link) => ({ postId: link.postId, tagId: to.id, order: link.order })),
      })
    }

    // 3) 删除 from 的全部引用与标签本体
    await tx.postTag.deleteMany({ where: { tagId: from.id } })
    await tx.tag.delete({ where: { id: from.id } })
    return movable.length
  })

  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.taxonomy.merge',
    targetType: 'blog.tag',
    targetId: to.id,
    detail: { from: from.slug, to: to.slug, movedPosts },
  })
  return { movedPosts }
}
