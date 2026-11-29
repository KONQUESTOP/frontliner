// The public game archive: every finished game worth keeping is stored once,
// gzip-compressed, in Workers KV (binding GAME_ARCHIVE) for 30 days, so its
// Stats page and its replay (GET /papi/game/:id) work like upstream's archive.
//
// Free-plan limits: 1 GB stored, 1,000 writes a day, 100k reads a day, 25 MiB
// a value. The daily writes are counted by the LobbyDirectory
// (reserveArchiveWrite); solo games stop being archived first.
//
// What is stored is the public record (publicGameRecord): no persistentIDs,
// no player reports, and in an anonymized-names game no real names, clan
// tags, friends or cosmetics: exactly what a player of that game without
// reveal access was shown and simulated.

import { GameType } from "@openfront/engine-api/game/GameTypes";
import type { GameConfig } from "@openfront/engine-api/Schemas";
import { ANON_WORDS } from "@openfront/shared/AnonNames";
import { replacer } from "@openfront/shared/SharedUtil";
import type { GameRecord } from "@openfront/shared/WireSchemas";
import { createGameConfig } from "src/server/GameLifecycle";

/** KV key of a game's archived record. */
export const archiveKey = (gameID: string) => `game:${gameID}`;
/** How long KV keeps a record. */
export const ARCHIVE_TTL_S = 30 * 24 * 60 * 60;
/** Games shorter than this are not archived. */
export const MIN_ARCHIVE_DURATION_S = 30;
/** Compressed records above this are not archived (KV's cap is 25 MiB). */
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
/** Daily KV writes: past this, solo games are no longer archived. */
export const ARCHIVE_SOLO_WRITE_LIMIT = 800;
/** Daily KV writes: past this, nothing is archived (the plan allows 1,000). */
export const ARCHIVE_WRITE_LIMIT = 950;
/** Cache-Control of a finished game's record. */
export const ARCHIVE_CACHE_CONTROL = "public, max-age=3600";

export type ArchiveSkipReason =
  | "no_binding"
  | "no_turns"
  | "too_short"
  | "budget"
  | "too_large";

export type ArchiveWriteResult =
  | { status: "stored"; bytes: number }
  | { status: "skipped"; reason: ArchiveSkipReason; bytes?: number };

/** Turns some human sent an intent in. */
export function humanTurns(record: GameRecord): number {
  return record.turns.filter((t) => t.intents.length > 0).length;
}

/** A game with fewer than two humans (singleplayer against bots/nations). */
export function isSoloGame(record: GameRecord): boolean {
  return record.info.players.length < 2;
}

/** Why a record is not worth archiving, before the budget check. */
export function archiveSkipReason(
  record: GameRecord,
): "no_turns" | "too_short" | null {
  if (humanTurns(record) === 0) return "no_turns";
  if (!(record.info.duration >= MIN_ARCHIVE_DURATION_S)) return "too_short";
  return null;
}

/** A random permutation of the anonymous word bank (Math.random is fine here). */
function shuffledAnonNames(n: number): string[] {
  const words = [...ANON_WORDS];
  for (let i = words.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [words[i], words[j]] = [words[j], words[i]];
  }
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const round = Math.floor(i / words.length);
    const w = words[i % words.length];
    out.push(round === 0 ? w : `${w}${round}`);
  }
  return out;
}

/**
 * The record as anyone may download it. Strips persistentIDs (account ids)
 * and player reports like upstream's public archive, and the config's
 * account allowlists. In an anonymized-names game every player gets a random
 * anonymous name (not tied to join order) and loses their clan tag, friends
 * and cosmetics: what an ordinary player of that game was sent, so the
 * replay simulates exactly as their client did (names and cosmetics are not
 * simulation inputs; a pinned team keeps its teamIndex).
 */
export function publicGameRecord(record: GameRecord): GameRecord {
  const config = { ...record.info.config };
  delete config.allowedPublicIds;
  delete config.nameRevealPublicIds;
  delete config.nameReveals;
  const anon = config.anonymizeNames === true;
  const names = anon ? shuffledAnonNames(record.info.players.length) : [];
  const players = record.info.players.map((p, i) => {
    const out = { ...p, persistentID: null };
    if (anon) {
      out.username = names[i];
      out.clanTag = null;
      delete out.friends;
      delete out.cosmetics;
      delete out.card;
    }
    return out;
  });
  const info = { ...record.info, config, players };
  delete info.reports;
  return { ...record, info };
}

export async function gzipBytes(text: string): Promise<Uint8Array> {
  const stream = new Blob([text])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Archives a finished game's public record in KV, once. `reserve` takes one
 * of the day's KV writes (false: over budget) and is only asked for a record
 * that will be written.
 */
export async function writeGameArchive(
  kv: KVNamespace | undefined,
  record: GameRecord,
  reserve: (solo: boolean) => Promise<boolean>,
  maxBytes = MAX_ARCHIVE_BYTES,
): Promise<ArchiveWriteResult> {
  if (kv === undefined) return { status: "skipped", reason: "no_binding" };
  const skip = archiveSkipReason(record);
  if (skip !== null) return { status: "skipped", reason: skip };
  const bytes = await gzipBytes(
    JSON.stringify(publicGameRecord(record), replacer),
  );
  if (bytes.byteLength > maxBytes) {
    return { status: "skipped", reason: "too_large", bytes: bytes.byteLength };
  }
  if (!(await reserve(isSoloGame(record)))) {
    return { status: "skipped", reason: "budget", bytes: bytes.byteLength };
  }
  await kv.put(archiveKey(record.info.gameID), bytes, {
    expirationTtl: ARCHIVE_TTL_S,
    metadata: { v: 1, bytes: bytes.byteLength },
  });
  return { status: "stored", bytes: bytes.byteLength };
}

/**
 * The archived record as a response: the stored gzip as-is when the client
 * takes gzip (no CPU spent decompressing), otherwise decompressed. Null when
 * KV no longer has it.
 */
export async function archivedGameResponse(
  kv: KVNamespace | undefined,
  gameID: string,
  acceptEncoding: string | null,
): Promise<Response | null> {
  if (kv === undefined) return null;
  const bytes = await kv.get(archiveKey(gameID), "arrayBuffer");
  if (bytes === null) return null;
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": ARCHIVE_CACHE_CONTROL,
    vary: "accept-encoding",
  });
  if (/\bgzip\b/i.test(acceptEncoding ?? "")) {
    headers.set("content-encoding", "gzip");
    return new Response(bytes, { headers, encodeBody: "manual" });
  }
  const text = await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).text();
  return new Response(text, { headers });
}

const GIT_COMMIT_RE = /^([0-9a-fA-F]{40}|DEV)$/;

/**
 * The D1 summary of a game (gameSummary) in the archived-record shape the
 * client's Stats page parses (ArchivedAnalyticsRecordSchema), for a game KV
 * no longer holds: map, mode, players, winner and duration, with defaults for
 * the rest of the config and no per-player stats or turns (so no replay).
 *
 * D1 does not record whether a game anonymized names, and anonymizeNames is
 * a private-lobby setting, so every private game's names are replaced with
 * random anonymous ones and its clan tags dropped, as in publicGameRecord.
 */
export function summaryAsArchivedRecord(
  summary: Record<string, unknown>,
): unknown {
  const info = summary.info as {
    gameID: string;
    config: Record<string, unknown>;
    players: {
      clientID: string;
      username: string;
      clanTag: string | null;
      team?: string;
      won?: boolean;
    }[];
    start: number;
    end: number;
    duration: number;
    winner?: unknown;
    statsAgreed?: boolean;
  };
  const gitCommit = String(summary.gitCommit ?? "");
  const anon = info.config.gameType === GameType.Private;
  const names = anon ? shuffledAnonNames(info.players.length) : [];
  return {
    version: "v0.0.2",
    gitCommit: GIT_COMMIT_RE.test(gitCommit) ? gitCommit : "DEV",
    info: {
      gameID: info.gameID,
      lobbyCreatedAt: info.start,
      config: createGameConfig(
        (info.config.gameMap === null
          ? { ...info.config, gameMap: undefined }
          : info.config) as Partial<GameConfig>,
      ),
      players: info.players.map((p, i) => ({
        clientID: p.clientID,
        username: anon ? names[i] : p.username,
        clanTag: anon ? null : p.clanTag,
        persistentID: null,
        ...(p.team !== undefined ? { team: p.team } : {}),
        // Not in the record schema (the client drops it): the D1 summary's
        // own field, kept for anything that read it.
        won: p.won,
      })),
      start: info.start,
      end: info.end,
      duration: info.duration,
      num_turns: 0,
      winner: info.winner,
      lobbyFillTime: 0,
      statsAgreed: info.statsAgreed,
    },
  };
}
