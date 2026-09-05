# 架构说明

> 本文描述当前仓库的**真实**结构。随架构演进同步更新，禁止写入尚未实现的设计。

## 总览

DigitalScopeLab 采用 pnpm workspace 管理的 Monorepo：三个 Vue 3 前端应用 + 一个 Express API 服务 + 五个共享包。所有内部包以 TypeScript 源码形式被消费（不产出独立构建产物），由 Vite / tsx / tsup / Vitest 在各自环节完成编译。

```
digitalscopelab-platform/
├── apps/
│   ├── main-web/        主站（Vue 3 · Vite · 5173）
│   ├── diagram-web/     DigitalScope Diagram 入口占位（Vue 3 · Vite · 5174）
│   ├── admin-web/       管理后台占位控制台（Vue 3 · Vite · 5175）
│   └── api-server/      统一 API 服务（Express 5 · Prisma · 3000）
├── packages/
│   ├── types/           统一 API 契约类型（响应结构、错误码、健康检查）
│   ├── utils/           纯工具函数（脱敏、时长格式化、截断、环境列表解析）
│   ├── config/          共享 tsconfig 基线 + 平台版本号（自动生成）
│   ├── ui/              跨应用设计令牌与基础组件（DsButton/DsTag/DsCard/DsLogo…）
│   └── diagram-core/    Diagram 领域核心层（P0 仅包边界）
├── docs/                工程文档
├── deploy/              部署参考（nginx / pm2 / 环境清单）
└── scripts/             工程脚本（版本号同步）
```

## 依赖关系

- 前端三应用 → `packages/ui`（设计系统）、`packages/config`（版本号）；diagram-web / admin-web → `packages/api-client`（统一 API 客户端）
- api-server → `packages/types`（响应契约）、`packages/utils`（日志脱敏、手机号脱敏等）、`packages/config`（版本号）
- `packages/diagram-core` 除开发依赖（vitest）外零运行时依赖；P3 起承载 MySQL DDL 解析器（`src/sql/`：tokenizer / parser / ast / er-model）

所有内部依赖使用 `workspace:*` 协议。共享原则：**只有真正跨应用复用的内容才进 packages**，业务页面组件留在各自 app。

## 关键设计决策

### 内部包以源码消费，无独立构建

内部包的 `exports` 直接指向 `src/index.ts`。Vite（前端）、tsx（服务端开发）、tsup（服务端构建）、Vitest（测试）都能直接编译 TS 源码，因此不需要维护包级构建管线与产物顺序。代价是这些包不能脱离仓库发布——它们本来就是私有的。

### Prisma 放在 apps/api-server 内

P0 中数据库只有 api-server 一个消费方，Prisma schema、client 与 CLI 集中在 `apps/api-server/prisma/`，避免跨包引擎解析问题。若未来出现第二个服务消费数据库，再将其提升为 `packages/database`。

### 数据库抽象

SQLite 仅作为当前存储引擎，业务代码通过 Prisma Client 访问数据，不出现 SQLite 专属语法（如 `PRAGMA`、`strftime`），保证后续迁移 PostgreSQL / MySQL 只需更换 datasource 与连接串。Schema 结构变更一律走 `prisma migrate`。

### 版本号单一来源

根 `package.json` 的 `version` 是唯一版本来源。`scripts/sync-version.mjs` 将其生成到 `packages/config/src/version.ts`（postinstall 自动执行），api-server 的健康检查与三个前端的页脚均从该包读取。修改版本号：编辑根 package.json → `pnpm version:sync`。

### API 服务结构

```
apps/api-server/src/
├── index.ts             入口：环境校验 → 监听 → 优雅退出注册
├── app.ts               Express 装配（中间件顺序即安全边界）
├── config/env.ts        zod 环境变量校验（staging/prod 缺关键变量直接拒绝启动）
├── lib/
│   ├── logger.ts        结构化日志（JSON/人类可读双模式 + 脱敏）
│   ├── prisma.ts        Prisma Client 单例（开发热重载防重复实例）
│   ├── errors.ts        AppError 体系（8 类基础错误）
│   ├── response.ts      统一响应构造器 sendSuccess / sendFailure
│   └── shutdown.ts      优雅退出（SIGINT/SIGTERM → 关 HTTP → 关 DB）
├── middleware/          requestId / 访问日志 / CORS / 限流 / 校验 / 404 / 错误处理 / 认证
├── modules/auth/        认证领域：policy / providers(Mock) / service / session / routes / login-guard
└── routes/              /api/v1 路由聚合（health、system、auth）
```

中间件顺序（`app.ts`）：requestId → helmet → cors → rate-limit → body 解析（1mb 上限）→ 访问日志 → 路由 → 404 → 错误处理。

### 前端结构（每个应用一致）

`main.ts` → `router/`（懒加载 + 标题管理 + 路由进度条）→ `layouts/`（应用外壳）→ `pages/`。全局状态：P0 没有跨页面共享状态，**有意未引入** Pinia；待真实需求出现时再引入。

### 无 SSR

生产环境（1GB RAM VPS）上前端是 Vite 构建的纯静态文件，由 Nginx 直接提供；只有 api-server 运行 Node 进程。这是资源约束下的刻意选择。

## 测试体系

根目录 Vitest 覆盖：

- `packages/utils/src/*.test.ts`：工具函数单元测试
- `apps/api-server/test/*.test.ts`：API 集成（supertest 直连 Express app）、环境校验、响应构造器、错误映射、校验中间件、优雅退出

数据库测试使用独立的 SQLite 文件（`prisma/data/test.db`，gitignore），由 `test/global-setup.ts` 通过 `prisma db push` 准备。
