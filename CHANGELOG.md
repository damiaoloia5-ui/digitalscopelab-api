# 更新日志

## v0.12.0-rc.1（2026-09-06）

发布候选：进入腾讯云 Staging 前的最终本地版本。功能冻结（9 类图种，见 ADR-017）。

### Added

- **五类新图种**（全部运行在统一图形平台）：UML 用例图（系统边界自动包络、
  «include»/«extend»/泛化）、UML 活动图（初始/决策/分叉/汇接/终点、守卫、泳道）、
  数据流图 DFD（Yourdon/DeMarco 单标准、非法直连校验、dfdLevel 层级元数据）、
  功能结构图（contains 层级树、环/多父预防）、架构图（19 预置 + 自定义组件、
  分组/分层包络、协议与双向连接）
- **时序图补完（专用语义模型 ADR-016）**：participants/messages/activations/
  fragments；激活条与 alt/opt/loop 组合片段；DSL 支持 activate/deactivate 与
  alt/opt/loop…end 块；v0.11 graph 语义文档解析层自动升级（用户数据零丢失）
- **统一埋点**：diagram_created/opened/saved/exported + diagramType/exportType/
  elementCount/connectionCount（严格白名单，无用户内容）
- 管理概览每图种分布（groupBy type）；项目页类型徽章与按类型跳转；DFD 层级选择器
- `verify:production-build` 门禁脚本；Release 工件硬审计（文件清单计数输出）

### Changed

- **部署文档单一真相**：只保留 Artifact Deploy 流程（生产不 git pull）；
  RUNBOOK 回滚改工件化
- Nginx 示例修复主域名 80 端口重复 server 块（第二个块会被忽略并告警）
- HomePage 重构为三组十图（数据库设计/UML 建模/软件设计），全部真实可用
- 避障路由升级（ADR-015）：16 侧对候选 × 无关节点碰撞过滤 × 最短择优；
  平行边 lane 偏移；容器（边界/泳道/分组）不作障碍

### Fixed

- **[BLOCKER] 生产 API 地址**：三前端 .env.production 注入
  https://api.digitalscopelab.com（此前生产构建回退同源导致跨域请求错误）
- **[BLOCKER] Release 工件混入数据库**：dev.db/test.db/WAL/SHM 打包排除 +
  硬审计失败即中止（此前工件携带开发数据库）
- **[BLOCKER] workspace 依赖不可部署**：Release 生成自包含 api-server 清单
  （剥离 workspace:*（已内联）、prisma CLI 入生产依赖、start/migrate/maintenance
  脚本），解压后 `pnpm install --prod` 即可运行
- **[BUG] 删除→撤销位置丢失**：快照包含位置（移动→删除→撤销回到移动后位置，
  而非 0,0）
- **[BUG] 多重性校验**：接受 1.._/0.._（原 regex 拒绝开区间）
- **[BUG] Graph Schema 过宽**：按 DiagramType 的 element/connection data schema
  收紧（跨图种 data 互不接受；import/cloud/server 共闸）
- **[BUG] 导出裁切**：取景纳入连线折线/自环/标签
- **[SECURITY] Provider 状态伪装**：tencent/wechat 未接入实现时对外
  unavailable + enabled=false（capabilities 透出 state；禁止"显示可用实为空实现"）
- **[UI] devCode 调试提示**：生产构建 DCE 剔除（import.meta.env.DEV 门控）

### Security

- 生产构建扫描零容忍：localhost/127.0.0.1/.example/mock-provider/devCode
- Release 工件扫描零容忍：数据库/.env/私钥/node_modules/coverage/git
- 安全回归全过：Auth/Session/CORS/Admin/Ownership/Mock Guard/埋点 PII

### Deployment

- 工件布局与服务器目录一一对应（api-server → /opt/digitalscopelab/api-server；
  web → /var/www/*）；maintenance/backup/restore 运行时入口随包携带
- Prisma 生产链验证：Release 清单含 prisma CLI，`pnpm install --prod` →
  `prisma migrate deploy` 可执行（Fresh DB 演练见 DEVLOG）

## v0.11.0-rc.1（2026-09-05）

统一图形平台 + UML 类图 + 交互脚本时序图 + 流程脚本流程图（详见 docs/DEVLOG.md）。

## v0.10.0-rc.1（2026-09-04）

上线前加固 + 陈氏 ER + DiagramDocument v2 + 避障路由 + 生产部署工件链。

## v0.9.0-rc.1（2026-09-03）

认证/安全/日志/限流/Prisma 基线与三前端骨架。
