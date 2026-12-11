"""
SightPay Database Connection & Atomic Transaction Manager

Supports two modes cleanly:
1. Primary Mode: MySQL 8.0 (`DB_BACKEND=mysql`, default locally) using mysql-connector-python
   with parameterized queries and explicit START TRANSACTION / COMMIT / ROLLBACK.
2. Cloud Standalone Mode: SQLite (`DB_BACKEND=sqlite`) for 1-click free cloud deployments
   (e.g., Render / PythonAnywhere) without needing a separate paid MySQL server.
"""

from contextlib import contextmanager
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path
import re
import sqlite3
import mysql.connector
from mysql.connector import Error as MySQLError


class DatabaseManager:
    """Manages MySQL connections and atomic transactions."""

    backend_type = "mysql"

    def __init__(self, config: dict):
        self.host = config["MYSQL_HOST"]
        self.port = int(config["MYSQL_PORT"])
        self.user = config["MYSQL_USER"]
        self.password = config["MYSQL_PASSWORD"]
        self.database = config["MYSQL_DATABASE"]

    def connect(self):
        return mysql.connector.connect(
            host=self.host,
            port=self.port,
            user=self.user,
            password=self.password,
            database=self.database,
            autocommit=False,
        )

    @contextmanager
    def cursor(self, commit: bool = False):
        conn = self.connect()
        cur = conn.cursor(dictionary=True)
        try:
            yield cur
            if commit:
                conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            cur.close()
            conn.close()

    @contextmanager
    def transaction(self):
        conn = self.connect()
        cur = conn.cursor(dictionary=True)
        try:
            conn.start_transaction()
            yield cur
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            cur.close()
            conn.close()

    def health_check(self) -> tuple[bool, str]:
        try:
            with self.cursor(commit=False) as cur:
                cur.execute("SELECT 1 AS ok")
                cur.fetchone()
            return True, "Connected to MySQL"
        except MySQLError as exc:
            return False, f"MySQL connection error: {exc.msg}"


class _SQLiteCursorAdapter:
    """Translates parameterized MySQL queries (%s) cleanly for SQLite cloud hosting."""

    def __init__(self, raw_cursor):
        self._cur = raw_cursor

    @property
    def lastrowid(self):
        return self._cur.lastrowid

    @staticmethod
    def _translate_sql(query: str) -> str:
        sql = query.replace("%s", "?")
        sql = re.sub(r"\bFOR UPDATE\b", "", sql, flags=re.IGNORECASE)
        sql = re.sub(r"\bCURDATE\(\)", "DATE('now', 'localtime')", sql, flags=re.IGNORECASE)
        sql = re.sub(r"\bNOW\(\)", "DATETIME('now', 'localtime')", sql, flags=re.IGNORECASE)
        sql = re.sub(
            r"ORDER BY FIELD\(status, 'unpaid', 'paid'\)",
            "ORDER BY CASE WHEN status = 'unpaid' THEN 0 ELSE 1 END",
            sql,
            flags=re.IGNORECASE,
        )
        return sql

    @staticmethod
    def _convert_params(params):
        if params is None:
            return ()
        out = []
        for p in params:
            if isinstance(p, Decimal):
                out.append(float(p))
            elif isinstance(p, datetime):
                out.append(p.strftime("%Y-%m-%d %H:%M:%S"))
            else:
                out.append(p)
        return tuple(out)

    def execute(self, query: str, params=None):
        self._cur.execute(self._translate_sql(query), self._convert_params(params))

    @staticmethod
    def _row_to_dict(row):
        if row is None:
            return None
        d = dict(row)
        for key in ("locked_until", "created_at", "paid_at", "updated_at", "attempted_at"):
            val = d.get(key)
            if isinstance(val, str) and len(val) >= 19:
                try:
                    d[key] = datetime.strptime(val[:19], "%Y-%m-%d %H:%M:%S")
                except ValueError:
                    pass
        return d

    def fetchone(self):
        return self._row_to_dict(self._cur.fetchone())

    def fetchall(self):
        return [self._row_to_dict(r) for r in self._cur.fetchall()]

    def close(self):
        self._cur.close()


class SQLiteDatabaseManager:
    """Zero-config persistent SQLite backend for free 24/7 cloud hosting (Render / PythonAnywhere)."""

    backend_type = "sqlite"

    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._ensure_initialized()

    def _connect(self):
        conn = sqlite3.connect(str(self.db_path), timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _ensure_initialized(self):
        conn = self._connect()
        try:
            cur = conn.cursor()
            cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
            if cur.fetchone() is None:
                self._create_schema_and_seed(conn)
            else:
                # Non-destructive migration for existing SQLite cloud DBs adding biometric_credentials
                cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='biometric_credentials'")
                if cur.fetchone() is None:
                    cur.execute(
                        """
                        CREATE TABLE biometric_credentials (
                            id INTEGER PRIMARY KEY AUTOINCREMENT,
                            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                            credential_id TEXT NOT NULL UNIQUE,
                            public_key_b64 TEXT NULL,
                            device_label TEXT NOT NULL DEFAULT 'Device Biometric Authenticator',
                            enabled INTEGER NOT NULL DEFAULT 1,
                            created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime')),
                            last_used_at TEXT NULL
                        )
                        """
                    )
                    conn.commit()
        finally:
            conn.close()

    def reset_seed_data(self):
        conn = self._connect()
        try:
            self._create_schema_and_seed(conn)
        finally:
            conn.close()

    @staticmethod
    def _create_schema_and_seed(conn):
        cur = conn.cursor()
        cur.executescript(
            """
            PRAGMA foreign_keys = OFF;
            DROP TABLE IF EXISTS biometric_credentials;
            DROP TABLE IF EXISTS login_attempts;
            DROP TABLE IF EXISTS alerts;
            DROP TABLE IF EXISTS bills;
            DROP TABLE IF EXISTS transactions;
            DROP TABLE IF EXISTS contacts;
            DROP TABLE IF EXISTS accounts;
            DROP TABLE IF EXISTS users;
            PRAGMA foreign_keys = ON;

            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                full_name TEXT NOT NULL,
                upi_id TEXT NOT NULL UNIQUE,
                pin_hash TEXT NOT NULL,
                preferred_language TEXT NOT NULL DEFAULT 'en',
                trusted_contact_name TEXT NOT NULL,
                trusted_contact_relation TEXT NOT NULL DEFAULT 'Family',
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT NULL,
                is_demo INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );

            CREATE TABLE accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                account_number TEXT NOT NULL UNIQUE,
                bank_name TEXT NOT NULL DEFAULT 'SightPay National Bank',
                bank_ifsc TEXT NOT NULL DEFAULT 'SPAY0001001',
                account_type TEXT NOT NULL DEFAULT 'Savings Account',
                balance REAL NOT NULL DEFAULT 0.0,
                currency TEXT NOT NULL DEFAULT 'INR',
                updated_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );

            CREATE TABLE contacts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                contact_name TEXT NOT NULL,
                full_name TEXT NOT NULL,
                upi_id TEXT NOT NULL,
                bank_name TEXT NOT NULL,
                account_last4 TEXT NOT NULL,
                account_ref TEXT NOT NULL,
                nickname_aliases TEXT NULL,
                is_new INTEGER NOT NULL DEFAULT 0,
                transfer_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );

            CREATE TABLE transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                txn_type TEXT NOT NULL,
                direction TEXT NOT NULL DEFAULT 'debit',
                counterparty_name TEXT NOT NULL,
                counterparty_upi TEXT NULL,
                counterparty_bank TEXT NULL,
                amount REAL NOT NULL,
                balance_after REAL NOT NULL,
                description TEXT NOT NULL,
                is_simulated INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );

            CREATE TABLE bills (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                biller_name TEXT NOT NULL,
                category TEXT NOT NULL,
                consumer_number TEXT NOT NULL,
                amount REAL NOT NULL,
                due_date TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'unpaid',
                paid_at TEXT NULL
            );

            CREATE TABLE alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                alert_type TEXT NOT NULL,
                severity TEXT NOT NULL DEFAULT 'warning',
                trusted_contact_name TEXT NOT NULL,
                message TEXT NOT NULL,
                is_simulated INTEGER NOT NULL DEFAULT 1,
                acknowledged INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );

            CREATE TABLE login_attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                username TEXT NOT NULL,
                success INTEGER NOT NULL,
                ip_address TEXT NULL,
                note TEXT NULL,
                attempted_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );

            CREATE TABLE biometric_credentials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                credential_id TEXT NOT NULL UNIQUE,
                public_key_b64 TEXT NULL,
                device_label TEXT NOT NULL DEFAULT 'Device Biometric Authenticator',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime')),
                last_used_at TEXT NULL
            );
            """
        )

        # Pre-hashed bcrypt demo PINs (1234 for Asha, 5678 for Rohan; users can customize anytime)
        cur.executemany(
            """
            INSERT INTO users (id, username, full_name, upi_id, pin_hash, preferred_language, trusted_contact_name, trusted_contact_relation)
            VALUES (?, ?, ?, ?, ?, 'en', ?, ?)
            """,
            [
                (1, "asha_demo", "Asha Rao", "asha.rao@sightpay", "$2b$12$SQ511PEXMM//So9B418D9.SHFwEWOFluKIuSUhZDRxLoAoKiC5olu", "Meera Rao (Demo Trusted Contact)", "Sister"),
                (2, "rohan_demo", "Rohan Kulkarni", "rohan.k@sightpay", "$2b$12$twuvwl.wiQFCzaH3DwHeS.VGMchIr.3BawyF01BJxwOeb45S7fCcK", "Sunita Kulkarni (Demo Trusted Contact)", "Mother"),
            ],
        )

        cur.executemany(
            """
            INSERT INTO accounts (id, user_id, account_number, bank_name, bank_ifsc, account_type, balance, currency)
            VALUES (?, ?, ?, 'SightPay National Bank', ?, 'Savings Account', ?, 'INR')
            """,
            [
                (1, 1, "SPAY-0041-1001", "SPAY0001001", 12450.00),
                (2, 2, "SPAY-0041-1002", "SPAY0001002", 6800.00),
            ],
        )

        cur.executemany(
            """
            INSERT INTO contacts (user_id, contact_name, full_name, upi_id, bank_name, account_last4, account_ref, nickname_aliases, is_new, transfer_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (1, "Steve", "Steve Mathew", "steve.mathew@okaxis", "Axis Bank", "4821", "DEMO-BEN-100", "steve,steve mathew,स्टीव,ಸ್ಟೀವ್", 0, 8),
                (1, "Ravi", "Ravi Kumar", "ravi.kumar@okhdfcbank", "HDFC Bank", "7392", "DEMO-BEN-101", "ravi,ravi kumar,रवि,ರವಿ", 0, 6),
                (1, "Meera", "Meera Nair", "meera.nair@oksbi", "State Bank of India", "2154", "DEMO-BEN-102", "meera,mira,meera nair,मीरा,ಮೀರಾ", 0, 4),
                (1, "Kavya", "Kavya Reddy", "kavya.reddy@okicici", "ICICI Bank", "6019", "DEMO-BEN-103", "kavya,kavya reddy,काव्या,ಕಾವ್ಯ", 0, 2),
                (1, "Vikram", "Vikram Joshi", "vikram.joshi@ybl", "Kotak Mahindra Bank", "9403", "DEMO-BEN-104", "vikram,vikram joshi,विक्रम,ವಿಕ್ರಮ್", 1, 0),
                (2, "Steve", "Steve Mathew", "steve.mathew@okaxis", "Axis Bank", "4821", "DEMO-BEN-200", "steve,steve mathew,स्टीव,ಸ್ಟೀವ್", 0, 3),
                (2, "Priya", "Priya Sharma", "priya.sharma@oksbi", "State Bank of India", "3348", "DEMO-BEN-201", "priya,priya sharma,प्रिया,ಪ್ರಿಯಾ", 0, 5),
                (2, "Arjun", "Arjun Menon", "arjun.menon@okhdfcbank", "HDFC Bank", "8815", "DEMO-BEN-202", "arjun,arjun menon,अर्जुन,ಅರ್ಜುನ್", 0, 3),
                (2, "Neha", "Neha Deshmukh", "neha.d@okicici", "ICICI Bank", "5127", "DEMO-BEN-203", "neha,neha deshmukh,नेहा,ನೇಹಾ", 1, 0),
            ],
        )

        now = datetime.now()
        fmt = "%Y-%m-%d %H:%M:%S"
        cur.executemany(
            """
            INSERT INTO transactions (account_id, user_id, txn_type, direction, counterparty_name, counterparty_upi, counterparty_bank, amount, balance_after, description, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (1, 1, "credit", "credit", "Demo Salary Credit", "payroll@democorp", "SightPay National Bank", 15000.00, 15000.00, "Monthly salary credit (demo)", (now - timedelta(days=9)).strftime(fmt)),
                (1, 1, "transfer", "debit", "Steve Mathew", "steve.mathew@okaxis", "Axis Bank •••• 4821", 850.00, 14150.00, "UPI payment to Steve (dinner split)", (now - timedelta(days=7)).strftime(fmt)),
                (1, 1, "bill_payment", "debit", "BWSSB Demo Water", "bwssb@demobill", "Utility Bill Pay", 320.00, 13830.00, "Water utility bill payment", (now - timedelta(days=5)).strftime(fmt)),
                (1, 1, "transfer", "debit", "Meera Nair", "meera.nair@oksbi", "SBI •••• 2154", 600.00, 13230.00, "UPI transfer to Meera (pharmacy)", (now - timedelta(days=3)).strftime(fmt)),
                (1, 1, "bill_payment", "debit", "NammaFiber Demo Broadband", "nammafiber@demobill", "Utility Bill Pay", 780.00, 12450.00, "Broadband internet bill payment", (now - timedelta(days=2)).strftime(fmt)),
                (2, 2, "credit", "credit", "Demo Stipend Credit", "stipend@demouni", "SightPay National Bank", 9000.00, 9000.00, "Educational stipend credit (demo)", (now - timedelta(days=8)).strftime(fmt)),
                (2, 2, "transfer", "debit", "Priya Sharma", "priya.sharma@oksbi", "SBI •••• 3348", 1200.00, 7800.00, "UPI payment to Priya (books)", (now - timedelta(days=4)).strftime(fmt)),
                (2, 2, "transfer", "debit", "Steve Mathew", "steve.mathew@okaxis", "Axis Bank •••• 4821", 1000.00, 6800.00, "UPI payment to Steve (shared cab)", (now - timedelta(days=2)).strftime(fmt)),
            ],
        )

        cur.executemany(
            """
            INSERT INTO bills (user_id, biller_name, category, consumer_number, amount, due_date, status, paid_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (1, "BESCOM Demo Electricity", "electricity", "DEMO-ELEC-4401", 1240.00, (now + timedelta(days=5)).strftime("%Y-%m-%d"), "unpaid", None),
                (1, "BWSSB Demo Water Board", "water", "DEMO-WTR-2209", 350.00, (now + timedelta(days=10)).strftime("%Y-%m-%d"), "unpaid", None),
                (1, "NammaFiber Demo Broadband", "internet", "DEMO-NET-8812", 799.00, (now - timedelta(days=2)).strftime("%Y-%m-%d"), "paid", (now - timedelta(days=2)).strftime(fmt)),
                (2, "MSEDCL Demo Electricity", "electricity", "DEMO-ELEC-7730", 980.00, (now + timedelta(days=6)).strftime("%Y-%m-%d"), "unpaid", None),
                (2, "PuneNet Demo Broadband", "internet", "DEMO-NET-5514", 699.00, (now + timedelta(days=8)).strftime("%Y-%m-%d"), "unpaid", None),
            ],
        )
        conn.commit()
        cur.close()

    @contextmanager
    def cursor(self, commit: bool = False):
        conn = self._connect()
        cur = _SQLiteCursorAdapter(conn.cursor())
        try:
            yield cur
            if commit:
                conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            cur.close()
            conn.close()

    @contextmanager
    def transaction(self):
        conn = self._connect()
        cur = _SQLiteCursorAdapter(conn.cursor())
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield cur
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            cur.close()
            conn.close()

    def health_check(self) -> tuple[bool, str]:
        try:
            with self.cursor(commit=False) as cur:
                cur.execute("SELECT 1 AS ok")
                cur.fetchone()
            return True, f"Connected to SQLite ({self.db_path.name})"
        except sqlite3.Error as exc:
            return False, f"SQLite error: {exc}"
