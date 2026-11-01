import { getEnv } from '../../config/env'
import { logger } from '../../lib/logger'

/**
 * Tools 部署清单拉取（W1.1 Phase 1 / C14 · Q3）。
 *
 * 单源契约：tools 仓构建产物 tools-manifest.json（registry 单一事实源的
 * 部署快照）。本服务拉取清单派生「注册工具数/在册清单/更新日期」，替换
 * api/admin 两处硬编码（TOOL_COUNT=8 / TOOL_SLUG_LABELS home+8）。
 *
 * SSRF 防护（结构级，非校验级）：fetch 调用点只使用**冻结字面量 URL**——
 * 生产恒为 https://tools.digitalscopelab.com/tools-manifest.json；本地
 * 评审拓扑（tools dev = localhost:5176，见 eco 拓扑端口表）为
 * http://localhost:5176/tools-manifest.json。env 侧仅接受布尔
 * TOOLS_MANIFEST_DEV=1（且仅非生产生效）在两个冻结端点间选择——
 * env 值永不进入 URL 字符串。redirect:'error' + 15s 超时 + 无凭据 +
 * 10 分钟进程内缓存；任何失败返回 null（调用方诚实降级）。
 */

const FETCH_TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 10 * 60_000

export interface ToolsManifestTool {
  slug: string
  nameZh: string
  nameEn: string
  category: string
}

export interface ToolsManifest {
  version: string
  buildTime: string
  count: number
  tools: ToolsManifestTool[]
}

let cache: { at: number; manifest: ToolsManifest | null } | null = null

export function validateManifest(payload: unknown): ToolsManifest | null {
  if (typeof payload !== 'object' || payload === null) return null
  const candidate = payload as Partial<ToolsManifest>
  if (
    typeof candidate.version !== 'string' ||
    typeof candidate.buildTime !== 'string' ||
    typeof candidate.count !== 'number' ||
    !Number.isInteger(candidate.count) ||
    candidate.count < 0 ||
    !Number.isFinite(Date.parse(candidate.buildTime)) ||
    !Array.isArray(candidate.tools) ||
    candidate.tools.length !== candidate.count
  ) {
    return null
  }
  const slugs = new Set<string>()
  for (const tool of candidate.tools) {
    if (
      typeof tool?.slug !== 'string' ||
      typeof tool.nameZh !== 'string' ||
      typeof tool.nameEn !== 'string' ||
      typeof tool.category !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tool.slug) ||
      ['home', 'other'].includes(tool.slug) ||
      slugs.has(tool.slug) ||
      !tool.nameZh.trim() ||
      !tool.nameEn.trim()
    ) {
      return null
    }
    slugs.add(tool.slug)
  }
  return {
    version: candidate.version,
    buildTime: candidate.buildTime,
    count: candidate.count,
    tools: candidate.tools,
  }
}

/** 拉取部署清单（进程内缓存 10 分钟）；任何失败返回 null——调用方按
 *  诚实降级为未知；写侧必须拒绝无清单导入。 */
export async function fetchToolsManifest(forceRefresh = false): Promise<ToolsManifest | null> {
  if (!forceRefresh && cache !== null && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.manifest
  }
  let manifest: ToolsManifest | null = null
  try {
    // 双冻结端点：env 只做布尔选择，URL 恒为字面量（SSRF 面结构级封死）
    const response =
      process.env.TOOLS_MANIFEST_DEV === '1' && !getEnv().isProductionLike
        ? await fetch('http://localhost:5176/tools-manifest.json', {
            redirect: 'error',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          })
        : await fetch('https://tools.digitalscopelab.com/tools-manifest.json', {
            redirect: 'error',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          })
    if (!response.ok) {
      logger.warn('tools-manifest: 拉取非 200', { status: response.status })
    } else {
      manifest = validateManifest(await response.json())
      if (manifest === null) logger.warn('tools-manifest: 结构校验失败')
    }
  } catch (error) {
    logger.warn('tools-manifest: 拉取失败（超时/网络/重定向）', { err: error })
  }
  cache = { at: Date.now(), manifest }
  return manifest
}

/** 仅供测试：清空进程内缓存 */
export function __resetManifestCacheForTest(): void {
  cache = null
}
