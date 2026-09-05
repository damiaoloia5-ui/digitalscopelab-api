/**
 * 隐私脱敏展示：手机号与邮箱。
 * 日志、接口响应、管理后台展示一律使用脱敏值，禁止出现完整手机号。
 */

/** 138****5678 */
export function maskPhone(phone: string): string {
  if (phone.length < 7) return '*'.repeat(phone.length)
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`
}

/** a***@example.com（保留域名，本地部分只留首字符） */
export function maskEmail(email: string): string {
  const atIndex = email.lastIndexOf('@')
  if (atIndex <= 0) return '*'.repeat(email.length)
  const local = email.slice(0, atIndex)
  const domain = email.slice(atIndex)
  const visible = local.slice(0, 1)
  return `${visible}***${domain}`
}
