# ADR-025：生态部署注册表（端口 / PM2 进程 / Web Root）

日期：2026-09-06 ｜ 状态：已接受（Ecosystem v1 / Phase 5-6 实施）

## 背景

三个独立仓库各自演化的部署脚本出现了历史冲突隐患：Blog 与统一 API
都占用 3000；apex 与 Diagram Landing 曾指向同一 web root（Phase 5 已
收敛）；PM2 进程名存在泛名冲突风险（`blog`）。统一后台上线后三个产品
大概率同机部署，必须有唯一的资源分配真相源。

## 决策

1. **生态注册表落位于工作区根目录 `DEPLOYMENT_TOPOLOGY.md`**（跨仓
   文档不复制进任何仓库，避免多份漂移），包含：
   - 端口注册表：3000=dsl-platform-api、3100=dsl-blog（Blog 自
     Phase 6 起从 3000 迁移，消除同机冲突）；
   - PM2 进程注册表：全局唯一命名 dsl-platform-api / dsl-blog，
     禁用 app/server/api 等泛名；
   - Web Root 注册表：/var/www/digitalscopelab.com（apex，main 仓）、
     /var/www/digitalscopelab/{diagram-landing,diagram,admin}、
     /var/www/blog —— 任何两个产品不得共用会互相覆盖的 build root；
   - 健康检查注册表（platform /health、blog /api/health、静态站
     HTTP 状态）与备份/发布链约定。
2. **新服务接入必须先登记**：端口、进程名、web root 三者缺一不可，
   然后才允许写部署脚本。
3. **历史兼容**：编辑器旧深链（/sql-to-er-diagram、/projects、
   /account、/diagram/_）由 Nginx 301 到 /editor/_，不静默失效；
   DEVLOG 等历史文档中的旧进程名不改写（历史记录），仅运维文档同步。

## 后果

- 同机部署三产品不再有端口/root 冲突；跨机部署沿用同一注册表。
- 生态部署审计 = 对照 DEPLOYMENT_TOPOLOGY.md 核对各仓 deploy/ 资产。
- Blog 端口迁移需要一次服务器侧重启（pm2 reload dsl-blog），纳入
  Ecosystem v1 上线 runbook。
