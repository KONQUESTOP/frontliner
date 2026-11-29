# Frontliner on Cloudflare: the runbook

This folder is Frontliner's backend on Cloudflare: one Worker that serves the
website and runs the accounts, the economy, the clans and every match
(each match is a Durable Object; the data lives in a D1 database). The
design is in `docs/Frontliner-Cloudflare.md`, and the security rules every
step below follows are in `docs/Frontliner-Security-Audit-1.md`.

- **Site:** https://frontliner.konquest.workers.dev
- **Costs:** everything here fits Cloudflare's free plan and GitHub's free plan.
- **Who does what:** the parts marked **You** need your accounts and your
  clicks (sign-ups, terms, secrets). Everything else is already automated.

Contents:

1. [What you do by hand, once](#1-what-you-do-by-hand-once)
2. [Deploying an update](#2-deploying-an-update)
3. [Backups and restoring](#3-backups-and-restoring)
4. [The replay verifier](#4-the-replay-verifier)
5. [Everyday checks and fixes](#5-everyday-checks-and-fixes)
6. [For developers](#6-for-developers)

---

## Golden rules for secrets

- A **secret** is anything that would let someone act as the site: the Discord
  client secret, the Turnstile secret, the keys below. Secrets only ever go
  into **Cloudflare** (`wrangler secret put`) or **GitHub → Settings →
  Secrets**. Never into a file in this folder, a chat, an email or a commit.
- Never copy a **production** secret into `edge/.dev.vars` on your computer.
  That file is for made-up local values only (`npm run edge:dev-vars` creates
  it). If a production secret ever lands in a file, a message or a
  screenshot, make a new one (rotate it) and replace it everywhere.
- The backup key file (`frontliner-backup.key`) lives **outside** this
  repository, for example in your password manager. Never on GitHub.
- When a command below asks you to "paste a value", it reads it from your
  keyboard; nothing is shown or saved.

---

## 1. What you do by hand, once

You need: a terminal in this repository (the folder that contains `edge/`),
and Node set up the way this project already uses it. Every command below is
run from that folder.

### 1.1 Cloudflare account — **You**

1. Sign up at https://dash.cloudflare.com (free, no card).
2. Open **Workers & Pages**. Choose your workers.dev subdomain:
   **`konquest`**. The site will then be `frontliner.konquest.workers.dev`.
3. In the terminal, log in once:
   ```
   npx wrangler login
   ```
   A browser tab opens; click **Allow**.
4. Create the database:
   ```
   npx wrangler d1 create frontliner
   ```
   It prints a `database_id`. Send that id to your developer (or paste it
   over the `database_id` line in `edge/wrangler.toml`). It is not a secret.
5. Make sure `edge/wrangler.toml` says
   `DOMAIN = "frontliner.konquest.workers.dev"` and
   `PUBLIC_ORIGIN = "https://frontliner.konquest.workers.dev"`.
   The deploy refuses to run while they still say `ACCOUNT`.

### 1.2 Turnstile (the "are you human" check) — **You**

1. Cloudflare dashboard → **Turnstile** → **Add widget**.
2. Name: `Frontliner`. Hostnames: `frontliner.konquest.workers.dev`
   (and `localhost` if you test locally). Mode: **Managed**.
3. You get two values:
   - The **site key** is public. Put it in GitHub (step 1.6) as the
     _variable_ `TURNSTILE_SITE_KEY`.
   - The **secret key** is a secret:
     ```
     npx wrangler secret put TURNSTILE_SECRET -c edge/wrangler.toml
     ```
     and paste it when asked.

### 1.3 Discord login — **You**

Discord is the only sign-in for now. (Google can be added later, see 1.7;
the Google button stays hidden until then.)

1. https://discord.com/developers/applications → your **Frontliner** app
   (its Client ID is already in `edge/wrangler.toml`).
2. **OAuth2** in the left menu:
   - **Reset Secret**, copy the **Client Secret**, then:
     ```
     npx wrangler secret put DISCORD_CLIENT_SECRET -c edge/wrangler.toml
     ```
     and paste it.
   - Under **Redirects** add exactly this and **Save Changes**:
     `https://frontliner.konquest.workers.dev/papi/auth/callback/discord`
   - Leave **Public Client** off.
3. For testing on your own computer, make a **second** Discord app
   (e.g. "Frontliner dev") with the redirect
   `http://localhost:9000/papi/auth/callback/discord`, and put _its_ id and
   secret in `edge/.dev.vars`. Never the production one (golden rules).

### 1.4 The site's own keys — **You**

Run each block once. Each one creates a random value and stores it in
Cloudflare without showing it.

1. Login tokens are signed with a key pair:
   ```
   npx tsx scripts/frontliner/genJwtKey.ts
   ```
   It prints two lines of JSON.
   - The **private** one is a secret:
     `npx wrangler secret put JWT_PRIVATE_JWK -c edge/wrangler.toml`, paste it.
   - The **public** one is not: paste it between the quotes of
     `JWT_PUBLIC_JWK = ""` in `edge/wrangler.toml` (or send it to your
     developer). Then close the terminal window so the private one is gone.
2. Two keys only Cloudflare needs:
   ```
   openssl rand -base64 32 | npx wrangler secret put COOKIE_SECRET -c edge/wrangler.toml
   openssl rand -base64 32 | npx wrangler secret put IP_HASH_SALT -c edge/wrangler.toml
   ```
3. Two keys that Cloudflare **and** GitHub need (do them one at a time):
   ```
   K=$(openssl rand -base64 32); printf %s "$K" | npx wrangler secret put VERIFIER_KEY -c edge/wrangler.toml; printf %s "$K" | pbcopy; unset K
   ```
   The key is now on your clipboard: paste it into GitHub as the secret
   `VERIFIER_KEY` (step 1.6) right away. Then the same for the admin key,
   which GitHub calls `ADMIN_TOKEN`:
   ```
   K=$(openssl rand -base64 32); printf %s "$K" | npx wrangler secret put ADMIN_API_KEY -c edge/wrangler.toml; printf %s "$K" | pbcopy; unset K
   ```
   Paste it into GitHub as `ADMIN_TOKEN`. Afterwards copy something harmless
   so the key isn't left on the clipboard.
4. Google isn't set up yet, so give its secret an empty placeholder:
   ```
   printf none | npx wrangler secret put GOOGLE_CLIENT_SECRET -c edge/wrangler.toml
   ```

Check the list (names only, never values):

```
npx wrangler secret list -c edge/wrangler.toml
```

You should see: `ADMIN_API_KEY`, `COOKIE_SECRET`, `DISCORD_CLIENT_SECRET`,
`GOOGLE_CLIENT_SECRET`, `IP_HASH_SALT`, `JWT_PRIVATE_JWK`,
`TURNSTILE_SECRET`, `VERIFIER_KEY`.

> The very first `wrangler secret put` may say the Worker doesn't exist yet
> and offer to create it: answer **yes**.

### 1.5 Backup key — **You**

Backups are locked with a key only you hold.

1. Install `age` (Mac: `brew install age`).
2. Create the key **outside** the repository:
   ```
   age-keygen -o ~/frontliner-backup.key
   ```
   It prints `Public key: age1…`. That public line goes into GitHub as the
   secret `BACKUP_AGE_PUBLIC_KEY`.
3. Move `~/frontliner-backup.key` into your password manager (as a file or
   copy its text), then delete the file. Without it no backup can be opened,
   by you or anyone else, so keep it safe.

### 1.6 GitHub settings — **You**

Repository → **Settings** → **Secrets and variables** → **Actions**.

**Secrets** (tab "Secrets"):

| Name                    | Where it comes from                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Cloudflare → My Profile → API Tokens → Create Token → template **Edit Cloudflare Workers**, then add the permission **Account · D1 · Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → right-hand side, "Account ID"                                                                      |
| `VERIFIER_KEY`          | step 1.4.3                                                                                                                                  |
| `ADMIN_TOKEN`           | step 1.4.3                                                                                                                                  |
| `BACKUP_AGE_PUBLIC_KEY` | step 1.5 (the `age1…` line)                                                                                                                 |

**Variables** (tab "Variables"):

| Name                 | Value                             |
| -------------------- | --------------------------------- |
| `TURNSTILE_SITE_KEY` | the Turnstile site key (step 1.2) |

### 1.7 Google login (later, optional) — **You**

Follow `docs/Frontliner-Cloudflare.md` §10.3, with the redirect
`https://frontliner.konquest.workers.dev/papi/auth/callback/google`. Then put
the Client ID in `GOOGLE_CLIENT_ID` in `edge/wrangler.toml`, store the secret
with `npx wrangler secret put GOOGLE_CLIENT_SECRET -c edge/wrangler.toml`,
and deploy. While `GOOGLE_CLIENT_ID` is empty the Google button is hidden.

### 1.8 First deploy and becoming admin — **You**

1. GitHub → **Actions** → **Deploy** → **Run workflow**, tick **force**
   (the first time there is no site to ask about live games), **Run**.
   It takes about 10 minutes. Green tick = the site is up.
2. Open https://frontliner.konquest.workers.dev and sign in with Discord.
3. Find your public id on your profile page, then:
   ```
   npx wrangler d1 execute frontliner --remote -c edge/wrangler.toml --command "UPDATE users SET role='admin' WHERE public_id='YOUR_PUBLIC_ID'"
   ```

### 1.9 Decisions (defaults in brackets)

Guests [allowed after Turnstile, no rewards] · duplicate refund [25 / 100
CAPS] · premium pass [not sold in season 1] · daily XP cap [1,500] ·
private-lobby XP [50%] · `world10000` map [left out: its file is too big for
Cloudflare] · season length [90 days]. Tell your developer if you want any
of these changed.

### 1.10 Later: your own domain (recommended before going big)

On `workers.dev` Cloudflare can't put its free rate-limit rule in front of
the site, so one abuser could use up the free daily quota (audit #12). With
your own domain: add it to Cloudflare, attach it to the Worker, add a WAF
rate-limit rule, set `workers_dev = false`, and change `DOMAIN`,
`PUBLIC_ORIGIN`, the Discord/Google redirects and the Turnstile hostname.
Everyone signs in again once.

---

## 2. Deploying an update

1. GitHub → **Actions** → **Deploy** → **Run workflow** → **Run** (leave
   **force** unticked).
2. The job builds the site, runs the backend tests, checks the size, then
   **asks the live site how many games are running**. A deploy restarts every
   match, so it **stops if any game is live**. Just run it again later
   (quiet hours are best). It checks once more right before it deploys.
3. Ticking **force** skips that check and drops the live games. Only for the
   first deploy or an emergency fix.

What the job does, in order: install, edge tests, build the static site
(`scripts/frontliner/prepareAssets.ts`), Worker size check, live-games
check, database migrations, catalog seed, live-games check, deploy, smoke
test (the home page must show the new commit).

**Rolling back:** Cloudflare dashboard → Workers & Pages → `frontliner` →
**Deployments** → pick the previous one → **Rollback**. (Database
migrations are not undone by this.)

---

## 3. Backups and restoring

**Automatic:** every night (03:17 UTC) the **Backup** workflow exports the
database, locks it with your `age` public key and keeps it for 30 days under
Actions → Backup → a run → **Artifacts**. Only your private key opens it.

On top of that, Cloudflare itself keeps **7 days of point-in-time history**
of the database on the free plan ("Time Travel").

### Undo a mistake from the last few days (simplest)

```
npx wrangler d1 time-travel info frontliner -c edge/wrangler.toml --timestamp 2026-12-01T10:00:00Z
npx wrangler d1 time-travel restore frontliner -c edge/wrangler.toml --timestamp 2026-12-01T10:00:00Z
```

Use a time just **before** the mistake (UTC). This overwrites the live
database, so stop and think first.

### Restore from a nightly backup

1. Download the artifact zip from the Backup run you want, unzip it: you get
   `frontliner-<date>.sql.gz.age`.
2. Put your private key back into a file **outside** the repository (from
   your password manager), e.g. `~/frontliner-backup.key`, then:
   ```
   age -d -i ~/frontliner-backup.key frontliner-<date>.sql.gz.age | gunzip > ~/frontliner-restore.sql
   ```
3. **Always restore into a scratch database first** (the drill):
   ```
   npx wrangler d1 create frontliner-restore-test
   npx wrangler d1 execute frontliner-restore-test --remote --file ~/frontliner-restore.sql
   npx wrangler d1 execute frontliner-restore-test --remote --command "SELECT count(*) FROM users"
   ```
   If the numbers look right, the backup is good. To make it live, point
   `database_id` in `edge/wrangler.toml` at the restored database (or import
   into a fresh `frontliner` database) and deploy.
4. Delete `~/frontliner-restore.sql` and the key file afterwards (they hold
   players' data), and delete the scratch database:
   `npx wrangler d1 delete frontliner-restore-test`.

Do this drill once after the first nightly backup, and again every few
months, so you know restoring works before you need it.

---

## 4. The replay verifier

Ranked games where the players' result votes didn't agree are shown to the
players as **"pending verification"** and pay nothing yet. Every 30 minutes
the **Verify replays** workflow replays them with the exact game version
they were played on and posts the result:

- **verified:** the claimed result was right, the rewards are paid.
- **rejected:** it was wrong, nothing is paid, and the accounts that voted
  for the wrong result get a strike (3 strikes = flagged).

A game that can't be replayed (for example a very old version) is rejected
without strikes. Games still pending after 14 days are settled the same way.

You don't need to do anything. If the workflow shows red several times in a
row, check that the `VERIFIER_KEY` secret in GitHub matches the one in
Cloudflare (set both again from step 1.4.3).

To run it by hand on a computer:

```
FRONTLINER_ORIGIN=https://frontliner.konquest.workers.dev VERIFIER_KEY=... npx tsx scripts/frontliner/verifyReplays.ts ci
```

(Paste the key only in your own terminal.) `verifyReplays.ts local
<record.json>` replays a saved game file with no network.

---

## 5. Everyday checks and fixes

| You want to…                | Do this                                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| See how many games are live | `curl -H "Authorization: Bearer $ADMIN_TOKEN" https://frontliner.konquest.workers.dev/papi/admin/live`     |
| See today's quota use       | the same URL with `/papi/admin/budget`; also Cloudflare dashboard → Workers & Pages → frontliner → Metrics |
| Watch live logs             | `npx wrangler tail -c edge/wrangler.toml`                                                                  |
| Check a secret is set       | `npx wrangler secret list -c edge/wrangler.toml` (names only)                                              |
| Replace a leaked secret     | create a new value as in 1.2–1.4, `wrangler secret put` it, update GitHub if it's there too, deploy        |
| Rotate the login key        | see the comment at the top of `scripts/frontliner/genJwtKey.ts`                                            |

**Free plan limits (per day, for the whole site):** about 100,000 Worker
requests, 100,000 Durable Object requests, 100,000 database writes and
about 28 match-hours. Page loads and game files don't count: they are
served straight from Cloudflare's asset storage without running the Worker.
If a limit runs out, the site stops until the daily reset (00:00 UTC). The
site stops opening new public lobbies at 80% by itself.

**Never** run `npm run dev:host` on public Wi-Fi; it exposes your local
test setup to everyone on that network.

---

## 5a. Account verification (Verified ✓)

There are three levels. A **Guest** plays without signing in (public lobbies,
no rewards). A **Member** has signed in (saved progress, battle pass, crates,
skins, joining clans, private lobbies). An account becomes **Verified ✓**
by itself when every check passes, and only Verified accounts can play
Ranked, create a clan, appear on the ladder and show the ✓ badge. The server
enforces this (matchmaking closes with 4103, `POST /papi/clans` answers 403
`not_verified`, handing a clan's leadership to an unverified member answers
403 `target_not_verified`, the ladder and the clan skill boards skip
unverified accounts); the client only shows it. Future tournament routes
must call `requireVerified` too.

The checks (`edge/src/core/verification.ts`):

1. The Discord account is at least 30 days old (worked out from the Discord id).
2. Discord says the account's email is verified.
3. At least 10 credited Frontliner games in public lobbies or matchmaking
   (private lobbies never count), at most 5 per UTC day, so it takes two days
   or more.
4. Not linked to another account: no shared device cookie, and no shared
   network (IPv4 /24, IPv6 /48) seen at sign-in, token refresh or in a game
   connection. A network only stops linking once more than 4 **Verified**
   accounts use it (a school, office or mobile carrier); unverified or
   throwaway accounts never count, so making alts can't hide a network. When
   accounts are linked, only the first one to pass auto-verifies; the others
   wait for you in the review list. A Verified account that later shares a
   device or network with an account verified before it (or with a revoked or
   banned one) goes back to review too (`linked_later`); accounts you
   verified by hand are left alone.
5. Good standing: not banned, not flagged by the replay verifier, not revoked.

An account that passes every check but has only ever signed in from a hosting
or VPN network (Cloudflare's ASN: Hurricane Electric tunnels, cloud hosts,
known VPN networks) goes to review (`network_risk`) instead of verifying.
One sign-in from a normal network clears that for good.

The checks run at sign-in, on token refresh (at most every 10 minutes per
server instance, writing nothing unless something changed) and after each
credited game, and only while an account is not settled yet. Verified, under
review and revoked are only changed by an admin (apart from the later-link
re-check). There is no Discord server membership check.

**Rollout:** the email check is read only at a Discord sign-in. Players who
were already signed in before verification shipped see a **Check now with
Discord** button in their checklist (one click, same account). The ladder and
clan boards start empty and fill as players verify; the cached boards from
before were dropped (new cache keys). The trusted-only public lobby rotation
is off (`TRUSTED_PUBLIC_EVERY = 0` in `src/server/MapPlaylist.ts`) so public
lobbies stay open to everyone; turn it back on (7) once enough players are
verified.

### Verification data we keep

| Table                  | What it holds                                                                                                                                                                                                               | How long                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `account_verification` | status, Discord's email-verified yes/no, counted games (up to 10), dates, an admin's decision, name and reason, why it is under review (a short code), and whether every sign-in came from a hosting / VPN network (yes/no) | until the account is deleted (see below) |
| `account_signals`      | salted hashes of the network group (sign-in, refresh and game connections) and of the device cookie, with first and last seen dates                                                                                         | 90 days after last seen                  |
| `verification_blocks`  | the salted hash of the Discord id of an account that was deleted while revoked, under review, banned or flagged, and which of those it was, so re-creating it goes to review                                                | kept                                     |

- **The email address is never stored or logged.** Discord's sign-in asks for
  the `email` scope only to read its `verified` yes/no; the address is dropped
  when Discord's answer is read.
- The device cookie (`fl_did`) is a random first-party id (HttpOnly, Secure,
  SameSite=Lax, 400 days, only sent to `/papi/auth`). Only its salted hash is
  stored. There is no fingerprinting.
- No IP address is stored, only the salted hash of its network group (the
  same value games already keep for the same-network rule).
- The network check reads only Cloudflare's ASN number and network name for
  the request; neither is stored, only the yes/no above.
- Deleting an account deletes its signals and its verification row, except
  for an account that is revoked, under review, banned or flagged: its salted
  signals and verification row stay until the signals age out (90 days), so
  deleting it neither clears the review nor stops it linking to alts.
- Admin answers never contain hashes, emails or IPs; a link shows only its
  kind (`device`, `network`), and the review item a `reviewReason`
  (`device`, `network`, `linked_later`, `discord_block`, `network_risk`). The
  player never sees which signal tripped.

### Admin: the review list

All routes take `Authorization: Bearer $ADMIN_API_KEY` (or an admin account's
token). `URL=https://frontliner.konquest.workers.dev`.

```bash
# Accounts waiting for a decision, oldest first, with their linked accounts
# (50 per page; pass ?cursor=<next> for the next page).
curl -H "Authorization: Bearer $ADMIN_API_KEY" $URL/papi/admin/verification/review

# One account, in any status.
curl -H "Authorization: Bearer $ADMIN_API_KEY" $URL/papi/admin/verification/<publicId>

# Verify (e.g. siblings on one PC). The reason is optional.
curl -X POST -H "Authorization: Bearer $ADMIN_API_KEY" -H "content-type: application/json" \
  -d '{"publicId":"<publicId>","reason":"siblings, separate players"}' $URL/papi/admin/verification/verify

# Revoke: a reason is required. A revoked account never re-verifies by itself.
curl -X POST -H "Authorization: Bearer $ADMIN_API_KEY" -H "content-type: application/json" \
  -d '{"publicId":"<publicId>","reason":"alt of <otherPublicId>"}' $URL/papi/admin/verification/revoke

# Restore: back to the automatic checks (runs them right away).
curl -X POST -H "Authorization: Bearer $ADMIN_API_KEY" -H "content-type: application/json" \
  -d '{"publicId":"<publicId>"}' $URL/papi/admin/verification/restore
```

Existing accounts get checked the next time they sign in or refresh. Because
the Discord sign-in now asks for `email`, Discord shows its consent screen
once more to everyone.

---

## 6. For developers

```
npm run edge:dev-vars     # writes edge/.dev.vars with LOCAL-ONLY values (gitignored)
npm run edge:db:local     # local D1: migrations + catalog seed
npm run edge:dev          # wrangler dev on :8787 (EDGE=1 npm run dev proxies /papi, /w0, /api to it)
npm run edge:test         # Workers-runtime tests
npm run edge:typecheck
```

**Static site:** `npx tsx scripts/frontliner/prepareAssets.ts` runs
`vite build` with `FRONTLINER_API=1`, copies `static/` to `static-edge/`
(gitignored), leaves out `world10000`, prerenders `index.html` with the same
EJS template and code the Node server uses (`src/server/RenderHtml.ts`), and
writes `static-edge/_headers`:

- a Content-Security-Policy: scripts only from the site itself (the inline
  bootstrap scripts are pinned by their SHA-256), Turnstile, Discord avatars
  (and Google's once `GOOGLE_CLIENT_ID` is set), the game socket on the same
  origin, the engine's Blob worker, and nothing else: no third-party
  analytics or ads load on Frontliner;
- `nosniff`, `Referrer-Policy`, `X-Frame-Options: SAMEORIGIN`,
  `Permissions-Policy`, HSTS;
- one-year immutable caching for the content-hashed `/assets/*` and
  `/_assets/*`.

It fails if any file is over 25 MiB (Cloudflare's per-file limit) or there
are 19,000 files or more (the free plan allows 20,000). `--skip-build`
reuses an existing `static/`. Values come from `edge/wrangler.toml` `[vars]`,
overridable by env (`DOMAIN`, `PUBLIC_ORIGIN`, `TURNSTILE_SITE_KEY`,
`GAME_ENV`, `GIT_COMMIT`). Without `TURNSTILE_SITE_KEY` it uses Cloudflare's
public test key and warns; the deploy workflow refuses that.

**Workflows** (`.github/workflows/`): `deploy.yml` (manual, live-games gate
in `scripts/frontliner/liveGate.sh`), `verify.yml` (every 30 min; exits after
one cheap request when nothing is pending, so it costs almost no Actions
minutes), `backup.yml` (nightly, age-encrypted, 30-day artifacts).

**Verifier:** `scripts/frontliner/verifyReplays.ts ci` polls
`/papi/verifier/pending`, replays games of the current commit in-process
(`packages/engine/src/WinnerReplay.ts`, read-only) and other commits in a
`git worktree` of that commit running that commit's own copy of the script,
then posts `/papi/verifier/result`. Unbuildable commits and replays that
throw are posted to `/papi/verifier/abandon`.
