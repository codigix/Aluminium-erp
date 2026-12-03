-- Production Scheduling: shift-wise completion entry now also keeps planned / actual quantity, downtime, extra time
-- and the downtime reason (remarks use the existing `note` column). Safe to run more than once.
SET @db = DATABASE();

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `prod_job_shift_logs` ADD COLUMN `planned_qty` DECIMAL(12,2) NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'prod_job_shift_logs' AND COLUMN_NAME = 'planned_qty');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `prod_job_shift_logs` ADD COLUMN `actual_qty` DECIMAL(12,2) NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'prod_job_shift_logs' AND COLUMN_NAME = 'actual_qty');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `prod_job_shift_logs` ADD COLUMN `downtime_min` INT NOT NULL DEFAULT 0', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'prod_job_shift_logs' AND COLUMN_NAME = 'downtime_min');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `prod_job_shift_logs` ADD COLUMN `extra_min` INT NOT NULL DEFAULT 0', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'prod_job_shift_logs' AND COLUMN_NAME = 'extra_min');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `prod_job_shift_logs` ADD COLUMN `downtime_reason` VARCHAR(150) NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'prod_job_shift_logs' AND COLUMN_NAME = 'downtime_reason');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
