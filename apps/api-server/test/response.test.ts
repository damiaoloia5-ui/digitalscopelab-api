import type { Response } from 'express'
import { describe, expect, it } from 'vitest'

import { sendFailure, sendSuccess } from '../src/lib/response'

interface CapturedResponse {
  statusCode: number
  body: unknown
}

function createMockResponse(): { res: Response; captured: CapturedResponse } {
  const captured: CapturedResponse = { statusCode: 0, body: undefined }
  const res = {
    status(code: number) {
      captured.statusCode = code
      return res
    },
    json(payload: unknown) {
      captured.body = payload
      return res
    },
  }
  return { res: res as unknown as Response, captured }
}

describe('sendSuccess', () => {
  it('默认返回 200 与统一成功结构', () => {
    const { res, captured } = createMockResponse()

    sendSuccess(res, { items: [1, 2] })

    expect(captured.statusCode).toBe(200)
    expect(captured.body).toEqual({ success: true, data: { items: [1, 2] }, message: null })
  })

  it('支持自定义状态码与 message', () => {
    const { res, captured } = createMockResponse()

    sendSuccess(res, { id: 1 }, { status: 201, message: 'created' })

    expect(captured.statusCode).toBe(201)
    expect(captured.body).toEqual({ success: true, data: { id: 1 }, message: 'created' })
  })
})

describe('sendFailure', () => {
  it('构造统一失败结构', () => {
    const { res, captured } = createMockResponse()

    sendFailure(res, 'VALIDATION_ERROR', '参数错误', { status: 400, details: { fields: ['name'] } })

    expect(captured.statusCode).toBe(400)
    expect(captured.body).toEqual({
      success: false,
      data: null,
      error: { code: 'VALIDATION_ERROR', message: '参数错误', details: { fields: ['name'] } },
    })
  })

  it('未提供 details 时错误对象不包含 details 字段', () => {
    const { res, captured } = createMockResponse()

    sendFailure(res, 'NOT_FOUND', '资源不存在', { status: 404 })

    expect(captured.body).toEqual({
      success: false,
      data: null,
      error: { code: 'NOT_FOUND', message: '资源不存在' },
    })
  })
})
