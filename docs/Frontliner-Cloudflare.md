# Frontliner backend on Cloudflare Free: final design

> **Security requirements (mandatory):** every confirmed finding in
> [Frontliner-Security-Audit-1.md](Frontliner-Security-Audit-1.md) overrides
> this design where they differ (claim de-duplication, per-type socket limits
> that disconnect, room memory caps, lobby lifetime caps, guarded winner votes,
> session-bound account linking, daily per-user write caps, no prod secrets in
> `.dev.vars`). Every work package must implement and test the ones it owns.

The final design takes the best parts of design 0 ("maximum reuse") and design 1 ("Cloudflare-native"). I checked both against the code in `/Users/Mac/Documents/openfront` without changing it.

Hosting: one Worker plus Durable Objects (DOs) plus D1 plus Workers Static Assets, all on the free plan. There is no card, tunnel or VPS. The code lives in a public AGPL GitHub repo. The engine packages (`packages/engine*`) are not changed.

---

## 0. Verdict on the two designs

### Facts I re-checked in the code

- **Constructor.** `GameServer` takes `new GameServer(opts: GameServerOptions, deps: Partial<GameServerDeps> = {})` (`GameServer.ts:345`). The options are `{id, log, createdAt, gameConfig, creatorPersistentID?, startsAt?, publicGameType?, matchmakingTeams?, matchmakingClanTags?}` (`:151-164`). The deps are merged over `defaultGameServerDeps()` (`:354`). **Design 0's six-argument constructor is wrong.**
- **Where GameServer touches Node.**
  - It touches `ServerEnv` only inside `defaultGameServerDeps()` (`:199-210`).
  - Its value imports pull in Node-only modules:
    - `./Archive` brings in `Logger`, which brings in OpenTelemetry, dotenv and winston.
    - `./WinnerReplay` brings in `child_process`, `os`, `path` and `url`.
    - `./Gatekeeper` brings in `node:fs`, `node:path` and `node:url`.
    - `./CustomTribes` brings in `ServerEnv`.
    - It also imports `ws`, `crypto`, `winston` (the `Logger` type) and `ip-anonymize`.
  - **Design 0 calls Gatekeeper "reusable as-is", but it imports `node:fs`.**
  - All of these can be removed with a small, behaviour-preserving split (WP5 below). **Design 1's full rewrite of GameServer (2,540 lines) is not needed.**
- **Turn encoding.** `endTurn` (`:1604-1637`) encodes the turn **once** and sends the same bytes to every active client. It checks both `WebSocket.OPEN` (static) and `c.ws.OPEN` (instance), so the ws shim must provide both.
- **ws API surface used.** `send`, `close`, `readyState`, static and instance `OPEN`, `on("message"|"close"|"error")` and `removeAllListeners([evt])` (`SocketIngress.ts:59-79`, `Roster.ts:80`, `GameServer.ts:722`).
- **MapPlaylist** imports `./Logger` (OpenTelemetry) and `./MapLandTiles`, which calls `readMapFile` on the filesystem. **Design 0 reused it unchanged, which would fail.** Design 1 is right: inject the land tiles as precomputed JSON.
- **Shell page.** `RenderHtml` uses `ejs.render`, which calls `new Function`, and Workers block that. `RenderStaticIndex.ts` already renders the shell to stdout at build time. **Design 1 is right to render at build time.** A static `index.html` costs no Worker request on each page load.
- **Bootstrap.** The bootstrap now carries `cluster` and `instanceLetter` (`RenderHtml.ts:50-58`, `ClientEnv.ts:94-119`), not `numWorkers`; that is stale in both designs. With `NUM_WORKERS=1` and `INSTANCE_LETTER=a` at render time, every game routes to `/w0`.
- **Game socket URL.** The client opens `${gameWsBase}/${workerPath}` with no gameID (`Transport.ts:487-488`). Both designs are right that one line must add `?gameID=`.
- **Matchmaking socket.** The client opens `${ClientEnv.jwtIssuer()}/matchmaking/join?...mode=` and expects the frames `queue-size {count, clanCount}` and `match-assignment {gameId}` (`Matchmaking.ts:370-420`).
- **Guest tokens.** `verifyClientToken` accepts a bare UUID token **only in Dev**. Design 0's "guests play anonymously in staging" needs an explicit rule in the edge join flow (§4.5).
- **D1 limits.** On free, D1 allows **500 MB per database** (5 GB per account). Design 1 had this right.

### Scorecard

| Criterion                    | Design 0                                                                                                            | Design 1                                                                                                             | Final                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Correctness against the code | Good reuse idea; wrong ctor, Gatekeeper, MapPlaylist, numWorkers, D1 size                                           | Correct on EJS, MapPlaylist, D1 size; rewrite risks divergence (rejoin, desync, clan benching, LiveStatsVote, pause) | Reuse `GameServer` through a small split plus aliases; precomputed land tiles; build-time shell                                   |
| Free-plan fit                | Good: on-change directory updates, no alarm per tick; but the shell rendered in the Worker costs a request per page | Good; hibernating lobby phase, but that conflicts with in-memory GameServer state                                    | Virtual public lobbies (a room exists only after the first join), static shell, alarm-free tick                                   |
| Security                     | HMAC OAuth cookie (no D1 write), PKCE, family revocation; nonce = state                                             | PKCE, Origin check on cookie routes, single-row rotation with a grace window                                         | HMAC state cookie, separate nonce, PKCE, single-row rotation with grace, Origin check, in-process JWT verify, server-only economy |
| Effort                       | Medium                                                                                                              | High (GameRoom rewrite)                                                                                              | Medium                                                                                                                            |

---

## 1. Feasibility on the free plan

| Need                   | Free-plan reality                                                                                                                                                 | Decision                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client and maps        | Workers Static Assets: free and unmetered when the Worker isn't invoked. 20k files, 25 MiB per file. `static/` holds about 2,477 files and 886 MB.                | Serve `static/` as assets with SPA fallback. `world10000/map.bin` is 48 MB: **drop it in v1**. Optionally (WP6) split it into ≤24 MiB parts that `FetchGameMapLoader` concatenates. |
| R2                     | Asks for a payment method.                                                                                                                                        | **Not used.**                                                                                                                                                                       |
| API                    | Worker: 100k requests/day, **10 ms CPU** per invocation.                                                                                                          | Cheap D1 queries only. Ed25519 sign and verify is under 1 ms. No large zod parses in the Worker.                                                                                    |
| DB                     | D1: 500 MB per DB, 5M rows read/day, 100k rows written/day; atomic `batch()`; 7-day Time Travel.                                                                  | System of record. About 25 to 60 rows written per game.                                                                                                                             |
| 100 ms turns           | SQLite DOs are on free. About 100k requests/day; incoming WS messages bill 20:1, outgoing are free. 13,000 GB-s/day at 128 MB is **about 28 awake DO-hours/day**. | One `GameRoom` per game with an in-memory `setInterval(100)`. **No alarms per tick** (they would cost 36k requests per game-hour).                                                  |
| DO CPU on a timer loop | Not certain how free treats CPU from a timer that no request triggered.                                                                                           | **WP1 go/no-go spike.** Fallback F1 is below.                                                                                                                                       |
| Hibernation            | A DO with a pending `setInterval` never hibernates.                                                                                                               | `LobbyDirectory` and `Matchmaking` hibernate. A `GameRoom` stays awake only from the first join to the end.                                                                         |
| WinnerReplay           | Needs a 2 GB heap, a child process and up to 30 minutes. **Not feasible** in a DO (128 MB).                                                                       | Client consensus (the existing `WinnerVote`: winner plus stats digest, majority of unique IPs). Ranked games without consensus are verified offline in GitHub Actions (F2).         |
| Deploys                | A deploy resets DOs and drops live games.                                                                                                                         | Deploy manually from CI after `/papi/admin/live` reports zero live rooms.                                                                                                           |
| Turnstile              | Free, no card.                                                                                                                                                    | `siteverify` is called from the GameRoom's join flow.                                                                                                                               |
| Bundle                 | 3 MB gzip on free.                                                                                                                                                | Never bundle `packages/engine`. CI checks the size with `wrangler deploy --dry-run --outdir`.                                                                                       |

**Quota estimate for 10 to 50 players** (WP1 verifies these):

- **DO requests.** A player sends about 1.5 messages/s (a ping every 5 s, hashes, intents). 50 players × 3 h comes to about 810k messages, which bills as **about 40k DO requests**. Add HTTP API calls (about 5k to 10k) and DO RPCs (on change only, a few k). That is about 50% of 100k.
- **DO duration.** 8 games × 45 min is about 6 DO-hours. Directory and matchmaking hibernate.
- **D1 writes.** 50 games × about 60 rows is about 3k, plus economy actions of about 5k. Far below 100k.
- **Cost driver.** A 1 Hz room-to-directory push would cost 86k requests/day per lobby on its own. Pushes therefore happen **only on change**, and the client renders countdowns from a `startsAt` timestamp.

**Fallbacks**

- **F1, the 100 ms timer is not allowed on free:** fire a DO alarm every 500 ms and emit 5 turns per alarm. Turns are numbered, so the protocol is unchanged; only latency rises. That costs about 7.2k requests per game-hour. The last resort is Workers Paid at $5/month, with no code change.
- **F2, no server replay:**
  - `deps.replayWinner` resolves `{ok:false}` and `deps.replayPending` returns `LONE_VOTER_REPLAY_CAP`, so `settleWinner` archives with `statsAgreed = votedAgreed`.
  - Ranked games with `statsAgreed=false` store gzip turns in the room's DO SQLite and are marked `verify_state='pending'`.
  - A GitHub Actions cron (every 30 minutes) checks out `record.gitCommit`, runs the unmodified `packages/engine/src/WinnerReplay.ts` under Node, and posts the verdict.
  - Credit for those games is applied only once they are verified.

---

## 2. Topology

```
https://frontliner.<acct>.workers.dev        (one origin; custom domain later)
Worker "frontliner"  (edge/src/index.ts)
 ├─ static assets  (static-edge/, SPA fallback → prerendered index.html; no Worker invocation)
 ├─ run_worker_first: /papi/*, /api/*, /w0, /w0/*
 │   /papi/*                 → API on D1 (auth, profile, economy, clans, stats, admin, verifier)
 │   /papi/matchmaking/join  → Matchmaking DO (idFromName(mode)), hibernating
 │   /w0/lobbies (WS)        → LobbyDirectory DO (singleton), hibernating
 │   /w0?gameID=… (WS)       → GameRoom DO (idFromName(gameID)) → reused GameServer
 │   /api/create_game, /api/game/:id[/exists], /w0/api/game/:id… → GameRoom / Directory
 │   /api/health             → 200
 └─ cron */5 min             → leaderboard cache refresh, expired session cleanup
```

- **API base and issuer.** The API base and JWT issuer are both `PUBLIC_ORIGIN + "/papi"`. `/api` is already taken by game routes. Everything is on one origin, so there is no CORS and cookies are first-party.
- **Worker to API calls are function calls.** Inside the Worker, every call the Node server would make to the API over HTTP (`/users/@me`, `/join_verify`, `/cosmetics.json`, `/reserved_clan_tags`, `POST /game/:id`) is a **direct function call** into `edge/src/core/*`, injected through deps.
- **The Node server keeps working** (`npm run dev`). With `JWT_ISSUER=http://localhost:9000/papi` it calls the edge API through vite's proxy to `wrangler dev` on :8787.

---

## 3. D1 schema (`edge/migrations/000N_*.sql`, never edited after they are applied)

Conventions:

- Ids are TEXT and times are INTEGER milliseconds.
- CAPS are INTEGER, sent over the API as decimal strings where the schemas want bigint strings.
- Clan tags are stored UPPERCASE.

```sql
-- 0001_accounts.sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,                 -- dashed UUID = JWT sub (base64url of bytes) = GameRecord persistentID
  public_id TEXT NOT NULL UNIQUE,      -- 10-char base62, the only public id
  username TEXT,
  role TEXT NOT NULL DEFAULT 'user',   -- user|mod|admin|root|flagged|banned
  created_at INTEGER NOT NULL, last_login_at INTEGER, deleted_at INTEGER,
  strikes INTEGER NOT NULL DEFAULT 0,  -- wrong-vote strikes from verifier
  rl_tokens REAL NOT NULL DEFAULT 30, rl_at INTEGER NOT NULL DEFAULT 0  -- mutation token bucket
);
CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('discord','google')),
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT, display_name TEXT, avatar TEXT, discriminator TEXT,  -- email never public
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX identities_user ON identities(user_id);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- random 16B b64url (public half of cookie)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  secret_hash TEXT NOT NULL,           -- sha256(secret)
  prev_secret_hash TEXT, rotated_at INTEGER,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE join_passes (user_id TEXT NOT NULL, ip_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, ip_hash));     -- 6 h Turnstile pass

-- 0002_economy.sql
CREATE TABLE skins (id TEXT PRIMARY KEY,
  rarity TEXT NOT NULL CHECK (rarity IN ('common','rare','epic','legendary')),
  url TEXT NOT NULL, tiled INTEGER NOT NULL DEFAULT 1, ranked_only INTEGER NOT NULL DEFAULT 0,
  crate_pool TEXT CHECK (crate_pool IN ('common','rare') OR crate_pool IS NULL),
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE wallets (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  caps INTEGER NOT NULL DEFAULT 0 CHECK (caps >= 0),
  common_tickets INTEGER NOT NULL DEFAULT 0 CHECK (common_tickets >= 0),
  rare_tickets INTEGER NOT NULL DEFAULT 0 CHECK (rare_tickets >= 0));
CREATE TABLE owned_skins (user_id TEXT NOT NULL, skin_id TEXT NOT NULL REFERENCES skins(id),
  count INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL, first_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, skin_id));
CREATE TABLE equipped (user_id TEXT NOT NULL, slot TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY (user_id, slot));
CREATE TABLE seasons (id INTEGER PRIMARY KEY, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
  max_level INTEGER NOT NULL DEFAULT 50, xp_per_level INTEGER NOT NULL DEFAULT 1000,
  premium_price_caps INTEGER);         -- NULL = premium not for sale
CREATE TABLE bp_progress (user_id TEXT NOT NULL, season_id INTEGER NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0, premium INTEGER NOT NULL DEFAULT 0,
  xp_day INTEGER NOT NULL DEFAULT 0, xp_today INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, season_id));   -- level = min(max_level, floor(xp/xp_per_level))
CREATE TABLE bp_claims (user_id TEXT NOT NULL, season_id INTEGER NOT NULL,
  track TEXT NOT NULL CHECK (track IN ('free','premium')), level INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (user_id, season_id, track, level));
-- One ranked track that 1v1 and 2v2 both feed (migration 0006; ratings stay per mode).
CREATE TABLE ranked_progress (user_id TEXT PRIMARY KEY, xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0));
CREATE TABLE ranked_claims (user_id TEXT NOT NULL, level INTEGER NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (user_id, level));
CREATE TABLE crate_opens (id TEXT PRIMARY KEY,           -- client requestId (uuid) = idempotency key
  user_id TEXT NOT NULL, kind TEXT NOT NULL, roll_ppm INTEGER NOT NULL, pick INTEGER,
  result_skin TEXT, duplicate INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE INDEX crate_opens_user ON crate_opens(user_id, at);
CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
  d_caps INTEGER NOT NULL DEFAULT 0, d_common INTEGER NOT NULL DEFAULT 0, d_rare INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL, ref TEXT NOT NULL, at INTEGER NOT NULL);
CREATE UNIQUE INDEX ledger_once ON ledger(user_id, reason, ref);   -- every credit idempotent

-- 0003_clans.sql
CREATE TABLE clans (tag TEXT PRIMARY KEY CHECK (length(tag) BETWEEN 2 AND 5), name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', discord_url TEXT, is_open INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE clan_members (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,  -- one clan per player
  tag TEXT NOT NULL REFERENCES clans(tag) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('leader','officer','member')), joined_at INTEGER NOT NULL);
CREATE INDEX clan_members_tag ON clan_members(tag, role);
CREATE UNIQUE INDEX clan_one_leader ON clan_members(tag) WHERE role = 'leader';
CREATE TABLE clan_requests (user_id TEXT NOT NULL, tag TEXT NOT NULL REFERENCES clans(tag) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, PRIMARY KEY (user_id, tag));
CREATE TABLE clan_bans (tag TEXT NOT NULL REFERENCES clans(tag) ON DELETE CASCADE, user_id TEXT NOT NULL,
  banned_by TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (tag, user_id));

-- 0004_stats.sql
CREATE TABLE games (game_id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,                -- '1v1'|'2v2'|'ffa'|'team'|'hvn'|'clanwars'|'other'
  ranked_type TEXT, map TEXT, private INTEGER NOT NULL, started_at INTEGER, duration_s INTEGER,
  human_count INTEGER NOT NULL, winner_json TEXT, stats_agreed INTEGER NOT NULL,
  git_commit TEXT NOT NULL,
  verify_state TEXT NOT NULL DEFAULT 'none',   -- none|pending|verified|rejected
  applied INTEGER NOT NULL DEFAULT 0, ingested_at INTEGER NOT NULL);
CREATE INDEX games_pending ON games(verify_state) WHERE verify_state = 'pending';
CREATE TABLE game_players (game_id TEXT NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL, user_id TEXT, username TEXT NOT NULL, clan_tag TEXT, team INTEGER,
  won INTEGER NOT NULL, ip_group TEXT,  -- salted hash of /24, never returned
  PRIMARY KEY (game_id, client_id));
CREATE INDEX game_players_user ON game_players(user_id, game_id);
CREATE INDEX game_players_clan ON game_players(clan_tag, game_id) WHERE clan_tag IS NOT NULL;
CREATE TABLE player_stats (user_id TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('1v1','2v2','ffa')),
  wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0,
  elo REAL NOT NULL DEFAULT 1000, peak_elo REAL NOT NULL DEFAULT 1000, last_game_at INTEGER,
  PRIMARY KEY (user_id, mode));
CREATE INDEX player_stats_board ON player_stats(mode, elo DESC);
CREATE TABLE clan_stats (tag TEXT NOT NULL, user_id TEXT NOT NULL, mode TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tag, user_id, mode));
CREATE TABLE board_cache (key TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);  -- cron-filled
```

**Seed** (`edge/seed/0001_catalog.sql`, `INSERT OR REPLACE`, can be rerun):

- It is generated by `scripts/frontliner/genSeed.ts` from `packages/shared/src/FrontlinerCatalog.ts`.
- It inserts every skin and season 1.

**GameRoom DO SQLite** (private to each room):

- `meta(k,v)` holds the room's create params.
- `turn_chunks(n INTEGER PRIMARY KEY, data BLOB)` holds gzip chunks of 600 turns each. It is written only for ranked games that end with `statsAgreed=false`.
- An alarm deletes it 14 days later or after the verifier reads it.

---

## 4. Auth

### 4.1 Keys

- `scripts/frontliner/genJwtKey.ts` uses jose to generate an Ed25519 keypair with a `kid`. The private JWK goes into the secret `JWT_PRIVATE_JWK`; the public JWK goes into the var `JWT_PUBLIC_JWK`.
- `GET /papi/.well-known/jwks.json` returns `{keys:[current, previous?]}` with the current key first, because Node's `ServerEnv.jwkPublicKey` uses `keys[0]` and caches it until restart.
- **Rotation:** move the old public key to `JWT_PREVIOUS_PUBLIC_JWK` and deploy. Verifiers inside the edge try the key matching the `kid`. Drop the old key after one day.

### 4.2 Login with OAuth2 authorization code, state, PKCE and nonce

`GET /papi/auth/login/:provider?redirect_uri=` (provider is `discord` or `google`):

1. **Validate `redirect_uri`.** Its origin must exactly equal `PUBLIC_ORIGIN`, or `http://localhost:9000` when `GAME_ENV=dev`. Otherwise use `PUBLIC_ORIGIN/`.
2. **Generate secrets.** `state` and `verifier` (PKCE) are random 32 bytes each; `challenge = b64url(sha256(verifier))`; Google also gets `nonce` (random, **separate from state**).
3. **Set the state cookie.** `fl_oauth = b64url(json{state, verifier, nonce, redirect_uri, provider, link_uid?, exp: now+600s}) + "." + HMAC-SHA256(COOKIE_SECRET)`.
   - Attributes: `HttpOnly; Secure; SameSite=Lax; Path=/papi/auth/callback; Max-Age=600`.
   - The cookie is stateless, so there is no D1 write.
4. **Redirect (302) to the provider.**
   - Discord: `https://discord.com/oauth2/authorize?response_type=code&client_id=…&scope=identify&redirect_uri=<PUBLIC_ORIGIN>/papi/auth/callback/discord&state=…&code_challenge=…&code_challenge_method=S256&prompt=none`
   - Google: `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=…&scope=openid%20email%20profile&redirect_uri=…/callback/google&state=…&nonce=…&code_challenge=…&code_challenge_method=S256`

`GET /papi/auth/callback/:provider`:

1. **Check the request.**
   - `error=access_denied` → 302 to `redirect_uri#login=cancel`.
   - Verify the cookie's HMAC, its expiry, that its provider matches, and that `state` equals the query's state (constant-time compare).
   - Clear the cookie.
2. **Exchange the code** (form POST with `client_id`, `client_secret`, `code_verifier`, `redirect_uri`).
   - Discord: `POST https://discord.com/api/oauth2/token`, then `GET https://discord.com/api/users/@me`, which gives `{id, username, global_name, avatar, discriminator}`.
   - Google: `POST https://oauth2.googleapis.com/token`, then verify `id_token` with jose `createRemoteJWKSet("https://www.googleapis.com/oauth2/v3/certs")` (module-scope cache). Check `iss ∈ {https://accounts.google.com, accounts.google.com}`, `aud = GOOGLE_CLIENT_ID`, the `nonce`, and `exp`. Use `sub` as the id; store `email` only if `email_verified`.
   - If Discord rejects the PKCE parameters, drop them for Discord only. State plus the client secret still protect the flow.
3. **Upsert the account** by `identities(provider, provider_user_id)`.
   - **Link flow** (`link_uid` set): if the identity belongs to another user → `#link=error`; otherwise insert it for `link_uid` → `#link=<provider>`.
   - **New user:** one `batch()` inserts `users` (UUID v4 plus `public_id`), `identities`, `wallets` and `bp_progress` (current season).
   - **No merging by email.** `role='banned'` → `#login=error`. `deleted_at` set → `#login=deleted`.
4. **Create the session.** Insert `sessions{id, secret_hash}` and set `fl_rt=<id>.<secret>` with `HttpOnly; Secure; SameSite=Lax; Path=/papi/auth; Max-Age=2592000`. Drop `Secure` only when `GAME_ENV=dev` on http.
5. **Redirect (302)** to `redirect_uri`. Any failure goes to `redirect_uri#login=error`.

Linking: `GET /papi/auth/link/:provider?redirect_uri=` (Bearer) returns `{url}`, where `url` is `/papi/auth/login/:provider?...&link=<HMAC token(uid, 5 min)>`.

### 4.3 Refresh, logout and CSRF

**`POST /papi/auth/refresh`**

- Requests must carry an `Origin` equal to `PUBLIC_ORIGIN` (or the dev origin). Otherwise return 403. This applies to every cookie route.
- Parse `fl_rt` as `id.secret` and load the session.
  - Missing or expired → 401 and clear the cookie.
  - `sha256(secret) == secret_hash` → rotate: `prev = secret_hash`, store the new secret hash, set `rotated_at = now`, set the new cookie.
  - `sha256(secret) == prev_secret_hash` and `now - rotated_at < 30 s` → issue a JWT **without** Set-Cookie (two tabs refreshing in parallel).
  - Any other mismatch is treated as theft: delete the session and return 401.
- Users with `role='banned'` or `deleted_at` set get 401.
- Response: `{jwt, expiresIn: 900}`. This is the field `Auth.ts:787-792` reads (`RefreshResponseSchema {token}` is stale and unused).

**JWT** (EdDSA, `kid` header), matching `TokenPayloadSchema`:

```
{ jti: uuid, sub: uuidToBase64url(user.id), iat, exp: iat+900,
  iss: PUBLIC_ORIGIN + "/papi", aud: DOMAIN, role: user.role, provider: session.provider }
```

**`POST /papi/auth/logout`** deletes the session. **`POST /papi/auth/revoke`** deletes all of the user's sessions. Both return 204 and clear the cookie.

**Not supported (404):** Steam, Apple, magic link, `/auth/google` (Android), `/auth/login/token`. The client hides their buttons.

### 4.4 Rules for issuer and audience (must match on all three sides)

- **Client.** `getApiBase()` returns `location.origin + "/papi"` when the build-time flag `FRONTLINER_API=1` is set (WP6). `Auth.ts:643` checks `iss === getApiBase()`. `ClientEnv.jwtIssuer()` returns the same value, so matchmaking goes to `/papi/matchmaking/join`.
- **Edge.** `iss = PUBLIC_ORIGIN + "/papi"` and `aud = DOMAIN`, where `DOMAIN` is the bare host, e.g. `frontliner.acct.workers.dev`.
- **Node dev server.** WP5 adds a `JWT_ISSUER` env override to `ServerEnv.jwtIssuer()`. It is unset by default, so upstream behaviour is unchanged.

### 4.5 Token check on game join (in the GameRoom, no network)

- **Token is a JWT.** Verify it with `jwtVerify` against `JWT_PUBLIC_JWK` (and the previous key), `algorithms:["EdDSA"]`, `issuer`, `audience`. Then:
  - `persistentId = base64urlToUuid(sub)`.
  - Reject `role='banned'` with `CloseCode.Banned`.
  - Build userMe from D1 with `buildUserMe`, in-process. This gives flares, clans, publicId and friends (`[]`).
  - Mark the client **authenticated**.
- **Token is a bare UUID.**
  - In dev, it is accepted as today.
  - In staging and prod, it is accepted as an **anonymous guest** only after Turnstile `siteverify` passes. Its persistentID is **never credited**: the room passes `authedClientIds` to ingest, and only those clients get a `user_id`. That stops a guest from claiming someone else's account UUID. Guests wear no registered clan tag (`decideClanTag` with `ownedClanTags=[]`).
- **Turnstile.** Accounts holding a valid `join_passes` row (6 h, per user and IP hash) skip it, using the same `planJoinVerify` modes as today. If `siteverify` is unreachable, the join fails open, which is the current behaviour.
- **Cosmetics and clan tags.** `PrivilegeCheckerImpl` is built from the bundled catalog plus `SELECT tag FROM clans`, and cached for 3 minutes per DO.
  - A forbidden skin closes the socket with `CosmeticsForbidden`.
  - An impersonated tag is dropped.
- **Names.** `censorPlayer` runs on every join.

---

## 5. API endpoints (`/papi`, JSON)

Auth: **B** = Bearer JWT, **C** = refresh cookie with an Origin check, **–** = public, **V** = `x-verifier-key`, **A** = Bearer with role admin or root.

### 5.1 Identity and catalog

| Method and path                                             | Auth | Request → response                                                                                                                                                                |
| ----------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/.well-known/jwks.json`                                | –    | `{keys:[{kty:"OKP",crv:"Ed25519",alg:"EdDSA",kid,x}]}`                                                                                                                            |
| GET `/auth/login/:provider`, GET `/auth/callback/:provider` | –    | 302 (§4.2)                                                                                                                                                                        |
| GET `/auth/link/:provider`                                  | B    | `{url}`                                                                                                                                                                           |
| POST `/auth/refresh`                                        | C    | `{jwt, expiresIn}` / 401                                                                                                                                                          |
| POST `/auth/logout`, `/auth/revoke`                         | C    | 204                                                                                                                                                                               |
| GET `/users/@me`                                            | B    | `UserMeResponse` (below)                                                                                                                                                          |
| PATCH `/users/@me`                                          | B    | `{username}` (3 to 20 characters, censored) → `UserMeResponse`                                                                                                                    |
| DELETE `/users/@me`                                         | B    | 204. Soft delete: set `deleted_at`; delete identities, sessions and clan membership (a leader must transfer first: 409 `leader_must_transfer`); anonymize `game_players.username` |
| GET `/cosmetics.json`                                       | –    | Valid under `CosmeticsSchema`. Skins come from the catalog with `priceSoft/priceHard = null` (cannot be bought)                                                                   |
| GET `/reserved_clan_tags`                                   | –    | `string[]`: all clan tags                                                                                                                                                         |
| GET `/cluster.json`, `/map_weights`, `/custom_tribes`       | –    | 404. The client falls back to same-origin                                                                                                                                         |

`UserMeResponse` is built by `edge/src/core/userMe.ts`. A contract test parses it with `UserMeResponseSchema`.

```jsonc
{ "user": { "discord": {id, avatar, username, global_name, discriminator}?, "google": {email}? },
  "player": { "publicId", "adfree": true, "canCreatePublicLobbies": false,
    "achievements": {"singleplayerMap": []}, "friends": [], "subscription": null,
    "flares": ["skin:<id>", ...],             // owned skins → Privilege.isSkinAllowed unchanged
    "currency": {"soft": "<caps>", "hard": "0"},
    "clans": [{tag,name,role,joinedAt,memberCount}], "clanRequests": [{tag,name,createdAt}],
    "leaderboard": {"oneVone": {elo}?, "twoVtwo": {elo}?, "ffa": {elo}?},
    "username",
    "frontliner": { "season", "bp": {level,xp,premium}, "tickets": {common,rare},
                    "ranked": {"1v1": {level,xp}, "2v2": {level,xp}} } } }   // new optional field (WP1 adds .optional())
```

### 5.2 Economy

| Method and path                                         | Auth | Request → response                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/battlepass/@me`                                   | B    | `{season, level, xp, xpPerLevel, maxLevel, premium, claimed:[{track,level}], tickets:{common,rare}, caps, xpToday, xpDailyCap}`                                                                                                                                                         |
| POST `/battlepass/claim`                                | B    | `{items:[{track,level}]}` (max 100) → `{granted:{caps,commonTickets,rareTickets,skins,plutonium}, wallet}`                                                                                                                                                                              |
| POST `/battlepass/premium`                              | B    | `{}` → `wallet`; 400 `insufficient_balance`, 409 `already_premium`, 404 `not_for_sale`                                                                                                                                                                                                  |
| POST `/crates/open`                                     | B    | `{kind:"common"\|"rare", requestId:uuid}` → `{outcome:{kind:"nothing"}\|{kind:"skin",skinId,rarity,duplicate,refundCaps}, wallet}`; 409 `no_ticket`; 429. Repeating a `requestId` returns the stored result                                                                             |
| GET `/crates/odds`                                      | –    | `{common:{nothing:0.5, sameRarity:0.49, bonus:0.01, bonusSkin:"sovereign_aurum", bonusRarity:"epic", pool:[…], observed:{opens,nothing,bonus,skin}}, rare:{… bonusSkin:"inferno_vanguard", bonusRarity:"legendary" …}, duplicateRefund:{common,rare,epic,legendary}}`                   |
| GET `/crates/history?limit=50`                          | B    | the caller's recent opens                                                                                                                                                                                                                                                               |
| GET `/ranked/progress/@me`                              | B    | `{level,xp,claimed:[]}` (one track for 1v1 and 2v2)                                                                                                                                                                                                                                     |
| POST `/ranked/claim`                                    | B    | `{levels:number[]}` → `{granted:{caps,skins,plutonium}, wallet}`                                                                                                                                                                                                                        |
| GET `/store`                                            | –    | today's rotation `{day, startsAt, endsAt, offers:[{skinId, rarity, plutonium, caps\|null}]}` (6 offers, same for everyone, new at 00:00 UTC)                                                                                                                                            |
| POST `/store/purchase`                                  | B    | `{skinId, currency:"plutonium"\|"caps", price, requestId:uuid}` → `{skinId, currency, price, wallet}`; 409 `not_in_rotation` / `price_mismatch` / `already_owned`, 400 `insufficient_balance`, 429 `daily_limit`. Repeating a `requestId` returns the recorded purchase                 |
| PUT `/users/@me/equipped`                               | B    | `{skin?:string\|null, pattern?:string\|null}` → 204; 403 if not owned. Optional; the join check enforces ownership anyway                                                                                                                                                               |
| GET `/users/@me/xp/:gameId`                             | B    | `GameXpResponseSchema` shape with `pendingVerification`                                                                                                                                                                                                                                 |
| POST `/admin/grant`                                     | A    | `{publicId, caps?, plutonium?, tickets?:{common?,rare?}, skin?, xp?, rankedXp?, note?, requestId?}`; ledger `reason='admin'` (ref = `requestId`, so a retry applies once and answers `applied: false`; `ledger.note`, `ledger.actor` record why and who). Replaces the dev "host tools" |
| `/shop/*`, `/rewards/*`, `/payments/*`, `/store/events` |      | 404                                                                                                                                                                                                                                                                                     |

### 5.3 Clans (paths are exactly what `src/client/ClanApi.ts` calls, plus create)

| Method and path                                                                                              | Auth                 | Notes                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| POST `/clans` **(new)**                                                                                      | B                    | `{tag,name,description,isOpen}` → `ClanInfo`. 409 `tag_taken`, `already_in_clan`; 400 validation; at most 1 create per user per day                                                                                      |
| GET `/clans`                                                                                                 | opt                  | `page, limit≤50, search≥2, sortField, sortOrder, open` → `ClanBrowseResponse`. `random`, `winScore` and `softBalance` fall back to newest                                                                                |
| GET `/clans/:tag`, GET `/public/clan/:TAG/exists`                                                            | opt / –              | `ClanInfo` / 200 or 404                                                                                                                                                                                                  |
| PATCH `/clans/:tag`                                                                                          | leader/officer       | `{name?,description?,discordUrl?,isOpen?}`. `discordUrl` must match `^https://discord\.gg/[A-Za-z0-9-]{2,32}$`, otherwise 400 `{code:"discord_invalid"}`                                                                 |
| DELETE `/clans/:tag`                                                                                         | leader               |                                                                                                                                                                                                                          |
| GET `/clans/:tag/members`                                                                                    | member               | `ClanMembersResponse`. `stats` come from `clan_stats`; `pendingRequests` is included only for managers                                                                                                                   |
| POST `/clans/:tag/join`                                                                                      | B                    | `{status:"joined"\|"requested"}`; 409 (message contains "request" when one is pending); 403 `{code:"BANNED",reason}`; 429                                                                                                |
| POST `/clans/:tag/leave`                                                                                     | member               | the leader gets 409                                                                                                                                                                                                      |
| POST `/clans/:tag/{kick,promote,demote,transfer,ban,unban}`                                                  | roles                | `{targetPublicId, reason?}`                                                                                                                                                                                              |
| GET `/clans/:tag/requests`, POST `/clans/:tag/requests/{approve,deny}`, POST `/clans/:tag/requests/withdraw` | managers / requester |                                                                                                                                                                                                                          |
| GET `/clans/:tag/bans`                                                                                       | managers             |                                                                                                                                                                                                                          |
| GET `/clans/:tag/games?filter&cursor`                                                                        | member               | from `game_players`; the cursor is b64 of `(ingested_at, game_id)`                                                                                                                                                       |
| donate, fund_transfers, donations, boost                                                                     |                      | 404; the client hides them                                                                                                                                                                                               |
| GET `/public/clans/leaderboard`                                                                              | –                    | `{start, end, clans:[]}` (the client uses only the dates)                                                                                                                                                                |
| GET `/public/clans/skill?mode=1v1\|2v2\|ffa\|all` **(new)**                                                  | –                    | `ClanSkillInput[]` = `[{tag,name,members:[{player,wins,games}]}]`, read from `board_cache` (cron every 5 min). The client keeps `rankClansBySkill` (median win rate; members need ≥10 games, clans need ≥3 such members) |

Clan rules are ported 1:1 from `TestClanStore.ts`:

- **Tags.** `[A-Za-z0-9]{2,5}`, case-insensitive (stored uppercase), must pass the `Censor` profanity check. Names are 2 to 35 characters trimmed; descriptions are at most 200.
- **One clan per player**, enforced by the primary key. Joining, creating or being approved deletes the player's other requests. Approving a player who meanwhile joined another clan drops the request and returns 409 `error_target_in_clan`.
- **Leadership.** The leader cannot leave. Transfer demotes the old leader to officer (the one-leader index holds because the demote and promote run in one batch, demote first).
- **Moderation.**
  - Managers are the leader and officers.
  - The leader may kick anyone except themselves; an officer may kick only plain members; nobody can kick the leader.
  - Bans may target requesters (managers only). A ban removes membership and any request. The reason is trimmed, cut to 200 characters, and stored as null when empty.
  - Only the leader can promote, demote, transfer and disband.
- **Implementation.** Each mutation is one `batch()` guarded by `WHERE EXISTS(caller has role)`. `meta.changes` maps to ok, 403 or 409.

### 5.4 Stats and leaderboards

| Method and path                                                 | Auth  | Notes                                                                                                                                                                                              |
| --------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/leaderboard/ranked?page=N`                                | –     | 50 rows per page for each of `1v1`, `2v2` and `ffa` (min 5 games for Elo ladders, min 10 for FFA), `RankedLeaderboardResponseSchema`. Past the end: 400 `{message:"Page must be between 1 and K"}` |
| GET `/leaderboard/ranked/ffa/*`, `/users/@me/ffa_rank_position` |       | 404 in v1 (the client hides the views)                                                                                                                                                             |
| GET `/public/player/:publicId`, GET `/player/:publicId`         | – / B | `PlayerProfileSchema` (stats tree from `player_stats` plus counts). Never exposes persistentID, email or ip_group                                                                                  |
| GET `/public/player/:publicId/games?filter&type&cursor`         | –     | keyset pagination                                                                                                                                                                                  |
| GET `/game/:id`                                                 | –     | summary shaped like `ArchivedAnalyticsRecord`, built from `games` plus `game_players`, with no turns and no persistentIDs                                                                          |
| POST `/archive_singleplayer_game`                               | B     | 204 and discarded. **Never** grants credit                                                                                                                                                         |

### 5.5 Game routes (not under `/papi`)

| Route                                                                    | Handler                                                                                                                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| WS `/w0?gameID=<id>`                                                     | the `GameRoom` for that id. Without `gameID`, close 1008                                                                              |
| WS `/w0/lobbies` (and `/lobbies`)                                        | `LobbyDirectory`                                                                                                                      |
| POST `/api/create_game` (private lobby)                                  | The Worker validates the body and the JWT (in dev, a UUID), mints the id with `generateGameID` (letter `a`) and calls `GameRoom.init` |
| GET `/api/game/:id`, `/api/game/:id/exists` (also with the `/w0` prefix) | `GameRoom` RPC                                                                                                                        |
| POST `/api/game/:id/{queue,boost}`                                       | 404                                                                                                                                   |
| POST `/api/singleplayer/:id/heartbeat`                                   | 200 from the Worker, no DO                                                                                                            |
| GET `/api/health`                                                        | `{ok:true}`                                                                                                                           |

### 5.6 Verifier and admin

| Method and path          | Auth | Notes                                                                                                                                                                                |
| ------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET `/verifier/pending`  | V    | `[{gameId, gitCommit}]` (max 5)                                                                                                                                                      |
| GET `/verifier/game/:id` | V    | gzip `GameRecord` streamed from the `GameRoom`'s DO SQLite                                                                                                                           |
| POST `/verifier/result`  | V    | `{gameId, winner, statsDigest}`. A match sets `verified` and applies credit (§6.1). A mismatch sets `rejected`; each wrong voter gets `strikes+1`, and at 3 strikes `role='flagged'` |
| GET `/admin/live`        | A    | live rooms (used by the deploy gate)                                                                                                                                                 |
| GET `/admin/budget`      | A    | today's counters (rooms, messages, D1 writes) kept by the directory                                                                                                                  |
| POST `/admin/season`     | A    | create the next season                                                                                                                                                               |

### 5.7 Rate limits and anti-cheat

- **Mutation token bucket** on `users.rl_tokens` (burst 30, refill 1 per 2 s). It is debited in the same batch as the mutation, using `UPDATE … WHERE min(30, rl_tokens + (now-rl_at)/2000) >= 1`. If 0 rows change, return 429.
- **Crates:** at most 1 open per 1.5 s per user (checked against the last `crate_opens.at`).
- **Per IP, in the isolate:** `/auth/*` 20/min; `/api/create_game` 10/min. Best effort.
- **Accounts:** at most 3 new users per IP hash per day. The `users` table gets a `created_ip_hash` column; the guard checks it in the insert.
- **XP and ranked credit come only from ingested multiplayer games.** There is no client XP endpoint, and the claim and open rules are idempotent.
- **Collusion:** a game in which every credited account shares one `ip_group` earns nothing.
- **Unchanged from today:** the in-memory `ClientMsgRateLimiter`, the 3-per-IP join limit (non-Dev) and the duplicate-account kick (prod) are reused as they are.

---

## 6. Server-authoritative rules

### 6.1 Ingest (`edge/src/core/ingest.ts`, called in-process by the GameRoom `archive` dep)

**Inputs:** `ingestGameRecord(db, record, {authedClientIds, ipGroupByClient, turnsKept})`.

1. **Store the game.** `INSERT INTO games … ON CONFLICT(game_id) DO NOTHING`. If no row was inserted, stop (idempotent).
   - Insert `game_players` with `user_id` = persistentID **only** for authenticated clients whose user exists.
   - `won` comes from `winner`:
     - `["player", cid]`: that cid won.
     - `["team", name, ...cids]`: the cids from `slice(2)` won.
     - `["nation", …]` or undefined: nobody won.
2. **Bucket.** `rankedType` `1v1`, `2v2` or `clanwars` → that bucket. Otherwise use the game mode: FFA → `ffa`, Team → `team`, HvN → `hvn`.
3. **Eligibility:** `eligible = stats_agreed && authed humans ≥ 2 && duration ≥ 180 s && winner defined && not all one ip_group`.
   - A ranked game with `!stats_agreed` and `turnsKept` becomes `verify_state='pending'`, with no credit yet.
   - Any other game that is not eligible is stored with no credit.
4. **Apply credit** in the same batch, then set `applied=1`. Every credit is also a `ledger` row protected by `ledger_once (user, reason, ref=gameId)`.
   - **Battle-pass XP:** 100 for playing, +150 for a win, + min(10 × minutes, 100).
     - Private lobbies earn 50%.
     - Daily cap 1,500 (`xp_day` and `xp_today` reset when the UTC day changes).
     - Level = `min(50, floor(xp/1000))`. Rewards are claimed, not granted automatically.
   - **Ranked 1v1 and 2v2**, only for games created by the server's matchmaker:
     - Elo with K=40 for the first 10 games and K=32 after; 2v2 uses the team average.
     - `player_stats` gets wins, losses, elo and peak.
     - `ranked_progress.xp` (the one track 1v1 and 2v2 share) gets +300 for a win or +100 for a loss, +50 if the game lasted at least 5 minutes.
   - **FFA and public team games:** `player_stats.ffa` gets wins and losses. The simple rating gives the winner +K·(n−1)/n and everyone else −K/n.
   - **Clan stats:** for players whose `clan_tag` equals their **current** membership, `clan_stats(tag, user, mode)` gets `games+1` and `wins+won`.

### 6.2 Reward tables (`packages/shared/src/FrontlinerRewards.ts`, pure; used by the edge and as a display copy in the client)

- **`passReward(track, level)`**, ported from `TestState.ts:41-49`:
  - `level % 25 == 0`: a rare ticket.
  - Else `level % 10 == 0`: a common ticket.
  - Else CAPS: 50 on the free track, 150 on premium.
  - Ticket count is 1 on free and 2 on premium.
- **`rankedReward(level)`**, ported from `RankedProgress.ts:44-51`:
  - 25 CAPS, or 100 on every 5th level.
  - A common skin from `RANKED_COMMON_SKINS` at levels 10 to 90.
  - `sovereign_aurum` (epic) at level 100, plus `rankedPlutonium`: 25 Plutonium every 25 levels.
  - Max level 100, 1,000 XP per level.
- **`rollCrateOutcome(kind, rollPpm, pickInt)`**:
  - `rollPpm` is uniform in [0, 1,000,000), from `crypto.getRandomValues` with rejection sampling.
  - Below 500,000: nothing.
  - Below 510,000: the crate's bonus skin, `sovereign_aurum` (epic) from a common crate, `inferno_vanguard` (legendary) from a rare crate.
  - Otherwise `pool[pickInt % pool.length]`, also rejection-sampled, from the crate's **own-rarity pool, excluding ranked-only skins**.
  - The odds page states this rule.
- **Duplicates:** `count+1`, plus a refund of **25 CAPS (common) or 100 CAPS (rare, epic and legendary)**. These are owner-tunable constants.
- **Plutonium** (migration 0012, earn-only): `passPlutonium(track, level)` on top of a few levels' CAPS, `rankedPlutonium(level)`, and admin grants. The daily store (`FrontlinerStore.ts`) sells skins for it. Numbers: `edge/README.md` §5b.
- **Premium pass:** `seasons.premium_price_caps`. The default for season 1 is NULL, so premium is not for sale and admins grant it. This is an owner decision.

### 6.3 Claim handler

1. Validate each item: `level ≤ derived level`, and premium items need `premium`.
2. In one batch, for each item:
   - `INSERT INTO bp_claims … ON CONFLICT DO NOTHING`
   - `INSERT INTO ledger(user, d_caps, d_common, d_rare, reason='bp', ref='s1:free:10') … ON CONFLICT DO NOTHING`
   - `UPDATE wallets SET … WHERE EXISTS (SELECT 1 FROM ledger WHERE user_id=? AND reason='bp' AND ref=? AND at=?now)`
3. Return the wallet.
   A double POST credits once.

### 6.4 Crate open (one D1 batch; `requestId` is the gate)

```sql
-- JS precomputes rollPpm, pickInt, skin, duplicate?, refund (duplicate read from owned_skins just before; safe because the refund is guarded below)
INSERT INTO crate_opens(id,user_id,kind,roll_ppm,pick,result_skin,duplicate,at)
  SELECT ?id,?u,?kind,?r,?p,?skin,?dup,?now
  WHERE (SELECT CASE ?kind WHEN 'common' THEN common_tickets ELSE rare_tickets END FROM wallets WHERE user_id=?u) > 0
  ON CONFLICT(id) DO NOTHING;
INSERT INTO owned_skins(user_id,skin_id,count,source,first_at)
  SELECT ?u,?skin,1,'crate',?now WHERE ?skin IS NOT NULL
    AND EXISTS (SELECT 1 FROM crate_opens WHERE id=?id AND at=?now)
  ON CONFLICT(user_id,skin_id) DO UPDATE SET count=count+1;
INSERT INTO ledger(user_id,d_caps,d_common,d_rare,reason,ref,at)
  SELECT ?u, ?refund, -(?kind='common'), -(?kind='rare'), 'crate', ?id, ?now
  WHERE EXISTS (SELECT 1 FROM crate_opens WHERE id=?id AND at=?now);
UPDATE wallets SET caps=caps+?refund,
  common_tickets=common_tickets-(?kind='common'), rare_tickets=rare_tickets-(?kind='rare')
  WHERE user_id=?u AND EXISTS (SELECT 1 FROM crate_opens WHERE id=?id AND at=?now);
SELECT * FROM crate_opens WHERE id=?id; SELECT * FROM wallets WHERE user_id=?u;
```

- **Reading the result:**
  - A row with `at = now` means this request did the open.
  - A row with an older `at` is a replay; return the stored outcome.
  - No row means 409 `no_ticket`.
- **Guards:** the `CHECK (… >= 0)` constraints are the last guard against races; a violation rolls the whole batch back and returns 409.
- **Duplicates:** if two opens race on a duplicate, the refund is computed from a read made just before. Both opens are legitimate, so the worst case is one extra refund.
- **Client:** the client animates the returned outcome. The grant in `BattlePassLab.onCollect` is removed.

---

## 7. Game coordination on Durable Objects

### 7.1 Making src/server portable (WP5, Node behaviour unchanged)

- **Move the default deps.** `defaultGameServerDeps()` and `mintGroupToken` move to `src/server/GameServerDefaults.ts`.
  - `GameServer` then needs every dep in full (`deps: GameServerDeps`).
  - The existing callers (`GameManager.ts`, tests if any) pass `defaultGameServerDeps()`.
  - GameServer no longer imports `Archive`, `WinnerReplay` (except `LONE_VOTER_REPLAY_CAP` and the type, which move to `WinnerReplayTypes.ts`), `CustomTribes` or `ServerEnv`.
- **Split the Gatekeeper.** The `Gatekeeper`/`MatchGatekeeper` types and `noopGatekeeper`/`noopMatchGatekeeper` move to `GatekeeperTypes.ts`. `Gatekeeper.ts` re-exports them.
- **Use `import type`** for winston `Logger` in GameServer, SocketIngress, MapPlaylist and the others. A `LoggerLike` type is added.
- **MapPlaylist.**
  - `getMapLandTiles` and `MapWeights` are injected through a constructor option; the Node defaults stay.
  - The value import of `./Logger` is replaced by an injected logger, defaulting to the Node logger through a tiny `MapPlaylistNode.ts` factory.
  - `scripts/frontliner/genLandTiles.ts` writes `edge/src/generated/landTiles.json`.
- **Extract the join flow.** It moves from `Worker.ts:700-1030` into `src/server/JoinFlow.ts`, with deps `{verifyToken, getUserMe, verifyJoin, privilege, env, log, now}`. `Worker.ts` calls it.
- **Extract the lobby-list frame building** into `src/server/LobbyListWire.ts`.
- **Add the `JWT_ISSUER` override** in `ServerEnv.jwtIssuer()`.
- **Acceptance:**
  - `npm run typecheck` passes.
  - `npm run dev` lets you join and finish a 2-tab game.
  - An esbuild probe bundling `GameServer.ts`, `JoinFlow.ts` and `MapPlaylist.ts` with the edge aliases resolves no Node built-in other than `node:crypto` and `buffer`.

### 7.2 Aliases (`edge/wrangler.toml [alias]`, `compatibility_flags=["nodejs_compat"]`)

| Import                                     | Replacement                                                                                                                                                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ws`                                       | `edge/src/shim/ws.ts`. Wraps a CF `WebSocket`; static and instance `OPEN=1`, `CLOSED=3`; `send(Uint8Array\|string)`; `close(code, reason)`; `readyState`; a minimal emitter with `on/off/removeAllListeners` for `message` (delivered as a `Buffer`), `close` and `error`. |
| `winston`                                  | `edge/src/shim/winston.ts`: type exports plus a console logger with `child()`.                                                                                                                                                                                             |
| `crypto`                                   | `node:crypto` (nodejs_compat: `createHash('sha256')`, `randomBytes`).                                                                                                                                                                                                      |
| `ip-anonymize`, `obscenity`, `zod`, `jose` | bundled as they are (pure JS).                                                                                                                                                                                                                                             |

### 7.3 GameRoom DO (`edge/src/game/GameRoom.ts`, `new_sqlite_classes`)

- **`init(params)`** is an RPC from the directory, the matchmaker or `/api/create_game`. It stores `meta` and constructs:
  `new GameServer({id, log, createdAt, gameConfig, creatorPersistentID, startsAt, publicGameType, matchmakingTeams, matchmakingClanTags}, edgeDeps)`
- **`edgeDeps`:**
  - `archive`: calls `ingestGameRecord` in-process. If the game is ranked and `!statsAgreed`, it first writes the gzip turns (`CompressionStream`) to `turn_chunks`. On failure it retries via an alarm at 10, 30 and 60 s.
  - `replayWinner`: resolves `{ok:false}`.
  - `replayPending`: returns `LONE_VOTER_REPLAY_CAP`.
  - `fetchTribes`: returns `[]`.
  - `env`: returns `GAME_ENV`.
  - `turnIntervalMs`: returns 100 (F1: 500 with batching).
  - `gatekeeper`: `noopGatekeeper`.
  - `mintGroupToken`: the default.
- **WebSocket.** It uses `new WebSocketPair()` and `server.accept()`, **not** hibernation, because the in-memory GameServer must survive. The server end is wrapped in the shim and runs through `JoinFlow` with the edge deps (§4.5), then `gameServer.joinClient` or `rejoinClient`.
- **Lifecycle.** A `setInterval(1000)` replaces `GameManager.tick()`: phase checks, start, and `end()` when finished. On end it tells the directory, closes the sockets and clears the timers, then the DO idles and is evicted. If every socket has been gone for 60 s, the game is abandoned and ended.
- **Instrumentation.** `performance.now()` around `endTurn` measures tick time; p50 and p99 are logged once at game end. Nothing is logged per turn.

### 7.4 LobbyDirectory DO (singleton, hibernating, `ctx.acceptWebSocket`)

- **Scheduling.** It runs the ported `MapPlaylist` with injected land tiles and `ListingState`. It keeps **virtual** public lobbies (config plus `startsAt`) **only while at least one subscriber is connected**.
- **Room creation.** The `GameRoom` is created with `init()` on the **first join request** for a virtual lobby. The Worker asks the directory to "materialize gameID" before forwarding the socket. Idle lobbies therefore cost no DO duration.
- **Updates.** Rooms push to the directory by RPC on change only (join or leave, start, end). Subscribers get the existing lobby-list frames (`LobbyListWire`) with a `startsAt`.
- **Timers.** One alarm per scheduled start; no polling. State lives in DO SQLite, so hibernation is safe.

### 7.5 Matchmaking DO (`idFromName(mode)` for `1v1`, `2v2`, `clanwars`; hibernating)

- **Joining.** WS `/papi/matchmaking/join?mode=` carries a token in the first `join` frame; the DO verifies the JWT and requires an account.
- **Queue.** Each entry holds `{publicId, userId, elo, joinedAt}`, stored in socket attachments plus DO SQLite. It broadcasts `queue-size`.
- **Pairing.** It pairs by elo with a window that widens over the wait, on enqueue and on a 2 s alarm **only while the queue is non-empty**.
- **A match.** It mints a gameID, calls `GameRoom.init` with `allowedPublicIds`, `teams` and `clanTags` (clan wars: teams grouped by clan) and a 15 s start deadline, then sends `match-assignment {gameId}`.

---

## 8. Client changes (WP6) and moving the dev features onto real data

- **API base.** `ApiBase.ts` and `ClientEnv.jwtIssuer()` return `location.origin + "/papi"` when the build define `FRONTLINER_API` is `"1"`.
- **Game socket.** `Transport.ts:487` appends `?gameID=<id>`; the Node server ignores the query.
- **Login options.** `AccountModal.renderLoginOptions` shows only Discord and Google when the flag is set.
- **Battle pass.**
  - `isFrontlinerApi()` comes from the flag.
  - `battlepass/TestState.ts` keeps its class surface but becomes an API cache: `refresh` calls `GET /battlepass/@me`, `claim` and `openCrate` call the server, and the outcome is passed to `CrateOpening`.
  - The host tools call `/admin/grant` and are shown only to admins.
  - `battlePassLabAvailable()` becomes `Dev || isFrontlinerApi()`.
  - `BattlePassLab.onCollect` no longer grants anything.
- **Ranked.** `ranked/RankedProgress.ts` becomes the same kind of cache over `/ranked/*`.
- **Clans.**
  - `isClanTestMode()` becomes `Dev && !isFrontlinerApi()`.
  - `ClanApi.createClan` calls `POST /clans`.
  - `ClanModal` `canCreate` becomes `isClanTestMode() || isFrontlinerApi()`.
  - Donations, funds and boosts are hidden.
- **Leaderboard.** `leaderboard/SampleMode.ts` shows samples only when `Dev && !isFrontlinerApi()`. `LeaderboardClanTable` fetches `/public/clans/skill` and calls `rankClansBySkill`.
- **One catalog.** `packages/shared/src/FrontlinerCatalog.ts` (WP1) holds `{id, rarity, tiled, rankedOnly, cratePool, url}`.
  - `TestSkins.ts` re-exports from it.
  - `Skins.ts` keeps only the SVG art, keyed by id.
  - `DevTestSkins.isDevTestSkin` and `isDevLegendarySkin` become catalog lookups that are not gated on Dev. Callers: `WebGLFrameBuilder`, `PlayerColors`, `ReplayAppearance`.
- **Dev-only bypasses stay Dev-only:** `Privilege.devTestSkin` and the "always owned" branches at `Cosmetics.ts:1997/2447`.
- **Big maps.** Optional: `FetchGameMapLoader` (`packages/shared`) concatenates `map.bin` parts when the manifest marks a file as chunked, which restores `world10000`.
- **Dev proxy.** `vite.config.ts` proxies `/papi`, `/w0` and `/api` to `wrangler dev` on :8787 when `EDGE=1`.
- **Text.** New UI text goes only into `resources/lang/en.json`.

---

## 9. Hosting, deploy and backups

- **`edge/wrangler.toml`:**
  - `name="frontliner"`, `main="src/index.ts"`, `compatibility_date="2026-10-01"`, `compatibility_flags=["nodejs_compat"]`
  - `[assets] directory="../static-edge"`, `binding="ASSETS"`, `not_found_handling="single-page-application"`, `run_worker_first=["/papi/*","/api/*","/w0","/w0/*","/lobbies"]`
  - `[[d1_databases]] binding="DB"`, `database_name="frontliner"`, `migrations_dir="migrations"`
  - DO bindings for `GAME_ROOM`, `LOBBY_DIRECTORY` and `MATCHMAKING`; `[[migrations]] tag="v1"`, `new_sqlite_classes=[…]`
  - `[triggers] crons=["*/5 * * * *"]`
  - `[vars]`: `GAME_ENV`, `DOMAIN`, `PUBLIC_ORIGIN`, `GIT_COMMIT` (set by CI), `TURNSTILE_SITE_KEY`, `DISCORD_CLIENT_ID`, `GOOGLE_CLIENT_ID`, `JWT_PUBLIC_JWK`
- **Secrets** (`wrangler secret put`; locally in a gitignored `edge/.dev.vars`): `JWT_PRIVATE_JWK`, `DISCORD_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET`, `COOKIE_SECRET`, `TURNSTILE_SECRET`, `IP_HASH_SALT`, `VERIFIER_KEY`. **Nothing secret ever goes into the client bundle or the repo.**
- **Static build** (`scripts/frontliner/prepareAssets.ts`):
  1. Run `FRONTLINER_API=1 npx vite build`.
  2. Copy `static/` to `static-edge/`.
  3. Render `index.html` with the existing `renderHtmlContent`, using env `GAME_ENV`, `DOMAIN`, `TURNSTILE_SITE_KEY`, `GIT_COMMIT`, `NUM_WORKERS=1`, `INSTANCE_LETTER=a` and `CDN_BASE=""`. This avoids EJS in the Worker.
  4. Drop or chunk files over 24 MiB.
  5. Fail if there are more than 19,000 files or any file is over 25 MiB.
- **GitHub Actions:**
  - `deploy.yml` (manual `workflow_dispatch`):
    1. `npm run inst`
    2. prepareAssets
    3. Bundle-size dry run
    4. Live-games gate (`GET /papi/admin/live` with `ADMIN_TOKEN` must report 0, unless `force` is set)
    5. `wrangler d1 migrations apply DB --remote`
    6. Seed
    7. `wrangler deploy`
  - `verify.yml` (cron every 30 minutes): fetches the pending games, checks out `gitCommit` for each, runs `WinnerReplay` under Node, and posts the result.
  - `backup.yml` (nightly): `wrangler d1 export --remote`, encrypted with `age -r $BACKUP_AGE_PUBLIC_KEY`, uploaded as an artifact kept 30 days. **Never commit or upload a plain dump**; it contains emails and IP hashes.
- **Restore:** `wrangler d1 time-travel restore` (7 days), or `wrangler d1 execute --remote --file` into a fresh DB. WP7 runs a restore drill.
- **Domain:** start on `frontliner.<acct>.workers.dev`. A custom domain later means changing `DOMAIN`, `PUBLIC_ORIGIN`, the OAuth redirects and the Turnstile hostname; users sign in again.
- **AGPL:** add a "Source" link in the footer to the public repo. Do not add the missing `proprietary/` assets.

---

## 10. What the owner does by hand, step by step

Replace `<acct>` with your workers.dev subdomain throughout.

- Production base: `https://frontliner.<acct>.workers.dev`
- Dev base: `http://localhost:9000`

### 10.1 Cloudflare

1. Sign up at dash.cloudflare.com (free, no card).
2. Go to Workers & Pages and choose your **workers.dev subdomain** (`<acct>`).
3. In the repo, run:
   - `npx wrangler login`
   - `npx wrangler d1 create frontliner`, then copy the `database_id` into `edge/wrangler.toml`
4. **Turnstile:** go to Turnstile, then Add widget. Name it "Frontliner" and add the hostnames `frontliner.<acct>.workers.dev` and `localhost`, mode Managed. Copy the **site key** into `TURNSTILE_SITE_KEY` (a var) and the **secret** into `wrangler secret put TURNSTILE_SECRET`.
5. **API token** (My Profile, then API Tokens, then Create Token): use the template "Edit Cloudflare Workers" and add D1 Edit. This is the GitHub secret `CLOUDFLARE_API_TOKEN`. Also copy your Account ID into `CLOUDFLARE_ACCOUNT_ID`.

### 10.2 Discord application (login with Discord)

1. Open https://discord.com/developers/applications and click **New Application**. Name it "Frontliner" and accept the developer terms (you do this yourself).
2. Optionally, under **General Information**, set an icon and description. These are shown on the consent screen.
3. Open **OAuth2** in the left menu:
   - Copy the **Client ID** into the var `DISCORD_CLIENT_ID`.
   - Click **Reset Secret** and copy the **Client Secret** into `wrangler secret put DISCORD_CLIENT_SECRET` and into `edge/.dev.vars`. Never commit it.
   - Under **Redirects**, click "Add Redirect" for each of these and **Save Changes**:
     - `https://frontliner.<acct>.workers.dev/papi/auth/callback/discord`
     - `http://localhost:9000/papi/auth/callback/discord`
4. Leave "Public Client" **off**, because the backend is a confidential client that holds the secret.
5. The only scope used is `identify`. You do not need a bot or the URL generator.

### 10.3 Google OAuth client (login with Google)

1. Open https://console.cloud.google.com and create a project named "Frontliner".
2. Go to **APIs & Services**, then **OAuth consent screen** (now called "Google Auth Platform", then Branding / Audience / Data access):
   - **Branding:** app name "Frontliner", support email, developer contact email. Authorized domain: `workers.dev` is a public suffix and can't be verified, so leave it empty while you are on workers.dev; add your own domain later. **Skip the logo**, because uploading one triggers brand verification.
   - **Audience:** User type **External**. While the status is **Testing**, only the test users you add, up to 100, can sign in, so add your own Google account. When you are ready, click **Publish app**. With only the basic scopes (`openid`, `email`, `profile`) and no logo, Google does not require app verification.
   - **Data access:** add the scopes `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`.
3. Go to **Credentials**, then **Create credentials**, then **OAuth client ID**, with Application type **Web application** and name "Frontliner web".
   - **Authorized JavaScript origins** are optional, because the flow is server-side. You can add `https://frontliner.<acct>.workers.dev` and `http://localhost:9000`.
   - **Authorized redirect URIs**, which must match exactly:
     - `https://frontliner.<acct>.workers.dev/papi/auth/callback/google`
     - `http://localhost:9000/papi/auth/callback/google`
   - Click Create. Copy the **Client ID** into the var `GOOGLE_CLIENT_ID` and the **Client secret** into `wrangler secret put GOOGLE_CLIENT_SECRET` and `.dev.vars`.

### 10.4 Keys and secrets

1. `npx tsx scripts/frontliner/genJwtKey.ts` prints the private and public JWK. Run `wrangler secret put JWT_PRIVATE_JWK` with the private one and paste the public one into `[vars] JWT_PUBLIC_JWK`.
2. Generate random 32-byte values (`openssl rand -base64 32`) for `COOKIE_SECRET`, `IP_HASH_SALT` and `VERIFIER_KEY`, and `wrangler secret put` each one. Put the same values in `edge/.dev.vars`, and check that `.dev.vars` is in `.gitignore`.

### 10.5 GitHub

1. **Repo secrets:** `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VERIFIER_KEY`, `ADMIN_TOKEN` (see the next step) and `BACKUP_AGE_PUBLIC_KEY`. **Repo variable:** `TURNSTILE_SITE_KEY`.
2. **Backup key:** `age-keygen -o frontliner-backup.key` offline. Keep that file private and off GitHub; only the public key (`age1…`) goes into the secret.
3. **Admin:** after your first login, run
   `npx wrangler d1 execute frontliner --remote --command "UPDATE users SET role='admin' WHERE public_id='<yours>'"`
   For `ADMIN_TOKEN`, use an admin API key: a long random secret also set with `wrangler secret put ADMIN_API_KEY`. The admin routes accept either an admin JWT or this key.

### 10.6 Decisions to make (defaults in brackets)

- Guests in prod: [allowed after Turnstile, anonymous, no credit]
- Duplicate refund: [25 / 100 CAPS]
- Premium pass price: [not for sale in season 1]
- Daily XP cap: [1,500]
- Private-lobby XP: [50%]
- Drop `world10000`: [yes in v1]
- Season length: [90 days]

---

## 11. Build plan (7 work packages, disjoint file ownership)

**Order:**

1. WP1 runs first.
2. Then WP2, WP3, WP4 and WP5 run in parallel. WP5 uses only the frozen contracts from WP1.
3. WP6 starts after WP1 and can run against stubs. It needs WP2 to WP5 for end-to-end tests.
4. WP7 runs last.

### WP1: foundations, contracts, schema and go/no-go spike

- **Owns:**
  - `edge/package.json`, `edge/wrangler.toml`, `edge/tsconfig.json`, `edge/vitest.config.ts`, `edge/.gitignore`
  - `edge/src/index.ts` (router mounting `routes/*.ts`; creates each route file as a stub returning 501), `edge/src/env.ts`, `edge/src/http.ts` (`json`, `error`, `requireUser`, `requireAdmin`, `checkOrigin`, rate-limit helper)
  - `edge/src/core/contracts.ts`: frozen signatures for `verifyToken`, `buildUserMe`, `ingestGameRecord`, `privilegeFor` and the `GameRoom` / `LobbyDirectory` RPC types
  - `edge/src/core/db.ts`, `edge/migrations/*`, `edge/seed/*`, `scripts/frontliner/genSeed.ts`
  - `edge/src/spike/TickSpike.ts`
  - `packages/shared/src/FrontlinerCatalog.ts`, `FrontlinerRewards.ts`, `FrontlinerApiSchemas.ts`, and the optional `frontliner` field in `packages/shared/src/ApiSchemas.ts`
  - The root `package.json` scripts `edge:dev` and `edge:deploy`, plus the devDeps `wrangler`, `@cloudflare/workers-types` and `@cloudflare/vitest-pool-workers`
- **Accept:**
  - `wrangler dev` serves `/api/health` as `{ok:true}`.
  - Migrations apply twice cleanly; the seed inserts every catalog skin and season 1.
  - Tests cover the CHECK constraints, the one-leader index and the `ledger_once` index.
  - `FrontlinerRewards` matches the client tables at levels 1 to 100. Over 10⁶ seeded rolls the crate odds come out at 50 ± 0.2%, 1 ± 0.05% and 49 ± 0.2%.
  - **Spike on the deployed free plan:** a DO with `setInterval(100)` broadcasting about 200 B to 20 sockets for 45 minutes, with no eviction and no exceeded-CPU errors, recording `cpuTime` and the request and duration counters. A 24 MiB asset is served and `nodejs_compat` `createHash` works. **If the spike fails, write the F1 decision into `edge/README.md` before WP5 starts.**

### WP2: auth and profile

- **Owns:** `edge/src/auth/*` (oauth, discord, google, sessions, jwt, cookies), `edge/src/routes/auth.ts`, `edge/src/routes/profile.ts`, `edge/src/core/userMe.ts`, `edge/src/core/cosmeticsJson.ts`, `scripts/frontliner/genJwtKey.ts`
- **Accept:**
  - Signed JWTs parse with `TokenPayloadSchema`, and the Node `verifyClientToken` accepts them against `/papi/.well-known/jwks.json` (contract test).
  - A bad state, a tampered cookie, an expired cookie or a wrong nonce gives `#login=error`. A `redirect_uri` that is not allowlisted is replaced.
  - Rotation works; a parallel refresh inside the grace window succeeds; reuse outside it deletes the session and returns 401. A refresh with a missing or foreign `Origin` gets 403.
  - `buildUserMe` parses with `UserMeResponseSchema` for 4 fixtures, and `/cosmetics.json` parses with `CosmeticsSchema`.
  - A manual login with real Discord and Google apps on workers.dev succeeds.

### WP3: economy, stats ingest and leaderboards

- **Owns:** `edge/src/core/economy/*`, `edge/src/core/ingest.ts`, `edge/src/core/rating.ts`, `edge/src/routes/economy.ts`, `edge/src/routes/stats.ts`, `edge/src/routes/admin.ts`, `edge/src/routes/verifier.ts`, `edge/src/cron.ts`
- **Accept:**
  - A double claim POST credits once.
  - 1,000 parallel opens with 10 tickets give exactly 10 results, and the ledger sum equals the wallet.
  - The same `requestId` returns the same outcome; no ticket gives 409.
  - Ingesting the same record twice applies credit once.
  - Fixtures for 1v1, 2v2, FFA, team and nation winners give the right wins and losses.
  - Guests and unauthenticated clients get no credit; a game where everyone shares one ip_group gets no credit.
  - The daily cap holds.
  - A ranked game with `!statsAgreed` stays pending; `/verifier/result` then applies or rejects it and records strikes.
  - `/leaderboard/ranked` parses with its schema, and an out-of-bounds page gives 400.
  - `/public/clans/skill` output fed to `rankClansBySkill` matches a hand-computed median.

### WP4: clans

- **Owns:** `edge/src/core/clans.ts`, `edge/src/routes/clans.ts`, `edge/test/clans.test.ts`
- **Accept:**
  - Every rule and scenario in `TestClanStore.ts`/`TestClanApi.ts` has a passing test against D1.
  - Concurrent joins produce a single membership.
  - Responses parse with the `ClanApiSchemas` schemas, and error statuses and codes match what `ClanApi.ts` maps.
  - `/reserved_clan_tags` lists every tag.

### WP5: src/server portability and the game DOs

- **Owns:**
  - `src/server/*` (the refactor in §7.1: `GameServerDefaults.ts`, `GatekeeperTypes.ts`, `WinnerReplayTypes.ts`, `JoinFlow.ts`, `LobbyListWire.ts`, `MapPlaylist` injection, `ServerEnv` `JWT_ISSUER`)
  - `scripts/frontliner/genLandTiles.ts`, `edge/src/generated/*`
  - `edge/src/shim/*`, `edge/src/game/*`, `edge/src/lobby/*`, `edge/src/routes/game.ts`, `edge/src/routes/lobby.ts`
- **Depends on:** the WP1 contracts. It calls the WP2 and WP3 implementations through `contracts.ts`; before they land, stubs stand in.
- **Accept:**
  - `npm run typecheck` passes; the Node `npm run dev` game works end to end; the esbuild probe finds no Node built-ins (§7.1).
  - Against `wrangler dev`, 2 browsers create a private lobby and go through join, start, turns at about 100 ms, the win vote and a `games` row.
  - Rejoin after a dropped socket works; a desync is detected; a banned user is closed with `Banned`; an unowned skin is closed with `CosmeticsForbidden`; a non-member wearing a registered tag has it dropped.
  - A guest UUID is refused in staging without Turnstile and gets no credit with it.
  - p99 tick under 2 ms with 8 clients.
  - The home page lists a public lobby, and the countdown starts the game.
  - The directory hibernates with no subscribers, and creates no room before the first join.
  - Two accounts queuing 1v1 are matched into a room with `rankedType=1v1`.

### WP6: client integration

- **Owns:**
  - `src/client/ApiBase.ts`, `src/client/ClientEnv.ts`, `src/client/Transport.ts` (only the `?gameID=` append), `src/client/AccountModal.ts`
  - `src/client/FrontlinerApi.ts`, `src/client/battlepass/*`, `src/client/ranked/*`, `src/client/clans/test/ClanTestMode.ts`, `src/client/ClanApi.ts` (createClan), `src/client/ClanModal.ts`
  - `src/client/leaderboard/SampleMode.ts`, `src/client/components/leaderboard/LeaderboardClanTable.ts`
  - The catalog-driven render checks in `WebGLFrameBuilder.ts`, `view/PlayerColors.ts` and `replay/ReplayAppearance.ts`
  - `packages/shared/src/TestSkins.ts`, `packages/shared/src/FetchGameMapLoader.ts` (optional chunking)
  - `vite.config.ts` (the `FRONTLINER_API` define and the `EDGE=1` proxy), `resources/lang/en.json` (new keys only)
- **Accept:**
  - With the flag set, every API call goes to `origin/papi`, and the token's `iss` check passes.
  - Only Discord and Google are shown.
  - A reload keeps level, tickets, CAPS and skins. Opening a crate in two tabs with one ticket gives one success and one `no_ticket`.
  - Clan create, join, approve and kick work against D1. The leaderboards show real data.
  - Without the flag, the existing behaviour (dev test features) is unchanged.

### WP7: assets, CI, backups and the offline verifier

- **Owns:** `scripts/frontliner/prepareAssets.ts`, `scripts/frontliner/verifyReplays.ts` (Node; imports `packages/engine/src/WinnerReplay.ts` read-only), `.github/workflows/{deploy,verify,backup}.yml`, `edge/README.md` (the runbook, including §10)
- **Accept:**
  - prepareAssets produces a prerendered `index.html` carrying the bootstrap, and fails on files over 25 MiB.
  - The deployed site serves assets without invoking the Worker (the dashboard request count confirms it).
  - The deploy workflow refuses while games are live.
  - The backup produces an age-encrypted artifact, and a restore into a scratch D1 works.
  - The verifier turns a seeded pending game into `verified`, and a tampered one into `rejected`.

---

## 12. Risks

1. **The 100 ms DO timer on free is unverified.** It is gated by the WP1 spike; the fallback is F1, then $5/month.
2. **Deploys drop live games.** Mitigated by manual deploys behind the live-games gate.
3. **Lone-voter ranked games**, where the loser quits, are credited only after the GitHub Actions verifier runs, which can take an hour or more. The UI shows "pending verification".
4. **Quotas are global.** About 50 players for 3 hours uses about 50% of the DO request budget. `/papi/admin/budget` stops new public lobbies at 80%.
5. **Google's unpublished limit.** While Google sign-in is in Testing status it is limited to 100 test users; publish it with basic scopes and no logo.
6. **Public anti-cheat rules.** The AGPL repo exposes them, but every rule is enforced on the server.
7. **Touching src/server.** WP5 changes it, and can conflict with upstream merges. The changes are kept to splits and injections, and Node behaviour is unchanged.
