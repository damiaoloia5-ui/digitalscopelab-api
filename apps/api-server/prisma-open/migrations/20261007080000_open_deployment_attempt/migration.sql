CREATE TABLE `OpenDeployment` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `targetEnvironment` VARCHAR(191) NOT NULL DEFAULT 'local',
  `contentRevision` VARCHAR(64) NOT NULL,
  `snapshot` LONGTEXT NOT NULL,
  `status` VARCHAR(191) NOT NULL DEFAULT 'QUEUED',
  `reason` VARCHAR(191) NOT NULL,
  `sourceCommit` VARCHAR(40) NULL,
  `artifactHash` VARCHAR(64) NULL,
  `releaseId` VARCHAR(191) NULL,
  `claimTokenHash` VARCHAR(64) NULL,
  `leaseExpiresAt` DATETIME(3) NULL,
  `error` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `verifiedAt` DATETIME(3) NULL,
  INDEX `OpenDeployment_targetEnvironment_status_id_idx` (`targetEnvironment`, `status`, `id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
