const STORAGE_KEY = "cinesorteProgress";
const SETTINGS_KEY = "cinesorteSettings";
const STATUS_KEY = "cinesorteCaptureStatus";
const DISMISSED_KEY = "cinesorteDismissedProgress";
const PREFERENCES_KEY = "cinesortePreferences";
const SYNC_STATE_KEY = "cinesorteSyncState";
const FRONTEND_URL = "https://cinesorte.vercel.app";
const API_BASE_URL = "https://cinesorte-backend.onrender.com/api";
const resolveApiBaseUrl = () => API_BASE_URL;

const progressKey = (progress) => {
  const base = progress.providerContentId || progress.seriesTitle || progress.title;
  const episode = progress.seasonNumber && progress.episodeNumber
    ? `:s${progress.seasonNumber}:e${progress.episodeNumber}`
    : "";
  return `${progress.provider}:${base}${episode}`;
};
const detectedProviderByTab = new Map();
const lastToastByTab = new Map();
const pendingSavedToastByTab = new Map();
const PROVIDER_LABELS = { netflix: "Netflix", "prime-video": "Prime Video", "disney-plus": "Disney+", max: "Max", globoplay: "Globoplay", "paramount-plus": "Paramount+", "apple-tv-plus": "Apple TV+", crunchyroll: "Crunchyroll", youcine: "YouCine" };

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

async function saveLocally(progress) {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const items = stored[STORAGE_KEY] || {};
  const key = progressKey(progress);
  items[key] = progress;
  await chrome.storage.local.set({ [STORAGE_KEY]: items });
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

async function reconcileProgressFromApi() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const settings = stored[SETTINGS_KEY] || {};
  const { accessToken } = settings;
  if (!accessToken) return { ok: false, reason: "disconnected" };
  const response = await fetch(`${resolveApiBaseUrl(settings)}/watch-progress/token/progress`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error(`CineSorte API respondeu ${response.status}`);
  const serverItems = await response.json();
  const local = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] || {};
  const items = { ...local };
  for (const item of Array.isArray(serverItems) ? serverItems : []) {
    const key = progressKey(item);
    const localDate = new Date(items[key]?.updatedAt || items[key]?.capturedAt || 0).getTime();
    const serverDate = new Date(item.updatedAt || item.capturedAt || 0).getTime();
    if (!items[key] || serverDate >= localDate) items[key] = item;
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: items, [SYNC_STATE_KEY]: { status: "synced", at: new Date().toISOString() } });
  return { ok: true, count: Object.keys(items).length };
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
  if (message?.type === "CINESORTE_REFRESH_DETECTION") {
    chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      const provider = providerFromUrl(tab?.url);
      if (tab?.id && provider) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["src/content/toast.js"], world: "ISOLATED" });
        if (provider === "netflix") {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["src/content/netflix.js"] });
        } else {
          const isPrime = provider === "prime-video";
          await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: [isPrime ? "src/content/prime-video.js" : "src/content/universal-bridge.js"], world: "ISOLATED" });
          await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: [isPrime ? "src/content/prime-video-main.js" : "src/content/universal-main.js"], world: "MAIN" });
        }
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
      const currentCaptures = current?.status === "capturing";
      const weakerFrameUpdate = currentCaptures && !next.isTopFrame && next.status !== "capturing";
      if (!weakerFrameUpdate) chrome.storage.local.set({ [STATUS_KEY]: next });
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
        delete items[key];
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
          body: JSON.stringify({ provider: progress.provider, providerContentId: progress.providerContentId, title: progress.title })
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
  const progress = message.payload;
  const key = progressKey(progress);
  chrome.storage.local.get([DISMISSED_KEY, PREFERENCES_KEY]).then(async (stored) => {
    const preferences = stored[PREFERENCES_KEY] || {};
    if (!(await ensureProviderConsent(progress.provider))) return;
    const dismissed = stored[DISMISSED_KEY] || {};
    const dismissedAt = dismissed[key];
    if (dismissedAt) {
      const intentionalRestart = progress.captureReason === "start" && Date.now() - dismissedAt > 5000;
      if (!intentionalRestart) return;
      delete dismissed[key];
      await chrome.storage.local.set({ [DISMISSED_KEY]: dismissed });
    }
    await saveLocally(progress);
    if (preferences.notifications !== false) {
      const tabId = sender.tab?.id;
      const reason = progress.captureReason;
      if (["hidden", "exit"].includes(reason)) {
        if (tabId) pendingSavedToastByTab.set(tabId, { title: "Progresso anterior salvo", message: `${progress.title} foi salvo antes de sair.`, tone: "success" });
      } else {
        const titles = { start: "Captura iniciada", pause: "Progresso salvo", ended: "Conteúdo concluído" };
        const message = reason === "ended" ? `${progress.title} foi concluído. Que tal avaliar no CineSorte?` : `${progress.title} foi registrado pela extensão.`;
        showTabToast(tabId, { title: titles[reason] || "Progresso registrado", message, tone: "success", force: reason === "pause" || reason === "ended" });
      }
    }
    await chrome.storage.local.set({ [SYNC_STATE_KEY]: { status: "syncing", at: new Date().toISOString(), provider: progress.provider } });
    const result = await syncWithApi(progress);
    if (result?.item) await saveLocally({ ...progress, ...result.item });
    await chrome.storage.local.set({ [SYNC_STATE_KEY]: { status: "synced", at: new Date().toISOString(), provider: progress.provider } });
  }).catch(async (error) => {
    await chrome.storage.local.set({ [SYNC_STATE_KEY]: { status: "error", at: new Date().toISOString(), message: error.message } });
    chrome.storage.local.get(PREFERENCES_KEY).then((stored) => {
      if (stored[PREFERENCES_KEY]?.notifications !== false) showTabToast(sender.tab?.id, { title: "Falha ao sincronizar", message: "O progresso ficou salvo localmente e será enviado numa próxima ação.", tone: "error" });
    });
    console.error("[CineSorte Sync]", error);
  });
});

chrome.runtime.onInstalled.addListener(async () => {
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
chrome.runtime.onStartup.addListener(validateSession);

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
chrome.tabs.onRemoved.addListener((tabId) => { detectedProviderByTab.delete(tabId); lastToastByTab.delete(tabId); pendingSavedToastByTab.delete(tabId); });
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
