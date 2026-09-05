import type {
  DiagramDocument,
  DiagramEdge,
  DiagramNode,
  ErEntityNode,
  ErFieldData,
  ErRelationEdge,
  Point,
} from './types'

/**
 * 命令栈（纯函数式，ADR-002）：编辑操作 = 作用于 Document 的命令。
 *
 * - apply / revert 都接收并返回文档（不可变更新）；
 * - 执行入 undo 栈并清空 redo；redo 在新命令执行后失效；
 * - 文档不持有栈，栈由编辑器持有，天然支持多文档/多会话。
 */

export interface DiagramCommand {
  label: string
  apply: (document: DiagramDocument) => DiagramDocument
  revert: (document: DiagramDocument) => DiagramDocument
}

export interface CommandStack {
  execute(command: DiagramCommand, document: DiagramDocument): DiagramDocument
  undo(document: DiagramDocument): DiagramDocument
  redo(document: DiagramDocument): DiagramDocument
  canUndo(): boolean
  canRedo(): boolean
  readonly size: number
  clear(): void
}

export function createCommandStack(): CommandStack {
  const undoStack: DiagramCommand[] = []
  const redoStack: DiagramCommand[] = []

  return {
    execute(command, document) {
      redoStack.length = 0
      undoStack.push(command)
      return command.apply(document)
    },
    undo(document) {
      const command = undoStack.pop()
      if (command === undefined) return document
      const next = command.revert(document)
      redoStack.push(command)
      return next
    },
    redo(document) {
      const command = redoStack.pop()
      if (command === undefined) return document
      const next = command.apply(document)
      undoStack.push(command)
      return next
    },
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    size: undoStack.length,
    clear() {
      undoStack.length = 0
      redoStack.length = 0
    },
  }
}

/* ---------------- 不可变更新工具 ---------------- */

export function updateNode(
  document: DiagramDocument,
  nodeId: string,
  update: (node: ErEntityNode) => ErEntityNode,
): DiagramDocument {
  return {
    ...document,
    nodes: document.nodes.map((node) => (node.id === nodeId ? update(node) : node)),
  }
}

export function updateField(
  document: DiagramDocument,
  nodeId: string,
  fieldId: string,
  update: (field: ErFieldData) => ErFieldData,
): DiagramDocument {
  return updateNode(document, nodeId, (node) => ({
    ...node,
    data: {
      ...node.data,
      fields: node.data.fields.map((field) => (field.id === fieldId ? update(field) : field)),
    },
  }))
}

function withUpdatedAt(document: DiagramDocument): DiagramDocument {
  return { ...document, metadata: { ...document.metadata, updatedAt: new Date().toISOString() } }
}

/* ---------------- 命令工厂 ---------------- */

export function moveNodeCommand(nodeId: string, from: Point, to: Point): DiagramCommand {
  return {
    label: '移动节点',
    apply: (document) =>
      withUpdatedAt(updateNode(document, nodeId, (node) => ({ ...node, position: to }))),
    revert: (document) =>
      withUpdatedAt(updateNode(document, nodeId, (node) => ({ ...node, position: from }))),
  }
}

export function applyLayoutCommand(
  moves: Array<{ nodeId: string; from: Point; to: Point }>,
): DiagramCommand {
  const positionByNode = (positions: Map<string, Point>) => (document: DiagramDocument) =>
    withUpdatedAt({
      ...document,
      nodes: document.nodes.map((node) => {
        const position = positions.get(node.id)
        return position === undefined ? node : { ...node, position }
      }),
    })
  return {
    label: '自动布局',
    apply: positionByNode(new Map(moves.map((move) => [move.nodeId, move.to]))),
    revert: positionByNode(new Map(moves.map((move) => [move.nodeId, move.from]))),
  }
}

export function setEntityNameCommand(nodeId: string, from: string, to: string): DiagramCommand {
  return {
    label: '重命名实体',
    apply: (document) =>
      withUpdatedAt(
        updateNode(document, nodeId, (node) => ({ ...node, data: { ...node.data, name: to } })),
      ),
    revert: (document) =>
      withUpdatedAt(
        updateNode(document, nodeId, (node) => ({ ...node, data: { ...node.data, name: from } })),
      ),
  }
}

export function setEntityCommentCommand(
  nodeId: string,
  from: string | undefined,
  to: string | undefined,
): DiagramCommand {
  const setComment = (comment: string | undefined) => (document: DiagramDocument) =>
    withUpdatedAt(
      updateNode(document, nodeId, (node) => ({
        ...node,
        data: {
          ...node.data,
          ...(comment !== undefined ? { comment } : { comment: undefined }),
        },
      })),
    )
  return { label: '修改表注释', apply: setComment(to), revert: setComment(from) }
}

export function addFieldCommand(nodeId: string, field: ErFieldData): DiagramCommand {
  return {
    label: '添加字段',
    apply: (document) =>
      withUpdatedAt(
        updateNode(document, nodeId, (node) => ({
          ...node,
          data: { ...node.data, fields: [...node.data.fields, field] },
        })),
      ),
    revert: (document) => removeField(document, nodeId, field.id),
  }
}

export function removeFieldCommand(nodeId: string, fieldId: string): DiagramCommand {
  return {
    label: '删除字段',
    apply: (document) => removeField(document, nodeId, fieldId),
    revert: (document) => {
      // revert 需要字段快照：由调用方保证 fieldId 仍可从当前文档找到（对称使用）
      const node = document.nodes.find((item) => item.id === nodeId) as ErEntityNode | undefined
      const field = node?.data.fields.find((item) => item.id === fieldId)
      if (node === undefined || field === undefined) return document
      return withUpdatedAt(
        updateNode(document, nodeId, (target) => ({
          ...target,
          data: { ...target.data, fields: [...target.data.fields, field] },
        })),
      )
    },
  }
}

function removeField(document: DiagramDocument, nodeId: string, fieldId: string): DiagramDocument {
  return withUpdatedAt(
    updateNode(document, nodeId, (node) => ({
      ...node,
      data: { ...node.data, fields: node.data.fields.filter((field) => field.id !== fieldId) },
    })),
  )
}

export function updateFieldCommand(
  nodeId: string,
  fieldId: string,
  from: ErFieldData,
  to: ErFieldData,
): DiagramCommand {
  return {
    label: '修改字段',
    apply: (document) => updateField(document, nodeId, fieldId, () => to),
    revert: (document) => updateField(document, nodeId, fieldId, () => from),
  }
}

export function addNodeCommand(node: DiagramNode): DiagramCommand {
  return {
    label: '添加实体',
    apply: (document) => withUpdatedAt({ ...document, nodes: [...document.nodes, node] }),
    revert: (document) =>
      withUpdatedAt({ ...document, nodes: document.nodes.filter((item) => item.id !== node.id) }),
  }
}

/** 删除节点及其关联边（revert 一并恢复） */
export function removeNodeCommand(node: DiagramNode, edges: DiagramEdge[]): DiagramCommand {
  const edgeIds = new Set(edges.map((edge) => edge.id))
  return {
    label: '删除实体',
    apply: (document) =>
      withUpdatedAt({
        ...document,
        nodes: document.nodes.filter((item) => item.id !== node.id),
        edges: document.edges.filter((edge) => !edgeIds.has(edge.id)),
      }),
    revert: (document) =>
      withUpdatedAt({
        ...document,
        nodes: [...document.nodes, node],
        edges: [
          ...document.edges,
          ...edges.filter((edge) => !document.edges.some((existing) => existing.id === edge.id)),
        ],
      }),
  }
}

export function addRelationCommand(edge: ErRelationEdge): DiagramCommand {
  return {
    label: '添加关系',
    apply: (document) => withUpdatedAt({ ...document, edges: [...document.edges, edge] }),
    revert: (document) =>
      withUpdatedAt({ ...document, edges: document.edges.filter((item) => item.id !== edge.id) }),
  }
}

export function removeRelationCommand(edge: ErRelationEdge): DiagramCommand {
  return {
    label: '删除关系',
    apply: (document) =>
      withUpdatedAt({ ...document, edges: document.edges.filter((item) => item.id !== edge.id) }),
    revert: (document) => withUpdatedAt({ ...document, edges: [...document.edges, edge] }),
  }
}

export function setViewportCommand(
  from: DiagramDocument['viewport'],
  to: DiagramDocument['viewport'],
): DiagramCommand {
  return {
    label: '调整视图',
    apply: (document) => ({ ...document, viewport: to }),
    revert: (document) => ({ ...document, viewport: from }),
  }
}

export function renameDocumentCommand(from: string, to: string): DiagramCommand {
  return {
    label: '重命名图表',
    apply: (document) =>
      withUpdatedAt({ ...document, metadata: { ...document.metadata, name: to } }),
    revert: (document) =>
      withUpdatedAt({ ...document, metadata: { ...document.metadata, name: from } }),
  }
}

/**
 * 级联删除字段：同时移除引用该字段的边，并清理其他字段上指向它的外键指针。
 * 基于快照实现，撤销时完整恢复（含字段在列表中的原位置）。
 */
export function createRemoveFieldCascadeCommand(
  document: DiagramDocument,
  nodeId: string,
  fieldId: string,
): DiagramCommand {
  const node = document.nodes.find((item) => item.id === nodeId)
  const field = node?.data.fields.find((item) => item.id === fieldId)
  if (node === undefined || field === undefined) {
    throw new Error(`字段不存在：${nodeId}/${fieldId}`)
  }
  if (node.data.fields.length <= 1) {
    throw new Error('实体至少保留一个字段，如需移除请删除整个实体')
  }

  const nodeSnapshot = JSON.parse(JSON.stringify(node)) as typeof node
  const edgeSnapshots = document.edges.filter(
    (edge) =>
      (edge.source.nodeId === nodeId && edge.source.fieldIds.includes(fieldId)) ||
      (edge.target.nodeId === nodeId && edge.target.fieldIds.includes(fieldId)),
  )
  const edgeIds = new Set(edgeSnapshots.map((edge) => edge.id))

  return {
    label: '删除字段（级联）',
    apply: (current) => {
      const cleaned = {
        ...current,
        nodes: current.nodes.map((item) => {
          if (item.id !== nodeId) {
            // 清理其他节点字段上指向该字段的外键指针
            const fieldsTouched = item.data.fields.some(
              (candidate) => candidate.foreignKey?.targetFieldId === fieldId,
            )
            if (!fieldsTouched) return item
            return {
              ...item,
              data: {
                ...item.data,
                fields: item.data.fields.map((candidate) =>
                  candidate.foreignKey?.targetFieldId === fieldId
                    ? { ...candidate, foreignKey: undefined }
                    : candidate,
                ),
              },
            }
          }
          return {
            ...item,
            data: {
              ...item.data,
              fields: item.data.fields.filter((candidate) => candidate.id !== fieldId),
            },
          }
        }),
        edges: current.edges.filter((edge) => !edgeIds.has(edge.id)),
      }
      return withUpdatedAt(cleaned)
    },
    revert: (current) =>
      withUpdatedAt({
        ...current,
        nodes: current.nodes.map((item) => (item.id === nodeId ? nodeSnapshot : item)),
        edges: [...current.edges.filter((edge) => !edgeIds.has(edge.id)), ...edgeSnapshots],
      }),
  }
}
