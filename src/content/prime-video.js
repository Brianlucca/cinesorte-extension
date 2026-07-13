if (!window.__cinesortePrimeBridge) {
  window.__cinesortePrimeBridge = true;
  const PROVIDER = "prime-video";
  let lastStatus = "";

  function reportStatus(status) {
    if (status === lastStatus) return;
    lastStatus = status;
    chrome.runtime.sendMessage({
      type: "CINESORTE_STATUS",
      payload: {
        provider: PROVIDER,
        status,
        url: location.href,
        isTopFrame: window === window.top,
        capturedAt: new Date().toISOString(),
      },
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "cinesorte-prime-main")
      return;
    if (event.data.type === "ready") {
      reportStatus("main-collector-ready");
      return;
    }
    if (event.data.type !== "progress" || !event.data.payload) return;
    reportStatus("capturing");
    chrome.runtime.sendMessage({
      type: "CINESORTE_PROGRESS",
      payload: event.data.payload,
    });
  });

  reportStatus("page-detected");
}
