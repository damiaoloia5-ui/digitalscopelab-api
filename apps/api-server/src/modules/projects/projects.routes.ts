import { Router } from 'express'
import { z } from 'zod'

import { sendSuccess } from '../../lib/response'
import { currentUser, requireAuth } from '../../middleware/auth'
import { validate } from '../../middleware/validate'
import {
  createDiagram,
  createProject,
  deleteDiagram,
  deleteProject,
  getDiagram,
  listDiagrams,
  listProjects,
  renameProject,
  updateDiagram,
} from './projects.service'

/**
 * /api/v1/projects 与 /api/v1/diagrams —— 云端项目与图表（P9，全部需登录）。
 */

const nameSchema = z.string().trim().min(1, '名称不能为空').max(60, '名称最长 60 个字符')
const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  search: z.string().trim().max(60).optional(),
})
const createDiagramSchema = z.object({
  title: nameSchema,
  document: z.unknown(),
})
const updateDiagramSchema = z.object({
  title: nameSchema.optional(),
  document: z.unknown().optional(),
})

export const projectsRouter = Router()
projectsRouter.use(requireAuth())

projectsRouter.get('/', validate({ query: listQuerySchema }), async (req, res, next) => {
  try {
    const query = req.validated?.query as { page: number; pageSize: number; search?: string }
    const result = await listProjects({ userId: currentUser(req).id, ...query })
    sendSuccess(res, result)
  } catch (error) {
    next(error)
  }
})

projectsRouter.post(
  '/',
  validate({ body: z.object({ name: nameSchema }) }),
  async (req, res, next) => {
    try {
      const { name } = req.validated?.body as { name: string }
      const project = await createProject(currentUser(req).id, name)
      sendSuccess(res, project, { status: 201, message: '项目已创建' })
    } catch (error) {
      next(error)
    }
  },
)

projectsRouter.get('/:id/diagrams', async (req, res, next) => {
  try {
    const diagrams = await listDiagrams(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { items: diagrams })
  } catch (error) {
    next(error)
  }
})

projectsRouter.patch(
  '/:id',
  validate({ body: z.object({ name: nameSchema }) }),
  async (req, res, next) => {
    try {
      const { name } = req.validated?.body as { name: string }
      const project = await renameProject(currentUser(req).id, String(req.params.id), name)
      sendSuccess(res, project)
    } catch (error) {
      next(error)
    }
  },
)

projectsRouter.delete('/:id', async (req, res, next) => {
  try {
    await deleteProject(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { deleted: true })
  } catch (error) {
    next(error)
  }
})

projectsRouter.post(
  '/:id/diagrams',
  validate({ body: createDiagramSchema }),
  async (req, res, next) => {
    try {
      const body = req.validated?.body as { title: string; document: unknown }
      const diagram = await createDiagram(
        currentUser(req).id,
        String(req.params.id),
        body.title,
        body.document,
      )
      sendSuccess(res, diagram, { status: 201, message: '图表已保存' })
    } catch (error) {
      next(error)
    }
  },
)

export const diagramsRouter = Router()
diagramsRouter.use(requireAuth())

diagramsRouter.get('/:id', async (req, res, next) => {
  try {
    const diagram = await getDiagram(currentUser(req).id, String(req.params.id))
    sendSuccess(res, diagram)
  } catch (error) {
    next(error)
  }
})

diagramsRouter.patch('/:id', validate({ body: updateDiagramSchema }), async (req, res, next) => {
  try {
    const body = req.validated?.body as { title?: string; document?: unknown }
    const diagram = await updateDiagram(currentUser(req).id, String(req.params.id), body)
    sendSuccess(res, diagram)
  } catch (error) {
    next(error)
  }
})

diagramsRouter.delete('/:id', async (req, res, next) => {
  try {
    await deleteDiagram(currentUser(req).id, String(req.params.id))
    sendSuccess(res, { deleted: true })
  } catch (error) {
    next(error)
  }
})
