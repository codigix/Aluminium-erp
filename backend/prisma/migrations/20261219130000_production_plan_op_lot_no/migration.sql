-- Configure Work Order: plan (lot) number of each row — Plan 1, Plan 2 … of the same operation, each with its own
-- planned qty and start / end. NULL = saved before plans existed. Safe to run more than once.
SET @db = DATABASE();

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `lot_no` INT NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'lot_no');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
