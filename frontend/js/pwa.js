/**
 * SightPay Mobile App (PWA) Installer & Share Link Helper
 *
 * - Registers /sw.js so Android Chrome/Edge & iOS Safari can install SightPay
 *   as a fullscreen standalone mobile app directly from a link.
 * - Captures Android's native `beforeinstallprompt` event for 1-tap installation.
 * - Shows a clear guided hint for iPhone Safari ("Share -> Add to Home Screen").
 */

window.SightPayPWA = (function () {
  let deferredPrompt = null;

  function isStandalone() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function isIOS() {
    return /iphone|ipad|ipod/i.test(window.navigator.userAgent || "");
  }

  function updateInstallUI() {
    const installCard = document.getElementById("pwa-install-banner");
    const installBtn = document.getElementById("btn-install-pwa");
    const installStatus = document.getElementById("pwa-install-status");
    const settingsInstallBtn = document.getElementById("btn-settings-install-app");

    if (isStandalone()) {
      if (installCard) installCard.classList.add("hidden");
      if (installStatus) installStatus.textContent = "Installed as Standalone Mobile App";
      if (settingsInstallBtn) settingsInstallBtn.classList.add("hidden");
      return;
    }

    if (deferredPrompt) {
      if (installCard) installCard.classList.remove("hidden");
      if (installBtn) installBtn.classList.remove("hidden");
      if (settingsInstallBtn) settingsInstallBtn.classList.remove("hidden");
      if (installStatus) {
        installStatus.textContent = "Ready to install on your phone home screen!";
      }
    } else if (isIOS()) {
      if (installCard) installCard.classList.remove("hidden");
      if (installBtn) installBtn.classList.add("hidden");
      if (installStatus) {
        installStatus.textContent =
          "On iPhone/iPad: tap Safari's Share icon, then 'Add to Home Screen' to install SightPay.";
      }
    }
  }

  async function triggerInstall() {
    if (!deferredPrompt) {
      const msg = isIOS()
        ? "On iPhone Safari, tap the Share button at the bottom and choose Add to Home Screen to install SightPay."
        : "Open SightPay via an HTTPS link on Android Chrome or Edge, then tap Install App or Browser Menu -> Add to Home screen.";
      window.SightPayVoice.speak(msg, { saveAsLast: false });
      return;
    }

    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    deferredPrompt = null;
    updateInstallUI();

    if (choice && choice.outcome === "accepted") {
      window.SightPayFeedback.success();
      window.SightPayVoice.speak("SightPay is installing onto your mobile home screen!", {
        saveAsLast: false,
      });
    }
  }

  function init() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      deferredPrompt = event;
      updateInstallUI();
    });

    window.addEventListener("appinstalled", () => {
      deferredPrompt = null;
      updateInstallUI();
    });

    const installBtn = document.getElementById("btn-install-pwa");
    if (installBtn) installBtn.addEventListener("click", triggerInstall);

    const settingsInstallBtn = document.getElementById("btn-settings-install-app");
    if (settingsInstallBtn) settingsInstallBtn.addEventListener("click", triggerInstall);

    const shareBtn = document.getElementById("btn-copy-app-link");
    if (shareBtn) {
      shareBtn.addEventListener("click", async () => {
        const url = window.location.origin;
        try {
          if (navigator.share) {
            await navigator.share({
              title: "SightPay Mobile App",
              text: "Open SightPay Voice Banking on mobile and tap Install App:",
              url,
            });
            return;
          }
          await navigator.clipboard.writeText(url);
          window.SightPayFeedback.success();
          window.SightPayVoice.speak("SightPay app link copied to clipboard.", { saveAsLast: false });
        } catch (_err) {
          window.SightPayVoice.speak(`SightPay link is ${url}`, { saveAsLast: false });
        }
      });
    }

    updateInstallUI();
  }

  return { init, triggerInstall };
})();
