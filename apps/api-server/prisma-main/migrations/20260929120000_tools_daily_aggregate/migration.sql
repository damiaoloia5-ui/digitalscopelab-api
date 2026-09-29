-- Tools 站点按日聚合访问统计（Round-2 §16）：只存聚合，无原始事件/指纹
CREATE TABLE `ToolDailyAggregate` (
    `date` VARCHAR(191) NOT NULL,
    `toolSlug` VARCHAR(191) NOT NULL,
    `deviceClass` VARCHAR(191) NOT NULL,
    `pageViews` INTEGER NOT NULL,
    `estimatedVisitors` INTEGER NOT NULL,
    `notFoundCount` INTEGER NOT NULL,

    PRIMARY KEY (`date`, `toolSlug`, `deviceClass`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE INDEX `ToolDailyAggregate_date_idx` ON `ToolDailyAggregate`(`date`);
