import { describe, expect, it } from 'vitest'

import type { ErFieldData } from './types'
import { erModelToDocument } from './er-to-document'
import { parseDocument } from './schema'
import type { DiagramDocument } from './types'
import {
  addFieldCommand,
  createRemoveFieldCascadeCommand,
  addNodeCommand,
  addRelationCommand,
  applyLayoutCommand,
  createCommandStack,
  moveNodeCommand,
  removeNodeCommand,
  removeRelationCommand,
  renameDocumentCommand,
  setEntityNameCommand,
} from './commands'

function makeDocument(): DiagramDocument {
  const document = erModelToDocument({
    entities: [
      {
        name: 'users',
        fields: [
          {
            name: 'id',
            type: 'BIGINT',
            nullable: false,
            primaryKey: true,
            unique: false,
            autoIncrement: true,
          },
          {
            name: 'name',
            type: 'VARCHAR(50)',
            nullable: false,
            primaryKey: false,
            unique: false,
            autoIncrement: false,
          },
        ],
      },
    ],
    relations: [],
  })
  return parseDocument(document)
}

const newField: ErFieldData = {
  id: 'entity-users--f-email',
  name: 'email',
  type: 'VARCHAR(255)',
  nullable: true,
  primaryKey: false,
  unique: true,
  autoIncrement: false,
}

describe('CommandStack', () => {
  it('execute → undo → redo 往返一致', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    const original = document
    const nodeId = document.nodes[0]?.id as string
    const from = document.nodes[0]?.position as { x: number; y: number }
    const to = { x: 500, y: 300 }

    document = stack.execute(moveNodeCommand(nodeId, from, to), document)
    expect(document.nodes[0]?.position).toEqual(to)
    expect(stack.canUndo()).toBe(true)

    document = stack.undo(document)
    expect(document.nodes[0]?.position).toEqual(from)

    document = stack.redo(document)
    expect(document.nodes[0]?.position).toEqual(to)

    // 原文档对象未被改动（不可变性）
    expect(original.nodes[0]?.position).toEqual(from)
  })

  it('新命令使 redo 失效', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    const nodeId = document.nodes[0]?.id as string
    const from = document.nodes[0]?.position as { x: number; y: number }

    document = stack.execute(moveNodeCommand(nodeId, from, { x: 10, y: 10 }), document)
    document = stack.undo(document)
    expect(stack.canRedo()).toBe(true)

    document = stack.execute(moveNodeCommand(nodeId, from, { x: 20, y: 20 }), document)
    expect(stack.canRedo()).toBe(false)
  })

  it('添加字段与撤销', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    const nodeId = document.nodes[0]?.id as string

    document = stack.execute(addFieldCommand(nodeId, newField), document)
    expect(document.nodes[0]?.data.fields).toHaveLength(3)
    expect(() => parseDocument(document)).not.toThrow()

    document = stack.undo(document)
    expect(document.nodes[0]?.data.fields.map((field) => field.name)).toEqual(['id', 'name'])

    document = stack.redo(document)
    expect(document.nodes[0]?.data.fields[2]?.name).toBe('email')
  })

  it('重命名实体与撤销', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    const nodeId = document.nodes[0]?.id as string

    document = stack.execute(setEntityNameCommand(nodeId, 'users', 'members'), document)
    expect(document.nodes[0]?.data.name).toBe('members')

    document = stack.undo(document)
    expect(document.nodes[0]?.data.name).toBe('users')
  })

  it('删除节点连带边并可恢复', () => {
    const document2 = erModelToDocument({
      entities: [
        {
          name: 'a',
          fields: [
            {
              name: 'id',
              type: 'INT',
              nullable: false,
              primaryKey: true,
              unique: false,
              autoIncrement: false,
            },
          ],
        },
        {
          name: 'b',
          fields: [
            {
              name: 'aid',
              type: 'INT',
              nullable: true,
              primaryKey: false,
              unique: false,
              autoIncrement: false,
            },
          ],
        },
      ],
      relations: [
        {
          sourceEntity: 'b',
          sourceFields: ['aid'],
          targetEntity: 'a',
          targetFields: ['id'],
          cardinality: '1:N',
          sourceParticipation: 'partial',
          targetParticipation: 'partial',
          inferred: true,
        },
      ],
    })
    const stack = createCommandStack()
    let document = parseDocument(document2)

    const nodeA = document.nodes.find((node) => node.data.name === 'a')
    if (nodeA === undefined) throw new Error('fixture 缺少节点')
    const relatedEdges = document.edges.filter(
      (edge) => edge.source.nodeId === nodeA.id || edge.target.nodeId === nodeA.id,
    )
    expect(relatedEdges).toHaveLength(1)

    document = stack.execute(removeNodeCommand(nodeA, relatedEdges), document)
    expect(document.nodes.map((node) => node.data.name)).toEqual(['b'])
    expect(document.edges).toHaveLength(0)

    document = stack.undo(document)
    expect(document.nodes).toHaveLength(2)
    expect(document.edges).toHaveLength(1)
    expect(() => parseDocument(document)).not.toThrow()
  })

  it('布局命令批量移动并可整体撤销', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    const nodeId = document.nodes[0]?.id as string
    const from = document.nodes[0]?.position as { x: number; y: number }

    document = stack.execute(
      applyLayoutCommand([{ nodeId, from, to: { x: 999, y: 999 } }]),
      document,
    )
    expect(document.nodes[0]?.position).toEqual({ x: 999, y: 999 })

    document = stack.undo(document)
    expect(document.nodes[0]?.position).toEqual(from)
  })

  it('文档重命名命令', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    document = stack.execute(renameDocumentCommand('未命名', '学生库'), document)
    expect(document.metadata.name).toBe('学生库')
    document = stack.undo(document)
    expect(document.metadata.name).toBe('未命名')
  })

  it('添加节点与关系命令往返', () => {
    const stack = createCommandStack()
    let document = makeDocument()
    const newNode = {
      id: 'entity-orders',
      kind: 'er-entity' as const,
      position: { x: 400, y: 0 },
      data: {
        name: 'orders',
        fields: [
          {
            id: 'entity-orders--f-id',
            name: 'id',
            type: 'BIGINT',
            nullable: false,
            primaryKey: true,
            unique: false,
            autoIncrement: false,
          },
        ],
      },
    }
    document = stack.execute(addNodeCommand(newNode), document)
    expect(document.nodes).toHaveLength(2)

    const edge = {
      id: 'relation-orders-to-users',
      kind: 'er-relation' as const,
      source: { nodeId: 'entity-orders', fieldIds: ['entity-orders--f-id'] },
      target: { nodeId: 'entity-users', fieldIds: ['entity-users--f-id'] },
    }
    document = stack.execute(addRelationCommand(edge), document)
    expect(document.edges).toHaveLength(1)
    expect(() => parseDocument(document)).not.toThrow()

    document = stack.undo(document)
    expect(document.edges).toHaveLength(0)

    document = stack.execute(removeRelationCommand(edge), document)
    expect(document.edges).toHaveLength(0)
    document = stack.undo(document)
    expect(document.edges).toHaveLength(1)
  })
})

describe('createRemoveFieldCascadeCommand', () => {
  it('删除字段连带关系边并清理外键指针，撤销完整恢复', () => {
    const document = parseDocument(
      erModelToDocument({
        entities: [
          {
            name: 'a',
            fields: [
              {
                name: 'id',
                type: 'INT',
                nullable: false,
                primaryKey: true,
                unique: false,
                autoIncrement: false,
              },
              {
                name: 'name',
                type: 'VARCHAR(50)',
                nullable: false,
                primaryKey: false,
                unique: false,
                autoIncrement: false,
              },
            ],
          },
          {
            name: 'b',
            fields: [
              {
                name: 'aid',
                type: 'INT',
                nullable: true,
                primaryKey: false,
                unique: false,
                autoIncrement: false,
              },
              {
                name: 'memo',
                type: 'TEXT',
                nullable: true,
                primaryKey: false,
                unique: false,
                autoIncrement: false,
              },
            ],
          },
        ],
        relations: [
          {
            sourceEntity: 'b',
            sourceFields: ['aid'],
            targetEntity: 'a',
            targetFields: ['id'],
            cardinality: '1:N',
            sourceParticipation: 'partial',
            targetParticipation: 'partial',
            inferred: true,
          },
        ],
      }),
    )

    const fieldId = document.nodes[1]?.data.fields[0]?.id as string
    const stack = createCommandStack()
    const next = stack.execute(
      createRemoveFieldCascadeCommand(document, 'entity-b', fieldId),
      document,
    )

    expect(next.nodes[1]?.data.fields).toHaveLength(1)
    expect(next.edges).toHaveLength(0)
    expect(() => parseDocument(next)).not.toThrow()

    const restored = stack.undo(next)
    expect(restored.nodes[1]?.data.fields).toHaveLength(2)
    expect(restored.edges).toHaveLength(1)
    expect(restored.nodes[1]?.data.fields[0]).toEqual(document.nodes[1]?.data.fields[0])
    expect(() => parseDocument(restored)).not.toThrow()
  })

  it('拒绝删除实体的最后一个字段', () => {
    const document = parseDocument(
      erModelToDocument({
        entities: [
          {
            name: 'solo',
            fields: [
              {
                name: 'id',
                type: 'INT',
                nullable: false,
                primaryKey: true,
                unique: false,
                autoIncrement: false,
              },
            ],
          },
        ],
        relations: [],
      }),
    )
    const fieldId = document.nodes[0]?.data.fields[0]?.id as string
    expect(() => createRemoveFieldCascadeCommand(document, 'entity-solo', fieldId)).toThrow(
      /至少保留一个字段/,
    )
  })
})
