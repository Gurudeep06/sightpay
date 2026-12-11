"""
SightPay Transfer, UPI QR Payee, and Incoming Money Notification Service

Handles:
- Outgoing UPI transfers (saved contacts with linked bank account, or scanned UPI QR payees)
- Daily spending limits, high-value alerts, new-contact + large-amount warnings
- Atomic database transactions updating balances & transaction history
- Incoming money simulation (credits balance atomically and generates a push notification payload)
"""

from decimal import Decimal, InvalidOperation


def parse_positive_amount(raw_amount) -> tuple[Decimal | None, str | None]:
    if raw_amount is None or isinstance(raw_amount, bool):
        return None, "Please provide a valid amount."

    try:
        dec = Decimal(str(raw_amount).strip())
    except (InvalidOperation, ValueError):
        return None, "The amount must be a valid number."

    if not dec.is_finite():
        return None, "The amount must be a finite number."

    if dec <= Decimal("0"):
        return None, "The amount must be greater than zero rupees."

    if dec.as_tuple().exponent < -2:
        return None, "Please enter an amount with at most two decimal places."

    return dec.quantize(Decimal("0.01")), None


def format_inr(amount: Decimal) -> str:
    if amount == amount.to_integral_value():
        return f"{int(amount)}"
    return f"{amount:.2f}"


class TransferService:
    def __init__(
        self,
        db_manager,
        repo,
        daily_limit: Decimal = Decimal("5000"),
        high_value_threshold: Decimal = Decimal("2000"),
        new_contact_large_threshold: Decimal = Decimal("1000"),
        confirmation_timeout_seconds: int = 45,
    ):
        self.db = db_manager
        self.repo = repo
        self.daily_limit = Decimal(daily_limit)
        self.high_value_threshold = Decimal(high_value_threshold)
        self.new_contact_large_threshold = Decimal(new_contact_large_threshold)
        self.confirmation_timeout_seconds = int(confirmation_timeout_seconds)

    def _resolve_payee(
        self,
        user_id: int,
        recipient_name: str,
        qr_upi_id: str | None = None,
        qr_bank_name: str | None = None,
        cur=None,
    ) -> tuple[dict | None, bool]:
        """Resolve either a saved contact or an explicit scanned UPI QR merchant."""
        contact = self.repo.find_contact(user_id, recipient_name, cur=cur)
        if contact:
            return contact, False

        if qr_upi_id and "@" in qr_upi_id:
            label = (recipient_name or qr_upi_id.split("@")[0]).strip()
            return (
                {
                    "id": None,
                    "contact_name": label,
                    "full_name": label,
                    "upi_id": qr_upi_id.strip(),
                    "bank_name": (qr_bank_name or "Verified UPI Merchant Bank").strip(),
                    "account_last4": "UPI",
                    "is_new": 1,
                    "transfer_count": 0,
                },
                True,
            )
        return None, False

    def preview_transfer(
        self,
        user_id: int,
        recipient_name: str,
        raw_amount,
        qr_upi_id: str | None = None,
        qr_bank_name: str | None = None,
    ) -> tuple[bool, dict, int]:
        amount, err = parse_positive_amount(raw_amount)
        if err:
            return False, {"error": err, "code": "invalid_amount"}, 400

        payee, is_qr = self._resolve_payee(
            user_id, recipient_name, qr_upi_id=qr_upi_id, qr_bank_name=qr_bank_name
        )
        if not payee:
            contacts = self.repo.get_contacts_by_user(user_id)
            names = ", ".join(c["contact_name"] for c in contacts) if contacts else "none"
            return (
                False,
                {
                    "error": (
                        f"Contact '{recipient_name or ''}' was not found in your saved UPI contacts. "
                        f"Available contacts are: {names}."
                    ),
                    "code": "unknown_contact",
                },
                404,
            )

        account = self.repo.get_account_by_user_id(user_id)
        if not account:
            return False, {"error": "Demo account not found.", "code": "account_not_found"}, 404

        balance = Decimal(str(account["balance"]))
        if amount > balance:
            return (
                False,
                {
                    "error": (
                        f"Insufficient balance. Your balance is {format_inr(balance)} rupees, "
                        f"which is less than {format_inr(amount)} rupees."
                    ),
                    "code": "insufficient_balance",
                    "balance": float(balance),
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
                        f"This transfer exceeds your daily demo limit of "
                        f"{format_inr(self.daily_limit)} rupees. "
                        f"You have {format_inr(remaining)} rupees remaining today."
                    ),
                    "code": "daily_limit_exceeded",
                    "daily_limit": float(self.daily_limit),
                    "daily_spent": float(today_spent),
                    "daily_remaining": float(remaining),
                },
                400,
            )

        is_new_contact = bool(payee.get("is_new")) or int(payee.get("transfer_count") or 0) == 0
        is_high_value = amount >= self.high_value_threshold
        requires_extra_warning = is_new_contact and amount >= self.new_contact_large_threshold

        bank_label = (
            f"{payee['bank_name']} ending in {payee['account_last4']}"
            if payee.get("account_last4") and payee["account_last4"] != "UPI"
            else payee["bank_name"]
        )

        spoken_parts = []
        if requires_extra_warning:
            spoken_parts.append(
                f"Safety warning: {payee['full_name']} is a new UPI recipient, "
                f"and {format_inr(amount)} rupees is a large amount."
            )
        elif is_high_value:
            spoken_parts.append(
                f"Notice: {format_inr(amount)} rupees exceeds the high-value alert threshold of "
                f"{format_inr(self.high_value_threshold)} rupees."
            )

        spoken_parts.append(
            f"Confirm sending {format_inr(amount)} rupees to {payee['full_name']} via {bank_label}. "
            f"Say yes to pay, or no to cancel. You have {self.confirmation_timeout_seconds} seconds."
        )

        return (
            True,
            {
                "preview": True,
                "is_simulated": True,
                "is_qr_payee": is_qr,
                "recipient": {
                    "id": payee["id"],
                    "contact_name": payee["contact_name"],
                    "full_name": payee["full_name"],
                    "upi_id": payee["upi_id"],
                    "bank_name": payee["bank_name"],
                    "account_last4": payee["account_last4"],
                    "is_new": is_new_contact,
                },
                "amount": float(amount),
                "current_balance": float(balance),
                "projected_balance": float(balance - amount),
                "is_high_value": is_high_value,
                "is_new_contact": is_new_contact,
                "requires_extra_warning": requires_extra_warning,
                "confirmation_prompt": " ".join(spoken_parts),
            },
            200,
        )

    def execute_transfer(
        self,
        user_id: int,
        recipient_name: str,
        raw_amount,
        confirmed: bool,
        extra_warning_confirmed: bool = False,
        qr_upi_id: str | None = None,
        qr_bank_name: str | None = None,
    ) -> tuple[bool, dict, int]:
        if confirmed is not True:
            return (
                False,
                {
                    "error": "Explicit user confirmation ('yes') is required before executing any transfer.",
                    "code": "confirmation_required",
                },
                400,
            )

        amount, err = parse_positive_amount(raw_amount)
        if err:
            return False, {"error": err, "code": "invalid_amount"}, 400

        user = self.repo.get_user_by_id(user_id)
        if not user:
            return False, {"error": "User session invalid.", "code": "user_not_found"}, 401

        with self.db.transaction() as cur:
            payee, is_qr = self._resolve_payee(
                user_id, recipient_name, qr_upi_id=qr_upi_id, qr_bank_name=qr_bank_name, cur=cur
            )
            if not payee:
                return (
                    False,
                    {
                        "error": f"Contact '{recipient_name or ''}' was not found in your saved UPI contacts.",
                        "code": "unknown_contact",
                    },
                    404,
                )

            cur.execute(
                """
                SELECT id, account_number, balance, currency
                FROM accounts
                WHERE user_id = %s
                LIMIT 1
                FOR UPDATE
                """,
                (user_id,),
            )
            account = cur.fetchone()
            if not account:
                return False, {"error": "Demo account not found.", "code": "account_not_found"}, 404

            balance = Decimal(str(account["balance"]))
            if amount > balance:
                return (
                    False,
                    {
                        "error": f"Insufficient balance. Available balance is {format_inr(balance)} rupees.",
                        "code": "insufficient_balance",
                    },
                    400,
                )

            today_spent = self.repo.get_today_debit_total(user_id, cur=cur)
            if today_spent + amount > self.daily_limit:
                remaining = max(Decimal("0.00"), self.daily_limit - today_spent)
                return (
                    False,
                    {
                        "error": (
                            f"Daily demo spending limit of {format_inr(self.daily_limit)} rupees exceeded. "
                            f"Remaining today: {format_inr(remaining)} rupees."
                        ),
                        "code": "daily_limit_exceeded",
                    },
                    400,
                )

            is_new_contact = bool(payee.get("is_new")) or int(payee.get("transfer_count") or 0) == 0
            is_high_value = amount >= self.high_value_threshold
            requires_extra_warning = is_new_contact and amount >= self.new_contact_large_threshold

            if requires_extra_warning and extra_warning_confirmed is not True:
                return (
                    False,
                    {
                        "error": (
                            f"Additional safety confirmation is required before sending "
                            f"{format_inr(amount)} rupees to new recipient {payee['full_name']}."
                        ),
                        "code": "extra_warning_confirmation_required",
                        "requires_extra_warning": True,
                    },
                    400,
                )

            new_balance = (balance - amount).quantize(Decimal("0.01"))
            bank_display = (
                f"{payee['bank_name']} •••• {payee['account_last4']}"
                if payee.get("account_last4") and payee["account_last4"] != "UPI"
                else payee["bank_name"]
            )

            cur.execute(
                "UPDATE accounts SET balance = %s WHERE id = %s",
                (new_balance, account["id"]),
            )

            description = (
                f"UPI QR payment to {payee['full_name']}"
                if is_qr
                else f"UPI payment to {payee['full_name']}"
            )
            cur.execute(
                """
                INSERT INTO transactions (
                    account_id, user_id, txn_type, direction,
                    counterparty_name, counterparty_upi, counterparty_bank,
                    amount, balance_after, description, is_simulated
                ) VALUES (%s, %s, 'transfer', 'debit', %s, %s, %s, %s, %s, %s, 1)
                """,
                (
                    account["id"],
                    user_id,
                    payee["full_name"],
                    payee["upi_id"],
                    bank_display,
                    amount,
                    new_balance,
                    description,
                ),
            )
            txn_id = cur.lastrowid

            if payee.get("id") is not None:
                cur.execute(
                    """
                    UPDATE contacts
                    SET transfer_count = transfer_count + 1, is_new = 0
                    WHERE id = %s
                    """,
                    (payee["id"],),
                )

            created_alert = None
            if requires_extra_warning or is_high_value:
                alert_type = (
                    "new_contact_large_transfer"
                    if requires_extra_warning
                    else "high_value_transfer"
                )
                reason = (
                    f"large UPI transfer of ₹{format_inr(amount)} to new recipient {payee['full_name']}"
                    if requires_extra_warning
                    else f"high-value UPI transfer of ₹{format_inr(amount)} to {payee['full_name']}"
                )
                alert_msg = (
                    f"DEMO SIMULATED ALERT (not sent to a real person): "
                    f"Trusted contact {user['trusted_contact_name']} would be notified about a "
                    f"{reason} on {user['full_name']}'s prototype account."
                )
                alert_id = self.repo.insert_alert(
                    user_id=user_id,
                    alert_type=alert_type,
                    severity="warning",
                    trusted_contact_name=user["trusted_contact_name"],
                    message=alert_msg,
                    cur=cur,
                )
                created_alert = {
                    "id": alert_id,
                    "alert_type": alert_type,
                    "severity": "warning",
                    "trusted_contact_name": user["trusted_contact_name"],
                    "message": alert_msg,
                    "is_simulated": True,
                }

        spoken_result = (
            f"Payment successful! {format_inr(amount)} rupees sent to {payee['full_name']} "
            f"via {payee['bank_name']} UPI. Your remaining balance is {format_inr(new_balance)} rupees."
        )
        if created_alert:
            spoken_result += (
                f" A simulated trusted-contact safety alert was logged for {user['trusted_contact_name']}."
            )

        return (
            True,
            {
                "status": "completed",
                "is_simulated": True,
                "transaction_id": txn_id,
                "recipient": payee["full_name"],
                "recipient_upi": payee["upi_id"],
                "recipient_bank": bank_display,
                "amount": float(amount),
                "new_balance": float(new_balance),
                "daily_spent_today": float(today_spent + amount),
                "daily_limit": float(self.daily_limit),
                "alert": created_alert,
                "spoken_summary": spoken_result,
            },
            200,
        )

    def receive_simulated_money(
        self,
        user_id: int,
        sender_name: str,
        raw_amount,
        sender_upi: str | None = None,
        sender_bank: str | None = None,
        note: str | None = None,
    ) -> tuple[bool, dict, int]:
        """
        Simulate receiving an incoming UPI payment atomically and return
        a notification payload with full clickable transaction details.
        """
        amount, err = parse_positive_amount(raw_amount)
        if err:
            return False, {"error": err, "code": "invalid_amount"}, 400

        clean_sender = (sender_name or "Steve Mathew").strip()
        contact = self.repo.find_contact(user_id, clean_sender)
        resolved_name = contact["full_name"] if contact else clean_sender
        resolved_upi = sender_upi or (contact["upi_id"] if contact else "friend@okupi")
        resolved_bank = sender_bank or (
            f"{contact['bank_name']} •••• {contact['account_last4']}"
            if contact
            else "UPI Linked Bank"
        )
        description = (note or f"Incoming UPI transfer from {resolved_name}").strip()

        with self.db.transaction() as cur:
            cur.execute(
                """
                SELECT id, account_number, balance, currency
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

            balance = Decimal(str(account["balance"]))
            new_balance = (balance + amount).quantize(Decimal("0.01"))

            cur.execute(
                "UPDATE accounts SET balance = %s WHERE id = %s",
                (new_balance, account["id"]),
            )
            cur.execute(
                """
                INSERT INTO transactions (
                    account_id, user_id, txn_type, direction,
                    counterparty_name, counterparty_upi, counterparty_bank,
                    amount, balance_after, description, is_simulated
                ) VALUES (%s, %s, 'credit', 'credit', %s, %s, %s, %s, %s, %s, 1)
                """,
                (
                    account["id"],
                    user_id,
                    resolved_name,
                    resolved_upi,
                    resolved_bank,
                    amount,
                    new_balance,
                    description,
                ),
            )
            txn_id = cur.lastrowid

        spoken = (
            f"Money received! You received {format_inr(amount)} rupees from {resolved_name} "
            f"via UPI. Your new balance is {format_inr(new_balance)} rupees. "
            f"Tap the notification to hear and inspect the full receipt."
        )

        return (
            True,
            {
                "status": "received",
                "is_simulated": True,
                "notification": {
                    "title": f"Received ₹{format_inr(amount)} from {resolved_name}",
                    "body": f"Credited via {resolved_upi} ({resolved_bank}). Updated balance: ₹{format_inr(new_balance)}.",
                },
                "transaction": {
                    "id": txn_id,
                    "txn_type": "credit",
                    "direction": "credit",
                    "counterparty_name": resolved_name,
                    "counterparty_upi": resolved_upi,
                    "counterparty_bank": resolved_bank,
                    "amount": float(amount),
                    "balance_after": float(new_balance),
                    "description": description,
                    "is_simulated": True,
                },
                "new_balance": float(new_balance),
                "spoken_summary": spoken,
            },
            201,
        )
