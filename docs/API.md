# API 规范

统一 API 服务（`apps/api-server`）的接口契约。基础路径 `/api/v1`，健康检查额外暴露于根路径 `/health`。

## 响应结构

所有接口（含错误）都返回统一信封，类型定义见 `packages/types/src/index.ts`。

成功：

```json
{ "success": true, "data": {}, "message": null }
```

失败：

```json
{ "success": false, "data": null, "error": { "code": "ERROR_CODE", "message": "可读错误信息" } }
```

`error.details` 可选，仅承载结构化补充信息（如字段级校验错误）；生产环境不包含堆栈与内部路径。

## 错误码

| code                   | HTTP | 语义                                            |
| ---------------------- | ---- | ----------------------------------------------- |
| `VALIDATION_ERROR`     | 400  | 请求参数校验失败（details.fields 为字段级错误） |
| `AUTHENTICATION_ERROR` | 401  | 未登录或凭证失效（P1 启用）                     |
| `AUTHORIZATION_ERROR`  | 403  | 无权限（P1 启用）                               |
| `NOT_FOUND`            | 404  | 资源或路由不存在                                |
| `CONFLICT`             | 409  | 资源状态冲突                                    |
| `RATE_LIMITED`         | 429  | 触发限流，附带 `Retry-After` 头                 |
| `SERVICE_UNAVAILABLE`  | 503  | 依赖不可用（如数据库连接失败）                  |
| `INTERNAL_ERROR`       | 500  | 服务器内部错误（原始信息只进日志）              |

## 请求 ID

- 每个请求获得唯一 `X-Request-Id` 响应头；
- 客户端可传入 `x-request-id`（8-64 位 `[A-Za-z0-9_.-]`）复用自己的标识，非法格式会被忽略并重新生成；
- 服务端日志全链路携带 requestId，可用于一次请求的完整追踪。

## 当前接口

| 方法 | 路径                          | 说明                                                            |
| ---- | ----------------------------- | --------------------------------------------------------------- |
| GET  | `/health`                     | 存活探针（根路径，供 Nginx/LB）                                 |
| GET  | `/health/ready`               | 就绪探针（含数据库 SELECT 1 检查，失败 503）                    |
| GET  | `/api/v1`                     | API 索引：名称、版本、环境、端点清单                            |
| GET  | `/api/v1/health`              | 同 `/health`（版本化路径）                                      |
| GET  | `/api/v1/health/ready`        | 同 `/health/ready`（版本化路径）                                |
| GET  | `/api/v1/system/info`         | 系统信息：服务名、版本、环境、Node 版本、uptime                 |
| POST | `/api/v1/auth/sms/send`       | 发送短信登录验证码（body: phone）                               |
| POST | `/api/v1/auth/sms/login`      | 手机验证码登录，未注册自动建户（body: phone, code）             |
| POST | `/api/v1/auth/password/login` | 手机号密码登录（body: phone, password）                         |
| PUT  | `/api/v1/auth/password`       | 设置/修改密码（需登录；首设需 smsCode，改密需 currentPassword） |
| GET  | `/api/v1/auth/me`             | 当前用户与身份列表（需登录，标识脱敏）                          |
| POST | `/api/v1/auth/logout`         | 退出登录并销毁会话（需登录）                                    |

### 认证说明（P1）

- 会话 Cookie `dsl_session`：HttpOnly + Secure(staging/production) + SameSite=Lax + Path=/，30 天滑动续期
- 认证端点叠加独立限流（`AUTH_RATE_LIMIT_*`，默认 20 次/分钟）
- 验证码策略：6 位数字、5 分钟有效、一次性、单码最多 5 次尝试、同目标 60s 冷却 / 24h 上限 10 条、同 IP 1h 上限 20 条
- 密码登录暴力破解防护：同手机号连续失败 5 次锁定 15 分钟
- 错误文案刻意宽泛（避免账号枚举）；登录/登出等关键事件写日志（不含明文手机号）
- development 环境的 `sms/send` 返回 `devCode` 便于本地联调（Mock 渠道）
- 云端项目/图表：严格所有权——非本人资源一律 404（不泄露存在性）；文档在 API 边界经 diagram-core 反序列化校验（迁移 + 结构），非法结构 400
- /admin/*：requireAdmin（普通用户 403、匿名 401）；展示一律脱敏；封禁即吊销全部会话并写审计日志
- 微信扫码当前为 **Mock Provider**（票据存内存、模拟确认端点仅在非生产环境挂载）；接入真实微信开放平台后替换 Provider，不改路由契约

### 响应示例

`GET /api/v1/health`：

```json
{
  "success": true,
  "data": {
    "status": "ok",
    "service": "api-server",
    "version": "0.1.0",
    "environment": "development",
    "timestamp": "2026-09-05T08:00:00.000Z",
    "uptimeSeconds": 128
  },
  "message": null
}
```

`GET /api/v1/system/info`：

```json
{
  "success": true,
  "data": {
    "service": "api-server",
    "version": "0.1.0",
    "environment": "development",
    "nodeVersion": "v20.11.0",
    "uptimeSeconds": 128
  },
  "message": null
}
```

## 通用行为

- **限流**：全局限流，窗口与阈值由 `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` 控制（默认 60s / 300 次），超限返回 429 + `Retry-After`
- **CORS**：仅允许 `CORS_ORIGINS` 白名单来源；staging / production 未配置白名单时服务拒绝启动
- **请求体**：仅接受 `application/json`，上限 `BODY_LIMIT`（默认 3mb；三层链 Nginx 3m ≥ Express 3mb ≥ 业务文档 2MiB）
- **安全头**：Helmet 默认策略（含 `X-Content-Type-Options`、HSTS 前置配置等）

## 扩展约定

后续业务接口（`/api/v1/auth`、`/api/v1/users`、`/api/v1/projects`、`/api/v1/diagrams` …）：

1. 在 `apps/api-server/src/routes/` 新建 `xxx.routes.ts` 并挂载到 `/api/v1`
2. 响应一律通过 `sendSuccess` / `sendFailure` 构造，错误一律抛 `AppError` 子类
3. 输入一律通过 `validate({ body / query / params })` 声明 zod Schema
4. 更新本文档与 `GET /api/v1` 的端点索引
