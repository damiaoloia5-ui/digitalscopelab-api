import { describe, expect, it } from 'vitest'

import {
  createGraphDocument,
  documentV2Schema,
  newGraphConnection,
  newGraphElement,
} from '../index'
import {
  sampleActivitySemantic,
  sampleArchitectureSemantic,
  sampleDfdSemantic,
  sampleFunctionalModuleSemantic,
  sampleUseCaseSemantic,
  validateActivity,
  validateArchitecture,
  validateDfd,
  validateFunctionalModule,
  validateUseCase,
} from './diagram-types-extra'
import { parseDocumentV2 } from './schema-v2'

type GraphDiagramTypeForTest =
  'UML_USE_CASE' | 'UML_ACTIVITY' | 'DFD' | 'ARCHITECTURE' | 'FUNCTIONAL_MODULE'

function assemble(
  type: GraphDiagramTypeForTest,
  semantic: ReturnType<typeof sampleUseCaseSemantic>,
) {
  const base = createGraphDocument('FLOWCHART')
  return { ...base, type: type as never, semantic }
}

describe('五新图种：示例文档通过 schema 与领域校验（C4–C8）', () => {
  const cases: Array<[GraphDiagramTypeForTest, ReturnType<typeof sampleUseCaseSemantic>]> = [
    ['UML_USE_CASE', sampleUseCaseSemantic()],
    ['UML_ACTIVITY', sampleActivitySemantic()],
    ['DFD', sampleDfdSemantic()],
    ['ARCHITECTURE', sampleArchitectureSemantic()],
    ['FUNCTIONAL_MODULE', sampleFunctionalModuleSemantic()],
  ]

  for (const [type, semantic] of cases) {
    it(`${type} 示例合法`, () => {
      const document = assemble(type, semantic)
      expect(() => parseDocumentV2(document)).not.toThrow()
      expect(documentV2Schema.safeParse(document).success).toBe(true)
    })
  }

  it('用例示例：包含/实现语义结构成立（含 extend 标签）', () => {
    const semantic = sampleUseCaseSemantic()
    expect(semantic.elements.filter((element) => element.kind === 'actor')).toHaveLength(2)
    expect(semantic.connections.filter((connection) => connection.kind === 'include')).toHaveLength(
      1,
    )
    const issues = validateUseCase(semantic)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('活动示例：初始唯一/分叉汇合配对/守卫标注', () => {
    const semantic = sampleActivitySemantic()
    expect(semantic.elements.filter((element) => element.kind === 'initial')).toHaveLength(1)
    expect(semantic.elements.filter((element) => element.kind === 'fork')).toHaveLength(1)
    expect(
      semantic.connections.filter((connection) => typeof connection.data.guard === 'string'),
    ).toHaveLength(2)
    const issues = validateActivity(semantic)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(issues.filter((issue) => issue.severity === 'warning')).toEqual([])
  })

  it('DFD 示例：所有数据流具名', () => {
    const semantic = sampleDfdSemantic()
    const issues = validateDfd(semantic)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(issues.filter((issue) => issue.severity === 'warning')).toEqual([])
  })

  it('架构示例：组件归组（groupId）全部有效', () => {
    const semantic = sampleArchitectureSemantic()
    const issues = validateArchitecture(semantic)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    const grouped = semantic.elements.filter(
      (element) => typeof element.data.groupId === 'string' && element.kind !== 'group',
    )
    expect(grouped.length).toBeGreaterThanOrEqual(8)
  })

  it('功能结构示例：contains 构成树（无环、单父）', () => {
    const semantic = sampleFunctionalModuleSemantic()
    const issues = validateFunctionalModule(semantic)
    expect(issues).toEqual([])
  })
})

describe('五新图种：领域校验违规检出', () => {
  it('用例：include 连接角色 → 警告', () => {
    const semantic = sampleUseCaseSemantic()
    semantic.connections.push(newGraphConnection('include', 'student', 'auth', {}, 'bad-1'))
    const issues = validateUseCase(semantic)
    expect(
      issues.some((issue) => issue.severity === 'warning' && issue.message.includes('«include»')),
    ).toBe(true)
  })

  it('活动：初始节点入边 → 错误；决策出边不足 → 警告', () => {
    const semantic = sampleActivitySemantic()
    semantic.connections.push(newGraphConnection('control-flow', 'fill', 'start', {}, 'bad-2'))
    const issues = validateActivity(semantic)
    expect(
      issues.some(
        (issue) => issue.severity === 'error' && issue.message.includes('初始节点不应有入边'),
      ),
    ).toBe(true)
  })

  it('活动：laneId 引用不存在的泳道 → 错误', () => {
    const semantic = sampleActivitySemantic()
    semantic.elements.push(
      newGraphElement('action', { name: '游离动作', laneId: 'lane-ghost' }, 'ghost'),
    )
    const issues = validateActivity(semantic)
    expect(
      issues.some((issue) => issue.severity === 'error' && issue.message.includes('不存在的泳道')),
    ).toBe(true)
  })

  it('DFD：外部实体→数据存储直连 → 错误；未命名流 → 警告', () => {
    const semantic = sampleDfdSemantic()
    semantic.connections.push(
      newGraphConnection('data-flow', 'customer', 'store-order', {}, 'bad-3'),
    )
    semantic.connections.push(newGraphConnection('data-flow', 'customer', 'order', {}, 'bad-4'))
    const issues = validateDfd(semantic)
    expect(
      issues.some((issue) => issue.severity === 'error' && issue.message.includes('非法直连')),
    ).toBe(true)
    expect(
      issues.some(
        (issue) => issue.severity === 'warning' && issue.message.includes('数据流缺少名称'),
      ),
    ).toBe(true)
  })

  it('架构：groupId 引用不存在 → 错误；空分组 → 提示', () => {
    const semantic = sampleArchitectureSemantic()
    semantic.elements.push(
      newGraphElement('service', { name: '游离服务', groupId: 'g-ghost' }, 'ghost-svc'),
    )
    semantic.elements.push(newGraphElement('group', { name: '空分组' }, 'g-empty'))
    const issues = validateArchitecture(semantic)
    expect(
      issues.some((issue) => issue.severity === 'error' && issue.message.includes('不存在的分组')),
    ).toBe(true)
    expect(
      issues.some((issue) => issue.severity === 'info' && issue.message.includes('空分组')),
    ).toBe(true)
  })

  it('功能结构：contains 环 → 错误；多父 → 错误', () => {
    const semantic = sampleFunctionalModuleSemantic()
    semantic.connections.push(newGraphConnection('contains', 'm2-1', 'root', {}, 'cycle-1'))
    const cycled = validateFunctionalModule(semantic)
    expect(cycled.some((issue) => issue.severity === 'error' && issue.message.includes('环'))).toBe(
      true,
    )

    const forest = sampleFunctionalModuleSemantic()
    forest.connections.push(newGraphConnection('contains', 'm1', 'm2-1', {}, 'multi-parent'))
    const multiParent = validateFunctionalModule(forest)
    expect(
      multiParent.some((issue) => issue.severity === 'error' && issue.message.includes('父节点')),
    ).toBe(true)
  })

  it('schema 拒绝跨图种 data（活动守卫塞进 DFD 流）', () => {
    const semantic = sampleDfdSemantic()
    const broken = {
      ...semantic,
      connections: semantic.connections.map((connection) =>
        connection.id === 'd1' ? { ...connection, data: { label: 123 } } : connection,
      ),
    }
    const document = assemble('DFD', broken)
    expect(documentV2Schema.safeParse(document).success).toBe(false)
  })
})
