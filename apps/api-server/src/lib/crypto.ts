import { createHash, randomBytes, randomInt } from 'node:crypto'

/** sha256 十六进制摘要 */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** 生成随机会话令牌（hex） */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex')
}

/** 生成 6 位数字验证码（均匀分布，前导补零） */
export function randomSixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}
