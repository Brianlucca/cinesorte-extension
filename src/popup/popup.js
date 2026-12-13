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
  "player-found": "Player encontrado. Identificando o conteúdo…",
  "player-not-found":
    "Página detectada, mas o player ainda não foi encontrado.",
  "waiting-metadata": "Player encontrado. Aguardando os dados do vídeo…",
  capturing: "Conectado e capturando o progresso.",
};
let correctionTarget = null;
let listTarget = null;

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

function mediaUrl(item) {
  if (!item.tmdbId) return null;
  return `${FRONTEND_URL}/app/${item.mediaType === "tv" ? "tv" : "movie"}/${item.tmdbId}`;
}

function openCorrectionDialog(item) {
  correctionTarget = item;
  const mainTitle = item.mediaTitle || item.seriesTitle || item.title || "";
  document.querySelector("#correctionMediaTitle").value = mainTitle;
  document.querySelector("#correctionSeriesTitle").value = item.seriesTitle || "";
  document.querySelector("#correctionEpisodeTitle").value = item.episodeTitle || "";
  document.querySelector("#correctionSeason").value = item.seasonNumber || "";
  document.querySelector("#correctionEpisode").value = item.episodeNumber || "";
  document.querySelector("#correctionError").hidden = true;
  document.querySelector("#correctionDialog").showModal();
}

async function openListDialog(item) {
  listTarget = item;
  const dialog = document.querySelector("#listDialog");
  const choices = document.querySelector("#listChoices");
  const errorElement = document.querySelector("#listDialogError");
  document.querySelector("#listDialogTitle").textContent =
    `${item.mediaTitle || item.seriesTitle || item.title} será salvo na lista escolhida.`;
  choices.textContent = "Carregando suas listas…";
  errorElement.hidden = true;
  dialog.showModal();
  const result = await chrome.runtime
    .sendMessage({ type: "CINESORTE_GET_LISTS" })
    .catch((error) => ({ ok: false, message: error.message }));
  choices.replaceChildren();
  if (!result?.ok) {
    errorElement.textContent = result?.message || "Não foi possível carregar suas listas.";
    errorElement.hidden = false;
    return;
  }
  if (!result.lists.length) {
    choices.textContent = "Você ainda não criou nenhuma lista no CineSorte.";
    return;
  }
  for (const list of result.lists) {
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = `<span></span><small></small>`;
    button.querySelector("span").textContent = list.name || "Minha Lista";
    button.querySelector("small").textContent =
      `${Array.isArray(list.items) ? list.items.length : 0} títulos`;
    button.addEventListener("click", async () => {
      for (const choice of choices.querySelectorAll("button")) choice.disabled = true;
      button.querySelector("small").textContent = "Salvando…";
      const saved = await chrome.runtime
        .sendMessage({
          type: "CINESORTE_ADD_TO_LIST",
          payload: { listId: list.id, progress: listTarget },
        })
        .catch((error) => ({ ok: false, message: error.message }));
      if (!saved?.ok) {
        errorElement.textContent = saved?.message || "Não foi possível adicionar o título.";
        errorElement.hidden = false;
        for (const choice of choices.querySelectorAll("button")) choice.disabled = false;
        button.querySelector("small").textContent =
          `${Array.isArray(list.items) ? list.items.length : 0} títulos`;
        return;
      }
      button.querySelector("small").textContent = "Adicionado ao CineSorte";
      window.setTimeout(() => dialog.close(), 650);
    });
    choices.appendChild(button);
  }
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
  document.querySelector(".account-avatar").textContent =
    (settings.account?.username?.[0] || "C").toUpperCase();
  const items = Object.values(stored[STORAGE_KEY] || {})
    .sort(
      (a, b) =>
        new Date(b.updatedAt || b.capturedAt || 0) -
        new Date(a.updatedAt || a.capturedAt || 0),
    )
    .slice(0, 12);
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
  document.querySelector(".capture-status").dataset.state = settings.accessToken
    ? syncState?.status || status?.status || "waiting"
    : "disconnected";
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
    const detailsUrl = mediaUrl(item);
    const ratingUrl = reviewUrl(item);
    const remaining = Math.max(
      0,
      Number(item.durationSeconds || 0) - Number(item.positionSeconds || 0),
    );
    card.innerHTML = `<div class="card-image" aria-hidden="true"></div><a class="stream-link" target="_blank" rel="noreferrer" aria-label="Abrir no streaming"></a><button class="remove" type="button" aria-label="Remover do histórico"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg></button><div class="card-content has-actions"><span class="provider"></span><div class="title"></div><div class="episode"></div><div class="bar"><span style="width:${percent}%"></span></div><div class="meta"><span>${percent >= 85 ? "Concluído" : `${formatTime(remaining)} restantes`}</span><span>${percent}%</span></div></div><div class="card-actions"><a class="continue-action" target="_blank" rel="noreferrer"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m7 4 13 8-13 8V4Z" /></svg>${percent >= 85 ? "Reassistir" : "Continuar"}</a><button class="edit-action icon-action" type="button" title="Corrigir identificação" aria-label="Corrigir identificação"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z" /></svg></button>${detailsUrl ? `<button class="list-action icon-action" type="button" title="Adicionar à Minha Lista no CineSorte" aria-label="Adicionar à Minha Lista no CineSorte"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z" /></svg></button>` : ""}${percent >= 85 && ratingUrl ? `<a class="review-action icon-action" target="_blank" rel="noreferrer" title="Avaliar no CineSorte" aria-label="Avaliar no CineSorte"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m12 2 3.09 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14l-5-4.87 6.91-1.01L12 2Z" /></svg></a>` : ""}</div>`;
    if (imageUrl)
      card.querySelector(".card-image").style.backgroundImage = `url(${imageUrl})`;
    const link = card.querySelector(".stream-link");
    link.href = item.url;
    card.querySelector(".continue-action").href = item.url;
    const reviewAction = card.querySelector(".review-action");
    if (reviewAction) reviewAction.href = ratingUrl;
    const listAction = card.querySelector(".list-action");
    if (listAction)
      listAction.addEventListener("click", () => openListDialog(item));
    card
      .querySelector(".edit-action")
      .addEventListener("click", () => openCorrectionDialog(item));
    card.querySelector(".provider").textContent =
      PROVIDERS[item.provider] || item.provider;
    card.querySelector(".title").textContent =
      item.mediaTitle || item.seriesTitle || item.title || PROVIDERS[item.provider] || "Streaming";
    const episode = card.querySelector(".episode");
    const episodeParts = [];
    if (item.seasonNumber && item.episodeNumber)
      episodeParts.push(`T${item.seasonNumber} · E${item.episodeNumber}`);
    if (item.episodeTitle && item.episodeTitle !== item.title)
      episodeParts.push(item.episodeTitle);
    if (item.manualCorrection) episodeParts.push("Corrigido por você");
    episode.textContent = episodeParts.join(" — ");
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
  document.querySelector("#libraryReminders").checked =
    preferences.libraryReminders !== false;
  const providerSettings = document.querySelector("#providerSettings");
  providerSettings.replaceChildren();
  for (const [id, label] of Object.entries(PROVIDERS)) {
    const row = document.createElement("label");
    row.innerHTML = `<span class="provider-name"><i></i>${label}</span><input type="checkbox" aria-label="Ativar ${label}" ${preferences.providers?.[id] === false ? "" : "checked"}>`;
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
  .querySelector("#libraryReminders")
  .addEventListener("change", (event) =>
    updatePreferences({ libraryReminders: event.target.checked }),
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
document.querySelector("#cancelCorrection").addEventListener("click", () => {
  document.querySelector("#correctionDialog").close();
  correctionTarget = null;
});
document.querySelector("#cancelList").addEventListener("click", () => {
  document.querySelector("#listDialog").close();
  listTarget = null;
});
document.querySelector("#listDialog").addEventListener("close", () => {
  listTarget = null;
});
document.querySelector("#correctionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!correctionTarget) return;
  const saveButton = document.querySelector("#saveCorrection");
  const errorElement = document.querySelector("#correctionError");
  const mediaTitle = document.querySelector("#correctionMediaTitle").value.trim();
  const seriesTitle = document.querySelector("#correctionSeriesTitle").value.trim();
  saveButton.disabled = true;
  saveButton.textContent = "Salvando…";
  errorElement.hidden = true;
  const result = await chrome.runtime
    .sendMessage({
      type: "CINESORTE_SAVE_CORRECTION",
      payload: {
        target: correctionTarget,
        correction: {
          title: seriesTitle || mediaTitle,
          mediaTitle,
          seriesTitle,
          episodeTitle: document
            .querySelector("#correctionEpisodeTitle")
            .value.trim(),
          seasonNumber: document.querySelector("#correctionSeason").value,
          episodeNumber: document.querySelector("#correctionEpisode").value,
        },
      },
    })
    .catch((error) => ({ ok: false, message: error.message }));
  saveButton.disabled = false;
  saveButton.textContent = "Salvar correção";
  if (!result?.ok) {
    errorElement.textContent =
      result?.message || "Não foi possível salvar a correção.";
    errorElement.hidden = false;
    return;
  }
  document.querySelector("#correctionDialog").close();
  correctionTarget = null;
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
