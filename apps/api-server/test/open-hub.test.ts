import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import path from 'node:path'

import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../src/app'
import { prisma } from '../src/lib/prisma'
import { getOpenPrisma } from '../src/modules/open/open.client'
import { buildStorageKey, artifactAbsolutePath } from '../src/modules/open/artifact-storage'
import { loginAndGetCookie, resetPlatformDatabase } from './helpers'

/**
 * Open 开源台写侧契约（ADR-030，2026-10-03）：
 * 项目/版本/发行包 CRUD、发布不变式（上架必须"有点可下"）、
 * 流式上传 sha256、公开下载计数、CMS 公开态装配过滤。
 */

const app = createApp()
const open = getOpenPrisma()

let adminCookie = ''

beforeEach(async () => {
  await resetPlatformDatabase()
  await open.openArtifact.deleteMany()
  await open.openRelease.deleteMany()
  await open.openSourceFile.deleteMany()
  await open.openProject.deleteMany()
  const cookie = await loginAndGetCookie(app, '13900002001')
  const identity = await prisma.authIdentity.findUnique({
    where: { provider_identifier: { provider: 'PHONE', identifier: '13900002001' } },
  })
  if (identity !== null) {
    await prisma.user.update({ where: { id: identity.userId }, data: { role: 'ADMIN' } })
  }
  adminCookie = cookie
})

afterAll(async () => {
  // 清理测试期间流式落盘的发行包（MEDIA_DIR 默认 data/media）
  await rm(path.resolve('data/media/open'), { recursive: true, force: true }).catch(() => undefined)
})

function projectInput(slug = 'demo-tool') {
  return {
    slug,
    name: 'Demo Tool',
    tagline: { zhCN: '演示小工具', enUS: 'A demo utility' },
    description: { zhCN: '## 介绍\n这是一个演示项目。', enUS: '' },
    tags: ['cli', 'productivity'],
    platforms: ['windows', 'cli'],
    license: 'MIT',
    repoUrl: null,
    featured: false,
    order: 0,
  }
}

async function createProject(input = projectInput()): Promise<{ id: string; slug: string }> {
  const res = await request(app)
    .post('/api/v1/admin/open/projects')
    .set('Cookie', adminCookie)
    .send(input)
  expect(res.status).toBe(200)
  return { id: res.body.data.id as string, slug: res.body.data.slug as string }
}

async function createRelease(projectId: string, version = '1.0.0'): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/admin/open/projects/${projectId}/releases`)
    .set('Cookie', adminCookie)
    .send({ version, channel: 'STABLE' })
  expect(res.status).toBe(200)
  const release = res.body.data.releases.find(
    (item: { version: string }) => item.version === version,
  )
  expect(release).toBeDefined()
  return release.id as string
}

const FILE_BYTES = Buffer.from('PK-fake-installer-bytes-0123456789')

async function uploadArtifact(
  releaseId: string,
  filename = 'demo-tool-1.0.0.zip',
): Promise<{ sha256: string }> {
  const res = await request(app)
    .post(`/api/v1/admin/open/releases/${releaseId}/artifacts`)
    .set('Cookie', adminCookie)
    .field('platform', 'windows')
    .attach('file', FILE_BYTES, { filename })
  expect(res.status).toBe(200)
  const release = res.body.data.releases.find(
    (item: { artifacts: unknown[] }) => item.artifacts.length > 0,
  )
  const artifact = release.artifacts.find(
    (item: { filename: string }) => item.filename === filename,
  )
  expect(artifact).toBeDefined()
  return { sha256: artifact.sha256 as string }
}

describe('Open 管理端：项目 CRUD 与校验', () => {
  it('非法 slug / 非 https repoUrl 被拒绝；合法输入建为 DRAFT', async () => {
    const bad = await request(app)
      .post('/api/v1/admin/open/projects')
      .set('Cookie', adminCookie)
      .send({ ...projectInput(), slug: 'Bad_Slug' })
    expect(bad.status).toBe(400)

    const badRepo = await request(app)
      .post('/api/v1/admin/open/projects')
      .set('Cookie', adminCookie)
      .send({ ...projectInput(), repoUrl: 'http://github.com/x/y' })
    expect(badRepo.status).toBe(400)

    const created = await createProject()
    expect(created.slug).toBe('demo-tool')
    const detail = await request(app)
      .get(`/api/v1/admin/open/projects/${created.id}`)
      .set('Cookie', adminCookie)
    expect(detail.status).toBe(200)
    expect(detail.body.data.status).toBe('DRAFT')
    // enUS 允许空串（内容级 locale 独立），zhCN 必填在 schema 层强制
    expect(detail.body.data.description.enUS).toBe('')
  })

  it('slug 重复 → 409', async () => {
    await createProject()
    const dup = await request(app)
      .post('/api/v1/admin/open/projects')
      .set('Cookie', adminCookie)
      .send(projectInput())
    expect(dup.status).toBe(409)
  })

  it('匿名访问管理端 → 401', async () => {
    const res = await request(app).get('/api/v1/admin/open/projects')
    expect(res.status).toBe(401)
  })

  it('源码文件：新增/更新/路径唯一', async () => {
    const project = await createProject()
    const add = await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/source-files`)
      .set('Cookie', adminCookie)
      .send({ path: 'src/main.py', language: 'python', content: 'print("hi")\n', order: 0 })
    expect(add.status).toBe(200)
    expect(add.body.data.sourceFiles).toHaveLength(1)

    const dup = await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/source-files`)
      .set('Cookie', adminCookie)
      .send({ path: 'src/main.py', language: 'python', content: 'x', order: 0 })
    expect(dup.status).toBe(409)

    const traversal = await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/source-files`)
      .set('Cookie', adminCookie)
      .send({ path: '../evil.sh', language: 'bash', content: 'x', order: 0 })
    expect(traversal.status).toBe(400)
  })
})

describe('Open 管理端：版本与发行包', () => {
  it('版本号重复 → 409；无发行包不可上架', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)
    const dup = await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/releases`)
      .set('Cookie', adminCookie)
      .send({ version: '1.0.0' })
    expect(dup.status).toBe(409)

    const publishEmpty = await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/publish`)
      .set('Cookie', adminCookie)
    expect(publishEmpty.status).toBe(400)

    await uploadArtifact(releaseId)
    const publish = await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/publish`)
      .set('Cookie', adminCookie)
    expect(publish.status).toBe(200)
  })

  it('上传流式计算 sha256；同版本同名 → 409；穿越文件名守卫', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)

    const { sha256 } = await uploadArtifact(releaseId)
    expect(sha256).toBe(createHash('sha256').update(FILE_BYTES).digest('hex'))

    const dup = await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/artifacts`)
      .set('Cookie', adminCookie)
      .attach('file', FILE_BYTES, { filename: 'demo-tool-1.0.0.zip' })
    expect(dup.status).toBe(409)

    // 穿越文件名守卫（multipart 客户端会规范化 basename，故直测存储键构造）：
    // buildStorageKey 是 filename 进入 storageKey/磁盘路径前的唯一构造点
    expect(() => buildStorageKey('demo-tool', '1.0.0', '../evil.zip')).toThrow()
    expect(() => buildStorageKey('demo-tool', '1.0.0', 'a/b.zip')).toThrow()
    expect(buildStorageKey('demo-tool', '1.0.0', 'demo-tool-1.0.0.zip')).toBe(
      'open/demo-tool/1.0.0/demo-tool-1.0.0.zip',
    )

    // 磁盘布局契约：storageKey 自带 open/ 前缀——绝对路径只允许一层 open/
    //（曾因双层 open/open 与 nginx /_open_dl/ alias 错位致生产 /dl/ 404）
    const absolute = artifactAbsolutePath('open/demo-tool/1.0.0/demo-tool-1.0.0.zip')
    expect(absolute).toBe(
      path.resolve('data/media/open/demo-tool/1.0.0/demo-tool-1.0.0.zip'),
    )
    expect(absolute).not.toContain(`open${path.sep}open${path.sep}`)
  })
})

describe('Open 发布不变式与公开装配', () => {
  it('项目上架要求已有可下载版本；CMS 快照只含公开态', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)

    // 无已上架版本 → 拒绝
    const early = await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/publish`)
      .set('Cookie', adminCookie)
    expect(early.status).toBe(400)

    await uploadArtifact(releaseId)
    await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    const publish = await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/publish`)
      .set('Cookie', adminCookie)
    expect(publish.status).toBe(200)
    expect(publish.body.data.status).toBe('PUBLISHED')

    // 追加一个 DRAFT 版本（不公开）
    await createRelease(project.id, '0.9.0-beta.1')

    // CMS 快照：需令牌（缺失/无效 = AuthorizationError 403，与 cms/main 同语义）；
    // 只含 PUBLISHED 项目与版本；内部 id 不出公开面
    const noToken = await request(app).get('/api/v1/cms/open/published')
    expect(noToken.status).toBe(403)

    const cms = await request(app)
      .get('/api/v1/cms/open/published')
      .set('X-CMS-Token', 'dev-cms-read-token')
    expect(cms.status).toBe(200)
    const projects = cms.body.data.bundle.projects
    expect(projects).toHaveLength(1)
    expect(projects[0].slug).toBe('demo-tool')
    expect(projects[0].releases).toHaveLength(1)
    expect(projects[0].releases[0].version).toBe('1.0.0')
    expect(projects[0].id).toBeUndefined()
    expect(projects[0].releases[0].artifacts[0].sha256).toBe(
      createHash('sha256').update(FILE_BYTES).digest('hex'),
    )

    // 下架项目 → 快照即时消失
    await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/unpublish`)
      .set('Cookie', adminCookie)
      .expect(200)
    const cmsAfter = await request(app)
      .get('/api/v1/cms/open/published')
      .set('X-CMS-Token', 'dev-cms-read-token')
    expect(cmsAfter.body.data.bundle.projects).toHaveLength(0)
  })
})

describe('Open 公开下载', () => {
  it('未公开 404；公开后可下、内容一致且计数自增；越权参数 404', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)
    await uploadArtifact(releaseId)

    // DRAFT 阶段不可下载
    const early = await request(app).get('/api/v1/open/dl/demo-tool/1.0.0/demo-tool-1.0.0.zip')
    expect(early.status).toBe(404)

    await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)

    // 二进制响应需自定义 parser（superagent 默认只解析 text/json）
    const dl = await request(app)
      .get('/api/v1/open/dl/demo-tool/1.0.0/demo-tool-1.0.0.zip')
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => callback(null, Buffer.concat(chunks)))
      })
    expect(dl.status).toBe(200)
    const received = dl.body as Buffer
    expect(createHash('sha256').update(received).digest('hex')).toBe(
      createHash('sha256').update(FILE_BYTES).digest('hex'),
    )

    // 非法参数（路径注入）不进入任何文件解析
    const evil = await request(app).get('/api/v1/open/dl/demo-tool/1.0.0/..%2Fevil.zip')
    expect(evil.status).toBe(404)

    // 计数已自增（fire-and-forget：轮询小等待）
    await new Promise((resolve) => setTimeout(resolve, 300))
    const cms = await request(app)
      .get('/api/v1/cms/open/published')
      .set('X-CMS-Token', 'dev-cms-read-token')
    const published = cms.body.data.bundle.projects[0]
    expect(published.totalDownloads).toBe(1)
  })
})

describe('Open 不变式回归（ADR-030 复查修复）', () => {
  it('slug 稳定性：有版本后禁止改名；空项目允许', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)

    const blocked = await request(app)
      .patch(`/api/v1/admin/open/projects/${project.id}`)
      .set('Cookie', adminCookie)
      .send({ slug: 'renamed-tool' })
    expect(blocked.status).toBe(409)

    await open.openRelease.delete({ where: { id: releaseId } })
    const allowed = await request(app)
      .patch(`/api/v1/admin/open/projects/${project.id}`)
      .set('Cookie', adminCookie)
      .send({ slug: 'renamed-tool' })
    expect(allowed.status).toBe(200)
    expect(allowed.body.data.slug).toBe('renamed-tool')
  })

  it('「有点可下」：已上架项目不可下架/删除最后一个可下版本', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)
    await uploadArtifact(releaseId)
    await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)

    // 唯一可下版本：下架 → 409；删除 → 409
    const unpublish = await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/unpublish`)
      .set('Cookie', adminCookie)
    expect(unpublish.status).toBe(409)
    const remove = await request(app)
      .delete(`/api/v1/admin/open/releases/${releaseId}`)
      .set('Cookie', adminCookie)
    expect(remove.status).toBe(409)

    // 删除其唯一发行包 → 同样 409
    const artifactId = (await open.openArtifact.findFirst({ where: { releaseId } }))?.id
    expect(artifactId).toBeDefined()
    const detach = await request(app)
      .delete(`/api/v1/admin/open/artifacts/${artifactId}`)
      .set('Cookie', adminCookie)
    expect(detach.status).toBe(409)

    // 先下架项目 → 版本下架即放行（显式整店关闭不受限）
    await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/unpublish`)
      .set('Cookie', adminCookie)
      .expect(200)
    const nowAllowed = await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/unpublish`)
      .set('Cookie', adminCookie)
    expect(nowAllowed.status).toBe(200)

    // 多版本场景：删掉一个仍有另一个可下 → 放行
    const project2 = await createProject(projectInput('multi-tool'))
    const r1 = await createRelease(project2.id, '1.0.0')
    const r2 = await createRelease(project2.id, '2.0.0')
    await uploadArtifact(r1, 'multi-tool-1.0.0.zip')
    await uploadArtifact(r2, 'multi-tool-2.0.0.zip')
    await request(app)
      .post(`/api/v1/admin/open/releases/${r1}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    await request(app)
      .post(`/api/v1/admin/open/releases/${r2}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    await request(app)
      .post(`/api/v1/admin/open/projects/${project2.id}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    const keepOne = await request(app)
      .post(`/api/v1/admin/open/releases/${r1}/unpublish`)
      .set('Cookie', adminCookie)
    expect(keepOne.status).toBe(200)
  })

  it('公开装配纵深防御：无可下版本的项目不进 bundle（直改 DB 模拟异常态）', async () => {
    const project = await createProject()
    const releaseId = await createRelease(project.id)
    await uploadArtifact(releaseId)
    await request(app)
      .post(`/api/v1/admin/open/releases/${releaseId}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)
    await request(app)
      .post(`/api/v1/admin/open/projects/${project.id}/publish`)
      .set('Cookie', adminCookie)
      .expect(200)

    // 绕过 API 直接把版本置 DRAFT（模拟历史/异常数据）→ 项目不出公开面
    await open.openRelease.update({ where: { id: releaseId }, data: { status: 'DRAFT' } })
    const cms = await request(app)
      .get('/api/v1/cms/open/published')
      .set('X-CMS-Token', 'dev-cms-read-token')
    expect(cms.body.data.bundle.projects).toHaveLength(0)
  })
})
