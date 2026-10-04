# 安全基线（P0）

> **ADR-026 拆分后（2026-09-07）**：本文安全面描述对本仓（统一 API：认证/会话/CORS/
> 限流/ORM/上传/Webhook/CMS 令牌）即当前事实；前端安全面表述见 diagram / admin 各仓。

描述当前已落地的安全能力与既定策略。P0 没有登录态与支付，重点在传输、注入面、信息泄露与配置管理。

## 已落地

### 传输与请求层（apps/api-server）

| 能力         | 实现                                                                                 |
| ------------ | ------------------------------------------------------------------------------------ |
| 安全响应头   | Helmet 默认策略（X-Content-Type-Options、X-Frame-Options 等），并禁用 `x-powered-by` |
| CORS 白名单  | 仅 `CORS_ORIGINS` 显式声明的来源；staging / production 未配置即拒绝启动；禁止通配符  |
| 全局限流     | express-rate-limit，`Retry-After` + 统一 429 结构；阈值环境变量可调                  |
| 请求体限制   | 仅 JSON、默认 3mb（`BODY_LIMIT`；Nginx 3m ≥ Express 3mb ≥ 业务文档 2MiB）            |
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

### 认证（P1 已落地；AUTH-V2 一期批1-5 扩充）

- 密码：argon2id（m=19456 KiB, t=2, p=1，@node-rs/argon2），USERNAME 与 PHONE 身份均可持有密码；规则 8-128 位含字母与数字
- 验证码：sha256(channel:target:code:AUTH_PEPPER) 哈希存储；5 分钟过期；一次性消费；单码 5 次尝试上限；同目标 60s 冷却、24h 10 条上限；同 IP 1h 20 条上限；AUTH_PEPPER 在 staging/production 必须为 16+ 位真实随机值（缺省开发值会被拒绝启动）。用途（purpose）：LOGIN（登录即注册）/ PASSWORD（首设）/ BIND（绑定）/ RESET（忘记密码重置，C1）/ DEVICE（后台陌生设备二次验证，A5）
- 会话：服务端 Session 表（可撤销、可登出）+ HttpOnly Cookie（SameSite=Lax，staging/production 加 Secure；跨子域同站请求携带、跨站请求阻断，天然缓解 CSRF）
- 暴力破解（AUTH-V2 A2）：密码登录连续失败 3 次 → 强制图形验证码（自研 SVG 挑战：CSPRNG 答案、sha256+PEPPER 落库、一次性、单挑战 3 次尝试、3 分钟有效、IP 小时 30 次）；连续失败 10 次 → 锁定 15 分钟（持久化计数 + 指数退避封顶 24h；账号 + IP 双维度）
- 图形验证码：失败响应 details.captchaRequired 驱动前端拉取挑战；dev/test 由 devAnswer 联调（同 pickDevCode 模式）
- 后台陌生设备二次验证（AUTH-V2 A5/C1）：scope=admin 登录时设备不受信且已绑邮箱 → 401 deviceChallenge + DEVICE 用途邮箱码 → device-verify 通过后登记受信设备（90 天信任期、每用户 5 台、Cookie dsl_device 存随机令牌哈希）；未绑邮箱管理员诚实降级放行（防自锁，留审计日志）
- 忘记密码（AUTH-V2 C1）：forgot 按用户名恒 200 通用文案（存在性防护；目标级冷却错误吞掉）；reset 凭 RESET 邮箱码替换密码并吊销全部会话
- 邮箱渠道（AUTH-V2 B1）：EMAIL_PROVIDER=resend（Resend REST；RESEND_API_KEY/RESEND_FROM 凭据，ADR-019 生产守卫：缺凭据启动失败）；mock 仅限非生产
- GitHub OAuth（AUTH-V2 B2）：state=HMAC 签名票据 Cookie（15 分钟、一次性 nonce、URL+Cookie 双持）；回调换 token 后建 GITHUB 身份（identifier=平台用户 ID，无本地密码）；scope 与凭据 GITHUB_CLIENT_ID/SECRET
- 隐私：手机号在日志、API 响应、身份列表中一律 `138****5678` 脱敏；邮箱同理
- 微信 Mock：模拟确认端点 `/auth/wechat/mock/confirm` 仅在 Provider 为 Mock 且非生产环境挂载；Mock 确认生成全新 openid，无法冒充既有身份；微信取票/轮询端点豁免认证限流（随机票据 + 只读，仍受全局限流）

### 运行时防护（P12 已落地）

- 维护模式：SiteConfig 开关，30s 缓存，业务 503 / 管理端点与健康检查豁免
- Origin 纵深校验：状态变更请求携带的 Origin 必须在 CORS 白名单（SameSite=Lax 之上的双保险）
- 运维：备份（在线快照+gzip+轮转）、恢复演练脚本、健康监控脚本、生产 RUNBOOK、Staging 冒烟脚本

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
