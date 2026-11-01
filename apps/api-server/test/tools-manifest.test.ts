import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  __resetManifestCacheForTest,
  fetchToolsManifest,
} from '../src/modules/tools-analytics/manifest.service'
import { validateManifest } from '../src/modules/tools-analytics/manifest.service'

/**
 * W1.1/C14：部署清单拉取契约——双冻结端点（生产 https 常量 / 本地评审
 * localhost:5176 常量）、redirect:'error'、15s 超时、10 分钟缓存、
 * 结构校验（count=tools.length、逐工具四字段）、任何失败返回 null。
 */

const VALID_MANIFEST = {
  version: '0.13.0',
  buildTime: '2026-10-06',
  count: 2,
  tools: [
    { slug: 'json', nameZh: 'JSON', nameEn: 'JSON', category: 'format' },
    { slug: 'jwt', nameZh: 'JWT', nameEn: 'JWT', category: 'encode' },
  ],
}

function mockFetchOnce(payload: unknown, ok = true, status = 200) {
  return vi.fn(async () => ({
    ok,
    status,
    json: async () => payload,
  })) as unknown as typeof fetch
}

describe('fetchToolsManifest（W1.1/C14）', () => {
  it('rejects duplicate/reserved slugs and invalid timestamps', () => {
    expect(
      validateManifest({
        ...VALID_MANIFEST,
        tools: [VALID_MANIFEST.tools[0], VALID_MANIFEST.tools[0]],
      }),
    ).toBeNull()
    expect(validateManifest({ ...VALID_MANIFEST, buildTime: 'invalid' })).toBeNull()
    expect(
      validateManifest({
        ...VALID_MANIFEST,
        count: 1,
        tools: [{ ...VALID_MANIFEST.tools[0], slug: 'home' }],
      }),
    ).toBeNull()
  })
  afterEach(() => {
    __resetManifestCacheForTest()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('合法清单通过结构校验并缓存（第二次调用不发请求）', async () => {
    const fetchMock = mockFetchOnce(VALID_MANIFEST)
    vi.stubGlobal('fetch', fetchMock)
    __resetManifestCacheForTest()
    const first = await fetchToolsManifest(true)
    expect(first?.count).toBe(2)
    const second = await fetchToolsManifest() // 命中缓存
    expect(second?.count).toBe(2)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('结构不合规（count≠tools.length / 缺字段）返回 null 不抛错', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ ...VALID_MANIFEST, count: 5 }))
    __resetManifestCacheForTest()
    expect(await fetchToolsManifest(true)).toBeNull()

    vi.stubGlobal('fetch', mockFetchOnce({ ...VALID_MANIFEST, tools: [{ slug: 'x' }] }))
    __resetManifestCacheForTest()
    expect(await fetchToolsManifest(true)).toBeNull()
  })

  it('非 200 / 网络错误 / 重定向均安全降级为 null', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({}, false, 503))
    __resetManifestCacheForTest()
    expect(await fetchToolsManifest(true)).toBeNull()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      }) as unknown as typeof fetch,
    )
    __resetManifestCacheForTest()
    expect(await fetchToolsManifest(true)).toBeNull()
  })

  it('请求带 redirect:error 与超时信号（约束采样）', async () => {
    const fetchMock = vi.fn(
      async (_url: string, init?: { redirect?: string; signal?: AbortSignal }) => {
        expect(init?.redirect).toBe('error')
        expect(init?.signal).toBeInstanceOf(AbortSignal)
        return { ok: true, status: 200, json: async () => VALID_MANIFEST }
      },
    ) as unknown as typeof fetch
    vi.stubGlobal('fetch', fetchMock)
    __resetManifestCacheForTest()
    expect((await fetchToolsManifest(true))?.count).toBe(2)
  })
})
