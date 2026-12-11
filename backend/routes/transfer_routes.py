"""
Simulated UPI transfer, QR payee payment, and incoming money notification routes.

Endpoints:
- POST /transfer       (preview=true or confirmed=true; supports saved contacts & scanned QR UPIs)
- POST /receive-money  (simulates incoming UPI transfer -> credits balance & returns notification)
"""

from flask import Blueprint, current_app, jsonify, request, session
from backend.routes import login_required

transfer_bp = Blueprint("transfer", __name__)


@transfer_bp.route("/transfer", methods=["POST"])
@login_required
def transfer():
    payload = request.get_json(silent=True) or {}
    recipient = payload.get("recipient") or payload.get("contact") or ""
    amount = payload.get("amount")
    qr_upi_id = payload.get("qr_upi_id")
    qr_bank_name = payload.get("qr_bank_name")
    preview = bool(payload.get("preview", False))
    confirmed = bool(payload.get("confirmed", False))
    extra_warning_confirmed = bool(payload.get("extra_warning_confirmed", False))

    transfer_service = current_app.extensions["transfer_service"]
    user_id = session["user_id"]

    if preview:
        ok, result, status = transfer_service.preview_transfer(
            user_id=user_id,
            recipient_name=recipient,
            raw_amount=amount,
            qr_upi_id=qr_upi_id,
            qr_bank_name=qr_bank_name,
        )
        return jsonify(result), status

    ok, result, status = transfer_service.execute_transfer(
        user_id=user_id,
        recipient_name=recipient,
        raw_amount=amount,
        confirmed=confirmed,
        extra_warning_confirmed=extra_warning_confirmed,
        qr_upi_id=qr_upi_id,
        qr_bank_name=qr_bank_name,
    )
    return jsonify(result), status


@transfer_bp.route("/receive-money", methods=["POST"])
@login_required
def receive_money():
    payload = request.get_json(silent=True) or {}
    sender = payload.get("sender") or "Steve"
    amount = payload.get("amount", 750)
    sender_upi = payload.get("sender_upi")
    sender_bank = payload.get("sender_bank")
    note = payload.get("note")

    transfer_service = current_app.extensions["transfer_service"]
    ok, result, status = transfer_service.receive_simulated_money(
        user_id=session["user_id"],
        sender_name=sender,
        raw_amount=amount,
        sender_upi=sender_upi,
        sender_bank=sender_bank,
        note=note,
    )
    return jsonify(result), status
