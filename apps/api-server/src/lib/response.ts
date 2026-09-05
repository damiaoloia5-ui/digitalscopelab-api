import type { ApiErrorCode } from '@digitalscopelab/types'
import type { Response } from 'express'

/**
 * 统一响应构造器。所有接口禁止手工拼响应结构，一律使用这两个函数，
 * 保证 /api/v1 全部遵循 packages/types 中定义的契约。
 */

export interface SendSuccessOptions {
  status?: number
  message?: string
}

export function sendSuccess<TData>(
  res: Response,
  data: TData,
  options: SendSuccessOptions = {},
): void {
  res.status(options.status ?? 200).json({
    success: true as const,
    data,
    message: options.message ?? null,
  })
}

export interface SendFailureOptions {
  status?: number
  details?: unknown
}

export function sendFailure(
  res: Response,
  code: ApiErrorCode,
  message: string,
  options: SendFailureOptions = {},
): void {
  res.status(options.status ?? 400).json({
    success: false as const,
    data: null,
    error: {
      code,
      message,
      ...(options.details !== undefined ? { details: options.details } : {}),
    },
  })
}
