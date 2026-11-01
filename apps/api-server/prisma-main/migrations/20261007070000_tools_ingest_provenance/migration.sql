-- Additive only. Legacy rows stay UNKNOWN until independently verified.
ALTER TABLE `ToolDailyAggregate`
  ADD COLUMN `dataSource` VARCHAR(191) NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN `manifestHash` VARCHAR(64) NULL;

CREATE TABLE `ToolAnalyticsIngest` (
  `id` VARCHAR(191) NOT NULL,
  `logHash` VARCHAR(64) NOT NULL,
  `manifestHash` VARCHAR(64) NOT NULL,
  `manifestJson` LONGTEXT NOT NULL,
  `dataSource` VARCHAR(191) NOT NULL,
  `datesJson` TEXT NOT NULL,
  `rowsWritten` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `ToolAnalyticsIngest_createdAt_idx` (`createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
