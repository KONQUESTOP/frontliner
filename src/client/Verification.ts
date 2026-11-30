import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, nothing, TemplateResult } from "lit";
import { z } from "zod";
import { responseHasLinkedIdentity } from "./AccountIdentity";
import { onGamePortal } from "./PortalFlag";
import { translateText } from "./Utils";

// Account levels: Guest (not signed in), Member (signed in) and Verified,
// which the edge sets on its own once every check passes. The edge enforces
// every gate (ranked, clan creation, the ladder); this module only explains
// to the player where they stand.

// Read on its own rather than through the shared schema's type, so a response
// from an edge without the field (or with a malformed one) reads as "unknown"
// instead of failing the whole /users/@me parse.
const VerificationSchema = z.object({
  level: z.enum(["member", "verified"]),
  verified: z.boolean(),
  status: z.enum(["none", "verified", "needs_review", "revoked"]),
  checks: z.object({
    discordLinked: z.boolean(),
    discordAgeDays: z.number().nullable(),
    discordAgeOk: z.boolean(),
    emailVerified: z.boolean().nullable(),
    games: z.number(),
    gamesRequired: z.number(),
    notLinked: z.boolean(),
    goodStanding: z.boolean(),
  }),
  requirements: z
    .object({ discordAgeDays: z.number(), games: z.number() })
    .optional(),
});

export type ViewerVerification = z.infer<typeof VerificationSchema>;
export type ViewerLevel = "guest" | "member" | "verified";

/** The verification block of /users/@me, or null when absent or malformed. */
export function verificationOf(
  userMe: UserMeResponse | false | null | undefined,
): ViewerVerification | null {
  if (!userMe) return null;
  const raw = (userMe.player as Record<string, unknown> | undefined)
    ?.verification;
  if (raw === undefined || raw === null) return null;
  const parsed = VerificationSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Whether the viewer's account is verified (the ✓ level). */
export function viewerIsVerified(
  userMe: UserMeResponse | false | null | undefined,
): boolean {
  return verificationOf(userMe)?.verified === true;
}

/** Guest without a linked identity; Verified once the edge says so. */
export function viewerLevel(
  userMe: UserMeResponse | false | null | undefined,
): ViewerLevel {
  if (!userMe || !responseHasLinkedIdentity(userMe)) return "guest";
  return viewerIsVerified(userMe) ? "verified" : "member";
}

/**
 * Whether a verified-only action is known to be locked for the viewer: a
 * Guest, or a Member whose verification block says not verified. An edge that
 * doesn't send the block leaves the decision to the server.
 */
export function verificationLocked(
  userMe: UserMeResponse | false | null | undefined,
): boolean {
  if (!userMe || !responseHasLinkedIdentity(userMe)) return true;
  const v = verificationOf(userMe);
  return v !== null && !v.verified;
}

export interface VerificationCheckItem {
  key: "discord_age" | "email" | "games" | "not_linked" | "standing";
  ok: boolean;
  label: string;
  /** What to do about a failed check; absent when it passes. */
  hint?: string;
}

const DEFAULT_AGE_DAYS = 30;

/** The five checks in display order, translated. */
export function verificationChecklist(
  v: ViewerVerification,
): VerificationCheckItem[] {
  const c = v.checks;
  const requiredAge = v.requirements?.discordAgeDays ?? DEFAULT_AGE_DAYS;
  const required = v.requirements?.games ?? c.gamesRequired;
  const games = Math.min(c.games, required);
  const items: VerificationCheckItem[] = [];

  items.push({
    key: "discord_age",
    ok: c.discordLinked && c.discordAgeOk,
    label: translateText("verification.check_discord_age"),
    hint: !c.discordLinked
      ? translateText("verification.hint_link_discord")
      : c.discordAgeOk
        ? undefined
        : translateText("verification.hint_age", {
            days: Math.max(1, requiredAge - Math.floor(c.discordAgeDays ?? 0)),
          }),
  });

  items.push({
    key: "email",
    ok: c.discordLinked && c.emailVerified === true,
    label: translateText("verification.check_email"),
    hint: !c.discordLinked
      ? translateText("verification.hint_link_discord")
      : c.emailVerified === null
        ? translateText("verification.hint_relogin_discord")
        : c.emailVerified
          ? undefined
          : translateText("verification.hint_verify_email"),
  });

  items.push({
    key: "games",
    ok: games >= required,
    label: translateText("verification.check_games", {
      count: games,
      required,
    }),
    hint:
      games >= required
        ? undefined
        : required - games === 1
          ? translateText("verification.hint_play_one_game")
          : translateText("verification.hint_play_games", {
              count: required - games,
            }),
  });

  items.push({
    key: "not_linked",
    ok: c.notLinked,
    label: translateText("verification.check_not_linked"),
    hint: c.notLinked ? undefined : translateText("verification.hint_review"),
  });

  items.push({
    key: "standing",
    ok: c.goodStanding && v.status !== "revoked",
    label: translateText("verification.check_standing"),
    hint:
      v.status === "revoked"
        ? translateText("verification.hint_revoked")
        : c.goodStanding
          ? undefined
          : translateText("verification.hint_standing"),
  });

  return items;
}

/**
 * Whether Discord's email flag was never read for this account (signed in
 * before verification existed, on a session that keeps sliding): one more
 * Discord sign-in reads it.
 */
export function needsDiscordRecheck(v: ViewerVerification): boolean {
  return v.checks.discordLinked && v.checks.emailVerified === null;
}

/** A note on the account's status that no single check explains, if any. */
export function verificationStatusNote(v: ViewerVerification): string | null {
  if (v.verified) return null;
  if (v.status === "needs_review") {
    return translateText("verification.hint_review");
  }
  if (v.status === "revoked") return translateText("verification.hint_revoked");
  return null;
}

/** The checklist as plain lines, for dialogs that only take text. */
export function verificationChecklistText(v: ViewerVerification): string {
  if (onGamePortal()) return translateText("verification.member_hint_portal");
  return verificationChecklist(v)
    .map(
      (item) =>
        `${item.ok ? "✓" : "✗"} ${item.label}${item.hint ? ` (${item.hint})` : ""}`,
    )
    .join("\n");
}

/** The level's translated name. */
export function levelLabel(level: ViewerLevel): string {
  return translateText(`verification.level_${level}`);
}

/** A small ✓ shown next to a verified player's name. */
export function verifiedBadge(): TemplateResult {
  const title = translateText("verification.badge_title");
  return html`<span
    data-verified-badge
    class="inline-flex shrink-0 items-center justify-center size-4 rounded-full bg-sky-500 text-[10px] font-black leading-none text-white"
    title=${title}
    aria-label=${title}
    role="img"
    >✓</span
  >`;
}

/**
 * The checklist: one row per check with ✓ or ✗ and, for a failed one, what
 * to do. `compact` fits the account menu.
 */
export function renderVerificationChecklist(
  v: ViewerVerification,
  { compact = false }: { compact?: boolean } = {},
): TemplateResult {
  if (onGamePortal()) {
    // Inside CrazyGames: no checklist that points to Discord.
    return html`<p
      data-verification-portal
      class="${compact ? "text-xs" : "text-sm"} text-white/60 normal-case tracking-normal"
    >
      ${translateText("verification.member_hint_portal")}
    </p>`;
  }
  const note = verificationStatusNote(v);
  return html`<div data-verification-checklist class="flex flex-col gap-1">
    <ul class="flex flex-col ${compact ? "gap-1" : "gap-1.5"}">
      ${verificationChecklist(v).map(
        (item) =>
          html`<li
            data-verification-check=${item.key}
            data-ok=${item.ok ? "true" : "false"}
            class="flex items-start gap-2 ${compact ? "text-xs" : "text-sm"} normal-case tracking-normal"
          >
            <span
              aria-hidden="true"
              class="shrink-0 font-black ${item.ok ? "text-green-400" : "text-red-400"}"
              >${item.ok ? "✓" : "✗"}</span
            >
            <span class="min-w-0 break-words">
              <span class=${item.ok ? "text-white/80" : "text-white"}
                >${item.label}</span
              >
              ${
                item.hint
                  ? html`<span class="block text-white/50">${item.hint}</span>`
                  : nothing
              }
            </span>
          </li>`,
      )}
    </ul>
    ${
      needsDiscordRecheck(v) && !onGamePortal()
        ? html`<button
            type="button"
            data-verification-recheck
            class="self-start rounded-md bg-indigo-500 px-2 py-1 ${compact ? "text-xs" : "text-sm"} font-bold text-white normal-case tracking-normal hover:bg-indigo-400"
            @click=${() => void import("./Auth").then((m) => m.discordLogin())}
          >
            ${translateText("verification.check_now")}
          </button>`
        : nothing
    }
    ${
      // A review that no failed check explains (the not-linked check shows
      // its own hint).
      note && (v.status !== "needs_review" || v.checks.notLinked)
        ? html`<p
            data-verification-note
            class="${compact ? "text-xs" : "text-sm"} text-amber-200/80 normal-case tracking-normal"
          >
            ${note}
          </p>`
        : nothing
    }
  </div>`;
}

/**
 * The level line (Guest / Member / Verified ✓) and, until verified, the
 * checklist. A Guest gets the sign-in hint instead.
 */
export function renderVerificationStatus(
  userMe: UserMeResponse | false | null | undefined,
  { compact = false }: { compact?: boolean } = {},
): TemplateResult | typeof nothing {
  const level = viewerLevel(userMe);
  const v = verificationOf(userMe);
  if (level !== "guest" && v === null) return nothing;
  return html`<div
    data-verification-status
    data-level=${level}
    class="flex flex-col gap-2"
  >
    <div
      class="flex items-center gap-2 ${compact ? "text-xs" : "text-sm"} font-bold text-white normal-case tracking-normal"
    >
      <span class="text-white/50"
        >${translateText("verification.level_heading")}</span
      >
      <span data-verification-level>${levelLabel(level)}</span>
      ${level === "verified" ? verifiedBadge() : nothing}
    </div>
    ${
      level === "guest"
        ? html`<p
            class="${compact ? "text-xs" : "text-sm"} text-white/60 normal-case tracking-normal"
          >
            ${translateText(
              onGamePortal()
                ? "verification.guest_hint_portal"
                : "verification.guest_hint",
            )}
          </p>`
        : level === "member" && v !== null && onGamePortal()
          ? // Inside CrazyGames: the Discord checks cannot be met there, so
            // no checklist that points to Discord.
            html`<p
              data-verification-portal
              class="${compact ? "text-xs" : "text-sm"} text-white/60 normal-case tracking-normal"
            >
              ${translateText("verification.member_hint_portal")}
            </p>`
          : level === "member" && v !== null
            ? html`<p
                  class="${compact ? "text-xs" : "text-sm"} text-white/60 normal-case tracking-normal"
                >
                  ${translateText("verification.member_hint")}
                </p>
                ${renderVerificationChecklist(v, { compact })}`
            : nothing
    }
  </div>`;
}
