(() => {
  if (window.__cinesorteUniversalCollector) {
    window.dispatchEvent(new CustomEvent("cinesorte:refresh-player"));
    return;
  }
  window.__cinesorteUniversalCollector = true;
  const roots = new Set([document]);
  let activeVideo = null;
  let lastEmitAt = 0;
  let lastPosition = -1;
  let lastPaused = null;
  let lastObservedPosition = 0;
  const services = [
    [/disneyplus\.com$/, "disney-plus"],
    [/max\.com$/, "max"],
    [/globoplay\.globo\.com$/, "globoplay"],
    [/paramountplus\.com$/, "paramount-plus"],
    [/tv\.apple\.com$/, "apple-tv-plus"],
    [/crunchyroll\.com$/, "crunchyroll"],
    [/youcineweb\.com$/, "youcine"],
  ];
  const provider =
    services.find(([pattern]) => pattern.test(location.hostname))?.[1] ||
    location.hostname;
  const originalAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = originalAttachShadow.call(this, init);
    roots.add(root);
    observe(root);
    return root;
  };

  function getTitle() {
    const selectors = [
      "[data-testid*='title']",
      "[class*='title']",
      "[aria-label*='title']",
      "h1",
      "h2",
    ];
    for (const root of roots)
      for (const selector of selectors) {
        const value = root
          .querySelector?.(selector)
          ?.textContent?.replace(/\s+/g, " ")
          .trim();
        if (value && value.length < 240) return value;
      }
    return (
      document.title
        .replace(
          /\s*[-|]\s*(Disney\+|Max|Globoplay|Paramount\+|Apple TV\+|Crunchyroll|YouCine).*$/i,
          "",
        )
        .trim() || provider
    );
  }
  function getId() {
    const parts = location.pathname.split("/").filter(Boolean);
    return (
      [...parts].reverse().find((part) => /^[a-z0-9_-]{6,}$/i.test(part)) ||
      location.pathname
    );
  }
  function getEpisodeMetadata(title) {
    const pageText =
      `${title} ${document.querySelector("[class*='episode'],[data-testid*='episode']")?.textContent || ""} ${document.body?.innerText || ""}`.replace(
        /\s+/g,
        " ",
      );
    const match = pageText.match(
      /(?:S(?:eason|aison)?|T(?:emporada)?)\s*(\d{1,2})\s*(?:[x·-]|E(?:P(?:ISODE|IS[ÓO]DIO)?\.?\s*)?)\s*(\d{1,3})|(?:temporada|season)\s*(\d{1,2})\D{0,12}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
    );
    return {
      seasonNumber: Number(match?.[1] || match?.[3]) || null,
      episodeNumber: Number(match?.[2] || match?.[4]) || null,
    };
  }
  function getDetailedEpisodeMetadata(title) {
    const candidates = [];
    const add = (season, episode, extra = {}, score = 0) => {
      season = Number(season);
      episode = Number(episode);
      if (season > 0 && season < 100 && episode > 0 && episode < 1000)
        candidates.push({ seasonNumber: season, episodeNumber: episode, ...extra, score });
    };
    const parseText = (value, score) => {
      const text = String(value || "").replace(/\s+/g, " ");
      for (const pattern of [
        /\bS(?:eason)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*E(?:P(?:ISODE)?)?\s*0?(\d{1,3})\b/i,
        /\bT(?:emporada)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*(?:E|EP|Epis[oó]dio)\s*0?(\d{1,3})\b/i,
        /(?:temporada|season)\s*(\d{1,2})\D{0,30}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
        /\b(\d{1,2})\s*[xX]\s*(\d{1,3})\b/,
      ]) {
        const match = text.match(pattern);
        if (match) add(match[1], match[2], {}, score);
      }
    };
    const walk = (value, depth = 0) => {
      if (!value || typeof value !== "object" || depth > 8) return;
      add(
        value.seasonNumber ?? value.season_number ?? value.season?.number ?? value.partOfSeason?.seasonNumber,
        value.episodeNumber ?? value.episode_number ?? value.episode?.number ?? value.partNumber,
        {
          seriesTitle: value.seriesTitle || value.showTitle || value.partOfSeries?.name || null,
          episodeTitle: value.episodeTitle || value.name || value.title || null,
        },
        100 - depth,
      );
      for (const child of Object.values(value))
        if (child && typeof child === "object") walk(child, depth + 1);
    };
    for (const root of roots)
      for (const node of root.querySelectorAll?.("[data-testid*='episode'],[data-testid*='metadata'],[class*='episode'],[class*='metadata'],[aria-label*='episod' i],[aria-label*='season' i],[aria-label*='temporada' i]") || [])
        parseText(`${node.textContent || ""} ${node.getAttribute?.("aria-label") || ""}`, 60);
    for (const script of document.querySelectorAll("script[type='application/ld+json'],script[type='application/json']")) {
      try { walk(JSON.parse(script.textContent), 0); } catch { /* metadado parcial */ }
    }
    parseText(title, 40);
    parseText(document.body?.innerText, 10);
    const best = candidates.sort((a, b) => b.score - a.score)[0];
    if (!best) return getEpisodeMetadata(title);
    delete best.score;
    return best;
  }
  function emit(video, force = false, captureReason = "progress") {
    if (
      !(video instanceof HTMLVideoElement) ||
      (activeVideo && video !== activeVideo) ||
      !Number.isFinite(video.duration) ||
      video.duration <= 0
    )
      return;
    const rawPosition = Math.floor(video.currentTime || 0);
    const position =
      rawPosition <= 3 && lastObservedPosition >= 30
        ? lastObservedPosition
        : rawPosition;
    if (captureReason === "ended" && position / video.duration < 0.85)
      captureReason = "pause";
    const pausedChanged = lastPaused !== null && lastPaused !== video.paused;
    if (
      force &&
      position === lastPosition &&
      video.paused === lastPaused &&
      Date.now() - lastEmitAt < 2000
    )
      return;
    if (!force && !pausedChanged) return;
    lastEmitAt = Date.now();
    lastPosition = position;
    lastPaused = video.paused;
    const providerContentId = getId();
    const currentTitle = getTitle();
    window.postMessage(
      {
        source: "cinesorte-universal-main",
        type: "progress",
        payload: {
          provider,
          providerContentId,
          title: currentTitle,
          ...getDetailedEpisodeMetadata(currentTitle),
          url: location.href,
          thumbnailUrl: null,
          positionSeconds: position,
          durationSeconds: Math.floor(video.duration),
          paused: video.paused,
          capturedAt: new Date().toISOString(),
          captureReason,
        },
      },
      "*",
    );
  }
  function onMedia(event) {
    const video =
      event.composedPath?.().find((item) => item instanceof HTMLVideoElement) ||
      event.target;
    const wasAlreadyPlaying = activeVideo === video && lastPaused === false;
    if (event.type === "playing" || event.type === "play") activeVideo = video;
    const observed = Math.floor(Number(video?.currentTime) || 0);
    if (observed > 3 || lastObservedPosition < 3)
      lastObservedPosition = observed;
    if (event.type === "timeupdate") return;
    emit(
      video,
      ["pause", "ended"].includes(event.type) ||
        (event.type === "playing" && !wasAlreadyPlaying),
      event.type === "playing" ? "start" : event.type,
    );
  }
  function observe(root) {
    for (const name of [
      "play",
      "playing",
      "pause",
      "ended",
      "loadedmetadata",
      "durationchange",
      "timeupdate",
    ])
      root.addEventListener(name, onMedia, { capture: true, passive: true });
    const activate = (scope) => {
      for (const video of scope.querySelectorAll?.("video") || [])
        if (
          !video.paused &&
          Number.isFinite(video.duration) &&
          video.duration > 0
        ) {
          const isNewActiveVideo = activeVideo !== video;
          activeVideo = video;
          lastObservedPosition = Math.floor(video.currentTime || 0);
          if (isNewActiveVideo) emit(video, true, "start");
        }
    };
    activate(root);
    new MutationObserver((mutations) => {
      for (const mutation of mutations)
        for (const node of mutation.addedNodes)
          if (node instanceof Element) {
            if (
              node instanceof HTMLVideoElement &&
              !node.paused &&
              activeVideo !== node
            ) {
              activeVideo = node;
              emit(node, true, "start");
            }
            activate(node);
          }
    }).observe(root, { childList: true, subtree: true });
  }
  observe(document);
  window.addEventListener("cinesorte:refresh-player", () => {
    for (const root of roots) {
      const video = root.querySelector?.("video.html5-main-video, video");
      if (!video || !Number.isFinite(video.duration) || video.duration <= 0)
        continue;
      activeVideo = video;
      lastObservedPosition = Math.floor(video.currentTime || 0);
      if (!video.paused) emit(video, true, "start");
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && activeVideo)
      emit(activeVideo, true, "hidden");
  });
  window.addEventListener("pagehide", () => {
    if (activeVideo) emit(activeVideo, true, "exit");
  });
  window.addEventListener("beforeunload", () => {
    if (activeVideo) emit(activeVideo, true, "exit");
  });
  window.postMessage(
    {
      source: "cinesorte-universal-main",
      type: "ready",
      payload: { provider },
    },
    "*",
  );
})();
