// Stats and leaderboard routes (§5.4, plus the two public clan boards of
// §5.3). All read-only; the boards come from board_cache (cron.ts).

import {
  PlayerGameModeFilterSchema,
  PlayerGameTypeFilterSchema,
} from "@openfront/shared/ApiSchemas";
import {
  ApiErrorCode,
  ClanSkillModeSchema,
} from "@openfront/shared/FrontlinerApiSchemas";
import { z } from "zod";
import { currentSeason } from "../core/db";
import { clanSkill, rankedLeaderboard } from "../core/economy/boards";
import {
  gameSummary,
  playerGames,
  playerProfile,
} from "../core/economy/players";
import {
  archivedGameResponse,
  summaryAsArchivedRecord,
} from "../core/gameArchive";
import {
  error,
  HttpError,
  json,
  noContent,
  optionalUser,
  requireUser,
  type RequestContext,
  type Router,
} from "../http";

const PUBLIC_MAX_AGE = "public, max-age=60";

/**
 * json() for public, viewer-independent data, cacheable for a minute. The
 * header is set, not passed to json(), which would append it to no-store.
 */
function publicJson(body: unknown): Response {
  const res = json(body);
  res.headers.set("cache-control", PUBLIC_MAX_AGE);
  return res;
}

async function profile(c: RequestContext, cache: boolean): Promise<Response> {
  const p = await playerProfile(c.env.DB, c.params.publicId);
  if (!p) throw new HttpError(404, ApiErrorCode.NotFound);
  return cache ? publicJson(p) : json(p);
}

const optionalEnum = <T extends z.ZodType>(s: T) =>
  s.optional().catch(undefined);

export function register(r: Router): void {
  r.get("/papi/leaderboard/ranked", async (c) => {
    const raw = c.url.searchParams.get("page") ?? "1";
    const page = /^\d+$/.test(raw) ? Number(raw) : NaN;
    const res = await rankedLeaderboard(c.env.DB, page);
    if (!res.ok) {
      return error(
        400,
        ApiErrorCode.BadRequest,
        `Page must be between 1 and ${res.pages}`,
      );
    }
    return publicJson(res.page);
  });

  r.get("/papi/public/player/:publicId", (c) => profile(c, true));
  r.get("/papi/player/:publicId", async (c) => {
    await requireUser(c);
    return profile(c, false);
  });

  r.get("/papi/public/player/:publicId/games", async (c) => {
    const q = c.url.searchParams;
    const res = await playerGames(c.env.DB, c.params.publicId, {
      filter: optionalEnum(PlayerGameModeFilterSchema).parse(
        q.get("filter") ?? undefined,
      ),
      type: optionalEnum(PlayerGameTypeFilterSchema).parse(
        q.get("type") ?? undefined,
      ),
      cursor: q.get("cursor") ?? undefined,
    });
    if (res === null) throw new HttpError(404, ApiErrorCode.NotFound);
    if (res === "bad_cursor") {
      throw new HttpError(400, ApiErrorCode.BadRequest, "invalid cursor");
    }
    return publicJson(res);
  });

  // The full public record from the KV archive (Stats page and replays),
  // cached for an hour: finished games never change. Without it, the D1
  // summary in the same shape (basic stats, no replay), cached only briefly:
  // the KV write races the D1 ingest when a game ends (and KV caches misses
  // for up to a minute), so a fallback served then must not hide the replay
  // for long.
  r.get("/papi/game/:id", async (c) => {
    const archived = await archivedGameResponse(
      c.env.GAME_ARCHIVE,
      c.params.id,
      c.req.headers.get("accept-encoding"),
    );
    if (archived) return archived;
    const g = await gameSummary(c.env.DB, c.params.id);
    if (!g) throw new HttpError(404, ApiErrorCode.NotFound);
    const res = json(summaryAsArchivedRecord(g));
    res.headers.set("cache-control", PUBLIC_MAX_AGE);
    return res;
  });

  // Singleplayer games never earn anything: accepted and dropped unread.
  r.post("/papi/archive_singleplayer_game", async (c) => {
    await optionalUser(c);
    return noContent();
  });

  // The client reads only the dates; the clan board itself is /public/clans/skill.
  r.get("/papi/public/clans/leaderboard", async (c) => {
    const season = await currentSeason(c.env.DB);
    return publicJson({
      start: new Date(season.startsAt).toISOString(),
      end: new Date(season.endsAt).toISOString(),
      clans: [],
    });
  });

  r.get("/papi/public/clans/skill", async (c) => {
    const mode = ClanSkillModeSchema.catch("all").parse(
      c.url.searchParams.get("mode") ?? "all",
    );
    return publicJson(await clanSkill(c.env.DB, mode));
  });
}
