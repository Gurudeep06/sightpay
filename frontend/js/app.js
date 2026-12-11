/**
 * SightPay Main Application Controller (v2)
 *
 * Orchestrates:
 * - Touch-to-announce & long-press-to-select PIN lock + Custom PIN setup
 * - Gesture-activated Voice Assistant (Double Volume Down / Down Arrow / Double-Tap)
 * - Multi-turn conversational UPI payment ("pay money to Steve" -> opens UPI + Bank -> "500" -> "yes")
 * - Incoming money push notifications with clickable spoken Transaction Receipt Modal
 * - Balance readout & detailed Last Transaction History
 * - Voice-guided Camera UPI QR Scanner
 */

(function () {
  const API = window.SightPayAPI;
  const Feedback = window.SightPayFeedback;
  const Voice = window.SightPayVoice;
  const Intent = window.SightPayIntent;
  const Gestures = window.SightPayGestures;
  const Keypad = window.SightPayKeypad;
  const Biometric = window.SightPayBiometric;
  const QRScanner = window.SightPayQRScanner;
  const CashCounter = window.SightPayCashCounter;

  const $ = (id) => document.getElementById(id);

  const MAX_BIOMETRIC_FAILURES = 3;
  const BIO_LIMIT_MSG = "Fingerprint sign-in failed three times. Enter your PIN to continue.";

  const state = {
    authenticated: false,
    user: null,
    demoUsers: [],
    biometricEnrolled: false,
    biometricAutoAttempted: false,
    biometricFailedCount: 0,
    biometricLimitReached: false,
    activeTab: "home",
    contacts: [],
    bills: [],
    transactions: [],
    lastTransactionSpoken: "",
    latestIncomingTxn: null,
    selectedPayee: null, // { contact_name, full_name, upi_id, bank_name, account_last4, is_qr }
    dialogMode: "idle", // 'idle' | 'awaiting_contact' | 'awaiting_amount'
    pendingAction: null, // { type: 'transfer'|'bill', ... }
    activeReceiptTxn: null,
    notifTimer: null,
    safety: {
      daily_spending_limit: 5000,
      high_value_alert_threshold: 2000,
      new_contact_large_threshold: 1000,
      confirmation_timeout_seconds: 45,
    },
  };

  // --- Utilities ---
  function formatRupees(value) {
    const num = Number(value || 0);
    return Number.isInteger(num)
      ? `₹${num.toLocaleString("en-IN")}`
      : `₹${num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function initialsOf(name) {
    const parts = String(name || "SP").trim().split(/\s+/);
    return ((parts[0]?.[0] || "") + (parts[1]?.[0] || parts[0]?.[1] || "")).toUpperCase() || "SP";
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showLockFeedback(message, isError = true) {
    const errEl = $("lock-error");
    const okEl = $("lock-success");
    if (errEl) {
      errEl.textContent = isError && message ? message : "";
      errEl.classList.toggle("hidden", !(isError && message));
    }
    if (okEl) {
      okEl.textContent = !isError && message ? message : "";
      okEl.classList.toggle("hidden", !(!isError && message));
    }
  }

  function showSafetyBanner(alertObj) {
    if (!alertObj) return;
    $("safety-alert-text").textContent =
      alertObj.message || "DEMO SIMULATED TRUSTED-CONTACT ALERT triggered.";
    $("safety-alert-banner").classList.remove("hidden");
    Feedback.urgentAlert();
  }

  function hideSafetyBanner() {
    $("safety-alert-banner").classList.add("hidden");
  }

  // --- Tab Navigation ---
  function switchTab(tabName) {
    const valid = ["home", "pay", "scan", "history", "settings", "cash"];
    if (!valid.includes(tabName)) return;

    if (state.activeTab === "scan" && tabName !== "scan") {
      QRScanner.stopCamera();
      QRScanner.stopPracticeSim();
    }
    if (state.activeTab === "cash" && tabName !== "cash" && CashCounter) {
      CashCounter.close();
    }

    state.activeTab = tabName;
    valid.forEach((name) => {
      const panel = $(`tab-${name}`);
      if (panel) panel.classList.toggle("hidden", name !== tabName);
    });

    document.querySelectorAll(".nav-item[data-tab]").forEach((btn) => {
      const active = btn.getAttribute("data-tab") === tabName;
      btn.classList.toggle("active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
  }

  // --- Display & Accessibility Preferences ---
  function applyAccessibilityPrefs() {
    const hc = localStorage.getItem("sightpay_high_contrast") === "1";
    const lt = localStorage.getItem("sightpay_large_text") === "1";
    document.body.classList.toggle("high-contrast", hc);
    document.body.classList.toggle("large-text", lt);

    const hcBtn = $("btn-high-contrast");
    if (hcBtn) {
      hcBtn.setAttribute("aria-pressed", String(hc));
      hcBtn.textContent = hc ? "On" : "Off";
    }
    const ltBtn = $("btn-large-text");
    if (ltBtn) {
      ltBtn.setAttribute("aria-pressed", String(lt));
      ltBtn.textContent = lt ? "On" : "Off";
    }
    const langSel = $("select-language");
    if (langSel) langSel.value = Voice.getLanguage();
  }

  function renderCapabilities() {
    const el = $("capability-summary");
    if (!el) return;
    const bioLabel = Biometric
      ? Biometric.support.platformAvailable
        ? `Biometrics: ${Biometric.detectDeviceLabel()}`
        : "Biometrics: Prototype Simulation Only"
      : "Biometrics: Unavailable";
    const items = [
      bioLabel,
      `Voice Input: ${Voice.support.stt ? "Ready" : "Use Type fallback"}`,
      `Speech Output: ${Voice.support.tts ? "Ready" : "Visual/ARIA"}`,
      `QR Detector: ${QRScanner.hasBarcodeDetector ? "Native" : "Practice Mode"}`,
      `Vibration: ${Feedback.support.vibration ? "Supported" : "Desktop/Audio"}`,
    ];
    el.innerHTML = items.map((t) => `<span class="cap-chip">${escapeHtml(t)}</span>`).join("");
  }

  // --- Primary Fingerprint / Platform Biometric Lock-Screen UI ---
  function getSelectedDemoUserObj() {
    const sel = $("select-demo-user");
    const uname = sel ? sel.value : "asha_demo";
    return state.demoUsers.find((u) => u.username === uname) || null;
  }

  function focusPinFallback(highlightKeypad = false) {
    const keypad = $("private-keypad");
    if (keypad) {
      keypad.classList.toggle("pin-active-focus", Boolean(highlightKeypad));
      if (highlightKeypad) {
        keypad.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      keypad.focus();
      return;
    }
    const pinBanner = $("pin-voice-banner");
    if (pinBanner) pinBanner.focus();
  }

  function setFingerprintButtonCopy(labelText, subText) {
    const lbl = $("fp-btn-label");
    const sub = $("fp-btn-sub");
    if (lbl && labelText) lbl.textContent = labelText;
    if (sub && subText) sub.textContent = subText;
  }

  function switchDirectlyToPinAfterLimit() {
    state.biometricLimitReached = true;
    state.biometricFailedCount = MAX_BIOMETRIC_FAILURES;
    if (Biometric && Biometric.cancelPendingPrompt) Biometric.cancelPendingPrompt();

    refreshLockBiometricUI();
    showLockFeedback(BIO_LIMIT_MSG, true);
    Feedback.error();

    const fullAnnouncement = `${BIO_LIMIT_MSG} Touch any number on the keypad to hear it, and hold to select.`;
    const pinBannerText = $("pin-voice-text");
    if (pinBannerText) pinBannerText.textContent = fullAnnouncement;

    Voice.speak(fullAnnouncement, { updateStatusBar: false, assertive: true });
    focusPinFallback(true);
  }

  function refreshLockBiometricUI() {
    const card = $("biometric-signin-card");
    const realBtn = $("btn-fingerprint-signin");
    const simBlock = $("biometric-sim-block");
    const retryLink = $("btn-biometric-explicit-retry");
    const badge = $("biometric-mode-badge");
    const note = $("biometric-status-note");
    const keypad = $("private-keypad");
    if (!realBtn || !simBlock || !badge || !note || !Biometric) return;

    badge.classList.remove("bio-ready", "bio-sim");
    if (card) card.classList.toggle("bio-switched-pin", state.biometricLimitReached);
    if (keypad && !state.biometricLimitReached) keypad.classList.remove("pin-active-focus");

    if (!Biometric.support.checked) {
      badge.textContent = "Checking device…";
      return;
    }

    // After 3 failed attempts: stop biometric sign-in and switch directly to PIN!
    // Never auto-restarts; only allows retry if user explicitly clicks "Try fingerprint sign-in again".
    if (state.biometricLimitReached) {
      realBtn.classList.add("hidden");
      simBlock.classList.add("hidden");
      if (retryLink) retryLink.classList.remove("hidden");
      badge.textContent = "Switched to PIN";
      note.textContent = BIO_LIMIT_MSG;
      return;
    }

    if (retryLink) retryLink.classList.add("hidden");

    const selected = getSelectedDemoUserObj();
    const userLabel = selected ? selected.full_name : "this account";
    const isEnrolled = Boolean(selected && selected.biometric_enabled);
    const left = Math.max(0, MAX_BIOMETRIC_FAILURES - state.biometricFailedCount);

    if (Biometric.support.platformAvailable) {
      simBlock.classList.add("hidden");
      if (isEnrolled) {
        realBtn.classList.remove("hidden");
        badge.textContent =
          state.biometricFailedCount > 0
            ? `${left} Attempt${left === 1 ? "" : "s"} Left`
            : "Device Biometric Ready";
        badge.classList.add("bio-ready");
        setFingerprintButtonCopy(
          state.biometricFailedCount > 0 ? "Retry Sign in with fingerprint" : "Sign in with fingerprint",
          "Uses your device’s built-in fingerprint sensor"
        );
        note.textContent =
          "Fingerprint sign-in is ready using your device’s built-in biometric sensor. Your 4-digit PIN keypad below is always available as a fallback.";
      } else {
        realBtn.classList.add("hidden");
        badge.textContent = "Not Yet Enrolled";
        note.textContent =
          `Fingerprint sign-in is supported on this device, but not yet enrolled for ${userLabel}. Enter your 4-digit PIN below, then enable Fingerprint Sign-In in More Options.`;
      }
    } else {
      realBtn.classList.add("hidden");
      simBlock.classList.remove("hidden");
      badge.textContent =
        state.biometricFailedCount > 0
          ? `Sim: ${left} Attempt${left === 1 ? "" : "s"} Left`
          : "Prototype Simulation";
      badge.classList.add("bio-sim");
      note.textContent =
        "Automatic device fingerprint sign-in is unavailable on this browser or device. Enter your 4-digit PIN below, or try the clearly labeled Demo Simulation above (not real fingerprint verification).";
    }
  }

  /**
   * Automatically starts the OS biometric prompt ONCE as soon as the sign-in screen is ready
   * when supported & enrolled. Never repeatedly reopens after cancellation or failure.
   */
  async function runImmediateBiometricFlow() {
    if (state.authenticated || state.biometricAutoAttempted || !Biometric || !Biometric.support.checked) {
      return;
    }
    state.biometricAutoAttempted = true;

    const selected = getSelectedDemoUserObj();
    const isEnrolled = Boolean(selected && selected.biometric_enabled);

    if (Biometric.support.platformAvailable && isEnrolled) {
      await handleRealFingerprintSignIn({ isAutoLaunch: true });
      return;
    }

    if (Biometric.support.platformAvailable && !isEnrolled) {
      Voice.speakStartupPrompt(
        "SightPay ready. Fingerprint sign-in is not yet enrolled for this account. Enter your 4-digit PIN below. Touch any number to hear it, and hold to select."
      );
      focusPinFallback();
      return;
    }

    Voice.speakStartupPrompt(
      "SightPay ready. Automatic device fingerprint sign-in is not available on this browser or device. Enter your 4-digit PIN below. Touch any number to hear it, and hold to select."
    );
    focusPinFallback();
  }

  function refreshSettingsBiometricUI() {
    const enrollBtn = $("btn-settings-enroll-bio");
    const disableBtn = $("btn-settings-disable-bio");
    const desc = $("settings-bio-desc");
    const homeBanner = $("home-enroll-bio-card");
    if (!enrollBtn || !disableBtn || !desc || !Biometric) return;

    if (!Biometric.support.platformAvailable) {
      enrollBtn.classList.add("hidden");
      disableBtn.classList.add("hidden");
      if (homeBanner) homeBanner.classList.add("hidden");
      desc.textContent =
        "This browser or device does not expose a built-in platform biometric authenticator (WebAuthn). SightPay uses your PIN and a clearly labeled prototype simulation on the lock screen instead. SightPay never scans or stores fingerprint images.";
      return;
    }

    if (state.biometricEnrolled) {
      enrollBtn.classList.add("hidden");
      disableBtn.classList.remove("hidden");
      if (homeBanner) homeBanner.classList.add("hidden");
      desc.textContent =
        `Fingerprint sign-in is ENABLED via ${Biometric.detectDeviceLabel()}. Next time you open SightPay, “Sign in with fingerprint” will be your primary quick sign-in option (with PIN fallback).`;
    } else {
      enrollBtn.classList.remove("hidden");
      disableBtn.classList.add("hidden");
      if (homeBanner) homeBanner.classList.remove("hidden");
      desc.textContent =
        `Your device supports ${Biometric.detectDeviceLabel()}. Enable fingerprint sign-in to unlock SightPay quickly through your OS biometric prompt—SightPay never scans or stores fingerprint images.`;
    }
  }

  async function handleRealFingerprintSignIn({ isAutoLaunch = false, explicitRetry = false } = {}) {
    if (state.biometricLimitReached && !explicitRetry) {
      switchDirectlyToPinAfterLimit();
      return;
    }

    showLockFeedback("");
    const username = $("select-demo-user").value;
    const btn = $("btn-fingerprint-signin");
    const note = $("biometric-status-note");
    if (btn) btn.disabled = true;

    const startMsg =
      "Fingerprint sign-in has started. Place your finger on your device's fingerprint sensor now, or enter your 4-digit PIN using the keypad below.";
    if (note) note.textContent = startMsg;
    setFingerprintButtonCopy(
      "Waiting for device fingerprint…",
      "Place your finger on your device’s sensor (or enter PIN below)"
    );

    Feedback.keyPress();
    if (isAutoLaunch) {
      Voice.speakStartupPrompt(startMsg);
    } else {
      Voice.speak(startMsg, { updateStatusBar: false, saveAsLast: false, assertive: true });
    }

    const res = await Biometric.signInWithPlatformBiometric(username, {
      isAutoLaunch,
      explicitRetry,
    });
    if (btn) btn.disabled = false;

    if (res.code === "aborted_by_app") {
      return;
    }

    if (!res.ok) {
      // Count ONLY genuine failed authentications — NEVER cancellations or unavailable biometrics!
      if (res.countsAsAttempt) {
        state.biometricFailedCount =
          typeof res.attemptsUsed === "number"
            ? res.attemptsUsed
            : state.biometricFailedCount + 1;

        if (res.limitReached || state.biometricFailedCount >= MAX_BIOMETRIC_FAILURES) {
          switchDirectlyToPinAfterLimit();
          return;
        }
      }

      refreshLockBiometricUI();
      setFingerprintButtonCopy(
        "Retry Sign in with fingerprint",
        "Tap to try your device fingerprint sensor again, or enter PIN below"
      );
      Feedback.error();
      const remaining = Math.max(0, MAX_BIOMETRIC_FAILURES - state.biometricFailedCount);
      const msg = res.countsAsAttempt
        ? `${res.error || "Fingerprint verification failed."} ${remaining} fingerprint attempt${remaining === 1 ? "" : "s"} remaining before switching to PIN.`
        : res.error || "Fingerprint sign-in did not complete. Enter your 4-digit PIN below.";
      if (note) note.textContent = msg;
      showLockFeedback(msg, true);
      Voice.speak(msg, { updateStatusBar: false, assertive: true });
      focusPinFallback(false);
      return;
    }

    state.biometricFailedCount = 0;
    state.biometricLimitReached = false;
    if (res.data.safety) state.safety = res.data.safety;
    if (Gestures.enableMotionSensor) Gestures.enableMotionSensor();
    Feedback.success();
    await setUnlockedView(res.data.user, res.data.spoken_summary);
  }

  async function handleSimulatedBiometricSignIn(outcome = "success", { explicitRetry = false } = {}) {
    if (state.biometricLimitReached && !explicitRetry) {
      switchDirectlyToPinAfterLimit();
      return;
    }

    showLockFeedback("");
    const username = $("select-demo-user").value;
    const note = $("biometric-status-note");
    Feedback.keyPress();

    const res = await Biometric.simulateBiometric(username, outcome, { explicitRetry });
    if (!res.ok) {
      // Count ONLY failed attempts — NEVER cancellations!
      if (res.countsAsAttempt) {
        state.biometricFailedCount =
          typeof res.attemptsUsed === "number"
            ? res.attemptsUsed
            : state.biometricFailedCount + 1;

        if (res.limitReached || state.biometricFailedCount >= MAX_BIOMETRIC_FAILURES) {
          switchDirectlyToPinAfterLimit();
          return;
        }
      }

      refreshLockBiometricUI();
      Feedback.error();
      const remaining = Math.max(0, MAX_BIOMETRIC_FAILURES - state.biometricFailedCount);
      const msg = res.countsAsAttempt
        ? `${res.error} ${remaining} simulated fingerprint attempt${remaining === 1 ? "" : "s"} remaining.`
        : res.error || "Simulated biometric check did not succeed. Use your PIN below.";
      if (note) note.textContent = msg;
      showLockFeedback(msg, true);
      Voice.speak(msg, { updateStatusBar: false, assertive: true });
      focusPinFallback(false);
      return;
    }

    state.biometricFailedCount = 0;
    state.biometricLimitReached = false;
    if (res.data.safety) state.safety = res.data.safety;
    if (Gestures.enableMotionSensor) Gestures.enableMotionSensor();
    Feedback.success();
    await setUnlockedView(res.data.user, res.data.spoken_summary);
  }

  async function handleExplicitBiometricRetry() {
    state.biometricFailedCount = 0;
    state.biometricLimitReached = false;
    showLockFeedback("");
    refreshLockBiometricUI();

    const selected = getSelectedDemoUserObj();
    if (Biometric && Biometric.support.platformAvailable && selected && selected.biometric_enabled) {
      await handleRealFingerprintSignIn({ isAutoLaunch: false, explicitRetry: true });
    } else {
      Voice.speak(
        "Fingerprint demo simulation re-enabled. Choose an option above or continue entering your 4-digit PIN below.",
        { updateStatusBar: false }
      );
      // Reset server-side simulation failure counter on explicit user choice
      const username = $("select-demo-user").value;
      API.biometricAuthOptions(username, true).catch(() => {});
    }
  }

  async function handleEnrollFingerprint() {
    if (!Biometric || !state.user) return;
    Feedback.keyPress();
    Voice.speak(
      "Opening your device biometric prompt to enable fingerprint sign-in.",
      { saveAsLast: false }
    );
    const res = await Biometric.enrollOnDevice();
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.error || "Could not enable fingerprint sign-in.", { assertive: true });
      return;
    }
    state.biometricEnrolled = true;
    const match = state.demoUsers.find((u) => u.username === state.user.username);
    if (match) match.biometric_enabled = true;
    refreshSettingsBiometricUI();
    Feedback.success();
    Voice.speak(res.data.spoken_summary);
  }

  async function handleDisableFingerprint() {
    if (!state.user) return;
    const res = await API.biometricDisable();
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "Could not disable fingerprint sign-in.", { assertive: true });
      return;
    }
    state.biometricEnrolled = false;
    const match = state.demoUsers.find((u) => u.username === state.user.username);
    if (match) match.biometric_enabled = false;
    refreshSettingsBiometricUI();
    Feedback.success();
    Voice.speak(res.data.spoken_summary);
  }

  // --- Locked / Unlocked Transitions ---
  function setLockedView(announceText = null) {
    if (Biometric && Biometric.cancelPendingPrompt) Biometric.cancelPendingPrompt();
    cancelPendingConfirmation(false);
    QRScanner.stopCamera();
    QRScanner.stopPracticeSim();
    if (CashCounter) CashCounter.close();
    state.authenticated = false;
    state.user = null;
    state.dialogMode = "idle";
    state.biometricFailedCount = 0;
    state.biometricLimitReached = false;

    $("view-unlocked").classList.add("hidden");
    $("view-locked").classList.remove("hidden");
    Keypad.setCustomPinMode(false);
    Keypad.clear(true);
    refreshLockBiometricUI();

    if (announceText) {
      Voice.speak(announceText, { updateStatusBar: false });
      const vt = $("pin-voice-text");
      if (vt) vt.textContent = announceText;
    }
  }

  async function setUnlockedView(user, announceText = null) {
    state.authenticated = true;
    state.user = user;
    state.dialogMode = "idle";
    showLockFeedback("");

    $("view-locked").classList.add("hidden");
    $("view-unlocked").classList.remove("hidden");

    $("user-avatar").textContent = initialsOf(user.full_name);
    $("header-user-name").textContent = user.full_name;
    $("header-user-upi").textContent = user.upi_id || `${user.username}@sightpay`;

    switchTab("home");
    await refreshAccountPanels();

    if (announceText) {
      Voice.speak(announceText);
    }
  }

  // --- Data Refresh & Renderers ---
  async function refreshAccountPanels() {
    const [balRes, histRes, contactsRes, billsRes, alertsRes, bioRes] = await Promise.all([
      API.getBalance(),
      API.getHistory(10),
      API.getContacts(),
      API.getBills(),
      API.getAlerts(),
      API.biometricStatus(),
    ]);

    if (bioRes.ok) {
      state.biometricEnrolled = Boolean(bioRes.data.enrolled);
      if (state.user) {
        const match = state.demoUsers.find((u) => u.username === state.user.username);
        if (match) match.biometric_enabled = state.biometricEnrolled;
      }
      refreshSettingsBiometricUI();
    }

    if (balRes.ok) {
      const b = balRes.data;
      $("hero-bank-name").textContent = b.bank_name || "SightPay National Bank";
      $("hero-acct-num").textContent = `${b.account_type || "Savings"} •••• ${String(b.account_number || "1001").slice(-4)}`;
      $("balance-amount").textContent = formatRupees(b.balance);
      $("daily-spent-label").textContent = `Spent today: ${formatRupees(b.daily_spent_today)}`;
      $("daily-limit-label").textContent = `Daily limit: ${formatRupees(b.daily_limit)}`;
      const pct = Math.min(100, Math.round((Number(b.daily_spent_today || 0) / Math.max(1, Number(b.daily_limit || 5000))) * 100));
      $("daily-limit-fill").style.width = `${pct}%`;
      $("daily-limit-bar").setAttribute("aria-valuenow", String(pct));
    }

    if (contactsRes.ok) {
      state.contacts = contactsRes.data.contacts || [];
      renderContactsUI(state.contacts);
    }

    if (histRes.ok) {
      state.transactions = histRes.data.transactions || [];
      state.lastTransactionSpoken = histRes.data.last_transaction_spoken || histRes.data.spoken_summary || "";
      renderHistoryUI(state.transactions, histRes.data.last_transaction);
    }

    if (billsRes.ok) {
      state.bills = billsRes.data.bills || [];
      renderBillsUI(state.bills);
    }

    if (alertsRes.ok) {
      renderAlertsUI(alertsRes.data.alerts || []);
    }
  }

  function renderContactsUI(contacts) {
    const peopleRow = $("people-row");
    const list = $("contacts-list");
    const incomingSelect = $("incoming-sender");

    if (peopleRow) {
      peopleRow.innerHTML = "";
      contacts.forEach((c) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "person-bubble";
        btn.setAttribute("role", "listitem");
        btn.innerHTML = `
          <span class="person-avatar">${escapeHtml(initialsOf(c.full_name))}</span>
          <span class="person-label">${escapeHtml(c.contact_name)}</span>
        `;
        btn.addEventListener("click", () => openPayeeStage(c, true));
        peopleRow.appendChild(btn);
      });
    }

    if (list) {
      list.innerHTML = "";
      contacts.forEach((c) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "contact-row";
        row.innerHTML = `
          <div>
            <div class="row-title">${escapeHtml(c.full_name)} ${c.is_new ? "• New" : ""}</div>
            <div class="row-sub">${escapeHtml(c.upi_id)} • ${escapeHtml(c.bank_name)} •••• ${escapeHtml(c.account_last4)}</div>
          </div>
          <span class="mini-pill">Pay</span>
        `;
        row.addEventListener("click", () => openPayeeStage(c, true));
        list.appendChild(row);
      });
    }

    if (incomingSelect && contacts.length) {
      const prev = incomingSelect.value;
      incomingSelect.innerHTML = "";
      contacts.forEach((c) => {
        const opt = document.createElement("option");
        opt.value = c.contact_name;
        opt.textContent = c.full_name;
        incomingSelect.appendChild(opt);
      });
      if ([...incomingSelect.options].some((o) => o.value === prev)) {
        incomingSelect.value = prev;
      }
    }
  }

  function renderBillsUI(bills) {
    const list = $("bills-list");
    if (!list) return;
    list.innerHTML = "";
    bills.forEach((b) => {
      const row = document.createElement("div");
      row.className = "contact-row";
      row.innerHTML = `
        <div>
          <div class="row-title">${escapeHtml(b.biller_name)}</div>
          <div class="row-sub">${escapeHtml(b.consumer_number)} • ${b.status === "paid" ? "PAID" : "Due " + escapeHtml(b.due_date)}</div>
        </div>
        <div>
          <strong>${formatRupees(b.amount)}</strong>
        </div>
      `;
      if (b.status === "unpaid") {
        row.addEventListener("click", () => initiateBillPayment(b.category, b.id));
      }
      list.appendChild(row);
    });
  }

  function renderHistoryUI(transactions, latest) {
    const hero = $("last-txn-content");
    if (hero) {
      if (!latest) {
        hero.textContent = "No transactions yet.";
      } else {
        const sign = latest.direction === "credit" ? "+" : "-";
        hero.innerHTML = `
          <div><strong>${escapeHtml(latest.counterparty_name)}</strong> (${sign}${formatRupees(latest.amount)})</div>
          <div class="row-sub">${escapeHtml(latest.counterparty_upi || "")} ${latest.counterparty_bank ? "• " + escapeHtml(latest.counterparty_bank) : ""}</div>
          <div class="row-sub">${escapeHtml(latest.description)} • ${escapeHtml(latest.date_label || "")}</div>
          <div class="row-sub">Balance after: <strong>${formatRupees(latest.balance_after)}</strong></div>
        `;
      }
    }

    const list = $("history-list");
    if (!list) return;
    list.innerHTML = "";
    if (!transactions.length) {
      list.innerHTML = `<div class="muted-copy">No transactions recorded yet.</div>`;
      return;
    }

    transactions.forEach((t) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "txn-row";
      const isCredit = t.direction === "credit";
      row.innerHTML = `
        <div>
          <div class="row-title">${escapeHtml(t.counterparty_name)}</div>
          <div class="row-sub">${escapeHtml(t.counterparty_upi || t.description)} • ${escapeHtml(t.date_label || "")}</div>
        </div>
        <div class="${isCredit ? "txn-amt-credit" : "txn-amt-debit"}">
          ${isCredit ? "+" : "-"}${formatRupees(t.amount)}
        </div>
      `;
      row.addEventListener("click", () => openReceiptModal(t, true));
      list.appendChild(row);
    });
  }

  function renderAlertsUI(alerts) {
    const list = $("alerts-list");
    if (!list) return;
    list.innerHTML = "";
    if (!alerts.length) {
      list.innerHTML = `<div class="muted-copy">No simulated safety alerts recorded yet.</div>`;
      return;
    }
    alerts.slice(0, 5).forEach((a) => {
      const div = document.createElement("div");
      div.className = "contact-row";
      div.innerHTML = `
        <div>
          <div class="row-title">${escapeHtml(a.alert_type.replace(/_/g, " ").toUpperCase())}</div>
          <div class="row-sub">${escapeHtml(a.message)}</div>
        </div>
      `;
      list.appendChild(div);
    });
  }

  // --- Pay / UPI Stage (Opens Recipient's UPI & Linked Bank Account!) ---
  function openPayeeStage(payee, speakPrompt = false, prefillAmount = null, autoListenAmount = false) {
    state.selectedPayee = {
      contact_name: payee.contact_name || payee.name,
      full_name: payee.full_name || payee.name,
      upi_id: payee.upi_id || payee.upiId || "",
      bank_name: payee.bank_name || payee.bankName || "Linked UPI Bank",
      account_last4: payee.account_last4 || (payee.is_qr ? "UPI" : "0000"),
      is_qr: Boolean(payee.is_qr),
    };

    switchTab("pay");
    cancelPendingConfirmation(false);

    $("payee-avatar").textContent = initialsOf(state.selectedPayee.full_name);
    $("payee-full-name").textContent = state.selectedPayee.full_name;
    $("payee-upi-id").textContent = state.selectedPayee.upi_id;
    $("payee-verified-badge").classList.remove("hidden");

    const bankLabel =
      state.selectedPayee.account_last4 && state.selectedPayee.account_last4 !== "UPI"
        ? `${state.selectedPayee.bank_name} •••• ${state.selectedPayee.account_last4}`
        : state.selectedPayee.bank_name;
    $("payee-bank-text").textContent = `Linked Bank: ${bankLabel}`;
    $("payee-bank-pill").classList.remove("hidden");

    const amtInput = $("upi-amount-input");
    if (prefillAmount !== null && !Number.isNaN(Number(prefillAmount))) {
      amtInput.value = String(prefillAmount);
    } else {
      amtInput.value = "";
    }

    if (speakPrompt) {
      const bankSpoken =
        state.selectedPayee.account_last4 && state.selectedPayee.account_last4 !== "UPI"
          ? `${state.selectedPayee.bank_name} ending in ${state.selectedPayee.account_last4}`
          : state.selectedPayee.bank_name;
      const msg = `Opened ${state.selectedPayee.full_name}'s UPI, ${state.selectedPayee.upi_id}, linked to ${bankSpoken}. How much amount would you like to pay?`;
      state.dialogMode = "awaiting_amount";

      if (autoListenAmount) {
        Voice.speakThenListen(msg, getVoiceCallbacks());
      } else {
        Voice.speak(msg);
      }
    }
  }

  // --- 45-Second Explicit Confirmation Sheet (Starts countdown AFTER speech finishes!) ---
  function startConfirmation(actionObj, autoListenConfirm = true) {
    cancelPendingConfirmation(false);
    state.dialogMode = "idle";

    const totalSec = Number(state.safety.confirmation_timeout_seconds || 45);
    const panel = $("confirmation-panel");
    const extraWarnEl = $("confirm-extra-warning");

    $("confirm-details").textContent = actionObj.summaryText;
    if (actionObj.extraWarningText) {
      extraWarnEl.textContent = actionObj.extraWarningText;
      extraWarnEl.classList.remove("hidden");
    } else {
      extraWarnEl.classList.add("hidden");
    }

    $("confirm-timer").textContent = `Speaking details… You will have ${totalSec} seconds to confirm.`;

    const pendingRecord = {
      ...actionObj,
      timerId: null,
      intervalId: null,
      fallbackStartId: null,
      countdownStarted: false,
    };
    state.pendingAction = pendingRecord;

    function beginCountdown() {
      if (state.pendingAction !== pendingRecord || pendingRecord.countdownStarted) return;
      pendingRecord.countdownStarted = true;
      if (pendingRecord.fallbackStartId) {
        window.clearTimeout(pendingRecord.fallbackStartId);
        pendingRecord.fallbackStartId = null;
      }

      let secondsLeft = totalSec;
      $("confirm-timer").textContent = `Auto-cancels in ${secondsLeft} seconds — say “yes” or tap Send`;

      pendingRecord.intervalId = window.setInterval(() => {
        secondsLeft -= 1;
        if (secondsLeft > 0) {
          $("confirm-timer").textContent = `Auto-cancels in ${secondsLeft} second${secondsLeft === 1 ? "" : "s"} — say “yes” or tap Send`;
        }
      }, 1000);

      pendingRecord.timerId = window.setTimeout(() => {
        cancelPendingConfirmation(
          true,
          `Confirmation timed out after ${totalSec} seconds. Payment was safely cancelled.`
        );
      }, totalSec * 1000);
    }

    // Safety fallback in case a browser's speechSynthesis onend never fires
    pendingRecord.fallbackStartId = window.setTimeout(beginCountdown, 12000);

    panel.classList.remove("hidden");
    Feedback.warning();
    panel.focus();

    if (autoListenConfirm) {
      Voice.speakThenListen(actionObj.spokenPrompt, getVoiceCallbacks(), {
        assertive: true,
        onSpeechDone: beginCountdown,
      });
    } else {
      Voice.speak(actionObj.spokenPrompt, {
        assertive: true,
        onEnd: beginCountdown,
      });
    }
  }

  function cancelPendingConfirmation(announce = true, customMsg = null) {
    if (state.pendingAction) {
      if (state.pendingAction.fallbackStartId) window.clearTimeout(state.pendingAction.fallbackStartId);
      if (state.pendingAction.timerId) window.clearTimeout(state.pendingAction.timerId);
      if (state.pendingAction.intervalId) window.clearInterval(state.pendingAction.intervalId);
      state.pendingAction = null;
    }
    const panel = $("confirmation-panel");
    if (panel) panel.classList.add("hidden");

    if (announce) {
      Feedback.listeningStop();
      Voice.speak(customMsg || "Payment cancelled. No money was sent.", { assertive: true });
    }
  }

  async function confirmPendingAction() {
    if (!state.pendingAction) {
      Voice.speak("There is no pending payment to confirm.");
      return;
    }

    const action = state.pendingAction;
    cancelPendingConfirmation(false);

    if (action.type === "transfer") {
      const qrInfo = action.isQr ? { upiId: action.upiId, bankName: action.bankName } : null;
      const res = await API.executeTransfer(
        action.recipient,
        action.amount,
        true,
        Boolean(action.requiresExtraWarning),
        qrInfo
      );
      if (!res.ok) {
        Feedback.error();
        Voice.speak(res.data.error || "Transfer failed.", { assertive: true });
        return;
      }

      Feedback.success();
      if (res.data.alert) showSafetyBanner(res.data.alert);
      $("upi-amount-input").value = "";
      Voice.speak(res.data.spoken_summary);
      await refreshAccountPanels();

      // Open neat receipt modal for completed payment
      openReceiptModal(
        {
          id: res.data.transaction_id,
          direction: "debit",
          counterparty_name: res.data.recipient,
          counterparty_upi: res.data.recipient_upi,
          counterparty_bank: res.data.recipient_bank,
          amount: res.data.amount,
          balance_after: res.data.new_balance,
          description: "UPI Payment Successful (Demo)",
          date_label: "Just now",
        },
        false
      );
    } else if (action.type === "bill") {
      const res = await API.payBill(action.category, action.billId, true);
      if (!res.ok) {
        Feedback.error();
        Voice.speak(res.data.error || "Bill payment failed.", { assertive: true });
        return;
      }
      Feedback.success();
      if (res.data.alert) showSafetyBanner(res.data.alert);
      Voice.speak(res.data.spoken_summary);
      await refreshAccountPanels();
    }
  }

  // --- Initiate Transfer / Bill ---
  async function initiateTransfer(recipientName, amount, qrInfo = null, autoListenConfirm = true) {
    const res = await API.previewTransfer(recipientName, amount, qrInfo);
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "Transfer validation failed.", { assertive: true });
      return;
    }

    const data = res.data;
    openPayeeStage(
      {
        contact_name: data.recipient.contact_name,
        full_name: data.recipient.full_name,
        upi_id: data.recipient.upi_id,
        bank_name: data.recipient.bank_name,
        account_last4: data.recipient.account_last4,
        is_qr: data.is_qr_payee,
      },
      false,
      data.amount,
      false
    );

    let extraWarn = null;
    if (data.requires_extra_warning) {
      extraWarn = `SAFETY WARNING: ${data.recipient.full_name} is a new UPI recipient and ${formatRupees(data.amount)} is a large amount.`;
    } else if (data.is_high_value) {
      extraWarn = `HIGH-VALUE NOTICE: Simulated trusted-contact alert will be logged.`;
    }

    startConfirmation(
      {
        type: "transfer",
        recipient: data.recipient.contact_name,
        upiId: data.recipient.upi_id,
        bankName: data.recipient.bank_name,
        isQr: data.is_qr_payee,
        amount: data.amount,
        requiresExtraWarning: data.requires_extra_warning,
        summaryText: `Send ${formatRupees(data.amount)} to ${data.recipient.full_name} (${data.recipient.upi_id} • ${data.recipient.bank_name})`,
        extraWarningText: extraWarn,
        spokenPrompt: data.confirmation_prompt,
      },
      autoListenConfirm
    );
  }

  async function initiateBillPayment(category = "electricity", billId = null) {
    switchTab("pay");
    const res = await API.previewBill(category, billId);
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "No unpaid mock bill found.", { assertive: true });
      return;
    }
    const bill = res.data.bill;
    startConfirmation({
      type: "bill",
      category: bill.category,
      billId: bill.id,
      summaryText: `Pay mock bill of ${formatRupees(bill.amount)} to ${bill.biller_name} (${bill.consumer_number})`,
      extraWarningText: null,
      spokenPrompt: res.data.confirmation_prompt,
    });
  }

  // --- Incoming Money Push Notification & Clickable Receipt Modal ---
  async function triggerIncomingMoney(sender = "Steve", amount = 750) {
    const res = await API.receiveMoney(sender, amount);
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "Could not simulate incoming payment.", { assertive: true });
      return;
    }

    const txn = res.data.transaction;
    txn.date_label = "Just now";
    state.latestIncomingTxn = txn;

    // 1. Play pleasant chime + show slide-down push notification banner
    Feedback.success();
    $("push-title").textContent = res.data.notification.title;
    $("push-body").textContent = `${res.data.notification.body} Tap for full receipt.`;
    $("incoming-notification").classList.remove("hidden");
    $("notif-dot").classList.remove("hidden");

    if (state.notifTimer) window.clearTimeout(state.notifTimer);
    state.notifTimer = window.setTimeout(() => {
      $("incoming-notification").classList.add("hidden");
    }, 15000);

    // 2. Native Web Notification (if granted)
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        const n = new Notification(res.data.notification.title, {
          body: res.data.notification.body,
        });
        n.onclick = () => {
          window.focus();
          openReceiptModal(txn, true);
        };
      } catch (_err) {
        // Ignore
      }
    }

    // 3. Speak incoming money alert clearly!
    Voice.speak(res.data.spoken_summary, { assertive: true });
    await refreshAccountPanels();
  }

  function buildReceiptSpeech(txn) {
    const isCredit = txn.direction === "credit";
    const amt = formatRupees(txn.amount).replace("₹", "") + " rupees";
    const bal = formatRupees(txn.balance_after).replace("₹", "") + " rupees";
    return isCredit
      ? `Receipt details: You received ${amt} from ${txn.counterparty_name}, UPI ${txn.counterparty_upi || "verified UPI"}, ${txn.counterparty_bank || ""}. Note: ${txn.description}. Updated balance is ${bal}.`
      : `Receipt details: You paid ${amt} to ${txn.counterparty_name}, UPI ${txn.counterparty_upi || "verified UPI"}, ${txn.counterparty_bank || ""}. Note: ${txn.description}. Balance after payment is ${bal}.`;
  }

  function openReceiptModal(txn, speakDetails = true) {
    if (!txn) return;
    state.activeReceiptTxn = txn;
    const isCredit = txn.direction === "credit";

    $("incoming-notification").classList.add("hidden");
    $("notif-dot").classList.add("hidden");

    $("receipt-title").textContent = isCredit ? "Money Received" : "Payment Sent";
    $("receipt-amount").textContent = `${isCredit ? "+" : "-"}${formatRupees(txn.amount)}`;
    $("receipt-amount").style.color = isCredit ? "var(--accent-emerald)" : "var(--text-primary)";

    const rows = [
      [isCredit ? "From" : "To", txn.counterparty_name],
      ["UPI ID", txn.counterparty_upi || "Verified UPI"],
      ["Linked Bank", txn.counterparty_bank || "SightPay Demo Bank"],
      ["Note", txn.description || "UPI Transaction"],
      ["Date & Time", txn.date_label || "Just now"],
      ["Updated Balance", formatRupees(txn.balance_after)],
      ["Reference ID", `SPAY-${txn.id || "DEMO"}`],
    ];

    $("receipt-details").innerHTML = rows
      .map(
        ([k, v]) =>
          `<div class="receipt-kv"><span class="receipt-k">${escapeHtml(k)}</span><span class="receipt-v">${escapeHtml(v)}</span></div>`
      )
      .join("");

    $("receipt-modal").classList.remove("hidden");
    if (speakDetails) {
      Voice.speak(buildReceiptSpeech(txn));
    }
  }

  function closeReceiptModal() {
    $("receipt-modal").classList.add("hidden");
  }

  // --- Core Voice Command Actions ---
  async function handleCheckBalance() {
    const res = await API.getBalance();
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "Could not check balance.");
      return;
    }
    switchTab("home");
    Feedback.success();
    await refreshAccountPanels();
    Voice.speak(res.data.spoken_summary);
  }

  async function handleHistory() {
    const res = await API.getHistory(10);
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "Could not load transaction history.");
      return;
    }
    switchTab("history");
    Feedback.success();
    state.transactions = res.data.transactions || [];
    state.lastTransactionSpoken = res.data.last_transaction_spoken || res.data.spoken_summary;
    renderHistoryUI(state.transactions, res.data.last_transaction);
    Voice.speak(state.lastTransactionSpoken);
  }

  async function handleOpenCameraQr() {
    switchTab("scan");
    Feedback.success();
    await QRScanner.startCamera();
  }

  async function handleOpenCashCounter() {
    if (!CashCounter) return;
    closeReceiptModal();
    switchTab("cash");
    Feedback.success();
    await CashCounter.open();
  }

  async function handleHelpMe() {
    const res = await API.createAlert("help_me", "User triggered 'Help me' voice command");
    if (!res.ok) {
      Feedback.error();
      Voice.speak(res.data.error || "Could not create alert.");
      return;
    }
    showSafetyBanner(res.data);
    Voice.speak(res.data.spoken_summary, { assertive: true });
    await refreshAccountPanels();
  }

  async function handleLockApp() {
    const res = await API.logout();
    Feedback.listeningStop();
    setLockedView(
      (res.ok && res.data.spoken_summary) ||
        "SightPay locked. Touch any number to hear it, and long press to select your PIN."
    );
  }

  function handleHelpCommands() {
    Feedback.success();
    Voice.speak(
      "You can control everything by voice. Say: Go to home screen. Open Pay. Pay money to Steve. " +
        "Check balance. History, to hear your last transaction. Turn on camera to scan any UPI, or Start practice QR. " +
        "Move to More Options or Settings. Change language to English, Hindi, or Kannada. " +
        "Turn on high contrast or large text. Change PIN. Speak slower or faster. Pay electricity bill. " +
        "Simulate incoming money. Open notification. Help me. Or Lock."
    );
  }

  function applyVoiceLanguageChange(langCode, label) {
    Voice.setLanguage(langCode);
    const sel = $("select-language");
    if (sel) sel.value = langCode;
    Feedback.success();
    Voice.speak(`Voice language changed to ${label}.`);
  }

  function applyDisplayToggle(mode, rawLower) {
    const isContrast = mode === "contrast";
    const cls = isContrast ? "high-contrast" : "large-text";
    const key = isContrast ? "sightpay_high_contrast" : "sightpay_large_text";
    const currentlyOn = document.body.classList.contains(cls);

    let next = !currentlyOn;
    if (/\b(on|enable|activate|bigger|increase)\b/.test(rawLower)) next = true;
    else if (/\b(off|disable|normal|default)\b/.test(rawLower)) next = false;

    localStorage.setItem(key, next ? "1" : "0");
    applyAccessibilityPrefs();
    Feedback.success();
    const label = isContrast ? "High contrast mode" : "Large text mode";
    Voice.speak(`${label} turned ${next ? "on" : "off"}.`);
  }

  // --- Conversational Multi-Turn Voice Command Processor ---
  async function processCommand(rawText) {
    const trimmed = String(rawText || "").trim();
    const heardEl = $("heard-transcript");
    if (heardEl) {
      if (trimmed) {
        heardEl.textContent = `Heard: “${trimmed}”`;
        heardEl.classList.remove("hidden");
      } else {
        heardEl.classList.add("hidden");
      }
    }

    if (!trimmed) {
      Feedback.warning();
      Voice.speak("I did not hear anything. Tap the voice orb or double-press Volume Down to speak.");
      return;
    }

    // Instant 0ms local parsing first (avoids mobile tunnel lag and never drops standalone numbers!)
    let parsed;
    if (Intent.hasConfig()) {
      parsed = Intent.parseLocal(trimmed, state.contacts);
    } else {
      const apiParse = await API.parseIntent(trimmed);
      parsed = apiParse.ok ? apiParse.data : Intent.parseLocal(trimmed, state.contacts);
    }

    // Always extract any spoken number directly as a rock-solid fallback ("500", "₹500", "Rs. 500.", "five hundred")
    const directAmount = Intent.extractAmountFromRaw(trimmed).amount;
    if (parsed.extracted_amount === null || parsed.extracted_amount === undefined) {
      parsed.extracted_amount = directAmount;
    }

    // 1. If waiting for YES/NO confirmation on a payment or bill:
    if (state.pendingAction) {
      if (parsed.intent === "confirm_yes") {
        await confirmPendingAction();
        return;
      }
      if (parsed.intent === "confirm_no") {
        cancelPendingConfirmation(true, "Cancelled. No money was sent.");
        return;
      }
      if (parsed.intent === "repeat") {
        Voice.repeatLast();
        return;
      }
      cancelPendingConfirmation(
        true,
        `I heard “${trimmed}”, which was not a clear yes. For safety, payment was cancelled.`
      );
      return;
    }

    // 2. Conversational Turn: waiting for amount after opening recipient's UPI (or standing on Pay tab with a selected payee and speaking a number!)
    const spokenAmt = parsed.amount ?? parsed.extracted_amount ?? directAmount;
    const isStandaloneAmountOnPayTab =
      state.activeTab === "pay" &&
      state.selectedPayee &&
      spokenAmt !== null &&
      spokenAmt !== undefined &&
      (parsed.intent === "unknown" || (parsed.intent === "send_money" && !parsed.contact));

    if ((state.dialogMode === "awaiting_amount" && state.selectedPayee) || isStandaloneAmountOnPayTab) {
      if (parsed.intent === "confirm_no") {
        state.dialogMode = "idle";
        Voice.speak("Cancelled entering amount.");
        return;
      }
      if (spokenAmt !== null && spokenAmt !== undefined) {
        state.dialogMode = "idle";
        const amtInput = $("upi-amount-input");
        amtInput.value = String(spokenAmt);
        amtInput.classList.add("amount-entered-flash");
        window.setTimeout(() => amtInput.classList.remove("amount-entered-flash"), 700);
        Feedback.success();

        const qrInfo = state.selectedPayee.is_qr
          ? { upiId: state.selectedPayee.upi_id, bankName: state.selectedPayee.bank_name }
          : null;
        await initiateTransfer(state.selectedPayee.contact_name, spokenAmt, qrInfo, true);
        return;
      }
      // If the user switched to another explicit command (like "check balance", "go home", or "lock"), fall through!
      if (parsed.intent === "unknown") {
        Voice.speakThenListen(
          `I heard ${trimmed}. Please say a number in rupees for ${state.selectedPayee.full_name}, such as 500.`,
          getVoiceCallbacks()
        );
        return;
      }
      state.dialogMode = "idle";
    }

    // 3. Conversational Turn: waiting for a friend's name after "pay money to a friend"
    if (state.dialogMode === "awaiting_contact") {
      if (parsed.intent === "confirm_no") {
        state.dialogMode = "idle";
        Voice.speak("Cancelled.");
        return;
      }
      const candidateName = parsed.contact || parsed.extracted_contact || trimmed;
      const found = findLocalContact(candidateName);
      if (found) {
        state.dialogMode = "idle";
        const maybeAmt = parsed.amount ?? parsed.extracted_amount;
        if (maybeAmt) {
          await initiateTransfer(found.contact_name, maybeAmt, null, true);
        } else {
          openPayeeStage(found, true, null, true);
        }
        return;
      }
      if (parsed.intent === "unknown") {
        const names = state.contacts.map((c) => c.contact_name).join(", ");
        Voice.speakThenListen(
          `I couldn't find ${trimmed}. Please say a saved friend's name such as ${names}.`,
          getVoiceCallbacks()
        );
        return;
      }
      state.dialogMode = "idle";
    }

    // 4. Standard Intents
    if (parsed.intent === "send_money") {
      // Case A: Both contact & amount given ("pay 500 to Steve")
      if (parsed.contact && parsed.amount !== null && parsed.amount !== undefined) {
        await initiateTransfer(parsed.contact, parsed.amount, null, true);
        return;
      }
      // Case B: Contact given, no amount yet ("pay money to Steve" / "pay amount to Steve")
      if (parsed.contact && (parsed.amount === null || parsed.amount === undefined)) {
        const found = findLocalContact(parsed.contact);
        if (found) {
          openPayeeStage(found, true, null, true);
          return;
        }
        const names = state.contacts.map((c) => c.contact_name).join(", ");
        Feedback.error();
        Voice.speak(`Contact ${parsed.contact} was not found. Your saved UPI contacts are ${names}.`);
        return;
      }
      // Case C: "pay money to a friend" (no name yet) -> open Pay tab & ask who!
      switchTab("pay");
      state.dialogMode = "awaiting_contact";
      const names = state.contacts.slice(0, 4).map((c) => c.contact_name).join(", ");
      Voice.speakThenListen(
        `Opened Pay. Who would you like to pay? You can say ${names}.`,
        getVoiceCallbacks()
      );
      return;
    }

    if (parsed.needs_clarification) {
      Feedback.warning();
      Voice.speak(parsed.clarification_prompt || "Please repeat your command clearly.");
      return;
    }

    switch (parsed.intent) {
      case "nav_home":
        closeReceiptModal();
        switchTab("home");
        Feedback.success();
        Voice.speak("Opened Home screen.");
        break;
      case "nav_pay":
        closeReceiptModal();
        switchTab("pay");
        if (state.contacts.length && !state.selectedPayee) {
          openPayeeStage(state.contacts[0], false);
        }
        Feedback.success();
        Voice.speak("Opened Pay screen. Say pay money to Steve, or pick a saved UPI contact.");
        break;
      case "nav_settings":
        closeReceiptModal();
        switchTab("settings");
        Feedback.success();
        Voice.speak(
          "Opened More Options and Settings. You can say change language to English, Hindi, or Kannada, turn on high contrast, turn on large text, speak slower, speak faster, or change PIN."
        );
        break;
      case "change_language":
        closeReceiptModal();
        switchTab("settings");
        Feedback.success();
        Voice.speakThenListen(
          "Which voice language would you like? Say English, Hindi, or Kannada.",
          getVoiceCallbacks()
        );
        break;
      case "set_language_en":
        applyVoiceLanguageChange("en-IN", "English India");
        break;
      case "set_language_hi":
        applyVoiceLanguageChange("hi-IN", "Hindi");
        break;
      case "set_language_kn":
        applyVoiceLanguageChange("kn-IN", "Kannada");
        break;
      case "toggle_high_contrast":
        applyDisplayToggle("contrast", trimmed.toLowerCase());
        break;
      case "toggle_large_text":
        applyDisplayToggle("large_text", trimmed.toLowerCase());
        break;
      case "change_pin": {
        closeReceiptModal();
        const currentUsername = state.user ? state.user.username : "asha_demo";
        await API.logout();
        setLockedView();
        const userSelect = $("select-demo-user");
        if (userSelect) userSelect.value = currentUsername;
        Keypad.setCustomPinMode(true);
        break;
      }
      case "start_qr_practice":
        closeReceiptModal();
        switchTab("scan");
        Feedback.success();
        QRScanner.startPracticeSim();
        break;
      case "open_notifications":
        if (state.latestIncomingTxn) {
          openReceiptModal(state.latestIncomingTxn, true);
        } else if (state.transactions.length) {
          openReceiptModal(state.transactions[0], true);
        } else {
          Voice.speak("You have no notifications or receipts yet.");
        }
        break;
      case "check_balance":
        closeReceiptModal();
        await handleCheckBalance();
        break;
      case "history":
        closeReceiptModal();
        await handleHistory();
        break;
      case "scan_qr":
        closeReceiptModal();
        await handleOpenCameraQr();
        break;
      case "count_cash":
        await handleOpenCashCounter();
        break;
      case "pay_electricity_bill":
        closeReceiptModal();
        await initiateBillPayment("electricity");
        break;
      case "receive_money_demo":
        await triggerIncomingMoney("Steve", 750);
        break;
      case "help":
        handleHelpCommands();
        break;
      case "help_me":
        await handleHelpMe();
        break;
      case "lock":
        await handleLockApp();
        break;
      case "repeat":
        Voice.repeatLast();
        break;
      case "speak_slower":
        Voice.speakSlower();
        break;
      case "speak_faster":
        Voice.speakFaster();
        break;
      default:
        Feedback.warning();
        Voice.speak("Sorry, I did not understand that. Say 'help' to hear what you can ask.");
        break;
    }
  }

  function findLocalContact(name) {
    const q = String(name || "").trim().toLowerCase();
    if (!q) return null;
    return (
      state.contacts.find(
        (c) =>
          c.contact_name.toLowerCase() === q ||
          c.full_name.toLowerCase() === q ||
          c.upi_id.toLowerCase() === q
      ) || null
    );
  }

  // --- Voice Orb UI State ---
  function updateMicOrbUI(listening) {
    const orb = $("btn-tap-to-speak");
    const badge = $("assistant-state-badge");
    if (orb) {
      orb.classList.toggle("listening", listening);
      orb.setAttribute("aria-pressed", String(listening));
    }
    if (badge) {
      badge.classList.toggle("listening", listening);
      badge.textContent = listening
        ? "Listening… Speak anytime (tap orb to stop)"
        : "Assistant Ready";
    }
  }

  function getVoiceCallbacks() {
    return {
      onStateChange: updateMicOrbUI,
      onInterim: (partial) => {
        const el = $("heard-transcript");
        if (el) {
          el.textContent = `Listening: “${partial}”`;
          el.classList.remove("hidden");
        }
      },
      onResult: (transcript) => processCommand(transcript),
      onError: (msg) => {
        Feedback.error();
        Voice.speak(msg, { assertive: true });
      },
    };
  }

  function activateVoiceAssistant(sourceLabel = null) {
    if (!state.authenticated) return;
    if (sourceLabel) {
      const badge = $("assistant-state-badge");
      if (badge) badge.textContent = `${sourceLabel}`;
    }
    Voice.startListening(getVoiceCallbacks());
  }

  // --- PIN Submit (Login OR Set Custom PIN) ---
  async function handlePinSubmit(isCustomSetup = false) {
    if (Biometric && Biometric.cancelPendingPrompt) Biometric.cancelPendingPrompt();
    showLockFeedback("");
    const username = $("select-demo-user").value;
    if (Keypad.getLength() < 4) {
      Feedback.error();
      const msg = "Please select 4 digits on the keypad.";
      showLockFeedback(msg, true);
      Voice.speak(msg, { updateStatusBar: false });
      return;
    }

    const pin = Keypad.consumePin();

    if (isCustomSetup) {
      const res = await API.setCustomPin(username, pin);
      if (!res.ok) {
        Feedback.error();
        const msg = res.data.error || "Could not save custom PIN.";
        showLockFeedback(msg, true);
        Voice.speak(msg, { updateStatusBar: false });
        return;
      }
      Feedback.success();
      Keypad.setCustomPinMode(false);
      showLockFeedback("Custom PIN saved! Now enter your new PIN to unlock.", false);
      Voice.speak(res.data.spoken_summary, { updateStatusBar: false });
      return;
    }

    const res = await API.login(username, pin);
    if (!res.ok) {
      Feedback.error();
      const errMsg = res.data.error || "Incorrect PIN.";
      showLockFeedback(errMsg, true);
      Voice.speak(errMsg, { updateStatusBar: false });
      return;
    }

    if (res.data.safety) state.safety = res.data.safety;
    if (Gestures.enableMotionSensor) Gestures.enableMotionSensor();
    Feedback.success();
    await setUnlockedView(res.data.user, res.data.spoken_summary);
  }

  // --- Event Binding ---
  function bindEvents() {
    // Lock Screen events
    const pinVoiceBtn = $("pin-voice-banner");
    if (pinVoiceBtn) {
      pinVoiceBtn.addEventListener("click", () => {
        Feedback.keyPress();
        const selected = getSelectedDemoUserObj();
        const bioReady =
          Biometric &&
          Biometric.support.platformAvailable &&
          selected &&
          selected.biometric_enabled;
        const guide = bioReady
          ? "Welcome to SightPay accessible banking. Tap Sign in with fingerprint at the top for quick biometric unlock, or enter your 4-digit PIN below. Touch any number to hear it, and hold to select."
          : "Welcome to SightPay accessible banking. Enter your 4-digit PIN to unlock. Touch any number on the screen to hear what number it is, and hold the same number to select it. Or tap Set Custom PIN to choose your own PIN.";
        Voice.speak(guide, { updateStatusBar: false });
      });
    }

    const fpSignInBtn = $("btn-fingerprint-signin");
    if (fpSignInBtn) fpSignInBtn.addEventListener("click", () => handleRealFingerprintSignIn({ isAutoLaunch: false }));

    const fpExplicitRetryBtn = $("btn-biometric-explicit-retry");
    if (fpExplicitRetryBtn) fpExplicitRetryBtn.addEventListener("click", handleExplicitBiometricRetry);

    const fpSimBtn = $("btn-fingerprint-sim");
    if (fpSimBtn) fpSimBtn.addEventListener("click", () => handleSimulatedBiometricSignIn("success"));

    document.querySelectorAll("[data-bio-sim]").forEach((btn) => {
      btn.addEventListener("click", () => {
        handleSimulatedBiometricSignIn(btn.getAttribute("data-bio-sim"));
      });
    });

    const homeEnrollBio = $("btn-home-enroll-bio");
    if (homeEnrollBio) homeEnrollBio.addEventListener("click", handleEnrollFingerprint);

    const settingsEnrollBio = $("btn-settings-enroll-bio");
    if (settingsEnrollBio) settingsEnrollBio.addEventListener("click", handleEnrollFingerprint);

    const settingsDisableBio = $("btn-settings-disable-bio");
    if (settingsDisableBio) settingsDisableBio.addEventListener("click", handleDisableFingerprint);

    $("select-demo-user").addEventListener("change", () => {
      if (Biometric && Biometric.cancelPendingPrompt) Biometric.cancelPendingPrompt();
      state.biometricFailedCount = 0;
      state.biometricLimitReached = false;
      Keypad.clear(true);
      showLockFeedback("");
      refreshLockBiometricUI();
    });

    $("btn-toggle-pin-mode").addEventListener("click", () => {
      showLockFeedback("");
      Keypad.setCustomPinMode(!Keypad.isCustomPinMode());
    });

    $("btn-unlock").addEventListener("click", () => handlePinSubmit(Keypad.isCustomPinMode()));

    $("btn-demo-quick").addEventListener("click", async () => {
      const res = await API.startDemoWalkthrough(true);
      if (!res.ok) {
        showLockFeedback(res.data.error || "Could not start demo login.", true);
        return;
      }
      if (res.data.safety) state.safety = res.data.safety;
      Feedback.success();
      await setUnlockedView(res.data.user, res.data.spoken_summary);
    });

    // Top bar & push notification
    $("btn-lock-app").addEventListener("click", handleLockApp);
    $("btn-dismiss-alert").addEventListener("click", hideSafetyBanner);
    $("btn-notif-bell").addEventListener("click", () => {
      if (state.latestIncomingTxn) {
        openReceiptModal(state.latestIncomingTxn, true);
      } else if (state.transactions.length) {
        openReceiptModal(state.transactions[0], true);
      } else {
        Voice.speak("No recent notifications yet.");
      }
    });
    $("incoming-notification").addEventListener("click", () => {
      if (state.latestIncomingTxn) {
        openReceiptModal(state.latestIncomingTxn, true);
      }
    });

    // Receipt Modal
    $("btn-receipt-close").addEventListener("click", closeReceiptModal);
    $("btn-receipt-speak").addEventListener("click", () => {
      if (state.activeReceiptTxn) {
        Voice.speak(buildReceiptSpeech(state.activeReceiptTxn));
      }
    });

    // Assistant bar controls
    $("btn-tap-to-speak").addEventListener("click", () => activateVoiceAssistant("Voice Active"));
    $("btn-repeat-top").addEventListener("click", () => Voice.repeatLast());
    $("btn-toggle-cmd-input").addEventListener("click", () => {
      const form = $("text-command-form");
      const open = form.classList.toggle("hidden") === false;
      $("btn-toggle-cmd-input").setAttribute("aria-expanded", String(open));
      if (open) $("input-text-command").focus();
    });
    $("text-command-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("input-text-command");
      const text = input.value.trim();
      input.value = "";
      processCommand(text);
    });

    // Home Tiles
    $("btn-speak-balance").addEventListener("click", handleCheckBalance);
    $("tile-balance").addEventListener("click", handleCheckBalance);
    $("tile-history").addEventListener("click", handleHistory);
    $("tile-scan-qr").addEventListener("click", handleOpenCameraQr);
    const tileCash = $("tile-count-cash");
    if (tileCash) tileCash.addEventListener("click", handleOpenCashCounter);
    $("tile-pay-friend").addEventListener("click", () => {
      switchTab("pay");
      if (state.contacts.length && !state.selectedPayee) {
        openPayeeStage(state.contacts[0], false);
      }
      Voice.speak("Opened Pay. Choose a friend or tap the voice orb and say 'Pay money to Steve'.");
    });

    // Simulate Incoming Money
    $("btn-simulate-incoming").addEventListener("click", () => {
      const sender = $("incoming-sender").value;
      const amt = $("incoming-amount").value;
      if ("Notification" in window && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
      }
      triggerIncomingMoney(sender, amt);
    });

    // Pay / UPI Stage
    document.querySelectorAll(".chip-btn[data-amt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("upi-amount-input").value = btn.getAttribute("data-amt");
        Feedback.keyPress();
      });
    });

    $("btn-voice-amount").addEventListener("click", () => {
      if (state.selectedPayee) {
        state.dialogMode = "awaiting_amount";
        Voice.speakThenListen(
          `How much amount would you like to pay to ${state.selectedPayee.full_name}?`,
          getVoiceCallbacks()
        );
      } else {
        activateVoiceAssistant();
      }
    });

    $("upi-pay-form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!state.selectedPayee) {
        Voice.speak("Please choose a UPI contact first, or say 'pay money to Steve'.");
        return;
      }
      const amt = $("upi-amount-input").value;
      const qrInfo = state.selectedPayee.is_qr
        ? { upiId: state.selectedPayee.upi_id, bankName: state.selectedPayee.bank_name }
        : null;
      initiateTransfer(state.selectedPayee.contact_name, amt, qrInfo, true);
    });

    $("btn-confirm-yes").addEventListener("click", confirmPendingAction);
    $("btn-confirm-no").addEventListener("click", () =>
      cancelPendingConfirmation(true, "Payment cancelled. No money was sent.")
    );

    // History
    $("btn-read-last-txn").addEventListener("click", () => {
      if (state.lastTransactionSpoken) Voice.speak(state.lastTransactionSpoken);
      else handleHistory();
    });

    // Bottom Navigation
    document.querySelectorAll(".nav-item[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.getAttribute("data-tab");
        if (tab === "history") handleHistory();
        else switchTab(tab);
      });
    });

    // Settings
    $("settings-pin-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("settings-new-pin");
      const newPin = input.value.trim();
      input.value = "";
      if (!state.user) return;
      const res = await API.setCustomPin(state.user.username, newPin);
      if (!res.ok) {
        Feedback.error();
        Voice.speak(res.data.error || "Could not update PIN.");
        return;
      }
      Feedback.success();
      Voice.speak(res.data.spoken_summary);
    });

    $("select-language").addEventListener("change", (e) => {
      Voice.setLanguage(e.target.value);
      Voice.speak(`Language set to ${e.target.options[e.target.selectedIndex].text}.`, {
        saveAsLast: false,
      });
    });
    $("btn-slower").addEventListener("click", () => Voice.speakSlower());
    $("btn-faster").addEventListener("click", () => Voice.speakFaster());

    $("btn-high-contrast").addEventListener("click", () => {
      const next = !document.body.classList.contains("high-contrast");
      localStorage.setItem("sightpay_high_contrast", next ? "1" : "0");
      applyAccessibilityPrefs();
      Voice.speak(`High contrast mode ${next ? "on" : "off"}.`, { saveAsLast: false });
    });

    $("btn-large-text").addEventListener("click", () => {
      const next = !document.body.classList.contains("large-text");
      localStorage.setItem("sightpay_large_text", next ? "1" : "0");
      applyAccessibilityPrefs();
      Voice.speak(`Large text mode ${next ? "on" : "off"}.`, { saveAsLast: false });
    });

    $("btn-help-me").addEventListener("click", handleHelpMe);
    $("btn-reset-demo-unlocked").addEventListener("click", async () => {
      const res = await API.resetDemoData();
      hideSafetyBanner();
      if (res.ok) setLockedView(res.data.spoken_summary);
    });
  }

  // --- Bootstrap (Instant Voice Instructions — Zero Network Wait!) ---
  async function bootstrap() {
    applyAccessibilityPrefs();
    renderCapabilities();
    bindEvents();
    if (window.SightPayPWA) window.SightPayPWA.init();

    Keypad.init((isCustomMode) => handlePinSubmit(isCustomMode));

    // Show sign-in screen immediately (biometric auto-start runs as soon as checkSupport + session finish)
    setLockedView();

    Gestures.init({
      canWake: () => state.authenticated,
      isArrowBlocked: () => QRScanner.isPracticeActive(),
      onWake: (sourceLabel) => activateVoiceAssistant(sourceLabel),
      onStop: () => Voice.stopListening(true),
    });

    QRScanner.init({
      onScanned: (qrPayee) => {
        openPayeeStage(
          {
            contact_name: qrPayee.name,
            full_name: qrPayee.name,
            upi_id: qrPayee.upiId,
            bank_name: qrPayee.bankName,
            account_last4: "UPI",
            is_qr: true,
          },
          !qrPayee.amount,
          qrPayee.amount,
          !qrPayee.amount
        );

        if (qrPayee.amount) {
          initiateTransfer(
            qrPayee.name,
            qrPayee.amount,
            { upiId: qrPayee.upiId, bankName: qrPayee.bankName },
            true
          );
        }
      },
    });

    if (CashCounter) {
      CashCounter.init({
        onReturnHome: () => {
          switchTab("home");
          Feedback.keyPress();
          Voice.speak("Returned to Home screen.");
          const homeTile = $("tile-count-cash");
          if (homeTile) homeTile.focus();
        },
      });
    }

    // Run platform biometric check + language config + session lock-reset in parallel
    const [, langRes, sessRes] = await Promise.all([
      Biometric ? Biometric.checkSupport() : Promise.resolve(false),
      API.getLanguageConfig().catch(() => ({ ok: false })),
      API.logout()
        .catch(() => {})
        .then(() => API.getSession())
        .catch(() => ({ ok: false, data: { error: "Cannot reach SightPay backend." } })),
    ]);

    renderCapabilities();

    if (langRes.ok) Intent.setConfig(langRes.data);

    if (!sessRes.ok) {
      showLockFeedback(
        (sessRes.data && sessRes.data.error) || "Cannot reach SightPay backend.",
        true
      );
      refreshLockBiometricUI();
      return;
    }

    if (sessRes.data.safety) state.safety = sessRes.data.safety;
    state.demoUsers = Array.isArray(sessRes.data.demo_users) ? sessRes.data.demo_users : [];

    const userSelect = $("select-demo-user");
    if (userSelect && state.demoUsers.length) {
      userSelect.innerHTML = "";
      state.demoUsers.forEach((u) => {
        const opt = document.createElement("option");
        opt.value = u.username;
        opt.textContent = `${u.full_name} • ${u.upi_id || u.username}`;
        userSelect.appendChild(opt);
      });
    }

    refreshLockBiometricUI();
    state.biometricAutoAttempted = false;
    await runImmediateBiometricFlow();

    // Re-lock automatically if user leaves/minimizes the installed mobile app (>5s avoids locking during quick mic/camera OS permission popups)
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
      } else if (document.visibilityState === "visible" && state.authenticated && hiddenAt > 0) {
        const awayMs = Date.now() - hiddenAt;
        hiddenAt = 0;
        if (awayMs >= 5000) {
          API.logout().catch(() => {});
          setLockedView();
          state.biometricAutoAttempted = false;
          runImmediateBiometricFlow();
        }
      }
    });
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
