import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/api-server/test/**/*.test.ts',
      'apps/diagram-web/src/**/*.test.ts',
      'apps/admin-web/src/**/*.test.ts',
    ],
    setupFiles: ['apps/api-server/test/setup.ts'],
    globalSetup: ['apps/api-server/test/global-setup.ts'],
    // 集成测试共享同一个 SQLite 文件，必须串行执行避免写锁与数据污染
    fileParallelism: false,
  },
})
