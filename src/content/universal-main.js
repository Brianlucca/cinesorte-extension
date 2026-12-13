(() => {
  if (window.__cinesorteUniversalCollector) {
    window.dispatchEvent(new CustomEvent("cinesorte:refresh-player"));
    return;
  }
  window.__cinesorteUniversalCollector = true;

  const PROVIDERS = [
    [/netflix\.com$/, "netflix"],
    [/disneyplus\.com$/, "disney-plus"],
    [/(^|\.)max\.com$/, "max"],
    [/globoplay\.globo\.com$/, "globoplay"],
    [/paramountplus\.com$/, "paramount-plus"],
    [/tv\.apple\.com$/, "apple-tv-plus"],
    [/crunchyroll\.com$/, "crunchyroll"],
    [/youcineweb\.com$/, "youcine"],
  ];
  const PROVIDER_NAMES = {
    netflix: "Netflix", "disney-plus": "Disney+", max: "Max",
    globoplay: "Globoplay", "paramount-plus": "Paramount+",
    "apple-tv-plus": "Apple TV+", crunchyroll: "Crunchyroll", youcine: "YouCine",
  };
  const PLAYER_SELECTORS = {
    netflix: ["[data-uia='video-title'] h4", "[data-uia='video-title']", ".video-title h4", ".video-title"],
    "disney-plus": ["[data-testid='player-title']", "[data-testid*='player'] [data-testid*='title']", "[class*='player'] h1", "[class*='titleContainer'] h1"],
    max: ["[data-testid*='player'] [data-testid*='title']", "[data-testid='player-title']", "[class*='player'] h1"],
    globoplay: ["[data-testid*='player'] [data-testid*='title']", "[class*='player'] [class*='title']"],
    "paramount-plus": ["[data-testid*='player'] [data-testid*='title']", "[class*='player'] [class*='title']"],
    "apple-tv-plus": ["[data-testid*='player'] [data-testid*='title']", "[class*='video-player'] [class*='title']"],
    crunchyroll: ["[data-testid*='player'] [data-testid*='title']", "[class*='video-player'] [class*='title']"],
    youcine: ["[class*='player'] [class*='title']", "[data-testid*='player'] [data-testid*='title']"],
  };
  const GENERIC_PLAYER_SELECTORS = [
    "[data-testid='player-title']", "[data-testid='video-title']",
    "[data-automation-id='player-title']", "[aria-live='polite'] h1", "video[aria-label]",
  ];
  const roots = new Set([document]);
  const boundVideos = new WeakSet();
  const lastObservedPositions = new WeakMap();
  let activeVideo = null;
  let lastEmitAt = 0;
  let lastPosition = -1;
  let lastPaused = null;
  let lastMetadataSignature = "";
  let lastPublishedMetadataSignature = "";
  let lastGoodMetadata = null;
  let structuredCache = { url: "", at: 0, value: {} };

  function cleanText(value) {
    return String(value || "").replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
  }

  function contextUrls() {
    const urls = [location.href, document.referrer];
    try { urls.push(...Array.from(location.ancestorOrigins || [])); } catch { /* origem protegida */ }
    return urls.filter(Boolean);
  }

  function providerFromContext() {
    for (const rawUrl of contextUrls()) {
      try {
        const hostname = new URL(rawUrl).hostname;
        const match = PROVIDERS.find(([pattern]) => pattern.test(hostname));
        if (match) return match[1];
      } catch { /* about:blank */ }
    }
    return null;
  }

  function canonicalUrl() {
    const urls = contextUrls();
    const providerUrl = urls.find((url) => {
      try {
        const hostname = new URL(url).hostname;
        return PROVIDERS.some(([pattern]) => pattern.test(hostname));
      } catch { return false; }
    });
    return providerUrl || urls.find((url) => /^https?:/i.test(url)) || location.href;
  }

  function providerContentId(provider, url) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    const patterns = {
      netflix: [/\/watch\/(\d+)/i],
      "disney-plus": [/\/(?:video|play)\/([a-z0-9-]{6,})/i, /\/browse\/entity-([a-z0-9-]{6,})/i],
      max: [/\/(?:video|watch)\/([a-z0-9:_-]{6,})/i],
      globoplay: [/\/v\/(\d+)/i, /\/videos\/(\d+)/i],
      "paramount-plus": [/\/(?:shows|movies|video)\/[^/]+\/([a-z0-9_-]{6,})/i],
      "apple-tv-plus": [/\/(?:episode|movie|show)\/[^/]+\/(umc\.[a-z0-9.]+)/i],
      crunchyroll: [/\/watch\/([A-Z0-9]+)/i],
      youcine: [/\/(?:watch|play|video)\/([a-z0-9_-]{6,})/i],
    };
    for (const pattern of patterns[provider] || []) {
      const match = parsed.pathname.match(pattern);
      if (match) return match[1];
    }
    const queryId = parsed.searchParams.get("id") || parsed.searchParams.get("contentId");
    if (queryId) return queryId;
    const segments = parsed.pathname.split("/").filter(Boolean);
    return [...segments].reverse().find((part) => /^[a-z0-9][a-z0-9._:-]{5,}$/i.test(part)) || parsed.pathname || null;
  }

  function isVisible(node) {
    if (!(node instanceof Element)) return false;
    const style = getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden" && node.getClientRects().length > 0;
  }

  function titleWithoutProvider(value, provider) {
    const providerName = PROVIDER_NAMES[provider] || "";
    let title = cleanText(value);
    if (providerName) {
      const escaped = providerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      title = title.replace(new RegExp(`\\s*[-|–—:]\\s*${escaped}\\s*$`, "i"), "").trim();
    }
    return title;
  }

  function plausibleTitle(value, provider) {
    const title = titleWithoutProvider(value, provider);
    if (!title || title.length < 2 || title.length > 240) return null;
    const normalized = title.toLocaleLowerCase();
    const rejected = [
      PROVIDER_NAMES[provider]?.toLocaleLowerCase(), "início", "inicio", "home", "browse",
      "quem está assistindo?", "who's watching?", "reproduzir", "play", "pause",
    ].filter(Boolean);
    if (rejected.includes(normalized)) return null;
    if (/^(?:temporada|season|epis[oó]dio|episode)\s*\d+$/i.test(title)) return null;
    return title;
  }

  function readMediaSession(provider) {
    const metadata = navigator.mediaSession?.metadata;
    if (!metadata) return {};
    const mediaTitle = plausibleTitle(metadata.title, provider);
    const artist = plausibleTitle(metadata.artist, provider);
    const album = plausibleTitle(metadata.album, provider);
    const seriesTitle = artist && artist !== mediaTitle ? artist : album && album !== mediaTitle ? album : null;
    const artwork = Array.from(metadata.artwork || []).filter((item) => item?.src).at(-1)?.src || null;
    return {
      title: seriesTitle || mediaTitle, seriesTitle, episodeTitle: seriesTitle ? mediaTitle : null,
      thumbnailUrl: artwork, score: seriesTitle ? 125 : mediaTitle ? 115 : 0,
      searchText: [metadata.title, metadata.artist, metadata.album].filter(Boolean).join(" "),
    };
  }

  function readStructuredMetadata(provider, contentId) {
    const url = canonicalUrl();
    if (structuredCache.url === url && Date.now() - structuredCache.at < 10000) return structuredCache.value;
    const candidates = [];
    const seen = new WeakSet();
    const walk = (value, depth = 0) => {
      if (!value || typeof value !== "object" || depth > 9 || seen.has(value)) return;
      seen.add(value);
      const type = cleanText(value["@type"]);
      const name = plausibleTitle(value.name || value.headline, provider);
      const seriesTitle = plausibleTitle(value.partOfSeries?.name || value.partOfSeries || value.series?.name || value.seriesTitle || value.showTitle, provider);
      const seasonNumber = Number(value.partOfSeason?.seasonNumber || value.seasonNumber || value.season_number) || null;
      const episodeNumber = Number(value.episodeNumber || value.episode_number || value.partNumber) || null;
      const serializedId = cleanText(value["@id"] || value.url || value.contentId || value.id);
      let score = /TVEpisode|Movie|VideoObject/i.test(type) ? 90 : 45;
      if (contentId && serializedId.includes(contentId)) score += 50;
      if (name || seriesTitle || (seasonNumber && episodeNumber)) {
        candidates.push({
          title: seriesTitle || name, seriesTitle, episodeTitle: seriesTitle ? name : null,
          seasonNumber, episodeNumber,
          thumbnailUrl: typeof value.thumbnailUrl === "string" ? value.thumbnailUrl : value.image?.url || (typeof value.image === "string" ? value.image : null),
          score, searchText: [name, seriesTitle, seasonNumber && `S${seasonNumber}`, episodeNumber && `E${episodeNumber}`].filter(Boolean).join(" "),
        });
      }
      for (const child of Object.values(value)) if (child && typeof child === "object") walk(child, depth + 1);
    };
    for (const script of document.querySelectorAll("script[type='application/ld+json']")) {
      try { walk(JSON.parse(script.textContent || "null")); } catch { /* metadado parcial */ }
    }
    const value = candidates.sort((a, b) => b.score - a.score)[0] || {};
    structuredCache = { url, at: Date.now(), value };
    return value;
  }

  function readPlayerMetadata(provider) {
    const candidates = [];
    const providerSelectors = PLAYER_SELECTORS[provider] || [];
    const selectors = [...providerSelectors, ...GENERIC_PLAYER_SELECTORS];
    for (const root of roots) {
      for (const [selectorIndex, selector] of selectors.entries()) {
        for (const node of root.querySelectorAll?.(selector) || []) {
          const raw = node instanceof HTMLVideoElement ? node.getAttribute("aria-label") || node.getAttribute("title") : node.textContent || node.getAttribute?.("aria-label");
          const value = plausibleTitle(raw, provider);
          const providerSpecific = selectorIndex < providerSelectors.length;
          if (value) candidates.push({
            value,
            score: (isVisible(node) ? (providerSpecific ? 130 : 105) : (providerSpecific ? 85 : 70)) - Math.min(value.length / 30, 8),
          });
        }
      }
    }
    const best = candidates.sort((a, b) => b.score - a.score)[0];
    return best ? { title: best.value, score: best.score, searchText: candidates.slice(0, 8).map((item) => item.value).join(" ") } : {};
  }

  function readPageMetadata(provider) {
    const candidates = [];
    const add = (value, score) => { const title = plausibleTitle(value, provider); if (title) candidates.push({ title, score }); };
    add(document.querySelector("meta[property='og:title']")?.content, 65);
    add(document.querySelector("meta[name='twitter:title']")?.content, 60);
    add(document.title, 50);
    for (const root of roots)
      for (const node of root.querySelectorAll?.("main h1, [role='main'] h1") || []) if (isVisible(node)) add(node.textContent, 55);
    return candidates.sort((a, b) => b.score - a.score)[0] || {};
  }

  function parseEpisode(text) {
    const source = cleanText(text);
    const patterns = [
      /\bS(?:eason)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*E(?:P(?:ISODE)?)?\s*0?(\d{1,3})\b/i,
      /\bT(?:emporada)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*(?:E|EP|Epis[oó]dio)\s*0?(\d{1,3})\b/i,
      /(?:temporada|season)\s*(\d{1,2})\D{0,30}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
      /\b(\d{1,2})\s*[xX]\s*(\d{1,3})\b/,
    ];
    for (const pattern of patterns) {
      const match = source.match(pattern);
      if (match) return { seasonNumber: Number(match[1]), episodeNumber: Number(match[2]) };
    }
    const episodeOnly = source.match(/(?:epis[oó]dio|episode|ep\.?)\s*0?(\d{1,3})\b/i);
    return episodeOnly ? { seasonNumber: null, episodeNumber: Number(episodeOnly[1]) } : {};
  }

  function readMetadata() {
    const provider = providerFromContext();
    if (!provider) return null;
    const url = canonicalUrl();
    const contentId = providerContentId(provider, url);
    const media = readMediaSession(provider);
    const player = readPlayerMetadata(provider);
    const structured = readStructuredMetadata(provider, contentId);
    const page = readPageMetadata(provider);
    const best = [media, player, structured, page].filter((item) => item.title).sort((a, b) => (b.score || 0) - (a.score || 0))[0];
    const episodeSource = [structured, media, player, page]
      .map((item) => ({ ...item, ...parseEpisode(item.searchText || item.title) }))
      .find((item) => item.seasonNumber || item.episodeNumber) || {};
    const next = best ? {
      provider, providerContentId: contentId, title: best.title,
      seriesTitle: media.seriesTitle || structured.seriesTitle || null,
      episodeTitle: media.episodeTitle || structured.episodeTitle || null,
      seasonNumber: structured.seasonNumber || episodeSource.seasonNumber || null,
      episodeNumber: structured.episodeNumber || episodeSource.episodeNumber || null,
      thumbnailUrl: media.thumbnailUrl || structured.thumbnailUrl || null, url,
    } : null;
    if (next?.title) lastGoodMetadata = next;
    if (!next && lastGoodMetadata?.provider === provider) return { ...lastGoodMetadata, url, providerContentId: contentId || lastGoodMetadata.providerContentId };
    return next || { provider, providerContentId: contentId, title: null, url };
  }

  function postStatus(status, extra = {}) {
    window.postMessage({ source: "cinesorte-universal-main", type: "status", payload: {
      provider: providerFromContext(), status, url: canonicalUrl(), ...extra,
    } }, "*");
  }

  function publishMetadata() {
    const metadata = readMetadata();
    if (!metadata?.title) return metadata;
    const signature = [metadata.provider, metadata.providerContentId, metadata.title, metadata.seasonNumber, metadata.episodeNumber].join(":");
    if (signature !== lastPublishedMetadataSignature) {
      lastPublishedMetadataSignature = signature;
      window.postMessage({ source: "cinesorte-universal-main", type: "metadata", payload: metadata }, "*");
    }
    return metadata;
  }

  function emit(video, force = false, captureReason = "progress") {
    if (!(video instanceof HTMLVideoElement) || (activeVideo && video !== activeVideo)) return;
    const duration = Number(video.duration);
    if (!Number.isFinite(duration) || duration <= 0) { postStatus("waiting-metadata"); return; }
    const metadata = publishMetadata();
    if (!metadata) { postStatus("waiting-metadata", { playerFound: true }); return; }
    if (!metadata.title) postStatus("waiting-metadata", { playerFound: true });
    const rawPosition = Math.floor(Number(video.currentTime) || 0);
    const observedPosition = lastObservedPositions.get(video) || 0;
    const position = rawPosition <= 3 && observedPosition >= 30 ? observedPosition : rawPosition;
    if (captureReason === "ended" && position / duration < 0.85) captureReason = "pause";
    const metadataSignature = [metadata.providerContentId, metadata.title, metadata.seasonNumber, metadata.episodeNumber].join(":");
    const metadataChanged = Boolean(lastMetadataSignature && metadataSignature !== lastMetadataSignature);
    const stateChanged = lastPaused !== null && lastPaused !== video.paused;
    if (!force && !metadataChanged && !stateChanged && Date.now() - lastEmitAt < 30000) return;
    if (force && !metadataChanged && position === lastPosition && video.paused === lastPaused && Date.now() - lastEmitAt < 1800) return;
    lastEmitAt = Date.now(); lastPosition = position; lastPaused = video.paused; lastMetadataSignature = metadataSignature;
    window.postMessage({ source: "cinesorte-universal-main", type: "progress", payload: {
      ...metadata, positionSeconds: position, durationSeconds: Math.floor(duration), paused: video.paused,
      capturedAt: new Date().toISOString(), captureReason: metadataChanged ? "metadata-change" : captureReason,
    } }, "*");
  }

  function videoScore(video) {
    const rect = video.getBoundingClientRect?.() || { width: 0, height: 0 };
    return (video.paused ? 0 : 1000000) + rect.width * rect.height + (Number.isFinite(video.duration) ? video.duration : 0);
  }

  function bindVideo(video) {
    if (!(video instanceof HTMLVideoElement) || boundVideos.has(video)) return;
    boundVideos.add(video);
    postStatus(Number.isFinite(video.duration) && video.duration > 0 ? "player-found" : "waiting-metadata");
    for (const name of ["play", "playing", "pause", "ended", "loadedmetadata", "durationchange", "timeupdate"]) {
      video.addEventListener(name, (event) => {
        const position = Math.floor(Number(video.currentTime) || 0);
        if (position > 3 || (lastObservedPositions.get(video) || 0) < 3) lastObservedPositions.set(video, position);
        if (["play", "playing"].includes(event.type)) { activeVideo = video; emit(video, true, "start"); }
        else if (["pause", "ended"].includes(event.type) && (!activeVideo || activeVideo === video)) { activeVideo = video; emit(video, true, event.type); }
        else if (["loadedmetadata", "durationchange"].includes(event.type) && !video.paused) { activeVideo = video; emit(video, true, "start"); }
      }, { passive: true });
    }
  }

  function discoverVideos(scope = document) {
    const videos = [];
    if (scope instanceof HTMLVideoElement) videos.push(scope);
    for (const video of scope.querySelectorAll?.("video") || []) videos.push(video);
    for (const video of videos) bindVideo(video);
    const playable = videos.filter((video) => !video.paused && Number.isFinite(video.duration) && video.duration > 0).sort((a, b) => videoScore(b) - videoScore(a))[0];
    if (playable && activeVideo !== playable) {
      activeVideo = playable;
      lastObservedPositions.set(playable, Math.floor(playable.currentTime || 0));
      emit(playable, true, "start");
    }
    return videos.length;
  }

  function observe(root) {
    roots.add(root); discoverVideos(root);
    new MutationObserver((mutations) => {
      for (const mutation of mutations)
        for (const node of mutation.addedNodes) if (node instanceof Element) discoverVideos(node);
    }).observe(root, { childList: true, subtree: true });
  }

  const originalAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(init) {
    const root = originalAttachShadow.call(this, init); observe(root); return root;
  };

  function refresh(force = false) {
    let count = 0;
    for (const root of roots) count += discoverVideos(root);
    publishMetadata();
    if (!count) postStatus("player-not-found");
    if (activeVideo && (force || !activeVideo.paused)) emit(activeVideo, force, force ? "refresh" : "checkpoint");
  }

  function playNextEpisode() {
    const selectors = [
      "[data-uia*='next-episode' i]",
      "[data-testid*='next-episode' i]",
      "[data-testid*='up-next' i]",
      "[aria-label*='próximo episódio' i]",
      "[aria-label*='proximo episodio' i]",
      "[aria-label*='next episode' i]",
      "button[class*='next' i]",
    ];
    const candidates = [];
    for (const root of roots)
      candidates.push(...(root.querySelectorAll?.(selectors.join(",")) || []));
    if (!candidates.length) {
      for (const root of roots)
        for (const element of root.querySelectorAll?.("button,[role='button'],a") || []) {
          const label = `${element.textContent || ""} ${element.getAttribute("aria-label") || ""}`
            .replace(/\s+/g, " ")
            .trim();
          if (/pr[oó]ximo epis[oó]dio|next episode|assistir pr[oó]ximo/i.test(label))
            candidates.push(element);
        }
    }
    const control = candidates.find((element) => {
      const rect = element.getBoundingClientRect?.();
      return rect && rect.width > 0 && rect.height > 0 && !element.disabled;
    });
    if (!control) return false;
    control.click();
    return true;
  }

  observe(document);
  window.addEventListener("cinesorte:refresh-player", () => refresh(true));
  window.addEventListener("message", (event) => {
    if (
      event.source === window &&
      event.data?.source === "cinesorte-sync-toast" &&
      event.data?.type === "CINESORTE_PLAY_NEXT"
    )
      playNextEpisode();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && activeVideo) emit(activeVideo, true, "hidden");
  });
  window.addEventListener("pagehide", () => activeVideo && emit(activeVideo, true, "exit"));
  window.addEventListener("beforeunload", () => activeVideo && emit(activeVideo, true, "exit"));
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function patchedHistory(...args) {
      const result = original.apply(this, args); structuredCache.at = 0;
      window.setTimeout(() => refresh(true), 250); return result;
    };
  }
  window.addEventListener("popstate", () => { structuredCache.at = 0; window.setTimeout(() => refresh(true), 250); });
  window.setInterval(() => refresh(false), 2000);
  window.postMessage({ source: "cinesorte-universal-main", type: "ready", payload: {
    provider: providerFromContext(), url: canonicalUrl(),
  } }, "*");
})();
