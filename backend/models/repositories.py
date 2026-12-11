"""
SightPay Database Repositories

All SQL operations use parameterized queries (%s placeholders).
Never exposes PIN hashes to callers unless explicitly needed for auth verification.
"""

from datetime import datetime
from decimal import Decimal
from pathlib import Path


def _split_sql_statements(sql_text: str) -> list[str]:
    lines = []
    for line in sql_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        lines.append(line)
    cleaned = "\n".join(lines)
    return [stmt.strip() for stmt in cleaned.split(";") if stmt.strip()]


class BankingRepository:
    """Data access layer for users, accounts, contacts, transactions, bills, alerts, and login attempts."""

    def __init__(self, db_manager):
        self.db = db_manager

    # --- Users & Auth ---

    def get_user_by_username(self, username: str) -> dict | None:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, username, full_name, upi_id, pin_hash, preferred_language,
                       trusted_contact_name, trusted_contact_relation,
                       failed_attempts, locked_until, is_demo
                FROM users
                WHERE username = %s
                """,
                (username,),
            )
            return cur.fetchone()

    def get_user_by_id(self, user_id: int) -> dict | None:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, username, full_name, upi_id, preferred_language,
                       trusted_contact_name, trusted_contact_relation,
                       failed_attempts, locked_until, is_demo
                FROM users
                WHERE id = %s
                """,
                (user_id,),
            )
            return cur.fetchone()

    def list_demo_users(self) -> list[dict]:
        """Return public demo user metadata (strictly excluding pin_hash) plus biometric enrollment flag."""
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT u.id, u.username, u.full_name, u.upi_id, u.preferred_language,
                       u.trusted_contact_name, u.is_demo,
                       (
                           SELECT COUNT(*)
                           FROM biometric_credentials bc
                           WHERE bc.user_id = u.id AND bc.enabled = 1
                       ) AS biometric_count
                FROM users u
                WHERE u.is_demo = 1
                ORDER BY u.id ASC
                """
            )
            rows = cur.fetchall()
            for r in rows:
                r["biometric_enabled"] = int(r.pop("biometric_count", 0) or 0) > 0
            return rows

    def update_user_pin_hash(self, user_id: int, pin_hash: str) -> None:
        """Update user's bcrypt PIN hash and clear any prior lockout counters."""
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                """
                UPDATE users
                SET pin_hash = %s, failed_attempts = 0, locked_until = NULL
                WHERE id = %s
                """,
                (pin_hash, user_id),
            )

    def record_login_attempt(
        self,
        user_id: int | None,
        username: str,
        success: bool,
        ip_address: str | None = None,
        note: str | None = None,
    ) -> None:
        """Record authentication attempt without ever storing PIN digits."""
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                """
                INSERT INTO login_attempts (user_id, username, success, ip_address, note)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (user_id, username, 1 if success else 0, ip_address, note),
            )

    def update_login_failure(
        self, user_id: int, failed_attempts: int, locked_until: datetime | None
    ) -> None:
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                """
                UPDATE users
                SET failed_attempts = %s, locked_until = %s
                WHERE id = %s
                """,
                (failed_attempts, locked_until, user_id),
            )

    def reset_login_failures(self, user_id: int) -> None:
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                """
                UPDATE users
                SET failed_attempts = 0, locked_until = NULL
                WHERE id = %s
                """,
                (user_id,),
            )

    # --- Accounts & Balance ---

    def get_account_by_user_id(self, user_id: int) -> dict | None:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, user_id, account_number, bank_name, bank_ifsc,
                       account_type, balance, currency, updated_at
                FROM accounts
                WHERE user_id = %s
                LIMIT 1
                """,
                (user_id,),
            )
            return cur.fetchone()

    def get_today_debit_total(self, user_id: int, cur=None) -> Decimal:
        """Sum all simulated outgoing debits made today for daily spending limit checks."""
        query = """
            SELECT COALESCE(SUM(amount), 0) AS total_spent
            FROM transactions
            WHERE user_id = %s
              AND direction = 'debit'
              AND DATE(created_at) = CURDATE()
        """
        if cur is not None:
            cur.execute(query, (user_id,))
            row = cur.fetchone()
            return Decimal(str(row["total_spent"])) if row else Decimal("0.00")

        with self.db.cursor(commit=False) as own_cur:
            own_cur.execute(query, (user_id,))
            row = own_cur.fetchone()
            return Decimal(str(row["total_spent"])) if row else Decimal("0.00")

    # --- Contacts ---

    def get_contacts_by_user(self, user_id: int) -> list[dict]:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, user_id, contact_name, full_name, upi_id,
                       bank_name, account_last4, account_ref,
                       nickname_aliases, is_new, transfer_count
                FROM contacts
                WHERE user_id = %s
                ORDER BY transfer_count DESC, contact_name ASC
                """,
                (user_id,),
            )
            return cur.fetchall()

    def find_contact(self, user_id: int, query_name: str, cur=None) -> dict | None:
        """Match a contact case-insensitively by contact_name, full_name, upi_id, or aliases."""
        normalized = (query_name or "").strip().lower()
        if not normalized:
            return None

        if cur is not None:
            cur.execute(
                """
                SELECT id, user_id, contact_name, full_name, upi_id,
                       bank_name, account_last4, account_ref,
                       nickname_aliases, is_new, transfer_count
                FROM contacts
                WHERE user_id = %s
                """,
                (user_id,),
            )
            contacts = cur.fetchall()
        else:
            contacts = self.get_contacts_by_user(user_id)

        for contact in contacts:
            candidates = [
                (contact.get("contact_name") or "").strip().lower(),
                (contact.get("full_name") or "").strip().lower(),
                (contact.get("upi_id") or "").strip().lower(),
            ]
            aliases_raw = contact.get("nickname_aliases") or ""
            for alias in aliases_raw.split(","):
                alias_clean = alias.strip().lower()
                if alias_clean:
                    candidates.append(alias_clean)

            if normalized in candidates:
                return contact
        return None

    # --- Transactions ---

    def get_recent_transactions(self, user_id: int, limit: int = 10) -> list[dict]:
        safe_limit = max(1, min(int(limit), 30))
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, txn_type, direction, counterparty_name,
                       counterparty_upi, counterparty_bank,
                       amount, balance_after, description, is_simulated, created_at
                FROM transactions
                WHERE user_id = %s
                ORDER BY created_at DESC, id DESC
                LIMIT %s
                """,
                (user_id, safe_limit),
            )
            return cur.fetchall()

    # --- Bills ---

    def get_bills_by_user(self, user_id: int) -> list[dict]:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, biller_name, category, consumer_number,
                       amount, due_date, status, paid_at
                FROM bills
                WHERE user_id = %s
                ORDER BY FIELD(status, 'unpaid', 'paid'), due_date ASC
                """,
                (user_id,),
            )
            return cur.fetchall()

    def get_unpaid_bill(
        self, user_id: int, bill_id: int | None = None, category: str | None = None, cur=None
    ) -> dict | None:
        params: list = [user_id]
        clauses = ["user_id = %s", "status = 'unpaid'"]
        if bill_id is not None:
            clauses.append("id = %s")
            params.append(int(bill_id))
        elif category:
            clauses.append("LOWER(category) = %s")
            params.append(category.strip().lower())

        lock_clause = " FOR UPDATE" if cur is not None else ""
        query = f"""
            SELECT id, user_id, biller_name, category, consumer_number,
                   amount, due_date, status, paid_at
            FROM bills
            WHERE {' AND '.join(clauses)}
            ORDER BY due_date ASC
            LIMIT 1{lock_clause}
        """
        if cur is not None:
            cur.execute(query, tuple(params))
            return cur.fetchone()

        with self.db.cursor(commit=False) as own_cur:
            own_cur.execute(query, tuple(params))
            return own_cur.fetchone()

    # --- Alerts ---

    def insert_alert(
        self,
        user_id: int,
        alert_type: str,
        severity: str,
        trusted_contact_name: str,
        message: str,
        cur=None,
    ) -> int:
        query = """
            INSERT INTO alerts (
                user_id, alert_type, severity, trusted_contact_name, message, is_simulated
            ) VALUES (%s, %s, %s, %s, %s, 1)
        """
        params = (user_id, alert_type, severity, trusted_contact_name, message)
        if cur is not None:
            cur.execute(query, params)
            return cur.lastrowid

        with self.db.cursor(commit=True) as own_cur:
            own_cur.execute(query, params)
            return own_cur.lastrowid

    def get_recent_alerts(self, user_id: int, limit: int = 10) -> list[dict]:
        safe_limit = max(1, min(int(limit), 50))
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, alert_type, severity, trusted_contact_name,
                       message, is_simulated, acknowledged, created_at
                FROM alerts
                WHERE user_id = %s
                ORDER BY created_at DESC, id DESC
                LIMIT %s
                """,
                (user_id, safe_limit),
            )
            return cur.fetchall()

    # --- Biometric Credentials (WebAuthn public metadata only, NEVER fingerprint images) ---

    def get_enabled_biometric_credentials(self, user_id: int) -> list[dict]:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, user_id, credential_id, device_label, enabled, created_at, last_used_at
                FROM biometric_credentials
                WHERE user_id = %s AND enabled = 1
                ORDER BY created_at DESC
                """,
                (user_id,),
            )
            return cur.fetchall()

    def find_biometric_credential(self, user_id: int, credential_id: str) -> dict | None:
        with self.db.cursor(commit=False) as cur:
            cur.execute(
                """
                SELECT id, user_id, credential_id, public_key_b64, device_label, enabled
                FROM biometric_credentials
                WHERE user_id = %s AND credential_id = %s AND enabled = 1
                LIMIT 1
                """,
                (user_id, credential_id),
            )
            return cur.fetchone()

    def upsert_biometric_credential(
        self,
        user_id: int,
        credential_id: str,
        public_key_b64: str | None = None,
        device_label: str = "Device Biometric Authenticator",
    ) -> None:
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                "SELECT id FROM biometric_credentials WHERE credential_id = %s",
                (credential_id,),
            )
            existing = cur.fetchone()
            if existing:
                cur.execute(
                    """
                    UPDATE biometric_credentials
                    SET user_id = %s, public_key_b64 = %s, device_label = %s, enabled = 1
                    WHERE id = %s
                    """,
                    (user_id, public_key_b64, device_label[:120], existing["id"]),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO biometric_credentials (
                        user_id, credential_id, public_key_b64, device_label, enabled
                    ) VALUES (%s, %s, %s, %s, 1)
                    """,
                    (user_id, credential_id, public_key_b64, device_label[:120]),
                )

    def touch_biometric_credential(self, credential_row_id: int) -> None:
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                "UPDATE biometric_credentials SET last_used_at = NOW() WHERE id = %s",
                (credential_row_id,),
            )

    def disable_biometric_credentials(self, user_id: int) -> None:
        with self.db.cursor(commit=True) as cur:
            cur.execute(
                "UPDATE biometric_credentials SET enabled = 0 WHERE user_id = %s",
                (user_id,),
            )

    # --- Demo Reset ---

    def reset_demo_data(self, seed_sql_path: Path, database_name: str) -> None:
        """Reset all fictional demo tables to their clean seed state."""
        if getattr(self.db, "backend_type", "mysql") == "sqlite":
            self.db.reset_seed_data()
            return
        sql_text = seed_sql_path.read_text(encoding="utf-8").replace(
            "sightpay_demo", database_name
        )
        statements = _split_sql_statements(sql_text)
        with self.db.cursor(commit=True) as cur:
            for stmt in statements:
                cur.execute(stmt)
