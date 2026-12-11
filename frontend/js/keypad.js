/**
 * SightPay Blind-Accessible Touch-to-Announce & Long-Press-to-Select PIN Keypad
 *
 * Behavior (per user requirements):
 * 1. Touching/pressing any digit immediately speaks the digit aloud ("Five — hold to select")
 *    so a blind user knows which number their finger is on.
 * 2. Long-pressing (~550ms) the same number selects it into the PIN buffer with a distinct
 *    chime + haptic confirmation + radial fill animation.
 * 3. Automatically submits once 4 digits are selected (for both Unlock & Set Custom PIN modes).
 * 4. Optional toggle to Quick Tap Mode for sighted testers if desired.
 * 5. Entered PIN stays strictly in memory (never logged, never in URLs or storage).
 */

window.SightPayKeypad = (function () {
  const PIN_LENGTH = 4;
  const MAX_LENGTH = 6;
  const LONG_PRESS_MS = 550;

  const DIGIT_WORDS = {
    "0": "Zero",
    "1": "One",
    "2": "Two",
    "3": "Three",
    "4": "Four",
    "5": "Five",
    "6": "Six",
    "7": "Seven",
    "8": "Eight",
    "9": "Nine",
  };

  let buffer = "";
  let blindLongPressMode = true;
  let customPinSetupMode = false;
  let onAutoSubmit = null;
  let holdTimer = null;
  let activeButton = null;
  let longPressFired = false;

  function renderDots() {
    const dotsContainer = document.getElementById("pin-dots");
    const caption = document.getElementById("pin-count-caption");
    if (!dotsContainer || !caption) return;

    const total = Math.max(PIN_LENGTH, buffer.length);
    dotsContainer.innerHTML = "";
    for (let i = 0; i < total; i += 1) {
      const dot = document.createElement("span");
      dot.className = i < buffer.length ? "pin-dot filled" : "pin-dot";
      dot.setAttribute("aria-hidden", "true");
      dotsContainer.appendChild(dot);
    }

    dotsContainer.setAttribute("aria-label", `${buffer.length} of ${total} PIN digits selected`);
    caption.textContent = customPinSetupMode
      ? `Setting custom PIN: ${buffer.length} of ${PIN_LENGTH} digits selected`
      : `${buffer.length} of ${total} digits selected`;
  }

  function setVoiceCue(text, speakNow = true) {
    const el = document.getElementById("pin-voice-text");
    if (el) el.textContent = text;
    if (speakNow) {
      window.SightPayVoice.speak(text, {
        saveAsLast: false,
        updateStatusBar: false,
      });
    }
  }

  function selectDigit(digit, btnEl = null) {
    if (!/^\d$/.test(digit)) return;
    if (buffer.length >= MAX_LENGTH) {
      window.SightPayFeedback.warning();
      return;
    }

    buffer += digit;
    window.SightPayFeedback.success();
    renderDots();

    if (btnEl) {
      btnEl.classList.add("selected-flash");
      window.setTimeout(() => btnEl.classList.remove("selected-flash"), 260);
    }

    const stepMsg = `Digit ${buffer.length} of ${PIN_LENGTH} selected.`;
    const el = document.getElementById("pin-voice-text");
    if (el) el.textContent = stepMsg;
    window.SightPayVoice.speak(stepMsg, { saveAsLast: false, updateStatusBar: false });

    // Auto-submit once 4 digits are entered!
    if (buffer.length === PIN_LENGTH && typeof onAutoSubmit === "function") {
      window.setTimeout(() => {
        if (buffer.length === PIN_LENGTH) {
          onAutoSubmit(customPinSetupMode);
        }
      }, 320);
    }
  }

  function clearHoldState() {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (activeButton) {
      activeButton.classList.remove("holding");
      activeButton = null;
    }
  }

  function handlePointerDown(btn, digit) {
    clearHoldState();
    longPressFired = false;
    activeButton = btn;

    const word = DIGIT_WORDS[digit] || digit;
    window.SightPayFeedback.keyPress();

    if (!blindLongPressMode) {
      // Quick-tap mode: announce digit & select immediately
      selectDigit(digit, btn);
      return;
    }

    // Blind Mode: touching immediately announces the digit; holding selects it!
    btn.classList.add("holding");
    setVoiceCue(`${word}. Hold to select.`, true);

    holdTimer = window.setTimeout(() => {
      longPressFired = true;
      btn.classList.remove("holding");
      activeButton = null;
      selectDigit(digit, btn);
    }, LONG_PRESS_MS);
  }

  function handlePointerUpOrCancel() {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (activeButton) {
      activeButton.classList.remove("holding");
      activeButton = null;
    }
  }

  function backspace() {
    if (buffer.length === 0) return;
    buffer = buffer.slice(0, -1);
    window.SightPayFeedback.keyPress();
    renderDots();
    setVoiceCue(`Deleted last digit. ${buffer.length} digits selected.`, true);
  }

  function clear(silent = false) {
    buffer = "";
    renderDots();
    if (!silent) {
      window.SightPayFeedback.keyPress();
      setVoiceCue("PIN cleared. Touch any number to hear it, and hold to select.", true);
    }
  }

  function consumePin() {
    const copy = buffer;
    buffer = "";
    renderDots();
    return copy;
  }

  function setCustomPinMode(enabled) {
    customPinSetupMode = Boolean(enabled);
    buffer = "";
    renderDots();

    const toggleBtn = document.getElementById("btn-toggle-pin-mode");
    const submitBtn = document.getElementById("btn-unlock");
    const subtitle = document.getElementById("lock-subtitle");

    if (toggleBtn) {
      toggleBtn.setAttribute("aria-pressed", String(customPinSetupMode));
      toggleBtn.textContent = customPinSetupMode ? "Back to Login" : "Set Custom PIN";
    }
    if (submitBtn) {
      submitBtn.textContent = customPinSetupMode ? "Save Custom PIN" : "Unlock SightPay";
    }
    if (subtitle) {
      subtitle.textContent = customPinSetupMode
        ? "Choose any 4-digit PIN • Touch to hear, long-press to select"
        : "Touch any number to hear • Long-press to select";
    }

    const msg = customPinSetupMode
      ? "Set Custom PIN mode active. Touch any number to hear it and long press 4 numbers to create your new PIN."
      : "Login mode active. Touch any number to hear it and long press your 4-digit PIN to unlock.";
    setVoiceCue(msg, true);
  }

  function toggleKeypadStyle() {
    blindLongPressMode = !blindLongPressMode;
    const styleBtn = document.getElementById("btn-keypad-style");
    if (styleBtn) {
      styleBtn.setAttribute("aria-pressed", String(blindLongPressMode));
      styleBtn.textContent = blindLongPressMode
        ? "Mode: Long-Press Select (Blind Mode)"
        : "Mode: Quick Single-Tap";
    }
    setVoiceCue(
      blindLongPressMode
        ? "Blind long-press mode enabled. Touch any number to hear it, then hold to select."
        : "Quick single-tap mode enabled. Tap any number once to enter it.",
      true
    );
  }

  function init(autoSubmitCb) {
    onAutoSubmit = autoSubmitCb;
    renderDots();

    const keypad = document.getElementById("private-keypad");
    if (keypad) {
      const digitButtons = keypad.querySelectorAll("button[data-digit]");
      digitButtons.forEach((btn) => {
        const digit = btn.getAttribute("data-digit");

        btn.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          handlePointerDown(btn, digit);
        });
        btn.addEventListener("pointerup", handlePointerUpOrCancel);
        btn.addEventListener("pointerleave", handlePointerUpOrCancel);
        btn.addEventListener("pointercancel", handlePointerUpOrCancel);

        // Keyboard accessibility: focus announces digit; Enter/Space selects it
        btn.addEventListener("focus", () => {
          const word = DIGIT_WORDS[digit] || digit;
          setVoiceCue(`${word}. Press Enter or long-press to select.`, true);
        });
        btn.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectDigit(digit, btn);
          }
        });
      });
    }

    const clearBtn = document.getElementById("key-clear");
    if (clearBtn) clearBtn.addEventListener("click", () => clear(false));

    const backBtn = document.getElementById("key-backspace");
    if (backBtn) backBtn.addEventListener("click", () => backspace());

    const styleBtn = document.getElementById("btn-keypad-style");
    if (styleBtn) styleBtn.addEventListener("click", toggleKeypadStyle);

    // Physical keyboard number entry while on lock screen
    document.addEventListener("keydown", (event) => {
      const lockedView = document.getElementById("view-locked");
      if (!lockedView || lockedView.classList.contains("hidden")) return;
      const tag = (event.target && event.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (/^\d$/.test(event.key)) {
        event.preventDefault();
        selectDigit(event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        backspace();
      } else if (event.key === "Escape") {
        event.preventDefault();
        clear(false);
      } else if (event.key === "Enter" && buffer.length >= 4 && typeof onAutoSubmit === "function") {
        event.preventDefault();
        onAutoSubmit(customPinSetupMode);
      }
    });
  }

  return {
    init,
    clear,
    consumePin,
    getLength: () => buffer.length,
    setCustomPinMode,
    isCustomPinMode: () => customPinSetupMode,
  };
})();
