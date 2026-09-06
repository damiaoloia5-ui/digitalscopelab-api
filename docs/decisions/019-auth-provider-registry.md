# ADR-019：认证 Provider 注册表与生产守卫（补录）

日期：2026-09-06 ｜ 状态：已接受（补录；实现于 R2，commit `b83a4dd`）

> **补录说明**：本决策在 R2 阶段已实现并落地，但当时的 ADR（历史编号 009）
> 从未撰写（编号缺口见 `docs/decisions/README.md`）。本文按**当前实现**补写，
> 不是历史恢复；代码注释中的「ADR-009」引用已改为指向本篇。

## 背景

认证体系支持短信 / 微信 / 邮箱三类登录渠道，每类渠道存在「本地 Mock、
真实供应商、显式关闭」三种可能形态。若 Provider 选择散落在各业务分支里，
会出现两类事故：生产环境静默运行 Mock 登录（伪装可用、安全空转），
或选择了真实供应商但凭据缺失导致运行时才失败。

## 决策

1. **集中注册表**：`apps/api-server/src/modules/auth/providers/registry.ts`
   是渠道装配的唯一位置。环境变量
   `SMS_PROVIDER / WECHAT_PROVIDER / EMAIL_PROVIDER ∈ {mock, tencent, wechat, disabled}`
   决定各渠道的选择。
2. **默认值按环境分级**：development/test 默认 mock；staging 默认 mock
   （显式配置，供早期联调）；production 默认 disabled。
3. **生产启动守卫（fail-fast）**：production 显式选择 mock → 启动失败；
   选择真实 provider 但缺少对应凭据（`SMS_TENCENT_*` / `WECHAT_APP_*`）→ 启动失败。
   不允许「看似开放实则不可用」的中间态进入生产。
4. **能力状态显式建模**：`ProviderCapabilityState ∈ {disabled, mock, configured,
unavailable}`。真实渠道未实现适配时状态为 `unavailable`（禁止伪装可用）；
   `/api/v1/auth/capabilities` 向前端暴露各渠道可用性，前端据此渲染/隐藏入口。
5. **凭据集中声明**：各 Provider 所需的环境变量在注册表的 `REQUIRED_CREDENTIALS`
   中集中定义，供启动守卫与 `.env.example` 对齐。

## 后果

- 新增登录渠道 = 在注册表登记选择项 + 凭据清单 + 守卫规则，业务路由不感知渠道差异。
- 生产环境的登录可用性在部署前即可被 `env` 校验判定，运行时不存在隐式降级。
- staging 联调需要 mock 时必须显式写 `*_PROVIDER=mock`，留下审计痕迹。
