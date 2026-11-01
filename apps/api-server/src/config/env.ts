import 'dotenv/config'

import { parseEnvList } from '@digitalscopelab/utils'
import { z } from 'zod'

import { validateProviderConfiguration } from '../modules/auth/providers/registry'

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
  host: string
  databaseUrl: string
  corsOrigins: string[]
  logLevel: LogLevel
  trustProxy: boolean
  bodyLimit: string
  rateLimitWindowMs: number
  rateLimitMax: number
  authRateLimitWindowMs: number
  authRateLimitMax: number
  enableStackLogs: boolean
  /** 验证码哈希胡椒；staging / production 必须为 16 位以上的真实随机值 */
  authPepper: string
  sessionTtlHours: number
  /**
   * Blog CMS 写侧 MySQL 连接串（Ecosystem v1 / Phase 3）。
   * 可选：未配置时 Blog 管理端点返回明确的服务未配置错误（503），
   * 不影响 Diagram 主服务（模块边界，ADR-022）。
   */
  blogDatabaseUrl: string | null
  /** Main CMS MySQL 连接串（Phase 4；未配置时 503，同上） */
  mainDatabaseUrl: string | null
  /** Main 发布 Webhook（Publish → SSG 重建触发器）；未配置时发布跳过触发 */
  mainPublishWebhookUrl: string | null
  /** Main CMS URL 校验允许的域后缀（小写、去重、非空） */
  mainUrlAllowedSuffixes: string[]
  /** Webhook HMAC 签名密钥（配置 URL 时必须） */
  mainPublishWebhookSecret: string | null
  /** 构建期快照读取令牌（/api/v1/cms/main/published 的 X-CMS-Token） */
  cmsReadToken: string
  /** Blog 发布重建 Webhook（Phase 8F；未配置时发布跳过触发） */
  blogPublishWebhookUrl: string | null
  blogPublishWebhookSecret: string | null
  /** Blog 真实预览端点与令牌（Phase 8F；未配置时预览代理 501） */
  blogPreviewApi: string | null
  blogPreviewToken: string | null
  /** Blog Authoring 媒体库落盘目录（相对运行目录；默认 data/media） */
  mediaDir: string
  /**
   * URL 导入放行回环地址（仅测试/本地联调；staging / production 恒为 false，
   * SSRF 防护不对生产放宽）
   */
  urlImportAllowLoopback: boolean
  /* ---------------- Phase 6.1 Security Foundation ---------------- */
  /** Envelope 密钥环目录（recipients.json + identity.v*.key + lookup.key）；
   * 未配置时应用层加密特性关闭（生产建议必配，见 ENCRYPTION_ARCHITECTURE.md） */
  dslKeysDir: string | null
  /** Diagram 私有文档静态加密（需 dslKeysDir；关闭时仅写明文 legacy 列） */
  encryptDiagramDocuments: boolean
  /** 单用户并发会话上限（超出淘汰最旧；防会话无限累积） */
  sessionMaxPerUser: number
  /** CMS 读取令牌轮换值（双值重叠期：CURRENT+NEXT 均可读） */
  cmsReadTokenNext: string | null
  /** Main 发布 Webhook 签名密钥轮换值（签名优先 NEXT；接收端双读） */
  mainPublishWebhookSecretNext: string | null
  /** Blog 发布 Webhook 签名密钥轮换值（同上） */
  blogPublishWebhookSecretNext: string | null
  /** Tools 访问分析——访客 token 日盐（缺省开发盐，部署侧必须配置随机值） */
  toolsAnalyticsSalt: string
  /** Tools 访问分析——数据源标记（local-sample / live） */
  toolsAnalyticsSource: 'local-sample' | 'live'
  /* ---------------- Open 开源台（ADR-030，2026-10-03） ---------------- */
  /** Open MySQL 连接串（dsl_open；未配置时 open 端点族 503，不影响主服务） */
  openDatabaseUrl: string | null
  /** Open 发布 Webhook（公开态变更后触发前台 SSG 重建；未配置时跳过触发） */
  openPublishWebhookUrl: string | null
  /** Webhook HMAC 签名密钥（配置 URL 时必须） */
  openPublishWebhookSecret: string | null
  /** Webhook 签名密钥轮换值（签名优先 NEXT；接收端双读） */
  openPublishWebhookSecretNext: string | null
  /** 下载端点 X-Accel-Redirect 模式（生产 nginx 部署置 true；开发/测试 sendFile） */
  openDlXAccel: boolean
  /** 单个发行包上传大小上限（MB；busboy limits 与之一致） */
  openArtifactMaxMb: number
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

const DEFAULT_LOG_LEVEL: Record<NodeEnvironment, LogLevel> = {
  development: 'debug',
  test: 'warn',
  staging: 'info',
  production: 'info',
}

/** 仅用于本地开发/测试；生产环境使用该值会被拒绝启动 */
const DEV_AUTH_PEPPER = 'development-only-pepper-change-me'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  DATABASE_URL: z.string().min(1),
  CORS_ORIGINS: z.string().default(''),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  TRUST_PROXY: booleanFlag(false),
  BODY_LIMIT: z.string().min(1).default('3mb'), // 略大于 2MB 文档上限，避免 413 倒挂
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  STACK_IN_LOGS: booleanFlag(false),
  AUTH_PEPPER: z.string().default(DEV_AUTH_PEPPER),
  SESSION_TTL_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 90)
    .default(24 * 30),
  BLOG_DATABASE_URL: z.string().optional(),
  MAIN_DATABASE_URL: z.string().optional(),
  MAIN_PUBLISH_WEBHOOK_URL: z.string().optional(),
  /** Phase 6.8 staging 清理（D-2）：Main CMS 服务/链接 URL 允许的生态域后缀（逗号分隔；
   * 默认 = 生产原语义 digitalscopelab.com；staging 追加 test.digitalscopelab.com）*/
  MAIN_URL_ALLOWED_SUFFIXES: z.string().default('digitalscopelab.com'),
  MAIN_PUBLISH_WEBHOOK_SECRET: z.string().optional(),
  CMS_READ_TOKEN: z.string().default('dev-cms-read-token'),
  BLOG_PUBLISH_WEBHOOK_URL: z.string().optional(),
  BLOG_PUBLISH_WEBHOOK_SECRET: z.string().optional(),
  BLOG_PREVIEW_API: z.string().optional(),
  BLOG_PREVIEW_TOKEN: z.string().optional(),
  MEDIA_DIR: z.string().optional(),
  URL_IMPORT_ALLOW_LOOPBACK: booleanFlag(false),
  DSL_KEYS_DIR: z.string().optional(),
  DSL_ENCRYPT_DIAGRAM_DOCUMENTS: booleanFlag(true),
  SESSION_MAX_PER_USER: z.coerce.number().int().min(1).max(50).default(5),
  CMS_READ_TOKEN_NEXT: z.string().optional(),
  MAIN_PUBLISH_WEBHOOK_SECRET_NEXT: z.string().optional(),
  BLOG_PUBLISH_WEBHOOK_SECRET_NEXT: z.string().optional(),
  /** F-12（B0 小修）：Intelligence 运营面代理与 Main 重建接收端的收编——
   *  仅做 schema 声明与启动期错配校验；路由保持逐请求动态读取（轮换与
   *  fail-closed 503/501 语义不变，空串=未设置与路由口径一致）。*/
  INTELLIGENCE_BASE_URL: z.string().optional(),
  /** Round-2 §13：Tools 访问分析——访客 token 日盐（HMAC key）；
   *  缺省用开发盐（确定性），部署侧必须显式配置随机值。*/
  TOOLS_ANALYTICS_SALT: z.string().optional(),
  /** Round-2 §14：数据源诚实标记——local-sample=本地样例日志 / live=部署真实日志；
   *  缺省 local-sample：未接入部署日志前 Admin 恒显示「本地样例」。*/
  TOOLS_ANALYTICS_SOURCE: z.enum(['local-sample', 'live']).default('local-sample'),
  INTELLIGENCE_SERVICE_TOKEN: z.string().optional(),
  MAIN_REBUILD_SECRET: z.string().optional(),
  MAIN_REBUILD_SECRET_NEXT: z.string().optional(),
  MAIN_REBUILD_COMMAND: z.string().optional(),
  /* Open 开源台（ADR-030） */
  OPEN_DATABASE_URL: z.string().optional(),
  OPEN_PUBLISH_WEBHOOK_URL: z.string().optional(),
  OPEN_PUBLISH_WEBHOOK_SECRET: z.string().optional(),
  OPEN_PUBLISH_WEBHOOK_SECRET_NEXT: z.string().optional(),
  OPEN_DL_X_ACCEL: booleanFlag(false),
  OPEN_ARTIFACT_MAX_MB: z.coerce.number().int().min(1).max(2048).default(256),
  OPEN_REBUILD_SECRET: z.string().optional(),
  OPEN_REBUILD_SECRET_NEXT: z.string().optional(),
  OPEN_REBUILD_COMMAND: z.string().optional(),
})

/**
 * Phase 6.8（D-2）：解析 MAIN_URL_ALLOWED_SUFFIXES —— 逗号分隔、trim、小写、去重；
 * 每项必须是合法域后缀（a-z0-9- 标签 + 至少一个点），非法即启动 issue。
 */
function parseMainUrlSuffixes(raw: string, issues: string[] = []): string[] {
  const SUFFIX_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
  const suffixes = [
    ...new Set(
      raw
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0),
    ),
  ]
  const invalid = suffixes.filter((item) => !SUFFIX_RE.test(item))
  if (invalid.length > 0) {
    issues.push(
      `MAIN_URL_ALLOWED_SUFFIXES: 后缀格式非法（需为 <label>.<domain> 形式）：${invalid.join(', ')}`,
    )
    return ['digitalscopelab.com']
  }
  if (suffixes.length === 0) {
    issues.push('MAIN_URL_ALLOWED_SUFFIXES: 至少配置一个生态域后缀')
    return ['digitalscopelab.com']
  }
  return suffixes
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

  const isProductionLike = value.NODE_ENV === 'staging' || value.NODE_ENV === 'production'
  if (
    isProductionLike &&
    (value.AUTH_PEPPER === DEV_AUTH_PEPPER || value.AUTH_PEPPER.length < 16)
  ) {
    issues.push('AUTH_PEPPER: staging / production 环境必须配置 16 位以上的随机胡椒值')
  }
  if (isProductionLike && value.CMS_READ_TOKEN === 'dev-cms-read-token') {
    issues.push('CMS_READ_TOKEN: staging / production 环境必须配置真实随机令牌')
  }
  // Phase 6.7 审计修复（F11）：生产簇环境必须配置密钥环目录——
  // 备份 Envelope 加密与 Diagram 文档静态加密都依赖它；缺省即拒绝启动（fail-closed），
  // 否则部署侧可能以明文备份/明文文档静默运行。
  if (
    isProductionLike &&
    (value.DSL_KEYS_DIR === undefined || value.DSL_KEYS_DIR.trim().length === 0)
  ) {
    issues.push(
      'DSL_KEYS_DIR: staging / production 环境必须配置密钥环目录（/etc/digitalscopelab/keys）——' +
        '备份 Envelope 加密与图表静态加密依赖；缺省拒绝启动（fail-closed）',
    )
  }
  if (
    value.MAIN_PUBLISH_WEBHOOK_URL !== undefined &&
    value.MAIN_PUBLISH_WEBHOOK_SECRET === undefined
  ) {
    issues.push('MAIN_PUBLISH_WEBHOOK_SECRET: 配置发布 Webhook 时必须提供签名密钥')
  }

  // F-12（B0 小修）：成对配置与格式校验——仅在「设置了其中一半」或「格式非法」时
  // 触发启动 issue；完全未配置 = 模块停用（路由 503/501 fail-closed），零行为变。
  const intelligenceBaseUrl = (value.INTELLIGENCE_BASE_URL ?? '').trim()
  const intelligenceServiceToken = (value.INTELLIGENCE_SERVICE_TOKEN ?? '').trim()
  const intelligenceConfigured =
    intelligenceBaseUrl.length > 0 || intelligenceServiceToken.length > 0
  if (
    intelligenceConfigured &&
    (intelligenceBaseUrl.length === 0 || intelligenceServiceToken.length === 0)
  ) {
    issues.push(
      'INTELLIGENCE_BASE_URL / INTELLIGENCE_SERVICE_TOKEN: 需成对配置（仅设其一 = 代理必然 503）',
    )
  }
  if (intelligenceBaseUrl.length > 0 && !/^https?:\/\//.test(intelligenceBaseUrl)) {
    issues.push('INTELLIGENCE_BASE_URL: 必须为 http(s):// 起始的上游地址')
  }
  const mainRebuildSecret = (value.MAIN_REBUILD_SECRET ?? '').trim()
  const mainRebuildCommand = (value.MAIN_REBUILD_COMMAND ?? '').trim()
  if (
    (mainRebuildSecret.length > 0 || mainRebuildCommand.length > 0) &&
    (mainRebuildSecret.length === 0 || mainRebuildCommand.length === 0)
  ) {
    issues.push(
      'MAIN_REBUILD_SECRET / MAIN_REBUILD_COMMAND: 需成对配置（仅设其一 = 接收端必然 501）',
    )
  }

  // Open（ADR-030）：与 Main 完全同族的成对校验——仅设一半即 issue，
  // 完全未配置 = 模块停用（open 端点 503 / 重建接收端 501），零行为变。
  const openPublishUrl = (value.OPEN_PUBLISH_WEBHOOK_URL ?? '').trim()
  const openPublishSecret = (value.OPEN_PUBLISH_WEBHOOK_SECRET ?? '').trim()
  if (openPublishUrl.length > 0 && openPublishSecret.length === 0) {
    issues.push('OPEN_PUBLISH_WEBHOOK_SECRET: 配置发布 Webhook 时必须提供签名密钥')
  }
  if (openPublishUrl.length > 0 && !/^https?:\/\//.test(openPublishUrl)) {
    issues.push('OPEN_PUBLISH_WEBHOOK_URL: 必须为 http(s):// 起始的端点地址')
  }
  const openRebuildSecret = (value.OPEN_REBUILD_SECRET ?? '').trim()
  const openRebuildCommand = (value.OPEN_REBUILD_COMMAND ?? '').trim()
  if (
    (openRebuildSecret.length > 0 || openRebuildCommand.length > 0) &&
    (openRebuildSecret.length === 0 || openRebuildCommand.length === 0)
  ) {
    issues.push(
      'OPEN_REBUILD_SECRET / OPEN_REBUILD_COMMAND: 需成对配置（仅设其一 = 接收端必然 501）',
    )
  }

  issues.push(...validateProviderConfiguration(raw))

  if (issues.length > 0) throw new EnvValidationError(issues)

  return {
    nodeEnv: value.NODE_ENV,
    isProductionLike,
    port: value.PORT,
    host: value.HOST,
    databaseUrl: value.DATABASE_URL,
    corsOrigins,
    logLevel: value.LOG_LEVEL ?? DEFAULT_LOG_LEVEL[value.NODE_ENV],
    trustProxy: value.TRUST_PROXY,
    bodyLimit: value.BODY_LIMIT,
    rateLimitWindowMs: value.RATE_LIMIT_WINDOW_MS,
    rateLimitMax: value.RATE_LIMIT_MAX,
    authRateLimitWindowMs: value.AUTH_RATE_LIMIT_WINDOW_MS,
    authRateLimitMax: value.AUTH_RATE_LIMIT_MAX,
    enableStackLogs: value.NODE_ENV === 'development' || value.STACK_IN_LOGS,
    authPepper: value.AUTH_PEPPER,
    sessionTtlHours: value.SESSION_TTL_HOURS,
    blogDatabaseUrl: value.BLOG_DATABASE_URL?.trim() || null,
    mainDatabaseUrl: value.MAIN_DATABASE_URL?.trim() || null,
    mainPublishWebhookUrl: value.MAIN_PUBLISH_WEBHOOK_URL?.trim() || null,
    mainUrlAllowedSuffixes: parseMainUrlSuffixes(value.MAIN_URL_ALLOWED_SUFFIXES, issues),
    mainPublishWebhookSecret: value.MAIN_PUBLISH_WEBHOOK_SECRET?.trim() || null,
    cmsReadToken: value.CMS_READ_TOKEN,
    blogPublishWebhookUrl: value.BLOG_PUBLISH_WEBHOOK_URL?.trim() || null,
    blogPublishWebhookSecret: value.BLOG_PUBLISH_WEBHOOK_SECRET?.trim() || null,
    blogPreviewApi: value.BLOG_PREVIEW_API?.trim() || null,
    blogPreviewToken: value.BLOG_PREVIEW_TOKEN?.trim() || null,
    mediaDir: value.MEDIA_DIR?.trim() || 'data/media',
    urlImportAllowLoopback: isProductionLike ? false : value.URL_IMPORT_ALLOW_LOOPBACK,
    dslKeysDir: value.DSL_KEYS_DIR?.trim() || null,
    encryptDiagramDocuments: value.DSL_ENCRYPT_DIAGRAM_DOCUMENTS,
    sessionMaxPerUser: value.SESSION_MAX_PER_USER,
    cmsReadTokenNext: value.CMS_READ_TOKEN_NEXT?.trim() || null,
    mainPublishWebhookSecretNext: value.MAIN_PUBLISH_WEBHOOK_SECRET_NEXT?.trim() || null,
    blogPublishWebhookSecretNext: value.BLOG_PUBLISH_WEBHOOK_SECRET_NEXT?.trim() || null,
    toolsAnalyticsSalt: value.TOOLS_ANALYTICS_SALT?.trim() || 'dsl-tools-analytics-dev-salt',
    toolsAnalyticsSource: value.TOOLS_ANALYTICS_SOURCE,
    openDatabaseUrl: value.OPEN_DATABASE_URL?.trim() || null,
    openPublishWebhookUrl: openPublishUrl.length > 0 ? openPublishUrl : null,
    openPublishWebhookSecret: openPublishSecret.length > 0 ? openPublishSecret : null,
    openPublishWebhookSecretNext: value.OPEN_PUBLISH_WEBHOOK_SECRET_NEXT?.trim() || null,
    openDlXAccel: value.OPEN_DL_X_ACCEL,
    openArtifactMaxMb: value.OPEN_ARTIFACT_MAX_MB,
  }
}

/** 仅测试使用：修改 process.env 后重置缓存，使下一次 getEnv 重新解析 */
export function resetEnvCacheForTest(): void {
  cachedEnv = undefined
}

let cachedEnv: EnvConfig | undefined

export function getEnv(): EnvConfig {
  cachedEnv ??= parseAndValidateEnv(process.env)
  return cachedEnv
}
