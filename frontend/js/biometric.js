/**
 * SightPay Platform Biometric (WebAuthn) & Clearly-Labeled Prototype Simulation Module
 *
 * PRIVACY & SECURITY:
 * - Never scans, reads, or stores fingerprint images.
 * - Uses only the OS/device WebAuthn platform authenticator
 *   (`PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`).
 * - Only offers real fingerprint sign-in when supported by the device/browser AND
 *   enrolled & enabled for the selected user.
 * - Falls back cleanly to PIN sign-in on unavailability, cancellation, or failure.
 * - Provides a clearly labeled prototype simulation ONLY when real platform biometrics
 *   are unavailable on the device/browser.
 */

window.SightPayBiometric = (function () {
  const support = {
    webAuthn: typeof window !== "undefined" && typeof window.PublicKeyCredential === "function",
    platformAvailable: false,
    checked: false,
  };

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
        error: "Device biometric setup failed. Ensure screen lock and fingerprint are set up in your device settings.",
      };
    }
  }

  /**
   * Sign in using the real OS/device platform biometric prompt (WebAuthn assertion).
   */
  async function signInWithPlatformBiometric(username) {
    const API = window.SightPayAPI;
    if (!support.platformAvailable) {
      return {
        ok: false,
        code: "unavailable",
        error:
          "Device fingerprint sign-in is unavailable on this browser or device. Please enter your 4-digit PIN below.",
      };
    }

    const optRes = await API.biometricAuthOptions(username);
    if (!optRes.ok) {
      return {
        ok: false,
        status: optRes.status,
        code: optRes.data.code || "not_ready",
        error:
          optRes.data.error ||
          "Fingerprint sign-in is not available for this account. Please use your PIN below.",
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

    try {
      const assertion = await navigator.credentials.get({ publicKey });
      if (!assertion || !assertion.response) {
        return {
          ok: false,
          code: "cancelled",
          error: "Fingerprint sign-in was cancelled. Enter your 4-digit PIN using the keypad below.",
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
          error:
            verifyRes.data.error ||
            "Fingerprint verification failed. Please enter your 4-digit PIN using the keypad below.",
        };
      }

      return { ok: true, data: verifyRes.data };
    } catch (err) {
      const name = (err && err.name) || "";
      if (name === "NotAllowedError" || name === "AbortError") {
        return {
          ok: false,
          code: "cancelled",
          error:
            "Fingerprint sign-in was cancelled or timed out. Try again or enter your 4-digit PIN below.",
        };
      }
      return {
        ok: false,
        code: "failed",
        error:
          "Device fingerprint verification could not complete. Please enter your 4-digit PIN below.",
      };
    }
  }

  /**
   * Prototype-only simulation (explicitly labeled; NEVER presented as real fingerprint verification).
   */
  async function simulateBiometric(username, outcome = "success") {
    const res = await window.SightPayAPI.biometricSimulate(username, outcome);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: res.data.code || outcome,
        error: res.data.error || "Simulated biometric check did not succeed. Use your PIN below.",
      };
    }
    return { ok: true, data: res.data };
  }

  return {
    support,
    checkSupport,
    enrollOnDevice,
    signInWithPlatformBiometric,
    simulateBiometric,
    detectDeviceLabel,
  };
})();
