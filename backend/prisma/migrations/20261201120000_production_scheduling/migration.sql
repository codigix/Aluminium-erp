-- Production Planning & Scheduling (machine-wise Gantt, shifts, actual tracking, downtime).
-- New standalone tables only; no existing table or column is changed, and no existing workflow is touched.
--   prod_shifts            shift master (a shift may cross midnight, e.g. 20:00 -> 08:00)
--   prod_shift_operators   operator allocated per shift per machine (workstation)
--   prod_schedule_jobs     scheduled operations (in-house and outsourced), planned vs actual minutes
--   prod_machine_downtime  machine downtime, planned (scheduled) or unplanned (breakdown)
-- Two default shifts are seeded (Shift A 08:00-20:00, Shift B 20:00-08:00); they can be edited from the page.
-- Idempotent: safe to run more than once.

CREATE TABLE IF NOT EXISTS `prod_shifts` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `shift_code` VARCHAR(10) NOT NULL,
  `shift_name` VARCHAR(60) NOT NULL,
  `start_time` TIME NOT NULL,
  `end_time` TIME NOT NULL,
  `break_start` TIME NULL,
  `break_end` TIME NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_prod_shifts_code` (`shift_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `prod_shift_operators` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `shift_id` INT NOT NULL,
  `workstation_id` INT NOT NULL,
  `user_id` INT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_prod_shift_operator` (`shift_id`, `workstation_id`),
  KEY `idx_prod_shift_operators_ws` (`workstation_id`),
  CONSTRAINT `fk_prod_shift_operators_shift` FOREIGN KEY (`shift_id`) REFERENCES `prod_shifts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `prod_schedule_jobs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `item_code` VARCHAR(120) NOT NULL,
  `part_name` VARCHAR(255) NULL,
  `operation_name` VARCHAR(100) NOT NULL,
  `execution_type` VARCHAR(20) NOT NULL DEFAULT 'IN_HOUSE',
  `workstation_id` INT NULL,
  `operator_id` INT NULL,
  `vendor_name` VARCHAR(255) NULL,
  `qty` DECIMAL(12,3) NOT NULL DEFAULT 1.000,
  `setup_min` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `cycle_min` DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  `actual_min` DECIMAL(10,2) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  `sort_no` INT NOT NULL DEFAULT 0,
  `outsource_stage` TINYINT NOT NULL DEFAULT 0,
  `due_date` DATE NULL,
  `created_by` INT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_prod_schedule_jobs_ws` (`workstation_id`, `sort_no`),
  KEY `idx_prod_schedule_jobs_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `prod_machine_downtime` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `workstation_id` INT NOT NULL,
  `start_at` DATETIME NOT NULL,
  `end_at` DATETIME NOT NULL,
  `reason` VARCHAR(150) NULL,
  `is_planned` TINYINT(1) NOT NULL DEFAULT 0,
  `created_by` INT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_prod_machine_downtime_ws` (`workstation_id`, `start_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO `prod_shifts` (`shift_code`, `shift_name`, `start_time`, `end_time`, `break_start`, `break_end`)
SELECT 'A', 'Shift A (Morning)', '08:00:00', '20:00:00', '12:00:00', '12:30:00'
WHERE NOT EXISTS (SELECT 1 FROM `prod_shifts` WHERE `shift_code` = 'A');

INSERT INTO `prod_shifts` (`shift_code`, `shift_name`, `start_time`, `end_time`, `break_start`, `break_end`)
SELECT 'B', 'Shift B (Night)', '20:00:00', '08:00:00', '00:00:00', '00:30:00'
WHERE NOT EXISTS (SELECT 1 FROM `prod_shifts` WHERE `shift_code` = 'B');
