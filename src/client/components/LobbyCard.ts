import { GameMapType } from "@openfront/engine-api/game/GameTypes";
import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { PublicGameInfo } from "@openfront/shared/WireSchemas";
import { html, nothing, svg, TemplateResult } from "lit";
import { responseHasLinkedIdentity } from "../AccountIdentity";
import { gamePortal } from "../GamePortal";
import { terrainMapFileLoader } from "../TerrainMapFileLoader";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { notableLobbySettings } from "../utilities/LobbySettingsSummary";
import { getMapName, getModifierLabels, translateText } from "../Utils";
import { verificationChecklistText, verificationOf } from "../Verification";
import "./ConfirmDialog";
import { hideFloatingTooltip, showFloatingTooltip } from "./FloatingTooltip";

/**
 * Whether the signed-in player may join trusted-only lobbies, from the
 * userMeResponse Main dispatches. Logged out, an API without the field, and a
 * failed computation (null) all read as untrusted.
 */
export function viewerIsTrusted(userMe: UserMeResponse | false): boolean {
  return userMe !== false && userMe.player.trustTier === "trusted";
}

/**
 * Whether the viewer has an account to become trusted on. A guest session
 * still resolves to a UserMeResponse, so a linked identity (Discord, Google,
 * Steam, email) is what counts. Callers on a portal must OR in the SDK
 * profile themselves; it isn't on the API response.
 */
export function viewerIsSignedIn(userMe: UserMeResponse | false): boolean {
  return responseHasLinkedIdentity(userMe);
}

/** Whether the viewer may join `lobby`: it is open, or they are trusted. */
export function canJoinTrustedLobby(
  lobby: PublicGameInfo,
  viewerTrusted: boolean,
): boolean {
  return lobby.gameConfig?.trusted !== true || viewerTrusted;
}

/** Where the trust popup is shown: a trusted-only lobby, or ranked. */
export type TrustRequiredContext = "lobby" | "ranked";

const TRUST_REQUIRED_KEYS: Record<
  TrustRequiredContext,
  {
    title: string;
    body: string;
    bodyCrazyGames: string;
    bodySignedOut: string;
    bodySignedOutCrazyGames: string;
  }
> = {
  lobby: {
    title: "public_lobby.trust_required_title",
    body: "public_lobby.trust_required_body",
    bodyCrazyGames: "public_lobby.trust_required_body_crazygames",
    bodySignedOut: "public_lobby.trust_required_body_signed_out",
    bodySignedOutCrazyGames:
      "public_lobby.trust_required_body_signed_out_crazygames",
  },
  ranked: {
    title: "mode_selector.ranked_trust_required_title",
    body: "mode_selector.ranked_trust_required_body",
    bodyCrazyGames: "mode_selector.ranked_trust_required_body_crazygames",
    bodySignedOut: "mode_selector.ranked_trust_required_body_signed_out",
    bodySignedOutCrazyGames:
      "mode_selector.ranked_trust_required_body_signed_out_crazygames",
  },
};

/**
 * Popup shown instead of attempting to join a trusted-only lobby, or ranked,
 * when the viewer can't get in (the server would refuse them anyway). Tells
 * them how to become trusted rather than letting the join fail: a signed-out
 * viewer is told to sign in first, since trust only attaches to an account.
 * Portals have no purchases, so their variants only suggest playing more
 * games.
 */
export function trustRequiredDialog(
  signedIn: boolean,
  onClose: () => void,
  context: TrustRequiredContext = "lobby",
): TemplateResult {
  const keys = TRUST_REQUIRED_KEYS[context];
  const body = gamePortal.isOnGamePortal()
    ? signedIn
      ? keys.bodyCrazyGames
      : keys.bodySignedOutCrazyGames
    : signedIn
      ? keys.body
      : keys.bodySignedOut;
  // Ranked is gated on verification: a signed-in Member also sees which of
  // its checks are still missing.
  const verification =
    context === "ranked" && signedIn
      ? verificationOf(lastUserMeResponse()?.response)
      : null;
  const message =
    verification !== null && !gamePortal.isOnGamePortal()
      ? `${translateText("verification.locked_ranked_body")}\n\n${verificationChecklistText(verification)}`
      : translateText(body);
  return html`<confirm-dialog
    .heading=${translateText(keys.title)}
    .message=${message}
    variant="warning"
    .showClose=${true}
    .buttons=${"confirmOnly"}
    .confirmText=${translateText("public_lobby.trust_required_ok")}
    @cancel=${onClose}
    @confirm=${onClose}
  ></confirm-dialog>`;
}

/**
 * Aspect ratios keyed by map, loaded lazily from each map's manifest. Shared
 * so the second component to render a map doesn't refetch it.
 */
class MapAspectRatioCache {
  private ratios = new Map<GameMapType, number>();
  private pending = new Set<GameMapType>();

  get(mapType: GameMapType | undefined): number | undefined {
    return mapType === undefined ? undefined : this.ratios.get(mapType);
  }

  /**
   * Fetch the ratio for `mapType` if it isn't known yet, calling `onLoaded`
   * once it lands so the caller can re-render. Safe to call every render.
   */
  ensure(mapType: GameMapType | undefined, onLoaded: () => void): void {
    if (mapType === undefined) return;
    if (this.ratios.has(mapType) || this.pending.has(mapType)) return;
    this.pending.add(mapType);
    terrainMapFileLoader
      .getMapData(mapType)
      .manifest()
      .then((manifest: any) => {
        if (manifest?.map?.width && manifest?.map?.height) {
          this.ratios.set(mapType, manifest.map.width / manifest.map.height);
          onLoaded();
        }
      })
      .catch((e) => console.warn(`Failed to load manifest for ${mapType}`, e))
      .finally(() => this.pending.delete(mapType));
  }
}

export const mapAspectRatios = new MapAspectRatioCache();

export interface LobbyCardOptions {
  lobby: PublicGameInfo;
  /** Bottom-bar subtitle: the game mode, e.g. "FFA" or "5 teams of 20". */
  subtitle: string | TemplateResult;
  /** Right-hand pill: countdown, "Starting…", or a status word. */
  timeDisplay: string;
  timeDisplayUppercase?: boolean;
  /**
   * The countdown has run out: the pill shows a pulsing dot before
   * `timeDisplay` (which the caller keeps short, e.g. "0s").
   */
  starting?: boolean;
  onClick: () => void;
  disabled?: boolean;
  /**
   * Gated rather than disabled: the card dims and reports `aria-disabled` but
   * stays clickable, so `onClick` still runs and can refuse the action itself.
   * `disabled` would swallow the click (it also sets pointer-events-none).
   */
  blocked?: boolean;
  /** Only matters for a trusted-only lobby, which shows an open or closed lock. */
  viewerTrusted?: boolean;
  /** Card height; defaults to the homepage's fill-the-grid-cell sizing. */
  heightClass?: string;
  /**
   * A short card (the homepage mode view's queued lobbies): the modifiers
   * fold into one pill in the top row (the shortest, plus "+N", all listed
   * in its tooltip) instead of a line of their own, which a short card has no
   * room for under the countdown.
   */
  compact?: boolean;
  /**
   * Why the viewer's party can't join this lobby (already translated). The
   * card still shows its map, dimmed, with this reason in a pill; it stays
   * clickable (like `blocked`) so `onClick` can say why it refuses.
   */
  lockedReason?: string;
  /**
   * A neutral note over a joinable card (already translated), e.g. "the
   * party leader picks the game" for a party member who isn't the leader.
   */
  partyNote?: string;
}

/** The pill over a party-locked card, or the neutral party note. */
function partyPill(
  text: string,
  locked: boolean,
  small = false,
): TemplateResult {
  return html`<span
    class="pointer-events-none absolute inset-x-2 top-1/2 z-[1] flex -translate-y-1/2 justify-center"
    data-party-pill=${locked ? "locked" : "note"}
  >
    <span
      class="flex max-w-full items-center gap-1.5 rounded ${
        locked ? "bg-black/80 text-amber-300" : "bg-black/70 text-white/85"
      } ${
        small ? "px-1.5 py-0.5 text-[10px]" : "px-2.5 py-1 text-xs"
      } font-bold normal-case tracking-wide shadow-lg"
      title=${text}
    >
      ${locked ? lockGlyph(false, small ? "size-3 shrink-0" : "size-3.5 shrink-0") : nothing}
      <span class="min-w-0 truncate">${text}</span>
    </span>
  </span>`;
}

/**
 * One class for both of the top row's pills so they can't drift apart. Keep
 * them direct flex children of the row: wrapped in a block, a pill picks up a
 * line box and renders short and low.
 */
const PILL =
  "rounded bg-malibu-blue px-2 py-1 text-xs font-bold tracking-widest text-white @max-[13rem]:px-1.5 @max-[13rem]:py-0.5 @max-[13rem]:text-[10px] @max-[13rem]:tracking-wider";
// No backdrop-filter anywhere in the card: under a transformed ancestor
// Chrome clips it with a separate mask and the map leaks at the corners.
const BADGE = "rounded bg-black/70";
/** A player's listed lobby, so it can't pass for a scheduled public game. */
const CUSTOM_PILL =
  "rounded bg-orange-500 px-2 py-1 text-xs font-bold tracking-widest text-white";
const BOOSTED_PILL =
  "rounded bg-green-600 px-2 py-1 text-xs font-bold tracking-widest text-white";

/** The people glyph beside a lobby's player count. */
const PLAYERS_ICON = svg`<path
  d="M13 6a3 3 0 11-6 0 3 3 0 016 0zM18 8a2 2 0 11-4 0 2 2 0 014 0zM14 15a4 4 0 00-8 0v3h8v-3zM6 8a2 2 0 11-4 0 2 2 0 014 0zM16 18v-3a5.972 5.972 0 00-.75-2.906A3.005 3.005 0 0119 15v3h-3zM4.75 12.094A5.973 5.973 0 004 15v3H1v-3a3 3 0 013.75-2.906z"
/>`;

/** Extreme aspect ratios (Amazon River is ~20:1) show whole rather than cropped. */
function fitsByContain(mapType: GameMapType): boolean {
  const ratio = mapAspectRatios.get(mapType);
  return ratio !== undefined && (ratio > 4 || ratio < 0.25);
}

/**
 * Card widths (rem) at which the modifier line switches to a fuller variant,
 * with literal container-query classes (show from here, hide from here) so
 * Tailwind generates them. Ascending.
 */
const MODIFIER_LINE_BREAKPOINTS: readonly [number, string, string][] = [
  [12, "@[12rem]:flex", "@[12rem]:hidden"],
  [12.5, "@[12.5rem]:flex", "@[12.5rem]:hidden"],
  [13, "@[13rem]:flex", "@[13rem]:hidden"],
  [13.5, "@[13.5rem]:flex", "@[13.5rem]:hidden"],
  [14, "@[14rem]:flex", "@[14rem]:hidden"],
  [14.5, "@[14.5rem]:flex", "@[14.5rem]:hidden"],
  [15, "@[15rem]:flex", "@[15rem]:hidden"],
  [15.5, "@[15.5rem]:flex", "@[15.5rem]:hidden"],
  [16, "@[16rem]:flex", "@[16rem]:hidden"],
  [16.5, "@[16.5rem]:flex", "@[16.5rem]:hidden"],
  [17, "@[17rem]:flex", "@[17rem]:hidden"],
  [17.5, "@[17.5rem]:flex", "@[17.5rem]:hidden"],
  [18, "@[18rem]:flex", "@[18rem]:hidden"],
  [18.5, "@[18.5rem]:flex", "@[18.5rem]:hidden"],
  [19, "@[19rem]:flex", "@[19rem]:hidden"],
  [19.5, "@[19.5rem]:flex", "@[19.5rem]:hidden"],
  [20, "@[20rem]:flex", "@[20rem]:hidden"],
  [20.5, "@[20.5rem]:flex", "@[20.5rem]:hidden"],
  [21, "@[21rem]:flex", "@[21rem]:hidden"],
  [21.5, "@[21.5rem]:flex", "@[21.5rem]:hidden"],
  [22, "@[22rem]:flex", "@[22rem]:hidden"],
  [22.5, "@[22.5rem]:flex", "@[22.5rem]:hidden"],
  [23, "@[23rem]:flex", "@[23rem]:hidden"],
  [23.5, "@[23.5rem]:flex", "@[23.5rem]:hidden"],
  [24, "@[24rem]:flex", "@[24rem]:hidden"],
  [26, "@[26rem]:flex", "@[26rem]:hidden"],
  [28, "@[28rem]:flex", "@[28rem]:hidden"],
  [30, "@[30rem]:flex", "@[30rem]:hidden"],
  [32, "@[32rem]:flex", "@[32rem]:hidden"],
  [36, "@[36rem]:flex", "@[36rem]:hidden"],
  [40, "@[40rem]:flex", "@[40rem]:hidden"],
];

/**
 * Advance (px) of each glyph in the PILL font (bold uppercase 12px, widest
 * tracking), measured in the browser; anything else counts as 10.5.
 */
const PILL_GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 :.,()-+";
const PILL_GLYPH_WIDTHS = [
  10, 9.5, 10.1, 10.2, 8.7, 8.4, 10.3, 10.6, 5, 8.4, 9.7, 8.3, 12.1, 10.4, 10.6,
  9.3, 10.6, 9.5, 9.3, 9.1, 10.3, 9.9, 13.3, 10, 9.7, 9.3, 9.4, 7.3, 8.9, 9.2,
  9.4, 9.2, 9.4, 8.7, 9.5, 9.4, 4.8, 5.4, 5.4, 5.4, 6.3, 6.3, 7, 9.3,
];

/**
 * Rendered width (px) of a row of PILLs: their glyphs plus each pill's
 * padding and the gaps between them, rounded up a little so a variant picked
 * by it fits.
 */
function pillLineWidth(labels: string[]): number {
  let width = 0;
  for (const label of labels) {
    for (const ch of label.toUpperCase()) {
      const i = PILL_GLYPHS.indexOf(ch);
      width += i === -1 ? 10.5 : PILL_GLYPH_WIDTHS[i];
    }
    width += 16 + 4;
  }
  return (width - 4) * 1.015;
}

/**
 * The card's modifier pills: one line under the countdown that never wraps,
 * and never cuts a pill short. Of these variants, the card shows the first
 * that fits its width (by container query): the two longest pills, the
 * longest, the shortest, or just a "+N"; pills left out fold into the "+N",
 * whose tooltip lists them.
 */
function modifierLine(modifiers: string[]): TemplateResult | typeof nothing {
  if (modifiers.length === 0) return nothing;
  // `modifiers` is sorted longest first.
  const line = (shown: number[], variant: string) => {
    const hidden = modifiers.filter((_, i) => !shown.includes(i));
    return html`<div
      class="${variant} w-full min-w-0 flex-nowrap items-start gap-1"
      data-modifiers=${shown.length}
    >
      ${shown.map(
        (i) =>
          html`<span
            class="${PILL} shrink-0 whitespace-nowrap"
            title=${modifiers[i]}
            >${modifiers[i]}</span
          >`,
      )}
      ${
        hidden.length > 0
          ? html`<span class="${PILL} shrink-0" title=${hidden.join(" · ")}
              >+${hidden.length}</span
            >`
          : nothing
      }
    </div>`;
  };
  const last = modifiers.length - 1;
  const candidates: number[][] = [
    ...(modifiers.length > 1 ? [[0, 1]] : []),
    [0],
    ...(last > 0 ? [[last]] : []),
    [],
  ];
  const variants: TemplateResult[] = [];
  // Card width (rem) from which the variant before this one takes over.
  let upper: [number, string, string] | undefined;
  for (const shown of candidates) {
    const hiddenCount = modifiers.length - shown.length;
    const labels = [
      ...shown.map((i) => modifiers[i]),
      ...(hiddenCount > 0 ? [`+${hiddenCount}`] : []),
    ];
    // The card's own padding (inset-x-2) sits outside the line.
    const needRem = (pillLineWidth(labels) + 16) / 16;
    const fitsAlways = needRem <= MODIFIER_LINE_BREAKPOINTS[0][0];
    const from = fitsAlways
      ? undefined
      : MODIFIER_LINE_BREAKPOINTS.find(([rem]) => rem >= needRem);
    if (!fitsAlways && from === undefined) continue;
    if (from !== undefined && upper !== undefined && from[0] >= upper[0]) {
      continue;
    }
    const show = from === undefined ? "flex" : `hidden ${from[1]}`;
    const hide = upper === undefined ? "" : upper[2];
    variants.push(line(shown, `${show} ${hide}`));
    if (from === undefined) break;
    upper = from;
  }
  return html`${variants}`;
}

/**
 * A compact card's modifiers, in its top row: the shortest pill (truncated
 * if it must be) and a "+N" for the rest; both tooltips list every modifier.
 */
function compactModifierPills(
  modifiers: string[],
): TemplateResult | typeof nothing {
  if (modifiers.length === 0) return nothing;
  // `modifiers` is sorted longest first.
  const all = modifiers.join(" · ");
  const rest = modifiers.length - 1;
  return html`<span class="${PILL} min-w-0 truncate" title=${all}
      >${modifiers[modifiers.length - 1]}</span
    >${
      rest > 0
        ? html`<span class="${PILL} shrink-0" title=${all}>+${rest}</span>`
        : nothing
    }`;
}

/**
 * The map-image lobby card used on the homepage and in the More Games lobby
 * browser: map art behind modifier pills, a countdown pill, the player count
 * and a bottom bar naming the map and mode.
 */
export function lobbyCard({
  lobby,
  subtitle,
  timeDisplay,
  timeDisplayUppercase = false,
  starting = false,
  onClick,
  disabled = false,
  blocked = false,
  viewerTrusted = false,
  heightClass = "h-44 sm:h-full",
  compact = false,
  lockedReason,
  partyNote,
}: LobbyCardOptions): TemplateResult {
  const mapType = lobby.gameConfig!.gameMap as GameMapType;
  const mapName = getMapName(lobby.gameConfig?.gameMap);
  // A featured lobby names itself; the map drops to the subtitle line.
  const title = (lobby.featured ? lobby.label : undefined) ?? mapName;
  const subtitleLine =
    title === mapName || mapName === undefined
      ? subtitle
      : subtitle
        ? html`${mapName} · ${subtitle}`
        : mapName;
  // Hosted lobbies don't always advertise a cap; "3/" reads as a missing number.
  const capacity = lobby.gameConfig?.maxPlayers;
  const playerCount =
    capacity === undefined
      ? String(lobby.numClients)
      : `${lobby.numClients}/${capacity}`;
  // Longest first, so on a short card the pills that say the most stay legible.
  const modifiers = getModifierLabels(
    lobby.gameConfig?.publicGameModifiers,
    lobby.gameConfig?.doomsdayClock?.speed,
  ).sort((a, b) => b.length - a.length);
  const trustedOnly = lobby.gameConfig?.trusted === true;
  const custom = lobby.custom === true;

  const locked = lockedReason !== undefined;
  const state = disabled
    ? "opacity-50 cursor-not-allowed pointer-events-none"
    : blocked
      ? "opacity-50 cursor-not-allowed"
      : locked
        ? "cursor-not-allowed"
        : "";
  // Cover images sit at 1.05 to hide their edges, so they zoom from there.
  // A party-locked card keeps its map, dimmed, and doesn't zoom on hover.
  const image = locked
    ? `${fitsByContain(mapType) ? "object-contain" : "object-cover scale-[1.05]"} opacity-40 grayscale`
    : fitsByContain(mapType)
      ? "object-contain group-hover:scale-105"
      : "object-cover scale-[1.05] group-hover:scale-[1.12]";

  return html`
    <button
      @click=${onClick}
      ?disabled=${disabled}
      aria-disabled=${blocked || locked}
      data-party-locked=${locked ? "" : nothing}
      class="group @container relative block w-full ${heightClass} overflow-hidden rounded-2xl bg-surface text-left uppercase text-white transition-shadow duration-200 hover:shadow-[var(--shadow-lobby-card-hover)] ${state}"
    >
      <img
        src=${terrainMapFileLoader.getMapData(mapType).webpPath}
        alt=${mapName ?? mapType}
        draggable="false"
        class="pointer-events-none absolute inset-0 size-full select-none transition-transform duration-200 ${image}"
      />

      <div class="absolute inset-x-2 top-2 flex flex-col items-start gap-1">
        <div class="flex w-full items-start justify-between gap-2">
          <div class="flex min-w-0 gap-1 ${compact ? "overflow-hidden" : ""}">
            ${
              custom
                ? html`<span class=${CUSTOM_PILL}
                    >${translateText("public_lobby.custom")}</span
                  >`
                : nothing
            }
            ${
              lobby.boosted
                ? html`<span
                    class=${BOOSTED_PILL}
                    title=${translateText("public_lobby.boosted_tooltip")}
                    >${translateText("public_lobby.boosted")}</span
                  >`
                : nothing
            }
            ${compact ? compactModifierPills(modifiers) : nothing}
          </div>
          <span
            class="${PILL} ml-auto flex shrink-0 items-center gap-1.5 tabular-nums ${
              timeDisplayUppercase ? "" : "normal-case"
            }"
            title=${starting ? translateText("public_lobby.starting_game") : nothing}
            aria-label=${starting ? translateText("public_lobby.starting_game") : nothing}
            data-countdown
          >
            ${
              starting
                ? html`<span class="relative flex size-1.5">
                    <span
                      class="absolute inset-0 animate-ping rounded-full bg-white/80"
                    ></span>
                    <span
                      class="relative size-1.5 rounded-full bg-white"
                    ></span>
                  </span>`
                : nothing
            }${timeDisplay}
          </span>
        </div>
        ${compact ? nothing : modifierLine(modifiers)}
      </div>

      ${
        locked
          ? partyPill(lockedReason, true, compact)
          : partyNote !== undefined
            ? partyPill(partyNote, false, compact)
            : nothing
      }

      <div
        class="absolute inset-x-0 bottom-0 flex flex-col bg-black/65 px-3 py-2 ${
          trustedOnly && custom ? "pr-20" : trustedOnly || custom ? "pr-10" : ""
        }"
      >
        <span
          class="${BADGE} absolute bottom-full right-2 mb-1 flex items-center gap-1 px-2 py-0.5 text-xs font-bold tabular-nums tracking-widest"
        >
          ${playerCount}
          <svg
            class="size-4"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            ${PLAYERS_ICON}
          </svg>
        </span>
        ${trustedOnly ? trustLockIcon(viewerTrusted) : nothing}
        ${custom ? customInfoIcon(lobby, trustedOnly) : nothing}
        ${
          title
            ? html`<p
                class="text-sm font-bold leading-tight tracking-wider @[20rem]:text-base"
              >
                ${title}
              </p>`
            : nothing
        }
        <h3 class="text-xs tracking-wider text-white/70">${subtitleLine}</h3>
      </div>
    </button>
  `;
}

export interface LobbyRowOptions extends Omit<LobbyCardOptions, "heightClass"> {
  /** The full mode label for the tooltip, when `subtitle` is a shortened one. */
  subtitleFull?: string;
  /** Shows a spinner in place of the countdown: this lobby is being joined. */
  joining?: boolean;
  /**
   * Its place in the queue (the next lobby is 1) when it has no start time
   * of its own yet: shown, dim, as "#2" in place of `timeDisplay`, which
   * would otherwise read as if this lobby started with the next one.
   */
  queuePosition?: number;
}

/**
 * The compact form of lobbyCard: one row with a map thumbnail, the map and
 * mode, the player count and the countdown. The homepage lists a mode's
 * later lobbies this way under its next one. Fills its parent's height.
 */
export function lobbyRow({
  lobby,
  subtitle,
  subtitleFull,
  timeDisplay,
  timeDisplayUppercase = false,
  starting = false,
  onClick,
  disabled = false,
  blocked = false,
  viewerTrusted = false,
  joining = false,
  queuePosition,
}: LobbyRowOptions): TemplateResult {
  const mapType = lobby.gameConfig!.gameMap as GameMapType;
  const mapName = getMapName(lobby.gameConfig?.gameMap);
  const title = (lobby.featured ? lobby.label : undefined) ?? mapName;
  const modifiers = getModifierLabels(
    lobby.gameConfig?.publicGameModifiers,
    lobby.gameConfig?.doomsdayClock?.speed,
  );
  // The second line is the base mode alone (after the map, for a featured
  // lobby), so it fits; modifiers show as a "+N" and in full in the tooltip.
  const featuredMap = title !== mapName && mapName ? mapName : undefined;
  const tooltip = [
    title,
    featuredMap,
    subtitleFull ?? (typeof subtitle === "string" ? subtitle : undefined),
    ...modifiers,
  ]
    .filter(Boolean)
    .join(" · ");
  const capacity = lobby.gameConfig?.maxPlayers;
  const playerCount =
    capacity === undefined
      ? String(lobby.numClients)
      : `${lobby.numClients}/${capacity}`;
  const trustedOnly = lobby.gameConfig?.trusted === true;
  const custom = lobby.custom === true;
  // The row being joined stays bright under its spinner; the rest dim.
  const state = joining
    ? "pointer-events-none"
    : disabled
      ? "opacity-50 cursor-not-allowed pointer-events-none"
      : blocked
        ? "opacity-50 cursor-not-allowed"
        : "";
  const TAG =
    "shrink-0 rounded px-1 text-[9px] font-bold leading-4 tracking-wide";
  // Map names run to 23 characters ("Gateway to the Atlantic"); the longest
  // set a touch tighter so they show whole beside the queue place.
  const titleLength = title?.length ?? 0;
  const titleFit =
    titleLength > 20
      ? "text-[11.5px] tracking-tighter"
      : titleLength > 18
        ? "text-xs tracking-tighter"
        : "text-xs tracking-tight";
  const queueTitle =
    queuePosition !== undefined
      ? translateText("public_lobby.queue_position", {
          position: queuePosition,
        })
      : undefined;

  // Two lines beside the thumbnail. The first is the map name alone, across
  // the row's full width (a real countdown, when the lobby has one, sits at
  // its end, or else the queue place, dim); the second is the mode, with the
  // player count at its end.
  return html`
    <button
      @click=${onClick}
      ?disabled=${disabled}
      aria-disabled=${blocked}
      title=${tooltip}
      class="group flex h-full w-full min-w-0 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-surface/85 p-1.5 pr-1.5 text-left uppercase text-white transition-colors duration-200 hover:border-malibu-blue/50 hover:bg-surface ${
        joining ? "ring-2 ring-malibu-blue" : ""
      } ${state}"
    >
      <span
        class="relative h-full aspect-[5/6] max-w-9 shrink-0 overflow-hidden rounded-lg bg-black/40"
      >
        <img
          src=${terrainMapFileLoader.getMapData(mapType).webpPath}
          alt=""
          draggable="false"
          class="pointer-events-none size-full select-none transition-transform duration-200 ${
            fitsByContain(mapType)
              ? "object-contain"
              : "object-cover scale-[1.05] group-hover:scale-[1.12]"
          }"
        />
        ${
          trustedOnly
            ? html`<span
                class="absolute bottom-0.5 left-0.5 flex rounded bg-black/75 p-0.5 ${
                  viewerTrusted ? "text-green-400" : "text-red-400"
                }"
                data-trust=${viewerTrusted ? "unlocked" : "locked"}
                title=${translateText(
                  viewerTrusted
                    ? "public_lobby.trusted_unlocked"
                    : "public_lobby.trusted_locked",
                )}
                >${lockGlyph(viewerTrusted, "size-2.5")}</span
              >`
            : nothing
        }
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex min-w-0 items-center gap-1.5">
          <span
            class="min-w-0 flex-1 truncate font-bold leading-tight ${titleFit} 2xl:text-[13px]"
            data-row-title
            >${title}</span
          >
          ${
            joining
              ? html`<span
                  class="size-3.5 shrink-0 rounded-full border-2 border-white/20 border-t-white animate-spin"
                  role="status"
                  aria-label=${timeDisplay}
                ></span>`
              : queuePosition !== undefined
                ? html`<span
                    class="shrink-0 text-[11px] font-bold leading-tight tabular-nums text-white/45"
                    title=${queueTitle}
                    aria-label=${queueTitle}
                    data-queue
                    >#${queuePosition}</span
                  >`
                : html`<span
                    class="flex shrink-0 items-center gap-1 text-[11px] font-bold leading-tight tabular-nums text-malibu-blue ${
                      timeDisplayUppercase ? "" : "normal-case"
                    }"
                    title=${starting ? translateText("public_lobby.starting_game") : nothing}
                    aria-label=${starting ? translateText("public_lobby.starting_game") : nothing}
                    >${
                      starting
                        ? html`<span
                            class="size-1.5 animate-pulse rounded-full bg-malibu-blue"
                          ></span>`
                        : nothing
                    }${timeDisplay}</span
                  >`
          }
        </span>
        <span
          class="flex min-w-0 items-center gap-1 text-[11px] leading-tight tracking-tight text-white/60"
        >
          ${
            custom
              ? html`<span class="${TAG} bg-orange-500 text-white"
                  >${translateText("public_lobby.custom")}</span
                >`
              : nothing
          }
          ${
            lobby.boosted
              ? html`<span
                  class="${TAG} bg-green-600 text-white"
                  title=${translateText("public_lobby.boosted_tooltip")}
                  >${translateText("public_lobby.boosted")}</span
                >`
              : nothing
          }
          <span class="min-w-0 truncate" data-row-mode
            >${featuredMap ? html`${featuredMap} · ` : nothing}${subtitle}</span
          >
          ${
            modifiers.length > 0
              ? html`<span class="shrink-0 font-bold text-malibu-blue"
                  >+${modifiers.length}</span
                >`
              : nothing
          }
          <span
            class="ml-auto flex shrink-0 items-center gap-px pl-0.5 text-xs font-bold tabular-nums tracking-tight text-white"
            data-row-players
          >
            ${playerCount}
            <svg
              class="size-2.5 text-white/60"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              ${PLAYERS_ICON}
            </svg>
          </span>
        </span>
      </span>
    </button>
  `;
}

/** The trust lock's padlock alone, open (green) or closed (red). */
function lockGlyph(open: boolean, sizeClass: string): TemplateResult {
  return html`<svg
    class=${sizeClass}
    viewBox="0 0 20 20"
    fill="currentColor"
    aria-hidden="true"
  >
    ${
      open
        ? svg`<path
          d="M14.5 1A4.5 4.5 0 0 0 10 5.5V9H3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1.5V5.5a3 3 0 1 1 6 0v2.75a.75.75 0 0 0 1.5 0V5.5A4.5 4.5 0 0 0 14.5 1Z"
        />`
        : svg`<path
          fill-rule="evenodd"
          d="M10 1a4.5 4.5 0 0 0-4.5 4.5V9H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-.5V5.5A4.5 4.5 0 0 0 10 1Zm3 8V5.5a3 3 0 1 0-6 0V9h6Z"
          clip-rule="evenodd"
        />`
    }
  </svg>`;
}

/**
 * Bottom-right info icon on a player's listed lobby. Hovering shows that a
 * player made it and the settings it runs with, since a custom lobby in a
 * public queue otherwise looks like a scheduled game.
 */
function customInfoIcon(
  lobby: PublicGameInfo,
  besideLock: boolean,
): TemplateResult {
  const c = lobby.gameConfig;
  const enabled = translateText("common.enabled");
  const lines: string[] = [];
  if (c?.maxPlayers !== undefined) {
    lines.push(
      `${translateText("host_modal.list_lobby_max_players")}: ${c.maxPlayers}`,
    );
  }
  if (c) {
    for (const s of notableLobbySettings(c, null)) {
      // Some labels (e.g. game_settings.bots) already end with ": ".
      const label = s.label.replace(/[:\uFF1A\s]+$/u, "");
      lines.push(s.value === enabled ? label : `${label}: ${s.value}`);
    }
    if ((c.disabledUnits?.length ?? 0) > 0) {
      lines.push(
        `${translateText("private_lobby.disabled_units")}: ${c.disabledUnits!.length}`,
      );
    }
  }
  const title = translateText("public_lobby.custom_tooltip_title");
  const tooltip = html`<div class="flex flex-col gap-0.5">
    <span class="font-bold">${title}</span>
    ${
      lines.length > 0
        ? lines.map((l) => html`<span class="text-white/80">${l}</span>`)
        : html`<span class="text-white/80"
            >${translateText("public_lobby.custom_default_settings")}</span
          >`
    }
  </div>`;
  // Floats in <body> (FloatingTooltip): the card clips its overflow, and so
  // do the modal panels the cards sit in.
  const show = (e: Event) =>
    showFloatingTooltip(e.currentTarget as HTMLElement, tooltip);
  return html`<span
    class="${BADGE} absolute bottom-2 ${
      besideLock ? "right-11" : "right-2"
    } flex items-center px-1.5 py-1 text-orange-400"
    aria-label=${title}
    data-custom-info
    @mouseenter=${show}
    @mouseleave=${hideFloatingTooltip}
  >
    <svg
      class="size-4"
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fill-rule="evenodd"
        d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM9 9a.75.75 0 0 0 0 1.5h.253a.25.25 0 0 1 .244.304l-.459 2.066A1.75 1.75 0 0 0 10.747 15H11a.75.75 0 0 0 0-1.5h-.253a.25.25 0 0 1-.244-.304l.459-2.066A1.75 1.75 0 0 0 9.253 9H9Z"
        clip-rule="evenodd"
      />
    </svg>
  </span>`;
}

/** Bottom-right lock: red and closed when the viewer can't join, green and open when they can. */
export function trustLockIcon(
  viewerTrusted: boolean,
  {
    tooltipTitle = translateText("public_lobby.trusted_tooltip_title"),
    position = "bottom-2 right-2",
    small = false,
  }: { tooltipTitle?: string; position?: string; small?: boolean } = {},
): TemplateResult {
  const label = translateText(
    viewerTrusted
      ? "public_lobby.trusted_unlocked"
      : "public_lobby.trusted_locked",
  );
  return html`<span
    class="${BADGE} group/trust absolute ${position} flex items-center ${
      small ? "px-1 py-0.5" : "px-1.5 py-1"
    } ${viewerTrusted ? "text-green-400" : "text-red-400"}"
    aria-label=${label}
    data-trust=${viewerTrusted ? "unlocked" : "locked"}
  >
    <span
      role="tooltip"
      class="pointer-events-none absolute bottom-full right-0 mb-1.5 hidden w-max max-w-48 flex-col gap-0.5 whitespace-normal rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-left text-xs normal-case tracking-normal text-white shadow-xl group-hover/trust:flex"
    >
      <span class="font-bold">${tooltipTitle}</span>
      <span class="text-white/80">${label}</span>
    </span>
    ${lockGlyph(viewerTrusted, small ? "size-[11px]" : "size-4")}
  </span>`;
}
