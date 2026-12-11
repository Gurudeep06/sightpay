"""
Platform Biometric (WebAuthn) & Prototype Simulation Routes.

Endpoints:
- GET  /biometric/status            (authenticated user's biometric enrollment state)
- POST /biometric/register/options  (authenticated: start OS WebAuthn enrollment)
- POST /biometric/register/verify   (authenticated: complete OS WebAuthn enrollment)
- POST /biometric/disable           (authenticated: disable biometric sign-in)
- POST /biometric/auth/options      (public: start OS WebAuthn sign-in challenge)
- POST /biometric/auth/verify       (public: verify OS WebAuthn assertion & open session)
- POST /biometric/simulate          (prototype-only clearly labeled biometric simulation)
"""

from flask import Blueprint, current_app, jsonify, request, session
from backend.routes import login_required
from backend.routes.auth_routes import _safety_config_payload

biometric_bp = Blueprint("biometric", __name__)

MAX_BIOMETRIC_FAILURES = 3
LIMIT_REACHED_MESSAGE = "Fingerprint sign-in failed three times. Enter your PIN to continue."


def _get_rp_id() -> str:
    host = (request.host or "localhost").split(":")[0].strip().lower()
    return host or "localhost"


def _get_bio_failures(username: str) -> int:
    counts = session.get("biometric_failures") or {}
    return int(counts.get(username, 0) or 0)


def _set_bio_failures(username: str, count: int) -> None:
    counts = dict(session.get("biometric_failures") or {})
    counts[username] = max(0, int(count))
    session["biometric_failures"] = counts


def _record_bio_failure(username: str) -> tuple[int, int, bool]:
    used = _get_bio_failures(username) + 1
    _set_bio_failures(username, used)
    remaining = max(0, MAX_BIOMETRIC_FAILURES - used)
    limit_reached = used >= MAX_BIOMETRIC_FAILURES
    return used, remaining, limit_reached


def _clear_bio_failures(username: str) -> None:
    counts = dict(session.get("biometric_failures") or {})
    counts.pop(username, None)
    session["biometric_failures"] = counts


@biometric_bp.route("/biometric/status", methods=["GET"])
@login_required
def biometric_status():
    repo = current_app.extensions["repo"]
    creds = repo.get_enabled_biometric_credentials(session["user_id"])
    return jsonify(
        {
            "enrolled": len(creds) > 0,
            "count": len(creds),
            "devices": [
                {
                    "device_label": c["device_label"],
                    "created_at": c["created_at"].isoformat() if c.get("created_at") else None,
                    "last_used_at": c["last_used_at"].isoformat() if c.get("last_used_at") else None,
                }
                for c in creds
            ],
        }
    )


@biometric_bp.route("/biometric/register/options", methods=["POST"])
@login_required
def register_options():
    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.begin_registration(
        user_id=session["user_id"],
        rp_id=_get_rp_id(),
    )
    if not ok:
        return jsonify(result), status

    session["webauthn_reg_challenge"] = result["challenge"]
    return jsonify({"options": result["options"]}), 200


@biometric_bp.route("/biometric/register/verify", methods=["POST"])
@login_required
def register_verify():
    expected_challenge = session.pop("webauthn_reg_challenge", None)
    payload = request.get_json(silent=True) or {}

    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.finish_registration(
        user_id=session["user_id"],
        expected_challenge=expected_challenge or "",
        rp_id=_get_rp_id(),
        credential_id=payload.get("credential_id", ""),
        client_data_b64=payload.get("client_data_json", ""),
        public_key_b64=payload.get("public_key"),
        device_label=payload.get("device_label", "Device Biometric Authenticator"),
        ip_address=request.remote_addr,
    )
    return jsonify(result), status


@biometric_bp.route("/biometric/disable", methods=["POST"])
@login_required
def disable_biometric():
    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.disable_biometric(
        user_id=session["user_id"],
        ip_address=request.remote_addr,
    )
    return jsonify(result), status


@biometric_bp.route("/biometric/auth/options", methods=["POST"])
def auth_options():
    payload = request.get_json(silent=True) or {}
    username = (payload.get("username") or "").strip()
    explicit_retry = bool(payload.get("explicit_retry", False))

    if explicit_retry and username:
        _clear_bio_failures(username)

    if username and _get_bio_failures(username) >= MAX_BIOMETRIC_FAILURES:
        return (
            jsonify(
                {
                    "error": LIMIT_REACHED_MESSAGE,
                    "code": "biometric_retry_limit_reached",
                    "biometric_attempts_used": MAX_BIOMETRIC_FAILURES,
                    "biometric_attempts_remaining": 0,
                    "biometric_limit_reached": True,
                }
            ),
            429,
        )

    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.begin_authentication(
        username=username,
        rp_id=_get_rp_id(),
    )
    if not ok:
        # Unavailable / not-enrolled does NOT count as a failed fingerprint attempt
        result["biometric_attempts_used"] = _get_bio_failures(username)
        result["biometric_attempts_remaining"] = max(
            0, MAX_BIOMETRIC_FAILURES - _get_bio_failures(username)
        )
        result["biometric_limit_reached"] = False
        return jsonify(result), status

    session["webauthn_auth_challenge"] = result["challenge"]
    session["webauthn_auth_username"] = username
    return (
        jsonify(
            {
                "options": result["options"],
                "biometric_attempts_used": _get_bio_failures(username),
                "biometric_attempts_remaining": max(
                    0, MAX_BIOMETRIC_FAILURES - _get_bio_failures(username)
                ),
            }
        ),
        200,
    )


@biometric_bp.route("/biometric/auth/verify", methods=["POST"])
def auth_verify():
    expected_challenge = session.pop("webauthn_auth_challenge", None)
    expected_username = session.pop("webauthn_auth_username", None)
    payload = request.get_json(silent=True) or {}
    username = (payload.get("username") or expected_username or "").strip()

    if username and _get_bio_failures(username) >= MAX_BIOMETRIC_FAILURES:
        return (
            jsonify(
                {
                    "error": LIMIT_REACHED_MESSAGE,
                    "code": "biometric_retry_limit_reached",
                    "biometric_attempts_used": MAX_BIOMETRIC_FAILURES,
                    "biometric_attempts_remaining": 0,
                    "biometric_limit_reached": True,
                }
            ),
            429,
        )

    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.finish_authentication(
        username=username,
        expected_challenge=expected_challenge or "",
        rp_id=_get_rp_id(),
        credential_id=payload.get("credential_id", ""),
        client_data_b64=payload.get("client_data_json", ""),
        authenticator_data_b64=payload.get("authenticator_data", ""),
        signature_b64=payload.get("signature", ""),
        ip_address=request.remote_addr,
    )
    if not ok:
        # Count authentication verification failure (do NOT count account lockout separately)
        if status != 423 and username:
            used, remaining, limit_reached = _record_bio_failure(username)
            result["biometric_attempts_used"] = used
            result["biometric_attempts_remaining"] = remaining
            result["biometric_limit_reached"] = limit_reached
            if limit_reached:
                result["code"] = "biometric_retry_limit_reached"
                result["error"] = LIMIT_REACHED_MESSAGE
        return jsonify(result), status

    session.clear()
    session.permanent = False
    session["user_id"] = result["user"]["id"]
    session["username"] = result["user"]["username"]
    session["demo_walkthrough"] = False

    return jsonify(
        {
            "authenticated": True,
            "auth_method": "platform_biometric",
            "is_simulated": False,
            "user": result["user"],
            "safety": _safety_config_payload(),
            "spoken_summary": (
                f"Fingerprint sign-in succeeded. Welcome back, {result['user']['full_name']}. "
                f"Use a 2-finger tap anywhere, shake your phone, or tap the Voice orb to speak."
            ),
        }
    )


@biometric_bp.route("/biometric/simulate", methods=["POST"])
def simulate_biometric():
    """
    Prototype-only fallback simulation when the device/browser does not support
    a real platform biometric authenticator. Clearly labeled; NOT real fingerprint verification.
    Enforces the same 3-failed-attempt limit (cancellations do NOT count).
    """
    payload = request.get_json(silent=True) or {}
    username = (payload.get("username") or "").strip()
    outcome = (payload.get("outcome") or "success").strip().lower()
    explicit_retry = bool(payload.get("explicit_retry", False))

    if explicit_retry and username:
        _clear_bio_failures(username)

    if username and outcome != "cancelled" and _get_bio_failures(username) >= MAX_BIOMETRIC_FAILURES:
        return (
            jsonify(
                {
                    "error": LIMIT_REACHED_MESSAGE,
                    "code": "biometric_retry_limit_reached",
                    "biometric_attempts_used": MAX_BIOMETRIC_FAILURES,
                    "biometric_attempts_remaining": 0,
                    "biometric_limit_reached": True,
                    "is_simulated": True,
                }
            ),
            429,
        )

    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.simulate_biometric_signin(
        username=username,
        outcome=outcome,
        ip_address=request.remote_addr,
    )
    if not ok:
        if outcome == "failed" and status != 423 and username:
            used, remaining, limit_reached = _record_bio_failure(username)
            result["biometric_attempts_used"] = used
            result["biometric_attempts_remaining"] = remaining
            result["biometric_limit_reached"] = limit_reached
            if limit_reached:
                result["code"] = "biometric_retry_limit_reached"
                result["error"] = LIMIT_REACHED_MESSAGE
        else:
            # User cancellation does NOT count as a failed attempt
            used = _get_bio_failures(username)
            result["biometric_attempts_used"] = used
            result["biometric_attempts_remaining"] = max(0, MAX_BIOMETRIC_FAILURES - used)
            result["biometric_limit_reached"] = used >= MAX_BIOMETRIC_FAILURES
        return jsonify(result), status

    session.clear()
    session.permanent = False
    session["user_id"] = result["user"]["id"]
    session["username"] = result["user"]["username"]
    session["demo_walkthrough"] = False

    return jsonify(
        {
            "authenticated": True,
            "auth_method": "simulated_biometric_demo",
            "is_simulated": True,
            "user": result["user"],
            "safety": _safety_config_payload(),
            "spoken_summary": (
                f"Simulated biometric sign-in complete. Note: this was a prototype demo simulation, "
                f"not real fingerprint verification. Welcome back, {result['user']['full_name']}."
            ),
        }
    )
