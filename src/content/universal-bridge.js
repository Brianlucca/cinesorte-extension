if (!window.__cinesorteUniversalBridge) {
  window.__cinesorteUniversalBridge = true;
  const allowedProviders = new Set([
    "netflix",
    "disney-plus",
    "max",
    "globoplay",
    "paramount-plus",
    "apple-tv-plus",
    "crunchyroll",
    "youcine",
  ]);
  let lastStatusSignature = "";

  function sendStatus(payload) {
    if (!payload?.provider || !allowedProviders.has(payload.provider)) return;
    const signature = `${payload.provider}:${payload.status}`;
    if (signature === lastStatusSignature) return;
    lastStatusSignature = signature;
    chrome.runtime.sendMessage({
      type: "CINESORTE_STATUS",
      payload: {
        provider: payload.provider,
        status: payload.status,
        url: payload.url || location.href,
        isTopFrame: window === window.top,
        capturedAt: new Date().toISOString(),
      },
    });
  }

  window.addEventListener("message", (event) => {
    if (
      event.source !== window ||
      event.data?.source !== "cinesorte-universal-main"
    )
      return;
    if (event.data.type === "ready")
      sendStatus({ ...event.data.payload, status: "main-collector-ready" });
    if (event.data.type === "status") sendStatus(event.data.payload);
    if (event.data.type === "metadata" && event.data.payload?.title && allowedProviders.has(event.data.payload.provider)) {
      chrome.runtime.sendMessage({
        type: "CINESORTE_METADATA",
        payload: event.data.payload,
      });
    }
    if (event.data.type === "progress" && event.data.payload) {
      if (!allowedProviders.has(event.data.payload.provider)) return;
      sendStatus({ ...event.data.payload, status: "capturing" });
      chrome.runtime.sendMessage({
        type: "CINESORTE_PROGRESS",
        payload: event.data.payload,
      });
    }
  });
}
