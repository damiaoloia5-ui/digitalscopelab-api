# ADR-022：DigitalScope Admin 演进与产品接入方式

日期：2026-09-06 ｜ 状态：已接受（生态架构审计决策固化，2026-09-06 确认；
实施分阶段进行，见工作区 `ARCHITECTURE_AUDIT.md` §10）

## 背景

生态三项目（main / blog / platform）中只有本仓库拥有后端、数据库与认证。
现有 admin-web 经审计确认是「通用运营后台 + Diagram 只读统计」：登录、
用户、审计日志、站点配置、维护模式、系统监控均与 Diagram 领域无关。
独立仓库已各自预留接入缝：blog 的 `ContentRepository` 接口（UI 唯一数据出口）、
main 的 async `services/provider.ts`（config→API 迁移缝）。blog 仓库自身
决策（MASTER_PLAN D11）明确其永久不自建管理后台。

## 决策

1. **现有 admin-web 原地升级为 DigitalScope Admin**（不新建仓库、不新建项目）：
   通用能力（登录/用户/审计/配置/监控/统计框架）保留为公共后台层，
   Diagram 专属统计收进 `diagram` 模块；后续产品以「模块」为单位挂载
   （导航、路由、API 命名空间 `/api/v1/admin/<product>/*`、Prisma 模型分区）。
2. **Blog 接入方式：CMS/API + ContentRepository 适配**。Admin 侧新增 Blog
   内容模块（Post/Series/Project/Tag/Category/Media 等模型）；blog 仓库仅
   新增 ContentRepository 的 DB/API 适配器实现并切换出口，公开阅读端页面
   与渲染管线**不重写**。现有 `content/*.md` Markdown 保留，作为未来数据库
   初始化、开发 fallback 与备份的源。
3. **Main 接入方式：保持 Vue 3 + vite-ssg 静态架构不变**。后台内容发布通过
   受保护的 Publish/Webhook 流程触发重新构建（构建期拉取内容），**不改为
   运行时动态 CMS**；main 仓库侧唯一改动点是 `services/provider.ts` 的内部
   实现（本地 config → fetch CMS API）。
4. **跨仓库只走契约，不走代码**：产品间接缝为 HTTP API + 内容契约
   （Markdown+Frontmatter / 结构化 JSON），不跨仓库 import 或共享构建包。
5. 各阶段以「每阶段只动必要仓库、现有功能不回退、平台全门禁
   （format/lint/typecheck/test/build）」为纪律；大规模重构（admin-web
   模块化、数据库迁移、Blog 模块）均为独立阶段，先计划后实施。

## 后果

- admin-web 的演进是模块化重组而非重写；现有 6 页面与 `/api/v1/admin/*`
  行为在过渡期保持兼容。
- blog 仓库的 FixturesRepository 长期保留为离线回退路径，部署与开发不依赖
  Admin 上线进度。
- main 的「纯静态零请求」原则保留；内容更新的代价是构建发布（接受，
  由 Webhook 自动化摊薄）。
- 本 ADR 只锁定方向与边界；各实施阶段的详细计划在动工前另行输出。
