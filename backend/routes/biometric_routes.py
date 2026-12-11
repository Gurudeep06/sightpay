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


def _get_rp_id() -> str:
    host = (request.host or "localhost").split(":")[0].strip().lower()
    return host or "localhost"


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
    username = payload.get("username", "")

    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.begin_authentication(
        username=username,
        rp_id=_get_rp_id(),
    )
    if not ok:
        return jsonify(result), status

    session["webauthn_auth_challenge"] = result["challenge"]
    session["webauthn_auth_username"] = username.strip()
    return jsonify({"options": result["options"]}), 200


@biometric_bp.route("/biometric/auth/verify", methods=["POST"])
def auth_verify():
    expected_challenge = session.pop("webauthn_auth_challenge", None)
    expected_username = session.pop("webauthn_auth_username", None)
    payload = request.get_json(silent=True) or {}
    username = (payload.get("username") or expected_username or "").strip()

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
    """
    payload = request.get_json(silent=True) or {}
    username = payload.get("username", "")
    outcome = payload.get("outcome", "success")

    bio_service = current_app.extensions["biometric_service"]
    ok, result, status = bio_service.simulate_biometric_signin(
        username=username,
        outcome=outcome,
        ip_address=request.remote_addr,
    )
    if not ok:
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
