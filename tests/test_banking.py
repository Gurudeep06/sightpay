"""
Unit & API tests for SightPay v2:
- Custom PIN setup (bcrypt) & 3-strike 5-min lockout
- Conversational UPI transfers with Steve's UPI ID & linked bank
- Incoming money atomic credit & push notification payload
- QR merchant UPI transfer
- Detailed last-transaction history
- Daily limit, insufficient balance, invalid amount, unknown contact, high-value & new-contact alerts
"""

from contextlib import contextmanager
from datetime import datetime, timedelta
from decimal import Decimal
import re
import sqlite3
import bcrypt
import pytest

from backend.app import create_app


class SQLiteCursorShim:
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
        converted = []
        for p in params:
            if isinstance(p, Decimal):
                converted.append(float(p))
            elif isinstance(p, datetime):
                converted.append(p.strftime("%Y-%m-%d %H:%M:%S"))
            else:
                converted.append(p)
        return tuple(converted)

    def execute(self, query: str, params=None):
        sql = self._translate_sql(query)
        self._cur.execute(sql, self._convert_params(params))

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


class InMemoryTestDB:
    def __init__(self):
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self._init_schema_and_seed()

    def _init_schema_and_seed(self):
        cur = self.conn.cursor()
        cur.executescript(
            """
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
                user_id INTEGER NOT NULL,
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
                user_id INTEGER NOT NULL,
                contact_name TEXT NOT NULL,
                full_name TEXT NOT NULL,
                upi_id TEXT NOT NULL,
                bank_name TEXT NOT NULL,
                account_last4 TEXT NOT NULL,
                account_ref TEXT NOT NULL,
                nickname_aliases TEXT NULL,
                is_new INTEGER NOT NULL DEFAULT 0,
                transfer_count INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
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
                user_id INTEGER NOT NULL,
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
                user_id INTEGER NOT NULL,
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
                user_id INTEGER NULL,
                username TEXT NOT NULL,
                success INTEGER NOT NULL,
                ip_address TEXT NULL,
                note TEXT NULL,
                attempted_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime'))
            );
            CREATE TABLE biometric_credentials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                credential_id TEXT NOT NULL UNIQUE,
                public_key_b64 TEXT NULL,
                device_label TEXT NOT NULL DEFAULT 'Device Biometric Authenticator',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (DATETIME('now', 'localtime')),
                last_used_at TEXT NULL
            );
            """
        )

        asha_hash = bcrypt.hashpw(b"1234", bcrypt.gensalt(rounds=4)).decode()
        cur.execute(
            """
            INSERT INTO users (id, username, full_name, upi_id, pin_hash, trusted_contact_name, trusted_contact_relation)
            VALUES (1, 'asha_demo', 'Asha Rao', 'asha.rao@sightpay', ?, 'Meera Rao (Demo Trusted Contact)', 'Sister')
            """,
            (asha_hash,),
        )
        cur.execute(
            """
            INSERT INTO accounts (id, user_id, account_number, bank_name, bank_ifsc, account_type, balance, currency)
            VALUES (1, 1, 'SPAY-0041-1001', 'SightPay National Bank', 'SPAY0001001', 'Savings Account', 12450.00, 'INR')
            """
        )
        cur.executemany(
            """
            INSERT INTO contacts (user_id, contact_name, full_name, upi_id, bank_name, account_last4, account_ref, nickname_aliases, is_new, transfer_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (1, "Steve", "Steve Mathew", "steve.mathew@okaxis", "Axis Bank", "4821", "DEMO-BEN-100", "steve,steve mathew", 0, 8),
                (1, "Ravi", "Ravi Kumar", "ravi.kumar@okhdfcbank", "HDFC Bank", "7392", "DEMO-BEN-101", "ravi,रवि,ರವಿ", 0, 5),
                (1, "Vikram", "Vikram Joshi", "vikram.joshi@ybl", "Kotak Mahindra Bank", "9403", "DEMO-BEN-104", "vikram,विक्रम", 1, 0),
            ],
        )
        yesterday = (datetime.now() - timedelta(days=2)).strftime("%Y-%m-%d %H:%M:%S")
        cur.execute(
            """
            INSERT INTO transactions (account_id, user_id, txn_type, direction, counterparty_name, counterparty_upi, counterparty_bank, amount, balance_after, description, created_at)
            VALUES (1, 1, 'transfer', 'debit', 'Steve Mathew', 'steve.mathew@okaxis', 'Axis Bank •••• 4821', 400.00, 12450.00, 'Prior UPI payment to Steve', ?)
            """,
            (yesterday,),
        )
        cur.execute(
            """
            INSERT INTO bills (user_id, biller_name, category, consumer_number, amount, due_date, status)
            VALUES (1, 'BESCOM Demo Electricity', 'electricity', 'DEMO-ELEC-4401', 1240.00, '2026-12-20', 'unpaid')
            """
        )
        self.conn.commit()
        cur.close()

    @contextmanager
    def cursor(self, commit: bool = False):
        raw = self.conn.cursor()
        shim = SQLiteCursorShim(raw)
        try:
            yield shim
            if commit:
                self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        finally:
            shim.close()

    @contextmanager
    def transaction(self):
        raw = self.conn.cursor()
        shim = SQLiteCursorShim(raw)
        try:
            yield shim
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        finally:
            shim.close()

    def health_check(self):
        return True, "In-memory test DB ready"


@pytest.fixture()
def client():
    db = InMemoryTestDB()
    app = create_app(
        test_config={
            "TESTING": True,
            "SECRET_KEY": "test-secret-key",
            "DAILY_SPENDING_LIMIT": Decimal("5000"),
            "HIGH_VALUE_ALERT_THRESHOLD": Decimal("2000"),
            "NEW_CONTACT_LARGE_THRESHOLD": Decimal("1000"),
            "MAX_PIN_ATTEMPTS": 3,
            "LOCKOUT_MINUTES": 5,
            "CONFIRMATION_TIMEOUT_SECONDS": 45,
        },
        db_manager=db,
    )
    with app.test_client() as test_client:
        yield test_client


def _login_asha(client, pin="1234"):
    return client.post("/login", json={"username": "asha_demo", "pin": pin})


def test_custom_pin_setup_and_login(client):
    # Set custom PIN to 2580
    set_res = client.post("/pin/set", json={"username": "asha_demo", "pin": "2580"})
    assert set_res.status_code == 200
    assert set_res.get_json()["updated"] is True

    # Old PIN 1234 no longer works
    assert _login_asha(client, pin="1234").status_code == 401

    # New custom PIN 2580 logs in cleanly
    ok = _login_asha(client, pin="2580")
    assert ok.status_code == 200
    assert ok.get_json()["authenticated"] is True
    assert "pin_hash" not in ok.get_json()["user"]


def test_wrong_pin_lockout_and_pin_in_url_blocked(client):
    assert client.post("/login?pin=1234", json={"username": "asha_demo", "pin": "1234"}).status_code == 400
    assert _login_asha(client, pin="9999").status_code == 401
    assert _login_asha(client, pin="8888").status_code == 401
    r3 = _login_asha(client, pin="7777")
    assert r3.status_code == 423
    assert r3.get_json()["locked"] is True
    assert _login_asha(client, pin="1234").status_code == 423


def test_steve_upi_transfer_and_linked_bank_details(client):
    assert _login_asha(client).status_code == 200

    prev = client.post("/transfer", json={"recipient": "Steve", "amount": 500, "preview": True})
    assert prev.status_code == 200
    pdata = prev.get_json()
    assert pdata["recipient"]["upi_id"] == "steve.mathew@okaxis"
    assert pdata["recipient"]["bank_name"] == "Axis Bank"
    assert pdata["recipient"]["account_last4"] == "4821"
    assert "45 seconds" in pdata["confirmation_prompt"]

    # Confirm transfer
    done = client.post("/transfer", json={"recipient": "Steve", "amount": 500, "confirmed": True})
    assert done.status_code == 200
    assert done.get_json()["new_balance"] == 11950.0
    assert done.get_json()["recipient_upi"] == "steve.mathew@okaxis"


def test_incoming_money_notification_and_history_last_transaction(client):
    assert _login_asha(client).status_code == 200

    inc = client.post("/receive-money", json={"sender": "Steve", "amount": 750})
    assert inc.status_code == 201
    idata = inc.get_json()
    assert idata["new_balance"] == 13200.0
    assert "750" in idata["notification"]["title"]
    assert "Steve Mathew" in idata["notification"]["title"]

    hist = client.get("/history")
    assert hist.status_code == 200
    hdata = hist.get_json()
    assert hdata["last_transaction"]["direction"] == "credit"
    assert hdata["last_transaction"]["amount"] == 750.0
    assert "Steve Mathew" in hdata["last_transaction_spoken"]


def test_qr_merchant_upi_transfer(client):
    assert _login_asha(client).status_code == 200

    prev = client.post(
        "/transfer",
        json={
            "recipient": "Chai Point Cafe",
            "amount": 180,
            "qr_upi_id": "chaipoint.cafe@okicici",
            "qr_bank_name": "ICICI Bank (UPI)",
            "preview": True,
        },
    )
    assert prev.status_code == 200
    assert prev.get_json()["is_qr_payee"] is True

    paid = client.post(
        "/transfer",
        json={
            "recipient": "Chai Point Cafe",
            "amount": 180,
            "qr_upi_id": "chaipoint.cafe@okicici",
            "qr_bank_name": "ICICI Bank (UPI)",
            "confirmed": True,
        },
    )
    assert paid.status_code == 200
    assert paid.get_json()["new_balance"] == 12270.0


def test_transfer_validation_safety_and_bills(client):
    assert _login_asha(client).status_code == 200

    for bad_amt in (0, -500, "abc", 10.123, None):
        r = client.post("/transfer", json={"recipient": "Ravi", "amount": bad_amt, "preview": True})
        assert r.status_code == 400
        assert r.get_json()["code"] == "invalid_amount"

    assert client.post("/transfer", json={"recipient": "Ghost", "amount": 500, "preview": True}).status_code == 404
    assert client.post("/transfer", json={"recipient": "Ravi", "amount": 99999, "preview": True}).status_code == 400
    assert client.post("/transfer", json={"recipient": "Ravi", "amount": 6000, "preview": True}).status_code == 400
    assert client.post("/transfer", json={"recipient": "Ravi", "amount": 500, "confirmed": False}).status_code == 400

    # New contact Vikram + large amount requires extra warning confirmation
    prev = client.post("/transfer", json={"recipient": "Vikram", "amount": 1500, "preview": True})
    assert prev.status_code == 200
    assert prev.get_json()["requires_extra_warning"] is True
    assert (
        client.post(
            "/transfer",
            json={"recipient": "Vikram", "amount": 1500, "confirmed": True, "extra_warning_confirmed": False},
        ).status_code
        == 400
    )
    ok = client.post(
        "/transfer",
        json={"recipient": "Vikram", "amount": 1500, "confirmed": True, "extra_warning_confirmed": True},
    )
    assert ok.status_code == 200
    assert ok.get_json()["alert"]["alert_type"] == "new_contact_large_transfer"

    # Mock electricity bill & help_me alert
    assert client.post("/bills/pay", json={"category": "electricity", "confirmed": True}).status_code == 200
    assert client.post("/alerts", json={"alert_type": "help_me"}).status_code == 201


def test_cloud_sqlite_standalone_mode(tmp_path):
    """Verify the zero-config SQLite cloud backend (used by Render/Railway permanent hosting)."""
    db_file = tmp_path / "sightpay_cloud.db"
    app = create_app(
        test_config={
            "TESTING": True,
            "SECRET_KEY": "cloud-test-secret",
            "DB_BACKEND": "sqlite",
            "SQLITE_PATH": str(db_file),
        }
    )
    with app.test_client() as c:
        assert c.get("/health").status_code == 200
        assert c.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200
        bal = c.get("/balance").get_json()
        assert bal["balance"] == 12450.0
        # Transfer to Steve and reset demo data cleanly
        done = c.post("/transfer", json={"recipient": "Steve", "amount": 500, "confirmed": True})
        assert done.status_code == 200
        assert done.get_json()["new_balance"] == 11950.0
        assert c.post("/demo/reset").status_code == 200
        assert c.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200
        assert c.get("/balance").get_json()["balance"] == 12450.0

