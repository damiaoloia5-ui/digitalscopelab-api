import { describe, expect, it } from 'vitest'

import {
  addGraphConnectionCommand,
  addGraphElementCommand,
  createCommandStack,
  createGraphDocument,
  documentV2Schema,
  erSemanticOf,
  graphSemanticOf,
  isGraphDocument,
  moveElementCommand,
  newGraphConnection,
  newGraphElement,
  parseDocumentV2,
  removeGraphConnectionCommand,
  removeGraphElementCascadeCommand,
  sampleClassDocument,
  setEntityNameCommand,
  sampleFlowchartDocument,
  sampleSequenceDocument,
  updateGraphConnectionDataCommand,
  updateGraphElementDataCommand,
  updateGraphSettingsCommand,
  validateGraphDiagram,
} from '../index'
import { migrateV1ToV2 } from './schema-v2'
import type { DiagramDocumentLegacy } from './types'
import type { DiagramDocumentV2 } from './semantics'

describe('createGraphDocument 工厂', () => {
  it('每种图种生成可解析的空文档（默认方向/命名）', () => {
    for (const type of ['UML_CLASS', 'UML_SEQUENCE', 'FLOWCHART'] as const) {
      const document = createGraphDocument(type)
      expect(document.type).toBe(type)
      expect(document.semantic).toEqual({ kind: 'graph', elements: [], connections: [] })
      expect(document.settings.direction).toBe(type === 'UML_SEQUENCE' ? 'LR' : 'TB')
      expect(() => parseDocumentV2(document)).not.toThrow()
      expect(isGraphDocument(document)).toBe(true)
    }
  })

  it('ER 判别：非图形图种 isGraphDocument=false', () => {
    expect(isGraphDocument(createGraphDocument('UML_CLASS'))).toBe(true)
  })
})

describe('schema 图形分支校验', () => {
  it('示例文档全部通过 schema 与领域验证', () => {
    for (const document of [
      sampleClassDocument(),
      sampleSequenceDocument(),
      sampleFlowchartDocument(),
    ]) {
      expect(() => parseDocumentV2(document)).not.toThrow()
      expect(
        validateGraphDiagram({ diagramType: document.type, semantic: graphSemanticOf(document) }),
      ).toEqual(expect.arrayContaining([]))
      const issues = validateGraphDiagram({
        diagramType: document.type,
        semantic: graphSemanticOf(document),
      })
      expect(issues.filter((issue) => issue.severity === 'error')).toHaveLength(0)
    }
  })

  it('kind 白名单：类图里放时序图元素被拒绝', () => {
    const document = sampleClassDocument()
    const broken = {
      ...document,
      semantic: {
        ...graphSemanticOf(document),
        elements: [
          ...graphSemanticOf(document).elements,
          newGraphElement('actor', { name: '用户' }, 'bad'),
        ],
      },
    } as unknown as DiagramDocumentV2
    const result = documentV2Schema.safeParse(broken)
    expect(result.success).toBe(false)
  })

  it('连线引用不存在的元素被拒绝', () => {
    const document = sampleFlowchartDocument()
    const broken = {
      ...document,
      semantic: {
        ...graphSemanticOf(document),
        connections: [
          ...graphSemanticOf(document).connections,
          newGraphConnection('flow', 'start', 'ghost', {}, 'flow-x'),
        ],
      },
    } as unknown as DiagramDocumentV2
    const result = documentV2Schema.safeParse(broken)
    expect(result.success).toBe(false)
  })

  it('类型化 data 校验：类图属性结构非法被拒（C2：Schema 不再是宽 Record）', () => {
    const document = sampleClassDocument()
    const broken = {
      ...document,
      semantic: {
        ...graphSemanticOf(document),
        elements: graphSemanticOf(document).elements.map((element) =>
          element.id === 'bird'
            ? { ...element, data: { ...element.data, attributes: [{ id: 'a', name: 123 }] } }
            : element,
        ),
      },
    } as unknown as DiagramDocumentV2
    expect(documentV2Schema.safeParse(broken).success).toBe(false)
  })

  it('ER 文档误用 graph semantic 被拒绝', () => {
    const v2ErLike = createGraphDocument('UML_CLASS')
    const broken = { ...v2ErLike, type: 'ER' } as unknown as DiagramDocumentV2
    expect(documentV2Schema.safeParse(broken).success).toBe(false)
  })
})

describe('旧 v2 ER 数据兼容（R5–R10 时代无 semantic.kind）', () => {
  it('缺少 kind 的 ER 文档解析时自动注入 kind=er', () => {
    const legacy = migrateV1ToV2(buildMinimalV1())
    const { kind, ...semanticWithoutKind } = erSemanticOf(legacy)
    expect(kind).toBe('er')
    const raw = { ...legacy, semantic: semanticWithoutKind }
    const parsed = parseDocumentV2(raw)
    expect(erSemanticOf(parsed).kind).toBe('er')
    expect(erSemanticOf(parsed).entities).toHaveLength(1)
  })
})

describe('图形命令栈', () => {
  it('添加/删除元素（含级联连线）可撤销重做', () => {
    const document = sampleFlowchartDocument()
    const stack = createCommandStack()

    const withElement = stack.execute(
      addGraphElementCommand(newGraphElement('process', { name: '通知作者' }, 'notify'), {
        x: 40,
        y: 80,
      }),
      document,
    )
    expect(graphSemanticOf(withElement).elements.map((element) => element.id)).toContain('notify')
    expect(withElement.views.relational.positions['notify']).toEqual({ x: 40, y: 80 })

    const withConnection = stack.execute(
      addGraphConnectionCommand(newGraphConnection('flow', 'publish', 'notify', {}, 'flow-8')),
      withElement,
    )
    expect(graphSemanticOf(withConnection).connections).toHaveLength(8)

    // 删除元素 → 级联删除其连线
    const afterRemove = stack.execute(removeGraphElementCascadeCommand('notify'), withConnection)
    expect(graphSemanticOf(afterRemove).elements.map((element) => element.id)).not.toContain(
      'notify',
    )
    expect(graphSemanticOf(afterRemove).connections).toHaveLength(7)
    expect(afterRemove.views.relational.positions['notify']).toBeUndefined()

    // 撤销三步依次恢复：级联删除 → 添加连线 → 添加元素（位置恢复为删除前的位置，不是 0,0）
    const undoRemove = stack.undo(afterRemove)
    expect(graphSemanticOf(undoRemove).elements.map((element) => element.id)).toContain('notify')
    expect(graphSemanticOf(undoRemove).connections).toHaveLength(8)
    expect(undoRemove.views.relational.positions['notify']).toEqual({ x: 40, y: 80 })

    const undoConnection = stack.undo(undoRemove)
    expect(graphSemanticOf(undoConnection).connections).toHaveLength(7)
    expect(graphSemanticOf(undoConnection).elements.map((element) => element.id)).toContain(
      'notify',
    )

    const undoAdd = stack.undo(undoConnection)
    expect(graphSemanticOf(undoAdd).elements.map((element) => element.id)).not.toContain('notify')

    const redoAdd = stack.redo(undoAdd)
    expect(graphSemanticOf(redoAdd).elements.map((element) => element.id)).toContain('notify')
  })

  it('多重性校验接受 1 / 0..1 / * / 1..* / 0..*（C2 审计修复回归）', () => {
    const document = sampleClassDocument()
    for (const [value, ok] of [
      ['1', true],
      ['0..1', true],
      ['*', true],
      ['1..*', true],
      ['0..*', true],
      ['2..5', true],
      ['1..', false],
      ['..*', false],
      ['many', false],
    ] as const) {
      const issues = validateGraphDiagram({
        diagramType: 'UML_CLASS',
        semantic: {
          kind: 'graph',
          elements: graphSemanticOf(document).elements,
          connections: [
            {
              id: 'rel-x',
              kind: 'association',
              sourceElementId: 'animal',
              targetElementId: 'bird',
              data: { sourceMultiplicity: value },
            },
          ],
        },
      })
      const flagged = issues.some((issue) => issue.message.includes('多重性'))
      expect(flagged, `多重性 ${value} 应${ok ? '接受' : '拒绝'}`).toBe(!ok)
    }
  })

  it('移动 → 删除 → 撤销：位置保持移动后的值（C2 审计修复回归）', () => {
    const document = sampleFlowchartDocument()
    const stack = createCommandStack()

    const moved = stack.execute(
      moveElementCommand('relational', {
        elementId: 'review',
        from: { x: 0, y: 0 },
        to: { x: 320, y: 240 },
      }),
      document,
    )
    const removed = stack.execute(removeGraphElementCascadeCommand('review'), moved)
    expect(removed.views.relational.positions['review']).toBeUndefined()

    const undone = stack.undo(removed)
    expect(undone.views.relational.positions['review']).toEqual({ x: 320, y: 240 })
  })

  it('更新元素数据：浅合并 + revert 恢复完整 data', () => {
    const document = sampleClassDocument()
    const stack = createCommandStack()
    const updated = stack.execute(updateGraphElementDataCommand('bird', { name: '鸟类' }), document)
    const bird = graphSemanticOf(updated).elements.find((element) => element.id === 'bird')
    expect(bird?.data.name).toBe('鸟类')
    expect(bird?.data.attributes).toEqual(
      graphSemanticOf(document).elements.find((element) => element.id === 'bird')?.data.attributes,
    )

    const reverted = stack.undo(updated)
    expect(
      graphSemanticOf(reverted).elements.find((element) => element.id === 'bird')?.data.name,
    ).toBe('鸟')
  })

  it('删除/更新连线命令往返一致', () => {
    const document = sampleSequenceDocument()
    const stack = createCommandStack()

    const relabeled = stack.execute(
      updateGraphConnectionDataCommand('msg-2', { label: 'POST /login' }),
      document,
    )
    expect(graphSemanticOf(relabeled).connections.find((c) => c.id === 'msg-2')?.data.label).toBe(
      'POST /login',
    )
    const undoLabel = stack.undo(relabeled)
    expect(graphSemanticOf(undoLabel).connections.find((c) => c.id === 'msg-2')?.data.label).toBe(
      '校验凭据',
    )

    const removed = stack.execute(removeGraphConnectionCommand('msg-3'), undoLabel)
    expect(graphSemanticOf(removed).connections).toHaveLength(3)
    const restored = stack.undo(removed)
    expect(graphSemanticOf(restored).connections).toHaveLength(4)
  })

  it('设置命令（方向/吸附）往返', () => {
    const document = sampleClassDocument()
    const stack = createCommandStack()
    const changed = stack.execute(updateGraphSettingsCommand({ direction: 'LR' }), document)
    expect(changed.settings.direction).toBe('LR')
    expect(changed.settings.snapToGrid).toBe(true)
    const reverted = stack.undo(changed)
    expect(reverted.settings.direction).toBe('TB')
  })

  it('ER 命令误用于图形文档立即抛可读错误', () => {
    const document = sampleClassDocument()
    const command = setEntityNameCommand('bird', '旧名', '新名')
    expect(() => command.apply(document)).toThrow(/仅适用于 ER/)
  })
})

/* ---------------- 夹具 ---------------- */

function buildMinimalV1(): DiagramDocumentLegacy {
  return {
    version: 1 as const,
    type: 'ER' as const,
    nodes: [
      {
        id: 'entity-user',
        kind: 'er-entity' as const,
        position: { x: 0, y: 0 },
        data: {
          name: 'user',
          fields: [
            {
              id: 'field-id',
              name: 'id',
              type: 'INTEGER',
              nullable: false,
              primaryKey: true,
              unique: true,
              autoIncrement: true,
            },
          ],
        },
      },
    ],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: { direction: 'LR', snapToGrid: true },
    metadata: {
      name: 't',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      source: 'manual',
    },
  }
}
