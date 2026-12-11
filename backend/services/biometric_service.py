"""
SightPay Platform Biometric (WebAuthn) & Prototype Simulation Service

SECURITY & PRIVACY PRINCIPLES:
- SightPay NEVER scans, captures, transmits, or stores fingerprint images.
- Real biometric sign-in delegates verification to the device/OS secure hardware
  via the WebAuthn Platform Authenticator API (Android BiometricPrompt,
  Windows Hello, Apple Touch ID / Face ID) with `userVerification: "required"`.
- Validates one-time cryptographic challenges, WebAuthn clientDataJSON type/origin,
  rpIdHash, User Present (UP) & User Verified (UV) flags, and account lockout state.
- For devices/browsers lacking a platform biometric authenticator, provides a clearly
  labeled PROTOTYPE SIMULATION that explicitly states it is NOT real fingerprint verification.
"""

import base64
from datetime import datetime
import hashlib
import json
import secrets
from urllib.parse import urlparse

from backend.services.auth_service import sanitize_user


def b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def b64url_decode(encoded: str) -> bytes:
    cleaned = str(encoded or "").strip()
    padding = "=" * (-len(cleaned) % 4)
    return base64.urlsafe_b64decode(cleaned + padding)


class BiometricService:
    def __init__(self, repo):
        self.repo = repo

    @staticmethod
    def _check_lockout(user: dict) -> tuple[bool, dict | None]:
        now = datetime.now()
        locked_until = user.get("locked_until")
        if locked_until and locked_until > now:
            remaining_seconds = max(1, int((locked_until - now).total_seconds()))
            remaining_minutes = (remaining_seconds + 59) // 60
            return (
                True,
                {
                    "error": (
                        f"This demo account is locked for safety. "
                        f"Try again in {remaining_minutes} minute(s)."
                    ),
                    "locked": True,
                    "retry_after_seconds": remaining_seconds,
                },
            )
        return False, None

    @staticmethod
    def _origin_matches_rp(origin: str, rp_id: str) -> bool:
        try:
            parsed = urlparse(origin)
            host = (parsed.hostname or "").lower()
            return host == rp_id.lower()
        except ValueError:
            return False

    # --- Enrollment (Requires Authenticated Session) ---

    def begin_registration(self, user_id: int, rp_id: str) -> tuple[bool, dict, int]:
        user = self.repo.get_user_by_id(user_id)
        if not user:
            return False, {"error": "User session invalid."}, 401

        challenge = b64url_encode(secrets.token_bytes(32))
        existing = self.repo.get_enabled_biometric_credentials(user_id)

        options = {
            "challenge": challenge,
            "rp": {"name": "SightPay Accessible Banking", "id": rp_id},
            "user": {
                "id": b64url_encode(f"sightpay-user-{user['id']}".encode("utf-8")),
                "name": user["username"],
                "displayName": user["full_name"],
            },
            "pubKeyCredParams": [
                {"type": "public-key", "alg": -7},   # ES256
                {"type": "public-key", "alg": -257}, # RS256
            ],
            "authenticatorSelection": {
                "authenticatorAttachment": "platform",
                "userVerification": "required",
                "residentKey": "preferred",
            },
            "timeout": 60000,
            "attestation": "none",
            "excludeCredentials": [
                {"type": "public-key", "id": c["credential_id"]}
                for c in existing
            ],
        }
        return True, {"options": options, "challenge": challenge}, 200

    def finish_registration(
        self,
        user_id: int,
        expected_challenge: str,
        rp_id: str,
        credential_id: str,
        client_data_b64: str,
        public_key_b64: str | None = None,
        device_label: str = "Device Biometric Authenticator",
        ip_address: str | None = None,
    ) -> tuple[bool, dict, int]:
        user = self.repo.get_user_by_id(user_id)
        if not user:
            return False, {"error": "User session invalid."}, 401

        if not expected_challenge or not credential_id or not client_data_b64:
            return False, {"error": "Incomplete biometric registration data."}, 400

        try:
            client_data = json.loads(b64url_decode(client_data_b64).decode("utf-8"))
        except Exception:
            return False, {"error": "Invalid WebAuthn client data."}, 400

        if client_data.get("type") != "webauthn.create":
            return False, {"error": "Unexpected WebAuthn ceremony type."}, 400

        if not secrets.compare_digest(
            str(client_data.get("challenge", "")), str(expected_challenge)
        ):
            return False, {"error": "Biometric registration challenge mismatch."}, 400

        if not self._origin_matches_rp(str(client_data.get("origin", "")), rp_id):
            return False, {"error": "Biometric registration origin mismatch."}, 400

        self.repo.upsert_biometric_credential(
            user_id=user["id"],
            credential_id=credential_id.strip(),
            public_key_b64=(public_key_b64 or "").strip() or None,
            device_label=device_label or "Device Biometric Authenticator",
        )
        self.repo.record_login_attempt(
            user_id=user["id"],
            username=user["username"],
            success=True,
            ip_address=ip_address,
            note="Platform biometric sign-in enrolled (WebAuthn public credential only)",
        )

        return (
            True,
            {
                "enabled": True,
                "user": sanitize_user(user),
                "spoken_summary": (
                    f"Fingerprint sign-in is now enabled for {user['full_name']} on this device. "
                    f"Your PIN remains available anytime as a fallback."
                ),
            },
            200,
        )

    def disable_biometric(self, user_id: int, ip_address: str | None = None) -> tuple[bool, dict, int]:
        user = self.repo.get_user_by_id(user_id)
        if not user:
            return False, {"error": "User session invalid."}, 401

        self.repo.disable_biometric_credentials(user_id)
        self.repo.record_login_attempt(
            user_id=user["id"],
            username=user["username"],
            success=True,
            ip_address=ip_address,
            note="Platform biometric sign-in disabled",
        )
        return (
            True,
            {
                "enabled": False,
                "spoken_summary": (
                    "Fingerprint sign-in has been turned off for this account. "
                    "Use your 4-digit PIN to sign in."
                ),
            },
            200,
        )

    # --- Real Platform Biometric Sign-In (WebAuthn Assertion) ---

    def begin_authentication(self, username: str, rp_id: str) -> tuple[bool, dict, int]:
        clean_username = (username or "").strip()
        user = self.repo.get_user_by_username(clean_username)
        if not user:
            return False, {"error": "Demo account not found."}, 404

        is_locked, lock_payload = self._check_lockout(user)
        if is_locked:
            return False, lock_payload, 423

        creds = self.repo.get_enabled_biometric_credentials(user["id"])
        if not creds:
            return (
                False,
                {
                    "error": (
                        "Fingerprint sign-in is not enrolled or enabled for this account yet. "
                        "Sign in with your PIN first, then enable Fingerprint Sign-In in More Options."
                    ),
                    "code": "biometric_not_enrolled",
                },
                404,
            )

        challenge = b64url_encode(secrets.token_bytes(32))
        options = {
            "challenge": challenge,
            "rpId": rp_id,
            "userVerification": "required",
            "timeout": 60000,
            "allowCredentials": [
                {
                    "type": "public-key",
                    "id": c["credential_id"],
                    "transports": ["internal"],
                }
                for c in creds
            ],
        }
        return True, {"options": options, "challenge": challenge, "user_id": user["id"]}, 200

    def finish_authentication(
        self,
        username: str,
        expected_challenge: str,
        rp_id: str,
        credential_id: str,
        client_data_b64: str,
        authenticator_data_b64: str,
        signature_b64: str,
        ip_address: str | None = None,
    ) -> tuple[bool, dict, int]:
        clean_username = (username or "").strip()
        user = self.repo.get_user_by_username(clean_username)
        if not user:
            return False, {"error": "Demo account not found."}, 404

        is_locked, lock_payload = self._check_lockout(user)
        if is_locked:
            return False, lock_payload, 423

        if (
            not expected_challenge
            or not credential_id
            or not client_data_b64
            or not authenticator_data_b64
            or not signature_b64
        ):
            return (
                False,
                {
                    "error": "Fingerprint verification did not complete. Please enter your 4-digit PIN instead.",
                    "code": "biometric_incomplete",
                },
                400,
            )

        cred = self.repo.find_biometric_credential(user["id"], credential_id.strip())
        if not cred:
            self.repo.record_login_attempt(
                user_id=user["id"],
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="Biometric sign-in rejected: unrecognized or disabled credential",
            )
            return (
                False,
                {
                    "error": "This device fingerprint is not linked to the selected account. Please sign in with your PIN.",
                    "code": "biometric_unknown_credential",
                },
                401,
            )

        try:
            client_data = json.loads(b64url_decode(client_data_b64).decode("utf-8"))
            auth_data = b64url_decode(authenticator_data_b64)
            sig_bytes = b64url_decode(signature_b64)
        except Exception:
            return (
                False,
                {
                    "error": "Biometric verification data was invalid. Please sign in with your PIN.",
                    "code": "biometric_invalid_payload",
                },
                400,
            )

        if client_data.get("type") != "webauthn.get":
            return False, {"error": "Unexpected WebAuthn assertion type."}, 400

        if not secrets.compare_digest(
            str(client_data.get("challenge", "")), str(expected_challenge)
        ):
            return (
                False,
                {
                    "error": "Biometric sign-in challenge expired or mismatched. Try again or use your PIN.",
                    "code": "biometric_challenge_mismatch",
                },
                401,
            )

        if not self._origin_matches_rp(str(client_data.get("origin", "")), rp_id):
            return False, {"error": "Biometric origin mismatch."}, 401

        # Verify WebAuthn authenticatorData structure (>=37 bytes), rpIdHash, UP (0x01) & UV (0x04)
        if len(auth_data) < 37 or len(sig_bytes) < 8:
            return (
                False,
                {
                    "error": "Device biometric assertion was incomplete. Please sign in with your PIN.",
                    "code": "biometric_invalid_assertion",
                },
                401,
            )

        expected_rp_hash = hashlib.sha256(rp_id.encode("utf-8")).digest()
        if not secrets.compare_digest(auth_data[:32], expected_rp_hash):
            return False, {"error": "Biometric RP ID verification failed."}, 401

        flags = auth_data[32]
        user_present = bool(flags & 0x01)
        user_verified = bool(flags & 0x04)
        if not (user_present and user_verified):
            self.repo.record_login_attempt(
                user_id=user["id"],
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="Biometric sign-in rejected: OS user verification flag not set",
            )
            return (
                False,
                {
                    "error": "Device did not confirm biometric verification. Please try again or enter your PIN.",
                    "code": "biometric_not_verified",
                },
                401,
            )

        self.repo.touch_biometric_credential(cred["id"])
        self.repo.reset_login_failures(user["id"])
        self.repo.record_login_attempt(
            user_id=user["id"],
            username=clean_username,
            success=True,
            ip_address=ip_address,
            note="WebAuthn platform biometric sign-in succeeded",
        )
        return (
            True,
            {
                "user": sanitize_user(user),
                "auth_method": "platform_biometric",
                "is_simulated": False,
            },
            200,
        )

    # --- Prototype Simulation Fallback (Explicitly Labeled; NOT Real Fingerprint Verification) ---

    def simulate_biometric_signin(
        self, username: str, outcome: str = "success", ip_address: str | None = None
    ) -> tuple[bool, dict, int]:
        """
        Prototype-only simulation when a real device/OS biometric prompt is unavailable.
        Explicitly labeled as a simulation — NEVER described as real fingerprint verification.
        """
        clean_username = (username or "").strip()
        user = self.repo.get_user_by_username(clean_username)
        if not user or not user.get("is_demo"):
            return False, {"error": "Fictional demo account not found."}, 404

        is_locked, lock_payload = self._check_lockout(user)
        if is_locked:
            return False, lock_payload, 423

        clean_outcome = (outcome or "success").strip().lower()
        if clean_outcome == "cancelled":
            self.repo.record_login_attempt(
                user_id=user["id"],
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="PROTOTYPE SIMULATION: biometric sign-in cancelled by user",
            )
            return (
                False,
                {
                    "error": (
                        "Simulated biometric sign-in was cancelled. "
                        "You can try again or enter your 4-digit PIN using the keypad below."
                    ),
                    "code": "biometric_cancelled",
                    "is_simulated": True,
                },
                400,
            )

        if clean_outcome == "failed":
            self.repo.record_login_attempt(
                user_id=user["id"],
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="PROTOTYPE SIMULATION: biometric match failed",
            )
            return (
                False,
                {
                    "error": (
                        "Simulated biometric check failed (demo simulation — not real fingerprint verification). "
                        "Please enter your 4-digit PIN using the keypad below."
                    ),
                    "code": "biometric_failed",
                    "is_simulated": True,
                },
                401,
            )

        if clean_outcome != "success":
            return False, {"error": "Invalid simulation outcome."}, 400

        self.repo.record_login_attempt(
            user_id=user["id"],
            username=clean_username,
            success=True,
            ip_address=ip_address,
            note="PROTOTYPE SIMULATION: demo biometric sign-in succeeded (NOT real fingerprint verification)",
        )
        return (
            True,
            {
                "user": sanitize_user(user),
                "auth_method": "simulated_biometric_demo",
                "is_simulated": True,
            },
            200,
        )
