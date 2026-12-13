(() => {
  if (window.__cinesortePrimeCollector) {
    window.dispatchEvent(new CustomEvent("cinesorte:refresh-prime-player"));
    return;
  }
  window.__cinesortePrimeCollector = true;

  const roots = new Set([document]);
  let activeVideo = null;
  let lastEmitAt = 0;
  let lastPosition = -1;
  let lastPaused = null;
  let lastObservedPosition = 0;
  const originalAttachShadow = Element.prototype.attachShadow;

  Element.prototype.attachShadow = function attachShadow(init) {
    const root = originalAttachShadow.call(this, init);
    roots.add(root);
    observeRoot(root);
    return root;
  };

  function contentId() {
    const match =
      location.href.match(/\/detail\/([A-Z0-9]+)/i) ||
      location.href.match(/\/dp\/([A-Z0-9]+)/i) ||
      location.href.match(/[?&](?:gti|asin)=([A-Z0-9]+)/i);
    return match?.[1] || null;
  }

  function title() {
    const selectors = [
      "[data-testid='player-title']",
      "[data-automation-id='title']",
      ".atvwebplayersdk-title-text",
      "h1",
    ];
    for (const root of roots) {
      for (const selector of selectors) {
        const text = root
          .querySelector?.(selector)
          ?.textContent?.replace(/\s+/g, " ")
          .trim();
        if (text) return text;
      }
    }
    return (
      document.title
        .replace(/\s*[-|]\s*(Amazon )?Prime Video.*$/i, "")
        .trim() || "Prime Video"
    );
  }

  function structuredEpisodeMetadata(currentTitle) {
    const candidates = [];
    const add = (value, depth) => {
      if (!value || typeof value !== "object") return;
      const season = Number(value.seasonNumber ?? value.season_number ?? value.season?.number ?? value.partOfSeason?.seasonNumber);
      const episode = Number(value.episodeNumber ?? value.episode_number ?? value.episode?.number ?? value.partNumber);
      if (season > 0 && episode > 0 && season < 100 && episode < 1000) {
        const serialized = JSON.stringify(value).slice(0, 4000);
        const relevance = serialized.includes(contentId() || "__none__") ? 100 : serialized.toLowerCase().includes(currentTitle.toLowerCase()) ? 30 : 0;
        candidates.push({ seasonNumber: season, episodeNumber: episode, seriesTitle: value.seriesTitle || value.showTitle || value.partOfSeries?.name || null, episodeTitle: value.episodeTitle || value.name || value.title || null, score: relevance - depth });
      }
      if (depth >= 8) return;
      for (const child of Object.values(value)) if (child && typeof child === "object") add(child, depth + 1);
    };
    for (const script of document.querySelectorAll("script[type='application/ld+json'],script[type='application/json']")) {
      try { add(JSON.parse(script.textContent), 0); } catch { /* metadado parcial */ }
    }
    const currentId = contentId();
    if (currentId) {
      for (const script of document.scripts) {
        const raw = script.textContent || "";
        const idIndex = raw.indexOf(currentId);
        if (idIndex < 0) continue;
        const context = raw.slice(Math.max(0, idIndex - 50000), idIndex + 50000);
        const season = context.match(/["'](?:seasonNumber|season_number)["']\s*:\s*["']?(\d{1,2})/i)?.[1];
        const episode = context.match(/["'](?:episodeNumber|episode_number)["']\s*:\s*["']?(\d{1,3})/i)?.[1];
        const episodeTitle = context.match(/["'](?:episodeTitle|displayTitle)["']\s*:\s*["']([^"']{1,240})/i)?.[1];
        if (season && episode) candidates.push({ seasonNumber: Number(season), episodeNumber: Number(episode), seriesTitle: null, episodeTitle: episodeTitle || null, score: 200 });
      }
    }
    const best = candidates.sort((a, b) => b.score - a.score)[0];
    if (!best) return {};
    delete best.score;
    return best;
  }

  function episodeMetadata(currentTitle) {
    const playerText = [
      ...document.querySelectorAll(
        "[data-testid*='player'],[data-testid*='episode'],[data-automation-id*='player'],[class*='player'] [aria-label],.atvwebplayersdk-title-text",
      ),
    ]
      .slice(0, 120)
      .map(
        (node) =>
          `${node.textContent || ""} ${node.getAttribute("aria-label") || ""}`,
      )
      .join(" ");
    const text =
      `${currentTitle} ${playerText}`.replace(
        /\s+/g,
        " ",
      );
    const detailedMatch = [
      /\bS(?:eason)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*E(?:P(?:ISODE)?)?\s*0?(\d{1,3})\b/i,
      /\bT(?:emporada)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*(?:E|EP|Epis[oó]dio)\s*0?(\d{1,3})\b/i,
      /(?:temporada|season)\s*(\d{1,2})\D{0,30}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
      /\b(\d{1,2})\s*[xX]\s*(\d{1,3})\b/,
    ].map((pattern) => text.match(pattern)).find(Boolean);
    const match = text.match(
      /(?:S(?:eason|aison)?|T(?:emporada)?)\s*(\d{1,2})\s*(?:[x·-]|E(?:P(?:ISODE|IS[ÓO]DIO)?\.?\s*)?)\s*(\d{1,3})|(?:temporada|season)\s*(\d{1,2})\D{0,12}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
    );
    return {
      seasonNumber: Number(detailedMatch?.[1]) || Number(match?.[1] || match?.[3]) || null,
      episodeNumber: Number(detailedMatch?.[2]) || Number(match?.[2] || match?.[4]) || null,
    };
  }

  function emit(video, force = false, captureReason = "progress") {
    if (!(video instanceof HTMLVideoElement)) return;
    if (activeVideo && video !== activeVideo) return;
    const duration = Number(video.duration);
    if (!Number.isFinite(duration) || duration <= 0) return;
    const rawPosition = Math.floor(Number(video.currentTime) || 0);
    const position =
      rawPosition <= 3 && lastObservedPosition >= 30
        ? lastObservedPosition
        : rawPosition;
    if (captureReason === "ended" && position / duration < 0.85)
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
    const currentTitle = title();
    window.postMessage(
      {
        source: "cinesorte-prime-main",
        type: "progress",
        payload: {
          provider: "prime-video",
          providerContentId: contentId(),
          title: currentTitle,
          ...episodeMetadata(currentTitle),
          ...structuredEpisodeMetadata(currentTitle),
          url: location.href,
          positionSeconds: position,
          durationSeconds: Math.floor(duration),
          paused: video.paused,
          capturedAt: new Date().toISOString(),
          captureReason,
        },
      },
      "*",
    );
  }

  function onMediaEvent(event) {
    const video =
      event.composedPath?.().find((item) => item instanceof HTMLVideoElement) ||
      (event.target instanceof HTMLVideoElement ? event.target : null);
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

  function observeRoot(root) {
    for (const name of [
      "play",
      "playing",
      "pause",
      "ended",
      "loadedmetadata",
      "durationchange",
      "timeupdate",
    ]) {
      root.addEventListener(name, onMediaEvent, {
        capture: true,
        passive: true,
      });
    }
    const activateVideos = (scope) => {
      for (const video of scope.querySelectorAll?.("video") || []) {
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
      }
    };
    activateVideos(root);
    new MutationObserver((mutations) => {
      for (const mutation of mutations)
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (
            node instanceof HTMLVideoElement &&
            !node.paused &&
            activeVideo !== node
          ) {
            activeVideo = node;
            emit(node, true, "start");
          }
          activateVideos(node);
        }
    }).observe(root, { childList: true, subtree: true });
  }

  function playNextEpisode() {
    const candidates = [];
    for (const root of roots)
      candidates.push(
        ...(root.querySelectorAll?.(
          "[data-testid*='next' i],[data-automation-id*='next' i],[aria-label*='próximo episódio' i],[aria-label*='next episode' i]",
        ) || []),
      );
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

  observeRoot(document);
  window.addEventListener("message", (event) => {
    if (
      event.source === window &&
      event.data?.source === "cinesorte-sync-toast" &&
      event.data?.type === "CINESORTE_PLAY_NEXT"
    )
      playNextEpisode();
  });
  window.addEventListener("cinesorte:refresh-prime-player", () => {
    for (const root of roots) {
      const video = root.querySelector?.("video");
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

  window.postMessage({ source: "cinesorte-prime-main", type: "ready" }, "*");
})();
