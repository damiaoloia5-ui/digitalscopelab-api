import { newGraphConnection, newGraphElement } from '../document/graph'
import type { GraphConnection, GraphElement } from '../document/graph'

/**
 * 交互脚本 DSL → UML 时序图（F3 / ADR-014，确定性解析，无 LLM）。
 *
 * 语法（与展示页/示例一致，行导向）：
 * - `actor 名称` / `participant 名称`：声明参与者（actor 画人形）；
 * - `A -> B: 消息`：实线消息；`A --> B: 返回`：虚线返回；`A -> A: 自身处理`：自消息；
 * - `名称 stereotype service` 可选构造型（本实现不解析该行，构造型经检查器编辑）；
 * - 参与者按首次出现顺序排布；消息按书写顺序获得 order（0-based）。
 *
 * 未识别的行产生 warning（不猜测）；冒号后文本为消息标签（可为空）。
 */

export interface ParsedSequenceDiagram {
  elements: GraphElement[]
  connections: GraphConnection[]
  warnings: string[]
}

const PARTICIPANT_PATTERN = /^(actor|participant)\s+([^\s]+)$/
const MESSAGE_PATTERN = /^([^\s]+)\s*(-->|->->>|->>|->)\s*([^\s:]+)(?:\s*:\s*(.*))?$/

export function parseSequenceScript(source: string): ParsedSequenceDiagram {
  const warnings: string[] = []
  const elements: GraphElement[] = []
  const connections: GraphConnection[] = []
  const nameToId = new Map<string, string>()
  let order = 0

  const lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim()
    if (line.length === 0 || line.startsWith('//') || line.startsWith('#')) continue

    const participantMatch = PARTICIPANT_PATTERN.exec(line)
    if (participantMatch !== null) {
      const kind = participantMatch[1] as 'actor' | 'participant'
      const name = participantMatch[2]!
      if (nameToId.has(name)) {
        warnings.push(`第 ${index + 1} 行：参与者 ${name} 重复声明，已忽略`)
        continue
      }
      const id = `seq-${name}`
      nameToId.set(name, id)
      elements.push(newGraphElement(kind, { name }, id))
      continue
    }

    const messageMatch = MESSAGE_PATTERN.exec(line)
    if (messageMatch !== null) {
      const [, sourceName, arrow, targetName, label] = messageMatch
      const sourceId = nameToId.get(sourceName!)
      const targetId = nameToId.get(targetName!)
      if (sourceId === undefined || targetId === undefined) {
        const missing = sourceId === undefined ? sourceName! : targetName!
        warnings.push(
          `第 ${index + 1} 行：参与者 ${missing} 未声明（先 actor/participant 声明再发消息）`,
        )
        continue
      }
      const kind = arrow === '-->' ? 'return' : sourceId === targetId ? 'self-message' : 'message'
      connections.push(
        newGraphConnection(
          kind,
          sourceId,
          targetId,
          { label: (label ?? '').trim(), order },
          `msg-${order + 1}`,
        ),
      )
      order += 1
      continue
    }

    warnings.push(`第 ${index + 1} 行：无法识别的语句「${line.slice(0, 40)}」`)
  }

  return { elements, connections, warnings }
}
