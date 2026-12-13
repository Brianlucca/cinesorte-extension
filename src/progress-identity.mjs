function clean(value) {
  return String(value || "").trim();
}

function normalizedText(value) {
  return clean(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function episodeIdentity(progress) {
  const seasonNumber = positiveInteger(progress?.seasonNumber);
  const episodeNumber = positiveInteger(progress?.episodeNumber);
  return seasonNumber && episodeNumber
    ? `s${seasonNumber}:e${episodeNumber}`
    : null;
}

function titleIdentities(progress) {
  return new Set(
    [progress?.seriesTitle, progress?.mediaTitle, progress?.title]
      .map(normalizedText)
      .filter(Boolean),
  );
}

function sharesTitle(left, right) {
  const leftTitles = titleIdentities(left);
  const rightTitles = titleIdentities(right);
  return [...leftTitles].some((title) => rightTitles.has(title));
}

export function progressTimestamp(progress) {
  const value = new Date(
    progress?.updatedAt || progress?.capturedAt || progress?.createdAt || 0,
  ).getTime();
  return Number.isFinite(value) ? value : 0;
}

export function progressKey(progress) {
  const provider = normalizedText(progress?.provider) || "unknown";
  const providerContentId = clean(progress?.providerContentId);
  const episode = episodeIdentity(progress);
  if (providerContentId) {
    const base = `${provider}:content:${providerContentId.toLowerCase()}`;
    return `${base}${episode ? `:${episode}` : ""}`;
  }

  const title =
    normalizedText(
      progress?.seriesTitle || progress?.mediaTitle || progress?.title,
    ) || "unknown";
  return `${provider}:title:${title}${episode ? `:${episode}` : ""}`;
}

export function sameProgressIdentity(left, right) {
  if (!left || !right) return false;
  if (normalizedText(left.provider) !== normalizedText(right.provider))
    return false;

  if (left.id && right.id && String(left.id) === String(right.id)) return true;

  const leftEpisode = episodeIdentity(left);
  const rightEpisode = episodeIdentity(right);
  if (leftEpisode && rightEpisode && leftEpisode !== rightEpisode) return false;

  const leftContentId = clean(left.providerContentId);
  const rightContentId = clean(right.providerContentId);
  if (
    leftContentId &&
    rightContentId &&
    leftContentId.toLowerCase() === rightContentId.toLowerCase()
  )
    return true;

  const sameTmdbTitle =
    left.tmdbId &&
    right.tmdbId &&
    String(left.tmdbId) === String(right.tmdbId);

  if (leftEpisode && rightEpisode && leftEpisode === rightEpisode)
    return sameTmdbTitle || sharesTitle(left, right);

  if (
    sameTmdbTitle &&
    left.mediaType === "movie" &&
    right.mediaType === "movie"
  )
    return true;

  if (!leftEpisode && !rightEpisode && sharesTitle(left, right)) {
    if (!leftContentId && !rightContentId) return true;
    const leftUrl = clean(left.url);
    const rightUrl = clean(right.url);
    return Boolean(leftUrl && rightUrl && leftUrl === rightUrl);
  }

  return false;
}

export function mergeProgressRecords(existing, incoming) {
  if (!existing) return { ...incoming };
  if (!incoming) return { ...existing };

  const merged = { ...existing, ...incoming };
  const metadataFields = [
    "title",
    "mediaTitle",
    "seriesTitle",
    "episodeTitle",
    "seasonNumber",
    "episodeNumber",
    "thumbnailUrl",
    "backdropPath",
    "posterPath",
    "tmdbId",
    "mediaType",
  ];
  for (const field of metadataFields) {
    if (incoming[field] == null || incoming[field] === "")
      merged[field] = existing[field] ?? incoming[field];
  }

  if (existing.id && !incoming.id) {
    merged.id = existing.id;
    if (existing.providerContentId)
      merged.providerContentId = existing.providerContentId;
  }

  return merged;
}

export function dedupeProgressRecords(records) {
  const sorted = [...(records || [])]
    .filter(Boolean)
    .sort((left, right) => progressTimestamp(right) - progressTimestamp(left));
  const items = [];
  const duplicates = [];

  for (const record of sorted) {
    const matchIndex = items.findIndex((item) =>
      sameProgressIdentity(item, record),
    );
    if (matchIndex < 0) {
      items.push({ ...record });
      continue;
    }
    duplicates.push(record);
    items[matchIndex] = mergeProgressRecords(record, items[matchIndex]);
  }

  return { items, duplicates };
}

export function progressCollection(records) {
  const { items } = dedupeProgressRecords(records);
  return Object.fromEntries(items.map((item) => [progressKey(item), item]));
}

export function upsertProgress(collection, incoming) {
  const records = Object.values(collection || {});
  const matching = records.filter((item) =>
    sameProgressIdentity(item, incoming),
  );
  const remaining = records.filter(
    (item) => !sameProgressIdentity(item, incoming),
  );
  const merged = matching
    .sort((left, right) => progressTimestamp(left) - progressTimestamp(right))
    .reduce(
      (current, existing) => mergeProgressRecords(existing, current),
      { ...incoming },
    );
  const items = progressCollection([...remaining, merged]);
  return { items, item: merged, replaced: matching };
}
