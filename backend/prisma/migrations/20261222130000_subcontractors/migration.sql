-- Production › Subcontractor Master: job-work subcontractors (separate from purchase suppliers / vendors),
-- and the subcontractor chosen for a Sub-Contract operation in Configure Work Order. Safe to run more than once.
CREATE TABLE IF NOT EXISTS `subcontractors` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `subcontractor_code` VARCHAR(50) NULL,
  `subcontractor_name` VARCHAR(255) NOT NULL,
  `contact_person` VARCHAR(150) NULL,
  `phone` VARCHAR(30) NULL,
  `email` VARCHAR(255) NULL,
  `gstin` VARCHAR(20) NULL,
  `address` VARCHAR(500) NULL,
  `services` VARCHAR(500) NULL,
  `default_rate` DECIMAL(12,2) NULL,
  `lead_time_days` INT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  `remarks` VARCHAR(500) NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_subcontractor_code` (`subcontractor_code`),
  INDEX `idx_subcontractor_status` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @db = DATABASE();
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `subcontractor_id` INT NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'subcontractor_id');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
