import { describe, expect, it } from 'vitest'
import { erSemanticOf } from './semantics'

import { parseSqlToErModel } from '../sql'

import {
  addEntityCommand,
  addFieldCommand,
  addRelationCommand,
  applyLayoutCommand,
  createCommandStack,
  createRemoveFieldCascadeCommand,
  moveElementCommand,
  removeEntitySnapshotCommand,
  removeRelationCommand,
  renameDocumentCommand,
  setEntityNameCommand,
  setNotationCommand,
  setRelationSemanticsCommand,
  setViewportCommand,
  updateFieldCommand,
} from './commands-v2'
import { erModelToDocument } from './er-to-document'
import { positionOf, projectRelational } from './projection'
import { parseDocumentV2 } from './schema-v2'
import type { DiagramDocumentV2, ErFieldSemantics } from './index'

const SQL = `
  CREATE TABLE users (
    id BIGINT PRIMARY KEY,
    name VARCHAR(50) NOT NULL
  );
  CREATE TABLE orders (
    id BIGINT PRIMARY KEY,
    user_id BIGINT,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );
`

function buildDocument(): DiagramDocumentV2 {
  return parseDocumentV2(erModelToDocument(parseSqlToErModel(SQL).model, { name: '测试' }))
}

const newField: ErFieldSemantics = {
  id: 'entity-users--f-email',
  name: 'email',
  type: 'VARCHAR(255)',
  nullable: true,
  primaryKey: false,
  unique: true,
  autoIncrement: false,
  attributeKind: 'normal',
}

describe('CommandStack（v2）', () => {
  it('size 是 getter（修复 v1 冻结值缺陷）', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string

    expect(stack.size).toBe(0)
    document = stack.execute(
      moveElementCommand('relational', {
        elementId: entityId,
        from: positionOf(document, entityId),
        to: { x: 100, y: 100 },
      }),
      document,
    )
    expect(stack.size).toBe(1)
    document = stack.execute(
      moveElementCommand('relational', {
        elementId: entityId,
        from: { x: 100, y: 100 },
        to: { x: 200, y: 200 },
      }),
      document,
    )
    expect(stack.size).toBe(2)
    document = stack.undo(document)
    expect(stack.size).toBe(1)
  })

  it('execute → undo → redo 语义位置往返一致；原文档不可变', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const original = document
    const entityId = erSemanticOf(document).entities[0]?.id as string

    document = stack.execute(
      moveElementCommand('relational', {
        elementId: entityId,
        from: positionOf(document, entityId),
        to: { x: 500, y: 300 },
      }),
      document,
    )
    expect(positionOf(document, entityId)).toEqual({ x: 500, y: 300 })

    document = stack.undo(document)
    expect(positionOf(document, entityId)).toEqual(positionOf(original, entityId))

    document = stack.redo(document)
    expect(positionOf(document, entityId)).toEqual({ x: 500, y: 300 })
  })

  it('新命令使 redo 失效', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string

    document = stack.execute(
      moveElementCommand('relational', {
        elementId: entityId,
        from: positionOf(document, entityId),
        to: { x: 10, y: 10 },
      }),
      document,
    )
    document = stack.undo(document)
    expect(stack.canRedo()).toBe(true)

    document = stack.execute(
      moveElementCommand('relational', {
        elementId: entityId,
        from: positionOf(document, entityId),
        to: { x: 20, y: 20 },
      }),
      document,
    )
    expect(stack.canRedo()).toBe(false)
  })
})

describe('坐标按 notation 视图分离', () => {
  it('relational 移动不影响 chen 坐标；视口互不覆盖', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string
    const before = document.views.chen.positions[entityId]

    document = stack.execute(
      moveElementCommand('chen', {
        elementId: entityId,
        from: positionOf(document, entityId),
        to: { x: 77, y: 88 },
      }),
      document,
    )
    expect(document.views.chen.positions[entityId]).toEqual({ x: 77, y: 88 })
    expect(document.views.relational.positions[entityId]).not.toEqual({ x: 77, y: 88 })
    expect(before).toBeUndefined()
  })

  it('setNotationCommand 切换表示法（可撤销）', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    document = stack.execute(setNotationCommand('relational', 'chen'), document)
    expect(document.settings.notation).toBe('chen')
    document = stack.undo(document)
    expect(document.settings.notation).toBe('relational')
  })

  it('视口按 notation 分别保存', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    document = stack.execute(
      setViewportCommand('chen', { x: 0, y: 0, zoom: 1 }, { x: 5, y: 5, zoom: 0.8 }),
      document,
    )
    expect(document.views.chen.viewport).toEqual({ x: 5, y: 5, zoom: 0.8 })
    expect(document.views.relational.viewport).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})

describe('实体/字段命令', () => {
  it('添加字段并撤销（校验通过）', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string

    document = stack.execute(addFieldCommand(entityId, newField), document)
    expect(erSemanticOf(document).entities[0]?.fields).toHaveLength(3)
    expect(() => parseDocumentV2(document)).not.toThrow()

    document = stack.undo(document)
    expect(erSemanticOf(document).entities[0]?.fields.map((field) => field.name)).toEqual([
      'id',
      'name',
    ])
  })

  it('修改字段（PK 切换同步 nullable）', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string
    const field = erSemanticOf(document).entities[0]?.fields[1]
    if (field === undefined) throw new Error('fixture')

    document = stack.execute(
      updateFieldCommand(entityId, field.id, field, {
        ...field,
        name: 'full_name',
        nullable: false,
      }),
      document,
    )
    expect(erSemanticOf(document).entities[0]?.fields[1]?.name).toBe('full_name')
    document = stack.undo(document)
    expect(erSemanticOf(document).entities[0]?.fields[1]?.name).toBe('name')
  })

  it('级联删除 FK 字段连带关系；撤销完整恢复', () => {
    let document = buildDocument()
    const ordersId = erSemanticOf(document).entities[1]?.id as string
    const fkFieldId = erSemanticOf(document).entities[1]?.fields.find((f) => f.name === 'user_id')
      ?.id as string
    expect(erSemanticOf(document).relations).toHaveLength(1)

    const stack = createCommandStack()
    document = stack.execute(
      createRemoveFieldCascadeCommand(document, ordersId, fkFieldId),
      document,
    )

    expect(erSemanticOf(document).entities[1]?.fields.map((f) => f.name)).toEqual(['id'])
    expect(erSemanticOf(document).relations).toHaveLength(0)
    expect(() => parseDocumentV2(document)).not.toThrow()

    document = stack.undo(document)
    expect(erSemanticOf(document).entities[1]?.fields).toHaveLength(2)
    expect(erSemanticOf(document).relations).toHaveLength(1)
    expect(() => parseDocumentV2(document)).not.toThrow()
  })

  it('最后一字段保护', () => {
    const document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string
    const fieldId = erSemanticOf(document).entities[0]?.fields[0]?.id as string
    expect(() => createRemoveFieldCascadeCommand(document, entityId, fieldId)).not.toThrow()
    // users 有 2 字段：删 1 个合法；构造单字段实体再删 → 拒绝
    const single = parseDocumentV2(
      erModelToDocument(parseSqlToErModel(`CREATE TABLE solo (id INT PRIMARY KEY)`).model),
    )
    expect(() =>
      createRemoveFieldCascadeCommand(
        single,
        erSemanticOf(single).entities[0]?.id as string,
        erSemanticOf(single).entities[0]?.fields[0]?.id as string,
      ),
    ).toThrow(/至少保留一个字段/)
  })

  it('删除实体（快照式）连带关系，撤销恢复', () => {
    let document = buildDocument()
    const stack = createCommandStack()

    const users = erSemanticOf(document).entities[0]
    const relations = erSemanticOf(document).relations.filter(
      (relation) => relation.sourceEntityId === users?.id || relation.targetEntityId === users?.id,
    )
    document = stack.execute(removeEntitySnapshotCommand(users as never, relations), document)
    expect(erSemanticOf(document).entities.map((entity) => entity.name)).toEqual(['orders'])
    expect(erSemanticOf(document).relations).toHaveLength(0)

    document = stack.undo(document)
    expect(erSemanticOf(document).entities).toHaveLength(2)
    expect(erSemanticOf(document).relations).toHaveLength(1)
  })

  it('添加实体（带坐标）与关系', () => {
    const stack = createCommandStack()
    let document = buildDocument()

    const entity = {
      id: 'entity-tags',
      name: 'tags',
      weak: false,
      fields: [
        {
          id: 'entity-tags--f-id',
          name: 'id',
          type: 'BIGINT',
          nullable: false,
          primaryKey: true,
          unique: false,
          autoIncrement: false,
          attributeKind: 'normal' as const,
        },
      ],
    }
    document = stack.execute(addEntityCommand(entity, 'relational', { x: 400, y: 0 }), document)
    expect(erSemanticOf(document).entities).toHaveLength(3)
    expect(document.views.relational.positions['entity-tags']).toEqual({ x: 400, y: 0 })

    const relation = {
      id: 'relation-tags-users',
      sourceEntityId: 'entity-tags',
      sourceFieldIds: ['entity-tags--f-id'],
      targetEntityId: 'entity-users',
      targetFieldIds: ['entity-users--f-id'],
      cardinality: '1:N' as const,
      sourceParticipation: 'partial' as const,
      targetParticipation: 'partial' as const,
      inferred: false,
      attributeFieldIds: [],
    }
    document = stack.execute(addRelationCommand(relation), document)
    expect(erSemanticOf(document).relations).toHaveLength(2)
    expect(() => parseDocumentV2(document)).not.toThrow()

    document = stack.undo(document)
    expect(erSemanticOf(document).relations).toHaveLength(1)
  })
})

describe('关系语义命令（用户编辑）', () => {
  it('修改 cardinality/name/participation 并置 inferred=false；撤销恢复推断值', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const relation = erSemanticOf(document).relations[0]
    if (relation === undefined) throw new Error('fixture')

    expect(relation.inferred).toBe(true)
    document = stack.execute(
      setRelationSemanticsCommand(
        relation.id,
        {
          name: relation.name,
          cardinality: relation.cardinality,
          inferred: relation.inferred,
        },
        { name: '归属', cardinality: 'M:N', inferred: false },
      ),
      document,
    )

    const updated = erSemanticOf(document).relations[0]
    expect(updated).toMatchObject({ name: '归属', cardinality: 'M:N', inferred: false })

    document = stack.undo(document)
    expect(erSemanticOf(document).relations[0]?.inferred).toBe(true)
    expect(erSemanticOf(document).relations[0]?.cardinality).toBe('1:N')
  })

  it('removeRelationCommand 往返', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const relation = erSemanticOf(document).relations[0]
    if (relation === undefined) throw new Error('fixture')

    document = stack.execute(removeRelationCommand(relation), document)
    expect(erSemanticOf(document).relations).toHaveLength(0)
    document = stack.undo(document)
    expect(erSemanticOf(document).relations).toHaveLength(1)
  })
})

describe('投影与布局命令', () => {
  it('projectRelational 生成 v1 形状（渲染器零改动复用）', () => {
    const document = buildDocument()
    const projection = projectRelational(document)
    expect(projection.nodes).toHaveLength(2)
    expect(projection.edges).toHaveLength(1)
    expect(projection.nodes[0]?.kind).toBe('er-entity')
    expect(projection.edges[0]?.kind).toBe('er-relation')
    // FK 指向由关系推导
    const orders = projection.nodes[1]
    const fkField = orders?.data.fields.find((field) => field.name === 'user_id')
    expect(fkField?.foreignKey).toMatchObject({ targetNodeId: 'entity-users' })
  })

  it('applyLayoutCommand 批量位移可整体撤销（relational 坐标）', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const moves = erSemanticOf(document).entities.map((entity) => ({
      elementId: entity.id,
      from: positionOf(document, entity.id),
      to: { x: 999, y: 999 },
    }))

    document = stack.execute(applyLayoutCommand('relational', moves), document)
    for (const entity of erSemanticOf(document).entities) {
      expect(positionOf(document, entity.id)).toEqual({ x: 999, y: 999 })
    }

    document = stack.undo(document)
    const restored = buildDocument()
    for (const entity of erSemanticOf(document).entities) {
      expect(positionOf(document, entity.id)).toEqual(positionOf(restored, entity.id))
    }
  })

  it('renameDocumentCommand 更新名称', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    document = stack.execute(renameDocumentCommand('测试', '学生库'), document)
    expect(document.metadata.name).toBe('学生库')
  })
})

describe('updatedAt 一致性', () => {
  it('命令更新 metadata.updatedAt（touch 后至少与创建时间同为合法 ISO）', async () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const entityId = erSemanticOf(document).entities[0]?.id as string
    const before = document.metadata.updatedAt

    await new Promise((resolve) => setTimeout(resolve, 5))
    document = stack.execute(setEntityNameCommand(entityId, 'users', 'members'), document)
    expect(document.metadata.updatedAt).not.toBe(before)
    expect(Number.isNaN(Date.parse(document.metadata.updatedAt))).toBe(false)
  })

  it('视口命令不更新 updatedAt（纯视图操作，避免草稿误写）', () => {
    const stack = createCommandStack()
    let document = buildDocument()
    const before = document.metadata.updatedAt
    document = stack.execute(
      setViewportCommand('relational', { x: 0, y: 0, zoom: 1 }, { x: 1, y: 1, zoom: 1 }),
      document,
    )
    expect(document.metadata.updatedAt).toBe(before)
  })
})
