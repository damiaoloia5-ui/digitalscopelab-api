# DigitalScopeLab Platform

面向软件工程的数字图表工具平台（当前版本 **0.12**）。首款产品 **DigitalScope Diagram**
提供覆盖软件工程全场景的 **9 类 10 种专业图**的在线生成与编辑，游客免费使用。

## 当前能力（v0.12 真实功能）

| 分组       | 图种                                                | 入口                         |
| ---------- | --------------------------------------------------- | ---------------------------- |
| 数据库设计 | SQL → ER 图（鸦脚关系型 + 陈氏双表示法切换）        | `/sql-to-er-diagram`         |
| UML 建模   | Java → UML 类图（确定性解析）                       | `/diagram/uml-class`         |
| UML 建模   | UML 用例图（手绘编辑器）                            | `/diagram/uml-use-case`      |
| UML 建模   | 交互脚本 → UML 时序图（激活条 + alt/opt/loop 片段） | `/diagram/uml-sequence`      |
| UML 建模   | UML 活动图（泳道 + 守卫）                           | `/diagram/uml-activity`      |
| 软件设计   | 流程脚本 → 流程图                                   | `/diagram/flowchart`         |
| 软件设计   | 数据流图 DFD（Yourdon/DeMarco）                     | `/diagram/dfd`               |
| 软件设计   | 架构图（20 预置组件 + 分组/分层 + 协议）            | `/diagram/architecture`      |
| 软件设计   | 功能结构图（层级树，环预防）                        | `/diagram/functional-module` |

全部图种共享统一编辑平台：避障正交路由、自动布局、三级校验（错误/警告/信息）、
撤销/重做、按图种隔离的本地草稿、登录后云端保存与重开、SVG/PNG/JSON 导出
（画布克隆 WYSIWYG）。账号体系：手机验证码 + 密码 + 微信（Mock，仅开发），
生产禁用 Mock Provider（启动失败）。

## 仓库结构

```
digitalscopelab-platform/
├── apps/
│   ├── main-web/        主站门户（Vue 3 · 5173）
│   ├── diagram-web/     DigitalScope Diagram（Vue 3 · 5174）
│   ├── admin-web/       管理后台（Vue 3 · 5175）
│   └── api-server/      统一 API（Express 5 · Prisma · SQLite · 3000）
├── packages/
│   ├── types/           API 契约类型
│   ├── utils/           工具（脱敏、格式化）
│   ├── config/          共享 tsconfig + 版本号
│   ├── analytics/       埋点客户端（白名单事件）
│   ├── api-client/      统一 API 客户端
│   ├── ui/              设计令牌与基础组件
│   └── diagram-core/    图表领域核心（文档 Schema/迁移/命令/解析器/校验）
├── docs/                ARCHITECTURE / API / DATABASE / SECURITY / DEPLOYMENT / 决策记录
├── deploy/              Nginx / PM2 / 生产 RUNBOOK
└── scripts/             构建、校验、打包、备份、健康检查
```

## 快速开始

```bash
# 要求：Node ≥ 20，pnpm ≥ 9
pnpm install                      # 安装依赖（自动 prisma generate）
cp .env.example apps/api-server/.env
pnpm db:push                      # 创建本地 SQLite 数据库
pnpm dev                          # 并行启动全部服务
```

| 服务     | 命令               | 地址                  |
| -------- | ------------------ | --------------------- |
| 主站     | `pnpm dev:main`    | http://localhost:5173 |
| Diagram  | `pnpm dev:diagram` | http://localhost:5174 |
| 管理后台 | `pnpm dev:admin`   | http://localhost:5175 |
| API      | `pnpm dev:api`     | http://localhost:3000 |

## 常用命令

```bash
pnpm lint                    # ESLint
pnpm format:check            # Prettier 校验
pnpm typecheck               # 全仓 TypeScript 严格检查
pnpm test                    # Vitest（单元 + API 集成，400+ 用例）
pnpm build                   # 全部应用生产构建
pnpm verify:production-build # 生产产物扫描（禁 localhost/mock/devCode，断言生产 API 地址）
pnpm version:sync            # 根版本号 -> packages/config
```

## 工件（Artifact Deploy，单一部署真相）

```bash
pnpm build
node scripts/package-source.mjs     # releases/digitalscopelab-source-v<ver>.tar.gz（源码归档/审查）
node scripts/package-release.mjs    # releases/digitalscopelab-release-v<ver>.tar.gz（部署工件）
```

Release 工件自包含：API dist（@digitalscopelab/* 已内联，无 workspace 依赖）+
prisma schema/migrations（无任何数据库文件）+ 自包含 package.json（含 prisma CLI、
start/migrate/maintenance 脚本）+ 三前端静态产物 + 运维脚本（backup/health/restore/
smoke）+ Nginx/PM2 配置 + RUNBOOK。打包内置硬审计（DB/env/私钥/node_modules/
coverage/git 零容忍，违规即失败）。

### Staging / Production 部署（同一流程）

解压 → `cd api-server && cp .env.example .env && pnpm install --prod --frozen-lockfile && npx prisma generate` →
`npx prisma migrate deploy` → `pm2 start ../pm2/ecosystem.config.cjs --env <env>` →
静态目录 rsync → 健康验证。完整步骤与环境变量见
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) 与工件内 RUNBOOK.md。生产机不执行 git 操作。

## 测试与质量

- 44 个测试文件、360+ 用例：领域核心（Schema/迁移/命令/解析器/避障几何）、
  API 集成（认证/项目/图表/管理/埋点白名单）、布局规模夹具（50-911 节点零重叠）
- 每阶段门禁：format → lint → typecheck → tests → build → verify 全过才提交
- 浏览器 E2E：十图种生成/编辑/布局/导出/草稿恢复实测

## 更多文档

- [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md) —— 阶段计划与范围冻结
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) / [API.md](docs/API.md) /
  [DATABASE.md](docs/DATABASE.md) / [SECURITY.md](docs/SECURITY.md) /
  [DEPLOYMENT.md](docs/DEPLOYMENT.md)
- [docs/decisions/](docs/decisions/) —— 架构决策记录（ADR 001–017）
- [CHANGELOG.md](CHANGELOG.md)
