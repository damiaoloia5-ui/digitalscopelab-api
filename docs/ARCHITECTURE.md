# 架构说明

> 本文描述当前仓库的**真实**结构。随架构演进同步更新，禁止写入尚未实现的设计。
> 2026-09-06 生态架构审计后全量同步（含 ADR-019~022 决策固化）。

## 总览

DigitalScopeLab 采用 pnpm workspace 管理的 Monorepo：三个 Vue 3 前端应用 + 一个 Express API 服务 + 七个共享包。所有内部包以 TypeScript 源码形式被消费（不产出独立构建产物），由 Vite / tsx / tsup / Vitest 在各自环节完成编译。

```
digitalscopelab-platform/
├── apps/
│   ├── main-web/        Diagram 产品门户（Vue 3 · Vite · 5173）
│   │                    ※ 定位见 ADR-020：不再承担生态总站（apex 归 digitalscopelab-main），
│   │                      未来演进为 Diagram 产品 Landing Page；diagram-web 是编辑器本体
│   ├── diagram-web/     DigitalScope Diagram 编辑器（Vue 3 · Pinia · elkjs · Vite · 5174）
│   ├── admin-web/       管理后台（Vue 3 · Pinia · Vite · 5175）——运营总览/用户/项目
│   │                    统计/审计日志/站点配置六页面；将演进为 DigitalScope Admin（ADR-022）
│   └── api-server/      统一 API 服务（Express 5 · Prisma 6 · SQLite · 3000）
├── packages/
│   ├── types/           统一 API 契约类型（响应信封、错误码、Auth/Admin DTO）
│   ├── utils/           纯工具函数（脱敏、时长格式化、截断、环境列表解析）
│   ├── config/          共享 tsconfig 基线 + 平台版本号（自动生成）+ 运行时公共配置解析
│   ├── api-client/      统一 API 客户端（fetch 封装、信封解包、credentials include）
│   ├── analytics/       埋点客户端（批量缓冲 + sendBeacon + 事件白名单）
│   ├── ui/              跨应用设计令牌与基础组件（DsButton/DsTag/DsCard/DsLogo…）
│   └── diagram-core/    Diagram 领域核心（sql/ uml/ 解析器 + document/ schema·迁移·命令栈）
├── docs/                工程文档 + decisions/（ADR 索引与缺口说明见其 README）
├── deploy/              部署参考（nginx / pm2 / staging·production 清单）
├── releases/            发布工件（source / release tar.gz）
├── backups/             SQLite 备份
└── scripts/             工程脚本（版本同步、发布打包、备份、健康检查、冒烟）
```

## 依赖关系

- 前端三应用 → `packages/ui`（设计系统）、`packages/config`（版本号 + 运行时配置解析）；diagram-web / admin-web → `packages/api-client`（统一 API 客户端）；main-web / diagram-web → `packages/analytics`（埋点）
- api-server → `packages/types`（响应契约）、`packages/utils`（日志/管理端脱敏、CORS 解析）、`packages/config`（版本号）、`packages/diagram-core`（云端 document 边界校验）
- `packages/diagram-core` 运行时仅依赖 zod：`src/sql/`（MySQL DDL 词法 + 递归下降解析 → ER 模型）、`src/uml/`（class/sequence/flowchart 源文本解析器）、`src/document/`（DiagramDocument schema v1/v2、迁移、命令栈、graph/chen/sequence 语义）

所有内部依赖使用 `workspace:*` 协议。共享原则：**只有真正跨应用复用的内容才进 packages**，业务页面组件留在各自 app。

## 关键设计决策

### 内部包以源码消费，无独立构建

内部包的 `exports` 直接指向 `src/index.ts`。Vite（前端）、tsx（服务端开发）、tsup（服务端构建）、Vitest（测试）都能直接编译 TS 源码，因此不需要维护包级构建管线与产物顺序。代价是这些包不能脱离仓库发布——它们本来就是私有的。

### Prisma 放在 apps/api-server 内

数据库只有 api-server 一个消费方，Prisma schema、client 与 CLI 集中在 `apps/api-server/prisma/`，避免跨包引擎解析问题。若未来出现第二个服务消费数据库，再将其提升为 `packages/database`。

### 数据库抽象与引擎方向

SQLite 仅作为当前存储引擎，业务代码通过 Prisma Client 访问数据，不出现 SQLite 专属语法（如 `PRAGMA`、`strftime`），保证后续迁移只需更换 datasource 与连接串。Schema 结构变更一律走 `prisma migrate`。

**长期引擎方向为 MySQL**（ADR-021，2026-09-06 确认）：现阶段 SQLite 保持不动，迁移作为未来独立阶段执行。既有迁移友好约束继续有效：不用 Prisma enum、JSON 存 TEXT 由 zod 边界校验、不使用级联删除。

### 版本号单一来源

根 `package.json` 的 `version` 是唯一版本来源。`scripts/sync-version.mjs` 将其生成到 `packages/config/src/version.ts`（postinstall 自动执行），api-server 的健康检查与三个前端的页脚均从该包读取。修改版本号：编辑根 package.json → `pnpm version:sync`。

### API 服务结构

```
apps/api-server/src/
├── index.ts             入口：环境校验 → SQLite PRAGMA 加固 → 监听 → 优雅退出注册
├── app.ts               Express 装配（中间件顺序即安全边界）
├── config/env.ts        zod 环境变量校验（staging/prod 缺关键变量直接拒绝启动）
├── lib/                 logger / prisma / errors / response / password / crypto / shutdown
├── middleware/          requestId / request-logger / cors / rate-limit / validate /
│                        auth（requireAuth/optionalAuth/requireAdmin）/ runtime-guard /
│                        not-found / error-handler
├── modules/
│   ├── auth/            认证领域：policy / login-guard / session.service /
│   │                    providers/registry（Provider 注册表，ADR-019）/ routes
│   ├── projects/        云端项目与图表 CRUD（document 经 diagram-core 校验，软删）
│   ├── admin/           管理端：overview / users / projects / logs / system / analytics /
│   │                    config（requireAdmin 全覆盖 + no-store）
│   └── analytics/       事件上报（optionalAuth、批量上限、事件与 props 白名单）
└── routes/              /api/v1 路由聚合（health、system + 各模块 routes，自带端点索引）
```

中间件顺序（`app.ts`）：requestId → helmet → cors（白名单，staging/prod 未配置拒绝启动）→ 全局限流 → body 解析（3mb 上限，与 Nginx 3m、业务 2MiB 构成三层链）→ 访问日志 → runtimeGuard（维护模式 503 + Origin 纵深校验）→ 路由 → 404 → 错误处理。

### 前端结构（每个应用一致）

`main.ts` → `router/`（懒加载 + 路由守卫 + 路由进度条）→ `layouts/`（应用外壳）→ `pages/`。

全局状态：main-web 无跨页面共享状态，未引入 Pinia；diagram-web（编辑器状态、命令栈）与 admin-web（admin-user 会话 store）使用 Pinia。

### 无 SSR

生产环境（1GB RAM VPS）上前端是 Vite 构建的纯静态文件，由 Nginx 直接提供；只有 api-server 运行 Node 进程（PM2 fork 单进程，350M 内存上限）。这是资源约束下的刻意选择。

### 部署模型：One Artifact + 运行时配置（ADR-018）

同一 Release 工件先上 Staging 验收再 Promote 生产。前端静态产物内 `public/config.js`（`window.__DIGITALSCOPE_CONFIG__`，仅 PUBLIC 值）提供 `apiBaseUrl/siteUrl/environment`，运行时优先于构建期 env；Staging 用替换后的 `config.staging.js` 覆盖。`verify-release-config.mjs` / `verify-production-build.mjs` 做工件级校验；`package-release.mjs` 产出含安全审计（DB/env/私钥/node_modules 零容忍）的发布包。

### 统一管理后台方向（ADR-022）

admin-web 将原地演进为 DigitalScope Admin：通用能力（登录/用户/审计/配置/监控/统计框架）为公共层，Diagram 专属统计收进模块，后续产品（Blog、Main）以模块 + API 命名空间 + Prisma 模型分区的方式接入。Blog 走 CMS/API + ContentRepository 适配（不重写公开端）；Main 保持 SSG、发布走受保护 Webhook 触发重建。分阶段实施，见工作区 `ARCHITECTURE_AUDIT.md`。

## 测试体系

根目录 Vitest 覆盖（api-server 22 个测试文件 + packages 20 个 + diagram-web 6 个）：

- `packages/*/src/*.test.ts`：utils / api-client / analytics / diagram-core（sql 解析、document schema·迁移·命令、uml 解析器）
- `apps/api-server/test/*.test.ts`（22 个文件）：API 集成（supertest 直连 Express app）、auth 策略与加固、bind 流程、admin、analytics、body-limit、云端兼容读、环境校验、优雅退出等
- `apps/diagram-web/src/**/*.test.ts`：边路由、布局、导出（graph-export / png-scale）

数据库测试使用独立的 SQLite 文件（`prisma/data/test.db`，gitignore），由 `test/global-setup.ts` 通过 `prisma db push` 准备。
