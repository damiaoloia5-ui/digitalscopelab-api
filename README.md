# DigitalScopeLab Platform

面向软件工程的数字图表工具平台。当前为 **P0 —— 工程初始化与平台基础设施** 阶段：Monorepo、三个前端应用、统一 API 服务、安全与日志基线已就绪；首款产品 **DigitalScope Diagram**（SQL → ER 图 / UML 等工程图在线编辑器）将在后续阶段开发。

## 仓库结构

```
digitalscopelab-platform/
├── apps/
│   ├── main-web/        主站（Vue 3 · 5173）
│   ├── diagram-web/     DigitalScope Diagram 入口占位（Vue 3 · 5174）
│   ├── admin-web/       管理后台占位控制台（Vue 3 · 5175）
│   └── api-server/      统一 API 服务（Express 5 · Prisma · SQLite · 3000）
├── packages/
│   ├── types/           统一 API 契约类型
│   ├── utils/           纯工具函数（脱敏、格式化等）
│   ├── config/          共享 tsconfig + 平台版本号
│   ├── ui/              设计令牌与跨应用基础组件
│   └── diagram-core/    Diagram 领域核心层（P0 仅包边界）
├── docs/                架构 / 开发 / 部署 / API / 安全文档
├── deploy/              Nginx、PM2 与环境部署清单
└── scripts/             工程脚本（版本号同步）
```

## 技术栈

- **前端**：Vue 3 · TypeScript · Vite · vue-router（无 SSR，生产为纯静态文件）
- **后端**：Node.js · Express 5 · TypeScript
- **数据**：Prisma + SQLite（业务代码不绑定 SQLite，可平滑迁移 PostgreSQL / MySQL）
- **工程**：pnpm workspace Monorepo · ESLint · Prettier · Vitest · zod

## 快速开始

```bash
# 要求：Node ≥ 20，pnpm ≥ 9
pnpm install                      # 安装依赖（自动 prisma generate）
cp .env.example apps/api-server/.env
pnpm db:push                      # 创建本地 SQLite 数据库

pnpm dev                          # 并行启动全部服务
```

| 服务     | 命令               | 地址                               |
| -------- | ------------------ | ---------------------------------- |
| 主站     | `pnpm dev:main`    | http://localhost:5173              |
| Diagram  | `pnpm dev:diagram` | http://localhost:5174              |
| 管理后台 | `pnpm dev:admin`   | http://localhost:5175              |
| API      | `pnpm dev:api`     | http://localhost:3000（`/health`） |

## 常用命令

```bash
pnpm lint            # ESLint
pnpm format:check    # Prettier 校验（pnpm format 自动修复）
pnpm typecheck       # 全仓 TypeScript 严格检查
pnpm test            # Vitest（工具函数 + API 集成测试）
pnpm build           # 全部应用生产构建
pnpm db:push         # 本地同步数据库结构
pnpm version:sync    # 根版本号 -> packages/config
```

## 环境变量

模板：根目录 [`.env.example`](./.env.example)（复制为 `apps/api-server/.env`）。关键项：

| 变量                                      | 说明                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| `NODE_ENV`                                | development / test / staging / production                                     |
| `PORT`                                    | API 端口（默认 3000）                                                         |
| `DATABASE_URL`                            | SQLite 地址，如 `file:./data/dev.db`                                          |
| `CORS_ORIGINS`                            | 允许跨域的前端来源（逗号分隔）；**staging / production 必填，缺失即拒绝启动** |
| `LOG_LEVEL`                               | debug / info / warn / error                                                   |
| `TRUST_PROXY`                             | Nginx 反代后置 true                                                           |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | 全局限流窗口与阈值                                                            |
| `STACK_IN_LOGS`                           | 受控环境临时开启堆栈日志                                                      |

前端变量（`VITE_DIAGRAM_WEB_URL` 等）见各 app 的 `.env.example`。**严禁提交真实 `.env*` 文件。**

## 三套环境

| 环境        | 目标              | 分支         | 说明                                      |
| ----------- | ----------------- | ------------ | ----------------------------------------- |
| development | 本地 Windows      | feature      | 全部服务本地并行                          |
| staging     | 腾讯云 4GB        | `develop`    | 集成测试与验收，独立配置                  |
| production  | 搬瓦工 1GB / 20GB | `main` + Tag | 前端静态文件 + 单 Node 进程，禁止机上构建 |

发布流：本地 → `develop` → Staging 验收 → `main` → Tag → Production。

## 当前阶段（P0）与边界

已完成：Monorepo 工程化、统一 API 规范（响应信封 / 错误体系 / 请求 ID / 日志脱敏 / Helmet / CORS / 限流 / 环境校验 / 优雅退出）、健康检查、Prisma 基础、三前端应用骨架、文档与部署参考。

**后续阶段才开发（当前禁止）**：用户认证、SQL → ER、画布编辑器、云端项目、管理业务、支付会员、AI、社区聊天等。架构已为这些能力预留边界（见 `docs/ARCHITECTURE.md`），但没有任何提前实现。

## 文档

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) —— 架构与关键设计决策
- [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) —— 本地开发与代码规范
- [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) —— Staging / Production 部署手册
- [docs/API.md](./docs/API.md) —— API 契约与错误码
- [docs/SECURITY.md](./docs/SECURITY.md) —— 安全基线
