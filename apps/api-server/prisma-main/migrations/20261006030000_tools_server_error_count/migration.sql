-- W1.1 Phase 1 / C14：ToolDailyAggregate 增加 5xx 服务端错误计数列。
-- additive、默认 0、零破坏（V1.1 计划「不重新设计数据库」精神内的最小演进——
-- 不加列则 LIVE 5xx 统计无处落库；显式登记为对「零迁移」表述的偏差）。
ALTER TABLE `ToolDailyAggregate`
  ADD COLUMN `serverErrorCount` INTEGER NOT NULL DEFAULT 0;
