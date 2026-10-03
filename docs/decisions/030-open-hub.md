# ADR-030：开源台 DigitalScope Open 立项——api 域模式 + 静态前台 + open.* 子域

- 状态：已接受（2026-10-03，用户批准 open 域名与整体构思）
- 影响范围：生态域名版图（DOMAIN_PLAN）、部署拓扑（DEPLOYMENT_TOPOLOGY）、
  统一 API（digitalscopelab-api 新增第 4 个 Prisma 库 dsl_open）、
  DigitalScope Admin（第 6 个产品模块）、新仓 digitalscopelab-open、
  主站生态配置（digitalscopelab-main 第七员）
- 关联：ADR-020（apex 与域名归属）、ADR-022（统一后台与产品命名空间）、
  ADR-025（部署注册表）、ADR-027（跨仓包镜像）、ADR-029（最小接入先例）、
  NEW_PRODUCT_INTEGRATION_GUIDE.md、DIGITALSCOPE_OPEN_PLAN.md（执行事实源）

## 背景与动机

作者持续产出小工具与实验项目，缺少一个"只发布自己作品"的分发门户：像 GitHub 的
Releases + 项目主页（介绍 / 源码浏览 / 多版本安装包下载 / sha256 校验），但不需要
任何社交能力。生态内已有 tools._（浏览器内即用工具）与该需求**互补而非重叠**：
tools 是"在线用"，Open 是"下载取"——同一工具可双站互链（在线版 tools._ /
发行版 open.*）。

约束：

1. A 机（1GB）已承载 api/blog/intelligence 四个 PM2 进程，不能再加常驻服务；
2. 生态铁律禁止第二套 Admin 与跨仓 import；
3. 未上线产品不得在公开站露出假入口（铁律 12）。

## 决策

1. **产品与域名**：DigitalScope Open（开源台），`open.digitalscopelab.com`，
   A 机。命名遵循生态子域制度（功能词优先 / 一名到底 / 单词无连字符 / 基建词
   保留：www/mail/status/docs/cdn/static/assets/dl/staging/dev 不给产品用）。
   不设 dl.\* 子域——下载走 open.\* 同域 `/dl/` 反代 api 计数端点。
2. **仓落位**：新仓 `apps/digitalscopelab-open`（独立 Git 仓，npm 单包，
   Vue 3 + vite-ssg 纯静态双语，架构对齐 main 仓；一名到底：dsl_open /
   prisma-open / @prisma-open/client / OPEN_* env / admin /open / nginx 70-open）。
3. **后端 = api 仓第 4 个 Prisma 库**（MySQL `dsl_open`，api 仓持有 schema 与
   迁移）：OpenProject / OpenRelease / OpenArtifact / OpenSourceFile。未配置
   OPEN_DATABASE_URL 时 open 端点族 503，不影响既有服务（模块边界，同 Blog/Main）。
4. **公开态实时装配**（Blog status 直读模式，非 Main 快照模式）：逐项目/逐版本
   发布语义下省两张快照表与显式 Publish 步骤；公开不变式（仅 PUBLISHED 可见、
   项目上架必须已有可下载版本）在服务端强制。
5. **发布链复刻 Main**：变更后 HMAC Webhook → `POST /api/v1/hooks/open/rebuild`
   （X-DSL-Timestamp/Signature ±300s + 防重放 + 双密钥）→ 受控 argv
   OPEN_REBUILD_COMMAND 重建静态站；前台构建期经
   `GET /api/v1/cms/open/published`（X-CMS-Token，复用 CMS_READ_TOKEN 轮换机制）
   拉取公开态，local 空内容源为诚实回退。
6. **下载分发**：包文件落 `${MEDIA_DIR}/open/<slug>/<version>/<filename>`
   （上传流式 sha256+size）；公开端点 `/api/v1/open/dl/:slug/:version/:filename`
   （匿名 + 专用限流 60/min/IP + 计数）；生产 `OPEN_DL_X_ACCEL=true` 时
   X-Accel-Redirect 交 nginx internal location 吐文件，开发/测试 res.sendFile。
7. **Admin 接入**：admin 仓注册第 6 个 ProductDefinition（/open 模块：项目列表 +
   项目编辑发布，含源码文件与版本/安装包管理）；zh 单语（Admin 政策）。
8. **语言政策**：open 公开站 UI zh/en 完整对应；项目介绍内容级 locale 独立
   （zhCN 必填、enUS 可缺省，en 树不机器假翻译——Blog 条款同族）。
9. **端口**：dev 5177 / 本地评审 3700；生产零常驻进程、零端口占用。

## 上线闸门（与 ADR-029 同构）

- 主站 ecosystem：open 条目先以 `status:'beta' + url:null` 落库（本 ADR 随行变更），
  部署完成后一行翻 `url: productUrls.open + status:'live'` 随主站发版；
- 服务器侧（用户操作）：DNS → certbot → nginx 70-open → 生产 env
  （OPEN_DATABASE_URL/Webhook 三件套/OPEN_DL_X_ACCEL）→ dsl_open migrate →
  首个真实项目发布验证 /dl 下载；
- 备份：mysql-backup.sh 库清单加 dsl_open。

## 后果

- **正面**：个人项目分发闭环（admin 三分钟发布→前台自动排版→同源下载+哈希校验）；
  A 机仅增静态文件与既有 api 的少量负载；与 tools.* 形成双站互补。
- **代价**：api 仓第 4 个 Prisma schema 的维护与连接数；新仓双语站的长期维护。
- **数据**：`dsl_open` 归 api 仓（schema/迁移/写入），每日 mysqldump 并入既有 cron。
