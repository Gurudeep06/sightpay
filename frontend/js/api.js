/**
 * SightPay API Client (Vanilla JS)
 *
 * Uses same-origin HttpOnly session cookies. Never logs or stores PIN digits.
 */

window.SightPayAPI = (function () {
  async function request(path, options = {}) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), 12000) : null;

    const fetchOptions = {
      method: options.method || "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      ...(controller ? { signal: controller.signal } : {}),
    };
    if (options.body !== undefined) {
      fetchOptions.body = JSON.stringify(options.body);
    }

    try {
      const response = await fetch(path, fetchOptions);
      if (timeoutId) window.clearTimeout(timeoutId);
      let data = {};
      try {
        data = await response.json();
      } catch (_err) {
        data = { error: "Unexpected response from server." };
      }
      return { ok: response.ok, status: response.status, data };
    } catch (_err) {
      if (timeoutId) window.clearTimeout(timeoutId);
      return {
        ok: false,
        status: 0,
        data: { error: "Connection timed out or server unreachable. Please check your link." },
      };
    }
  }

  return {
    getSession() {
      return request("/session");
    },
    getLanguageConfig() {
      return request("/config/languages");
    },
    setCustomPin(username, pin) {
      return request("/pin/set", { method: "POST", body: { username, pin } });
    },
    login(username, pin) {
      return request("/login", { method: "POST", body: { username, pin } });
    },
    logout() {
      return request("/logout", { method: "POST" });
    },
    startDemoWalkthrough(reset = true) {
      return request("/demo/start", { method: "POST", body: { reset } });
    },
    resetDemoData() {
      return request("/demo/reset", { method: "POST" });
    },
    getBalance() {
      return request("/balance");
    },
    getHistory(limit = 10) {
      return request(`/history?limit=${encodeURIComponent(limit)}`);
    },
    getContacts() {
      return request("/contacts");
    },
    getBills() {
      return request("/bills");
    },
    getAlerts() {
      return request("/alerts");
    },
    parseIntent(text) {
      return request("/parse-intent", { method: "POST", body: { text } });
    },
    previewTransfer(recipient, amount, qrInfo = null) {
      return request("/transfer", {
        method: "POST",
        body: {
          recipient,
          amount,
          preview: true,
          qr_upi_id: qrInfo ? qrInfo.upiId : null,
          qr_bank_name: qrInfo ? qrInfo.bankName : null,
        },
      });
    },
    executeTransfer(recipient, amount, confirmed, extraWarningConfirmed = false, qrInfo = null) {
      return request("/transfer", {
        method: "POST",
        body: {
          recipient,
          amount,
          confirmed: Boolean(confirmed),
          extra_warning_confirmed: Boolean(extraWarningConfirmed),
          qr_upi_id: qrInfo ? qrInfo.upiId : null,
          qr_bank_name: qrInfo ? qrInfo.bankName : null,
        },
      });
    },
    receiveMoney(sender, amount, note = null) {
      return request("/receive-money", {
        method: "POST",
        body: { sender, amount, note },
      });
    },
    previewBill(category = "electricity", billId = null) {
      return request("/bills/pay", {
        method: "POST",
        body: { category, bill_id: billId, preview: true },
      });
    },
    payBill(category = "electricity", billId = null, confirmed = false) {
      return request("/bills/pay", {
        method: "POST",
        body: { category, bill_id: billId, confirmed: Boolean(confirmed) },
      });
    },
    createAlert(alertType = "help_me", note = null) {
      return request("/alerts", {
        method: "POST",
        body: { alert_type: alertType, note },
      });
    },
    biometricStatus() {
      return request("/biometric/status");
    },
    biometricRegisterOptions() {
      return request("/biometric/register/options", { method: "POST" });
    },
    biometricRegisterVerify(payload) {
      return request("/biometric/register/verify", { method: "POST", body: payload });
    },
    biometricDisable() {
      return request("/biometric/disable", { method: "POST" });
    },
    biometricAuthOptions(username, explicitRetry = false) {
      return request("/biometric/auth/options", {
        method: "POST",
        body: { username, explicit_retry: Boolean(explicitRetry) },
      });
    },
    biometricAuthVerify(payload) {
      return request("/biometric/auth/verify", { method: "POST", body: payload });
    },
    biometricSimulate(username, outcome = "success", explicitRetry = false) {
      return request("/biometric/simulate", {
        method: "POST",
        body: { username, outcome, explicit_retry: Boolean(explicitRetry) },
      });
    },
  };
})();
