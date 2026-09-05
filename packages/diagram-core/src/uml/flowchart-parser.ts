import { newGraphConnection, newGraphElement } from '../document/graph'
import type { GraphConnection, GraphElement } from '../document/graph'

/**
 * 流程脚本 DSL → 流程图（F4 / ADR-014，确定性解析，无 LLM）。
 *
 * 语法（行导向）：
 * - 节点声明：`<kind> <id> <文本>`，kind ∈ start/end/process/decision/input/output/document/connector；
 *   也可写 `<kind> <文本>`（id 由文本自动生成，同一文本复用同一节点）；
 * - 流向：`A --> B`、`A --> B[分支标签]`（方括号为分支标签，决策分支用）；
 * - 未声明 kind 的 id 出现在流向下时产生 warning（不猜测节点类型）；
 * - 注释行：`//` 或 `#` 开头。
 */

export interface ParsedFlowchartDiagram {
  elements: GraphElement[]
  connections: GraphConnection[]
  warnings: string[]
}

const NODE_KINDS = new Set([
  'start',
  'end',
  'process',
  'decision',
  'input',
  'output',
  'document',
  'connector',
])

const NODE_PATTERN = /^(\w+)\s+([^\s]+)(?:\s+(.+))?$/
const FLOW_PATTERN = /^([^\s]+)\s*-->\s*([^\s[]+)\s*(?:\[([^\]]*)\])?$/

export function parseFlowchartScript(source: string): ParsedFlowchartDiagram {
  const warnings: string[] = []
  const elements: GraphElement[] = []
  const connections: GraphConnection[] = []
  const idToElement = new Map<string, GraphElement>()
  const textToId = new Map<string, string>()
  const knownIds = new Set<string>()
  let connectionIndex = 0

  const lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim()
    if (line.length === 0 || line.startsWith('//') || line.startsWith('#')) continue

    const flowMatch = FLOW_PATTERN.exec(line)
    if (flowMatch !== null) {
      const [, fromId, toId, label] = flowMatch
      if (!knownIds.has(fromId!) || !knownIds.has(toId!)) {
        const missing = knownIds.has(fromId!) ? toId! : fromId!
        warnings.push(`第 ${index + 1} 行：引用了未声明的节点 ${missing}（需先声明节点）`)
        continue
      }
      connectionIndex += 1
      connections.push(
        newGraphConnection(
          'flow',
          fromId!,
          toId!,
          label !== undefined ? { label: label.trim() } : {},
          `flow-${connectionIndex}`,
        ),
      )
      continue
    }

    const nodeMatch = NODE_PATTERN.exec(line)
    if (nodeMatch !== null && NODE_KINDS.has(nodeMatch[1]!)) {
      const kind = nodeMatch[1]!
      const nodeId = nodeMatch[2]!
      const text = (nodeMatch[3] ?? nodeId).trim()
      if (idToElement.has(nodeId)) {
        warnings.push(`第 ${index + 1} 行：节点 ${nodeId} 重复声明，已忽略`)
        continue
      }
      const element = newGraphElement(kind, { name: text }, nodeId)
      elements.push(element)
      idToElement.set(nodeId, element)
      knownIds.add(nodeId)
      textToId.set(text, nodeId)
      continue
    }

    warnings.push(`第 ${index + 1} 行：无法识别的语句「${line.slice(0, 40)}」`)
  }

  return { elements, connections, warnings }
}
