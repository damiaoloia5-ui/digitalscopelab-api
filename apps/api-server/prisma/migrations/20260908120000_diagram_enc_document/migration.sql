-- Phase 6.7 审计修复（F10）：补齐 Phase 6.1 以来 schema 声明但缺失的 SQL 迁移。
-- 集成测试使用 `prisma db push`（schema 直推）因此漂移未被门禁捕获；全新部署
-- 走 `prisma migrate deploy` 将缺列/缺表导致运行时失败。本迁移全部为增量操作。

-- ① Diagram 静态加密列（双读双写：encDocument 优先，legacy document 保留作回滚备份）
-- AlterTable
ALTER TABLE "Diagram" ADD COLUMN "encDocument" TEXT;
ALTER TABLE "Diagram" ADD COLUMN "documentEncryptedAt" DATETIME;

-- ② LoginAttempt（PersistentLoginGuard 持久化表，Phase 6.1）
-- CreateTable
CREATE TABLE "LoginAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "subject" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lockStreak" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" DATETIME,
    "lastFailureAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "LoginAttempt_subjectType_subject_key" ON "LoginAttempt"("subjectType", "subject");
