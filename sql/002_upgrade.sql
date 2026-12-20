-- QRLink upgrade 2: customer dashboard, plans, payments, analytics, pages, admin.
-- Import AFTER qrlink_tables.sql. Safe to run more than once. It deletes nothing.
SET NAMES utf8mb4;

ALTER TABLE owners
  ADD COLUMN IF NOT EXISTS saas            TINYINT(1) NOT NULL DEFAULT 0,  -- 1 = signed up on the website
  ADD COLUMN IF NOT EXISTS plan_expires_at BIGINT NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_admin      TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failed_logins INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until  BIGINT NOT NULL DEFAULT 0;

ALTER TABLE links
  ADD COLUMN IF NOT EXISTS type      VARCHAR(20) NOT NULL DEFAULT 'url',
  ADD COLUMN IF NOT EXISTS folder    VARCHAR(60) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS page_json MEDIUMTEXT NULL,
  ADD COLUMN IF NOT EXISTS blocked   TINYINT(1) NOT NULL DEFAULT 0;

ALTER TABLE scans
  ADD COLUMN IF NOT EXISTS country      VARCHAR(2)  NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS city         VARCHAR(80) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS browser      VARCHAR(20) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS visitor_hash CHAR(32)    NOT NULL DEFAULT '';

ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS analytics_days INT UNSIGNED NOT NULL DEFAULT 14,
  ADD COLUMN IF NOT EXISTS advanced       TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pages          TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bulk           TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS leads          TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS api            TINYINT(1) NOT NULL DEFAULT 0;

-- Features per plan. Only fills plans that still have the untouched defaults.
UPDATE plans SET analytics_days=30                                              WHERE code='starter'  AND analytics_days=14;
UPDATE plans SET analytics_days=365, advanced=1, pages=1, bulk=1                WHERE code='pro'      AND analytics_days=14;
UPDATE plans SET analytics_days=730, advanced=1, pages=1, bulk=1, leads=1, api=1 WHERE code='business' AND analytics_days=14;
UPDATE plans SET analytics_days=730, advanced=1, pages=1, bulk=1, leads=1, api=1 WHERE code='agency'   AND analytics_days=14;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS plan_code        VARCHAR(30)  NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS billing_interval VARCHAR(10)  NOT NULL DEFAULT 'month',
  ADD COLUMN IF NOT EXISTS checkout_id      VARCHAR(190) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS note             VARCHAR(190) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS paid_at          BIGINT NULL;

CREATE TABLE IF NOT EXISTS leads (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  link_id    BIGINT UNSIGNED NOT NULL,
  name       VARCHAR(120) NOT NULL DEFAULT '',
  email      VARCHAR(190) NOT NULL DEFAULT '',
  phone      VARCHAR(40)  NOT NULL DEFAULT '',
  message    VARCHAR(1000) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  KEY idx_leads_link (link_id, created_at),
  CONSTRAINT fk_leads_link FOREIGN KEY (link_id) REFERENCES links(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NULL,
  action     VARCHAR(60)  NOT NULL,
  detail     VARCHAR(500) NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  KEY idx_audit_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SHOW TABLES;
