# ADR-026：platform 仓拆分为 diagram / admin / api 三仓

- 状态：已接受（2026-09-07，生态治理指令确认 D1–D6）
- 影响范围：仓库结构 / 工具链 / 发布工件 / 部署注册表
- 关联：修订 ADR-001（作用域收窄）、ADR-018（One Artifact→每仓工件）、ADR-025（仓库列）；
  ADR-022/023/024 语义不变（仅路径前缀变化）；新增 ADR-027（跨仓包镜像契约）

## 背景与动机

Ecosystem v1 完成后，digitalscopelab-platform 单仓同时承载三类产品职责
（Diagram 产品、DigitalScope Admin、统一 API）。内部边界虽清晰
（Product Registry / API 模块 / ADR-022 模块隔离），但仓库级职责混合，
不利于按产品独立演进与长期维护。

## 决策

1. **三仓结构**（工作区 `apps/` 下，均为独立 Git 仓，无 remote）：

   | 仓                      | 内容                                                                                                                                         | 来源                                                                                    |
   | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
   | digitalscopelab-diagram | apps/main-web（Landing）+ apps/diagram-web（编辑器）+ packages/{analytics, api-client†, config, diagram-core, types†, ui}                    | **platform 原仓原地演变**（目录更名 + git rm 移出拆分路径；完整 hash 链保留）           |
   | digitalscopelab-admin   | apps/admin-web + packages/{api-client†, config, types†, ui†}                                                                                 | git filter-repo 自 platform 备份抽取（路径过滤历史，提交信息/作者/日期保留，hash 重写） |
   | digitalscopelab-api     | apps/api-server（含 prisma×3）+ packages/{config, diagram-core†, types, utils} + deploy/（nginx/pm2/backup/staging/production 基础设施锚点） | 同上                                                                                    |

   † = 受控镜像（见 ADR-027）。

2. **Git 历史保全**：diagram 仓为 platform 谱系延续（HEAD 直接叠在原
   `44b79bd` 之上，被移除路径的历史仍可 `git log --follow` 追溯）；
   admin/api 仓经 `git filter-repo --paths-from-file` 抽取，仅携带相关路径历史。
   全程不 push、不添加 remote、不 reset --hard；迁移前有文件级备份
   （`.migration-backup/2026-09-07-platform-split/`，含恢复演练凭据）。

3. **包消费机制不变**：各仓自身仍为 pnpm workspace（`apps/* + packages/*`），
   内部包继续 `workspace:*` 源码消费（ADR-001 机制保留，作用域从"全生态单仓"
   收窄为"各仓内部"）。app 源码零改动（import 路径全部不变）。

4. **发布工件**：ADR-018 的 One Artifact（单 bundle 含 3 前端 + api）废止，
   改为每仓独立工件：api 仓打 api-server 发布包（含 prisma migrations +
   自包含 manifest），diagram 仓打双前端静态包，admin 仓打 admin 静态包。
   `resolvePublicConfig` + 运行时 `config.js` 机制不变（每 app 各自持有）。
   版本号自本拆分起三仓独立演进。

5. **部署不变量**：域名 / 端口（3000/3100/3316）/ PM2 进程名
   （dsl-platform-api / dsl-blog）/ web root / 健康检查全部不变，
   仅 `DEPLOYMENT_TOPOLOGY.md` 仓库列更新。

## 后果

- 正面：产品职责与仓边界一致；变更爆炸半径缩小；各仓可独立发布节奏。
- 代价：5 个包跨仓共享 → 引入受控镜像与漂移校验纪律（ADR-027）；
  types/diagram-core 的演进必须"改所有者仓 + 同步镜像"同变更集完成。
- 存量决策文档（API.md/DATABASE.md 等）按 D5 原则随仓复制；
  diagram 仓中纯 api 侧文档（docs/API.md）移除（真身在 api 仓）。
