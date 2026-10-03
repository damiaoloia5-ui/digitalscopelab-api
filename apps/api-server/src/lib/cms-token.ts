import { createHash, timingSafeEqual } from 'node:crypto'

import type { getEnv } from '../config/env'

/**
 * CMS 构建期读取令牌校验（Phase 6.1 约定，cms/main 与 cms/open 共用）：
 * sha256 摘要后 timingSafeEqual（等长摘要，长度不等天然安全）；
 * 轮换期双值（CURRENT + NEXT）任一命中即通过。
 */
export function isValidCmsReadToken(provided: string, env: ReturnType<typeof getEnv>): boolean {
  const candidates = [env.cmsReadToken, env.cmsReadTokenNext].filter(
    (value): value is string => value !== null && value.length > 0,
  )
  const providedHash = createHash('sha256').update(provided, 'utf-8').digest()
  return candidates.some((candidate) => {
    const expectedHash = createHash('sha256').update(candidate, 'utf-8').digest()
    return timingSafeEqual(providedHash, expectedHash)
  })
}
