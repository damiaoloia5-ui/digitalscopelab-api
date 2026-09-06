import { randomBytes } from 'node:crypto'

import { z } from 'zod'

import { getEnv } from '../../../config/env'
import { AuthenticationError } from '../../../lib/errors'

/**
 * Provider 选择与生产守卫（R2 实现；决策补录为 ADR-019）。
 *
 * - 环境变量：SMS_PROVIDER / WECHAT_PROVIDER / EMAIL_PROVIDER ∈ {mock, tencent, wechat, disabled}
 * - development/test：默认 mock；staging：默认 mock（显式，供早期联调）；production：默认 disabled
 * - production 显式配置 mock → 启动失败（拒绝伪装能工作的登录方式）
 * - production 选择真实 provider 但缺少对应凭据 → 启动失败
 * - disabled → 对应登录方式接口返回明确「未开放」错误，前端可据此隐藏入口
 */

export const PROVIDER_SELECTION = ['mock', 'tencent', 'wechat', 'disabled'] as const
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
  return { provider: selection === 'mock' ? mockEmail : null, status: statusOf('email', selection) }
}

export function resolveWechatFlow(): { flow: WechatLoginFlowV2 | null; status: ProviderStatus } {
  const selection = currentSelection('WECHAT')
  return {
    flow: selection === 'mock' ? mockWechatFlow : null,
    status: statusOf('wechat', selection),
  }
}

function currentSelection(prefix: 'SMS' | 'WECHAT' | 'EMAIL'): ProviderSelection {
  const fallback = getEnv().nodeEnv === 'production' ? 'disabled' : 'mock'
  const parsed = providerSelectionSchema.safeParse(process.env[`${prefix}_PROVIDER`] ?? fallback)
  return parsed.success ? parsed.data : fallback
}

function capabilityStateOf(selection: ProviderSelection): ProviderCapabilityState {
  if (selection === 'disabled') return 'disabled'
  if (selection === 'mock') return 'mock'
  // 真实 Provider（tencent/wechat）实现尚未接入：即使被选择也必须对外 unavailable，
  // 禁止“配置显示可用、实际调用空实现”的伪装（C2 审计修复）；真实接入后此处返回 configured
  return 'unavailable'
}

function statusOf(channel: ProviderChannel, selection: ProviderSelection): ProviderStatus {
  const state = capabilityStateOf(selection)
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
