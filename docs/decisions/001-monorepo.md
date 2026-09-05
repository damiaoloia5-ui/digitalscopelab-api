# ADR-001: Monorepo 结构与内部包源码消费

日期：2026-09-05 · 状态：已接受

## 背景

平台包含多个前端应用、一个统一 API 与多个共享层。需要一种既隔离应用、又能共享领域代码的仓库组织方式，同时生产服务器只有 1GB RAM。

## 决策

- pnpm workspace Monorepo：`apps/*`（main-web / diagram-web / admin-web / api-server）+ `packages/*`（types / utils / config / ui / diagram-core / 后续 api-client）。
- 内部包 `exports` 直接指向 `src/index.ts`（TypeScript 源码），**不维护包级构建产物**。Vite（前端）、tsx（服务端开发）、tsup（服务端构建，`noExternal: /^@digitalscopelab\//`）、Vitest 均直接编译源码。
- 共享原则：至少两个应用真实复用才进 packages；业务页面组件留在 app。
- Prisma 归 api-server 所有（唯一数据库消费方）；多服务消费出现时再提升 `packages/database`。

## 后果

- 正面：零构建编排、无产物漂移、重构即时生效。
- 负面：内部包不能脱离仓库发布（本就私有）；消费方必须能编译 TS（当前全部满足）。
