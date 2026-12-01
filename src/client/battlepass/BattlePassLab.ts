import { assetUrl } from "@openfront/shared/AssetUrls";
import type { AdminGrantRequest } from "@openfront/shared/FrontlinerApiSchemas";
import {
  type CatalogExtra,
  extraUnlocked,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  crateBonusSkin,
  passPlutonium,
  RANKED_COMMON_SKINS,
  trackDuplicatePlutonium,
} from "@openfront/shared/FrontlinerRewards";
import {
  css,
  html,
  LitElement,
  nothing,
  PropertyValues,
  TemplateResult,
} from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { topoArt } from "../components/page/TopoArt";
import { EFFECTS_TIER_CHANGED_EVENT, isLowEffects } from "../EffectsQuality";
import { onGamePortal } from "../PortalFlag";
import { translateText } from "../Translate";
import { UserSettings } from "../UserSettings";
import { CrateKind, crateArt } from "./CrateArt";
import "../AdRewardButton";
import { CrateAudio } from "./CrateAudio";
import "./CrateOpening";
import { battlePassLabAvailable } from "./OpenLab";
import { rarityHostVars } from "./Rarity";
import {
  crateOddsLine,
  crateOffer,
  firstTicketLevel,
  formatChance,
  nextTicketLevel,
  passExtrasAt,
  passOffer,
  seasonSkinIds,
  xpRules,
} from "./SeasonOffer";
import { LEGENDARY_SKIN_ID, skinById, skinPool, TestSkin } from "./Skins";
import { skinSwatch, skinSwatchStyles } from "./SkinSwatch";
import {
  ClaimResult,
  CrateOutcome,
  MAX_LEVEL,
  PassReward,
  passReward,
  TEST_STATE_CHANGED,
  TEST_STATE_SYNCED,
  testState,
  Track,
  XP_PER_LEVEL,
} from "./TestState";
import {
  VAULT_TIMING,
  vaultBackground,
  vaultDoors,
  vaultStyles,
} from "./VaultFx";

/**
 * The sandbox's host tools: the local dev build without FRONTLINER_API only.
 * With the API, admins get host tools that grant through /papi/admin/grant.
 */
export function hostToolsEnabled(): boolean {
  return !testState.remote && battlePassLabAvailable();
}

/** Remote mode: an admin grant to this account, then a re-read. */
async function grantToSelf(
  req: Omit<AdminGrantRequest, "publicId">,
): Promise<boolean> {
  if (!testState.publicId) return false;
  const api = await import("../FrontlinerApi");
  const res = await api.adminGrant({ publicId: testState.publicId, ...req });
  if (!res.ok) return false;
  await testState.refresh();
  return true;
}

type Tab = "pass" | "crates" | "collection";

interface Opening {
  /** Each opening gets a fresh <bp-crate-opening>, never a reused one. */
  id: number;
  crate: CrateKind;
  outcome: CrateOutcome;
  host: boolean;
  preview: boolean;
  /** Its sound, unlocked inside the Open click (the only place it can be). */
  audio: CrateAudio;
}

interface FlyingCap {
  id: number;
  x: number;
  y: number;
  delay: number;
}

const CAPS_ICON = () => assetUrl("images/BottleCapIcon.svg");
const PLUTONIUM_ICON = () => assetUrl("images/PlutoniumIcon.svg");
const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`battle_pass_lab.${key}`, params);
/** A flag's, crown's or bomb effect's name (the Inventory's names). */
const extraName = (e: CatalogExtra) =>
  translateText(`frontliner_cosmetics.${e.id}`);
const extraKind = (e: CatalogExtra) => t(`extra_kind_${e.kind}`);
const LEVELS = Array.from({ length: MAX_LEVEL }, (_, i) => i + 1);
/** Set once the explainer has been seen (or dismissed) on this browser. */
const EXPLAINER_SEEN_KEY = "frontliner.battlePass.explainerSeen";

function explainerSeen(): boolean {
  try {
    return localStorage.getItem(EXPLAINER_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function markExplainerSeen(): void {
  try {
    localStorage.setItem(EXPLAINER_SEEN_KEY, "1");
  } catch {
    // Private mode or blocked storage: it shows again next time, no harm.
  }
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * How the lab comes in: the vault doors, a plain fade under reduced motion,
 * then "done" (nothing extra in the DOM).
 */
type Intro = "doors" | "fade" | "done";

/**
 * The battle pass test lab: the pass with its level track, reward crates, the
 * skin collection and (dev build only) host tools. All state is the in-memory
 * testState; nothing is saved anywhere.
 */
@customElement("bp-test-lab")
export class BattlePassLab extends LitElement {
  @state() private tab: Tab = "pass";
  @state() private opening: Opening | null = null;
  @state() private previewSkin: TestSkin | null = null;
  @state() private shownCaps = testState.caps;
  @state() private floaters: { id: number; text: string }[] = [];
  /** "+5 Plutonium" under the Plutonium chip after a claim. */
  @state() private puFloaters: { id: number; text: string }[] = [];
  @state() private flyingCaps: FlyingCap[] = [];
  @state() private toast: {
    id: number;
    text: string;
    kind: "info" | "level";
  } | null = null;
  @state() private hostOpen = false;
  /** Remote mode: the signed-in account is an admin (host tools shown). */
  @state() private isAdmin = false;
  /** Remote mode: a crate open is waiting for the server's result. */
  @state() private pendingOpen = false;
  @state() private levelInput = 10;
  @state() private capsInput = 500;
  @state() private previewCrate: CrateKind = "common";
  @state() private previewResult = "nothing";
  @state() private intro: Intro = "done";
  /** The "how it works" explainer (first visit, and the header's info button). */
  @state() private helpOpen = false;
  /** Set by openBattlePassLab: made inside the nav click, for the door cue. */
  introAudioContext: AudioContext | null = null;
  private introAudio: CrateAudio | null = null;
  private introTimers: ReturnType<typeof setTimeout>[] = [];
  @query(".caps-chip img") private capsEl!: HTMLElement;
  @query(".track-scroller") private scroller!: HTMLElement;

  private nextId = 1;
  private countRaf = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private scrolledOnce = false;

  connectedCallback() {
    super.connectedCallback();
    testState.addEventListener(TEST_STATE_CHANGED, this.onState);
    testState.addEventListener(TEST_STATE_SYNCED, this.onSynced);
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener(EFFECTS_TIER_CHANGED_EVENT, this.onEffectsTier);
    this.onVisibility();
    this.onEffectsTier();
    this.startIntro();
    if (testState.remote) {
      // A reload (or another tab) may have changed it: always re-read.
      void testState.refresh();
      void import("../FrontlinerApi")
        .then((api) => api.isAdminAccount())
        .then((admin) => (this.isAdmin = admin));
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    testState.removeEventListener(TEST_STATE_CHANGED, this.onState);
    testState.removeEventListener(TEST_STATE_SYNCED, this.onSynced);
    document.removeEventListener("keydown", this.onKey);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener(EFFECTS_TIER_CHANGED_EVENT, this.onEffectsTier);
    for (const id of this.introTimers) clearTimeout(id);
    this.introTimers = [];
    this.introAudio?.dispose();
    this.introAudio = null;
    cancelAnimationFrame(this.countRaf);
    // Closing the lab mid-opening silences it at once.
    this.opening?.audio.dispose();
  }

  protected updated(changed: PropertyValues) {
    if (this.tab === "pass" && (!this.scrolledOnce || changed.has("tab"))) {
      this.scrolledOnce = true;
      this.scrollToLevel(testState.level, "instant");
    }
  }

  private onState = () => this.requestUpdate();

  /** The background grid stands still while the tab is hidden. */
  private onVisibility = () => {
    this.toggleAttribute("bg-paused", document.hidden);
  };

  /**
   * Low effects (EffectsQuality.ts): a still vault grid, a short fade instead
   * of the doors, no backdrop blur and no looping glows.
   */
  private onEffectsTier = () => {
    this.toggleAttribute("fx-low", isLowEffects());
  };

  /**
   * The opening: the vault doors part (with their cue, if the nav click made
   * an AudioContext), the content slides in, and the doors leave the DOM.
   * They never take a click. Reduced motion or low effects: a quick fade and
   * no sound.
   * A first visit then opens the explainer.
   */
  private startIntro() {
    const reduced = reducedMotion() || isLowEffects();
    this.intro = reduced ? "fade" : "doors";
    const ctx = this.introAudioContext;
    this.introAudioContext = null;
    if (ctx && !reduced) {
      const audio = new CrateAudio();
      audio.adopt(ctx);
      this.introAudio = audio;
      const started = performance.now();
      const cue = () => {
        // Too late to line up with the doors: stay silent.
        const elapsed = performance.now() - started;
        if (elapsed < VAULT_TIMING.partAt)
          audio.vaultOpen((VAULT_TIMING.partAt - elapsed) / 1000);
      };
      if (ctx.state === "running") cue();
      else void ctx.resume().then(cue, () => undefined);
      // Long after the cue's tail: close the context.
      this.later(2500, () => {
        audio.dispose();
        if (this.introAudio === audio) this.introAudio = null;
      });
    } else if (ctx) void ctx.close().catch(() => undefined);
    this.later(reduced ? 0 : VAULT_TIMING.doneAt, () => {
      this.intro = "done";
      if (!explainerSeen()) this.helpOpen = true;
    });
  }

  private later(ms: number, fn: () => void) {
    this.introTimers.push(setTimeout(fn, ms));
  }

  private closeHelp() {
    this.helpOpen = false;
    markExplainerSeen();
  }

  /** Remote: the server's state replaced ours; show its CAPS without a count-up. */
  private onSynced = () => {
    cancelAnimationFrame(this.countRaf);
    this.shownCaps = testState.caps;
    if (this.tab === "pass")
      void this.updateComplete.then(() =>
        this.scrollToLevel(testState.level, "instant"),
      );
  };

  /** Host tools: the sandbox's in dev, the admin grant ones with the API. */
  private hostTools(): boolean {
    return testState.remote ? this.isAdmin : hostToolsEnabled();
  }

  /** Remote: a server refusal as a toast. */
  private showError(code: string) {
    this.showToast(
      code === "signed_out" || code === "unauthorized"
        ? t("sign_in_required")
        : code === "rate_limited"
          ? t("error_rate_limited")
          : code === "no_ticket"
            ? t("no_tickets")
            : t("error_generic"),
    );
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || this.opening) return;
    if (this.helpOpen) this.closeHelp();
    else if (this.previewSkin) this.previewSkin = null;
    else if (this.hostOpen) this.hostOpen = false;
    else this.remove();
  };

  private showToast(text: string, kind: "info" | "level" = "info") {
    this.toast = { id: this.nextId++, text, kind };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toast = null), 2800);
  }

  private scrollToLevel(level: number, behavior: ScrollBehavior = "smooth") {
    const el = this.scroller?.querySelector<HTMLElement>(
      `[data-level="${level}"]`,
    );
    if (!el || !this.scroller) return;
    const left =
      el.offsetLeft - this.scroller.clientWidth / 2 + el.clientWidth / 2;
    this.scroller.scrollTo({ left, behavior });
  }

  private scrollTrack(dir: -1 | 1) {
    this.scroller?.scrollBy({
      left: dir * this.scroller.clientWidth * 0.8,
      behavior: "smooth",
    });
  }

  // --- CAPS collection animation ---------------------------------------------

  private collectCaps(amount: number, origin?: { x: number; y: number }) {
    if (amount <= 0) return;
    const from = this.shownCaps;
    testState.addCaps(amount);
    const to = testState.caps;

    const id = this.nextId++;
    this.floaters = [
      ...this.floaters,
      { id, text: `+${amount.toLocaleString()} CAPS` },
    ];
    setTimeout(
      () => (this.floaters = this.floaters.filter((f) => f.id !== id)),
      1800,
    );

    const target = this.capsEl?.getBoundingClientRect();
    const ox = origin?.x ?? window.innerWidth / 2;
    const oy = origin?.y ?? window.innerHeight / 2;
    const n = Math.min(12, 4 + Math.floor(amount / 150));
    const caps: FlyingCap[] = Array.from({ length: n }, (_, i) => ({
      id: this.nextId++,
      x: ox + (Math.random() - 0.5) * 90,
      y: oy + (Math.random() - 0.5) * 60,
      delay: i * 0.045,
    }));
    this.flyingCaps = [...this.flyingCaps, ...caps];
    this.style.setProperty("--cap-tx", `${target ? target.left : 40}px`);
    this.style.setProperty("--cap-ty", `${target ? target.top : 40}px`);
    setTimeout(() => {
      const done = new Set(caps.map((c) => c.id));
      this.flyingCaps = this.flyingCaps.filter((c) => !done.has(c.id));
    }, 1600);

    cancelAnimationFrame(this.countRaf);
    const start = performance.now() + 500;
    const dur = 1000;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / dur));
      const eased = 1 - (1 - k) ** 3;
      this.shownCaps = Math.round(from + (to - from) * eased);
      if (k < 1) this.countRaf = requestAnimationFrame(step);
      else
        this.capsEl?.animate(
          [
            { transform: "scale(1)" },
            { transform: "scale(1.2)" },
            { transform: "scale(1)" },
          ],
          { duration: 400, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
    };
    this.countRaf = requestAnimationFrame(step);
  }

  // --- Pass ------------------------------------------------------------------

  private claim(
    list: { track: Track; level: number }[],
    origin?: { x: number; y: number },
  ) {
    if (list.length === 0) {
      this.showToast(t("nothing_to_claim"));
      return;
    }
    if (testState.remote) {
      void testState.claimRemote(list).then((got) => {
        if ("error" in got) this.showError(got.error);
        else this.showClaimed(got, origin);
      });
      return;
    }
    this.showClaimed(testState.claim(list), origin);
  }

  private showClaimed(got: ClaimResult, origin?: { x: number; y: number }) {
    this.collectCaps(got.caps, origin);
    if (got.plutonium > 0) this.floatPlutonium(got.plutonium);
    const parts: string[] = [];
    if (got.plutonium)
      parts.push(t("n_plutonium", { n: got.plutonium.toLocaleString() }));
    if (got.common) parts.push(t("n_common_tickets", { n: got.common }));
    if (got.rare) parts.push(t("n_rare_tickets", { n: got.rare }));
    for (const id of got.skins) {
      const s = skinById(id);
      if (!s) continue;
      const name = t(`skins.${s.nameKey}`);
      parts.push(
        got.duplicates.includes(id)
          ? t("duplicate_paid", {
              name,
              n: trackDuplicatePlutonium(id).toLocaleString(),
            })
          : name,
      );
    }
    if (parts.length) this.showToast(t("claimed", { list: parts.join(" · ") }));
  }

  /** "+5 Plutonium" floats under the Plutonium chip, which pulses. */
  private floatPlutonium(amount: number) {
    const id = this.nextId++;
    this.puFloaters = [
      ...this.puFloaters,
      { id, text: t("n_plutonium", { n: amount.toLocaleString() }) },
    ];
    setTimeout(
      () => (this.puFloaters = this.puFloaters.filter((f) => f.id !== id)),
      1800,
    );
    this.renderRoot
      .querySelector(".pu-chip img")
      ?.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1.25)" },
          { transform: "scale(1)" },
        ],
        { duration: 450, delay: 300, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
  }

  private claimOne(track: Track, level: number, e: Event) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.claim([{ track, level }], {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
    });
  }

  private addXp(amount: number) {
    if (testState.remote) {
      const before = testState.level;
      void grantToSelf({ xp: amount }).then((ok) => {
        if (!ok) this.showError("grant_failed");
        else if (testState.level > before)
          this.showToast(t("level_up", { level: testState.level }), "level");
      });
      return;
    }
    const gained = testState.addXp(amount);
    if (gained > 0) {
      this.showToast(t("level_up", { level: testState.level }), "level");
      void this.updateComplete.then(() => this.scrollToLevel(testState.level));
    }
  }

  // --- Crates ------------------------------------------------------------------

  /**
   * Starts an opening. Called only from an Open click: the crate's sound is
   * created and unlocked here, inside that gesture, and nowhere else.
   */
  private startOpening(
    crate: CrateKind,
    outcome: CrateOutcome,
    host: boolean,
    preview: boolean,
    audio: CrateAudio = this.unlockedAudio(),
  ) {
    if (this.opening) {
      audio.dispose();
      return;
    }
    this.opening = {
      id: this.nextId++,
      crate,
      outcome,
      host,
      preview,
      audio,
    };
  }

  /** A crate's sound, unlocked: call only inside the Open click. */
  private unlockedAudio(): CrateAudio {
    const audio = new CrateAudio();
    audio.unlock();
    return audio;
  }

  private openCrate(crate: CrateKind) {
    if (this.opening || this.pendingOpen) return;
    if (testState.remote) {
      // The server rolls; the animation and audio only play its result. The
      // sound is unlocked here, inside the click, before the request.
      const audio = this.unlockedAudio();
      this.pendingOpen = true;
      void testState
        .openCrateRemote(crate)
        .then((res) => {
          if ("error" in res) {
            audio.dispose();
            this.showError(res.error);
            return;
          }
          this.startOpening(crate, res.outcome, false, false, audio);
        })
        .finally(() => (this.pendingOpen = false));
      return;
    }
    const outcome = testState.openCrate(crate);
    if (!outcome) {
      this.showToast(t("no_tickets"));
      return;
    }
    this.startOpening(crate, outcome, false, false);
  }

  private hostOpenCrate(crate: CrateKind) {
    if (this.opening) return;
    const outcome = testState.openCrate(crate, true);
    if (outcome) this.startOpening(crate, outcome, true, false);
  }

  private hostPreview() {
    const outcome: CrateOutcome =
      this.previewResult === "nothing"
        ? { kind: "nothing" }
        : { kind: "skin", skinId: this.previewResult };
    this.startOpening(this.previewCrate, outcome, true, true);
  }

  private onCollect(e: CustomEvent<CrateOutcome>) {
    const o = this.opening;
    this.opening = null;
    o?.audio.dispose();
    if (!o || o.preview) return;
    if (testState.remote) {
      testState.collectRemote(e.detail);
      if (e.detail.kind !== "skin") return;
      const skin = skinById(e.detail.skinId);
      const name = skin ? t(`skins.${skin.nameKey}`) : e.detail.skinId;
      if (e.detail.duplicate) {
        this.collectCaps(e.detail.refundCaps ?? 0);
        this.showToast(
          t("duplicate_refund", { name, caps: e.detail.refundCaps ?? 0 }),
        );
      } else this.showToast(t("added", { name }));
      return;
    }
    if (e.detail.kind === "skin") {
      testState.grantSkin(e.detail.skinId, o.host ? "host" : "crate");
      const skin = skinById(e.detail.skinId);
      if (skin)
        this.showToast(t("added", { name: t(`skins.${skin.nameKey}`) }));
    }
  }

  // --- Reward pieces -------------------------------------------------------------

  private rewardIcon(r: PassReward): TemplateResult {
    if (r.type === "caps")
      return html`<img class="ri-caps" src=${CAPS_ICON()} alt="" />`;
    if (r.type === "ticket")
      return html`<span class="ticket ${r.crate}"></span>`;
    const s = skinById(r.skinId);
    return html`<span
      class="ri-skin ${s?.rarity ?? ""}"
      style="--accent:${s?.accent ?? "#fff"}"
      >${skinSwatch(r.skinId, { scale: 384, border: 2 })}</span
    >`;
  }

  private rewardLabel(r: PassReward): string {
    if (r.type === "caps") return `${r.amount.toLocaleString()} CAPS`;
    if (r.type === "ticket")
      return t(r.crate === "rare" ? "n_rare_tickets" : "n_common_tickets", {
        n: r.count,
      });
    const s = skinById(r.skinId);
    return s ? t(`skins.${s.nameKey}`) : "";
  }

  /** The level's Plutonium, on top of its reward (most levels: none). */
  private plutoniumBadge(track: Track, level: number, cls: string) {
    const n = passPlutonium(track, level);
    if (n <= 0) return nothing;
    // The tile is narrow: "+25" by the Plutonium icon (its tooltip says the
    // rest); the Next reward card spells it out.
    const short = cls === "tile-pu";
    return html`<span class=${cls}
      ><img src=${PLUTONIUM_ICON()} alt="" /><span
        >${short ? `+${n}` : t("n_plutonium", { n })}</span
      >${short ? html`<span class="sr-only"> ${t("plutonium")}</span>` : nothing}</span
    >`;
  }

  /** The tile's tooltip: the reward, plus its Plutonium. */
  private rewardTitle(track: Track, level: number): string {
    const label = this.rewardLabel(passReward(track, level));
    const n = passPlutonium(track, level);
    const parts = [label];
    if (n > 0) parts.push(t("n_plutonium", { n }));
    for (const e of passExtrasAt(track, level))
      parts.push(
        t("extra_tile_title", { name: extraName(e), kind: extraKind(e) }),
      );
    return parts.join(" · ");
  }

  /** Whether the pass progress unlocks a flag, crown or effect. */
  private extraOwned(e: CatalogExtra): boolean {
    return extraUnlocked(e, {
      passLevel: testState.level,
      passPremium: testState.hasPremium,
      rankedLevel: 0,
      ownedSkins: [...testState.owned.keys()],
    });
  }

  private extraArt(e: CatalogExtra, cls: string) {
    return html`<img
      class="${cls} xr-${e.rarity}"
      src=${assetUrl(e.url)}
      alt=""
      loading="lazy"
      decoding="async"
    />`;
  }

  private rewardTile(track: Track, level: number) {
    const r = passReward(track, level);
    const claimed = testState.isClaimed(track, level);
    const ready = testState.canClaim(track, level);
    const passLocked = track === "premium" && !testState.hasPremium;
    const status = claimed
      ? "claimed"
      : ready
        ? "ready"
        : level <= testState.level
          ? "reached"
          : "locked";
    // A flag, crown or bomb effect on a CAPS level is the tile's face (the
    // CAPS move to a corner chip); on a ticket or skin level it is a corner
    // badge, so the claimable reward stays the face.
    const extras = passExtrasAt(track, level);
    const feature = r.type === "caps" ? extras[0] : undefined;
    const badges = feature ? extras.slice(1) : extras;
    const isRare =
      (r.type === "skin" && skinById(r.skinId)?.rarity !== "common") ||
      (r.type === "ticket" && r.crate === "rare") ||
      (feature !== undefined && feature.rarity !== "common");
    const pu = passPlutonium(track, level) > 0;
    return html`<button
      class="tile ${track} ${status} ${isRare ? "is-rare" : ""} ${
        r.type === "skin" ? "is-skin" : ""
      } ${pu ? "has-pu" : ""} ${
        feature ? `has-extra extra-${feature.rarity}` : ""
      }"
      ?disabled=${!ready}
      title=${this.rewardTitle(track, level)}
      @click=${(e: Event) => this.claimOne(track, level, e)}
    >
      <span class="tile-icon"
        >${feature ? this.extraArt(feature, "ri-extra") : this.rewardIcon(r)}</span
      >
      <span class="tile-label"
        >${feature ? extraName(feature) : this.rewardLabel(r)}</span
      >
      ${
        feature && r.type === "caps"
          ? html`<span class="tile-caps"
              ><img src=${CAPS_ICON()} alt="" /><span>+${r.amount}</span
              ><span class="sr-only"> CAPS</span></span
            >`
          : nothing
      }
      ${
        badges.length
          ? html`<span class="tile-extras"
              >${badges.map((e) => this.extraArt(e, "tx"))}</span
            >`
          : nothing
      }
      ${this.plutoniumBadge(track, level, "tile-pu")}
      ${claimed ? html`<span class="tile-check">✓</span>` : nothing}
      ${
        passLocked && !claimed
          ? html`<span class="tile-lock">🔒</span>`
          : nothing
      }
      ${ready ? html`<span class="tile-claim">${t("claim")}</span>` : nothing}
    </button>`;
  }

  // --- Rendering -------------------------------------------------------------------

  private renderHeader() {
    const claimable = testState.claimable().length;
    return html`<header>
        ${topoArt()}
        <div class="title">
          <h1>${t("title")}</h1>
          <div class="subtitle">
            <span>${t("season")}</span>
            ${
              testState.remote
                ? nothing
                : html`<span class="test-pill">${t("test_mode")}</span>`
            }
          </div>
        </div>
        <div class="wallet" role="list" aria-label=${t("wallet_label")}>
          <div
            class="chip caps-chip"
            role="listitem"
            title=${t("wallet_caps_title")}
          >
            <img src=${CAPS_ICON()} alt="" />
            <span class="chip-text"
              ><span class="num">${this.shownCaps.toLocaleString()}</span
              ><span class="chip-label">CAPS</span></span
            >
            ${this.floaters.map(
              (f) => html`<span class="floater">${f.text}</span>`,
            )}
          </div>
          <div
            class="chip pu-chip"
            role="listitem"
            title=${t("wallet_plutonium_title")}
          >
            <img src=${PLUTONIUM_ICON()} alt="" />
            <span class="chip-text"
              ><span class="num">${testState.plutonium.toLocaleString()}</span
              ><span class="chip-label">${t("plutonium")}</span></span
            >
            ${this.puFloaters.map(
              (f) => html`<span class="floater pu">${f.text}</span>`,
            )}
          </div>
          <div class="chip" role="listitem" title=${t("wallet_common_title")}>
            <span class="ticket common"></span>
            <span class="chip-text"
              ><span class="num">${testState.commonTickets}</span
              ><span class="chip-label">${t("wallet_common")}</span></span
            >
          </div>
          <div class="chip" role="listitem" title=${t("wallet_rare_title")}>
            <span class="ticket rare"></span>
            <span class="chip-text"
              ><span class="num">${testState.rareTickets}</span
              ><span class="chip-label">${t("wallet_rare")}</span></span
            >
          </div>
        </div>
        <div class="head-actions">
          ${
            this.hostTools()
              ? html`<button
                  class="icon-btn host-btn ${this.hostOpen ? "on" : ""}"
                  @click=${() => (this.hostOpen = !this.hostOpen)}
                >
                  ${t("host_title")}
                </button>`
              : nothing
          }
          <button
            class="icon-btn help-btn"
            @click=${() => (this.helpOpen = true)}
            aria-label=${t("help_button")}
            title=${t("help_button")}
          >
            <span class="help-i" aria-hidden="true">i</span
            ><span class="help-label">${t("help_button")}</span>
          </button>
          <button
            class="icon-btn close-btn"
            @click=${() => this.remove()}
            aria-label=${t("close")}
          >
            ✕
          </button>
        </div>
      </header>
      <nav class="tabs" role="tablist">
        ${(["pass", "crates", "collection"] as const).map(
          (tab) =>
            html`<button
              role="tab"
              aria-selected=${this.tab === tab}
              class=${this.tab === tab ? "active" : ""}
              @click=${() => (this.tab = tab)}
            >
              ${t(`tab_${tab}`)}
              ${
                tab === "pass" && claimable > 0
                  ? html`<span class="badge">${claimable}</span>`
                  : nothing
              }
            </button>`,
        )}
      </nav>`;
  }

  private renderPass() {
    const level = testState.level;
    const maxed = level >= MAX_LEVEL;
    const pct = maxed ? 100 : (testState.xp / XP_PER_LEVEL) * 100;
    const next = testState.nextRewards();
    const claimable = testState.claimable();
    // The line under the track fills to the current level plus this level's XP.
    const fill = maxed
      ? 1
      : (level - 1 + testState.xp / XP_PER_LEVEL) / (MAX_LEVEL - 1);
    return html`<div class="pane pass-pane">
      <div class="summary">
        <section class="card progress-card">
          <div class="card-title">${t("your_progress")}</div>
          <div class="progress-row">
            <div class="level-badge"><span>${level}</span></div>
            <div class="progress-main">
              <div class="progress-top">
                <span class="level-text">${t("level", { level })}</span>
                <span class="xp-text">
                  ${
                    maxed
                      ? t("max_level")
                      : t("xp_of", {
                          xp: testState.xp.toLocaleString(),
                          total: XP_PER_LEVEL.toLocaleString(),
                        })
                  }
                </span>
              </div>
              <div class="xp-bar">
                <div class="xp-fill" style="width:${pct}%"></div>
              </div>
              <div class="progress-foot">
                ${
                  maxed
                    ? t("all_levels_done")
                    : t("xp_to_next", {
                        xp: (XP_PER_LEVEL - testState.xp).toLocaleString(),
                        level: level + 1,
                      })
                }
              </div>
            </div>
          </div>
          <button
            class="primary"
            ?disabled=${claimable.length === 0}
            @click=${(e: Event) => {
              const r = (
                e.currentTarget as HTMLElement
              ).getBoundingClientRect();
              this.claim(claimable, { x: r.left + r.width / 2, y: r.top });
            }}
          >
            ${
              claimable.length
                ? t("claim_all_n", { n: claimable.length })
                : t("all_claimed")
            }
          </button>
        </section>

        <section class="card next-card">
          <div class="card-title">
            ${
              next ? t("next_reward_at", { level: next.level }) : t("max_level")
            }
          </div>
          ${
            next
              ? html`<div class="next-grid">
                  ${(["free", "premium"] as const).map((track) => {
                    const r = track === "free" ? next.free : next.premium;
                    const locked = track === "premium" && !testState.hasPremium;
                    return html`<div
                      class="next-item ${track} ${locked ? "locked" : ""}"
                    >
                      <span class="next-icon">${this.rewardIcon(r)}</span>
                      <div class="next-text">
                        <span class="next-track"
                          >${t(
                            track === "free" ? "free_pass" : "frontliner_pass",
                          )}</span
                        >
                        <span class="next-name">${this.rewardLabel(r)}</span>
                        ${this.plutoniumBadge(track, next.level, "next-pu")}
                        ${passExtrasAt(track, next.level).map(
                          (e) =>
                            html`<span class="next-extra xr-${e.rarity}"
                              >${this.extraArt(e, "nx")}<span
                                >+ ${extraName(e)}</span
                              ></span
                            >`,
                        )}
                        ${
                          locked
                            ? html`<span class="next-lock"
                                >🔒 ${t("needs_pass")}</span
                              >`
                            : nothing
                        }
                      </div>
                    </div>`;
                  })}
                </div>`
              : html`<p class="muted">${t("all_levels_done")}</p>`
          }
        </section>
      </div>

      <section class="card track-card">
        <div class="track-head">
          <div class="card-title">${t("reward_track")}</div>
          <div class="track-nav">
            <button
              class="icon-btn"
              @click=${() => this.scrollTrack(-1)}
              aria-label=${t("scroll_left")}
            >
              ◀
            </button>
            <button
              class="ghost"
              @click=${() => this.scrollToLevel(testState.level)}
            >
              ${t("jump_to_level")}
            </button>
            <button
              class="icon-btn"
              @click=${() => this.scrollTrack(1)}
              aria-label=${t("scroll_right")}
            >
              ▶
            </button>
          </div>
        </div>
        <div class="track">
          <div class="track-labels">
            <div class="lbl free">${t("free_pass")}</div>
            <div class="lbl-gap"></div>
            <div class="lbl premium">
              ${t("frontliner_pass")}
              ${
                testState.hasPremium
                  ? nothing
                  : html`<span class="lbl-lock">🔒</span>`
              }
            </div>
          </div>
          <div class="track-scroller">
            <div class="track-row" style="--fill:${fill}">
              <div class="track-line">
                <div class="track-line-fill"></div>
              </div>
              ${LEVELS.map(
                (l) =>
                  html`<div
                    class="node ${l <= level ? "passed" : ""} ${
                      l === level ? "current" : ""
                    }"
                    data-level=${l}
                  >
                    ${this.rewardTile("free", l)}
                    <div class="dot"><span>${l}</span></div>
                    ${this.rewardTile("premium", l)}
                  </div>`,
              )}
            </div>
          </div>
        </div>
      </section>
    </div>`;
  }

  private renderCrates() {
    return html`<div class="pane">
      <p class="pane-intro">${t("crates_intro")}</p>
      <div class="crates">
        ${(["common", "rare"] as const).map((kind) => {
          const tickets = testState.tickets(kind);
          return html`<section class="card crate-card ${kind}">
            <div class="crate-art">${crateArt(kind)}</div>
            <h3>${t(`crate_${kind}`)}</h3>
            <p class="muted">${this.oddsLine(kind)}</p>
            <div class="crate-tickets">
              <span class="ticket ${kind}"></span>
              ${t("you_have", { n: tickets })}
            </div>
            <button
              class="primary ${kind === "rare" ? "rare" : ""}"
              ?disabled=${tickets <= 0 || this.pendingOpen}
              @click=${() => this.openCrate(kind)}
            >
              ${t("open_crate")}
            </button>
            ${tickets <= 0 ? this.ticketHint(kind) : nothing}
            <button
              class="link-btn"
              @click=${() => this.showCrateContents(kind)}
            >
              ${t("see_inside")} →
            </button>
          </section>`;
        })}
      </div>
      ${this.renderTicketSchedule()}
    </div>`;
  }

  /** With no ticket: where the next one comes from. */
  private ticketHint(kind: CrateKind) {
    const waiting = testState.claimable().some(({ track, level }) => {
      const r = passReward(track, level);
      return r.type === "ticket" && r.crate === kind;
    });
    if (waiting)
      return html`<p class="crate-hint ready">
        ${t("ticket_waiting")}
        <button class="link-btn inline" @click=${() => (this.tab = "pass")}>
          ${t("claim_on_pass")}
        </button>
      </p>`;
    const level = nextTicketLevel("free", kind, testState.level);
    return html`<p class="crate-hint">
      ${
        level > 0
          ? t(kind === "rare" ? "next_rare_ticket" : "next_common_ticket", {
              level,
            })
          : t("no_more_tickets")
      }
    </p>`;
  }

  /** The Collection tab, scrolled to this crate's odds and pool. */
  private showCrateContents(kind: CrateKind) {
    this.tab = "collection";
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLElement>(
        `.offer-group.crate.${kind}`,
      );
      el?.scrollIntoView({
        block: "start",
        behavior: reducedMotion() ? "auto" : "smooth",
      });
    });
  }

  /**
   * Every ticket level of the season on one strip: claimed, waiting to be
   * claimed, or still ahead, with the player's level marked.
   */
  private renderTicketSchedule() {
    const free = passOffer("free").milestones;
    const premium = passOffer("premium").milestones;
    return html`<section class="card schedule">
      <div class="schedule-head">
        <div class="card-title">${t("ticket_schedule")}</div>
        <p class="muted small">
          ${t("ticket_schedule_sub", {
            n: premium[0]?.count ?? 2,
          })}
        </p>
      </div>
      <ol class="schedule-list">
        ${free.map((m) => {
          const claimed = testState.isClaimed("free", m.level);
          const ready = testState.canClaim("free", m.level);
          const state = claimed ? "claimed" : ready ? "ready" : "ahead";
          return html`<li class="sched ${m.crate} ${state}">
            <span class="ticket ${m.crate}"></span>
            <span class="sched-level">${t("level", { level: m.level })}</span>
            <span class="sched-name"
              >${t(m.crate === "rare" ? "rarity_rare" : "rarity_common")}</span
            >
            ${
              claimed
                ? html`<span class="sched-state">✓</span>`
                : ready
                  ? html`<span class="sched-state">${t("claim")}</span>`
                  : nothing
            }
          </li>`;
        })}
      </ol>
    </section>`;
  }

  /** "50% nothing · 49% common skin · 1% epic", from the real odds. */
  private oddsLine(kind: CrateKind): string {
    return crateOddsLine(kind, t);
  }

  /**
   * Only what this season's passes and crates give, grouped by where it comes
   * from (the Inventory lists everything). Derived from the server's reward
   * tables (SeasonOffer.ts), so it can't drift from what is granted.
   */
  private renderCollection() {
    const ids = seasonSkinIds();
    const owned = ids.filter((id) => testState.owned.has(id)).length;
    const pct = ids.length ? (owned / ids.length) * 100 : 0;
    return html`<div class="pane collection-pane">
      <section class="card offer-head">
        <div class="offer-head-main">
          <div class="card-title">${t("collection_title")}</div>
          <div class="offer-count">
            ${t("collection_progress", { owned, total: ids.length })}
          </div>
          <div class="xp-bar offer-bar">
            <div class="xp-fill" style="width:${pct}%"></div>
          </div>
        </div>
        <p class="muted small offer-note">${t("collection_intro")}</p>
      </section>
      ${this.renderPassOffer("free")} ${this.renderPassOffer("premium")}
      ${this.renderCrateOffer("common")} ${this.renderCrateOffer("rare")}
    </div>`;
  }

  private renderPassOffer(track: Track) {
    const o = passOffer(track);
    const premium = track === "premium";
    const unlocked = !premium || testState.hasPremium;
    const name = t(premium ? "frontliner_pass" : "free_pass");
    return html`<section class="offer-group ${track}">
      <div class="offer-title">
        <span class="src-badge ${track}" aria-hidden="true"></span>
        <h3>${name}</h3>
        <span class="offer-sub ${unlocked ? "ok" : ""}"
          >${
            premium
              ? unlocked
                ? t("group_premium_owned")
                : t("group_premium_locked")
              : t("group_free_sub")
          }</span
        >
      </div>
      ${
        o.cosmetics.length
          ? html`<div class="skins">
              ${o.cosmetics.map((c) => {
                const skin = skinById(c.skinId);
                return skin
                  ? this.renderSkinCard(
                      skin,
                      t(
                        premium ? "source_premium_level" : "source_free_level",
                        {
                          level: c.level,
                        },
                      ),
                    )
                  : nothing;
              })}
            </div>`
          : html`<p class="muted small">
              ${t(o.extras.length ? "free_no_skins_extras" : "free_no_cosmetics")}
            </p>`
      }
      ${
        o.extras.length
          ? html`<div class="sub-title">${t("extras_title")}</div>
              <div class="extras" role="list">
                ${o.extras.map((e) => this.renderExtraCard(e))}
              </div>`
          : nothing
      }
      <div class="milestones" role="list">
        ${o.milestones.map((m) => {
          const claimed = testState.isClaimed(track, m.level);
          return html`<div
            role="listitem"
            class="milestone ${m.crate} ${claimed ? "claimed" : ""}"
          >
            <span class="ticket ${m.crate}"></span>
            <span class="ms-text">
              <span class="ms-level">${t("level", { level: m.level })}</span>
              <span class="ms-name"
                >${t(
                  m.crate === "rare" ? "n_rare_tickets" : "n_common_tickets",
                  { n: m.count },
                )}</span
              >
            </span>
            ${claimed ? html`<span class="ms-check">✓</span>` : nothing}
          </div>`;
        })}
      </div>
      <p class="muted small offer-caps">
        <img src=${CAPS_ICON()} alt="" />
        ${t("caps_on_track", {
          caps: o.capsTotal.toLocaleString(),
          n: o.capsLevels,
        })}
      </p>
      ${
        o.plutoniumTotal > 0
          ? html`<p class="muted small offer-caps">
              <img class="pu" src=${PLUTONIUM_ICON()} alt="" />
              ${t("plutonium_on_track", {
                amount: o.plutoniumTotal.toLocaleString(),
                n: o.plutoniumLevels,
              })}
            </p>`
          : nothing
      }
    </section>`;
  }

  /** A flag, crown or bomb effect a pass level unlocks, in the Collection. */
  private renderExtraCard(e: CatalogExtra) {
    const owned = this.extraOwned(e);
    const level = e.source.type === "pass" ? e.source.level : 0;
    return html`<div
      role="listitem"
      class="xcard ${e.rarity} xr-${e.rarity} ${owned ? "owned" : "locked"}"
      title=${owned ? t("owned_badge") : t("extra_unlocks_at", { level })}
    >
      ${this.extraArt(e, "xcard-art")}
      <span class="xcard-text">
        <span class="ms-level">${t("level", { level })}</span>
        <span class="xcard-name">${extraName(e)}</span>
        <span class="xcard-tags"
          ><span class="rarity-tag ${e.rarity}">${t(`rarity_${e.rarity}`)}</span
          ><span class="xcard-kind">${extraKind(e)}</span></span
        >
      </span>
      ${owned ? html`<span class="ms-check">✓</span>` : nothing}
    </div>`;
  }

  private renderCrateOffer(kind: CrateKind) {
    const o = crateOffer(kind);
    const crateName = t(`crate_${kind}`);
    const bonus = skinById(o.bonusSkinId);
    const bonusRarity = t(`rarity_${o.bonusRarity}`);
    const seg = (cls: string, p: number) =>
      html`<span class="odds-seg ${cls}" style="flex:${p} 1 0"></span>`;
    return html`<section class="offer-group crate ${kind}">
      <div class="offer-title">
        <span class="mini-crate" aria-hidden="true">${crateArt(kind)}</span>
        <h3>${crateName}</h3>
        <span class="offer-sub"
          >${t("you_have", { n: testState.tickets(kind) })}</span
        >
      </div>
      <div class="odds-bar" aria-hidden="true">
        ${seg("nothing", o.nothing)} ${seg(kind, o.pool)}
        ${seg(o.bonusRarity, o.bonus)}
      </div>
      <div class="odds-legend">
        <span
          ><i class="dot-k nothing"></i
          >${t("odds_nothing", { chance: formatChance(o.nothing) })}</span
        >
        <span
          ><i class="dot-k ${kind}"></i>${t("odds_pool", {
            rarity: t(`rarity_${kind}`),
            chance: formatChance(o.pool),
          })}</span
        >
        <span
          ><i class="dot-k ${o.bonusRarity}"></i>${t("odds_bonus", {
            rarity: bonusRarity,
            chance: formatChance(o.bonus),
          })}</span
        >
      </div>
      ${
        bonus && o.bonus > 0
          ? html`<div class="sub-title ${o.bonusRarity}">
                ${t("crate_bonus_title", {
                  crate: crateName,
                  chance: formatChance(o.bonus),
                  rarity: bonusRarity,
                })}
              </div>
              <div class="skins">
                ${this.renderSkinCard(
                  bonus,
                  t("source_crate_chance", {
                    crate: crateName,
                    chance: formatChance(o.bonus),
                  }),
                )}
              </div>`
          : nothing
      }
      <div class="sub-title">
        ${t("crate_pool_title", {
          crate: crateName,
          chance: formatChance(o.pool),
          rarity: t(`rarity_${kind}`),
          each: formatChance(o.perSkin),
        })}
      </div>
      <div class="skins">
        ${o.poolSkinIds.map((id) => {
          const skin = skinById(id);
          return skin
            ? this.renderSkinCard(
                skin,
                t("source_crate_chance", {
                  crate: crateName,
                  chance: formatChance(o.perSkin),
                }),
              )
            : nothing;
        })}
      </div>
    </section>`;
  }

  private renderSkinCard(skin: TestSkin, source?: string) {
    const owned = testState.owned.get(skin.id);
    return html`<button
      class="skin ${skin.rarity} ${owned ? "owned" : "locked"}"
      style="--accent:${skin.accent}"
      @click=${() => (this.previewSkin = skin)}
    >
      <div class="skin-art">${skinSwatch(skin.id, { locked: !owned })}</div>
      <div class="skin-meta">
        <span class="skin-name">${t(`skins.${skin.nameKey}`)}</span>
        <span class="rarity-tag ${skin.rarity}"
          >${t(`rarity_${skin.rarity}`)}</span
        >
        ${source ? html`<span class="skin-source">${source}</span>` : nothing}
      </div>
      ${
        owned
          ? html`<span class="own-tag">✓ ${t("owned_badge")}</span>`
          : nothing
      }
      ${
        owned && owned.count > 1
          ? html`<span class="count">×${owned.count}</span>`
          : nothing
      }
      ${
        owned?.hostGranted
          ? html`<span class="test-tag">${t("test_grant")}</span>`
          : nothing
      }
    </button>`;
  }

  /** The friendly "how it works": first visit, and the header's info button. */
  private renderHelp() {
    if (!this.helpOpen) return nothing;
    const xp = xpRules();
    const legendary = skinById(LEGENDARY_SKIN_ID);
    const legendLevel =
      passOffer("premium").cosmetics.find((c) => c.skinId === LEGENDARY_SKIN_ID)
        ?.level ?? MAX_LEVEL;
    const odds = crateOffer("common");
    const rareOdds = crateOffer("rare");
    const skinName = (id: string) => {
      const skin = skinById(id);
      return skin ? t(`skins.${skin.nameKey}`) : id;
    };
    const plutonium =
      passOffer("free").plutoniumTotal + passOffer("premium").plutoniumTotal;
    const close = () => this.closeHelp();
    return html`<div class="overlay help-overlay" @click=${close}>
      <div
        class="help"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bp-help-title"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <div class="help-head">
          <h2 id="bp-help-title">${t("help_title")}</h2>
          <p class="muted">${t("help_sub")}</p>
        </div>
        <ol class="help-steps">
          <li>
            <span class="help-ico xp" aria-hidden="true">XP</span>
            <div>
              <h4>${t("help_xp_title")}</h4>
              <p>
                ${t("help_xp_body_flat", {
                  game: xp.perGame,
                  win: xp.perWin,
                  level: xp.perLevel.toLocaleString(),
                  cap: xp.dailyCap.toLocaleString(),
                })}
              </p>
            </div>
          </li>
          <li>
            <span class="help-ico rows" aria-hidden="true"
              ><i class="free"></i><i class="premium"></i
            ></span>
            <div>
              <h4>${t("help_passes_title")}</h4>
              <p>
                ${t("help_passes_body", {
                  name: legendary ? t(`skins.${legendary.nameKey}`) : "",
                  level: legendLevel,
                })}
                ${plutonium > 0 ? t("help_passes_plutonium") : nothing}
              </p>
            </div>
          </li>
          <li>
            <span class="help-ico claim" aria-hidden="true">✓</span>
            <div>
              <h4>${t("help_claim_title")}</h4>
              <p>${t("help_claim_body")}</p>
            </div>
          </li>
          <li>
            <span class="help-ico tickets" aria-hidden="true"
              ><span class="ticket common"></span
              ><span class="ticket rare"></span
            ></span>
            <div>
              <h4>${t("help_tickets_title")}</h4>
              <p>
                ${t("help_tickets_body", {
                  common: firstTicketLevel("free", "common"),
                  rare: firstTicketLevel("free", "rare"),
                })}
              </p>
            </div>
          </li>
          <li>
            <span class="help-ico odds" aria-hidden="true">%</span>
            <div>
              <h4>${t("help_odds_title")}</h4>
              <p>
                ${t("help_odds_body", {
                  nothing: formatChance(odds.nothing),
                  pool: formatChance(odds.pool),
                  bonus: formatChance(odds.bonus),
                  common_bonus: skinName(odds.bonusSkinId),
                  common_rarity: t(`rarity_${odds.bonusRarity}`),
                  rare_bonus: skinName(rareOdds.bonusSkinId),
                  rare_rarity: t(`rarity_${rareOdds.bonusRarity}`),
                })}
                ${testState.remote ? t("help_odds_duplicates") : nothing}
              </p>
              <div class="odds-bar small" aria-hidden="true">
                <span
                  class="odds-seg nothing"
                  style="flex:${odds.nothing} 1 0"
                ></span>
                <span
                  class="odds-seg common"
                  style="flex:${odds.pool} 1 0"
                ></span>
                <span
                  class="odds-seg ${odds.bonusRarity}"
                  style="flex:${odds.bonus} 1 0"
                ></span>
              </div>
            </div>
          </li>
        </ol>
        <button class="primary help-ok" autofocus @click=${close}>
          ${t("help_ok")}
        </button>
      </div>
    </div>`;
  }

  /** Where a skin comes from, as the preview says it. */
  private skinSource(skin: TestSkin): string {
    if (skin.exclusive) return t("source_beta_exclusive");
    if (skin.rarity === "legendary") return t("source_legendary");
    if (skin.rarity === "epic") return t("source_epic");
    const parts: string[] = [];
    if (!skin.rankedOnly)
      parts.push(
        t(skin.rarity === "rare" ? "source_rare_crate" : "source_common_crate"),
      );
    const rankedIndex = (RANKED_COMMON_SKINS as readonly string[]).indexOf(
      skin.id,
    );
    if (rankedIndex >= 0)
      parts.push(t("source_ranked_level", { level: (rankedIndex + 1) * 10 }));
    return parts.join(" · ");
  }

  private renderPreview() {
    const skin = this.previewSkin;
    if (!skin) return nothing;
    const owned = testState.owned.get(skin.id);
    return html`<div class="overlay" @click=${() => (this.previewSkin = null)}>
      <div
        class="preview"
        style="--accent:${skin.accent}"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <div class="preview-art ${skin.rarity}">
          ${skinSwatch(skin.id, { locked: !owned, border: 4 })}
        </div>
        <span class="rarity-tag ${skin.rarity}"
          >${t(`rarity_${skin.rarity}`)}</span
        >
        <h3>${t(`skins.${skin.nameKey}`)}</h3>
        <p class="muted">
          ${owned ? t("owned", { count: owned.count }) : t("not_owned")}
        </p>
        <p class="placeholder">${this.skinSource(skin)}</p>
        ${this.renderEquipInGame(skin)}
        <button class="ghost" @click=${() => (this.previewSkin = null)}>
          ${t("close")}
        </button>
      </div>
    </div>`;
  }

  /**
   * Equips an owned skin as the in-game territory skin, through the same
   * setting as the Inventory's Equip. Owned means in this collection: the
   * account's skins with the API, the sandbox's (crates, claims, host grants)
   * without. A locked skin gets no button, only its lock and how to get it;
   * the edge's join check refuses an unowned skin either way.
   */
  private renderEquipInGame(skin: TestSkin) {
    if (!testState.owned.has(skin.id)) return nothing;
    const settings = new UserSettings();
    const equippedId = settings.getSelectedSkinName();
    const equipped = skinById(equippedId ?? "");
    const isThis = equippedId === skin.id;
    return html`<div class="equip-in-game">
      <button
        class="primary"
        ?disabled=${isThis}
        @click=${() => {
          if (!testState.owned.has(skin.id)) return;
          settings.setSelectedPatternName(`skin:${skin.id}`);
          this.requestUpdate();
        }}
      >
        ${isThis ? t("equipped_in_game") : t("equip_in_game")}
      </button>
      <p class="muted small">
        ${
          equipped
            ? t("currently_equipped", {
                name: t(`skins.${equipped.nameKey}`),
              })
            : t("none_equipped")
        }
      </p>
    </div>`;
  }

  private renderHost() {
    if (!this.hostTools()) return nothing;
    // Remote: admin grants to this account, only what the server can grant.
    const remote = testState.remote;
    const grant = (req: Omit<AdminGrantRequest, "publicId">) =>
      void grantToSelf(req).then((ok) => {
        if (!ok) this.showError("grant_failed");
      });
    const pool = skinPool(this.previewCrate);
    return html`<aside
      class="host ${this.hostOpen ? "open" : ""}"
      aria-hidden=${!this.hostOpen}
    >
      <div class="host-head">
        <span>${t("host_title")}</span>
        <button
          class="icon-btn"
          @click=${() => (this.hostOpen = false)}
          aria-label=${t("close")}
        >
          ✕
        </button>
      </div>
      <div class="host-body">
        <p class="muted small">
          ${remote ? t("host_note_admin") : t("host_note")}
        </p>

        <div class="h-group">
          <label>${t("host_xp")}</label>
          <div class="row">
            <button @click=${() => this.addXp(250)}>+250 XP</button>
            <button @click=${() => this.addXp(1000)}>+1,000 XP</button>
            <button @click=${() => this.addXp(5000)}>+5 ${t("levels")}</button>
          </div>
          ${
            remote
              ? nothing
              : html`<div class="row">
                  <input
                    type="number"
                    min="1"
                    max=${MAX_LEVEL}
                    .value=${String(this.levelInput)}
                    @input=${(e: Event) =>
                      (this.levelInput = Number(
                        (e.target as HTMLInputElement).value,
                      ))}
                  />
                  <button @click=${() => testState.setLevel(this.levelInput)}>
                    ${t("set_level")}
                  </button>
                  <button @click=${() => testState.setLevel(MAX_LEVEL)}>
                    ${t("max")}
                  </button>
                </div>`
          }
        </div>

        <div class="h-group">
          <label>${t("frontliner_pass")}</label>
          <button
            class="wide ${testState.hasPremium ? "on" : ""}"
            ?disabled=${remote && testState.hasPremium}
            @click=${() =>
              remote
                ? grant({ premium: true })
                : testState.setPremium(!testState.hasPremium)}
          >
            ${
              testState.hasPremium ? t("host_remove_pass") : t("host_give_pass")
            }
          </button>
          <button
            class="wide"
            @click=${() => this.claim(testState.claimable())}
          >
            ${t("host_claim_all")}
          </button>
        </div>

        <div class="h-group">
          <label>${t("host_caps")}</label>
          <div class="row">
            <input
              type="number"
              min="1"
              .value=${String(this.capsInput)}
              @input=${(e: Event) =>
                (this.capsInput = Number((e.target as HTMLInputElement).value))}
            />
            <button
              @click=${() =>
                remote
                  ? grant({ caps: Math.max(0, Math.floor(this.capsInput)) })
                  : this.collectCaps(this.capsInput)}
            >
              ${t("add")}
            </button>
          </div>
        </div>

        <div class="h-group">
          <label>${t("host_tickets")}</label>
          <div class="row">
            <button
              @click=${() =>
                remote
                  ? grant({ tickets: { common: 1 } })
                  : testState.addTickets("common", 1)}
            >
              +1 ${t("common_short")}
            </button>
            <button
              @click=${() =>
                remote
                  ? grant({ tickets: { common: 5 } })
                  : testState.addTickets("common", 5)}
            >
              +5 ${t("common_short")}
            </button>
          </div>
          <div class="row">
            <button
              class="rare"
              @click=${() =>
                remote
                  ? grant({ tickets: { rare: 1 } })
                  : testState.addTickets("rare", 1)}
            >
              +1 ${t("rare_short")}
            </button>
            <button
              class="rare"
              @click=${() =>
                remote
                  ? grant({ tickets: { rare: 5 } })
                  : testState.addTickets("rare", 5)}
            >
              +5 ${t("rare_short")}
            </button>
          </div>
        </div>

        ${
          remote
            ? nothing
            : html`<div class="h-group">
                <label>${t("host_open_free")}</label>
                <div class="row">
                  <button @click=${() => this.hostOpenCrate("common")}>
                    ${t("crate_common")}
                  </button>
                  <button
                    class="rare"
                    @click=${() => this.hostOpenCrate("rare")}
                  >
                    ${t("crate_rare")}
                  </button>
                </div>
              </div>`
        }

        <div class="h-group">
          <label>${t("host_preview")}</label>
          <div class="row">
            <select
              @change=${(e: Event) => {
                this.previewCrate = (e.target as HTMLSelectElement)
                  .value as CrateKind;
                this.previewResult = "nothing";
              }}
            >
              <option
                value="common"
                ?selected=${this.previewCrate === "common"}
              >
                ${t("crate_common")}
              </option>
              <option value="rare" ?selected=${this.previewCrate === "rare"}>
                ${t("crate_rare")}
              </option>
            </select>
            <select
              @change=${(e: Event) =>
                (this.previewResult = (e.target as HTMLSelectElement).value)}
            >
              <option
                value="nothing"
                ?selected=${this.previewResult === "nothing"}
              >
                ${t("result_nothing")}
              </option>
              ${[
                ...pool,
                ...[skinById(crateBonusSkin(this.previewCrate))].filter(
                  (s): s is TestSkin => s !== undefined,
                ),
              ].map(
                (s) =>
                  html`<option
                    value=${s.id}
                    ?selected=${this.previewResult === s.id}
                  >
                    ${t(`skins.${s.nameKey}`)}
                  </option>`,
              )}
            </select>
          </div>
          <button class="wide" @click=${() => this.hostPreview()}>
            ${t("play_preview")}
          </button>
        </div>

        ${
          remote
            ? nothing
            : html`<div class="h-group">
                <button class="wide" @click=${() => testState.unlockAllSkins()}>
                  ${t("host_unlock_skins")}
                </button>
                <button
                  class="wide danger"
                  @click=${() => {
                    testState.reset();
                    cancelAnimationFrame(this.countRaf);
                    this.shownCaps = 0;
                    this.scrollToLevel(1);
                  }}
                >
                  ${t("host_reset")}
                </button>
              </div>`
        }
      </div>
    </aside>`;
  }

  render() {
    const pane =
      this.tab === "pass"
        ? this.renderPass()
        : this.tab === "crates"
          ? this.renderCrates()
          : this.renderCollection();
    return html`<div class="backdrop" @click=${() => this.remove()}></div>
      <div
        class="panel ${this.intro === "doors" ? "intro-doors" : ""}"
        role="dialog"
        aria-modal="true"
        aria-label=${t("title")}
      >
        ${vaultBackground()}
        <div class="content intro-${this.intro}">
          ${this.renderHeader()}
          <div class="body">
            ${
              this.tab === "pass" && onGamePortal()
                ? html`<div class="ad-reward-row">
                    <ad-reward-button kind="bp"></ad-reward-button>
                  </div>`
                : nothing
            }
            ${
              testState.remote && testState.signedOut
                ? html`<p class="pane-intro">${t("sign_in_required")}</p>`
                : pane
            }
          </div>
        </div>
        ${this.intro === "doors" ? vaultDoors() : nothing} ${this.renderHost()}
        ${
          this.toast
            ? html`<div class="toast ${this.toast.kind}">
                ${this.toast.text}
              </div>`
            : nothing
        }
        ${this.renderPreview()} ${this.renderHelp()}
      </div>
      <div class="flying">
        ${this.flyingCaps.map(
          (c) =>
            html`<img
              src=${CAPS_ICON()}
              alt=""
              class="fly-cap"
              style="--x:${c.x}px;--y:${c.y}px;--delay:${c.delay}s"
            />`,
        )}
      </div>
      ${
        this.opening
          ? keyed(
              this.opening.id,
              html`<bp-crate-opening
                .crate=${this.opening.crate}
                .outcome=${this.opening.outcome}
                .audio=${this.opening.audio}
                ?preview=${this.opening.preview}
                @collect=${(e: CustomEvent<CrateOutcome>) => this.onCollect(e)}
              ></bp-crate-opening>`,
            )
          : nothing
      }`;
  }

  static styles = css`
    ${vaultStyles}
    ${rarityHostVars}
    ${skinSwatchStyles}
    :host {
      --blue: #0084d1;
      --aqua: #3fa9f5;
      --gold: #facc15;
      --gold-soft: #fde68a;
      --purple: #c084fc;
      /* Page design system (styles/pages/pages.css): glass surface, hairline
         lines, 2px corners, gold as the page's one accent. */
      --surface: rgb(7 11 20 / 0.9);
      /* Near-opaque, so the vault grid behind never competes with content. */
      --card: rgb(14 21 34 / 0.86);
      --line: rgb(255 255 255 / 0.08);
      --muted: rgb(231 237 245 / 0.58);
      --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
      position: fixed;
      inset: 0;
      z-index: 100000;
      display: grid;
      place-items: center;
      font-family: Inter, Arial, sans-serif;
      color: #fff;
    }
    button {
      font: inherit;
    }
    .backdrop {
      position: absolute;
      inset: 0;
      /* Dark enough that the play scene's panels (party, locker, play
         buttons) under this overlay don't read through it; the map does. */
      background: rgb(2 6 15 / 0.8);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      animation: fade 0.3s var(--ease);
    }
    .panel {
      position: relative;
      display: flex;
      flex-direction: column;
      width: min(1280px, calc(100vw - 48px));
      height: calc(100dvh - 48px);
      background: var(--surface);
      -webkit-backdrop-filter: blur(14px) saturate(1.15);
      backdrop-filter: blur(14px) saturate(1.15);
      border: 1px solid var(--line);
      border-top: 2px solid var(--gold);
      border-radius: 2px;
      overflow: hidden;
      isolation: isolate;
      animation: panel-in 0.28s var(--ease);
    }
    /* Everything but the background, overlays and doors. */
    .content {
      position: relative;
      z-index: 1;
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    /* Behind the closed doors the panel is already solid and the content
       already fully drawn: the doors reveal it through the widening gap (no
       cross-fade), and it settles from a slight zoom as they part. */
    .panel.intro-doors {
      animation: panel-pop 0.26s var(--ease);
    }
    .content.intro-doors {
      animation: content-in 0.6s var(--ease) 0.2s both;
    }
    .content.intro-fade {
      animation: fade 0.15s linear both;
    }
    @keyframes content-in {
      from {
        transform: scale(0.975);
      }
    }
    @keyframes panel-pop {
      from {
        transform: translateY(10px) scale(0.985);
      }
    }

    /* Header */
    header {
      display: flex;
      align-items: center;
      gap: 8px 12px;
      flex-wrap: wrap;
      padding: 18px 24px 14px;
    }
    header .title {
      margin-right: auto;
    }
    h1 {
      margin: 0;
      font-size: 28px;
      line-height: 32px;
      font-weight: 700;
      letter-spacing: -0.015em;
    }
    .subtitle {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 3px;
      font-size: 12px;
      font-weight: 600;
      color: var(--muted);
    }
    .test-pill {
      padding: 2px 8px;
      border-radius: 2px;
      border: 1px solid rgb(250 204 21 / 0.4);
      background: rgb(250 204 21 / 0.08);
      color: #fcd34d;
      font-size: 11px;
    }
    .wallet {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .chip {
      position: relative;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      height: 38px;
      box-sizing: border-box;
      padding: 0 12px 0 8px;
      border-radius: 2px;
      background: transparent;
      border: 1px solid var(--line);
      font-weight: 700;
      font-size: 14px;
      font-variant-numeric: tabular-nums;
    }
    .chip img {
      width: 22px;
      height: 22px;
    }
    .chip-text {
      display: flex;
      flex-direction: column;
      line-height: 1.05;
    }
    .chip-label {
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .pu-chip {
      border-color: rgb(74 222 128 / 0.28);
    }
    .pu-chip .num {
      color: #86efac;
    }
    .pu-chip img {
      width: 20px;
      height: 20px;
    }
    .head-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
    .floater.pu {
      color: #86efac;
      text-shadow: 0 0 10px rgb(34 197 94 / 0.6);
    }
    .floater {
      position: absolute;
      right: 0;
      top: calc(100% + 4px);
      z-index: 3;
      color: #fcd34d;
      font-weight: 900;
      font-size: 14px;
      white-space: nowrap;
      pointer-events: none;
      text-shadow: 0 0 10px rgb(250 204 21 / 0.6);
      animation: float 1.8s var(--ease) forwards;
    }
    .icon-btn,
    .ghost {
      height: 34px;
      min-width: 34px;
      padding: 0 10px;
      border-radius: 2px;
      border: 1px solid rgb(255 255 255 / 0.14);
      background: transparent;
      color: rgb(231 237 245 / 0.8);
      font-size: 13px;
      font-weight: 700;
      cursor: pointer;
      transition:
        background 0.2s var(--ease),
        color 0.2s var(--ease);
    }
    .icon-btn:hover,
    .ghost:hover {
      background: rgb(255 255 255 / 0.1);
      color: #fff;
    }
    .host-btn {
      color: #fcd34d;
      border-color: rgb(250 204 21 / 0.35);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      font-size: 12px;
    }
    .host-btn.on {
      background: rgb(250 204 21 / 0.15);
    }
    .help-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .help-i {
      display: grid;
      place-items: center;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: 1.5px solid currentColor;
      font-family: Georgia, serif;
      font-size: 12px;
      font-style: italic;
      font-weight: 700;
      line-height: 1;
    }

    /* Collection: what this season offers, by source. */
    .offer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      flex-wrap: wrap;
    }
    .offer-head-main {
      flex: 1 1 260px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .offer-count {
      font-size: 18px;
      font-weight: 900;
    }
    .offer-bar {
      margin-top: 2px;
      max-width: 420px;
    }
    .offer-note {
      flex: 1 1 260px;
      max-width: 420px;
      line-height: 1.45;
    }
    .offer-group {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 16px 18px 18px;
      border-radius: 14px;
      border: 1px solid var(--line);
      border-left: 3px solid rgb(148 163 184 / 0.6);
      background: var(--card);
    }
    .offer-group.premium {
      border-left-color: var(--purple);
      background: linear-gradient(
        135deg,
        rgb(124 58 237 / 0.12),
        var(--card) 45%
      );
    }
    .offer-group.crate.common {
      border-left-color: var(--r-common);
    }
    .offer-group.crate.rare {
      border-left-color: var(--r-rare);
      background: linear-gradient(
        135deg,
        color-mix(in srgb, var(--r-rare) 9%, transparent),
        var(--card) 45%
      );
    }
    .offer-title {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .offer-title h3 {
      margin: 0;
      font-size: 16px;
      font-weight: 900;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .offer-sub {
      padding: 2px 9px;
      border-radius: 999px;
      background: rgb(255 255 255 / 0.06);
      color: var(--muted);
      font-size: 11px;
      font-weight: 700;
    }
    .offer-sub.ok {
      background: rgb(74 222 128 / 0.12);
      color: #86efac;
    }
    .src-badge {
      width: 12px;
      height: 12px;
      border-radius: 3px;
      background: #94a3b8;
      transform: rotate(45deg);
    }
    .src-badge.premium {
      background: linear-gradient(135deg, #e9d5ff, #7c3aed);
      box-shadow: 0 0 10px rgb(168 85 247 / 0.6);
    }
    .mini-crate {
      width: 34px;
      height: 34px;
    }
    .mini-crate svg {
      width: 100%;
      height: 100%;
    }
    .milestones {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 8px;
    }
    .milestone {
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.22);
    }
    .milestone.rare {
      border-color: color-mix(in srgb, var(--r-rare) 40%, transparent);
    }
    .milestone.claimed {
      opacity: 0.55;
    }
    .ms-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .ms-level {
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .ms-name {
      font-size: 12px;
      font-weight: 700;
    }
    .ms-check {
      position: absolute;
      top: 4px;
      right: 7px;
      color: #4ade80;
      font-size: 12px;
      font-weight: 900;
    }
    .offer-caps {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .offer-caps img {
      width: 16px;
      height: 16px;
    }
    .sub-title {
      margin-top: 2px;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.6);
    }
    .sub-title.legendary {
      color: var(--r-legendary-light);
    }
    .odds-bar {
      display: flex;
      gap: 2px;
      height: 10px;
      border-radius: 999px;
      overflow: hidden;
    }
    .odds-bar.small {
      height: 6px;
      margin-top: 8px;
    }
    .odds-seg {
      min-width: 6px;
    }
    .odds-seg.nothing,
    .dot-k.nothing {
      background: rgb(255 255 255 / 0.16);
    }
    .odds-seg.common,
    .dot-k.common {
      background: linear-gradient(90deg, var(--r-common-deep), var(--r-common));
    }
    .odds-seg.rare,
    .dot-k.rare {
      background: linear-gradient(90deg, var(--r-rare-deep), var(--r-rare));
    }
    .odds-seg.epic,
    .dot-k.epic {
      background: linear-gradient(90deg, var(--r-epic-deep), var(--r-epic));
      box-shadow: 0 0 8px var(--r-epic);
    }
    .sub-title.epic {
      color: var(--r-epic-light);
    }
    .odds-seg.legendary,
    .dot-k.legendary {
      background: linear-gradient(
        90deg,
        var(--r-legendary-deep),
        var(--r-legendary)
      );
      box-shadow: 0 0 8px var(--r-legendary);
    }
    .odds-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 16px;
      font-size: 12px;
      font-weight: 700;
      color: rgb(255 255 255 / 0.75);
    }
    .odds-legend span {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .dot-k {
      display: inline-block;
      width: 10px;
      height: 10px;
      border-radius: 3px;
    }
    .skin-source {
      font-size: 11px;
      font-weight: 600;
      color: var(--muted);
    }
    .own-tag {
      position: absolute;
      left: 6px;
      bottom: auto;
      top: 6px;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 900;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .own-tag {
      background: rgb(22 101 52 / 0.92);
      color: #bbf7d0;
      box-shadow: 0 0 0 1px rgb(74 222 128 / 0.5);
    }
    .skin.locked .skin-name {
      color: rgb(255 255 255 / 0.7);
    }
    .skin.owned:not(.legendary):not(.epic) {
      border-color: rgb(74 222 128 / 0.45);
    }

    /* Explainer */
    .help-overlay {
      z-index: 12;
      overflow-y: auto;
    }
    .help {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 14px;
      width: min(100%, 560px);
      max-height: 100%;
      overflow-y: auto;
      padding: 22px 22px 20px;
      border-radius: 2px;
      background: rgb(9 14 24 / 0.97);
      border: 1px solid rgb(255 255 255 / 0.14);
      border-top: 2px solid var(--gold);
      animation: pop-in 0.35s var(--ease);
    }
    .help-head h2 {
      margin: 0 0 4px;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .help-steps {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .help-steps li {
      display: flex;
      align-items: flex-start;
      gap: 14px;
    }
    .help-steps h4 {
      margin: 2px 0 3px;
      font-size: 14px;
      font-weight: 800;
    }
    .help-steps p {
      margin: 0;
      font-size: 13px;
      line-height: 1.45;
      color: rgb(255 255 255 / 0.72);
    }
    .help-ico {
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 40px;
      height: 40px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(255 255 255 / 0.05);
      font-size: 13px;
      font-weight: 900;
    }
    .help-ico.xp {
      background: radial-gradient(
        circle at 35% 30%,
        #fde68a,
        #facc15 60%,
        #d4a20a
      );
      color: #1a1300;
      border: 0;
    }
    .help-ico.rows {
      gap: 4px;
      align-content: center;
    }
    .help-ico.rows i {
      display: block;
      width: 24px;
      height: 7px;
      border-radius: 3px;
      background: #94a3b8;
    }
    .help-ico.rows i.premium {
      background: linear-gradient(90deg, #7c3aed, #c084fc);
    }
    .help-ico.claim {
      color: #1a1300;
      background: var(--gold);
      border: 0;
      font-size: 18px;
    }
    .help-ico.tickets {
      gap: 3px;
      align-content: center;
    }
    .help-ico.tickets .ticket {
      width: 24px;
      height: 12px;
    }
    .help-ico.odds {
      color: #fde68a;
      border-color: rgb(250 204 21 / 0.4);
      font-size: 16px;
    }
    .help-ok {
      align-self: flex-end;
      min-width: 140px;
    }

    /* Tabs: left-aligned, underlined in the page's gold. */
    .tabs {
      display: flex;
      gap: 4px;
      padding: 0 24px;
      border-bottom: 1px solid var(--line);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .tabs button {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      padding: 13px 12px;
      border: 0;
      background: none;
      color: rgb(231 237 245 / 0.58);
      font-size: 13.5px;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition: color 0.2s var(--ease);
    }
    .tabs button:first-child {
      margin-inline-start: -12px;
    }
    .tabs button:hover,
    .tabs button.active {
      color: #fff;
    }
    .tabs button::after {
      content: "";
      position: absolute;
      left: 12px;
      right: 12px;
      bottom: -1px;
      height: 2px;
      background: var(--gold);
      transform: scaleX(0);
      transition: transform 0.25s var(--ease);
    }
    .tabs button.active::after {
      transform: scaleX(1);
    }
    .badge {
      min-width: 18px;
      height: 18px;
      padding: 0 5px;
      border-radius: 9px;
      background: var(--gold);
      color: #1a1300;
      font-size: 11px;
      line-height: 18px;
      letter-spacing: 0;
    }

    .ad-reward-row {
      display: flex;
      justify-content: flex-end;
      margin-bottom: 10px;
    }
    .body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 20px 24px 28px;
    }
    .pane {
      display: flex;
      flex-direction: column;
      gap: 16px;
      animation: pane-in 0.35s var(--ease);
    }
    .pane-intro {
      margin: 0;
      color: var(--muted);
      font-size: 14px;
    }
    .card {
      padding: 16px 18px;
      border-radius: 2px;
      border: 1px solid var(--line);
      background: var(--card);
    }
    .card-title {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: rgb(231 237 245 / 0.58);
    }
    .card-title.spaced {
      margin-top: 4px;
    }
    .muted {
      margin: 0;
      color: var(--muted);
      font-size: 13px;
    }
    .small {
      font-size: 12px;
    }
    .primary {
      padding: 10px 16px;
      border: 0;
      border-radius: 2px;
      background: var(--gold);
      color: #1a1300;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.02em;
      cursor: pointer;
      transition:
        background 0.2s var(--ease),
        transform 0.2s var(--ease),
        box-shadow 0.2s var(--ease);
    }
    .primary:hover:not(:disabled) {
      background: #fde047;
    }
    .primary.rare {
      background: var(--r-rare-deep);
      color: #fff;
    }
    .primary.rare:hover:not(:disabled) {
      background: color-mix(in srgb, var(--r-rare-deep) 70%, var(--r-rare));
    }
    .primary:disabled {
      background: rgb(255 255 255 / 0.08);
      color: rgb(255 255 255 / 0.4);
      box-shadow: none;
      cursor: default;
    }

    /* Summary */
    .summary {
      display: grid;
      grid-template-columns: 1.1fr 1fr;
      gap: 16px;
    }
    .progress-card,
    .next-card {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .progress-row {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .level-badge {
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background: radial-gradient(
        circle at 35% 30%,
        #fde68a,
        var(--gold) 60%,
        #d4a20a
      );
      box-shadow:
        0 0 0 4px rgb(250 204 21 / 0.18),
        0 0 22px rgb(250 204 21 / 0.35);
      color: #1a1300;
      font-size: 26px;
      font-weight: 900;
    }
    .progress-main {
      flex: 1;
      min-width: 0;
    }
    .progress-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
    }
    .level-text {
      font-size: 18px;
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .xp-text {
      font-size: 13px;
      font-weight: 700;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .xp-bar {
      margin-top: 8px;
      height: 10px;
      border-radius: 999px;
      background: rgb(255 255 255 / 0.1);
      overflow: hidden;
    }
    .xp-fill {
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, #facc15, #fbbf24);
      box-shadow: 0 0 10px rgb(250 204 21 / 0.55);
      transition: width 0.7s var(--ease);
    }
    .progress-foot {
      margin-top: 6px;
      font-size: 12px;
      color: var(--muted);
    }
    .next-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      flex: 1;
    }
    .next-item {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.2);
    }
    .next-item.premium {
      border-color: rgb(192 132 252 / 0.35);
      background: linear-gradient(
        135deg,
        rgb(124 58 237 / 0.15),
        rgb(0 0 0 / 0.2)
      );
    }
    .next-icon {
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 52px;
      height: 52px;
      border-radius: 10px;
      background: rgb(255 255 255 / 0.05);
    }
    .next-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .next-track {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .next-item.premium .next-track {
      color: var(--purple);
    }
    .next-name {
      font-size: 15px;
      font-weight: 800;
    }
    .next-lock {
      font-size: 11px;
      color: var(--muted);
    }
    .next-pu,
    .tile-pu {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      align-self: flex-start;
      border-radius: 999px;
      background: rgb(22 101 52 / 0.55);
      box-shadow: inset 0 0 0 1px rgb(74 222 128 / 0.45);
      color: #bbf7d0;
      font-weight: 800;
      white-space: nowrap;
    }
    .next-pu {
      margin-top: 2px;
      padding: 2px 8px 2px 5px;
      font-size: 12px;
    }
    .next-pu img {
      width: 14px;
      height: 14px;
    }
    .tile-pu {
      align-self: center;
      padding: 1px 6px 1px 3px;
      font-size: 10px;
    }
    .tile-pu img {
      width: 12px;
      height: 12px;
    }
    .tile-pu img,
    .next-pu img,
    .pu-chip img,
    .offer-caps img.pu {
      filter: brightness(1.7) drop-shadow(0 0 3px rgb(74 222 128 / 0.8));
    }
    .tile.has-pu {
      gap: 4px;
    }
    .tile.has-pu .tile-icon {
      height: 32px;
    }
    .tile.has-pu .ri-caps {
      width: 26px;
      height: 26px;
    }

    /* Flags, crowns and bomb effects a pass level unlocks: their art in a
       ring of their rarity's colour. */
    .xr-common {
      --xc: var(--r-common);
    }
    .xr-rare {
      --xc: var(--r-rare);
    }
    .xr-epic {
      --xc: var(--r-epic);
    }
    .xr-legendary {
      --xc: var(--r-legendary);
    }
    .ri-extra {
      display: block;
      width: 40px;
      height: 40px;
      border-radius: 9px;
      box-shadow:
        0 0 0 2px var(--xc),
        0 0 12px -2px var(--xc);
    }
    .tile.has-extra.extra-rare {
      border-color: color-mix(in srgb, var(--r-rare) 55%, transparent);
    }
    .tile.has-extra.extra-epic {
      border-color: color-mix(in srgb, var(--r-epic) 70%, transparent);
      box-shadow: 0 0 14px -4px var(--r-epic);
    }
    .tile.has-extra.extra-legendary {
      border-color: color-mix(in srgb, var(--r-legendary) 70%, transparent);
      box-shadow: 0 0 14px -4px var(--r-legendary);
    }
    .tile.has-extra .tile-label {
      color: #fff;
      font-weight: 800;
    }
    .tile-caps {
      position: absolute;
      top: 4px;
      left: 5px;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      font-size: 10px;
      font-weight: 800;
      color: #fde68a;
    }
    .tile-caps img {
      width: 12px;
      height: 12px;
    }
    .tile-extras {
      position: absolute;
      top: 4px;
      left: 4px;
      display: flex;
      gap: 2px;
    }
    .tile-extras .tx {
      width: 18px;
      height: 18px;
      border-radius: 5px;
      box-shadow: 0 0 0 1.5px var(--xc);
    }
    .next-extra {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-top: 2px;
      font-size: 12px;
      font-weight: 800;
      color: color-mix(in srgb, var(--xc) 45%, #fff);
    }
    .next-extra .nx {
      width: 18px;
      height: 18px;
      border-radius: 5px;
      box-shadow: 0 0 0 1.5px var(--xc);
    }
    .extras {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      gap: 8px;
    }
    .xcard {
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.22);
    }
    .xcard.rare {
      border-color: color-mix(in srgb, var(--r-rare) 40%, transparent);
    }
    .xcard.epic {
      border-color: color-mix(in srgb, var(--r-epic) 60%, transparent);
      box-shadow: 0 0 12px -2px
        color-mix(in srgb, var(--r-epic) 55%, transparent);
    }
    .xcard.legendary {
      border: 1px solid var(--r-legendary);
      background: linear-gradient(
        135deg,
        color-mix(in srgb, var(--r-legendary) 16%, transparent),
        rgb(0 0 0 / 0.25)
      );
      box-shadow: 0 0 14px
        color-mix(in srgb, var(--r-legendary) 55%, transparent);
      animation: legendary-glow 1.8s ease-in-out infinite;
    }
    .xcard-art {
      flex-shrink: 0;
      width: 44px;
      height: 44px;
      border-radius: 9px;
      box-shadow:
        0 0 0 2px var(--xc),
        0 0 12px -3px var(--xc);
    }
    .xcard.locked.common .xcard-art,
    .xcard.locked.rare .xcard-art {
      filter: saturate(0.55) brightness(0.62);
    }
    .xcard.locked.epic .xcard-art,
    .xcard.locked.legendary .xcard-art {
      filter: brightness(0.9);
    }
    .xcard-text {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 3px;
      min-width: 0;
    }
    .xcard-name {
      font-size: 13px;
      font-weight: 800;
    }
    .xcard-tags {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 6px;
    }
    .xcard-kind {
      font-size: 11px;
      font-weight: 600;
      color: var(--muted);
    }
    .xcard.locked .xcard-name {
      color: rgb(255 255 255 / 0.7);
    }

    /* Reward icons */
    .ri-caps {
      width: 30px;
      height: 30px;
    }
    .ri-skin {
      display: block;
      width: 40px;
      height: 40px;
      border-radius: 8px;
      overflow: hidden;
      border: 2px solid var(--accent);
    }

    .ticket {
      display: inline-block;
      flex-shrink: 0;
      width: 30px;
      height: 20px;
      border-radius: 4px;
      -webkit-mask:
        radial-gradient(circle at 0 50%, transparent 5px, #000 5.5px) left / 51%
          100% no-repeat,
        radial-gradient(circle at 100% 50%, transparent 5px, #000 5.5px) right /
          51% 100% no-repeat;
      mask:
        radial-gradient(circle at 0 50%, transparent 5px, #000 5.5px) left / 51%
          100% no-repeat,
        radial-gradient(circle at 100% 50%, transparent 5px, #000 5.5px) right /
          51% 100% no-repeat;
    }
    .ticket.common {
      background: linear-gradient(135deg, #cbd5e1, #64748b);
    }
    .ticket.rare {
      background: linear-gradient(
        135deg,
        var(--r-rare-light),
        var(--r-rare-deep)
      );
    }
    .chip .ticket {
      width: 24px;
      height: 16px;
    }

    /* Reward track */
    .track-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
    }
    .track-nav {
      display: flex;
      gap: 6px;
    }
    .track {
      display: flex;
      gap: 10px;
    }
    .track-labels {
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      width: 92px;
    }
    .lbl {
      height: 104px;
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
      line-height: 1.3;
    }
    .lbl.premium {
      color: var(--purple);
    }
    .lbl-gap {
      height: 40px;
    }
    .track-scroller {
      flex: 1;
      min-width: 0;
      overflow-x: auto;
      scrollbar-width: thin;
      scrollbar-color: rgb(255 255 255 / 0.2) transparent;
      -webkit-mask-image: linear-gradient(
        90deg,
        transparent,
        #000 24px,
        #000 calc(100% - 24px),
        transparent
      );
      mask-image: linear-gradient(
        90deg,
        transparent,
        #000 24px,
        #000 calc(100% - 24px),
        transparent
      );
    }
    .track-row {
      position: relative;
      display: flex;
      width: max-content;
      padding: 0 24px 10px;
    }
    .track-line {
      position: absolute;
      top: 122px;
      left: calc(24px + 46px);
      right: calc(24px + 46px);
      height: 2px;
      border-radius: 0;
      background: rgb(255 255 255 / 0.12);
    }
    .track-line-fill {
      height: 100%;
      width: calc(var(--fill) * 100%);
      border-radius: 2px;
      background: #facc15;
      transition: width 0.7s var(--ease);
    }
    .node {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      width: 92px;
      flex: 0 0 92px;
    }
    .dot {
      position: relative;
      z-index: 1;
      display: grid;
      place-items: center;
      height: 40px;
    }
    .dot span {
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
      border-radius: 50%;
      background: #1f2330;
      border: 2px solid rgb(255 255 255 / 0.22);
      color: rgb(255 255 255 / 0.7);
      font-size: 12px;
      font-weight: 800;
      transition:
        background 0.3s var(--ease),
        border-color 0.3s var(--ease),
        color 0.3s var(--ease);
    }
    .node.passed .dot span {
      background: var(--gold);
      border-color: var(--gold-soft);
      color: #1a1300;
    }
    .node.current .dot span {
      width: 34px;
      height: 34px;
      font-size: 14px;
      box-shadow:
        0 0 0 3px rgb(250 204 21 / 0.95),
        0 0 16px rgb(250 204 21 / 0.75);
    }
    .tile {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      width: 82px;
      height: 96px;
      margin: 4px 0;
      padding: 8px 4px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.22);
      color: #fff;
      cursor: default;
      transition:
        transform 0.25s var(--ease),
        border-color 0.25s var(--ease),
        box-shadow 0.25s var(--ease),
        opacity 0.25s var(--ease);
    }
    .tile.premium {
      background: linear-gradient(
        160deg,
        rgb(124 58 237 / 0.16),
        rgb(0 0 0 / 0.25)
      );
      border-color: rgb(192 132 252 / 0.22);
    }
    .tile.is-skin {
      border-color: color-mix(in srgb, var(--r-legendary) 60%, transparent);
      box-shadow: 0 0 14px -4px var(--r-legendary);
    }
    .tile.locked {
      opacity: 0.55;
    }
    .tile.claimed {
      opacity: 0.45;
    }
    .tile.ready {
      cursor: pointer;
      border-color: rgb(250 204 21 / 0.8);
      box-shadow: 0 0 14px rgb(250 204 21 / 0.3);
      animation: ready 2.2s ease-in-out infinite;
    }
    .tile.ready:hover {
      transform: translateY(-3px);
      box-shadow: 0 0 22px rgb(250 204 21 / 0.5);
    }
    .tile-icon {
      display: grid;
      place-items: center;
      height: 42px;
    }
    .tile-label {
      max-width: 100%;
      overflow: hidden;
      font-size: 11px;
      font-weight: 700;
      line-height: 1.2;
      text-align: center;
      color: rgb(255 255 255 / 0.85);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .tile-check {
      position: absolute;
      top: 4px;
      right: 6px;
      color: #4ade80;
      font-size: 13px;
      font-weight: 900;
    }
    .tile-lock {
      position: absolute;
      top: 3px;
      right: 4px;
      font-size: 11px;
    }
    .tile-claim {
      position: absolute;
      bottom: -9px;
      padding: 1px 8px;
      border-radius: 999px;
      background: var(--gold);
      color: #1a1300;
      font-size: 10px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }

    /* Crates */
    .crates {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 16px;
    }
    .crate-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      text-align: center;
    }
    .crate-card.rare {
      border-color: color-mix(in srgb, var(--r-rare) 40%, transparent);
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--r-rare) 13%, transparent),
        var(--card)
      );
    }
    .crate-art {
      width: 190px;
      height: 190px;
      animation: hover 4s ease-in-out infinite;
    }
    .crate-card.rare .crate-art {
      filter: drop-shadow(
        0 0 14px color-mix(in srgb, var(--r-rare) 50%, transparent)
      );
    }
    .crate-art svg {
      width: 100%;
      height: 100%;
    }
    .crate-card h3 {
      margin: 0;
      font-size: 18px;
      font-weight: 900;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .crate-tickets {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 700;
      color: rgb(255 255 255 / 0.8);
    }
    .crate-card .primary {
      width: 100%;
      margin-top: 4px;
    }
    .crate-hint {
      margin: 2px 0 0;
      font-size: 13px;
      font-weight: 700;
      color: rgb(255 255 255 / 0.72);
    }
    .crate-hint.ready {
      color: #fde68a;
    }
    .link-btn {
      padding: 4px 6px;
      border: 0;
      background: none;
      color: var(--aqua);
      font-size: 13px;
      font-weight: 800;
      cursor: pointer;
    }
    .link-btn:hover {
      text-decoration: underline;
    }
    .link-btn.inline {
      padding: 0 2px;
    }
    .schedule {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .schedule-head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 4px 16px;
    }
    .schedule-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sched {
      position: relative;
      display: grid;
      grid-template-columns: auto 1fr;
      grid-template-areas:
        "icon level"
        "icon name";
      align-items: center;
      column-gap: 9px;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.22);
    }
    .sched .ticket {
      grid-area: icon;
      width: 26px;
      height: 17px;
    }
    .sched.rare {
      border-color: color-mix(in srgb, var(--r-rare) 40%, transparent);
    }
    .sched.claimed {
      opacity: 0.5;
    }
    .sched.ready {
      border-color: rgb(250 204 21 / 0.8);
      box-shadow: 0 0 12px rgb(250 204 21 / 0.25);
    }
    .sched-level {
      grid-area: level;
      font-size: 12px;
      font-weight: 800;
    }
    .sched-name {
      grid-area: name;
      font-size: 11px;
      font-weight: 700;
      color: var(--muted);
    }
    .sched-state {
      position: absolute;
      top: 6px;
      right: 8px;
      font-size: 10px;
      font-weight: 900;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #fde68a;
    }
    .sched.claimed .sched-state {
      color: #4ade80;
    }

    /* Collection */
    .skins {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 12px;
    }
    .skin {
      position: relative;
      display: flex;
      flex-direction: column;
      padding: 0;
      border-radius: 12px;
      overflow: hidden;
      border: 1px solid var(--line);
      background: var(--card);
      color: #fff;
      cursor: pointer;
      text-align: left;
      transition:
        transform 0.25s var(--ease),
        box-shadow 0.25s var(--ease),
        border-color 0.25s var(--ease);
    }
    .skin:hover {
      transform: translateY(-3px);
      border-color: color-mix(in srgb, var(--accent) 60%, transparent);
      box-shadow: 0 8px 24px rgb(0 0 0 / 0.35);
    }
    .skin.rare.owned {
      border-color: color-mix(in srgb, var(--r-rare) 55%, transparent);
    }
    .skin-art {
      display: block;
      width: 100%;
      aspect-ratio: 1;
    }
    .skin-meta {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 9px 10px 11px;
    }
    .skin-name {
      font-size: 13px;
      font-weight: 800;
    }
    .rarity-tag {
      align-self: flex-start;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    /* Rarity colours: the shared palette (Rarity.ts), as on the Store and
       the Inventory. */
    .rarity-tag.common {
      background: color-mix(in srgb, var(--r-common) 20%, transparent);
      color: var(--r-common-light);
    }
    .rarity-tag.rare {
      background: color-mix(in srgb, var(--r-rare) 24%, transparent);
      color: var(--r-rare-light);
    }
    .rarity-tag.epic {
      background: linear-gradient(90deg, var(--r-epic-deep), var(--r-epic));
      color: #fff;
    }
    /* Epic: a violet border, a step below the legendary's molten one. */
    .skin.epic,
    .preview-art.epic,
    .ri-skin.epic {
      border: 2px solid var(--r-epic);
      box-shadow: 0 0 12px color-mix(in srgb, var(--r-epic) 60%, transparent);
    }
    .test-tag.ranked-tag {
      background: var(--r-epic-deep);
      color: #fff;
    }
    .rarity-tag.legendary {
      background: linear-gradient(
        90deg,
        var(--r-legendary-deep),
        var(--r-legendary),
        var(--r-legendary-deep)
      );
      color: #fff;
      text-shadow: 0 1px 2px rgb(0 0 0 / 0.45);
    }
    /* The legendary always has a glowing molten border, owned or not. */
    .skin.legendary,
    .preview-art.legendary,
    .ri-skin.legendary {
      border: 2px solid var(--r-legendary);
      box-shadow: 0 0 14px
        color-mix(in srgb, var(--r-legendary) 65%, transparent);
      animation: legendary-glow 1.8s ease-in-out infinite;
    }
    .preview-art.legendary {
      border-width: 3px;
    }
    @keyframes legendary-glow {
      50% {
        border-color: var(--r-legendary-light);
        box-shadow: 0 0 28px var(--r-legendary);
      }
    }
    .count {
      position: absolute;
      top: 6px;
      right: 6px;
      padding: 2px 7px;
      border-radius: 8px;
      background: rgb(0 0 0 / 0.65);
      font-size: 12px;
      font-weight: 800;
    }
    .test-tag {
      position: absolute;
      top: 30px;
      left: 6px;
      padding: 2px 6px;
      border-radius: 6px;
      background: var(--gold);
      color: #1a1300;
      font-size: 10px;
      font-weight: 900;
      letter-spacing: 0.08em;
    }

    /* Skin preview */
    .overlay {
      position: absolute;
      inset: 0;
      z-index: 6;
      display: grid;
      place-items: center;
      padding: 16px;
      background: rgb(2 6 15 / 0.7);
      animation: fade 0.25s var(--ease);
    }
    .preview {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      width: min(92%, 340px);
      padding: 22px;
      border-radius: 16px;
      background: var(--surface);
      border: 1px solid var(--line);
      text-align: center;
      animation: pop-in 0.35s var(--ease);
    }
    .preview-art {
      width: 240px;
      max-width: 100%;
      aspect-ratio: 1;
      border-radius: 14px;
      overflow: hidden;
      border: 2px solid var(--accent);
    }
    .preview-art.rare {
      box-shadow: 0 0 28px color-mix(in srgb, var(--accent) 55%, transparent);
    }

    .preview h3 {
      margin: 2px 0 0;
      font-size: 20px;
      font-weight: 900;
      text-transform: uppercase;
    }
    .equip-in-game {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
    }
    .equip-in-game p {
      margin: 0;
    }
    .placeholder {
      margin: 0;
      font-size: 11px;
      color: rgb(252 211 77 / 0.8);
    }

    /* Host drawer */
    .host {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      z-index: 5;
      display: flex;
      flex-direction: column;
      width: min(320px, 100%);
      background: #0d1525;
      border-left: 1px solid rgb(250 204 21 / 0.3);
      box-shadow: -20px 0 40px rgb(0 0 0 / 0.4);
      transform: translateX(105%);
      visibility: hidden;
      transition:
        transform 0.35s var(--ease),
        visibility 0s linear 0.35s;
    }
    .host.open {
      transform: translateX(0);
      visibility: visible;
      transition:
        transform 0.35s var(--ease),
        visibility 0s;
    }
    .host-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 14px 16px;
      border-bottom: 1px solid var(--line);
      color: #fcd34d;
      font-weight: 900;
      font-size: 13px;
      letter-spacing: 0.1em;
      text-transform: uppercase;
    }
    .host-body {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 14px 16px 20px;
    }
    .h-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .h-group label {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.45);
    }
    .row {
      display: flex;
      gap: 6px;
    }
    .row > * {
      flex: 1;
      min-width: 0;
    }
    .host input,
    .host select {
      height: 34px;
      padding: 0 8px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.3);
      color: #fff;
      font: inherit;
      font-size: 13px;
    }
    .host-body button {
      height: 34px;
      padding: 0 8px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: rgb(255 255 255 / 0.06);
      color: #fff;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      transition: background 0.2s var(--ease);
    }
    .host-body button:hover {
      background: rgb(255 255 255 / 0.12);
    }
    .host-body button.rare {
      border-color: color-mix(in srgb, var(--r-rare) 40%, transparent);
      background: color-mix(in srgb, var(--r-rare) 16%, transparent);
    }
    .host-body button.on {
      border-color: rgb(74 222 128 / 0.5);
      background: rgb(74 222 128 / 0.12);
    }
    .host-body button.wide {
      width: 100%;
    }
    .host-body button.danger {
      border-color: rgb(248 113 113 / 0.4);
      background: rgb(220 38 38 / 0.12);
    }

    /* Toast */
    .toast {
      position: absolute;
      left: 50%;
      bottom: 20px;
      z-index: 7;
      max-width: calc(100% - 32px);
      padding: 10px 16px;
      border-radius: 12px;
      background: rgb(13 21 37 / 0.96);
      border: 1px solid rgb(63 169 245 / 0.4);
      box-shadow: 0 10px 30px rgb(0 0 0 / 0.4);
      font-size: 14px;
      font-weight: 700;
      transform: translateX(-50%);
      animation: toast-in 0.35s var(--ease);
    }
    .toast.level {
      border-color: rgb(250 204 21 / 0.7);
      color: #fde68a;
      box-shadow: 0 0 24px rgb(250 204 21 / 0.3);
    }

    /* Flying caps */
    .flying {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 8;
    }
    .fly-cap {
      position: fixed;
      left: 0;
      top: 0;
      width: 24px;
      height: 24px;
      filter: drop-shadow(0 0 6px rgb(250 204 21 / 0.6));
      animation: fly 1.05s var(--delay) cubic-bezier(0.55, 0, 0.45, 1) both;
    }

    @keyframes fly {
      0% {
        transform: translate(var(--x), var(--y)) scale(0);
        opacity: 0;
      }
      25% {
        transform: translate(var(--x), calc(var(--y) - 24px)) scale(1.15);
        opacity: 1;
      }
      100% {
        transform: translate(var(--cap-tx), var(--cap-ty)) scale(0.6);
        opacity: 0;
      }
    }
    @keyframes float {
      0% {
        opacity: 0;
        transform: translateY(6px);
      }
      20% {
        opacity: 1;
        transform: translateY(0);
      }
      100% {
        opacity: 0;
        transform: translateY(18px);
      }
    }
    @keyframes ready {
      50% {
        box-shadow: 0 0 22px rgb(250 204 21 / 0.45);
      }
    }
    @keyframes hover {
      50% {
        transform: translateY(-6px);
      }
    }
    @keyframes fade {
      from {
        opacity: 0;
      }
    }
    /* Opaque early, so the closed vault doors read as solid metal. */
    @keyframes panel-in {
      from {
        opacity: 0;
        transform: translateY(12px) scale(0.985);
      }
      40% {
        opacity: 1;
      }
    }
    @keyframes pane-in {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
    @keyframes pop-in {
      from {
        opacity: 0;
        transform: scale(0.94);
      }
    }
    @keyframes toast-in {
      from {
        opacity: 0;
        transform: translate(-50%, 8px);
      }
    }

    /* Desktop: the same frame as the inline pages (Store, Clans...), under
       the nav bar, which stays visible (dimmed) behind the scrim. */
    @media (min-width: 1024px) and (min-height: 801px) {
      /* (Not padding on :host: the page's CSS reset outranks :host.) */
      :host {
        place-items: start center;
      }
      .panel {
        margin-top: 83px;
        height: calc(100dvh - 83px - 28px);
      }
    }

    @media (max-width: 760px) {
      .panel {
        width: 100vw;
        height: 100dvh;
        border-radius: 0;
        border: 0;
        border-top: 2px solid var(--gold);
        background: rgb(7 11 20 / 0.97);
      }
      /* Title and actions on one row, the wallet chips on the next. */
      header {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas:
          "title actions"
          "wallet wallet";
        align-items: start;
        gap: 10px 8px;
        padding: 12px 14px 8px;
      }
      header .title {
        grid-area: title;
        min-width: 0;
      }
      h1 {
        font-size: 22px;
        line-height: 28px;
      }
      .head-actions {
        grid-area: actions;
        gap: 6px;
      }
      .wallet {
        grid-area: wallet;
        gap: 6px;
        overflow-x: auto;
        scrollbar-width: none;
        /* The floaters hang below the chips. */
        padding-bottom: 2px;
      }
      .tabs {
        padding: 0 14px;
      }
      .tabs button {
        padding: 12px 10px;
        font-size: 13px;
      }
      .body {
        padding: 14px;
      }
      .summary {
        grid-template-columns: 1fr;
      }
      /* The two next rewards side by side, icon over text. */
      .next-item {
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
        padding: 10px;
      }
      .next-icon {
        width: 36px;
        height: 36px;
      }
      .next-icon .ri-caps {
        width: 26px;
        height: 26px;
      }
      /* The padlock alone says it needs the pass (the tiles say it too). */
      .next-lock {
        display: none;
      }
      .next-track {
        font-size: 10px;
        letter-spacing: 0.06em;
        white-space: nowrap;
      }
      .next-item.locked .next-track::after {
        content: " 🔒";
        font-size: 9px;
        letter-spacing: 0;
      }
      .subtitle {
        white-space: nowrap;
      }
      .test-pill {
        font-size: 10px;
      }
      .wallet .chip {
        flex: 1 0 auto;
        gap: 5px;
        padding: 0 8px 0 6px;
      }
      .chip-label {
        letter-spacing: 0.04em;
      }
      .next-name {
        font-size: 14px;
      }
      /* The track's row labels turn sideways so the tiles get the width. */
      .track {
        gap: 4px;
      }
      .track-labels {
        width: 18px;
      }
      .lbl {
        justify-content: center;
        font-size: 9px;
        letter-spacing: 0.12em;
        white-space: nowrap;
        writing-mode: vertical-rl;
        transform: rotate(180deg);
      }
      .lbl-lock {
        display: none;
      }
      .track-row {
        padding: 0 14px 10px;
      }
      .track-line {
        left: calc(14px + 40px);
        right: calc(14px + 40px);
      }
      .node {
        width: 80px;
        flex: 0 0 80px;
      }
      .tile {
        width: 74px;
      }
      .help-label {
        display: none;
      }
      .host-btn {
        white-space: nowrap;
        font-size: 10px;
        padding: 0 8px;
        letter-spacing: 0.04em;
      }
      .help-btn {
        padding: 0 8px;
      }
      .offer-group {
        padding: 14px 12px 14px;
      }
      .skins {
        grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
        gap: 10px;
      }
      .milestones {
        grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
      }
      .extras {
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      }
      .xcard {
        gap: 8px;
        padding: 8px;
      }
      .xcard-art {
        width: 36px;
        height: 36px;
      }
      .schedule-list {
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
      }
      .sched {
        column-gap: 6px;
        padding: 7px 8px;
      }
      .sched .ticket {
        width: 20px;
        height: 13px;
      }
      .help {
        padding: 18px 16px 16px;
      }
      .help-ok {
        align-self: stretch;
      }
    }
    /* Low effects: the same look, standing still, with no full-screen
       blur behind the panel. */
    :host([fx-low]) .backdrop {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      background: rgb(2 6 15 / 0.8);
    }
    :host([fx-low]) .vault-bg,
    :host([fx-low]) .vault-bg *,
    :host([fx-low]) .tile.ready,
    :host([fx-low]) .crate-art,
    :host([fx-low]) .skin.legendary,
    :host([fx-low]) .xcard.legendary,
    :host([fx-low]) .preview-art.legendary,
    :host([fx-low]) .ri-skin.legendary {
      animation: none !important;
      will-change: auto !important;
    }
    /* Hidden tab: every looping animation of the lab stands still. */
    :host([bg-paused]) .tile.ready,
    :host([bg-paused]) .crate-art,
    :host([bg-paused]) .skin.legendary,
    :host([bg-paused]) .xcard.legendary,
    :host([bg-paused]) .preview-art.legendary,
    :host([bg-paused]) .ri-skin.legendary,
    :host([bg-paused]) .skin-swatch-glow,
    :host([bg-paused]) .skin-swatch-sheen {
      animation-play-state: paused !important;
    }
    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation-duration: 0.01s !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01s !important;
      }
      /* The vault grid stands still rather than playing once. */
      .vault-bg,
      .vault-bg * {
        animation: none !important;
      }
    }

    /* ---- Round glass, warm orange page theme (later rules win) ---------- */
    :host {
      --bp-accent: #fb923c;
      --edge: rgb(251 146 60 / 0.28);
      --edge-2: rgb(253 186 116 / 0.5);
      --glow: rgb(251 146 60 / 0.3);
      --card: rgb(16 28 50 / 0.7);
    }
    .backdrop {
      /* A heavy blur, so the play screen's panels under this overlay melt
         into colour instead of reading as ghost text through the glass. */
      background: rgb(3 11 24 / 0.84);
      -webkit-backdrop-filter: blur(22px) saturate(1.1);
      backdrop-filter: blur(22px) saturate(1.1);
    }
    .panel {
      background:
        radial-gradient(
          120% 50% at 100% 0%,
          rgb(251 146 60 / 0.13),
          transparent 60%
        ),
        linear-gradient(180deg, rgb(16 28 50 / 0.76), rgb(9 16 32 / 0.84));
      border: 1px solid var(--edge);
      border-radius: 22px;
      box-shadow:
        0 0 0 1px rgb(0 0 0 / 0.2),
        0 0 60px -16px var(--glow),
        0 30px 80px -30px rgb(0 0 0 / 0.8),
        inset 0 1px 0 rgb(255 255 255 / 0.06);
    }
    .panel::after {
      content: "";
      position: absolute;
      inset: 0 8% auto;
      height: 1px;
      background: linear-gradient(
        90deg,
        transparent,
        var(--bp-accent) 30%,
        var(--bp-accent) 70%,
        transparent
      );
      opacity: 0.85;
      pointer-events: none;
      z-index: 3;
    }

    /* Header: the title over glowing terrain contour lines (TopoArt.ts). */
    header {
      position: relative;
      isolation: isolate;
      min-height: 96px;
      padding: 22px 28px 16px;
      background: radial-gradient(
        60% 140% at 80% 100%,
        rgb(251 146 60 / 0.1),
        transparent 70%
      );
    }
    header > :not(.pg-topo) {
      position: relative;
      z-index: 1;
    }
    .pg-topo {
      position: absolute;
      inset: auto 0 0;
      z-index: 0;
      width: 100%;
      height: 100%;
      max-height: 124px;
      color: var(--bp-accent);
      pointer-events: none;
      -webkit-mask-image: linear-gradient(
        90deg,
        transparent 0%,
        rgb(0 0 0 / 0.35) 24%,
        #000 60%
      );
      mask-image: linear-gradient(
        90deg,
        transparent 0%,
        rgb(0 0 0 / 0.35) 24%,
        #000 60%
      );
    }
    .pg-topo__fill {
      fill: currentColor;
      fill-opacity: 0.08;
    }
    .pg-topo__echo {
      fill: none;
      stroke: currentColor;
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
    }
    .pg-topo__ridge {
      fill: none;
      stroke: #fed7aa;
      stroke-width: 1.6;
      stroke-linejoin: round;
      vector-effect: non-scaling-stroke;
      filter: drop-shadow(0 0 2px currentColor)
        drop-shadow(0 0 7px currentColor);
    }
    .pg-topo__node {
      fill: #ffedd5;
      filter: drop-shadow(0 0 4px currentColor);
    }
    h1 {
      font-size: 32px;
      line-height: 38px;
      font-weight: 800;
      letter-spacing: -0.02em;
      text-shadow:
        0 0 28px rgb(251 146 60 / 0.45),
        0 2px 10px rgb(0 0 0 / 0.45);
    }

    /* Pills and rounded controls. */
    .chip,
    .test-pill {
      border-radius: 999px;
      background: rgb(8 18 34 / 0.62);
      -webkit-backdrop-filter: blur(6px);
      backdrop-filter: blur(6px);
    }
    .chip {
      padding: 0 14px 0 8px;
    }
    .icon-btn,
    .ghost {
      border-radius: 999px;
      background: rgb(8 18 34 / 0.62);
      -webkit-backdrop-filter: blur(6px);
      backdrop-filter: blur(6px);
    }
    .icon-btn.close-btn {
      width: 36px;
      padding: 0;
    }
    .icon-btn:hover,
    .ghost:hover {
      background: rgb(20 36 60 / 0.8);
      border-color: var(--edge-2);
      box-shadow: 0 0 14px -2px var(--glow);
    }
    .src-badge,
    .dot-k,
    .help-ico.rows i {
      border-radius: 6px;
    }
    .card {
      border-radius: 16px;
      border-color: rgb(255 255 255 / 0.09);
      box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 0.06),
        0 14px 34px -20px rgb(0 0 0 / 0.75);
    }
    .primary {
      border-radius: 12px;
      background: linear-gradient(180deg, #fde68a, var(--gold));
      box-shadow:
        0 0 18px -4px rgb(250 204 21 / 0.6),
        inset 0 1px 0 rgb(255 255 255 / 0.45);
    }
    .primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #fef3c7, #fde047);
    }
    .primary.rare {
      background: var(--r-rare-deep);
      box-shadow: 0 0 18px -4px var(--r-rare-deep);
    }
    .help {
      border-radius: 20px;
      border: 1px solid var(--edge);
      background: rgb(10 20 38 / 0.94);
      box-shadow:
        0 0 50px -14px var(--glow),
        0 30px 70px -30px rgb(0 0 0 / 0.8);
    }
    .track-line,
    .track-line-fill {
      border-radius: 999px;
    }

    /* Tabs: pills. */
    .tabs {
      gap: 6px;
      padding: 10px 28px;
    }
    .tabs button {
      padding: 0 16px;
      min-height: 36px;
      border: 1px solid rgb(255 255 255 / 0.07);
      border-radius: 999px;
      background: rgb(255 255 255 / 0.04);
      transition:
        color 0.15s,
        background 0.15s,
        border-color 0.15s;
    }
    .tabs button:first-child {
      margin-inline-start: 0;
    }
    .tabs button:hover {
      background: rgb(255 255 255 / 0.08);
    }
    .tabs button.active {
      background: linear-gradient(
        180deg,
        rgb(251 146 60 / 0.32),
        rgb(251 146 60 / 0.14)
      );
      border-color: rgb(253 186 116 / 0.6);
      box-shadow:
        0 0 16px -4px rgb(251 146 60 / 0.6),
        inset 0 1px 0 rgb(255 255 255 / 0.12);
    }
    .tabs button::after {
      display: none;
    }

    @media (max-width: 760px) {
      .panel {
        border: 0;
        border-radius: 0;
        box-shadow: none;
        background:
          radial-gradient(
            120% 40% at 100% 0%,
            rgb(251 146 60 / 0.14),
            transparent 60%
          ),
          rgb(8 15 30 / 0.95);
      }
      header {
        min-height: 0;
        padding: 12px 14px 8px;
      }
      h1 {
        font-size: 24px;
        line-height: 30px;
      }
      .tabs {
        padding: 8px 14px;
      }
      .tabs button {
        padding: 0 12px;
      }
      .pg-topo {
        max-height: 72px;
        -webkit-mask-image: linear-gradient(90deg, rgb(0 0 0 / 0.25), #000 70%);
        mask-image: linear-gradient(90deg, rgb(0 0 0 / 0.25), #000 70%);
      }
    }
  `;
}

/**
 * Opens the lab (one at a time). `audioContext`: made inside the nav click
 * (OpenLab.ts) for the vault doors' cue; the lab owns and closes it.
 */
export function openBattlePassLab(
  opts: { audioContext?: AudioContext | null } = {},
): void {
  if (document.querySelector("bp-test-lab")) {
    void opts.audioContext?.close().catch(() => undefined);
    return;
  }
  const lab = document.createElement("bp-test-lab");
  lab.introAudioContext = opts.audioContext ?? null;
  document.body.appendChild(lab);
}

declare global {
  interface HTMLElementTagNameMap {
    "bp-test-lab": BattlePassLab;
  }
}
