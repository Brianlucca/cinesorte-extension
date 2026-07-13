if (window.__cinesorteNetflixCollector) {
  window.dispatchEvent(new CustomEvent("cinesorte:refresh-netflix-player"));
} else {
window.__cinesorteNetflixCollector = true;
const PROVIDER = "netflix";
let lastSentSignature = "";
let lastSentAt = 0;
let lastObservedPosition = 0;

function cleanText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseEpisodeNumbers(value) {
  const text = cleanText(value);
  for (const pattern of [
    /\bS(?:eason)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*E(?:P(?:ISODE)?)?\s*0?(\d{1,3})\b/i,
    /\bT(?:emporada)?\s*0?(\d{1,2})\s*[:.·xX/\- ]\s*(?:E|EP|Epis[oó]dio)\s*0?(\d{1,3})\b/i,
    /(?:temporada|season)\s*(\d{1,2})\D{0,30}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
    /\b(\d{1,2})\s*[xX]\s*(\d{1,3})\b/,
  ]) {
    const match = text.match(pattern);
    if (match) return { seasonNumber: Number(match[1]), episodeNumber: Number(match[2]) };
  }
  return null;
}

function readMetadata() {
  const video = document.querySelector("video");
  if (!video || !Number.isFinite(video.duration) || video.duration <= 0)
    return null;

  const titleCandidates = [
    document.querySelector("[data-uia='video-title']"),
    document.querySelector(".video-title"),
    document.querySelector("h1"),
  ];
  const titleNode = titleCandidates.find(Boolean);
  const title =
    cleanText(titleNode?.textContent) ||
    cleanText(document.title.replace(/\s*-\s*Netflix.*$/i, ""));
  const watchId = location.pathname.match(/\/watch\/(\d+)/)?.[1] || null;
  const episodeText =
    `${title} ${document.querySelector("[data-uia='video-title']")?.textContent || ""} ${document.body?.innerText || ""}`.replace(
      /\s+/g,
      " ",
    );
  const episodeMatch = episodeText.match(
    /(?:S(?:eason|aison)?|T(?:emporada)?)\s*(\d{1,2})\s*(?:[x·-]|E(?:P(?:ISODE|IS[ÓO]DIO)?\.?\s*)?)\s*(\d{1,3})|(?:temporada|season)\s*(\d{1,2})\D{0,12}(?:epis[oó]dio|episode|ep\.?)\s*(\d{1,3})/i,
  );
  const detailedEpisode = parseEpisodeNumbers(episodeText);

  return {
    provider: PROVIDER,
    providerContentId: watchId,
    title,
    seasonNumber: detailedEpisode?.seasonNumber || Number(episodeMatch?.[1] || episodeMatch?.[3]) || null,
    episodeNumber: detailedEpisode?.episodeNumber || Number(episodeMatch?.[2] || episodeMatch?.[4]) || null,
    url: location.href,
    positionSeconds:
      Math.floor(video.currentTime || 0) <= 3 && lastObservedPosition >= 30
        ? lastObservedPosition
        : Math.floor(video.currentTime || 0),
    durationSeconds: Math.floor(video.duration),
    paused: video.paused,
    capturedAt: new Date().toISOString(),
  };
}

function sendProgress(force = false, captureReason = "progress") {
  const progress = readMetadata();
  if (!progress) return;
  if (
    captureReason === "ended" &&
    progress.positionSeconds / progress.durationSeconds < 0.85
  )
    captureReason = "pause";
  progress.captureReason = captureReason;

  const signature = `${progress.providerContentId}:${progress.positionSeconds}:${progress.paused}`;
  if (signature === lastSentSignature && Date.now() - lastSentAt < 2000) return;
  if (!force && signature === lastSentSignature) return;
  lastSentSignature = signature;
  lastSentAt = Date.now();

  chrome.runtime.sendMessage({ type: "CINESORTE_PROGRESS", payload: progress });
}

document.addEventListener(
  "timeupdate",
  (event) => {
    if (!(event.target instanceof HTMLVideoElement)) return;
    const position = Math.floor(event.target.currentTime || 0);
    if (position > 3 || lastObservedPosition < 3)
      lastObservedPosition = position;
  },
  true,
);
document.addEventListener("playing", () => sendProgress(true, "start"), true);
document.addEventListener("pause", () => sendProgress(true, "pause"), true);
document.addEventListener("ended", () => sendProgress(true, "ended"), true);
window.addEventListener("beforeunload", () => sendProgress(true, "exit"));
window.addEventListener("pagehide", () => sendProgress(true, "exit"));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") sendProgress(true, "hidden");
});
window.addEventListener("cinesorte:refresh-netflix-player", () => {
  const video = document.querySelector("video");
  if (video && !video.paused) sendProgress(true, "start");
});
}
