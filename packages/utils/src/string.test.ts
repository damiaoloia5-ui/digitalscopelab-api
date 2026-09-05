import { describe, expect, it } from 'vitest'

import { truncate } from './string'

describe('truncate', () => {
  it('长度未超限时原样返回', () => {
    expect(truncate('hello', 10)).toBe('hello')
    expect(truncate('hello', 5)).toBe('hello')
  })

  it('超限时截断并追加省略号，结果总长度不超过 maxLength', () => {
    const result = truncate('hello world', 8)
    expect(result).toBe('hello w…')
    expect(Array.from(result)).toHaveLength(8)
  })

  it('按字符而不是 UTF-16 码元截断，保护代理对字符', () => {
    expect(truncate('图表平台测试', 4)).toBe('图表平…')
  })

  it('maxLength 非法时抛出 RangeError', () => {
    expect(() => truncate('hello', 0)).toThrow(RangeError)
    expect(() => truncate('hello', 1.5)).toThrow(RangeError)
  })
})
