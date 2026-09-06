import { newSequenceSemantic, type SequenceMessage } from '../document/sequence'

/**
 * 交互脚本 DSL → UML 时序图专用语义（C3 / ADR-016，确定性解析，无 LLM）。
 *
 * 语法（行导向，向后兼容 v0.11 脚本）：
 * - `actor 名称` / `participant 名称`：声明参与者；
 * - `A -> B: 消息` / `A --> B: 返回` / `A -> A: 自身处理`：消息按书写顺序获得 order；
 * - `activate 名称` / `deactivate 名称`：激活条区间（activate 后到 deactivate 前的消息区间；
 *   未闭合的 activate 以最后一条消息收尾）；
 * - `alt 条件` / `opt 条件` / `loop 条件` / `end`：组合片段（嵌套支持；区间为块内首末消息）。
 *
 * 未识别的行产生 warning（不猜测）。
 */

export interface ParsedSequenceDiagram {
  semantic: ReturnType<typeof newSequenceSemantic>
  warnings: string[]
}

const PARTICIPANT_PATTERN = /^(actor|participant)\s+([^\s]+)$/
const MESSAGE_PATTERN = /^([^\s]+)\s*(-->|->->>|->>|->)\s*([^\s:]+)(?:\s*:\s*(.*))?$/
const ACTIVATE_PATTERN = /^activate\s+([^\s]+)$/
const DEACTIVATE_PATTERN = /^deactivate\s+([^\s]+)$/
const FRAGMENT_OPEN_PATTERN = /^(alt|opt|loop)\s*(.*)$/
const FRAGMENT_CLOSE_PATTERN = /^end$/

export function parseSequenceScript(source: string): ParsedSequenceDiagram {
  const warnings: string[] = []
  const semantic = newSequenceSemantic()
  const nameToId = new Map<string, string>()
  let order = 0

  const openActivations: Array<{ participantId: string; fromOrder: number; id: string }> = []
  const openFragments: Array<{
    type: 'alt' | 'opt' | 'loop'
    condition: string
    fromOrder: number
    id: string
  }> = []
  let activationCount = 0
  let fragmentCount = 0

  const lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim()
    if (line.length === 0 || line.startsWith('//') || line.startsWith('#')) continue
    const at = index + 1

    const participantMatch = PARTICIPANT_PATTERN.exec(line)
    if (participantMatch !== null) {
      const kind = participantMatch[1] as 'actor' | 'participant'
      const name = participantMatch[2]!
      if (nameToId.has(name)) {
        warnings.push(`第 ${at} 行：参与者 ${name} 重复声明，已忽略`)
        continue
      }
      const id = `seq-${name}`
      nameToId.set(name, id)
      semantic.participants.push({ id, kind, name })
      continue
    }

    const activateMatch = ACTIVATE_PATTERN.exec(line)
    if (activateMatch !== null) {
      const participantId = nameToId.get(activateMatch[1]!)
      if (participantId === undefined) {
        warnings.push(`第 ${at} 行：activate 引用了未声明的参与者 ${activateMatch[1]}`)
        continue
      }
      activationCount += 1
      openActivations.push({ participantId, fromOrder: order, id: `act-${activationCount}` })
      continue
    }

    const deactivateMatch = DEACTIVATE_PATTERN.exec(line)
    if (deactivateMatch !== null) {
      const participantId = nameToId.get(deactivateMatch[1]!)
      const openIndex = openActivations.findIndex((item) => item.participantId === participantId)
      if (participantId === undefined || openIndex === -1) {
        warnings.push(`第 ${at} 行：deactivate 没有对应的 activate`)
        continue
      }
      const open = openActivations.splice(openIndex, 1)[0]!
      semantic.activations.push({
        id: open.id,
        participantId: open.participantId,
        fromOrder: open.fromOrder,
        toOrder: Math.max(open.fromOrder, order - 1),
      })
      continue
    }

    const fragmentOpen = FRAGMENT_OPEN_PATTERN.exec(line)
    if (fragmentOpen !== null) {
      fragmentCount += 1
      openFragments.push({
        type: fragmentOpen[1] as 'alt' | 'opt' | 'loop',
        condition: (fragmentOpen[2] ?? '').trim(),
        fromOrder: order,
        id: `frag-${fragmentCount}`,
      })
      continue
    }
    if (FRAGMENT_CLOSE_PATTERN.test(line)) {
      const open = openFragments.pop()
      if (open === undefined) {
        warnings.push(`第 ${at} 行：end 没有对应的 alt/opt/loop 块`)
        continue
      }
      semantic.fragments.push({
        id: open.id,
        type: open.type,
        condition: open.condition,
        fromOrder: open.fromOrder,
        toOrder: Math.max(open.fromOrder, order - 1),
        participantIds: [],
      })
      continue
    }

    const messageMatch = MESSAGE_PATTERN.exec(line)
    if (messageMatch !== null) {
      const [, sourceName, arrow, targetName, label] = messageMatch
      const sourceId = nameToId.get(sourceName!)
      const targetId = nameToId.get(targetName!)
      if (sourceId === undefined || targetId === undefined) {
        const missing = sourceId === undefined ? sourceName! : targetName!
        warnings.push(`第 ${at} 行：参与者 ${missing} 未声明（先 actor/participant 声明再发消息）`)
        continue
      }
      const kind = arrow === '-->' ? 'return' : sourceId === targetId ? 'self-message' : 'message'
      const message: SequenceMessage = {
        id: `msg-${order + 1}`,
        kind,
        sourceParticipantId: sourceId,
        targetParticipantId: targetId,
        label: (label ?? '').trim(),
        order,
      }
      semantic.messages.push(message)
      order += 1
      continue
    }

    warnings.push(`第 ${at} 行：无法识别的语句「${line.slice(0, 40)}」`)
  }

  // 未闭合的 activate 以最后一条消息收尾
  for (const open of openActivations) {
    semantic.activations.push({
      id: open.id,
      participantId: open.participantId,
      fromOrder: open.fromOrder,
      toOrder: Math.max(open.fromOrder, order - 1),
    })
    warnings.push(`activate ${open.participantId} 未闭合，已按最后一条消息收尾`)
  }
  for (const open of openFragments) {
    semantic.fragments.push({
      id: open.id,
      type: open.type,
      condition: open.condition,
      fromOrder: open.fromOrder,
      toOrder: Math.max(open.fromOrder, order - 1),
      participantIds: [],
    })
    warnings.push(`${open.type} 块未 end，已按最后一条消息收尾`)
  }

  return { semantic, warnings }
}
