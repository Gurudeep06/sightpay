/**
 * SightPay Separate Cash Counting Camera Module (100% Local On-Device)
 *
 * STRICT BOUNDARIES:
 * - Completely separate from fingerprint sign-in, PIN entry, UPI QR scanning, bills, and transfers.
 * - Requests camera permission ONLY when the user explicitly opens Count Cash.
 * - Captures and analyzes ONE single image per scan (never counts across live frames).
 * - Never saves, persists, or uploads camera images — processes pixels locally in RAM and discards immediately.
 * - Never guesses on blurry, poorly lit, cropped, overlapping, or unrecognized notes.
 */

window.SightPayCashCounter = (function () {
  const COUNT_WORDS = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
  ];

  // Active Mahatma Gandhi New Series Indian Rupee note visual reference profiles (HSV)
  // Used conservatively for local on-device color/geometry estimation only.
  const INR_PROFILES = [
    { denom: 10, label: "10-rupee", hue: 25, hueTol: 15, minSat: 0.16, maxSat: 0.62, minVal: 0.24, maxVal: 0.64 },
    { denom: 20, label: "20-rupee", hue: 72, hueTol: 20, minSat: 0.20, maxSat: 0.78, minVal: 0.42, maxVal: 0.90 },
    { denom: 50, label: "50-rupee", hue: 192, hueTol: 24, minSat: 0.20, maxSat: 0.82, minVal: 0.40, maxVal: 0.92 },
    { denom: 100, label: "100-rupee", hue: 270, hueTol: 28, minSat: 0.14, maxSat: 0.68, minVal: 0.38, maxVal: 0.88 },
    { denom: 200, label: "200-rupee", hue: 38, hueTol: 14, minSat: 0.36, maxSat: 0.95, minVal: 0.56, maxVal: 0.96 },
    { denom: 500, label: "500-rupee", hue: null, hueTol: 180, minSat: 0.0, maxSat: 0.14, minVal: 0.36, maxVal: 0.78 },
  ];

  let mediaStream = null;
  let cameraLive = false;
  let lastAnnouncement = "";
  let onReturnHomeCallback = null;

  const $ = (id) => document.getElementById(id);

  function countWord(n) {
    return n >= 0 && n < COUNT_WORDS.length ? COUNT_WORDS[n] : String(n);
  }

  function capitalize(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  }

  /**
   * Formats a natural spoken summary matching:
   * "I found three notes: one 100-rupee note, one 500-rupee note, and one 50-rupee note. Three notes total 650 rupees."
   */
  function formatCashAnnouncement(detectedNotes) {
    const order = [];
    const counts = new Map();
    let totalAmount = 0;

    detectedNotes.forEach((denom) => {
      totalAmount += denom;
      if (!counts.has(denom)) {
        counts.set(denom, 0);
        order.push(denom);
      }
      counts.set(denom, counts.get(denom) + 1);
    });

    const totalNotes = detectedNotes.length;
    const phrases = order.map((denom) => {
      const qty = counts.get(denom);
      const unit = qty === 1 ? "note" : "notes";
      return `${countWord(qty)} ${denom}-rupee ${unit}`;
    });

    let listText = "";
    if (phrases.length === 1) {
      listText = phrases[0];
    } else if (phrases.length === 2) {
      listText = `${phrases[0]} and ${phrases[1]}`;
    } else {
      listText = `${phrases.slice(0, -1).join(", ")}, and ${phrases[phrases.length - 1]}`;
    }

    const totalWord = countWord(totalNotes);
    const totalUnit = totalNotes === 1 ? "note" : "notes";
    const totalVerb = totalNotes === 1 ? "totals" : "total";

    return {
      totalNotes,
      totalAmount,
      breakdown: order.map((denom) => ({ denom, qty: counts.get(denom) })),
      spokenText: `I found ${totalWord} ${totalUnit}: ${listText}. ${capitalize(totalWord)} ${totalUnit} ${totalVerb} ${totalAmount} rupees.`,
    };
  }

  function rgbToHsv(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d !== 0) {
      if (max === rn) h = 60 * (((gn - bn) / d) % 6);
      else if (max === gn) h = 60 * ((bn - rn) / d + 2);
      else h = 60 * ((rn - gn) / d + 4);
    }
    if (h < 0) h += 360;
    const s = max === 0 ? 0 : d / max;
    return { h, s, v: max };
  }

  function circularHueDiff(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  function classifyNoteColor(meanR, meanG, meanB, medianHue, meanSat, meanVal) {
    const scored = INR_PROFILES.map((p) => {
      let score = 0;
      // Saturation match
      if (meanSat < p.minSat) score += (p.minSat - meanSat) * 4.2;
      else if (meanSat > p.maxSat) score += (meanSat - p.maxSat) * 4.2;

      // Value/brightness match
      if (meanVal < p.minVal) score += (p.minVal - meanVal) * 3.0;
      else if (meanVal > p.maxVal) score += (meanVal - p.maxVal) * 3.0;

      // Hue match (for chromatic notes)
      if (p.hue !== null) {
        const hd = circularHueDiff(medianHue, p.hue);
        if (hd > p.hueTol) score += ((hd - p.hueTol) / 30) * 2.5;
        else score += (hd / p.hueTol) * 0.45;
      } else {
        // ₹500 stone grey must be genuinely low saturation & neutral R/G/B balance
        const channelSpread = (Math.max(meanR, meanG, meanB) - Math.min(meanR, meanG, meanB)) / 255;
        score += channelSpread * 3.5;
      }
      return { denom: p.denom, score };
    });

    scored.sort((a, b) => a.score - b.score);
    const best = scored[0];
    const second = scored[1];

    // Strict confidence gate: refuse if poor match OR too close/ambiguous between two notes
    if (best.score > 0.72) {
      return null;
    }
    if (second && second.score - best.score < 0.14) {
      return null;
    }
    return best.denom;
  }

  /**
   * Pure local single-image analyzer on an RGBA ImageData buffer (downscaled to ~320px wide).
   * Strictly refuses to guess on dark, glared, blurry, cropped, overlapping, or unclear scans.
   */
  function analyzeCapturedFrame(imageData) {
    const { width, height, data } = imageData;
    const totalPixels = width * height;
    if (totalPixels < 4000) {
      return {
        ok: false,
        reason: "unclear",
        message: "I can’t see each note clearly. Hold the camera steady above the notes, place them flat side by side with no overlap, then scan again.",
      };
    }

    // 1. Grayscale conversion + Lighting check
    const gray = new Float32Array(totalPixels);
    let sumY = 0;
    for (let i = 0; i < totalPixels; i += 1) {
      const idx = i * 4;
      const y = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      gray[i] = y;
      sumY += y;
    }
    const meanY = sumY / totalPixels;

    if (meanY < 46) {
      return {
        ok: false,
        reason: "poor_lighting_dark",
        message: "The photo is too dark to read the notes reliably. Move to a brighter light, place the notes flat side by side with no overlap, then scan again.",
      };
    }
    if (meanY > 236) {
      return {
        ok: false,
        reason: "poor_lighting_bright",
        message: "The photo is too bright or washed out. Avoid direct glare, place the notes flat side by side with no overlap, then scan again.",
      };
    }

    // 2. Sharpness / Blur check (Laplacian variance)
    let lapSum = 0;
    let lapSqSum = 0;
    let lapCount = 0;
    for (let y = 1; y < height - 1; y += 1) {
      const row = y * width;
      for (let x = 1; x < width - 1; x += 1) {
        const c = row + x;
        const lap =
          gray[c - width] + gray[c + width] + gray[c - 1] + gray[c + 1] - 4 * gray[c];
        lapSum += lap;
        lapSqSum += lap * lap;
        lapCount += 1;
      }
    }
    const lapMean = lapSum / Math.max(1, lapCount);
    const lapVar = lapSqSum / Math.max(1, lapCount) - lapMean * lapMean;

    if (lapVar < 32) {
      return {
        ok: false,
        reason: "blurry",
        message: "The image looks blurry or lacks clear edges. Hold the camera steady directly above the notes, place them flat side by side with no overlap, then scan again.",
      };
    }

    // 3. Estimate background surface color from outer 6px frame border
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let bgCount = 0;
    const border = 6;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x < border || x >= width - border || y < border || y >= height - border) {
          const idx = (y * width + x) * 4;
          bgR += data[idx];
          bgG += data[idx + 1];
          bgB += data[idx + 2];
          bgCount += 1;
        }
      }
    }
    bgR /= Math.max(1, bgCount);
    bgG /= Math.max(1, bgCount);
    bgB /= Math.max(1, bgCount);

    // 4. Foreground mask & Connected-Components segmentation
    const mask = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i += 1) {
      const idx = i * 4;
      const dr = data[idx] - bgR;
      const dg = data[idx + 1] - bgG;
      const db = data[idx + 2] - bgB;
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist > 34) {
        mask[i] = 1;
      }
    }

    const visited = new Uint8Array(totalPixels);
    const minNoteArea = Math.floor(totalPixels * 0.025);
    const maxSingleNoteArea = Math.floor(totalPixels * 0.65);
    const regions = [];
    const stack = new Int32Array(totalPixels);

    for (let i = 0; i < totalPixels; i += 1) {
      if (mask[i] !== 1 || visited[i]) continue;

      let sp = 0;
      stack[sp++] = i;
      visited[i] = 1;

      let area = 0;
      let minX = width;
      let maxX = 0;
      let minY = height;
      let maxY = 0;

      while (sp > 0) {
        const cur = stack[--sp];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && mask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          stack[sp++] = cur - 1;
        }
        if (cx < width - 1 && mask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          stack[sp++] = cur + 1;
        }
        if (cy > 0 && mask[cur - width] && !visited[cur - width]) {
          visited[cur - width] = 1;
          stack[sp++] = cur - width;
        }
        if (cy < height - 1 && mask[cur + width] && !visited[cur + width]) {
          visited[cur + width] = 1;
          stack[sp++] = cur + width;
        }
      }

      if (area >= minNoteArea) {
        regions.push({ area, minX, maxX, minY, maxY });
      }
    }

    if (regions.length === 0) {
      return {
        ok: false,
        reason: "no_notes_found",
        message: "I could not find clearly visible Indian rupee notes. Place the notes flat on a plain contrasting surface, side by side, with no overlap, then scan again.",
      };
    }

    // 5. Inspect every candidate region strictly for cropping, overlapping, and denomination clarity
    const detectedDenoms = [];
    for (const reg of regions) {
      const bw = reg.maxX - reg.minX + 1;
      const bh = reg.maxY - reg.minY + 1;
      const bboxArea = bw * bh;
      const solidity = reg.area / Math.max(1, bboxArea);
      const longSide = Math.max(bw, bh);
      const shortSide = Math.max(1, Math.min(bw, bh));
      const aspect = longSide / shortSide;

      // Cropped / touching image border check
      if (reg.minX <= 3 || reg.minY <= 3 || reg.maxX >= width - 4 || reg.maxY >= height - 4) {
        return {
          ok: false,
          reason: "cropped",
          message: "A note looks cropped or partly outside the camera view. Raise the camera slightly so every note is fully visible, flat, and side by side, then scan again.",
        };
      }

      // Overlapping / stacked / folded check
      if (reg.area > maxSingleNoteArea || solidity < 0.68 || aspect < 1.45 || aspect > 2.95) {
        return {
          ok: false,
          reason: "overlapping_or_folded",
          message: "I can’t see each note clearly. Place them flat, side by side, with no overlap, then scan again.",
        };
      }

      // Sample interior 70% of the note rectangle to classify denomination color cleanly
      const padX = Math.floor(bw * 0.15);
      const padY = Math.floor(bh * 0.15);
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let satSum = 0;
      let valSum = 0;
      let sinH = 0;
      let cosH = 0;
      let sampleCount = 0;

      for (let y = reg.minY + padY; y <= reg.maxY - padY; y += 1) {
        for (let x = reg.minX + padX; x <= reg.maxX - padX; x += 1) {
          const pos = y * width + x;
          if (!mask[pos]) continue;
          const idx = pos * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const hsv = rgbToHsv(r, g, b);
          rSum += r;
          gSum += g;
          bSum += b;
          satSum += hsv.s;
          valSum += hsv.v;
          const rad = (hsv.h * Math.PI) / 180;
          sinH += Math.sin(rad) * hsv.s;
          cosH += Math.cos(rad) * hsv.s;
          sampleCount += 1;
        }
      }

      if (sampleCount < 40) {
        return {
          ok: false,
          reason: "unclear_region",
          message: "I can’t see each note clearly. Place them flat, side by side, with no overlap, then scan again.",
        };
      }

      const meanR = rSum / sampleCount;
      const meanG = gSum / sampleCount;
      const meanB = bSum / sampleCount;
      const meanSat = satSum / sampleCount;
      const meanVal = valSum / sampleCount;
      let avgHue = (Math.atan2(sinH, cosH) * 180) / Math.PI;
      if (avgHue < 0) avgHue += 360;

      const denom = classifyNoteColor(meanR, meanG, meanB, avgHue, meanSat, meanVal);
      if (denom === null) {
        return {
          ok: false,
          reason: "unrecognized_denomination",
          message: "I can’t recognize every note clearly. Make sure only flat Indian rupee notes are fully visible in good light, side by side with no overlap, then scan again.",
        };
      }
      detectedDenoms.push(denom);
    }

    const summary = formatCashAnnouncement(detectedDenoms);
    return {
      ok: true,
      ...summary,
    };
  }

  // --- UI Helpers ---
  function setStatus(text, speakNow = false, assertive = false) {
    const el = $("cash-status-text");
    if (el) el.textContent = text;
    if (speakNow) {
      window.SightPayVoice.speak(text, { assertive, saveAsLast: true });
    }
  }

  function resetResultPanel() {
    const panel = $("cash-result-panel");
    const totalEl = $("cash-total-display");
    const listEl = $("cash-breakdown-list");
    const repeatBtn = $("btn-cash-repeat");
    if (panel) panel.classList.add("hidden");
    if (totalEl) totalEl.textContent = "";
    if (listEl) listEl.innerHTML = "";
    if (repeatBtn) repeatBtn.disabled = !lastAnnouncement;
  }

  function showResult(analysis) {
    const panel = $("cash-result-panel");
    const totalEl = $("cash-total-display");
    const listEl = $("cash-breakdown-list");
    const repeatBtn = $("btn-cash-repeat");
    if (!panel || !totalEl || !listEl) return;

    panel.classList.remove("hidden");

    if (!analysis.ok) {
      lastAnnouncement = analysis.message;
      totalEl.textContent = "Scan Unclear — Not Counted";
      totalEl.className = "cash-total-big cash-total-unclear";
      listEl.innerHTML = `<li class="cash-row-item">${escapeHtml(analysis.message)}</li>`;
      if (repeatBtn) repeatBtn.disabled = false;
      window.SightPayFeedback.warning();
      setStatus(analysis.message, true, true);
      panel.focus();
      return;
    }

    lastAnnouncement = analysis.spokenText;
    totalEl.textContent = `₹${analysis.totalAmount.toLocaleString("en-IN")} (${analysis.totalNotes} ${analysis.totalNotes === 1 ? "note" : "notes"})`;
    totalEl.className = "cash-total-big cash-total-ok";

    listEl.innerHTML = analysis.breakdown
      .map(
        (item) =>
          `<li class="cash-row-item"><span>₹${item.denom} note${item.qty === 1 ? "" : "s"}</span><strong>${item.qty} × ₹${item.denom} = ₹${(item.qty * item.denom).toLocaleString("en-IN")}</strong></li>`
      )
      .join("");

    if (repeatBtn) repeatBtn.disabled = false;
    window.SightPayFeedback.success();
    setStatus(analysis.spokenText, true, true);
    panel.focus();
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // --- Camera Start / Single Capture / Cleanup ---
  async function startCamera() {
    stopCamera();
    resetResultPanel();

    const video = $("cash-video");
    const captureBtn = $("btn-cash-capture");
    const retryCamBtn = $("btn-cash-retry-camera");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg =
        "Camera access is not supported on this browser or device. Check your browser permissions, or select Return home to go back.";
      if (captureBtn) captureBtn.disabled = true;
      if (retryCamBtn) retryCamBtn.classList.remove("hidden");
      window.SightPayFeedback.error();
      setStatus(msg, true, true);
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
      cameraLive = true;

      if (captureBtn) captureBtn.disabled = false;
      if (retryCamBtn) retryCamBtn.classList.add("hidden");
      return true;
    } catch (_err) {
      cameraLive = false;
      if (captureBtn) captureBtn.disabled = true;
      if (retryCamBtn) retryCamBtn.classList.remove("hidden");
      const msg =
        "Camera permission was denied or no camera is available. Allow camera access in your browser settings to count cash, then select Retry camera, or select Return home.";
      window.SightPayFeedback.error();
      setStatus(msg, true, true);
      return false;
    }
  }

  function stopCamera() {
    cameraLive = false;
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    const video = $("cash-video");
    if (video) {
      video.srcObject = null;
      video.classList.add("hidden");
    }
    // Clear any temporary pixel buffer immediately (never persist images)
    const canvas = $("cash-capture-canvas");
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function captureSingleImageAndCount() {
    const video = $("cash-video");
    const canvas = $("cash-capture-canvas");
    if (!cameraLive || !video || !canvas || video.readyState < 2) {
      const msg = "Camera is not ready yet. Wait a moment or select Retry camera.";
      window.SightPayFeedback.warning();
      setStatus(msg, true, true);
      return;
    }

    // Grab ONE single downscaled snapshot locally in memory (never multi-frame, never uploaded/saved)
    const targetW = 320;
    const aspect = (video.videoHeight || 480) / Math.max(1, video.videoWidth || 640);
    const targetH = Math.max(180, Math.round(targetW * aspect));
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const frameData = ctx.getImageData(0, 0, targetW, targetH);

    // Immediately wipe temporary canvas pixels after extracting ImageData
    ctx.clearRect(0, 0, targetW, targetH);

    // Pause live video briefly while result is read so only this one image is counted
    try {
      video.pause();
    } catch (_err) {}

    window.SightPayFeedback.keyPress();
    const analysis = analyzeCapturedFrame(frameData);
    showResult(analysis);
  }

  function scanAgain() {
    resetResultPanel();
    const video = $("cash-video");
    if (cameraLive && video && video.srcObject) {
      video.play().catch(() => {});
      setStatus(
        "Ready to scan again. Place Indian rupee notes flat, side by side, fully visible, and not overlapping, then select Capture and Count.",
        true,
        false
      );
      const captureBtn = $("btn-cash-capture");
      if (captureBtn) captureBtn.focus();
    } else {
      startCamera();
    }
  }

  function repeatResult() {
    if (!lastAnnouncement) {
      setStatus("No cash counting result yet. Place notes flat side by side and select Capture and Count.", true);
      return;
    }
    window.SightPayVoice.speak(lastAnnouncement, { saveAsLast: false });
  }

  async function open() {
    lastAnnouncement = "";
    resetResultPanel();

    // Required exact announcement + clear placement instructions
    const openingMsg =
      "Cash counting camera opened. Place Indian rupee notes flat, side by side, fully visible, and not overlapping. Then select Capture and Count.";
    setStatus(openingMsg, true, false);

    // Request camera permission ONLY when the user explicitly opens Count Cash
    await startCamera();
  }

  function close() {
    stopCamera();
  }

  function init({ onReturnHome }) {
    onReturnHomeCallback = onReturnHome;

    const captureBtn = $("btn-cash-capture");
    if (captureBtn) captureBtn.addEventListener("click", captureSingleImageAndCount);

    const retryCamBtn = $("btn-cash-retry-camera");
    if (retryCamBtn) retryCamBtn.addEventListener("click", startCamera);

    const repeatBtn = $("btn-cash-repeat");
    if (repeatBtn) repeatBtn.addEventListener("click", repeatResult);

    const againBtn = $("btn-cash-scan-again");
    if (againBtn) againBtn.addEventListener("click", scanAgain);

    const homeBtn = $("btn-cash-return-home");
    if (homeBtn) {
      homeBtn.addEventListener("click", () => {
        close();
        if (typeof onReturnHomeCallback === "function") onReturnHomeCallback();
      });
    }
  }

  return {
    init,
    open,
    close,
    captureSingleImageAndCount,
    scanAgain,
    repeatResult,
    formatCashAnnouncement,
    analyzeCapturedFrame,
  };
})();
