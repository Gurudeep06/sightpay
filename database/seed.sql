-- SightPay Local Educational Prototype - Fictional Demo Seed Data
-- Includes Steve Mathew + realistic Indian demo users, UPI IDs, and linked bank accounts.
-- Default demo PINs (bcrypt hashed; users can also set any custom PIN in the app):
--   asha_demo  -> 1234
--   rohan_demo -> 5678

USE sightpay_demo;

SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE biometric_credentials;
TRUNCATE TABLE login_attempts;
TRUNCATE TABLE alerts;
TRUNCATE TABLE bills;
TRUNCATE TABLE transactions;
TRUNCATE TABLE contacts;
TRUNCATE TABLE accounts;
TRUNCATE TABLE users;
SET FOREIGN_KEY_CHECKS = 1;

INSERT INTO users (
    id, username, full_name, upi_id, pin_hash, preferred_language,
    trusted_contact_name, trusted_contact_relation, failed_attempts, locked_until, is_demo
) VALUES
(
    1,
    'asha_demo',
    'Asha Rao',
    'asha.rao@sightpay',
    '$2b$12$SQ511PEXMM//So9B418D9.SHFwEWOFluKIuSUhZDRxLoAoKiC5olu',
    'en',
    'Meera Rao (Demo Trusted Contact)',
    'Sister',
    0,
    NULL,
    1
),
(
    2,
    'rohan_demo',
    'Rohan Kulkarni',
    'rohan.k@sightpay',
    '$2b$12$twuvwl.wiQFCzaH3DwHeS.VGMchIr.3BawyF01BJxwOeb45S7fCcK',
    'en',
    'Sunita Kulkarni (Demo Trusted Contact)',
    'Mother',
    0,
    NULL,
    1
);

INSERT INTO accounts (id, user_id, account_number, bank_name, bank_ifsc, account_type, balance, currency) VALUES
(1, 1, 'SPAY-0041-1001', 'SightPay National Bank', 'SPAY0001001', 'Savings Account', 12450.00, 'INR'),
(2, 2, 'SPAY-0041-1002', 'SightPay National Bank', 'SPAY0001002', 'Savings Account', 6800.00, 'INR');

-- Saved contacts with UPI IDs & linked bank details (including Steve!)
INSERT INTO contacts (
    user_id, contact_name, full_name, upi_id, bank_name, account_last4,
    account_ref, nickname_aliases, is_new, transfer_count
) VALUES
-- Asha Rao's contacts
(1, 'Steve',  'Steve Mathew',  'steve.mathew@okaxis',  'Axis Bank',           '4821', 'DEMO-BEN-100', 'steve,steve mathew,स्टीव,ಸ್ಟೀವ್', 0, 8),
(1, 'Ravi',   'Ravi Kumar',    'ravi.kumar@okhdfcbank','HDFC Bank',           '7392', 'DEMO-BEN-101', 'ravi,ravi kumar,रवि,ರವಿ',          0, 6),
(1, 'Meera',  'Meera Nair',    'meera.nair@oksbi',     'State Bank of India', '2154', 'DEMO-BEN-102', 'meera,mira,meera nair,मीरा,ಮೀರಾ',  0, 4),
(1, 'Kavya',  'Kavya Reddy',   'kavya.reddy@okicici',  'ICICI Bank',          '6019', 'DEMO-BEN-103', 'kavya,kavya reddy,काव्या,ಕಾವ್ಯ',   0, 2),
(1, 'Vikram', 'Vikram Joshi',  'vikram.joshi@ybl',     'Kotak Mahindra Bank', '9403', 'DEMO-BEN-104', 'vikram,vikram joshi,विक्रम,ವಿಕ್ರಮ್', 1, 0),

-- Rohan Kulkarni's contacts
(2, 'Steve',  'Steve Mathew',  'steve.mathew@okaxis',  'Axis Bank',           '4821', 'DEMO-BEN-200', 'steve,steve mathew,स्टीव,ಸ್ಟೀವ್', 0, 3),
(2, 'Priya',  'Priya Sharma',  'priya.sharma@oksbi',   'State Bank of India', '3348', 'DEMO-BEN-201', 'priya,priya sharma,प्रिया,ಪ್ರಿಯಾ', 0, 5),
(2, 'Arjun',  'Arjun Menon',   'arjun.menon@okhdfcbank','HDFC Bank',          '8815', 'DEMO-BEN-202', 'arjun,arjun menon,अर्जुन,ಅರ್ಜುನ್', 0, 3),
(2, 'Neha',   'Neha Deshmukh', 'neha.d@okicici',       'ICICI Bank',          '5127', 'DEMO-BEN-203', 'neha,neha deshmukh,नेहा,ನೇಹಾ',     1, 0);

-- Seed fictional historical transactions
INSERT INTO transactions (
    account_id, user_id, txn_type, direction, counterparty_name, counterparty_upi, counterparty_bank,
    amount, balance_after, description, is_simulated, created_at
) VALUES
(1, 1, 'credit',       'credit', 'Demo Salary Credit',       'payroll@democorp',      'SightPay National Bank', 15000.00, 15000.00, 'Monthly salary credit (demo)',          1, DATE_SUB(NOW(), INTERVAL 9 DAY)),
(1, 1, 'transfer',     'debit',  'Steve Mathew',             'steve.mathew@okaxis',   'Axis Bank •••• 4821',      850.00, 14150.00, 'UPI payment to Steve (dinner split)',   1, DATE_SUB(NOW(), INTERVAL 7 DAY)),
(1, 1, 'bill_payment', 'debit',  'BWSSB Demo Water',         'bwssb@demobill',        'Utility Bill Pay',         320.00, 13830.00, 'Water utility bill payment',            1, DATE_SUB(NOW(), INTERVAL 5 DAY)),
(1, 1, 'transfer',     'debit',  'Meera Nair',               'meera.nair@oksbi',      'SBI •••• 2154',            600.00, 13230.00, 'UPI transfer to Meera (pharmacy)',      1, DATE_SUB(NOW(), INTERVAL 3 DAY)),
(1, 1, 'bill_payment', 'debit',  'NammaFiber Demo Broadband','nammafiber@demobill',   'Utility Bill Pay',         780.00, 12450.00, 'Broadband internet bill payment',       1, DATE_SUB(NOW(), INTERVAL 2 DAY)),

(2, 2, 'credit',       'credit', 'Demo Stipend Credit',      'stipend@demouni',       'SightPay National Bank',  9000.00,  9000.00, 'Educational stipend credit (demo)',     1, DATE_SUB(NOW(), INTERVAL 8 DAY)),
(2, 2, 'transfer',     'debit',  'Priya Sharma',             'priya.sharma@oksbi',    'SBI •••• 3348',           1200.00,  7800.00, 'UPI payment to Priya (books)',          1, DATE_SUB(NOW(), INTERVAL 4 DAY)),
(2, 2, 'transfer',     'debit',  'Steve Mathew',             'steve.mathew@okaxis',   'Axis Bank •••• 4821',     1000.00,  6800.00, 'UPI payment to Steve (shared cab)',     1, DATE_SUB(NOW(), INTERVAL 2 DAY));

-- Seed mock bills
INSERT INTO bills (
    user_id, biller_name, category, consumer_number, amount, due_date, status, paid_at
) VALUES
(1, 'BESCOM Demo Electricity',   'electricity', 'DEMO-ELEC-4401', 1240.00, DATE_ADD(CURDATE(), INTERVAL 5 DAY),  'unpaid', NULL),
(1, 'BWSSB Demo Water Board',    'water',       'DEMO-WTR-2209',   350.00, DATE_ADD(CURDATE(), INTERVAL 10 DAY), 'unpaid', NULL),
(1, 'NammaFiber Demo Broadband', 'internet',    'DEMO-NET-8812',   799.00, DATE_SUB(CURDATE(), INTERVAL 2 DAY),  'paid',   DATE_SUB(NOW(), INTERVAL 2 DAY)),

(2, 'MSEDCL Demo Electricity',   'electricity', 'DEMO-ELEC-7730',  980.00, DATE_ADD(CURDATE(), INTERVAL 6 DAY),  'unpaid', NULL),
(2, 'PuneNet Demo Broadband',    'internet',    'DEMO-NET-5514',   699.00, DATE_ADD(CURDATE(), INTERVAL 8 DAY),  'unpaid', NULL);
