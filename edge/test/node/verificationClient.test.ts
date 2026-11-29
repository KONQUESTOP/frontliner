// The client's reading of /users/@me verification (src/client/Verification.ts):
// the level, the lock, and the checklist each check state produces. Plain
// Node: translateText returns the key without a language selector, so the
// assertions read the keys the UI shows.

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  verificationChecklist,
  verificationChecklistText,
  verificationLocked,
  verificationOf,
  needsDiscordRecheck,
  verificationStatusNote,
  viewerIsVerified,
  viewerLevel,
  type ViewerVerification,
} from "../../../src/client/Verification";

const here = dirname(fileURLToPath(import.meta.url));

const passing: ViewerVerification = {
  level: "verified",
  verified: true,
  status: "verified",
  checks: {
    discordLinked: true,
    discordAgeDays: 400,
    discordAgeOk: true,
    emailVerified: true,
    games: 10,
    gamesRequired: 10,
    notLinked: true,
    goodStanding: true,
  },
  requirements: { discordAgeDays: 30, games: 10 },
};

function member(
  patch: Partial<ViewerVerification["checks"]> = {},
  top: Partial<ViewerVerification> = {},
): ViewerVerification {
  return {
    ...passing,
    level: "member",
    verified: false,
    status: "none",
    ...top,
    checks: { ...passing.checks, ...patch },
  };
}

function userMe(verification: unknown, linked = true): UserMeResponse {
  return {
    user: linked
      ? {
          discord: {
            id: "1",
            avatar: null,
            username: "a",
            global_name: "A",
            discriminator: "0",
          },
        }
      : {},
    player: { publicId: "abcdEFGH12", verification },
  } as unknown as UserMeResponse;
}

const byKey = (v: ViewerVerification) =>
  Object.fromEntries(verificationChecklist(v).map((i) => [i.key, i]));

describe("client verification", () => {
  it("derives the level from /users/@me", () => {
    expect(viewerLevel(false)).toBe("guest");
    expect(viewerLevel(userMe(undefined, false))).toBe("guest");
    expect(viewerLevel(userMe(member()))).toBe("member");
    expect(viewerLevel(userMe(passing))).toBe("verified");
    expect(viewerIsVerified(userMe(passing))).toBe(true);
    expect(viewerIsVerified(userMe(member()))).toBe(false);
  });

  it("reads a missing or malformed block as unknown, not as verified", () => {
    expect(verificationOf(userMe(undefined))).toBeNull();
    expect(verificationOf(userMe({ verified: "yes" }))).toBeNull();
    expect(viewerLevel(userMe({ verified: true }))).toBe("member");
    // Unknown leaves the decision to the server; a Guest is always locked.
    expect(verificationLocked(userMe(undefined))).toBe(false);
    expect(verificationLocked(userMe(member()))).toBe(true);
    expect(verificationLocked(userMe(passing))).toBe(false);
    expect(verificationLocked(false)).toBe(true);
  });

  it("passes every check for a verified account", () => {
    const items = verificationChecklist(passing);
    expect(items.map((i) => i.key)).toEqual([
      "discord_age",
      "email",
      "games",
      "not_linked",
      "standing",
    ]);
    expect(items.every((i) => i.ok && i.hint === undefined)).toBe(true);
    expect(verificationStatusNote(passing)).toBeNull();
  });

  it("explains each failed check", () => {
    const young = byKey(member({ discordAgeDays: 12, discordAgeOk: false }));
    expect(young.discord_age).toMatchObject({
      ok: false,
      hint: "verification.hint_age",
    });

    const unlinked = byKey(
      member({
        discordLinked: false,
        discordAgeDays: null,
        discordAgeOk: false,
        emailVerified: null,
      }),
    );
    expect(unlinked.discord_age.hint).toBe("verification.hint_link_discord");
    expect(unlinked.email.hint).toBe("verification.hint_link_discord");

    expect(byKey(member({ emailVerified: null })).email.hint).toBe(
      "verification.hint_relogin_discord",
    );
    expect(byKey(member({ emailVerified: false })).email.hint).toBe(
      "verification.hint_verify_email",
    );

    const games = byKey(member({ games: 4 })).games;
    expect(games).toMatchObject({
      ok: false,
      label: "verification.check_games",
      hint: "verification.hint_play_games",
    });

    const review = member({ notLinked: false }, { status: "needs_review" });
    expect(byKey(review).not_linked.hint).toBe("verification.hint_review");
    expect(verificationStatusNote(review)).toBe("verification.hint_review");

    const revoked = member({}, { status: "revoked" });
    expect(byKey(revoked).standing).toMatchObject({
      ok: false,
      hint: "verification.hint_revoked",
    });
    expect(byKey(member({ goodStanding: false })).standing.hint).toBe(
      "verification.hint_standing",
    );
  });

  it("writes the checklist as lines for text-only dialogs", () => {
    const text = verificationChecklistText(member({ games: 4 }));
    const lines = text.split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[0].startsWith("✓ ")).toBe(true);
    expect(lines[2]).toBe(
      "✗ verification.check_games (verification.hint_play_games)",
    );
  });

  it("has every verification key in en.json", () => {
    const en = JSON.parse(
      readFileSync(join(here, "../../../resources/lang/en.json"), "utf8"),
    ) as Record<string, Record<string, string>>;
    const src = readFileSync(
      join(here, "../../../src/client/Verification.ts"),
      "utf8",
    );
    const used = new Set(
      [...src.matchAll(/"verification\.([a-z_]+)"/g)].map((m) => m[1]),
    );
    for (const level of ["guest", "member", "verified"]) {
      used.add(`level_${level}`);
    }
    used.add("locked_ranked_body");
    used.add("locked_clan_create");
    used.add("locked_clan_title");
    used.add("locked_clan_transfer");
    for (const key of used) {
      expect(en.verification?.[key], key).toBeTypeOf("string");
    }
    expect(en.verification.check_games).toContain("{count}");
    expect(en.verification.check_games).toContain("{required}");
  });

  it("offers a one-click Discord re-check only when the email flag was never read", () => {
    expect(needsDiscordRecheck(member({ emailVerified: null }))).toBe(true);
    expect(needsDiscordRecheck(member({ emailVerified: false }))).toBe(false);
    expect(needsDiscordRecheck(passing)).toBe(false);
    expect(
      needsDiscordRecheck(
        member({ discordLinked: false, emailVerified: null }),
      ),
    ).toBe(false);
  });

  it("a review no check explains still says it is under review", () => {
    const review = member({}, { status: "needs_review" });
    expect(verificationChecklist(review).every((i) => i.ok)).toBe(true);
    expect(verificationStatusNote(review)).toBe("verification.hint_review");
  });
});
