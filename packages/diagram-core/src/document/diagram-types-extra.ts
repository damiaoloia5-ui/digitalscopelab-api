import { z } from 'zod'

import { newGraphConnection, newGraphElement } from './graph'
import type { GraphSemanticModel } from './graph'
import { hasConnectionCycle, type GraphIssue } from './graph-validation'

/**
 * 五个新图种的领域定义（C4–C8 / ADR-017）：
 * UML_USE_CASE / UML_ACTIVITY / DFD / FUNCTIONAL_MODULE / ARCHITECTURE。
 *
 * 全部运行在通用图形平台（elements/connections）之上；每图种注册：
 * 元素种类 + data schema + 连线种类 + data schema + 领域校验 + 示例。
 * 层级/分组结构约定：
 * - 功能结构图：层级用 contains 连线表达（复用避障/树布局/环检测）；
 * - 架构图：组件 data.groupId 引用 group 元素（布局时组矩形包络成员）；
 * - 活动图泳道：动作 data.laneId 引用 lane 元素（布局按泳道分带）。
 */

/* ---------------- UML 用例图（C4） ---------------- */

export const USE_CASE_ELEMENT_KINDS = ['actor', 'use-case', 'system-boundary'] as const
export const USE_CASE_CONNECTION_KINDS = [
  'association',
  'include',
  'extend',
  'generalization',
] as const

export const useCaseElementDataSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
})

export const useCaseConnectionDataSchema = z.object({
  label: z.string().optional(),
})

export function validateUseCase(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  const actors = semantic.elements.filter((element) => element.kind === 'actor')
  const useCases = semantic.elements.filter((element) => element.kind === 'use-case')

  if (useCases.length === 0 && actors.length > 0) {
    issues.push({ severity: 'warning', message: '有用例图缺少用例（椭圆）元素' })
  }
  for (const actor of actors) {
    const linked = semantic.connections.some(
      (connection) =>
        (connection.sourceElementId === actor.id || connection.targetElementId === actor.id) &&
        connection.kind === 'association',
    )
    if (!linked) {
      issues.push({
        severity: 'info',
        message: `角色「${nameOf(semantic, actor.id)}」尚未关联任何用例`,
      })
    }
  }
  for (const connection of semantic.connections) {
    if (connection.kind === 'include' || connection.kind === 'extend') {
      const sourceKind = kindOf(semantic, connection.sourceElementId)
      const targetKind = kindOf(semantic, connection.targetElementId)
      if (sourceKind !== 'use-case' || targetKind !== 'use-case') {
        issues.push({
          severity: 'warning',
          message: `«${connection.kind}» 应连接两个用例（当前：${sourceKind ?? '?'} → ${targetKind ?? '?'}）`,
          connectionId: connection.id,
        })
      }
    }
    if (connection.kind === 'association') {
      const kinds = [
        kindOf(semantic, connection.sourceElementId),
        kindOf(semantic, connection.targetElementId),
      ]
      if (!kinds.includes('actor')) {
        issues.push({
          severity: 'warning',
          message: '关联应至少有一端是角色（actor）',
          connectionId: connection.id,
        })
      }
    }
  }
  return issues
}

/* ---------------- UML 活动图（C5） ---------------- */

export const ACTIVITY_ELEMENT_KINDS = [
  'initial',
  'action',
  'decision',
  'merge',
  'fork',
  'join',
  'final',
  'lane',
] as const
export const ACTIVITY_CONNECTION_KINDS = ['control-flow'] as const

export const activityElementDataSchema = z.object({
  name: z.string().min(1),
  /** 泳道归属（lane 元素 id；空 = 未分派） */
  laneId: z.string().optional(),
})

export const activityConnectionDataSchema = z.object({
  /** 守卫条件，如 [已登录] */
  guard: z.string().optional(),
})

export function validateActivity(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  const byId = new Map(semantic.elements.map((element) => [element.id, element]))
  const laneIds = new Set(
    semantic.elements.filter((element) => element.kind === 'lane').map((e) => e.id),
  )

  const initials = semantic.elements.filter((element) => element.kind === 'initial')
  const finals = semantic.elements.filter((element) => element.kind === 'final')
  if (initials.length === 0) issues.push({ severity: 'warning', message: '缺少初始节点（实心圆）' })
  if (initials.length > 1) issues.push({ severity: 'warning', message: '存在多个初始节点' })
  if (finals.length === 0) issues.push({ severity: 'info', message: '缺少活动终点（牛眼）' })

  const outCount = new Map<string, number>()
  const inCount = new Map<string, number>()
  for (const connection of semantic.connections) {
    outCount.set(connection.sourceElementId, (outCount.get(connection.sourceElementId) ?? 0) + 1)
    inCount.set(connection.targetElementId, (inCount.get(connection.targetElementId) ?? 0) + 1)
  }

  for (const element of semantic.elements) {
    if (element.kind === 'decision' && (outCount.get(element.id) ?? 0) < 2) {
      issues.push({
        severity: 'warning',
        message: `决策「${String(element.data.name)}」至少需要 2 条出边`,
        elementId: element.id,
      })
    }
    if (element.kind === 'merge' && (inCount.get(element.id) ?? 0) < 2) {
      issues.push({
        severity: 'warning',
        message: `汇合「${String(element.data.name)}」至少需要 2 条入边`,
        elementId: element.id,
      })
    }
    if (element.kind === 'fork' && (outCount.get(element.id) ?? 0) < 2) {
      issues.push({
        severity: 'warning',
        message: `分叉「${String(element.data.name)}」至少需要 2 条出边`,
        elementId: element.id,
      })
    }
    if (element.kind === 'join' && (inCount.get(element.id) ?? 0) < 2) {
      issues.push({
        severity: 'warning',
        message: `汇接「${String(element.data.name)}」至少需要 2 条入边`,
        elementId: element.id,
      })
    }
    const laneId = element.data.laneId
    if (typeof laneId === 'string' && laneId.length > 0 && !laneIds.has(laneId)) {
      issues.push({
        severity: 'error',
        message: `「${String(element.data.name)}」引用了不存在的泳道`,
        elementId: element.id,
      })
    }
  }

  // 决策出边建议带守卫
  for (const connection of semantic.connections) {
    if (kindOf(semantic, connection.sourceElementId) === 'decision') {
      const guard = connection.data.guard
      if (typeof guard !== 'string' || guard.length === 0) {
        issues.push({
          severity: 'info',
          message: '决策出边建议标注守卫条件（如 [通过]）',
          connectionId: connection.id,
        })
      }
    }
  }

  // 初始节点不应有入边
  for (const connection of semantic.connections) {
    if (byId.get(connection.targetElementId)?.kind === 'initial') {
      issues.push({ severity: 'error', message: '初始节点不应有入边', connectionId: connection.id })
    }
  }
  return issues
}

/* ---------------- DFD（C6，Yourdon/DeMarco 单标准，见 ADR-017） ---------------- */

export const DFD_ELEMENT_KINDS = ['external-entity', 'process', 'data-store'] as const
export const DFD_CONNECTION_KINDS = ['data-flow'] as const

export const dfdElementDataSchema = z.object({
  name: z.string().min(1),
  /** 过程编号（Level 1+ 常用，如 1.2） */
  number: z.string().optional(),
})

export const dfdConnectionDataSchema = z.object({
  label: z.string().optional(),
})

const DIRECT_FLOW_FORBIDDEN: ReadonlyArray<[string, string]> = [
  ['external-entity', 'external-entity'],
  ['data-store', 'data-store'],
  ['external-entity', 'data-store'],
  ['data-store', 'external-entity'],
]

export function validateDfd(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  for (const connection of semantic.connections) {
    const label = connection.data.label
    if (typeof label !== 'string' || label.length === 0) {
      issues.push({
        severity: 'warning',
        message: '数据流缺少名称（流动的数据）',
        connectionId: connection.id,
      })
    }
    const sourceKind = kindOf(semantic, connection.sourceElementId)
    const targetKind = kindOf(semantic, connection.targetElementId)
    if (sourceKind !== undefined && targetKind !== undefined) {
      for (const [from, to] of DIRECT_FLOW_FORBIDDEN) {
        if (sourceKind === from && targetKind === to) {
          issues.push({
            severity: 'error',
            message: `非法直连：${labelOf(from)} → ${labelOf(to)}（必须经过过程）`,
            connectionId: connection.id,
          })
        }
      }
    }
  }
  const processes = semantic.elements.filter((element) => element.kind === 'process')
  if (processes.length === 0) {
    issues.push({ severity: 'warning', message: 'DFD 缺少过程（Process）元素' })
  }
  return issues
}

/* ---------------- 功能结构图（C7） ---------------- */

export const FUNCTIONAL_MODULE_ELEMENT_KINDS = ['module'] as const
export const FUNCTIONAL_MODULE_CONNECTION_KINDS = ['contains'] as const

export const functionalModuleElementDataSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
})

export const functionalModuleConnectionDataSchema = z.object({})

export function validateFunctionalModule(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  if (semantic.elements.length > 1 && semantic.connections.length === 0) {
    issues.push({ severity: 'warning', message: '多个模块但没有任何 contains 层级关系' })
  }
  if (hasConnectionCycle(semantic, 'contains')) {
    issues.push({ severity: 'error', message: '层级关系存在环（contains 必须构成树/森林）' })
  }
  // 入度 >1 的模块（多个父）在层级树中非法
  const parentCount = new Map<string, number>()
  for (const connection of semantic.connections) {
    parentCount.set(
      connection.targetElementId,
      (parentCount.get(connection.targetElementId) ?? 0) + 1,
    )
  }
  for (const [id, count] of parentCount) {
    if (count > 1) {
      issues.push({
        severity: 'error',
        message: `模块「${nameOf(semantic, id)}」有 ${count} 个父节点`,
        elementId: id,
      })
    }
  }
  return issues
}

/* ---------------- 架构图（C8） ---------------- */

export const ARCHITECTURE_ELEMENT_KINDS = [
  'group',
  'client',
  'browser',
  'mobile',
  'frontend',
  'gateway',
  'backend',
  'service',
  'database',
  'cache',
  'storage',
  'message-queue',
  'external-service',
  'third-party-api',
  'cloud',
  'server',
  'container',
  'runtime',
  'custom-component',
] as const
export const ARCHITECTURE_CONNECTION_KINDS = ['link'] as const

export const architectureElementDataSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  /** 技术栈标注（如 Vue 3 / PostgreSQL） */
  technology: z.string().optional(),
  /** 自定义组件的用户命名类型（kind=custom-component 时显示） */
  componentType: z.string().optional(),
  /** 所属分组（group 元素 id；空 = 顶层） */
  groupId: z.string().optional(),
})

export const architectureConnectionDataSchema = z.object({
  label: z.string().optional(),
  /** 协议标注（HTTPS / REST / WebSocket / SQL / MQ …） */
  protocol: z.string().optional(),
  /** 双向连接（渲染为无箭头双线） */
  bidirectional: z.boolean().optional(),
})

export function validateArchitecture(semantic: GraphSemanticModel): GraphIssue[] {
  const issues: GraphIssue[] = []
  const groupIds = new Set(
    semantic.elements.filter((element) => element.kind === 'group').map((e) => e.id),
  )
  for (const element of semantic.elements) {
    const groupId = element.data.groupId
    if (typeof groupId === 'string' && groupId.length > 0 && !groupIds.has(groupId)) {
      issues.push({
        severity: 'error',
        message: `组件「${String(element.data.name)}」引用了不存在的分组`,
        elementId: element.id,
      })
    }
  }
  for (const groupId of groupIds) {
    const members = semantic.elements.filter(
      (element) => element.data.groupId === groupId && element.kind !== 'group',
    )
    if (members.length === 0) {
      issues.push({ severity: 'info', message: `分组「${nameOf(semantic, groupId)}」内没有组件` })
    }
  }
  return issues
}

/* ---------------- 工具 ---------------- */

function kindOf(semantic: GraphSemanticModel, id: string): string | undefined {
  return semantic.elements.find((element) => element.id === id)?.kind
}

function nameOf(semantic: GraphSemanticModel, id: string): string {
  const name = semantic.elements.find((element) => element.id === id)?.data.name
  return typeof name === 'string' ? name : id
}

function labelOf(kind: string): string {
  const labels: Record<string, string> = {
    'external-entity': '外部实体',
    'data-store': '数据存储',
    process: '过程',
  }
  return labels[kind] ?? kind
}

/* ---------------- 示例文档（每图种一个优质 Example） ---------------- */

export function sampleUseCaseSemantic(): GraphSemanticModel {
  const elements = [
    newGraphElement('actor', { name: '学生' }, 'student'),
    newGraphElement('actor', { name: '教务管理员' }, 'admin'),
    newGraphElement('system-boundary', { name: '学生选课系统' }, 'boundary'),
    newGraphElement('use-case', { name: '浏览课程' }, 'browse'),
    newGraphElement('use-case', { name: '选课' }, 'enroll'),
    newGraphElement('use-case', { name: '退课' }, 'drop'),
    newGraphElement('use-case', { name: '维护课程信息' }, 'maintain'),
    newGraphElement('use-case', { name: '身份校验' }, 'auth'),
  ]
  const connections = [
    newGraphConnection('association', 'student', 'browse', {}, 'a1'),
    newGraphConnection('association', 'student', 'enroll', {}, 'a2'),
    newGraphConnection('association', 'student', 'drop', {}, 'a3'),
    newGraphConnection('association', 'admin', 'maintain', {}, 'a4'),
    newGraphConnection('include', 'enroll', 'auth', {}, 'i1'),
    newGraphConnection('extend', 'drop', 'enroll', { label: '扩展：候补' }, 'e1'),
    newGraphConnection('generalization', 'admin', 'student', {}, 'g1'),
  ]
  return { kind: 'graph', elements, connections }
}

export function sampleActivitySemantic(): GraphSemanticModel {
  const elements = [
    newGraphElement('lane', { name: '用户' }, 'lane-user'),
    newGraphElement('lane', { name: '系统' }, 'lane-system'),
    newGraphElement('initial', { name: '开始' }, 'start'),
    newGraphElement('action', { name: '填写注册信息', laneId: 'lane-user' }, 'fill'),
    newGraphElement('action', { name: '校验唯一性', laneId: 'lane-system' }, 'check'),
    newGraphElement('decision', { name: '手机号可用？', laneId: 'lane-system' }, 'decision'),
    newGraphElement('action', { name: '提示冲突', laneId: 'lane-user' }, 'conflict'),
    newGraphElement('action', { name: '创建账户', laneId: 'lane-system' }, 'create'),
    newGraphElement('fork', { name: '并行', laneId: 'lane-system' }, 'fork'),
    newGraphElement('action', { name: '发送欢迎邮件', laneId: 'lane-system' }, 'email'),
    newGraphElement('action', { name: '初始化示例项目', laneId: 'lane-system' }, 'init'),
    newGraphElement('join', { name: '汇合', laneId: 'lane-system' }, 'join'),
    newGraphElement('final', { name: '完成', laneId: 'lane-user' }, 'done'),
  ]
  const connections = [
    newGraphConnection('control-flow', 'start', 'fill', {}, 'f1'),
    newGraphConnection('control-flow', 'fill', 'check', {}, 'f2'),
    newGraphConnection('control-flow', 'check', 'decision', {}, 'f3'),
    newGraphConnection('control-flow', 'decision', 'conflict', { guard: '[不可用]' }, 'f4'),
    newGraphConnection('control-flow', 'conflict', 'fill', {}, 'f5'),
    newGraphConnection('control-flow', 'decision', 'create', { guard: '[可用]' }, 'f6'),
    newGraphConnection('control-flow', 'create', 'fork', {}, 'f7'),
    newGraphConnection('control-flow', 'fork', 'email', {}, 'f8'),
    newGraphConnection('control-flow', 'fork', 'init', {}, 'f9'),
    newGraphConnection('control-flow', 'email', 'join', {}, 'f10'),
    newGraphConnection('control-flow', 'init', 'join', {}, 'f11'),
    newGraphConnection('control-flow', 'join', 'done', {}, 'f12'),
  ]
  return { kind: 'graph', elements, connections }
}

export function sampleDfdSemantic(level = 0): GraphSemanticModel {
  const elements = [
    newGraphElement('external-entity', { name: '顾客' }, 'customer'),
    newGraphElement('external-entity', { name: '商家' }, 'merchant'),
    newGraphElement('process', { name: '订单系统', number: level === 0 ? '0' : '1' }, 'order'),
    newGraphElement('process', { name: '支付处理', number: '1.1' }, 'payment'),
    newGraphElement('data-store', { name: '订单库' }, 'store-order'),
    newGraphElement('data-store', { name: '商品库' }, 'store-product'),
  ]
  const connections = [
    newGraphConnection('data-flow', 'customer', 'order', { label: '下单请求' }, 'd1'),
    newGraphConnection('data-flow', 'order', 'payment', { label: '支付单' }, 'd2'),
    newGraphConnection('data-flow', 'payment', 'order', { label: '支付结果' }, 'd3'),
    newGraphConnection('data-flow', 'order', 'store-order', { label: '订单记录' }, 'd4'),
    newGraphConnection('data-flow', 'order', 'store-product', { label: '库存扣减' }, 'd5'),
    newGraphConnection('data-flow', 'order', 'merchant', { label: '发货通知' }, 'd6'),
    newGraphConnection('data-flow', 'merchant', 'order', { label: '发货回执' }, 'd7'),
  ]
  return { kind: 'graph', elements, connections }
}

export function sampleFunctionalModuleSemantic(): GraphSemanticModel {
  const module = (name: string, id: string) => newGraphElement('module', { name }, id)
  const contains = (from: string, to: string, id: string) =>
    newGraphConnection('contains', from, to, {}, id)
  const elements = [
    module('学生管理系统', 'root'),
    module('学籍管理', 'm1'),
    module('成绩管理', 'm2'),
    module('选课管理', 'm3'),
    module('学生档案', 'm1-1'),
    module('学籍异动', 'm1-2'),
    module('成绩录入', 'm2-1'),
    module('成绩查询', 'm2-2'),
    module('绩点计算', 'm2-3'),
    module('课表查询', 'm3-1'),
    module('退改选', 'm3-2'),
  ]
  const connections = [
    contains('root', 'm1', 'c1'),
    contains('root', 'm2', 'c2'),
    contains('root', 'm3', 'c3'),
    contains('m1', 'm1-1', 'c4'),
    contains('m1', 'm1-2', 'c5'),
    contains('m2', 'm2-1', 'c6'),
    contains('m2', 'm2-2', 'c7'),
    contains('m2', 'm2-3', 'c8'),
    contains('m3', 'm3-1', 'c9'),
    contains('m3', 'm3-2', 'c10'),
  ]
  return { kind: 'graph', elements, connections }
}

export function sampleArchitectureSemantic(): GraphSemanticModel {
  const archNode = (kind: string, name: string, id: string, data: Record<string, unknown> = {}) =>
    newGraphElement(kind, { name, ...data }, id)
  const elements = [
    newGraphElement('group', { name: '客户端层' }, 'g-client'),
    newGraphElement('group', { name: '应用层' }, 'g-app'),
    newGraphElement('group', { name: '数据层' }, 'g-data'),
    newGraphElement('group', { name: '外部系统' }, 'g-ext'),
    archNode('browser', 'Web 浏览器', 'web', { groupId: 'g-client' }),
    archNode('mobile', '移动端', 'app', { groupId: 'g-client' }),
    archNode('gateway', 'API 网关', 'gateway', { groupId: 'g-app', technology: 'Nginx' }),
    archNode('backend', 'API 服务', 'api', { groupId: 'g-app', technology: 'Node.js' }),
    archNode('cache', '会话缓存', 'cache', { groupId: 'g-app', technology: '内存' }),
    archNode('database', '业务数据库', 'db', { groupId: 'g-data', technology: 'SQLite' }),
    archNode('storage', '对象存储', 'oss', { groupId: 'g-data' }),
    archNode('third-party-api', '短信服务', 'sms', { groupId: 'g-ext' }),
  ]
  const connections = [
    newGraphConnection('link', 'web', 'gateway', { protocol: 'HTTPS' }, 'l1'),
    newGraphConnection('link', 'app', 'gateway', { protocol: 'HTTPS' }, 'l2'),
    newGraphConnection('link', 'gateway', 'api', { protocol: 'REST' }, 'l3'),
    newGraphConnection('link', 'api', 'cache', { label: '会话校验' }, 'l4'),
    newGraphConnection('link', 'api', 'db', { protocol: 'SQL' }, 'l5'),
    newGraphConnection('link', 'api', 'oss', { protocol: 'SDK' }, 'l6'),
    newGraphConnection('link', 'api', 'sms', { protocol: 'REST' }, 'l7'),
    newGraphConnection('link', 'db', 'oss', { label: '备份', bidirectional: false }, 'l8'),
  ]
  return { kind: 'graph', elements, connections }
}
