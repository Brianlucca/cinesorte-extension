const STORAGE_KEY = "cinesorteProgress";
const FRONTEND_URL = "https://cinesorte.vercel.app";
const PROVIDERS = {
  netflix: "Netflix",
  "prime-video": "Prime Video",
  "disney-plus": "Disney+",
  max: "Max",
  globoplay: "Globoplay",
  "paramount-plus": "Paramount+",
  "apple-tv-plus": "Apple TV+",
  crunchyroll: "Crunchyroll",
  youcine: "YouCine",
};
const STATUSES = {
  "page-detected": "Streaming detectado. Procurando o player…",
  "main-collector-ready": "Coletor conectado. Aguardando o vídeo…",
  "player-not-found":
    "Página detectada, mas o player ainda não foi encontrado.",
  "waiting-metadata": "Player encontrado. Aguardando os dados do vídeo…",
  capturing: "Conectado e capturando o progresso.",
};

function formatTime(seconds) {
  const minutes = Math.floor((seconds || 0) / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}min`
    : `${minutes}min`;
}

function reviewUrl(item) {
  if (!item.tmdbId) return null;
  const path =
    item.mediaType === "tv" && item.seasonNumber && item.episodeNumber
      ? `/app/tv/${item.tmdbId}/season/${item.seasonNumber}/episode/${item.episodeNumber}`
      : `/app/${item.mediaType === "tv" ? "tv" : "movie"}/${item.tmdbId}`;
  return `${FRONTEND_URL}${path}?avaliar=1#avaliacoes`;
}

async function render() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEY,
    "cinesorteCaptureStatus",
    "cinesorteSettings",
    "cinesortePreferences",
    "cinesorteSyncState",
  ]);
  const settings = stored.cinesorteSettings || {};
  document.querySelector("#connect").hidden = Boolean(settings.accessToken);
  document.querySelector("#connected").hidden = !settings.accessToken;
  document.querySelector("#accountName").textContent = settings.account
    ?.username
    ? `@${settings.account.username}`
    : "Sincronização conectada";
  const items = Object.values(stored[STORAGE_KEY] || {})
    .sort((a, b) => new Date(b.capturedAt) - new Date(a.capturedAt))
    .slice(0, 8);
  document.querySelector("#empty").hidden = items.length > 0;
  const status = stored.cinesorteCaptureStatus;
  const statusElement = document.querySelector("#status");
  const recent =
    status && Date.now() - new Date(status.capturedAt).getTime() < 120000;
  statusElement.hidden = !recent;
  if (recent)
    statusElement.textContent = STATUSES[status.status] || status.status;
  const list = document.querySelector("#list");
  list.replaceChildren();
  const syncState = stored.cinesorteSyncState;
  const syncLabels = {
    synced: "Progresso sincronizado",
    syncing: "Sincronizando…",
    offline: "CineSorte temporariamente indisponível",
    error: `Erro no último envio: ${syncState?.message || "falha desconhecida"}`,
    ignored: "Título ignorado",
  };
  const livePlayerLabel =
    status?.status === "capturing"
      ? "Reprodução detectada"
      : status?.status === "main-collector-ready"
        ? "Player conectado; aguardando vídeo"
        : "Aguardando reprodução";
  document.querySelector("#syncState").textContent = settings.accessToken
    ? `${syncLabels[syncState?.status] || livePlayerLabel}${syncState?.at ? ` · ${new Date(syncState.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : ""}`
    : "Sem conexão com o CineSorte";
  for (const item of items) {
    const percent =
      Number(item.durationSeconds) > 0
        ? Math.min(
            100,
            Math.round(
              (Number(item.positionSeconds) / Number(item.durationSeconds)) *
                100,
            ),
          )
        : 0;
    const card = document.createElement("div");
    card.className = "item";
    const imagePath = item.backdropPath || item.posterPath;
    const imageUrl =
      item.thumbnailUrl ||
      (imagePath ? `https://image.tmdb.org/t/p/w780${imagePath}` : "");
    if (imageUrl)
      card.style.backgroundImage = `linear-gradient(90deg,rgba(10,10,12,.96),rgba(10,10,12,.68)),url(${imageUrl})`;
    card.innerHTML = `<button class="remove" type="button" aria-label="Remover">×</button><a class="stream-link" target="_blank" rel="noreferrer"><span class="provider">${PROVIDERS[item.provider] || item.provider}</span><div class="title"></div><div class="meta"><span>${formatTime(item.positionSeconds)} de ${formatTime(item.durationSeconds)}</span><span>${percent}%</span></div><div class="bar"><span style="width:${percent}%"></span></div></a><div class="card-actions"><a class="continue-action" target="_blank" rel="noreferrer">${percent >= 85 ? "Assistir novamente" : "Continuar"}</a>${percent >= 85 && reviewUrl(item) ? `<a class="review-action" target="_blank" rel="noreferrer">☆ Avaliar</a>` : ""}</div>`;
    const link = card.querySelector("a");
    link.href = item.url;
    card.querySelector(".continue-action").href = item.url;
    const reviewAction = card.querySelector(".review-action");
    if (reviewAction) reviewAction.href = reviewUrl(item);
    link.querySelector(".title").textContent =
      item.title || PROVIDERS[item.provider] || "Streaming";
    card.querySelector(".remove").addEventListener("click", async () => {
      await chrome.runtime.sendMessage({
        type: "CINESORTE_REMOVE_PROGRESS",
        payload: item,
      });
      card.remove();
      if (!list.children.length)
        document.querySelector("#empty").hidden = false;
    });
    list.appendChild(card);
  }
  const preferences = stored.cinesortePreferences || {};
  document.querySelector("#notifications").checked =
    preferences.notifications !== false;
  const providerSettings = document.querySelector("#providerSettings");
  providerSettings.replaceChildren();
  for (const [id, label] of Object.entries(PROVIDERS)) {
    const row = document.createElement("label");
    row.innerHTML = `<span>${label}</span><input type="checkbox" ${preferences.providers?.[id] === false ? "" : "checked"}>`;
    row
      .querySelector("input")
      .addEventListener("change", (event) =>
        savePreferenceProvider(id, event.target.checked),
      );
    providerSettings.appendChild(row);
  }
  document.querySelector("#diagnostic").textContent =
    `Conta: ${settings.account?.username || "desconectada"}\nPlayer: ${status?.status || "aguardando"}\nServiço: ${status?.provider || "—"}\nÚltimo envio: ${syncState?.at || "—"}\nAPI: ${syncState?.status === "error" ? "erro" : settings.accessToken ? "conectada" : "desconectada"}`;
}

async function validateConnectedSession() {
  const result = await chrome.runtime
    .sendMessage({ type: "CINESORTE_VALIDATE_SESSION" })
    .catch(() => ({ valid: false }));
  await render();
  return result;
}

async function updatePreferences(patch) {
  const stored = await chrome.storage.local.get("cinesortePreferences");
  await chrome.storage.local.set({
    cinesortePreferences: { ...(stored.cinesortePreferences || {}), ...patch },
  });
}
async function savePreferenceProvider(id, enabled) {
  const stored = await chrome.storage.local.get("cinesortePreferences");
  const current = stored.cinesortePreferences || {};
  await updatePreferences({
    providers: { ...(current.providers || {}), [id]: enabled },
    consents: { ...(current.consents || {}), [id]: enabled },
  });
}

document.querySelector("#signIn").addEventListener("click", () => {
  const url = `${FRONTEND_URL}/extension/connect?extensionId=${encodeURIComponent(chrome.runtime.id)}`;
  chrome.tabs.create({ url });
  window.close();
});

document.querySelector("#disconnect").addEventListener("click", async () => {
  const result = await chrome.runtime.sendMessage({ type: "CINESORTE_DISCONNECT" });
  if (!result?.ok) {
    document.querySelector("#syncState").textContent = "Não foi possível desconectar. Tente novamente.";
    return;
  }
  await render();
});
document
  .querySelector("#notifications")
  .addEventListener("change", (event) =>
    updatePreferences({ notifications: event.target.checked }),
  );
document
  .querySelector("#refreshDetection")
  .addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = "…";
    await chrome.runtime.sendMessage({ type: "CINESORTE_REFRESH_DETECTION" });
    window.setTimeout(() => {
      button.disabled = false;
      button.textContent = "↻";
      render();
    }, 900);
  });
document.querySelector("#clearLocal").addEventListener("click", async () => {
  await chrome.storage.local.remove(STORAGE_KEY);
  await render();
});
document.querySelectorAll(".tabs button").forEach((button) =>
  button.addEventListener("click", () => {
    document
      .querySelectorAll(".tabs button")
      .forEach((item) => item.classList.toggle("active", item === button));
    document.querySelector("#continuePanel").hidden =
      button.dataset.tab !== "continue";
    document.querySelector("#settingsPanel").hidden =
      button.dataset.tab !== "settings";
    document.querySelector("#empty").hidden =
      button.dataset.tab !== "continue" ||
      document.querySelector("#list").children.length > 0;
  }),
);

async function initialize() {
  // Renderiza primeiro o token salvo para não piscar como desconectado enquanto
  // o service worker acorda e valida a sessão em segundo plano.
  await render();
  const stored = await chrome.storage.local.get("cinesorteSettings");
  if (!stored.cinesorteSettings?.accessToken) return;
  await validateConnectedSession();
  await chrome.runtime
    .sendMessage({ type: "CINESORTE_SYNC_PROGRESS" })
    .catch(() => null);
  await render();
}

initialize();
chrome.storage.onChanged.addListener(render);
