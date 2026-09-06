import type { DiagramCommand } from './commands-v2'
import type {
  SequenceActivation,
  SequenceFragment,
  SequenceIssue,
  SequenceMessage,
  SequenceParticipant,
} from './sequence'
import type { DiagramDocumentV2 } from './semantics'

/**
 * 时序图专用命令（C3 / ADR-016）：全部不可变、可撤销。
 * 文档级约定：semantic.kind === 'sequence'；参与者水平位置存
 * views.relational.positions（消息 Y 由 order 推导，不存位置）。
 */

function semanticOf(document: DiagramDocumentV2) {
  if (document.semantic.kind !== 'sequence') {
    throw new Error('该命令仅适用于 UML 时序图文档')
  }
  return document.semantic
}

function withSemantic(
  document: DiagramDocumentV2,
  update: (semantic: ReturnType<typeof semanticOf>) => ReturnType<typeof semanticOf>,
): DiagramDocumentV2 {
  return {
    ...document,
    semantic: update(semanticOf(document)),
    metadata: { ...document.metadata, updatedAt: new Date().toISOString() },
  }
}

function setParticipantPosition(
  document: DiagramDocumentV2,
  participantId: string,
  position: { x: number; y: number } | undefined,
): DiagramDocumentV2 {
  const positions = { ...document.views.relational.positions }
  if (position === undefined) delete positions[participantId]
  else positions[participantId] = position
  return {
    ...document,
    views: { ...document.views, relational: { ...document.views.relational, positions } },
  }
}

/* ---------------- 参与者 ---------------- */

export function addSequenceParticipantCommand(
  participant: SequenceParticipant,
  position: { x: number; y: number },
): DiagramCommand {
  return {
    label: '添加参与者',
    apply: (document) =>
      setParticipantPosition(
        withSemantic(document, (semantic) => ({
          ...semantic,
          participants: [...semantic.participants, participant],
        })),
        participant.id,
        position,
      ),
    revert: (document) =>
      setParticipantPosition(
        withSemantic(document, (semantic) => ({
          ...semantic,
          participants: semantic.participants.filter((item) => item.id !== participant.id),
        })),
        participant.id,
        undefined,
      ),
  }
}

/** 删除参与者并级联删除其消息/激活条，片段横跨列表同步收窄（apply 快照恢复） */
export function removeSequenceParticipantCommand(participantId: string): DiagramCommand {
  let snapshot: {
    participant: SequenceParticipant
    messages: SequenceMessage[]
    activations: SequenceActivation[]
    fragments: SequenceFragment[]
    position: { x: number; y: number } | undefined
  } | null = null
  return {
    label: '删除参与者（级联）',
    apply: (document) => {
      const semantic = semanticOf(document)
      const participant = semantic.participants.find((item) => item.id === participantId)
      if (participant === undefined) return document
      const messages = semantic.messages.filter(
        (message) =>
          message.sourceParticipantId === participantId ||
          message.targetParticipantId === participantId,
      )
      const activations = semantic.activations.filter(
        (item) => item.participantId === participantId,
      )
      snapshot = {
        participant,
        messages,
        activations,
        fragments: semantic.fragments.filter((fragment) =>
          fragment.participantIds.includes(participantId),
        ),
        position: document.views.relational.positions[participantId],
      }
      const messageIds = new Set(messages.map((message) => message.id))
      const activationIds = new Set(activations.map((item) => item.id))
      return setParticipantPosition(
        withSemantic(document, (current) => ({
          ...current,
          participants: current.participants.filter((item) => item.id !== participantId),
          messages: current.messages.filter((item) => !messageIds.has(item.id)),
          activations: current.activations.filter((item) => !activationIds.has(item.id)),
          fragments: current.fragments.map((fragment) => ({
            ...fragment,
            participantIds: fragment.participantIds.filter((id) => id !== participantId),
          })),
        })),
        participantId,
        undefined,
      )
    },
    revert: (document) => {
      if (snapshot === null) return document
      const restore = snapshot
      return setParticipantPosition(
        withSemantic(document, (current) => ({
          ...current,
          participants: [...current.participants, restore.participant],
          messages: [...current.messages, ...restore.messages],
          activations: [...current.activations, ...restore.activations],
          fragments: [
            ...current.fragments,
            ...restore.fragments.map((fragment) => ({
              ...fragment,
              participantIds: fragment.participantIds.filter((id) => id === participantId),
            })),
          ],
        })),
        restore.participant.id,
        restore.position ?? { x: 0, y: 0 },
      )
    },
  }
}

export function updateSequenceParticipantCommand(
  participantId: string,
  patch: Partial<Pick<SequenceParticipant, 'name' | 'kind' | 'stereotype'>>,
): DiagramCommand {
  let previous: SequenceParticipant | null = null
  return {
    label: '更新参与者',
    apply: (document) => {
      const semantic = semanticOf(document)
      const participant = semantic.participants.find((item) => item.id === participantId)
      if (participant === undefined) return document
      previous = participant
      return withSemantic(document, (current) => ({
        ...current,
        participants: current.participants.map((item) =>
          item.id === participantId ? { ...item, ...patch } : item,
        ),
      }))
    },
    revert: (document) => {
      if (previous === null) return document
      const restore = previous
      return withSemantic(document, (current) => ({
        ...current,
        participants: current.participants.map((item) =>
          item.id === participantId ? restore : item,
        ),
      }))
    },
  }
}

/** 参与者水平重排（拖拽提交）：快照含位置 */
export function moveSequenceParticipantCommand(
  participantId: string,
  from: { x: number; y: number },
  to: { x: number; y: number },
): DiagramCommand {
  const setTo = (position: { x: number; y: number }) => (document: DiagramDocumentV2) =>
    setParticipantPosition(document, participantId, position)
  return { label: '移动参与者', apply: setTo(to), revert: setTo(from) }
}

/* ---------------- 消息 ---------------- */

export function addSequenceMessageCommand(message: SequenceMessage): DiagramCommand {
  return {
    label: '添加消息',
    apply: (document) =>
      withSemantic(document, (semantic) => ({
        ...semantic,
        messages: [...semantic.messages, message],
      })),
    revert: (document) =>
      withSemantic(document, (semantic) => ({
        ...semantic,
        messages: semantic.messages.filter((item) => item.id !== message.id),
      })),
  }
}

export function updateSequenceMessageCommand(
  messageId: string,
  patch: Partial<
    Pick<SequenceMessage, 'label' | 'kind' | 'sourceParticipantId' | 'targetParticipantId'>
  >,
): DiagramCommand {
  let previous: SequenceMessage | null = null
  return {
    label: '更新消息',
    apply: (document) => {
      const semantic = semanticOf(document)
      const message = semantic.messages.find((item) => item.id === messageId)
      if (message === undefined) return document
      previous = message
      return withSemantic(document, (current) => ({
        ...current,
        messages: current.messages.map((item) =>
          item.id === messageId ? { ...item, ...patch } : item,
        ),
      }))
    },
    revert: (document) => {
      if (previous === null) return document
      const restore = previous
      return withSemantic(document, (current) => ({
        ...current,
        messages: current.messages.map((item) => (item.id === messageId ? restore : item)),
      }))
    },
  }
}

export function removeSequenceMessageCommand(messageId: string): DiagramCommand {
  let snapshot: SequenceMessage | null = null
  return {
    label: '删除消息',
    apply: (document) => {
      const semantic = semanticOf(document)
      const message = semantic.messages.find((item) => item.id === messageId)
      if (message === undefined) return document
      snapshot = message
      return withSemantic(document, (current) => ({
        ...current,
        messages: current.messages.filter((item) => item.id !== messageId),
      }))
    },
    revert: (document) => {
      if (snapshot === null) return document
      const restore = snapshot
      return withSemantic(document, (current) => ({
        ...current,
        messages: [...current.messages, restore],
      }))
    },
  }
}

/** 消息重排：与目标序号的消息交换 order（两个命令合一次 undo） */
export function reorderSequenceMessageCommand(
  messageId: string,
  fromOrder: number,
  toOrder: number,
): DiagramCommand {
  let swappedId: string | null = null
  let swappedOrder: number | null = null
  return {
    label: '重排消息',
    apply: (document) => {
      const semantic = semanticOf(document)
      const neighbor = semantic.messages.find(
        (item) => item.id !== messageId && item.order === toOrder,
      )
      swappedId = neighbor?.id ?? null
      swappedOrder = neighbor?.order ?? null
      return withSemantic(document, (current) => ({
        ...current,
        messages: current.messages.map((item) => {
          if (item.id === messageId) return { ...item, order: toOrder }
          if (neighbor !== undefined && item.id === neighbor.id)
            return { ...item, order: fromOrder }
          return item
        }),
      }))
    },
    revert: (document) =>
      withSemantic(document, (current) => ({
        ...current,
        messages: current.messages.map((item) => {
          if (item.id === messageId) return { ...item, order: fromOrder }
          if (swappedId !== null && item.id === swappedId && swappedOrder !== null) {
            return { ...item, order: swappedOrder }
          }
          return item
        }),
      })),
  }
}

/* ---------------- 激活条 ---------------- */

export function addSequenceActivationCommand(activation: SequenceActivation): DiagramCommand {
  return {
    label: '添加激活条',
    apply: (document) =>
      withSemantic(document, (semantic) => ({
        ...semantic,
        activations: [...semantic.activations, activation],
      })),
    revert: (document) =>
      withSemantic(document, (semantic) => ({
        ...semantic,
        activations: semantic.activations.filter((item) => item.id !== activation.id),
      })),
  }
}

export function updateSequenceActivationCommand(
  activationId: string,
  patch: Partial<Pick<SequenceActivation, 'participantId' | 'fromOrder' | 'toOrder'>>,
): DiagramCommand {
  let previous: SequenceActivation | null = null
  return {
    label: '更新激活条',
    apply: (document) => {
      const semantic = semanticOf(document)
      const activation = semantic.activations.find((item) => item.id === activationId)
      if (activation === undefined) return document
      previous = activation
      return withSemantic(document, (current) => ({
        ...current,
        activations: current.activations.map((item) =>
          item.id === activationId ? { ...item, ...patch } : item,
        ),
      }))
    },
    revert: (document) => {
      if (previous === null) return document
      const restore = previous
      return withSemantic(document, (current) => ({
        ...current,
        activations: current.activations.map((item) => (item.id === activationId ? restore : item)),
      }))
    },
  }
}

export function removeSequenceActivationCommand(activationId: string): DiagramCommand {
  let snapshot: SequenceActivation | null = null
  return {
    label: '删除激活条',
    apply: (document) => {
      const semantic = semanticOf(document)
      const activation = semantic.activations.find((item) => item.id === activationId)
      if (activation === undefined) return document
      snapshot = activation
      return withSemantic(document, (current) => ({
        ...current,
        activations: current.activations.filter((item) => item.id !== activationId),
      }))
    },
    revert: (document) => {
      if (snapshot === null) return document
      const restore = snapshot
      return withSemantic(document, (current) => ({
        ...current,
        activations: [...current.activations, restore],
      }))
    },
  }
}

/* ---------------- 组合片段 ---------------- */

export function addSequenceFragmentCommand(fragment: SequenceFragment): DiagramCommand {
  return {
    label: '添加片段',
    apply: (document) =>
      withSemantic(document, (semantic) => ({
        ...semantic,
        fragments: [...semantic.fragments, fragment],
      })),
    revert: (document) =>
      withSemantic(document, (semantic) => ({
        ...semantic,
        fragments: semantic.fragments.filter((item) => item.id !== fragment.id),
      })),
  }
}

export function updateSequenceFragmentCommand(
  fragmentId: string,
  patch: Partial<
    Pick<SequenceFragment, 'type' | 'condition' | 'fromOrder' | 'toOrder' | 'participantIds'>
  >,
): DiagramCommand {
  let previous: SequenceFragment | null = null
  return {
    label: '更新片段',
    apply: (document) => {
      const semantic = semanticOf(document)
      const fragment = semantic.fragments.find((item) => item.id === fragmentId)
      if (fragment === undefined) return document
      previous = fragment
      return withSemantic(document, (current) => ({
        ...current,
        fragments: current.fragments.map((item) =>
          item.id === fragmentId ? { ...item, ...patch } : item,
        ),
      }))
    },
    revert: (document) => {
      if (previous === null) return document
      const restore = previous
      return withSemantic(document, (current) => ({
        ...current,
        fragments: current.fragments.map((item) => (item.id === fragmentId ? restore : item)),
      }))
    },
  }
}

export function removeSequenceFragmentCommand(fragmentId: string): DiagramCommand {
  let snapshot: SequenceFragment | null = null
  return {
    label: '删除片段',
    apply: (document) => {
      const semantic = semanticOf(document)
      const fragment = semantic.fragments.find((item) => item.id === fragmentId)
      if (fragment === undefined) return document
      snapshot = fragment
      return withSemantic(document, (current) => ({
        ...current,
        fragments: current.fragments.filter((item) => item.id !== fragmentId),
      }))
    },
    revert: (document) => {
      if (snapshot === null) return document
      const restore = snapshot
      return withSemantic(document, (current) => ({
        ...current,
        fragments: [...current.fragments, restore],
      }))
    },
  }
}

export type { SequenceIssue }
