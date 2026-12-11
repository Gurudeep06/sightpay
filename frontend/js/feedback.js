/**
 * SightPay Multi-Modal Feedback Module
 *
 * Provides distinct Web Audio API beeps and Vibration API patterns (when supported),
 * always paired with visual status updates and ARIA live regions so the app never
 * relies on sound or vibration alone.
 */

window.SightPayFeedback = (function () {
  let audioCtx = null;

  const AudioContextCtor =
    window.AudioContext || window.webkitAudioContext || null;

  const support = {
    webAudio: Boolean(AudioContextCtor),
    vibration: typeof navigator !== "undefined" && typeof navigator.vibrate === "function",
  };

  function getAudioContext() {
    if (!AudioContextCtor) return null;
    if (!audioCtx) {
      audioCtx = new AudioContextCtor();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, durationSec, startOffsetSec = 0, type = "sine", gainLevel = 0.12) {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + startOffsetSec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainLevel, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  function vibrate(pattern) {
    if (!support.vibration) return;
    try {
      navigator.vibrate(pattern);
    } catch (_err) {
      // Ignore vibration errors on restricted devices
    }
  }

  function announceScreenReader(text, assertive = false) {
    const el = document.getElementById(assertive ? "sr-assertive" : "sr-polite");
    if (!el) return;
    el.textContent = "";
    window.setTimeout(() => {
      el.textContent = text;
    }, 30);
  }

  return {
    support,

    // Neutral, uniform click for PIN keypad (same pitch for all digits to prevent audio eavesdropping)
    keyPress() {
      playTone(520, 0.045, 0, "triangle", 0.08);
      vibrate([25]);
    },

    listeningStart() {
      playTone(540, 0.09, 0, "sine", 0.12);
      playTone(740, 0.11, 0.09, "sine", 0.12);
      vibrate([45]);
    },

    listeningStop() {
      playTone(620, 0.08, 0, "sine", 0.1);
      playTone(460, 0.09, 0.08, "sine", 0.1);
      vibrate([30]);
    },

    success() {
      playTone(523.25, 0.09, 0, "sine", 0.12);
      playTone(659.25, 0.09, 0.09, "sine", 0.12);
      playTone(783.99, 0.14, 0.18, "sine", 0.14);
      vibrate([50, 40, 80]);
    },

    warning() {
      playTone(440, 0.14, 0, "square", 0.08);
      playTone(440, 0.14, 0.18, "square", 0.08);
      vibrate([100, 60, 100]);
    },

    error() {
      playTone(280, 0.16, 0, "sawtooth", 0.09);
      playTone(220, 0.2, 0.18, "sawtooth", 0.09);
      vibrate([140, 60, 140]);
    },

    urgentAlert() {
      playTone(680, 0.14, 0, "square", 0.1);
      playTone(520, 0.14, 0.17, "square", 0.1);
      playTone(680, 0.18, 0.34, "square", 0.1);
      vibrate([180, 70, 180, 70, 180]);
    },

    // Spatial sonar ping for blind-friendly QR guidance:
    // proximity (0 = far off-center, 1 = centered) raises pitch from 330Hz to 880Hz.
    // pan (-1 = left ear, 0 = center, +1 = right ear) uses StereoPannerNode when supported.
    sonarPing(proximity = 0.5, pan = 0) {
      const ctx = getAudioContext();
      if (!ctx) return;

      const clampedProx = Math.max(0, Math.min(1, Number(proximity) || 0));
      const clampedPan = Math.max(-1, Math.min(1, Number(pan) || 0));
      const freq = 330 + clampedProx * 550;
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

      if (typeof ctx.createStereoPanner === "function") {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(clampedPan, now);
        osc.connect(gain);
        gain.connect(panner);
        panner.connect(ctx.destination);
      } else {
        osc.connect(gain);
        gain.connect(ctx.destination);
      }

      osc.start(now);
      osc.stop(now + 0.13);
      vibrate([Math.round(15 + clampedProx * 30)]);
    },

    announceScreenReader,
  };
})();
