import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'apps/api-server/test/**/*.test.ts'],
    setupFiles: ['apps/api-server/test/setup.ts'],
    globalSetup: ['apps/api-server/test/global-setup.ts'],
  },
})
