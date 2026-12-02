// GET /users/@me, built from D1 in one batch of reads (§5.1). The GameRoom
// calls it in-process at join (§4.5), so it must stay cheap: 12 indexed
// SELECTs, one round trip.

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { FRIENDS_MAX } from "@openfront/shared/friends/FriendsSchemas";
import { SEASONS, skinFlare } from "@openfront/shared/FrontlinerCatalog";
import { ownedExtraFlares } from "@openfront/shared/FrontlinerCosmetics";
import {
  levelForXp,
  passMaxLevel,
  RANKED_MAX_LEVEL,
  RANKED_XP_PER_LEVEL,
  xpIntoLevel,
} from "@openfront/shared/FrontlinerRewards";
import type { BuildUserMe } from "./contracts";
import type {
  AccountVerificationRow,
  ClanMemberRow,
  IdentityRow,
  PlayerStatsRow,
  RankedProgressRow,
  SeasonRow,
  UserRow,
  WalletRow,
} from "./db";
import { LedgerReason } from "./economy/common";
import { WELCOME_BONUS_REF } from "./economy/welcome";
import { verificationJson } from "./verification";

type ClanJoin = Pick<ClanMemberRow, "tag" | "role" | "joined_at"> & {
  name: string;
  member_count: number;
};
type RequestJoin = { tag: string; name: string; created_at: number };
type SeasonJoin = SeasonRow & {
  bp_xp: number | null;
  bp_premium: number | null;
};

const iso = (ms: number) => new Date(ms).toISOString();

export const buildUserMe: BuildUserMe = async (db, userId, opts = {}) => {
  const now = opts.now ?? Date.now();
  const q = (sql: string, ...params: unknown[]) =>
    db.prepare(sql).bind(...params);
  const [
    users,
    identities,
    skins,
    wallets,
    clans,
    requests,
    stats,
    ranked,
    seasons,
    verifications,
    welcomes,
    friendRows,
  ] = await db.batch([
    q(`SELECT * FROM users WHERE id = ?`, userId),
    q(`SELECT * FROM identities WHERE user_id = ? ORDER BY linked_at`, userId),
    q(
      `SELECT skin_id FROM owned_skins WHERE user_id = ? ORDER BY first_at, skin_id`,
      userId,
    ),
    q(`SELECT * FROM wallets WHERE user_id = ?`, userId),
    q(
      `SELECT m.tag, m.role, m.joined_at, c.name,
              (SELECT count(*) FROM clan_members x WHERE x.tag = m.tag) AS member_count
         FROM clan_members m JOIN clans c ON c.tag = m.tag
        WHERE m.user_id = ?`,
      userId,
    ),
    q(
      `SELECT r.tag, r.created_at, c.name
         FROM clan_requests r JOIN clans c ON c.tag = r.tag
        WHERE r.user_id = ? ORDER BY r.created_at`,
      userId,
    ),
    q(`SELECT * FROM player_stats WHERE user_id = ?`, userId),
    q(`SELECT * FROM ranked_progress WHERE user_id = ?`, userId),
    // The current season (as db.currentSeason picks it) and the user's pass.
    q(
      `SELECT s.*, b.xp AS bp_xp, b.premium AS bp_premium
         FROM seasons s
         LEFT JOIN bp_progress b ON b.season_id = s.id AND b.user_id = ?1
        ORDER BY (s.starts_at <= ?2) DESC,
                 CASE WHEN s.starts_at <= ?2 THEN s.starts_at END DESC,
                 s.id DESC
        LIMIT 1`,
      userId,
      now,
    ),
    q(`SELECT * FROM account_verification WHERE user_id = ?`, userId),
    q(
      `SELECT d_caps, at FROM ledger WHERE user_id = ? AND reason = '${LedgerReason.WelcomeBonus}' AND ref = '${WELCOME_BONUS_REF}'`,
      userId,
    ),
    // Accepted friends' publicIds (routes/friends.ts): they feed
    // gameStartInfo.players[].friends, which biases team assignment.
    q(
      `SELECT u.public_id FROM friendships f
         JOIN users u ON u.id = f.friend_id AND u.deleted_at IS NULL
        WHERE f.user_id = ? ORDER BY f.created_at LIMIT ${FRIENDS_MAX}`,
      userId,
    ),
  ]);

  const user = users.results[0] as UserRow | undefined;
  if (!user || user.deleted_at !== null) return null;

  const ids = identities.results as unknown as IdentityRow[];
  const discord = ids.find((i) => i.provider === "discord");
  const google = ids.find((i) => i.provider === "google");
  const crazygames = ids.find((i) => i.provider === "crazygames");
  const wallet = wallets.results[0] as WalletRow | undefined;
  const welcome = welcomes.results[0] as
    | { d_caps: number; at: number }
    | undefined;

  const elo = new Map(
    (stats.results as unknown as PlayerStatsRow[]).map((s) => [
      s.mode,
      Math.round(s.elo),
    ]),
  );
  const leaderboard: NonNullable<UserMeResponse["player"]["leaderboard"]> = {};
  if (elo.has("1v1")) leaderboard.oneVone = { elo: elo.get("1v1") };
  if (elo.has("2v2")) leaderboard.twoVtwo = { elo: elo.get("2v2") };
  if (elo.has("ffa")) leaderboard.ffa = { elo: elo.get("ffa") };

  const rankedXp =
    (ranked.results[0] as unknown as RankedProgressRow | undefined)?.xp ?? 0;
  const rankedTrack = {
    level: levelForXp(rankedXp, RANKED_XP_PER_LEVEL, RANKED_MAX_LEVEL),
    xp: xpIntoLevel(rankedXp, RANKED_XP_PER_LEVEL, RANKED_MAX_LEVEL),
  };

  const seasonRow = seasons.results[0] as SeasonJoin | undefined;
  const fallback = SEASONS[SEASONS.length - 1];
  const season = {
    id: seasonRow?.id ?? fallback.id,
    maxLevel: passMaxLevel(seasonRow?.max_level ?? fallback.maxLevel),
    xpPerLevel: seasonRow?.xp_per_level ?? fallback.xpPerLevel,
  };
  const bpXp = seasonRow?.bp_xp ?? 0;
  const bpLevel = levelForXp(bpXp, season.xpPerLevel, season.maxLevel);
  const bpPremium = seasonRow?.bp_premium === 1;

  const verification = verificationJson(
    (verifications.results[0] as AccountVerificationRow | undefined) ?? null,
    discord?.provider_user_id ?? null,
    user.role,
    now,
  );

  const me: UserMeResponse = {
    user: {
      ...(discord
        ? {
            discord: {
              id: discord.provider_user_id,
              avatar: discord.avatar,
              username: discord.display_name ?? "",
              global_name: null,
              discriminator: discord.discriminator ?? "0",
            },
          }
        : {}),
      ...(google ? { google: { email: google.email ?? "" } } : {}),
      ...(crazygames
        ? {
            crazygames: {
              username: crazygames.display_name ?? "",
              avatar: crazygames.avatar,
            },
          }
        : {}),
    },
    ...(user.role === "banned"
      ? { ban: { category: "banned", reason: null, expiresAt: null } }
      : {}),
    steamLicence: false,
    steamLicenceSince: null,
    noticesSeen: [],
    pendingMessages: [],
    player: {
      publicId: user.public_id,
      adfree: true,
      canCreatePublicLobbies: false,
      trustTier: verification.verified ? "trusted" : "untrusted",
      verification,
      username: user.username,
      flares: [
        ...(skins.results as Array<{ skin_id: string }>).map((s) =>
          skinFlare(s.skin_id),
        ),
        // The prototype flags, crowns and effects this progress unlocks
        // (derived, never stored: FrontlinerCosmetics.ts).
        ...ownedExtraFlares({
          passLevel: bpLevel,
          passPremium: bpPremium,
          rankedLevel: rankedTrack.level,
          // Exclusive items come with an owned skin (the Beta crown).
          ownedSkins: (skins.results as Array<{ skin_id: string }>).map(
            (s) => s.skin_id,
          ),
        }),
      ],
      achievements: { singleplayerMap: [], player: [] },
      leaderboard,
      // soft = CAPS, hard = Plutonium (earn-only; migration 0012).
      currency: { soft: wallet?.caps ?? 0, hard: wallet?.plutonium ?? 0 },
      clans: (clans.results as unknown as ClanJoin[]).map((c) => ({
        tag: c.tag,
        name: c.name,
        role: c.role,
        joinedAt: iso(c.joined_at),
        memberCount: Math.max(1, c.member_count),
      })),
      clanRequests: (requests.results as unknown as RequestJoin[]).map((r) => ({
        tag: r.tag,
        name: r.name,
        createdAt: iso(r.created_at),
      })),
      friends: (friendRows.results as { public_id: string }[]).map(
        (f) => f.public_id,
      ),
      subscription: null,
      frontliner: {
        season: season.id,
        bp: {
          level: bpLevel,
          xp: xpIntoLevel(bpXp, season.xpPerLevel, season.maxLevel),
          premium: bpPremium,
        },
        tickets: {
          common: wallet?.common_tickets ?? 0,
          rare: wallet?.rare_tickets ?? 0,
        },
        ranked: rankedTrack,
        welcomeBonus:
          welcome && welcome.d_caps > 0
            ? { caps: welcome.d_caps, at: welcome.at }
            : null,
      },
    },
  };
  return me;
};

/**
 * The JSON body of GET /users/@me. `currency` goes out as decimal strings
 * (§3: "CAPS ... sent over the API as decimal strings"); the schema coerces
 * them back to numbers.
 */
export function userMeJson(me: UserMeResponse): unknown {
  const currency = me.player.currency;
  return {
    ...me,
    player: {
      ...me.player,
      ...(currency
        ? {
            currency: {
              soft: String(currency.soft),
              hard: String(currency.hard),
            },
          }
        : {}),
    },
  };
}
