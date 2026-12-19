-- Configure Work Order: planned qty of each setup (NULL = the plan qty). Safe to run more than once.
SET @db = DATABASE();

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `planned_qty` DECIMAL(12,3) NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'planned_qty');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
