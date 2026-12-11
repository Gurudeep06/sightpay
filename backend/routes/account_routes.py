"""
Account balance, detailed last-transaction history, UPI contacts, and mock bills routes.

Endpoints:
- GET /balance
- GET /history
- GET /contacts
- GET /bills
"""

from decimal import Decimal
from flask import Blueprint, current_app, jsonify, request, session
from backend.routes import login_required
from backend.services.transfer_service import format_inr

account_bp = Blueprint("account", __name__)


@account_bp.route("/balance", methods=["GET"])
@login_required
def get_balance():
    repo = current_app.extensions["repo"]
    user_id = session["user_id"]

    user = repo.get_user_by_id(user_id)
    account = repo.get_account_by_user_id(user_id)
    if not account:
        return jsonify({"error": "Demo account not found."}), 404

    balance = Decimal(str(account["balance"]))
    daily_limit = Decimal(current_app.config["DAILY_SPENDING_LIMIT"])
    today_spent = repo.get_today_debit_total(user_id)
    daily_remaining = max(Decimal("0.00"), daily_limit - today_spent)

    spoken = (
        f"Your {account['bank_name']} account balance is {format_inr(balance)} rupees. "
        f"You have {format_inr(daily_remaining)} rupees remaining in your daily limit today."
    )

    return jsonify(
        {
            "account_number": account["account_number"],
            "bank_name": account.get("bank_name", "SightPay National Bank"),
            "bank_ifsc": account.get("bank_ifsc", "SPAY0001001"),
            "account_type": account["account_type"],
            "upi_id": user.get("upi_id", "") if user else "",
            "balance": float(balance),
            "currency": account["currency"],
            "daily_limit": float(daily_limit),
            "daily_spent_today": float(today_spent),
            "daily_remaining": float(daily_remaining),
            "is_simulated": True,
            "spoken_summary": spoken,
        }
    )


@account_bp.route("/history", methods=["GET"])
@login_required
def get_history():
    repo = current_app.extensions["repo"]
    user_id = session["user_id"]

    raw_limit = request.args.get("limit", "10")
    try:
        limit = max(1, min(int(raw_limit), 30))
    except ValueError:
        limit = 10

    rows = repo.get_recent_transactions(user_id, limit=limit)
    items = []
    spoken_lines = []
    for idx, row in enumerate(rows, start=1):
        amt = Decimal(str(row["amount"]))
        bal = Decimal(str(row["balance_after"]))
        dt = row.get("created_at")
        date_label = dt.strftime("%d %b %Y, %I:%M %p") if dt else ""
        verb = "Received" if row["direction"] == "credit" else "Paid"
        if row["txn_type"] == "bill_payment":
            verb = "Paid bill"

        item = {
            "id": row["id"],
            "txn_type": row["txn_type"],
            "direction": row["direction"],
            "counterparty_name": row["counterparty_name"],
            "counterparty_upi": row.get("counterparty_upi") or "",
            "counterparty_bank": row.get("counterparty_bank") or "",
            "amount": float(amt),
            "balance_after": float(bal),
            "description": row["description"],
            "is_simulated": bool(row.get("is_simulated", 1)),
            "created_at": dt.isoformat() if dt else None,
            "date_label": date_label,
        }
        items.append(item)

        if idx <= 5:
            spoken_lines.append(
                f"Number {idx}: {verb} {format_inr(amt)} rupees "
                f"{'from' if row['direction'] == 'credit' else 'to'} {row['counterparty_name']} on {date_label}."
            )

    if not items:
        last_spoken = "You have no transactions in your history yet."
        spoken = last_spoken
    else:
        latest = items[0]
        latest_amt = format_inr(Decimal(str(latest["amount"])))
        latest_bal = format_inr(Decimal(str(latest["balance_after"])))
        direction_phrase = (
            f"received {latest_amt} rupees from {latest['counterparty_name']}"
            if latest["direction"] == "credit"
            else f"paid {latest_amt} rupees to {latest['counterparty_name']}"
        )
        upi_part = f" via UPI {latest['counterparty_upi']}" if latest["counterparty_upi"] else ""
        bank_part = f" ({latest['counterparty_bank']})" if latest["counterparty_bank"] else ""
        last_spoken = (
            f"Your last transaction was on {latest['date_label']}. "
            f"You {direction_phrase}{upi_part}{bank_part}. "
            f"Note: {latest['description']}. "
            f"Your balance after this transaction was {latest_bal} rupees."
        )
        spoken = last_spoken

    return jsonify(
        {
            "transactions": items,
            "last_transaction": items[0] if items else None,
            "last_transaction_spoken": last_spoken,
            "recent_five_spoken": " ".join(spoken_lines),
            "count": len(items),
            "is_simulated": True,
            "spoken_summary": spoken,
        }
    )


@account_bp.route("/contacts", methods=["GET"])
@login_required
def get_contacts():
    repo = current_app.extensions["repo"]
    contacts = repo.get_contacts_by_user(session["user_id"])
    return jsonify(
        {
            "contacts": [
                {
                    "id": c["id"],
                    "contact_name": c["contact_name"],
                    "full_name": c["full_name"],
                    "upi_id": c.get("upi_id", ""),
                    "bank_name": c.get("bank_name", "Linked UPI Bank"),
                    "account_last4": c.get("account_last4", "0000"),
                    "account_ref": c["account_ref"],
                    "is_new": bool(c["is_new"]) or int(c["transfer_count"] or 0) == 0,
                    "transfer_count": int(c["transfer_count"] or 0),
                }
                for c in contacts
            ]
        }
    )


@account_bp.route("/bills", methods=["GET"])
@login_required
def get_bills():
    repo = current_app.extensions["repo"]
    bills = repo.get_bills_by_user(session["user_id"])
    return jsonify(
        {
            "bills": [
                {
                    "id": b["id"],
                    "biller_name": b["biller_name"],
                    "category": b["category"],
                    "consumer_number": b["consumer_number"],
                    "amount": float(b["amount"]),
                    "due_date": str(b["due_date"]),
                    "status": b["status"],
                    "paid_at": b["paid_at"].isoformat() if b.get("paid_at") else None,
                }
                for b in bills
            ]
        }
    )
