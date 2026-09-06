# ADR-021：数据库引擎长期方向（MySQL）

日期：2026-09-06 ｜ 状态：已接受（生态架构审计决策固化，2026-09-06 确认）

## 背景

生态内数据库引擎现状分叉：本仓库生产运行 SQLite（api-server，Prisma +
WAL/busy_timeout/foreign_keys 加固）；独立仓库 `digitalscopelab-blog` 的
Prisma 蓝图（未启用）按 MySQL 设计。统一管理后台（DigitalScope Admin）
未来承载 Blog 内容管理时，内容数据的读方（blog）与写方（admin）需要同一
存储引擎与实例。1GB/20GB 生产 VPS 与单写者 SQLite 在当前 Diagram 规模下
仍然够用。

## 决策

1. **长期目标引擎确定为 MySQL**（与 blog 内容模型蓝图对齐，也为多产品
   写入与备份生态铺路）。
2. **现阶段 Diagram 的 SQLite 保持不动**：不执行引擎迁移，不引入双写，
   不为迁移预改业务代码。
3. **数据库迁移必须作为未来独立阶段执行**：单独立项、先行计划、
   完整备份与恢复演练（复用 `backup:db` / `backup:rehearsal` 链路），
   与 DigitalScope Admin 的 Blog 模块接入（ADR-022）解耦排期。
4. 现有迁移友好约束继续有效：schema 不用 Prisma enum、JSON 存 TEXT 由
   zod 边界校验、不使用级联删除（见 `prisma/schema.prisma` 头部约定）。

## 后果

- Blog CMS 接入前的内容存储选型以 MySQL 为目标设计，避免二次迁移。
- SQLite→MySQL 迁移的触发条件：Blog 模块写入路径上线、或多产品共用
  api-server 数据层成为现实；届时 MySQL 部署规格（内存/磁盘）需重新评估
  （当前 1GB VPS 约束可能需要同步升级）。
- 本决策不改变 `docs/ARCHITECTURE.md`「业务代码通过 Prisma Client 访问数据」
  的既有抽象承诺。
