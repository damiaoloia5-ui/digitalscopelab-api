-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AdminActionLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "adminId" TEXT NOT NULL,
    "product" TEXT NOT NULL DEFAULT 'platform',
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "detail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_AdminActionLog" ("action", "adminId", "createdAt", "detail", "id", "targetId", "targetType") SELECT "action", "adminId", "createdAt", "detail", "id", "targetId", "targetType" FROM "AdminActionLog";
DROP TABLE "AdminActionLog";
ALTER TABLE "new_AdminActionLog" RENAME TO "AdminActionLog";
CREATE INDEX "AdminActionLog_createdAt_idx" ON "AdminActionLog"("createdAt");
CREATE INDEX "AdminActionLog_product_createdAt_idx" ON "AdminActionLog"("product", "createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
