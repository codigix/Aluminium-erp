-- Production Scheduling: remember which work order a scheduled job belongs to.
-- Added to prod_schedule_jobs: work_order_id INT NULL (+ index). NULL = job was not planned from a work order.
-- Additive; existing rows unchanged. Safe to run more than once.
SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'prod_schedule_jobs' AND COLUMN_NAME = 'work_order_id');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `prod_schedule_jobs` ADD COLUMN `work_order_id` INT NULL AFTER `id`, ADD KEY `idx_prod_schedule_jobs_wo` (`work_order_id`)', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
