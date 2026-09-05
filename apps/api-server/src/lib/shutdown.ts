import type { Server } from 'node:http'

import type { LoggerLike } from './logger'

/**
 * 优雅退出：SIGINT / SIGTERM 触发后依次关闭 HTTP 服务与外部资源。
 *
 * - 关闭流程逐阶段记录日志；
 * - 超时（默认 10s）强制退出，避免僵尸进程；
 * - 重复信号只触发一次关闭流程。
 */

export interface GracefulShutdownOptions {
  name: string
  onClose: () => Promise<void> | void
  logger: LoggerLike
  forceExitAfterMs?: number
}

export function registerGracefulShutdown(
  server: Server,
  options: GracefulShutdownOptions,
): (signal: string) => void {
  const { name, onClose, logger } = options
  let shuttingDown = false

  const trigger = (signal: string): void => {
    if (shuttingDown) return
    shuttingDown = true

    logger.info('shutdown_started', { service: name, signal })

    server.close(() => {
      void (async () => {
        try {
          await onClose()
          logger.info('shutdown_completed', { service: name })
        } catch (error) {
          logger.error(
            'shutdown_close_failed',
            { service: name },
            error instanceof Error ? error : undefined,
          )
        } finally {
          process.exit(0)
        }
      })()
    })

    const forceExitAfterMs = options.forceExitAfterMs ?? 10_000
    const forceTimer = setTimeout(() => {
      logger.error('shutdown_forced', { service: name, timeoutMs: forceExitAfterMs })
      process.exit(1)
    }, forceExitAfterMs)
    forceTimer.unref()
  }

  process.once('SIGINT', () => trigger('SIGINT'))
  process.once('SIGTERM', () => trigger('SIGTERM'))

  return trigger
}
