-- QRLink: create tables (MariaDB 10.11)
-- Safe to run more than once. It never deletes or overwrites anything.
SET NAMES utf8mb4;

-- Accounts (a person or business that owns QR codes)
CREATE TABLE IF NOT EXISTS owners (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(80)  NOT NULL,
  plan          VARCHAR(30)  NOT NULL DEFAULT 'free',
  monthly_limit INT UNSIGNED NOT NULL DEFAULT 50,
  active        TINYINT(1)   NOT NULL DEFAULT 1,
  public_marker TINYINT      NULL,              -- 1 only for the shared guest account
  created_at    BIGINT       NOT NULL,
  UNIQUE KEY uq_owners_public (public_marker)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- People who log in
CREATE TABLE IF NOT EXISTS users (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id          INT UNSIGNED NOT NULL,
  email             VARCHAR(190) NOT NULL,
  password_hash     VARCHAR(255) NOT NULL,      -- never the password itself
  full_name         VARCHAR(120) NOT NULL DEFAULT '',
  role              VARCHAR(20)  NOT NULL DEFAULT 'owner',
  email_verified_at BIGINT       NULL,
  created_at        BIGINT       NOT NULL,
  UNIQUE KEY uq_users_email (email),
  CONSTRAINT fk_users_owner FOREIGN KEY (owner_id) REFERENCES owners(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Login sessions, email checks and password resets (only hashes are stored)
CREATE TABLE IF NOT EXISTS user_tokens (
  token_hash CHAR(64)     NOT NULL PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  purpose    ENUM('session','verify_email','reset_password') NOT NULL,
  expires_at BIGINT       NOT NULL,
  created_at BIGINT       NOT NULL,
  KEY idx_tokens_user (user_id),
  CONSTRAINT fk_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Developer API keys
CREATE TABLE IF NOT EXISTS api_keys (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id   INT UNSIGNED NOT NULL,
  key_hash   CHAR(64)     NOT NULL,
  key_prefix VARCHAR(16)  NOT NULL,
  kind       ENUM('secret','publishable') NOT NULL,
  origins    TEXT         NOT NULL DEFAULT '',
  revoked    TINYINT(1)   NOT NULL DEFAULT 0,
  created_at BIGINT       NOT NULL,
  UNIQUE KEY uq_api_keys_hash (key_hash),
  CONSTRAINT fk_keys_owner FOREIGN KEY (owner_id) REFERENCES owners(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- QR codes and short links
CREATE TABLE IF NOT EXISTS links (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id   INT UNSIGNED  NOT NULL,
  slug       VARCHAR(40) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  dest_url   TEXT          NOT NULL,
  url_hash   CHAR(64)      NOT NULL,
  label      VARCHAR(60)   COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  title      VARCHAR(80)   NOT NULL DEFAULT '',
  active     TINYINT(1)    NOT NULL DEFAULT 1,
  scan_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  qr_style   TEXT          NOT NULL DEFAULT '{}',
  qr_report  TEXT          NOT NULL DEFAULT '{}',
  logo       MEDIUMBLOB    NULL,
  created_at BIGINT        NOT NULL,
  updated_at BIGINT        NOT NULL,
  UNIQUE KEY uq_links_slug (slug),
  UNIQUE KEY uq_links_owner_dest (owner_id, url_hash, label),
  KEY idx_links_owner (owner_id, created_at),
  CONSTRAINT fk_links_owner FOREIGN KEY (owner_id) REFERENCES owners(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per scan (for analytics)
CREATE TABLE IF NOT EXISTS scans (
  id       BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  link_id  BIGINT UNSIGNED NOT NULL,
  ts       BIGINT          NOT NULL,
  device   VARCHAR(20)     NOT NULL,
  referrer VARCHAR(80)     NOT NULL DEFAULT '',
  KEY idx_scans_link (link_id, ts),
  CONSTRAINT fk_scans_link FOREIGN KEY (link_id) REFERENCES links(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Price plans (money is stored in kobo and US cents)
CREATE TABLE IF NOT EXISTS plans (
  code              VARCHAR(30)  NOT NULL PRIMARY KEY,
  name              VARCHAR(60)  NOT NULL,
  price_ngn_kobo    INT UNSIGNED NOT NULL,
  price_usd_cents   INT UNSIGNED NOT NULL,
  max_dynamic_codes INT UNSIGNED NOT NULL,
  active            TINYINT(1)   NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS subscriptions (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id           INT UNSIGNED NOT NULL,
  plan_code          VARCHAR(30)  NOT NULL,
  provider           VARCHAR(20)  NOT NULL,
  provider_ref       VARCHAR(190) NOT NULL,
  billing_interval   ENUM('month','year') NOT NULL DEFAULT 'month',
  status             VARCHAR(20)  NOT NULL,
  current_period_end BIGINT       NULL,
  created_at         BIGINT       NOT NULL,
  updated_at         BIGINT       NOT NULL,
  UNIQUE KEY uq_sub_ref (provider, provider_ref),
  KEY idx_sub_owner (owner_id),
  CONSTRAINT fk_sub_owner FOREIGN KEY (owner_id) REFERENCES owners(id),
  CONSTRAINT fk_sub_plan FOREIGN KEY (plan_code) REFERENCES plans(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id     INT UNSIGNED    NOT NULL,
  provider     VARCHAR(20)     NOT NULL,
  reference    VARCHAR(190)    NOT NULL,
  amount_minor BIGINT UNSIGNED NOT NULL,
  currency     CHAR(3)         NOT NULL,
  status       VARCHAR(20)     NOT NULL,
  created_at   BIGINT          NOT NULL,
  UNIQUE KEY uq_payment_ref (provider, reference),  -- a payment is only counted once
  KEY idx_pay_owner (owner_id),
  CONSTRAINT fk_pay_owner FOREIGN KEY (owner_id) REFERENCES owners(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Starting prices (test values, easy to change later)
INSERT IGNORE INTO plans (code, name, price_ngn_kobo, price_usd_cents, max_dynamic_codes) VALUES
  ('free',     'Free',           0,    0,    1),
  ('starter',  'Starter',   350000,  500,   25),
  ('pro',      'Pro',       950000, 1200,  150),
  ('business', 'Business', 2500000, 2900, 1000),
  ('agency',   'Agency',   6000000, 7900, 5000);

SHOW TABLES;
