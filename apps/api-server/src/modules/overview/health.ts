import { z } from 'zod'

export type HealthStatus = 'up' | 'degraded' | 'unknown'

const sourceSchema = z.object({
  isActive: z.boolean(),
  lastFetchedAt: z.string().datetime({ offset: true }).nullable(),
  health: z.enum(['OK', 'FAILED', 'FUSED', 'DEGRADED', 'DISABLED']),
})
const intelligenceSchema = z.object({
  data: z.object({ sources: z.number().int().nonnegative(), sourceHealth: z.array(sourceSchema) }),
})

/** Default FETCH cron is every 30 min. Three missed periods is degraded.
 * Deployments overriding that schedule must explicitly override this budget too. */
export function intelligenceHealth(payload: unknown, now: number, staleMs: number) {
  const parsed = intelligenceSchema.safeParse(payload)
  if (!parsed.success || !Number.isFinite(staleMs) || staleMs <= 0) return null
  const { sources, sourceHealth } = parsed.data.data
  if (sourceHealth.length !== sources) return null
  const active = sourceHealth.filter((source) => source.isActive)
  const failed = active.filter((source) => ['FAILED', 'FUSED', 'DEGRADED'].includes(source.health))
  const missing = active.filter(
    (source) => source.lastFetchedAt === null || source.health === 'DISABLED',
  )
  const stale = active.filter(
    (source) => source.lastFetchedAt !== null && now - Date.parse(source.lastFetchedAt) > staleMs,
  )
  if (
    active.some((source) => source.lastFetchedAt !== null && Date.parse(source.lastFetchedAt) > now)
  )
    return null
  const lastFetch = active
    .map((source) => source.lastFetchedAt)
    .filter((date): date is string => date !== null)
    .sort()
    .at(-1)
  const status: HealthStatus =
    failed.length > 0 || stale.length > 0
      ? 'degraded'
      : active.length === 0 || missing.length > 0
        ? 'unknown'
        : 'up'
  return {
    status,
    totalSources: sources,
    activeSources: active.length,
    failedSources: failed.length,
    staleSources: stale.length,
    unobservedSources: missing.length,
    lastFetch,
  }
}

/** Daily ingest may legitimately lag by one UTC day; missing/older data isn't healthy. */
export function toolsHealth(
  manifestAvailable: boolean,
  dataSource: string,
  lastDate: string | null,
  now: number,
): HealthStatus {
  if (!manifestAvailable) return dataSource === 'LIVE' ? 'degraded' : 'unknown'
  if (dataSource !== 'LIVE' || lastDate === null) return 'unknown'
  const date = Date.parse(`${lastDate}T00:00:00Z`)
  if (!Number.isFinite(date) || date > now) return 'unknown'
  const yesterday = Date.parse(new Date(now - 86_400_000).toISOString().slice(0, 10))
  return date < yesterday ? 'degraded' : 'up'
}

/** A deadline only bounds the response; underlying drivers retain their own cancellation. */
export async function withinDeadline<T>(
  operation: () => Promise<T>,
  fallback: () => T,
  ms = 16_000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(operation).catch(fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback()), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
