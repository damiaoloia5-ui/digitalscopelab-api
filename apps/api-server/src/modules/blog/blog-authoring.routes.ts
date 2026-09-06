import { Router } from 'express'
import busboy from 'busboy'
import { z } from 'zod'

import { PayloadTooLargeError, ValidationError } from '../../lib/errors'
import { sendSuccess } from '../../lib/response'
import { currentUser, requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import type { Request } from 'express'

import {
  getAuthoringDashboard,
  getBlogAiStatus,
  previewBlogPostWithContent,
  runPublishPreflight,
  suggestBlogSlugs,
} from './blog-authoring.service'
import {
  deleteMedia,
  listMedia,
  MEDIA_UPLOAD_LIMIT_BYTES,
  updateMedia,
  uploadMedia,
} from './media.service'
import {
  diffPostRevisions,
  getPostRevision,
  listPostRevisions,
  restorePostRevision,
} from './revision.service'
import { importFromUrl } from './url-import.service'

/**
 * /api/v1/admin/blog/*（Blog Authoring v1，Phase B-H 服务端）：
 * 写作工作台管理端点。全部 requireAdmin + no-store；
 * BLOG_DATABASE_URL 未配置时各端点返回 503（沿用 blog.routes 的模块边界）。
 */

const mediaQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  type: z.enum(['image', 'gif', 'svg']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})

const mediaUpdateSchema = z.object({
  alt: z.string().trim().max(200).nullable().optional(),
  caption: z.string().trim().max(500).nullable().optional(),
})

const previewBodySchema = z.object({
  content: z.string().max(500_000),
})

const slugSuggestQuerySchema = z.object({
  title: z.string().trim().min(1).max(200),
  locale: z.string().trim().max(10).default('zh-CN'),
})

const revisionDiffQuerySchema = z.object({
  from: z.string().trim().min(1).max(40),
  to: z.string().trim().min(1).max(40),
})

const importUrlSchema = z.object({
  url: z.string().trim().url().max(2000),
})

/** 预检可选携带候选 slug（改 slug 时先查重，不落库） */
const preflightBodySchema = z
  .object({
    slug: z.string().trim().max(200).optional(),
  })
  .default({})

export const blogAuthoringRouter = Router()
blogAuthoringRouter.use(requireAdmin())
blogAuthoringRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

/* ---------------- Dashboard / 预览 / slug 建议 ---------------- */

blogAuthoringRouter.get('/dashboard', async (_req, res, next) => {
  try {
    sendSuccess(res, await getAuthoringDashboard())
  } catch (error) {
    next(error)
  }
})

blogAuthoringRouter.get('/ai/status', (_req, res) => {
  sendSuccess(res, getBlogAiStatus())
})

blogAuthoringRouter.get(
  '/slug-suggest',
  validate({ query: slugSuggestQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.validated?.query as { title: string; locale: string }
      sendSuccess(res, { suggestions: await suggestBlogSlugs(query.title, query.locale) })
    } catch (error) {
      next(error)
    }
  },
)

blogAuthoringRouter.post(
  '/posts/:id/preview/body',
  validate({ body: previewBodySchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as { content: string }
      sendSuccess(res, await previewBlogPostWithContent(String(req.params.id), input.content))
    } catch (error) {
      next(error)
    }
  },
)

blogAuthoringRouter.post(
  '/posts/:id/preflight',
  validate({ body: preflightBodySchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as { slug?: string }
      sendSuccess(res, await runPublishPreflight(String(req.params.id), input?.slug))
    } catch (error) {
      next(error)
    }
  },
)

/* ---------------- Revision 历史 ---------------- */

blogAuthoringRouter.get('/posts/:id/revisions', async (req, res, next) => {
  try {
    sendSuccess(res, await listPostRevisions(String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

// 注意：diff 路由必须先于 /:rid 注册，避免 'diff' 被当作 revision id
blogAuthoringRouter.get(
  '/posts/:id/revisions/diff',
  validate({ query: revisionDiffQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.validated?.query as { from: string; to: string }
      sendSuccess(res, await diffPostRevisions(String(req.params.id), query.from, query.to))
    } catch (error) {
      next(error)
    }
  },
)

blogAuthoringRouter.get('/posts/:id/revisions/:rid', async (req, res, next) => {
  try {
    sendSuccess(res, await getPostRevision(String(req.params.id), String(req.params.rid)))
  } catch (error) {
    next(error)
  }
})

blogAuthoringRouter.post('/posts/:id/revisions/:rid/restore', async (req, res, next) => {
  try {
    sendSuccess(
      res,
      await restorePostRevision(currentUser(req).id, String(req.params.id), String(req.params.rid)),
    )
  } catch (error) {
    next(error)
  }
})

/* ---------------- Media 媒体库 ---------------- */

/** 解析 multipart/form-data 的 file 字段（单文件；超限/缺失转换为平台错误） */
function readMultipartFile(req: Request): Promise<{ fileName: string; data: Buffer }> {
  return new Promise((resolve, reject) => {
    const contentType = req.headers['content-type'] ?? ''
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      reject(new ValidationError('必须以 multipart/form-data 上传文件'))
      return
    }

    let parser: busboy.Busboy
    try {
      parser = busboy({
        headers: req.headers,
        limits: { fileSize: MEDIA_UPLOAD_LIMIT_BYTES, files: 2, fields: 5 },
      })
    } catch {
      reject(new ValidationError('multipart 请求头不合法'))
      return
    }

    let handled = false
    parser.on('file', (name, stream, info) => {
      if (handled || name !== 'file') {
        stream.resume()
        return
      }
      handled = true
      const chunks: Buffer[] = []
      let truncated = false
      stream.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      stream.on('limit', () => {
        truncated = true
      })
      stream.on('close', () => {
        if (truncated) {
          reject(new PayloadTooLargeError('文件超过 8MB 上限'))
          return
        }
        resolve({ fileName: info.filename, data: Buffer.concat(chunks) })
      })
      stream.on('error', () => reject(new ValidationError('文件流读取失败')))
    })
    parser.on('error', () => reject(new ValidationError('multipart 解析失败')))
    parser.on('close', () => {
      if (!handled) reject(new ValidationError('缺少 file 字段'))
    })
    req.pipe(parser)
  })
}

blogAuthoringRouter.post('/media', async (req, res, next) => {
  try {
    const file = await readMultipartFile(req)
    sendSuccess(res, await uploadMedia(currentUser(req).id, file))
  } catch (error) {
    next(error)
  }
})

blogAuthoringRouter.get('/media', validate({ query: mediaQuerySchema }), async (req, res, next) => {
  try {
    const query = req.validated?.query as Parameters<typeof listMedia>[0]
    sendSuccess(res, await listMedia(query))
  } catch (error) {
    next(error)
  }
})

blogAuthoringRouter.patch(
  '/media/:id',
  validate({ body: mediaUpdateSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateMedia>[2]
      sendSuccess(res, await updateMedia(currentUser(req).id, String(req.params.id), input))
    } catch (error) {
      next(error)
    }
  },
)

blogAuthoringRouter.delete('/media/:id', async (req, res, next) => {
  try {
    await deleteMedia(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { deleted: true })
  } catch (error) {
    next(error)
  }
})

/* ---------------- URL 导入 ---------------- */

blogAuthoringRouter.post(
  '/import/url',
  validate({ body: importUrlSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as { url: string }
      sendSuccess(res, await importFromUrl(input.url))
    } catch (error) {
      next(error)
    }
  },
)
