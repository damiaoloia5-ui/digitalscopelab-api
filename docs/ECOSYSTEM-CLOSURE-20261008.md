# 生态一致性整改：本地交付与服务器准备

本说明只描述 2026-10-08 的代码及隔离演练。生态当前入口位于工作区 `docs/ECOSYSTEM_CURRENT_STATE.md`；原 ADR 历史保留。

## 新配置及兼容范围

- `OPEN_DEPLOY_TARGET`：local / staging / production，缺省 local；必须与执行端环境一致。
- `OPEN_BUILD_WORKER_SECRET` / `_NEXT`：至少 32 字符的独立随机凭据，支持轮换；与 CMS_READ_TOKEN、管理员会话和旧 webhook 凭据分离。
- 旧 `/hooks/open/rebuild` 保留签名验证，但只入队；不再执行 `OPEN_REBUILD_COMMAND`。旧自动构建配置必须在服务器阶段迁移为受控任务执行端。
- `/hooks/open/worker/claim` / `receipt` 使用时间戳 HMAC；任务租约 30 分钟。回执同时绑定任务、领取 token、目标环境、内容修订、源码 commit、工件 hash 和 releaseId。迟到旧任务不能覆盖新任务；客户端管理会话不能充当 worker 凭据。
- `/admin/open/deployments` 仅管理员可读，返回最近 20 条状态，排除快照与领取凭据。内容保存后排队失败会明确报错；下次领取重新对账已保存内容。
- 手动 `/admin/open/rebuild` 可以对已经 VERIFIED 的相同内容创建新尝试，用于部署新源码；正在执行的相同内容仍复用任务，自动内容对账不会反复重建。
- Intelligence 健康阈值 `ECO_INTELLIGENCE_STALE_MINUTES` 缺省 90（按默认 30 分钟采集节奏的三倍）；无效值返回未知，不制造正常状态。
- Tools 来源在导入时落库；环境变量不能把旧样例行重新标成 LIVE。`TOOLS_MANIFEST_DEV=1` 只允许源码本地联调，编译发布包会剔除该路径。

## 数据库迁移

Main 增量 `20261007070000_tools_ingest_provenance`：新增来源、清单摘要和导入回执；存量行保留 UNKNOWN。Open 增量 `20261007080000_open_deployment_attempt`：新增 OpenDeployment，不删除原业务字段。

**已有 Open 库不得盲目执行建库基线。** 该库原先无迁移目录。本轮补入 `20261003000000_open_baseline` 是旧四表结构：

1. 先备份并验证恢复；检查目标库确为预期业务库，读取 `_prisma_migrations`。
2. 空库可直接 `prisma migrate deploy --schema prisma-open/schema.prisma`。
3. 已有四表库：把实际 schema 与该基线逐项比较，无差异后才运行 `prisma migrate resolve --applied 20261003000000_open_baseline --schema prisma-open/schema.prisma`；有差异先停止处理，不能用 resolve 掩盖漂移。
4. 再执行 migrate deploy；核对项目/版本/发行包计数和抽样内容。禁止在生产用 `db push --accept-data-loss`。
5. Main 同理先确认三项既有迁移状态，再应用增量；本轮不重复新增 serverErrorCount。

本地已验证空库迁移与旧库升级：Open 项目原记录保留，Main 的 7 PV / 3 UV / 1 个 404 / 2 个 5xx 保留且来源 UNKNOWN；迁移后 schema diff 无差异。完整证据在工作区 audit 目录的 migration-upgrades.json。

回滚应用时保留新增表/列和用户后续写入；不以删除数据模拟回滚。Tools 存量来源要先导出审计，再从完整 UTC 日期日志构建经过核验的数据集；不能直接把 UNKNOWN 批量改成 LIVE。

## 导入、备份与工件

发布包包含四库 schema，以及 API 所有的 SQLite/Main/Open 迁移；Blog 迁移仍在 Blog 仓执行。独立安装顺序为 `pnpm install --prod --frozen-lockfile`、`pnpm run generate`，后者生成四个客户端。打包附带 pnpm 11 `allowBuilds` 显式许可；不得忽略被拒绝的 Prisma 安装脚本。应用迁移前仍须按上文检查现有库基线。

工作区 `node scripts/build-local-release.mjs api|admin|main` 复用各仓原有 build/package-release 命令，为本地候选包追加 `release-manifest.json`，重新归档并记录归档 SHA-256。Open 继续使用队列 worker。目录、归档均只落 `.tmp/local-releases`；dirty 源码候选和 local 内容不能晋升，服务器阶段必须在稳定提交上重新构建并补齐 staging/备份/回滚证据。

Tools CLI：`tsx scripts/tools-analytics-ingest.mts <完整日期 access.log> [tools-manifest.json]`。先合并轮转分片；重放须覆盖该 UTC 日期全部数据，计数减少或遗漏已有分组会拒绝。每次记录 logHash/manifestHash/manifestJson/来源/覆盖日期，不存 IP、UA、用户输入。缺失可信清单拒绝写入；坏行数必须人工对账；真实日志 48 小时观察仍是上线门。

MySQL 备份默认覆盖 dsl_blog、dsl_main、dsl_open，先在私有临时目录 dump、压缩、加密，成功后再移入完整备份集；失败清理临时明文。SQLite 相同。生产无密钥拒绝备份；rsync 只传密文，密钥独立保管。Intelligence/YanXi/媒体/MinIO 仍需各自备份与异地恢复核验，不能用三库备份替代。

工作区 `scripts/open-build-worker.mjs --verify-local` 仅连接本机 5300，只接受 local；生成冻结快照工件并记录源码前后摘要，验证后模拟原子切换，检查双语入口、项目详情和 `/dl/` 下载大小/SHA-256。失败恢复上一指针；没有上一版本时移除失败指针。该本地执行器不能直接充当生产部署命令。

服务器阶段复用现有受控执行机、传输路径及原子目录切换模型；需绑定生产任务和完整 manifest，再从真实域名验收。发布清单必须含完整 commit、源码状态、锁文件/工件/内容摘要、schema 迁移、配置修订（无秘密）、上一 releaseId 及 staging/备份证据。不能凭包版本号或构建成功就标 VERIFIED。
