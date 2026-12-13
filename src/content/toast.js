(() => {
  if (window.__cinesorteToastReady) return;
  window.__cinesorteToastReady = true;
  let timer = null;

  function showToast({
    title = "CineSorte Sync",
    message = "",
    tone = "violet",
    actionLabel = null,
    actionType = null,
    actionUrl = null,
    actionMode = "popup",
    quickRating = null,
    secondaryActionLabel = null,
    secondaryActionUrl = null,
    secondaryQuickRating = null,
  } = {}) {
    document.querySelector("#cinesorte-sync-toast")?.remove();
    const toast = document.createElement("aside");
    toast.id = "cinesorte-sync-toast";
    toast.setAttribute("role", "status");
    const accent =
      tone === "success" ? "#34d399" : tone === "error" ? "#f87171" : "#a78bfa";
    toast.innerHTML = `<img alt="" /><div><strong></strong><p></p><span class="cinesorte-toast-actions"><button class="cinesorte-toast-action" type="button" hidden></button><button class="cinesorte-toast-secondary" type="button" hidden></button></span></div><button class="cinesorte-toast-close" type="button" aria-label="Fechar">×</button>`;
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
    const action = toast.querySelector(".cinesorte-toast-action");
    const actions = toast.querySelector(".cinesorte-toast-actions");
    const showRatingPicker = (payload) => {
      clearTimeout(timer);
      paragraph.textContent = "Escolha uma nota de 1 a 5 estrelas.";
      actions.replaceChildren();
      for (let rating = 1; rating <= 5; rating += 1) {
        const star = document.createElement("button");
        star.type = "button";
        star.textContent = "★";
        star.setAttribute("aria-label", `${rating} ${rating === 1 ? "estrela" : "estrelas"}`);
        Object.assign(star.style, {
          margin: "7px 3px 0 0",
          padding: "2px",
          border: "0",
          background: "transparent",
          color: "#fde047",
          fontSize: "20px",
          cursor: "pointer",
        });
        star.addEventListener("click", async () => {
          for (const button of actions.querySelectorAll("button"))
            button.disabled = true;
          paragraph.textContent = "Salvando sua avaliação…";
          const result = await chrome.runtime
            .sendMessage({
              type: "CINESORTE_SUBMIT_RATING",
              payload: { ...payload, rating },
            })
            .catch((error) => ({ ok: false, message: error.message }));
          if (!result?.ok) {
            paragraph.textContent =
              result?.message || "Não foi possível salvar a avaliação.";
            for (const button of actions.querySelectorAll("button"))
              button.disabled = false;
            return;
          }
          strong.textContent = "Avaliação salva";
          paragraph.textContent = `${rating} ${rating === 1 ? "estrela" : "estrelas"} no CineSorte.`;
          actions.replaceChildren();
          timer = setTimeout(dismiss, 1800);
        });
        actions.appendChild(star);
      }
    };
    const runAction = (type, url, mode, ratingPayload) => {
      if (ratingPayload) {
        showRatingPicker(ratingPayload);
        return;
      }
      if (type)
        window.postMessage(
          { source: "cinesorte-sync-toast", type },
          window.location.origin,
        );
      else if (url) {
        if (mode === "tab") window.open(url, "_blank", "noopener");
        else
          window.open(
            url,
            "cinesorte-quick-action",
            "popup,width=520,height=720,resizable=yes,scrollbars=yes",
          );
      }
      dismiss();
    };
    const styleAction = (button, secondary = false) =>
      Object.assign(button.style, {
        marginTop: "7px",
        marginRight: "5px",
        padding: "5px 9px",
        border: `1px solid ${accent}55`,
        borderRadius: "7px",
        background: secondary ? "rgba(255,255,255,.05)" : `${accent}20`,
        color: secondary ? "#d4d4d8" : accent,
        fontSize: "10px",
        fontWeight: "800",
        cursor: "pointer",
      });
    if (actionLabel && (actionType || actionUrl || quickRating)) {
      action.hidden = false;
      action.textContent = actionLabel;
      styleAction(action);
      action.addEventListener("click", () =>
        runAction(actionType, actionUrl, actionMode, quickRating),
      );
    }
    const secondaryAction = toast.querySelector(".cinesorte-toast-secondary");
    if (
      secondaryActionLabel &&
      (secondaryActionUrl || secondaryQuickRating)
    ) {
      secondaryAction.hidden = false;
      secondaryAction.textContent = secondaryActionLabel;
      styleAction(secondaryAction, true);
      secondaryAction.addEventListener("click", () =>
        runAction(null, secondaryActionUrl, "popup", secondaryQuickRating),
      );
    }
    const close = toast.querySelector(".cinesorte-toast-close");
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
    timer = setTimeout(
      dismiss,
      actionLabel || secondaryActionLabel ? 9000 : 3200,
    );
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (window === window.top && message?.type === "CINESORTE_SHOW_TOAST")
      showToast(message.payload);
  });
})();
