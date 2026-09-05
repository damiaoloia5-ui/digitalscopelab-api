# Changelog

遵循语义化版本。版本号唯一来源为根目录 `package.json`。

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
