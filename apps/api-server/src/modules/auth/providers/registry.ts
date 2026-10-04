import { randomBytes } from 'node:crypto'

import { z } from 'zod'

import { getEnv } from '../../../config/env'
import { AuthenticationError } from '../../../lib/errors'

/**
 * Provider 选择与生产守卫（R2 实现；决策补录为 ADR-019；AUTH-V2 B1 增 resend）。
 *
 * - 环境变量：SMS_PROVIDER / WECHAT_PROVIDER / EMAIL_PROVIDER ∈
 *   {mock, tencent, wechat, resend, disabled}
 * - development/test：默认 mock；staging：默认 mock（显式，供早期联调）；production：默认 disabled
 * - production 显式配置 mock → 启动失败（拒绝伪装能工作的登录方式）
 * - production 选择真实 provider 但缺少对应凭据 → 启动失败
 * - disabled → 对应登录方式接口返回明确「未开放」错误，前端可据此隐藏入口
 * - resend（EMAIL 专用，AUTH-V2 B1）：Resend REST 真实实现，凭据齐备即 configured
 */

export const PROVIDER_SELECTION = ['mock', 'tencent', 'wechat', 'resend', 'disabled'] as const
export type ProviderSelection = (typeof PROVIDER_SELECTION)[number]

export const providerSelectionSchema = z.enum(PROVIDER_SELECTION)

export type ProviderChannel = 'sms' | 'wechat' | 'email'

export type ProviderCapabilityState = 'disabled' | 'mock' | 'configured' | 'unavailable'

export interface ProviderStatus {
  channel: ProviderChannel
  selection: ProviderSelection
  /** 对外可用性：接口层据此放行/拒绝 */
  enabled: boolean
  mock: boolean
  /**
   * 能力状态（C2，禁止伪装可用）：
   * - disabled：显式关闭
   * - mock：Mock Provider（仅非生产；生产启动即被拒绝）
   * - configured：真实 Provider 已接入实现且凭据完整（当前无此状态，预留给真实接入）
   * - unavailable：选择了 tencent/wechat 但真实实现尚未接入——对外不可用
   */
  state: ProviderCapabilityState
}

export interface SmsProviderV2 {
  sendLoginCode(phone: string, code: string): Promise<void>
}

export interface EmailProviderV2 {
  sendVerificationCode(email: string, code: string): Promise<void>
}

export interface WechatTicketV2 {
  ticket: string
  mode: 'login' | 'bind'
  userId?: string
  qrPayload: string
  openid?: string
  confirmedAt?: number
  consumedAt?: number
  expiresAt: number
}

export interface ConsumedWechatTicket {
  openid: string
  mode: 'login' | 'bind'
  userId?: string
}

export interface WechatLoginFlowV2 {
  createTicket(mode: 'login' | 'bind', userId?: string): WechatTicketV2
  confirmTicket(ticket: string): boolean
  /** 消费票据（一次性）：返回 openid 并标记已用；未确认/已消费/过期返回 null */
  consumeTicket(ticket: string): ConsumedWechatTicket | null
  lookupTicket(ticket: string): WechatTicketV2 | null
}

/** 各真实 provider 选中时必需凭据（启动校验） */
const REQUIRED_CREDENTIALS: Record<string, string[]> = {
  tencent: [
    'SMS_TENCENT_SECRET_ID',
    'SMS_TENCENT_SECRET_KEY',
    'SMS_TENCENT_APP_ID',
    'SMS_TENCENT_SIGN_NAME',
  ],
  wechat: ['WECHAT_APP_ID', 'WECHAT_APP_SECRET'],
  resend: ['RESEND_API_KEY', 'RESEND_FROM'],
}

export function validateProviderConfiguration(raw: NodeJS.ProcessEnv): string[] {
  const issues: string[] = []
  const isProduction = raw.NODE_ENV === 'production'

  for (const channel of ['sms', 'wechat', 'email'] as const) {
    const key = `${channel.toUpperCase()}_PROVIDER`
    const fallback = isProduction ? 'disabled' : 'mock'
    const parsed = providerSelectionSchema.safeParse(raw[key] ?? fallback)
    if (!parsed.success) {
      issues.push(
        `${key}: 必须是 ${PROVIDER_SELECTION.join(' / ')} 之一（当前：${raw[key] ?? '未设置'}）`,
      )
      continue
    }
    const selection = parsed.data

    if (selection === 'mock' && isProduction) {
      issues.push(`${key}=mock: 生产环境禁止 Mock Provider（请配置真实渠道或显式 disabled）`)
    }
    if (selection !== 'mock' && selection !== 'disabled') {
      const required = REQUIRED_CREDENTIALS[selection] ?? []
      const missing = required.filter((name) => (raw[name] ?? '').length === 0)
      if (missing.length > 0) {
        issues.push(`${key}=${selection}: 缺少凭据 ${missing.join(', ')}`)
      }
    }
  }

  // GitHub OAuth（AUTH-V2 B2）：非开即关（凭据齐备=enabled）；半配置视为配置错误
  const githubId = raw.GITHUB_CLIENT_ID ?? ''
  const githubSecret = raw.GITHUB_CLIENT_SECRET ?? ''
  if (githubId.length > 0 !== githubSecret.length > 0) {
    issues.push('GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET: 必须同时配置（当前只配置了其一）')
  }

  return issues
}

/* ---------------- Mock 实现（票据一次性消费） ---------------- */

const OUTBOX_LIMIT = 50
const TICKET_TTL_MS = 5 * 60_000

export interface OutboxMessage {
  target: string
  code: string
  sentAt: number
}

class MockSmsProvider implements SmsProviderV2 {
  readonly outbox: OutboxMessage[] = []

  async sendLoginCode(phone: string, code: string): Promise<void> {
    this.outbox.push({ target: phone, code, sentAt: Date.now() })
    if (this.outbox.length > OUTBOX_LIMIT) this.outbox.shift()
  }
}

class MockEmailProvider implements EmailProviderV2 {
  readonly outbox: OutboxMessage[] = []

  async sendVerificationCode(email: string, code: string): Promise<void> {
    this.outbox.push({ target: email, code, sentAt: Date.now() })
    if (this.outbox.length > OUTBOX_LIMIT) this.outbox.shift()
  }
}

class MockWechatFlow implements WechatLoginFlowV2 {
  private readonly tickets = new Map<string, WechatTicketV2>()

  createTicket(mode: 'login' | 'bind', userId?: string): WechatTicketV2 {
    const ticket = randomTicket()
    const record: WechatTicketV2 = {
      ticket,
      mode,
      userId,
      qrPayload: `https://open.weixin.qq.com/mock/qr?ticket=${ticket}`,
      expiresAt: Date.now() + TICKET_TTL_MS,
    }
    this.tickets.set(ticket, record)
    this.cleanup()
    return record
  }

  confirmTicket(ticket: string): boolean {
    const record = this.lookupTicket(ticket)
    if (record === null || record.confirmedAt !== undefined || record.consumedAt !== undefined) {
      return false
    }
    record.openid = `mock-openid-${randomTicket(8)}`
    record.confirmedAt = Date.now()
    return true
  }

  consumeTicket(ticket: string): ConsumedWechatTicket | null {
    const record = this.lookupTicket(ticket)
    if (record === null || record.openid === undefined || record.consumedAt !== undefined) {
      return null
    }
    record.consumedAt = Date.now()
    return { openid: record.openid, mode: record.mode, userId: record.userId }
  }

  lookupTicket(ticket: string): WechatTicketV2 | null {
    const record = this.tickets.get(ticket)
    if (record === undefined || record.expiresAt <= Date.now()) return null
    return record
  }

  private cleanup(): void {
    const now = Date.now()
    for (const [ticket, record] of this.tickets) {
      if (record.expiresAt <= now) this.tickets.delete(ticket)
    }
  }
}

function randomTicket(bytes = 16): string {
  return randomBytes(bytes).toString('hex')
}

/* ---------------- Resend 邮件真实实现（AUTH-V2 B1） ---------------- */

const RESEND_SEND_ENDPOINT = 'https://api.resend.com/emails'
const RESEND_TIMEOUT_MS = 10_000

/** 发信主题（验证码场景固定文案；正文含 6 位码与 5 分钟有效期） */
function buildCodeEmail(code: string): { subject: string; text: string } {
  return {
    subject: 'DigitalScopeLab 登录验证码',
    text: `您的验证码是 ${code}，5 分钟内有效。若非本人操作请忽略本邮件。`,
  }
}

export class ResendEmailProvider implements EmailProviderV2 {
  private readonly apiKey: string
  private readonly from: string

  constructor(apiKey: string, from: string) {
    this.apiKey = apiKey
    this.from = from
  }

  async sendVerificationCode(email: string, code: string): Promise<void> {
    const { subject, text } = buildCodeEmail(code)
    let response: Response
    try {
      response = await fetch(RESEND_SEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from: this.from, to: [email], subject, text }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error(
        `Resend 邮件发送失败（网络/超时）：${error instanceof Error ? error.message : 'unknown'}`,
      )
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`Resend 邮件发送失败（HTTP ${response.status}）：${body.slice(0, 200)}`)
    }
  }
}

/* ---------------- 装配（按 env 选择；真实渠道适配位见 ADR-019） ---------------- */

export const mockSms = new MockSmsProvider()
export const mockEmail = new MockEmailProvider()
export const mockWechatFlow = new MockWechatFlow()

export function resolveSmsProvider(): { provider: SmsProviderV2 | null; status: ProviderStatus } {
  const selection = currentSelection('SMS')
  return { provider: selection === 'mock' ? mockSms : null, status: statusOf('sms', selection) }
}

export function resolveEmailProvider(): {
  provider: EmailProviderV2 | null
  status: ProviderStatus
} {
  const selection = currentSelection('EMAIL')
  let provider: EmailProviderV2 | null = null
  if (selection === 'mock') {
    provider = mockEmail
  } else if (selection === 'resend') {
    const apiKey = process.env.RESEND_API_KEY ?? ''
    const from = process.env.RESEND_FROM ?? ''
    if (apiKey.length > 0 && from.length > 0) {
      provider = new ResendEmailProvider(apiKey, from)
    }
  }
  return { provider, status: statusOf('email', selection) }
}

export function resolveWechatFlow(): { flow: WechatLoginFlowV2 | null; status: ProviderStatus } {
  const selection = currentSelection('WECHAT')
  return {
    flow: selection === 'mock' ? mockWechatFlow : null,
    status: statusOf('wechat', selection),
  }
}

/* ---------------- GitHub OAuth 配置（AUTH-V2 B2，非发送通道） ---------------- */

export interface GithubOAuthConfig {
  clientId: string
  clientSecret: string
}

/** 凭据齐备即启用（capabilities.github.enabled）；未配置 → null（入口隐藏） */
export function resolveGithubOAuth(): GithubOAuthConfig | null {
  const clientId = process.env.GITHUB_CLIENT_ID ?? ''
  const clientSecret = process.env.GITHUB_CLIENT_SECRET ?? ''
  if (clientId.length === 0 || clientSecret.length === 0) return null
  return { clientId, clientSecret }
}

function currentSelection(prefix: 'SMS' | 'WECHAT' | 'EMAIL'): ProviderSelection {
  const fallback = getEnv().nodeEnv === 'production' ? 'disabled' : 'mock'
  const parsed = providerSelectionSchema.safeParse(process.env[`${prefix}_PROVIDER`] ?? fallback)
  return parsed.success ? parsed.data : fallback
}

function capabilityStateOf(
  channel: ProviderChannel,
  selection: ProviderSelection,
): ProviderCapabilityState {
  if (selection === 'disabled') return 'disabled'
  if (selection === 'mock') return 'mock'
  // resend（EMAIL 专用）真实实现已接入：凭据齐备即 configured；
  // tencent/wechat 实现尚未接入：即使被选择也必须对外 unavailable，
  // 禁止“配置显示可用、实际调用空实现”的伪装（C2 审计修复）
  if (channel === 'email' && selection === 'resend') return 'configured'
  return 'unavailable'
}

function statusOf(channel: ProviderChannel, selection: ProviderSelection): ProviderStatus {
  const state = capabilityStateOf(channel, selection)
  return {
    channel,
    selection,
    enabled: state === 'mock' || state === 'configured',
    mock: selection === 'mock',
    state,
  }
}

export function providerUnavailableError(channel: ProviderChannel): AuthenticationError {
  const label = channel === 'sms' ? '短信登录' : channel === 'wechat' ? '微信登录' : '邮箱验证'
  return new AuthenticationError(`${label}暂未开放`)
}

export function clearMockOutboxes(): void {
  mockSms.outbox.length = 0
  mockEmail.outbox.length = 0
}
