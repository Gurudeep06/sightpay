"""
SightPay Mock Bill Payment Service

Handles fictional bills (such as electricity bill) with preview,
explicit confirmation, daily limit check, and atomic MySQL updates.
"""

from decimal import Decimal
from backend.services.transfer_service import format_inr


class BillService:
    def __init__(
        self,
        db_manager,
        repo,
        daily_limit: Decimal = Decimal("5000"),
        high_value_threshold: Decimal = Decimal("2000"),
        confirmation_timeout_seconds: int = 45,
    ):
        self.db = db_manager
        self.repo = repo
        self.daily_limit = Decimal(daily_limit)
        self.high_value_threshold = Decimal(high_value_threshold)
        self.confirmation_timeout_seconds = int(confirmation_timeout_seconds)

    def preview_bill(
        self, user_id: int, bill_id: int | None = None, category: str | None = "electricity"
    ) -> tuple[bool, dict, int]:
        bill = self.repo.get_unpaid_bill(user_id, bill_id=bill_id, category=category)
        if not bill:
            label = f"{category} " if category else ""
            return (
                False,
                {
                    "error": f"You have no unpaid mock {label}bills right now.",
                    "code": "no_unpaid_bill",
                },
                404,
            )

        account = self.repo.get_account_by_user_id(user_id)
        if not account:
            return False, {"error": "Demo account not found."}, 404

        amount = Decimal(str(bill["amount"]))
        balance = Decimal(str(account["balance"]))
        if amount > balance:
            return (
                False,
                {
                    "error": (
                        f"Insufficient demo balance to pay {bill['biller_name']} "
                        f"({format_inr(amount)} rupees). Available balance is {format_inr(balance)} rupees."
                    ),
                    "code": "insufficient_balance",
                },
                400,
            )

        today_spent = self.repo.get_today_debit_total(user_id)
        if today_spent + amount > self.daily_limit:
            remaining = max(Decimal("0.00"), self.daily_limit - today_spent)
            return (
                False,
                {
                    "error": (
                        f"Paying {bill['biller_name']} ({format_inr(amount)} rupees) exceeds your daily "
                        f"demo limit of {format_inr(self.daily_limit)} rupees. Remaining today: {format_inr(remaining)} rupees."
                    ),
                    "code": "daily_limit_exceeded",
                },
                400,
            )

        return (
            True,
            {
                "preview": True,
                "is_simulated": True,
                "bill": {
                    "id": bill["id"],
                    "biller_name": bill["biller_name"],
                    "category": bill["category"],
                    "consumer_number": bill["consumer_number"],
                    "amount": float(amount),
                    "due_date": str(bill["due_date"]),
                    "status": bill["status"],
                },
                "confirmation_prompt": (
                    f"Confirm paying {format_inr(amount)} rupees to {bill['biller_name']}. "
                    f"Say yes to pay, or no to cancel. You have {self.confirmation_timeout_seconds} seconds."
                ),
            },
            200,
        )

    def pay_bill(
        self,
        user_id: int,
        bill_id: int | None = None,
        category: str | None = "electricity",
        confirmed: bool = False,
    ) -> tuple[bool, dict, int]:
        if confirmed is not True:
            return (
                False,
                {
                    "error": "Explicit user confirmation ('yes') is required before paying a mock bill.",
                    "code": "confirmation_required",
                },
                400,
            )

        user = self.repo.get_user_by_id(user_id)
        if not user:
            return False, {"error": "User session invalid."}, 401

        with self.db.transaction() as cur:
            bill = self.repo.get_unpaid_bill(
                user_id, bill_id=bill_id, category=category, cur=cur
            )
            if not bill:
                return (
                    False,
                    {
                        "error": "No matching unpaid mock bill was found.",
                        "code": "no_unpaid_bill",
                    },
                    404,
                )

            cur.execute(
                """
                SELECT id, balance
                FROM accounts
                WHERE user_id = %s
                LIMIT 1
                FOR UPDATE
                """,
                (user_id,),
            )
            account = cur.fetchone()
            if not account:
                return False, {"error": "Demo account not found."}, 404

            amount = Decimal(str(bill["amount"]))
            balance = Decimal(str(account["balance"]))
            if amount > balance:
                return (
                    False,
                    {
                        "error": (
                            f"Insufficient demo balance. Available balance is {format_inr(balance)} rupees."
                        ),
                        "code": "insufficient_balance",
                    },
                    400,
                )

            today_spent = self.repo.get_today_debit_total(user_id, cur=cur)
            if today_spent + amount > self.daily_limit:
                return (
                    False,
                    {
                        "error": (
                            f"Daily demo spending limit of {format_inr(self.daily_limit)} rupees exceeded."
                        ),
                        "code": "daily_limit_exceeded",
                    },
                    400,
                )

            new_balance = (balance - amount).quantize(Decimal("0.01"))

            # 1. Deduct demo balance
            cur.execute(
                "UPDATE accounts SET balance = %s WHERE id = %s",
                (new_balance, account["id"]),
            )

            # 2. Mark bill paid
            cur.execute(
                "UPDATE bills SET status = 'paid', paid_at = NOW() WHERE id = %s",
                (bill["id"],),
            )

            # 3. Record simulated transaction
            description = f"Mock bill payment to {bill['biller_name']} (simulated)"
            cur.execute(
                """
                INSERT INTO transactions (
                    account_id, user_id, txn_type, direction,
                    counterparty_name, counterparty_upi, counterparty_bank,
                    amount, balance_after, description, is_simulated
                ) VALUES (%s, %s, 'bill_payment', 'debit', %s, %s, %s, %s, %s, %s, 1)
                """,
                (
                    account["id"],
                    user_id,
                    bill["biller_name"],
                    f"{bill['category']}@demobill",
                    "Utility Bill Pay",
                    amount,
                    new_balance,
                    description,
                ),
            )
            txn_id = cur.lastrowid

            created_alert = None
            if amount >= self.high_value_threshold:
                alert_msg = (
                    f"DEMO SIMULATED ALERT (not sent to a real person): "
                    f"Trusted contact {user['trusted_contact_name']} would be notified about a "
                    f"mock bill payment of ₹{format_inr(amount)} to {bill['biller_name']}."
                )
                alert_id = self.repo.insert_alert(
                    user_id=user_id,
                    alert_type="high_value_transfer",
                    severity="warning",
                    trusted_contact_name=user["trusted_contact_name"],
                    message=alert_msg,
                    cur=cur,
                )
                created_alert = {
                    "id": alert_id,
                    "alert_type": "high_value_transfer",
                    "severity": "warning",
                    "trusted_contact_name": user["trusted_contact_name"],
                    "message": alert_msg,
                    "is_simulated": True,
                }

        spoken = (
            f"Demo bill payment complete. Paid {format_inr(amount)} rupees to "
            f"{bill['biller_name']}. Your new demo balance is {format_inr(new_balance)} rupees."
        )
        return (
            True,
            {
                "status": "paid",
                "is_simulated": True,
                "transaction_id": txn_id,
                "bill_id": bill["id"],
                "biller_name": bill["biller_name"],
                "amount": float(amount),
                "new_balance": float(new_balance),
                "alert": created_alert,
                "spoken_summary": spoken,
            },
            200,
        )
