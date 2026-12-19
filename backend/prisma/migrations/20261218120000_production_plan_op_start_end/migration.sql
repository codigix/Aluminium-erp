-- Configure Work Order: planned start / end date-time of each plan operation (and of each setup, which is saved
-- as its own plan operation). Shown on the production plan only. Safe to run more than once.
SET @db = DATABASE();

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `start_at` DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'start_at');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `end_at` DATETIME NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'end_at');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
