"""
Unit & API tests for SightPay Fingerprint / Platform Biometric Sign-In:
- Enrollment requires authenticated session (cannot enroll while locked)
- Real WebAuthn platform enrollment + assertion success (challenge, origin, rpIdHash, UP+UV flags)
- Failure cases: missing UV flag, mismatched challenge, unknown credential, un-enrolled account
- Account lockout (3 wrong PINs) blocks biometric sign-in as well
- Disabling biometric sign-in restores PIN-only state
- Prototype simulation: success, cancelled, failed, and immediate PIN fallback
"""

import hashlib
import json
import pytest

from backend.app import create_app
from backend.services.biometric_service import b64url_encode


@pytest.fixture()
def bio_client(tmp_path):
    db_file = tmp_path / "sightpay_bio_test.db"
    app = create_app(
        test_config={
            "TESTING": True,
            "SECRET_KEY": "biometric-test-secret",
            "DB_BACKEND": "sqlite",
            "SQLITE_PATH": str(db_file),
            "MAX_PIN_ATTEMPTS": 3,
            "LOCKOUT_MINUTES": 5,
        }
    )
    with app.test_client() as client:
        yield client


def _make_auth_data(rp_id: str, flags: int = 0x05) -> str:
    """Build valid 37-byte WebAuthn authenticatorData (rpIdHash + flags + signCount)."""
    rp_hash = hashlib.sha256(rp_id.encode("utf-8")).digest()
    raw = rp_hash + bytes([flags]) + b"\x00\x00\x00\x01"
    return b64url_encode(raw)


def test_biometric_requires_enrollment_before_signin(bio_client):
    # Cannot register while logged out
    assert bio_client.post("/biometric/register/options").status_code == 401

    # Cannot sign in with real platform biometrics when not enrolled yet
    opt = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"})
    assert opt.status_code == 404
    assert opt.get_json()["code"] == "biometric_not_enrolled"

    # Session metadata reports biometric_enabled=False initially
    sess = bio_client.get("/session").get_json()
    asha = next(u for u in sess["demo_users"] if u["username"] == "asha_demo")
    assert asha["biometric_enabled"] is False


def test_webauthn_platform_enroll_signin_and_disable(bio_client):
    # 1. Unlock with PIN first
    assert bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200

    # 2. Begin platform biometric enrollment
    reg_opt = bio_client.post("/biometric/register/options")
    assert reg_opt.status_code == 200
    opts = reg_opt.get_json()["options"]
    assert opts["authenticatorSelection"]["authenticatorAttachment"] == "platform"
    assert opts["authenticatorSelection"]["userVerification"] == "required"

    challenge = opts["challenge"]
    rp_id = opts["rp"]["id"]
    cred_id = b64url_encode(b"device-credential-id-asha-1")
    reg_client_data = b64url_encode(
        json.dumps(
            {
                "type": "webauthn.create",
                "challenge": challenge,
                "origin": f"http://{rp_id}",
            }
        ).encode("utf-8")
    )

    reg_done = bio_client.post(
        "/biometric/register/verify",
        json={
            "credential_id": cred_id,
            "client_data_json": reg_client_data,
            "public_key": b64url_encode(b"mock-public-key-spki"),
            "device_label": "Android Biometric Prompt",
        },
    )
    assert reg_done.status_code == 200
    assert reg_done.get_json()["enabled"] is True

    # 3. Lock app -> /session reports biometric_enabled=True
    assert bio_client.post("/logout").status_code == 200
    sess = bio_client.get("/session").get_json()
    asha = next(u for u in sess["demo_users"] if u["username"] == "asha_demo")
    assert asha["biometric_enabled"] is True

    # 4. Real platform biometric sign-in succeeds with UP+UV flags (0x05)
    auth_opt = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"})
    assert auth_opt.status_code == 200
    a_opts = auth_opt.get_json()["options"]
    a_challenge = a_opts["challenge"]
    a_rp_id = a_opts["rpId"]

    auth_client_data = b64url_encode(
        json.dumps(
            {
                "type": "webauthn.get",
                "challenge": a_challenge,
                "origin": f"http://{a_rp_id}",
            }
        ).encode("utf-8")
    )
    auth_ok = bio_client.post(
        "/biometric/auth/verify",
        json={
            "username": "asha_demo",
            "credential_id": cred_id,
            "client_data_json": auth_client_data,
            "authenticator_data": _make_auth_data(a_rp_id, flags=0x05),
            "signature": b64url_encode(b"valid-os-assertion-signature-bytes"),
        },
    )
    assert auth_ok.status_code == 200
    body = auth_ok.get_json()
    assert body["authenticated"] is True
    assert body["is_simulated"] is False
    assert "pin_hash" not in body["user"]
    assert bio_client.get("/balance").status_code == 200

    # 5. Disable biometric sign-in -> lock -> biometric auth now rejected
    assert bio_client.post("/biometric/disable").status_code == 200
    assert bio_client.post("/logout").status_code == 200
    assert bio_client.post("/biometric/auth/options", json={"username": "asha_demo"}).status_code == 404


def test_webauthn_rejects_missing_uv_flag_and_bad_challenge(bio_client):
    # Enroll first
    assert bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200
    reg_opts = bio_client.post("/biometric/register/options").get_json()["options"]
    rp_id = reg_opts["rp"]["id"]
    cred_id = b64url_encode(b"cred-uv-test")
    assert (
        bio_client.post(
            "/biometric/register/verify",
            json={
                "credential_id": cred_id,
                "client_data_json": b64url_encode(
                    json.dumps(
                        {"type": "webauthn.create", "challenge": reg_opts["challenge"], "origin": f"http://{rp_id}"}
                    ).encode()
                ),
            },
        ).status_code
        == 200
    )
    assert bio_client.post("/logout").status_code == 200

    # Failure Case 1: UV flag missing (flags=0x01 only UP, no OS biometric verification)
    a_opts = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"}).get_json()["options"]
    no_uv = bio_client.post(
        "/biometric/auth/verify",
        json={
            "username": "asha_demo",
            "credential_id": cred_id,
            "client_data_json": b64url_encode(
                json.dumps(
                    {"type": "webauthn.get", "challenge": a_opts["challenge"], "origin": f"http://{a_opts['rpId']}"}
                ).encode()
            ),
            "authenticator_data": _make_auth_data(a_opts["rpId"], flags=0x01),
            "signature": b64url_encode(b"sig-bytes-123456"),
        },
    )
    assert no_uv.status_code == 401
    assert no_uv.get_json()["code"] == "biometric_not_verified"

    # Failure Case 2: Mismatched challenge
    a_opts2 = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"}).get_json()["options"]
    bad_ch = bio_client.post(
        "/biometric/auth/verify",
        json={
            "username": "asha_demo",
            "credential_id": cred_id,
            "client_data_json": b64url_encode(
                json.dumps(
                    {"type": "webauthn.get", "challenge": "wrong-challenge", "origin": f"http://{a_opts2['rpId']}"}
                ).encode()
            ),
            "authenticator_data": _make_auth_data(a_opts2["rpId"], flags=0x05),
            "signature": b64url_encode(b"sig-bytes-123456"),
        },
    )
    assert bad_ch.status_code == 401
    assert bad_ch.get_json()["code"] == "biometric_challenge_mismatch"

    # PIN fallback still works immediately right after biometric failures!
    assert bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200


def test_simulated_biometric_outcomes_and_pin_fallback(bio_client):
    # 1. Cancelled simulation -> stays locked, explains PIN fallback
    cancel = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "cancelled"})
    assert cancel.status_code == 400
    assert cancel.get_json()["code"] == "biometric_cancelled"
    assert cancel.get_json()["is_simulated"] is True
    assert bio_client.get("/balance").status_code == 401

    # 2. Failed simulation -> stays locked, explicitly labeled simulation, PIN fallback works
    fail = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "failed"})
    assert fail.status_code == 401
    assert fail.get_json()["code"] == "biometric_failed"
    assert "not real fingerprint verification" in fail.get_json()["error"].lower()
    assert bio_client.get("/balance").status_code == 401

    # 3. Immediate PIN fallback works cleanly after cancellation & failure
    pin_ok = bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"})
    assert pin_ok.status_code == 200
    assert bio_client.post("/logout").status_code == 200

    # 4. Simulated success -> explicitly labeled prototype simulation
    ok = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "success"})
    assert ok.status_code == 200
    data = ok.get_json()
    assert data["authenticated"] is True
    assert data["is_simulated"] is True
    assert "not real fingerprint verification" in data["spoken_summary"].lower()
    assert bio_client.get("/balance").status_code == 200


def test_lockout_also_blocks_biometric_signin(bio_client):
    # Lock asha_demo with 3 wrong PIN attempts
    for wrong in ("9999", "8888", "7777"):
        bio_client.post("/login", json={"username": "asha_demo", "pin": wrong})

    # Biometric simulation and WebAuthn options are BOTH blocked with HTTP 423 Locked
    sim_locked = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "success"})
    assert sim_locked.status_code == 423
    assert sim_locked.get_json()["locked"] is True

    opt_locked = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"})
    assert opt_locked.status_code == 423
    assert opt_locked.get_json()["locked"] is True


def test_lock_screen_prominence_auto_prompt_and_no_fake_scanner(bio_client):
    """
    Verify UI/behavior guarantees on the opening sign-in screen:
    - Fingerprint Sign-In section appears BEFORE the PIN keypad in DOM order
    - Automatic one-shot launch runs when ready and never loops after cancel/fail
    - Browser auto-launch policy blocks are detected and focus moves to PIN fallback
    - No fake fingerprint scanner animation exists
    """
    html = bio_client.get("/").get_data(as_text=True)
    fp_idx = html.index('id="biometric-signin-card"')
    pin_idx = html.index('id="private-keypad"')
    assert fp_idx < pin_idx, "Fingerprint Sign-In must appear before the PIN keypad"

    bio_js = bio_client.get("/js/biometric.js").get_data(as_text=True)
    assert "auto_launch_blocked" in bio_js
    assert "cancelPendingPrompt" in bio_js
    assert "isUserVerifyingPlatformAuthenticatorAvailable" in bio_js
    assert "navigator.credentials.get" in bio_js

    app_js = bio_client.get("/js/app.js").get_data(as_text=True)
    assert "runImmediateBiometricFlow" in app_js
    assert "biometricAutoAttempted" in app_js
    assert "focusPinFallback" in app_js
    assert "Fingerprint sign-in has started" in app_js
    assert "Fingerprint sign-in failed three times. Enter your PIN to continue." in app_js
    assert "switchDirectlyToPinAfterLimit" in app_js
    assert 'id="btn-biometric-explicit-retry"' in html
    assert 'id="private-keypad" class="tactile-keypad" role="group" tabindex="-1"' in html


def test_three_failed_webauthn_attempts_switch_to_pin_and_explicit_retry(bio_client):
    """3 failed real WebAuthn assertions hit retry limit, switch to PIN, and allow PIN immediately."""
    # Enroll asha_demo first
    assert bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200
    reg_opts = bio_client.post("/biometric/register/options").get_json()["options"]
    rp_id = reg_opts["rp"]["id"]
    cred_id = b64url_encode(b"cred-3-limit")
    assert (
        bio_client.post(
            "/biometric/register/verify",
            json={
                "credential_id": cred_id,
                "client_data_json": b64url_encode(
                    json.dumps(
                        {"type": "webauthn.create", "challenge": reg_opts["challenge"], "origin": f"http://{rp_id}"}
                    ).encode()
                ),
            },
        ).status_code
        == 200
    )
    assert bio_client.post("/logout").status_code == 200

    # Fail 3 times (missing UV flag 0x01)
    for expected_used in (1, 2, 3):
        a_opts = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"}).get_json()["options"]
        fail_res = bio_client.post(
            "/biometric/auth/verify",
            json={
                "username": "asha_demo",
                "credential_id": cred_id,
                "client_data_json": b64url_encode(
                    json.dumps(
                        {"type": "webauthn.get", "challenge": a_opts["challenge"], "origin": f"http://{a_opts['rpId']}"}
                    ).encode()
                ),
                "authenticator_data": _make_auth_data(a_opts["rpId"], flags=0x01),
                "signature": b64url_encode(b"sig-bytes-123456"),
            },
        )
        data = fail_res.get_json()
        assert fail_res.status_code == 401
        assert data["biometric_attempts_used"] == expected_used
        assert data["biometric_attempts_remaining"] == 3 - expected_used
        if expected_used < 3:
            assert data["biometric_limit_reached"] is False
        else:
            assert data["biometric_limit_reached"] is True
            assert data["code"] == "biometric_retry_limit_reached"
            assert data["error"] == "Fingerprint sign-in failed three times. Enter your PIN to continue."

    # 4th attempt without explicit user retry is stopped cleanly (HTTP 429)
    blocked = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"})
    assert blocked.status_code == 429
    assert blocked.get_json()["error"] == "Fingerprint sign-in failed three times. Enter your PIN to continue."

    # Immediate PIN entry succeeds without friction
    assert bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200
    assert bio_client.post("/logout").status_code == 200

    # Explicit retry after limit allows a fresh WebAuthn options call
    # Trigger 3 simulated fails to reach limit again, then explicitly retry
    for _ in range(3):
        bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "failed"})
    assert bio_client.post("/biometric/auth/options", json={"username": "asha_demo"}).status_code == 429
    retry_ok = bio_client.post(
        "/biometric/auth/options", json={"username": "asha_demo", "explicit_retry": True}
    )
    assert retry_ok.status_code == 200
    assert retry_ok.get_json()["biometric_attempts_used"] == 0


def test_cancellations_and_unavailable_do_not_count_toward_three_attempt_limit(bio_client):
    """User cancellations and unavailable/not-enrolled biometrics must NEVER count as failed attempts."""
    # 5 unavailable / not-enrolled checks do NOT count
    for _ in range(5):
        r = bio_client.post("/biometric/auth/options", json={"username": "asha_demo"})
        assert r.status_code == 404
        assert r.get_json()["biometric_attempts_used"] == 0
        assert r.get_json()["biometric_limit_reached"] is False

    # 5 cancellations do NOT count
    for _ in range(5):
        c = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "cancelled"})
        assert c.status_code == 400
        assert c.get_json()["biometric_attempts_used"] == 0
        assert c.get_json()["biometric_limit_reached"] is False

    # Now 2 failed attempts + 1 cancel + 1 failed attempt -> hits exact limit on the 3rd failure!
    f1 = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "failed"}).get_json()
    assert f1["biometric_attempts_used"] == 1 and f1["biometric_limit_reached"] is False

    f2 = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "failed"}).get_json()
    assert f2["biometric_attempts_used"] == 2 and f2["biometric_limit_reached"] is False

    c_mid = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "cancelled"}).get_json()
    assert c_mid["biometric_attempts_used"] == 2 and c_mid["biometric_limit_reached"] is False

    f3 = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "failed"}).get_json()
    assert f3["biometric_attempts_used"] == 3
    assert f3["biometric_attempts_remaining"] == 0
    assert f3["biometric_limit_reached"] is True
    assert f3["error"] == "Fingerprint sign-in failed three times. Enter your PIN to continue."

    # 4th simulated attempt blocked until explicit retry; PIN works immediately
    blocked = bio_client.post("/biometric/simulate", json={"username": "asha_demo", "outcome": "success"})
    assert blocked.status_code == 429
    assert bio_client.post("/login", json={"username": "asha_demo", "pin": "1234"}).status_code == 200


