import { maskPhone } from '@digitalscopelab/utils'

import { logger } from '../../lib/logger'

/**
 * 外部认证渠道 Provider（ADR 原则：接口解耦，Mock 与生产实现清晰区分）。
 *
 * 当前全部使用 Mock 实现：Mock 遵守与真实渠道一致的调用契约，
 * 但不会真实发送——仅记录到内存 outbox 供开发联调与测试断言。
 * 获得正式 Credentials 后，在此新增 Tencent/Aliyun 实现并按环境装配，
 * 禁止在任何地方伪装“已接入真实渠道”。
 */

export interface SmsProvider {
  sendLoginCode(phone: string, code: string): Promise<void>
}

export interface EmailProvider {
  sendVerificationCode(email: string, code: string): Promise<void>
}

export interface OutboxMessage {
  target: string
  code: string
  sentAt: number
}

const OUTBOX_LIMIT = 50

class MockSmsProvider implements SmsProvider {
  readonly outbox: OutboxMessage[] = []

  async sendLoginCode(phone: string, code: string): Promise<void> {
    this.outbox.push({ target: phone, code, sentAt: Date.now() })
    if (this.outbox.length > OUTBOX_LIMIT) this.outbox.shift()
    // 日志只出现脱敏手机号，不出现验证码
    logger.info('mock_sms_sent', { to: maskPhone(phone) })
  }
}

class MockEmailProvider implements EmailProvider {
  readonly outbox: OutboxMessage[] = []

  async sendVerificationCode(email: string, code: string): Promise<void> {
    this.outbox.push({ target: email, code, sentAt: Date.now() })
    if (this.outbox.length > OUTBOX_LIMIT) this.outbox.shift()
    logger.info('mock_email_sent', { to: email })
  }
}

export const mockSmsProvider = new MockSmsProvider()
export const mockEmailProvider = new MockEmailProvider()

/** 生产替换点：接入真实渠道后按环境返回对应实现 */
export const smsProvider: SmsProvider = mockSmsProvider
export const emailProvider: EmailProvider = mockEmailProvider

/** 仅供测试与开发联调：清空 Mock 发件箱 */
export function clearMockOutboxes(): void {
  mockSmsProvider.outbox.length = 0
  mockEmailProvider.outbox.length = 0
}
