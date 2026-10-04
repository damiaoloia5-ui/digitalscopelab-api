import { API_ERROR_CODES, type ApiErrorCode } from '@digitalscopelab/types'

/**
 * 统一错误体系。
 *
 * AppError 携带 API 错误码与 HTTP 状态码；expose 为 true 的错误
 * 会把 message / details 返回给客户端，否则统一隐藏为通用提示，
 * 原始信息只进入服务端日志。
 *
 * P0 即建立全部基础错误类型，后续业务直接复用。
 */

export interface AppErrorOptions {
  details?: unknown
}

export class AppError extends Error {
  readonly code: ApiErrorCode
  readonly statusCode: number
  readonly expose: boolean
  readonly details?: unknown

  constructor(
    code: ApiErrorCode,
    message: string,
    statusCode: number,
    expose: boolean,
    options: AppErrorOptions = {},
  ) {
    super(message)
    this.name = new.target.name
    this.code = code
    this.statusCode = statusCode
    this.expose = expose
    this.details = options.details
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = '请求体超过大小上限（BODY_LIMIT）', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.VALIDATION_ERROR, message, 413, true, options)
  }
}

export class ValidationError extends AppError {
  constructor(message = '请求参数校验失败', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.VALIDATION_ERROR, message, 400, true, options)
  }
}

export class AuthenticationError extends AppError {
  constructor(message = '未登录或凭证已失效', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.AUTHENTICATION_ERROR, message, 401, true, options)
  }
}

export class AuthorizationError extends AppError {
  constructor(message = '没有执行该操作的权限', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.AUTHORIZATION_ERROR, message, 403, true, options)
  }
}

export class NotFoundError extends AppError {
  constructor(message = '请求的资源不存在', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.NOT_FOUND, message, 404, true, options)
  }
}

export class ConflictError extends AppError {
  constructor(message = '资源状态冲突', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.CONFLICT, message, 409, true, options)
  }
}

export class RateLimitError extends AppError {
  constructor(message = '请求过于频繁，请稍后重试', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.RATE_LIMITED, message, 429, true, options)
  }
}

/** AUTH-V2 A2：连续失败达到阈值，登录须附带图形验证码 */
export class CaptchaRequiredError extends AppError {
  constructor(message = '失败次数过多，请完成图形验证后重试', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.CAPTCHA_REQUIRED, message, 400, true, options)
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = '服务暂不可用，请稍后重试', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.SERVICE_UNAVAILABLE, message, 503, true, options)
  }
}

export class InternalServerError extends AppError {
  constructor(message = '服务器内部错误', options: AppErrorOptions = {}) {
    super(API_ERROR_CODES.INTERNAL_ERROR, message, 500, false, options)
  }
}
