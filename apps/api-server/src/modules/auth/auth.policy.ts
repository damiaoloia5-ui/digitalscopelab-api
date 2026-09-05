/**
 * 认证相关策略常量（单一事实来源）。
 * 数值调整时须同步更新 docs/SECURITY.md 与测试。
 */

export const VERIFICATION_CODE_LENGTH = 6
/** 验证码有效期（秒） */
export const VERIFICATION_CODE_TTL_SECONDS = 5 * 60
/** 同一目标的发送冷却（毫秒） */
export const SEND_COOLDOWN_MS = 60_000
/** 同一目标 24 小时内最大发送次数 */
export const TARGET_DAILY_LIMIT = 10
/** 同一 IP 1 小时内最大发送次数 */
export const IP_HOURLY_LIMIT = 20
/** 单条验证码最大尝试次数 */
export const CODE_MAX_ATTEMPTS = 5
/** 密码连续失败锁定阈值 */
export const LOGIN_LOCK_THRESHOLD = 5
/** 密码连续失败锁定时长（毫秒） */
export const LOGIN_LOCK_MS = 15 * 60_000

/** 中国大陆手机号 */
export const CN_PHONE_PATTERN = /^1[3-9]\d{9}$/

/** 登录密码：8-128 位，至少一个字母和一个数字 */
export const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/

export const SESSION_COOKIE_NAME = 'dsl_session'
