import { describe, expect, it } from 'vitest'

import { documentV2Schema } from '../document'
import { createGraphDocument } from '../document'
import { parseFlowchartScript } from './flowchart-parser'
import { parseSequenceScript } from './sequence-parser'

describe('parseSequenceScript', () => {
  const SAMPLE = `
participant 用户
participant 登录页
actor 认证服务

用户 -> 登录页: 输入账号密码
登录页 -> 认证服务: 校验凭据
认证服务 --> 登录页: 签发会话
认证服务 -> 认证服务: 记录审计日志
`

  it('声明参与者并按书写顺序生成消息', () => {
    const result = parseSequenceScript(SAMPLE)
    expect(result.warnings).toEqual([])
    expect(result.semantic.participants.map((participant) => participant.kind)).toEqual([
      'participant',
      'participant',
      'actor',
    ])
    expect(result.semantic.messages.map((message) => message.kind)).toEqual([
      'message',
      'message',
      'return',
      'self-message',
    ])
    expect(result.semantic.messages.map((message) => message.order)).toEqual([0, 1, 2, 3])
    expect(result.semantic.messages[0]?.label).toBe('输入账号密码')
  })

  it('activate/deactivate 与 alt/opt/loop 块（C3）', () => {
    const result = parseSequenceScript(`
participant 用户
participant 服务

activate 服务
用户 -> 服务: 请求
loop 密码错误重试
  服务 -> 服务: 校验失败
end
deactivate 服务
用户 -> 服务: 结束
`)
    expect(result.warnings).toEqual([])
    expect(result.semantic.activations).toEqual([
      { id: 'act-1', participantId: 'seq-服务', fromOrder: 0, toOrder: 1 },
    ])
    expect(result.semantic.fragments).toEqual([
      {
        id: 'frag-1',
        type: 'loop',
        condition: '密码错误重试',
        fromOrder: 1,
        toOrder: 1,
        participantIds: [],
      },
    ])
  })

  it('未闭合 activate/片段块按最后一条消息收尾并提示', () => {
    const result = parseSequenceScript(`
participant A
activate A
opt 校验
A -> A: 自检
`)
    expect(result.semantic.activations[0]?.toOrder).toBe(0)
    expect(result.semantic.fragments[0]?.toOrder).toBe(0)
    expect(result.warnings.some((warning) => warning.includes('未闭合'))).toBe(true)
  })

  it('未声明的参与者报 warning 且不建消息', () => {
    const result = parseSequenceScript('用户 -> 服务: 你好')
    expect(result.semantic.participants).toHaveLength(0)
    expect(result.semantic.messages).toHaveLength(0)
    expect(result.warnings.some((warning) => warning.includes('未声明'))).toBe(true)
  })

  it('重复声明与无法识别的行都如实提示', () => {
    const result = parseSequenceScript(`
participant A
participant A
这是一句中文
`)
    expect(result.semantic.participants).toHaveLength(1)
    expect(result.warnings.some((warning) => warning.includes('重复声明'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('无法识别'))).toBe(true)
  })

  it('结果可组装为通过 schema 校验的时序图文档', () => {
    const result = parseSequenceScript(SAMPLE)
    const base = createGraphDocument('FLOWCHART', { name: '登录时序' })
    const document = { ...base, type: 'UML_SEQUENCE' as const, semantic: result.semantic }
    expect(documentV2Schema.safeParse(document).success).toBe(true)
  })
})

describe('parseFlowchartScript', () => {
  const SAMPLE = `
start 开始
input 撰写文章
process 提交审核
decision 审核通过？
process 修正后重新提交
output 发布上线
end 结束

开始 --> 撰写文章
撰写文章 --> 提交审核
提交审核 --> 审核通过？
审核通过？ --> 修正后重新提交 [否]
修正后重新提交 --> 提交审核
审核通过？ --> 发布上线 [是]
发布上线 --> 结束
`

  it('声明节点与带分支标签的流向', () => {
    const result = parseFlowchartScript(SAMPLE)
    expect(result.warnings).toEqual([])
    expect(result.elements.map((element) => element.kind)).toEqual([
      'start',
      'input',
      'process',
      'decision',
      'process',
      'output',
      'end',
    ])
    expect(result.connections).toHaveLength(7)
    const no = result.connections.find((connection) => connection.data.label === '否')
    expect(no?.sourceElementId).toBe('审核通过？')
    expect(no?.targetElementId).toBe('修正后重新提交')
    const unlabeled = result.connections.find((connection) => connection.sourceElementId === '开始')
    expect(unlabeled?.data.label).toBeUndefined()
  })

  it('带显式 id 的声明：id 与文本分离', () => {
    const result = parseFlowchartScript(`
process step1 提交 审核
step1 --> step1
`)
    expect(result.elements[0]?.id).toBe('step1')
    expect(result.elements[0]?.data.name).toBe('提交 审核')
    expect(result.connections).toHaveLength(1)
  })

  it('引用未声明节点与未知 kind 报 warning', () => {
    const result = parseFlowchartScript(`
start 开始
开始 --> 幽灵
unknown 开始2
`)
    expect(result.connections).toHaveLength(0)
    expect(result.warnings.some((warning) => warning.includes('未声明'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('无法识别'))).toBe(true)
  })

  it('结果可组装为通过 schema 校验的流程图文档', () => {
    const result = parseFlowchartScript(SAMPLE)
    const document = {
      ...createGraphDocument('FLOWCHART', { name: '发布流程' }),
      semantic: { kind: 'graph', elements: result.elements, connections: result.connections },
    }
    expect(documentV2Schema.safeParse(document).success).toBe(true)
  })
})
