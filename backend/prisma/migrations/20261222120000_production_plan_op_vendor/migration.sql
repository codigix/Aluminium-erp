-- Configure Work Order: subcontractor (vendor) and vendor rate per unit of a Sub-Contract operation.
-- NULL for In-House operations. Safe to run more than once.
SET @db = DATABASE();

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `vendor_id` INT NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'vendor_id');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `production_plan_op_overrides` ADD COLUMN `vendor_rate` DECIMAL(12,2) NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'production_plan_op_overrides' AND COLUMN_NAME = 'vendor_rate');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
