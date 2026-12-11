-- SightPay Accessible Voice-First Banking Prototype - MySQL Schema
-- Educational prototype using fictional data only.

CREATE DATABASE IF NOT EXISTS sightpay_demo
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE sightpay_demo;

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS biometric_credentials;
DROP TABLE IF EXISTS login_attempts;
DROP TABLE IF EXISTS alerts;
DROP TABLE IF EXISTS bills;
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS contacts;
DROP TABLE IF EXISTS accounts;
DROP TABLE IF EXISTS users;
SET FOREIGN_KEY_CHECKS = 1;

-- 1. Users table (PINs strictly stored as bcrypt hashes; supports custom PIN setup)
CREATE TABLE users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL UNIQUE,
    full_name VARCHAR(100) NOT NULL,
    upi_id VARCHAR(100) NOT NULL UNIQUE,
    pin_hash VARCHAR(255) NOT NULL,
    preferred_language VARCHAR(10) NOT NULL DEFAULT 'en',
    trusted_contact_name VARCHAR(120) NOT NULL,
    trusted_contact_relation VARCHAR(50) NOT NULL DEFAULT 'Family',
    failed_attempts INT NOT NULL DEFAULT 0,
    locked_until DATETIME NULL,
    is_demo TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 2. Linked demo bank accounts
CREATE TABLE accounts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    account_number VARCHAR(30) NOT NULL UNIQUE,
    bank_name VARCHAR(100) NOT NULL DEFAULT 'SightPay National Bank',
    bank_ifsc VARCHAR(20) NOT NULL DEFAULT 'SPAY0001001',
    account_type VARCHAR(40) NOT NULL DEFAULT 'Savings Account',
    balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_accounts_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_accounts_user (user_id)
) ENGINE=InnoDB;

-- 3. Saved UPI contacts with linked bank account metadata
CREATE TABLE contacts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    contact_name VARCHAR(100) NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    upi_id VARCHAR(120) NOT NULL,
    bank_name VARCHAR(100) NOT NULL,
    account_last4 VARCHAR(10) NOT NULL,
    account_ref VARCHAR(50) NOT NULL,
    nickname_aliases VARCHAR(255) NULL,
    is_new TINYINT(1) NOT NULL DEFAULT 0,
    transfer_count INT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_contacts_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY uq_user_contact_name (user_id, contact_name)
) ENGINE=InnoDB;

-- 4. Simulated transaction history (outgoing transfers, incoming credits, bills)
CREATE TABLE transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    account_id INT NOT NULL,
    user_id INT NOT NULL,
    txn_type ENUM('transfer', 'bill_payment', 'credit') NOT NULL,
    direction ENUM('debit', 'credit') NOT NULL DEFAULT 'debit',
    counterparty_name VARCHAR(120) NOT NULL,
    counterparty_upi VARCHAR(120) NULL,
    counterparty_bank VARCHAR(120) NULL,
    amount DECIMAL(12, 2) NOT NULL,
    balance_after DECIMAL(12, 2) NOT NULL,
    description VARCHAR(255) NOT NULL,
    is_simulated TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_transactions_account
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT fk_transactions_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_transactions_user_created (user_id, created_at)
) ENGINE=InnoDB;

-- 5. Mock bills and billers
CREATE TABLE bills (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    biller_name VARCHAR(120) NOT NULL,
    category VARCHAR(50) NOT NULL,
    consumer_number VARCHAR(50) NOT NULL,
    amount DECIMAL(12, 2) NOT NULL,
    due_date DATE NOT NULL,
    status ENUM('unpaid', 'paid') NOT NULL DEFAULT 'unpaid',
    paid_at DATETIME NULL,
    CONSTRAINT fk_bills_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_bills_user_category_status (user_id, category, status)
) ENGINE=InnoDB;

-- 6. Simulated trusted-contact safety alerts
CREATE TABLE alerts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    alert_type ENUM(
        'high_value_transfer',
        'new_contact_large_transfer',
        'help_me',
        'account_locked'
    ) NOT NULL,
    severity ENUM('info', 'warning', 'urgent') NOT NULL DEFAULT 'warning',
    trusted_contact_name VARCHAR(120) NOT NULL,
    message VARCHAR(500) NOT NULL,
    is_simulated TINYINT(1) NOT NULL DEFAULT 1,
    acknowledged TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_alerts_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_alerts_user_created (user_id, created_at)
) ENGINE=InnoDB;

-- 7. Login attempts audit log (NEVER stores PIN digits or biometric images)
CREATE TABLE login_attempts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    username VARCHAR(50) NOT NULL,
    success TINYINT(1) NOT NULL,
    ip_address VARCHAR(64) NULL,
    note VARCHAR(255) NULL,
    attempted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_login_attempts_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_attempts_user_time (username, attempted_at)
) ENGINE=InnoDB;

-- 8. WebAuthn platform biometric credentials (stores ONLY public credential metadata, NEVER fingerprint images)
CREATE TABLE biometric_credentials (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    credential_id VARCHAR(512) NOT NULL UNIQUE,
    public_key_b64 TEXT NULL,
    device_label VARCHAR(120) NOT NULL DEFAULT 'Device Biometric Authenticator',
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at DATETIME NULL,
    CONSTRAINT fk_biometric_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    INDEX idx_biometric_user_enabled (user_id, enabled)
) ENGINE=InnoDB;
