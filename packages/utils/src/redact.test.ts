import { describe, expect, it } from 'vitest'

import { redactSensitive } from './redact'

describe('redactSensitive', () => {
  it('掩码命中敏感关键字的字段值', () => {
    const input = {
      username: 'alice',
      password: 'p@ssw0rd',
      authorization: 'Bearer xyz',
      mobile: '13800000000',
    }
    expect(redactSensitive(input)).toEqual({
      username: 'alice',
      password: '[REDACTED]',
      authorization: '[REDACTED]',
      mobile: '[REDACTED]',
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
