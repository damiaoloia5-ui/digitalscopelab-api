import type { GraphDiagramType, GraphElement } from './graph'
import { newGraphConnection, newGraphElement } from './graph'
import { sampleSequenceSemantic } from './sequence'
import type { GraphDocumentV2, SequenceDocumentV2 } from './semantics'

/**
 * 图形图种文档工厂与示例（F1 / ADR-013）。
 *
 * 视图槽约定：图形图种固定使用 views.relational 作为唯一视图（positions + viewport），
 * views.chen 为保留槽（空 positions + 默认视口）——schema 保持单一形状，避免按图种分叉。
 */

const TYPE_DEFAULTS: Record<GraphDiagramType, { name: string; direction: 'LR' | 'TB' }> = {
  UML_CLASS: { name: '未命名类图', direction: 'TB' },
  FLOWCHART: { name: '未命名流程图', direction: 'TB' },
  UML_USE_CASE: { name: '未命名用例图', direction: 'TB' },
  UML_ACTIVITY: { name: '未命名活动图', direction: 'TB' },
  DFD: { name: '未命名数据流图', direction: 'LR' },
  ARCHITECTURE: { name: '未命名架构图', direction: 'LR' },
  // D13/T14：功能结构默认 TB（层级分解树）；旧文档已保存的 LR 不被重写
  FUNCTIONAL_MODULE: { name: '未命名功能结构图', direction: 'TB' },
}

export interface CreateGraphDocumentOptions {
  name?: string
  source?: 'manual' | 'import' | 'cloud'
}

/** 空白图形图种文档（编辑器“新建”入口） */
export function createGraphDocument(
  type: GraphDiagramType,
  options: CreateGraphDocumentOptions = {},
): GraphDocumentV2 {
  const defaults = TYPE_DEFAULTS[type]
  const now = new Date().toISOString()
  return {
    version: 2,
    type,
    semantic: { kind: 'graph', elements: [], connections: [] },
    views: {
      relational: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
      chen: { positions: {}, viewport: { x: 0, y: 0, zoom: 1 } },
    },
    settings: {
      direction: defaults.direction,
      snapToGrid: true,
      notation: 'relational',
      chen: { direction: 'LR', attributeSpread: 1 },
    },
    metadata: {
      name: options.name ?? defaults.name,
      createdAt: now,
      updatedAt: now,
      source: options.source ?? 'manual',
    },
  }
}

/** 元素 id 生成（编辑器/生成器共用；call-site 保证唯一） */
export function nextGraphId(prefix: string, used: Iterable<string>): string {
  const taken = new Set(used)
  let index = 1
  while (taken.has(`${prefix}-${index}`)) index += 1
  return `${prefix}-${index}`
}

/* ---------------- 每图种示例文档（编辑器模板 + 测试夹具） ---------------- */

/** 类图示例：图形/动物继承 + 可飞接口 + 依赖 */
export function sampleClassDocument(): GraphDocumentV2 {
  const elements: GraphElement[] = [
    newGraphElement(
      'interface',
      {
        name: '飞行动物',
        attributes: [],
        methods: [
          {
            id: 'm-fly',
            name: 'fly',
            returnType: 'void',
            parameters: [],
            visibility: 'public',
            isStatic: false,
            isAbstract: true,
          },
        ],
      },
      'shape-flyable',
    ),
    newGraphElement(
      'abstract-class',
      {
        name: '动物',
        attributes: [
          { id: 'a-name', name: 'name', type: 'String', visibility: 'protected', isStatic: false },
        ],
        methods: [
          {
            id: 'm-eat',
            name: 'eat',
            returnType: 'void',
            parameters: [],
            visibility: 'public',
            isStatic: false,
            isAbstract: false,
          },
          {
            id: 'm-speak',
            name: 'speak',
            returnType: 'void',
            parameters: [],
            visibility: 'public',
            isStatic: false,
            isAbstract: true,
          },
        ],
      },
      'animal',
    ),
    newGraphElement(
      'class',
      {
        name: '鸟',
        attributes: [
          { id: 'a-wings', name: 'wings', type: 'int', visibility: 'private', isStatic: false },
        ],
        methods: [
          {
            id: 'm-speak-2',
            name: 'speak',
            returnType: 'void',
            parameters: [],
            visibility: 'public',
            isStatic: false,
            isAbstract: false,
          },
        ],
      },
      'bird',
    ),
    newGraphElement(
      'class',
      {
        name: '麻雀',
        attributes: [],
        methods: [],
      },
      'sparrow',
    ),
  ]
  return {
    ...createGraphDocument('UML_CLASS', { name: '动物类图示例' }),
    semantic: {
      kind: 'graph',
      elements,
      connections: [
        newGraphConnection('realization', 'bird', 'shape-flyable', {}, 'bird-flyable'),
        newGraphConnection('inheritance', 'bird', 'animal', {}, 'bird-animal'),
        newGraphConnection('inheritance', 'sparrow', 'bird', {}, 'sparrow-bird'),
      ],
    },
  }
}

/** 时序图示例（C3 专用语义：参与者/消息/激活条/opt 片段） */
/** 时序示例（C3 专用语义；settings 与 graph 平台基座一致，时序布局不读 direction） */
export function sampleSequenceDocument(): SequenceDocumentV2 {
  const base = createGraphDocument('FLOWCHART', { name: '用户登录时序示例' })
  return { ...base, type: 'UML_SEQUENCE' as const, semantic: sampleSequenceSemantic() }
}

/** 流程图示例：内容发布流程（开始/输入/决策/过程/结束） */
export function sampleFlowchartDocument(): GraphDocumentV2 {
  const elements: GraphElement[] = [
    newGraphElement('start', { name: '开始' }, 'start'),
    newGraphElement('input', { name: '撰写文章' }, 'write'),
    newGraphElement('process', { name: '提交审核' }, 'submit'),
    newGraphElement('decision', { name: '审核通过？' }, 'review'),
    newGraphElement('process', { name: '修正后重新提交' }, 'fix'),
    newGraphElement('output', { name: '发布上线' }, 'publish'),
    newGraphElement('end', { name: '结束' }, 'end'),
  ]
  return {
    ...createGraphDocument('FLOWCHART', { name: '内容发布流程示例' }),
    semantic: {
      kind: 'graph',
      elements,
      connections: [
        newGraphConnection('flow', 'start', 'write', {}, 'flow-1'),
        newGraphConnection('flow', 'write', 'submit', {}, 'flow-2'),
        newGraphConnection('flow', 'submit', 'review', {}, 'flow-3'),
        newGraphConnection('flow', 'review', 'fix', { label: '否' }, 'flow-4'),
        newGraphConnection('flow', 'fix', 'submit', {}, 'flow-5'),
        newGraphConnection('flow', 'review', 'publish', { label: '是' }, 'flow-6'),
        newGraphConnection('flow', 'publish', 'end', {}, 'flow-7'),
      ],
    },
  }
}
