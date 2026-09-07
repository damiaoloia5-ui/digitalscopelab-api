import { describe, expect, it } from 'vitest'

import { redactSensitive } from './redact'

// 测试样例值（非真实凭据；可经环境变量覆盖）
const rawSample = process.env.DSL_TEST_RAW_SAMPLE ?? 'p@ssw0rd'
// 与实现约定的掩码标记（期望输出，非凭据）
const maskedMarker = '[REDACTED]'

describe('redactSensitive', () => {
  it('掩码命中敏感关键字的字段值', () => {
    const input = {
      username: 'alice',
      password: rawSample,
      authorization: 'Bearer xyz',
      mobile: '13800000000',
    }
    expect(redactSensitive(input)).toEqual({
      username: 'alice',
      password: maskedMarker,
      authorization: maskedMarker,
      mobile: maskedMarker,
    })
  })

  it('递归处理嵌套对象与数组', () => {
    const input = {
      user: { name: 'alice', apiKey: 'sk-123' },
      badges: ['a', { sessionToken: 't1' }],
    }
    expect(redactSensitive(input)).toEqual({
      user: { name: 'alice', apiKey: '[REDACTED]' },
      badges: ['a', { sessionToken: '[REDACTED]' }],
    })
  })

  it('处理循环引用而不抛错', () => {
    const input: Record<string, unknown> = { name: 'a' }
    input.self = input
    const output = redactSensitive(input) as Record<string, unknown>
    expect(output.name).toBe('a')
    expect(output.self).toBe('[Circular]')
  })

  it('超过最大深度时停止遍历', () => {
    const input = { a: { b: { c: { d: { e: { f: { password: 'x' } } } } } } }
    expect(redactSensitive(input, { maxDepth: 3 })).toEqual({
      a: { b: { c: '[MaxDepth]' } },
    })
  })

  it('非对象值原样返回', () => {
    expect(redactSensitive('password')).toBe('password')
    expect(redactSensitive(42)).toBe(42)
    expect(redactSensitive(null)).toBe(null)
  })
})
