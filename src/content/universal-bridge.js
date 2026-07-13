if (!window.__cinesorteUniversalBridge) {
  window.__cinesorteUniversalBridge = true;
  window.addEventListener("message", (event) => {
    if (
      event.source !== window ||
      event.data?.source !== "cinesorte-universal-main"
    )
      return;
    if (event.data.type === "ready")
      chrome.runtime.sendMessage({
        type: "CINESORTE_STATUS",
        payload: {
          provider: event.data.payload.provider,
          status: "main-collector-ready",
          url: location.href,
          isTopFrame: window === window.top,
          capturedAt: new Date().toISOString(),
        },
      });
    if (event.data.type === "progress" && event.data.payload) {
      chrome.runtime.sendMessage({
        type: "CINESORTE_STATUS",
        payload: {
          provider: event.data.payload.provider,
          status: "capturing",
          url: location.href,
          isTopFrame: window === window.top,
          capturedAt: new Date().toISOString(),
        },
      });
      chrome.runtime.sendMessage({
        type: "CINESORTE_PROGRESS",
        payload: event.data.payload,
      });
    }
  });
}
