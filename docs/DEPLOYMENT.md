# 部署指南（单一真相：Artifact Deploy）

> **ADR-026 拆分后（2026-09-07）**：本仓发布工件仅含 **api-server**（`digitalscopelab-api-release-v<ver>.tar.gz`）；
> Landing / 编辑器 / Admin 前端静态产物分别在 digitalscopelab-diagram / -admin 仓打包部署。
> 本仓同时是生态部署基础设施锚点（nginx / pm2 / backup / staging / production 样例，D6）。

> 唯一推荐流程是 Release Artifact 部署。Git 只作为源码管理：生产机 **不执行 git pull**、
> 不做高内存构建。本文与 `deploy/production/RUNBOOK.md`、`scripts/package-release.mjs` 的
> bundle 布局保持一致，如出现分歧以本文 + 脚本实际输出为准。

## 环境矩阵

| 环境        | 目标机器                  | 用途           | 工件                                    |
| ----------- | ------------------------- | -------------- | --------------------------------------- |
| development | 本地 Windows              | 日常开发       | —（Vite dev / tsx watch）               |
| staging     | 腾讯云 4GB                | 集成测试与验收 | `digitalscopelab-release-v<ver>.tar.gz` |
| production  | 搬瓦工 1GB RAM / 20GB SSD | 线上服务       | 同上（通过 Staging 验收后同一工件）     |

发布顺序固定：本地构建工件 → Staging 部署验收 → 通过后同一工件上生产。禁止跳过 Staging。

## 工件（本地生成，不在服务器构建）

```bash
pnpm install --frozen-lockfile
pnpm build                                  # 三前端 dist + api-server dist（含 maintenance 入口）
pnpm verify:production-build                # 产物扫描：禁 localhost/.example/mock；断言生产 API 地址
node scripts/package-source.mjs             # → releases/digitalscopelab-source-v<ver>.tar.gz（归档/审查）
node scripts/package-release.mjs            # → releases/digitalscopelab-release-v<ver>.tar.gz（部署）
```

`verify:production-build` 与 `package-release.mjs`（内置硬审计）任一失败即中止——
工件内禁止出现数据库文件、.env、私钥、node_modules、coverage、git 元数据。

## 工件布局（与服务器目录一一对应）

```
digitalscopelab-release-v<ver>/
├── api-server/            # /opt/digitalscopelab/api-server
│   ├── dist/index.js      # API（@digitalscopelab/* 已内联，无 workspace 依赖）
│   ├── dist/scripts/maintenance.js
│   ├── prisma/            # schema.prisma + migrations + data/.gitkeep（无任何数据库文件）
│   ├── package.json       # 自包含发布清单：运行时依赖 + prisma CLI + start/migrate/maintenance 脚本
│   └── .env.example       # 环境变量模板
├── web/main-web           # /var/www/digitalscopelab.com
├── web/diagram-web        # /var/www/diagram
├── web/admin-web          # /var/www/admin
├── scripts/               # backup-db / health-check / restore-rehearsal / smoke-test
├── pm2/ecosystem.config.cjs
├── nginx/digitalscopelab.conf.example
├── RUNBOOK.md
└── VERSION.json
```

## Staging / Production 部署步骤（同一流程，环境变量不同）

1. 服务器准备（一次）：Node ≥ 20、pnpm、Nginx、PM2（`npm i -g pm2`）
2. 上传并解压：
   ```bash
   mkdir -p /opt/digitalscopelab && tar -xzf digitalscopelab-release-v<ver>.tar.gz -C /opt/digitalscopelab --strip-components=1
   ```
3. API 安装（自包含清单，无 workspace 引用）：
   ```bash
   cd /opt/digitalscopelab/api-server
   cp .env.example .env   # 填入目标环境值（见下表；严禁提交/打包真实 .env）
   pnpm install --prod --frozen-lockfile  # 依赖按随包 lockfile 冻结安装（可复现）
   npx prisma generate    # 显式生成 Prisma Client（幂等；不依赖 install 钩子）
   ```
4. 数据库迁移（Fresh DB 也走同一路径）：
   ```bash
   DATABASE_URL="file:./data/app.db" npx prisma migrate deploy
   ```
5. 启动与守护：
   ```bash
   pm2 start /opt/digitalscopelab/pm2/ecosystem.config.cjs --env staging   # 或 production
   pm2 save
   ```
6. 静态站点发布：
   ```bash
   rsync -a --delete /opt/digitalscopelab/web/main-web/  /var/www/digitalscopelab.com/
   rsync -a --delete /opt/digitalscopelab/web/diagram-web/ /var/www/diagram/
   rsync -a --delete /opt/digitalscopelab/web/admin-web/   /var/www/admin/
   ```
7. Nginx：按 `nginx/digitalscopelab.conf.example` 启用（显式 server_name，不影响既有
   panel._/tools._ 站点；主域名 80 端口只有单一 server 块）
8. 验证：`curl https://<api>/health`、`/health/ready`、三站点页面、`node ../scripts/smoke-test.mjs`

## 环境变量（api-server/.env）

| 变量                                            | staging                            | production                                                                                        |
| ----------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| NODE_ENV                                        | staging                            | production                                                                                        |
| PORT                                            | 3000                               | 3000                                                                                              |
| DATABASE_URL                                    | file:./data/app.db                 | file:./data/app.db                                                                                |
| CORS_ORIGINS                                    | Staging 三域名（显式列出）         | https://digitalscopelab.com,https://diagram.digitalscopelab.com,https://admin.digitalscopelab.com |
| TRUST_PROXY                                     | true                               | true                                                                                              |
| AUTH_PEPPER                                     | ≥16 位随机值（必填，缺失拒绝启动） | 同左                                                                                              |
| SMS_PROVIDER / WECHAT_PROVIDER / EMAIL_PROVIDER | disabled（真实接入另行授权）       | disabled（mock 在生产直接拒绝启动）                                                               |

其余变量见 `.env.example` 注释。前端生产地址在构建期由各 app 的 `.env.production` 注入
（`VITE_API_BASE_URL=https://api.digitalscopelab.com`），Staging 构建用显式环境变量覆盖。

## 运维（详见 RUNBOOK.md）

- 备份：`node /opt/digitalscopelab/scripts/backup-db.mjs`（每日 cron，`.sqlite.gz`）
- 恢复演练：`node /opt/digitalscopelab/scripts/restore-rehearsal.mjs`
- 维护清理：`cd api-server && npm run maintenance -- --dry-run`（保留策略见 maintenance 源）
- 健康：`node /opt/digitalscopelab/scripts/health-check.mjs`

## 回滚

工件化回滚：保留上一版本工件目录（或重新解压旧 tar.gz）→ `pm2 restart dsl-platform-api --update-env`。
迁移回滚优先「前滚修复」（SQLite down 迁移风险高）。生产机不做 git 操作。

## 日志

- PM2 输出 JSON 行日志；`pm2 install pm2-logrotate`（保留 7 天）
- Nginx access/error log 常规轮转（20GB 磁盘上限，见 RUNBOOK 磁盘告警场景）
