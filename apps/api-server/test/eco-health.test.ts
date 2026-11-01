import { describe, expect, it } from 'vitest'
import { intelligenceHealth, toolsHealth, withinDeadline } from '../src/modules/overview/health'

const now = Date.parse('2026-10-07T12:00:00Z')
const budget = 90 * 60_000
const source = { isActive: true, lastFetchedAt: '2026-10-07T11:50:00Z', health: 'OK' }
const payload = (sources: unknown[]) => ({
  data: { sources: sources.length, sourceHealth: sources },
})
describe('overview health evidence', () => {
  it('reads the actual numeric sources contract and active subset', () => {
    expect(
      intelligenceHealth(
        payload([source, { ...source, isActive: false, health: 'FAILED' }]),
        now,
        budget,
      ),
    ).toMatchObject({ status: 'up', totalSources: 2, activeSources: 1, failedSources: 0 })
  })
  it.each(['FAILED', 'FUSED', 'DEGRADED'])('counts %s as degraded', (health) => {
    expect(intelligenceHealth(payload([{ ...source, health }]), now, budget)?.status).toBe(
      'degraded',
    )
  })
  it('does not claim empty, disabled, unobserved or malformed sources are healthy', () => {
    for (const items of [
      [],
      [{ ...source, isActive: false }],
      [{ ...source, lastFetchedAt: null }],
    ]) {
      expect(intelligenceHealth(payload(items), now, budget)?.status).toBe('unknown')
    }
    expect(intelligenceHealth({ data: { sources: { total: 1 } } }, now, budget)).toBeNull()
    expect(
      intelligenceHealth(payload([{ ...source, lastFetchedAt: 'bad' }]), now, budget),
    ).toBeNull()
  })
  it('detects stale data and rejects future timestamps', () => {
    expect(
      intelligenceHealth(
        payload([{ ...source, lastFetchedAt: '2026-10-06T12:00:00Z' }]),
        now,
        budget,
      )?.status,
    ).toBe('degraded')
    expect(
      intelligenceHealth(
        payload([{ ...source, lastFetchedAt: '2026-10-08T12:00:00Z' }]),
        now,
        budget,
      ),
    ).toBeNull()
  })
  it('separates manifest availability, LIVE source and data freshness', () => {
    expect(toolsHealth(false, 'LIVE', '2026-10-07', now)).toBe('degraded')
    expect(toolsHealth(true, 'LOCAL_SAMPLE', '2026-10-07', now)).toBe('unknown')
    expect(toolsHealth(true, 'LIVE', null, now)).toBe('unknown')
    expect(toolsHealth(true, 'LIVE', '2026-10-01', now)).toBe('degraded')
    expect(toolsHealth(true, 'LIVE', '2026-10-06', now)).toBe('up')
  })
  it('bounds one hung source without losing other results', async () => {
    expect(
      await Promise.all([
        withinDeadline(
          () => new Promise<string>(() => {}),
          () => 'timeout',
          5,
        ),
        withinDeadline(
          async () => 'healthy',
          () => 'timeout',
          5,
        ),
      ]),
    ).toEqual(['timeout', 'healthy'])
    expect(
      await withinDeadline(
        async () => {
          throw new Error('offline')
        },
        () => 'degraded',
        5,
      ),
    ).toBe('degraded')
  })
})
