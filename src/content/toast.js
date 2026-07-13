(() => {
  if (window.__cinesorteToastReady) return;
  window.__cinesorteToastReady = true;
  let timer = null;

  function showToast({
    title = "CineSorte Sync",
    message = "",
    tone = "violet",
  } = {}) {
    document.querySelector("#cinesorte-sync-toast")?.remove();
    const toast = document.createElement("aside");
    toast.id = "cinesorte-sync-toast";
    toast.setAttribute("role", "status");
    const accent =
      tone === "success" ? "#34d399" : tone === "error" ? "#f87171" : "#a78bfa";
    toast.innerHTML = `<img alt="" /><div><strong></strong><p></p></div><button type="button" aria-label="Fechar">×</button>`;
    Object.assign(toast.style, {
      position: "fixed",
      zIndex: "2147483647",
      top: "12px",
      right: "12px",
      width: "min(310px,calc(100vw - 24px))",
      display: "grid",
      gridTemplateColumns: "28px 1fr 22px",
      alignItems: "center",
      gap: "9px",
      padding: "10px 11px",
      border: `1px solid ${accent}38`,
      borderRadius: "12px",
      background:
        "linear-gradient(135deg,rgba(16,16,20,.96),rgba(28,20,45,.96))",
      color: "#fff",
      boxShadow: "0 14px 42px rgba(0,0,0,.45)",
      backdropFilter: "blur(14px)",
      fontFamily: "Inter,system-ui,sans-serif",
      transform: "translateY(-10px)",
      opacity: "0",
      transition: "opacity .2s ease,transform .2s ease",
    });
    const image = toast.querySelector("img");
    image.src = chrome.runtime.getURL("icons/icon-48.png");
    Object.assign(image.style, {
      width: "28px",
      height: "28px",
      borderRadius: "8px",
      objectFit: "cover",
    });
    const strong = toast.querySelector("strong");
    strong.textContent = title;
    Object.assign(strong.style, {
      display: "block",
      color: accent,
      fontSize: "11px",
      fontWeight: "850",
      letterSpacing: ".01em",
    });
    const paragraph = toast.querySelector("p");
    paragraph.textContent = message;
    Object.assign(paragraph.style, {
      margin: "2px 0 0",
      color: "#c4c4ca",
      fontSize: "10.5px",
      lineHeight: "1.35",
    });
    const close = toast.querySelector("button");
    Object.assign(close.style, {
      border: "0",
      background: "transparent",
      color: "#a1a1aa",
      fontSize: "20px",
      cursor: "pointer",
    });
    const dismiss = () => {
      clearTimeout(timer);
      toast.style.opacity = "0";
      toast.style.transform = "translateY(-10px)";
      setTimeout(() => toast.remove(), 230);
    };
    close.addEventListener("click", dismiss);
    document.documentElement.appendChild(toast);
    requestAnimationFrame(() => {
      toast.style.opacity = "1";
      toast.style.transform = "translateY(0)";
    });
    timer = setTimeout(dismiss, 3200);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (window === window.top && message?.type === "CINESORTE_SHOW_TOAST")
      showToast(message.payload);
  });
})();
