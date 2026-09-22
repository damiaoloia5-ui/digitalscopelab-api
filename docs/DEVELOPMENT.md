# 开发指南

> **ADR-026 拆分后（2026-09-07）**：本文范围 = digitalscopelab-api（统一 API）。
> 本地全栈联调需配合 digitalscopelab-admin（5175）/ digitalscopelab-diagram
> （5173/5174）各仓各自 `pnpm dev`；文中涉及前端应用的段落为拆分前 platform 时期表述。

## 环境要求

| 工具    | 版本                                  |
| ------- | ------------------------------------- |
| Node.js | ≥ 20                                  |
| pnpm    | ≥ 9（仓库锁定 `packageManager` 字段） |
| git     | 任意现代版本                          |

## 初始化

```bash
pnpm install                # 安装依赖（postinstall 自动同步版本号并执行 prisma generate）
cp .env.example apps/api-server/.env
pnpm db:push                # 创建本地 SQLite 数据库（P0 为空 Schema）
```

## 日常开发

```bash
pnpm dev          # 并行启动全部服务（3 个前端 + API）
pnpm dev:main     # 仅主站         http://localhost:5173
pnpm dev:diagram  # 仅 Diagram     http://localhost:5174
pnpm dev:admin    # 仅管理后台     http://localhost:5175
pnpm dev:api      # 仅 API 服务    http://localhost:3000（tsx watch 热重载）
```

| 命令                                | 说明                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------- |
| `pnpm lint`                         | ESLint 全仓检查                                                            |
| `pnpm format` / `pnpm format:check` | Prettier 格式化 / 校验                                                     |
| `pnpm typecheck`                    | 根 + 全部包的 TypeScript 严格检查                                          |
| `pnpm test` / `pnpm test:watch`     | Vitest 单次 / 监听模式                                                     |
| `pnpm build`                        | 全部应用生产构建                                                           |
| `pnpm verify`                       | 一键门禁：format:check + lint + typecheck + test + build（阶段提交前必跑） |
| `pnpm build:staging`                | 以 staging 模式构建前端                                                    |
| `pnpm db:generate`                  | 重新生成 Prisma Client                                                     |
| `pnpm db:push`                      | 本地开发同步数据库结构（不产生迁移）                                       |
| `pnpm db:migrate:dev`               | 开发阶段创建迁移文件                                                       |
| `pnpm db:migrate`                   | 部署阶段应用迁移（staging / production）                                   |
| `pnpm db:studio`                    | 打开 Prisma Studio                                                         |
| `pnpm version:sync`                 | 根 package.json 版本号 → packages/config                                   |

## 环境变量

模板见根目录 `.env.example`，复制为 `apps/api-server/.env` 使用。staging / production 缺少 `CORS_ORIGINS` 等关键变量时服务会**拒绝启动**。详细清单与安全要求见 `docs/SECURITY.md`。

前端变量放在各 app 目录的 `.env.development` / `.env（文件名固定为 .env，不同服务器持有不同值）` / `.env.production`（参考各 app 的 `.env.example`）。

## 代码规范

- TypeScript strict（含 `noUncheckedIndexedAccess`），禁止随意 `any`，必要时用 `unknown` + 收窄
- 提交前自查：`pnpm lint && pnpm typecheck && pnpm test`
- 组件命名：共享组件 `Ds` 前缀（packages/ui），应用内组件语义命名
- 新增共享包需先确认**至少两个应用**真实复用，否则留在 app 内
- 版本号只在根 `package.json` 修改，随后执行 `pnpm version:sync`

## 新增一个 API 接口

1. 在 `apps/api-server/src/routes/` 新建或扩展 `xxx.routes.ts`，使用 `sendSuccess` / `sendFailure`
2. 带输入的接口用 `validate({ query: z.object({...}) })` 中间件声明结构
3. 在 `routes/index.ts` 挂载到 `/api/v1`
4. 同步更新 `docs/API.md` 与接口索引（`GET /api/v1`）

## 新增一个前端页面

1. `apps/<app>/src/pages/` 新建懒加载页面组件
2. `router/index.ts` 注册路由与 `meta.title`
3. 布局复用 `layouts/` 中的应用外壳

## 常见问题

**修改了 prisma/schema.prisma**：`pnpm db:generate`（重新生成 client），本地再 `pnpm db:push` 或 `pnpm db:migrate:dev`。

**修改了根版本号**：`pnpm version:sync`，或重新 `pnpm install`。
