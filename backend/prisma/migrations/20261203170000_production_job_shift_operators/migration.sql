-- Production Scheduling: operator of a job in one particular shift (a job running over Shift A and Shift B can have
-- a different operator in each). shift_start = start date-time of that shift window. Safe to run more than once.
CREATE TABLE IF NOT EXISTS `prod_job_shift_operators` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `job_id` INT NOT NULL,
  `shift_start` DATETIME NOT NULL,
  `operator_id` INT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_prod_job_shift_operators` (`job_id`, `shift_start`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
