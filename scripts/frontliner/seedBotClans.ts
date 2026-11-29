// The bot clan scenario, against the live edge API (idempotent: re-running
// skips whatever already exists).
//
//   1. the five roster bots exist (bots/identities.ts ROSTER[0..4]) and are
//      admin-verified (clan creation is a Verified feature);
//   2. clan DRFT "Driftwood Company": bot 1 leader, bot 2 joins by request
//      and is approved;
//   3. clan LNTRN "Lantern Watch": bot 3 leader, bots 4 and 5 join by
//      request and are approved, bot 4 is promoted to officer;
//   4. each bot's runner identity (bots/.state/<key>.json) wears its tag.
//
//   npx tsx scripts/frontliner/seedBotClans.ts
//
// The admin key comes from ~/.frontliner/admin_api_key and is never printed.
// FRONTLINER_ORIGIN overrides the live origin.

import fs from "node:fs";
import path from "node:path";
import {
  adminKey,
  api,
  ApiError,
  BOT_KEYS,
  type BotAccount,
  ensureBots,
  mintToken,
  ORIGIN,
} from "./botApi";
import { STATE_DIR } from "./bots/common";
import { loadIdentity } from "./bots/identities";

interface ClanPlan {
  tag: string;
  name: string;
  description: string;
  /** Indexes into the five bots: [leader, ...members]. */
  members: number[];
  officers: number[];
}

const CLANS: ClanPlan[] = [
  {
    tag: "DRFT",
    name: "Driftwood Company",
    description: "Small crew, slow pushes, long games.",
    members: [0, 1],
    officers: [],
  },
  {
    tag: "LNTRN",
    name: "Lantern Watch",
    description: "We hold the line after dark.",
    members: [2, 3, 4],
    officers: [3],
  },
];

interface PublicProfile {
  clans?: { tag: string; role: "leader" | "officer" | "member" }[];
}

async function clanOf(bot: BotAccount) {
  const p = await api<PublicProfile>(
    "GET",
    `/papi/public/player/${bot.publicId}`,
    "",
  );
  return p.clans?.[0] ?? null;
}

async function main(): Promise<void> {
  const key = adminKey();
  console.log(`origin ${ORIGIN}`);
  const bots = await ensureBots(key, BOT_KEYS);
  for (const b of bots)
    console.log(`bot ${b.key}: ${b.username} ${b.publicId}`);

  // 1. Admin-verify.
  for (const b of bots) {
    const v = await api<{ status: string }>(
      "GET",
      `/papi/admin/verification/${b.publicId}`,
      key,
    );
    if (v.status === "verified") continue;
    await api("POST", "/papi/admin/verification/verify", key, {
      publicId: b.publicId,
      reason: "bot account",
    });
    console.log(`verified ${b.username}`);
  }

  const tokens = new Map<string, string>();
  const tokenOf = async (b: BotAccount) => {
    let t = tokens.get(b.key);
    if (t === undefined) {
      t = (await mintToken(key, b.publicId)).token;
      tokens.set(b.key, t);
    }
    return t;
  };

  for (const plan of CLANS) {
    const leader = bots[plan.members[0]];
    const lt = await tokenOf(leader);

    // 2. The clan, created by its leader.
    const current = await clanOf(leader);
    if (current === null) {
      try {
        await api("POST", "/papi/clans", lt, {
          tag: plan.tag,
          name: plan.name,
          description: plan.description,
          isOpen: false,
        });
        console.log(`${leader.username} created ${plan.tag} "${plan.name}"`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          throw new Error(
            `creating ${plan.tag} refused (${e.body.slice(0, 120)}): if the tag is taken, pick another in seedBotClans.ts`,
          );
        }
        throw e;
      }
    } else if (current.tag !== plan.tag) {
      console.warn(
        `${leader.username} is already in ${current.tag}; skipping ${plan.tag}`,
      );
      continue;
    }

    // 3. Members: request, then the leader approves.
    for (const i of plan.members.slice(1)) {
      const m = bots[i];
      const theirs = await clanOf(m);
      if (theirs?.tag === plan.tag) continue;
      if (theirs !== null) {
        console.warn(`${m.username} is in ${theirs.tag}; not moving them`);
        continue;
      }
      try {
        await api("POST", `/papi/clans/${plan.tag}/join`, await tokenOf(m));
      } catch (e) {
        // A request left by an earlier run.
        if (!(e instanceof ApiError && e.status === 409)) throw e;
      }
      await api("POST", `/papi/clans/${plan.tag}/requests/approve`, lt, {
        targetPublicId: m.publicId,
      });
      console.log(`${m.username} joined ${plan.tag}`);
    }

    // Officers.
    for (const i of plan.officers) {
      const m = bots[i];
      const theirs = await clanOf(m);
      if (theirs?.tag !== plan.tag || theirs.role !== "member") continue;
      await api("POST", `/papi/clans/${plan.tag}/promote`, lt, {
        targetPublicId: m.publicId,
      });
      console.log(`${m.username} promoted to officer in ${plan.tag}`);
    }
  }

  // 4. The runner's identities wear their clan's tag.
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  for (const b of bots) {
    const c = await clanOf(b);
    const id = loadIdentity(b.key);
    const tag = c?.tag ?? null;
    if (id.clanTag === tag) continue;
    fs.writeFileSync(
      path.join(STATE_DIR, `${b.key}.json`),
      JSON.stringify({ ...id, clanTag: tag }, null, 2) + "\n",
      { mode: 0o600 },
    );
    console.log(`${b.key} now wears [${tag ?? "none"}]`);
  }
  console.log("done");
}

main().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
