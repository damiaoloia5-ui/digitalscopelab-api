# ADR-003: 认证身份模型（Account vs Identity）

日期：2026-09-05（计划）· 状态：已接受（实现见 Phase 1/2）

## 背景

中国用户常用认证方式：手机验证码、手机密码、微信扫码；邮箱作为辅助身份。若按登录方式分表或分用户类型，同一人换登录方式会产生孤立账户。

## 决策

- `User` 是唯一账户主体（displayName、role、status）。
- `AuthIdentity`（provider: PHONE | WECHAT | EMAIL，identifier，credentialHash?）N:1 挂在 User 下，`(provider, identifier)` 唯一。
- 验证码首次登录手机号 → 自动创建 User + PHONE Identity；微信首登 → 自动创建 User + WECHAT Identity；绑定流程（需已登录 + 验证新身份）把手机/微信/邮箱合并进同一账户。
- 密码只属于 PHONE Identity 的 credential 字段（手机+密码登录）；邮箱/微信不设密码。
- 解绑保护：至少保留一个可用登录身份。

## 后果

- 账户合并天然支持；手机号换绑 = Identity 记录替换；登录方式互不影响。
