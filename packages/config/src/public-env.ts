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
}

export const ANALYTICS_EVENTS_PATH = '/api/v1/analytics/events'

export function resolvePublicConfig(env: Record<string, string | undefined>): PublicAppConfig {
  const apiBaseUrl = (env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')
  const siteUrl = (env.VITE_SITE_URL ?? '').replace(/\/+$/, '')
  return {
    apiBaseUrl,
    siteUrl,
    analyticsEndpoint: `${apiBaseUrl}${ANALYTICS_EVENTS_PATH}`,
  }
}
