import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseAccessLog, parseNginxTimestamp } from '../src/modules/tools-analytics/log-parser'

const __dirname = dirname(fileURLToPath(import.meta.url))

function loadFixture(): string {
  return readFileSync(
    join(__dirname, '../src/modules/tools-analytics/__fixtures__/access-sample.log'),
    'utf8',
  )
}

describe('parseNginxTimestamp', () => {
  it('parses combined-format timestamp with UTC offset', () => {
    const date = parseNginxTimestamp('28/Sep/2026:01:12:04 +0000')
    expect(date?.toISOString()).toBe('2026-09-28T01:12:04.000Z')
  })

  it('normalizes non-zero timezone offsets to UTC', () => {
    // +08:00 → 减 8 小时
    const date = parseNginxTimestamp('28/Sep/2026:09:00:00 +0800')
    expect(date?.toISOString()).toBe('2026-09-28T01:00:00.000Z')
  })

  it('returns null for invalid timestamps', () => {
    expect(parseNginxTimestamp('not-a-time')).toBeNull()
    expect(parseNginxTimestamp('32/Xyz/2026:99:99:99 +0000')).toBeNull()
  })
})

describe('parseAccessLog', () => {
  it('parses all valid fixture lines and counts the corrupted one', () => {
    const result = parseAccessLog(loadFixture())
    expect(result.invalidLines).toBe(1)
    // 33 条合法行（含资产/机器人/健康检查/POST——过滤发生在聚合层）
    expect(result.entries.length).toBe(33)
  })

  it('extracts the minimal fields per entry', () => {
    const result = parseAccessLog(
      '203.0.113.7 - - [28/Sep/2026:01:12:04 +0000] "GET /tools/json HTTP/1.1" 200 4180 "-" "UA/1.0"',
    )
    expect(result.entries[0]).toMatchObject({
      ip: '203.0.113.7',
      method: 'GET',
      path: '/tools/json',
      status: 200,
      userAgent: 'UA/1.0',
    })
  })

  it('handles empty content', () => {
    const result = parseAccessLog('')
    expect(result.entries).toEqual([])
    expect(result.invalidLines).toBe(0)
  })
})
