import { erSemanticOf } from './semantics'
import type {
  DiagramDocumentV2,
  ErEntitySemantics,
  ErFieldSemantics,
  ErRelationSemantics,
  NotationViewState,
} from './semantics'
import type { Point } from './types'

/**
 * Chen ER 投影（R7 / ADR-012）：semantic + views.chen → ChenGraph。
 *
 * - 一份语义 → 陈氏图元素（实体/关系菱形/属性椭圆）；
 * - 关联表策略（junctionPolicy + per-entity overrides）：AUTO 保守检测纯关联表并折叠为
 *   M:N 关系（payload 字段成为关系属性）；KEEP_ENTITY 保留为普通实体；CONVERT_RELATION 强制折叠；
 * - 未折叠的 FK 关系成为二元关系（1:1 / 1:N；M:N 来自折叠）；
 * - 坐标来自 views.chen（缺失时由布局器生成后写回）。
 */

export type ChenAttributeKind = 'normal' | 'key' | 'multivalued' | 'derived'

export interface ChenAttribute {
  id: string
  name: string
  kind: ChenAttributeKind
  ownerElementId: string // entity id 或 relation id
  /** 复合属性父（子属性挂在父属性） */
  compositeParentId?: string
  position?: Point
}

export interface ChenEntity {
  id: string
  name: string
  weak: boolean
  position?: Point
}

export interface ChenRelationship {
  id: string
  name: string
  identifying: boolean
  /** identifying 是否由语义推断（弱实体 + PK 含 FK）而非显式设置 */
  identifyingInferred: boolean
  /** 端点（entityId + participation + cardinality label） */
  source: { entityId: string; participation: 'total' | 'partial'; label: string }
  target: { entityId: string; participation: 'total' | 'partial'; label: string }
  /** 折叠来源实体（关联表）标记，便于撤销提示 */
  foldedFromEntityId?: string
  position?: Point
}

export interface ChenGraph {
  entities: ChenEntity[]
  relationships: ChenRelationship[]
  attributes: ChenAttribute[]
}

/** 纯关联表保守检测：≥2 个 FK、PK/UNIQUE 覆盖 FK、非 FK payload 少（≤4） */
function isPureJunction(entity: ErEntitySemantics, fkFieldIds: Set<string>): boolean {
  const fkCount = fkFieldIds.size
  if (fkCount < 2) return false
  const keyFields = entity.fields.filter((field) => field.primaryKey || field.unique)
  const keyFieldIds = new Set(keyFields.map((field) => field.id))
  // PK/UNIQUE 主要由 FK 构成
  let fkInKey = 0
  for (const id of keyFieldIds) if (fkFieldIds.has(id)) fkInKey += 1
  const keyCoversFk =
    keyFieldIds.size > 0 && fkInKey === Math.min(keyFieldIds.size, fkFieldIds.size)
  const nonFkPayload = entity.fields.filter(
    (field) => !fkFieldIds.has(field.id) && !field.primaryKey,
  )
  return keyCoversFk && nonFkPayload.length <= 4
}

function cardinalityLabelFor(relation: ErRelationSemantics, side: 'source' | 'target'): string {
  const partial = side === 'source' ? relation.sourceParticipation : relation.targetParticipation
  if (relation.cardinality === 'M:N') return partial === 'total' ? 'N' : '0..N'
  if (relation.cardinality === '1:1') return partial === 'total' ? '1' : '0..1'
  // 1:N：source 是“多”端（FK 侧）
  if (side === 'source') return partial === 'total' ? 'N' : '0..N'
  return partial === 'total' ? '1' : '0..1'
}

/**
 * 识别关系推断（T07 / D08）：
 * source（FK / 多端）是弱实体，且其主键包含该关系的全部 FK 字段
 * （弱实体部分键 + 属主主键 = 完整主键 → 存在依赖）。
 * 推断来源全部是显式语义（entity.weak / primaryKey），可区分、可撤销。
 */
function identifyingInference(
  relation: ErRelationSemantics,
  entities: ErEntitySemantics[],
): boolean {
  const source = entities.find((entity) => entity.id === relation.sourceEntityId)
  if (source === undefined || !source.weak) return false
  if (relation.sourceFieldIds.length === 0) return false
  const pkIds = new Set(source.fields.filter((field) => field.primaryKey).map((field) => field.id))
  return relation.sourceFieldIds.every((id) => pkIds.has(id))
}

export function projectChen(document: DiagramDocumentV2): ChenGraph {
  const semantic = erSemanticOf(document)
  const entities: ChenEntity[] = []
  const relationships: ChenRelationship[] = []
  const attributes: ChenAttribute[] = []

  // FK 字段按实体统计（来自关系 source 端）
  const fkFieldsByEntity = new Map<string, Set<string>>()
  const relationsByEntity = new Map<string, ErRelationSemantics[]>()
  for (const relation of semantic.relations) {
    for (const fieldId of relation.sourceFieldIds) {
      const set = fkFieldsByEntity.get(relation.sourceEntityId) ?? new Set<string>()
      set.add(fieldId)
      fkFieldsByEntity.set(relation.sourceEntityId, set)
    }
    for (const entityId of [relation.sourceEntityId, relation.targetEntityId]) {
      const list = relationsByEntity.get(entityId) ?? []
      list.push(relation)
      relationsByEntity.set(entityId, list)
    }
  }

  // 关联表折叠决策
  const foldedEntities = new Map<string, 'auto' | 'forced'>()
  for (const entity of semantic.entities) {
    const override = semantic.junctionOverrides[entity.id]
    if (override === 'keep-entity') continue
    if (override === 'convert-relation') {
      foldedEntities.set(entity.id, 'forced')
      continue
    }
    const fkIds = fkFieldsByEntity.get(entity.id) ?? new Set<string>()
    if (semantic.junctionPolicy !== 'keep-entity' && isPureJunction(entity, fkIds)) {
      foldedEntities.set(entity.id, 'auto')
    }
  }

  const chenById = new Map<string, string>() // semantic entity id → chen element id（实体或折叠关系）
  const view = document.views.chen

  // 1) 实体与属性
  for (const entity of semantic.entities) {
    if (foldedEntities.has(entity.id)) continue
    chenById.set(entity.id, entity.id)
    entities.push({
      id: entity.id,
      name: entity.name,
      weak: entity.weak,
      position: view.positions[entity.id],
    })
    for (const field of entity.fields) {
      attributes.push(fieldToChenAttribute(field, entity.id, view.positions[field.id]))
    }
  }

  // 2) 关系（识别关系推断：弱实体 + PK 含 FK → identifying，弱端全参与）
  for (const relation of semantic.relations) {
    const sourceFolded = foldedEntities.has(relation.sourceEntityId)
    if (sourceFolded) continue // 折叠实体的 FK 关系并入 M:N，单独处理
    const sourceId = chenById.get(relation.sourceEntityId)
    const targetId = chenById.get(relation.targetEntityId)
    if (sourceId === undefined || targetId === undefined) continue
    const identifying = identifyingInference(relation, semantic.entities)
    relationships.push({
      id: relation.id,
      name: relation.name ?? defaultRelationName(document, relation),
      identifying,
      identifyingInferred: identifying,
      source: {
        entityId: sourceId,
        participation: identifying ? 'total' : relation.sourceParticipation,
        label: cardinalityLabelFor(relation, 'source'),
      },
      target: {
        entityId: targetId,
        participation: relation.targetParticipation,
        label: cardinalityLabelFor(relation, 'target'),
      },
      position: view.positions[relation.id],
    })
  }

  // 3) 折叠的关联表 → M:N 关系（payload → 关系属性）
  for (const entityId of foldedEntities.keys()) {
    const entity = semantic.entities.find((item) => item.id === entityId)
    if (entity === undefined) continue
    const relations = relationsByEntity.get(entityId) ?? []
    const fkIds = fkFieldsByEntity.get(entityId) ?? new Set<string>()
    const endpoints = [
      ...new Set(
        relations
          .map((relation) =>
            relation.sourceEntityId === entityId
              ? chenById.get(relation.targetEntityId)
              : undefined,
          )
          .filter((id): id is string => id !== undefined),
      ),
    ]
    // T07 / A13 保守规则：折叠仅当恰好两个不同端点。
    // 端点 <2（自引用/悬空）或 >2（第三 FK，即三元关系）都不折叠——
    // 不把三元关系偷偷折成二元；forced（用户显式 CONVERT）同样回退，
    // UI 以 junctionDecisions 提示该实体被保留。
    if (endpoints.length !== 2) {
      foldedEntities.delete(entityId)
      chenById.set(entityId, entityId)
      entities.push({
        id: entityId,
        name: entity.name,
        weak: entity.weak,
        position: view.positions[entityId],
      })
      for (const field of entity.fields) {
        attributes.push(fieldToChenAttribute(field, entityId, view.positions[field.id]))
      }
      for (const relation of relations) {
        const otherId =
          relation.sourceEntityId === entityId
            ? chenById.get(relation.targetEntityId)
            : chenById.get(relation.sourceEntityId)
        if (otherId === undefined) continue
        const identifying = identifyingInference(relation, semantic.entities)
        relationships.push({
          id: relation.id,
          name: relation.name ?? defaultRelationName(document, relation),
          identifying,
          identifyingInferred: identifying,
          source: {
            entityId: entityId,
            participation: identifying ? 'total' : relation.sourceParticipation,
            label: cardinalityLabelFor(relation, 'source'),
          },
          target: {
            entityId: otherId,
            participation: relation.targetParticipation,
            label: cardinalityLabelFor(relation, 'target'),
          },
          position: view.positions[relation.id],
        })
      }
      continue
    }

    const [first, second] = endpoints as [string, string]
    const relationshipId = `chen-relation-${entityId}`
    relationships.push({
      id: relationshipId,
      name: entity.name.replace(/_?(table|relation|rel)$/i, '').toUpperCase(),
      identifying: false,
      identifyingInferred: false,
      source: { entityId: first, participation: 'partial', label: 'N' },
      target: { entityId: second, participation: 'partial', label: 'N' },
      foldedFromEntityId: entityId,
      position: view.positions[relationshipId] ?? view.positions[entityId],
    })
    // payload（非 FK 非 PK）→ 关系属性
    for (const field of entity.fields) {
      if (fkIds.has(field.id) || field.primaryKey) continue
      attributes.push(fieldToChenAttribute(field, relationshipId, view.positions[field.id]))
    }
  }

  return { entities, relationships, attributes }
}

function fieldToChenAttribute(
  field: ErFieldSemantics,
  ownerElementId: string,
  position?: Point,
): ChenAttribute {
  const kind: ChenAttributeKind =
    field.attributeKind === 'multivalued' || field.attributeKind === 'derived'
      ? field.attributeKind
      : field.primaryKey
        ? 'key'
        : 'normal'
  return {
    id: field.id,
    name: field.name,
    kind,
    ownerElementId,
    compositeParentId: field.compositeParent,
    position,
  }
}

function defaultRelationName(document: DiagramDocumentV2, relation: ErRelationSemantics): string {
  const source = erSemanticOf(document).entities.find(
    (entity) => entity.id === relation.sourceEntityId,
  )
  const target = erSemanticOf(document).entities.find(
    (entity) => entity.id === relation.targetEntityId,
  )
  if (source === undefined || target === undefined) return '关联'
  return `${source.name}→${target.name}`
}

/** 折叠为关系的关联表实体 id 集合（UI 提示与布局用） */
export function foldedJunctionEntityIds(graph: ChenGraph): Set<string> {
  return new Set(
    graph.relationships
      .map((relation) => relation.foldedFromEntityId)
      .filter((id): id is string => id !== undefined),
  )
}

/** 关联表折叠判定结果（UI 提示用；T07：forced/auto 真实透出） */
export function junctionDecisions(document: DiagramDocumentV2): Array<{
  entityId: string
  entityName: string
  folded: boolean
  mode: 'auto' | 'forced' | 'kept'
}> {
  const graph = projectChen(document)
  const foldedIds = foldedJunctionEntityIds(graph)
  const semantic = erSemanticOf(document)
  return semantic.entities.map((entity) => {
    const folded = foldedIds.has(entity.id)
    const mode: 'auto' | 'forced' | 'kept' = folded
      ? semantic.junctionOverrides[entity.id] === 'convert-relation'
        ? 'forced'
        : 'auto'
      : 'kept'
    return { entityId: entity.id, entityName: entity.name, folded, mode }
  })
}

export function chenPositionsFrom(graph: ChenGraph): NotationViewState['positions'] {
  const positions: NotationViewState['positions'] = {}
  for (const entity of graph.entities) if (entity.position) positions[entity.id] = entity.position
  for (const relationship of graph.relationships)
    if (relationship.position) positions[relationship.id] = relationship.position
  for (const attribute of graph.attributes)
    if (attribute.position) positions[attribute.id] = attribute.position
  return positions
}
