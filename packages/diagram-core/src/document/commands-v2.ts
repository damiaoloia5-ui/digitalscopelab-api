import { erSemanticOf } from './semantics'
import type {
  DiagramDocumentV2,
  ErEntitySemantics,
  ErFieldSemantics,
  ErRelationSemantics,
  NotationId,
  ViewportState,
} from './semantics'

/**
 * v2 命令体系（R5 / ADR-010）。
 *
 * - 所有编辑作用于 semantic / views / settings，返回新文档（不可变）；
 * - 坐标按 notation 视图分离（relational / chen 互不覆盖）；
 * - 命令栈与 v1 相同接口，size 为 getter（修复 v1 冻结值缺陷）；
 * - 每个命令都更新 metadata.updatedAt。
 */

export interface DiagramCommand {
  label: string
  apply: (document: DiagramDocumentV2) => DiagramDocumentV2
  revert: (document: DiagramDocumentV2) => DiagramDocumentV2
}

export interface CommandStack {
  execute(command: DiagramCommand, document: DiagramDocumentV2): DiagramDocumentV2
  undo(document: DiagramDocumentV2): DiagramDocumentV2
  redo(document: DiagramDocumentV2): DiagramDocumentV2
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
    get size() {
      return undoStack.length
    },
    clear() {
      undoStack.length = 0
      redoStack.length = 0
    },
  }
}

/* ---------------- 不可变工具 ---------------- */

function touch(document: DiagramDocumentV2): DiagramDocumentV2 {
  return { ...document, metadata: { ...document.metadata, updatedAt: new Date().toISOString() } }
}

function mapEntity(
  document: DiagramDocumentV2,
  entityId: string,
  update: (entity: ErEntitySemantics) => ErEntitySemantics,
): DiagramDocumentV2 {
  return {
    ...document,
    semantic: {
      ...erSemanticOf(document),
      entities: erSemanticOf(document).entities.map((entity) =>
        entity.id === entityId ? update(entity) : entity,
      ),
    },
  }
}

function mapRelation(
  document: DiagramDocumentV2,
  relationId: string,
  update: (relation: ErRelationSemantics) => ErRelationSemantics,
): DiagramDocumentV2 {
  return {
    ...document,
    semantic: {
      ...erSemanticOf(document),
      relations: erSemanticOf(document).relations.map((relation) =>
        relation.id === relationId ? update(relation) : relation,
      ),
    },
  }
}

function setPositions(
  document: DiagramDocumentV2,
  notation: NotationId,
  positions: Record<string, { x: number; y: number }>,
): DiagramDocumentV2 {
  return {
    ...document,
    views: {
      ...document.views,
      [notation]: { ...document.views[notation], positions },
    },
  }
}

/* ---------------- 视图（坐标/视口/notation） ---------------- */

export interface ElementMove {
  elementId: string
  from: { x: number; y: number }
  to: { x: number; y: number }
}

export function moveElementCommand(notation: NotationId, move: ElementMove): DiagramCommand {
  const setTo = (position: { x: number; y: number }) => (document: DiagramDocumentV2) => {
    const view = document.views[notation]
    return touch(
      setPositions(document, notation, {
        ...view.positions,
        [move.elementId]: position,
      }),
    )
  }
  return { label: '移动元素', apply: setTo(move.to), revert: setTo(move.from) }
}

/**
 * 布局移动：from 为 undefined 表示该元素原先无坐标（revert 时删除该键，
 * 避免「撤销布局」给原本没有位置的元素残留 {0,0}——审计 D02/D03 关联缺陷）。
 */
export interface LayoutMove {
  elementId: string
  from: { x: number; y: number } | undefined
  to: { x: number; y: number }
}

export function applyLayoutCommand(notation: NotationId, moves: LayoutMove[]): DiagramCommand {
  const apply =
    (targets: Record<string, { x: number; y: number }>) => (document: DiagramDocumentV2) => {
      const view = document.views[notation]
      return touch(
        setPositions(document, notation, {
          ...view.positions,
          ...Object.fromEntries(
            Object.entries(targets).map(([id, position]) => [id, position] as const),
          ),
        }),
      )
    }
  const revert = (document: DiagramDocumentV2) => {
    const view = document.views[notation]
    const restored: Record<string, { x: number; y: number }> = { ...view.positions }
    for (const move of moves) {
      if (move.from === undefined) delete restored[move.elementId]
      else restored[move.elementId] = move.from
    }
    return touch(setPositions(document, notation, restored))
  }
  const toMap = Object.fromEntries(moves.map((move) => [move.elementId, move.to] as const))
  return { label: '自动布局', apply: apply(toMap), revert }
}

export function setViewportCommand(
  notation: NotationId,
  from: ViewportState,
  to: ViewportState,
): DiagramCommand {
  const set = (viewport: ViewportState) => (document: DiagramDocumentV2) => ({
    ...document,
    views: { ...document.views, [notation]: { ...document.views[notation], viewport } },
  })
  return { label: '调整视图', apply: set(to), revert: set(from) }
}

export function setNotationCommand(from: NotationId, to: NotationId): DiagramCommand {
  const set = (notation: NotationId) => (document: DiagramDocumentV2) =>
    touch({ ...document, settings: { ...document.settings, notation } })
  return { label: '切换表示法', apply: set(to), revert: set(from) }
}

/* ---------------- 实体 ---------------- */

export function setEntityNameCommand(entityId: string, from: string, to: string): DiagramCommand {
  const set = (name: string) => (document: DiagramDocumentV2) =>
    touch(mapEntity(document, entityId, (entity) => ({ ...entity, name })))
  return { label: '重命名实体', apply: set(to), revert: set(from) }
}

export function setEntityCommentCommand(
  entityId: string,
  from: string | undefined,
  to: string | undefined,
): DiagramCommand {
  const set = (comment: string | undefined) => (document: DiagramDocumentV2) =>
    touch(mapEntity(document, entityId, (entity) => ({ ...entity, comment })))
  return { label: '修改表注释', apply: set(to), revert: set(from) }
}

export function setEntityWeakCommand(entityId: string, from: boolean, to: boolean): DiagramCommand {
  const set = (weak: boolean) => (document: DiagramDocumentV2) =>
    touch(mapEntity(document, entityId, (entity) => ({ ...entity, weak })))
  return { label: '设置弱实体', apply: set(to), revert: set(from) }
}

export function addEntityCommand(
  entity: ErEntitySemantics,
  notation: NotationId,
  position: { x: number; y: number },
): DiagramCommand {
  return {
    label: '添加实体',
    apply: (document) =>
      touch(
        setPositions(
          {
            ...document,
            semantic: {
              ...erSemanticOf(document),
              entities: [...erSemanticOf(document).entities, entity],
            },
          },
          notation,
          { ...document.views[notation].positions, [entity.id]: position },
        ),
      ),
    revert: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          entities: erSemanticOf(document).entities.filter((item) => item.id !== entity.id),
        },
        views: {
          ...document.views,
          [notation]: {
            ...document.views[notation],
            positions: Object.fromEntries(
              Object.entries(document.views[notation].positions).filter(([id]) => id !== entity.id),
            ),
          },
        },
      }),
  }
}

/** 删除实体及全部关联关系（快照式可撤销） */
export function removeEntityCommand(entityId: string): DiagramCommand {
  return {
    label: '删除实体',
    apply: (document) => {
      const relations = erSemanticOf(document).relations.filter(
        (relation) => relation.sourceEntityId === entityId || relation.targetEntityId === entityId,
      )
      const relationIds = new Set(relations.map((relation) => relation.id))
      return touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          entities: erSemanticOf(document).entities.filter((entity) => entity.id !== entityId),
          relations: erSemanticOf(document).relations.filter(
            (relation) => !relationIds.has(relation.id),
          ),
        },
      })
    },
    revert: (document) => {
      // 从当前文档恢复被删实体（通过 apply 前快照不可得——此命令必须以实体快照工厂使用）
      // 见 removeEntitySnapshotCommand
      return document
    },
  }
}

/** 删除实体（推荐入口）：携带实体与关系快照，撤销完整恢复 */
export function removeEntitySnapshotCommand(
  entity: ErEntitySemantics,
  relations: ErRelationSemantics[],
): DiagramCommand {
  const relationIds = new Set(relations.map((relation) => relation.id))
  return {
    label: '删除实体',
    apply: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          entities: erSemanticOf(document).entities.filter((item) => item.id !== entity.id),
          relations: erSemanticOf(document).relations.filter(
            (relation) =>
              !relationIds.has(relation.id) &&
              relation.sourceEntityId !== entity.id &&
              relation.targetEntityId !== entity.id,
          ),
        },
      }),
    revert: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          entities: [...erSemanticOf(document).entities, entity],
          relations: [
            ...erSemanticOf(document).relations.filter((relation) => !relationIds.has(relation.id)),
            ...relations,
          ],
        },
      }),
  }
}

/* ---------------- 字段 ---------------- */

export function addFieldCommand(entityId: string, field: ErFieldSemantics): DiagramCommand {
  return {
    label: '添加字段',
    apply: (document) =>
      touch(
        mapEntity(document, entityId, (entity) => ({
          ...entity,
          fields: [...entity.fields, field],
        })),
      ),
    revert: (document) =>
      touch(
        mapEntity(document, entityId, (entity) => ({
          ...entity,
          fields: entity.fields.filter((item) => item.id !== field.id),
        })),
      ),
  }
}

export function updateFieldCommand(
  entityId: string,
  fieldId: string,
  from: ErFieldSemantics,
  to: ErFieldSemantics,
): DiagramCommand {
  const set = (field: ErFieldSemantics) => (document: DiagramDocumentV2) =>
    touch(
      mapEntity(document, entityId, (entity) => ({
        ...entity,
        fields: entity.fields.map((item) => (item.id === fieldId ? field : item)),
      })),
    )
  return { label: '修改字段', apply: set(to), revert: set(from) }
}

/**
 * 级联删除字段（快照式）：
 * - 从实体移除字段；
 * - 引用该字段的关系：单字段端 → 删除关系；复合端 → 从 fieldIds 中移除该字段；
 * - 撤销完整恢复（含关系快照）。
 * 实体至少保留一个字段（最后一字段保护）。
 */
export function createRemoveFieldCascadeCommand(
  document: DiagramDocumentV2,
  entityId: string,
  fieldId: string,
): DiagramCommand {
  const entity = erSemanticOf(document).entities.find((item) => item.id === entityId)
  const field = entity?.fields.find((item) => item.id === fieldId)
  if (entity === undefined || field === undefined) {
    throw new Error(`字段不存在：${entityId}/${fieldId}`)
  }
  if (entity.fields.length <= 1) {
    throw new Error('实体至少保留一个字段，如需移除请删除整个实体')
  }

  const entitySnapshot: ErEntitySemantics = JSON.parse(JSON.stringify(entity))
  const affectedRelations = erSemanticOf(document).relations.filter((relation) => {
    if (relation.sourceEntityId !== entityId && relation.targetEntityId !== entityId) return false
    const sourceHit =
      relation.sourceEntityId === entityId && relation.sourceFieldIds.includes(fieldId)
    const targetHit =
      relation.targetEntityId === entityId && relation.targetFieldIds.includes(fieldId)
    return sourceHit || targetHit
  })
  const relationSnapshots = affectedRelations.map(
    (relation) => JSON.parse(JSON.stringify(relation)) as ErRelationSemantics,
  )
  const relationIds = new Set(affectedRelations.map((relation) => relation.id))

  return {
    label: '删除字段（级联）',
    apply: (current) => {
      const nextRelations = erSemanticOf(current)
        .relations.filter((relation) => !relationIds.has(relation.id))
        .map((relation) => {
          let next = relation
          if (relation.sourceEntityId === entityId && relation.sourceFieldIds.includes(fieldId)) {
            const sourceFieldIds = relation.sourceFieldIds.filter((id) => id !== fieldId)
            if (
              sourceFieldIds.length === 0 ||
              sourceFieldIds.length !== relation.targetFieldIds.length
            ) {
              return null // 单字段端被删 → 关系整体失效，由 relationIds 过滤（复合不匹配场景保守丢弃）
            }
            next = { ...next, sourceFieldIds }
          }
          if (relation.targetEntityId === entityId && relation.targetFieldIds.includes(fieldId)) {
            const targetFieldIds = relation.targetFieldIds.filter((id) => id !== fieldId)
            if (
              targetFieldIds.length === 0 ||
              targetFieldIds.length !== next.sourceFieldIds.length
            ) {
              return null
            }
            next = { ...next, targetFieldIds }
          }
          return next
        })
        .filter((relation): relation is ErRelationSemantics => relation !== null)

      return touch({
        ...current,
        semantic: {
          ...erSemanticOf(current),
          entities: erSemanticOf(current).entities.map((item) =>
            item.id === entityId
              ? { ...item, fields: item.fields.filter((candidate) => candidate.id !== fieldId) }
              : item,
          ),
          relations: nextRelations,
        },
      })
    },
    revert: (current) =>
      touch({
        ...current,
        semantic: {
          ...erSemanticOf(current),
          entities: erSemanticOf(current).entities.map((item) =>
            item.id === entityId ? entitySnapshot : item,
          ),
          relations: [
            ...erSemanticOf(current).relations.filter((relation) => !relationIds.has(relation.id)),
            ...relationSnapshots,
          ],
        },
      }),
  }
}

/* ---------------- 关系 ---------------- */

export interface RelationSemanticsPatch {
  name?: string
  cardinality?: ErRelationSemantics['cardinality']
  sourceParticipation?: ErRelationSemantics['sourceParticipation']
  targetParticipation?: ErRelationSemantics['targetParticipation']
}

/** 修改关系语义（名称/基数/参与）——用户编辑后 inferred 置 false */
export function setRelationSemanticsCommand(
  relationId: string,
  from: RelationSemanticsPatch & { inferred: boolean },
  to: RelationSemanticsPatch & { inferred: boolean },
): DiagramCommand {
  const apply =
    (patch: RelationSemanticsPatch & { inferred: boolean }) => (document: DiagramDocumentV2) =>
      touch(
        mapRelation(document, relationId, (relation) => ({
          ...relation,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.cardinality !== undefined ? { cardinality: patch.cardinality } : {}),
          ...(patch.sourceParticipation !== undefined
            ? { sourceParticipation: patch.sourceParticipation }
            : {}),
          ...(patch.targetParticipation !== undefined
            ? { targetParticipation: patch.targetParticipation }
            : {}),
          inferred: patch.inferred,
        })),
      )
  return { label: '修改关系语义', apply: apply(to), revert: apply(from) }
}

export function addRelationCommand(relation: ErRelationSemantics): DiagramCommand {
  return {
    label: '添加关系',
    apply: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          relations: [...erSemanticOf(document).relations, relation],
        },
      }),
    revert: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          relations: erSemanticOf(document).relations.filter((item) => item.id !== relation.id),
        },
      }),
  }
}

export function removeRelationCommand(relation: ErRelationSemantics): DiagramCommand {
  return {
    label: '删除关系',
    apply: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          relations: erSemanticOf(document).relations.filter((item) => item.id !== relation.id),
        },
      }),
    revert: (document) =>
      touch({
        ...document,
        semantic: {
          ...erSemanticOf(document),
          relations: [...erSemanticOf(document).relations, relation],
        },
      }),
  }
}

/* ---------------- 文档 ---------------- */

export function renameDocumentCommand(from: string, to: string): DiagramCommand {
  const set = (name: string) => (document: DiagramDocumentV2) =>
    touch({ ...document, metadata: { ...document.metadata, name } })
  return { label: '重命名图表', apply: set(to), revert: set(from) }
}
