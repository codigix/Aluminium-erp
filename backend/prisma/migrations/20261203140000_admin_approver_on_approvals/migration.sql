-- Admin approvals: remember WHICH Admin Master person approved, so their authorized signature can be printed
-- on the approved Quotation (RFQ) PDF and the Purchase Order PDF.
--   quotations.approved_admin_id      admin_master.id of the approver
--   purchase_orders.approved_admin_id admin_master.id of the approver
--   print_approver_signature          1 = print the approver's signature on the PDF (default), 0 = do not print it
-- Additive; NULL on existing rows (those PDFs print as before). Safe to run more than once.
SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'quotations' AND COLUMN_NAME = 'approved_admin_id');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `quotations` ADD COLUMN `approved_admin_id` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_orders' AND COLUMN_NAME = 'approved_admin_id');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `purchase_orders` ADD COLUMN `approved_admin_id` INT NULL', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'quotations' AND COLUMN_NAME = 'print_approver_signature');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `quotations` ADD COLUMN `print_approver_signature` TINYINT(1) NOT NULL DEFAULT 1', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists = (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_orders' AND COLUMN_NAME = 'print_approver_signature');
SET @ddl = IF(@col_exists = 0, 'ALTER TABLE `purchase_orders` ADD COLUMN `print_approver_signature` TINYINT(1) NOT NULL DEFAULT 1', 'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
