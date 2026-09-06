import { pinyin } from 'pinyin-pro'

import type { BlogPostKind } from '@digitalscopelab/types'

import { NotFoundError } from '../../lib/errors'

import { getBlogPrisma } from './blog.client'
import { renderBlogPreview, type BlogRenderResult } from './blog.service'

/**
 * Blog Authoring v1 领域服务（写作工作台）。
 *
 * - Dashboard 聚合：继续写作 / 最近发布 / 系列进度 / 草稿健康度；
 * - 未保存草稿预览：以请求体 content 走 Blog 真实渲染管线；
 * - slug 建议：中文标题 → 拼音候选（全拼连写 / 首字母 / 英文词），本地规则无外部依赖；
 * - 发布预检：只读检查（标题/slug/描述/SEO/图片 alt/空链接/标题跳级），不改数据。
 */

/* ---------------- Dashboard 聚合 ---------------- */

export interface ContinueWritingItem {
  id: string
  title: string
  kind: BlogPostKind
  locale: string
  updatedAt: string
  wordCount: number
  editAt: string | null
  status: string
}

export interface RecentPublishedItem {
  id: string
  title: string
  slug: string
  publishedAt: string | null
  updatedAt: string
}

export interface SeriesWritingOrder {
  order: number
  title: string
  id: string
}

export interface SeriesProgressItem {
  slug: string
  title: string
  total: number
  publishedCount: number
  publishedOrders: number[]
  nextOrder: number
  writingOrders: SeriesWritingOrder[]
}

export interface DraftHealthData {
  stale: number
  missingSeo: number
  unpublished: number
}

export interface AuthoringDashboardData {
  continueWriting: ContinueWritingItem[]
  recentPublished: RecentPublishedItem[]
  seriesProgress: SeriesProgressItem[]
  draftHealth: DraftHealthData
}

/** 草稿健康度阈值：超过 14 天未更新的 Draft 视为 stale */
const STALE_DAYS = 14

export async function getAuthoringDashboard(): Promise<AuthoringDashboardData> {
  const blog = getBlogPrisma()
  const staleCutoff = new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000)

  const [drafts, published, seriesRows, unpublished, stale, missingSeo] = await Promise.all([
    blog.post.findMany({
      where: { status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
      take: 5,
      select: {
        id: true,
        title: true,
        kind: true,
        locale: true,
        updatedAt: true,
        editAt: true,
        status: true,
        content: true,
      },
    }),
    blog.post.findMany({
      where: { status: 'PUBLISHED' },
      orderBy: [{ publishedAt: 'desc' }, { updatedAt: 'desc' }],
      take: 5,
      select: { id: true, title: true, slug: true, publishedAt: true, updatedAt: true },
    }),
    blog.series.findMany({
      orderBy: { updatedAt: 'desc' },
      include: {
        items: {
          orderBy: { order: 'asc' },
          include: { post: { select: { status: true, title: true } } },
        },
      },
    }),
    blog.post.count({ where: { status: 'DRAFT' } }),
    blog.post.count({ where: { status: 'DRAFT', updatedAt: { lt: staleCutoff } } }),
    blog.post.count({
      where: {
        status: 'DRAFT',
        AND: [
          { OR: [{ seoTitle: null }, { seoTitle: '' }] },
          { OR: [{ seoDescription: null }, { seoDescription: '' }] },
        ],
      },
    }),
  ])

  return {
    continueWriting: drafts.map((post) => ({
      id: post.id,
      title: post.title,
      kind: post.kind as BlogPostKind,
      locale: post.locale,
      updatedAt: post.updatedAt.toISOString(),
      // 内容长度估算：中文场景下字符数即近似字数
      wordCount: post.content.length,
      editAt: post.editAt?.toISOString() ?? null,
      status: post.status,
    })),
    recentPublished: published.map((post) => ({
      id: post.id,
      title: post.title,
      slug: post.slug,
      publishedAt: post.publishedAt?.toISOString() ?? null,
      updatedAt: post.updatedAt.toISOString(),
    })),
    seriesProgress: seriesRows.map((series) => {
      const publishedOrders = series.items
        .filter((item) => item.post.status === 'PUBLISHED')
        .map((item) => item.order)
        .sort((a, b) => a - b)
      const occupied = new Set(series.items.map((item) => item.order))
      // nextOrder = 最小未占用 order（从 1 起）
      let nextOrder = 1
      while (occupied.has(nextOrder)) nextOrder += 1
      return {
        slug: series.slug,
        title: series.title,
        total: series.total,
        publishedCount: publishedOrders.length,
        publishedOrders,
        nextOrder,
        writingOrders: series.items
          .filter((item) => item.post.status !== 'PUBLISHED')
          .map((item) => ({ order: item.order, title: item.post.title, id: item.postId })),
      }
    }),
    draftHealth: { stale, missingSeo, unpublished },
  }
}

/* ---------------- 未保存草稿预览 ---------------- */

/** 以请求体 content（当前未保存的草稿内容）走 Blog 真实渲染管线；文章必须存在 */
export async function previewBlogPostWithContent(
  id: string,
  content: string,
): Promise<BlogRenderResult> {
  const post = await getBlogPrisma().post.findUnique({ where: { id }, select: { id: true } })
  if (post === null) throw new NotFoundError('文章不存在')
  return renderBlogPreview(content)
}

/* ---------------- slug 建议（本地规则） ---------------- */

export interface SlugSuggestion {
  slug: string
  available: boolean
  source: 'pinyin' | 'en' | 'fallback'
}

const SLUG_MAX_LENGTH = 60

function slugifyLoose(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function truncateSlug(slug: string): string {
  const trimmed = slug.slice(0, SLUG_MAX_LENGTH).replace(/-+$/, '')
  return trimmed
}

interface SlugToken {
  /** 英文/数字词（原样保留，小写） */
  en?: string
  /** 中文字段的逐字全拼音节 */
  syllables?: string[]
}

/** 标题分词：英文数字串保留原词，中文串转全拼音节（按连续中文段分组） */
function tokenizeTitle(title: string): SlugToken[] {
  const tokens: SlugToken[] = []
  const segments = title.match(/[A-Za-z0-9]+|[\u4e00-\u9fff]+/g) ?? []
  for (const segment of segments) {
    if (/^[\u4e00-\u9fff]+$/.test(segment)) {
      const syllables = pinyin(segment, { toneType: 'none', type: 'array' }).map((item) =>
        item.replace(/[^a-z]/gi, ''),
      )
      if (syllables.length > 0) tokens.push({ syllables })
    } else {
      tokens.push({ en: segment.toLowerCase() })
    }
  }
  return tokens
}

/** 由标题生成去重后的候选 slug 列表（全拼连写 / 首字母 / 英文词+序号） */
function buildSlugCandidates(
  title: string,
  locale: string,
): Array<{ slug: string; source: 'pinyin' | 'en' }> {
  const tokens = tokenizeTitle(title)
  // 中文策略触发条件：locale 声明为中文，或标题本身含 CJK 字符
  const hasZh =
    locale.toLowerCase().startsWith('zh') || tokens.some((token) => token.syllables !== undefined)
  const baseSource: 'pinyin' | 'en' = hasZh ? 'pinyin' : 'en'
  const candidates: Array<{ slug: string; source: 'pinyin' | 'en' }> = []

  const push = (slug: string, source: 'pinyin' | 'en'): void => {
    if (slug.length > 0 && !candidates.some((item) => item.slug === slug)) {
      candidates.push({ slug, source })
    }
  }

  // 候选 1：全拼连写（中文段内音节相连，段之间与英文词以连字符分隔）
  const full = truncateSlug(
    slugifyLoose(
      tokens
        .map((token) => token.en ?? token.syllables?.join('') ?? '')
        .filter((part) => part.length > 0)
        .join('-'),
    ),
  )
  if (full.length === 0) return candidates
  push(full, baseSource)

  // 候选 2：拼音首字母（英文词保留全词）
  const initials = truncateSlug(
    slugifyLoose(
      tokens
        .map((token) => token.en ?? token.syllables?.map((syllable) => syllable[0]).join('') ?? '')
        .filter((part) => part.length > 0)
        .join('-'),
    ),
  )
  push(initials, baseSource)

  // 候选 3：英文词 + 序号（无英文词时退化为全拼 + 序号）
  const enWords = tokens.filter((token) => token.en !== undefined)
  const third =
    enWords.length > 0
      ? truncateSlug(slugifyLoose(enWords.map((token) => token.en ?? '').join('-')))
      : ''
  if (third.length > 0) {
    push(third, 'en')
  }

  // 兜底补足 3 个候选（全拼 + 递增序号）
  let sequence = 2
  while (candidates.length < 3) {
    push(truncateSlug(`${full}-${sequence}`), baseSource)
    sequence += 1
  }

  return candidates.slice(0, 3)
}

export async function suggestBlogSlugs(title: string, locale: string): Promise<SlugSuggestion[]> {
  const blog = getBlogPrisma()
  const candidates = buildSlugCandidates(title, locale)

  if (candidates.length === 0) {
    // 空结果回退：post-<yyyymmdd>
    const now = new Date()
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('')
    const fallback = `post-${date}`
    const taken = await blog.post.count({ where: { slug: fallback } })
    return [{ slug: fallback, available: taken === 0, source: 'fallback' }]
  }

  const top = candidates.slice(0, 3)
  const taken = new Set(
    (
      await blog.post.findMany({
        where: { slug: { in: top.map((item) => item.slug) } },
        select: { slug: true },
      })
    ).map((post) => post.slug),
  )
  return top.map((item) => ({
    slug: item.slug,
    available: !taken.has(item.slug),
    source: item.source,
  }))
}

/* ---------------- 发布预检（只读） ---------------- */

export interface PreflightCheck {
  id: string
  label: string
  severity: 'error' | 'warning' | 'ok'
  detail: string
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** 统计 Markdown 中 alt 缺失的图片数（![alt](url) 中 alt 为空） */
function countImagesMissingAlt(content: string): number {
  let count = 0
  for (const match of content.matchAll(/!\[([^\]]*)\]\(([^)]*)\)/g)) {
    if ((match[1] ?? '').trim().length === 0) count += 1
  }
  return count
}

/** 统计空链接数（[text]()，排除图片语法） */
function countEmptyLinks(content: string): number {
  return [...content.matchAll(/(?<!!)\[([^\]]*)\]\(\s*\)/g)].length
}

/** 检测 ATX 标题跳级（如 # 后直接 ###），返回首个跳级描述与总数 */
function detectHeadingSkips(content: string): { first: string; count: number } | null {
  let previous: number | null = null
  let first: string | null = null
  let count = 0
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^(#{1,6})\s/)
    if (match === null) continue
    const level = match[1]?.length ?? 0
    if (previous !== null && level > previous + 1) {
      count += 1
      first ??= `H${previous} → H${level}`
    }
    previous = level
  }
  return first === null ? null : { first, count }
}

/**
 * 发布预检（只读）。candidateSlug 用于「改 slug 时查重」：
 * 编辑器把打算改用的 slug 传入，预检先行校验规范与可用性，不落库。
 */
export async function runPublishPreflight(
  id: string,
  candidateSlug?: string,
): Promise<{ checks: PreflightCheck[] }> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({
    where: { id },
    include: { category: { select: { name: true } }, tags: { select: { tagId: true } } },
  })
  if (post === null) throw new NotFoundError('文章不存在')

  const checks: PreflightCheck[] = []

  // 1. 标题长度（1-120）
  const titleLength = post.title.trim().length
  checks.push({
    id: 'title',
    label: '标题长度（1-120 字符）',
    severity: titleLength >= 1 && titleLength <= 120 ? 'ok' : 'error',
    detail:
      titleLength >= 1 && titleLength <= 120
        ? `当前 ${titleLength} 字符`
        : `标题长度为 ${titleLength}，需在 1-120 之间`,
  })

  // 2. slug 规范 + 可用（改 slug 时对候选值查重）
  const effectiveSlug =
    candidateSlug !== undefined && candidateSlug.length > 0 ? candidateSlug : post.slug
  let slugCheck: PreflightCheck
  if (!SLUG_PATTERN.test(effectiveSlug)) {
    slugCheck = {
      id: 'slug',
      label: 'slug 规范与可用性',
      severity: 'error',
      detail: `slug「${effectiveSlug}」不符合小写字母/数字/连字符规范`,
    }
  } else {
    const clash = await blog.post.count({ where: { slug: effectiveSlug, NOT: { id: post.id } } })
    slugCheck = {
      id: 'slug',
      label: 'slug 规范与可用性',
      severity: clash > 0 ? 'error' : 'ok',
      detail:
        clash > 0
          ? `slug「${effectiveSlug}」已被其他文章占用`
          : effectiveSlug === post.slug
            ? `当前 ${post.slug}`
            : `候选 ${effectiveSlug} 可用`,
    }
  }
  checks.push(slugCheck)

  // 3. 描述存在且 ≥ 20 字
  const descriptionLength = post.description?.trim().length ?? 0
  checks.push({
    id: 'description',
    label: '描述（≥20 字）',
    severity: descriptionLength >= 20 ? 'ok' : 'error',
    detail:
      descriptionLength >= 20
        ? `当前 ${descriptionLength} 字`
        : descriptionLength === 0
          ? '描述未填写'
          : `描述仅 ${descriptionLength} 字，不足 20 字`,
  })

  // 4. 分类（warning）
  checks.push({
    id: 'category',
    label: '分类已设置',
    severity: post.category === null ? 'warning' : 'ok',
    detail: post.category === null ? '未设置分类' : `分类：${post.category.name}`,
  })

  // 5. 标签（warning）
  checks.push({
    id: 'tags',
    label: '标签已设置',
    severity: post.tags.length === 0 ? 'warning' : 'ok',
    detail: post.tags.length === 0 ? '未设置标签' : `已设置 ${post.tags.length} 个标签`,
  })

  // 6. SEO 标题 ≤ 60（warning）
  const seoTitleLength = post.seoTitle?.trim().length ?? 0
  checks.push({
    id: 'seo-title',
    label: 'SEO 标题（≤60 字符）',
    severity: seoTitleLength === 0 || seoTitleLength <= 60 ? 'ok' : 'warning',
    detail:
      seoTitleLength === 0
        ? '未设置（发布后回退文章标题）'
        : seoTitleLength <= 60
          ? `当前 ${seoTitleLength} 字符`
          : `SEO 标题 ${seoTitleLength} 字符，超过 60`,
  })

  // 7. SEO 描述 120-160（warning；未设置也视为 warning）
  const seoDescriptionLength = post.seoDescription?.trim().length ?? 0
  const seoDescriptionInRange = seoDescriptionLength >= 120 && seoDescriptionLength <= 160
  checks.push({
    id: 'seo-description',
    label: 'SEO 描述（120-160 字符）',
    severity: seoDescriptionLength !== 0 && seoDescriptionInRange ? 'ok' : 'warning',
    detail:
      seoDescriptionLength === 0
        ? '未设置 SEO 描述'
        : seoDescriptionInRange
          ? `当前 ${seoDescriptionLength} 字符`
          : `SEO 描述 ${seoDescriptionLength} 字符，建议 120-160`,
  })

  // 8. 正文图片 alt 缺失（warning）
  const missingAlt = countImagesMissingAlt(post.content)
  checks.push({
    id: 'image-alt',
    label: '图片 alt 完整性',
    severity: missingAlt > 0 ? 'warning' : 'ok',
    detail: missingAlt > 0 ? `${missingAlt} 张图片缺少 alt 描述` : '图片 alt 完整（或无图片）',
  })

  // 9. 空链接（error）
  const emptyLinks = countEmptyLinks(post.content)
  checks.push({
    id: 'empty-link',
    label: '无空链接',
    severity: emptyLinks > 0 ? 'error' : 'ok',
    detail: emptyLinks > 0 ? `${emptyLinks} 个空链接（[文字]() 形式）` : '无空链接',
  })

  // 10. 标题跳级（warning）
  const skips = detectHeadingSkips(post.content)
  checks.push({
    id: 'heading-level',
    label: '标题层级连续',
    severity: skips === null ? 'ok' : 'warning',
    detail: skips === null ? '标题层级连续' : `标题跳级 ${skips.count} 处（如 ${skips.first}）`,
  })

  // 11. 封面/OG（模型尚无封面/OG 字段，输出 ok 带说明）
  checks.push({
    id: 'cover-og',
    label: '封面 / OG 图',
    severity: 'ok',
    detail: '当前模型未启用封面/OG 字段（cover 关系预留），跳过检查',
  })

  return { checks }
}

/* ---------------- AI 能力状态（占位真实端点） ---------------- */

export function getBlogAiStatus(): {
  enabled: false
  capabilities: string[]
  note: string
} {
  return {
    enabled: false as const,
    // 当前这些能力位均由本地规则实现（slug 建议 / 预检 / 导入清洗），
    // 配置 AI Provider 后将切换为模型驱动并补充更多能力
    capabilities: ['slug-suggest', 'preflight', 'import-clean'],
    note: '未配置 AI Provider（当前为本地建议）',
  }
}
