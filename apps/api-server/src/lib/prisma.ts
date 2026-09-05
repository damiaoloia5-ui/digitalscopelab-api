import { PrismaClient } from '@prisma/client'

import { getEnv } from '../config/env'

/**
 * 统一 Prisma Client 单例。
 *
 * - 全仓禁止散落 new PrismaClient()，一律从本模块导入；
 * - 开发环境挂到 globalThis，防止 tsx watch 热重载反复创建连接池；
 * - 服务的优雅退出统一调用 disconnectPrisma() 释放连接。
 */

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }

function createPrismaClient(): PrismaClient {
  return new PrismaClient({
    log: getEnv().nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
  })
}

export const prisma: PrismaClient = globalForPrisma.prisma ?? createPrismaClient()

if (getEnv().nodeEnv === 'development') {
  globalForPrisma.prisma = prisma
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect()
}
