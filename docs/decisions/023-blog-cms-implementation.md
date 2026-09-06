# ADR-023：Blog CMS 落地形态（MySQL + 镜像 Schema + 双源一致）

日期：2026-09-06 ｜ 状态：已接受（Ecosystem v1 / Phase 3 实施）

## 背景

ADR-022 确定 Blog 经 CMS/API + ContentRepository 适配接入统一后台。
落地时需要回答三个问题：数据库引擎与所有权、写侧客户端如何在
platform 内复用 blog 的领域模型、以及如何证明「DB 数据源不改变
公开端任何输出」。

## 决策

1. **MySQL `dsl_blog`**（ADR-021 长期方向的第一个落地库）。schema 与
   迁移所有权归 blog 仓库（`prisma/schema.prisma` 由蓝图转正，
   含 locale 与 PostTag.order 增量）；生产部署在 blog 侧执行
   `prisma migrate deploy`。
2. **platform 侧受控镜像**：`apps/api-server/prisma-blog/schema.prisma`
   是 blog schema 的镜像，仅 generate 写侧客户端（输出至
   `node_modules/@prisma-blog/client`，tsup external 同主客户端策略），
   **不产生第二套迁移**。模型变更流程：先改 blog 侧 → 再同步镜像。
3. **读写分离**：Admin（api-server）写、Blog（Next.js 服务端）用自己的
   Prisma Client 只读同一库（PUBLISHED + locale=zh-CN）——即 blog 仓库
   ADMIN_INTEGRATION 中的方案 D。
4. **双源一致性是验收硬门槛**：Blog 公开端派生逻辑（详情/系列/归档/
   搜索）抽取为共享 `store.ts`，markdown 与 DB 两种数据源共用；
   发布前以「markdown 模式与 db 模式构建产物归一化后逐页一致」验证
   （Phase 3 实测：47 静态页 + rss.xml + sitemap.xml 全部一致）。
5. **Markdown 永久保留**：content/ 目录继续作为初始导入源、开发
   fallback（CONTENT_SOURCE=markdown 默认）与 Git 内容备份；
   幂等导入工具 `npm run import:markdown`（重复执行不改写
   status/publishedAt）。

## 后果

- 新增图种无关的内容字段只需 blog 侧一次迁移 + 镜像同步，无双写。
- 公开端构建仍为纯 SSG（dynamicParams=false）；内容更新随构建传播，
  发布→重建的触发链与 Main 共用 Phase 4 的 Webhook 基建。
- 标签顺序等作者意图字段必须显式建模（PostTag.order），不能依赖
  数据库隐式顺序——双源对比会立即暴露此类偏差。
