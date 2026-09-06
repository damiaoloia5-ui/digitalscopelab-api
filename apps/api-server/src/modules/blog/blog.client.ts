import { PrismaClient } from '@prisma-blog/client'

import { getEnv } from '../../config/env'
import { ServiceUnavailableError } from '../../lib/errors'

/**
 * Blog CMS 写侧 Prisma Client 单例（MySQL dsl_blog）。
 *
 * - 客户端由 prisma-blog/schema.prisma 生成（blog 仓库 schema 的受控镜像）；
 * - BLOG_DATABASE_URL 未配置时惰性抛服务未配置（503），
 *   不影响 Diagram 主服务（模块边界，ADR-022）；
 * - 优雅退出统一调用 disconnectBlogPrisma()。
 */

const globalForBlogPrisma = globalThis as unknown as { blogPrisma?: PrismaClient }

export function getBlogPrisma(): PrismaClient {
  const { blogDatabaseUrl, nodeEnv } = getEnv()
  if (blogDatabaseUrl === null) {
    throw new ServiceUnavailableError('Blog CMS 未配置（缺少 BLOG_DATABASE_URL）')
  }
  globalForBlogPrisma.blogPrisma ??= new PrismaClient({
    datasources: { db: { url: blogDatabaseUrl } },
    log: nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
  })
  return globalForBlogPrisma.blogPrisma
}

export function blogConfigured(): boolean {
  return getEnv().blogDatabaseUrl !== null
}

export async function disconnectBlogPrisma(): Promise<void> {
  if (globalForBlogPrisma.blogPrisma !== undefined) {
    await globalForBlogPrisma.blogPrisma.$disconnect()
  }
}
