/** Deterministic log-fixture manifest, deliberately independent of the current product count. */
export const fixtureManifest = {
  version: 'test-fixture',
  buildTime: '2026-09-28T00:00:00Z',
  count: 11,
  tools: [
    'json',
    'jwt',
    'base64',
    'uuid',
    'regex',
    'markdown',
    'timestamp',
    'cron',
    'yaml',
    'url',
    'hash',
  ].map((slug) => ({ slug, nameZh: `测试 ${slug}`, nameEn: slug, category: 'test' })),
}
