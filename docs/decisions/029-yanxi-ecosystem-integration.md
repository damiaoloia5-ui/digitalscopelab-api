# ADR-029：研析 YanXi 并入生态——独立部署 + 最小接入（双主机拓扑）

- 状态：已接受（2026-10-02，用户多轮裁定）
- 影响范围：生态域名版图（DOMAIN_PLAN）、部署拓扑（DEPLOYMENT_TOPOLOGY，新增第二
  主机）、主站生态配置（digitalscopelab-main）、Main CMS 登记数据、研析仓
  （digitalscopelab-yanxi）
- 关联：ADR-020（apex 与域名归属）、ADR-022（统一后台与产品命名空间）、
  ADR-025（部署注册表）、NEW_PRODUCT_INTEGRATION_GUIDE.md（本 ADR 是其
  「最小接入」先例的正式化）

## 背景与动机

研析（YanXi，考研真题智能训练平台）是生态首次吸收的**外部完整产品**：
Java 21 + Spring Boot 4.1 模块化单体（15 Maven 模块 / MyBatis-Plus / Flyway /
JWT Bearer）+ Python FastAPI AI Worker（PaddleOCR 采集管线，Provider 默认
Mock）+ MySQL 8.4 / Redis / MinIO，四端（Web / Admin / Mobile / Desktop），
git 历史完整，staging 7 容器等价验证通过（STAGING_READY）。

约束：

1. 生产 A 机（1GB）承载现有生态已 ~950MB 贴顶，研析 JVM 栈无法并入；
2. 用户拥有第二台服务器（4GB / 20GB+），资源充裕；
3. 研析内容未达标（PUBLISHED 19 题 / 需求 408），铁律 12 要求未上线不露脸；
4. 生态铁律禁止跨仓 import 与第二套生态级 Admin。

## 决策

1. **仓落位**：研析仓整体迁入 `apps/digitalscopelab-yanxi`（独立 Git 仓，
   历史完整保留；同盘移动，2026-10-02 执行）。仓内工程自成体系（pnpm
   workspace + Maven + uv），与生态零共享包、零代码耦合，不触发 ADR-027。
2. **部署**：整栈以既有 Docker Compose 形态独立部署于第二主机 B；生态进入
   **双主机拓扑**（A=现有生态五仓，B=研析）。B 机端口/进程/备份在
   DEPLOYMENT_TOPOLOGY.md 登记；公网仅 80/443。
3. **域名**：`yanxi.digitalscopelab.com` → B（DNS 用户已于 2026-10-02 解析）。
4. **接入模式 = 最小接入**：
   - 主站（digitalscopelab-main）ecosystem 配置新增 yanxi 条目
     （status=beta、url=null 未上线不出链；上线时切 url+live 随主站部署）；
   - Main CMS ServiceItem 登记（status=development、visibility=HIDDEN、
     url=登记域名），发布校验强制 development→HIDDEN 与铁律 12 对齐；
   - **不**注册 admin-web ProductDefinition、**不**建 api-server 代理模块
     （推迟至实际运营需要时按 intelligence 代理模式接入）。
5. **研析自带 React Admin 的定位**：产品域内部内容生产工作台（知识树/审核/
   采集管线），仅 B 机 localhost/白名单可达，不占生态域名、不公网——登记为
   **过渡态**（TECH_DEBT），非生态第二后台。
6. **用户体系边界**：C 端学生账号（sys_user / JWT / refresh 轮换）归研析
   产品域，不入生态统一 auth；生态统一 auth（api 仓）仅辖管理员身份。
7. **AI Worker 镜像双口味**：依赖基线 CPU（PyPI paddlepaddle）+ `gpu` 可选组
   （cu126 官方源，tool.uv.conflicts 互斥）；服务器默认 CPU 构建，本机 GPU
   开发以 `--extra gpu` / `YANXI_WORKER_FLAVOR=gpu` 构建。原 worker.Dockerfile
   COPY 上下文与 staging-up.sh 不一致的历史问题一并修复。
8. **语言政策**：研析产品 UI 纯中文（目标用户为中国大陆考生，用户裁定，
   属 Blog 条款的域内放宽）；生态侧露出物（主站卡片文案、CMS ServiceItem）
   双语完整。

## 上线闸门（HIDDEN → PUBLIC 切换前置条件）

- 题库内容达标（目标 408 题 PUBLISHED，或用户另行裁定的公开门槛）；
- 真机批次（Windows/Android）与压测通过；
- 主站 `ecosystem.ts`：yanxi url null→登记域名、status beta→live（代码变更
  随主站发布）；
- Main CMS：yanxi status→online、visibility→PUBLIC → Publish；
- 检查 noindex/robots 状态与大陆访问延迟。

## 后果

- **正面**：A 机零扰动；研析部署与内容运营独立演进；接入面最小、完全可回退。
- **代价**：双主机运维成本（两份 Nginx/证书/备份 cron）；研析管理入口暂在
  产品自身而非统一后台（过渡态登记，接入时机由运营需要触发）。
- **数据**：`dsl_yanxi` 归 B 机 compose MySQL；备份对齐生态 Runbook
  （mysqldump 每日 cron + 7 天轮转 + 异地拉取），MinIO 资产镜像同步。
