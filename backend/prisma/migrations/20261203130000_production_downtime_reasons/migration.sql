-- Production Scheduling: the list of downtime reasons now lives in the database (it was fixed in the page).
-- New table prod_downtime_reasons, seeded with the reasons that were in the page. Safe to run more than once.
CREATE TABLE IF NOT EXISTS `prod_downtime_reasons` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `reason` VARCHAR(150) NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `sort_no` INT NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_prod_downtime_reasons_reason` (`reason`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `prod_downtime_reasons` (`reason`, `sort_no`)
SELECT v.reason, v.sort_no FROM (
  SELECT 'Tool Breakage' AS reason, 1 AS sort_no UNION ALL
  SELECT 'Machine Breakdown', 2 UNION ALL
  SELECT 'No Operator', 3 UNION ALL
  SELECT 'Power Failure', 4 UNION ALL
  SELECT 'Material Shortage', 5 UNION ALL
  SELECT 'Maintenance', 6 UNION ALL
  SELECT 'Setting / Calibration', 7
) v
WHERE NOT EXISTS (SELECT 1 FROM `prod_downtime_reasons` r WHERE r.`reason` = v.`reason`);