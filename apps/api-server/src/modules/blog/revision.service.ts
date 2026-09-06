import type { BlogPostDetail } from '@digitalscopelab/types'

import { NotFoundError } from '../../lib/errors'

import { logAdminAction } from '../admin/audit'
import { getBlogPrisma } from './blog.client'
import { getBlogPost } from './blog.service'

/**
 * Blog Authoring v1：Revision 历史服务。
 *
 * - 历史条目（autosave / manual / publish-snapshot / restore）只读列表与详情；
 * - restore：恢复为**草稿工作副本**——只更新工作内容并写 note='restore' 快照，
 *   不改变线上发布状态（PUBLISHED 保持 PUBLISHED）；
 * - diff：自实现 LCS 行级 diff（无外部依赖），上下文 3 行。
 */

export interface RevisionListItem {
  id: string
  note: string
  createdAt: string
  contentLength: number
  contentHead: string
}

export interface RevisionDetail {
  id: string
  note: string
  createdAt: string
  content: string
}

export interface RevisionDiffEnd {
  id: string
  note: string
  createdAt: string
  contentLength: number
}

export interface RevisionDiffLine {
  type: 'add' | 'del' | 'ctx'
  fromLine: number | null
  toLine: number | null
  text: string
}

export interface RevisionDiffData {
  from: RevisionDiffEnd
  to: RevisionDiffEnd
  diff: RevisionDiffLine[]
}

const REVISION_LIST_LIMIT = 50
/** diff 上下文行数（unified diff 语义） */
const DIFF_CONTEXT_LINES = 3
/** LCS DP 规模上限（m*n），超过则退化为整段替换，避免大文档内存/耗时失控 */
const DIFF_DP_CELL_LIMIT = 4_000_000

function noteOf(note: string | null): string {
  return note ?? 'manual'
}

async function requireRevision(postId: string, revisionId: string) {
  const revision = await getBlogPrisma().revision.findFirst({
    where: { id: revisionId, postId },
  })
  if (revision === null) throw new NotFoundError('Revision 不存在')
  return revision
}

export async function listPostRevisions(postId: string): Promise<{ items: RevisionListItem[] }> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({ where: { id: postId }, select: { id: true } })
  if (post === null) throw new NotFoundError('文章不存在')

  const revisions = await blog.revision.findMany({
    where: { postId },
    orderBy: { createdAt: 'desc' },
    take: REVISION_LIST_LIMIT,
  })
  return {
    items: revisions.map((revision) => ({
      id: revision.id,
      note: noteOf(revision.note),
      createdAt: revision.createdAt.toISOString(),
      contentLength: revision.content.length,
      contentHead: revision.content.slice(0, 120),
    })),
  }
}

export async function getPostRevision(postId: string, revisionId: string): Promise<RevisionDetail> {
  const revision = await requireRevision(postId, revisionId)
  return {
    id: revision.id,
    note: noteOf(revision.note),
    createdAt: revision.createdAt.toISOString(),
    content: revision.content,
  }
}

/**
 * 恢复为草稿工作副本：仅更新文章 content（editAt 刷新），状态保持当前值不变
 * （PUBLISHED 不改线上状态），并写一条 note='restore' 的 Revision + 审计。
 */
export async function restorePostRevision(
  adminId: string,
  postId: string,
  revisionId: string,
): Promise<BlogPostDetail> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({ where: { id: postId }, select: { id: true } })
  if (post === null) throw new NotFoundError('文章不存在')
  const revision = await requireRevision(postId, revisionId)

  await blog.post.update({
    where: { id: postId },
    data: { content: revision.content, editAt: new Date() },
  })
  await blog.revision.create({
    data: { postId, content: revision.content, note: 'restore' },
  })
  await logAdminAction({
    adminId,
    product: 'blog',
    action: 'blog.post.restore',
    targetType: 'blog.post',
    targetId: postId,
    detail: { revisionId, note: noteOf(revision.note) },
  })
  return getBlogPost(postId)
}

export async function diffPostRevisions(
  postId: string,
  fromRevisionId: string,
  toRevisionId: string,
): Promise<RevisionDiffData> {
  const blog = getBlogPrisma()
  const post = await blog.post.findUnique({ where: { id: postId }, select: { id: true } })
  if (post === null) throw new NotFoundError('文章不存在')

  const [from, to] = await Promise.all([
    blog.revision.findFirst({ where: { id: fromRevisionId, postId } }),
    blog.revision.findFirst({ where: { id: toRevisionId, postId } }),
  ])
  if (from === null || to === null) throw new NotFoundError('Revision 不存在')

  return {
    from: {
      id: from.id,
      note: noteOf(from.note),
      createdAt: from.createdAt.toISOString(),
      contentLength: from.content.length,
    },
    to: {
      id: to.id,
      note: noteOf(to.note),
      createdAt: to.createdAt.toISOString(),
      contentLength: to.content.length,
    },
    diff: diffContents(from.content, to.content),
  }
}

/* ---------------- 自实现 LCS 行级 diff ---------------- */

interface RawDiffOp {
  type: 'add' | 'del' | 'ctx'
  text: string
  fromIndex: number // 在旧内容中的行号（add 为 -1）
  toIndex: number // 在新内容中的行号（del 为 -1）
}

function splitLines(content: string): string[] {
  return content.replace(/\r\n/g, '\n').split('\n')
}

/** 计算行级编辑脚本：先裁剪公共前后缀，剩余段做 LCS DP */
function computeOps(oldLines: string[], newLines: string[]): RawDiffOp[] {
  // 公共前缀
  let start = 0
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1
  }
  // 公共后缀
  let endOld = oldLines.length
  let endNew = newLines.length
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
    endOld -= 1
    endNew -= 1
  }

  const ops: RawDiffOp[] = []
  for (let index = 0; index < start; index += 1) {
    ops.push({ type: 'ctx', text: oldLines[index] ?? '', fromIndex: index, toIndex: index })
  }

  const midOld = oldLines.slice(start, endOld)
  const midNew = newLines.slice(start, endNew)
  ops.push(...lcsOps(midOld, midNew, start))

  for (let index = endOld; index < oldLines.length; index += 1) {
    ops.push({
      type: 'ctx',
      text: oldLines[index] ?? '',
      fromIndex: index,
      toIndex: index - (endOld - endNew) >= 0 ? index - (endOld - endNew) : -1,
    })
  }
  return ops
}

/** 对已裁剪的中段做 LCS；规模超限时退化为整段 del+add（保正确性，放弃最小编辑） */
function lcsOps(a: string[], b: string[], offset: number): RawDiffOp[] {
  if (a.length === 0 && b.length === 0) return []
  if (a.length * b.length > DIFF_DP_CELL_LIMIT) {
    const ops: RawDiffOp[] = []
    a.forEach((text, index) =>
      ops.push({ type: 'del', text, fromIndex: offset + index, toIndex: -1 }),
    )
    b.forEach((text, index) =>
      ops.push({ type: 'add', text, fromIndex: -1, toIndex: offset + index }),
    )
    return ops
  }

  const m = a.length
  const n = b.length
  // dp[i][j] = a[i:] 与 b[j:] 的 LCS 长度（行优先压缩存储）
  const dp = new Int32Array((m + 1) * (n + 1))
  const cell = (index: number): number => dp[index] ?? 0
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * (n + 1) + j] =
        a[i] === b[j]
          ? cell((i + 1) * (n + 1) + (j + 1)) + 1
          : Math.max(cell((i + 1) * (n + 1) + j), cell(i * (n + 1) + (j + 1)))
    }
  }

  const ops: RawDiffOp[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ type: 'ctx', text: a[i] ?? '', fromIndex: offset + i, toIndex: offset + j })
      i += 1
      j += 1
    } else if (cell((i + 1) * (n + 1) + j) >= cell(i * (n + 1) + (j + 1))) {
      ops.push({ type: 'del', text: a[i] ?? '', fromIndex: offset + i, toIndex: -1 })
      i += 1
    } else {
      ops.push({ type: 'add', text: b[j] ?? '', fromIndex: -1, toIndex: offset + j })
      j += 1
    }
  }
  while (i < m) {
    ops.push({ type: 'del', text: a[i] ?? '', fromIndex: offset + i, toIndex: -1 })
    i += 1
  }
  while (j < n) {
    ops.push({ type: 'add', text: b[j] ?? '', fromIndex: -1, toIndex: offset + j })
    j += 1
  }
  return ops
}

/** 仅保留变更块及其前后 DIFF_CONTEXT_LINES 行上下文（unified diff 语义） */
function applyContext(ops: RawDiffOp[]): RawDiffOp[] {
  const changeIndices = ops
    .map((op, index) => (op.type === 'ctx' ? -1 : index))
    .filter((index) => index >= 0)
  if (changeIndices.length === 0) return ops

  const keep = new Set<number>()
  for (const index of changeIndices) {
    const from = Math.max(0, index - DIFF_CONTEXT_LINES)
    const to = Math.min(ops.length - 1, index + DIFF_CONTEXT_LINES)
    for (let cursor = from; cursor <= to; cursor += 1) keep.add(cursor)
  }
  return ops.filter((_op, index) => keep.has(index))
}

export function diffContents(fromContent: string, toContent: string): RevisionDiffLine[] {
  const ops = applyContext(computeOps(splitLines(fromContent), splitLines(toContent)))
  return ops.map((op) => ({
    type: op.type,
    fromLine: op.fromIndex >= 0 ? op.fromIndex + 1 : null, // 1 起始行号
    toLine: op.toIndex >= 0 ? op.toIndex + 1 : null,
    text: op.text,
  }))
}
