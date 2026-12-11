/**
 * SightPay Platform Biometric (WebAuthn) & Clearly-Labeled Prototype Simulation Module (v2)
 *
 * PRIVACY & SECURITY:
 * - Never accesses, scans, captures, or stores fingerprint images.
 * - Uses ONLY the device/OS secure biometric prompt via WebAuthn Platform Authenticator
 *   (`PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`).
 * - Supports automatic launch when the sign-in screen opens (one-shot only; never reopens
 *   repeatedly on cancel or failure) and detects when a browser blocks automatic launch
 *   without a user gesture so SightPay can explain the limitation aloud and focus PIN entry.
 * - Uses AbortController so entering a PIN immediately cancels any pending biometric request.
 */

window.SightPayBiometric = (function () {
  const support = {
    webAuthn: typeof window !== "undefined" && typeof window.PublicKeyCredential === "function",
    platformAvailable: false,
    checked: false,
  };

  let activeAbortController = null;
  let inFlight = false;

  function b64urlToBuffer(b64url) {
    const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
    const b64 = (b64url + pad).replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      bytes[i] = raw.charCodeAt(i);
    }
    return bytes.buffer;
  }

  function bufferToB64url(buf) {
    const bytes = new Uint8Array(buf);
    let str = "";
    for (let i = 0; i < bytes.length; i += 1) {
      str += String.fromCharCode(bytes[i]);
    }
    return window.btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function detectDeviceLabel() {
    const ua = navigator.userAgent || "";
    if (/Android/i.test(ua)) return "Android Biometric Prompt";
    if (/iPhone|iPad/i.test(ua)) return "Apple Touch ID / Face ID";
    if (/Windows/i.test(ua)) return "Windows Hello Biometric";
    if (/Mac/i.test(ua)) return "macOS Touch ID";
    return "Device Platform Authenticator";
  }

  function cancelPendingPrompt() {
    if (activeAbortController) {
      try {
        activeAbortController.abort();
      } catch (_err) {}
      activeAbortController = null;
    }
    inFlight = false;
  }

  async function checkSupport() {
    if (!support.webAuthn) {
      support.platformAvailable = false;
      support.checked = true;
      return false;
    }
    try {
      if (typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
        support.platformAvailable =
          await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      } else {
        support.platformAvailable = false;
      }
    } catch (_err) {
      support.platformAvailable = false;
    }
    support.checked = true;
    return support.platformAvailable;
  }

  /**
   * Enroll a real OS/device platform biometric credential (requires authenticated session).
   */
  async function enrollOnDevice() {
    const API = window.SightPayAPI;
    if (!support.platformAvailable) {
      return {
        ok: false,
        code: "unavailable",
        error: "Your browser or device does not support a built-in biometric authenticator.",
      };
    }

    const optRes = await API.biometricRegisterOptions();
    if (!optRes.ok) {
      return { ok: false, error: optRes.data.error || "Could not start fingerprint setup." };
    }

    const rawOpts = optRes.data.options;
    const publicKey = {
      ...rawOpts,
      challenge: b64urlToBuffer(rawOpts.challenge),
      user: {
        ...rawOpts.user,
        id: b64urlToBuffer(rawOpts.user.id),
      },
      excludeCredentials: (rawOpts.excludeCredentials || []).map((c) => ({
        ...c,
        id: b64urlToBuffer(c.id),
      })),
    };

    try {
      const cred = await navigator.credentials.create({ publicKey });
      if (!cred || !cred.response) {
        return { ok: false, code: "cancelled", error: "Fingerprint setup was cancelled." };
      }

      const credentialId = bufferToB64url(cred.rawId);
      const clientDataJson = bufferToB64url(cred.response.clientDataJSON);
      let publicKeyB64 = null;
      if (typeof cred.response.getPublicKey === "function") {
        const pkBuf = cred.response.getPublicKey();
        if (pkBuf) publicKeyB64 = bufferToB64url(pkBuf);
      }

      const verifyRes = await API.biometricRegisterVerify({
        credential_id: credentialId,
        client_data_json: clientDataJson,
        public_key: publicKeyB64,
        device_label: detectDeviceLabel(),
      });

      if (!verifyRes.ok) {
        return {
          ok: false,
          error: verifyRes.data.error || "Could not complete fingerprint enrollment.",
        };
      }
      return { ok: true, data: verifyRes.data };
    } catch (err) {
      const name = (err && err.name) || "";
      if (name === "NotAllowedError" || name === "AbortError") {
        return {
          ok: false,
          code: "cancelled",
          error: "Fingerprint enrollment was cancelled on your device. You can try again anytime.",
        };
      }
      if (name === "InvalidStateError") {
        return {
          ok: false,
          code: "already_enrolled",
          error: "This device is already enrolled for fingerprint sign-in.",
        };
      }
      return {
        ok: false,
        code: "failed",
        error: "Device biometric setup failed. Ensure screen lock and fingerprint are enabled in device settings.",
      };
    }
  }

  /**
   * Sign in using the real OS/device platform biometric prompt (WebAuthn assertion).
   * Supports `isAutoLaunch: true` to cleanly distinguish browser auto-prompt blocks
   * from user cancellation without ever looping.
   */
  async function signInWithPlatformBiometric(
    username,
    { isAutoLaunch = false, explicitRetry = false } = {}
  ) {
    const API = window.SightPayAPI;
    if (inFlight) {
      return { ok: false, code: "in_flight", error: "Biometric prompt is already open." };
    }

    if (!support.platformAvailable) {
      return {
        ok: false,
        code: "unavailable",
        countsAsAttempt: false,
        error:
          "Device fingerprint sign-in is unavailable on this browser or device. Please enter your 4-digit PIN below.",
      };
    }

    inFlight = true;
    const optRes = await API.biometricAuthOptions(username, explicitRetry);
    if (!optRes.ok) {
      inFlight = false;
      return {
        ok: false,
        status: optRes.status,
        code: optRes.data.code || "not_ready",
        countsAsAttempt: false,
        attemptsUsed: optRes.data.biometric_attempts_used,
        attemptsRemaining: optRes.data.biometric_attempts_remaining,
        limitReached: Boolean(optRes.data.biometric_limit_reached),
        error:
          optRes.data.error ||
          "Fingerprint sign-in is not available for this account. Please enter your 4-digit PIN below.",
      };
    }

    const rawOpts = optRes.data.options;
    const publicKey = {
      ...rawOpts,
      challenge: b64urlToBuffer(rawOpts.challenge),
      allowCredentials: (rawOpts.allowCredentials || []).map((c) => ({
        ...c,
        id: b64urlToBuffer(c.id),
      })),
    };

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    activeAbortController = controller;
    const startedAt = Date.now();

    try {
      const getArgs = controller ? { publicKey, signal: controller.signal } : { publicKey };
      const assertion = await navigator.credentials.get(getArgs);
      activeAbortController = null;
      inFlight = false;

      if (!assertion || !assertion.response) {
        return {
          ok: false,
          code: "cancelled",
          error: "Fingerprint sign-in was cancelled. Tap 'Sign in with fingerprint' to retry, or enter your 4-digit PIN below.",
        };
      }

      const verifyRes = await API.biometricAuthVerify({
        username,
        credential_id: bufferToB64url(assertion.rawId),
        client_data_json: bufferToB64url(assertion.response.clientDataJSON),
        authenticator_data: bufferToB64url(assertion.response.authenticatorData),
        signature: bufferToB64url(assertion.response.signature),
      });

      if (!verifyRes.ok) {
        return {
          ok: false,
          status: verifyRes.status,
          code: verifyRes.data.code || "failed",
          countsAsAttempt: verifyRes.status !== 423,
          attemptsUsed: verifyRes.data.biometric_attempts_used,
          attemptsRemaining: verifyRes.data.biometric_attempts_remaining,
          limitReached: Boolean(verifyRes.data.biometric_limit_reached),
          error:
            verifyRes.data.error ||
            "Fingerprint verification failed. You can retry fingerprint sign-in or enter your 4-digit PIN below.",
        };
      }

      return { ok: true, data: verifyRes.data };
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      const wasAbortedByApp = Boolean(controller && controller.signal && controller.signal.aborted);
      activeAbortController = null;
      inFlight = false;

      if (wasAbortedByApp) {
        return { ok: false, code: "aborted_by_app", countsAsAttempt: false, error: "" };
      }

      const name = (err && err.name) || "";
      // Distinguish browser blocking automatic prompt (no user gesture) from human cancellation
      if (isAutoLaunch && (name === "NotAllowedError" || name === "SecurityError") && elapsedMs < 400) {
        return {
          ok: false,
          code: "auto_launch_blocked",
          countsAsAttempt: false,
          error:
            "This browser cannot open the fingerprint prompt automatically without a tap. Tap 'Sign in with fingerprint' to start it, or enter your 4-digit PIN below.",
        };
      }

      if (name === "NotAllowedError" || name === "AbortError") {
        return {
          ok: false,
          code: "cancelled",
          countsAsAttempt: false,
          error:
            "Fingerprint sign-in was cancelled. Tap 'Sign in with fingerprint' to retry, or enter your 4-digit PIN below.",
        };
      }

      return {
        ok: false,
        code: "failed",
        countsAsAttempt: true,
        error:
          "Device fingerprint verification failed. Tap 'Sign in with fingerprint' to retry, or enter your 4-digit PIN below.",
      };
    }
  }

  /**
   * Prototype-only simulation (explicitly labeled; NEVER presented as real fingerprint verification).
   */
  async function simulateBiometric(username, outcome = "success", { explicitRetry = false } = {}) {
    const res = await window.SightPayAPI.biometricSimulate(username, outcome, explicitRetry);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: res.data.code || outcome,
        countsAsAttempt: outcome === "failed" && res.status !== 423,
        attemptsUsed: res.data.biometric_attempts_used,
        attemptsRemaining: res.data.biometric_attempts_remaining,
        limitReached: Boolean(res.data.biometric_limit_reached),
        error: res.data.error || "Simulated biometric check did not succeed. Use your PIN below.",
      };
    }
    return { ok: true, data: res.data };
  }

  return {
    support,
    checkSupport,
    cancelPendingPrompt,
    isPromptActive: () => inFlight,
    enrollOnDevice,
    signInWithPlatformBiometric,
    simulateBiometric,
    detectDeviceLabel,
  };
})();
