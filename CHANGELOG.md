# Changelog

遵循语义化版本。版本号唯一来源为根目录 `package.json`。

## 0.10.0 — 2026-09-05（rc.1，Pre-Staging Hardening + Chen ER）

第二轮加固与新能力：

- **Pre-Staging Hardening**：统一生产配置层（API Base/Site URL/Analytics 端点 + 跨源传输）；Provider 选择器与生产守卫（mock/缺凭据启动失败，disabled 显式降级）；验证码先发送后落库、BIND/PASSWORD 需登录、渠道判别 Schema；微信票据一次性消费；会话写放大治理；SQLite WAL/busy_timeout/foreign_keys；数据保留与维护脚本（dry-run/分批）；普通索引不再误标 UNIQUE；ALTER TABLE ADD 支持；复合 FK 校验；关系语义保守推断（基数/参与/inferred）。
- **DiagramDocument v2**：一份 ER 语义 + Relational/Chen 双表示法视图（坐标分离、无损迁移 v1→v2、命令栈修复）
- **关系型图加固**：障碍感知路由、自环外侧成环、平行边错峰、基数端点标签（画布/导出同几何）、50/100/200 实体性能基线
- **陈氏 ER 图**：实体/弱实体/关系/标识关系/属性族（key/multivalued/derived/composite）/关系属性/参与/基数/关联表折叠策略；专用布局与编辑
- **隐私与 Admin**：analytics props 白名单 + SQL 聚合下推 + 登录用户关联；最后管理员保护；配置键白名单；no-store；维护模式即时失效
- **发布链**：source/release 打包（密钥检查）、备份 .sqlite.gz、Nginx 真实域名、PM2 /opt 路径

## 0.9.0 — 2026-09-05（Production Release Candidate）

首个功能完整的可上线版本：

- **游客工具链**：MySQL DDL 解析（自研解析器）→ ER 图生成 → SVG 渲染（缩放/平移/选中）→ 编辑（拖拽/属性面板/撤销重做）→ elkjs 自动布局 → SVG/PNG/JSON 导出与导入 → IndexedDB 本地草稿
- **账户体系**：手机验证码/密码 + 微信扫码（Mock Provider 全链路）+ 邮箱辅助身份；多身份绑定同一账户；argon2id；会话 Cookie
- **云端项目**：Project/Diagram 模型与 API，严格所有权，软删除
- **管理后台**：角色守卫、运营总览、用户封禁、审计日志、站点配置、使用统计
- **平台基础**：统一 API 信封/错误体系/请求 ID/结构化日志（脱敏）/限流/验证码防滥用/优雅退出；维护模式与 Origin 纵深校验
- **运维**：备份/恢复演练/监控/冒烟脚本、生产 RUNBOOK、Nginx/PM2 参考配置

## 0.1.0 — 2026-09-05

P0 · 工程初始化与平台基础设施。

- 建立 pnpm Monorepo：apps（main-web / diagram-web / admin-web / api-server）+ packages（types / utils / config / ui / diagram-core）
- 统一 API 服务：响应信封、错误体系、请求 ID、结构化日志（含脱敏）、Helmet / CORS 白名单 / 限流、环境变量启动校验、优雅退出、健康检查（存活 + 就绪）、Prisma + SQLite 基础
- 三个 Vue 3 前端应用：路由、布局、404、路由加载进度条；共享设计系统（packages/ui）
- 工程化：TypeScript strict、ESLint（flat config）、Prettier、Vitest 测试基线、版本号单一来源同步脚本
- 文档（架构 / 开发 / 部署 / API / 安全）与部署参考（Nginx / PM2 / 环境清单）
