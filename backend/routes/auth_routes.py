"""
Authentication, custom PIN setup, session, lock, and guided demo routes.

Endpoints:
- POST /login
- POST /logout
- POST /pin/set
- GET  /session
- POST /demo/start
- POST /demo/reset
"""

from pathlib import Path
from flask import Blueprint, current_app, jsonify, request, session
from backend.services.auth_service import sanitize_user

auth_bp = Blueprint("auth", __name__)


def _safety_config_payload() -> dict:
    cfg = current_app.config
    return {
        "daily_spending_limit": float(cfg["DAILY_SPENDING_LIMIT"]),
        "high_value_alert_threshold": float(cfg["HIGH_VALUE_ALERT_THRESHOLD"]),
        "new_contact_large_threshold": float(cfg["NEW_CONTACT_LARGE_THRESHOLD"]),
        "confirmation_timeout_seconds": int(cfg["CONFIRMATION_TIMEOUT_SECONDS"]),
        "max_pin_attempts": int(cfg["MAX_PIN_ATTEMPTS"]),
        "lockout_minutes": int(cfg["LOCKOUT_MINUTES"]),
    }


@auth_bp.route("/session", methods=["GET"])
def get_session_state():
    repo = current_app.extensions["repo"]
    demo_users = repo.list_demo_users()

    user_id = session.get("user_id")
    current_user = None
    if user_id:
        user_row = repo.get_user_by_id(user_id)
        if user_row:
            current_user = sanitize_user(user_row)
        else:
            session.clear()

    return jsonify(
        {
            "authenticated": current_user is not None,
            "user": current_user,
            "demo_walkthrough": bool(session.get("demo_walkthrough", False)),
            "demo_users": demo_users,
            "safety": _safety_config_payload(),
            "prototype_notice": (
                "SightPay is an educational voice-first banking prototype using simulated local data."
            ),
        }
    )


@auth_bp.route("/pin/set", methods=["POST"])
def set_custom_pin():
    """Set a custom 4-6 digit PIN (stored strictly as a bcrypt hash)."""
    if "pin" in request.args or "new_pin" in request.args:
        return jsonify({"error": "PIN digits must never be sent in URLs."}), 400

    payload = request.get_json(silent=True) or {}
    username = payload.get("username") or session.get("username") or "asha_demo"
    new_pin = payload.get("pin") or payload.get("new_pin") or ""

    auth_service = current_app.extensions["auth_service"]
    ok, result, status = auth_service.set_custom_pin(
        username=username,
        new_pin=new_pin,
        ip_address=request.remote_addr,
    )
    return jsonify(result), status


@auth_bp.route("/login", methods=["POST"])
def login():
    if "pin" in request.args:
        return (
            jsonify(
                {
                    "error": "PIN digits must never be sent in URLs.",
                    "code": "pin_in_url_forbidden",
                }
            ),
            400,
        )

    payload = request.get_json(silent=True) or {}
    username = payload.get("username", "")
    pin = payload.get("pin", "")

    auth_service = current_app.extensions["auth_service"]
    ok, result, status = auth_service.authenticate(
        username=username,
        pin=pin,
        ip_address=request.remote_addr,
    )
    if not ok:
        return jsonify(result), status

    # Strictly non-persistent browser session cookie (re-requires PIN whenever app is reopened)
    session.clear()
    session.permanent = False
    session["user_id"] = result["user"]["id"]
    session["username"] = result["user"]["username"]
    session["demo_walkthrough"] = False

    return jsonify(
        {
            "authenticated": True,
            "user": result["user"],
            "safety": _safety_config_payload(),
            "spoken_summary": (
                f"Welcome back, {result['user']['full_name']}. SightPay is unlocked. "
                f"Use a 2-finger tap anywhere, shake your phone, or tap the Voice orb to speak."
            ),
        }
    )


@auth_bp.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify(
        {
            "authenticated": False,
            "locked": True,
            "spoken_summary": (
                "SightPay is locked. Touch any number on the screen to hear it, and long press to enter your PIN."
            ),
        }
    )


@auth_bp.route("/demo/start", methods=["POST"])
def start_demo_walkthrough():
    payload = request.get_json(silent=True) or {}
    should_reset = payload.get("reset", True)
    repo = current_app.extensions["repo"]

    if should_reset:
        seed_path = Path(current_app.config["BASE_DIR"]) / "database" / "seed.sql"
        repo.reset_demo_data(seed_path, current_app.config["MYSQL_DATABASE"])

    demo_user = repo.get_user_by_username("asha_demo")
    if not demo_user or not demo_user.get("is_demo"):
        return jsonify({"error": "Fictional demo user is not available."}), 404

    session.clear()
    session.permanent = False
    session["user_id"] = demo_user["id"]
    session["username"] = demo_user["username"]
    session["demo_walkthrough"] = True

    repo.record_login_attempt(
        user_id=demo_user["id"],
        username=demo_user["username"],
        success=True,
        ip_address=request.remote_addr,
        note="Guided demo session started",
    )

    safe_user = sanitize_user(demo_user)
    return jsonify(
        {
            "authenticated": True,
            "demo_walkthrough": True,
            "user": safe_user,
            "safety": _safety_config_payload(),
            "spoken_summary": (
                "Demo session started for Asha Rao. Try saying 'pay money to Steve', "
                "'check balance', 'history', or 'turn on camera to scan any UPI'."
            ),
        }
    )


@auth_bp.route("/demo/reset", methods=["POST"])
def reset_demo_data():
    repo = current_app.extensions["repo"]
    seed_path = Path(current_app.config["BASE_DIR"]) / "database" / "seed.sql"
    repo.reset_demo_data(seed_path, current_app.config["MYSQL_DATABASE"])
    session.clear()
    return jsonify(
        {
            "status": "reset",
            "spoken_summary": "Demo data has been reset and SightPay is locked.",
        }
    )
