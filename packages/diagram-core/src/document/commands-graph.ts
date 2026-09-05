import type { DiagramCommand } from './commands-v2'
import type { GraphConnection, GraphElement } from './graph'
import { graphSemanticOf } from './semantics'
import type { DiagramDocumentV2 } from './semantics'

/**
 * 通用图形命令（F1 / ADR-013）：作用于 semantic.elements / semantic.connections
 * 与 views.relational.positions（图形图种固定占用 relational 视图槽）。
 *
 * - moveElementCommand / applyLayoutCommand / setViewportCommand /
 *   renameDocumentCommand 与 ER 共用（见 commands-v2，仅操作 positions/views/metadata）；
 * - 删除元素级联删除引用它的连线（与 ER 删除实体级联关系一致）；
 * - 所有命令不可变，且更新 metadata.updatedAt。
 */

function touch(document: DiagramDocumentV2): DiagramDocumentV2 {
  return { ...document, metadata: { ...document.metadata, updatedAt: new Date().toISOString() } }
}

function mapElements(
  document: DiagramDocumentV2,
  update: (elements: GraphElement[]) => GraphElement[],
): DiagramDocumentV2 {
  const semantic = graphSemanticOf(document)
  return { ...document, semantic: { ...semantic, elements: update(semantic.elements) } }
}

function mapConnections(
  document: DiagramDocumentV2,
  update: (connections: GraphConnection[]) => GraphConnection[],
): DiagramDocumentV2 {
  const semantic = graphSemanticOf(document)
  return { ...document, semantic: { ...semantic, connections: update(semantic.connections) } }
}

function setPosition(
  document: DiagramDocumentV2,
  elementId: string,
  position: { x: number; y: number } | undefined,
): DiagramDocumentV2 {
  const positions = { ...document.views.relational.positions }
  if (position === undefined) delete positions[elementId]
  else positions[elementId] = position
  return {
    ...document,
    views: { ...document.views, relational: { ...document.views.relational, positions } },
  }
}

export function addGraphElementCommand(
  element: GraphElement,
  position: { x: number; y: number },
): DiagramCommand {
  return {
    label: '添加元素',
    apply: (document) =>
      touch(
        setPosition(
          mapElements(document, (elements) => [...elements, element]),
          element.id,
          position,
        ),
      ),
    revert: (document) =>
      setPosition(
        mapElements(document, (elements) => elements.filter((item) => item.id !== element.id)),
        element.id,
        undefined,
      ),
  }
}

/**
 * 删除元素并级联删除两端引用它的连线（apply 时捕获快照，revert 原样恢复）。
 * 快照包含位置：移动 → 删除 → 撤销 必须回到移动后的位置，而不是 (0,0)。
 */
export function removeGraphElementCascadeCommand(elementId: string): DiagramCommand {
  let snapshot: {
    element: GraphElement
    connections: GraphConnection[]
    position: { x: number; y: number } | undefined
  } | null = null
  return {
    label: '删除元素（级联）',
    apply: (document) => {
      const semantic = graphSemanticOf(document)
      const element = semantic.elements.find((item) => item.id === elementId)
      if (element === undefined) return document
      const connections = semantic.connections.filter(
        (connection) =>
          connection.sourceElementId === elementId || connection.targetElementId === elementId,
      )
      snapshot = { element, connections, position: document.views.relational.positions[elementId] }
      const keptConnectionIds = new Set(connections.map((connection) => connection.id))
      return touch(
        setPosition(
          mapConnections(
            mapElements(document, (elements) => elements.filter((item) => item.id !== elementId)),
            (connections) =>
              connections.filter((connection) => !keptConnectionIds.has(connection.id)),
          ),
          elementId,
          undefined,
        ),
      )
    },
    revert: (document) => {
      if (snapshot === null) return document
      const restore = snapshot
      return setPosition(
        mapConnections(
          mapElements(document, (elements) => [...elements, restore.element]),
          (connections) => [...connections, ...restore.connections],
        ),
        restore.element.id,
        restore.position ?? { x: 0, y: 0 },
      )
    },
  }
}

/**
 * 元素数据浅合并更新：patch 的顶层键覆盖 data 同名键（列表整体替换）。
 * revert 恢复 apply 前的完整 data。
 */
export function updateGraphElementDataCommand(
  elementId: string,
  patch: Record<string, unknown>,
): DiagramCommand {
  let previousData: Record<string, unknown> | null = null
  return {
    label: '更新元素数据',
    apply: (document) => {
      const semantic = graphSemanticOf(document)
      const element = semantic.elements.find((item) => item.id === elementId)
      if (element === undefined) return document
      previousData = element.data
      return touch(
        mapElements(document, (elements) =>
          elements.map((item) =>
            item.id === elementId ? { ...item, data: { ...item.data, ...patch } } : item,
          ),
        ),
      )
    },
    revert: (document) => {
      if (previousData === null) return document
      const restore = previousData
      return mapElements(document, (elements) =>
        elements.map((item) => (item.id === elementId ? { ...item, data: restore } : item)),
      )
    },
  }
}

export function addGraphConnectionCommand(connection: GraphConnection): DiagramCommand {
  return {
    label: '添加连线',
    apply: (document) =>
      touch(mapConnections(document, (connections) => [...connections, connection])),
    revert: (document) =>
      mapConnections(document, (connections) =>
        connections.filter((item) => item.id !== connection.id),
      ),
  }
}

export function removeGraphConnectionCommand(connectionId: string): DiagramCommand {
  let snapshot: GraphConnection | null = null
  return {
    label: '删除连线',
    apply: (document) => {
      const semantic = graphSemanticOf(document)
      const connection = semantic.connections.find((item) => item.id === connectionId)
      if (connection === undefined) return document
      snapshot = connection
      return touch(
        mapConnections(document, (connections) =>
          connections.filter((item) => item.id !== connectionId),
        ),
      )
    },
    revert: (document) => {
      if (snapshot === null) return document
      const restore = snapshot
      return mapConnections(document, (connections) => [...connections, restore])
    },
  }
}

/** 连线数据浅合并（标签/多重性/顺序号等），revert 恢复 apply 前完整 data */
export function updateGraphConnectionDataCommand(
  connectionId: string,
  patch: Record<string, unknown>,
): DiagramCommand {
  let previousData: Record<string, unknown> | null = null
  return {
    label: '更新连线数据',
    apply: (document) => {
      const semantic = graphSemanticOf(document)
      const connection = semantic.connections.find((item) => item.id === connectionId)
      if (connection === undefined) return document
      previousData = connection.data
      return touch(
        mapConnections(document, (connections) =>
          connections.map((item) =>
            item.id === connectionId ? { ...item, data: { ...item.data, ...patch } } : item,
          ),
        ),
      )
    },
    revert: (document) => {
      if (previousData === null) return document
      const restore = previousData
      return mapConnections(document, (connections) =>
        connections.map((item) => (item.id === connectionId ? { ...item, data: restore } : item)),
      )
    },
  }
}

/** 图形图种设置（direction / snapToGrid）；revert 恢复 apply 前的设置快照 */
export function updateGraphSettingsCommand(patch: {
  direction?: 'LR' | 'TB'
  snapToGrid?: boolean
}): DiagramCommand {
  let previous: { direction: 'LR' | 'TB'; snapToGrid: boolean } | null = null
  return {
    label: '更新图表设置',
    apply: (document) => {
      previous = {
        direction: document.settings.direction,
        snapToGrid: document.settings.snapToGrid,
      }
      return touch({ ...document, settings: { ...document.settings, ...patch } })
    },
    revert: (document) => {
      if (previous === null) return document
      const restore = previous
      return { ...document, settings: { ...document.settings, ...restore } }
    },
  }
}
