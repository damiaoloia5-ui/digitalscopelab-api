import { describe, expect, it } from 'vitest'

import { parseCookies } from '../src/lib/cookies'

describe('parseCookies', () => {
  it('解析常规 Cookie 头', () => {
    expect(parseCookies('a=1; b=hello')).toEqual({ a: '1', b: 'hello' })
  })

  it('处理空值与缺失', () => {
    expect(parseCookies(undefined)).toEqual({})
    expect(parseCookies('')).toEqual({})
    expect(parseCookies('invalid')).toEqual({})
    expect(parseCookies('=x; =y')).toEqual({})
  })

  it('解码 URL 编码值', () => {
    expect(parseCookies('token=abc%3D%3Ddef')).toEqual({ token: 'abc==def' })
  })

  it('非法编码回退原值', () => {
    expect(parseCookies('token=%E4%FF')).toEqual({ token: '%E4%FF' })
  })
})
