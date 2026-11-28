import type {
  ProgressionConfig,
  PublicProgress,
  Reward,
  TrackFlare,
  UserMeResponse,
} from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { claimReward, getUserMe, invalidateUserMe } from "../Api";
import { showInGameAlert } from "../InGameModal";
import { clampPrestige, MILESTONE_LEVELS } from "../Progression";
import { fetchProgressionConfig } from "../ProgressionApi";
import {
  PROVISIONAL_PROGRESS_CHANGED,
  scoredGames,
  scoredUpTo,
} from "../ProvisionalProgress";
import { claimRewards } from "../RewardClaims";
import { prefersReducedMotion } from "../utilities/ReducedMotion";
import { translateText } from "../Utils";
import { describeFlareCosmetic, type FlareCosmeticView } from "./FlareCosmetic";
import "./LevelBadge";
import { SECTION, SECTION_TITLE } from "./ProgressionSection";
import type { RewardsChangedDetail } from "./RewardsPanel";

// The profile's Progression tab: the reward track and the milestone levels
// reached. The milestones come from the public progress response, so they're
// the same for the player and their visitors; the track adds claim status
// (and a Claim all) for the player themselves.

interface MilestoneSlot {
  level: number;
  reached: boolean;
  at: string | null;
}

interface MilestoneRun {
  prestige: number;
  current: boolean;
  slots: MilestoneSlot[];
}

// Like the other dates the client shows (account, store, friends): the
// viewer's locale, day month year with a short month. Null for a date this
// browser can't read, so the caller drops it rather than show "Invalid Date".
export function formatProgressDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Milestones grouped by run, newest run first. The API still records the run
 * (an account may carry one from before prestige was removed), so the
 * grouping stays; the tab shows only the current run.
 *
 * The API owns which levels are milestones, so every level it records shows.
 * The current run also lists the milestone levels this client knows: reached
 * ones dated (or undated when the level says it was reached but the list has
 * no record of it), the rest as "not yet". Earlier runs list only what they
 * recorded, and a run that recorded nothing is left out.
 */
export function milestoneRuns(progress: PublicProgress): MilestoneRun[] {
  const current = clampPrestige(progress.prestige);
  const byRun = new Map<number, Map<number, string>>();
  for (const m of progress.milestones ?? []) {
    // Any level the API recorded, but never a run past the current one.
    if (!Number.isInteger(m.level) || m.level < 1) continue;
    if (!Number.isInteger(m.prestige) || m.prestige < 0) continue;
    if (m.prestige > current) continue;
    let run = byRun.get(m.prestige);
    if (run === undefined) {
      run = new Map();
      byRun.set(m.prestige, run);
    }
    if (!run.has(m.level)) run.set(m.level, m.at);
  }

  const ascending = (a: number, b: number) => a - b;
  const currentRun = byRun.get(current) ?? new Map<number, string>();
  const currentLevels = [
    ...new Set([...MILESTONE_LEVELS, ...currentRun.keys()]),
  ].sort(ascending);
  const runs: MilestoneRun[] = [
    {
      prestige: current,
      current: true,
      slots: currentLevels.map((level) => {
        const at = currentRun.get(level) ?? null;
        return {
          level,
          reached: at !== null || progress.level >= level,
          at,
        };
      }),
    },
  ];
  const earlier = [...byRun.keys()]
    .filter((p) => p < current)
    .sort((a, b) => b - a);
  for (const prestige of earlier) {
    const run = byRun.get(prestige)!;
    runs.push({
      prestige,
      current: false,
      slots: [...run.keys()]
        .sort(ascending)
        .map((level) => ({ level, reached: true, at: run.get(level)! })),
    });
  }
  return runs;
}

// The pop-in: every item in one sequence, in document order, a step apart;
// items past the cap share its delay.
const POP_STEP_MS = 55;
export const POP_CAP = 12;
const POP_MS = 380;

// How long the tab waits for the track (the config, and whether this is the
// viewer's own profile) before showing the rest without it.
const TRACK_WAIT_MS = 2500;

type RewardTrackModule = typeof import("./RewardTrack");

// The reward track is most of this tab's code and only ever shows here, so
// it stays out of the startup bundle: fetched the first time the tab opens,
// alongside the data the tab already waits for. A failed fetch is tried
// again the next time.
let rewardTrackModule: Promise<RewardTrackModule> | null = null;
function loadRewardTrack(): Promise<RewardTrackModule> {
  rewardTrackModule ??= import("./RewardTrack").catch((err: unknown) => {
    rewardTrackModule = null;
    throw err;
  });
  return rewardTrackModule;
}

// The opening that last popped in. Each opening of the profile has a new key,
// so only the latest is ever shown again.
let lastPoppedKey: string | undefined;

interface TrackData {
  config: ProgressionConfig;
  // The owner's unclaimed rewards; null when the viewer isn't the player.
  rewards: Reward[] | null;
  // The progress of the /users/@me copy those rewards came from: they say
  // nothing of levels it hadn't reached.
  rewardsFrom: { prestige: number; level: number; lifetimeXp: number } | null;
  model: RewardTrackModule["rewardTrackModel"];
}

// The owner's rewards, and the progress they were read with.
function ownRewards(
  me: UserMeResponse | false,
  publicId: string | null,
): Pick<TrackData, "rewards" | "rewardsFrom"> {
  if (me === false || me.player.publicId !== publicId) {
    return { rewards: null, rewardsFrom: null };
  }
  return {
    rewards: me.player.rewards ?? [],
    rewardsFrom: me.player.progress ?? null,
  };
}

@customElement("profile-progression")
export class ProfileProgression extends LitElement {
  @property({ attribute: false }) progress: PublicProgress | null = null;
  // Whose profile this is: the track shows claim status to them alone.
  @property({ attribute: false }) publicId: string | null = null;
  // Set when `progress` is provisional (the player's own, counting XP from
  // games still waiting to be scored): the confirmed level. The levels past
  // it are pending on the track, and their milestones not reached yet.
  @property({ attribute: false }) confirmedLevel: number | null = null;
  // The level counts XP from games the API hasn't scored yet.
  @property({ type: Boolean }) provisional = false;
  // Names one opening of the profile: the tab pops in once per key, however
  // often it's shown again (a tab switch builds a new element). Without a
  // key it pops in once per element.
  @property({ attribute: false }) popKey: string | undefined = undefined;

  // Replaceable for tests and previews.
  loadConfig: () => Promise<ProgressionConfig | false> = fetchProgressionConfig;
  loadUserMe: typeof getUserMe = getUserMe;
  claim: typeof claimReward = claimReward;
  alert: (message: string) => Promise<unknown> = showInGameAlert;
  describeCosmetic: (flare: TrackFlare) => Promise<FlareCosmeticView | null> =
    describeFlareCosmetic;
  loadTrackModule: () => Promise<RewardTrackModule> = loadRewardTrack;

  @state() private ready = false;
  @state() private track: TrackData | null = null;
  @state() private claiming = false;
  private loadedFor: string | null | undefined = undefined;
  private loadToken = 0;
  // Bumped when the tab goes away: a Claim all in progress stops there.
  private claimToken = 0;
  private popDecided = false;
  private popping = false;
  private popTimer: ReturnType<typeof setTimeout> | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    ensureProfileProgressionStyles();
    document.addEventListener("userMeResponse", this.onUserMe);
    document.addEventListener(PROVISIONAL_PROGRESS_CHANGED, this.onScored);
    // Back after a Claim all was cut short: its button works again, and the
    // track is read afresh (loadedFor was cleared).
    if (this.claiming) this.claiming = false;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    document.removeEventListener(PROVISIONAL_PROGRESS_CHANGED, this.onScored);
    this.claimToken++;
    if (this.popTimer !== null) clearTimeout(this.popTimer);
    this.popTimer = null;
    this.endPop();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed);
    if (this.progress !== null && this.publicId !== this.loadedFor) {
      this.loadedFor = this.publicId;
      void this.loadTrack(this.publicId);
    }
  }

  // The track needs its own code, the reward config, and whether the viewer
  // is this player (their unclaimed rewards then give each level's status).
  // The tab holds for it, so everything pops in together in order; past
  // TRACK_WAIT_MS the rest shows without it, and the track joins on arrival.
  private async loadTrack(publicId: string | null): Promise<void> {
    const token = ++this.loadToken;
    this.ready = false;
    this.track = null;
    const timer = setTimeout(() => {
      if (token === this.loadToken) this.ready = true;
    }, TRACK_WAIT_MS);
    const [config, me, trackModule] = await Promise.all([
      this.loadConfig().catch(() => false as const),
      this.loadOwnAccount(publicId),
      this.loadTrackModule().catch((err: unknown) => {
        console.warn("ProfileProgression: reward track failed to load", err);
        return null;
      }),
    ]);
    clearTimeout(timer);
    if (token !== this.loadToken) return;
    this.track =
      trackModule !== null &&
      config !== false &&
      trackModule.trackHasRewards(config)
        ? {
            config,
            ...ownRewards(me, publicId),
            model: trackModule.rewardTrackModel,
          }
        : null;
    this.ready = true;
  }

  // The owner's account broadcast afresh: its rewards replace the track's.
  private onUserMe = (event: Event): void => {
    const me = (event as CustomEvent<UserMeResponse | false>).detail;
    const track = this.track;
    if (!track?.rewards || me === false || !me?.player) return;
    if (me.player.publicId !== this.publicId) return;
    this.track = { ...track, ...ownRewards(me, this.publicId) };
  };

  // A game was scored that the track's rewards copy doesn't include (no
  // broadcast brought a newer one): read the owner's rewards again.
  private onScored = (event: Event): void => {
    const track = this.track;
    if (!track?.rewards || scoredGames(event).length === 0) return;
    if ((track.rewardsFrom?.lifetimeXp ?? 0) >= scoredUpTo(event)) return;
    const publicId = this.publicId;
    void this.loadOwnAccount(publicId).then((me) => {
      if (this.track !== track || me === false) return;
      this.track = { ...track, ...ownRewards(me, publicId) };
    });
  };

  // Past the level the rewards copy had reached, a passed level with no
  // reward row is pending, not Claimed: the copy predates it.
  private trackConfirmedLevel(progress: PublicProgress): number | null {
    const from = this.track?.rewardsFrom;
    const limit = this.confirmedLevel;
    if (!from || from.prestige !== progress.prestige) return limit;
    return from.level < (limit ?? progress.level) ? from.level : limit;
  }

  // /users/@me when the viewer is this player, else false or another
  // player's account. The page's copy is cached from load and misses the
  // games played since, and a passed level with no reward row reads as
  // claimed, so on the player's own profile it is read afresh.
  private async loadOwnAccount(
    publicId: string | null,
  ): Promise<Awaited<ReturnType<typeof getUserMe>>> {
    if (publicId === null) return false;
    const cached = await this.loadUserMe().catch(() => false as const);
    if (cached === false || cached.player.publicId !== publicId) return cached;
    invalidateUserMe();
    return this.loadUserMe().catch(() => false as const);
  }

  // Claims this run's level rewards one by one — never another kind of
  // reward (a subscription daily, a win's Caps) — then tells the page, like
  // RewardsPanel does. Closing the tab stops it after the claim in flight.
  private async claimAll(): Promise<void> {
    const track = this.track;
    const progress = this.progress;
    if (this.claiming || track === null || progress === null) return;
    const owned = track.rewards;
    if (owned === null) return;
    // The model's claim leaves held rewards out (claimRewards would skip
    // them anyway).
    const ids = new Set(
      track.model(
        progress,
        track.config,
        owned,
        this.trackConfirmedLevel(progress),
      ).claim?.ids ?? [],
    );
    const toClaim = owned.filter((r) => ids.has(r.id));
    if (toClaim.length === 0) return;
    const token = this.claimToken;
    this.claiming = true;
    try {
      const run = await claimRewards(toClaim, {
        claim: this.claim,
        stopped: () => token !== this.claimToken,
      });
      let currency: RewardsChangedDetail["currency"] = run.currency;
      const claimed = new Set(run.claimedIds);
      // Refused as held (held after all: this copy of the account was stale).
      // Not claimed, so they stay; marked held here, they aren't offered
      // again even if the account can't be re-read.
      const holds = new Map(run.held.map((h) => [h.id, h.held]));
      // Some were claimed already (another tab or device): credited once all
      // the same. Or some were held after all. Either way the account is
      // re-read below.
      const resync =
        run.creditedIds.length < run.claimedIds.length || holds.size > 0;
      if (token !== this.claimToken) {
        // Gone: nothing here to update. The page reads the account afresh
        // (the claims dropped its cached copy), and so does this tab if it
        // comes back.
        this.loadedFor = undefined;
        return;
      }
      if (claimed.size > 0 || holds.size > 0) {
        let rewards = owned
          .filter((r) => !claimed.has(r.id))
          .map((r) => {
            const held = holds.get(r.id);
            return held === undefined ? r : { ...r, held };
          });
        if (resync) {
          const me = await this.loadUserMe().catch(() => false as const);
          if (me !== false) {
            rewards = me.player.rewards ?? [];
            currency = me.player.currency ?? currency;
          }
        }
        if (this.track === track) this.track = { ...track, rewards };
        this.dispatchEvent(
          new CustomEvent<RewardsChangedDetail>("rewards-changed", {
            detail: { currency, rewards },
            bubbles: true,
            composed: true,
          }),
        );
      }
      if (run.failed) {
        await this.alert(translateText("account_modal.claim_failed"));
      }
    } finally {
      if (token === this.claimToken) this.claiming = false;
    }
  }

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    if (!this.ready || this.progress === null) return;
    if (!this.popDecided) {
      this.popDecided = true;
      this.startPop();
    }
    if (this.popping) void this.orderPop();
  }

  // Decided on the first render with content, so nothing shows at rest and
  // then jumps into its entrance.
  private startPop(): void {
    const key = this.popKey;
    if (key !== undefined) {
      if (key === lastPoppedKey) return;
      lastPoppedKey = key;
    }
    if (prefersReducedMotion()) return;
    this.popping = true;
    this.classList.add("pp-anim");
    // Once every item has popped the sequence is dropped: the items are at
    // rest either way, and a later change (the claim bar going away) can't
    // re-time them.
    this.popTimer = setTimeout(
      () => {
        this.popTimer = null;
        this.endPop();
      },
      POP_CAP * POP_STEP_MS + POP_MS + 200,
    );
  }

  private endPop(): void {
    this.popping = false;
    this.classList.remove("pp-anim");
  }

  // Numbers every item in document order — the track's (a child element, so
  // after its own render), the history's, the milestones' — and starts the
  // next milestone's breathing ring after its own pop.
  private async orderPop(): Promise<void> {
    const track = this.querySelector<LitElement>("reward-track");
    if (track !== null) await track.updateComplete;
    if (!this.popping) return;
    const items = [...this.querySelectorAll<HTMLElement>("[data-pp]")];
    items.forEach((el, n) =>
      el.style.setProperty("--i", String(Math.min(n, POP_CAP))),
    );
    const next = this.querySelector<HTMLElement>("[data-next-milestone]");
    const at = next === null ? 0 : Math.min(items.indexOf(next), POP_CAP);
    this.style.setProperty(
      "--ring-delay",
      `${Math.max(0, at) * POP_STEP_MS + POP_MS}ms`,
    );
  }

  render() {
    const progress = this.progress;
    if (progress === null || !this.ready) return nothing;
    const track = this.track;
    return html`
      ${
        track === null
          ? nothing
          : html`<reward-track
              .progress=${progress}
              .config=${track.config}
              .rewards=${track.rewards}
              .confirmedLevel=${this.trackConfirmedLevel(progress)}
              .provisional=${this.provisional}
              .claiming=${this.claiming}
              .describeCosmetic=${this.describeCosmetic}
              @claim-all=${() => void this.claimAll()}
            ></reward-track>`
      }
      ${this.renderMilestones(
        this.confirmedLevel === null
          ? progress
          : { ...progress, level: this.confirmedLevel },
      )}
    `;
  }

  private renderMilestones(progress: PublicProgress): TemplateResult {
    return html`
      <section class=${SECTION} data-milestones>
        <h3 class="mb-3.5 ${SECTION_TITLE}">
          ${translateText("player_profile.milestones")}
        </h3>
        ${this.renderRun(milestoneRuns(progress)[0])}
      </section>
    `;
  }

  // The current run's milestones (milestoneRuns always lists it first).
  private renderRun(run: MilestoneRun): TemplateResult {
    const next = run.current ? run.slots.find((s) => !s.reached) : undefined;
    return html`
      <div
        class="mb-4 last:mb-0"
        data-milestone-run=${run.prestige}
        ?data-current-run=${run.current}
      >
        <div class="flex flex-wrap gap-2.5">
          ${run.slots.map((slot) => this.renderSlot(slot, slot === next))}
        </div>
      </div>
    `;
  }

  private renderSlot(
    slot: MilestoneSlot,
    // The current run's next milestone: less faded, with a breathing ring.
    next: boolean,
  ): TemplateResult {
    const date = slot.at === null ? null : formatProgressDate(slot.at);
    const caption = slot.reached
      ? date
      : translateText("player_profile.milestone_not_yet");
    return html`
      <div
        class="flex w-[78px] flex-col items-center gap-1.5 ${
          slot.reached ? "" : "opacity-30"
        }"
        data-milestone=${slot.level}
        ?data-reached=${slot.reached}
        ?data-next-milestone=${next}
        data-pp
      >
        <level-badge .level=${slot.level} .size=${40}></level-badge>
        ${
          caption === null
            ? nothing
            : html`<div
                class="text-center text-[11px] text-white/55"
                data-caption
              >
                ${caption}
              </div>`
        }
      </div>
    `;
  }
}

const STYLE_ID = "profile-progression-styles";

function ensureProfileProgressionStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = PROFILE_PROGRESSION_CSS;
  document.head.appendChild(style);
}

// One keyframe for every item, filling both ways: hidden through its own
// delay, at rest after. Nothing here is !important, so the pop always owns
// opacity while it runs.
const PROFILE_PROGRESSION_CSS = /* css */ `
profile-progression.pp-anim [data-pp] {
  animation: pp-pop ${POP_MS}ms cubic-bezier(0.2, 0.9, 0.3, 1.3) both;
  animation-delay: calc(var(--i, 0) * ${POP_STEP_MS}ms);
}
@keyframes pp-pop {
  from { opacity: 0; transform: translateY(8px) scale(0.8); }
}
profile-progression [data-next-milestone] { opacity: 0.6; }
profile-progression [data-next-milestone] level-badge {
  border-radius: 9999px;
  outline: 2px dashed rgba(250, 204, 21, 0.6);
  outline-offset: 3px;
  animation: pp-breathe 2.4s ease-in-out var(--ring-delay, 0ms) infinite;
}
@keyframes pp-breathe {
  0%, 100% { outline-color: rgba(250, 204, 21, 0.25); }
  50% { outline-color: rgba(250, 204, 21, 0.85); }
}
@media (prefers-reduced-motion: reduce) {
  profile-progression.pp-anim [data-pp],
  profile-progression [data-next-milestone] level-badge { animation: none; }
}
`;
