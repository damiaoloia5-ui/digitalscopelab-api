# API 孤立路由裁定记录（P3-7 闭环）

- **日期**: 2026-09-28 · **性质**: 5 端点逐项审计→分类→处置
- **分类**: A=公开契约（外部消费者）/ B=内部契约 / C=已批准 0.13 功能所需 / D=废弃 / E=重复

## 逐项裁定

| #   | 路由                                   | 分类              | 意图消费者                                                        | 处置                                                                                                   | 依据                                                                                                                                                                                                                                                  |
| --- | -------------------------------------- | ----------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `GET /api/v1/system/info`              | **D（废弃）**     | 无（types 包注释陈旧引用；admin 实际用 `/admin/system`）          | **保留但标注 roadmap**（不删——服务端自描述清单的对外信息端点，可能是未来运维工具入口）                 | `MonitoringPage.vue` 消费 `/admin/system`（真实数据）；`/system/info` 返回 `{version, node}` 基本信息。types 注释 `/** GET /api/v1/system/info */` 标记的是接口存在的声明而非页面调用。**非产品缺口——标记为 D+roadmap（保留不删，自描述清单已声明）** |
| 2   | `GET /api/v1/admin/projects`           | **E（重复）**     | 无（admin-web Diagram 模块用 `/admin/diagram/projects` 同构别名） | **保留**（ADR-022 Phase 2 注释明确"旧路径长期保留（兼容契约）"；非孤立而是设计冗余）                   | `admin.routes.ts:164` 注释："与 /admin/{projects,analytics} 完全同构，供 admin-web Diagram 模块的数据访问层使用；旧路径长期保留"                                                                                                                      |
| 3   | `POST /api/v1/auth/logout-all`         | **C（未来功能）** | 管理端"全设备登出"按钮（未实现 UI）                               | **保留**（安全能力 API 就绪——未来用户安全感功能）                                                      | `requireAuth()` + `destroyAllSessions()` 已测试覆盖；admin 前端的多 tab 同步用 storage 广播（本轮 B6 已做），服务端全量撤销是纵深防御能力                                                                                                             |
| 4   | `POST /api/v1/auth/password/send-code` | **C（未来功能）** | 密码首设/重置验证码流程（AccountPage 密码绑定路径）               | **保留**（密码重置功能 API 就绪）                                                                      | `requireAuth()` + `sendVerificationCode(purpose='PASSWORD')` 已实现；对应功能是 Diagram 编辑器 AccountPage 的密码管理，其 UI 端点调用错配是 B6 phone-bind 项的已知 P3                                                                                 |
| 5   | `POST /api/v1/auth/sms/bind-send`      | **C（未来功能）** | Diagram 编辑器 AccountPage 手机号绑定                             | **保留**（正确的 BIND purpose 端点——AccountPage.vue:108-111 调用错端点是 B6 登记的 phone-bind 修正项） | `requireAuth()` + `sendVerificationCode(purpose='BIND')` 已实现。**phone-bind 的正确修法是让 AccountPage 调用本端点而非改服务端**（已在 Deferred Backlog 登记为 v0.14 或 B9 补齐项）                                                                  |

## 最终计数

```
UNEXPLAINED ORPHAN ROUTES: 0
  D（废弃但保留有据）: 1（/system/info——服务端自描述信息端点）
  E（设计冗余有据）:   1（/admin/projects——ADR-022 兼容别名）
  C（未来已需）:       3（logout-all / password/send-code / sms/bind-send——安全/密码/绑定 API 就绪，UI 侧为已知 P3/v0.14 项）
  删除:               0（全部有保留依据）
  假 UI 按钮:          0（不为孤立路由造无意义前端消费）
```
