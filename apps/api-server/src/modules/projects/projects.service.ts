import { deserializeDocument, serializeDocument } from '@digitalscopelab/diagram-core'

import { documentWriteFields, openStoredDocument } from '../../lib/document-crypto'
import { prisma } from '../../lib/prisma'
import { NotFoundError, ValidationError } from '../../lib/errors'

/**
 * 云端项目与图表领域服务（P9）。
 *
 * - 所有权：非本人的资源一律按"不存在"处理（404，不泄露存在性）；
 * - 软删除：deletedAt 标记，列表默认过滤；
 * - 文档：写入与读出都经过 diagram-core 反序列化（迁移 + 校验），非法结构在边界拒绝。
 */

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024 // 2 MiB（UTF-8 字节），HTTP body 上限 3mb 略大于此

export interface ProjectSummary {
  id: string
  name: string
  description: string | null
  diagramCount: number
  createdAt: string
  updatedAt: string
}

export interface DiagramSummary {
  id: string
  projectId: string
  type: string
  title: string
  version: number
  createdAt: string
  updatedAt: string
}

export interface DiagramDetail extends DiagramSummary {
  document: unknown
}

export interface ListProjectsInput {
  userId: string
  page: number
  pageSize: number
  search?: string
}

export async function listProjects(input: ListProjectsInput) {
  const where = {
    userId: input.userId,
    deletedAt: null,
    ...(input.search !== undefined && input.search.length > 0
      ? { name: { contains: input.search } }
      : {}),
  }

  const [records, total] = await Promise.all([
    prisma.project.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      include: { _count: { select: { diagrams: { where: { deletedAt: null } } } } },
    }),
    prisma.project.count({ where }),
  ])

  return {
    items: records.map(toProjectSummary),
    total,
    page: input.page,
    pageSize: input.pageSize,
  }
}

export async function createProject(userId: string, name: string): Promise<ProjectSummary> {
  const project = await prisma.project.create({
    data: { userId, name },
    include: { _count: { select: { diagrams: { where: { deletedAt: null } } } } },
  })
  return toProjectSummary(project)
}

export async function getOwnedProject(userId: string, projectId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    include: { _count: { select: { diagrams: { where: { deletedAt: null } } } } },
  })
  if (project === null || project.userId !== userId) throw new NotFoundError('项目不存在')
  return project
}

export async function renameProject(
  userId: string,
  projectId: string,
  name: string,
): Promise<ProjectSummary> {
  const project = await getOwnedProject(userId, projectId)
  const updated = await prisma.project.update({
    where: { id: project.id },
    data: { name },
    include: { _count: { select: { diagrams: { where: { deletedAt: null } } } } },
  })
  return toProjectSummary(updated)
}

export async function deleteProject(userId: string, projectId: string): Promise<void> {
  const project = await getOwnedProject(userId, projectId)
  const now = new Date()
  await prisma.$transaction([
    prisma.diagram.updateMany({
      where: { projectId: project.id, deletedAt: null },
      data: { deletedAt: now },
    }),
    prisma.project.update({ where: { id: project.id }, data: { deletedAt: now } }),
  ])
}

export async function listDiagrams(userId: string, projectId: string): Promise<DiagramSummary[]> {
  const project = await getOwnedProject(userId, projectId)
  const diagrams = await prisma.diagram.findMany({
    where: { projectId: project.id, deletedAt: null },
    orderBy: { updatedAt: 'desc' },
  })
  return diagrams.map(toDiagramSummary)
}

export async function createDiagram(
  userId: string,
  projectId: string,
  title: string,
  document: unknown,
): Promise<DiagramDetail> {
  const project = await getOwnedProject(userId, projectId)
  const parsed = validateDocumentPayload(document)

  const diagram = await prisma.diagram.create({
    data: {
      projectId: project.id,
      type: parsed.type,
      title,
      ...documentWriteFields(serializeDocument(parsed)),
      version: parsed.version,
    },
  })
  return { ...toDiagramSummary(diagram), document: parsed }
}

/** 云端读取路径：反序列化（校验 + 旧版本迁移）。损坏数据返回明确错误而非任意 JSON。 */
function readStoredDocument(stored: string): unknown {
  try {
    return deserializeDocument(stored)
  } catch (error) {
    throw new ValidationError(
      `图表数据无法解析（可能已损坏或来自更高版本）：${error instanceof Error ? error.message.split('\n')[0] : '结构非法'}`,
    )
  }
}

/** 双读（Phase 6.1）：encDocument 优先（解密），否则 legacy document */
function readDiagramDocument(row: {
  document: string
  encDocument: string | null
  documentEncryptedAt: Date | null
}): unknown {
  return readStoredDocument(openStoredDocument(row))
}

export async function getDiagram(userId: string, diagramId: string): Promise<DiagramDetail> {
  const diagram = await prisma.diagram.findFirst({
    where: { id: diagramId, deletedAt: null },
    include: { project: true },
  })
  if (diagram === null || diagram.project.deletedAt !== null || diagram.project.userId !== userId) {
    throw new NotFoundError('图表不存在')
  }
  return { ...toDiagramSummary(diagram), document: readDiagramDocument(diagram) }
}

export async function updateDiagram(
  userId: string,
  diagramId: string,
  input: { title?: string; document?: unknown },
): Promise<DiagramDetail> {
  const existing = await prisma.diagram.findFirst({
    where: { id: diagramId, deletedAt: null },
    include: { project: true },
  })
  if (
    existing === null ||
    existing.project.deletedAt !== null ||
    existing.project.userId !== userId
  ) {
    throw new NotFoundError('图表不存在')
  }

  const data: {
    title?: string
    document?: string
    encDocument?: string | null
    documentEncryptedAt?: Date | null
    version?: number
  } = {}
  if (input.title !== undefined) data.title = input.title
  if (input.document !== undefined) {
    const parsed = validateDocumentPayload(input.document)
    Object.assign(data, documentWriteFields(serializeDocument(parsed)))
    data.version = parsed.version
  }

  const diagram = await prisma.diagram.update({ where: { id: existing.id }, data })
  return { ...toDiagramSummary(diagram), document: readDiagramDocument(diagram) }
}

export async function deleteDiagram(userId: string, diagramId: string): Promise<void> {
  const existing = await prisma.diagram.findFirst({
    where: { id: diagramId, deletedAt: null },
    include: { project: true },
  })
  if (
    existing === null ||
    existing.project.deletedAt !== null ||
    existing.project.userId !== userId
  ) {
    throw new NotFoundError('图表不存在')
  }
  await prisma.diagram.update({ where: { id: existing.id }, data: { deletedAt: new Date() } })
}

function validateDocumentPayload(document: unknown) {
  if (typeof document !== 'object' || document === null) {
    throw new ValidationError('document 必须是 DiagramDocument 对象')
  }
  const text = JSON.stringify(document)
  if (Buffer.byteLength(text, 'utf8') > MAX_DOCUMENT_BYTES) {
    throw new ValidationError('文档过大（超过 2MB）')
  }
  try {
    return deserializeDocument(text)
  } catch (error) {
    throw new ValidationError(
      `document 校验失败：${error instanceof Error ? error.message.split('\n')[0] : '结构非法'}`,
    )
  }
}

type ProjectRecord = {
  id: string
  name: string
  description: string | null
  createdAt: Date
  updatedAt: Date
  _count?: { diagrams: number }
}

function toProjectSummary(project: ProjectRecord): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    diagramCount: project._count?.diagrams ?? 0,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  }
}

type DiagramRecord = {
  id: string
  projectId: string
  type: string
  title: string
  version: number
  createdAt: Date
  updatedAt: Date
}

function toDiagramSummary(diagram: DiagramRecord): DiagramSummary {
  return {
    id: diagram.id,
    projectId: diagram.projectId,
    type: diagram.type,
    title: diagram.title,
    version: diagram.version,
    createdAt: diagram.createdAt.toISOString(),
    updatedAt: diagram.updatedAt.toISOString(),
  }
}
