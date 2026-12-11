"""
Shared route helpers (authentication decorator and safe JSON helpers).
"""

from functools import wraps
from flask import jsonify, session


def login_required(fn):
    """Require an active authenticated SightPay session cookie."""

    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not session.get("user_id"):
            return (
                jsonify(
                    {
                        "error": "Session locked. Please unlock with your private PIN keypad first.",
                        "code": "unauthenticated",
                    }
                ),
                401,
            )
        return fn(*args, **kwargs)

    return wrapper
