import express from 'express'
import request from 'supertest'
import { z } from 'zod'
import { describe, expect, it } from 'vitest'

import { errorHandler } from '../src/middleware/error-handler'
import { validate } from '../src/middleware/validate'

function createValidateApp() {
  const app = express()
  app.get(
    '/search',
    validate({
      query: z.object({
        keyword: z.string().min(2).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
    }),
    (req, res) => {
      res.json({ success: true, data: req.validated?.query ?? null, message: null })
    },
  )
  app.use(errorHandler())
  return app
}

describe('validate 中间件', () => {
  it('合法参数通过并挂载到 req.validated（含类型转换）', async () => {
    const response = await request(createValidateApp()).get('/search?keyword=er&limit=5')

    expect(response.status).toBe(200)
    expect(response.body.data).toEqual({ keyword: 'er', limit: 5 })
  })

  it('缺省字段应用 Schema 默认值', async () => {
    const response = await request(createValidateApp()).get('/search')

    expect(response.status).toBe(200)
    expect(response.body.data).toEqual({ limit: 20 })
  })

  it('非法参数返回 400 与字段级错误', async () => {
    const response = await request(createValidateApp()).get('/search?keyword=x&limit=0')

    expect(response.status).toBe(400)
    expect(response.body.success).toBe(false)
    expect(response.body.error.code).toBe('VALIDATION_ERROR')

    const fields = response.body.error.details.fields as { path: string; message: string }[]
    expect(fields.map((field) => field.path)).toEqual(expect.arrayContaining(['keyword', 'limit']))
  })
})
