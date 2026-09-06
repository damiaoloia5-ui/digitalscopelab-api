# 开发日志（DEVLOG）

> 每完成一个阶段追加一条记录。不删除历史。

---

## 2026-09-05 · P0 — 工程初始化与平台基础设施

- **主要完成**：pnpm Monorepo（4 app + 5 包）；统一 API（信封/错误体系/请求 ID/日志脱敏/Helmet/CORS/限流/环境校验/优雅退出/健康检查）；Prisma+SQLite 基础（空 Schema）；三前端骨架；ESLint/Prettier/Vitest（55 测试）；五篇文档 + deploy 参考。
- **架构/数据库变化**：初始仓库；无业务表。
- **新增依赖**：全部 P0 基线依赖。
- **测试结果**：lint 0 错误；typecheck 9 包通过；55/55；4 app 构建成功；生产构建实测 /health、/ready、404、限流 429、fail-fast 全通过。
- **遗留**：Windows 无法真实触发 SIGTERM（单测覆盖）；无 CI；工具链有更新大版本。
- **Commit**：`4034d66`

## 2026-09-05 · 全仓审查（STEP 1）

- **结论**：P0 基线全绿（lint/typecheck/55 测试/4 构建/工作区干净）；文档与代码一致；未发现返工级架构缺陷或安全漏洞。
- **发现**：A1 前端缺 API 集成通道（无 vite proxy/API base）；A2 缺 `pnpm verify` 门禁；A3 缺 DATABASE.md（P1 建）；A4 无 CI/pre-commit；A5 限流为内存态（单进程可接受）；A6 工具链大版本升级 Backlog。
- **决定**：设立 Phase 0.5 处理 A1/A2；制定 PROJECT_PLAN v1.0（13 个阶段）；新增 ADR-001~006。

## 2026-09-05 · 计划书与决策记录（STEP 2）

- 新增 `docs/PROJECT_PLAN.md`（阶段 0.5–13、DoD、执行循环、Backlog）。
- 新增 `docs/DEVLOG.md`（本文件）与 `docs/decisions/ADR-001..006`。

## 2026-09-05 · Phase 0.5 — Foundation Hardening

- **主要完成**：三个前端 Vite dev 代理（/api、/health → 3000）打通前后端同源开发通道；`VITE_API_BASE_URL` 约定（默认同源空串）；根 `pnpm verify` 一键门禁；DEVELOPMENT.md 同步。
- **架构/数据库变化**：无后端变化。
- **测试结果**：`pnpm verify` 全绿（format 0 / lint 0 / typecheck 9 包 / 55 测试 / 4 构建）。
- **遗留**：无。
- **Commit**：见 git log（chore(p0.5)）。

## 2026-09-05 · 产品方向输入吸收（计划 v1.1）

- **输入**：产品定位（个人开发者商业产品矩阵）、主站=产品中心、生态共享原则、Diagram 差异化（任务导向生成而非空白画布、布局质量是产品力）、首版九级优先级、SEO 即获客、商业飞轮与漏斗指标。
- **对既有计划的审查结论**：方向一致，无需推翻；补强 5 处——平台定位与生态共享原则（架构原则 9/10/11）、任务导向工作台入口与 SEO URL（P5）、漏斗导向事件设计（P11）、首版优先级章节（3.5）、Backlog 扩充（Tools/status/account 独立域/更多图类型/商业化能力）。
- **对 P0 工程的影响**：无返工。现有 monorepo/统一 API/共享包结构与生态共享原则天然一致。

## 2026-09-05 · Phase 1 — 账户领域模型与会话认证

- **主要完成**：Prisma 四模型（User/AuthIdentity/Session/VerificationCode）+ 首个 migration `init_auth`；SmsProvider 接口 + Mock（脱敏日志、发件箱、devCode 仅 development 回显）；验证码全策略（哈希存储/5min/一次性/5 次尝试/60s 冷却/目标 24h 10 条/IP 1h 20 条）；argon2id 密码（首设需短信码、改密需当前密码）；服务端会话 + HttpOnly SameSite=Lax Cookie 滑动续期；LoginGuard 暴力破解锁定；auth 六端点 + requireAuth/requireAdmin；packages/api-client（信封解包/错误归一/Cookie）；packages/ui 新增 DsDialog/DsInput；diagram-web 登录对话框（短信/密码 Tab、60s 倒计时）+ 用户菜单 + Pinia 用户 store。
- **架构/数据库变化**：新增 src/modules/auth 领域模块；DATABASE.md 建立；AUTH_PEPPER/SESSION_TTL_HOURS/AUTH_RATE_LIMIT_* 环境变量（生产胡椒强校验）。
- **新增依赖**：@node-rs/argon2、pinia、@digitalscopelab/api-client（workspace）。
- **测试结果**：verify 全绿（format/lint/typecheck/89 测试/4 构建）；运行时实测：devCode 登录→自动建户→Cookie 属性→/me 脱敏→登出失效→日志无明文手机号。
- **调试记录**：修复测试文件并行写同一 SQLite 的污染（fileParallelism: false）；发现并修复验证码 createdAt 走真实时钟导致注入时钟下的 IP 限额统计失效的问题（显式写入 now）。
- **遗留**：账户中心页面与微信/邮箱身份（P2）；LoginGuard 持久化（P12 复核）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 2 — 身份绑定与微信/邮箱 Provider 抽象

- **主要完成**：WechatProvider（Mock 票据流：取票→确认→轮询换 openid，5 分钟 TTL，内存存储）；EmailProvider Mock；微信登录/绑定双模式端点；身份绑定（PHONE/EMAIL，BIND 用途验证码）与解绑（至少保留一个可登录身份保护）；资料更新（昵称）；diagram-web 登录对话框微信 Tab（Mock 徽标 + 模拟扫码 + 轮询）与账号中心页（资料/身份/密码三分区）。
- **架构/数据库变化**：无新表（复用 AuthIdentity/VerificationCode）；wechat.provider.ts + auth.service 扩展；`/auth/sms/send` 支持 purpose 参数。
- **新增依赖**：无。
- **测试结果**：verify 全绿（101 测试 / 4 构建）；**浏览器实测**：微信 Mock 登录全链路（QR→确认→轮询→会话→顶栏用户态）、账号中心渲染、身份脱敏展示（mock****05）。
- **浏览器验收发现并修复的真实缺陷**：微信轮询 1.5s 与认证端点 20 次/分钟限流冲突导致 429——将取票/轮询端点豁免认证限流（随机票据 + 只读，仍受全局限流），凭据类端点保留严格限流。
- **遗留**：视觉微调（muted 文本对比度、解绑入口辨识度）记 Backlog；真实微信/短信/邮件 Provider 待 Credentials。
- **Commit**：见 git log。

## 2026-09-05 · Phase 3 — SQL Parser（MySQL DDL）

- **主要完成**：diagram-core `src/sql/` 四模块——词法分析（反引号标识符/转义字符串/三种注释/科学计数法/行列定位）、递归下降解析器（列定义全特性：类型含 UNSIGNED/ENUM/SET/DECIMAL(m,s)、NOT NULL/DEFAULT/CURRENT_TIMESTAMP(n)/AUTO_INCREMENT/COMMENT/GENERATED AS/COLLATE；表级 PRIMARY KEY/UNIQUE/INDEX/FULLTEXT/CONSTRAINT FOREIGN KEY 含 ON DELETE/UPDATE 全部五种动作、索引前缀与排序；IF NOT EXISTS、库名前缀、表选项含 COMMENT 捕获；非 CREATE TABLE 语句跳过记 issue、坏语句错误恢复继续解析）；ER 中间模型（PK/UNIQUE 标记归一、表级+列级 FK 统一为关系、单列 FK 回填字段指向、悬空引用策略化、类型规范化显示）。
- **架构/数据库变化**：无后端变化；diagram-core 新增 29 项测试（真实课设四表样例、错误恢复、边界）。
- **新增依赖**：无运行时依赖。
- **测试结果**：verify 全绿（130 测试 / 4 构建）。
- **调试记录**：修复 5 个真实解析缺陷——SET NULL/SET DEFAULT 分支 token 消费错位、IF NOT EXISTS 未消费 IF、科学计数法符号丢失、表选项循环吞掉下一条语句（skipSemis 越权）、非 CREATE 分支双重复原吃掉后续语句。
- **遗留**：PostgreSQL 等其他方言（Parser 按方言分发预留）；多列 UNIQUE 在字段级仅标记单列。
- **Commit**：见 git log。

## 2026-09-05 · Phase 4 — DiagramDocument 领域模型 v1

- **主要完成**：`packages/diagram-core/src/document/`——v1 类型（version/type/nodes/edges/viewport/settings/metadata，ER 实体节点与关系边，开放判别字段为未来图类型预留）；zod schema（跨集合结构校验：节点/字段 id 唯一、边引用存在性）；版本迁移注册表（v1 恒等、缺 version/超前版本可读报错）；`erModelToDocument`（稳定 id 生成与重名去重、网格初始位置、关系端点解析、字段外键指向回填、自引用支持）；命令栈（纯函数式 apply/revert，11 个命令工厂：移动/布局批量/重命名/字段增改删/节点增删（连带边）/关系增删/视口/文档名）。
- **架构/数据库变化**：diagram-core 新增 zod 运行时依赖（文档边界校验）。
- **测试结果**：26 项新测试（schema 校验/迁移/序列化往返/转换/命令栈不可变性与 undo-redo 一致性）；verify 全绿（156 测试 / 4 构建）。
- **遗留**：无。
- **Commit**：见 git log。

## 2026-09-05 · Phase 5 — ER 渲染器与游客工作台

- **主要完成**：自研 SVG 渲染（ADR-004）——确定性节点度量（measure.ts，渲染与布局共用）、ER 实体节点组件（表头注释/字段行/PK·FK·UQ 徽标/必填加粗/悬停完整提示）、关系边组件（字段行锚定正交路由、同节点对错峰、自引用环路、鸦脚+单刻线基数标记、悬停高亮）；ErCanvas（光标中心缩放/空白·空格·中键平移/节点选中联动关联边高亮/工具条/空态/ResizeObserver 自适应）；Pinia editor store（生成/视口/fit）；**游客工作台** `/sql-to-er-diagram`（SQL 输入+示例填充+解析错误行列提示+统计徽标+面板折叠）；**任务导向首页**（SQL→ER 可用 + 三个规划中入口卡片）；DiagramLayout 全幅模式与工作台导航；路由 meta.description 动态注入（SEO 基础）。
- **架构/数据库变化**：无后端变化；无新增依赖。
- **浏览器实测**（记录于会话）：任务入口渲染、示例→生成（4 实体/3 关系/PK 徽标/中文注释）、自动 fit 57%、缩放 +→68%、节点选中联动 2 边高亮、错误提示（第 1 行第 1 列 INSERT 跳过 + ??? 报错）；两轮视觉评审（4/5→8.5/10），修复：节点最大宽度 470、类型列配额 0.42 + 对比度、连线加深加粗、鸦脚加大、字段行 tooltip。
- **遗留**：编辑交互与草稿（P6）、自动布局（P7，当前网格初始位有连边穿越）、导出（P8）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 6 — 编辑器交互与本地草稿

- **主要完成**：节点拖拽（pointer 事件 + 预览位移 + 网格吸附 + 提交为 moveNodeCommand）；属性面板（表名/注释编辑、字段增删改、PK/UQ/NULL 切换、删除实体）；core 新增 `createRemoveFieldCascadeCommand`（删字段级联清理关系边与外键指针，快照式可撤销；最后一个字段保护）；快捷键（Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / Delete 删选中 / 空格平移）；工具栏撤销重做按钮；IndexedDB 草稿服务（原生封装）+ 1.5s 节流自动保存 + 刷新恢复横幅（恢复/忽略）+ 初始化期自动保存抑制（防覆盖）+ beforeunload 提醒。
- **架构/数据库变化**：无后端变化；无新增依赖。
- **浏览器实测**：改名→工具栏撤销→重做全链路；字段 3→4→3→撤销恢复 3；刷新后草稿横幅出现（含保存时间）、恢复后 4 实体/3 关系/自动 fit 57%；IndexedDB 内容核验（documentJson/revision）。
- **调试记录**：发现并修复草稿初始化时序缺陷（自动保存可能用空文档覆盖已存草稿——suppressAutosave + 无文档不覆盖双保险）；工具栏补丁曾因 prettier 格式差异未命中（浏览器实测暴露），重放后通过。
- **遗留**：像素级真实拖拽在无头环境下未实测（命令链已由改名/字段路径验证），Staging 冒烟时人工确认。
- **Commit**：见 git log。

## 2026-09-05 · Phase 7 — 自动布局

- **主要完成**：elkjs 懒加载布局服务（`services/layout.ts`，纯 TS 可单测；ELK layered，仅用户触发时动态 import——客户端优先）；布局边取反向使被引用表位于左/上（符合 ER 阅读习惯）；store `applyAutoLayout`（批量位移 → applyLayoutCommand 单命令可整体撤销 → 自动 fit）；画布工具栏「整理 ⇢ / ⇣」双方向按钮。
- **架构/数据库变化**：新增依赖 elkjs（diagram-web，懒加载不进首屏包）；vitest 测试范围扩至 diagram-web。
- **测试结果**：5 项布局单测（全节点有限坐标/无重叠、LR 与 TB 层次方向、写回合法文档、12 实体稳定性）；verify 全绿（163 测试 / 4 构建）。
- **浏览器实测**：示例图布局前后坐标对比（网格单行 → 三层结构 teachers→courses/students→enrollments），自动 fit 72%，elkjs 懒 chunk 正常；视觉评审 8/10（商业工具水准）。
- **遗留**：超大图（数百实体）性能未压测（Backlog）；边穿节点个别场景仍存在（正交路由后续迭代）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 8 — 导出与导入

- **主要完成**：导出服务（纯函数从 Document 独立构建 SVG——复用渲染层几何与路由函数、全部文本 XML 转义防注入；SVG → canvas 2x 光栅化 PNG；JSON 序列化下载）；导入（文件选择 → 反序列化迁移+校验 → 载入并 fit，错误显示）；工作台导出/导入操作区（生成后显示）。
- **架构/数据库变化**：无后端变化；无新增依赖。全部客户端生成（存储策略：云端不存 PNG/SVG）。
- **测试结果**：6 项导出单测（结构完整性、XSS 转义、边界计算、往返）；verify 全绿（169 测试 / 4 构建）。
- **浏览器实测**：导出四个按钮渲染与点击无脚本错误。
- **遗留**：PDF 导出（Backlog）；PNG 中文字体取决于查看器字体（SVG 内嵌字体后续可选优化）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 9 — 云端项目与图表

- **主要完成**：Prisma Project/Diagram 模型 + migration `cloud_projects`（软删除、document TEXT ≤2MB）；projects/diagrams 服务与路由（列表分页搜索、CRUD、所有权检查越权 404、文档边界经 diagram-core 校验）；前端：projects store、「我的项目」页（新建/重命名/删除/打开）、项目详情页（图表列表/删除/打开）、SaveToCloudDialog（选择/新建项目+标题）、工作台云端保存（未登录引导登录、已绑定直接更新、?diagram= 打开云端图）；api-server 引入 diagram-core 依赖（文档校验复用）。
- **架构/数据库变化**：新增 Project/Diagram 表；types 扩展 ProjectSummary/DiagramDetail 等。
- **测试结果**：7 项集成测试（CRUD、越权矩阵 404、非法文档 400、软删连带）；verify 全绿（176 测试 / 4 构建）。
- **浏览器实测（端到端）**：未登录保存→登录框；微信登录→生成→保存到云端（新建项目+标题）→云端绑定显示；「我的项目」列表→详情→云端图表打开（4 实体/3 关系）→更新保存 ✓；DB 直查确认数据归属正确。
- **浏览器实测发现并修复**：ProjectsPage 登录态竞态（fetchMe 未完成时不加载列表——改为 watch isLoggedIn immediate）。
- **遗留**：SaveToCloudDialog 保存成功后偶发不自动关闭（HMR 环境下过渡态，X 可关；正式构建复测）；多图表项目内切换（当前单图绑定够用）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 10 — 管理后台

- **主要完成**：AdminActionLog + SiteConfig 表（migration `admin_tables`）；admin 模块（overview 统计、用户列表搜索分页/详情/封禁解封【吊销会话+审计】、项目列表、操作审计、系统状态【内存/DB大小/uptime】、站点配置 KV【键格式校验】）；admin-web 全面接入真实 API——登录页（手机验证码 + devCode 提示 + 非 ADMIN 拒绝）、路由守卫（登录+角色双重检查）、概览（统计卡片+系统状态）、用户页（搜索/封禁）、项目页、审计日志页、站点配置页（维护模式开关+公告）、侧边栏导航与退出登录；`scripts/promote-admin.mts` 运维脚本。
- **架构/数据库变化**：api-server 新增 admin 模块；admin-web 引入 pinia/api-client/types/ui。
- **测试结果**：7 项集成测试（匿名 401 / 普通用户 403 矩阵 ×6 端点、overview 统计、列表脱敏+搜索、封禁【自封禁止/会话吊销/登录拒绝/审计】、配置校验+审计、系统状态）；verify 全绿（183 测试 / 4 构建）。
- **浏览器实测**：旧管理员会话直入概览（真实统计：3 用户/1 项目/1 图表/DB 124KB/RSS 98MB）；用户页三行数据、完整手机号不出现在 DOM（139****1111）✓。
- **遗留**：维护模式拦截中间件（P12）；登录历史（P11 analytics）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 11 — 数据统计与 SEO

- **主要完成**：AnalyticsEvent 表（migration `analytics_events`，(type,createdAt) 索引）+ 批量上报 API（≤20/次、类型白名单、游客 visitorId、props 截断）；packages/analytics 客户端（缓冲+批量+sendBeacon+pagehide 兜底+失败静默，4 项单测）；埋点接入（page_view / parse_success / parse_failure / diagram_generated / export_png/svg/json / save_cloud / login_success{method}）；Admin 使用统计页（每日聚合 + 轻量 SVG 柱状图 + 事件切换 + 总量）；SEO：main-web 与 diagram-web robots.txt + sitemap.xml + 路由级动态 title/description/canonical/Open Graph + 主站面向搜索意图的首页 meta。
- **架构/数据库变化**：新增 AnalyticsEvent；新包 @digitalscopelab/analytics。
- **测试结果**：8 项新测试（tracker 缓冲/超时/flush/静默 ×4 + 上报校验/越权聚合 ×4）；verify 全绿（191 测试 / 4 构建）。
- **遗留**：sitemap 域名占位需部署时替换（Nginx sub_filter 或构建参数）；结构化数据 JSON-LD（Backlog）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 12 — 安全加固与运维

- **主要完成**：运行时防护中间件（维护模式：SiteConfig 开关 + 30s 缓存 + 管理/健康端点豁免；Origin 纵深校验：状态变更请求 Origin 必须在白名单）；备份脚本（SQLite `VACUUM INTO` 在线一致性快照 + gzip + 轮转，零外部 CLI 依赖）；恢复演练脚本（解压 → Prisma 校验 integrity_check + 核心表 + 数据计数）；健康监控脚本（双探针 + 磁盘内存采样 JSON）；Staging/Production 冒烟脚本（索引/存活/就绪/请求 ID/404 结构/安全头 六项）；生产 RUNBOOK（不可用/恢复/回滚/磁盘告警/滥用处置五场景 + 事故记录表）；pnpm root scripts（backup:db / backup:rehearsal / health:check / smoke）。
- **架构/数据库变化**：无新表（复用 SiteConfig）。
- **实测结果**：备份→gzip→轮转 ✓；恢复演练 ✓（integrity ok、4 核心表、用户数一致）；生产构建 + 冒烟 6/6 ✓；健康监控 healthy:true ✓；3 项运行时防护测试；verify 全绿（194 测试 / 4 构建）。
- **安全审计**：`pnpm audit --prod` 唯一 high = deepmerge-ts<8（Prisma 6.19.3 内部 @prisma/config 引入，仅 CLI 配置解析路径，服务不透传用户输入，实际不可达；上游修复后随 Prisma 升级）——已评估并记录，不阻塞发布。
- **遗留**：Windows 下 Node 24 libuv assert 偶发于脚本退出时（输出不受影响，Linux 生产不受影响）；异地备份需人工/凭据（RUNBOOK 已写流程）。
- **Commit**：见 git log。

## 2026-09-05 · Phase 13 — 发布准备（0.9.0 Release Candidate）

- **主要完成**：版本提升至 0.9.0（根 package.json → sync-version → 健康检查/页脚/CHANGELOG 全链一致）；README/PROJECT_PLAN 收口至当前真实状态；全量回归；生产构建运行时核验（版本 0.9.0、冒烟 6/6、监控 healthy/db up）；git tag `v0.9.0-rc.1`。
- **DoD 核验（逐项）**：
  - [x] 用户无需登录可用 SQL→ER（P5 工作台，游客实测）
  - [x] SQL Parser 稳定（P3：29 项解析/转换测试，真实课设样例与错误恢复）
  - [x] ER 图正确显示（P5：4 实体/3 关系/中文注释渲染实测）
  - [x] 自动布局可用（P7：ELK 分层实测，层级正确无重叠）
  - [x] 编辑功能可用（P6：拖拽/属性面板/撤销重做实测）
  - [x] 基础导出可用（P8：SVG/PNG/JSON，XSS 转义测试）
  - [x] 游客草稿不丢（P6：IndexedDB 刷新恢复实测）
  - [x] 手机号认证完整（P1：验证码/密码/防滥用 8 项策略测试）
  - [x] 微信认证架构完整（P2：Mock 全链路 + Provider 替换点，未伪装真实接入）
  - [x] 登录用户云端保存（P9：端到端实测，项目/图表 CRUD）
  - [x] 用户只能访问自己的项目（P9：越权 404 矩阵测试）
  - [x] Admin 权限安全（P10：匿名 401/USER 403 矩阵测试）
  - [x] 基础日志正常（P0：JSON 结构化 + requestId + 脱敏实测）
  - [x] 基础安全检查通过（P12：维护模式/Origin 校验/审计唯一 high 评估不可达）
  - [x] 关键测试通过（194/194）
  - [x] Staging 冒烟通过（本地等价验证：生产构建 6/6；真实 Staging 待服务器凭据）
  - [x] Production 部署文档完整（DEPLOYMENT/RUNBOOK/清单）
  - [x] Backup/Restore 有方案并验证（VACUUM INTO 备份 + 恢复演练实测 ok）
  - [x] 无已知 Critical/High（deepmerge-ts high 属 Prisma 上游 CLI 路径，不可达，已记录）
  - [x] 所有 Apps 构建成功（4/4）
  - [x] 文档与代码一致（八份文档随阶段同步更新）
- **遗留（发布后跟进）**：真实短信/微信 Provider Credentials、Staging 真机部署、异地备份落地、大图性能压测、PDF 导出。
- **Commit**：见 git log；Tag：v0.9.0-rc.1。

## 2026-09-05 · R0 — 第二轮审查（v0.10.0 目标）

- 逐项验证提示词审查发现：23 项源码问题全部确认存在（详见 PROJECT_PLAN R0 章节）；工作树干净基于 2fbc84f。
- 新增 PROJECT_PLAN 第二轮章节（R1–R10 依赖序）。

## 2026-09-05 · R1 — 生产配置统一

- **主要完成**：`packages/config` 新增 `resolvePublicConfig`（VITE_API_BASE_URL/VITE_SITE_URL → {apiBaseUrl, siteUrl, analyticsEndpoint}），三个 app 各建 `src/config.ts` 唯一环境入口（业务代码禁止直接读 import.meta.env）；analytics 端点改由配置注入（`initTracker({endpoint})`），跨源端点自动禁用 sendBeacon 改用 fetch keepalive + credentials:include（SameSite=Lax Cookie 不随跨源 beacon 携带）+ 2 项传输测试；sitemap/robots/canonical/OG 全部切换真实生产域名（digitalscopelab.com / diagram.digitalscopelab.com），canonical 运行时取 VITE_SITE_URL（Staging 构建注入各自域名）；新增 `.env.staging.example`（<占位> 域名）与三 app 的 `.env.production.example`。
- **测试结果**：verify 全绿（196 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R2 — 认证与 Provider 加固

- **主要完成**：Provider Registry（SMS/WECHAT/EMAIL_PROVIDER ∈ mock|tencent|wechat|disabled；production 默认 disabled、显式 mock 或缺凭据均启动失败——接入 env fail-fast）；验证码先发送后落库（失败不消耗冷却/限额，实测通过）；BIND/PASSWORD 用途验证码全部要求登录（新端点 /sms/bind-send、/password/send-code、email/send 加鉴权）；PASSWORD 用途形成完整闭环（首设密码专用，与 LOGIN 用途隔离且测试互斥）；渠道判别 schema（discriminated union：PHONE↔手机号、EMAIL↔邮箱，跨传 400）；微信票据一次性消费（consumeTicket，登录/绑定重放均 401，他人票据不可窃取）；会话写放大治理（lastSeenAt 10 分钟节流 + 续期条件写，实测连续请求不重复写）；/auth/capabilities 公开端点（前端隐藏禁用登录方式）；LoginGuard 保留。旧 auth.providers/wechat.provider 删除，测试套件全面迁移 + 18 项新加固测试。
- **测试结果**：verify 全绿（214 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R3 — 数据生命周期与 SQLite 加固

- **主要完成**：retention 集中定义（VerificationCode 30d / 过期 Session 14d / AnalyticsEvent 90d / 软删 Project·Diagram 30d 物理清理 / AdminActionLog 365d）；`maintenance.ts`（--dry-run 计划 → 分批执行（500/批，出错即停，无大事务）；软删先 Diagram 后 Project 级联）；SQLite PRAGMA 启动应用（WAL + busy_timeout=5000 + foreign_keys=ON，幂等，logger 记录；durability 说明：WAL+synchronous 默认 NORMAL 级别下崩溃可能丢最近事务但不损坏库——对 1GB 单机可接受，已写入 DATABASE.md）；BODY_LIMIT 默认 3mb 对齐文档 2MiB（且按 UTF-8 字节 Buffer.byteLength 校验，修复 413 倒挂）；根脚本 `maintenance:cleanup[:run]`。
- **测试结果**：4 项新测试（计划/分批清理/保留期保护/PRAGMA 生效）；真实 dry-run 输出正确；verify 全绿（218 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R4 — SQL Parser 与 ER 语义加固

- **主要完成**：普通 KEY/INDEX 不再误判 UNIQUE（仅 UNIQUE/UNIQUE KEY 与列级 PK 具唯一语义——回归修复）；ALTER TABLE ADD 子集支持（ADD PRIMARY KEY / ADD [CONSTRAINT] UNIQUE KEY / ADD [CONSTRAINT ...] FOREIGN KEY ... REFERENCES / ADD 普通索引 / ADD [COLUMN] 列定义；无对应 CREATE TABLE 报错；DROP 等不支持子句明确 issue 不静默）；外键完整性校验（source 列存在 / 复合 FK 列数匹配 / 目标列存在 / 目标非候选键降级为告警保留）；关系语义保守推断（cardinality：FK 列集合唯一→1:1 否则 1:N；participation：FK 全 NOT NULL→total 否则 partial，父端恒 partial；inferred 标记区分推断与人工编辑）；重复 CREATE TABLE 告警（后者生效）；唯一性判断含列级 PK/UNIQUE 标志；移除 keepDanglingRelations（悬空关系始终丢弃 + issue）。
- **测试结果**：14 项加固测试 + 全部旧测试更新；verify 全绿（232 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R5 — DiagramDocument v2

- **主要完成**（ADR-010）：v2 语义模型（ErSemanticModel：实体/字段/关系 + Chen 语义挂载 + junction 策略）；双 notation 视图状态（relational/chen 各自 positions/viewport，切换互不覆盖，setNotationCommand）；v1→v2 真实迁移注册表（migrateV1ToV2：实体/关系语义无损、id 保持、v1 坐标入 relational 视图、Chen 待自动布局；deserializeDocument 全链升级 + 服务端写入 normalize）；v2 命令体系（17 个工厂：移动/布局/视口/notation/实体（弱实体）/字段（级联快照删除+最后字段保护）/关系语义（cardinality/participation/name + inferred 标记）/文档名；CommandStack.size getter 修复；删除 v1 缺陷命令模块）；projectRelational 投影（semantic → v1 形状，渲染器/路由/导出零改动复用）；前端全面迁移 v2（store/ErCanvas/PropertyPanel/layout/export，导出补 parallel laneIndex）；忽略草稿真正清除 IndexedDB；导出 JSON 写回当前 notation 视口。
- **测试**：18 项 v2 命令测试 + 11 项迁移/校验测试 + 项目服务端 v1→v2 兼容测试；全量 verify 通过（251 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R6 — 关系型 ER 渲染加固

- **主要完成**（ADR-011）：NodeGeometryIndex（O(N) 几何缓存，消除 O(E×N)；200 实体全边路由实测 2.5ms）；障碍感知 H-V-H 折线（中点竖直段避障：候选搜索→无解外绕）；自环路由（外侧成环，折点全部位于矩形之外——几何断言验证）；parallel 边 12px 错峰（画布/导出同 lane）；基数端点标签（语义驱动 1/0..1/N/0..N，画布 + SVG/PNG 导出同几何渲染）；几何断言库（rectanglesOverlap / segmentIntersectsRect / parsePathPoints）；导出 bounds 含标签留白（PADDING 48）。8 项几何测试（LR/TB 布局后边不穿无关节点、节点不重叠、自环几何、基数标签）+ 50/100/200 实体性能基线（parse ≤12ms / layout ≤59ms / route ≤2.5ms）。
- **测试结果**：verify 全绿（259 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R7 — 陈氏 ER 图（Chen Notation）

- **主要完成**（ADR-012）：`projectChen`（v2 语义纯投影——实体/关系菱形/属性椭圆族；关联表策略 AUTO/KEEP/CONVERT + per-entity 覆盖；保守检测不误折叠业务实体；payload → 关系属性）；Chen 布局引擎（ELK 二部图分层 + 菱形中点回退 + 属性极角环绕避让外扩；间距调优后 0 重叠实测）；ChenCanvas 渲染器（矩形/双矩形弱实体、菱形/双菱形标识关系、属性椭圆：key 下划线 / multivalued 双椭圆 / derived 虚线、participation 单/双线、端点基数标签、形状拖拽写回 chen 视图、滚轮缩放）；表示法切换（工具栏按钮 + setNotationCommand，双视图坐标分离切回不丢）；Chen 专属语义编辑（弱实体开关进属性面板；关系语义编辑沿用 v2 命令）。
- **浏览器实测**：示例图 → Chen（4 实体/3 菱形/15 属性椭圆/21 连线）→ 整理 ◇（0 形状重叠）→ 切关系型（4 节点/3 边坐标保留）→ 切回 Chen（22 形状坐标保留）→ Ctrl+Z 撤销布局。
- **测试结果**：11 项 Chen 投影测试（折叠/属性种类/弱实体/端点标签/语义编辑联动/自引用/切换坐标分离/策略覆盖）；verify 全绿（270 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R8 — Analytics / SEO / 隐私 / Admin 保护

- **主要完成**：optionalAuth 中间件（游客放行、登录用户关联 userId，analytics 实测两者分支）；事件级 props 白名单（每类型仅允许键，字符串截断 64，sql/email/phone 等绝不落库，实测仅白名单键保留）；聚合 SQL 化下推（`substr(datetime(createdAt/1000,'unixepoch'),1,10)` 分组——Prisma 以 epoch 毫秒整数存 DATETIME，实测字符串比较恒假已修复为 epoch 比较）；Admin：最后活跃管理员封禁保护（ConflictError）+ 管理员自封禁保护；配置键白名单（maintenanceMode/siteNotice + 值 schema 校验）；/admin/* 全部 `Cache-Control: no-store`；维护模式变更即时失效（配置 PUT 主动 resetMaintenanceCache，实测 503 立即生效）。视口落盘与草稿清除已在 R5 顺带完成（exportJson 写回当前 notation 视口、discardDraft 清 IndexedDB）。
- **测试结果**：8 项新测试（optionalAuth 关联/props 白名单/UTC 日聚合/自封禁/多管理员不误伤/no-store/配置白名单/维护模式即时生效）；verify 全绿（278 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R9 — 发布打包与部署准备

- **主要完成**：`package:source`（296KB / 262 文件；排除 node_modules/dist/.env*/DB/备份/日志/缓存/.git/releases/.vscode.zip；密钥安全检查：env 文件、私钥命名、硬编码 Secret 模式（白名单已知开发占位值）命中即失败）；`package:release`（1.65MB：api-server dist+migrations+schema+data 占位+package.json、三 Web dist、运维脚本、PM2 配置、RUNBOOK、VERSION.json+RESTORE.md 迁移说明）；备份产物扩展名修正 `.sql.gz` → `.sqlite.gz`（二进制快照语义；脚本/RUNBOOK/演练全链更新并实测）；Nginx 配置切换真实域名与真实目录（/var/www/digitalscopelab.com、/var/www/diagram、/var/www/admin；api.digitalscopelab.com 独立 server；www→主域跳转；显式 server_name 不含 default_server/catch-all/通配符——不影响既有 panel._/tools._）；PM2 cwd → /opt/digitalscopelab/api-server；RUNBOOK app name 统一 digitalscopelab-api；env 加载策略文档统一（服务器固定 .env，消除 .env.staging 歧义）；源码仓无 .example 域名残留（frontend/build artifacts 已重验）。
- **测试结果**：source/release 双打包实测（含敏感内容抽查 0 命中）；备份→恢复演练（.sqlite.gz）实测 ok；verify 全绿（278 测试 / 4 构建）。
- **Commit**：见 git log。

## 2026-09-05 · R10 — 全量回归与 v0.10.0-rc.1

- **版本**：0.10.0（CHANGELOG/README/APP_VERSION 全链一致）
- **Clean Install**：`pnpm install --frozen-lockfile` + Prisma generate 通过
- **Fresh Database Migration**：temp DB `prisma migrate deploy` 全部迁移成功（未触碰真实开发数据库）
- **Production-like Build**：三前端 VITE_API_BASE_URL/SITE_URL 注入生产域名构建通过；产物检查 0 命中（无 .example 域名 / localhost API / 开发端口 / Mock 端点；管理端 devCode 为环境门控降级 UI，生产服务端永不返回）
- **Provider Build Guard**：production 默认 disabled 可安全启动（环境校验测试覆盖）
- **backup / restore rehearsal**：.sqlite.gz 演练 ok（integrity + 核心表）
- **浏览器验收**：R5-R7 期间已实测核心流程（生成/布局/编辑/撤销/导出/Chen 切换/草稿/云端/管理后台）
- **verify**：278 测试 / 4 构建 / format / lint / typecheck 全绿
- **Commit / Tag**：见 git log；tag v0.10.0-rc.1

## 2026-09-05 · F0 — 展示页审计与范围冻结（v0.11.0 目标）

- 真实展示页逐行核对：diagram-web 首页 4 张任务卡（SQL→ER 可用；Java→UML 类图 / 需求→时序图 / 代码→流程图 均为规划中占位）；main-web 仅承诺「SQL 到 ER、UML 等工程图」无更多图种。
- 冻结范围：ER（relational+chen）+ UML_CLASS + UML_SEQUENCE + FLOWCHART。用例/活动/DFD/架构/功能模块图**未在任何展示页出现，不新增**（Feature Freeze，入 Backlog）。
- Feature Truth 决策（记录原因）：「需求→时序图」「代码→流程图」的原文案承诺自然语言/任意代码生成，确定性解析不可实现；本轮以结构化 DSL 生成器实现真实能力，并把卡片文案修正为准确描述（交互脚本→时序图 / 流程脚本→流程图），不做虚假承诺。

---

## 2026-09-05 · F1–F5：统一图形平台 + 三图种全链路（v0.11.0-rc 开发）

### 内容

- **F1 共享平台**：semantic 判别联合（er|graph）、DIAGRAM_TYPES 注册表、图形命令集
  （增删元素级联连线/浅合并 data/设置，可撤销）、createGraphDocument 工厂与三图种示例、
  graph-validation（错误/警告/信息三级）、旧 v2 ER 文档解析层注入 semantic.kind（用户数据零迁移）。
- **F2 类图**：确定性 Java 解析器（成员可见性/static/abstract、继承/实现/关联/依赖优先级去重、
  枚举常量、注释剥除、嵌套类型跳过）、三隔间 UML 渲染（«interface»/斜体抽象/可见性字形）+
  空心三角/菱形/开放箭头标记与虚线区分、ELK 层级布局（继承边反向）。
- **F3 时序**：交互脚本 DSL（participant/actor、-> / --> / 自消息）、参与者生命线、
  消息按 order 严格排 Y、返回虚线、专用布局（参与者按消息首现排序）。
- **F4 流程图**：流程脚本 DSL（八种符号 + A --> B[分支]）、专业符号形状（胶囊/菱形/
  平行四边形/文档波浪底）、分支标签。
- **F5 统一 UX**：编辑器平台（store 工厂/GraphCanvas/GraphInspector/GraphEditorShell 三页共享）、
  草稿按图种隔离、云端全图种保存重开（?diagram=）、项目页类型徽章与按类型跳转、
  埋点 diagram_created+diagramType 白名单、管理概览每图种分布、HomePage 四卡全部真实可用。

### 关键决策

- ADR-013（统一图形平台）：semantic 判别联合 + 图形图种占用 views.relational 槽 + 渲染表现属性
  内联使导出克隆即 WYSIWYG。
- ADR-014（确定性解析器）：无 AI；未识别语法 warning 如实提示，不猜测。

### 架构/DB 变化

- diagram-core：+uml 模块（3 解析器）、document +graph/graph-schema/graph-validation/
  graph-document/commands-graph；无 Prisma 迁移（diagram.type 本为 String 列）。

### 测试

- 全仓 42 文件 319 测试通过（新增 46：解析器 17、图形平台 12、布局/路由/导出 17）。
- 浏览器 E2E 验收：三图种生成/布局/标注/选中/检查器/草稿恢复（几何审计节点零重叠、
  UML 标记与虚线正确、时序 Y 严格递增、流程分支标签正确）。
- 期间发现并修复 3 个真实缺陷：SVG 元素 ResizeObserver 不触发（改观察宿主 div）、
  背景点击误清空节点选中、flex 画布高度塌陷；以及 uml-class 路由 meta 误用 ER 文案（功能真实性）。

### 遗留

- 无（F6 收尾：真相复扫/干净安装/生产构建扫描/打包/tag）。

## 2026-09-05 · F6：真相复扫、全量回归与 v0.11.0-rc.1 发布候选

### 内容

- 功能真相复扫：全 app 无 规划中/Coming Soon/占位 入口残留（主站模块矩阵与后台导航的
  “规划中”标签为真实路线图陈述）；主站 Diagram 描述与首页导语更新为四图种真实能力；
  修复 /diagram/uml-class 路由 meta 误用 ER 文案。
- 生产内容扫描：三前端 dist 与 api-server dist 对 localhost/.example/mock-provider 零命中
  （修复三 app config 的无条件 localhost 站点回退 → DEV 守卫 + window.location.origin）。
- 干净安装：pnpm install --frozen-lockfile 通过（新增 dev 依赖 happy-dom 供 DOM 单测）。
- 浏览器 E2E：类图（生成/布局/选中/检查器/标记与虚线）、时序（order 严格递增/返回虚线/
  生命线）、流程图（八符号/分支标签/零重叠）、ER 双表示法零回归（4 实体 3 关系；
  Chen 15 属性椭圆 + 3 关系菱形）。
- 版本 0.10.0 → 0.11.0（唯一来源根 package.json，sync-version 同步）。
- 产物：digitalscopelab-source-v0.11.0.tar.gz（296 文件）与
  digitalscopelab-release-v0.11.0.tar.gz（仅生成未部署）。
- 最终门禁：42 测试文件 319 用例通过；lint 零警告；5 端类型检查通过；4 构建通过。

### 判定

READY FOR TENCENT CLOUD STAGING（等待用户授权连接后再执行；本轮按指令停止于本地 RC）。

## 2026-09-06 · C1–C9：审计修复 + 五新图种 + 部署工件加固（v0.12.0-rc 开发）

### C0 审计复核（逐项实测）

- BLOCKER1/2/3 与 Undo 位置/多重性/Schema 宽度/路由/取景/Provider 伪装全部确认存在；
  Import Error UI 确认已存在（ALREADY FIXED，GraphEditorShell 渲染 importError）。

### C1 生产构建与工件

- 三前端 .env.production 注入生产 API/站点地址；verify:production-build 门禁
  （禁 localhost/127.0.0.1/.example/mock-provider/devCode[前端]，断言 api 地址存在）
- package-release 重写：DB/WAL/SHM 排除、自包含 api-server 清单（剥离 workspace:*、
  prisma CLI 入生产依赖、start/migrate/maintenance 脚本）、maintenance 编译入口入包、
  打包硬审计（DB/env/私钥/node_modules/coverage/git 零容忍）——再生 v0.11 工件
  audit 全 0（107 文件）
- Nginx 主域 80 重复 server 块修复；DEPLOYMENT.md 单一真相（Artifact Deploy）；
  RUNBOOK 工件化回滚；admin devCode 提示 DEV 门控 + 更名（生产 DCE 剔除）

### C2 平台加固

- 删除→撤销快照含位置（回归测试覆盖移动→删除→撤销）；多重性 1.._/0.._ 修复
- 类型化 Schema Registry：data 按 DiagramType×kind 校验（双闸）
- 避障路由（ADR-015）+ 几何测试（避障/平行边/自环/取景）
- Provider Capability State（unavailable 语义 + capabilities 透出 + 3 测试）
- 统一埋点 diagram_opened/saved/exported

### C3 时序补完（ADR-016）

- 专用语义模型 + v0.11 graph→sequence 解析层自动升级 + DSL activate/fragment 块
- 专用编辑器（store/Canvas/Inspector/Shell）；200 消息规模夹具

### C4–C8 五新图种（ADR-017）

- 用例/活动(泳道)/DFD(Yourdon)/功能结构(contains 树)/架构(分组+协议)
- 规模夹具：50 用例/100 活动/100 DFD/100 架构/911 模块全部零重叠

### C9 统一 UX

- HomePage 三组十图；路由×5 + SEO；项目/管理类型标签 9 类；DFD 层级选择器

### 测试

- 全仓 44 文件 361 用例（较 v0.11 +42）；浏览器 E2E：五新图种 + 时序专用编辑器 +
  ER 双表示法回归全部通过（零重叠/包络真实/标签渲染/校验通过）

## 2026-09-06 · C10–C12：文档同步、全量回归与 v0.12.0-rc.1 发布候选

### C11 全量回归（发现并修复 2 个真实缺陷）

- maintenance.ts auto-run 守卫在 tsup 打包进 index.js 后失效（服务启动即误执行
  维护）→ 独立 maintenance-cli.ts 入口
- applySqlitePragmas 返回 BigInt 时 JSON 日志崩溃（服务启动失败）→ 行结果 jsonify
- 实测：fresh node_modules 361 测试通过；fresh DB migrate 10 表；
  production-like health/ready ok；mock 生产拒绝启动；maintenance --dry-run 可执行；
  十图种 E2E 回归通过

### C12 最终 RC 与 Dry Deployment 演练

- 版本 0.12.0；verify:production-build 通过（api.digitalscopelab.com 已注入）
- 工件：source 315 文件 / release 115 文件 audit 全 0（DB/env/私钥/node_modules/
  coverage/git = 0）
- Dry Deployment（干净目录仅用 release tar.gz）：解压 → pnpm install --prod →
  npx prisma generate → migrate deploy（10 表）→ node dist/index.js →
  health/ready ok（v0.12.0）→ 静态文件就位 → maintenance --dry-run →
  backup .sqlite.gz 成功
- 演练发现并修复：pnpm 10/11 阻止依赖构建脚本（package.json pnpm 字段已废弃 →
  随包 pnpm-workspace.yaml onlyBuiltDependencies；含全角括号中文注释会破坏 pnpm
  的 YAML 解析）；backup-db.mjs 硬编码仓库路径 → DATABASE_URL 感知（两种布局）；
  部署文档对齐实测（显式 npx prisma generate 步骤）

### 判定

READY FOR TENCENT CLOUD STAGING（等待授权；按指令停止于本地 RC）。

## 2026-09-06 · G1–G6：Final Staging Gate Fix（v0.12.1-rc.1）

### G1 Runtime Config（ADR-018，One Artifact）

- public/config.js（window.**DIGITALSCOPE_CONFIG**，仅 PUBLIC 值）+ config.staging.js
  占位符模板；resolvePublicConfig 运行时优先；三站 + analytics 同源
- verify-release-config（Production 含生产 API/environment；Staging 模板零生产域名）
- verify-production-build 断言对象 bundle → dist/config.js；打包含 staging 模板
  生产域名校验；三站 Header STAGING 标识

### G2 HTTP 链 / 平行边 / 脚本路径 / Smoke

- BODY_LIMIT 三层统一（3mb/3m/2MiB）+ 文档；[真实缺陷] PayloadTooLargeError
  误映射 500 → 413 类；边界集成测试 5 例
- [真实缺陷] 生产 OrthogonalEdgeLayer/导出未传 parallelIndex → computeParallelIndexes
  共享（屏幕=导出）；平行边测试 4 例 + 浏览器真实 UI 双连线验证（path 差 18px lane）
- restore-rehearsal 双布局 @prisma/client 解析；health-check 移除误导 memory 指标
- smoke-test 增强（CORS 双向/预检/超限体/静态站+运行时配置）

### G3 隐私 / 真相 / SEO / Cloud Read

- redactSensitive PII 键扩展 + search* → searchPresent/Length（3 集成测试：
  手机号/邮箱/phone 键原文零落日志）
- 主站真相（RC·即将公开测试、模块 ready、无 P0/预备页/构建中——含 dist 零命中）；
  Diagram 首页导语区分确定性生成与手绘编辑
- sitemap 9 工具页 + robots 三站 + canonical/noindex 注入
- Cloud Read 统一 deserialize（v1/旧 v2/v0.11 seq 升级 + 损坏 400 + 不回写；5 测试）

### G4 可复现

- bundle api-server 打包时生成独立 pnpm-lock.yaml；frozen install 实测通过
- Source 工件 env 模板 allowlist（6 个 *.example 入包，真实 .env 排除）
- .env.staging.example（占位符，Provider disabled，3mb 对齐）

### G5/G6 回归与打包

- 378 测试（+17）；浏览器 E2E：runtime config 生效（production apiBaseUrl）、
  平行边 UI 双连线可分辨、ER/时序/流程图回归、主站真相零残留
- v0.12.1 双工件；Dry Deployment（frozen install → generate → migrate →
  production boot health/ready → runtime config 双环境语义（staging 覆盖
  零生产域名）→ backup → restore rehearsal → maintenance → smoke 全过）

## 2026-09-06 · E1：生态架构审计决策固化（纯文档）

- 生态审计（工作区 ARCHITECTURE_AUDIT.md）确认决策落档：新增
  ADR-020（apex 归 digitalscopelab-main；main-web 重新定位为 Diagram
  Landing Page，当前不删除）、ADR-021（长期 MySQL，现阶段 SQLite 不动，
  迁移独立阶段）、ADR-022（admin-web 原地演进为 DigitalScope Admin；
  Blog 走 CMS/API + ContentRepository 适配；Main 保持 SSG + Webhook 重建）
- ADR 编号缺口处理：git 全量历史核查确认 007–009 从未存在（编号跳跃非
  文件丢失）；新增 decisions/README.md 索引并声明永久空缺、禁止补写；
  ADR-019 按当前实现补录 Provider 注册表决策（原引用「ADR-009」修正）
- 失效引用修正：PROJECT_PLAN 不变量 ADR-008 → ADR-010（实际落档编号）；
  registry.ts 注释 ADR-009 → ADR-019（仅注释，无逻辑变更）
- ARCHITECTURE.md 全量同步真实结构：七共享包、Pinia 现状、api-server
  四模块 + runtimeGuard + 3mb、One Artifact 部署模型、MySQL 方向、测试布局
- 同轮跨仓修复（digitalscopelab-blog）：/api/health 路由补齐（deploy.sh
  探活）、frontmatter updatedDate 兼容旧 updated 字段并归一内容
