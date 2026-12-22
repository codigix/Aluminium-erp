-- Subcontractor Master: vendor used for its outward challans (outward_challans.vendor_id must be a vendor).
-- NULL = not linked yet. Safe to run more than once.
SET @db = DATABASE();
SET @s = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `subcontractors` ADD COLUMN `vendor_id` INT NULL', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'subcontractors' AND COLUMN_NAME = 'vendor_id');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
