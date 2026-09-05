import type { RequestHandler } from 'express'
import { z, type ZodType } from 'zod'

import { ValidationError } from '../lib/errors'
import type { ValidatedRequestData } from '../types/express'

export interface RequestSchemas {
  body?: ZodType
  query?: ZodType
  params?: ZodType
}

/**
 * 输入校验中间件（zod）。
 *
 * 通过 schemas 声明 body / query / params 的结构，校验结果统一挂到
 * req.validated；失败时抛出携带字段级错误的 ValidationError（400）。
 *
 * P0 的接口均为无输入的 GET，此中间件为后续业务接口准备并通过测试覆盖。
 */
export function validate(schemas: RequestSchemas): RequestHandler {
  return (req, _res, next) => {
    const validated: ValidatedRequestData = {}
    try {
      if (schemas.body !== undefined) validated.body = schemas.body.parse(req.body)
      if (schemas.query !== undefined) validated.query = schemas.query.parse(req.query)
      if (schemas.params !== undefined) validated.params = schemas.params.parse(req.params)
      req.validated = validated
      next()
    } catch (error) {
      if (error instanceof z.ZodError) {
        next(
          new ValidationError('请求参数校验失败', {
            details: {
              fields: error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          }),
        )
        return
      }
      next(error)
    }
  }
}
