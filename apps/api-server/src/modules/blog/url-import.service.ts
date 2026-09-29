import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { Agent, type Dispatcher } from 'undici'

import { getEnv } from '../../config/env'
import { ServiceUnavailableError, ValidationError } from '../../lib/errors'

/**
 * Blog Authoring v1：URL 导入服务（服务端抓取 + 保守 HTML 清洗）。
 *
 * SSRF 硬防护（分层校验，任一层失败即 400）：
 * - 仅 http/https；
 * - 主机名黑名单：localhost；字面 IP / 数字 IP 形式（含 0x 十六进制、十进制整数）
 *   直接进入私网段判断；
 * - 私网段：0/8、10/8、127/8、169.254/16、172.16/12、192.168/16 与
 *   ::1、::、fc00::/7、fe80::/10、::ffff:0:0/96（映射 IPv4）；
 * - DNS 解析后对每个解析 IP 再校验一次（防域名绕过）；
 * - **SEC-HARDEN-01：解析钉扎**——校验通过后，fetch 经自定义 undici Agent 的
 *   connect.lookup 强制使用同一批已验证 IP（消除校验→连接之间的 DNS rebinding
 *   TOCTOU 窗口；Host/TLS/SNI 语义不变）；
 * - 重定向手动跟随（≤2 跳），每一跳重新执行全部校验；
 * - 超时 10s、响应 ≤2MB、Content-Type 必须 text/html。
 *
 * 清洗策略（自实现正则，零新增依赖）：
 * - 优先取 <article> / <main>，回退 <body>；
 * - 整体剔除 script/style/iframe/nav/footer/form 等容器（含内容）与注释；
 * - 保守标签白名单：h1-6/p/strong/em/u/a/ul/ol/li/blockquote/pre/code/
 *   table/thead/tbody/tr/td/th/img/hr/br，白名单外的标签剔除但保留内文；
 * - 白名单标签只保留安全属性（a: href/title；img: src/alt/title），
 *   on* 事件、javascript: 协议一律丢弃。
 */

const IMPORT_TIMEOUT_MS = 10_000
const IMPORT_MAX_REDIRECTS = 2
const IMPORT_MAX_BYTES = 2 * 1024 * 1024

export interface UrlImportResult {
  title: string
  html: string
  warnings: string[]
}

/* ---------------- SSRF 防护 ---------------- */

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    value = value * 256 + octet
  }
  return value
}

function inCidr4(value: number, network: number, prefixBits: number): boolean {
  const mask = prefixBits === 0 ? 0 : (0xffffffff << (32 - prefixBits)) >>> 0
  return (value & mask) >>> 0 === (network & mask) >>> 0
}

/** 私网/保留地址段（IPv4） */
const BLOCKED_IPV4_CIDRS: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
]

function isLoopbackIp(ip: string): boolean {
  const family = isIP(ip)
  if (family === 4) {
    const value = ipv4ToNumber(ip)
    return value !== null && inCidr4(value, 0x7f000000, 8)
  }
  if (family === 6) return ip.toLowerCase() === '::1'
  return false
}

function isBlockedIp(ip: string): boolean {
  const family = isIP(ip)
  if (family === 4) {
    const value = ipv4ToNumber(ip)
    if (value === null) return true
    return BLOCKED_IPV4_CIDRS.some(([network, bits]) =>
      inCidr4(value, ipv4ToNumber(network) ?? 0, bits),
    )
  }
  if (family === 6) {
    const lower = ip.toLowerCase()
    if (lower === '::1' || lower === '::') return true
    // fc00::/7（ULA）与 fe80::/10（链路本地）
    if (/^f[cd][0-9a-f]*:/.test(lower)) return true
    if (/^fe[89ab][0-9a-f]*:/.test(lower)) return true
    // ::ffff:0:0/96 的 IPv4 映射地址按 IPv4 规则判断
    const mapped = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
    if (mapped !== null) return isBlockedIp(mapped[1] ?? '')
    return false
  }
  // 无法识别的地址一律按私网处理（fail closed）
  return true
}

/** 单个地址是否放行（allowLoopback 仅放行回环段，其他私网段仍拒绝） */
function addressAllowed(ip: string): boolean {
  if (getEnv().urlImportAllowLoopback && isLoopbackIp(ip)) return true
  return !isBlockedIp(ip)
}

/** 校验 URL 可达性策略：协议 + 主机名（字面/数字 IP 直接判定，域名 DNS 解析后再判定） */
async function assertUrlAllowed(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ValidationError('仅支持 http/https URL')
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (hostname === 'localhost') {
    if (!(getEnv().urlImportAllowLoopback && getEnv().nodeEnv !== 'production')) {
      throw new ValidationError('禁止访问 localhost')
    }
    return
  }

  // 字面 IP（v4/v6）与数字 IP 形式（十进制整数 / 0x 十六进制）
  if (isIP(hostname) > 0) {
    if (!addressAllowed(hostname)) throw new ValidationError(`禁止访问私网地址（${hostname}）`)
    return
  }
  const numeric = hostname.match(/^(?:0x[0-9a-f]+|\d+)$/)
  if (numeric !== null) {
    const value = Number(hostname)
    if (Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff) {
      const dotted = [24, 16, 8, 0].map((shift) => (value >>> shift) & 0xff).join('.')
      if (!addressAllowed(dotted)) {
        throw new ValidationError(`禁止访问私网地址（${hostname} → ${dotted}）`)
      }
      return
    }
    throw new ValidationError('非法主机名')
  }

  // 域名：DNS 解析后对每个地址再校验（防域名指向内网绕过）；
  // 记录已验证 IP 供 fetch 钉扎（SEC-HARDEN-01：校验与连接同一批地址）
  let resolved: Array<{ address: string; family: number }>
  try {
    resolved = await lookup(hostname, { all: true })
  } catch {
    throw new ServiceUnavailableError(`无法解析主机名：${hostname}`)
  }
  if (resolved.length === 0) throw new ServiceUnavailableError(`无法解析主机名：${hostname}`)
  for (const entry of resolved) {
    if (!addressAllowed(entry.address)) {
      throw new ValidationError(`目标域名解析到私网地址（${entry.address}），已拒绝`)
    }
  }
  pinnedAddresses = resolved
}

/** SEC-HARDEN-01：最近一次 assertUrlAllowed 验证过的 IP 集（fetch 连接钉扎用） */
let pinnedAddresses: Array<{ address: string; family: number }> = []

/**
 * SEC-HARDEN-01：自定义 Agent——connect.lookup 固定返回刚校验过的 IP，
 * 使实际连接目标与校验目标一致（消除 DNS rebinding TOCTOU 窗口）。
 * undici 连接器保留 TLS/SNI/Host 语义不变。
 */
function pinnedAgent(): Dispatcher {
  const addresses = [...pinnedAddresses]
  return new Agent({
    connect: {
      // undici LookupFunction 签名：忽略请求主机名，只返回已验证地址（钉扎语义）
      lookup: ((_hostname: string, _options: never, callback: (...args: never[]) => unknown) => {
        ;(
          callback as unknown as (
            err: null,
            list: Array<{ address: string; family: number }>,
          ) => void
        )(null, addresses)
      }) as never,
    },
  })
}

/* ---------------- 抓取（手动重定向 + 大小上限） ---------------- */

async function readBodyCapped(response: Response): Promise<string> {
  const contentLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > IMPORT_MAX_BYTES) {
    throw new ValidationError('目标页面超过 2MB 上限')
  }
  if (response.body === null) return ''

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > IMPORT_MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new ValidationError('目标页面超过 2MB 上限')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8')
}

async function fetchHtmlDocument(initialUrl: string): Promise<string> {
  let current = new URL(initialUrl)
  for (let redirects = 0; redirects <= IMPORT_MAX_REDIRECTS; redirects += 1) {
    await assertUrlAllowed(current)
    // SEC-HARDEN-01：经钉扎 Agent 抓取——连接 IP = 校验 IP（rebinding 无窗口）
    const dispatcher = pinnedAgent()
    const response = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(IMPORT_TIMEOUT_MS),
      headers: {
        'User-Agent': 'DigitalScopeLab-BlogImport/1.0',
        Accept: 'text/html,application/xhtml+xml',
      },
      // Node fetch（undici）接受 dispatcher 选项——绕过全局 Agent，用钉扎连接器
      dispatcher,
    } as unknown as RequestInit).catch(() => {
      throw new ServiceUnavailableError('目标站点无法访问（超时或网络错误）')
    })

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      if (location === null) throw new ServiceUnavailableError('重定向缺少 Location 头')
      try {
        current = new URL(location, current)
      } catch {
        throw new ValidationError('重定向 Location 不是合法 URL')
      }
      continue
    }

    if (!response.ok) {
      throw new ServiceUnavailableError(`目标页面返回 HTTP ${response.status}`)
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      throw new ValidationError('仅支持导入 text/html 页面')
    }
    return readBodyCapped(response)
  }
  throw new ValidationError(`重定向次数超过上限（${IMPORT_MAX_REDIRECTS}）`)
}

/* ---------------- HTML 清洗 ---------------- */

const REMOVE_WITH_CONTENT = [
  'script',
  'style',
  'iframe',
  'nav',
  'footer',
  'form',
  'noscript',
  'svg',
  'template',
  'object',
  'embed',
  'canvas',
  'video',
  'audio',
  'select',
]

const KEEP_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'strong',
  'em',
  'u',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'img',
  'hr',
  'br',
])

/** 每个白名单标签允许保留的属性（其余属性——含全部 on* 事件——一律丢弃） */
const KEEP_ATTRS: Record<string, Set<string>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title']),
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

function rebuildTag(slash: string, tag: string, attrSource: string): string {
  const allowed = KEEP_ATTRS[tag]
  if (allowed === undefined || tag === 'hr' || tag === 'br') {
    return `<${slash}${tag}>`
  }
  const parts: string[] = []
  for (const match of attrSource.matchAll(
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  )) {
    const name = (match[1] ?? '').toLowerCase()
    const raw = match[2] ?? match[3] ?? match[4] ?? ''
    if (!allowed.has(name)) continue
    if (name === 'href' && raw.trim().toLowerCase().startsWith('javascript:')) continue
    parts.push(` ${name}="${escapeAttr(raw)}"`)
  }
  return `<${slash}${tag}${parts.join('')}>`
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function extractTitle(html: string): string {
  const og =
    html.match(/<meta[^>]+(?:property|name)=["']og:title["'][^>]*content=["']([^"']*)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']og:title["']/i)
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return decodeBasicEntities((og?.[1] ?? titleTag?.[1] ?? '').trim())
}

function extractSection(html: string): { body: string; fellBackToBody: boolean } {
  for (const tag of ['article', 'main']) {
    const match = html.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'i'))
    if (match !== null) return { body: match[1] ?? '', fellBackToBody: false }
  }
  const bodyMatch = html.match(/<body(?:\s[^>]*)?>([\s\S]*?)<\/body\s*>/i)
  if (bodyMatch !== null) return { body: bodyMatch[1] ?? '', fellBackToBody: true }
  return { body: html, fellBackToBody: true }
}

export function sanitizeHtml(rawHtml: string): { html: string; warnings: string[] } {
  const warnings: string[] = []
  const section = extractSection(rawHtml)
  if (section.fellBackToBody) warnings.push('未找到 <article>/<main>，已回退 <body> 截取')

  let source = section.body
  // 整体移除危险/无语义容器（含内容）与注释
  let removedContainers = 0
  source = source.replace(
    new RegExp(`<(${REMOVE_WITH_CONTENT.join('|')})(\\s[^>]*)?>[\\s\\S]*?<\\/\\1\\s*>`, 'gi'),
    () => {
      removedContainers += 1
      return ''
    },
  )
  source = source.replace(/<!--[\s\S]*?-->/g, '')
  if (removedContainers > 0) {
    warnings.push(`已移除 ${removedContainers} 个 script/style/nav 等不受支持的容器`)
  }

  let removedTags = 0
  source = source.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g,
    (_match, slash: string, rawTag: string, attrs: string) => {
      const tag = rawTag.toLowerCase()
      if (!KEEP_TAGS.has(tag)) {
        removedTags += 1
        return '' // 白名单外标签剔除，保留内文
      }
      return rebuildTag(slash, tag, attrs)
    },
  )

  if (removedTags > 0) {
    warnings.push(`已移除 ${removedTags} 个白名单外标签（保留其内部文本）`)
  }

  const cleaned = source
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim()
  return { html: cleaned, warnings }
}

export async function importFromUrl(url: string): Promise<UrlImportResult> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ValidationError('url 不是合法的 URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('仅支持 http/https URL')
  }

  const html = await fetchHtmlDocument(parsed.toString())
  const title = extractTitle(html)
  const { html: cleaned, warnings } = sanitizeHtml(html)

  if (title.length === 0) warnings.push('未能从页面提取标题')
  return { title, html: cleaned, warnings }
}
