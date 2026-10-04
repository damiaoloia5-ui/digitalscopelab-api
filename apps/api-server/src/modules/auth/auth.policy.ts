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
/** 连续失败几次后要求图形验证码（AUTH-V2 A2：3 错出码 / 10 错锁定） */
export const CAPTCHA_THRESHOLD = 3
/** 图形验证码有效期（秒） */
export const CAPTCHA_TTL_SECONDS = 3 * 60
/** 单个图形验证码挑战最大尝试次数 */
export const CAPTCHA_MAX_ATTEMPTS = 3
/** 同一 IP 1 小时内最大图形验证码挑战数 */
export const CAPTCHA_IP_HOURLY_LIMIT = 30
/** 密码连续失败锁定阈值（AUTH-V2：从 5 调至 10，3 错起由图形码拦截爆破） */
export const LOGIN_LOCK_THRESHOLD = 10
/** 密码连续失败锁定时长（毫秒） */
export const LOGIN_LOCK_MS = 15 * 60_000

/** 受信设备（AUTH-V2 A5/C1）：信任期 90 天、每用户最多 5 台 */
export const DEVICE_TRUST_TTL_DAYS = 90
export const DEVICE_MAX_PER_USER = 5
export const DEVICE_COOKIE_NAME = 'dsl_device'

/** 中国大陆手机号 */
export const CN_PHONE_PATTERN = /^1[3-9]\d{9}$/

/** 登录密码：8-128 位，至少一个字母和一个数字 */
export const PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/

export const SESSION_COOKIE_NAME = 'dsl_session'
