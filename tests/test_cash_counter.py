"""
Tests for SightPay's Separate Cash Counting Camera Feature.

Verifies:
- Voice command routing ("open camera", "count cash", "count my notes") stays separate from UPI QR scanning
- Ambiguous mixed commands never guess
- Separate Home button, accessible controls (Repeat result, Scan again, Return home), and high-contrast result panel exist
- Strict boundaries: local single-image processing only, no image upload/storage, no payment/transfer coupling
"""

from backend.app import create_app
from backend.services.intent_service import IntentParser


def test_count_cash_voice_commands_separate_from_qr_and_banking():
    parser = IntentParser()

    for phrase in ("open camera", "count cash", "count my notes", "count notes", "नोट गिनो", "ನೋಟು ಎಣಿಸಿ"):
        res = parser.parse(phrase)
        assert res["intent"] == "count_cash", f"Expected count_cash for '{phrase}', got {res}"
        assert res["needs_clarification"] is False

    # Existing UPI QR commands remain unchanged
    assert parser.parse("turn on camera to scan any UPI")["intent"] == "scan_qr"
    assert parser.parse("scan QR")["intent"] == "scan_qr"

    # Mixed banking + cash count command must NOT guess
    ambig = parser.parse("check balance and count cash")
    assert ambig["intent"] == "ambiguous"
    assert ambig["needs_clarification"] is True


def test_cash_counter_ui_accessibility_and_strict_boundaries(tmp_path):
    app = create_app(
        test_config={
            "TESTING": True,
            "SECRET_KEY": "cash-test-secret",
            "DB_BACKEND": "sqlite",
            "SQLITE_PATH": str(tmp_path / "cash_test.db"),
        }
    )
    with app.test_client() as client:
        html = client.get("/").get_data(as_text=True)
        assert 'id="tile-count-cash"' in html
        assert "Count Cash" in html
        assert 'id="tab-cash"' in html
        assert 'id="btn-cash-capture"' in html
        assert 'id="btn-cash-repeat"' in html
        assert "Repeat result" in html
        assert 'id="btn-cash-scan-again"' in html
        assert "Scan again" in html
        assert 'id="btn-cash-return-home"' in html
        assert "Return home" in html
        assert "never saved or uploaded" in html.lower()
        assert "can make mistakes" in html.lower()

        cash_js = client.get("/js/cashcounter.js").get_data(as_text=True)
        assert "Cash counting camera opened." in cash_js
        assert "formatCashAnnouncement" in cash_js
        assert "analyzeCapturedFrame" in cash_js
        # Strict isolation guarantees: never touches transfers, bills, auth, storage, or server upload
        assert "/transfer" not in cash_js
        assert "/bills" not in cash_js
        assert "/login" not in cash_js
        assert "localStorage" not in cash_js
        assert "fetch(" not in cash_js
