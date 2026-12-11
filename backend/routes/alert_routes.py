"""
Simulated trusted-contact safety alert routes.

Endpoints:
- POST /alerts  (e.g. triggered by "help me" phrase or safety event)
- GET  /alerts  (returns recent simulated alerts for the signed-in demo user)
"""

from flask import Blueprint, current_app, jsonify, request, session
from backend.routes import login_required

alert_bp = Blueprint("alerts", __name__)


@alert_bp.route("/alerts", methods=["POST"])
@login_required
def create_alert():
    payload = request.get_json(silent=True) or {}
    alert_type = payload.get("alert_type", "help_me")
    note = payload.get("note")

    alert_service = current_app.extensions["alert_service"]
    ok, result, status = alert_service.create_simulated_alert(
        user_id=session["user_id"],
        alert_type=alert_type,
        custom_note=note,
    )
    return jsonify(result), status


@alert_bp.route("/alerts", methods=["GET"])
@login_required
def list_alerts():
    repo = current_app.extensions["repo"]
    rows = repo.get_recent_alerts(session["user_id"], limit=10)
    return jsonify(
        {
            "alerts": [
                {
                    "id": r["id"],
                    "alert_type": r["alert_type"],
                    "severity": r["severity"],
                    "trusted_contact_name": r["trusted_contact_name"],
                    "message": r["message"],
                    "is_simulated": bool(r.get("is_simulated", 1)),
                    "created_at": r["created_at"].isoformat() if r.get("created_at") else None,
                }
                for r in rows
            ]
        }
    )
