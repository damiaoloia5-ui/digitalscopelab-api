# 生产运行手册（RUNBOOK）

> 目标读者：平台运维者（你自己）。每次生产事故处理后在此追加记录。

## 常用入口

| 项       | 位置                                                              |
| -------- | ----------------------------------------------------------------- |
| API 进程 | `pm2 status` / `pm2 logs digitalscopelab-api`                     |
| 数据库   | `/opt/digitalscopelab/api-server/prisma/data/`（SQLite）          |
| 备份     | 备份目录（cron 每日 `scripts/backup-db.mjs`）                     |
| 健康     | `curl -s https://<api>/health` 与 `/health/ready`                 |
| 监控     | cron `scripts/health-check.mjs` 输出 JSON；管理后台「概览」可视化 |
| 维护模式 | 管理后台「站点配置」开关（30s 内生效，管理端点豁免）              |

## 场景：服务不可用

1. `pm2 status` —— stopped/errored？`pm2 restart digitalscopelab-api`
2. `curl localhost:3000/health` 本机通、公网不通 → 检查 Nginx `systemctl status nginx` 与证书
3. `/health/ready` 返回数据库 down → 检查磁盘是否写满（`df -h`），SQLite 所在分区
4. 反复崩溃 → `pm2 logs --err 200` 定位；必要时回滚（见下）

## 场景：数据库恢复（真实恢复）

1. 停写：管理后台开启维护模式（业务 503，管理端点可用）
2. `pm2 stop digitalscopelab-api`
3. 找到备份：`ls -t <备份目录>/db-*.sqlite.gz | head -1`
4. 恢复（备份是 .backup 快照的 gzip）：
   ```bash
   gunzip -c db-<时间>.sqlite.gz > restored.db
   mv prisma/data/app.db prisma/data/app.db.broken
   mv restored.db prisma/data/app.db
   ```
5. 校验：`sqlite3 prisma/data/app.db "PRAGMA integrity_check;"` → `ok`
6. `pm2 start digitalscopelab-api` → `/health/ready` 通过 → 关闭维护模式
7. 事后：把 broken 文件异地保存排查根因，并在本文件记录事故

## 场景：回滚应用版本（工件化）

```bash
# 保留（或重新解压）上一版本工件：
cd /opt/digitalscopelab
tar -xzf ~/archive/digitalscopelab-release-v<上一版本>.tar.gz -C . --strip-components=1
cd api-server && pnpm install --prod --frozen-lockfile && npx prisma generate && npx prisma migrate deploy
pm2 restart digitalscopelab-api --update-env
# 静态站点同步回滚：
rsync -a --delete ../web/main-web/ /var/www/digitalscopelab.com/
rsync -a --delete ../web/diagram-web/ /var/www/diagram/
rsync -a --delete ../web/admin-web/ /var/www/admin/
```

生产机不执行任何 git 操作（源码管理仅在开发机）。

## 场景：磁盘告警（20GB）

1. `du -sh /var/log/* ~/.pm2/logs/* <备份目录>` 定位大头
2. `pm2 install pm2-logrotate`（保留 7 天）
3. 备份目录超过保留份数 → 检查轮转是否生效；必要时异地转移旧备份
4. Nginx 日志 `logrotate -f /etc/logrotate.conf`

## 场景：疑似滥用（短信/IP）

- 限流默认：全局 300/min、认证 20/min、单手机 24h 10 条、单 IP 1h 20 条
- 处置：管理后台封禁用户（吊销全部会话）；必要时 Nginx 屏蔽 IP
- 复核：`pm2 logs digitalscopelab-api | grep sms_code_sent`（手机号已脱敏）

## 备份策略

| 项   | 值                                                             |
| ---- | -------------------------------------------------------------- |
| 频率 | 每日 cron（`0 3 * * *`）                                       |
| 保留 | 本地 7 份（gzip 后单份通常 <1MB）                              |
| 异地 | 每周手动/脚本下载至本地开发机（生产磁盘仅 20GB，不做长期堆积） |
| 演练 | 每次大版本发布前跑 `node scripts/restore-rehearsal.mjs`        |

## 事故记录

| 日期 | 摘要 | 处理 | 备注 |
| ---- | ---- | ---- | ---- |
