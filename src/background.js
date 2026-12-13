import {
  dedupeProgressRecords,
  progressCollection,
  progressKey,
  sameProgressIdentity,
  upsertProgress,
} from "./progress-identity.mjs";

const STORAGE_KEY = "cinesorteProgress";
const SETTINGS_KEY = "cinesorteSettings";
const STATUS_KEY = "cinesorteCaptureStatus";
const DISMISSED_KEY = "cinesorteDismissedProgress";
const CORRECTIONS_KEY = "cinesorteMetadataCorrections";
const LIBRARY_REMINDER_KEY = "cinesorteLibraryReminderState";
const PREFERENCES_KEY = "cinesortePreferences";
const SYNC_STATE_KEY = "cinesorteSyncState";
const FRONTEND_URL = "https://cinesorte.vercel.app";
const API_BASE_URL = "https://cinesorte-backend.onrender.com/api";
const resolveApiBaseUrl = () => API_BASE_URL;

const detectedProviderByTab = new Map();
const lastToastByTab = new Map();
const pendingSavedToastByTab = new Map();
const metadataByTab = new Map();
let progressWriteQueue = Promise.resolve();
const PROVIDER_LABELS = { netflix: "Netflix", "prime-video": "Prime Video", "disney-plus": "Disney+", max: "Max", globoplay: "Globoplay", "paramount-plus": "Paramount+", "apple-tv-plus": "Apple TV+", crunchyroll: "Crunchyroll", youcine: "YouCine" };

function quickRatingPayload(progress) {
  if (!progress?.tmdbId) return null;
  const isEpisode =
    progress.mediaType === "tv" &&
    Number(progress.seasonNumber) > 0 &&
    Number(progress.episodeNumber) > 0;
  return {
    mediaId: isEpisode
      ? `tv-${progress.tmdbId}-s${progress.seasonNumber}-e${progress.episodeNumber}`
      : String(progress.tmdbId),
    mediaType: isEpisode
      ? "episode"
      : progress.mediaType === "tv"
        ? "tv"
        : "movie",
    mediaTitle: isEpisode
      ? `${progress.episodeTitle || progress.title || "Episódio"} (S${progress.seasonNumber}E${progress.episodeNumber})`
      : progress.mediaTitle || progress.seriesTitle || progress.title || "Título",
    posterPath:
      progress.episodeStillPath || progress.posterPath || null,
    backdropPath:
      progress.episodeStillPath || progress.backdropPath || null,
  };
}

async function showTabToast(tabId, payload) {
  if (!tabId) return false;
  const stored = await chrome.storage.local.get(PREFERENCES_KEY);
  if (stored[PREFERENCES_KEY]?.notifications === false) return false;
  const signature = `${payload.title}:${payload.message}`;
  const previous = lastToastByTab.get(tabId);
  if (!payload.force && previous?.signature === signature && Date.now() - previous.at < 2000) return false;
  lastToastByTab.set(tabId, { signature, at: Date.now() });
  try {
    await chrome.tabs.sendMessage(tabId, { type: "CINESORTE_SHOW_TOAST", payload });
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["src/content/toast.js"], world: "ISOLATED" });
      await chrome.tabs.sendMessage(tabId, { type: "CINESORTE_SHOW_TOAST", payload });
      return true;
    } catch { return false; }
  }
}

async function validateSession() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = stored[SETTINGS_KEY] || {};
  if (!settings.accessToken) return { valid: false };
  try {
    const apiBaseUrl = resolveApiBaseUrl(settings);
    const response = await fetch(`${apiBaseUrl}/watch-progress/token/current`, { headers: { Authorization: `Bearer ${settings.accessToken}` } });
    if ([401, 403].includes(response.status)) {
      await chrome.storage.local.remove(SETTINGS_KEY);
      await chrome.storage.local.set({ [SYNC_STATE_KEY]: { status: "error", at: new Date().toISOString(), message: "Conexão expirada. Entre novamente." } });
      return { valid: false };
    }
    if (!response.ok) throw new Error("server-unavailable");
    const data = await response.json();
    await chrome.storage.local.set({ [SETTINGS_KEY]: { ...settings, apiBaseUrl, account: data.account || settings.account } });
    return { valid: true, account: data.account || settings.account };
  } catch {
    await chrome.storage.local.set({ [SYNC_STATE_KEY]: { status: "offline", at: new Date().toISOString(), message: "CineSorte temporariamente indisponível." } });
    return { valid: true, offline: true, account: settings.account };
  }
}

async function ensureProviderConsent(provider) {
  const stored = await chrome.storage.local.get(PREFERENCES_KEY);
  const preferences = stored[PREFERENCES_KEY] || {};
  if (preferences.providers?.[provider] === false) return false;
  if (preferences.consents?.[provider] !== true) {
    await chrome.storage.local.set({ [PREFERENCES_KEY]: { ...preferences, notifications: preferences.notifications !== false, providers: { ...(preferences.providers || {}), [provider]: true }, consents: { ...(preferences.consents || {}), [provider]: true } } });
  }
  return true;
}

async function writeLocalProgress(progress) {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const compacted = progressCollection(
    Object.values(stored[STORAGE_KEY] || {}),
  );
  const result = upsertProgress(compacted, progress);
  await chrome.storage.local.set({ [STORAGE_KEY]: result.items });
  return result.item;
}

function saveLocally(progress) {
  const task = progressWriteQueue.then(
    () => writeLocalProgress(progress),
    () => writeLocalProgress(progress),
  );
  progressWriteQueue = task.catch(() => undefined);
  return task;
}

async function compactLocalProgress() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const current = stored[STORAGE_KEY] || {};
  const compacted = progressCollection(Object.values(current));
  if (
    Object.keys(current).length !== Object.keys(compacted).length ||
    Object.keys(compacted).some((key) => !Object.hasOwn(current, key))
  ) {
    await chrome.storage.local.set({ [STORAGE_KEY]: compacted });
  }
  return compacted;
}

async function syncWithApi(progress) {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = stored[SETTINGS_KEY] || {};
  const { accessToken, syncEnabled } = settings;
  if (!syncEnabled || !accessToken) return;

  const response = await fetch(`${resolveApiBaseUrl(settings)}/watch-progress`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify(progress)
  });

  if (!response.ok) throw new Error(`CineSorte API respondeu ${response.status}`);
  return response.json();
}

async function extensionApiRequest(path, { method = "GET", body } = {}) {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = stored[SETTINGS_KEY] || {};
  if (!settings.accessToken) throw new Error("Conecte a extensão ao CineSorte.");
  const response = await fetch(`${resolveApiBaseUrl(settings)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${settings.accessToken}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if ([401, 403].includes(response.status)) {
    await chrome.storage.local.remove(SETTINGS_KEY);
    throw new Error("A conexão com o CineSorte expirou.");
  }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.message || `CineSorte API respondeu ${response.status}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

const getExtensionLists = () =>
  extensionApiRequest("/watch-progress/token/lists");

const addExtensionListItem = (listId, progress) =>
  extensionApiRequest("/watch-progress/token/lists/add", {
    method: "POST",
    body: {
      listId,
      mediaItem: {
        id: progress.tmdbId,
        title:
          progress.mediaTitle || progress.seriesTitle || progress.title || "Título",
        name:
          progress.mediaTitle || progress.seriesTitle || progress.title || "Título",
        poster_path: progress.posterPath || null,
        backdrop_path: progress.backdropPath || null,
        media_type: progress.mediaType === "tv" ? "tv" : "movie",
        release_date:
          progress.mediaType === "movie" ? progress.releaseDate || null : null,
        first_air_date:
          progress.mediaType === "tv" ? progress.releaseDate || null : null,
      },
    },
  });

const submitExtensionRating = (payload) =>
  extensionApiRequest("/watch-progress/token/reviews", {
    method: "POST",
    body: {
      mediaId: payload.mediaId,
      mediaType: ["movie", "tv", "episode"].includes(payload.mediaType)
        ? payload.mediaType
        : "movie",
      rating: Number(payload.rating),
      text: "",
      mediaTitle: payload.mediaTitle,
      posterPath: payload.posterPath || null,
      backdropPath: payload.backdropPath || null,
    },
  });

async function deleteRemoteProgress(settings, progress) {
  if (!settings.accessToken || !progress?.provider) return false;
  const response = await fetch(`${resolveApiBaseUrl(settings)}/watch-progress`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.accessToken}`,
    },
    body: JSON.stringify({
      id: progress.id,
      provider: progress.provider,
      providerContentId: progress.providerContentId,
      title: progress.title,
      seasonNumber: progress.seasonNumber,
      episodeNumber: progress.episodeNumber,
    }),
  });
  return response.ok;
}

async function reconcileProgressFromApi() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = stored[SETTINGS_KEY] || {};
  const { accessToken } = settings;
  if (!accessToken) return { ok: false, reason: "disconnected" };
  const response = await fetch(`${resolveApiBaseUrl(settings)}/watch-progress/token/progress`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error(`CineSorte API respondeu ${response.status}`);
  const serverItems = await response.json();
  const serverRecords = Array.isArray(serverItems) ? serverItems : [];
  const serverDeduplication = dedupeProgressRecords(serverRecords);
  if (serverDeduplication.duplicates.length) {
    await Promise.allSettled(
      serverDeduplication.duplicates.map((item) =>
        deleteRemoteProgress(settings, item),
      ),
    );
  }
  const local = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] || {};
  const items = progressCollection([
    ...serverDeduplication.items,
    ...Object.values(local),
  ]);
  await chrome.storage.local.set({ [STORAGE_KEY]: items, [SYNC_STATE_KEY]: { status: "synced", at: new Date().toISOString() } });
  return {
    ok: true,
    count: Object.keys(items).length,
    duplicatesRemoved: serverDeduplication.duplicates.length,
  };
}

function correctionKeys(progress) {
  const provider = String(progress?.provider || "").trim().toLowerCase();
  if (!provider) return [];
  const season = Number(progress?.seasonNumber) || null;
  const episode = Number(progress?.episodeNumber) || null;
  const episodeSuffix = season && episode ? `:s${season}:e${episode}` : "";
  const keys = [];
  if (progress?.providerContentId)
    keys.push(`${provider}:content:${String(progress.providerContentId).toLowerCase()}${episodeSuffix}`);
  if (progress?.url) {
    try {
      const url = new URL(progress.url);
      keys.push(`${provider}:url:${url.origin}${url.pathname}`);
    } catch {}
  }
  return [...new Set(keys)];
}

function sanitizeCorrection(value = {}) {
  const text = (field, max = 240) =>
    String(value[field] || "").replace(/\s+/g, " ").trim().slice(0, max) || null;
  const positive = (field, max) => {
    const number = Number(value[field]);
    return Number.isInteger(number) && number > 0 && number <= max ? number : null;
  };
  return {
    title: text("title"),
    mediaTitle: text("mediaTitle"),
    seriesTitle: text("seriesTitle"),
    episodeTitle: text("episodeTitle"),
    seasonNumber: positive("seasonNumber", 99),
    episodeNumber: positive("episodeNumber", 999),
    correctedAt: new Date().toISOString(),
  };
}

async function manualCorrectionFor(progress) {
  const stored = await chrome.storage.local.get(CORRECTIONS_KEY);
  const corrections = stored[CORRECTIONS_KEY] || {};
  for (const key of correctionKeys(progress))
    if (corrections[key]) return corrections[key];
  return null;
}

async function saveManualCorrection(target, rawCorrection) {
  const correction = sanitizeCorrection(rawCorrection);
  if (!target?.provider || !correction.title)
    throw new Error("Informe ao menos o título correto.");
  const keys = correctionKeys(target);
  if (!keys.length) throw new Error("Não foi possível identificar este conteúdo.");
  const stored = await chrome.storage.local.get([CORRECTIONS_KEY, STORAGE_KEY]);
  const corrections = stored[CORRECTIONS_KEY] || {};
  for (const key of keys) corrections[key] = correction;
  const records = Object.values(stored[STORAGE_KEY] || {}).map((item) =>
    sameProgressIdentity(item, target)
      ? { ...item, ...correction, manualCorrection: true }
      : item,
  );
  const items = progressCollection(records);
  await chrome.storage.local.set({
    [CORRECTIONS_KEY]: corrections,
    [STORAGE_KEY]: items,
  });
  const corrected = Object.values(items).find((item) =>
    sameProgressIdentity(item, { ...target, ...correction }),
  );
  if (corrected) {
    const result = await syncWithApi(corrected).catch(() => null);
    if (result?.item) await saveLocally({ ...corrected, ...result.item });
  }
  return { ok: true, item: corrected || { ...target, ...correction } };
}

async function handleCapturedProgress(payload, sender) {
  const metadataHint = sender.tab?.id ? metadataByTab.get(sender.tab.id) : null;
  const enriched = mergeProgressWithMetadata(payload, metadataHint);
  const correction = await manualCorrectionFor(enriched);
  const progress = normalizeProgress(
    correction ? { ...enriched, ...correction, manualCorrection: true } : enriched,
    sender.tab?.url,
  );
  if (!progress) return;
  const key = progressKey(progress);
  const stored = await chrome.storage.local.get([DISMISSED_KEY, PREFERENCES_KEY]);
  const preferences = stored[PREFERENCES_KEY] || {};
  if (!(await ensureProviderConsent(progress.provider))) return;
  const dismissed = stored[DISMISSED_KEY] || {};
  const dismissedAt = dismissed[key];
  if (dismissedAt) {
    const intentionalRestart =
      progress.captureReason === "start" && Date.now() - dismissedAt > 5000;
    if (!intentionalRestart) return;
    delete dismissed[key];
    await chrome.storage.local.set({ [DISMISSED_KEY]: dismissed });
  }
  const consolidatedProgress = await saveLocally(progress);
  if (preferences.notifications !== false) {
    const tabId = sender.tab?.id;
    const reason = consolidatedProgress.captureReason;
    if (["hidden", "exit"].includes(reason)) {
      if (tabId)
        pendingSavedToastByTab.set(tabId, {
          title: "Progresso anterior salvo",
          message: `${consolidatedProgress.title} foi salvo antes de sair.`,
          tone: "success",
        });
    } else if (["start", "pause", "ended"].includes(reason)) {
      const titles = {
        start: "Captura iniciada",
        pause: "Progresso salvo",
        ended: "Episódio concluído",
      };
      const isEpisode = Boolean(
        consolidatedProgress.seriesTitle || consolidatedProgress.episodeNumber,
      );
      const message =
        reason === "ended"
          ? isEpisode
            ? "Progresso salvo. O próximo episódio pode ser iniciado pelo CineSorte."
            : `${consolidatedProgress.title} foi concluído. Que tal avaliar no CineSorte?`
          : `${consolidatedProgress.title} foi registrado pela extensão.`;
      const ratingPayload =
        reason === "ended" ? quickRatingPayload(consolidatedProgress) : null;
      showTabToast(tabId, {
        title: titles[reason] || "Progresso registrado",
        message,
        tone: "success",
        force: reason === "pause" || reason === "ended",
        actionType:
          reason === "ended" && isEpisode ? "CINESORTE_PLAY_NEXT" : null,
        quickRating:
          reason === "ended" && !isEpisode ? ratingPayload : null,
        actionLabel:
          reason === "ended"
            ? isEpisode
              ? "Próximo episódio"
              : ratingPayload
                ? "Avaliar"
                : null
            : null,
        secondaryActionLabel:
          reason === "ended" && isEpisode && ratingPayload ? "Avaliar" : null,
        secondaryQuickRating:
          reason === "ended" && isEpisode ? ratingPayload : null,
      });
    }
  }
  await chrome.storage.local.set({
    [SYNC_STATE_KEY]: {
      status: "syncing",
      at: new Date().toISOString(),
      provider: consolidatedProgress.provider,
    },
  });
  const result = await syncWithApi(consolidatedProgress);
  if (result?.item) await saveLocally({ ...consolidatedProgress, ...result.item });
  await chrome.storage.local.set({
    [SYNC_STATE_KEY]: {
      status: "synced",
      at: new Date().toISOString(),
      provider: consolidatedProgress.provider,
    },
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "CINESORTE_VALIDATE_SESSION") {
    validateSession().then(sendResponse);
    return true;
  }
  if (message?.type === "CINESORTE_SYNC_PROGRESS") {
    reconcileProgressFromApi().then(sendResponse).catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.type === "CINESORTE_SAVE_CORRECTION" && message.payload) {
    saveManualCorrection(message.payload.target, message.payload.correction)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.type === "CINESORTE_GET_LISTS") {
    getExtensionLists()
      .then((lists) => sendResponse({ ok: true, lists: Array.isArray(lists) ? lists : [] }))
      .catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.type === "CINESORTE_ADD_TO_LIST" && message.payload) {
    const { listId, progress } = message.payload;
    if (!listId || !progress?.tmdbId) {
      sendResponse({ ok: false, message: "Conteúdo ainda não identificado no CineSorte." });
      return;
    }
    addExtensionListItem(listId, progress)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.type === "CINESORTE_SUBMIT_RATING" && message.payload) {
    const rating = Number(message.payload.rating);
    if (!message.payload.mediaId || !Number.isInteger(rating) || rating < 1 || rating > 5) {
      sendResponse({ ok: false, message: "Escolha uma nota de 1 a 5 estrelas." });
      return;
    }
    submitExtensionRating({ ...message.payload, rating })
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.type === "CINESORTE_METADATA" && message.payload?.title && sender.tab?.id) {
    const current = metadataByTab.get(sender.tab.id);
    const fromTopFrame = sender.frameId === 0;
    if (fromTopFrame || !current || Date.now() - current.receivedAt > 120000) {
      metadataByTab.set(sender.tab.id, { ...message.payload, receivedAt: Date.now() });
    }
    return;
  }
  if (message?.type === "CINESORTE_REFRESH_DETECTION") {
    chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      const provider = providerFromUrl(tab?.url);
      if (tab?.id && provider) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["src/content/toast.js"], world: "ISOLATED" });
        const isPrime = provider === "prime-video";
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: [isPrime ? "src/content/prime-video.js" : "src/content/universal-bridge.js"], world: "ISOLATED" });
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: [isPrime ? "src/content/prime-video-main.js" : "src/content/universal-main.js"], world: "MAIN" });
        await updateActiveTabStatus(tab.id);
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "CINESORTE_STATUS" && message.payload) {
    chrome.storage.local.get(SETTINGS_KEY).then((stored) => {
      if (stored[SETTINGS_KEY]?.accessToken) ensureProviderConsent(message.payload.provider);
    });
    chrome.storage.local.get(STATUS_KEY).then((stored) => {
      const current = stored[STATUS_KEY];
      const next = message.payload;
      const ranks = { "page-detected": 0, "player-not-found": 1, "main-collector-ready": 2, "waiting-metadata": 3, "player-found": 4, capturing: 5 };
      const sameProvider = current?.provider === next.provider;
      const currentIsRecent = Date.now() - new Date(current?.capturedAt || 0).getTime() < 120000;
      const weakerUpdate = sameProvider && currentIsRecent && (ranks[next.status] ?? 0) < (ranks[current?.status] ?? 0);
      if (!weakerUpdate) chrome.storage.local.set({ [STATUS_KEY]: next });
    });
    return;
  }
  if (message?.type === "CINESORTE_REMOVE_PROGRESS" && message.payload) {
    const progress = message.payload;
    const key = progressKey(progress);
    Promise.all([
      chrome.storage.local.get([STORAGE_KEY, DISMISSED_KEY]).then((stored) => {
        const items = stored[STORAGE_KEY] || {};
        const dismissed = stored[DISMISSED_KEY] || {};
        for (const [storedKey, item] of Object.entries(items))
          if (
            storedKey === key ||
            sameProgressIdentity(item, progress)
          )
            delete items[storedKey];
        dismissed[key] = Date.now();
        return chrome.storage.local.set({ [STORAGE_KEY]: items, [DISMISSED_KEY]: dismissed });
      }),
      chrome.storage.local.get(SETTINGS_KEY).then(async (stored) => {
        const settings = stored[SETTINGS_KEY] || {};
        const { accessToken } = settings;
        if (!accessToken) return;
        await fetch(`${resolveApiBaseUrl(settings)}/watch-progress`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ id: progress.id, provider: progress.provider, providerContentId: progress.providerContentId, title: progress.title, seasonNumber: progress.seasonNumber, episodeNumber: progress.episodeNumber })
        });
      })
    ]).catch((error) => console.error("[CineSorte Sync]", error));
    return;
  }
  if (message?.type === "CINESORTE_DISCONNECT") {
    chrome.storage.local.get(SETTINGS_KEY).then(async (stored) => {
      const settings = stored[SETTINGS_KEY] || {};
      const { accessToken } = settings;
      if (!accessToken) return { ok: true };
      const response = await fetch(`${resolveApiBaseUrl(settings)}/watch-progress/token/current`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok && ![401, 403].includes(response.status))
        throw new Error(`CineSorte API respondeu ${response.status}`);
      await chrome.storage.local.remove(SETTINGS_KEY);
      return { ok: true };
    }).then(sendResponse).catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (message?.type !== "CINESORTE_PROGRESS" || !message.payload) return;
  handleCapturedProgress(message.payload, sender).catch(async (error) => {
    await chrome.storage.local.set({ [SYNC_STATE_KEY]: { status: "error", at: new Date().toISOString(), message: error.message } });
    chrome.storage.local.get(PREFERENCES_KEY).then((stored) => {
      if (stored[PREFERENCES_KEY]?.notifications !== false) showTabToast(sender.tab?.id, { title: "Falha ao sincronizar", message: "O progresso ficou salvo localmente e será enviado numa próxima ação.", tone: "error" });
    });
    console.error("[CineSorte Sync]", error);
  });
});

chrome.runtime.onInstalled.addListener(async () => {
  await compactLocalProgress();
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: "cinesorte-open", title: "Abrir no CineSorte", contexts: ["page"] });
  chrome.contextMenus.create({ id: "cinesorte-ignore", title: "Não sincronizar este título", contexts: ["page"] });
  chrome.contextMenus.create({ id: "cinesorte-complete", title: "Marcar como concluído", contexts: ["page"] });
  chrome.storage.local.get(PREFERENCES_KEY).then((stored) => {
    const preferences = stored[PREFERENCES_KEY] || {};
    chrome.storage.local.set({ [PREFERENCES_KEY]: { ...preferences, notifications: preferences.notifications !== false } });
  });
  chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab?.id && updateActiveTabStatus(tab.id));
});
chrome.runtime.onStartup.addListener(() => {
  compactLocalProgress();
  validateSession();
});

function providerFromUrl(url = "") {
  try {
    const host = new URL(url).hostname;
    if (host.includes("netflix.com")) return "netflix";
    if (host.includes("primevideo.com") || host.includes("amazon.com")) return "prime-video";
    if (host.includes("disneyplus.com")) return "disney-plus";
    if (host === "play.max.com") return "max";
    if (host.includes("globoplay.globo.com")) return "globoplay";
    if (host.includes("paramountplus.com")) return "paramount-plus";
    if (host === "tv.apple.com") return "apple-tv-plus";
    if (host.includes("crunchyroll.com")) return "crunchyroll";
    if (host === "youcineweb.com" || host.endsWith(".youcineweb.com")) return "youcine";
  } catch {}
  return null;
}

function normalizeProgress(payload, tabUrl) {
  if (!payload || typeof payload !== "object") return null;
  const tabProvider = providerFromUrl(tabUrl);
  const payloadProvider = String(payload.provider || "");
  const provider = tabProvider || (Object.hasOwn(PROVIDER_LABELS, payloadProvider) ? payloadProvider : null);
  const title = String(payload.title || payload.seriesTitle || "").replace(/\s+/g, " ").trim().slice(0, 240);
  const durationSeconds = Math.floor(Number(payload.durationSeconds));
  const positionSeconds = Math.max(0, Math.floor(Number(payload.positionSeconds) || 0));
  if (!provider || !title || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const seasonNumber = Number(payload.seasonNumber);
  const episodeNumber = Number(payload.episodeNumber);
  return {
    ...payload,
    provider,
    title,
    url: tabProvider && /^https?:/i.test(tabUrl || "") ? tabUrl : payload.url,
    providerContentId: payload.providerContentId ? String(payload.providerContentId).slice(0, 300) : null,
    seasonNumber: Number.isInteger(seasonNumber) && seasonNumber > 0 && seasonNumber < 100 ? seasonNumber : null,
    episodeNumber: Number.isInteger(episodeNumber) && episodeNumber > 0 && episodeNumber < 1000 ? episodeNumber : null,
    positionSeconds: Math.min(positionSeconds, durationSeconds),
    durationSeconds,
    paused: Boolean(payload.paused),
    capturedAt: payload.capturedAt || new Date().toISOString(),
  };
}

function mergeProgressWithMetadata(progress, hint) {
  if (!hint || Date.now() - hint.receivedAt > 300000 || hint.provider !== progress?.provider) return progress;
  const merged = { ...hint, ...progress };
  for (const key of ["title", "seriesTitle", "episodeTitle", "seasonNumber", "episodeNumber", "thumbnailUrl", "providerContentId"]) {
    if (progress?.[key] == null || progress[key] === "") merged[key] = hint[key] ?? progress?.[key];
  }
  return merged;
}

async function maybeShowLibraryReminder(tabId, provider) {
  const stored = await chrome.storage.local.get([
    SETTINGS_KEY,
    PREFERENCES_KEY,
    LIBRARY_REMINDER_KEY,
  ]);
  const settings = stored[SETTINGS_KEY] || {};
  const preferences = stored[PREFERENCES_KEY] || {};
  if (
    !settings.accessToken ||
    preferences.notifications === false ||
    preferences.libraryReminders === false ||
    preferences.providers?.[provider] === false
  )
    return false;
  const state = stored[LIBRARY_REMINDER_KEY] || {};
  const providerState = state[provider] || {};
  if (Date.now() - Number(providerState.checkedAt || 0) < 12 * 60 * 60 * 1000)
    return false;
  const result = await extensionApiRequest(
    `/watch-progress/token/library-reminders?provider=${encodeURIComponent(provider)}&limit=5`,
  );
  const items = Array.isArray(result?.items) ? result.items : [];
  const recentlyShown = providerState.shown || {};
  const item =
    items.find(
      (candidate) =>
        Date.now() - Number(recentlyShown[`${candidate.mediaType}:${candidate.id}`] || 0) >
        30 * 24 * 60 * 60 * 1000,
    ) || items[0];
  const nextState = {
    ...state,
    [provider]: {
      ...providerState,
      checkedAt: Date.now(),
      shown: item
        ? {
            ...recentlyShown,
            [`${item.mediaType}:${item.id}`]: Date.now(),
          }
        : recentlyShown,
    },
  };
  await chrome.storage.local.set({ [LIBRARY_REMINDER_KEY]: nextState });
  if (!item) return false;
  return showTabToast(tabId, {
    title: `Da sua lista na ${PROVIDER_LABELS[provider] || provider}`,
    message: `${item.title} está disponível aqui. Que tal assistir agora?`,
    tone: "violet",
    force: true,
    actionLabel: "Ver Minha Lista",
    actionUrl: `${FRONTEND_URL}/app/lists`,
    actionMode: "tab",
  });
}

async function updateActiveTabStatus(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const provider = providerFromUrl(tab.url);
    await chrome.storage.local.set({ [STATUS_KEY]: provider ? { provider, status: "page-detected", url: tab.url, isTopFrame: true, capturedAt: new Date().toISOString() } : null });
    await chrome.action.setBadgeText({ tabId, text: provider ? "ON" : "" });
    if (provider) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#7c3aed" });
      const previousProvider = detectedProviderByTab.get(tabId);
      detectedProviderByTab.set(tabId, provider);
      const pendingSavedToast = pendingSavedToastByTab.get(tabId);
      if (pendingSavedToast) {
        pendingSavedToastByTab.delete(tabId);
        await showTabToast(tabId, pendingSavedToast);
      } else if (previousProvider !== provider) {
        const stored = await chrome.storage.local.get([SETTINGS_KEY, PREFERENCES_KEY]);
        const connected = Boolean(stored[SETTINGS_KEY]?.accessToken);
        const preferences = stored[PREFERENCES_KEY] || {};
        if (connected && preferences.notifications !== false && preferences.providers?.[provider] !== false) {
          const consent = preferences.consents?.[provider];
          if (consent !== false) {
            await ensureProviderConsent(provider);
            await showTabToast(tabId, { title: `${PROVIDER_LABELS[provider] || provider} detectado`, message: "A captura de progresso está ativa nesta aba.", tone: "violet" });
            setTimeout(
              () => maybeShowLibraryReminder(tabId, provider).catch(() => false),
              1600,
            );
          }
        }
      }
    } else {
      detectedProviderByTab.delete(tabId);
    }
  } catch {}
}
chrome.tabs.onActivated.addListener(({ tabId }) => updateActiveTabStatus(tabId));
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => { if (changeInfo.url && tab.active) updateActiveTabStatus(tabId); });
chrome.tabs.onRemoved.addListener((tabId) => { detectedProviderByTab.delete(tabId); lastToastByTab.delete(tabId); pendingSavedToastByTab.delete(tabId); metadataByTab.delete(tabId); });
chrome.runtime.onStartup.addListener(() => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab?.id && updateActiveTabStatus(tab.id)));

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId === "cinesorte-open") chrome.tabs.create({ url: `${FRONTEND_URL}/app` });
  if (["cinesorte-ignore", "cinesorte-complete"].includes(info.menuItemId)) {
    const stored = await chrome.storage.local.get([STORAGE_KEY, DISMISSED_KEY]);
    const entry = Object.entries(stored[STORAGE_KEY] || {}).find(
      ([, item]) =>
        item.url === info.pageUrl ||
        (item.providerContentId && info.pageUrl?.includes(item.providerContentId)),
    );
    if (!entry) return;
    const [key, item] = entry;
    if (info.menuItemId === "cinesorte-ignore") {
      const dismissed = stored[DISMISSED_KEY] || {}; dismissed[key] = Date.now();
      const items = stored[STORAGE_KEY] || {}; delete items[key];
      await chrome.storage.local.set({ [DISMISSED_KEY]: dismissed, [STORAGE_KEY]: items });
    } else {
      const completed = { ...item, positionSeconds: item.durationSeconds, progressPercent: 100, completed: true, captureReason: "manual-complete" };
      await saveLocally(completed); await syncWithApi(completed);
    }
  }
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (message?.type === "CINESORTE_PING") {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }
  if (message?.type === "CINESORTE_PROGRESS_DELETED" && message.id) {
    chrome.storage.local.get(STORAGE_KEY).then(async (stored) => {
      const items = stored[STORAGE_KEY] || {};
      for (const [key, item] of Object.entries(items)) if (item.id === message.id) delete items[key];
      await chrome.storage.local.set({ [STORAGE_KEY]: items });
      sendResponse({ ok: true });
    }).catch((error) => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  let senderUrl;
  try { senderUrl = new URL(sender.url || ""); } catch { return false; }
  if (senderUrl.origin !== FRONTEND_URL || senderUrl.pathname !== "/extension/connect") return false;
  if (message?.type !== "CINESORTE_AUTHORIZE" || !message.code) return false;
  const apiBaseUrl = API_BASE_URL;
  fetch(`${apiBaseUrl}/watch-progress/pairing/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: message.code, deviceName: navigator.userAgent })
  }).then(async (response) => {
    const data = await response.json();
    if (!response.ok || !data.token) throw new Error(data.message || "Autorização recusada.");
    await chrome.storage.local.set({ cinesorteSettings: { apiBaseUrl, accessToken: data.token, syncEnabled: true, account: data.account || null } });
    sendResponse({ ok: true, account: data.account || null });
  }).catch((error) => sendResponse({ ok: false, message: error.message }));
  return true;
});
