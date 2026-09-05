import { API_ERROR_CODES } from '@digitalscopelab/types'
import request from 'supertest'
import express from 'express'
import { describe, expect, it } from 'vitest'

import {
  AppError,
  AuthenticationError,
  AuthorizationError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  RateLimitError,
  ServiceUnavailableError,
  ValidationError,
} from '../src/lib/errors'
import { errorHandler } from '../src/middleware/error-handler'

const errorCases = [
  { ErrorClass: ValidationError, code: API_ERROR_CODES.VALIDATION_ERROR, status: 400 },
  { ErrorClass: AuthenticationError, code: API_ERROR_CODES.AUTHENTICATION_ERROR, status: 401 },
  { ErrorClass: AuthorizationError, code: API_ERROR_CODES.AUTHORIZATION_ERROR, status: 403 },
  { ErrorClass: NotFoundError, code: API_ERROR_CODES.NOT_FOUND, status: 404 },
  { ErrorClass: ConflictError, code: API_ERROR_CODES.CONFLICT, status: 409 },
  { ErrorClass: RateLimitError, code: API_ERROR_CODES.RATE_LIMITED, status: 429 },
  { ErrorClass: ServiceUnavailableError, code: API_ERROR_CODES.SERVICE_UNAVAILABLE, status: 503 },
  { ErrorClass: InternalServerError, code: API_ERROR_CODES.INTERNAL_ERROR, status: 500 },
] as const

describe('错误类型映射', () => {
  for (const { ErrorClass, code, status } of errorCases) {
    it(`${ErrorClass.name} → ${status} / ${code}`, () => {
      const error = new ErrorClass()

      expect(error).toBeInstanceOf(AppError)
      expect(error.code).toBe(code)
      expect(error.statusCode).toBe(status)
    })
  }
})

function createErrorApp(error: unknown) {
  const app = express()
  app.get('/boom', (_req, _res, next) => {
    next(error)
  })
  app.use(errorHandler())
  return app
}

describe('errorHandler', () => {
  it('AppError 按自身状态码与消息返回', async () => {
    const response = await request(createErrorApp(new NotFoundError('找不到指定的项目'))).get(
      '/boom',
    )

    expect(response.status).toBe(404)
    expect(response.body.error).toEqual({ code: 'NOT_FOUND', message: '找不到指定的项目' })
  })

  it('非暴露错误隐藏原始信息，不给客户端返回 details', async () => {
    const response = await request(
      createErrorApp(new Error('secret database credentials leaked')),
    ).get('/boom')

    expect(response.status).toBe(500)
    expect(response.body.error.code).toBe('INTERNAL_ERROR')
    expect(response.text).not.toContain('secret')
    expect(response.body.error.details).toBeUndefined()
  })

  it('暴露型错误携带 details（如字段级校验信息）', async () => {
    const response = await request(
      createErrorApp(new ValidationError('参数错误', { details: { fields: [{ path: 'id' }] } })),
    ).get('/boom')

    expect(response.status).toBe(400)
    expect(response.body.error.details).toEqual({ fields: [{ path: 'id' }] })
  })
})
