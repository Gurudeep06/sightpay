"""
SightPay Backend Configuration

Loads local prototype settings from environment variables / .env file.
"""

import os
import secrets
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


class Config:
    # Flask session security
    SECRET_KEY = os.getenv("SECRET_KEY") or secrets.token_hex(32)
    SESSION_COOKIE_NAME = "sightpay_session"
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = os.getenv("SESSION_COOKIE_SAMESITE", "Lax")
    # Local HTTP development requires False; set True behind HTTPS in deployment
    SESSION_COOKIE_SECURE = _parse_bool(os.getenv("SESSION_COOKIE_SECURE"), default=False)
    PERMANENT_SESSION_LIFETIME = timedelta(
        minutes=int(os.getenv("SESSION_LIFETIME_MINUTES", "30"))
    )

    # Database backend: 'mysql' (default local) or 'sqlite' (1-click free cloud deploy)
    DB_BACKEND = os.getenv("DB_BACKEND", "mysql").strip().lower()
    SQLITE_PATH = os.getenv("SQLITE_PATH", str(BASE_DIR / "data" / "sightpay_demo.db"))

    # MySQL connection settings
    MYSQL_HOST = os.getenv("MYSQL_HOST", "127.0.0.1")
    MYSQL_PORT = int(os.getenv("MYSQL_PORT", "3306"))
    MYSQL_USER = os.getenv("MYSQL_USER", "root")
    MYSQL_PASSWORD = os.getenv("MYSQL_PASSWORD", "")
    MYSQL_DATABASE = os.getenv("MYSQL_DATABASE", "sightpay_demo")

    # Safety & prototype limits (fictional INR demo currency)
    DAILY_SPENDING_LIMIT = Decimal(os.getenv("DAILY_SPENDING_LIMIT", "5000"))
    HIGH_VALUE_ALERT_THRESHOLD = Decimal(os.getenv("HIGH_VALUE_ALERT_THRESHOLD", "2000"))
    NEW_CONTACT_LARGE_THRESHOLD = Decimal(os.getenv("NEW_CONTACT_LARGE_THRESHOLD", "1000"))
    MAX_PIN_ATTEMPTS = int(os.getenv("MAX_PIN_ATTEMPTS", "3"))
    LOCKOUT_MINUTES = int(os.getenv("LOCKOUT_MINUTES", "5"))
    CONFIRMATION_TIMEOUT_SECONDS = int(os.getenv("CONFIRMATION_TIMEOUT_SECONDS", "45"))
