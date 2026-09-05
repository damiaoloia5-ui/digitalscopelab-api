# ADR-005: 会话策略（服务端 Session + Cookie）

日期：2026-09-05（计划）· 状态：已接受（实现见 Phase 1）

## 背景

SPA（diagram/admin/main 各自子域）调用统一 API 子域。需要简单、可撤销、1GB 服务器友好的会话方案，并覆盖 CSRF 风险。

## 决策

- 服务端 Session 表（token 哈希存库，可撤销、可登出全部设备）；Cookie 携带原始 token。
- Cookie：`HttpOnly` + `Secure`（staging/production）+ **`SameSite=Lax`** + `Path=/` + 30 天滚动续期。
- 关键点：`diagram.digitalscopelab.com` → `api.digitalscopelab.com` 属**同站（same-site）**，Lax Cookie 会随 CORS 凭证请求携带；跨站（evil.com）发起的请求不会携带 → 天然缓解 CSRF。配合 CORS Origin 白名单双重校验。
- 不引入 JWT（无状态难以撤销）与 Redis（Session 行级操作 SQLite 足够）。

## 后果

- 单表会话在 SQLite 上读写开销可忽略；登出即删行；后续如需"登出所有设备"直接按 userId 删除。
