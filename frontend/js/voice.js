/**
 * SightPay Voice Engine (v4 — Mobile & Desktop Reliable SpeechRecognition)
 *
 * Fixes applied for Android Chrome, iOS Safari, and Desktop Chrome/Edge:
 * 1. Uses `continuous = false` (required for reliable Android Chrome voice recognition)
 *    while keeping the assistant patiently active across `no-speech` silence pauses until
 *    the user speaks a command or explicitly taps Stop / presses Escape.
 * 2. Starts `rec.start()` synchronously inside the user tap gesture (no AudioContext chime
 *    fighting the phone microphone during `onstart`).
 * 3. Handles `onspeechstart`, `onaudiostart`, `language-not-supported` (auto-fallback to
 *    device default language), and `network` errors explicitly instead of silently looping.
 */

window.SightPayVoice = (function () {
  const SpeechRecognitionCtor =
    window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const hasTTS =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance === "function";

  const support = {
    stt: Boolean(SpeechRecognitionCtor),
    tts: hasTTS,
  };

  const MAX_SILENT_RETRIES = 10;

  let recognition = null;
  let userWantsListening = false;
  let isCurrentlyActive = false;
  let restartTimer = null;
  let fallbackDeliverTimer = null;
  let activeCallbacks = null;
  let silentRetries = 0;
  let networkRetries = 0;
  let overrideLang = null;

  let language = localStorage.getItem("sightpay_lang") || "en-IN";
  let speechRate = parseFloat(localStorage.getItem("sightpay_rate") || "1.0");
  if (Number.isNaN(speechRate) || speechRate < 0.6 || speechRate > 1.6) {
    speechRate = 1.0;
  }
  let lastSpokenText =
    "Welcome to SightPay. Touch any number to hear it, and long press to enter your PIN.";

  // Pre-warm speech voices immediately on script load to eliminate first-utterance lag
  if (hasTTS) {
    try {
      window.speechSynthesis.getVoices();
    } catch (_err) {}
  }

  let startupSpoken = false;
  function speakStartupPrompt(text) {
    if (!text) return;
    startupSpoken = false;

    const vt = document.getElementById("pin-voice-text");
    if (vt) vt.textContent = text;
    window.SightPayFeedback.announceScreenReader(text, false);

    if (!support.tts) return;

    function fireUtterance() {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = language;
        u.rate = speechRate;
        u.onstart = () => {
          startupSpoken = true;
        };
        window.speechSynthesis.speak(u);
      } catch (_err) {}
    }

    // Attempt immediately on load (works instantly on Desktop & unlocked browsers)
    fireUtterance();

    // Retry once when voices finish loading asynchronously on Android Chrome
    if (typeof window.speechSynthesis.addEventListener === "function") {
      const onVoicesReady = () => {
        if (!startupSpoken) fireUtterance();
      };
      window.speechSynthesis.addEventListener("voiceschanged", onVoicesReady, { once: true });
    }

    // Mobile Chrome / iOS Safari autoplay policy strictly requires a real `click` or `touchend`
    // before unlocking SpeechSynthesis. Trigger immediately on first tap anywhere outside digits!
    const unlockAndSpeak = (e) => {
      document.removeEventListener("touchend", unlockAndSpeak, true);
      document.removeEventListener("click", unlockAndSpeak, true);
      if (startupSpoken) return;
      if (e.target && e.target.closest("button[data-digit]")) {
        startupSpoken = true;
        return;
      }
      fireUtterance();
    };
    document.addEventListener("touchend", unlockAndSpeak, { capture: true, passive: true });
    document.addEventListener("click", unlockAndSpeak, { capture: true });
  }

  function updateRateBadge() {
    const badge = document.getElementById("speech-rate-label");
    if (badge) {
      badge.textContent = `${speechRate.toFixed(1)}x`;
    }
  }

  function clearTimers() {
    if (restartTimer) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (fallbackDeliverTimer) {
      window.clearTimeout(fallbackDeliverTimer);
      fallbackDeliverTimer = null;
    }
  }

  function speak(text, options = {}) {
    const {
      assertive = false,
      saveAsLast = true,
      updateStatusBar = true,
      onEnd = null,
    } = options;

    if (!text) return;

    if (saveAsLast) {
      lastSpokenText = text;
    }

    if (updateStatusBar) {
      const outputEl = document.getElementById("spoken-output");
      if (outputEl) outputEl.textContent = text;
    }

    window.SightPayFeedback.announceScreenReader(text, assertive);

    if (!support.tts) {
      if (typeof onEnd === "function") {
        window.setTimeout(onEnd, 150);
      }
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = language;
      utterance.rate = speechRate;
      utterance.pitch = 1.0;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (typeof onEnd === "function") onEnd();
      };
      utterance.onend = done;
      utterance.onerror = done;
      window.speechSynthesis.speak(utterance);
    } catch (_err) {
      if (typeof onEnd === "function") onEnd();
    }
  }

  function stopSpeaking() {
    if (support.tts) {
      try {
        window.speechSynthesis.cancel();
      } catch (_err) {
        // Ignore
      }
    }
  }

  function repeatLast() {
    if (!lastSpokenText) {
      speak("There is no previous response to repeat yet.", { saveAsLast: false });
      return;
    }
    speak(lastSpokenText, { saveAsLast: false });
  }

  function setRate(nextRate) {
    speechRate = Math.max(0.6, Math.min(1.6, Math.round(nextRate * 10) / 10));
    localStorage.setItem("sightpay_rate", String(speechRate));
    updateRateBadge();
    return speechRate;
  }

  function speakSlower() {
    const r = setRate(speechRate - 0.2);
    window.SightPayFeedback.success();
    speak(`Speaking slower now at ${r.toFixed(1)} speed.`, { saveAsLast: false });
  }

  function speakFaster() {
    const r = setRate(speechRate + 0.2);
    window.SightPayFeedback.success();
    speak(`Speaking faster now at ${r.toFixed(1)} speed.`, { saveAsLast: false });
  }

  function setLanguage(langCode) {
    language = langCode || "en-IN";
    overrideLang = null;
    localStorage.setItem("sightpay_lang", language);
  }

  function getLanguage() {
    return language;
  }

  function setLiveStatus(text) {
    const badge = document.getElementById("assistant-state-badge");
    if (badge && userWantsListening) {
      badge.textContent = text;
    }
  }

  function stopListening(playStopSound = false) {
    userWantsListening = false;
    silentRetries = 0;
    networkRetries = 0;
    clearTimers();

    const oldRec = recognition;
    recognition = null;
    if (oldRec) {
      try {
        oldRec.onend = null;
        oldRec.onerror = null;
        oldRec.onresult = null;
        oldRec.abort();
      } catch (_err) {
        // Ignore
      }
    }

    const wasActive = isCurrentlyActive;
    isCurrentlyActive = false;

    if (wasActive && playStopSound) {
      window.SightPayFeedback.listeningStop();
    }
    if (activeCallbacks && typeof activeCallbacks.onStateChange === "function") {
      activeCallbacks.onStateChange(false);
    }
  }

  function failWithFriendlyError(message) {
    userWantsListening = false;
    isCurrentlyActive = false;
    silentRetries = 0;
    networkRetries = 0;
    clearTimers();
    recognition = null;
    if (activeCallbacks && typeof activeCallbacks.onStateChange === "function") {
      activeCallbacks.onStateChange(false);
    }
    if (activeCallbacks && typeof activeCallbacks.onError === "function") {
      activeCallbacks.onError(message);
    }
  }

  function launchRecognitionSession() {
    if (!userWantsListening || !SpeechRecognitionCtor) return;
    clearTimers();

    const rec = new SpeechRecognitionCtor();
    recognition = rec;

    // Use selected language (or device default "" if language-not-supported occurred)
    const targetLang = overrideLang !== null ? overrideLang : language;
    if (targetLang) {
      rec.lang = targetLang;
    }
    // CRITICAL for Android Chrome & mobile PWAs: continuous MUST be false so Android
    // reliably captures and returns speech results. Persistence across silence is handled in onend.
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 3;

    let bestTranscript = "";
    let delivered = false;
    let fatalError = false;
    let lastErrorCode = null;

    function deliverTranscript(rawText) {
      const cleaned = String(rawText || "").trim();
      if (!cleaned || delivered) return;
      delivered = true;
      userWantsListening = false;
      isCurrentlyActive = false;
      silentRetries = 0;
      networkRetries = 0;
      clearTimers();

      try {
        rec.onend = null;
        rec.onerror = null;
        rec.stop();
      } catch (_err) {
        // Ignore
      }
      recognition = null;

      if (activeCallbacks && typeof activeCallbacks.onStateChange === "function") {
        activeCallbacks.onStateChange(false);
      }
      if (activeCallbacks && typeof activeCallbacks.onResult === "function") {
        activeCallbacks.onResult(cleaned);
      }
    }

    rec.onstart = () => {
      isCurrentlyActive = true;
      // Subtle vibration only (avoid playing Web Audio chime while mobile mic is opening!)
      if (navigator && typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate([30]);
        } catch (_err) {}
      }
      if (activeCallbacks && typeof activeCallbacks.onStateChange === "function") {
        activeCallbacks.onStateChange(true);
      }
      setLiveStatus("Listening… Speak now (tap orb to stop)");
    };

    rec.onaudiostart = () => {
      setLiveStatus("Mic active… Speak now");
    };

    rec.onspeechstart = () => {
      silentRetries = 0;
      setLiveStatus("Hearing your voice…");
    };

    rec.onresult = (event) => {
      if (delivered) return;

      let combined = "";
      let hasFinal = false;

      for (let i = 0; i < event.results.length; i += 1) {
        const res = event.results[i];
        if (res && res[0] && res[0].transcript) {
          combined += `${res[0].transcript} `;
          if (res.isFinal) hasFinal = true;
        }
      }

      const cleaned = combined.trim();
      if (!cleaned) return;
      bestTranscript = cleaned;
      silentRetries = 0;

      if (activeCallbacks && typeof activeCallbacks.onInterim === "function") {
        activeCallbacks.onInterim(cleaned);
      }

      if (fallbackDeliverTimer) {
        window.clearTimeout(fallbackDeliverTimer);
        fallbackDeliverTimer = null;
      }

      if (hasFinal) {
        deliverTranscript(cleaned);
      } else {
        // Safety net if a mobile browser emits interim text and pauses before finalizing
        fallbackDeliverTimer = window.setTimeout(() => {
          if (!delivered && bestTranscript) {
            deliverTranscript(bestTranscript);
          }
        }, 1600);
      }
    };

    rec.onerror = (event) => {
      if (delivered) return;
      lastErrorCode = event.error || "unknown";

      if (lastErrorCode === "no-speech") {
        // Silence before user starts speaking — handled cleanly in onend!
        return;
      }

      if (lastErrorCode === "aborted") {
        return;
      }

      if (lastErrorCode === "language-not-supported" && overrideLang === null) {
        // Fallback to device default speech recognition language
        overrideLang = "";
        return;
      }

      if (lastErrorCode === "network") {
        networkRetries += 1;
        if (networkRetries <= 1) {
          return;
        }
        fatalError = true;
        failWithFriendlyError(
          "Voice recognition network error. Chrome/Android needs an active internet connection for speech recognition. Check your connection or tap 'Type' to run commands."
        );
        return;
      }

      fatalError = true;
      if (lastErrorCode === "not-allowed" || lastErrorCode === "service-not-allowed") {
        failWithFriendlyError(
          "Microphone permission was denied. Please allow Microphone access in your browser site settings, then tap the mic orb again."
        );
      } else if (lastErrorCode === "audio-capture") {
        failWithFriendlyError(
          "No working microphone was detected. Check that no other app is using your mic, or tap 'Type'."
        );
      } else {
        failWithFriendlyError(
          `Voice recognition stopped (${lastErrorCode}). Tap the mic orb to try again, or tap 'Type'.`
        );
      }
    };

    rec.onend = () => {
      if (delivered || fatalError) return;

      // If any speech was captured before stream ended, deliver it immediately!
      if (bestTranscript) {
        deliverTranscript(bestTranscript);
        return;
      }

      // User hasn't spoken yet — keep listening patiently up to MAX_SILENT_RETRIES cycles!
      if (userWantsListening) {
        if (lastErrorCode === "no-speech" || lastErrorCode === null) {
          silentRetries += 1;
        }
        if (silentRetries > MAX_SILENT_RETRIES) {
          stopListening(true);
          return;
        }
        restartTimer = window.setTimeout(() => {
          if (userWantsListening) {
            launchRecognitionSession();
          }
        }, 240);
      } else {
        isCurrentlyActive = false;
        if (activeCallbacks && typeof activeCallbacks.onStateChange === "function") {
          activeCallbacks.onStateChange(false);
        }
      }
    };

    try {
      rec.start();
    } catch (err) {
      if (userWantsListening && silentRetries < 3) {
        silentRetries += 1;
        restartTimer = window.setTimeout(() => {
          if (userWantsListening) launchRecognitionSession();
        }, 300);
      } else {
        failWithFriendlyError(
          "Could not start microphone listening. Tap the mic orb again or tap 'Type' to enter commands."
        );
      }
    }
  }

  function startListening(callbacks) {
    if (!support.stt) {
      const msg =
        "Voice recognition is not supported in this browser. Open SightPay in Google Chrome on Android/Desktop, or tap 'Type' to run any command.";
      if (callbacks && typeof callbacks.onError === "function") callbacks.onError(msg);
      return false;
    }

    if (userWantsListening) {
      stopListening(true);
      return false;
    }

    // If TTS was actively speaking, cancel it and give Android 160ms to release speaker focus
    // before opening the mic; otherwise launch synchronously inside the tap gesture!
    const wasSpeaking = support.tts && (window.speechSynthesis.speaking || window.speechSynthesis.pending);
    stopSpeaking();
    activeCallbacks = callbacks;
    userWantsListening = true;
    silentRetries = 0;
    networkRetries = 0;

    if (wasSpeaking) {
      restartTimer = window.setTimeout(() => {
        if (userWantsListening) launchRecognitionSession();
      }, 160);
    } else {
      launchRecognitionSession();
    }
    return true;
  }

  function speakThenListen(text, listenCallbacks, options = {}) {
    const { onSpeechDone = null, ...speakOpts } = options;
    stopListening(false);
    speak(text, {
      ...speakOpts,
      onEnd: () => {
        if (typeof onSpeechDone === "function") onSpeechDone();
        if (support.stt) {
          window.setTimeout(() => {
            if (!userWantsListening) {
              startListening(listenCallbacks);
            }
          }, 320);
        }
      },
    });
  }

  updateRateBadge();

  return {
    support,
    speak,
    speakStartupPrompt,
    speakThenListen,
    stopSpeaking,
    repeatLast,
    speakSlower,
    speakFaster,
    setLanguage,
    getLanguage,
    startListening,
    stopListening,
    isListening: () => userWantsListening,
    getLastSpoken: () => lastSpokenText,
    updateRateBadge,
  };
})();
