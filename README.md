# DigitalScopeLab API（统一 API 服务）

> 生态当前状态与本轮验收边界：[工作区当前状态](../../docs/ECOSYSTEM_CURRENT_STATE.md)（2026-10-08）；历史记录不代表今天的生产状态。

DigitalScopeLab 生态的统一后端（版本以 package.json 为准），部署于
`api.digitalscopelab.com`（PM2 `dsl-platform-api`，端口 3000；该域名保留为
未来生态 Public API / Gateway 入口）。本仓经 git filter-repo 自原
digitalscopelab-platform 抽取（ADR-026，相关路径历史保留），并承载生态
部署基础设施锚点（nginx / pm2 / backup / staging / production 样例）。

## 职责（单进程 Express 5，模块边界 = ADR-022）

| 模块                                                                        | 端点命名空间                    | 数据库                                            |
| --------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------- |
| 认证（手机验证码 / 密码 argon2id / 微信，服务端 Session + HttpOnly Cookie） | `/api/v1/auth/*`                | SQLite                                            |
| Diagram 云端（项目 / 图表 CRUD，文档经 diagram-core 校验）                  | `/api/v1/projects`、`/diagrams` | SQLite                                            |
| 平台公共（用户 / 审计 product 维度 / 配置 / 监控 / 分析）                   | `/api/v1/admin/*`               | SQLite                                            |
| Blog CMS 写侧（状态机 / 修订 / 媒体 / 导入 / preflight / webhook 重建）     | `/api/v1/admin/blog/*`          | MySQL `dsl_blog`（schema 归 blog 仓，本仓持镜像） |
| Main CMS + 发布链（校验 → 快照 → HMAC Webhook）                             | `/api/v1/admin/main/*`          | MySQL `dsl_main`（schema 归本仓）                 |
| 构建期快照读取（main 站 SSG）                                               | `/api/v1/cms/main/published`    | X-CMS-Token（非会话）                             |
| 埋点（白名单事件批次）                                                      | `/api/v1/analytics/events`      | SQLite                                            |
| 媒体公读                                                                    | `/api/v1/media/:key`            | 文件系统（内容寻址 key）                          |

Open 的 `/api/v1/admin/open/*`、`/api/v1/cms/open/published` 和 `/api/v1/open/dl/*`
由第四个 Prisma 客户端 prisma-open / MySQL dsl_open 提供；新增任务迁移和 worker
协议见 [本轮操作说明](docs/ECOSYSTEM-CLOSURE-20261008.md)。Tools 统计在 dsl_main，
Intelligence 运营面经 HTTP 代理，不与其数据库跨仓耦合。

模块隔离：`BLOG_DATABASE_URL` / `MAIN_DATABASE_URL` / `OPEN_DATABASE_URL` 未配置时对应模块 503，
Diagram 主服务不受影响。生产环境 env 校验 fail-fast（CORS_ORIGINS /
AUTH_PEPPER / CMS_READ_TOKEN 强制）。

## 仓库结构

```
digitalscopelab-api/
├── apps/
│   └── api-server/            Express 5 + zod + helmet/限流 + tsup（dev/build 3000）
│       ├── prisma/            Diagram SQLite schema + 迁移
│       ├── prisma-blog/       dsl_blog 受控镜像（generate-only，ADR-023）
│       ├── prisma-main/       dsl_main schema（本仓所有权）
│       ├── prisma-open/       dsl_open schema + 增量迁移（本仓所有权）
│       └── test/              集成测试（SQLite + MySQL 测试库）
├── packages/
│   ├── types/                 API 契约类型（所有者）
│   ├── api-client/            统一 API 客户端（所有者；消费仓持镜像）
│   ├── utils/                 工具（脱敏、格式化）
│   ├── config/                共享 tsconfig + 版本号 + 运行时公共配置
│   └── diagram-core/          图表领域核心（†受控镜像，所有者=diagram 仓，
│                              仅用于云端保存时文档 serialize/校验）
├── deploy/                    基础设施锚点（D6）：nginx / pm2 / backup（MySQL+SQLite）/
│                              staging（smoke）/ production（RUNBOOK）
├── docs/                      API / ARCHITECTURE / DATABASE / SECURITY / DEPLOYMENT / 决策记录
└── scripts/                   构建、校验、打包、备份、恢复演练、健康检查
```

† 跨仓共享包按 ADR-027 治理：只在所有者仓修改，同变更集同步镜像，
工作区根 `scripts/check-contracts-sync.mjs` 校验；
Blog schema 镜像漂移用 `scripts/check-blog-schema-sync.mjs` 校验（ADR-023）。

## 快速开始

```bash
# 要求：Node ≥ 20，pnpm 11
pnpm install                          # 安装依赖（自动 3× prisma generate）
cp .env.example apps/api-server/.env  # 本地环境变量
pnpm db:push                          # 创建本地 SQLite（Diagram 主库）
pnpm dev:api                          # http://localhost:3000
```

MySQL（Blog/Main CMS 模块）：本机开发容器 `dsl-mysql-dev:3316`；
测试库由 vitest global-setup 自动准备（schema 变更时才重新 db push）。
完整环境变量说明见 `.env.example` 与 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 常用命令

```bash
pnpm lint                    # ESLint
pnpm format:check            # Prettier 校验
pnpm typecheck               # 全仓 TypeScript 严格检查
pnpm test                    # Vitest（49 文件 / 373 用例：认证/项目/管理/Blog CMS/
                             #  Main CMS/媒体/导入/修订 + 领域核心镜像回归）
pnpm build                   # tsup 生产构建（内部包内联，Prisma 客户端 external）
pnpm verify                  # format:check → lint → typecheck → test → build
pnpm verify:production-build # 生产产物扫描（禁 localhost/mock-provider）
pnpm start:api               # 运行 dist
pnpm db:generate / db:push / db:migrate / db:studio      # Diagram SQLite
pnpm db:blog:* / db:main:*   # MySQL 两库（详见 apps/api-server/package.json）
pnpm backup:db               # SQLite 在线备份（VACUUM INTO + gzip + 轮转）
pnpm backup:rehearsal        # 恢复演练
pnpm health:check            # /health + /health/ready 探活
pnpm smoke                   # staging 冒烟（deploy/staging/smoke-test.mjs）
pnpm maintenance:cleanup     # 数据清理（dry-run / :run）
pnpm version:sync            # 根版本号 -> packages/config
```

## 发布工件（ADR-026：每仓独立工件）

```bash
pnpm build
node scripts/package-source.mjs     # releases/digitalscopelab-source-v<ver>.tar.gz
node scripts/package-release.mjs    # releases/digitalscopelab-api-release-v<ver>.tar.gz
```

API 发布工件自包含：dist（@digitalscopelab/* 已内联，无 workspace 依赖）+
prisma schema/migrations（无任何数据库文件）+ 自包含 package.json（含 prisma CLI、
start/migrate/maintenance 脚本，解压后 `pnpm install --prod --frozen-lockfile` 即可运行）

- 运维脚本（backup/health/restore/smoke）+ Nginx/PM2 配置 + RUNBOOK。
  打包内置硬审计（DB/env/私钥/node_modules/coverage/git 零容忍，违规即失败）。

### Staging / Production 部署（同一流程）

解压 → `cd api-server && cp .env.example .env && pnpm install --prod --frozen-lockfile
&& npx prisma generate` → `npx prisma migrate deploy` →
`pm2 start ../pm2/ecosystem.config.cjs --env <env>` → 健康验证。
完整步骤与环境变量见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)、
[deploy/production/RUNBOOK.md](deploy/production/RUNBOOK.md) 与工作区根
`PRODUCTION_DEPLOYMENT_RUNBOOK.md`。生产机不执行 git 操作。
Landing / 编辑器 / Admin 前端静态产物见 digitalscopelab-diagram / -admin 仓。

## 更多文档

- [docs/API.md](docs/API.md) / [ARCHITECTURE.md](docs/ARCHITECTURE.md) /
  [DATABASE.md](docs/DATABASE.md) / [SECURITY.md](docs/SECURITY.md) /
  [DEPLOYMENT.md](docs/DEPLOYMENT.md)
- [docs/decisions/](docs/decisions/) —— ADR 同步副本（001–027；
  001–025 撰写于拆分前的 platform 时期，026/027 记录仓拆分与共享包契约）
- [CHANGELOG.md](CHANGELOG.md)
- 生态级文档：工作区根 `ECOSYSTEM_ARCHITECTURE.md`、`DEPLOYMENT_TOPOLOGY.md`
