"""
Mock bill payment route.

Endpoint:
- POST /bills/pay
  - preview=true  -> returns unpaid biller & amount and spoken confirmation prompt
  - confirmed=true -> pays mock bill atomically inside a DB transaction
"""

from flask import Blueprint, current_app, jsonify, request, session
from backend.routes import login_required

bill_bp = Blueprint("bills", __name__)


@bill_bp.route("/bills/pay", methods=["POST"])
@login_required
def pay_bill():
    payload = request.get_json(silent=True) or {}
    bill_id = payload.get("bill_id")
    category = payload.get("category", "electricity")
    preview = bool(payload.get("preview", False))
    confirmed = bool(payload.get("confirmed", False))

    bill_service = current_app.extensions["bill_service"]
    user_id = session["user_id"]

    if preview:
        ok, result, status = bill_service.preview_bill(
            user_id=user_id,
            bill_id=bill_id,
            category=category,
        )
        return jsonify(result), status

    ok, result, status = bill_service.pay_bill(
        user_id=user_id,
        bill_id=bill_id,
        category=category,
        confirmed=confirmed,
    )
    return jsonify(result), status
