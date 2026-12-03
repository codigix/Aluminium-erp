-- Production Scheduling: a job that runs over several shifts (each shift by its own operator) is recorded shift by shift.
-- New table prod_job_shift_logs: one row per shift entry. Safe to run more than once.
CREATE TABLE IF NOT EXISTS `prod_job_shift_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `job_id` INT NOT NULL,
  `workstation_id` INT NULL,
  `operator_id` INT NULL,
  `shift_id` INT NULL,
  `start_at` DATETIME NOT NULL,
  `end_at` DATETIME NOT NULL,
  `minutes_worked` DECIMAL(10,2) NOT NULL DEFAULT 0,
  `note` VARCHAR(255) NULL,
  `created_by` INT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_prod_job_shift_logs_job` (`job_id`),
  KEY `idx_prod_job_shift_logs_start` (`start_at`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
