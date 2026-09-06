import { describe, expect, it } from 'vitest'

import {
  documentV2Schema,
  isSequenceDocument,
  parseDocumentV2,
  sampleSequenceDocument,
} from '../index'
import { createCommandStack } from './commands-v2'
import {
  addSequenceFragmentCommand,
  addSequenceMessageCommand,
  addSequenceParticipantCommand,
  moveSequenceParticipantCommand,
  removeSequenceParticipantCommand,
  reorderSequenceMessageCommand,
  removeSequenceMessageCommand,
} from './commands-sequence'
import { migrateGraphToSequence, validateSequenceSemantic } from './sequence'
import type { SequenceSemanticModel } from './sequence'

describe('sequence 语义模型校验', () => {
  it('示例文档通过 schema 与领域校验', () => {
    const document = sampleSequenceDocument()
    expect(() => parseDocumentV2(document)).not.toThrow()
    expect(isSequenceDocument(document)).toBe(true)
    expect(
      validateSequenceSemantic(document.semantic).filter((issue) => issue.severity === 'error'),
    ).toEqual([])
  })

  it('区间颠倒 / 引用缺失 / 空片段各自报错或告警', () => {
    const semantic: SequenceSemanticModel = {
      kind: 'sequence',
      participants: [{ id: 'a', kind: 'participant', name: 'A' }],
      messages: [
        {
          id: 'm1',
          kind: 'message',
          sourceParticipantId: 'a',
          targetParticipantId: 'ghost',
          label: 'x',
          order: 0,
        },
      ],
      activations: [{ id: 'act1', participantId: 'a', fromOrder: 3, toOrder: 1 }],
      fragments: [
        { id: 'f1', type: 'alt', condition: '', fromOrder: 10, toOrder: 12, participantIds: [] },
      ],
    }
    const issues = validateSequenceSemantic(semantic)
    expect(
      issues.some(
        (issue) => issue.severity === 'error' && issue.message.includes('不存在的参与者'),
      ),
    ).toBe(true)
    expect(
      issues.some(
        (issue) =>
          issue.severity === 'error' &&
          issue.message.includes('激活条') &&
          issue.message.includes('颠倒'),
      ),
    ).toBe(true)
    expect(
      issues.some(
        (issue) => issue.severity === 'warning' && issue.message.includes('未覆盖任何消息'),
      ),
    ).toBe(true)
  })
})

describe('v0.11 graph → sequence 迁移', () => {
  it('元素/连线无损转为参与者/消息（order 保留）', () => {
    const migrated = migrateGraphToSequence({
      elements: [
        { id: 'user', kind: 'actor', data: { name: '用户' } },
        { id: 'page', kind: 'participant', data: { name: '页面' } },
      ],
      connections: [
        {
          id: 'msg-1',
          kind: 'message',
          sourceElementId: 'user',
          targetElementId: 'page',
          data: { label: '打开', order: 0 },
        },
        {
          id: 'msg-2',
          kind: 'return',
          sourceElementId: 'page',
          targetElementId: 'user',
          data: { label: '返回', order: 1 },
        },
      ],
    })
    expect(migrated.participants.map((participant) => participant.kind)).toEqual([
      'actor',
      'participant',
    ])
    expect(migrated.messages.map((message) => [message.kind, message.order])).toEqual([
      ['message', 0],
      ['return', 1],
    ])
  })

  it('v0.11 graph 时序文档经 parseDocumentV2 自动升级', () => {
    const legacy = {
      version: 2,
      type: 'UML_SEQUENCE',
      semantic: {
        kind: 'graph',
        elements: [{ id: 'a', kind: 'participant', data: { name: 'A' } }],
        connections: [
          {
            id: 'm1',
            kind: 'message',
            sourceElementId: 'a',
            targetElementId: 'a',
            data: { label: '自检', order: 0 },
          },
        ],
      },
      views: {
        relational: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
        chen: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
      },
      settings: {
        direction: 'LR',
        snapToGrid: true,
        notation: 'relational',
        chen: { direction: 'LR', attributeSpread: 1 },
      },
      metadata: {
        name: '旧时序',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        source: 'manual',
      },
    }
    const parsed = parseDocumentV2(legacy)
    expect(parsed.semantic.kind).toBe('sequence')
    if (parsed.semantic.kind === 'sequence') {
      expect(parsed.semantic.participants).toHaveLength(1)
      expect(parsed.semantic.messages[0]?.label).toBe('自检')
    }
    // 升级后文档能通过 schema
    expect(documentV2Schema.safeParse(parsed).success).toBe(true)
  })
})

describe('sequence 命令栈', () => {
  it('参与者增删（级联消息）撤销恢复（含位置）', () => {
    const document = sampleSequenceDocument()
    const stack = createCommandStack()

    const moved = stack.execute(
      moveSequenceParticipantCommand('auth', { x: 0, y: 0 }, { x: 420, y: 40 }),
      document,
    )
    expect(moved.views.relational.positions['auth']).toEqual({ x: 420, y: 40 })

    const removed = stack.execute(removeSequenceParticipantCommand('auth'), moved)
    expect(
      removed.semantic.kind === 'sequence' &&
        removed.semantic.messages.every(
          (message) =>
            message.sourceParticipantId !== 'auth' && message.targetParticipantId !== 'auth',
        ),
    ).toBe(true)

    const undone = stack.undo(removed)
    expect(undone.views.relational.positions['auth']).toEqual({ x: 420, y: 40 })
    if (undone.semantic.kind === 'sequence') {
      expect(undone.semantic.participants.some((participant) => participant.id === 'auth')).toBe(
        true,
      )
      expect(undone.semantic.messages.some((message) => message.id === 'msg-2')).toBe(true)
    }
  })

  it('消息重排：order 交换且撤销恢复', () => {
    const document = sampleSequenceDocument()
    const stack = createCommandStack()
    const reordered = stack.execute(reorderSequenceMessageCommand('msg-4', 3, 0), document)
    if (reordered.semantic.kind === 'sequence') {
      expect(reordered.semantic.messages.find((message) => message.id === 'msg-4')?.order).toBe(0)
      expect(reordered.semantic.messages.find((message) => message.id === 'msg-1')?.order).toBe(3)
    }
    const undone = stack.undo(reordered)
    if (undone.semantic.kind === 'sequence') {
      expect(undone.semantic.messages.find((message) => message.id === 'msg-4')?.order).toBe(3)
    }
  })

  it('添加参与者/消息/片段 + 撤销 + schema 校验', () => {
    const document = sampleSequenceDocument()
    const stack = createCommandStack()
    const step1 = stack.execute(
      addSequenceParticipantCommand(
        { id: 'audit', kind: 'participant', name: '审计' },
        { x: 800, y: 40 },
      ),
      document,
    )
    const step2 = stack.execute(
      addSequenceMessageCommand({
        id: 'msg-9',
        kind: 'message',
        sourceParticipantId: 'auth',
        targetParticipantId: 'audit',
        label: '记录日志',
        order: 4,
      }),
      step1,
    )
    const step3 = stack.execute(
      addSequenceFragmentCommand({
        id: 'frag-9',
        type: 'loop',
        condition: '最多三次',
        fromOrder: 0,
        toOrder: 4,
        participantIds: [],
      }),
      step2,
    )
    expect(documentV2Schema.safeParse(step3).success).toBe(true)

    const undone = stack.undo(step3)
    expect(documentV2Schema.safeParse(undone).success).toBe(true)
    if (undone.semantic.kind === 'sequence') {
      expect(undone.semantic.fragments.every((fragment) => fragment.id !== 'frag-9')).toBe(true)
    }

    const undone2 = stack.undo(undone)
    if (undone2.semantic.kind === 'sequence') {
      expect(undone2.semantic.messages.every((message) => message.id !== 'msg-9')).toBe(true)
    }
  })

  it('删除消息撤销恢复', () => {
    const document = sampleSequenceDocument()
    const stack = createCommandStack()
    const removed = stack.execute(removeSequenceMessageCommand('msg-3'), document)
    if (removed.semantic.kind === 'sequence') {
      expect(removed.semantic.messages).toHaveLength(3)
    }
    const undone = stack.undo(removed)
    if (undone.semantic.kind === 'sequence') {
      expect(undone.semantic.messages).toHaveLength(4)
    }
  })
})
