/**
 * SightPay Eyes-Free Gesture Wake Engine (v2 — True Mobile + Desktop Gestures)
 *
 * Mobile gestures that ACTUALLY work inside Android Chrome & iPhone Safari PWAs:
 * 1) 2-Finger Tap ANYWHERE on screen (zero aiming required — ideal for blind users!)
 * 2) Quick Phone Shake (DeviceMotion accelerometer — hands-free wake!)
 * 3) Double-Tap anywhere on open screen / cards (outside buttons/inputs)
 *
 * Desktop / Simulator shortcuts:
 * 4) Double-press Volume Down (where OS exposes AudioVolumeDown) or Down Arrow (↓ ×2)
 * 5) Double-click the on-screen "Vol −" button or press Alt + V
 * 6) Press Escape to stop listening
 */

window.SightPayGestures = (function () {
  const DOUBLE_PRESS_WINDOW_MS = 550;
  const SHAKE_THRESHOLD = 19; // m/s^2 net delta
  const SHAKE_COOLDOWN_MS = 1800;

  let lastVolDownTime = 0;
  let lastTapTime = 0;
  let lastShakeTime = 0;
  let lastTwoFingerTime = 0;
  let lastAcc = { x: null, y: null, z: null };
  let motionActive = false;

  let wakeCallback = null;
  let stopCallback = null;
  let isEnabledCheck = () => true;
  let isArrowBlockedCheck = () => false;

  function triggerWake(sourceLabel) {
    if (!isEnabledCheck()) return;
    if (typeof wakeCallback === "function") {
      wakeCallback(sourceLabel);
    }
  }

  function registerVolumeDownPress(sourceLabel) {
    const now = Date.now();
    window.SightPayFeedback.keyPress();
    if (now - lastVolDownTime <= DOUBLE_PRESS_WINDOW_MS) {
      lastVolDownTime = 0;
      triggerWake(sourceLabel);
    } else {
      lastVolDownTime = now;
    }
  }

  function handleDeviceMotion(event) {
    if (!isEnabledCheck()) return;
    const acc = event.accelerationIncludingGravity || event.acceleration;
    if (!acc || (acc.x === null && acc.y === null && acc.z === null)) return;

    if (lastAcc.x !== null) {
      const delta =
        Math.abs((acc.x || 0) - lastAcc.x) +
        Math.abs((acc.y || 0) - lastAcc.y) +
        Math.abs((acc.z || 0) - lastAcc.z);

      const now = Date.now();
      if (delta > SHAKE_THRESHOLD && now - lastShakeTime > SHAKE_COOLDOWN_MS) {
        lastShakeTime = now;
        if (navigator && typeof navigator.vibrate === "function") {
          try {
            navigator.vibrate([40, 30, 40]);
          } catch (_err) {}
        }
        triggerWake("Shake gesture");
      }
    }

    lastAcc = { x: acc.x || 0, y: acc.y || 0, z: acc.z || 0 };
  }

  function enableMotionSensor() {
    if (motionActive || typeof window === "undefined" || !("DeviceMotionEvent" in window)) {
      return;
    }

    // iOS 13+ requires permission inside a user gesture
    if (typeof window.DeviceMotionEvent.requestPermission === "function") {
      window.DeviceMotionEvent.requestPermission()
        .then((res) => {
          if (res === "granted") {
            motionActive = true;
            window.addEventListener("devicemotion", handleDeviceMotion);
          }
        })
        .catch(() => {});
    } else {
      motionActive = true;
      window.addEventListener("devicemotion", handleDeviceMotion);
    }
  }

  function init({ onWake, onStop, canWake, isArrowBlocked }) {
    wakeCallback = onWake;
    stopCallback = onStop;
    if (typeof canWake === "function") isEnabledCheck = canWake;
    if (typeof isArrowBlocked === "function") isArrowBlockedCheck = isArrowBlocked;

    // Enable shake sensor on Android automatically; on iOS, first touch requests permission
    if (
      typeof window !== "undefined" &&
      "DeviceMotionEvent" in window &&
      typeof window.DeviceMotionEvent.requestPermission !== "function"
    ) {
      enableMotionSensor();
    }

    // 1. Mobile 2-Finger Tap ANYWHERE on screen -> Instant Voice Assistant Wake!
    document.addEventListener(
      "touchstart",
      (event) => {
        if (!isEnabledCheck()) return;
        enableMotionSensor();

        if (event.touches && event.touches.length === 2) {
          const now = Date.now();
          if (now - lastTwoFingerTime > 700) {
            lastTwoFingerTime = now;
            event.preventDefault();
            triggerWake("2-finger tap gesture");
          }
        }
      },
      { passive: false }
    );

    // 2. Double-Tap ANYWHERE on open banking screen (outside buttons, inputs, QR viewfinder)
    document.addEventListener("touchend", (event) => {
      if (!isEnabledCheck()) return;
      if (event.touches && event.touches.length > 0) return;

      const target = event.target;
      if (
        !target ||
        target.closest("button, input, select, textarea, a, #qr-viewfinder, #private-keypad")
      ) {
        return;
      }

      const now = Date.now();
      if (now - lastTapTime <= 420) {
        lastTapTime = 0;
        triggerWake("Double-tap screen gesture");
      } else {
        lastTapTime = now;
      }
    });

    // 3. Keyboard & Hardware Volume Down (where OS exposes it)
    document.addEventListener("keydown", (event) => {
      if (!isEnabledCheck()) return;

      if (event.key === "Escape" && typeof stopCallback === "function") {
        stopCallback();
        return;
      }

      const tag = (event.target && event.target.tagName) || "";
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (event.key === "AudioVolumeDown" || event.key === "VolumeDown") {
        event.preventDefault();
        registerVolumeDownPress("Double Volume Down gesture");
        return;
      }

      if (!isTyping && !isArrowBlockedCheck() && event.key === "ArrowDown") {
        registerVolumeDownPress("Double Down-Arrow gesture");
        return;
      }

      if (event.altKey && (event.key === "v" || event.key === "V")) {
        event.preventDefault();
        triggerWake("Alt+V shortcut");
      }
    });

    // 4. On-screen "Vol −" button & Gesture Pad double-tap
    const simVolBtn = document.getElementById("btn-sim-vol-down");
    if (simVolBtn) {
      simVolBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        enableMotionSensor();
        registerVolumeDownPress("Volume Down ×2 gesture");
      });
    }

    const gesturePad = document.getElementById("gesture-pad");
    if (gesturePad) {
      gesturePad.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        enableMotionSensor();
        const now = Date.now();
        if (now - lastTapTime <= DOUBLE_PRESS_WINDOW_MS) {
          lastTapTime = 0;
          triggerWake("Double-tap gesture");
        } else {
          lastTapTime = now;
        }
      });
    }
  }

  return {
    init,
    enableMotionSensor,
  };
})();
