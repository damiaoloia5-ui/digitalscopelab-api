import { Router } from 'express'
import { z } from 'zod'

import { sendSuccess } from '../../lib/response'
import { currentUser, requireAuth, requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import { logAdminAction } from '../admin/audit'
import {
  createAnnouncement,
  createComment,
  createGuestbookEntry,
  deleteAnnouncement,
  getActiveAnnouncement,
  listAnnouncementsForAdmin,
  listApprovedComments,
  listApprovedGuestbook,
  listCommentsForAdmin,
  listGuestbookForAdmin,
  moderateComment,
  moderateGuestbookEntry,
  replyToComment,
  replyToGuestbookEntry,
  updateAnnouncement,
} from './blog-interactivity.service'

/**
 * Blog 互动层路由（BLOG-INTERACTIVITY 2026-10-01）。
 * 公开端：评论/留言/公告（匿名+限流+审核制）；
 * 管理端：审核队列/博主回复/公告 CRUD。
 */

const nameSchema = z.string().trim().min(1).max(40)
const emailSchema = z.string().trim().max(120).optional()
const contentSchema = z.string().trim().min(1).max(500)
const commentQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
})

/* ---------------- 公开端（匿名，限流由 service 层按 IP 执行） ---------------- */

export const blogPublicInteractivityRouter = Router()

blogPublicInteractivityRouter.get('/announcements/active', async (_req, res, next) => {
  try {
    sendSuccess(res, await getActiveAnnouncement())
  } catch (error) {
    next(error)
  }
})

blogPublicInteractivityRouter.get(
  '/guestbook',
  validate({ query: commentQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.validated?.query as { page: number; pageSize: number }
      sendSuccess(res, await listApprovedGuestbook(query.page, query.pageSize))
    } catch (error) {
      next(error)
    }
  },
)

blogPublicInteractivityRouter.post(
  '/guestbook',
  validate({
    body: z.object({
      authorName: nameSchema,
      authorEmail: emailSchema,
      content: contentSchema,
    }),
  }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as {
        authorName: string
        authorEmail?: string
        content: string
      }
      const result = await createGuestbookEntry({
        ...input,
        ip: req.ip ?? '',
      })
      sendSuccess(res, { ...result, message: '留言已提交，审核通过后将展示' })
    } catch (error) {
      next(error)
    }
  },
)

/* ---------------- 管理端（ADMIN） ---------------- */

export const blogAdminInteractivityRouter = Router()
blogAdminInteractivityRouter.use(requireAuth(), requireAdmin())

/* 评论管理 */
blogAdminInteractivityRouter.get(
  '/comments',
  validate({ query: commentQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.validated?.query as {
        status?: 'PENDING' | 'APPROVED' | 'REJECTED'
        page: number
        pageSize: number
      }
      sendSuccess(res, await listCommentsForAdmin(query))
    } catch (error) {
      next(error)
    }
  },
)

blogAdminInteractivityRouter.post(
  '/comments/:id/moderate',
  validate({ body: z.object({ action: z.enum(['approve', 'reject', 'delete']) }) }),
  async (req, res, next) => {
    try {
      const { action } = req.validated?.body as { action: 'approve' | 'reject' | 'delete' }
      await moderateComment(currentUser(req).id, String(req.params.id), action)
      await logAdminAction({
        adminId: currentUser(req).id,
        product: 'blog',
        action: `blog.comment.${action}`,
        targetType: 'blog.comment',
        targetId: String(req.params.id),
      })
      sendSuccess(res, { ok: true })
    } catch (error) {
      next(error)
    }
  },
)

blogAdminInteractivityRouter.post(
  '/comments/:id/reply',
  validate({ body: z.object({ content: contentSchema }) }),
  async (req, res, next) => {
    try {
      const { content } = req.validated?.body as { content: string }
      const result = await replyToComment(currentUser(req).id, String(req.params.id), content)
      await logAdminAction({
        adminId: currentUser(req).id,
        product: 'blog',
        action: 'blog.comment.reply',
        targetType: 'blog.comment',
        targetId: String(req.params.id),
        detail: { replyId: result.id },
      })
      sendSuccess(res, result)
    } catch (error) {
      next(error)
    }
  },
)

/* 留言管理 */
blogAdminInteractivityRouter.get(
  '/guestbook',
  validate({ query: commentQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.validated?.query as {
        status?: 'PENDING' | 'APPROVED' | 'REJECTED'
        page: number
        pageSize: number
      }
      sendSuccess(res, await listGuestbookForAdmin(query))
    } catch (error) {
      next(error)
    }
  },
)

blogAdminInteractivityRouter.post(
  '/guestbook/:id/moderate',
  validate({ body: z.object({ action: z.enum(['approve', 'reject', 'delete']) }) }),
  async (req, res, next) => {
    try {
      const { action } = req.validated?.body as { action: 'approve' | 'reject' | 'delete' }
      await moderateGuestbookEntry(currentUser(req).id, String(req.params.id), action)
      await logAdminAction({
        adminId: currentUser(req).id,
        product: 'blog',
        action: `blog.guestbook.${action}`,
        targetType: 'blog.guestbook',
        targetId: String(req.params.id),
      })
      sendSuccess(res, { ok: true })
    } catch (error) {
      next(error)
    }
  },
)

blogAdminInteractivityRouter.post(
  '/guestbook/:id/reply',
  validate({ body: z.object({ content: contentSchema }) }),
  async (req, res, next) => {
    try {
      const { content } = req.validated?.body as { content: string }
      const result = await replyToGuestbookEntry(
        currentUser(req).id,
        String(req.params.id),
        content,
      )
      await logAdminAction({
        adminId: currentUser(req).id,
        product: 'blog',
        action: 'blog.guestbook.reply',
        targetType: 'blog.guestbook',
        targetId: String(req.params.id),
        detail: { replyId: result.id },
      })
      sendSuccess(res, result)
    } catch (error) {
      next(error)
    }
  },
)

/* 公告管理 */
blogAdminInteractivityRouter.get('/announcements', async (_req, res, next) => {
  try {
    sendSuccess(res, await listAnnouncementsForAdmin())
  } catch (error) {
    next(error)
  }
})

blogAdminInteractivityRouter.post(
  '/announcements',
  validate({
    body: z.object({
      title: z.string().trim().min(1).max(120),
      content: contentSchema,
      level: z.enum(['INFO', 'WARN', 'UPDATE']).optional(),
      isActive: z.boolean().optional(),
      startsAt: z.string().datetime({ offset: true }).optional(),
      endsAt: z.string().datetime({ offset: true }).nullable().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof createAnnouncement>[0]
      const result = await createAnnouncement(input)
      await logAdminAction({
        adminId: currentUser(req).id,
        product: 'blog',
        action: 'blog.announcement.create',
        targetType: 'blog.announcement',
        targetId: result.id,
        detail: { title: input.title },
      })
      sendSuccess(res, result)
    } catch (error) {
      next(error)
    }
  },
)

blogAdminInteractivityRouter.patch(
  '/announcements/:id',
  validate({
    body: z
      .object({
        title: z.string().trim().min(1).max(120).optional(),
        content: contentSchema.optional(),
        level: z.enum(['INFO', 'WARN', 'UPDATE']).optional(),
        isActive: z.boolean().optional(),
        startsAt: z.string().datetime({ offset: true }).optional(),
        endsAt: z.string().datetime({ offset: true }).nullable().optional(),
      })
      .refine((body) => Object.keys(body).length > 0, { message: '至少提供一个字段' }),
  }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateAnnouncement>[1]
      await updateAnnouncement(String(req.params.id), input)
      await logAdminAction({
        adminId: currentUser(req).id,
        product: 'blog',
        action: 'blog.announcement.update',
        targetType: 'blog.announcement',
        targetId: String(req.params.id),
      })
      sendSuccess(res, { ok: true })
    } catch (error) {
      next(error)
    }
  },
)

blogAdminInteractivityRouter.delete('/announcements/:id', async (req, res, next) => {
  try {
    await deleteAnnouncement(String(req.params.id))
    await logAdminAction({
      adminId: currentUser(req).id,
      product: 'blog',
      action: 'blog.announcement.delete',
      targetType: 'blog.announcement',
      targetId: String(req.params.id),
    })
    sendSuccess(res, { ok: true })
  } catch (error) {
    next(error)
  }
})

/* 文章级评论（公开：按 post slug 挂载到文章路由） */
export function mountPostCommentRoutes(router: Router): void {
  router.get('/posts/:slug/comments', async (req, res, next) => {
    try {
      const slug = String(req.params.slug)
      const { getBlogPrisma } = await import('./blog.client')
      const blog = getBlogPrisma()
      const post = await blog.post.findFirst({
        where: { slug, status: 'PUBLISHED' },
        select: { id: true },
      })
      if (post === null) {
        sendSuccess(res, [])
        return
      }
      sendSuccess(res, await listApprovedComments(post.id))
    } catch (error) {
      next(error)
    }
  })

  router.post(
    '/posts/:slug/comments',
    validate({
      body: z.object({
        authorName: nameSchema,
        authorEmail: emailSchema,
        content: contentSchema,
        parentCommentId: z.string().optional(),
      }),
    }),
    async (req, res, next) => {
      try {
        const slug = String(req.params.slug)
        const { getBlogPrisma } = await import('./blog.client')
        const blog = getBlogPrisma()
        const post = await blog.post.findFirst({
          where: { slug, status: 'PUBLISHED' },
          select: { id: true },
        })
        if (post === null) {
          res
            .status(404)
            .json({ success: false, error: { code: 'NOT_FOUND', message: '文章不存在' } })
          return
        }
        const input = req.validated?.body as {
          authorName: string
          authorEmail?: string
          content: string
          parentCommentId?: string
        }
        const result = await createComment({
          postId: post.id,
          ...input,
          ip: req.ip ?? '',
        })
        sendSuccess(res, { ...result, message: '评论已提交，审核通过后将展示' })
      } catch (error) {
        next(error)
      }
    },
  )
}
