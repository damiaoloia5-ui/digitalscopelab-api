import { describe, expect, it } from 'vitest'

import { EnvValidationError, parseAndValidateEnv } from '../src/config/env'

const base = { DATABASE_URL: 'file:./data/test.db' }
const realPepper = 'unit-test-pepper-0123456789abcdef'

describe('parseAndValidateEnv', () => {
  it('treats blank optional database URLs as unconfigured for independent health probes', () => {
    const env = parseAndValidateEnv({
      ...base,
      BLOG_DATABASE_URL: ' ',
      MAIN_DATABASE_URL: '',
      OPEN_DATABASE_URL: ' ',
    })
    expect(env.blogDatabaseUrl).toBeNull()
    expect(env.mainDatabaseUrl).toBeNull()
    expect(env.openDatabaseUrl).toBeNull()
  })
  it('开发环境提供合理缺省值', () => {
    const env = parseAndValidateEnv({ ...base, NODE_ENV: 'development' })

    expect(env.port).toBe(3000)
    expect(env.logLevel).toBe('debug')
    expect(env.enableStackLogs).toBe(true)
    expect(env.isProductionLike).toBe(false)
    expect(env.corsOrigins).toEqual([])
    expect(env.rateLimitWindowMs).toBe(60_000)
    expect(env.rateLimitMax).toBe(300)
  })

  it('test 环境默认安静日志且不记录堆栈', () => {
    const env = parseAndValidateEnv({ ...base, NODE_ENV: 'test' })

    expect(env.logLevel).toBe('warn')
    expect(env.enableStackLogs).toBe(false)
  })

  it('F-12：Intelligence 代理配置需成对且 BASE_URL 须为 http(s)://（仅设一半拒绝启动）', () => {
    expect(() =>
      parseAndValidateEnv({
        ...base,
        NODE_ENV: 'development',
        INTELLIGENCE_BASE_URL: 'http://127.0.0.1:3200',
      }),
    ).toThrow(EnvValidationError)
    expect(() =>
      parseAndValidateEnv({ ...base, NODE_ENV: 'development', INTELLIGENCE_SERVICE_TOKEN: 'tok' }),
    ).toThrow(EnvValidationError)
    expect(() =>
      parseAndValidateEnv({
        ...base,
        NODE_ENV: 'development',
        INTELLIGENCE_BASE_URL: 'ftp://127.0.0.1:3200',
        INTELLIGENCE_SERVICE_TOKEN: 'tok',
      }),
    ).toThrow(EnvValidationError)
    // 成对 + 合法 URL → 通过（完全未配置同样通过：模块停用语义不变）
    expect(() =>
      parseAndValidateEnv({
        ...base,
        NODE_ENV: 'development',
        INTELLIGENCE_BASE_URL: 'http://127.0.0.1:3200',
        INTELLIGENCE_SERVICE_TOKEN: 'tok',
      }),
    ).not.toThrow()
  })

  it('F-12：MAIN_REBUILD 配置需成对（仅设一半拒绝启动，全未配置通过）', () => {
    expect(() =>
      parseAndValidateEnv({ ...base, NODE_ENV: 'development', MAIN_REBUILD_SECRET: 's' }),
    ).toThrow(EnvValidationError)
    expect(() =>
      parseAndValidateEnv({ ...base, NODE_ENV: 'development', MAIN_REBUILD_COMMAND: 'echo hi' }),
    ).toThrow(EnvValidationError)
    expect(() =>
      parseAndValidateEnv({
        ...base,
        NODE_ENV: 'development',
        MAIN_REBUILD_SECRET: 's',
        MAIN_REBUILD_COMMAND: 'echo hi',
      }),
    ).not.toThrow()
  })

  it('staging / production 缺少 CORS_ORIGINS 时拒绝启动', () => {
    expect(() => parseAndValidateEnv({ ...base, NODE_ENV: 'production' })).toThrow(
      EnvValidationError,
    )
    expect(() => parseAndValidateEnv({ ...base, NODE_ENV: 'staging' })).toThrow(EnvValidationError)
  })

  it('production 配置 CORS_ORIGINS 后通过，且按生产语义取默认值', () => {
    const env = parseAndValidateEnv({
      ...base,
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://main.example.com, https://diagram.example.com',
      AUTH_PEPPER: realPepper,
      CMS_READ_TOKEN: 'a-real-cms-read-token-0123456789',
      DSL_KEYS_DIR: '/etc/digitalscopelab/keys',
    })

    expect(env.isProductionLike).toBe(true)
    expect(env.corsOrigins).toEqual(['https://main.example.com', 'https://diagram.example.com'])
    expect(env.logLevel).toBe('info')
    expect(env.enableStackLogs).toBe(false)
  })

  it('STACK_IN_LOGS=true 可在受控环境临时开启堆栈日志', () => {
    const env = parseAndValidateEnv({
      ...base,
      NODE_ENV: 'staging',
      CORS_ORIGINS: 'https://staging.example.com',
      AUTH_PEPPER: realPepper,
      CMS_READ_TOKEN: 'a-real-cms-read-token-0123456789',
      DSL_KEYS_DIR: '/etc/digitalscopelab/keys',
      STACK_IN_LOGS: 'true',
    })

    expect(env.enableStackLogs).toBe(true)
  })

  it('Phase 6.7：staging / production 缺少 DSL_KEYS_DIR 时拒绝启动（fail-closed）', () => {
    const prodLike = {
      ...base,
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://a.com',
      AUTH_PEPPER: realPepper,
      CMS_READ_TOKEN: 'a-real-cms-read-token-0123456789',
    }
    expect(() => parseAndValidateEnv(prodLike)).toThrow(/DSL_KEYS_DIR/)
    expect(() => parseAndValidateEnv({ ...prodLike, DSL_KEYS_DIR: '   ' })).toThrow(/DSL_KEYS_DIR/)
    expect(() => parseAndValidateEnv({ ...prodLike, NODE_ENV: 'staging' })).toThrow(/DSL_KEYS_DIR/)
  })

  it('production 使用默认胡椒值时拒绝启动', () => {
    expect(() =>
      parseAndValidateEnv({ ...base, NODE_ENV: 'production', CORS_ORIGINS: 'https://a.com' }),
    ).toThrow(EnvValidationError)
  })

  it('缺少 DATABASE_URL 时拒绝启动', () => {
    expect(() => parseAndValidateEnv({ NODE_ENV: 'development' })).toThrow(EnvValidationError)
  })

  it('非法 NODE_ENV 与 PORT 被拒绝', () => {
    expect(() => parseAndValidateEnv({ ...base, NODE_ENV: 'demo' })).toThrow(EnvValidationError)
    expect(() => parseAndValidateEnv({ ...base, PORT: 'not-a-number' })).toThrow(EnvValidationError)
    expect(() => parseAndValidateEnv({ ...base, PORT: '70000' })).toThrow(EnvValidationError)
  })

  it('布尔变量接受 true / false / 1 / 0 字符串', () => {
    expect(parseAndValidateEnv({ ...base, TRUST_PROXY: 'true' }).trustProxy).toBe(true)
    expect(parseAndValidateEnv({ ...base, TRUST_PROXY: '1' }).trustProxy).toBe(true)
    expect(parseAndValidateEnv({ ...base, TRUST_PROXY: 'false' }).trustProxy).toBe(false)
    expect(parseAndValidateEnv({ ...base }).trustProxy).toBe(false)
  })

  it('uses loopback HOST by default and supports an explicit override', () => {
    expect(parseAndValidateEnv({ ...base }).host).toBe('127.0.0.1')
    expect(parseAndValidateEnv({ ...base, HOST: '0.0.0.0' }).host).toBe('0.0.0.0')
    expect(() => parseAndValidateEnv({ ...base, HOST: '   ' })).toThrow(EnvValidationError)
  })
})
