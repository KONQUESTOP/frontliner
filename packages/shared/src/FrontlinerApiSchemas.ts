// Request and response schemas for the Frontliner-only /papi endpoints
// (docs/Frontliner-Cloudflare.md §5). The endpoints that mirror the upstream
// API keep their upstream schemas (ApiSchemas.ts, ClanApiSchemas.ts,
// CosmeticSchemas.ts); only what is new lives here.
//
// Imports only zod, engine-api and the Frontliner catalog, so ApiSchemas.ts can
// import it without a cycle. Numbers are plain JSON numbers: CAPS fit easily in
// a double. (UserMeResponse.player.currency keeps the upstream bigint strings.)

import { WinnerSchema } from "@openfront/engine-api/Schemas";
import { z } from "zod";
import { CRATE_KINDS, SKIN_RARITIES } from "./FrontlinerCatalog";
import { STORE_CURRENCIES } from "./FrontlinerStore";

const Count = z.number().int().nonnegative();
const Level = z.number().int().min(1);
const RequestIdSchema = z.uuid();

export const CrateKindSchema = z.enum(CRATE_KINDS);
export const SkinRaritySchema = z.enum(SKIN_RARITIES);
export const PassTrackSchema = z.enum(["free", "premium"]);
export const RankedModeSchema = z.enum(["1v1", "2v2"]);

// --- Errors -------------------------------------------------------------------

/**
 * Every /papi error body: a machine `code` and an optional English `message`.
 * The client maps `code` to translated text; it never shows `message` raw.
 */
export const ApiErrorSchema = z.object({
  code: z.string(),
  message: z.string().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Error codes the economy and auth routes return (clans use ClanApi's). */
export const ApiErrorCode = {
  BadRequest: "bad_request",
  Unauthorized: "unauthorized",
  Forbidden: "forbidden",
  NotFound: "not_found",
  NotImplemented: "not_implemented",
  RateLimited: "rate_limited",
  InsufficientBalance: "insufficient_balance",
  AlreadyPremium: "already_premium",
  NotForSale: "not_for_sale",
  NoTicket: "no_ticket",
  NotOwned: "not_owned",
  /** Store: the skin is not in today's rotation (or the day just rolled over). */
  NotInRotation: "not_in_rotation",
  /** Store: the offer does not take this currency, or its price changed. */
  PriceMismatch: "price_mismatch",
  /** Store: the account already owns this skin. */
  AlreadyOwned: "already_owned",
  /** Store: today's purchase cap is reached. */
  DailyLimit: "daily_limit",
  LeaderMustTransfer: "leader_must_transfer",
  BadOrigin: "bad_origin",
  Internal: "internal",
} as const;
export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];

// --- Auth ---------------------------------------------------------------------

/** POST /papi/auth/refresh (read by Auth.ts as `jwt`). */
export const AuthRefreshResponseSchema = z.object({
  jwt: z.string(),
  expiresIn: z.number().int().positive(),
});
export type AuthRefreshResponse = z.infer<typeof AuthRefreshResponseSchema>;

/** GET /papi/auth/link/:provider. */
export const AuthLinkResponseSchema = z.object({ url: z.string() });

export const OAuthProviderSchema = z.enum(["discord", "google"]);
export type OAuthProvider = z.infer<typeof OAuthProviderSchema>;

/**
 * GET /papi/auth/providers (public): the sign-in providers this deployment has
 * an OAuth app for. The client shows a login button for each and no others.
 */
export const AuthProvidersResponseSchema = z.object({
  providers: z.array(OAuthProviderSchema),
});
export type AuthProvidersResponse = z.infer<typeof AuthProvidersResponseSchema>;

/** PATCH /papi/users/@me. */
export const PatchUserMeRequestSchema = z.object({
  username: z.string().trim().min(3).max(20),
});

// --- The `frontliner` block of /users/@me ---------------------------------------

export const FrontlinerUserMeSchema = z.object({
  season: z.number().int(),
  bp: z.object({ level: Level, xp: Count, premium: z.boolean() }),
  tickets: z.object({ common: Count, rare: Count }),
  /** The one ranked progression that 1v1 and 2v2 both feed. */
  ranked: z.object({ level: Level, xp: Count }),
  /**
   * The one-time welcome bonus, when this account was paid it: the CAPS and
   * when (ms). null when not (yet) paid; absent on an older API.
   */
  welcomeBonus: z
    .object({ caps: Count, at: z.number().int().nonnegative() })
    .nullable()
    .optional()
    .catch(undefined),
});
export type FrontlinerUserMe = z.infer<typeof FrontlinerUserMeSchema>;

// --- Wallet -------------------------------------------------------------------

export const WalletSchema = z.object({
  caps: Count,
  commonTickets: Count,
  rareTickets: Count,
  /** Earn-only premium currency (no real-money source). Absent before 0012. */
  plutonium: Count.default(0),
});
export type Wallet = z.infer<typeof WalletSchema>;

// --- Battle pass --------------------------------------------------------------

/**
 * GET /papi/battlepass/@me. `level` and `xp` are as the client shows them:
 * the level reached and the XP into it (levelForXp / xpIntoLevel).
 */
export const BattlePassMeResponseSchema = z.object({
  season: z.number().int(),
  level: Level,
  xp: Count,
  xpPerLevel: z.number().int().positive(),
  maxLevel: z.number().int().positive(),
  premium: z.boolean(),
  /** null: the premium pass is not for sale this season. */
  premiumPriceCaps: z.number().int().nonnegative().nullable(),
  claimed: z.array(z.object({ track: PassTrackSchema, level: Level })),
  tickets: z.object({ common: Count, rare: Count }),
  caps: Count,
  /** The wallet's Plutonium, so the pass can show it. Absent from older edges. */
  plutonium: Count.default(0),
  xpToday: Count,
  xpDailyCap: z.number().int().positive(),
});
export type BattlePassMeResponse = z.infer<typeof BattlePassMeResponseSchema>;

/** POST /papi/battlepass/claim. */
export const BattlePassClaimRequestSchema = z.object({
  items: z
    .array(z.object({ track: PassTrackSchema, level: Level }))
    .min(1)
    .max(100),
});
export type BattlePassClaimRequest = z.infer<
  typeof BattlePassClaimRequestSchema
>;

export const BattlePassClaimResponseSchema = z.object({
  granted: z.object({
    caps: Count,
    commonTickets: Count,
    rareTickets: Count,
    /**
     * Skins the claim granted (the level 3 commons, the Frontliner Pass level
     * 50 legendary).
     */
    skins: z.array(z.string()).optional(),
    /**
     * Those of `skins` the player already owned that paid their store price
     * in Plutonium (FrontlinerRewards.trackDuplicatePlutonium): the level 50
     * legendary.
     */
    duplicates: z.array(z.string()).optional(),
    /**
     * Those of `skins` the player already owned that paid the crate
     * duplicate refund in CAPS instead (FrontlinerRewards.duplicateRefund,
     * counted in `caps`): the level 3 commons. Absent from older edges.
     */
    refunded: z.array(z.string()).optional(),
    /**
     * Plutonium the claim paid: the claimed levels' (passPlutonium), any
     * earlier claimed level's still owed, and duplicate skins'.
     */
    plutonium: Count.default(0),
  }),
  wallet: WalletSchema,
});
export type BattlePassClaimResponse = z.infer<
  typeof BattlePassClaimResponseSchema
>;

/** POST /papi/battlepass/premium: body `{}`, response the wallet. */
export const BattlePassPremiumResponseSchema = WalletSchema;

// --- Crates -------------------------------------------------------------------

/** POST /papi/crates/open. `requestId` is the idempotency key. */
export const CrateOpenRequestSchema = z.object({
  kind: CrateKindSchema,
  requestId: RequestIdSchema,
});
export type CrateOpenRequest = z.infer<typeof CrateOpenRequestSchema>;

export const CrateOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("nothing") }),
  z.object({
    kind: z.literal("skin"),
    skinId: z.string(),
    rarity: SkinRaritySchema,
    duplicate: z.boolean(),
    refundCaps: Count,
  }),
]);
export type CrateOutcome = z.infer<typeof CrateOutcomeSchema>;

export const CrateOpenResponseSchema = z.object({
  outcome: CrateOutcomeSchema,
  wallet: WalletSchema,
});
export type CrateOpenResponse = z.infer<typeof CrateOpenResponseSchema>;

const CrateKindOddsSchema = z.object({
  nothing: z.number(),
  /** The crate's own-rarity pool. */
  sameRarity: z.number(),
  /** The 1% bonus band. */
  bonus: z.number(),
  /** The bonus band's skin and rarity: epic (common crate), legendary (rare). */
  bonusSkin: z.string(),
  bonusRarity: SkinRaritySchema,
  pool: z.array(z.string()),
  /** Every open of this kind ever recorded, so players can check the odds. */
  observed: z.object({
    opens: Count,
    nothing: Count,
    bonus: Count,
    skin: Count,
  }),
});

/** GET /papi/crates/odds (public). */
export const CrateOddsResponseSchema = z.object({
  common: CrateKindOddsSchema,
  rare: CrateKindOddsSchema,
  /** CAPS refunded for a duplicate, by the dropped skin's rarity. */
  duplicateRefund: z.object({
    common: Count,
    rare: Count,
    epic: Count,
    legendary: Count,
  }),
});
export type CrateOddsResponse = z.infer<typeof CrateOddsResponseSchema>;

/** GET /papi/crates/history?limit=50 (newest first). */
export const CrateHistoryResponseSchema = z.object({
  opens: z.array(
    z.object({
      requestId: z.string(),
      kind: CrateKindSchema,
      at: z.number().int(),
      outcome: CrateOutcomeSchema,
      /**
       * True on a bonus-band drop from before the epic/legendary tier swap
       * whose skin is not the crate's bonus today (a rare crate's old
       * legendary, now the epic): the drop was correct under the odds then.
       */
      preSwap: z.boolean().optional(),
    }),
  ),
});
export type CrateHistoryResponse = z.infer<typeof CrateHistoryResponseSchema>;

// --- Ranked progression -------------------------------------------------------

/**
 * GET /papi/ranked/progress/@me: the one track that 1v1 and 2v2 ranked games
 * both feed. `xp` is XP into the level, as for the pass.
 */
export const RankedProgressResponseSchema = z.object({
  level: Level,
  xp: Count,
  claimed: z.array(Level),
});
export type RankedProgressResponse = z.infer<
  typeof RankedProgressResponseSchema
>;

/** POST /papi/ranked/claim. */
export const RankedClaimRequestSchema = z.object({
  levels: z.array(Level).min(1).max(100),
});
export type RankedClaimRequest = z.infer<typeof RankedClaimRequestSchema>;

export const RankedClaimResponseSchema = z.object({
  granted: z.object({
    caps: Count,
    skins: z.array(z.string()),
    /** Those of `skins` already owned: each also paid its store price in Plutonium. */
    duplicates: z.array(z.string()).optional(),
    /**
     * Plutonium the claim paid: 25 every 25th level (including an earlier
     * claimed level still owed it) plus duplicate skins'.
     */
    plutonium: Count.default(0),
  }),
  wallet: WalletSchema,
});
export type RankedClaimResponse = z.infer<typeof RankedClaimResponseSchema>;

// --- Store --------------------------------------------------------------------

export const StoreCurrencySchema = z.enum(STORE_CURRENCIES);

export const StoreOfferSchema = z.object({
  skinId: z.string(),
  rarity: SkinRaritySchema,
  plutonium: Count,
  /** null: this offer is Plutonium only. */
  caps: Count.nullable(),
});
export type StoreOfferJson = z.infer<typeof StoreOfferSchema>;

/** GET /papi/store (public): today's rotation, the same for everyone. */
export const StoreRotationResponseSchema = z.object({
  day: z.number().int().nonnegative(),
  startsAt: z.number().int(),
  /** When the next rotation starts (UTC midnight). */
  endsAt: z.number().int(),
  offers: z.array(StoreOfferSchema),
});
export type StoreRotationResponse = z.infer<typeof StoreRotationResponseSchema>;

/**
 * POST /papi/store/purchase. `price` is what the player saw: a purchase at
 * any other price is refused (price_mismatch). `requestId` is the
 * idempotency key.
 */
export const StorePurchaseRequestSchema = z.object({
  skinId: z.string().min(1).max(64),
  currency: StoreCurrencySchema,
  price: z.number().int().positive(),
  requestId: RequestIdSchema,
});
export type StorePurchaseRequest = z.infer<typeof StorePurchaseRequestSchema>;

export const StorePurchaseResponseSchema = z.object({
  skinId: z.string(),
  currency: StoreCurrencySchema,
  price: Count,
  wallet: WalletSchema,
});
export type StorePurchaseResponse = z.infer<typeof StorePurchaseResponseSchema>;

// --- Equipment ----------------------------------------------------------------

/** PUT /papi/users/@me/equipped. null unequips; absent leaves the slot. */
export const EquipRequestSchema = z.object({
  skin: z.string().max(64).nullable().optional(),
  pattern: z.string().max(64).nullable().optional(),
});
export type EquipRequest = z.infer<typeof EquipRequestSchema>;

/** The ineligible `reason` /users/@me/xp/:gameId sends while a game awaits the verifier. */
export const PENDING_VERIFICATION_REASON = "pending_verification";

// --- Clans (new endpoints only) -------------------------------------------------

/** POST /papi/clans. Validation rules: docs/Frontliner-Cloudflare.md §5.3. */
export const ClanCreateRequestSchema = z.object({
  tag: z.string().regex(/^[A-Za-z0-9]{2,5}$/),
  name: z.string().trim().min(2).max(35),
  description: z.string().trim().max(200).default(""),
  isOpen: z.boolean().default(true),
});
export type ClanCreateRequest = z.infer<typeof ClanCreateRequestSchema>;

/** GET /papi/public/clans/skill: rankClansBySkill input (src/client/leaderboard/ClanSkill.ts). */
export const ClanSkillResponseSchema = z.array(
  z.object({
    tag: z.string(),
    name: z.string(),
    members: z.array(
      z.object({ player: z.string(), wins: Count, games: Count }),
    ),
  }),
);
export type ClanSkillResponse = z.infer<typeof ClanSkillResponseSchema>;

export const ClanSkillModeSchema = z.enum(["1v1", "2v2", "ffa", "all"]);

// --- Admin and verifier --------------------------------------------------------

/** POST /papi/admin/grant. Every grant is a ledger row with reason 'admin'. */
export const AdminGrantRequestSchema = z.object({
  publicId: z.string().min(1).max(32),
  caps: z.number().int().min(0).max(1_000_000).optional(),
  /** Plutonium, e.g. a tournament prize. Admin-only, ledgered like the rest. */
  plutonium: z.number().int().min(0).max(100_000).optional(),
  /**
   * The idempotency key: a retried grant with the same requestId (for the
   * same player) changes nothing and answers `applied: false`. Without one,
   * every call is a new grant.
   */
  requestId: RequestIdSchema.optional(),
  /** Why (ledger.note), e.g. "tournament:spring-cup:1st". */
  note: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9 _:.-]{1,80}$/)
    .optional(),
  tickets: z
    .object({
      common: z.number().int().min(0).max(1000).optional(),
      rare: z.number().int().min(0).max(1000).optional(),
    })
    .optional(),
  skin: z.string().max(64).optional(),
  /** Battle-pass XP for the current season (bypasses the daily cap). */
  xp: z.number().int().min(0).max(1_000_000).optional(),
  /** Ranked progression XP (the one track 1v1 and 2v2 share). */
  rankedXp: z
    .object({
      xp: z.number().int().min(0).max(1_000_000),
    })
    .optional(),
  /** Grants the current season's premium pass. */
  premium: z.boolean().optional(),
});
export type AdminGrantRequest = z.infer<typeof AdminGrantRequestSchema>;

/**
 * POST /papi/admin/verification/{verify,restore}: the account and an optional
 * note. Revoke uses AdminVerificationRevokeSchema (reason required).
 */
export const AdminVerificationActionSchema = z.object({
  publicId: z.string().min(1).max(32),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type AdminVerificationAction = z.infer<
  typeof AdminVerificationActionSchema
>;

/** POST /papi/admin/verification/revoke: a reason is required. */
export const AdminVerificationRevokeSchema = z.object({
  publicId: z.string().min(1).max(32),
  reason: z.string().trim().min(1).max(500),
});

/** POST /papi/admin/season: creates the next season. */
export const AdminSeasonRequestSchema = z.object({
  startsAt: z.number().int().positive(),
  endsAt: z.number().int().positive(),
  // 50 = FrontlinerRewards.BP_MAX_LEVEL: the Frontliner Pass legendary is
  // the level 50 reward, so a shorter season would leave it unreachable (and
  // the edge reads anything longer as 50: FrontlinerRewards.passMaxLevel).
  maxLevel: z.number().int().min(1).max(200).default(50),
  xpPerLevel: z.number().int().min(1).default(1000),
  premiumPriceCaps: z.number().int().min(0).nullable().default(null),
});

/** GET /papi/admin/live: the deploy gate reads `count`. */
export const AdminLiveResponseSchema = z.object({
  count: Count,
  rooms: z.array(
    z.object({
      gameId: z.string(),
      clients: Count,
      phase: z.string(),
      createdAt: z.number().int(),
    }),
  ),
});
export type AdminLiveResponse = z.infer<typeof AdminLiveResponseSchema>;

/** GET /papi/admin/budget: today's counters, kept by the LobbyDirectory. */
export const AdminBudgetResponseSchema = z.object({
  day: z.number().int(),
  roomsCreated: Count,
  roomMessages: Count,
  d1Writes: Count,
});
export type AdminBudgetResponse = z.infer<typeof AdminBudgetResponseSchema>;

/** GET /papi/verifier/pending. */
export const VerifierPendingResponseSchema = z
  .array(z.object({ gameId: z.string(), gitCommit: z.string() }))
  .max(5);

/** POST /papi/verifier/result. */
export const VerifierResultRequestSchema = z.object({
  gameId: z.string(),
  winner: WinnerSchema,
  statsDigest: z.string().max(128),
});
export type VerifierResultRequest = z.infer<typeof VerifierResultRequestSchema>;
