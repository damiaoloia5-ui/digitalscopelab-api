# ADR-018：One Artifact + 运行时公共配置

日期：2026-09-06 ｜ 状态：已接受（G1）

## 背景

v0.12.0 的三前端生产构建把 https://api.digitalscopelab.com 写死进 JS bundle。
部署模型要求同一 Release 工件先上 Staging 验收再 Promote 生产——若 Staging 有独立
API 域名，Staging 前端会继续请求生产 API（不可接受）。

## 决策

**One Artifact + Runtime Config**（而非同 Tag 双构建）：

1. 每个前端 `public/config.js` 定义 `window.__DIGITALSCOPE_CONFIG__`
   `{ environment, apiBaseUrl, siteUrl }`——只允许 PUBLIC 值，禁止任何 Secret。
2. `index.html` 在 module 脚本前加载 `/config.js`；`resolvePublicConfig` 读取顺序：
   运行时 config.js > 构建期 Vite env（开发回退）。Main/Diagram/Admin/Analytics
   全部经同一来源（analyticsEndpoint 由 apiBaseUrl 派生）。
3. 工件内每个站点带两份配置：
   - `config.js`：Production 值（工件默认即生产形态）；
   - `config.staging.js`：Staging 模板（`<STAGING_API_ORIGIN>` 等占位符，
     environment: 'staging'）。
     Staging 部署 = 用替换后的 staging 配置覆盖 config.js（服务器侧一步 cp/sed）；
     Promote 生产 = 保持 config.js 原样。字节级同一静态工件。
4. 自动校验：`verify-release-config.mjs`——Production 配置必须含生产 API 且
   environment=production；Staging 模板不得引用任何生产域名且 environment=staging。
   `verify-production-build` 的生产 API 断言对象从 bundle 改为 dist/config.js。
5. `environment === 'staging'` 时三站 Header 显示轻量 STAGING 标识（防测试人员
   误认生产；production 不显示）。不做环境管理系统。
6. CORS/Cookie：Staging 用 Staging Origins（.env 层，禁止 `*`）；Cookie 策略沿用
   正式配置，不为 Staging 降级 Secure。

## 后果

- Staging 测的与生产上的是同一份静态字节，配置切换是一步文件覆盖。
- 构建期 env 回退保留（开发体验不变），但生产地址的"事实来源"是 config.js。
