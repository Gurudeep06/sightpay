/**
 * SightPay Voice- & Gesture-Guided UPI QR Scanner (v2 — Eyes-Free)
 *
 * Live Camera Mode:
 * - Opens camera via getUserMedia + native BarcodeDetector
 * - Speaks live spatial positioning directions + stereo sonar pings (left/right ear + rising pitch)
 *
 * Eyes-Free Guided Practice Mode (Zero visual arrows required!):
 * - Full-viewfinder Swipe / Drag anywhere in the spoken direction ("Swipe left", "Swipe up")
 * - Double-tap anywhere (or pinch out / scroll up) to move closer
 * - Long-press anywhere (~600ms) for Assisted Auto-Align (smoothly centers QR while narrating)
 * - Optional phone tilt (deviceorientation) & eyes-free keyboard arrows + Space
 */

window.SightPayQRScanner = (function () {
  let mediaStream = null;
  let scanning = false;
  let rafId = null;
  let detector = null;
  let lastDirectionSpokenAt = 0;
  let lastDirectionMsg = "";
  let onScannedCallback = null;

  // Practice simulator state (normalized 0..1 inside viewfinder)
  let simActive = false;
  let autoAlignTimer = null;
  let sonarTimer = null;
  const simState = {
    x: 0.22,
    y: 0.26,
    size: 0.17,
    upiPayload: "upi://pay?pa=chaipoint.cafe@okicici&pn=Chai%20Point%20Cafe&cu=INR",
  };

  // Pointer / gesture tracking on the viewfinder
  let pointerDown = false;
  let startX = 0;
  let startY = 0;
  let lastMoveX = 0;
  let lastMoveY = 0;
  let totalDragDist = 0;
  let holdTimer = null;
  let holdTriggered = false;
  let lastTapTime = 0;

  const hasBarcodeDetector = typeof window !== "undefined" && "BarcodeDetector" in window;

  function setHud(text, speakNow = false) {
    const hud = document.getElementById("qr-hud-pill");
    if (hud) hud.textContent = text;
    if (speakNow) {
      const now = Date.now();
      if (text !== lastDirectionMsg || now - lastDirectionSpokenAt > 1900) {
        lastDirectionSpokenAt = now;
        lastDirectionMsg = text;
        window.SightPayVoice.speak(text, { saveAsLast: false });
      }
    }
  }

  function updateEdgeGlow(cx, cy) {
    const vf = document.getElementById("qr-viewfinder");
    if (!vf) return;
    vf.classList.remove("glow-left", "glow-right", "glow-top", "glow-bottom", "glow-center");
    if (cx === null || cy === null) return;

    const centeredX = cx >= 0.38 && cx <= 0.62;
    const centeredY = cy >= 0.36 && cy <= 0.64;
    if (centeredX && centeredY) {
      vf.classList.add("glow-center");
      return;
    }
    if (cx < 0.38) vf.classList.add("glow-left");
    else if (cx > 0.62) vf.classList.add("glow-right");
    if (cy < 0.36) vf.classList.add("glow-top");
    else if (cy > 0.64) vf.classList.add("glow-bottom");
  }

  function inferBankFromUpi(upiId) {
    const lower = String(upiId || "").toLowerCase();
    if (lower.includes("okaxis")) return "Axis Bank (UPI)";
    if (lower.includes("okhdfc")) return "HDFC Bank (UPI)";
    if (lower.includes("okicici")) return "ICICI Bank (UPI)";
    if (lower.includes("oksbi")) return "State Bank of India (UPI)";
    if (lower.includes("ybl")) return "Yes Bank / PhonePe UPI";
    return "Verified UPI Linked Bank";
  }

  function parseUpiPayload(rawValue) {
    const raw = String(rawValue || "").trim();
    if (raw.toLowerCase().startsWith("upi://")) {
      try {
        const url = new URL(raw);
        const pa = url.searchParams.get("pa") || "merchant@okupi";
        const pn = url.searchParams.get("pn") || pa.split("@")[0];
        const am = url.searchParams.get("am");
        return {
          name: decodeURIComponent(pn),
          upiId: pa,
          bankName: inferBankFromUpi(pa),
          amount: am ? parseFloat(am) : null,
        };
      } catch (_err) {
        // Fallback below
      }
    }
    if (raw.includes("@")) {
      return {
        name: raw.split("@")[0],
        upiId: raw,
        bankName: inferBankFromUpi(raw),
        amount: null,
      };
    }
    return {
      name: raw.slice(0, 32) || "UPI Merchant",
      upiId: "scanned.merchant@okupi",
      bankName: "Verified UPI Merchant Bank",
      amount: null,
    };
  }

  /**
   * Computes centering distance (0 = centered, 1 = far) and spoken guidance.
   * For Practice Mode, gives gesture-based directions ("Swipe left", "Double-tap to move closer").
   */
  function evaluatePosition(cx, cy, nw, isPractice = false) {
    const dx = cx - 0.5;
    const dy = cy - 0.5;
    const dist = Math.min(1, Math.hypot(dx * 2, dy * 2));
    const sizeErr = nw < 0.24 ? (0.24 - nw) * 2.5 : nw > 0.74 ? (nw - 0.74) * 2.5 : 0;
    const proximity = Math.max(0, Math.min(1, 1 - (dist * 0.7 + sizeErr * 0.3)));
    const stereoPan = Math.max(-1, Math.min(1, dx * 2.2));

    const cues = [];
    if (cx < 0.38) {
      cues.push(isPractice ? "QR is on your left. Swipe left" : "QR spotted on the left. Move camera slightly left");
    } else if (cx > 0.62) {
      cues.push(isPractice ? "QR is on your right. Swipe right" : "QR spotted on the right. Move camera slightly right");
    }

    if (cy < 0.36) {
      cues.push(
        cues.length
          ? isPractice
            ? "and swipe up"
            : "and tilt slightly up"
          : isPractice
          ? "QR is above. Swipe up"
          : "QR spotted near the top. Tilt camera slightly up"
      );
    } else if (cy > 0.64) {
      cues.push(
        cues.length
          ? isPractice
            ? "and swipe down"
            : "and tilt slightly down"
          : isPractice
          ? "QR is below. Swipe down"
          : "QR spotted near the bottom. Tilt camera slightly down"
      );
    }

    if (nw < 0.24) {
      cues.push(
        cues.length
          ? isPractice
            ? "then double-tap to move closer"
            : "and move closer"
          : isPractice
          ? "QR is far away. Double-tap anywhere to move closer"
          : "QR code is far away. Move camera closer"
      );
    } else if (nw > 0.74) {
      cues.push(
        cues.length
          ? "and move slightly back"
          : "QR code is very close. Move slightly back"
      );
    }

    return {
      centered: cues.length === 0,
      proximity,
      stereoPan,
      guidance: cues.length === 0 ? "QR code centered and scanned!" : `${cues.join(", ")}.`,
    };
  }

  function completeQrScan(rawValue) {
    const parsed = parseUpiPayload(rawValue);
    window.SightPayFeedback.success();
    stopCamera();
    stopPracticeSim();
    updateEdgeGlow(0.5, 0.5);
    setHud(`Scanned: ${parsed.name} (${parsed.upiId})`, false);
    if (typeof onScannedCallback === "function") {
      onScannedCallback(parsed);
    }
  }

  // --- Live Camera Loop ---
  async function scanVideoFrame() {
    if (!scanning) return;
    const video = document.getElementById("qr-video");
    const canvas = document.getElementById("qr-overlay");
    if (!video || !canvas || video.readyState < 2) {
      rafId = window.requestAnimationFrame(scanVideoFrame);
      return;
    }

    const ctx = canvas.getContext("2d");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (detector) {
      try {
        const codes = await detector.detect(video);
        if (codes && codes.length > 0) {
          const qr = codes[0];
          const box = qr.boundingBox;
          const cx = (box.x + box.width / 2) / canvas.width;
          const cy = (box.y + box.height / 2) / canvas.height;
          const nw = box.width / canvas.width;

          ctx.strokeStyle = "#10b981";
          ctx.lineWidth = 6;
          ctx.strokeRect(box.x, box.y, box.width, box.height);

          const evalRes = evaluatePosition(cx, cy, nw, false);
          updateEdgeGlow(cx, cy);
          if (evalRes.centered) {
            completeQrScan(qr.rawValue);
            return;
          } else {
            window.SightPayFeedback.sonarPing(evalRes.proximity, evalRes.stereoPan);
            setHud(evalRes.guidance, true);
          }
        } else {
          updateEdgeGlow(null, null);
          const now = Date.now();
          if (now - lastDirectionSpokenAt > 4200) {
            setHud("Searching for UPI QR code. Slowly pan camera left and right.", true);
          }
        }
      } catch (_err) {
        // Ignore transient decode frame errors
      }
    }

    rafId = window.requestAnimationFrame(() => {
      window.setTimeout(scanVideoFrame, 200);
    });
  }

  async function startCamera() {
    stopPracticeSim();
    const video = document.getElementById("qr-video");
    const startBtn = document.getElementById("btn-start-camera");
    const stopBtn = document.getElementById("btn-stop-camera");
    const badge = document.getElementById("qr-engine-badge");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setHud(
        "Camera is unavailable on this browser. Starting Eyes-Free Guided Practice Mode instead.",
        true
      );
      startPracticeSim();
      return false;
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      video.srcObject = mediaStream;
      video.classList.remove("hidden");
      await video.play();

      if (hasBarcodeDetector) {
        detector = new window.BarcodeDetector({ formats: ["qr_code"] });
        if (badge) badge.textContent = "Live Voice + Sonar QR Guidance";
      } else {
        detector = null;
        if (badge) badge.textContent = "Camera Live (Use Practice Mode to Test Decode)";
      }

      scanning = true;
      lastDirectionSpokenAt = 0;
      lastDirectionMsg = "";
      if (startBtn) startBtn.classList.add("hidden");
      if (stopBtn) stopBtn.classList.remove("hidden");

      setHud(
        hasBarcodeDetector
          ? "Camera is on. Slowly pan to spot the UPI QR code. Listen for sonar pings and directions."
          : "Camera is on, but native QR decode is unavailable here. Try Eyes-Free Guided Practice below.",
        true
      );

      scanVideoFrame();
      return true;
    } catch (_err) {
      window.SightPayFeedback.error();
      setHud(
        "Camera permission was unavailable. Tap 'Start Eyes-Free Practice' to try gesture-guided QR centering.",
        true
      );
      return false;
    }
  }

  function stopCamera() {
    scanning = false;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    const video = document.getElementById("qr-video");
    if (video) {
      video.srcObject = null;
      video.classList.add("hidden");
    }
    const canvas = document.getElementById("qr-overlay");
    if (canvas) {
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    updateEdgeGlow(null, null);
    const startBtn = document.getElementById("btn-start-camera");
    const stopBtn = document.getElementById("btn-stop-camera");
    if (startBtn) startBtn.classList.remove("hidden");
    if (stopBtn) stopBtn.classList.add("hidden");
  }

  // --- Eyes-Free Gesture-Driven Practice Mode ---
  function clearPracticeTimers() {
    if (autoAlignTimer) {
      window.clearInterval(autoAlignTimer);
      autoAlignTimer = null;
    }
    if (sonarTimer) {
      window.clearInterval(sonarTimer);
      sonarTimer = null;
    }
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function renderPracticeState(speakGuidance = true) {
    const box = document.getElementById("virtual-qr-box");
    const vf = document.getElementById("qr-viewfinder");
    if (!box || !vf) return;

    const w = vf.clientWidth || 360;
    const h = vf.clientHeight || 270;
    const pxSize = Math.round(simState.size * w);
    box.style.width = `${pxSize}px`;
    box.style.height = `${pxSize}px`;
    box.style.left = `${Math.round(simState.x * w - pxSize / 2)}px`;
    box.style.top = `${Math.round(simState.y * h - pxSize / 2)}px`;

    const evalRes = evaluatePosition(simState.x, simState.y, simState.size, true);
    updateEdgeGlow(simState.x, simState.y);

    if (evalRes.centered) {
      completeQrScan(simState.upiPayload);
      return;
    }

    window.SightPayFeedback.sonarPing(evalRes.proximity, evalRes.stereoPan);
    if (speakGuidance) {
      lastDirectionMsg = "";
      setHud(evalRes.guidance, true);
    } else {
      setHud(evalRes.guidance, false);
    }
  }

  // Real-world camera panning physics:
  // Swiping/panning camera LEFT moves the QR RIGHT (toward center);
  // Swiping/panning camera UP moves the QR DOWN (toward center).
  function panVirtualCamera(deltaCamX, deltaCamY, speak = true) {
    if (!simActive) return;
    simState.x = Math.max(0.12, Math.min(0.88, simState.x - deltaCamX));
    simState.y = Math.max(0.14, Math.min(0.86, simState.y - deltaCamY));
    renderPracticeState(speak);
  }

  function zoomVirtualCamera(deltaSize, speak = true) {
    if (!simActive) return;
    simState.size = Math.max(0.13, Math.min(0.82, simState.size + deltaSize));
    renderPracticeState(speak);
  }

  // Long-press anywhere on viewfinder -> Assisted Auto-Align with step-by-step voice + rising sonar!
  function runAssistedAutoAlign() {
    if (!simActive || autoAlignTimer) return;
    const vf = document.getElementById("qr-viewfinder");
    if (vf) vf.classList.add("auto-aligning");

    setHud("Assisted Auto-Align active. Centering QR code now…", true);

    autoAlignTimer = window.setInterval(() => {
      if (!simActive) {
        clearPracticeTimers();
        return;
      }

      const stepX = (0.5 - simState.x) * 0.42;
      const stepY = (0.5 - simState.y) * 0.42;
      const stepS = (0.38 - simState.size) * 0.42;

      simState.x += stepX;
      simState.y += stepY;
      simState.size += stepS;

      if (Math.abs(0.5 - simState.x) < 0.03) simState.x = 0.5;
      if (Math.abs(0.5 - simState.y) < 0.03) simState.y = 0.5;
      if (Math.abs(0.38 - simState.size) < 0.03) simState.size = 0.38;

      renderPracticeState(false);
    }, 420);
  }

  function startPracticeSim() {
    stopCamera();
    clearPracticeTimers();
    simActive = true;

    // Start QR off-center & slightly far so user experiences full guidance
    simState.x = 0.22;
    simState.y = 0.26;
    simState.size = 0.17;

    const vf = document.getElementById("qr-viewfinder");
    const box = document.getElementById("virtual-qr-box");
    const toggleBtn = document.getElementById("btn-toggle-qr-sim");
    const badge = document.getElementById("qr-engine-badge");
    const legend = document.getElementById("qr-gesture-legend");

    if (vf) vf.classList.add("practice-active");
    if (box) box.classList.remove("hidden");
    if (legend) legend.classList.remove("hidden");
    if (toggleBtn) toggleBtn.textContent = "Stop Practice Mode";
    if (badge) badge.textContent = "Eyes-Free Gesture Practice";

    renderPracticeState(false);
    const intro = evaluatePosition(simState.x, simState.y, simState.size, true);
    setHud(
      `Eyes-free gesture mode active. ${intro.guidance} Or long-press anywhere on the camera area to auto-align.`,
      true
    );
  }

  function stopPracticeSim() {
    simActive = false;
    clearPracticeTimers();
    const vf = document.getElementById("qr-viewfinder");
    const box = document.getElementById("virtual-qr-box");
    const toggleBtn = document.getElementById("btn-toggle-qr-sim");
    const legend = document.getElementById("qr-gesture-legend");
    if (vf) {
      vf.classList.remove("practice-active", "auto-aligning", "holding-align");
    }
    if (box) box.classList.add("hidden");
    if (legend) legend.classList.add("hidden");
    if (toggleBtn) toggleBtn.textContent = "Start Eyes-Free Practice";
    updateEdgeGlow(null, null);
  }

  function bindViewfinderGestures() {
    const vf = document.getElementById("qr-viewfinder");
    if (!vf) return;

    vf.addEventListener("pointerdown", (e) => {
      if (!simActive) return;
      e.preventDefault();
      pointerDown = true;
      holdTriggered = false;
      totalDragDist = 0;
      startX = lastMoveX = e.clientX;
      startY = lastMoveY = e.clientY;
      vf.classList.add("holding-align");

      if (holdTimer) window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        if (pointerDown && totalDragDist < 18) {
          holdTriggered = true;
          vf.classList.remove("holding-align");
          runAssistedAutoAlign();
        }
      }, 620);
    });

    vf.addEventListener("pointermove", (e) => {
      if (!simActive || !pointerDown || holdTriggered) return;
      const dx = e.clientX - lastMoveX;
      const dy = e.clientY - lastMoveY;
      totalDragDist += Math.hypot(dx, dy);
      lastMoveX = e.clientX;
      lastMoveY = e.clientY;

      if (totalDragDist > 16 && holdTimer) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
        vf.classList.remove("holding-align");
      }

      const w = vf.clientWidth || 360;
      const h = vf.clientHeight || 270;
      // Smooth continuous drag in the spoken direction
      panVirtualCamera((dx / w) * 1.15, (dy / h) * 1.15, false);
    });

    function finishPointer() {
      if (!pointerDown) return;
      pointerDown = false;
      vf.classList.remove("holding-align");
      if (holdTimer) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (!simActive || holdTriggered) return;

      // Double-tap anywhere on viewfinder -> move closer!
      if (totalDragDist < 14) {
        const now = Date.now();
        if (now - lastTapTime <= 420) {
          lastTapTime = 0;
          zoomVirtualCamera(0.14, true);
        } else {
          lastTapTime = now;
          // Single tap re-announces current direction + sonar ping!
          renderPracticeState(true);
        }
      } else {
        // Finished a swipe/drag — announce updated direction clearly!
        renderPracticeState(true);
      }
    }

    vf.addEventListener("pointerup", finishPointer);
    vf.addEventListener("pointercancel", finishPointer);

    // Scroll wheel zoom closer / back
    vf.addEventListener(
      "wheel",
      (e) => {
        if (!simActive) return;
        e.preventDefault();
        zoomVirtualCamera(e.deltaY < 0 ? 0.08 : -0.08, true);
      },
      { passive: false }
    );

    // Eyes-free keyboard controls while in Practice Mode
    document.addEventListener("keydown", (e) => {
      if (!simActive) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        panVirtualCamera(-0.14, 0, true);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        panVirtualCamera(0.14, 0, true);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        panVirtualCamera(0, -0.14, true);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        panVirtualCamera(0, 0.14, true);
      } else if (e.key === " " || e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomVirtualCamera(0.12, true);
      } else if (e.key === "-") {
        e.preventDefault();
        zoomVirtualCamera(-0.12, true);
      } else if (e.key === "Enter") {
        e.preventDefault();
        runAssistedAutoAlign();
      }
    });

    // Optional mobile phone tilt sensor support for natural hands-free panning
    window.addEventListener("deviceorientation", (e) => {
      if (!simActive || autoAlignTimer) return;
      if (typeof e.gamma !== "number" || typeof e.beta !== "number") return;
      if (Math.abs(e.gamma) > 14 || Math.abs(e.beta - 45) > 16) {
        const tiltX = Math.max(-0.02, Math.min(0.02, e.gamma / 700));
        const tiltY = Math.max(-0.02, Math.min(0.02, (e.beta - 45) / 700));
        panVirtualCamera(tiltX, tiltY, false);
      }
    });
  }

  function init({ onScanned }) {
    onScannedCallback = onScanned;
    bindViewfinderGestures();

    const startBtn = document.getElementById("btn-start-camera");
    const stopBtn = document.getElementById("btn-stop-camera");
    const simToggle = document.getElementById("btn-toggle-qr-sim");

    if (startBtn) startBtn.addEventListener("click", () => startCamera());
    if (stopBtn) {
      stopBtn.addEventListener("click", () => {
        stopCamera();
        setHud("Camera stopped.", true);
      });
    }
    if (simToggle) {
      simToggle.addEventListener("click", () => {
        if (simActive) stopPracticeSim();
        else startPracticeSim();
      });
    }
  }

  return {
    init,
    startCamera,
    stopCamera,
    startPracticeSim,
    stopPracticeSim,
    isPracticeActive: () => simActive,
    hasBarcodeDetector,
  };
})();
