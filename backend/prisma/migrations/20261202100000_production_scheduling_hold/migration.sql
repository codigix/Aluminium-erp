-- Production Scheduling: put a running job on HOLD (e.g. when an urgent job takes the machine) and resume it later.
-- Added to prod_schedule_jobs:
--   worked_min   minutes the job already ran before it was put on hold (0 = never held)
--   worked_from  when that first part of the job started; the rest runs later, after the urgent job
-- The job status is a VARCHAR, so the new status value HOLD needs no schema change.
-- Additive; existing rows unchanged (worked_min defaults to 0). Safe to run more than once.
SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prod_schedule_jobs' AND COLUMN_NAME = 'worked_min');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `prod_schedule_jobs` ADD COLUMN `worked_min` DECIMAL(10,2) NOT NULL DEFAULT 0.00', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prod_schedule_jobs' AND COLUMN_NAME = 'worked_from');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `prod_schedule_jobs` ADD COLUMN `worked_from` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
