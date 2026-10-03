import { APP_VERSION } from '@digitalscopelab/config'

import { EnvValidationError, getEnv } from './config/env'

async function main(): Promise<void> {
  // 环境校验放在最前：配置缺失时直接终止启动，而不是拖到请求阶段才失败
  const env = getEnv()

  const { createApp } = await import('./app')
  const { logger } = await import('./lib/logger')
  const { disconnectPrisma } = await import('./lib/prisma')
  const { disconnectBlogPrisma } = await import('./modules/blog/blog.client')
  const { disconnectMainPrisma } = await import('./modules/main-cms/main.client')
  const { disconnectOpenPrisma } = await import('./modules/open/open.client')
  const { registerGracefulShutdown } = await import('./lib/shutdown')
  const { applySqlitePragmas } = await import('./scripts/maintenance')

  // SQLite 加固：WAL（读写并发）+ busy_timeout + foreign_keys，失败记录不阻塞启动
  const pragmas = await applySqlitePragmas()
  logger.info('sqlite_pragmas', { ...pragmas })

  const app = createApp()
  const server = app.listen(env.port, env.host, () => {
    logger.info('server_started', {
      service: 'api-server',
      version: APP_VERSION,
      environment: env.nodeEnv,
      host: env.host,
      port: env.port,
      pid: process.pid,
    })
  })

  registerGracefulShutdown(server, {
    name: 'api-server',
    onClose: async () => {
      await disconnectPrisma()
      await disconnectBlogPrisma()
      await disconnectMainPrisma()
      await disconnectOpenPrisma()
    },
    logger,
  })

  process.on('uncaughtException', (error) => {
    logger.error('uncaught_exception', {}, error)
    process.exit(1)
  })

  process.on('unhandledRejection', (reason) => {
    logger.error(
      'unhandled_rejection',
      {},
      reason instanceof Error ? reason : new Error(String(reason)),
    )
  })
}

main().catch((error: unknown) => {
  if (error instanceof EnvValidationError) {
    console.error(`\n${error.message}\n`)
  } else {
    console.error('服务启动失败：', error)
  }
  process.exitCode = 1
})
