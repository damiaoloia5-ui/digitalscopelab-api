import type { GraphDiagramType, GraphElement } from './graph'
import { newGraphConnection, newGraphElement } from './graph'
import type { GraphDocumentV2 } from './semantics'

/**
 * 图形图种文档工厂与示例（F1 / ADR-013）。
 *
 * 视图槽约定：图形图种固定使用 views.relational 作为唯一视图（positions + viewport），
 * views.chen 为保留槽（空 positions + 默认视口）——schema 保持单一形状，避免按图种分叉。
 */

const TYPE_DEFAULTS: Record<GraphDiagramType, { name: string; direction: 'LR' | 'TB' }> = {
  UML_CLASS: { name: '未命名类图', direction: 'TB' },
  UML_SEQUENCE: { name: '未命名时序图', direction: 'LR' },
  FLOWCHART: { name: '未命名流程图', direction: 'TB' },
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

/** 时序图示例：用户登录交互（参与者 + 4 条消息按 order 排列） */
export function sampleSequenceDocument(): GraphDocumentV2 {
  const elements: GraphElement[] = [
    newGraphElement('actor', { name: '用户' }, 'user'),
    newGraphElement('participant', { name: '登录页' }, 'page'),
    newGraphElement('participant', { name: '认证服务' }, 'auth'),
    newGraphElement('participant', { name: '用户库' }, 'db'),
  ]
  return {
    ...createGraphDocument('UML_SEQUENCE', { name: '用户登录时序示例' }),
    semantic: {
      kind: 'graph',
      elements,
      connections: [
        newGraphConnection('message', 'user', 'page', { label: '输入账号密码', order: 0 }, 'msg-1'),
        newGraphConnection('message', 'page', 'auth', { label: '校验凭据', order: 1 }, 'msg-2'),
        newGraphConnection('message', 'auth', 'db', { label: '查询用户', order: 2 }, 'msg-3'),
        newGraphConnection('return', 'auth', 'page', { label: '签发会话', order: 3 }, 'msg-4'),
      ],
    },
  }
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
