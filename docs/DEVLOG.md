# 开发日志（DEVLOG）

> 每完成一个阶段追加一条记录。不删除历史。

---

## 2026-09-05 · P0 — 工程初始化与平台基础设施

- **主要完成**：pnpm Monorepo（4 app + 5 包）；统一 API（信封/错误体系/请求 ID/日志脱敏/Helmet/CORS/限流/环境校验/优雅退出/健康检查）；Prisma+SQLite 基础（空 Schema）；三前端骨架；ESLint/Prettier/Vitest（55 测试）；五篇文档 + deploy 参考。
- **架构/数据库变化**：初始仓库；无业务表。
- **新增依赖**：全部 P0 基线依赖。
- **测试结果**：lint 0 错误；typecheck 9 包通过；55/55；4 app 构建成功；生产构建实测 /health、/ready、404、限流 429、fail-fast 全通过。
- **遗留**：Windows 无法真实触发 SIGTERM（单测覆盖）；无 CI；工具链有更新大版本。
- **Commit**：`4034d66`

## 2026-09-05 · 全仓审查（STEP 1）

- **结论**：P0 基线全绿（lint/typecheck/55 测试/4 构建/工作区干净）；文档与代码一致；未发现返工级架构缺陷或安全漏洞。
- **发现**：A1 前端缺 API 集成通道（无 vite proxy/API base）；A2 缺 `pnpm verify` 门禁；A3 缺 DATABASE.md（P1 建）；A4 无 CI/pre-commit；A5 限流为内存态（单进程可接受）；A6 工具链大版本升级 Backlog。
- **决定**：设立 Phase 0.5 处理 A1/A2；制定 PROJECT_PLAN v1.0（13 个阶段）；新增 ADR-001~006。

## 2026-09-05 · 计划书与决策记录（STEP 2）

- 新增 `docs/PROJECT_PLAN.md`（阶段 0.5–13、DoD、执行循环、Backlog）。
- 新增 `docs/DEVLOG.md`（本文件）与 `docs/decisions/ADR-001..006`。

## 2026-09-05 · Phase 0.5 — Foundation Hardening

- **主要完成**：三个前端 Vite dev 代理（/api、/health → 3000）打通前后端同源开发通道；`VITE_API_BASE_URL` 约定（默认同源空串）；根 `pnpm verify` 一键门禁；DEVELOPMENT.md 同步。
- **架构/数据库变化**：无后端变化。
- **测试结果**：`pnpm verify` 全绿（format 0 / lint 0 / typecheck 9 包 / 55 测试 / 4 构建）。
- **遗留**：无。
- **Commit**：见 git log（chore(p0.5)）。
