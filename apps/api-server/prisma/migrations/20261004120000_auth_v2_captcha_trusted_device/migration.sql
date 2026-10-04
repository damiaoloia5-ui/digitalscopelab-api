-- AUTH-V2 一期（批1）：图形验证码挑战 + 受信设备
--
-- 幂等写法（IF NOT EXISTS）：部分环境的 SQLite schema 曾以 db push 演进
-- （journal 之外），migrate deploy 在已存在同名对象时必须可安全重放。
-- 注意：dev.db 的 journal 与迁移链存在既有漂移（diagram_enc 未入账），
-- dev 环境继续走 db push，不在本迁移处理该历史问题。

-- CreateTable
CREATE TABLE IF NOT EXISTS "CaptchaChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "answerHash" TEXT NOT NULL,
    "requestIp" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "TrustedDevice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrustedDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CaptchaChallenge_requestIp_createdAt_idx" ON "CaptchaChallenge"("requestIp", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CaptchaChallenge_expiresAt_idx" ON "CaptchaChallenge"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "TrustedDevice_tokenHash_key" ON "TrustedDevice"("tokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrustedDevice_userId_idx" ON "TrustedDevice"("userId");
