# SightPay — Voice-First Accessible Banking Prototype

> **IMPORTANT PROTOTYPE DISCLAIMER:** SightPay is a **local educational prototype using 100% fictional data**. It is **not** connected to any real bank account, UPI/IMPS/NEFT network, payment gateway, SMS service, or real person. All balances, transfers, bills, and trusted-contact alerts are simulated locally. A real banking product would require authorized banking/payment-network integration (e.g., licensed banking APIs), full regulatory compliance, hardware/biometric authentication, HTTPS/TLS, CSRF hardening, rate limiting, and an independent security audit.

---

## What's Inside (SightPay v2)

1. **Primary Fingerprint Sign-In + Blind-Accessible PIN Fallback:**
   - **Sign in with fingerprint** appears at the top of the opening lock screen as the primary quick sign-in option whenever supported by the device/browser and enrolled by the user, using the OS/device **WebAuthn Platform Authenticator** (Android BiometricPrompt, Windows Hello, Apple Touch ID / Face ID). SightPay **never** scans, captures, or stores raw fingerprint images.
   - If the device/browser does not expose a platform biometric prompt, SightPay shows a **clearly labeled Prototype Simulation** (*not real fingerprint verification*) with Test Cancel and Test Failure controls.
   - The **touch-to-hear & long-press 4-digit PIN keypad** always remains immediately accessible right below on the same screen as a non-blocking fallback.
   - **Set Custom PIN** (`POST /pin/set`): choose any 4-digit PIN right on the lock screen or in Settings (stored strictly as a `bcrypt` hash). Default demo PINs are `1234` (Asha Rao) and `5678` (Rohan Kulkarni).
2. **Modern Neobank UI & Gesture Wake:**
   - Sleek dark fintech layout with card balance hero, UPI Quick Pay row, bottom navigation with a central floating Voice Orb, and an optional **High-Contrast Flat Mode** + **Large Text Mode** in Settings.
   - **Gesture Activation:** On mobile phones, use a **2-Finger Tap anywhere on screen**, **Shake Phone**, or **Double-Tap** any open area to wake the Voice Assistant eyes-free. On desktop, double-press **Down Arrow (`↓` ×2)**, **Volume Down** (where forwarded by the OS), or double-click **`Vol −`**. *(Note: Android and iOS block web browsers/PWAs from intercepting the physical Volume Down hardware button, so 2-finger tap and shake provide true eyes-free mobile triggers.)*
3. **Conversational Multi-Turn UPI Payments (e.g. Steve):**
   - Say **"Pay money to Steve"** or **"Pay amount to Steve"** → opens Steve Mathew's UPI card (`steve.mathew@okaxis`) showing his linked bank (**Axis Bank •••• 4821**) and asks *"How much amount would you like to pay?"*
   - Say **"500"** → enters ₹500 automatically and asks for explicit confirmation (20-second safety timeout). Say **"Yes"** → executes atomically in MySQL and shows/speaks the receipt.
4. **Incoming Money Push Notifications & Clickable Receipts:**
   - Trigger via Home's **Incoming Money** demo widget or say **"Simulate incoming money"** (`POST /receive-money`).
   - Plays a chime, speaks who sent how much, slides down a live push notification banner, and clicking it opens & reads the full **Transaction Receipt Modal**.
5. **Balance & Detailed Last Transaction History:**
   - **"Check balance"** speaks remaining balance and daily limit.
   - **"History"** or **"Last transaction"** opens History and reads every detail of your most recent transaction (counterparty, UPI ID, bank, amount, date/time, note, and balance after).
6. **Voice-Guided Camera UPI QR Scanner:**
   - Say **"Turn on camera to scan any UPI"** or **"Scan QR"** → switches to the camera (`getUserMedia` + native `BarcodeDetector`) and speaks real-time spatial guidance (*"QR spotted on the left. Move camera slightly left"*, *"Tilt slightly up"*, *"Move closer"*).
   - Once centered, automatically decodes the UPI QR and opens the UPI payment screen. Includes a **Guided QR Practice Mode** for testing without a physical QR code or webcam.
7. **Separate Local Cash Counting Camera ("Count Cash"):**
   - Accessible from the **Count Cash** option on Home or by saying **"Open camera"**, **"Count cash"**, or **"Count my notes"** (announces *"Cash counting camera opened."*).
   - Strictly separate from banking, transfers, bills, PIN, and fingerprint sign-in. Requests camera access only when opened.
   - Captures **one single photo** locally on-device (never saved or uploaded; never counts across live frames), checks lighting/sharpness/framing/overlap strictly without guessing, and announces & displays counts and total in large high-contrast text with **Repeat result**, **Scan again**, and **Return home** controls. Always reminds users that image recognition can make mistakes and should be double-checked.

---

## How It Works (For Judges & Reviewers)

SightPay demonstrates how a blind or low-vision user can complete everyday banking tasks safely through a **voice-first, screen-reader-ready interface** paired with **audio tones, vibration, and explicit safety guardrails**:

1. **Private PIN Unlock (Non-Voice by Design):** Because speaking a PIN aloud risks shoulder-surfing and eavesdropping, SightPay uses a large, keyboard- and screen-reader-accessible numeric keypad. Digits are masked (`●`), produce only a uniform neutral click + vibration, and are **never spoken aloud, never logged, never placed in URLs, and never stored in browser storage**. PINs are hashed in MySQL using `bcrypt`, and 3 consecutive failed attempts lock the demo account for 5 minutes.
2. **Multilingual Voice Commands & Accessible Fallbacks:** Users press the large **"Tap to Speak"** button (or `Alt+V`) to speak natural phrases such as *"Check balance"*, *"Send 500 to Ravi"*, *"Send five hundred rupees to Meera"*, *"Ravi ko paanch sau rupaye bhejo"*, or *"ರವಿ ಗೆ ಐದು ನೂರು ರೂಪಾಯಿ ಕಳುಹಿಸು"*. A transparent, rule-based parser (`backend/config/lang_config.json`) extracts intent, number words, and contact names—and **never guesses** when input is unclear or ambiguous. When a browser lacks speech support, every action works via the text-command box, Quick Action buttons, and keyboard navigation.
- **45-Second Post-Speech Confirmation:** Before sending money or paying a bill, SightPay speaks the confirmation prompt first and **starts the 45-second countdown only after finishing speaking**, giving blind users plenty of time to say **"Yes"** or **"No"**.
4. **Built-In Safety Guardrails:**
   - Configurable **daily demo spending limit** (default ₹5,000).
   - **High-value transfer threshold** (default ₹2,000) logs a **simulated** trusted-contact alert and displays an in-app demo banner.
   - **New contact + large amount** (default ≥ ₹1,000) triggers an additional spoken warning and requires explicit confirmation.
   - Saying **"Help me"** triggers a simulated trusted-contact safety alert banner (clearly stating no real person was contacted).

---

## Project Structure

```text
SightPay/
  backend/
    app.py                 # Flask app factory, API routes, static frontend serving
    config.py              # Environment-driven configuration & safety limits
    db.py                  # MySQL connection & atomic transaction helper
    config/
      lang_config.json     # English, Hindi/Hinglish, and Kannada/Kanglish parser config
    models/
      repositories.py      # Parameterized SQL queries across all 7 tables
    services/
      auth_service.py      # bcrypt verification & 3-strike 5-minute lockout
      intent_service.py    # Rule-based voice intent, number-word, & contact parser
      transfer_service.py  # Validation, daily limits, safety warnings, atomic transfer
      bill_service.py      # Mock bill preview & atomic payment
      alert_service.py     # Simulated trusted-contact alert logger
    routes/
      auth_routes.py       # POST /login, POST /logout, GET /session, POST /demo/start, POST /demo/reset
      account_routes.py    # GET /balance, GET /history, GET /contacts, GET /bills
      intent_routes.py     # POST /parse-intent, GET /config/languages
      transfer_routes.py   # POST /transfer
      bill_routes.py       # POST /bills/pay
      alert_routes.py      # POST /alerts, GET /alerts
  frontend/
    index.html             # Semantic HTML, ARIA live regions, keypad, large voice button
    css/styles.css         # Flat-color high-contrast & large-text theme (zero gradients)
    js/
      api.js               # Same-origin session cookie API client
      feedback.js          # Web Audio API tones, Vibration API, screen-reader announcer
      voice.js             # Web Speech API (STT/TTS), rate controls, repeat-last
      intent.js            # Client-side intent parser sharing lang_config.json
      keypad.js            # Strictly masked private numeric keypad
      app.js               # State, 20s confirmation timer, safety banners, demo walkthrough
  database/
    schema.sql             # 7 MySQL tables (users, contacts, accounts, transactions, bills, alerts, login_attempts)
    seed.sql               # 2 fictional Indian demo users, contacts, transactions, mock bills
    init_db.py             # Script to apply schema.sql and seed.sql
  tests/
    test_intent.py         # Intent parsing, multilingual keywords, number words, unclear inputs
    test_banking.py        # Lockout, validation, limits, atomic transfers, mock bills, alerts
  requirements.txt
  .env.example
  README.md
```

---

## Setup Instructions

### Prerequisites
- Python 3.11+ (tested on Python 3.15)
- MySQL Server 8.0+
- Modern browser (Chrome or Edge recommended for full Web Speech API support)

### 1. Install Python Dependencies
```bash
pip install -r requirements.txt
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your local MySQL credentials and a local random `SECRET_KEY`:
```bash
copy .env.example .env
```
Key configurable variables in `.env`:
- `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`
- `DAILY_SPENDING_LIMIT` (default `5000`)
- `HIGH_VALUE_ALERT_THRESHOLD` (default `2000`)
- `NEW_CONTACT_LARGE_THRESHOLD` (default `1000`)
- `MAX_PIN_ATTEMPTS` (default `3`), `LOCKOUT_MINUTES` (default `5`)
- `CONFIRMATION_TIMEOUT_SECONDS` (default `45`)
- `SESSION_COOKIE_SECURE` (`false` for plain HTTP on `127.0.0.1`; set `true` behind HTTPS)

### 3. Initialize the MySQL Database & Demo Seed Data
Either run the Python helper:
```bash
python database/init_db.py
```
Or execute the SQL files directly with the MySQL CLI:
```bash
mysql -u root -p < database/schema.sql
mysql -u root -p < database/seed.sql
```

### 4. Run SightPay Locally
```bash
python -m backend.app
```
Open **http://127.0.0.1:5000** in your browser.

---

## Demo Accounts & Guided Walkthrough

All accounts below are **100% fictional** and exist only in your local prototype database:

| Demo Profile | Username | Fictional Demo PIN | Starting Balance | Saved Contacts |
|---|---|---|---|---|
| **Asha Rao** | `asha_demo` | `1234` | ₹12,450 | Ravi, Meera, Kavya, **Vikram (New Contact)** |
| **Rohan Kulkarni** | `rohan_demo` | `5678` | ₹6,800 | Priya, Arjun, **Neha (New Contact)** |

### Guided Demo Shortcut
On the lock screen, click **"Start Guided Demo Walkthrough"** to load fictional user **Asha Rao** with clean resettable data and walk step-by-step through:
1. Unlock fictional demo account
2. *"Check balance"*
3. *"Send 500 to Ravi"*
4. *"Yes"* (explicit confirmation within 20 seconds)
5. *"Lock"*

Use **"Reset Fictional Demo Data"** at any time to restore the initial seed balances, bills, and lockout counters.

### Try Safety Failure Cases
- **Wrong PIN lockout:** Enter any wrong 4-digit PIN 3 times consecutively → locks demo account for 5 minutes (`HTTP 423`).
- **New contact + large amount:** Say/type `send 1500 to Vikram` → triggers extra spoken safety warning and logs a simulated trusted-contact alert upon confirmation.
- **High-value alert:** Say/type `send 2500 to Ravi` → logs simulated trusted-contact alert and shows the red in-app demo alert banner.
- **Daily limit:** Exceed ₹5,000 in simulated outgoing payments in one day → blocked with remaining limit announced.
- **Confirmation timeout:** Start a transfer and wait 20 seconds (or say `"no"` / gibberish) → automatically cancels safely.
- **Emergency demo phrase:** Say/type `help me` → creates a simulated trusted-contact alert banner (never contacts a real person).

---

## Install SightPay Permanently on Mobile (24/7 Link — No Time Limit)

SightPay is a complete installable **Progressive Web App (PWA)** (`manifest.json`, `sw.js`, PNG app icons) and includes `render.yaml`, `Procfile`, `wsgi.py`, and a zero-config cloud database mode (`DB_BACKEND=sqlite`) alongside local MySQL.

### Option A: Permanent 24/7 Free Link (Recommended — Never Expires!)
Temporary SSH tunnels (`serveo.net`, `localhost.run`) disconnect after ~10 minutes and stop when your PC sleeps. For a **permanent link that stays installed on your phone forever**:
1. Push the `SightPay` folder to a GitHub repository.
2. Sign in to **[Render.com](https://render.com)** (free tier) → click **New → Blueprint** → select your `SightPay` repo.
3. Render automatically reads `render.yaml`, builds with `gunicorn wsgi:app`, enables HTTPS, and gives you a **permanent URL** like `https://sightpay-mobile.onrender.com`.
4. Open that permanent URL on your phone:
   - **Android (Chrome/Edge):** Tap **Install** (or menu → **Install app**).
   - **iPhone (Safari):** Tap **Share → Add to Home Screen**.
5. *(Optional permanent Android `.apk`)* Paste your permanent `https://sightpay-mobile.onrender.com` URL into **[PWABuilder.com](https://www.pwabuilder.com/)** → **Package for Stores → Android** to download a permanent `.apk` file!

### Option B: Quick Temporary Tunnel From Your PC
Run `.\scripts\share_mobile_link.ps1` while `python -m backend.app` is running locally to generate a quick temporary HTTPS link for live testing (active only while your PC and terminal remain open).

---

## Supported Voice Commands

| Command | Example Phrases (EN / HI / KN) | Action |
|---|---|---|
| Check balance | `"Check balance"`, `"बैलेंस बताओ"`, `"ಬ್ಯಾಲೆನ್ಸ್ ತಿಳಿಸಿ"` | Reads demo balance & remaining daily limit |
| Send money | `"Send 500 to Ravi"`, `"Ravi ko paanch sau rupaye bhejo"`, `"ರವಿ ಗೆ ಐದು ನೂರು ರೂಪಾಯಿ ಕಳುಹಿಸು"` | Validates & asks for explicit 20s confirmation |
| History | `"History"`, `"Recent transactions"`, `"इतिहास"`, `"ಇತಿಹಾಸ"` | Reads 5 most recent simulated transactions |
| Pay electricity bill | `"Pay electricity bill"`, `"बिजली का बिल"`, `"ವಿದ್ಯುತ್ ಬಿಲ್"` | Reads mock biller & amount, asks confirmation |
| Help | `"Help"`, `"What can I say"` | Lists available voice commands |
| Help me | `"Help me"`, `"बचाओ"`, `"ಸಹಾಯ ಮಾಡಿ"` | Logs simulated trusted-contact alert + banner |
| Repeat that | `"Repeat that"`, `"फिर से बोलो"`, `"ಮತ್ತೆ ಹೇಳಿ"` | Repeats the last spoken response |
| Speak slower / faster | `"Speak slower"`, `"Speak faster"`, `"धीरे बोलो"`, `"ವೇಗವಾಗಿ ಹೇಳಿ"` | Adjusts speech synthesis rate (0.6x–1.6x) |
| Lock | `"Lock"`, `"Log out"`, `"लॉक"`, `"ಲಾಕ್"` | Clears session & locks the app immediately |

---

## Browser Feature Support & Local-Development Limitations

| Feature | Chrome / Edge | Firefox / Safari | SightPay Fallback |
|---|---|---|---|
| Fingerprint / Biometrics (WebAuthn Platform Authenticator) | Supported on Android BiometricPrompt & Windows Hello (HTTPS or `localhost`) | Supported on Safari Touch ID / Face ID (HTTPS); varies on desktop Firefox | Clearly labeled **Prototype Simulation** when unsupported + always-available 4-digit **PIN keypad fallback** |
| Speech Recognition (`SpeechRecognition`) | Supported (requires mic permission) | Limited / Unavailable in some builds | Type any command in the text-command box or use Quick Action buttons |
| Speech Synthesis (`speechSynthesis`) | Supported | Supported (available voices vary by OS) | Live status readout card + ARIA live regions for screen readers |
| Web Audio API tones | Supported (after first user gesture) | Supported | Paired with visible text & screen-reader announcements |
| Vibration API (`navigator.vibrate`) | Android Chrome/Edge | Usually unavailable on desktop OSes | Audio tones + visual/ARIA cues |

### Fingerprint / Biometric Limitations & Prototype Notes
- **Immediate Auto-Prompt & 3-Attempt Retry Limit:** When SightPay opens (or resumes after auto-locking) on a supported device with fingerprint sign-in enrolled, it announces that fingerprint sign-in has started and automatically triggers the OS biometric prompt once. Up to **3 failed fingerprint attempts** are allowed per sign-in session (user cancellations and unavailable biometrics are **not** counted). After the 3rd failed attempt, SightPay stops biometric sign-in, announces *“Fingerprint sign-in failed three times. Enter your PIN to continue.”*, and moves focus directly to the accessible PIN keypad without asking or requiring the user to hunt for a PIN button. Fingerprint sign-in never restarts automatically afterward—retries occur only if the user explicitly taps **Try fingerprint sign-in again**.
- **Browser Auto-Launch Restrictions:** Some browsers (such as iOS Safari and certain desktop/mobile security policies) block `navigator.credentials.get()` unless triggered by a user tap. When blocked, SightPay detects the policy block honestly, explains the limitation aloud, focuses the accessible PIN keypad immediately, and lets the user tap **Sign in with fingerprint** or enter their PIN—with **no fake scanner animation**.
- **No raw fingerprint capture:** Web apps cannot and must not capture or store fingerprint images. SightPay strictly delegates biometric prompts to the OS via WebAuthn (`PublicKeyCredential`, `authenticatorAttachment: "platform"`, `userVerification: "required"`).
- **HTTPS & Device Enrollment Required:** Real OS biometric prompts require **HTTPS** (or `http://localhost`) and a device with screen lock + fingerprint/biometrics enrolled in OS settings. Unlock once with your PIN and tap **Enable Fingerprint Sign-In** (on Home or in **More Options / Settings**) to enroll your device.
- **Prototype Simulation Disclosure:** On browsers or devices without a platform biometric authenticator, SightPay announces that automatic biometrics are unavailable, focuses the PIN keypad, and offers a clearly labeled **Demo Simulation** button (plus **Test Cancel** and **Test Failure** buttons) that explicitly states it is **not** real fingerprint verification.
- **Production Cryptographic Verification Note:** This educational prototype validates the WebAuthn one-time challenge, origin, `rpIdHash`, User Present (`UP`), User Verified (`UV`) flags, registered credential ID, and 5-minute lockout state. A production financial app would additionally verify full COSE ECDSA/RSA assertion signatures and hardware attestation using a certified FIDO2/WebAuthn library.

### Steps That Cannot Be Completed by Voice Alone
- **Private PIN entry:** Intentionally requires the on-screen keypad or physical keyboard so nearby listeners cannot overhear digits.
- **Browser microphone permission prompts:** Operating system and browser security dialogs must be granted manually via touch/click/keyboard.
- **Session cookies on localhost HTTP:** `SESSION_COOKIE_SECURE` defaults to `false` on `http://127.0.0.1:5000` because browsers do not transmit `Secure` cookies over plain HTTP. In any deployed HTTPS environment, set `SESSION_COOKIE_SECURE=true`, use a production WSGI server, and add CSRF tokens.

---

## REST API Reference

| Method & Path | Auth | Description |
|---|---|---|
| `POST /login` | Public | Verifies demo username + PIN via `bcrypt`; enforces 3-strike 5-minute lockout |
| `POST /logout` | Any | Clears session cookie and immediately locks the app |
| `GET /session` | Public | Returns auth status, demo user list (no PIN hashes), and safety thresholds |
| `GET /balance` | Session | Returns demo balance and daily spending limit status |
| `GET /history` | Session | Returns 5 most recent simulated transactions |
| `GET /contacts` | Session | Returns saved demo contacts and new-contact status |
| `GET /bills` | Session | Returns mock bills (electricity, water, broadband) |
| `POST /parse-intent` | Optional | Parses English/Hindi/Kannada phrases into intent, amount, and contact |
| `POST /transfer` | Session | `preview: true` validates & computes warnings; `confirmed: true` executes atomically |
| `POST /bills/pay` | Session | `preview: true` returns unpaid bill details; `confirmed: true` pays atomically |
| `POST /alerts` | Session | Creates a simulated trusted-contact safety alert (e.g. `"help me"`) |
| `GET /alerts` | Session | Lists recent simulated alerts recorded locally |
| `POST /demo/start` | Public | Starts clearly marked fictional walkthrough for `asha_demo` |
| `POST /demo/reset` | Public | Resets fictional demo data back to `seed.sql` |

---

## Running Unit Tests

```bash
pytest -v
```
Tests cover multilingual intent parsing, number words, ambiguous/misheard commands, wrong-PIN 3-strike lockout, PIN-in-URL rejection, insufficient balance, invalid amounts, unknown contacts, daily spending limit, high-value & new-contact safety alerts, mock electricity bill payment, and `"help me"` alerts.
