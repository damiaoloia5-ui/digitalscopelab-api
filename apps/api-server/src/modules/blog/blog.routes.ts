import { Router } from 'express'
import { z } from 'zod'

import { sendSuccess } from '../../lib/response'
import { currentUser, requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import {
  createBlogPost,
  createBlogPostTranslation,
  createBlogSeries,
  createBlogTag,
  getBlogOverview,
  getBlogPost,
  previewBlogPost,
  listBlogPosts,
  listBlogSeries,
  listBlogTaxonomy,
  mergeBlogTags,
  publishBlogPost,
  publishDueScheduledPosts,
  scheduleBlogPost,
  unpublishBlogPost,
  updateBlogPost,
  updateBlogSeries,
  updateBlogTaxonomy,
} from './blog.service'

/**
 * /api/v1/admin/blog/*（Ecosystem v1 / Phase 3，ADR-022）：
 * Blog CMS 写侧管理端点。全部 requireAdmin + no-store；
 * BLOG_DATABASE_URL 未配置时各端点返回 503（服务未配置），不影响 Diagram 主服务。
 */

const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})
const postQuerySchema = pageQuerySchema.extend({
  status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED']).optional(),
  kind: z.enum(['ARTICLE', 'NOTE', 'DEVLOG']).optional(),
  locale: z.string().trim().max(10).optional(),
  q: z.string().trim().max(80).optional(),
})

const postCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(200).optional(),
  kind: z.enum(['ARTICLE', 'NOTE', 'DEVLOG']).optional(),
  locale: z.string().trim().max(10).optional(),
  description: z.string().max(500).nullable().optional(),
  content: z.string().max(500_000).optional(),
  categoryName: z.string().trim().max(60).nullable().optional(),
  tagNames: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  seriesSlug: z.string().trim().max(200).nullable().optional(),
  seriesOrder: z.number().int().min(1).max(999).nullable().optional(),
  featured: z.boolean().optional(),
  pinned: z.boolean().optional(),
  version: z.string().trim().max(40).nullable().optional(),
  milestone: z.string().trim().max(80).nullable().optional(),
  releaseUrl: z.string().trim().url().max(500).nullable().optional(),
  seoTitle: z.string().trim().max(200).nullable().optional(),
  seoDescription: z.string().max(500).nullable().optional(),
})

const postUpdateSchema = postCreateSchema.partial().extend({
  /** 乐观锁（Blog Authoring v1）：客户端持有的 updatedAt（ISO），不匹配时 409 */
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
})

const seriesCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
  total: z.number().int().min(0).max(999).optional(),
})
const seriesUpdateSchema = seriesCreateSchema.partial()

const taxonomyUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(500).nullable().optional(),
  order: z.number().int().min(0).max(999).optional(),
})

const tagCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500).nullable().optional(),
})

const tagMergeSchema = z.object({
  fromId: z.string().trim().min(1).max(40),
  toId: z.string().trim().min(1).max(40),
})

export const blogAdminRouter = Router()
blogAdminRouter.use(requireAdmin())
blogAdminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

blogAdminRouter.get('/overview', async (_req, res, next) => {
  try {
    sendSuccess(res, await getBlogOverview())
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.get('/posts', validate({ query: postQuerySchema }), async (req, res, next) => {
  try {
    const query = req.validated?.query as {
      page: number
      pageSize: number
      status?: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED'
      kind?: 'ARTICLE' | 'NOTE' | 'DEVLOG'
      locale?: string
      q?: string
    }
    sendSuccess(res, await listBlogPosts(query))
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.post('/posts', validate({ body: postCreateSchema }), async (req, res, next) => {
  try {
    const input = req.validated?.body as Parameters<typeof createBlogPost>[1]
    sendSuccess(res, await createBlogPost(currentUser(req).id, input))
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.get('/posts/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await getBlogPost(String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.patch(
  '/posts/:id',
  validate({ body: postUpdateSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateBlogPost>[2]
      sendSuccess(res, await updateBlogPost(currentUser(req).id, String(req.params.id), input))
    } catch (error) {
      next(error)
    }
  },
)

// BLOG-TRANSLATION：为文章创建对侧语言译稿（DRAFT，同 slug 同组；人工翻译后发布）
blogAdminRouter.post('/posts/:id/translations', async (req, res, next) => {
  try {
    const body = req.body as { targetLocale?: unknown } | undefined
    sendSuccess(
      res,
      await createBlogPostTranslation(
        currentUser(req).id,
        String(req.params.id),
        typeof body?.targetLocale === 'string' ? body.targetLocale : 'en-US',
      ),
    )
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.post('/posts/:id/publish', async (req, res, next) => {
  try {
    sendSuccess(res, await publishBlogPost(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

/* 定时发布（ADMIN-V2 #3 P0）：schedule 设未来时间；publish-due 扫描到期 */
blogAdminRouter.post(
  '/posts/:id/schedule',
  validate({ body: z.object({ scheduledAt: z.string().datetime({ offset: true }) }) }),
  async (req, res, next) => {
    try {
      const { scheduledAt } = req.validated?.body as { scheduledAt: string }
      sendSuccess(
        res,
        await scheduleBlogPost(currentUser(req).id, String(req.params.id), new Date(scheduledAt)),
      )
    } catch (error) {
      next(error)
    }
  },
)

blogAdminRouter.post('/posts/publish-due', async (req, res, next) => {
  try {
    const count = await publishDueScheduledPosts(currentUser(req).id)
    sendSuccess(res, { published: count })
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.get('/posts/:id/preview', async (req, res, next) => {
  try {
    sendSuccess(res, await previewBlogPost(String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.post('/posts/:id/unpublish', async (req, res, next) => {
  try {
    sendSuccess(res, await unpublishBlogPost(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.get('/series', async (_req, res, next) => {
  try {
    sendSuccess(res, { items: await listBlogSeries() })
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.post('/series', validate({ body: seriesCreateSchema }), async (req, res, next) => {
  try {
    const input = req.validated?.body as Parameters<typeof createBlogSeries>[1]
    await createBlogSeries(currentUser(req).id, input)
    sendSuccess(res, { items: await listBlogSeries() })
  } catch (error) {
    next(error)
  }
})

blogAdminRouter.patch(
  '/series/:id',
  validate({ body: seriesUpdateSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateBlogSeries>[2]
      await updateBlogSeries(currentUser(req).id, String(req.params.id), input)
      sendSuccess(res, { items: await listBlogSeries() })
    } catch (error) {
      next(error)
    }
  },
)

blogAdminRouter.get('/taxonomy', async (_req, res, next) => {
  try {
    sendSuccess(res, await listBlogTaxonomy())
  } catch (error) {
    next(error)
  }
})

// Blog Authoring v1 Phase H：标签显式创建（须先于 PATCH /:kind/:id 注册，路径不冲突）
blogAdminRouter.post(
  '/taxonomy/tags',
  validate({ body: tagCreateSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as { name: string; description?: string | null }
      await createBlogTag(currentUser(req).id, input)
      sendSuccess(res, await listBlogTaxonomy())
    } catch (error) {
      next(error)
    }
  },
)

// Blog Authoring v1 Phase H：标签合并（事务迁移引用 + 删除源标签）
blogAdminRouter.post(
  '/taxonomy/tags/merge',
  validate({ body: tagMergeSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as { fromId: string; toId: string }
      const result = await mergeBlogTags(currentUser(req).id, input)
      sendSuccess(res, { ...result, taxonomy: await listBlogTaxonomy() })
    } catch (error) {
      next(error)
    }
  },
)

blogAdminRouter.patch(
  '/taxonomy/:kind/:id',
  validate({ body: taxonomyUpdateSchema }),
  async (req, res, next) => {
    try {
      const kind =
        req.params.kind === 'category' || req.params.kind === 'tag' ? req.params.kind : null
      if (kind === null) {
        res.status(404)
        return
      }
      const input = req.validated?.body as Parameters<typeof updateBlogTaxonomy>[3]
      await updateBlogTaxonomy(currentUser(req).id, kind, String(req.params.id), input)
      sendSuccess(res, await listBlogTaxonomy())
    } catch (error) {
      next(error)
    }
  },
)
