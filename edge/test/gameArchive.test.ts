// The public game archive (core/gameArchive.ts): the KV write when a room
// archives its game (with the turn, length, size and daily-budget guards),
// GET /papi/game/:id serving the record the client's Stats page and replays
// parse, the D1-summary fallback, and the privacy stripping.

import { GameMode, GameType } from "@openfront/engine-api/game/GameTypes";
import { replacer } from "@openfront/shared/SharedUtil";
import {
  ArchivedAnalyticsRecordSchema,
  type GameRecord,
  GameRecordSchema,
} from "@openfront/shared/WireSchemas";
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createGameConfig } from "src/server/GameLifecycle";
import { describe, expect, it } from "vitest";
import { gameRoomStub, lobbyDirectoryStub } from "../src/core/contracts";
import {
  ARCHIVE_SOLO_WRITE_LIMIT,
  ARCHIVE_WRITE_LIMIT,
  archiveKey,
  publicGameRecord,
  writeGameArchive,
} from "../src/core/gameArchive";
import type { GameRoom } from "../src/game/GameRoom";
import type { LobbyDirectory } from "../src/lobby/LobbyDirectory";
import { ingest, testId } from "./gameFixtures";
import { createUser } from "./helpers";

const BASE = "http://localhost:8787";
const kv = () => env.GAME_ARCHIVE!;
const always = async () => true;

interface RecordOpts {
  players?: number;
  durationS?: number;
  intents?: boolean;
  anonymize?: boolean;
  /** Extra junk per turn, to grow the record. */
  padTurns?: number;
}

/** A schema-valid finished game, the way GameServer.archiveGame builds it. */
function makeRecord(o: RecordOpts = {}): GameRecord {
  const n = o.players ?? 2;
  const clientIds = Array.from({ length: n }, () => testId());
  const durationS = o.durationS ?? 120;
  const start = Date.now() - durationS * 1000;
  const turns = [
    { turnNumber: 0, intents: [], hash: 123 },
    ...(o.intents === false
      ? []
      : clientIds.map((clientID, i) => ({
          turnNumber: i + 1,
          intents: [{ type: "spawn", tile: 1000 + i, clientID }],
        }))),
    ...Array.from({ length: o.padTurns ?? 0 }, (_, i) => ({
      turnNumber: 100 + i,
      intents: [],
      hash: Math.random(),
    })),
  ];
  const record = {
    version: "v0.0.2",
    gitCommit: "DEV",
    domain: "localhost",
    turns,
    info: {
      gameID: testId(),
      lobbyCreatedAt: start - 5000,
      lobbyFillTime: 5000,
      config: createGameConfig({
        gameMap: "World" as never,
        gameType: GameType.Private,
        gameMode: GameMode.FFA,
        anonymizeNames: o.anonymize ? true : undefined,
        nameReveals: o.anonymize ? [clientIds[0]] : undefined,
        allowedPublicIds: ["pubSecret1"],
      }),
      players: clientIds.map((clientID, i) => ({
        clientID,
        username: `RealName${i}`,
        clanTag: "CLAN",
        persistentID: crypto.randomUUID(),
        friends: clientIds.filter((c) => c !== clientID),
        isLobbyCreator: i === 0,
        stats: { gold: ["100"] },
      })),
      start,
      end: start + durationS * 1000,
      duration: durationS,
      num_turns: 300,
      winner: ["player", clientIds[0]],
      statsAgreed: true,
      reports: [
        {
          reportedBy: clientIds[0],
          reported: clientIds[1] ?? clientIds[0],
          reason: "teaming",
        },
      ],
    },
  };
  return GameRecordSchema.parse(record);
}

async function kvBytes(gameID: string): Promise<number | null> {
  const v = await kv().get(archiveKey(gameID), "arrayBuffer");
  return v === null ? null : v.byteLength;
}

async function setKvWrites(n: number): Promise<void> {
  await runInDurableObject(
    lobbyDirectoryStub(env),
    async (dir: LobbyDirectory, state) => {
      await dir.budget(); // creates today's row
      state.storage.sql.exec(
        `UPDATE budget SET kv_writes = ? WHERE day = ?`,
        n,
        Math.floor(Date.now() / 86_400_000),
      );
    },
  );
}

describe("publicGameRecord", () => {
  it("strips persistentIDs, reports and account allowlists", () => {
    const rec = makeRecord();
    const pub = publicGameRecord(rec);
    const text = JSON.stringify(pub, replacer);
    for (const p of rec.info.players) {
      expect(text).not.toContain(p.persistentID!);
    }
    expect(text).not.toContain("pubSecret1");
    expect(pub.info.reports).toBeUndefined();
    expect(pub.info.players.every((p) => p.persistentID === null)).toBe(true);
    // Named games keep names, tags and friends (simulation inputs).
    expect(pub.info.players[0].username).toBe("RealName0");
    expect(pub.info.players[0].clanTag).toBe("CLAN");
    expect(pub.info.players[0].friends).toEqual(rec.info.players[0].friends);
    expect(GameRecordSchema.safeParse(pub).success).toBe(true);
    // The input is untouched.
    expect(rec.info.players[0].persistentID).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps an anonymized-names game anonymous", () => {
    const rec = makeRecord({ anonymize: true, players: 4 });
    const pub = publicGameRecord(rec);
    const text = JSON.stringify(pub, replacer);
    expect(text).not.toContain("RealName");
    expect(text).not.toContain("CLAN");
    expect(pub.info.config.nameReveals).toBeUndefined();
    const names = pub.info.players.map((p) => p.username);
    expect(new Set(names).size).toBe(4);
    for (const p of pub.info.players) {
      expect(p.clanTag).toBeNull();
      expect(p.friends).toBeUndefined();
      expect(p.cosmetics).toBeUndefined();
    }
    // Same players, same order, same turns: the replay still simulates.
    expect(pub.info.players.map((p) => p.clientID)).toEqual(
      rec.info.players.map((p) => p.clientID),
    );
    expect(pub.turns).toEqual(rec.turns);
    expect(GameRecordSchema.safeParse(pub).success).toBe(true);
  });
});

describe("writeGameArchive guards", () => {
  it("skips games without human turns, short games and oversized records", async () => {
    const noTurns = makeRecord({ intents: false });
    expect(await writeGameArchive(kv(), noTurns, always)).toEqual({
      status: "skipped",
      reason: "no_turns",
    });
    const short = makeRecord({ durationS: 20 });
    expect(await writeGameArchive(kv(), short, always)).toEqual({
      status: "skipped",
      reason: "too_short",
    });
    const big = makeRecord({ padTurns: 2000 });
    const res = await writeGameArchive(kv(), big, always, 1024);
    expect(res).toMatchObject({ status: "skipped", reason: "too_large" });
    for (const r of [noTurns, short, big]) {
      expect(await kvBytes(r.info.gameID)).toBeNull();
    }
  });

  it("asks the budget only for a record it will write, with its solo flag", async () => {
    const asked: boolean[] = [];
    const deny = async (solo: boolean) => {
      asked.push(solo);
      return false;
    };
    const solo = makeRecord({ players: 1 });
    expect(await writeGameArchive(kv(), solo, deny)).toMatchObject({
      status: "skipped",
      reason: "budget",
    });
    expect(
      await writeGameArchive(kv(), makeRecord({ intents: false }), deny),
    ).toMatchObject({ reason: "no_turns" });
    expect(asked).toEqual([true]);
    expect(await kvBytes(solo.info.gameID)).toBeNull();
    expect(await writeGameArchive(undefined, solo, always)).toEqual({
      status: "skipped",
      reason: "no_binding",
    });
  });

  it("the directory's daily KV budget stops solo games first", async () => {
    const dir = lobbyDirectoryStub(env);
    await setKvWrites(ARCHIVE_SOLO_WRITE_LIMIT - 1);
    expect(await dir.reserveArchiveWrite(true)).toBe(true);
    expect(await dir.reserveArchiveWrite(true)).toBe(false);
    expect(await dir.reserveArchiveWrite(false)).toBe(true);
    await setKvWrites(ARCHIVE_WRITE_LIMIT - 1);
    expect(await dir.reserveArchiveWrite(false)).toBe(true);
    expect(await dir.reserveArchiveWrite(false)).toBe(false);
    await setKvWrites(0);
  });
});

describe("archive on game end", () => {
  it("the room stores the public record in KV when it archives", async () => {
    await setKvWrites(0);
    const rec = makeRecord({ players: 2 });
    const gameID = rec.info.gameID;
    const { turns, ...rest } = rec;
    const partial = {
      version: rest.version,
      info: rest.info,
      turns,
    };
    await runInDurableObject(
      gameRoomStub(env, gameID),
      async (room: GameRoom) => {
        const r = room as unknown as {
          archive(p: unknown): Promise<void>;
        };
        await r.archive(partial);
      },
    );
    const bytes = await kvBytes(gameID);
    expect(bytes).not.toBeNull();
    expect(bytes!).toBeGreaterThan(100);
    // Ingested too, as before.
    const row = await env.DB.prepare(
      `SELECT 1 AS n FROM games WHERE game_id = ?`,
    )
      .bind(gameID)
      .first();
    expect(row).not.toBeNull();
    // One write taken from the day's budget.
    const used = await runInDurableObject(
      lobbyDirectoryStub(env),
      async (_d, state) =>
        state.storage.sql
          .exec(`SELECT kv_writes AS n FROM budget ORDER BY day DESC LIMIT 1`)
          .one().n as number,
    );
    expect(used).toBe(1);
  });
});

describe("GET /papi/game/:id", () => {
  it("serves the archived record: schema-valid for the Stats page and the replay", async () => {
    const rec = makeRecord({ players: 3 });
    expect((await writeGameArchive(kv(), rec, always)).status).toBe("stored");
    for (const enc of ["gzip, deflate, br", "identity"]) {
      const res = await SELF.fetch(`${BASE}/papi/game/${rec.info.gameID}`, {
        headers: { "accept-encoding": enc },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
      const text = await res.text();
      for (const p of rec.info.players) {
        expect(text).not.toContain(p.persistentID!);
      }
      const body = JSON.parse(text) as unknown;
      const stats = ArchivedAnalyticsRecordSchema.parse(body);
      expect(stats.info.players).toHaveLength(3);
      expect(stats.info.players[0].stats).toEqual({ gold: [100n] });
      const replay = GameRecordSchema.parse(body);
      expect(replay.turns).toEqual(rec.turns);
      expect(replay.gitCommit).toBe("DEV");
    }
  });

  it("falls back to the D1 summary, in the same shape, once KV has dropped the record", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { record } = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 1,
      mode: GameMode.Team,
      playerTeams: 2,
    });
    expect(await kvBytes(record.info.gameID)).toBeNull();
    const res = await SELF.fetch(`${BASE}/papi/game/${record.info.gameID}`);
    expect(res.status).toBe(200);
    // Short: a fallback served while the KV write is in flight must not hide
    // the replay for an hour.
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    const text = await res.text();
    expect(text).not.toContain(a.id);
    expect(text).not.toContain(b.id);
    const body = JSON.parse(text) as { turns?: unknown };
    expect(body.turns).toBeUndefined();
    const parsed = ArchivedAnalyticsRecordSchema.parse(body);
    expect(parsed.info.gameID).toBe(record.info.gameID);
    expect(parsed.info.config.gameMode).toBe(GameMode.Team);
    expect(parsed.info.players.map((p) => p.username).sort()).toEqual(
      [a.username, b.username].sort(),
    );
    expect(parsed.info.winner).toEqual(record.info.winner);
    // Not replayable.
    expect(GameRecordSchema.safeParse(body).success).toBe(false);
    expect((await SELF.fetch(`${BASE}/papi/game/zzzzzzzz`)).status).toBe(404);
  });

  it("hides real names and clan tags of private games in the D1 fallback", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const { record } = await ingest({
      players: [{ user: a }, { user: b }],
      winner: 1,
      gameType: GameType.Private,
    });
    await env.DB.prepare(
      `UPDATE game_players SET clan_tag = 'SECRT' WHERE game_id = ?`,
    )
      .bind(record.info.gameID)
      .run();
    const res = await SELF.fetch(`${BASE}/papi/game/${record.info.gameID}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(a.username);
    expect(text).not.toContain(b.username);
    expect(text).not.toContain("SECRT");
    const parsed = ArchivedAnalyticsRecordSchema.parse(JSON.parse(text));
    expect(parsed.info.players).toHaveLength(2);
    for (const p of parsed.info.players) {
      expect(p.username).toBeTruthy();
      expect(p.clanTag ?? null).toBeNull();
    }
  });
});
