# Staging 部署清单（腾讯云 · 4GB）

对应分支：`develop`。完整步骤见 `docs/DEPLOYMENT.md`。

## 服务器准备（一次性）

- [ ] Node.js ≥ 20、pnpm、Nginx、PM2
- [ ] 域名解析（staging 主站 / diagram / admin / api）
- [ ] HTTPS 证书（certbot 或手动）

## 每次发布

- [ ] `git pull && git checkout develop`
- [ ] `pnpm install --frozen-lockfile`
- [ ] 确认 `apps/api-server/.env`：`NODE_ENV=staging`、`CORS_ORIGINS=<staging 前端域名列表>`、`TRUST_PROXY=true`
- [ ] `pnpm build`（staging 模式可用 `pnpm build:staging`）
- [ ] Schema 有变更时：`pnpm db:migrate`
- [ ] `pm2 restart digitalscopelab-api --update-env`（首次用 `pm2 start deploy/pm2/ecosystem.config.cjs --env staging`）
- [ ] 同步前端 dist 到站点目录
- [ ] 验证：`curl https://<staging-api>/health` 与 `/api/v1/health/ready` 返回 success
