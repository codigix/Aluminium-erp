-- Admin Master: Admin approvers (name, email, mobile, designation, authorized signature) with an optional login.
--   user_id links to users.id once a login is created for the admin (no FK: a user is never deleted with the profile).
-- New table only; nothing existing is changed. Safe to run more than once.
CREATE TABLE IF NOT EXISTS `admin_master` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `admin_name` VARCHAR(255) NOT NULL,
  `email` VARCHAR(255) NOT NULL,
  `mobile` VARCHAR(30) NULL,
  `designation` VARCHAR(120) NOT NULL DEFAULT 'Admin Approver',
  `authorized_signature` VARCHAR(500) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  `user_id` INT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_admin_master_email` (`email`),
  KEY `idx_admin_master_user` (`user_id`)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;