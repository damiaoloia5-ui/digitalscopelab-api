import { randomToken } from '../../lib/crypto'

/**
 * 微信扫码 Provider（ADR：Provider 解耦）。
 *
 * Mock 实现：票据（ticket）只存在于本进程内存。真实 Provider 接入后：
 * createLoginTicket 返回微信开放平台的二维码链接，poll 阶段用 code 换
 * access_token/openid。禁止在任何展示层伪装"已接入微信开放平台"。
 */

export interface WechatProvider {
  /** 生成一次性票据与二维码内容（真实实现为微信扫码链接） */
  createTicket(): { ticket: string; qrPayload: string }
  /** 票据被确认（真实实现为微信回调携带 code 换取 openid） */
  resolveOpenid(ticket: string): string | null
}

export type WechatTicketMode = 'login' | 'bind'

export interface WechatTicket {
  ticket: string
  mode: WechatTicketMode
  /** bind 模式下票据归属的已登录用户 */
  userId?: string
  qrPayload: string
  openid?: string
  confirmedAt?: number
  expiresAt: number
}

const TICKET_TTL_MS = 5 * 60_000

class MockWechatProvider implements WechatProvider {
  private readonly tickets = new Map<string, WechatTicket>()

  isMock = true

  create(mode: WechatTicketMode, userId?: string): WechatTicket {
    const { ticket, qrPayload } = this.createTicket()
    const record: WechatTicket = {
      ticket,
      mode,
      userId,
      qrPayload,
      expiresAt: Date.now() + TICKET_TTL_MS,
    }
    this.tickets.set(ticket, record)
    this.cleanup()
    return record
  }

  find(ticket: string): WechatTicket | null {
    const record = this.tickets.get(ticket)
    if (record === undefined || record.expiresAt <= Date.now()) return null
    return record
  }

  /** 模拟用户在手机端确认扫码：生成全新 openid（无法冒充既有身份） */
  confirm(ticket: string): boolean {
    const record = this.find(ticket)
    if (record === null || record.confirmedAt !== undefined) return false
    record.openid = `mock-openid-${randomToken(8)}`
    record.confirmedAt = Date.now()
    return true
  }

  createTicket(): { ticket: string; qrPayload: string } {
    const ticket = randomToken(16)
    return { ticket, qrPayload: `https://open.weixin.qq.com/mock/qr?ticket=${ticket}` }
  }

  resolveOpenid(ticket: string): string | null {
    return this.find(ticket)?.openid ?? null
  }

  private cleanup(): void {
    const now = Date.now()
    for (const [ticket, record] of this.tickets) {
      if (record.expiresAt <= now) this.tickets.delete(ticket)
    }
  }
}

export const mockWechatProvider = new MockWechatProvider()

/** 生产替换点：接入微信开放平台后按环境装配真实实现 */
export const wechatProvider: WechatProvider = mockWechatProvider

/** Mock 渠道标记：用于前端展示 Mock 徽标与挂载模拟确认入口 */
export const isWechatProviderMock = (wechatProvider as { isMock?: boolean }).isMock === true

/** 服务层依赖的票据流抽象（真实实现内部处理回调与 code 换取 openid） */
export interface WechatTicketFlow {
  createTicket(mode: WechatTicketMode, userId?: string): WechatTicket
  confirmTicket(ticket: string): boolean
  lookupTicket(ticket: string): WechatTicket | null
}

export const wechatTicketFlow: WechatTicketFlow = {
  createTicket: (mode, userId) => mockWechatProvider.create(mode, userId),
  confirmTicket: (ticket) => mockWechatProvider.confirm(ticket),
  lookupTicket: (ticket) => mockWechatProvider.find(ticket),
}

export function maskOpenid(openid: string): string {
  if (openid.length > 8) return `${openid.slice(0, 4)}****${openid.slice(-2)}`
  return '****'
}
