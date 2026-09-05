# ADR-006: 自研 MySQL DDL 解析器（diagram-core）

日期：2026-09-05（计划）· 状态：已接受（实现见 Phase 3）

## 背景

SQL → ER 是首款核心能力。候选：node-sql-parser（通用但重、AST 面向查询、列类型细节繁琐）vs 自研 MySQL DDL 子集解析器。

## 决策

**自研**：词法分析器（反引号标识符、字符串、注释、数值）+ 递归下降解析 `CREATE TABLE`（列定义、PK/FK/UNIQUE/COMMENT/DEFAULT、表级约束与索引、表选项容错）。

理由：

- 这是产品核心资产，输出 AST 直接服务于 ER 领域模型，错误信息（行列定位、逐语句聚合）可控；
- 客户端运行零依赖负担（生产约束：客户端优先）；
- 测试即资产：真实风格样例集保障回归。

## 后果

- 范围明确限定 MySQL 方言的 DDL 子集；PostgreSQL 等方言为未来扩展（Parser 接口按方言分发）。
