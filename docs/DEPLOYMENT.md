# 部署指南

> P0 阶段尚未真实部署，本文描述既定的部署模型与操作手册。deploy/ 目录提供 Nginx 与 PM2 参考配置。

## 环境矩阵

| 环境        | 目标机器                  | 用途           | 分支 / 版本      |
| ----------- | ------------------------- | -------------- | ---------------- |
| development | 本地 Windows              | 日常开发       | feature 分支     |
| staging     | 腾讯云 4GB                | 集成测试与验收 | `develop`        |
| production  | 搬瓦工 1GB RAM / 20GB SSD | 线上服务       | `main` + Git Tag |

发布流程固定为：本地开发 → `develop` → Staging → 测试通过 → `main` → Tag → Production。**禁止跳过 Staging 直接上生产。**

## 部署模型（关键约束）

生产服务器只有 1GB RAM：

- **三个前端 = 纯静态文件**。Vite 构建产物（`apps/*/dist`）由 Nginx 直接托管，不运行任何 Node 进程，无 SSR。
- **只有 api-server 运行 Node**，单进程（PM2 fork 模式），`max_memory_restart: 350M`。
- **不在生产机上构建**。前端与 API 均在本地或 Staging 完成构建，生产机只接收产物与依赖，避免高内存构建拖垮小机器。

## Staging 部署步骤（腾讯云）

1. 服务器准备：Node ≥ 20、pnpm、Nginx、PM2（`npm i -g pm2`）
2. 拉取代码：`git checkout develop && git pull`
3. 配置环境：`cp .env.example apps/api-server/.env（文件名固定为 .env，不同服务器持有不同值）` 并填入 staging 值（`NODE_ENV=staging`、`CORS_ORIGINS=https://staging域名,…`、`TRUST_PROXY=true`）
4. 构建：`pnpm install --frozen-lockfile && pnpm build && pnpm db:migrate`
5. 启动：`pm2 start deploy/pm2/ecosystem.config.cjs --env staging`
6. Nginx：参考 `deploy/nginx/digitalscopelab.conf.example` 配置反代与静态托管
7. 验证：`curl https://<staging>/health` 与 `/api/v1/health/ready`

## Production 部署步骤（搬瓦工）

1. 在本地或 Staging 完成构建与测试：`pnpm build`（产物在 `apps/*/dist`）
2. 打包 API 可运行产物（含裁剪后的依赖）：
   ```bash
   pnpm deploy --filter=@digitalscopelab/api-server --prod=../../../out/api-server
   ```
   （`pnpm deploy` 会生成自包含目录：dist + package.json + 生产依赖 node_modules）
3. 传输到服务器 `/opt/digitalscopelab/api-server`；三个前端 dist 传到对应站点目录
4. 配置生产环境变量（`NODE_ENV=production`、真实 `CORS_ORIGINS`、`DATABASE_URL`、`TRUST_PROXY=true`），通过服务器 `.env` 或 PM2 环境注入，**绝不入库**
5. 首次：`pnpm db:migrate`（或 `prisma migrate deploy`）；之后每次含 Schema 变更的发布同样执行
6. `pm2 start deploy/pm2/ecosystem.config.cjs --env production && pm2 save`
7. Nginx：启用 HTTPS（证书 + 80→443 跳转），参考 `deploy/nginx/`
8. 健康验证：`/health`、`/api/v1/health/ready`、三个站点页面

## 数据库与回滚

- SQLite 文件位于 `apps/api-server/prisma/data/`，每日定时备份（`sqlite3 <db> ".backup ..."` 或直接复制文件，需先停写）
- 回滚应用：`git checkout <上一 Tag>` 重建产物；迁移回滚优先「前滚修复」，SQLite 的 down 迁移风险高

## 日志

- PM2 日志输出 JSON 行（api-server 生产模式），配置 logrotate 控制磁盘（20GB 上限）
- Nginx access/error log 常规轮转
