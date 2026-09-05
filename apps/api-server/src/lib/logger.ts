import { redactSensitive } from '@digitalscopelab/utils'

import { getEnv, type LogLevel } from '../config/env'

/**
 * 轻量结构化日志。
 *
 * - staging / production 输出单行 JSON（便于采集解析）；
 * - development 输出对齐的人类可读格式；
 * - 所有上下文字段经过 redactSensitive 脱敏；
 * - 错误堆栈仅在开发环境或显式开启 STACK_IN_LOGS 时记录。
 */

export type LogContext = Record<string, unknown>

export interface LoggerLike {
  debug(message: string, context?: LogContext): void
  info(message: string, context?: LogContext): void
  warn(message: string, context?: LogContext): void
  error(message: string, context?: LogContext, error?: Error): void
}

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

function serializeError(error: Error, includeStack: boolean): LogContext {
  const serialized: LogContext = { errorName: error.name, errorMessage: error.message }
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string') serialized.errorCode = code
  if (includeStack && error.stack !== undefined) serialized.errorStack = error.stack
  return serialized
}

class Logger implements LoggerLike {
  debug(message: string, context?: LogContext): void {
    this.write('debug', message, context)
  }

  info(message: string, context?: LogContext): void {
    this.write('info', message, context)
  }

  warn(message: string, context?: LogContext): void {
    this.write('warn', message, context)
  }

  error(message: string, context?: LogContext, error?: Error): void {
    this.write('error', message, context, error)
  }

  private write(level: LogLevel, message: string, context?: LogContext, error?: Error): void {
    const env = getEnv()
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[env.logLevel]) return

    const entry: LogContext & { timestamp: string; level: LogLevel; message: string } = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(redactSensitive(context ?? {}) as LogContext),
    }
    if (error !== undefined) Object.assign(entry, serializeError(error, env.enableStackLogs))

    if (env.isProductionLike) {
      const line = `${JSON.stringify(entry)}\n`
      if (level === 'error' || level === 'warn') process.stderr.write(line)
      else process.stdout.write(line)
      return
    }

    const rest: LogContext = { ...entry }
    delete rest.timestamp
    delete rest.level
    delete rest.message
    const contextText = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : ''
    const line = `${entry.timestamp.slice(11, 23)}  ${level.toUpperCase().padEnd(5)}  ${message}${contextText}\n`
    if (level === 'error' || level === 'warn') process.stderr.write(line)
    else process.stdout.write(line)
  }
}

export const logger: LoggerLike = new Logger()
