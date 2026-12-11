"""
Unit tests for SightPay's multilingual voice intent parser.
Covers English, Hindi/Hinglish, Kannada/Kanglish, number words, and unclear/misheard phrases.
"""

from backend.services.intent_service import IntentParser


DEMO_CONTACTS = [
    {"contact_name": "Steve", "full_name": "Steve Mathew", "nickname_aliases": "steve,steve mathew,स्टीव,ಸ್ಟೀವ್"},
    {"contact_name": "Ravi", "full_name": "Ravi Kumar", "nickname_aliases": "ravi,रवि,ರವಿ"},
    {"contact_name": "Meera", "full_name": "Meera Nair", "nickname_aliases": "meera,mira,मीरा,ಮೀರಾ"},
    {"contact_name": "Kavya", "full_name": "Kavya Reddy", "nickname_aliases": "kavya,काव्या,ಕಾವ್ಯ"},
    {"contact_name": "Vikram", "full_name": "Vikram Joshi", "nickname_aliases": "vikram,विक्रम,ವಿಕ್ರಮ್"},
]


def test_core_english_commands():
    parser = IntentParser()

    assert parser.parse("check balance")["intent"] == "check_balance"
    assert parser.parse("history")["intent"] == "history"
    assert parser.parse("pay electricity bill")["intent"] == "pay_electricity_bill"
    assert parser.parse("help")["intent"] == "help"
    assert parser.parse("help me")["intent"] == "help_me"
    assert parser.parse("lock")["intent"] == "lock"
    assert parser.parse("repeat that")["intent"] == "repeat"
    assert parser.parse("speak slower")["intent"] == "speak_slower"
    assert parser.parse("speak faster")["intent"] == "speak_faster"


def test_send_money_digits_and_contact():
    parser = IntentParser()
    res = parser.parse("send 500 to Ravi", contacts=DEMO_CONTACTS)

    assert res["intent"] == "send_money"
    assert res["amount"] == 500.0
    assert res["contact"] == "Ravi"
    assert res["needs_clarification"] is False


def test_send_money_english_number_words():
    parser = IntentParser()
    res = parser.parse("send one thousand two hundred fifty rupees to Meera", contacts=DEMO_CONTACTS)

    assert res["intent"] == "send_money"
    assert res["amount"] == 1250.0
    assert res["contact"] == "Meera"
    assert res["needs_clarification"] is False


def test_hindi_hinglish_keywords_and_numbers():
    parser = IntentParser()

    res_transfer = parser.parse("Ravi ko paanch sau rupaye bhejo", contacts=DEMO_CONTACTS)
    assert res_transfer["intent"] == "send_money"
    assert res_transfer["amount"] == 500.0
    assert res_transfer["contact"] == "Ravi"
    assert res_transfer["needs_clarification"] is False

    res_dev = parser.parse("रवि को 750 रुपये भेजो", contacts=DEMO_CONTACTS)
    assert res_dev["intent"] == "send_money"
    assert res_dev["amount"] == 750.0
    assert res_dev["contact"] == "Ravi"

    assert parser.parse("बैलेंस बताओ")["intent"] == "check_balance"
    assert parser.parse("बिजली का बिल")["intent"] == "pay_electricity_bill"
    assert parser.parse("बचाओ")["intent"] == "help_me"


def test_kannada_kanglish_keywords_and_numbers():
    parser = IntentParser()

    res_kn = parser.parse("ರವಿ ಗೆ ಐದು ನೂರು ರೂಪಾಯಿ ಕಳುಹಿಸು", contacts=DEMO_CONTACTS)
    assert res_kn["intent"] == "send_money"
    assert res_kn["amount"] == 500.0
    assert res_kn["contact"] == "Ravi"
    assert res_kn["needs_clarification"] is False

    assert parser.parse("ಬ್ಯಾಲೆನ್ಸ್ ತಿಳಿಸಿ")["intent"] == "check_balance"
    assert parser.parse("ವಿದ್ಯುತ್ ಬಿಲ್")["intent"] == "pay_electricity_bill"
    assert parser.parse("ಸಹಾಯ ಮಾಡಿ")["intent"] == "help_me"


def test_unclear_misheard_and_ambiguous_commands_never_guess():
    parser = IntentParser()

    # Empty or gibberish / misheard audio
    empty = parser.parse("")
    assert empty["intent"] == "unknown"
    assert empty["needs_clarification"] is True

    misheard = parser.parse("blargh fizzbuzz maybe something")
    assert misheard["intent"] == "unknown"
    assert misheard["needs_clarification"] is True

    # Conflicting multi-action command must NOT guess one
    conflict = parser.parse("check balance and send 500 to Ravi", contacts=DEMO_CONTACTS)
    assert conflict["intent"] == "ambiguous"
    assert conflict["needs_clarification"] is True

    # Incomplete transfer commands ask for missing slots instead of guessing
    missing_both = parser.parse("send money", contacts=DEMO_CONTACTS)
    assert missing_both["intent"] == "send_money"
    assert missing_both["needs_clarification"] is True

    missing_contact = parser.parse("send 500", contacts=DEMO_CONTACTS)
    assert missing_contact["intent"] == "send_money"
    assert missing_contact["amount"] == 500.0
    assert missing_contact["contact"] is None
    assert missing_contact["needs_clarification"] is True

    missing_amount = parser.parse("send money to Ravi", contacts=DEMO_CONTACTS)
    assert missing_amount["intent"] == "send_money"
    assert missing_amount["contact"] == "Ravi"
    assert missing_amount["amount"] is None
    assert missing_amount["needs_clarification"] is True


def test_help_vs_help_me_distinction():
    parser = IntentParser()
    assert parser.parse("help")["intent"] == "help"
    assert parser.parse("help me")["intent"] == "help_me"
    assert parser.parse("please help me now")["intent"] == "help_me"


def test_conversational_steve_upi_and_camera_qr_commands():
    parser = IntentParser()

    pay_steve = parser.parse("pay money to Steve", contacts=DEMO_CONTACTS)
    assert pay_steve["intent"] == "send_money"
    assert pay_steve["contact"] == "Steve"
    assert pay_steve["amount"] is None

    pay_amt_steve = parser.parse("pay amount to Steve", contacts=DEMO_CONTACTS)
    assert pay_amt_steve["intent"] == "send_money"
    assert pay_amt_steve["contact"] == "Steve"

    pay_friend = parser.parse("pay money to a friend", contacts=DEMO_CONTACTS)
    assert pay_friend["intent"] == "send_money"
    assert pay_friend["contact"] is None

    standalone_amount = parser.parse("500", contacts=DEMO_CONTACTS)
    assert standalone_amount["extracted_amount"] == 500.0

    cam_qr = parser.parse("turn on camera to scan any UPI", contacts=DEMO_CONTACTS)
    assert cam_qr["intent"] == "scan_qr"
    assert parser.parse("scan QR")["intent"] == "scan_qr"


def test_full_voice_navigation_and_settings_commands():
    parser = IntentParser()

    assert parser.parse("go to the home screen")["intent"] == "nav_home"
    assert parser.parse("go home")["intent"] == "nav_home"
    assert parser.parse("move to more options")["intent"] == "nav_settings"
    assert parser.parse("open settings")["intent"] == "nav_settings"
    assert parser.parse("open pay")["intent"] == "nav_pay"
    assert parser.parse("change language")["intent"] == "change_language"
    assert parser.parse("change language to Hindi")["intent"] == "set_language_hi"
    assert parser.parse("switch to Kannada")["intent"] == "set_language_kn"
    assert parser.parse("change language to English")["intent"] == "set_language_en"
    assert parser.parse("turn on high contrast")["intent"] == "toggle_high_contrast"
    assert parser.parse("turn on large text")["intent"] == "toggle_large_text"
    assert parser.parse("change my pin")["intent"] == "change_pin"
    assert parser.parse("start practice qr")["intent"] == "start_qr_practice"


def test_mobile_speech_amount_formats():
    parser = IntentParser()

    for phrase in ("500", "500.", "₹500", "Rs. 500", "500/-", "500rs", "five hundred.", "५००", "೫೦೦"):
        res = parser.parse(phrase, contacts=DEMO_CONTACTS)
        assert res["extracted_amount"] == 500.0, f"Failed for {phrase}: {res}"



