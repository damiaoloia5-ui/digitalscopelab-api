import { describe, expect, it } from 'vitest'

import { parseEnvList } from './env-list'

describe('parseEnvList', () => {
  it('解析逗号分隔的列表并去除空白', () => {
    expect(parseEnvList('http://a.com, http://b.com ,http://c.com')).toEqual([
      'http://a.com',
      'http://b.com',
      'http://c.com',
    ])
  })

  it('忽略空项', () => {
    expect(parseEnvList('a,,b,')).toEqual(['a', 'b'])
  })

  it('空值返回空数组', () => {
    expect(parseEnvList(undefined)).toEqual([])
    expect(parseEnvList('')).toEqual([])
    expect(parseEnvList(' , ')).toEqual([])
  })
})
