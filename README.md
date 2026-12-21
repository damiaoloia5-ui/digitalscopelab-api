# DigitalScopeLab API

> **DigitalScopeLab 统一后端服务**
> 认证、内容、平台管理、绘图云、开源发布 —— 一个 API，服务整个生态。

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-000000)](https://expressjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)](https://www.typescriptlang.org/)
[![Prisma](https://img.shields.io/badge/Prisma-ORM-2d3748)](https://www.prisma.io/)
[![pnpm](https://img.shields.io/badge/pnpm-11-f69220)](https://pnpm.io/)

## 项目简介

**DigitalScopeLab API** 是 DigitalScopeLab 生态的统一后端服务，线上地址 `api.digitalscopelab.com`。它以 **Express 5 + TypeScript + zod + Prisma** 构建，采用「单一进程 + 清晰模块边界 + 多数据库客户端」的架构，为官网、管理后台、在线绘图、博客、情报平台、开源中心与工具箱提供统一的 REST API。

核心设计目标：

- **一个入口，统一认证**：账号体系、会话管理、邮箱/手机验证码、密码登录与第三方登录统一收敛。
- **模块自治**：认证、图表云、平台管理、博客 CMS、主站 CMS 与发布、统计埋点、媒体、开源模块各自独立，接口按 `/api/v1/<domain>/...` 划分。
- **契约先行**：所有请求体与查询参数使用 zod 严格校验，共享类型集中在 `packages/types`。
- **可验证交付**：49 个测试文件、373 条测试用例覆盖核心业务，并提供构建校验、数据库备份、恢复演练、健康检查与冒烟测试。
- **安全默认**：helmet 安全响应头、速率限制、HttpOnly Session Cookie、argon2id 密码哈希、管理端接口强制鉴权。

## 核心功能模块

### 1. 认证与账号（`/api/v1/auth/*`）

- 手机验证码登录、密码登录（argon2id 哈希）、微信登录
- 服务端集中式 Session + HttpOnly Cookie
- 统一身份模型，为全生态提供单点登录体验

### 2. 在线绘图云（`/api/v1/projects`、`/api/v1/diagrams`）

- 图表项目与文档的云端 CRUD
- 图表文档由 `diagram-core` 进行结构与校验约束
- 数据存储：SQLite + Prisma

### 3. 平台管理（`/api/v1/admin/*`）

- 用户管理、审计日志、系统配置、运行监控、统计分析
- 管理员权限中间件 `requireAdmin` 强制校验
- 数据可见性遵循后台项目的可见性契约

### 4. 博客 CMS 写侧（`/api/v1/admin/blog/*`）

- 文章状态机、版本修订、媒体管理、内容导入、发布前检查（preflight）、Webhook 触发重建
- 数据存储：MySQL `dsl_blog` + Prisma

### 5. 主站 CMS 与发布链（`/api/v1/admin/main/*`）

- 内容校验 → 快照生成 → HMAC 签名 Webhook 通知构建
- 数据存储：MySQL `dsl_main` + Prisma
- 为静态站点提供带 `X-CMS-Token` 的构建期快照读取接口

### 6. 统计埋点

- 白名单事件校验，保证上报事件类型可控
- 聚合统计供管理后台展示

### 7. 媒体与开源模块

- 媒体文件公开读取
- Open 模块：开源项目、版本发布、发布包与下载（独立 Prisma 客户端，MySQL `dsl_open`）

## 技术栈

| 领域 | 选型 |
|---|---|
| 运行时 | Node.js ≥ 20 |
| Web 框架 | Express 5 |
| 语言 | TypeScript 5.9 |
| 参数校验 | zod |
| ORM / 数据库 | Prisma（SQLite / MySQL 多客户端） |
| 安全 | helmet、速率限制、HttpOnly Cookie、argon2id |
| 构建 | tsup + TypeScript |
| 测试 | Vitest（49 文件 / 373 用例） |
| 规范 | ESLint 10、Prettier |
| 包管理 | pnpm 11 |

## 仓库结构

```text
.
├── apps/
│   └── api-server/            # 统一 API 服务
│       ├── prisma/            # 多数据源 schema、迁移与数据
│       └── src/               # 路由、中间件、服务与领域模块
├── packages/
│   ├── types/                 # 共享接口类型
│   ├── api-client/            # 共享 API 客户端
│   ├── utils/                 # 通用工具函数
│   ├── config/                # 共享配置
│   └── diagram-core/          # 图表文档核心校验能力
├── deploy/                    # 部署、冒烟测试与运维配置
├── docs/                      # 架构、API、数据库、安全、部署文档
└── scripts/                   # 备份、演练、健康检查、打包脚本
```

## 快速开始

> 环境要求：Node.js ≥ 20、pnpm ≥ 11，以及可用的 SQLite / MySQL（按模块需要）。

```bash
# 1. 安装依赖
pnpm install

# 2. 准备环境变量
cp .env.example .env
# 按需填写数据库连接、会话密钥、CMS Token、Webhook 密钥等

# 3. 生成 Prisma Client
pnpm db:generate

# 4. 初始化数据库（按需）
pnpm db:push
pnpm db:migrate
pnpm db:main:migrate

# 5. 启动开发服务
pnpm dev
# 或仅启动后端
pnpm dev:api

# 6. 完整验证（格式 + Lint + 类型 + 测试 + 构建）
pnpm verify
```

### 常用脚本一览

| 脚本 | 作用 |
|---|---|
| `pnpm dev` / `dev:api` | 启动 workspace / 仅启动 API 服务 |
| `pnpm build` | 构建全部 workspace 与后端产物 |
| `pnpm lint` / `format` / `format:check` | 代码规范检查与格式化 |
| `pnpm typecheck` | 根项目 + 全子包类型检查 |
| `pnpm test` / `test:watch` | 运行 / 监听测试 |
| `pnpm db:generate` | 生成 Prisma Client |
| `pnpm db:push` / `db:migrate` / `db:migrate:dev` | 数据库推送 / 迁移 |
| `pnpm db:main:migrate` | 主站数据库迁移 |
| `pnpm db:studio` | 打开 Prisma Studio |
| `pnpm backup:db` / `backup:rehearsal` | 数据库备份 / 恢复演练 |
| `pnpm health:check` | 健康检查 |
| `pnpm smoke` | 部署后冒烟测试 |
| `pnpm maintenance:cleanup` | 维护清理任务（默认 dry-run） |
| `pnpm package:source` / `package:release` | 源码包 / 发布包制作 |
| `pnpm verify:production-build` | 校验生产构建产物 |

## 文档导航

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — 系统架构与模块边界
- [`docs/API.md`](docs/API.md) — 接口说明
- [`docs/DATABASE.md`](docs/DATABASE.md) — 数据库设计
- [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) — 本地开发指南
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — 部署说明
- [`docs/SECURITY.md`](docs/SECURITY.md) — 安全基线与注意事项
- [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) — 项目规划
- [`docs/DEVLOG.md`](docs/DEVLOG.md) — 开发日志
- [`docs/decisions/`](docs/decisions/) — 架构决策记录（ADR）

## 部署要点

- 生产环境通过环境变量注入全部敏感配置，禁止把密钥写入仓库
- 启动前执行健康检查，上线后执行冒烟测试
- 线上建议前置 Nginx 处理 TLS、静态资源与反向代理
- 定期执行 `backup:db` 并借助 `backup:rehearsal` 做恢复演练

## DigitalScopeLab 生态

| 仓库 | 角色 |
|---|---|
| [digitalscopelab-main](https://github.com/damiaoloia5-ui/digitalscopelab-main) | 品牌官网 |
| [digitalscopelab-admin](https://github.com/damiaoloia5-ui/digitalscopelab-admin) | 管理后台 |
| [digitalscopelab-api](https://github.com/damiaoloia5-ui/digitalscopelab-api) | 统一后端（本仓库） |
| [digitalscopelab-diagram](https://github.com/damiaoloia5-ui/digitalscopelab-diagram) | 在线绘图 |
| [digitalscopelab-blog](https://github.com/damiaoloia5-ui/digitalscopelab-blog) | 博客系统 |
| [digitalscopelab-intelligence](https://github.com/damiaoloia5-ui/digitalscopelab-intelligence) | 情报平台 |
| [digitalscopelab-open](https://github.com/damiaoloia5-ui/digitalscopelab-open) | 开源中心 |
| [digitalscopelab-tools](https://github.com/damiaoloia5-ui/digitalscopelab-tools) | 开发者工具箱 |
| [digitalscopelab-yanxi](https://github.com/damiaoloia5-ui/digitalscopelab-yanxi) | 研析考研平台 |
| [ambient-translate](https://github.com/damiaoloia5-ui/ambient-translate) | 语境翻译 |
| [InkRealm](https://github.com/damiaoloia5-ui/InkRealm) | 墨境小说创作台 |

## 项目状态

- 当前版本：`v0.13.0`
- 维护状态：持续迭代中
- 许可证：未提供开源许可证文件，保留所有权利。

## 贡献与反馈

欢迎通过 Issue 反馈问题或提交建议；PR 请附带测试，并确保 `pnpm verify` 全部通过。

---

© DigitalScopeLab. All rights reserved.
