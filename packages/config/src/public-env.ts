/**
 * 前端公共配置解析（构建期 Vite 环境变量 → 运行时配置）。
 *
 * 单一来源：每个 app 在 src/config.ts 调用一次，业务组件禁止直接读 import.meta.env。
 *
 * 变量策略：
 * - VITE_API_BASE_URL：统一 API 地址。开发为空（Vite 代理 /api → localhost:3000）；
 *   生产必须显式设置（如 https://api.digitalscopelab.com），构建时注入。
 * - VITE_SITE_URL：当前站点对外 URL（canonical/OG 使用）。开发为本地地址；
 *   生产为真实域名。Staging 构建时设置为 Staging 域名占位值。
 */

export interface PublicAppConfig {
  /** 统一 API 基地址（'' = 同源） */
  apiBaseUrl: string
  /** 当前站点对外 URL（无尾斜杠） */
  siteUrl: string
  /** analytics 批量上报完整端点 */
  analyticsEndpoint: string
  /** 部署环境标识（production / staging / development；仅用于 UI 标识） */
  environment: string
}

/**
 * 运行时公共配置（index.html 中 /config.js 注入；仅 PUBLIC 值）。
 * 部署模型（ADR-018）：同一静态 Artifact + 环境特定 config.js 覆盖——
 * Staging 部署时覆盖该文件即可让前端请求 Staging API。
 */
export interface RuntimePublicConfig {
  apiBaseUrl?: string
  siteUrl?: string
  environment?: string
}

export function readRuntimePublicConfig(): RuntimePublicConfig {
  // 经 globalThis 访问（本包保持环境无关：node 测试环境无 window 也不报错）
  const scope = globalThis as { window?: { __DIGITALSCOPE_CONFIG__?: unknown } }
  const raw = scope.window?.__DIGITALSCOPE_CONFIG__
  if (raw === null || typeof raw !== 'object') return {}
  const record = raw as Record<string, unknown>
  const picked: RuntimePublicConfig = {}
  if (typeof record.apiBaseUrl === 'string') picked.apiBaseUrl = record.apiBaseUrl
  if (typeof record.siteUrl === 'string') picked.siteUrl = record.siteUrl
  if (typeof record.environment === 'string') picked.environment = record.environment
  return picked
}

export const ANALYTICS_EVENTS_PATH = '/api/v1/analytics/events'

export function resolvePublicConfig(env: Record<string, string | undefined>): PublicAppConfig {
  // 运行时 config.js 优先于构建期注入（同一 Artifact 的 Staging/Production 切换点）
  const runtime = readRuntimePublicConfig()
  const apiBaseUrl = (runtime.apiBaseUrl ?? env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')
  const siteUrl = (runtime.siteUrl ?? env.VITE_SITE_URL ?? '').replace(/\/+$/, '')
  const environment = runtime.environment ?? 'production'
  return {
    apiBaseUrl,
    siteUrl,
    analyticsEndpoint: `${apiBaseUrl}${ANALYTICS_EVENTS_PATH}`,
    environment,
  }
}
