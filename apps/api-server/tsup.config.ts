import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts', 'src/scripts/maintenance-cli.ts'],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  // Prisma 客户端携带原生查询引擎，不参与打包，运行时从 node_modules 解析
  // （@prisma-blog/client 是 Blog 写侧镜像 schema 的生成客户端，策略相同）
  external: ['@prisma/client', '@prisma-blog/client', '@prisma-main/client'],
  // workspace 内部包只发布 TS 源码，必须打进产物（否则 node 无法直接运行）
  noExternal: [/^@digitalscopelab\//],
  sourcemap: true,
  clean: true,
  splitting: false,
  minify: false,
})
