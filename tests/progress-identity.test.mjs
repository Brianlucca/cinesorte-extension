import test from "node:test";
import assert from "node:assert/strict";
import {
  dedupeProgressRecords,
  progressCollection,
  progressKey,
  sameProgressIdentity,
  upsertProgress,
} from "../src/progress-identity.mjs";

const base = {
  provider: "netflix",
  providerContentId: "81712345",
  title: "Minha Série",
  positionSeconds: 120,
  durationSeconds: 2800,
  capturedAt: "2026-12-09T12:00:00.000Z",
};

test("metadados adicionados depois não criam uma segunda chave", () => {
  const detailed = { ...base, seasonNumber: 1, episodeNumber: 1 };
  assert.notEqual(progressKey(base), progressKey(detailed));
  const result = upsertProgress({ [progressKey(base)]: base }, detailed);
  assert.equal(Object.keys(result.items).length, 1);
  assert.equal(result.item.episodeNumber, 1);
});

test("o mesmo episódio com ids técnicos diferentes é consolidado", () => {
  const existing = {
    ...base,
    id: "server-document-id",
    seriesTitle: "Minha Série",
    seasonNumber: 1,
    episodeNumber: 1,
  };
  const incoming = {
    ...base,
    providerContentId: "novo-id-do-player",
    seriesTitle: "Minha Série",
    seasonNumber: 1,
    episodeNumber: 1,
    positionSeconds: 640,
  };
  assert.equal(sameProgressIdentity(existing, incoming), true);
  const result = upsertProgress(progressCollection([existing]), incoming);
  assert.equal(Object.keys(result.items).length, 1);
  assert.equal(result.item.providerContentId, existing.providerContentId);
  assert.equal(result.item.positionSeconds, 640);
});

test("episódios diferentes da mesma série continuam separados", () => {
  const episodeOne = {
    ...base,
    seriesTitle: "Minha Série",
    seasonNumber: 1,
    episodeNumber: 1,
  };
  const episodeTwo = {
    ...base,
    providerContentId: "81712346",
    seriesTitle: "Minha Série",
    seasonNumber: 1,
    episodeNumber: 2,
  };
  assert.equal(sameProgressIdentity(episodeOne, episodeTwo), false);
  assert.equal(Object.keys(progressCollection([episodeOne, episodeTwo])).length, 2);
});

test("um id de série reutilizado não mistura episódios diferentes", () => {
  const episodeOne = {
    ...base,
    seriesTitle: "Minha Série",
    seasonNumber: 1,
    episodeNumber: 1,
  };
  const episodeTwo = {
    ...episodeOne,
    episodeNumber: 2,
  };
  assert.equal(sameProgressIdentity(episodeOne, episodeTwo), false);
  assert.equal(Object.keys(progressCollection([episodeOne, episodeTwo])).length, 2);
});

test("a lista antiga é compactada mantendo o registro mais recente", () => {
  const incomplete = { ...base };
  const detailed = {
    ...base,
    seasonNumber: 1,
    episodeNumber: 1,
    positionSeconds: 900,
    capturedAt: "2026-12-09T12:10:00.000Z",
  };
  const result = dedupeProgressRecords([incomplete, detailed]);
  assert.equal(result.items.length, 1);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.items[0].positionSeconds, 900);
  assert.equal(result.items[0].episodeNumber, 1);
});
