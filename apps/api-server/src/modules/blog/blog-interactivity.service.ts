import { getBlogPrisma } from './blog.client'
import { ConflictError, NotFoundError, RateLimitError, ValidationError } from '../../lib/errors'

/**
 * Blog 互动层服务（BLOG-INTERACTIVITY 2026-10-01）：
 * 评论（文章级）+ 留言板（全站级）+ 公告（时间范围横幅）。
 *
 * 设计汲取（调研结论）：
 * - 两级嵌套（Reddit/OneUptime 经验：扁平表+parent 引用优于递归）
 * - 审核制（Disqus/Giscus 经验：PENDING→APPROVED/REJECTED 状态机）
 * - 匿名评论（Giscus 哲学：无需注册，昵称+邮箱即可）
 * - 限流按 IP（反垃圾最低门槛；邮件通知二期接 Resend）
 */

const COMMENT_HOURLY_LIMIT = 5
const GUESTBOOK_HOURLY_LIMIT = 3
const CONTENT_MAX = 500
const NAME_MAX = 40
const EMAIL_MAX = 120

interface CreateCommentInput {
  postId: string
  authorName: string
  authorEmail?: string
  content: string
  parentCommentId?: string
  ip?: string
}

export interface PublicComment {
  id: string
  authorName: string
  content: string
  isAdminReply: boolean
  createdAt: string
  replies: PublicComment[]
}

async function checkRateLimit(
  blog: ReturnType<typeof getBlogPrisma>,
  table: 'Comment' | 'GuestbookEntry',
  ip: string,
  limit: number,
): Promise<void> {
  if (ip.length === 0) return
  const oneHourAgo = new Date(Date.now() - 60 * 60_000)
  const count =
    table === 'Comment'
      ? await blog.comment.count({ where: { ip, createdAt: { gte: oneHourAgo } } })
      : await blog.guestbookEntry.count({ where: { ip, createdAt: { gte: oneHourAgo } } })
  if (count >= limit) {
    throw new RateLimitError('操作过于频繁，请稍后再试')
  }
}

function validateAuthor(authorName: string, authorEmail: string | undefined): void {
  if (authorName.trim().length < 1 || authorName.trim().length > NAME_MAX) {
    throw new ValidationError(`昵称需 1-${NAME_MAX} 个字符`)
  }
  if (authorEmail !== undefined && authorEmail.length > EMAIL_MAX) {
    throw new ValidationError(`邮箱最长 ${EMAIL_MAX} 个字符`)
  }
  if (
    authorEmail !== undefined &&
    authorEmail.length > 0 &&
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(authorEmail)
  ) {
    throw new ValidationError('邮箱格式不正确')
  }
}

function validateContent(content: string): void {
  if (content.trim().length < 1 || content.length > CONTENT_MAX) {
    throw new ValidationError(`内容需 1-${CONTENT_MAX} 个字符`)
  }
}

/* ---------------- 评论（文章级） ---------------- */

export async function createComment(input: CreateCommentInput): Promise<{ id: string }> {
  const blog = getBlogPrisma()

  const post = await blog.post.findFirst({
    where: { id: input.postId, status: 'PUBLISHED' },
    select: { id: true },
  })
  if (post === null) throw new NotFoundError('文章不存在或未发布')

  validateAuthor(input.authorName, input.authorEmail)
  validateContent(input.content)

  if (input.parentCommentId !== undefined) {
    const parent = await blog.comment.findFirst({
      where: { id: input.parentCommentId, postId: input.postId },
      select: { id: true, parentCommentId: true },
    })
    if (parent === null) throw new NotFoundError('被回复的评论不存在')
    // 两级嵌套：回复的回复归到顶级评论下（扁平化，Reddit 经验）
    if (parent.parentCommentId !== null) {
      throw new ValidationError('回复层级已达上限（两级）')
    }
  }

  if (input.ip !== undefined) {
    await checkRateLimit(blog, 'Comment', input.ip, COMMENT_HOURLY_LIMIT)
  }

  const comment = await blog.comment.create({
    data: {
      postId: input.postId,
      authorName: input.authorName.trim(),
      authorEmail: input.authorEmail?.trim() || null,
      content: input.content.trim(),
      parentCommentId: input.parentCommentId ?? null,
      status: 'PENDING',
      ip: input.ip ?? null,
    },
    select: { id: true },
  })
  return comment
}

export async function listApprovedComments(postId: string): Promise<PublicComment[]> {
  const blog = getBlogPrisma()
  const rows = await blog.comment.findMany({
    where: { postId, status: 'APPROVED' },
    orderBy: [{ createdAt: 'asc' }],
    select: {
      id: true,
      authorName: true,
      content: true,
      isAdminReply: true,
      createdAt: true,
      parentCommentId: true,
    },
  })

  const top: PublicComment[] = []
  const byId = new Map<string, PublicComment>()
  for (const row of rows) {
    const item: PublicComment = {
      id: row.id,
      authorName: row.authorName,
      content: row.content,
      isAdminReply: row.isAdminReply,
      createdAt: row.createdAt.toISOString(),
      replies: [],
    }
    byId.set(row.id, item)
    if (row.parentCommentId === null) top.push(item)
  }
  for (const row of rows) {
    if (row.parentCommentId !== null) {
      byId.get(row.parentCommentId)?.replies.push(byId.get(row.id)!)
    }
  }
  return top
}

/* ---------------- 留言板（全站级） ---------------- */

export interface PublicGuestbookEntry {
  id: string
  authorName: string
  content: string
  isAdminReply: boolean
  createdAt: string
}

export async function createGuestbookEntry(input: {
  authorName: string
  authorEmail?: string
  content: string
  ip?: string
}): Promise<{ id: string }> {
  const blog = getBlogPrisma()
  validateAuthor(input.authorName, input.authorEmail)
  validateContent(input.content)
  if (input.ip !== undefined) {
    await checkRateLimit(blog, 'GuestbookEntry', input.ip, GUESTBOOK_HOURLY_LIMIT)
  }
  return blog.guestbookEntry.create({
    data: {
      authorName: input.authorName.trim(),
      authorEmail: input.authorEmail?.trim() || null,
      content: input.content.trim(),
      status: 'PENDING',
      ip: input.ip ?? null,
    },
    select: { id: true },
  })
}

export async function listApprovedGuestbook(
  page: number,
  pageSize: number,
): Promise<{
  items: PublicGuestbookEntry[]
  total: number
}> {
  const blog = getBlogPrisma()
  const [rows, total] = await Promise.all([
    blog.guestbookEntry.findMany({
      where: { status: 'APPROVED' },
      orderBy: [{ createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, authorName: true, content: true, isAdminReply: true, createdAt: true },
    }),
    blog.guestbookEntry.count({ where: { status: 'APPROVED' } }),
  ])
  return {
    items: rows.map((row) => ({
      id: row.id,
      authorName: row.authorName,
      content: row.content,
      isAdminReply: row.isAdminReply,
      createdAt: row.createdAt.toISOString(),
    })),
    total,
  }
}

/* ---------------- 公告 ---------------- */

export interface PublicAnnouncement {
  id: string
  title: string
  content: string
  level: 'INFO' | 'WARN' | 'UPDATE'
  endsAt: string | null
}

export async function getActiveAnnouncement(): Promise<PublicAnnouncement | null> {
  const blog = getBlogPrisma()
  const now = new Date()
  const row = await blog.announcement.findFirst({
    where: {
      isActive: true,
      startsAt: { lte: now },
      OR: [{ endsAt: null }, { endsAt: { gte: now } }],
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, content: true, level: true, endsAt: true },
  })
  if (row === null) return null
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    level: row.level as PublicAnnouncement['level'],
    endsAt: row.endsAt?.toISOString() ?? null,
  }
}

/* ---------------- 管理端（审核 + CRUD） ---------------- */

export async function listCommentsForAdmin(query: {
  status?: 'PENDING' | 'APPROVED' | 'REJECTED'
  page: number
  pageSize: number
}) {
  const blog = getBlogPrisma()
  const where = query.status !== undefined ? { status: query.status } : {}
  const [rows, total] = await Promise.all([
    blog.comment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: { post: { select: { title: true, slug: true } } },
    }),
    blog.comment.count({ where }),
  ])
  return {
    items: rows.map((row) => ({
      id: row.id,
      postId: row.postId,
      postTitle: row.post.title,
      postSlug: row.post.slug,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      content: row.content,
      parentCommentId: row.parentCommentId,
      status: row.status,
      isAdminReply: row.isAdminReply,
      createdAt: row.createdAt.toISOString(),
    })),
    total,
  }
}

export async function moderateComment(
  adminId: string,
  commentId: string,
  action: 'approve' | 'reject' | 'delete',
): Promise<void> {
  const blog = getBlogPrisma()
  const comment = await blog.comment.findUnique({ where: { id: commentId } })
  if (comment === null) throw new NotFoundError('评论不存在')
  if (comment.isAdminReply && action === 'reject') {
    throw new ConflictError('博主回复不能被拒绝')
  }

  if (action === 'delete') {
    await blog.comment.delete({ where: { id: commentId } })
  } else {
    await blog.comment.update({
      where: { id: commentId },
      data: {
        status: action === 'approve' ? 'APPROVED' : 'REJECTED',
        approvedAt: action === 'approve' ? new Date() : null,
      },
    })
  }
  // 审计由路由层统一写入（adminId 传入此处仅预留）
  void adminId
}

export async function replyToComment(
  adminId: string,
  commentId: string,
  content: string,
): Promise<{ id: string }> {
  const blog = getBlogPrisma()
  const target = await blog.comment.findUnique({ where: { id: commentId } })
  if (target === null) throw new NotFoundError('评论不存在')
  validateContent(content)

  // 回复归到顶级评论下（两级嵌套）
  const parentId = target.parentCommentId ?? target.id
  return blog.comment.create({
    data: {
      postId: target.postId,
      authorName: '博主',
      content: content.trim(),
      parentCommentId: parentId,
      status: 'APPROVED',
      isAdminReply: true,
      approvedAt: new Date(),
    },
    select: { id: true },
  })
  void adminId
}

export async function listGuestbookForAdmin(query: {
  status?: 'PENDING' | 'APPROVED' | 'REJECTED'
  page: number
  pageSize: number
}) {
  const blog = getBlogPrisma()
  const where = query.status !== undefined ? { status: query.status } : {}
  const [rows, total] = await Promise.all([
    blog.guestbookEntry.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    blog.guestbookEntry.count({ where }),
  ])
  return {
    items: rows.map((row) => ({
      id: row.id,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      content: row.content,
      status: row.status,
      isAdminReply: row.isAdminReply,
      createdAt: row.createdAt.toISOString(),
    })),
    total,
  }
}

export async function moderateGuestbookEntry(
  adminId: string,
  entryId: string,
  action: 'approve' | 'reject' | 'delete',
): Promise<void> {
  const blog = getBlogPrisma()
  const entry = await blog.guestbookEntry.findUnique({ where: { id: entryId } })
  if (entry === null) throw new NotFoundError('留言不存在')

  if (action === 'delete') {
    await blog.guestbookEntry.delete({ where: { id: entryId } })
  } else {
    await blog.guestbookEntry.update({
      where: { id: entryId },
      data: {
        status: action === 'approve' ? 'APPROVED' : 'REJECTED',
        approvedAt: action === 'approve' ? new Date() : null,
      },
    })
  }
  void adminId
}

export async function replyToGuestbookEntry(
  adminId: string,
  entryId: string,
  content: string,
): Promise<{ id: string }> {
  const blog = getBlogPrisma()
  validateContent(content)
  return blog.guestbookEntry.create({
    data: {
      authorName: '博主',
      content: content.trim(),
      status: 'APPROVED',
      isAdminReply: true,
      approvedAt: new Date(),
    },
    select: { id: true },
  })
  void adminId
  void entryId
}

export async function listAnnouncementsForAdmin() {
  const blog = getBlogPrisma()
  const rows = await blog.announcement.findMany({ orderBy: { createdAt: 'desc' } })
  return {
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      content: row.content,
      level: row.level,
      isActive: row.isActive,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
  }
}

export interface AnnouncementInput {
  title: string
  content: string
  level?: 'INFO' | 'WARN' | 'UPDATE'
  isActive?: boolean
  startsAt?: string
  endsAt?: string | null
}

export async function createAnnouncement(input: AnnouncementInput): Promise<{ id: string }> {
  const blog = getBlogPrisma()
  if (input.title.trim().length < 1 || input.title.length > 120) {
    throw new ValidationError('标题需 1-120 个字符')
  }
  validateContent(input.content)
  return blog.announcement.create({
    data: {
      title: input.title.trim(),
      content: input.content.trim(),
      level: input.level ?? 'INFO',
      isActive: input.isActive ?? true,
      startsAt: input.startsAt !== undefined ? new Date(input.startsAt) : new Date(),
      endsAt: input.endsAt != null ? new Date(input.endsAt) : null,
    },
    select: { id: true },
  })
}

export async function updateAnnouncement(
  id: string,
  input: Partial<AnnouncementInput>,
): Promise<void> {
  const blog = getBlogPrisma()
  const existing = await blog.announcement.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('公告不存在')

  await blog.announcement.update({
    where: { id },
    data: {
      ...(input.title !== undefined ? { title: input.title.trim() } : {}),
      ...(input.content !== undefined ? { content: input.content.trim() } : {}),
      ...(input.level !== undefined ? { level: input.level } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.startsAt !== undefined ? { startsAt: new Date(input.startsAt) } : {}),
      ...(input.endsAt !== undefined
        ? { endsAt: input.endsAt != null ? new Date(input.endsAt) : null }
        : {}),
    },
  })
}

export async function deleteAnnouncement(id: string): Promise<void> {
  const blog = getBlogPrisma()
  const existing = await blog.announcement.findUnique({ where: { id } })
  if (existing === null) throw new NotFoundError('公告不存在')
  await blog.announcement.delete({ where: { id } })
}
