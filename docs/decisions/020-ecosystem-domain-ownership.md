# ADR-020：生态域名归属与 main-web 重新定位

日期：2026-09-06 ｜ 状态：已接受（生态架构审计决策固化，2026-09-06 确认）

## 背景

2026-09-06 全生态架构审计发现 apex 域名 `digitalscopelab.com` 被两处同时声明：
本仓库 `apps/main-web`（`.env.production.example` 的 `VITE_SITE_URL`、
`deploy/nginx/digitalscopelab.conf.example` 的 apex server root）与独立仓库
`digitalscopelab-main`（SSG 品牌总站，其 nginx 样例指向同一 web root）。
两者内容定位不同（本仓库 main-web 是 Diagram 产品导向单页门户；digitalscopelab-main
是双语完整的品牌总站），同机部署会互相覆盖 `/var/www/digitalscopelab.com`。

## 决策

1. **apex 域名 `digitalscopelab.com` 永久归属独立仓库 `digitalscopelab-main`**。
   生态总站（品牌、产品矩阵、服务网关）由该项目承担，本仓库不再声明 apex 身份。
2. **`apps/main-web` 不再作为 DigitalScopeLab 总站**。未来定位为
   **DigitalScope Diagram 产品 Landing Page**；`diagram-web` 是 Diagram 编辑器本体。
3. **当前阶段不删除 main-web**：代码、路由与 Git 历史全部保留；仅收敛其
   「总站」自我表述（页面文案中的主站叙事随后续 Landing Page 改版调整）。
4. 部署收敛（域名/证书/web root 的实际切换）作为独立部署阶段执行，不在代码
   仓库内预先变更 nginx 样例的 apex 指向；切换前两项目维持各自现有部署面。

## 后果

- `PROJECT_REGISTRY.md`（生态工作区）与本 ADR 共同构成 apex 归属的双重事实源。
- main-web 的 Landing Page 改版（信息架构、文案、是否并入 diagram 子域路径）
  属于未来独立阶段，需先出计划再动代码。
- 本仓库 `.env.production.example` 中 apex 相关值在部署收敛阶段一并修正；
  当前保持原样以避免与既有 staging/production 环境变量清单漂移。
