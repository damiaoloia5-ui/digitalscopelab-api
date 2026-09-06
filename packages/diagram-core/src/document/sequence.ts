import { z } from 'zod'

/**
 * UML 时序图专用语义模型（C3 / ADR-016）。
 *
 * 不塞进自由 Graph：时序的 Y 轴由 Message Order 决定，激活条/组合片段
 * 是生命线上的区间对象，与节点-连线模型不同构。
 * 文档级约定：
 * - views.relational.positions 存参与者水平位置（y 由布局固定）；
 * - 消息 Y、片段框、激活条全部由 order 区间推导（渲染与导出共用同一推导）。
 */

export const SEQUENCE_PARTICIPANT_KINDS = ['actor', 'participant'] as const
export type SequenceParticipantKind = (typeof SEQUENCE_PARTICIPANT_KINDS)[number]

export const SEQUENCE_MESSAGE_KINDS = ['message', 'return', 'self-message'] as const
export type SequenceMessageKind = (typeof SEQUENCE_MESSAGE_KINDS)[number]

export const SEQUENCE_FRAGMENT_TYPES = ['alt', 'opt', 'loop'] as const
export type SequenceFragmentType = (typeof SEQUENCE_FRAGMENT_TYPES)[number]

export const sequenceParticipantSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(SEQUENCE_PARTICIPANT_KINDS),
  name: z.string().min(1),
  stereotype: z.string().optional(),
})

export const sequenceMessageSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(SEQUENCE_MESSAGE_KINDS),
  sourceParticipantId: z.string().min(1),
  targetParticipantId: z.string().min(1),
  label: z.string().default(''),
  /** 时间轴序号（0-based，可重排；同号消息按声明顺序渲染） */
  order: z.number().int().min(0),
})

export const sequenceActivationSchema = z.object({
  id: z.string().min(1),
  participantId: z.string().min(1),
  /** 覆盖 order 区间 [fromOrder, toOrder]（闭区间，两端都参与渲染） */
  fromOrder: z.number().int().min(0),
  toOrder: z.number().int().min(0),
})

export const sequenceFragmentSchema = z.object({
  id: z.string().min(1),
  type: z.enum(SEQUENCE_FRAGMENT_TYPES),
  /** alt/opt 的条件文本；loop 的循环条件 */
  condition: z.string().default(''),
  fromOrder: z.number().int().min(0),
  toOrder: z.number().int().min(0),
  /** 片段横跨的参与者（空 = 全部参与者） */
  participantIds: z.array(z.string()).default([]),
})

export const sequenceSemanticSchema = z.object({
  kind: z.literal('sequence'),
  participants: z.array(sequenceParticipantSchema),
  messages: z.array(sequenceMessageSchema),
  activations: z.array(sequenceActivationSchema).default([]),
  fragments: z.array(sequenceFragmentSchema).default([]),
})

export type SequenceParticipant = z.infer<typeof sequenceParticipantSchema>
export type SequenceMessage = z.infer<typeof sequenceMessageSchema>
export type SequenceActivation = z.infer<typeof sequenceActivationSchema>
export type SequenceFragment = z.infer<typeof sequenceFragmentSchema>
export type SequenceSemanticModel = z.infer<typeof sequenceSemanticSchema>

export function newSequenceSemantic(): SequenceSemanticModel {
  return { kind: 'sequence', participants: [], messages: [], activations: [], fragments: [] }
}

/* ---------------- 领域校验（错误/警告） ---------------- */

export interface SequenceIssue {
  severity: 'error' | 'warning' | 'info'
  message: string
  participantId?: string
  messageId?: string
  activationId?: string
  fragmentId?: string
}

export function validateSequenceSemantic(semantic: SequenceSemanticModel): SequenceIssue[] {
  const issues: SequenceIssue[] = []
  const participantIds = new Set<string>()

  semantic.participants.forEach((participant, index) => {
    if (participantIds.has(participant.id)) {
      issues.push({
        severity: 'error',
        message: `参与者 id 重复：${participant.id}`,
        participantId: participant.id,
      })
      return
    }
    participantIds.add(participant.id)
    if (participant.name.length === 0) {
      issues.push({
        severity: 'error',
        message: `第 ${index + 1} 个参与者缺少名称`,
        participantId: participant.id,
      })
    }
  })

  const orders = new Map<number, number>()
  for (const message of semantic.messages) {
    if (
      !participantIds.has(message.sourceParticipantId) ||
      !participantIds.has(message.targetParticipantId)
    ) {
      issues.push({
        severity: 'error',
        message: `消息 ${message.id} 引用了不存在的参与者`,
        messageId: message.id,
      })
    }
    if (
      message.kind !== 'self-message' &&
      message.sourceParticipantId === message.targetParticipantId
    ) {
      issues.push({
        severity: 'warning',
        message: `消息 ${message.id} 源与目标相同，建议使用自消息类型`,
        messageId: message.id,
      })
    }
    if (message.label.length === 0 && message.kind !== 'return') {
      issues.push({
        severity: 'warning',
        message: `消息 ${message.id} 缺少文本`,
        messageId: message.id,
      })
    }
    orders.set(message.order, (orders.get(message.order) ?? 0) + 1)
  }
  for (const [order, count] of orders) {
    if (count > 1) {
      issues.push({
        severity: 'info',
        message: `${count} 条消息共享序号 ${order}（按声明顺序渲染）`,
      })
    }
  }

  const maxOrder = semantic.messages.reduce((max, message) => Math.max(max, message.order), -1)
  for (const activation of semantic.activations) {
    if (!participantIds.has(activation.participantId)) {
      issues.push({
        severity: 'error',
        message: `激活条 ${activation.id} 引用了不存在的参与者`,
        activationId: activation.id,
      })
    }
    if (activation.fromOrder > activation.toOrder) {
      issues.push({
        severity: 'error',
        message: `激活条 ${activation.id} 区间颠倒（from > to）`,
        activationId: activation.id,
      })
    }
    if (activation.toOrder > maxOrder) {
      issues.push({
        severity: 'warning',
        message: `激活条 ${activation.id} 超出最后一条消息的序号`,
        activationId: activation.id,
      })
    }
  }

  for (const fragment of semantic.fragments) {
    const covered = semantic.messages.some(
      (message) => message.order >= fragment.fromOrder && message.order <= fragment.toOrder,
    )
    if (fragment.fromOrder > fragment.toOrder) {
      issues.push({
        severity: 'error',
        message: `片段 ${fragment.id} 区间颠倒（from > to）`,
        fragmentId: fragment.id,
      })
    }
    if (!covered) {
      issues.push({
        severity: 'warning',
        message: `片段 ${fragment.id} 未覆盖任何消息`,
        fragmentId: fragment.id,
      })
    }
    for (const participantId of fragment.participantIds) {
      if (!participantIds.has(participantId)) {
        issues.push({
          severity: 'error',
          message: `片段 ${fragment.id} 引用了不存在的参与者 ${participantId}`,
          fragmentId: fragment.id,
        })
      }
    }
  }

  return issues
}

/* ---------------- v0.11 graph → sequence 迁移 ---------------- */

/**
 * v0.11 的 UML_SEQUENCE 文档使用自由 graph 语义（actor/participant 元素 +
 * message 连线）。此处升级为专用 sequence 语义（一次性转换，用户数据零丢失）。
 */
export function migrateGraphToSequence(semantic: {
  elements: Array<{ id: string; kind: string; data: Record<string, unknown> }>
  connections: Array<{
    id: string
    kind: string
    sourceElementId: string
    targetElementId: string
    data: Record<string, unknown>
  }>
}): SequenceSemanticModel {
  const participants: SequenceParticipant[] = semantic.elements.map((element) => ({
    id: element.id,
    kind: element.kind === 'actor' ? 'actor' : 'participant',
    name: typeof element.data.name === 'string' ? element.data.name : element.id,
    stereotype: typeof element.data.stereotype === 'string' ? element.data.stereotype : undefined,
  }))
  const messages: SequenceMessage[] = semantic.connections.map((connection, index) => ({
    id: connection.id,
    kind: (SEQUENCE_MESSAGE_KINDS as readonly string[]).includes(connection.kind)
      ? (connection.kind as SequenceMessageKind)
      : 'message',
    sourceParticipantId: connection.sourceElementId,
    targetParticipantId: connection.targetElementId,
    label: typeof connection.data.label === 'string' ? connection.data.label : '',
    order: typeof connection.data.order === 'number' ? connection.data.order : index,
  }))
  return { kind: 'sequence', participants, messages, activations: [], fragments: [] }
}

/* ---------------- 示例文档 ---------------- */

export function sampleSequenceSemantic(): SequenceSemanticModel {
  return {
    kind: 'sequence',
    participants: [
      { id: 'user', kind: 'actor', name: '用户' },
      { id: 'page', kind: 'participant', name: '登录页' },
      { id: 'auth', kind: 'participant', name: '认证服务' },
      { id: 'db', kind: 'participant', name: '用户库' },
    ],
    messages: [
      {
        id: 'msg-1',
        kind: 'message',
        sourceParticipantId: 'user',
        targetParticipantId: 'page',
        label: '输入账号密码',
        order: 0,
      },
      {
        id: 'msg-2',
        kind: 'message',
        sourceParticipantId: 'page',
        targetParticipantId: 'auth',
        label: '校验凭据',
        order: 1,
      },
      {
        id: 'msg-3',
        kind: 'message',
        sourceParticipantId: 'auth',
        targetParticipantId: 'db',
        label: '查询用户',
        order: 2,
      },
      {
        id: 'msg-4',
        kind: 'return',
        sourceParticipantId: 'auth',
        targetParticipantId: 'page',
        label: '签发会话',
        order: 3,
      },
    ],
    activations: [{ id: 'act-auth', participantId: 'auth', fromOrder: 1, toOrder: 3 }],
    fragments: [
      {
        id: 'frag-1',
        type: 'opt',
        condition: '开启验证码校验',
        fromOrder: 1,
        toOrder: 2,
        participantIds: [],
      },
    ],
  }
}
