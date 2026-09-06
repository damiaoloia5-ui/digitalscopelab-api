import { PrismaClient } from '@prisma-main/client'

import { getEnv } from '../../config/env'
import { ServiceUnavailableError } from '../../lib/errors'

/**
 * Main CMS Prisma Client 单例（MySQL dsl_main）。
 * 与 Blog 同样的模块边界：未配置时惰性 503，不影响 Diagram 主服务。
 */

const globalForMainPrisma = globalThis as unknown as { mainPrisma?: PrismaClient }

export function getMainPrisma(): PrismaClient {
  const { mainDatabaseUrl, nodeEnv } = getEnv()
  if (mainDatabaseUrl === null) {
    throw new ServiceUnavailableError('Main CMS 未配置（缺少 MAIN_DATABASE_URL）')
  }
  globalForMainPrisma.mainPrisma ??= new PrismaClient({
    datasources: { db: { url: mainDatabaseUrl } },
    log: nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
  })
  return globalForMainPrisma.mainPrisma
}

export function mainConfigured(): boolean {
  return getEnv().mainDatabaseUrl !== null
}

export async function disconnectMainPrisma(): Promise<void> {
  if (globalForMainPrisma.mainPrisma !== undefined) {
    await globalForMainPrisma.mainPrisma.$disconnect()
  }
}
