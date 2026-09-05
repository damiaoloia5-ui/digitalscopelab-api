# Changelog

遵循语义化版本。版本号唯一来源为根目录 `package.json`。

## 0.1.0 — 2026-09-05

P0 · 工程初始化与平台基础设施。

- 建立 pnpm Monorepo：apps（main-web / diagram-web / admin-web / api-server）+ packages（types / utils / config / ui / diagram-core）
- 统一 API 服务：响应信封、错误体系、请求 ID、结构化日志（含脱敏）、Helmet / CORS 白名单 / 限流、环境变量启动校验、优雅退出、健康检查（存活 + 就绪）、Prisma + SQLite 基础
- 三个 Vue 3 前端应用：路由、布局、404、路由加载进度条；共享设计系统（packages/ui）
- 工程化：TypeScript strict、ESLint（flat config）、Prettier、Vitest 测试基线、版本号单一来源同步脚本
- 文档（架构 / 开发 / 部署 / API / 安全）与部署参考（Nginx / PM2 / 环境清单）
