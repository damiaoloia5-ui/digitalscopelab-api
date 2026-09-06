# ADR-024：Main CMS 与受保护发布链（Publish → Snapshot → Webhook → SSG Rebuild）

日期：2026-09-06 ｜ 状态：已接受（Ecosystem v1 / Phase 4 实施）

## 背景

Main 是纯静态 SSG 品牌总站（apex，ADR-020），必须保持零运行时请求。
后台内容管理需要覆盖产品矩阵/工具/更新日志，且「只有 Publish 才触发
正式发布」；CMS 故障不得阻断站点构建，构建失败不得覆盖生产版本。

## 决策

1. **schema 所有权在 platform**（与 Blog 相反）：main 仓库无后端，
   `prisma-main/schema.prisma`（MySQL `dsl_main`）由本仓拥有 schema、
   迁移与写入；main 仅经构建期 API 消费。
2. **工作表即草稿 + 单一已发布快照**：MainService/MainToolGroup/
   MainTool/MainUpdate 为工作表；Publish 时全量不变式校验（复刻 main
   config.spec.ts：URL 生态子域白名单、枚举、双语非空、featured 1-3、
   外键）→ 写入 MainPublishedSnapshot（单行 bundle）→ 触发 Webhook →
   记录 MainPublishRecord（PUBLISHING/PUBLISHED/FAILED）。
3. **品牌名与技术标签不本地化**（与 main 站类型定义一致）：
   ServiceItem.name / ToolItem.name 为纯字符串；tagline/description/
   highlights 为 LocalizedText。CMS 侧强制双语非空。
4. **构建期快照读取**：`GET /api/v1/cms/main/published`（X-CMS-Token
   令牌鉴权；staging/production 拒绝默认令牌）。main 的 provider 以
   MAIN_CONTENT_SOURCE=cms 在构建期拉取整包；**失败或为空时回退本地
   config 并告警**——已发布静态版本持续在线，CMS 故障不阻断构建。
5. **Webhook 安全**：HMAC-SHA256 签名头（密钥仅环境变量）；10s 超时；
   非 2xx 响应记录 FAILED 并向管理员报错（快照已更新但重建未触发）。
6. **内容交换格式**：main 仓 `scripts/export-content.mjs` 导出全字段
   JSON 作为初始导入源（与 Markdown 之于 Blog 同构的备份/导入角色）；
   种子导入后以「cms 模式与 local 模式构建产物逐页一致」验收
   （Phase 4 实测：11 静态页字节级一致，回退路径一致）。

## 后果

- 保存草稿零副作用；只有 Publish 影响公网（经重建）。
- 静态 symlink 部署模型天然满足「构建失败不覆盖生产版本」。
- 未来新增内容类型（公告、关于页）扩展 bundle 字段 + 不变式即可。
