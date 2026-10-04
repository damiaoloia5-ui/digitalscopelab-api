import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts', 'src/scripts/maintenance-cli.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  // Prisma 客户端携带原生查询引擎，不参与打包，运行时从 node_modules 解析
  // （@prisma-blog/main/open 均为生成客户端，策略相同——open 漏配曾致引擎被
  // 内联进 dist、按错误路径解析，运行时必炸，2026-10-04 部署前发现修复）
  external: [
    '@prisma/client',
    '@prisma-blog/client',
    '@prisma-main/client',
    '@prisma-open/client',
  ],
  // workspace 内部包只发布 TS 源码，必须打进产物（否则 node 无法直接运行）
  noExternal: [/^@digitalscopelab\//],
  sourcemap: true,
  clean: true,
  splitting: false,
  minify: false,
})
