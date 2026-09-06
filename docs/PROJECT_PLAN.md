# DigitalScopeLab 项目计划书

> 本文件是整个项目的核心执行计划。每个 Phase 开工前必须阅读对应章节，完成后必须更新其状态。
> 规则：文档驱动开发、阶段失败即停、禁止跳过验证、禁止自动 git push、禁止范围蔓延。

- **计划版本**：1.1（2026-09-05 制定，同日补充产品方向输入）
- **当前版本**：0.9.0（Production Release Candidate；全部 13 个阶段完成）
- **维护规则**：阶段状态变化、范围调整、依赖变化时立即更新本文件

---

## 1. 项目概述

**DigitalScopeLab** 是一个个人开发者商业产品矩阵 / 数字实验室（长期运营的商业项目，非纯公益）。主域名承担品牌主页、个人开发者介绍、产品矩阵展示、全部商业产品入口与产品动态；各核心产品以二级域名运行（diagram / tools / ai / community / account / admin / api / status，仅在进入对应阶段时创建）。整个生态共享：统一品牌、统一账户与用户身份、统一会员/订单体系（后续版本）、统一后台、统一 API 基础设施、统一设计语言——不为每个工具重复开发登录、支付、后台、账户。

**DigitalScope Diagram** 是首款核心商业产品：**面向软件工程/计算机相关专业学生与开发者的专业图生成与编辑平台**，不是空白画布工具，也不是 draw.io/ProcessOn 克隆。它解决的是"用户知道需要一张专业图，但不知道怎么正确画"——围绕自动理解、自动生成、自动布局、自动整理、专业规范、可编辑、高质量导出构建竞争力，其中**生成结果的可读性与布局质量是核心产品力**。**首发只做 SQL → ER Diagram 并做到成熟**；Java→UML、需求→用例/时序、代码→流程图等属于后续阶段（数据模型已预留）。工作台采用任务导向入口（用户先选择"我要生成什么"），长期支撑"一个项目 → 多张专业图"的软件工程辅助方向。

**目标用户**：中国计算机相关专业学生（软工/计科/物联网/网工/数科/AI），典型场景是课程设计、数据库作业、软件工程实验、Web/Java 课设、毕业设计；兼顾普通开发者与独立开发者快速出图的需求。

**本计划的目标版本**：一个可以正式上线运营的 DigitalScopeLab（主站 + Diagram 工具 + 账户体系 + 云端项目 + 基础 Admin + 部署与备份方案）。

**明确不做（本版本）**：社区、评论、IM/聊天、实时多人协作、AI 能力、企业协作、移动 App、小程序、复杂广告、大规模对象存储、微服务/K8s。支付与会员**推迟到后续版本**（理由：首款工具先验证产品价值与留存，支付引入合规与资损风险，工程复杂度不应在核心工具成熟前叠加）。

## 2. 产品目标（首版上线范围）

| 能力                 | 说明                                                        | 覆盖阶段                  |
| -------------------- | ----------------------------------------------------------- | ------------------------- |
| 主站基础能力         | 品牌门户、产品入口、SEO 基础                                | P0 完成 / P11 强化        |
| 游客使用 SQL → ER    | 不登录即可 解析→生成→编辑→基础导出                          | P3–P8                     |
| 中国用户认证         | 手机验证码 / 手机密码 / 微信扫码（架构+Mock）/ 邮箱辅助身份 | P1–P2                     |
| ER 在线编辑          | 拖动、属性编辑、Undo/Redo、快捷键                           | P5–P6                     |
| 自动布局             | 一键整理、多方向预设、Fit View                              | P5（交互）/ P7（布局）    |
| 本地草稿             | IndexedDB 自动保存，刷新/崩溃不丢                           | P6                        |
| 云端保存与项目       | 登录用户 Project/Diagram CRUD，严格所有权                   | P9                        |
| 基础 Admin           | 用户/项目/图表/系统状态/日志/配置，角色权限                 | P10                       |
| 安全                 | 认证、防滥用、脱敏、Cookie/CSRF 策略                        | 各阶段同步 + P12          |
| 日志                 | 结构化日志 + 关键事件                                       | P0 已有，各阶段补业务事件 |
| 备份                 | SQLite 备份、轮转、异地策略、恢复演练                       | P12                       |
| SEO 基础             | title/description/canonical/OG/sitemap/robots               | P11                       |
| 数据统计基础         | 轻量事件采集与 Admin 查看                                   | P11                       |
| Staging / Production | 部署脚本、冒烟、runbook                                     | P12–P13                   |

## 3. 非目标（Non-Goals）

**本版本不做**：社区/论坛/评论、私聊群聊、WebSocket 实时协作、AI 生成图、完整 AI 平台、企业协作与组织、手机 App、小程序、广告系统、大规模对象存储、微服务、Kubernetes、支付与会员（推迟，见第 1 节理由）。

**外部服务策略**：腾讯云短信、微信开放平台、邮件服务在无 Credentials 时一律 Provider Interface + Mock/Adapter 开发，禁止伪装已真实接入，禁止硬编码 Key。

## 3.5 首版优先级（长期遵守，不可倒置）

1. 核心工具体验（SQL→ER 真的好用） 2. 数据安全和稳定 3. 游客体验 4. 账户和云端保存 5. SEO 6. 后台运营 7. 商业化能力 8. 更多工具 9. 社区。

商业飞轮：搜索引擎 → 免费工具 → 首次使用 → 注册 → 云端保存 → 重复使用 → 更多产品 → 部分付费。免费核心工具是流量入口而非成本。产品成功早期看漏斗：打开 → 成功生成 → 完成导出 → 保存项目 → 二次回访 → 自然搜索进入（P11 事件统计以此为指标设计）。

## 4. 阶段总览与依赖

| Phase | 名称                                | 依赖              | 状态 |
| ----- | ----------------------------------- | ----------------- | ---- |
| 0.5   | Foundation Hardening                | P0                | ⬜   |
| 1     | 账户领域模型与会话认证              | 0.5               | ⬜   |
| 2     | 身份绑定与微信/邮箱 Provider 抽象   | 1                 | ⬜   |
| 3     | SQL Parser（MySQL DDL）             | 0.5（独立于 1/2） | ⬜   |
| 4     | DiagramDocument 领域模型 v1         | 3                 | ⬜   |
| 5     | ER 渲染器与游客工作台               | 4                 | ⬜   |
| 6     | 编辑器交互与本地草稿                | 5                 | ⬜   |
| 7     | 自动布局                            | 5（4）            | ⬜   |
| 8     | 导出与导入                          | 5                 | ⬜   |
| 9     | 云端项目与图表                      | 1、5              | ⬜   |
| 10    | 管理后台                            | 1、9              | ⬜   |
| 11    | 数据统计与 SEO                      | 9（部分）         | ⬜   |
| 12    | 安全加固与运维（备份/监控/runbook） | 10                | ⬜   |
| 13    | 发布准备（版本、DoD 核验、Tag）     | 全部              | ⬜   |

**关键依赖链**：

```
User/AuthIdentity 模型 ──► 认证/会话 ──► 云端项目所有权
SQL Parser ──► DiagramDocument ──► 渲染器 ──► 编辑器 ──► 云端保存
DiagramDocument ──► 自动布局 / 导出
认证 ──► Admin 权限
```

原则：底层模型未确定前，不写依赖它的大规模 UI。

## 5. 架构原则（长期遵守）

1. **客户端优先**（生产机 1GB/20GB）：SQL 解析、布局、渲染、PNG/SVG 导出全部在浏览器执行。服务器只负责 Auth/User/Project/Diagram JSON/权限/统计/Admin/未来计费。
2. **DiagramDocument 是核心领域模型**：独立于任何渲染库的纯数据格式（见 ADR-002）。禁止让某个 Canvas 库的内部状态成为持久化格式。
3. **Provider 解耦**：SmsProvider / WechatProvider / EmailProvider 接口化，Mock 与生产实现清晰区分（开发/测试用 Mock，且 Mock 遵守真实业务规则）。
4. **游客优先**：不登录可用核心工具；登录只为云端保存/历史/账户。
5. **存储节制**：云端只存 DiagramDocument JSON（TEXT），不存 PNG/SVG/PDF；导出文件客户端生成即下即走。
6. **迁移友好**：SQLite + Prisma，但禁止 SQLite 专属语法与 Prisma 不支持 SQLite 的特性（enum→String + 应用层联合类型）；每次 Schema Change 走 migration + 文档 + 测试。
7. **简单稳定**：单 Node 进程 + 静态前端 + Nginx + PM2；不引入 Redis/ES/K8s/本地模型。
8. **文档驱动**：每阶段同步更新 PROJECT_PLAN / ARCHITECTURE / API / DATABASE / SECURITY / DEVELOPMENT + DEVLOG。
9. **生态共享**：新能力默认进入统一基础设施（api-server 模块、packages/*），而不是各产品私建；账户中心当前寄居于 diagram-web，未来独立为 account 应用时只迁 UI 不动领域层。
10. **信息密度分层**：主站重品牌与转化、编辑器重效率（功能效率 > 营销视觉，常用能力不深藏）、Admin 重数据与运营密度；三应用共享品牌语言但布局各自合理。
11. **SEO 内建**：面向搜索意图设计 URL 与页面信息（如工具页独立入口 /sql-to-er-diagram），从 P5 起页面即带正确 title/description/语义结构，P11 完成 sitemap/OG 等全集；不为 SEO 引入 SSR/CMS。

## 6. 核心设计决策（详见 docs/decisions/）

| 决策                      | 结论                                                                               | ADR            |
| ------------------------- | ---------------------------------------------------------------------------------- | -------------- |
| Monorepo 与内部包源码消费 | pnpm workspace，apps/packages 分层                                                 | 001            |
| DiagramDocument v1        | version+type+nodes+edges+viewport+settings+metadata，zod 校验 + 迁移注册表         | 002            |
| 认证身份模型              | User 1—N AuthIdentity（PHONE/WECHAT/EMAIL），同一账户可绑定多身份                  | 003            |
| 渲染器                    | 自研 SVG 渲染（Vue 组件），不用重型图编辑库；导出天然无损                          | 004            |
| 会话                      | 服务端 Session 表 + HttpOnly Cookie（SameSite=Lax，跨子域同站可携带且天然防 CSRF） | 005            |
| SQL 解析                  | diagram-core 内自研 MySQL DDL 词法+递归下降解析器（核心资产自持、可测）            | 006            |
| 布局                      | elkjs（客户端懒加载），ELK layered 保质量                                          | 007（P7 时补） |
| 密码                      | argon2id（@node-rs/argon2 预编译二进制）                                           | P1 内实现      |
| 验证码                    | 6 位数字，sha256+PEPPER 哈希存储，5 分钟过期，一次性，5 次尝试上限                 | P1 内实现      |

## 7. 数据库演进计划（SQLite → PG/MySQL 友好）

约定：所有 id 用 Prisma `cuid()`；枚举一律 String + 应用层常量；JSON 一律 TEXT + 边界 zod 校验；时间一律 DateTime；不使用外键级联删除（应用层显式处理）。

| Phase | 新增/变更                                                                             |
| ----- | ------------------------------------------------------------------------------------- |
| 1     | User、AuthIdentity、Session、VerificationCode + 首个 migration；建立 docs/DATABASE.md |
| 2     | 无（复用身份模型）；WechatLoginTicket 内存/表（评估）                                 |
| 9     | Project、Diagram                                                                      |
| 10    | SiteConfig（kv）、AdminActionLog                                                      |
| 11    | AnalyticsEvent                                                                        |

## 8. API 演进计划

统一信封 / 错误码 / 请求 ID 沿用 P0 规范，全部挂载 `/api/v1`。

| Phase | 端点                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1     | `POST /auth/sms/send`、`POST /auth/sms/login`、`POST /auth/password/login`、`PUT /auth/password`、`POST /auth/logout`、`GET /auth/me`                              |
| 2     | `POST /auth/wechat/qrcode`、`POST /auth/wechat/poll`、`POST /auth/email/send`、`GET /auth/identities`、`POST /auth/identities/bind`、`DELETE /auth/identities/:id` |
| 9     | `GET/POST /projects`、`GET/PATCH/DELETE /projects/:id`、`GET/POST /projects/:id/diagrams`、`GET/PATCH/DELETE /diagrams/:id`                                        |
| 10    | `GET /admin/overview`、`GET /admin/users(+/:id)`、`GET /admin/projects`、`GET /admin/diagrams`、`GET /admin/system`、`GET /admin/logs`、`GET/PUT /admin/config`    |
| 11    | `POST /analytics/events`（批量）                                                                                                                                   |

## 9. 测试策略

- **Unit（Vitest）**：diagram-core 全部（Parser、Document 校验/迁移/转换、命令栈）、utils、api-server 纯逻辑（验证码服务、脱敏、会话工具）。核心资产必须有高覆盖。
- **Integration（supertest 直连 Express）**：auth 全流程、权限/所有权、限流与防滥用、Admin 越权、analytics 写入。
- **E2E/浏览器验收**：关键前端页面完成后本地起服务，检查 Layout/Overflow/响应式/空态/错误态/Loading/长文本/移动端（按阶段执行并记录 DEVLOG），不追求自动化 E2E 框架（Backlog）。
- **不追求 100% 覆盖率**；优先保护：Parser、Document 变换、Auth、Authorization、Ownership、API、DB 迁移。

## 10. 安全计划（每阶段同步）

| 主题         | 方案                                                                              | 阶段        |
| ------------ | --------------------------------------------------------------------------------- | ----------- |
| 密码哈希     | argon2id                                                                          | P1          |
| 验证码防滥用 | 发送冷却 60s / 单手机日限 / 单 IP 时限 / 5min 过期 / 一次性 / 5 次尝试 / 重放防护 | P1          |
| 会话         | HttpOnly+Secure(生产)+SameSite=Lax+Path=/；服务端可撤销；30 天滚动                | P1          |
| 登录暴力破解 | 密码错误计数锁定（按手机号）                                                      | P1/P12 复核 |
| CSRF         | SameSite=Lax（同站子域携带、跨站阻断）+ Origin 校验白名单                         | P1/P12      |
| XSS          | Vue 默认转义 + 导出 SVG 序列化时过滤 foreignObject/脚本                           | P5/P8       |
| 注入         | Prisma 参数化；JSON 文档边界 zod 校验                                             | P1 起       |
| 越权         | 统一 requireAuth/requireAdmin + 资源所有权检查（测试覆盖）                        | P1/P9/P10   |
| 手机号隐私   | 日志/Admin 展示一律 `138****5678` 脱敏                                            | P1 起       |
| 错误泄露     | 沿用 P0 掩蔽策略                                                                  | 已有        |
| 日志脱敏     | 沿用 redactSensitive + 扩展手机号/邮箱键                                          | P1          |
| Secret       | 全部环境变量；AUTH_PEPPER 生产必填                                                | P1          |

## 11. 运维计划

- **备份（P12）**：`scripts/backup-db.mjs`（sqlite `.backup` → gzip → 轮转保留 N 份）；异地策略文档化（对象存储/另一台机，按可用凭据落地）；`scripts/restore-db.md` + 实际恢复演练记录进 DEVLOG。
- **监控（P12）**：轻量——PM2 进程状态、`/health/ready`、磁盘/内存采样脚本 + Admin 系统状态页；不部署重型观测栈。
- **部署**：本地/CI 构建 → Staging（腾讯云）冒烟 → main+Tag → Production（搬瓦工，`pnpm deploy` 产物直传，禁止机上构建）。部署脚本与 runbook 落在 deploy/，当前环境无服务器凭据，开发到 **Production Ready**。

## 12. 阶段详情

> 每阶段十个属性：目标/范围/输入/输出/数据库/API/前端/测试/验收/退出。执行循环见第 14 节。

### Phase 0.5 — Foundation Hardening

- **目标**：为 P1+ 扫清集成与流程障碍。
- **范围**：① 三个前端 Vite dev 代理 `/api`、`/health` → localhost:3000；② 增加 `VITE_API_BASE_URL` 约定（默认同源空串）；③ 根 `pnpm verify` 门禁脚本（format:check+lint+typecheck+test+build）；④ DEVELOPMENT.md 同步。
- **输入**：P0 代码。**输出**：上述能力。**数据库/API/前端变化**：仅前端配置与根脚本。
- **测试**：现有 55 测试保持绿。**验收**：`pnpm verify` 全绿；dev 模式 diagram-web 可 `fetch('/health')`。
- **退出**：commit + DEVLOG。

### Phase 1 — 账户领域模型与会话认证

- **目标**：手机验证码登录（自动建户）+ 手机密码登录/设置 + 会话 + `GET /me`；diagram-web 接入登录 UI。
- **范围**：Prisma 模型（User/AuthIdentity/Session/VerificationCode）+ 首个 migration + DATABASE.md；SmsProvider 接口 + Mock（开发输出到日志，测试暴露 outbox）；验证码服务（哈希/过期/一次性/尝试上限/冷却/单手机日限/单 IP 时限）；argon2id 密码；Session 中间件（requireAuth）；auth 路由；packages/api-client（typed fetch + cookie）；diagram-web：Pinia 用户 store、顶栏账户入口、登录对话框（短信/密码两栏，微信位显示“下阶段开放”）、登出。AUTH_PEPPER 环境变量（生产必填）。
- **输入**：0.5 完成。**输出**：可登录/登出的真实账户体系。
- **数据库**：4 张表 + migration `init_auth`。
- **API**：见第 8 节 P1 行。**前端**：diagram-web 账户 UI。
- **测试**：验证码服务单测；auth 集成测试（发送冷却/上限、错误码/过期/重放/尝试上限、登录建户、密码设置与登录、me、登出、Cookie 属性、未授权 401）。
- **验收**：verify 全绿 + dev 实际走通验证码登录；ADMIN 角色字段存在但后台后续实现。
- **退出**：commit + DEVLOG + 文档（API/DATABASE/SECURITY/ARCHITECTURE）+ 计划状态。

### Phase 2 — 身份绑定与微信/邮箱 Provider 抽象

- **目标**：一个 DigitalScope Account 绑定 手机/微信/邮箱 多身份；微信扫码 Mock 全链路；邮箱验证码 Mock；账号中心页面。
- **范围**：WechatProvider（Mock：出票→模拟扫码确认页（仅 dev/test 挂载）→poll 换 openid）；EmailProvider Mock；bind/unbind（解绑保护：至少保留一个可登录身份）；账号中心页（身份列表脱敏、绑定/解绑、改密码、显示名）；显示名支持。
- **数据库**：复用 AuthIdentity；WechatLoginTicket 内存存储（单进程）。
- **API**：见第 8 节 P2 行。**前端**：diagram-web 登录对话框微信 Tab（Mock 标识）+ 账号中心。
- **测试**：绑定冲突（身份已属于他人）拒绝；解绑保护；微信 Mock 全流程；邮箱验证码复用防滥用逻辑。
- **验收/退出**：verify 全绿 + 浏览器验收登录三 Tab 与账号中心 + commit/DEVLOG/文档。

### Phase 3 — SQL Parser（MySQL DDL）

- **目标**：diagram-core 内自研 MySQL `CREATE TABLE` 解析器，输出类型化 AST；AST → ER 实体集合转换器。
- **范围**：词法分析器（反引号标识符/字符串/注释/数值/关键字）；递归下降解析：表名、列定义（类型含长度/unsigned/zerofill、NOT NULL、DEFAULT、AUTO_INCREMENT、UNIQUE、PRIMARY KEY、COMMENT）、表级约束（PRIMARY KEY(...)、UNIQUE KEY/INDEX、CONSTRAINT ... FOREIGN KEY ... REFERENCES、KEY/INDEX）、表选项忽略容错；多语句、末尾分号容错、中文注释；错误带行列信息（ParseError 聚合，尽力继续解析后续语句）；`astToErModel`（实体+字段+关系推导 1:n）。
- **输入**：真实风格 MySQL 5.7/8.0 DDL 样例集。**输出**：`parseSqlToAst`、`astToErModel` + 完整类型。
- **数据库/API**：无。**前端**：无（纯领域层）。
- **测试**：≥40 个单测（正常/边界/错误），含真实复杂样例（30+ 列、多 FK、中文 COMMENT、索引语法变体）。
- **验收**：解析器对样例集全通过、错误信息含行列。**退出**：commit/DEVLOG/ARCHITECTURE 更新。

### Phase 4 — DiagramDocument 领域模型 v1

- **目标**：框架无关的文档模型 + 校验 + 版本迁移机制 + SQL→文档转换 + 命令栈（undo/redo 纯函数）。
- **范围**：Document v1 schema（zod）：`{version, type:'ER', nodes[], edges[], viewport, settings, metadata}`；ER 节点/边类型（实体含字段数组：name/type/nullable/pk/unique/comment/default；关系边含端点字段引用与基数）；`validateDocument`、`migrateDocument`（注册表 + v1 恒等）；`erModelToDocument`（接 P3 输出）；命令栈（增量命令：addNode/moveNode/updateEntity/addField/… + apply/invert）；文档序列化。
- **测试**：schema 校验、转换器（含重名表/自引用 FK/循环依赖）、命令栈 apply/undo/redo 一致性。
- **验收**：从一段真实 SQL 得到合法 Document 并可往返。**退出**：commit/DEVLOG/ADR-002 落稿。

### Phase 5 — ER 渲染器与游客工作台

- **目标**：SVG 渲染 DiagramDocument；游客完整走通 输入 SQL → 生成 → 查看。
- **范围**：SVG 画布组件（viewBox 变换实现 zoom/pan/fit-view、滚轮缩放、空格/中键/空白拖拽平移）；ER 实体节点（表头+字段行，PK/FK/唯一/可空徽标，中英文字体测量）；关系边（正交折线路由 + 端点锚定 + 箭头/鸦脚标记）；**任务导向入口页**（选择"SQL → ER 图"进入工作区，为未来更多生成任务预留结构）；工作台页面（左：SQL 输入+解析按钮+错误列表；右：画布）；解析错误行内提示（行列定位）；工具页全新视觉设计（替换 P0 占位页，编辑器效率优先、三栏可折叠）；Pinia 编辑器 store；**面向搜索意图的路由与 metadata**（/sql-to-er-diagram 独立入口、title/description 含目标关键词）。
- **前端**：diagram-web 主体重做。**数据库/API**：无。
- **测试**：渲染挂载冒烟（必要时 happy-dom）；浏览器人工验收（见 DEVLOG）。
- **验收**：浏览器实际验证 渲染/缩放/平移/fit/错误提示/长文本/移动端可用。

### Phase 6 — 编辑器交互与本地草稿

- **目标**：可编辑 + undo/redo + 草稿不丢。
- **范围**：节点拖动（吸附网格可选）、点选/框选（可选）、属性面板（编辑实体名/字段增删改/类型/约束）、删除节点/字段、快捷键（Delete/Ctrl+Z/Y/Ctrl+S 触发保存或草稿）、命令栈接入 UI、IndexedDB 草稿（自动节流保存 + 恢复提示 + 多草稿槽）；未保存离开提醒。
- **测试**：命令栈 UI 集成、草稿服务单测（mock IndexedDB 或真环境）；浏览器验收。
- **验收**：刷新/关闭后草稿可恢复；undo/redo 正确。

### Phase 7 — 自动布局

- **目标**：一键高质量整理。
- **范围**：elkjs 动态 import（仅布局时加载）；Document→ELK graph→位置回写管线；预设（自左向右/自上而下/紧凑）；布局后 fit；手动布局不被静默覆盖（独立命令，可 undo）。
- **测试**：布局管线单测（确定性位置、全节点有坐标、无重叠断言）；大图（80 实体）性能冒烟。
- **验收**：浏览器实际检查布局质量（不重叠/可读）。

### Phase 8 — 导出与导入

- **范围**：SVG 导出（内联必要样式、过滤脚本）；PNG（SVG→canvas，2x 缩放，透明/白底可选）；JSON 导出/导入（校验+migrate+版本检查）；导出触发统计事件埋点。
- **测试**：序列化单测（无 script/foreignObject 残留）、导入校验拒绝坏文档。
- **验收**：浏览器实际导出打开验证。PDF 记 Backlog。

### Phase 9 — 云端项目与图表

- **目标**：登录用户保存/管理云端项目，严格所有权。
- **范围**：Project/Diagram 模型 + migration；REST（列表分页、创建、改名、删除软删、文档读写）；所有权中间件；编辑器 保存到云/另存为/打开；「我的项目」页（列表、搜索、删除）；游客登录后草稿上云引导。
- **测试**：集成（CRUD、401/404/越权 403、分页、软删）；浏览器验收。
- **验收**：两个用户互相看不到对方项目（测试+人工）。

### Phase 10 — 管理后台

- **范围**：requireAdmin；Admin API（总览统计、用户列表/详情（手机号脱敏、身份、会话数、状态）、项目/图表浏览、系统状态（health/版本/磁盘内存采样）、日志（最近事件/错误）、SiteConfig kv（维护模式开关）+ AdminActionLog）；admin-web 接入真实 API（登录复用账户体系 + 角色判定）、用户/项目/配置/状态页面；普通用户访问 Admin API 一律 403。
- **测试**：越权矩阵测试（匿名/USER/ADMIN × 各端点）。
- **验收**：浏览器验收 Admin 全页面。

### Phase 11 — 数据统计与 SEO

- **范围**：AnalyticsEvent 表 + 批量上报 API（节流/校验/限流）；客户端 tracker（页面访问、parse_success/failure、diagram_generated、export_png/svg/json、save_project、login_success）——事件设计服务于漏斗指标（打开→生成→导出→保存→回访）；main-web/diagram-web SEO（每路由 title/description/canonical/OG 动态注入、robots.txt、sitemap.xml、语义 HTML、面向"SQL 在线生成 ER 图/课设/毕业设计"等真实搜索意图的入口页文案）；Admin 统计页（轻量 SVG 图）。
- **测试**：上报校验/限流集成测试；sitemap/robots 可达。
- **验收**：浏览器验收 + Lighthouse 级别人工检查（无工具时以 HTML 审查代替）。

### Phase 12 — 安全加固与运维

- **范围**：暴力破解锁定复核、CSRF Origin 复核、安全自查清单过一遍（第 10 节全表）；备份脚本+轮转+恢复演练（本地模拟生产目录演练并记录）；监控脚本（disk/mem/backup 状态 + Admin 展示）；PM2/Nginx 终稿；生产 runbook；staging 冒烟脚本。
- **验收**：安全清单全绿 + 恢复演练成功记录。

### Phase 13 — 发布准备

- **范围**：版本 0.9.0；全量回归（verify + 浏览器全页走查）；DoD 清单逐项核验并记录；git tag `v0.9.0-rc.1`（按需）；PROJECT_PLAN 收口 + Backlog 归档。

## 13. 正式可上线版本 Definition of Done

用户无需登录可用 SQL→ER；Parser 稳定（样例集+错误路径全覆盖）；ER 正确显示；自动布局可用；编辑可用；SVG/PNG/JSON 导出可用；游客草稿不丢（IndexedDB + 恢复）；手机号认证完整（Mock SMS 边界清晰）；微信认证架构完整（Mock 全链路 + 生产 Provider 接口就位）；登录用户可存云端项目且严格所有权；Admin 权限安全（越权矩阵测试）；日志正常；安全检查通过；关键测试通过；Staging 冒烟脚本通过（或明确记录本地等价验证）；Production 部署文档完整；备份/恢复有方案且演练过；无已知 Critical/High 问题；所有 App 构建成功；文档与代码一致。

## 14. 执行循环与纪律（每阶段强制）

1. 阅读 PROJECT_PLAN 对应阶段 → 2. 确认依赖阶段已完成 → 3. 检查 Git Working Tree 干净 → 4. 实施 → 5. 新增/更新测试 → 6. lint → 7. typecheck → 8. tests → 9. build → 10. 运行时实际验证 → 11. 检查 git diff → 12. 更新 docs → 13. 更新 DEVLOG → 14. 更新 PROJECT_PLAN 状态 → 15. commit → 16. 进入下一阶段。

**失败规则**：lint/typecheck/test/build/关键验证/migration 任一失败 → 停止并修复，禁止带病推进。
**Git 规则**：自主 status/diff/add/commit（每 Phase ≥1 个清晰 commit），禁止 push；tag 仅在计划需要时。
**范围规则**：“以后可以做”的想法一律进 Backlog，禁止顺手开发。

## 15. Backlog / Future（不属本版本）

支付与会员（Pro/高级导出/云端额度/历史版本/AI 额度等商业化能力，需商业决策）、真实短信/微信/邮件 Provider 接入（需 Credentials）、AI 需求→图、Java→UML 类图、代码→流程图、需求→用例/时序图、软件工程项目级图推荐（Project→多 Diagram 的智能建议）、DigitalScope Tools 轻量工具站（JSON/Base64/时间戳等，SEO 引流）、status.digitalscopelab 服务状态页、account 独立二级域名应用、实时多人协作、社区（作品分享/讨论，后期）、模板市场、团队协作、移动端深度优化、E2E 自动化（Playwright）、CI 流水线、TS7/ESLint10/Vitest5 工具链升级、导出 PDF、对象存储（大文件需求出现时）。

---

# 第二轮：Pre-Staging Hardening + Product Capability Upgrade（v0.10.0-rc.1）

> 目标：修复审查确认的全部源码问题，新增陈氏 ER 图正式产品能力，完成关系型 ER 的布局/路由/导出/语义增强，达到「本地就绪可进腾讯云 Staging」。**本轮不连接任何服务器、不部署、不 push。**

- **计划版本**：2.0（2026-09-05 制定，基于 R0 全仓审查）
- **目标版本**：0.10.0-rc.1

## R0 审查结论（全部经源码逐项验证）

确认存在：命令栈 `size` 为创建时冻结值；`removeFieldCommand.revert` 从已删除文档查找字段必然失效；`migrateDocument` 为恒等空转；普通 `KEY` 被误判 UNIQUE；BIND 用途验证码可未登录发送；验证码先建库后发送且失败不清理；微信票据登录后未消费可重放；会话每个请求写 `lastSeenAt`；analytics 相对端点在生产打到页面域；analytics 路由无 optionalAuth（userId 恒空）；`groupBy(type, createdAt)` 高基数聚合；`BODY_LIMIT 1mb` 小于文档 2MB 上限（倒挂）；viewport 从不写回保存/草稿/导出；忽略草稿未清 IndexedDB；导出丢 parallel laneIndex；边路由 H-V-H 无避障且 O(E×N)、自环穿过自身；`.example` 域名硬编码于 sitemap/index.html/canonical；备份产物为二进制快照却命名 `.sql.gz`；Prisma CLI 仅 devDeps（生产 `migrate deploy` 断链）；Admin config 接受任意键；`PASSWORD` purpose 定义但不可达；ALTER TABLE 不支持；无关系语义（基数/参与/名称）；无 Chen。Provider 直接绑定 Mock 实例。

未确认/不成立：无（以上全部命中）。

## 阶段划分（依赖有序）

| Phase | 名称                                                                                                        | 依赖  | 状态 |
| ----- | ----------------------------------------------------------------------------------------------------------- | ----- | ---- |
| R1    | 生产配置统一（API Base/Site URL/analytics 端点/域名策略）                                                   | R0    | ⬜   |
| R2    | 认证与 Provider 加固（选择器/生产守卫/验证码/票据防重放/会话节流）                                          | R0    | ⬜   |
| R3    | 数据生命周期与 SQLite 加固（retention/维护脚本/WAL/聚合 SQL 化/体积对齐）                                   | R2    | ⬜   |
| R4    | SQL Parser 与 ER 语义（index 修复/ALTER TABLE/复合 FK/重复告警/基数与参与推断）                             | R0    | ⬜   |
| R5    | DiagramDocument v2（语义模型 + 双视图状态 + v1→v2 迁移 + 命令栈修复）                                       | R4    | ⬜   |
| R6    | 关系型渲染加固（几何索引/避障正交路由/自环/基数标签/导出一致与防裁）                                        | R5    | ⬜   |
| R7    | 陈氏 ER 图（语义投影/关联表检测/布局/渲染/编辑/导出/视图切换）                                              | R5    | ⬜   |
| R8    | Analytics/SEO/隐私/Admin 保护（optionalAuth/props 白名单/最后管理员/配置白名单/no-store/草稿清除/视口落盘） | R1,R3 | ⬜   |
| R9    | 发布打包与部署准备（源码/发布包脚本+密钥安全检查/备份后缀/迁移链路/PM2/Nginx 真实域名/文档一致）            | R1-R8 | ⬜   |
| R10   | 全量回归（Clean Install/新鲜迁移/生产级构建与产物检查/浏览器验收全流程/DoD/Tag v0.10.0-rc.1）               | 全部  | ⬜   |

## 不变量

- DiagramDocument v2：一份 ER 语义数据 + 两种 notation 视图（Relational/Chen 各自布局与视口），语义编辑双向同步，v1 云端数据无损迁移（ADR-010）
- Production 禁止 Mock Provider 静默运行；无 Credentials 时对应登录方式显式 disabled
- 20GB/1GB 约束不变：不引入 Redis/ES/MQ/K8s/SSR；单 Node 进程 + Nginx 静态
- 每阶段全门禁（format/lint/typecheck/test/build）失败即停

---

# 第三轮：Full Diagram Feature Completion + Feature Freeze（v0.11.0-rc.1）

> Staging 前最后一次大规模功能扩展。完成后 FEATURE FREEZE：不再新增图种，下一阶段直接进入腾讯云 Staging。

- **计划版本**：3.0（2026-09-05，基于 F0 展示页审计）
- **目标版本**：0.11.0-rc.1

## F0 展示页审计（真实代码逐行核对，范围唯一事实来源）

### diagram-web 首页任务卡（apps/diagram-web/src/pages/HomePage.vue）

| 卡片            | 展示文案承诺                                | 审计状态                                                             | 本轮处理                                                                                                                                                                                           |
| --------------- | ------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL → ER 图     | 粘贴 MySQL 建表语句自动生成 ER 图           | IMPLEMENTED（Relational+Chen 双表示法、编辑/布局/导出/云端全部可用） | 保持，零回归                                                                                                                                                                                       |
| Java → UML 类图 | 「从实体类代码生成标准 UML 类图」（规划中） | PLACEHOLDER                                                          | **本轮实现**：确定性 Java 类解析器 → UML 类图生成 + 完整编辑器                                                                                                                                     |
| 需求 → 时序图   | 「描述业务流程，生成时序图」（规划中）      | PLACEHOLDER                                                          | **本轮实现**：结构化交互脚本 → UML 时序图（确定性 DSL 解析，非 AI）+ 完整编辑器；卡片文案按 Feature Truth 修正为「交互脚本 → 时序图」以准确描述真实输入形态（纯自然语言→图属于 AI 能力，明确不做） |
| 代码 → 流程图   | 「把逻辑代码可视化为流程图」（规划中）      | PLACEHOLDER                                                          | **本轮实现**：结构化流程脚本 → 流程图（确定性 DSL 解析）+ 完整编辑器；文案修正为「流程脚本 → 流程图」（任意代码→流程图的确定性解析不现实，不虚假承诺）                                             |

### main-web

- 首页模块卡/hero 仅提到「SQL 到 ER 图、UML 等工程图」——「等」未列出具体图种承诺；本轮完成后 UML 类图/时序图/流程图即真实可用，文案与事实一致（Hero 副标微调避免过度承诺）。
- 未在任何展示页出现的图种：**UML 用例图、UML 活动图、DFD、系统架构图、功能模块图**——按第一原则**不新增**，写入 Backlog（Feature Freeze）。

### Chen ER

作为 ER 的表示法（非独立图种），已在 v0.10.0 完整实现并保持。

## 冻结的图种范围（DiagramType）

`ER`（notation: relational | chen）｜`UML_CLASS`｜`UML_SEQUENCE`｜`FLOWCHART`。本轮结束前冻结；Mind Map / BPMN / State / Deployment / Component / Network / Org Chart 等一律 Backlog。

## 阶段划分

| Phase | 内容                                                                                                            | 依赖  | 状态 |
| ----- | --------------------------------------------------------------------------------------------------------------- | ----- | ---- |
| F0    | 展示页审计 + 范围冻结 + 计划                                                                                    | —     | ✅   |
| F1    | 共享图形平台：DiagramType 注册表 + Graph 语义模型（elements/connections）+ 通用命令/校验接口 + 文档 Schema 扩展 | F0    | ✅   |
| F2    | UML 类图：领域模型/校验/布局/渲染/编辑器/Java 解析器/示例/测试                                                  | F1    | ✅   |
| F3    | UML 时序图：脚本 DSL 解析/专用布局/编辑器/测试                                                                  | F1    | ✅   |
| F4    | 流程图：脚本 DSL 解析/布局/渲染/编辑器/测试                                                                     | F1    | ✅   |
| F5    | 统一 UX：三个新编辑器路由与入口页 / 草稿（按图种隔离）/ 云端保存 / 项目页类型徽标 / Analytics 图种属性          | F2-F4 | ✅   |
| F6    | Feature Truth 复扫 + 全量回归 + Clean/Production-like 验证 + 打包 + Tag v0.11.0-rc.1                            | 全部  | ✅   |

## 不变量

- ER（Relational + Chen）零回归（现有全部测试持续通过）
- DiagramDocument 单一文档核心（v2 envelope + 按 diagramType 判别的 semantic），不复制保存格式
- 一个共享编辑器平台（viewport/拖拽/选择/命令/草稿/云端/导出），图种只注册：元素种类/Schema/校验/渲染器/布局/生成器
- 编辑与生成分离：Generator（SQL/Java/DSL）→ Document → Editor；无生成器也可空白手绘完整创建

## 16. 文档地图

| 文档                 | 更新时机                                                              |
| -------------------- | --------------------------------------------------------------------- |
| PROJECT_PLAN.md      | 每阶段状态/范围调整                                                   |
| DEVLOG.md            | 每阶段追加（日期/阶段/内容/架构与 DB 变化/依赖/测试结果/遗留/Commit） |
| docs/decisions/ADR-* | 重要架构决策时新增                                                    |
| ARCHITECTURE.md      | 架构变化时                                                            |
| API.md               | API 变化时                                                            |
| DATABASE.md          | Schema 变化时（P1 建立）                                              |
| SECURITY.md          | 安全机制变化时                                                        |
| DEVELOPMENT.md       | 开发流程变化时                                                        |
| DEPLOYMENT.md        | 部署方案变化时                                                        |

---

# C 轮：Final Pre-Staging Correction + Complete Diagram Matrix + Deployment Artifact Hardening（v0.12.0-rc.1）

前置：v0.11.0-rc.1（tag 44ebf47）。旧规则"真实展示页是图种唯一事实来源"废止——最新产品要求优先。

## C0 Audit Reconciliation（已完成，逐项实测验证）

| 审计项                        | 实测结果                                                                                                  | 处置                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| BLOCKER1 生产 API Base URL    | 确认：生产构建未注入 VITE_API_BASE_URL → apiBaseUrl='' 同源请求                                           | C1：.env.production + verify 脚本                                         |
| BLOCKER2 Release 混入 DB      | 确认：dev.db/test.db/-wal/-shm 在包内                                                                     | C1：排除 + 硬审计失败                                                     |
| BLOCKER3 workspace:* 不可部署 | 确认：api-server/package.json 含 workspace:* 且无 workspace 包                                            | C1：自包含 Release 清单（workspace 包已 tsup 内联 → 剥离 workspace 依赖） |
| Prisma 生产链                 | 确认风险：prisma CLI 在 devDeps                                                                           | C1：Release 清单携带 prisma 依赖 + 实测 migrate deploy                    |
| Multiplicity regex            | 确认：`/^(\d+\.\.\d+\|\d+\|\*)$/` 不接受 `1..*`/`0..*`                                                    | C2 修复+单测                                                              |
| Delete→Undo 位置丢失          | 确认：commands-graph revert 写 {0,0}                                                                      | C2 快照含位置+单测                                                        |
| Import Error UI               | ALREADY FIXED：shell 已渲染 importError（GraphEditorShell.vue v-if 分支）                                 | 记录验证依据                                                              |
| Graph Schema 太宽             | 确认：superRefine 仅校验 kind 白名单+name                                                                 | C2 按 DiagramType×Kind data schema 校验                                   |
| 路由非避障                    | 确认：仅 H-V 直连                                                                                         | C2 避障正交路由+几何测试                                                  |
| Export Bounds 仅节点          | 确认                                                                                                      | C2 纳入连线/自环/标签/特殊形状                                            |
| Provider 状态伪装             | 确认：tencent/wechat 选择时 enabled=true 但实现为 null                                                    | C2 Capability State（disabled/mock/configured/unavailable）               |
| Maintenance 入 Release        | 部分：backup/restore/health 在包内，maintenance 编译入口缺失                                              | C1 补齐                                                                   |
| PM2/Nginx                     | PM2 名称/fork/1 实例正确；Nginx 主域名 server_name 出现 3 次（HTTP+www+canonical 预期，需验证非重复定义） | C1 复查                                                                   |

## 阶段

| Phase | 内容                                                                                                                                                                    | 依赖  | 状态 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---- |
| C0    | 审计复核（上表）                                                                                                                                                        | —     | ✅   |
| C1    | 生产构建配置 + Release 工件修正（.env.production / verify:production-build / 打包硬审计 / 自包含 API 制品 / maintenance 入包 / Prisma 链 / Nginx/PM2/部署文档单一真相） | C0    | ⬜   |
| C2    | 平台加固（Undo 位置 / 多重性 regex / 类型化 Schema Registry / 避障路由 / Export Bounds / Provider State / 统一埋点 diagram_opened·saved·exported）                      | C1    | ⬜   |
| C3    | 时序图补完：专用语义模型（participants/messages/activations/fragments）+ alt/opt/loop + v0.11 graph 数据迁移 + DSL/编辑/导出                                            | C2    | ⬜   |
| C4    | UML 用例图（Actor/UseCase/Boundary + association/include/extend/generalization + 边界自动包裹布局）                                                                     | C2    | ⬜   |
| C5    | UML 活动图（初始/动作/决策/合并/分叉/汇合/终止 + guard + 泳道）                                                                                                         | C2    | ⬜   |
| C6    | DFD（Yourdon/DeMarco 单标准，ADR 记录 + level 元数据 + 直连校验）                                                                                                       | C2    | ⬜   |
| C7    | 功能结构图（层级模型 parentId + 环预防 + 树布局 TB/LR）                                                                                                                 | C2    | ⬜   |
| C8    | 架构图（15+ 预置组件类型 + 自定义组件 + Group/Layer 参与布局 + 协议标签）                                                                                               | C2    | ⬜   |
| C9    | 统一 UX：落地页 10 图种分组 / 路由 / 项目徽章全覆盖 / Admin 类型筛选 / 示例模板                                                                                         | C3-C8 | ⬜   |
| C10   | 文档与 Feature Truth：README/CHANGELOG/DEPLOYMENT 单一真相/RUNBOOK/API/ARCHITECTURE/DATABASE 同步                                                                       | C9    | ✅   |
| C11   | 全量本地回归：clean install / fresh DB / production-like / 每图种 E2E / 视觉验收 / 规模夹具 / 安全回归                                                                  | C10   | ✅   |
| C12   | 最终 RC：版本 0.12.0 / 双工件 / Dry Deployment 演练 / tag v0.12.0-rc.1                                                                                                  | C11   | ⬜   |

## 冻结范围（最终首发矩阵，9 类）

ER（RELATIONAL/CHEN）· UML_CLASS · UML_USE_CASE · UML_SEQUENCE · UML_ACTIVITY · FLOWCHART · DFD · ARCHITECTURE · FUNCTIONAL_MODULE。
禁止本轮新增：State/BPMN/MindMap/Component/Deployment/Network/OrgChart（Backlog）。

## 不变量

- 旧数据全兼容：v1 ER / v2 ER（无 kind）/ v0.11 graph（UML_SEQUENCE graph→sequence 迁移）全部可打开
- 共享平台不复制：五类新图全部注册进 GraphEditorShell/Canvas/Inspector/Store/命令/草稿/云端/导出
- Sequence 专用语义模型（不塞进自由 Graph）；公共 Save/Draft/Export/Command/Project 复用
- 服务端按 DiagramType 白名单验证文档；Prisma Diagram.type 仍为 String 不迁移
- 每阶段门禁全过才进下一阶段

---

# G 轮：v0.12.1 Final Staging Gate Fix（2026-09-06）

唯一目标：修复 v0.12.0-rc.1 独立复审发现的 Staging 阻塞/高风险问题。禁止新功能/新图种。

## G0 Audit Reconciliation（逐项实测，全部确认存在）

| #   | 审计项                              | 实测                                     | 处置                              |
| --- | ----------------------------------- | ---------------------------------------- | --------------------------------- |
| B3  | Staging/Production API 配置模型冲突 | 生产 URL 构建期写死                      | G1 One Artifact + Runtime Config  |
| B4  | BODY_LIMIT 三层不一致               | .env.example=1mb / 源码 3mb / Nginx 未设 | G2 统一 3mb+3m+2MiB 链            |
| H7  | Parallel Edge 生产层未启用          | OrthogonalEdgeLayer 无 parallelIndex     | G2 共享索引（Canvas+Export 同源） |
| H10 | restore-rehearsal 仓库路径          | createRequire(apps/api-server/...)       | G2 Release 布局感知               |
| H13 | Release 无 lockfile                 | semver 范围不可复现                      | G4 lockfile + frozen install      |
| H16 | 主站旧状态文案                      | P0/构建中/预备页/将支持 残留             | G3 真实文案（RC/Preview）         |
| H18 | Diagram 能力描述过度                | "输入…生成"未区分手绘图种                | G3 Feature Truth Matrix           |
| H20 | 日志记录 search 原文                | redact 键模式缺 search/email             | G3 PII-aware + 测试               |
| M23 | Sitemap 未覆盖新图种                | 仅旧路由                                 | G3 补 9 公开工具页 + 私页 noindex |
| M26 | health-check 测错对象               | process.memoryUsage()=CLI 自身           | G3 移除误导指标                   |
| M28 | getDiagram 未反序列化               | JSON.parse 直返                          | G3 deserialize 读取（不回写）     |
| M31 | Source 工件缺 env 模板              | ^\.env 排除误伤 example                  | G4 allowlist                      |

## 阶段

| Phase | 内容                                                    | 状态 |
| ----- | ------------------------------------------------------- | ---- |
| G0    | 审计复核                                                | ✅   |
| G1 ✅ | Runtime Config / Artifact 模型                          | ⬜   |
| G2 ✅ | BODY_LIMIT / Parallel Edge / 脚本路径 / Smoke           | ⬜   |
| G3 ✅ | 隐私 / SEO / Feature Truth / Cloud Read / Health        | ⬜   |
| G4 ✅ | Release 可复现（lockfile/frozen/env 模板/staging 模板） | ⬜   |
| G5 ✅ | 全量回归                                                | ⬜   |
| G6 ✅ | 打包 0.12.1 + Dry Deployment（双配置） + tag            | ⬜   |
