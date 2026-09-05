import 'dotenv/config'

import { parseEnvList } from '@digitalscopelab/utils'
import { z } from 'zod'

/**
 * 服务端环境变量加载与校验。
 *
 * 关键约定：
 * - staging / production 缺少 CORS_ORIGINS 时直接抛错，服务拒绝启动；
 * - 所有 Secret 只能来自环境变量，禁止写入代码或仓库；
 * - parseAndValidateEnv 为纯函数（便于测试），getEnv 对 process.env 做带缓存的封装。
 */

export type NodeEnvironment = 'development' | 'test' | 'staging' | 'production'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface EnvConfig {
  nodeEnv: NodeEnvironment
  /** staging / production 视为生产语义（JSON 日志、隐藏调试信息等） */
  isProductionLike: boolean
  port: number
  databaseUrl: string
  corsOrigins: string[]
  logLevel: LogLevel
  trustProxy: boolean
  bodyLimit: string
  rateLimitWindowMs: number
  rateLimitMax: number
  enableStackLogs: boolean
}

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`环境变量校验失败：\n${issues.map((issue) => `  - ${issue}`).join('\n')}`)
    this.name = 'EnvValidationError'
  }
}

/** 环境变量中的布尔值以字符串传入（"true"/"false"/"1"/"0"），做宽容解析 */
function booleanFlag(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === '') return defaultValue
    if (value === 'true' || value === '1') return true
    if (value === 'false' || value === '0') return false
    return value
  }, z.boolean())
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1),
  CORS_ORIGINS: z.string().default(''),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  TRUST_PROXY: booleanFlag(false),
  BODY_LIMIT: z.string().min(1).default('1mb'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  STACK_IN_LOGS: booleanFlag(false),
})

const DEFAULT_LOG_LEVEL: Record<NodeEnvironment, LogLevel> = {
  development: 'debug',
  test: 'warn',
  staging: 'info',
  production: 'info',
}

export function parseAndValidateEnv(raw: Record<string, string | undefined>): EnvConfig {
  const parsed = envSchema.safeParse(raw)
  if (!parsed.success) {
    throw new EnvValidationError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    )
  }

  const value = parsed.data
  const issues: string[] = []
  const corsOrigins = parseEnvList(value.CORS_ORIGINS)

  if (
    (value.NODE_ENV === 'staging' || value.NODE_ENV === 'production') &&
    corsOrigins.length === 0
  ) {
    issues.push('CORS_ORIGINS: staging / production 环境必须配置至少一个允许的 Origin（逗号分隔）')
  }

  if (issues.length > 0) throw new EnvValidationError(issues)

  return {
    nodeEnv: value.NODE_ENV,
    isProductionLike: value.NODE_ENV === 'staging' || value.NODE_ENV === 'production',
    port: value.PORT,
    databaseUrl: value.DATABASE_URL,
    corsOrigins,
    logLevel: value.LOG_LEVEL ?? DEFAULT_LOG_LEVEL[value.NODE_ENV],
    trustProxy: value.TRUST_PROXY,
    bodyLimit: value.BODY_LIMIT,
    rateLimitWindowMs: value.RATE_LIMIT_WINDOW_MS,
    rateLimitMax: value.RATE_LIMIT_MAX,
    enableStackLogs: value.NODE_ENV === 'development' || value.STACK_IN_LOGS,
  }
}

let cachedEnv: EnvConfig | undefined

export function getEnv(): EnvConfig {
  cachedEnv ??= parseAndValidateEnv(process.env)
  return cachedEnv
}
