# Production 部署清单（搬瓦工 · 1GB RAM / 20GB SSD）

对应分支：`main` + Git Tag。完整步骤见 `docs/DEPLOYMENT.md`。

## 资源约束（必须遵守）

- **禁止在生产机上执行 `pnpm build` / `pnpm install`（含 devDependencies）**：构建在本地或 Staging 完成，产物传上来
- 前端 = 纯静态文件（Nginx 托管）；只有 api-server 运行 Node（PM2 单进程，350M 内存上限）
- 磁盘 20GB：开启 PM2 日志轮转（`pm2 install pm2-logrotate`，保留 7 天）

## 服务器准备（一次性）

- [ ] Node.js ≥ 20、PM2、Nginx（无需 pnpm，若采用 pnpm deploy 产物直传）
- [ ] 目录规划：`/opt/digitalscopelab/api-server`、`/var/www/digitalscopelab/{main-web,diagram-web,admin-web}`
- [ ] HTTPS 证书 + `deploy/nginx/` 参考配置落地
- [ ] SQLite 备份 cron（每日，`.backup` 方式）

## 每次发布

- [ ] Staging 验收通过，`main` 打 Tag
- [ ] 本地/Staging：`pnpm build` + `pnpm deploy --filter=@digitalscopelab/api-server --prod <out>` 生成 API 运行包
- [ ] 传输 API 包与三个前端 dist
- [ ] 服务器环境变量就绪：`NODE_ENV=production`、`CORS_ORIGINS=<真实前端域名>`、`DATABASE_URL`、`TRUST_PROXY=true`
- [ ] Schema 有变更时：`prisma migrate deploy`
- [ ] `pm2 restart digitalscopelab-api --update-env && pm2 save`
- [ ] 验证：`/health` 200、`/api/v1/health/ready` 数据库 up、三站点可访问
- [ ] 观察 `pm2 logs` 与内存占用（预期远低于 350M）

## 回滚

- 应用：恢复上一个 Tag 的产物目录并 `pm2 restart`
- 数据库：优先前滚修复；SQLite 迁移回滚需先停写并恢复备份
