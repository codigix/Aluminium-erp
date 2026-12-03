-- Production Scheduling: store what actually happened when a job is marked Done, so earlier days can be shown
-- from the database instead of being recalculated.
-- Added to prod_schedule_jobs:
--   actual_start        real start of the job (date + time)
--   actual_end          real finish of the job (date + time)
--   actual_operator_id  operator who actually ran it (users.id)
-- Additive; existing rows are unchanged (NULL = not recorded, shown as before). Safe to run more than once.
SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prod_schedule_jobs' AND COLUMN_NAME = 'actual_start');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `prod_schedule_jobs` ADD COLUMN `actual_start` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prod_schedule_jobs' AND COLUMN_NAME = 'actual_end');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `prod_schedule_jobs` ADD COLUMN `actual_end` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prod_schedule_jobs' AND COLUMN_NAME = 'actual_operator_id');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `prod_schedule_jobs` ADD COLUMN `actual_operator_id` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;