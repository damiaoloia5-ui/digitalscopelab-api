# 数据库设计

> SQLite + Prisma（`apps/api-server/prisma/`）。所有模型保持 PostgreSQL / MySQL 迁移友好：
> 枚举用 String + 应用层常量；JSON 用 TEXT + 边界 zod 校验；无级联删除；时间用 DateTime。
> **任何结构变更必须走 `prisma migrate dev` 生成 migration，禁止手工改库。**

## 演进记录

| Migration            | 阶段 | 内容                                             |
| -------------------- | ---- | ------------------------------------------------ |
| `20260905_init_auth` | P1   | User / AuthIdentity / Session / VerificationCode |

## 模型

### User — 账户主体（ADR-003）

| 字段                  | 类型            | 说明                                |
| --------------------- | --------------- | ----------------------------------- |
| id                    | String @id cuid |                                     |
| displayName           | String?         | 缺省 `用户+手机后4位`               |
| role                  | String          | `USER` / `ADMIN`（应用层 UserRole） |
| status                | String          | `ACTIVE` / `BANNED`                 |
| createdAt / updatedAt | DateTime        |                                     |

### AuthIdentity — 登录身份（N:1 User）

| 字段           | 类型      | 说明                                           |
| -------------- | --------- | ---------------------------------------------- |
| userId         | String    | 所属账户                                       |
| provider       | String    | `PHONE` / `WECHAT` / `EMAIL`                   |
| identifier     | String    | 手机号 / openid / 邮箱（原始值，展示一律脱敏） |
| credentialHash | String?   | 仅 PHONE：argon2id 密码哈希                    |
| verifiedAt     | DateTime? |                                                |

唯一约束 `(provider, identifier)`；索引 `userId`。

### Session — 服务端会话（ADR-005）

| 字段       | 类型           | 说明                                                      |
| ---------- | -------------- | --------------------------------------------------------- |
| tokenHash  | String @unique | sha256(原始 token)；原始 token 只存在于 HttpOnly Cookie   |
| userId     | String         |                                                           |
| expiresAt  | DateTime       | 30 天（SESSION_TTL_HOURS），滑动续期（剩余 < 一半时刷新） |
| lastSeenAt | DateTime       |                                                           |

### VerificationCode — 验证码

| 字段       | 类型      | 说明                                    |
| ---------- | --------- | --------------------------------------- |
| channel    | String    | `SMS` / `EMAIL`                         |
| target     | String    | 手机号 / 邮箱                           |
| purpose    | String    | `LOGIN` / `PASSWORD` / `BIND`           |
| codeHash   | String    | sha256(channel:target:code:AUTH_PEPPER) |
| requestIp  | String?   | IP 级滥用统计                           |
| expiresAt  | DateTime  | 5 分钟                                  |
| consumedAt | DateTime? | 一次性消费标记                          |
| attempts   | Int       | 错误尝试计数（上限 5）                  |

索引 `(channel, target, purpose, createdAt)`、`(requestIp, createdAt)`。

## 变更流程

1. 修改 `schema.prisma`
2. `pnpm db:migrate:dev`（生成并应用 migration，测试库由 test global-setup 自动同步）
3. 更新本文件与受影响代码，补测试
4. Staging/Production 部署时执行 `pnpm db:migrate`（`prisma migrate deploy`）

## 未来模型（已规划，未实现）

- P9：Project（userId, name, deletedAt 软删）、Diagram（projectId, type, title, document TEXT, version）
- P10：SiteConfig（kv）、AdminActionLog
- P11：AnalyticsEvent（type, props TEXT, userId?, createdAt + 索引）
