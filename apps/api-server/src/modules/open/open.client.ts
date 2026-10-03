import { PrismaClient } from '@prisma-open/client'

import { getEnv } from '../../config/env'
import { ServiceUnavailableError } from '../../lib/errors'

/**
 * Open 开源台 Prisma Client 单例（MySQL dsl_open，ADR-030）。
 * 与 Blog/Main 同样的模块边界：未配置时惰性 503，不影响 Diagram 主服务。
 */

const globalForOpenPrisma = globalThis as unknown as { openPrisma?: PrismaClient }

export function getOpenPrisma(): PrismaClient {
  const { openDatabaseUrl, nodeEnv } = getEnv()
  if (openDatabaseUrl === null) {
    throw new ServiceUnavailableError('Open 开源台未配置（缺少 OPEN_DATABASE_URL）')
  }
  globalForOpenPrisma.openPrisma ??= new PrismaClient({
    datasources: { db: { url: openDatabaseUrl } },
    log: nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
  })
  return globalForOpenPrisma.openPrisma
}

export function openConfigured(): boolean {
  return getEnv().openDatabaseUrl !== null
}

export async function disconnectOpenPrisma(): Promise<void> {
  if (globalForOpenPrisma.openPrisma !== undefined) {
    await globalForOpenPrisma.openPrisma.$disconnect()
  }
}
