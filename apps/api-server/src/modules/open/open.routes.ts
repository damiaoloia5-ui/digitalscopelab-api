import { Router } from 'express'
import busboy from 'busboy'
import type { Request } from 'express'

import { getEnv } from '../../config/env'
import { AuthorizationError, NotFoundError, ValidationError } from '../../lib/errors'
import { getOpenPrisma } from './open.client'
import { listOpenDeployments } from './deployment.service'
import { isValidCmsReadToken } from '../../lib/cms-token'
import { sendSuccess } from '../../lib/response'
import { currentUser, requireAdmin } from '../../middleware/auth'
import { validate } from '../../middleware/validate'

import {
  ARTIFACT_FILENAME_PATTERN,
  artifactUploadLimitBytes,
  storeArtifactStream,
} from './artifact-storage'
import {
  attachArtifact,
  createProject,
  createRelease,
  createSourceFile,
  deleteProject,
  deleteRelease,
  deleteSourceFile,
  detachArtifact,
  getOpenOverview,
  getProject,
  getPublishedOpenBundle,
  listProjects,
  projectCreateSchema,
  projectPatchSchema,
  publishProject,
  publishRelease,
  releaseCreateSchema,
  releasePatchSchema,
  sourceFileInputSchema,
  triggerOpenRebuild,
  unpublishProject,
  unpublishRelease,
  updateProject,
  updateRelease,
  updateSourceFile,
} from './open.service'

/**
 * Open 开源台端点（ADR-030）：
 * - /api/v1/admin/open/*：管理端（requireAdmin + no-store）；
 * - /api/v1/cms/open/published：构建期公开态读取（X-CMS-Token，复用 CMS_READ_TOKEN
 *   轮换体系，与 cms/main 同约定；open 仓 provider 构建期消费）。
 * OPEN_DATABASE_URL 未配置时各端点 503，不影响 Diagram 主服务。
 */

export const openAdminRouter = Router()
openAdminRouter.use(requireAdmin())
openAdminRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

openAdminRouter.get('/overview', async (_req, res, next) => {
  try {
    sendSuccess(res, await getOpenOverview())
  } catch (error) {
    next(error)
  }
})

openAdminRouter.get('/deployments', async (_req, res, next) => {
  try {
    sendSuccess(res, { items: await listOpenDeployments() })
  } catch (error) {
    next(error)
  }
})

/* ---------------- 项目 ---------------- */

openAdminRouter.get('/projects', async (_req, res, next) => {
  try {
    sendSuccess(res, { items: await listProjects() })
  } catch (error) {
    next(error)
  }
})

openAdminRouter.post(
  '/projects',
  validate({ body: projectCreateSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof createProject>[1]
      sendSuccess(res, await createProject(currentUser(req).id, input))
    } catch (error) {
      next(error)
    }
  },
)

openAdminRouter.get('/projects/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await getProject(String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

openAdminRouter.patch(
  '/projects/:id',
  validate({ body: projectPatchSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateProject>[2]
      sendSuccess(res, await updateProject(currentUser(req).id, String(req.params.id), input))
    } catch (error) {
      next(error)
    }
  },
)

openAdminRouter.delete('/projects/:id', async (req, res, next) => {
  try {
    await deleteProject(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { deleted: true })
  } catch (error) {
    next(error)
  }
})

openAdminRouter.post('/projects/:id/publish', async (req, res, next) => {
  try {
    sendSuccess(res, await publishProject(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

openAdminRouter.post('/projects/:id/unpublish', async (req, res, next) => {
  try {
    sendSuccess(res, await unpublishProject(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

/* ---------------- 版本 ---------------- */

openAdminRouter.post(
  '/projects/:id/releases',
  validate({ body: releaseCreateSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof createRelease>[2]
      sendSuccess(res, await createRelease(currentUser(req).id, String(req.params.id), input))
    } catch (error) {
      next(error)
    }
  },
)

openAdminRouter.patch(
  '/releases/:id',
  validate({ body: releasePatchSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateRelease>[2]
      sendSuccess(res, await updateRelease(currentUser(req).id, String(req.params.id), input))
    } catch (error) {
      next(error)
    }
  },
)

openAdminRouter.delete('/releases/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await deleteRelease(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

openAdminRouter.post('/releases/:id/publish', async (req, res, next) => {
  try {
    sendSuccess(res, await publishRelease(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

openAdminRouter.post('/releases/:id/unpublish', async (req, res, next) => {
  try {
    sendSuccess(res, await unpublishRelease(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

/* ---------------- 发行包上传（multipart，busboy 流式落盘） ---------------- */

interface ArtifactUploadResult {
  filename: string
  platform: string | null
  stored: { storageKey: string; size: number; sha256: string }
}

function readArtifactUpload(
  req: Request,
  slug: string,
  version: string,
): Promise<ArtifactUploadResult> {
  return new Promise<ArtifactUploadResult>((resolve, reject) => {
    const contentType = req.headers['content-type'] ?? ''
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      reject(new ValidationError('必须以 multipart/form-data 上传文件'))
      return
    }
    let parser: busboy.Busboy
    try {
      parser = busboy({
        headers: req.headers,
        limits: { fileSize: artifactUploadLimitBytes(), files: 1, fields: 4 },
      })
    } catch {
      reject(new ValidationError('multipart 请求头不合法'))
      return
    }

    let platform: string | null = null
    let handled = false
    let settled = false
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      fn()
    }

    parser.on('field', (name, value) => {
      if (name === 'platform' && value.trim().length > 0) {
        platform = value.trim().toLowerCase()
      }
    })
    parser.on('file', (name, stream, info) => {
      if (handled || name !== 'file') {
        stream.resume()
        return
      }
      handled = true
      const filename = info.filename ?? ''
      if (!ARTIFACT_FILENAME_PATTERN.test(filename)) {
        stream.resume()
        settle(() =>
          reject(new ValidationError('filename 仅允许字母/数字/点/下划线/连字符（无路径成分）')),
        )
        return
      }
      storeArtifactStream(stream, slug, version, filename).then(
        (stored) => settle(() => resolve({ filename, platform, stored })),
        (error: unknown) => settle(() => reject(error)),
      )
    })
    parser.on('error', () => settle(() => reject(new ValidationError('multipart 解析失败'))))
    parser.on('close', () => {
      if (!settled && !handled) settle(() => reject(new ValidationError('缺少 file 字段')))
    })
    req.pipe(parser)
  })
}

openAdminRouter.post('/releases/:id/artifacts', async (req, res, next) => {
  try {
    // slug/version 需在流式落盘前定位（storageKey 组成），先查 release 归属
    const open = getOpenPrisma()
    const release = await open.openRelease.findUnique({
      where: { id: String(req.params.id) },
      include: { project: { select: { slug: true } } },
    })
    if (release === null) {
      throw new NotFoundError('版本不存在')
    }
    const { filename, platform, stored } = await readArtifactUpload(
      req,
      release.project.slug,
      release.version,
    )
    sendSuccess(
      res,
      await attachArtifact(currentUser(req).id, String(req.params.id), stored, filename, platform),
    )
  } catch (error) {
    next(error)
  }
})

openAdminRouter.delete('/artifacts/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await detachArtifact(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

/* ---------------- 源码文件 ---------------- */

openAdminRouter.post(
  '/projects/:id/source-files',
  validate({ body: sourceFileInputSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof createSourceFile>[2]
      sendSuccess(res, await createSourceFile(currentUser(req).id, String(req.params.id), input))
    } catch (error) {
      next(error)
    }
  },
)

openAdminRouter.patch(
  '/source-files/:id',
  validate({ body: sourceFileInputSchema }),
  async (req, res, next) => {
    try {
      const input = req.validated?.body as Parameters<typeof updateSourceFile>[2]
      const projectId = await updateSourceFile(currentUser(req).id, String(req.params.id), input)
      sendSuccess(res, await getProject(projectId))
    } catch (error) {
      next(error)
    }
  },
)

openAdminRouter.delete('/source-files/:id', async (req, res, next) => {
  try {
    sendSuccess(res, await deleteSourceFile(currentUser(req).id, String(req.params.id)))
  } catch (error) {
    next(error)
  }
})

/* ---------------- 手动重建 ---------------- */

openAdminRouter.post('/rebuild', async (_req, res, next) => {
  try {
    const deployment = await triggerOpenRebuild('admin.manual')
    sendSuccess(res, {
      triggered: true,
      webhookUrlConfigured: false,
      deploymentId: deployment.id,
      status: deployment.status,
    })
  } catch (error) {
    next(error)
  }
})

/* ---------------- 构建期公开态读取（X-CMS-Token） ---------------- */

export const openCmsPublicRouter = Router()

openCmsPublicRouter.get('/published', async (req, res, next) => {
  try {
    const token = req.header('X-CMS-Token')
    if (token === undefined || !isValidCmsReadToken(token, getEnv())) {
      throw new AuthorizationError('无效的 CMS 读取令牌')
    }
    const bundle = await getPublishedOpenBundle()
    res.set('Cache-Control', 'public, max-age=60')
    sendSuccess(res, { bundle, fetchedAt: new Date().toISOString() })
  } catch (error) {
    next(error)
  }
})
