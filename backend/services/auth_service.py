"""
SightPay Authentication, Custom PIN Setup & Lockout Service

- Verifies PINs strictly via bcrypt (never stores or logs plaintext PINs).
- Allows users to set their own custom 4-6 digit PIN (stored as a bcrypt hash).
- Enforces 5-minute lockout after 3 consecutive failed attempts.
"""

from datetime import datetime, timedelta
import re
import bcrypt


PIN_PATTERN = re.compile(r"^\d{4,6}$")


def sanitize_user(user: dict) -> dict:
    """Strip sensitive fields (like pin_hash) before returning user info to API callers."""
    return {
        "id": user["id"],
        "username": user["username"],
        "full_name": user["full_name"],
        "upi_id": user.get("upi_id", ""),
        "preferred_language": user.get("preferred_language", "en"),
        "trusted_contact_name": user.get("trusted_contact_name", ""),
        "trusted_contact_relation": user.get("trusted_contact_relation", ""),
        "is_demo": bool(user.get("is_demo", 1)),
    }


class AuthService:
    def __init__(self, repo, max_attempts: int = 3, lockout_minutes: int = 5):
        self.repo = repo
        self.max_attempts = max_attempts
        self.lockout_minutes = lockout_minutes

    def set_custom_pin(
        self, username: str, new_pin: str, ip_address: str | None = None
    ) -> tuple[bool, dict, int]:
        """
        Allow setting a custom 4-6 digit demo PIN (hashed with bcrypt).
        Never logs or echoes the PIN digits.
        """
        clean_username = (username or "").strip()
        clean_pin = str(new_pin or "").strip()

        if not clean_username:
            return False, {"error": "Please select an account first."}, 400
        if not PIN_PATTERN.match(clean_pin):
            return False, {"error": "Your custom PIN must be 4 to 6 numeric digits."}, 400

        user = self.repo.get_user_by_username(clean_username)
        if not user:
            return False, {"error": "Account not found."}, 404

        new_hash = bcrypt.hashpw(clean_pin.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode(
            "utf-8"
        )
        self.repo.update_user_pin_hash(user["id"], new_hash)
        self.repo.record_login_attempt(
            user_id=user["id"],
            username=clean_username,
            success=True,
            ip_address=ip_address,
            note="Custom PIN updated (stored as bcrypt hash)",
        )
        return (
            True,
            {
                "updated": True,
                "user": sanitize_user(user),
                "spoken_summary": (
                    f"Your new custom PIN for {user['full_name']} has been saved securely. "
                    f"You can now enter your new PIN to log in."
                ),
            },
            200,
        )

    def authenticate(
        self, username: str, pin: str, ip_address: str | None = None
    ) -> tuple[bool, dict, int]:
        """
        Verify username + numeric PIN using bcrypt.
        Returns (ok, payload, http_status).
        IMPORTANT: Never logs or echoes PIN digits.
        """
        clean_username = (username or "").strip()
        clean_pin = str(pin or "").strip()

        if not clean_username:
            return False, {"error": "Please select a demo account before signing in."}, 400

        if not PIN_PATTERN.match(clean_pin):
            return (
                False,
                {"error": "Enter a 4 to 6 digit PIN using the keypad."},
                400,
            )

        user = self.repo.get_user_by_username(clean_username)
        if not user:
            self.repo.record_login_attempt(
                user_id=None,
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="Unknown username",
            )
            return False, {"error": "Invalid demo account or PIN."}, 401

        now = datetime.now()
        locked_until = user.get("locked_until")
        if locked_until and locked_until > now:
            remaining_seconds = max(1, int((locked_until - now).total_seconds()))
            remaining_minutes = (remaining_seconds + 59) // 60
            self.repo.record_login_attempt(
                user_id=user["id"],
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="Blocked: account currently locked",
            )
            return (
                False,
                {
                    "error": (
                        f"This demo account is locked for safety. "
                        f"Try again in {remaining_minutes} minute(s) ({remaining_seconds} seconds)."
                    ),
                    "locked": True,
                    "retry_after_seconds": remaining_seconds,
                },
                423,
            )

        pin_matches = False
        try:
            pin_matches = bcrypt.checkpw(
                clean_pin.encode("utf-8"), user["pin_hash"].encode("utf-8")
            )
        except ValueError:
            pin_matches = False

        if not pin_matches:
            prior_failures = (
                0
                if (locked_until and locked_until <= now)
                else int(user["failed_attempts"] or 0)
            )
            new_failures = prior_failures + 1
            new_locked_until = None
            locked_now = False

            if new_failures >= self.max_attempts:
                new_locked_until = now + timedelta(minutes=self.lockout_minutes)
                locked_now = True

            self.repo.update_login_failure(user["id"], new_failures, new_locked_until)
            self.repo.record_login_attempt(
                user_id=user["id"],
                username=clean_username,
                success=False,
                ip_address=ip_address,
                note="Account locked after max failed PIN attempts"
                if locked_now
                else f"Incorrect PIN (attempt {new_failures} of {self.max_attempts})",
            )

            if locked_now:
                self.repo.insert_alert(
                    user_id=user["id"],
                    alert_type="account_locked",
                    severity="urgent",
                    trusted_contact_name=user["trusted_contact_name"],
                    message=(
                        f"DEMO SIMULATED ALERT (not sent to a real person): "
                        f"{user['full_name']}'s demo account was locked for {self.lockout_minutes} minutes "
                        f"after {self.max_attempts} consecutive incorrect PIN attempts."
                    ),
                )
                return (
                    False,
                    {
                        "error": (
                            f"Incorrect PIN {self.max_attempts} times in a row. "
                            f"Demo account locked for {self.lockout_minutes} minutes for safety."
                        ),
                        "locked": True,
                        "retry_after_seconds": self.lockout_minutes * 60,
                        "attempts_remaining": 0,
                    },
                    423,
                )

            remaining = self.max_attempts - new_failures
            return (
                False,
                {
                    "error": (
                        f"Incorrect PIN. {remaining} attempt(s) remaining before a "
                        f"{self.lockout_minutes}-minute safety lock."
                    ),
                    "locked": False,
                    "attempts_remaining": remaining,
                },
                401,
            )

        self.repo.reset_login_failures(user["id"])
        self.repo.record_login_attempt(
            user_id=user["id"],
            username=clean_username,
            success=True,
            ip_address=ip_address,
            note="PIN sign-in succeeded",
        )
        return True, {"user": sanitize_user(user)}, 200
