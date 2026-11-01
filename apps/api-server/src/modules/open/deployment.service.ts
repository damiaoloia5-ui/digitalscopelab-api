import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { ConflictError, AuthorizationError, NotFoundError } from '../../lib/errors'
import { getOpenPrisma } from './open.client'
import { getPublishedOpenBundle } from './open.service'

export const targetSchema = z.enum(['local', 'staging', 'production'])
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const LEASE_MS = 30 * 60_000
const terminal = ['VERIFIED', 'FAILED', 'SUPERSEDED']
export const serializeOpenSnapshot = (projects: unknown[]) =>
  JSON.stringify({ projects }, (key, value: unknown) =>
    ['downloadCount', 'totalDownloads'].includes(key) ? 0 : value,
  )

export async function enqueueOpenDeployment(
  reason: string,
  target = process.env.OPEN_DEPLOY_TARGET ?? 'local',
  options: { rebuildVerified?: boolean } = {},
) {
  const targetEnvironment = targetSchema.parse(target)
  // Download counters and request time aren't content changes.
  return getOpenPrisma().$transaction(
    async (tx) => {
      const bundle = await getPublishedOpenBundle(tx)
      const snapshot = serializeOpenSnapshot(bundle.projects)
      const contentRevision = hash(snapshot)
      const latest = await tx.openDeployment.findFirst({
        where: { targetEnvironment },
        orderBy: { id: 'desc' },
      })
      if (
        latest?.contentRevision === contentRevision &&
        !['FAILED', 'SUPERSEDED'].includes(latest.status) &&
        !(options.rebuildVerified && latest.status === 'VERIFIED')
      )
        return latest
      // A deployment already switching directories must finish or expire before queuing its successor.
      if (
        latest?.status === 'DEPLOYING' &&
        latest.leaseExpiresAt !== null &&
        latest.leaseExpiresAt > new Date()
      ) {
        throw new ConflictError('已有部署正在切换，内容已保存；请待完成后重试排队')
      }
      await tx.openDeployment.updateMany({
        where: { targetEnvironment, status: { notIn: terminal } },
        data: { status: 'SUPERSEDED' },
      })
      return tx.openDeployment.create({
        data: { reason, targetEnvironment, contentRevision, snapshot },
      })
    },
    { isolationLevel: 'Serializable' },
  )
}

export async function listOpenDeployments() {
  return getOpenPrisma().openDeployment.findMany({
    orderBy: { id: 'desc' },
    take: 20,
    select: {
      id: true,
      targetEnvironment: true,
      contentRevision: true,
      status: true,
      sourceCommit: true,
      artifactHash: true,
      releaseId: true,
      error: true,
      createdAt: true,
      updatedAt: true,
      verifiedAt: true,
    },
  })
}

export async function claimOpenDeployment(target: z.infer<typeof targetSchema>) {
  await enqueueOpenDeployment('worker.reconcile', target)
  const open = getOpenPrisma()
  const latest = await open.openDeployment.findFirst({
    where: { targetEnvironment: target },
    orderBy: { id: 'desc' },
  })
  if (latest === null || terminal.includes(latest.status)) return null
  const now = new Date()
  if (latest.status !== 'QUEUED' && latest.leaseExpiresAt !== null && latest.leaseExpiresAt > now)
    return null
  const token = randomBytes(32).toString('hex')
  const claimed = await open.openDeployment.updateMany({
    where: { id: latest.id, status: latest.status, updatedAt: latest.updatedAt },
    data: {
      status: 'BUILDING',
      claimTokenHash: hash(token),
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
      sourceCommit: null,
      artifactHash: null,
      releaseId: null,
    },
  })
  if (claimed.count !== 1) return null
  return {
    id: latest.id,
    contentRevision: latest.contentRevision,
    targetEnvironment: target,
    snapshot: JSON.parse(latest.snapshot) as unknown,
    claimToken: token,
  }
}

export const receiptSchema = z.object({
  id: z.number().int().positive(),
  targetEnvironment: targetSchema,
  contentRevision: z.string().regex(/^[a-f0-9]{64}$/),
  claimToken: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['BUILDING', 'READY', 'DEPLOYING', 'VERIFIED', 'FAILED']),
  sourceCommit: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  artifactHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  releaseId: z
    .string()
    .regex(/^[a-zA-Z0-9._-]{1,100}$/)
    .optional(),
  error: z.string().max(500).optional(),
})

export async function acceptOpenReceipt(input: z.infer<typeof receiptSchema>) {
  return getOpenPrisma().$transaction(
    async (tx) => {
      const row = await tx.openDeployment.findUnique({ where: { id: input.id } })
      if (row === null) throw new NotFoundError('部署任务不存在')
      if (
        row.claimTokenHash === null ||
        !timingSafeEqual(Buffer.from(row.claimTokenHash), Buffer.from(hash(input.claimToken)))
      )
        throw new AuthorizationError('领取凭据无效')
      if (
        row.contentRevision !== input.contentRevision ||
        row.targetEnvironment !== input.targetEnvironment
      )
        throw new ConflictError('内容或环境不匹配')
      const latest = await tx.openDeployment.findFirst({
        where: { targetEnvironment: row.targetEnvironment },
        orderBy: { id: 'desc' },
      })
      if (latest?.id !== row.id || row.status === 'SUPERSEDED')
        throw new ConflictError('任务已被新修订取代')
      for (const field of ['sourceCommit', 'artifactHash', 'releaseId'] as const) {
        if (row[field] !== null && input[field] !== undefined && row[field] !== input[field])
          throw new ConflictError('工件标识不匹配')
      }
      if (row.status === input.status && terminal.includes(row.status))
        return { id: row.id, status: row.status }
      if (row.leaseExpiresAt === null || row.leaseExpiresAt <= new Date())
        throw new ConflictError('领取已过期，需重新领取')
      const next: Record<string, string[]> = {
        BUILDING: ['BUILDING', 'READY', 'FAILED'],
        READY: ['READY', 'DEPLOYING', 'FAILED'],
        DEPLOYING: ['DEPLOYING', 'VERIFIED', 'FAILED'],
      }
      if (!next[row.status]?.includes(input.status)) throw new ConflictError('非法部署状态转换')
      if (
        ['READY', 'DEPLOYING', 'VERIFIED'].includes(input.status) &&
        !(input.sourceCommit && input.artifactHash && input.releaseId)
      )
        throw new ConflictError('缺少源码或工件证据')
      const updated = await tx.openDeployment.updateMany({
        where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
        data: {
          status: input.status,
          sourceCommit: input.sourceCommit,
          artifactHash: input.artifactHash,
          releaseId: input.releaseId,
          // Freeform worker errors may contain paths/secrets; persist only a fixed public description.
          error: input.status === 'FAILED' ? '执行失败；请检查受控执行端日志' : null,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS),
          verifiedAt: input.status === 'VERIFIED' ? new Date() : null,
        },
      })
      if (updated.count !== 1) throw new ConflictError('任务被其他执行端更新')
      return { id: row.id, status: input.status }
    },
    { isolationLevel: 'Serializable' },
  )
}
