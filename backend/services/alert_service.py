"""
SightPay Simulated Trusted-Contact Alert Service

IMPORTANT: All alerts created by this prototype are SIMULATED demo records only.
This service NEVER claims an alert was sent to a real person, SMS gateway, or emergency service.
"""


class AlertService:
    VALID_ALERT_TYPES = {
        "help_me": ("urgent", "User triggered the 'Help me' safety phrase"),
        "high_value_transfer": ("warning", "Simulated high-value transfer threshold reached"),
        "new_contact_large_transfer": ("warning", "Large simulated transfer to a new contact"),
    }

    def __init__(self, repo):
        self.repo = repo

    def create_simulated_alert(
        self, user_id: int, alert_type: str = "help_me", custom_note: str | None = None
    ) -> tuple[bool, dict, int]:
        if alert_type not in self.VALID_ALERT_TYPES:
            return False, {"error": "Unsupported demo alert type."}, 400

        user = self.repo.get_user_by_id(user_id)
        if not user:
            return False, {"error": "User session invalid."}, 401

        severity, default_reason = self.VALID_ALERT_TYPES[alert_type]
        reason = (custom_note or default_reason).strip()[:200]
        trusted = user["trusted_contact_name"]

        message = (
            f"DEMO SIMULATED ALERT (not sent to a real person): "
            f"In a real banking deployment, trusted contact {trusted} would be alerted — {reason}."
        )
        alert_id = self.repo.insert_alert(
            user_id=user_id,
            alert_type=alert_type,
            severity=severity,
            trusted_contact_name=trusted,
            message=message,
        )

        spoken_summary = (
            f"Demo safety alert created in the app for {trusted}. "
            f"Please note this is a simulated prototype alert and was not sent to a real person. "
            f"If you have a real emergency, please call local emergency services or a trusted person directly."
        )

        return (
            True,
            {
                "id": alert_id,
                "alert_type": alert_type,
                "severity": severity,
                "trusted_contact_name": trusted,
                "message": message,
                "is_simulated": True,
                "spoken_summary": spoken_summary,
            },
            201,
        )
