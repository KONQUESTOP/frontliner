import { GameMapType, GameType } from "@openfront/engine-api/game/GameTypes";
import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import {
  partyLobbyBlock,
  type PartyBlock,
} from "@openfront/shared/party/PartyRules";
import { PARTY_JOIN_MIN_LEAD_MS } from "@openfront/shared/party/PartySchemas";
import { PublicGameInfo, PublicGames } from "@openfront/shared/WireSchemas";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ClientEnv } from "src/client/ClientEnv";
import { getDesktopSessionState } from "./Auth";
import { bootcampDone } from "./BootCampFlags";
import type { DetailedGameViewModal } from "./components/DetailedGameViewModal";
import {
  canJoinTrustedLobby,
  lobbyCard,
  mapAspectRatios,
  trustLockIcon,
  trustRequiredDialog,
  viewerIsSignedIn,
  viewerIsTrusted,
} from "./components/LobbyCard";
import {
  getDesktopUpdateState,
  isDesktopShell,
  isSteamShell,
  multiplayerAllowed,
  multiplayerAllowedForSession,
  type DesktopSessionState,
  type DesktopUpdateState,
} from "./DesktopShell";
import { gamePortal } from "./GamePortal";
import {
  HOME_MODE_VIEW_LOBBIES,
  HOME_MODES,
  homeModeInfo,
  type HomeLobbyMode,
  type HomeMode,
  type HomeModeInfo,
} from "./home/HomeModes";
import type { HostLobbyModal } from "./HostLobbyModal";
import { showInGameAlert } from "./InGameModal";
import type { JoinLobbyModal } from "./JoinLobbyModal";
import { whenModalLoaded } from "./LazyModals";
import { PublicLobbySocket } from "./LobbySocket";
import type { JoinLobbyEvent } from "./Main";
import { partyClient } from "./party/PartyClient";
import {
  PARTY_CHANGED_EVENT,
  partyState,
  type PartyView,
} from "./party/PartyState";
import {
  backendUnreachableConfirmed,
  isPinnedToAVersion,
  MANUAL_RETRY_COOLDOWN_MS,
  manualRetryAvailable,
  refreshServerList,
  retryServerList,
  type BackendReachabilityDetail,
} from "./ServerList";
import type { SinglePlayerModal } from "./SinglePlayerModal";
import { lastUserMeResponse } from "./UserMeBroadcast";
import { UsernameInput } from "./UsernameInput";
import {
  calculateServerTimeOffset,
  getGameModeLabel,
  getGamesPlayed,
  getSecondsUntilServerTimestamp,
  getServerNow,
  reloadForUpdate,
  renderDuration,
  showToast,
  translateText,
} from "./Utils";
import { isReplayShellHost } from "./VersionedReplay";

const DISABLED = "opacity-50 cursor-not-allowed pointer-events-none";

/** The play cluster's picked mode, remembered per browser (a convenience). */
const SELECTED_MODE_KEY = "home.selectedMode";

function storedMode(): HomeMode {
  try {
    const v = localStorage.getItem(SELECTED_MODE_KEY);
    if (HOME_MODES.some((m) => m.id === v)) return v as HomeMode;
  } catch {
    // Storage blocked: start on FFA.
  }
  return "ffa";
}

const ICON_LOCK = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <path
    fill="currentColor"
    d="M10 2.5a4 4 0 0 0-4 4V8H5a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-1V6.5a4 4 0 0 0-4-4Zm2.5 5.5h-5V6.5a2.5 2.5 0 0 1 5 0V8Z"
  />
</svg>`;

/**
 * The Boot Camp chip by PLAY SOLO shows until the player has played this many
 * games, or has finished Boot Camp (Help keeps "Replay Boot Camp" for later).
 */
const TUTORIAL_CARD_MAX_GAMES = 5;

/** A mode view's lead lobby card (the one counting down): grows with the viewport. */
const LEAD_CARD_HEIGHT =
  "h-48 sm:h-60 lg:h-[clamp(13rem,38vh,21rem)] sm:compact:h-[clamp(11rem,40vh,17.5rem)]";
/** A queued lobby card. On desktop the three share the lead column's height. */
const QUEUED_CARD_HEIGHT = "h-28 sm:h-36 lg:h-auto lg:min-h-0";
/** The mode view's body height while it waits for (or cannot reach) the feed. */
const MODE_VIEW_PLACEHOLDER_HEIGHT =
  "h-64 lg:h-[clamp(17rem,46vh,25rem)] sm:compact:h-[clamp(13rem,42vh,18rem)]";

/** Sort key for a lobby's start: soonest first, unscheduled last. */
function startsAtOrder(lobby: PublicGameInfo): number {
  return lobby.startsAt ?? Number.MAX_SAFE_INTEGER;
}

/**
 * THE REACHABILITY RULE (OPE-439). Stated once, here; every other call site
 * in this feature points back at this comment rather than restating it.
 *
 * The backend-reachability signal is the health of ONE thing: the server-list
 * API (`/cluster.json`), as observed by ServerList's heartbeat. It is not a
 * general "is the internet up" light, and in particular it says nothing about
 * whether any given GAME server is up.
 *
 * So it may gate exactly one category of action: the ones that cannot even
 * begin without that API answering first, because nothing has yet told the
 * client which server to talk to.
 *
 *   GATED (API-dependent): creating/hosting a lobby, entering matchmaking,
 *   opening the join-by-code modal. Each has to resolve a server for
 *   something the client has heard nothing about, so a dead list API really
 *   does mean the click cannot work. These dim, and refuse with
 *   reportMultiplayerRefusal.
 *
 *   NOT GATED (socket-sourced): anything whose target arrived over a live
 *   game-server socket -- every card in the public lobby feed, in both the
 *   homepage selector and the detailed browser -- and every join that reaches
 *   Main's funnel (shouldBlockJoin). The card's very existence is proof that
 *   the game server behind it is up and talking to us, which is the only
 *   liveness that join needs. Refusing there could only ever reject a join
 *   that is already under way, over the health of an unrelated API. These
 *   neither dim nor refuse on reachability: they call
 *   shouldBlockSocketSourcedAction, which is the same predicate with the
 *   reachability input nailed shut.
 *
 * The other two inputs (desktop update state, desktop session state) apply to
 * both categories, which is why the two predicates differ only in this one
 * argument.
 *
 * ---
 *
 * Whether multiplayer should be available given what we know about the
 * backend.
 *
 * The parameter is ServerList.backendUnreachableConfirmed(), NOT the raw
 * backendReachable(), and the difference is load-bearing. That accessor is
 * already false for the two states this must never gate:
 *
 *   - before the first attempt settles. A page is in that state for its first
 *     few hundred milliseconds, and gating there would lock every player out
 *     of multiplayer on every load over a suspicion we have not tested yet.
 *   - after a single missed heartbeat. The cached list is still serving and
 *     the next request would very likely have worked; taking the game away
 *     for a retry interval over one blip is worse than the blip.
 *
 * It is also false when the API answered with anything short of a 5xx -- a
 * 404 for a site with no list is a reachable backend.
 */
export function multiplayerAllowedForBackend(backendOutage: boolean): boolean {
  return !backendOutage;
}

/**
 * Whether a multiplayer entry point should refuse to act. Exported for tests
 * and kept free of component state so the rule is checkable in isolation.
 * A null update/session means that bridge is absent (the web build), so it
 * gates nothing; any one of the three alone is enough to block.
 *
 * `backendOutage` is the only one of the three that also applies on the web,
 * which is why it is a required parameter rather than an optional one: an
 * entry point that forgets to pass it would silently stay ungated, and a
 * compile error is the cheapest way to notice. Pass
 * backendUnreachableConfirmed() only from an API-dependent entry point; a
 * socket-sourced one calls shouldBlockSocketSourcedAction instead, so that
 * "reachability does not apply here" is a named decision rather than a
 * `false` literal someone has to interpret.
 */
export function shouldBlockMultiplayerAction(
  update: DesktopUpdateState | null,
  session: DesktopSessionState | null,
  backendOutage: boolean,
): boolean {
  if (update !== null && !multiplayerAllowed(update)) return true;
  if (session !== null && !multiplayerAllowedForSession(session)) return true;
  if (!multiplayerAllowedForBackend(backendOutage)) return true;
  return false;
}

/**
 * Whether the public-lobby feed should be closed rather than kept open.
 *
 * A gated desktop session refuses every join the feed could offer, so keeping
 * the socket open only spends a connection on cards nobody can use and shows
 * a spinner that never resolves into anything playable. Close it and say
 * "offline" instead; it reopens when the session comes back.
 *
 * Reachability is deliberately NOT an input, by the rule at the top of this
 * file: the feed is socket-sourced, and the list API's health says nothing
 * about the game server behind it. The update state is not either -- a
 * pending update is not "offline".
 */
function lobbyFeedSuspended(session: DesktopSessionState | null): boolean {
  return session !== null && !multiplayerAllowedForSession(session);
}

/**
 * The same gate for an action whose target arrived over a live game-server
 * socket: a public or hosted lobby card, in either browser, and every join
 * that reaches Main's funnel (shouldBlockJoin below wraps this).
 *
 * Reachability is not an input, by the rule at the top of this file: the card
 * is in front of the player because a game server sent it over a socket that
 * is still open, so the server-list API's health cannot make joining it
 * wrong. The desktop update and session states still apply -- they are
 * statements about this client, not about any server.
 *
 * A function rather than `shouldBlockMultiplayerAction(u, s, false)` at four
 * call sites so the dimming and the click-through of a given control cannot
 * drift apart, and so grep finds every place the rule is exercised.
 */
export function shouldBlockSocketSourcedAction(
  update: DesktopUpdateState | null,
  session: DesktopSessionState | null,
): boolean {
  return shouldBlockMultiplayerAction(update, session, false);
}

/**
 * Tells the player why a multiplayer action was refused -- and, on the web,
 * acts as the retry it tells them to make.
 *
 * On desktop the status bar is already showing the reason and its remedy, so
 * the click lands there as a wiggle rather than as a message that would say
 * the same thing twice. The web has no status bar, so an unreachable backend
 * would refuse in complete silence -- which reads as a broken button -- and
 * gets a transient message instead.
 *
 * Only reachability needs the web half: every other reason to refuse here is
 * desktop-only, and on desktop the bar always carries it.
 *
 * The refused click also PROBES on the web, and that is the point rather than
 * a nicety. Desktop has a Retry button; the web has nothing, so without this
 * the only way out of the gated state is the heartbeat's own next beat --
 * which backs off to as much as RETRY_MAX_MS once an outage has run a while.
 * A message reading "try again" over a button where trying again provably did
 * nothing is worse than no message. So the click the player makes IS the
 * retry, and the message is true.
 *
 * Throttled by ServerList.manualRetryAvailable(), the same policy (and the
 * same clock) as the desktop button's disabled state: nothing while an
 * attempt is already out, nothing for MANUAL_RETRY_COOLDOWN_MS after the last
 * one. A player clicking at an outage gets the message every time and a
 * request at most every few seconds. Nothing is rendered from the result: a
 * successful probe flips the reachability signal, which is what un-dims the
 * buttons -- the feedback is the gate going away.
 */
export function reportMultiplayerRefusal(backendOutage: boolean): void {
  // Optional-call the method rather than dispatching an event: the bar is a
  // sibling custom element that may not have upgraded yet, and `?.wiggle?.()`
  // degrades to a silent no-op in that case instead of firing an event with
  // no listener.
  (
    document.querySelector("desktop-status-bar") as
      | (HTMLElement & { wiggle?: () => void })
      | null
  )?.wiggle?.();
  // Keyed on the shell, not on the element: <desktop-status-bar> is in
  // index.html on every build and simply renders nothing on the web, so its
  // presence proves nothing about whether the player can see a reason.
  if (!isDesktopShell() && backendOutage) {
    if (manualRetryAvailable()) {
      retryServerList().catch((err: unknown) => {
        // retryServerList never rejects; belt and braces, so a change there
        // cannot surface as an unhandled rejection from a click handler.
        console.warn("server list retry from a refused click failed", err);
      });
    }
    showToast(translateText("common.backend_unreachable"), "red");
  }
}

/**
 * Whether the multiplayer gate applies to a given join at all. Single-player
 * runs entirely in-client and a replay simulates from an archived record, so
 * neither needs a session, an up-to-date build, or a backend that is up.
 * getTurnstileToken in Main.ts exempts the same pair (alongside two
 * conditions irrelevant here), and calls this so the two cannot drift.
 * Exported for tests and kept free of component state, like
 * shouldBlockMultiplayerAction above.
 */
export function joinIsGateable(lobby: JoinLobbyEvent): boolean {
  return (
    lobby.gameStartInfo?.config.gameType !== GameType.Singleplayer &&
    lobby.gameRecord === undefined
  );
}

/**
 * The whole gate decision for one join, as a pure function so it is testable
 * without mounting Main's client. Main adds only the shell check (which
 * decides whether the two desktop states are even read) and the refusal
 * feedback around it. Both halves it does weigh -- the update state and the
 * session state -- are desktop-only.
 *
 * Backend reachability is deliberately NOT an input here -- the rule at the
 * top of this file, which is why this defers to
 * shouldBlockSocketSourcedAction. Every source that dispatches a join has
 * already reached a server to produce it: "private" only after
 * checkActiveLobby read `exists` from the game's own server, "host" only
 * after createLobby minted the id, "public" from a lobby list arriving over a
 * live server socket, and "matchmaking" only after the queue matched and
 * checkGame confirmed the game exists. The outage signal tracks the separate
 * server-list API, whose health says nothing about those servers, so refusing
 * here could only reject a join that is already under way. Worst case it
 * ejects a player mid-game: a reload during a list-API blip proves the game
 * is live, then the refusal closes the join modal, which leaves the lobby and
 * resets the URL.
 *
 * The controls one step earlier in the funnel -- the lobby cards in this
 * component and in DetailedGameViewModal, which are where a "public" join
 * comes from -- hold to the same rule for the same reason, so a card is
 * neither dimmed nor refused over a list-API outage.
 */
/**
 * Why a party of `partySize` can't join this public lobby, or null when it
 * can (always null for a party of one). Shared with DetailedGameViewModal so
 * both lobby browsers lock the same cards.
 *
 * A hosted lobby is a private game a subscriber listed, which the party room
 * refuses (`not_public`), so it is locked too.
 */
export function lobbyPartyBlock(
  lobby: PublicGameInfo,
  partySize: number,
): PartyBlock | null {
  if (partySize <= 1) return null;
  const config = lobby.gameConfig;
  if (config === undefined) return { key: "party.block_unknown" };
  if (lobby.publicGameType === "hosted") return { key: "party.err_not_public" };
  const freeSeats =
    config.maxPlayers === undefined
      ? undefined
      : config.maxPlayers - lobby.numClients;
  return partyLobbyBlock(config, partySize, freeSeats);
}

export function partyBlockText(block: PartyBlock): string {
  return translateText(block.key, block.params);
}

/**
 * The party-aware path of a lobby click, shared by both lobby browsers.
 * Returns true when the click was handled here (refused with a toast, or
 * turned into the leader's `go`), so the caller must not dispatch
 * `join-lobby` itself. False for a solo player, who joins as before.
 *
 * The leader never joins directly: the party room checks the lobby, holds
 * the seats, and broadcasts `go`, on which every member (the leader too)
 * follows through joinLobbyById.
 */
export function handlePartyLobbyClick(
  lobby: PublicGameInfo,
  party: PartyView | null,
): boolean {
  if (party === null || party.size <= 1) return false;
  const block = lobbyPartyBlock(lobby, party.size);
  if (block !== null) {
    showToast(partyBlockText(block), "red");
    return true;
  }
  if (!party.isLeader) {
    showToast(translateText("party.leader_picks"), "red");
    return true;
  }
  partyClient.go({ kind: "lobby", gameID: lobby.gameID });
  showToast(translateText("party.go_lobby"), "green");
  return true;
}

/** Slack on top of PARTY_JOIN_MIN_LEAD_MS for the `go` round trip. */
const PARTY_GO_MARGIN_MS = 3_000;

export function shouldBlockJoin(
  lobby: JoinLobbyEvent,
  update: DesktopUpdateState | null,
  session: DesktopSessionState | null,
): boolean {
  if (!joinIsGateable(lobby)) return false;
  return shouldBlockSocketSourcedAction(update, session);
}

@customElement("game-mode-selector")
export class GameModeSelector extends LitElement {
  @state() private lobbies: PublicGames | null = null;
  @state() private inputValid: boolean = true;
  @state() private desktopUpdateState: DesktopUpdateState | null = null;
  @state() private viewerTrusted: boolean = false;
  @state() private viewerSignedIn: boolean = false;
  @state() private showTrustRequired: boolean = false;
  /** The mode whose lobbies are open in place of the four tiles, if any. */
  @state() private activeMode: HomeLobbyMode | null = null;
  @state() private selectedMode: HomeMode = storedMode();
  @state() private desktopSessionState: DesktopSessionState | null = null;
  // The DEBOUNCED outage signal, not the raw per-attempt one: see
  // multiplayerAllowedForBackend for why one missed heartbeat must not dim
  // these buttons.
  @state() private backendOutage = false;
  /** The player's party, or null when solo (a party of one). */
  @state() private party: PartyView | null = null;
  private serverTimeOffset: number = 0;
  private defaultLobbyTime: number = 0;

  // True from join-lobby until leave-lobby: the player is waiting in (or
  // loading into) a lobby. This socket is NOT scoped to the homepage — Main.ts
  // only stops it when a game actually starts (prestart/join), so it is still
  // listening during the whole lobby wait.
  @state() inLobby = false;
  @state() joiningLobbyId: string | null = null;
  // Whether Main wants the feed open at all (false from game start until the
  // player is back at the menu). Kept apart from the socket's own state so a
  // session change can close and reopen the feed without forgetting that.
  private feedWanted = false;
  // The socket ran out of fast attempts and is only re-dialing slowly;
  // cleared by the next start() or snapshot.
  @state() private feedGaveUp = false;
  // Held for the same cooldown as the other Retry affordances, on this
  // component's own clock: refreshServerList fires a real request per press
  // (past its 1s floor), so this is what stops a player leaning on it.
  @state() private retryCoolingDown = false;
  private retryCooldownTimer: number | undefined;
  /**
   * Repaints the lobby countdowns once a second. They are derived from the
   * lobbies' startsAt, but the lobby feed only pushes on change, so without
   * this the pills froze between updates.
   */
  private countdownTimer: number | undefined;
  // An update/drain signal arrived during a lobby wait; prompt on leave-lobby.
  private updateDeferred = false;

  private lobbySocket = new PublicLobbySocket(
    (lobbies) => this.handleLobbiesUpdate(lobbies),
    {
      onUpdateAvailable: () => this.handleUpdateAvailable(),
      onGaveUp: () => {
        // Nothing is loading any more, and cards from a feed that has died
        // are lobbies the player cannot join.
        this.feedGaveUp = true;
        this.lobbies = null;
      },
    },
  );

  private handleUpdateAvailable() {
    // The desktop shell runs the bundle from a local overlay and updates it
    // itself (download, stage, then its own reload button, see
    // DesktopUpdateBar). Reloading here would only re-run the old overlay,
    // reconnect, and trigger this again until the download finishes.
    if (isDesktopShell()) return;
    // A versioned replay shell is pinned to the archived game's build on
    // purpose (VersionedReplay.ts), but its baked-in serverHost points at a
    // live deployment running a newer build — so the lobby socket's commit
    // compare (or a drain signal) fires on every load. "Update" is
    // meaningless here, and reloading re-serves the same immutable shell,
    // which would loop the prompt forever.
    if (isReplayShellHost(window.location.hostname)) return;
    // A page pinned under /v/<commit>/ is on that build because the game it
    // opened runs there (redirectToGameVersion), and its build's servers are
    // draining by definition -- so the lobby feed's drain signal fires on
    // every load. Reloading would strip the pin, land on latest, and be
    // re-pinned straight back: the same loop as the replay shell, closed the
    // same way. Leaving to the menu goes to the version-free root anyway.
    if (isPinnedToAVersion()) return;
    // A blocking reload prompt during a lobby wait would eject the player
    // from a lobby the draining deployment deliberately lets finish — and a
    // private lobby's members are all pinned to the same deployment, so they
    // would all be prompted out at once. Defer until they leave the lobby;
    // if the game starts instead, Main.ts stops this socket, and every exit
    // from a started game is a full navigation that picks up the new shell
    // anyway.
    if (this.inLobby) {
      this.updateDeferred = true;
      return;
    }
    void showInGameAlert(translateText("update_available.message")).then(() => {
      reloadForUpdate();
    });
  }

  createRenderRoot() {
    return this;
  }

  // Silent backstop; the buttons are already disabled while input is invalid.
  private validateUsername(): boolean {
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    return usernameInput ? usernameInput.canPlay() : true;
  }

  connectedCallback() {
    super.connectedCallback();
    this.defaultLobbyTime = ClientEnv.gameCreationRate() / 1000;
    this.countdownTimer ??= window.setInterval(() => {
      if (!document.hidden && this.lobbies !== null) this.requestUpdate();
    }, 1000);
    window.addEventListener(
      "username-validity-change",
      this.handleValidityChange,
    );
    document.addEventListener(
      "desktop-update-state",
      this.onDesktopUpdateState,
    );
    document.addEventListener("userMeResponse", this.onUserMe);
    // play-page renders this after Main may already have broadcast.
    const last = lastUserMeResponse();
    if (last !== null) this.applyUserMe(last.response);
    // Seed BOTH from their current values. This element is rendered by
    // <play-page> on a Lit microtask, so it cannot exist yet when the status
    // bar dispatches the update bridge's synchronous replay -- without the
    // seed the update half of the gate stays null and silently never applies
    // (OPE-396). The session is the Steam sign-in, so only Steam seeds it.
    if (isDesktopShell()) this.desktopUpdateState = getDesktopUpdateState();
    if (isSteamShell()) this.desktopSessionState = getDesktopSessionState();
    // After the session seed above: a shell that already knows it has no
    // session must not open a feed it will close on the next tick.
    this.start();
    document.addEventListener(
      "desktop-session-state",
      this.onDesktopSessionState,
    );
    // Seeded unconditionally, unlike the two above: the backend is just as
    // unreachable on the web, and the heartbeat's first attempts often settle
    // before this element exists (it is started in Main's initialize, we are
    // rendered by <play-page> later), so the event alone would miss them.
    this.backendOutage = backendUnreachableConfirmed();
    document.addEventListener(
      "backend-reachability",
      this.onBackendReachability,
    );
    document.addEventListener("join-lobby", this.onJoinLobby);
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("leave-lobby", this.onLeaveLobby);
    document.addEventListener("menu-restored", this.onLeaveLobby);
    this.party = partyState();
    document.addEventListener(PARTY_CHANGED_EVENT, this.onPartyChanged);
    // Pick up the current value in case username-input validated before us.
    const usernameInput = document.querySelector(
      "username-input",
    ) as UsernameInput | null;
    if (usernameInput) {
      this.inputValid = usernameInput.canPlay();
    }
  }

  disconnectedCallback() {
    window.clearInterval(this.countdownTimer);
    this.countdownTimer = undefined;
    this.stop();
    this.inLobby = false;
    this.joiningLobbyId = null;
    window.clearTimeout(this.retryCooldownTimer);
    this.retryCoolingDown = false;
    window.removeEventListener(
      "username-validity-change",
      this.handleValidityChange,
    );
    document.removeEventListener(
      "desktop-update-state",
      this.onDesktopUpdateState,
    );
    document.removeEventListener("userMeResponse", this.onUserMe);
    document.removeEventListener(
      "desktop-session-state",
      this.onDesktopSessionState,
    );
    document.removeEventListener(
      "backend-reachability",
      this.onBackendReachability,
    );
    document.removeEventListener("join-lobby", this.onJoinLobby);
    document.removeEventListener("keydown", this.onKey);
    document.body.classList.remove("home-drawer-open");
    document.removeEventListener("leave-lobby", this.onLeaveLobby);
    document.removeEventListener("menu-restored", this.onLeaveLobby);
    document.removeEventListener(PARTY_CHANGED_EVENT, this.onPartyChanged);
    super.disconnectedCallback();
  }

  public resetJoinState(): void {
    this.inLobby = false;
    this.joiningLobbyId = null;
  }

  public releaseRefusedJoin(gameID?: string): void {
    if (
      gameID === undefined ||
      this.joiningLobbyId === gameID ||
      this.joiningLobbyId === null
    ) {
      this.inLobby = false;
      this.joiningLobbyId = null;
    }
  }

  private onJoinLobby = (e?: Event) => {
    if (e?.defaultPrevented) return;
    this.inLobby = true;
    const detail = (e as CustomEvent<JoinLobbyEvent>)?.detail;
    if (detail?.gameID) {
      this.joiningLobbyId = detail.gameID;
    }
  };

  private onLeaveLobby = () => {
    this.inLobby = false;
    this.joiningLobbyId = null;
    if (this.updateDeferred) {
      this.updateDeferred = false;
      this.handleUpdateAvailable();
    }
  };

  private onPartyChanged = (e: Event) => {
    this.party = (e as CustomEvent<PartyView | null>).detail ?? null;
  };

  private partySize(): number {
    return this.party?.size ?? 1;
  }

  /** The text over a lobby card for the player's party: a lock, or a note. */
  private partyCardState(lobby: PublicGameInfo): {
    lockedReason?: string;
    partyNote?: string;
  } {
    if (this.partySize() <= 1) return {};
    const block = lobbyPartyBlock(lobby, this.partySize());
    if (block !== null) return { lockedReason: partyBlockText(block) };
    if (this.party?.isLeader !== true) {
      return { partyNote: translateText("party.leader_picks") };
    }
    return {};
  }

  /**
   * Follows the party leader into a lobby (the party room's `go`). Joins
   * through the normal path, flagged as a party join so Main's backstop lets
   * it through; a lobby this feed doesn't list (another server's, or one that
   * just left the feed) goes through the join modal by id instead.
   */
  public joinLobbyById(gameID: string): void {
    if (this.inLobby) return;
    const lobby = Object.values(this.lobbies?.games ?? {})
      .flat()
      .find((g) => g.gameID === gameID);
    if (lobby !== undefined) {
      this.validateAndJoin(lobby, { party: true });
      return;
    }
    whenModalLoaded("join-lobby-modal", () => {
      if (this.inLobby) return;
      window.showPage?.("page-join-lobby");
      (document.querySelector("join-lobby-modal") as JoinLobbyModal)?.open({
        lobbyId: gameID,
      });
    });
  }

  private handleValidityChange = (e: Event) => {
    this.inputValid = (e as CustomEvent).detail?.isValid ?? true;
  };

  private onDesktopUpdateState = (e: Event) => {
    this.desktopUpdateState = (e as CustomEvent<DesktopUpdateState>).detail;
  };

  private onUserMe = (e: Event) => {
    this.applyUserMe((e as CustomEvent<UserMeResponse | false>).detail);
  };

  private applyUserMe(me: UserMeResponse | false): void {
    this.viewerSignedIn = viewerIsSignedIn(me);
    this.viewerTrusted = viewerIsTrusted(me);
    // A portal sign-in surfaces as a userMeResponse without a linked
    // identity, so re-read the SDK profile alongside it.
    if (gamePortal.isOnGamePortal()) {
      void gamePortal.getUserProfile().then((user) => {
        if (user !== null) this.viewerSignedIn = true;
      });
    }
  }

  private onDesktopSessionState = (e: Event) => {
    const next = (e as CustomEvent<DesktopSessionState>).detail;
    const wasSuspended = lobbyFeedSuspended(this.desktopSessionState);
    this.desktopSessionState = next;
    const suspended = lobbyFeedSuspended(next);
    if (suspended === wasSuspended || !this.feedWanted) return;
    if (suspended) {
      this.closeLobbyFeed();
    } else {
      this.feedGaveUp = false;
      void this.lobbySocket.start();
    }
  };

  private onBackendReachability = (e: Event) => {
    this.backendOutage = (
      e as CustomEvent<BackendReachabilityDetail>
    ).detail.confirmed;
  };

  public stop() {
    this.feedWanted = false;
    this.lobbySocket.stop();
  }

  // Also drops the snapshot: a card from a feed we have closed is a lobby the
  // player cannot join, and the hero slot reads `null` as "show why".
  private closeLobbyFeed() {
    this.lobbySocket.stop();
    this.lobbies = null;
  }

  /**
   * Re-open the public-lobby socket after stop().
   *
   * connectedCallback() used to be the only caller of lobbySocket.start(),
   * which was fine while every exit from a started game reloaded the page. It
   * is not fine for an exit that leaves in place (openInvite, OPE-255): this
   * element is never disconnected, so connectedCallback never runs again and
   * the lobby list stayed frozen on whatever it last received.
   *
   * Safe to call when already running -- PublicLobbySocket.start() closes any
   * existing socket before opening a new one -- but callers should still only
   * use it to undo a stop(), since a needless reconnect drops the cached
   * snapshot and re-primes the list from the server.
   */
  public start() {
    this.inLobby = false;
    this.joiningLobbyId = null;
    this.openLobbyFeed();
  }

  private openLobbyFeed(refreshList = false) {
    this.feedWanted = true;
    this.feedGaveUp = false;
    if (lobbyFeedSuspended(this.desktopSessionState)) {
      // The session may have dropped while Main had the feed stopped, in
      // which case the snapshot from before the game is still here and its
      // cards would render as joinable.
      this.lobbies = null;
      return;
    }
    void this.lobbySocket.start({ refreshList });
  }

  /**
   * Whether an empty hero slot should say "offline" instead of spinning. The
   * feed is closed on a gated session, so nothing is loading; on a confirmed
   * outage it may still be connecting, but a spinner that the status bar
   * contradicts reads as broken, and the feed reconnects on its own if the
   * server answers.
   */
  private offlineForLobbies(): boolean {
    return (
      lobbyFeedSuspended(this.desktopSessionState) ||
      this.backendOutage ||
      this.feedGaveUp
    );
  }

  private renderLobbiesUnavailable() {
    // A gated desktop session has its remedy in the status bar, and the feed
    // stays closed until it is taken, so a Retry here could only do nothing.
    const canRetry = !lobbyFeedSuspended(this.desktopSessionState);
    // "Offline" is only ever said of a gated desktop session. An outage is
    // our servers not answering, which is not the player being offline.
    const message = !canRetry
      ? "mode_selector.offline_lobbies"
      : this.backendOutage
        ? "mode_selector.servers_unreachable"
        : "mode_selector.lobbies_unreachable";
    return html`<div
      class="flex flex-col items-center justify-center gap-3 h-full rounded-xl bg-surface/60 px-6 text-center text-sm font-medium text-white/60"
    >
      ${translateText(message)}
      ${
        canRetry
          ? html`<button
              class="px-4 py-2 rounded-md bg-malibu-blue hover:bg-aquarius text-white text-sm font-medium uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-malibu-blue"
              ?disabled=${this.retryCoolingDown}
              @click=${this.retryLobbies}
            >
              ${translateText("mode_selector.retry_lobbies")}
            </button>`
          : nothing
      }
    </div>`;
  }

  private retryLobbies = () => {
    if (this.retryCoolingDown) return;
    this.retryCoolingDown = true;
    this.retryCooldownTimer = window.setTimeout(() => {
      this.retryCoolingDown = false;
    }, MANUAL_RETRY_COOLDOWN_MS);
    // Only a feed that gave up is reopened: one still inside its fast
    // attempts is already dialing, and restarting it would throw that attempt
    // away. The socket refreshes the list itself before it dials.
    if (this.feedGaveUp && this.feedWanted) {
      this.openLobbyFeed(true);
      return;
    }
    // Shown over a feed that has not given up, this is a confirmed outage,
    // which only an answer from the list API clears.
    void refreshServerList();
  };

  private handleLobbiesUpdate(lobbies: PublicGames) {
    this.lobbies = lobbies;
    this.feedGaveUp = false;
    this.serverTimeOffset = calculateServerTimeOffset(lobbies.serverTime);
    document.dispatchEvent(
      new CustomEvent("public-lobbies-update", {
        detail: { payload: lobbies },
      }),
    );
    this.requestUpdate();

    const allGames = Object.values(lobbies.games ?? {}).flat();
    for (const game of allGames) {
      mapAspectRatios.ensure(game.gameConfig?.gameMap as GameMapType, () =>
        this.requestUpdate(),
      );
    }
  }

  public setLobbiesForTest(lobbies: PublicGames | null): void {
    this.lobbies = lobbies;
    this.requestUpdate();
  }

  /** The scheduled lobbies of one mode, soonest first. */
  private sectionLobbies(type: HomeLobbyMode): PublicGameInfo[] {
    return (this.lobbies?.games?.[type] ?? [])
      .filter((g) => g.gameConfig !== undefined)
      .sort((a, b) => startsAtOrder(a) - startsAtOrder(b));
  }

  /** Players waiting across a mode's lobbies, shown on its tile. */
  private modeWaiting(type: HomeLobbyMode): number {
    return this.sectionLobbies(type).reduce(
      (n, lobby) => n + (lobby.numClients ?? 0),
      0,
    );
  }

  private openMode(mode: HomeLobbyMode) {
    this.activeMode = mode;
  }

  private closeMode = () => {
    this.activeMode = null;
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.activeMode !== null) this.closeMode();
  };

  /** The mode the play cluster has picked; FFA turns to Teams in a party. */
  private currentMode(): HomeMode {
    if (this.selectedMode === "ffa" && this.partySize() >= 2) return "team";
    return this.selectedMode;
  }

  private selectMode(mode: HomeMode) {
    this.selectedMode = mode;
    try {
      localStorage.setItem(SELECTED_MODE_KEY, mode);
    } catch {
      // Storage blocked: the pick lasts for this page only.
    }
  }

  protected updated(): void {
    // The language flag in the footer sits under the drawer: hide it while
    // the drawer is open (styles/home/scene.css).
    document.body.classList.toggle(
      "home-drawer-open",
      this.activeMode !== null,
    );
  }

  render() {
    // Rendered as `display: contents` inside play-page's scene: the play
    // cluster (bottom right on desktop, a bar along the bottom on phones) and,
    // while a mode's lobbies are open, the lobby drawer over the scene.
    return html`
      <div class="contents">
        ${this.renderPlayCluster()}
        ${
          this.activeMode !== null
            ? html`<div
                  class="scene-drawer-scrim"
                  aria-hidden="true"
                  @click=${this.closeMode}
                ></div>
                <aside
                  class="scene-drawer"
                  role="dialog"
                  aria-label=${translateText(
                    homeModeInfo(this.activeMode).titleKey,
                  )}
                >
                  ${this.renderModeView(this.activeMode)}
                </aside>`
            : nothing
        }
        ${
          this.showTrustRequired
            ? trustRequiredDialog(
                this.viewerSignedIn,
                () => (this.showTrustRequired = false),
              )
            : nothing
        }
      </div>
    `;
  }

  /**
   * What the big PLAY button does for the picked mode: the lobby it joins
   * (for a party, the first one the whole party fits), or why it can't.
   */
  private playTarget(mode: HomeMode): {
    lobby?: PublicGameInfo;
    reason?: string;
  } {
    if (mode === "ranked") return {};
    if (mode === "ffa" && this.partySize() >= 2) {
      return { reason: translateText("party.block_ffa") };
    }
    if (this.lobbies === null || this.offlineForLobbies()) {
      return {
        reason: translateText(
          this.offlineForLobbies()
            ? "mode_selector.lobbies_unreachable"
            : "home.finding_lobby",
        ),
      };
    }
    const lobbies = this.sectionLobbies(mode);
    if (lobbies.length === 0) {
      return { reason: translateText("public_lobby.section_empty") };
    }
    if (this.partySize() <= 1) return { lobby: lobbies[0] };
    // The party room refuses a lobby that starts within
    // PARTY_JOIN_MIN_LEAD_MS (the members need time to follow), so PLAY
    // skips to the next lobby the party fits when the soonest one is about
    // to start; with none later, it still offers the soonest.
    const open = lobbies.filter(
      (l) => lobbyPartyBlock(l, this.partySize()) === null,
    );
    const fits = open.find((l) => !this.startsTooSoonForParty(l)) ?? open[0];
    if (fits === undefined) {
      const block = lobbyPartyBlock(lobbies[0], this.partySize());
      return {
        reason:
          block !== null
            ? partyBlockText(block)
            : translateText("party.block_unknown"),
      };
    }
    if (this.party?.isLeader !== true) {
      return { lobby: fits, reason: translateText("party.leader_picks") };
    }
    return { lobby: fits };
  }

  /** True when a party `go` for this lobby would likely be refused as starting. */
  private startsTooSoonForParty(lobby: PublicGameInfo): boolean {
    if (lobby.startsAt === undefined) return false;
    const left =
      lobby.startsAt - getServerNow(this.serverTimeOffset, Date.now());
    return left < PARTY_JOIN_MIN_LEAD_MS + PARTY_GO_MARGIN_MS;
  }

  /**
   * The play cluster: the quiet row (Create / Join / Solo / Tutorial), the
   * four modes as a segmented picker, the next lobby of the picked mode with
   * the way into its lobby drawer, and the big PLAY button. For a party the
   * button carries the gating: FFA is solo only, a lobby must fit the whole
   * party, and only the leader picks (their PLAY sends `go`).
   */
  private renderPlayCluster() {
    const mode = this.currentMode();
    const info = homeModeInfo(mode);
    const ranked = mode === "ranked";
    const target = this.playTarget(mode);
    const inputBlocked = !this.inputValid || this.inLobby;
    const joining = target.lobby !== undefined && this.isJoining(target.lobby);
    // As before: the API-dependent Ranked dims on a confirmed outage and a
    // desktop gate dims a lobby join, but both still take the click (the
    // wiggle and the retry live in the refusal path).
    const blocked = ranked
      ? shouldBlockMultiplayerAction(
          this.desktopUpdateState,
          this.desktopSessionState,
          this.backendOutage,
        )
      : shouldBlockSocketSourcedAction(
          this.desktopUpdateState,
          this.desktopSessionState,
        );
    const noTarget = !ranked && target.lobby === undefined;
    const followerLocked = !ranked && target.reason !== undefined;
    const disabled = inputBlocked || noTarget || followerLocked;
    const onPlay = () => {
      if (ranked) return this.openRankedMenu();
      if (target.lobby !== undefined) this.validateAndJoin(target.lobby);
    };
    const lead = target.lobby;
    const time =
      lead !== undefined ? this.getLobbyTimeDisplay(lead, joining) : null;
    const capacity = lead?.gameConfig?.maxPlayers;
    return html`
      <section
        class="scene-play hud"
        style="--hud: ${info.hud}"
        aria-label=${translateText("home.modes_label")}
        data-home-play
      >
        ${this.renderQuietActions()}
        <div
          class="scene-modes"
          role="radiogroup"
          aria-label=${translateText("home.modes_label")}
        >
          ${HOME_MODES.map((m) => this.renderModeChip(m, mode))}
        </div>
        <div class="scene-next hud-mono">
          ${
            ranked
              ? html`<span class="truncate text-white/60"
                  >${translateText(info.subKey)}</span
                >`
              : lead !== undefined && time !== null
                ? html`<span class="scene-next-item">
                      <span class="text-white/45"
                        >${translateText(
                          time.starting
                            ? "public_lobby.starting_game"
                            : "home.starts_in",
                        )}</span
                      >
                      <b class="tabular-nums" data-home-countdown
                        >${time.text}</b
                      >
                    </span>
                    <span class="scene-next-item">
                      <span class="text-white/45"
                        >${translateText("home.players")}</span
                      >
                      <b class="tabular-nums"
                        >${lead.numClients}${
                          capacity !== undefined ? `/${capacity}` : ""
                        }</b
                      >
                    </span>`
                : html`<span class="truncate text-white/60"
                    >${translateText(info.subKey)}</span
                  >`
          }
          ${
            ranked
              ? nothing
              : html`<button
                  class="scene-lobbies-btn"
                  @click=${() => this.openMode(mode as HomeLobbyMode)}
                  ?disabled=${this.inLobby}
                  data-home-lobbies
                >
                  ${translateText("home.lobbies")}
                  <svg
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      fill-rule="evenodd"
                      d="M8.22 5.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L11.94 10 8.22 6.28a.75.75 0 0 1 0-1.06Z"
                      clip-rule="evenodd"
                    />
                  </svg>
                </button>`
          }
        </div>
        <button
          class="scene-play-btn ${blocked && !disabled ? "is-blocked" : ""}"
          @click=${onPlay}
          ?disabled=${disabled}
          aria-disabled=${blocked || disabled}
          aria-describedby=${target.reason !== undefined ? "scene-play-reason" : nothing}
          data-home-join
        >
          <span class="scene-play-glow" aria-hidden="true"></span>
          <span class="relative flex flex-col items-center leading-none">
            <span class="scene-play-label"
              >${translateText(
                joining ? "public_lobby.connecting" : "home.play",
              )}</span
            >
            <span class="scene-play-mode">${translateText(info.titleKey)}</span>
          </span>
        </button>
        <div class="scene-solo-wrap">
          <button
            class="scene-solo-btn"
            @click=${this.openSinglePlayerModal}
            ?disabled=${!this.inputValid || this.inLobby}
            data-home-solo
          >
            <span class="scene-solo-label"
              >${translateText("home.play_solo")}</span
            >
            <span class="scene-solo-sub"
              >${translateText("home.play_solo_sub")}</span
            >
          </button>
          ${
            // A badge on PLAY SOLO's top edge rather than a row of its own,
            // so the cluster is no taller in a short portal frame.
            this.showBootCampChip()
              ? html`<button
                  class="scene-bootcamp-chip"
                  @click=${this.startTutorial}
                  ?disabled=${!this.inputValid || this.inLobby}
                  data-home-bootcamp
                >
                  <span class="scene-bootcamp-dot" aria-hidden="true"></span>
                  ${translateText("ftut.chip_home")}
                </button>`
              : nothing
          }
        </div>
        ${
          target.reason !== undefined
            ? html`<p
                id="scene-play-reason"
                class="scene-play-reason"
                role="status"
                data-party-locked
              >
                ${target.reason}
              </p>`
            : nothing
        }
      </section>
    `;
  }

  /** One mode in the cluster's picker. */
  private renderModeChip(mode: HomeModeInfo, current: HomeMode) {
    const selected = mode.id === current;
    // A party can't play free for all: the chip stays visible but closed.
    const partyBlocked = mode.id === "ffa" && this.partySize() >= 2;
    const waiting =
      mode.id === "ranked" || this.lobbies === null
        ? 0
        : this.modeWaiting(mode.id as HomeLobbyMode);
    return html`
      <button
        role="radio"
        aria-checked=${selected}
        data-home-mode=${mode.id}
        class="scene-mode ${selected ? "is-selected" : ""}"
        style="--hud: ${mode.hud}"
        ?disabled=${partyBlocked}
        title=${translateText(partyBlocked ? "party.block_ffa" : mode.subKey)}
        @click=${() => this.selectMode(mode.id)}
      >
        <span class="scene-mode-icon ${mode.accent}">
          <svg viewBox="0 0 24 24" aria-hidden="true">${mode.icon}</svg>
        </span>
        <span class="scene-mode-title">${translateText(mode.titleKey)}</span>
        ${
          waiting > 0
            ? html`<span
                class="scene-mode-count hud-mono"
                title=${translateText("home.players_waiting", {
                  count: waiting,
                })}
                >${waiting}</span
              >`
            : nothing
        }
        ${
          partyBlocked
            ? html`<span class="scene-mode-lock" aria-hidden="true"
                >${ICON_LOCK}</span
              >`
            : nothing
        }
        ${
          // Ranked admits trusted accounts only: a trusted viewer gets the
          // green open lock; anyone else meets the trust popup inside the
          // ranked page.
          mode.id === "ranked" && this.viewerTrusted
            ? trustLockIcon(true, {
                tooltipTitle: translateText(
                  "mode_selector.ranked_trust_tooltip_title",
                ),
                position: "top-0.5 right-0.5",
                small: true,
              })
            : nothing
        }
      </button>
    `;
  }

  /**
   * One mode's lobbies, in the drawer over the scene: the lobby counting down as a
   * big card with its live countdown and a Join button, and the three queued
   * behind it (each on its own random map) as smaller cards. Every card joins
   * like the old homepage cards did.
   */
  private renderModeView(type: HomeLobbyMode) {
    const info = homeModeInfo(type);
    const browseDisabled = !this.inputValid || this.inLobby;
    return html`
      <div
        class="hud flex flex-col gap-3 sm:compact:gap-2"
        style="--hud: ${info.hud}"
        data-home-view=${type}
      >
        <div class="flex items-center gap-2 min-w-0">
          <button
            @click=${this.closeMode}
            aria-label=${translateText("home.back")}
            style="--hud: ${info.hud}"
            class="hud hud-btn relative flex shrink-0 items-center gap-1 border border-transparent py-1.5 pl-1.5 pr-1.5 sm:pr-3 text-sm font-bold uppercase tracking-wider text-white/80 transition-colors hover:text-white"
            data-home-back
          >
            <span class="hud-ring -inset-px" aria-hidden="true"></span>
            <svg
              viewBox="0 0 20 20"
              fill="currentColor"
              class="size-5"
              aria-hidden="true"
            >
              <path
                fill-rule="evenodd"
                d="M11.78 5.22a.75.75 0 0 1 0 1.06L8.06 10l3.72 3.72a.75.75 0 1 1-1.06 1.06l-4.25-4.25a.75.75 0 0 1 0-1.06l4.25-4.25a.75.75 0 0 1 1.06 0Z"
                clip-rule="evenodd"
              />
            </svg>
            <span class="hidden sm:inline">${translateText("home.back")}</span>
          </button>
          <span
            style="--hud: ${info.hud}"
            class="hud hud-hex hidden sm:flex size-8 shrink-0 items-center justify-center ${info.accent}"
          >
            <svg viewBox="0 0 24 24" class="size-5" aria-hidden="true">
              ${info.icon}
            </svg>
          </span>
          <div class="flex min-w-0 flex-col leading-tight">
            <h2
              class="truncate text-lg lg:text-xl font-bold uppercase tracking-widest text-white"
            >
              ${translateText(info.titleKey)}
            </h2>
            <span
              class="hud-mono hidden sm:block truncate text-[10.5px] leading-4 text-white/50"
              >${translateText(info.subKey)}</span
            >
          </div>
          <button
            @click=${() => this.openDetailedView(type)}
            ?disabled=${browseDisabled}
            style="--hud: ${info.hud}"
            class="hud hud-btn relative ml-auto flex shrink-0 items-center gap-0.5 border border-transparent py-1.5 pl-2.5 pr-1.5 text-xs font-bold uppercase tracking-wider text-white/70 transition-colors hover:text-white ${
              browseDisabled ? DISABLED : ""
            }"
          >
            <span class="hud-ring -inset-px" aria-hidden="true"></span>
            ${translateText("home.see_all")}
            <svg
              viewBox="0 0 20 20"
              fill="currentColor"
              class="size-4"
              aria-hidden="true"
            >
              <path
                fill-rule="evenodd"
                d="M8.22 5.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L11.94 10 8.22 6.28a.75.75 0 0 1 0-1.06Z"
                clip-rule="evenodd"
              />
            </svg>
          </button>
        </div>
        ${this.renderModeViewBody(type)}
      </div>
    `;
  }

  private renderModeViewBody(type: HomeLobbyMode) {
    if (this.lobbies === null || this.offlineForLobbies()) {
      return html`<div class="${MODE_VIEW_PLACEHOLDER_HEIGHT}">
        ${
          this.offlineForLobbies()
            ? this.renderLobbiesUnavailable()
            : html`<div
                class="flex items-center justify-center h-full"
                role="status"
                aria-label=${translateText("common.loading")}
              >
                <span
                  class="size-12 rounded-full border-[5px] border-blue-500/30 border-t-blue-500 animate-spin"
                ></span>
              </div>`
        }
      </div>`;
    }
    const [lead, ...queued] = this.sectionLobbies(type).slice(
      0,
      HOME_MODE_VIEW_LOBBIES,
    );
    if (lead === undefined) {
      return html`<div
        class="hud-clip hud-mono ${MODE_VIEW_PLACEHOLDER_HEIGHT} flex items-center justify-center border border-dashed border-white/10 bg-surface/40 text-xs text-white/40"
      >
        ${translateText("public_lobby.section_empty")}
      </div>`;
    }
    const slots = Array.from(
      { length: HOME_MODE_VIEW_LOBBIES - 1 },
      (_, i) => queued[i],
    );
    return html`
      <div
        class="grid grid-cols-1 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] gap-3 sm:compact:gap-2"
      >
        <div class="flex min-w-0 flex-col gap-2" data-home-lead>
          <div class="hud-frame ${LEAD_CARD_HEIGHT} min-w-0">
            ${this.renderLobbyCard(lead, getGameModeLabel(lead.gameConfig!))}
            <span class="hud-ring" aria-hidden="true"></span>
          </div>
          ${this.renderLeadBar(lead)}
        </div>
        <div
          class="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 lg:grid-rows-3 gap-3 sm:compact:gap-2 min-w-0"
        >
          ${slots.map((lobby, i) =>
            lobby === undefined
              ? html`<div
                  class="hud-clip hud-mono ${QUEUED_CARD_HEIGHT} flex items-center justify-center border border-dashed border-white/10 bg-surface/40 text-[10.5px] text-white/40"
                >
                  ${translateText("home.queue_filling")}
                </div>`
              : html`<div
                  class="hud-frame ${QUEUED_CARD_HEIGHT} min-w-0"
                  style="--hud-c: 12px"
                  data-home-queued
                >
                  ${this.renderLobbyCard(
                    lobby,
                    getGameModeLabel(lobby.gameConfig!),
                    // Its place in the queue: the lead is 1, so this is
                    // "Next", then "#3", "#4". A queued lobby has no start
                    // time of its own, and the default lobby time would read
                    // as if it started with the lead.
                    i === 0
                      ? translateText("home.next")
                      : translateText("home.queue_position", {
                          position: i + 2,
                        }),
                  )}
                  <span class="hud-ring" aria-hidden="true"></span>
                </div>`,
          )}
        </div>
      </div>
    `;
  }

  /** Under the lead card: the big live countdown, players and a Join button. */
  private renderLeadBar(lobby: PublicGameInfo) {
    const joining = this.isJoining(lobby);
    const time = this.getLobbyTimeDisplay(lobby, joining);
    const capacity = lobby.gameConfig?.maxPlayers;
    const disabled = !this.inputValid || this.inLobby;
    // Socket-sourced, like the card: see renderLobbyCard. A lobby the party
    // can't join (or a member who isn't the leader) dims the same way and
    // still takes the click, which says why.
    const party = this.partyCardState(lobby);
    const blocked =
      shouldBlockSocketSourcedAction(
        this.desktopUpdateState,
        this.desktopSessionState,
      ) ||
      party.lockedReason !== undefined ||
      party.partyNote !== undefined;
    return html`
      <div
        class="relative flex items-center gap-4 border border-transparent px-3 py-2"
        style="--hud-c: 10px"
      >
        <span class="hud-fill -inset-px" aria-hidden="true"></span>
        <span class="hud-ring -inset-px" aria-hidden="true"></span>
        <div class="relative flex min-w-0 flex-col leading-tight">
          <span
            class="text-[10px] font-bold uppercase tracking-widest text-white/50"
            >${translateText(
              time.starting ? "public_lobby.starting_game" : "home.starts_in",
            )}</span
          >
          <span
            class="text-2xl font-bold tabular-nums text-white ${
              time.uppercase ? "uppercase text-base" : ""
            }"
            data-home-countdown
            >${time.text}</span
          >
        </div>
        <div class="relative flex min-w-0 flex-col leading-tight">
          <span
            class="text-[10px] font-bold uppercase tracking-widest text-white/50"
            >${translateText("home.players")}</span
          >
          <span class="text-lg font-bold tabular-nums text-white"
            >${lobby.numClients}${
              capacity !== undefined ? `/${capacity}` : ""
            }</span
          >
        </div>
        <button
          @click=${() => this.validateAndJoin(lobby)}
          ?disabled=${disabled}
          aria-disabled=${blocked}
          class="hud-cut relative ml-auto h-11 shrink-0 bg-malibu-blue px-6 lg:px-8 text-sm lg:text-base font-bold uppercase tracking-widest text-white transition-colors hover:bg-aquarius active:bg-malibu-blue/80 ${
            disabled ? DISABLED : blocked ? "opacity-50 cursor-not-allowed" : ""
          }"
          data-home-join
        >
          ${translateText(joining ? "public_lobby.connecting" : "home.join")}
        </button>
      </div>
    `;
  }

  /**
   * Create Lobby · Join Lobby · Solo · Tutorial, kept (private lobbies, the
   * tournament and solo practice depend on them) but low-key: a single row of
   * small text buttons over the modes in the play cluster.
   */
  private renderQuietActions() {
    const actions: {
      label: string;
      onClick: () => void;
      gated: boolean;
      badge?: number;
      tone?: string;
    }[] = [
      {
        label: translateText("main.create"),
        onClick: this.openHostLobby,
        gated: true,
      },
      {
        label: translateText("main.join"),
        onClick: this.openJoinLobby,
        gated: true,
        badge: this.hostedLobbyCount(),
      },
    ];
    const disabled = !this.inputValid || this.inLobby;
    const apiBlocked = shouldBlockMultiplayerAction(
      this.desktopUpdateState,
      this.desktopSessionState,
      this.backendOutage,
    );
    return html`
      <div
        class="scene-quiet flex flex-wrap items-center justify-end gap-x-0.5 gap-y-1 w-full"
        data-home-quiet
      >
        ${actions.map(
          (a, i) => html`
            ${
              i > 0
                ? html`<span class="text-sky-400/40" aria-hidden="true"
                    >·</span
                  >`
                : nothing
            }
            <button
              @click=${a.onClick}
              ?disabled=${disabled}
              aria-disabled=${(a.gated && apiBlocked) || this.inLobby}
              class="hud-link flex items-center gap-1.5 px-1.5 py-1 text-[11px] font-semibold uppercase tracking-wider transition-colors hover:bg-sky-400/[0.06] focus-visible:outline-none ${
                a.tone ?? "text-white/55 hover:text-white"
              } ${
                disabled
                  ? DISABLED
                  : a.gated && apiBlocked
                    ? "opacity-50 cursor-not-allowed"
                    : ""
              }"
            >
              ${a.label}
              ${
                a.badge
                  ? html`<span
                      class="min-w-[1.125rem] rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-[1.125rem] tracking-normal text-white"
                      >${a.badge}</span
                    >`
                  : nothing
              }
            </button>
          `,
        )}
      </div>
    `;
  }

  /**
   * Refuses an API-DEPENDENT action (Create, Ranked, Join by code) and tells
   * the player why. Returns true when the caller should stop.
   *
   * The reachability half applies here -- see the rule at the top of this
   * file: none of these three can resolve a server without the list API. A
   * lobby card goes through blockedFromLobbyJoin below instead.
   *
   * Deliberately NOT implemented with the `disabled` attribute the way
   * renderSmallActionCard handles invalid input: a disabled control (and
   * `pointer-events-none` alongside it) swallows the click, leaving nothing to
   * trigger the wiggle -- and, on the web, nothing to trigger the retry that
   * reportMultiplayerRefusal makes of it. The button stays clickable and
   * merely stops being actionable.
   */
  private blockedFromApiAction(): boolean {
    if (
      !shouldBlockMultiplayerAction(
        this.desktopUpdateState,
        this.desktopSessionState,
        this.backendOutage,
      )
    )
      return false;
    reportMultiplayerRefusal(this.backendOutage);
    return true;
  }

  /**
   * The same, for the public-lobby card: the desktop states still refuse, a
   * list-API outage never does. Its lobby came over a live game-server socket
   * (the rule at the top of this file), so there is no reachability reason to
   * refuse and nothing to retry -- hence `false` to the refusal report, which
   * leaves the desktop wiggle as the only feedback.
   */
  private blockedFromLobbyJoin(): boolean {
    if (
      !shouldBlockSocketSourcedAction(
        this.desktopUpdateState,
        this.desktopSessionState,
      )
    )
      return false;
    reportMultiplayerRefusal(false);
    return true;
  }

  private openRankedMenu = () => {
    if (this.inLobby) return;
    if (this.blockedFromApiAction()) return;
    if (!this.validateUsername()) return;
    window.showPage?.("page-ranked");
  };

  private openDetailedView = (section?: HomeLobbyMode) => {
    if (this.inLobby) return;
    if (!this.validateUsername()) return;
    window.showPage?.("page-detailed-view");
    if (typeof section !== "string") return;
    whenModalLoaded("detailed-view-modal", () => {
      (
        document.querySelector("detailed-view-modal") as DetailedGameViewModal
      )?.showSection(section);
    });
  };

  private openSinglePlayerModal = () => {
    if (this.inLobby) return;
    if (!this.validateUsername()) return;
    whenModalLoaded("single-player-modal", () => {
      if (this.inLobby) return;
      (
        document.querySelector("single-player-modal") as SinglePlayerModal
      )?.open();
    });
  };

  /** New players only: under TUTORIAL_CARD_MAX_GAMES games, Boot Camp not done. */
  private showBootCampChip(): boolean {
    return getGamesPlayed() < TUTORIAL_CARD_MAX_GAMES && !bootcampDone();
  }

  // Handled in Main, which also serves the help page's Boot Camp button.
  private startTutorial = () => {
    if (this.inLobby) return;
    if (!this.validateUsername()) return;
    document.dispatchEvent(new CustomEvent("start-tutorial"));
  };

  private openHostLobby = () => {
    if (this.inLobby) return;
    if (this.blockedFromApiAction()) return;
    if (!this.validateUsername()) return;
    whenModalLoaded("host-lobby-modal", () => {
      if (this.inLobby) return;
      (document.querySelector("host-lobby-modal") as HostLobbyModal)?.open();
    });
  };

  private openJoinLobby = () => {
    if (this.inLobby) return;
    if (this.blockedFromApiAction()) return;
    if (!this.validateUsername()) return;
    whenModalLoaded("join-lobby-modal", () => {
      if (this.inLobby) return;
      (document.querySelector("join-lobby-modal") as JoinLobbyModal)?.open();
    });
  };

  /** Open hosted lobbies waiting in the browser; shown as a chip on the Join button. */
  private hostedLobbyCount(): number {
    return this.lobbies?.games?.hosted?.length ?? 0;
  }

  private isJoining(lobby: PublicGameInfo): boolean {
    if (!this.inLobby) return false;
    if (this.joiningLobbyId) {
      return this.joiningLobbyId === lobby.gameID;
    }
    const ffa = this.lobbies?.games?.["ffa"]?.[0];
    return lobby.gameID === ffa?.gameID;
  }

  private getLobbyTimeDisplay(
    lobby: PublicGameInfo,
    isJoining: boolean,
  ): { text: string; uppercase: boolean; starting?: boolean } {
    if (isJoining) {
      return {
        text: translateText("public_lobby.connecting"),
        uppercase: true,
      };
    }
    const timeRemaining = lobby.startsAt
      ? getSecondsUntilServerTimestamp(lobby.startsAt, this.serverTimeOffset)
      : undefined;
    if (timeRemaining === undefined) {
      return { text: renderDuration(this.defaultLobbyTime), uppercase: false };
    }
    if (timeRemaining > 0) {
      return { text: renderDuration(timeRemaining), uppercase: false };
    }
    // Kept short so the card's countdown pill never crowds its modifier
    // pills: a pulsing dot and "0s" (the pill's tooltip says "Starting…").
    return { text: renderDuration(0), uppercase: false, starting: true };
  }

  private renderLobbyCard(
    lobby: PublicGameInfo,
    titleContent: string | TemplateResult,
    /** Shown in place of the countdown while the lobby has no start time. */
    queueLabel?: string,
  ) {
    const isJoiningThis = this.isJoining(lobby);
    const time =
      queueLabel !== undefined && lobby.startsAt === undefined && !isJoiningThis
        ? { text: queueLabel, uppercase: true, starting: false }
        : this.getLobbyTimeDisplay(lobby, isJoiningThis);

    // Gated, not disabled: `disabled` (which the option below sets, together
    // with pointer-events-none) swallows the click, and the click is what
    // makes the update bar wiggle. `blocked` only dims and reports
    // aria-disabled; validateAndJoin does the refusing.
    //
    // Socket-sourced, so a list-API outage neither dims this nor refuses it:
    // the same predicate validateAndJoin uses, for the reason in the rule at
    // the top of this file.
    const card = lobbyCard({
      lobby,
      subtitle: titleContent,
      timeDisplay: time.text,
      timeDisplayUppercase: time.uppercase,
      starting: time.starting,
      disabled: !this.inputValid || this.inLobby,
      blocked: shouldBlockSocketSourcedAction(
        this.desktopUpdateState,
        this.desktopSessionState,
      ),
      viewerTrusted: this.viewerTrusted,
      heightClass: "h-full",
      compact: queueLabel !== undefined,
      ...this.partyCardState(lobby),
      onClick: () => this.validateAndJoin(lobby),
    });

    if (!isJoiningThis) return card;
    return html`
      <div class="relative w-full h-full">
        ${card}
        <div
          class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl bg-black/60 backdrop-blur-[2px] pointer-events-none ring-2 ring-malibu-blue"
          role="status"
          aria-live="polite"
        >
          <span
            class="size-8 rounded-full border-[3px] border-white/20 border-t-white animate-spin"
          ></span>
          <span class="text-xs font-bold uppercase tracking-widest text-white">
            ${translateText("public_lobby.connecting")}
          </span>
        </div>
      </div>
    `;
  }

  private validateAndJoin(lobby: PublicGameInfo, opts?: { party?: true }) {
    if (this.inLobby) return;
    if (this.blockedFromLobbyJoin()) return;
    if (!this.validateUsername()) return;
    if (!canJoinTrustedLobby(lobby, this.viewerTrusted)) {
      this.showTrustRequired = true;
      return;
    }
    // In a party, a click is the leader's pick (sent as `go`) or a refusal;
    // only the party room's `go` (opts.party) actually joins.
    if (opts?.party !== true && handlePartyLobbyClick(lobby, this.party)) {
      return;
    }

    this.inLobby = true;
    this.joiningLobbyId = lobby.gameID;

    try {
      const dispatched = this.dispatchEvent(
        new CustomEvent("join-lobby", {
          detail: {
            gameID: lobby.gameID,
            source: "public",
            publicLobbyInfo: lobby,
            ...(opts?.party === true ? { party: true } : {}),
          } as JoinLobbyEvent,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
      if (!dispatched) {
        this.inLobby = false;
        this.joiningLobbyId = null;
      }
    } catch {
      this.inLobby = false;
      this.joiningLobbyId = null;
    }
  }
}
