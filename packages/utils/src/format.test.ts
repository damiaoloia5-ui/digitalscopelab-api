import { describe, expect, it } from 'vitest'

import { formatDuration } from './format'

describe('formatDuration', () => {
  it('毫秒级时长以 ms 输出', () => {
    expect(formatDuration(0)).toBe('0ms')
    expect(formatDuration(45)).toBe('45ms')
    expect(formatDuration(999)).toBe('999ms')
  })

  it('秒级时长保留一位小数并去掉多余的 .0', () => {
    expect(formatDuration(1200)).toBe('1.2s')
    expect(formatDuration(2000)).toBe('2s')
  })

  it('分钟级时长格式为 m ss', () => {
    expect(formatDuration(65000)).toBe('1m 05s')
    expect(formatDuration(3599000)).toBe('59m 59s')
  })

  it('小时级时长格式为 h mm', () => {
    expect(formatDuration(3661000)).toBe('1h 01m')
  })

  it('非法输入回退为 0ms', () => {
    expect(formatDuration(-1)).toBe('0ms')
    expect(formatDuration(Number.NaN)).toBe('0ms')
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0ms')
  })
})
