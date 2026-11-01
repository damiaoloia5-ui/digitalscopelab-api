import { createHash } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import { signDslWebhook } from '../src/lib/webhook'
import { getOpenPrisma } from '../src/modules/open/open.client'
import { triggerOpenRebuild } from '../src/modules/open/open.service'
import {
  acceptOpenReceipt,
  claimOpenDeployment,
  enqueueOpenDeployment,
  listOpenDeployments,
  serializeOpenSnapshot,
} from '../src/modules/open/deployment.service'

const open = getOpenPrisma()
const app = createApp()
const secret = 'local-test-worker-secret-only-32-characters'
beforeEach(async () => {
  await open.openDeployment.deleteMany()
  await open.openArtifact.deleteMany()
  await open.openRelease.deleteMany()
  await open.openSourceFile.deleteMany()
  await open.openProject.deleteMany()
  vi.stubEnv('OPEN_BUILD_WORKER_SECRET', secret)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await open.openDeployment.deleteMany()
})

async function claimed() {
  const job = await claimOpenDeployment('local')
  expect(job).not.toBeNull()
  const { snapshot, ...identity } = job!
  expect(createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')).toBe(
    identity.contentRevision,
  )
  return identity
}
const evidence = {
  sourceCommit: 'a'.repeat(40),
  artifactHash: 'b'.repeat(64),
  releaseId: 'open-local-test',
}

describe('durable Open deployment', () => {
  it('does not rebuild on download counters changing', () => {
    const project = {
      name: 'fixture',
      totalDownloads: 2,
      releases: [{ artifacts: [{ downloadCount: 2 }] }],
    }
    const before = serializeOpenSnapshot([project])
    project.totalDownloads = 100
    project.releases[0]!.artifacts[0]!.downloadCount = 100
    expect(serializeOpenSnapshot([project])).toBe(before)
  })
  it('deduplicates unchanged content and keeps public listing free of credentials and snapshots', async () => {
    const first = await enqueueOpenDeployment('test', 'local')
    const second = await enqueueOpenDeployment('test', 'local')
    expect(second.id).toBe(first.id)
    const job = await claimed()
    expect(await claimOpenDeployment('local')).toBeNull()
    const publicRows = JSON.stringify(await listOpenDeployments())
    expect(publicRows).not.toContain(job.claimToken)
    expect(publicRows).not.toContain('snapshot')
  })
  it('requires orderly states and matching artifact evidence; duplicate verified callback is idempotent', async () => {
    const job = await claimed()
    await expect(acceptOpenReceipt({ ...job, ...evidence, status: 'VERIFIED' })).rejects.toThrow(
      '状态转换',
    )
    await acceptOpenReceipt({ ...job, ...evidence, status: 'READY' })
    await expect(
      acceptOpenReceipt({ ...job, ...evidence, artifactHash: 'c'.repeat(64), status: 'DEPLOYING' }),
    ).rejects.toThrow('工件')
    await acceptOpenReceipt({ ...job, ...evidence, status: 'DEPLOYING' })
    await acceptOpenReceipt({ ...job, ...evidence, status: 'VERIFIED' })
    expect(await acceptOpenReceipt({ ...job, ...evidence, status: 'VERIFIED' })).toEqual({
      id: job.id,
      status: 'VERIFIED',
    })
    expect(await claimOpenDeployment('local')).toBeNull()
  })
  it('rebuilds verified content manually for new source while deduplicating active work', async () => {
    const job = await claimed()
    for (const status of ['READY', 'DEPLOYING', 'VERIFIED'] as const)
      await acceptOpenReceipt({ ...job, ...evidence, status })
    expect((await enqueueOpenDeployment('content.saved', 'local')).id).toBe(job.id)
    const rebuild = await triggerOpenRebuild('admin.manual')
    expect(rebuild.id).toBeGreaterThan(job.id)
    expect(rebuild.contentRevision).toBe(job.contentRevision)
    expect(rebuild.status).toBe('QUEUED')
    expect((await triggerOpenRebuild('admin.manual')).id).toBe(rebuild.id)
    const active = await claimed()
    expect(active.id).toBe(rebuild.id)
    expect((await triggerOpenRebuild('admin.manual')).id).toBe(active.id)
    await expect(acceptOpenReceipt({ ...job, ...evidence, status: 'VERIFIED' })).rejects.toThrow(
      '新修订',
    )
  })
  it('rejects cross-environment, expired, forged and superseded receipts', async () => {
    const job = await claimed()
    await expect(
      acceptOpenReceipt({ ...job, status: 'FAILED', targetEnvironment: 'production' }),
    ).rejects.toThrow('环境')
    await expect(
      acceptOpenReceipt({ ...job, status: 'FAILED', claimToken: 'f'.repeat(64) }),
    ).rejects.toThrow('凭据')
    await open.openDeployment.update({
      where: { id: job.id },
      data: { leaseExpiresAt: new Date(0) },
    })
    await expect(acceptOpenReceipt({ ...job, status: 'FAILED' })).rejects.toThrow('过期')
    const retry = await claimed()
    expect(retry.claimToken).not.toBe(job.claimToken)
    await open.openDeployment.update({
      where: { id: retry.id },
      data: { contentRevision: 'd'.repeat(64) },
    })
    const next = await enqueueOpenDeployment('new-content', 'local')
    expect(next.id).toBeGreaterThan(retry.id)
    await expect(
      acceptOpenReceipt({ ...retry, contentRevision: 'd'.repeat(64), status: 'FAILED' }),
    ).rejects.toThrow('新修订')
  })
  it('protects worker routes with dedicated HMAC and fails malformed signatures without 500', async () => {
    const route = '/api/v1/hooks/open/worker/claim'
    expect((await request(app).post(route).send({ targetEnvironment: 'local' })).status).toBe(401)
    const raw = JSON.stringify({ targetEnvironment: 'local' })
    const stamp = String(Math.floor(Date.now() / 1000))
    const response = await request(app)
      .post(route)
      .set(signDslWebhook(secret, stamp, raw))
      .set('Content-Type', 'application/json')
      .send(raw)
    expect(response.status).toBe(200)
    expect(response.body.data.contentRevision).toMatch(/^[a-f0-9]{64}$/)
    expect(response.headers['cache-control']).toBe('no-store')
    const crossEnvironment = JSON.stringify({ targetEnvironment: 'production' })
    expect(
      (
        await request(app)
          .post(route)
          .set(signDslWebhook(secret, stamp, crossEnvironment))
          .set('Content-Type', 'application/json')
          .send(crossEnvironment)
      ).status,
    ).toBe(403)
    expect(
      (
        await request(app)
          .post(route)
          .set('X-DSL-Signature', `sha256=${'z'.repeat(64)}`)
          .set('X-DSL-Timestamp', stamp)
          .send({ targetEnvironment: 'local' })
      ).status,
    ).toBe(401)
    expect((await request(app).get('/api/v1/admin/open/deployments')).status).toBe(401)
  })
})
