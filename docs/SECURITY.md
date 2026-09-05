# 安全基线（P0）

描述当前已落地的安全能力与既定策略。P0 没有登录态与支付，重点在传输、注入面、信息泄露与配置管理。

## 已落地

### 传输与请求层（apps/api-server）

| 能力         | 实现                                                                                 |
| ------------ | ------------------------------------------------------------------------------------ |
| 安全响应头   | Helmet 默认策略（X-Content-Type-Options、X-Frame-Options 等），并禁用 `x-powered-by` |
| CORS 白名单  | 仅 `CORS_ORIGINS` 显式声明的来源；staging / production 未配置即拒绝启动；禁止通配符  |
| 全局限流     | express-rate-limit，`Retry-After` + 统一 429 结构；阈值环境变量可调                  |
| 请求体限制   | 仅 JSON、默认 1mb（`BODY_LIMIT`）                                                    |
| 输入校验框架 | zod + `validate` 中间件（body/query/params 声明式校验，字段级错误）                  |
| 请求 ID      | 服务端生成或复用合法客户端 ID，日志全链路可追踪                                      |
| 反向代理     | `TRUST_PROXY=true` 时正确解析 `X-Forwarded-*`（限流按真实 IP）                       |

### 信息泄露防护

- 统一错误处理：非暴露错误（5xx 内部错误）对客户端只返回通用提示；堆栈仅 development 的 `details` 中出现；原始错误完整进服务端日志
- 健康检查只报告数据库 up/down，不暴露连接串、路径、主机名
- 日志脱敏：`redactSensitive` 掩码 password / token / authorization / cookie / secret / phone 等键（含嵌套对象与数组），URL 查询参数同样处理
- 堆栈日志：默认仅开发环境；staging 排障可通过 `STACK_IN_LOGS=true` 临时开启

### 配置与密钥管理

- 所有 Secret 来自环境变量；`.env*` 全部 gitignore（仅提交 `.env.example` 模板）
- 启动时 zod 校验关键变量，staging / production 缺失即启动失败（fail-fast）
- 管理后台前端默认 `noindex, nofollow`

### 进程

- 优雅退出（SIGINT/SIGTERM → 关 HTTP → 断开数据库），避免请求被硬切断
- `uncaughtException` 记录后退出，交由 PM2 拉起

## 既定策略（随对应阶段落地）

| 事项        | 计划                                                                            |
| ----------- | ------------------------------------------------------------------------------- |
| HTTPS       | Nginx 终结 TLS（deploy/nginx 参考），80 → 443 强制跳转；Node 侧不直接暴露公网   |
| Cookie      | P1 引入登录态时：HttpOnly + Secure + SameSite=Lax，配合 CORS 白名单 credentials |
| 会话 / 令牌 | P1 设计（签名 Cookie 或短期 JWT + 刷新），令牌不落 URL 与日志                   |
| 审计        | admin-web 审计日志模块（后续阶段）                                              |
| 依赖安全    | 发布前 `pnpm audit`；锁定 pnpm-lock.yaml                                        |

## 禁止事项

- 禁止在代码、日志、错误响应中出现数据库连接串、Secret、内部路径
- 禁止任何环境使用 `origin: '*'`
- 禁止把 stack trace 返回给生产客户端
- 禁止提交真实 `.env` / `.env.staging` / `.env.production`
