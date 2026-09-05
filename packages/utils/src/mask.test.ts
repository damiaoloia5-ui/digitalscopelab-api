import { describe, expect, it } from 'vitest'

import { maskEmail, maskPhone } from './mask'

describe('maskPhone', () => {
  it('中国大陆手机号保留前 3 后 4', () => {
    expect(maskPhone('13812345678')).toBe('138****5678')
    expect(maskPhone('19900001111')).toBe('199****1111')
  })

  it('过短的值全部打码', () => {
    expect(maskPhone('12345')).toBe('*****')
    expect(maskPhone('')).toBe('')
  })
})

describe('maskEmail', () => {
  it('本地部分只保留首字符', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@example.com')
    expect(maskEmail('bob.ma@digitalscopelab.com')).toBe('b***@digitalscopelab.com')
  })

  it('非法格式全部打码', () => {
    expect(maskEmail('no-at-sign')).toBe('**********')
    expect(maskEmail('@domain.com')).toBe('***********')
  })
})
