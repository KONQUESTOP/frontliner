import { assetUrl } from "@openfront/shared/AssetUrls";
import type { AdminGrantRequest } from "@openfront/shared/FrontlinerApiSchemas";
import {
  type CatalogExtra,
  extraUnlocked,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  crateBonusSkin,
  duplicateRefund,
  PASS_COMMON_SKIN_LEVEL,
  PASS_COMMON_SKINS,
  passPlutonium,
  RANKED_COMMON_SKINS,
  trackDuplicatePlutonium,
} from "@openfront/shared/FrontlinerRewards";
import { html, LitElement, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { EFFECTS_TIER_CHANGED_EVENT, isLowEffects } from "../EffectsQuality";
import { onGamePortal } from "../PortalFlag";
import { translateText } from "../Translate";
import { UserSettings } from "../UserSettings";
import { battlePassStyles } from "./BattlePassStyles";
import { CrateKind, crateArt, pedestalArt } from "./CrateArt";
import "../AdRewardButton";
import { CrateAudio, preloadCrateSounds } from "./CrateAudio";
import "./CrateOpening";
import { attachDragScroll } from "./DragScroll";
import { battlePassLabAvailable } from "./OpenLab";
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
import { skinSwatch } from "./SkinSwatch";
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
import { hexBadge, icons } from "./VaultArt";
import {
  startVaultDust,
  VAULT_TIMING,
  vaultBackground,
  vaultIntro,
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
  /** Where it lands: the CAPS or the Plutonium pill. */
  tx: number;
  ty: number;
  pu: boolean;
}

/** One spark of a claim burst (fixed px: origin, then its flight). */
interface Spark {
  id: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  size: number;
  delay: number;
  color: string;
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
  @state() private sparks: Spark[] = [];
  @state() private rings: { id: number; x: number; y: number }[] = [];
  /** Bumped on a level-up: re-keys the badge's flash ring. */
  @state() private levelFlash = 0;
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
  /** Set by openBattlePassLab: the door cue's file, downloading since the click. */
  introSoundBytes: Promise<ArrayBuffer | null> | null = null;
  private introAudio: CrateAudio | null = null;
  /** Claim / level-up cues: made in the first claim click. */
  private passAudio: CrateAudio | null = null;
  private introTimers: ReturnType<typeof setTimeout>[] = [];
  @query(".caps-chip img") private capsEl!: HTMLElement;
  @query(".track-scroller") private scroller!: HTMLElement;

  private nextId = 1;
  private countRaf = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private scrolledOnce = false;
  private shownLevel = testState.level;
  private stopDust: (() => void) | null = null;
  /** The track's drag-to-scroll, and the scroller it is on (re-made per tab). */
  private dragScrollEl: HTMLElement | null = null;
  private detachDragScroll: (() => void) | null = null;

  connectedCallback() {
    super.connectedCallback();
    testState.addEventListener(TEST_STATE_CHANGED, this.onState);
    testState.addEventListener(TEST_STATE_SYNCED, this.onSynced);
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener(EFFECTS_TIER_CHANGED_EVENT, this.onEffectsTier);
    this.addEventListener("pointerdown", this.onLabPointerDown);
    this.addEventListener("click", this.onLabPointerDown);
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
    this.removeEventListener("pointerdown", this.onLabPointerDown);
    this.removeEventListener("click", this.onLabPointerDown);
    this.passAudio?.dispose();
    this.passAudio = null;
    cancelAnimationFrame(this.countRaf);
    this.stopDust?.();
    this.stopDust = null;
    this.detachDragScroll?.();
    this.detachDragScroll = null;
    this.dragScrollEl = null;
    // Closing the lab mid-opening silences it at once.
    this.opening?.audio.dispose();
  }

  protected firstUpdated() {
    const canvas = this.renderRoot.querySelector<HTMLCanvasElement>(".vb-dust");
    if (canvas && !reducedMotion())
      this.stopDust = startVaultDust(
        canvas,
        () => this.hasAttribute("fx-low") || this.hasAttribute("bg-paused"),
      );
  }

  protected updated(changed: PropertyValues) {
    // The track scroller comes and goes with the Pass tab: follow it.
    const scroller = this.scroller ?? null;
    if (scroller !== this.dragScrollEl) {
      this.detachDragScroll?.();
      this.detachDragScroll = scroller ? attachDragScroll(scroller) : null;
      this.dragScrollEl = scroller;
    }
    if (this.tab === "pass" && (!this.scrolledOnce || changed.has("tab"))) {
      this.scrolledOnce = true;
      this.scrollToLevel(testState.level, "instant");
    }
    // A level gained (claims, XP, a sync): the hex badge flashes.
    if (testState.level > this.shownLevel) {
      if (!reducedMotion()) this.levelFlash++;
      // Only once a click in the lab has made the context.
      this.passAudio?.levelUp();
    }
    this.shownLevel = testState.level;
  }

  /**
   * The claim / level-up cues' player, made by the first click in the lab
   * (a user gesture, so its AudioContext may start). Silent when sound is off;
   * a later click makes the context if sound was turned on since. Also on
   * click: iOS only lets a context start from the tap's end, not its start.
   */
  private onLabPointerDown = () => {
    this.passAudio ??= new CrateAudio();
    // Makes the context if sound is on and there is none yet, else resumes.
    this.passAudio.unlock();
  };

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
   * They never take a click. Reduced motion or low effects: a quick fade
   * with a softer, shorter cue (one latch and the lights' hum).
   * A first visit then opens the explainer.
   */
  private startIntro() {
    // The door opens every time the pass opens (owner's choice); a click or
    // Escape skips it. Reduced motion or low effects: a quick fade instead.
    const reduced = reducedMotion() || isLowEffects();
    this.intro = reduced ? "fade" : "doors";
    // The crate cues download now, so the first opening has them ready.
    preloadCrateSounds();
    const ctx = this.introAudioContext;
    const bytes = this.introSoundBytes ?? undefined;
    this.introAudioContext = null;
    this.introSoundBytes = null;
    if (ctx) {
      const audio = new CrateAudio();
      audio.adopt(ctx);
      this.introAudio = audio;
      // The cue's file is laid on the intro's own timeline from this moment.
      const started = performance.now();
      const cue = () => audio.vaultOpen(started, reduced, bytes);
      if (ctx.state === "running") cue();
      else void ctx.resume().then(cue, () => undefined);
      // Long after the cue's tail: close the context.
      this.later(reduced ? 1800 : 3400, () => {
        audio.dispose();
        if (this.introAudio === audio) this.introAudio = null;
      });
    }
    this.later(reduced ? 0 : VAULT_TIMING.doneAt, () => this.endIntro());
  }

  private endIntro() {
    this.intro = "done";
    if (!explainerSeen()) this.helpOpen = true;
  }

  /** A click (or Escape) during the door: straight to the pass, silently. */
  private skipIntro() {
    if (this.intro !== "doors") return;
    for (const id of this.introTimers) clearTimeout(id);
    this.introTimers = [];
    this.introAudio?.dispose();
    this.introAudio = null;
    this.endIntro();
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
    if (this.intro === "doors") this.skipIntro();
    else if (this.helpOpen) this.closeHelp();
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

    this.flyIcons(
      this.capsEl,
      Math.min(12, 4 + Math.floor(amount / 150)),
      false,
      origin,
    );

    cancelAnimationFrame(this.countRaf);
    const start = performance.now() + 500;
    const dur = 1000;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / dur));
      const eased = 1 - (1 - k) ** 3;
      this.shownCaps = Math.round(from + (to - from) * eased);
      if (k < 1) this.countRaf = requestAnimationFrame(step);
      else {
        this.capsEl?.animate(
          [
            { transform: "scale(1)" },
            { transform: "scale(1.2)" },
            { transform: "scale(1)" },
          ],
          { duration: 400, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
        this.pulseChip(".caps-chip");
      }
    };
    this.countRaf = requestAnimationFrame(step);
  }

  /** Icons that fly from `origin` into a wallet pill (`target`, its icon). */
  private flyIcons(
    target: Element | null | undefined,
    n: number,
    pu: boolean,
    origin?: { x: number; y: number },
  ) {
    const r = target?.getBoundingClientRect();
    const ox = origin?.x ?? window.innerWidth / 2;
    const oy = origin?.y ?? window.innerHeight / 2;
    const items: FlyingCap[] = Array.from({ length: n }, (_, i) => ({
      id: this.nextId++,
      x: ox - 13 + (Math.random() - 0.5) * 90,
      y: oy - 13 + (Math.random() - 0.5) * 60,
      delay: i * 0.045 + (pu ? 0.15 : 0),
      tx: r ? r.left : 40,
      ty: r ? r.top : 40,
      pu,
    }));
    this.flyingCaps = [...this.flyingCaps, ...items];
    setTimeout(
      () => {
        const done = new Set(items.map((c) => c.id));
        this.flyingCaps = this.flyingCaps.filter((c) => !done.has(c.id));
      },
      1700 + n * 45,
    );
  }

  /** A wallet pill flashes as what was claimed lands in it. */
  private pulseChip(selector: string) {
    const chip = this.renderRoot.querySelector<HTMLElement>(selector);
    if (!chip || reducedMotion()) return;
    chip.classList.remove("pulse");
    void chip.offsetWidth;
    chip.classList.add("pulse");
    setTimeout(() => chip.classList.remove("pulse"), 800);
  }

  /**
   * The claimed tile flips over and bursts: a ring of light and sparks in its
   * track's colour. Nothing under reduced motion.
   */
  private claimBurst(tile: HTMLElement | null, track: Track) {
    if (!tile || reducedMotion()) return;
    const r = tile.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    tile.animate(
      [
        { transform: "perspective(500px) rotateY(0) scale(1)" },
        {
          transform: "perspective(500px) rotateY(180deg) scale(1.18)",
          filter: "brightness(1.8)",
          offset: 0.5,
        },
        { transform: "perspective(500px) rotateY(360deg) scale(1)" },
      ],
      { duration: 620, easing: "cubic-bezier(.2,.8,.2,1)" },
    );
    const colors =
      track === "premium"
        ? ["#e9d5ff", "#b874ff", "#ffd77a", "#ffffff"]
        : ["#ffe29c", "#ffb52e", "#ff8a00", "#ffffff"];
    const n = isLowEffects() ? 10 : 22;
    const sparks: Spark[] = Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const d = 50 + Math.random() * 70;
      return {
        id: this.nextId++,
        x,
        y,
        dx: Math.cos(a) * d,
        dy: Math.sin(a) * d - 20,
        size: 3 + Math.random() * 4,
        delay: Math.random() * 0.08,
        color: colors[i % colors.length],
      };
    });
    const ring = { id: this.nextId++, x, y };
    this.sparks = [...this.sparks, ...sparks];
    this.rings = [...this.rings, ring];
    setTimeout(() => {
      const done = new Set(sparks.map((p) => p.id));
      this.sparks = this.sparks.filter((p) => !done.has(p.id));
      this.rings = this.rings.filter((g) => g.id !== ring.id);
    }, 1000);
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

  /** Where the last claim was clicked: the Plutonium flies from there too. */
  private lastClaimOrigin: { x: number; y: number } | null = null;

  private showClaimed(got: ClaimResult, origin?: { x: number; y: number }) {
    this.lastClaimOrigin = origin ?? null;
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
          : got.refunded.includes(id)
            ? t("duplicate_refund", {
                name,
                caps: duplicateRefund(id).toLocaleString(),
              })
            : name,
      );
    }
    if (got.caps > 0 || parts.length) this.passAudio?.claim();
    if (parts.length) this.showToast(t("claimed", { list: parts.join(" · ") }));
  }

  /** "+5 Plutonium" floats under the Plutonium chip, which pulses. */
  private floatPlutonium(amount: number) {
    const id = this.nextId++;
    this.puFloaters = [
      ...this.puFloaters,
      { id, text: t("n_plutonium", { n: amount.toLocaleString() }) },
    ];
    this.flyIcons(
      this.renderRoot.querySelector(".pu-chip img"),
      Math.min(8, 3 + Math.floor(amount / 10)),
      true,
      this.lastClaimOrigin ?? undefined,
    );
    setTimeout(() => this.pulseChip(".pu-chip"), 1050);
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
    const tile = e.currentTarget as HTMLElement;
    const r = tile.getBoundingClientRect();
    this.claimBurst(tile, track);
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
      } ${r.type === "ticket" && !feature ? "is-ticket" : ""} ${
        pu ? "has-pu" : ""
      } ${feature ? `has-extra extra-${feature.rarity}` : ""}"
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
      ${claimed ? html`<span class="tile-check">${icons.check()}</span>` : nothing}
      ${
        passLocked && !claimed
          ? html`<span class="tile-lock">${icons.lock()}</span>`
          : nothing
      }
      ${ready ? html`<span class="tile-claim">${t("claim")}</span>` : nothing}
    </button>`;
  }

  // --- Rendering -------------------------------------------------------------------

  private renderHeader() {
    const claimable = testState.claimable().length;
    const tabIcon = {
      pass: icons.pass,
      crates: icons.crates,
      collection: icons.collection,
    };
    return html`<header>
        <div class="title">
          <h1>${t("title")}</h1>
          <div class="subtitle">
            <span>${t("season")}</span
            ><span class="dash" aria-hidden="true">—</span
            ><span class="season-name">${t("season_name")}</span>
            ${
              testState.remote
                ? nothing
                : html`<span class="test-pill">${t("test_mode")}</span>`
            }
          </div>
        </div>
        <div class="hud">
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
            <div
              class="chip rare-chip"
              role="listitem"
              title=${t("wallet_rare_title")}
            >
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
                    title=${t("host_title")}
                  >
                    ${icons.host()}<span class="host-label"
                      >${t("host_title")}</span
                    >
                  </button>`
                : nothing
            }
            <button
              class="icon-btn help-btn"
              @click=${() => (this.helpOpen = true)}
              aria-label=${t("help_button")}
              title=${t("help_button")}
            >
              ${icons.info()}<span class="help-label">${t("help_button")}</span>
            </button>
            <button
              class="icon-btn close-btn"
              @click=${() => this.remove()}
              aria-label=${t("close")}
            >
              ${icons.close()}
            </button>
          </div>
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
              ${tabIcon[tab]()} ${t(`tab_${tab}`)}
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
        <section class="vp gold level-card" aria-label=${t("your_progress")}>
          <div class="sweep"></div>
          <div class="level-badge">
            ${hexBadge()}<span>${level}</span>
            ${
              this.levelFlash
                ? keyed(this.levelFlash, html`<i class="lvl-burst"></i>`)
                : nothing
            }
          </div>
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
              <span>
                ${
                  maxed
                    ? t("all_levels_done")
                    : t("xp_to_next", {
                        xp: (XP_PER_LEVEL - testState.xp).toLocaleString(),
                        level: level + 1,
                      })
                }
              </span>
              <button
                class="primary claim-all"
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
            </div>
          </div>
          <span class="slashes" aria-hidden="true">///</span>
        </section>

        <section class="vp next-card">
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
                      class="vp ${track === "premium" ? "purple" : "sub"} next-item ${track} ${
                        locked ? "locked" : ""
                      }"
                    >
                      <span class="next-icon">${this.rewardIcon(r)}</span>
                      <div class="next-text">
                        <span class="next-track"
                          >${t(
                            track === "free" ? "free_pass" : "frontliner_pass",
                          )}</span
                        >
                        <span class="next-name"
                          >${locked ? icons.lock() : nothing}${this.rewardLabel(
                            r,
                          )}</span
                        >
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
                                >${t("needs_pass")}</span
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

      <section class="vp amber track-card">
        <div class="sweep"></div>
        <div class="track-head">
          <div class="card-title">
            ${t("reward_track")}<span class="accent" aria-hidden="true"
              >//</span
            >
          </div>
          <div class="track-nav">
            <button
              class="icon-btn"
              @click=${() => this.scrollTrack(-1)}
              aria-label=${t("scroll_left")}
            >
              ${icons.left()}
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
              ${icons.right()}
            </button>
          </div>
        </div>
        <div class="track">
          <div class="track-labels">
            <div class="lbl free">
              <span class="ticket common" aria-hidden="true"></span
              >${t("free_pass")}
            </div>
            <div class="lbl-gap"></div>
            <div class="lbl premium">
              ${testState.hasPremium ? nothing : icons.lock()}
              <span>${t("frontliner_pass")}</span>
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

      ${this.renderCrateCards(false)}
    </div>`;
  }

  /**
   * The two crates on their pedestals, with their real odds, the tickets the
   * player has and the Open button: under the track and on the Crates tab.
   */
  private renderCrateCards(big: boolean) {
    return html`<div class="crates ${big ? "big" : ""}">
      ${(["common", "rare"] as const).map((kind) => {
        const tickets = testState.tickets(kind);
        return html`<section class="crate-card ${kind} ${big ? "vp" : ""}">
          <div class="crate-stage" aria-hidden="true">
            <div class="crate-beam"></div>
            <div class="pedestal">${pedestalArt(kind)}</div>
            <div class="crate-art">${crateArt(kind)}</div>
          </div>
          <div class="crate-info">
            <h3>${t(`crate_${kind}`)}</h3>
            <p class="crate-odds">
              ${this.oddsLine(kind)
                .split(" · ")
                .map(
                  (part, i) =>
                    html`${i ? " · " : ""}<span class="odds-part"
                        >${part}</span
                      >`,
                )}
            </p>
            <div class="crate-tickets">
              <span class="ticket ${kind}"></span>
              ${t("you_have", { n: tickets })}
            </div>
            <button
              class="neon-btn crate-open-btn"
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
              ${t("see_inside")} ${icons.arrow()}
            </button>
          </div>
        </section>`;
      })}
    </div>`;
  }

  private renderCrates() {
    return html`<div class="pane">
      <p class="pane-intro">${t("crates_intro")}</p>
      ${this.renderCrateCards(true)} ${this.renderTicketSchedule()}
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
    return html`<section class="vp schedule">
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
      <section class="vp amber offer-head">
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
    return html`<section class="vp offer-group ${track}">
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
    return html`<section class="vp offer-group crate ${kind}">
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
    return html`<div class="skin-wrap ${skin.rarity}">
      <button
        class="skin ${skin.rarity} ${owned ? "owned" : "locked"}"
        style="--accent:${skin.accent}"
        @click=${() => (this.previewSkin = skin)}
      >
        <span class="skin-inner">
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
        </span>
      </button>
    </div>`;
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
                ${t("help_tickets_body_levels", {
                  common: firstTicketLevel("free", "common"),
                  rare: passOffer("free")
                    .milestones.filter((m) => m.crate === "rare")
                    .map((m) => m.level)
                    .join(", "),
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
    if (PASS_COMMON_SKINS.free === skin.id)
      parts.push(t("source_free_level", { level: PASS_COMMON_SKIN_LEVEL }));
    if (PASS_COMMON_SKINS.premium === skin.id)
      parts.push(t("source_premium_level", { level: PASS_COMMON_SKIN_LEVEL }));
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

  /** Signed out: the vault stays shut, with a clear way to sign in. */
  private renderLocked() {
    return html`<section class="vault-locked">
      <div class="vault-locked-emblem" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="64" height="64">
          <rect
            x="14"
            y="28"
            width="36"
            height="28"
            rx="5"
            fill="currentColor"
            opacity="0.92"
          ></rect>
          <path
            d="M21 28v-7a11 11 0 0 1 22 0v7"
            fill="none"
            stroke="currentColor"
            stroke-width="6"
            stroke-linecap="round"
          ></path>
          <circle cx="32" cy="41" r="4" fill="#120c05"></circle>
          <rect
            x="30.5"
            y="42"
            width="3"
            height="7"
            rx="1.5"
            fill="#120c05"
          ></rect>
        </svg>
      </div>
      <h2 class="vault-locked-title">${t("locked_title")}</h2>
      <p class="vault-locked-text">${t("locked_text")}</p>
      <button class="vault-locked-btn" @click=${() => this.signIn()}>
        ${t("locked_cta")}
      </button>
    </section>`;
  }

  private signIn(): void {
    // Local dev only: Discord/Google can't finish on localhost, so sign in
    // the local test account (the edge's dev-login route, GAME_ENV=dev).
    if (import.meta.env.DEV && location.hostname === "localhost") {
      void fetch("/papi/dev/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "konquest", skins: true }),
      }).then(() => location.reload());
      return;
    }
    if (onGamePortal()) {
      void import("../GamePortal").then((m) => m.gamePortal.showAuthPrompt());
      return;
    }
    this.remove();
    window.showPage?.("page-account");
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
                ? this.renderLocked()
                : pane
            }
          </div>
        </div>
        ${
          this.intro === "doors"
            ? vaultIntro(t("intro_skip"), () => this.skipIntro())
            : nothing
        }
        ${this.renderHost()}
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
        ${this.rings.map(
          (g) =>
            html`<i class="claim-ring" style="--x:${g.x}px;--y:${g.y}px"></i>`,
        )}
        ${this.sparks.map(
          (p) =>
            html`<i
              class="spark"
              style="--x:${p.x}px;--y:${p.y}px;--dx:${p.dx}px;--dy:${p.dy}px;--s:${p.size}px;--d:${p.delay}s;--c:${p.color}"
            ></i>`,
        )}
        ${this.flyingCaps.map(
          (c) =>
            html`<img
              src=${c.pu ? PLUTONIUM_ICON() : CAPS_ICON()}
              alt=""
              class="fly-cap ${c.pu ? "pu" : ""}"
              style="--x:${c.x}px;--y:${c.y}px;--tx:${c.tx}px;--ty:${c.ty}px;--delay:${c.delay}s"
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

  static styles = battlePassStyles;
}

/**
 * Opens the lab (one at a time). `audioContext`: made inside the nav click
 * (OpenLab.ts) for the vault doors' cue; the lab owns and closes it.
 */
export function openBattlePassLab(
  opts: {
    audioContext?: AudioContext | null;
    vaultSound?: Promise<ArrayBuffer | null> | null;
  } = {},
): void {
  if (document.querySelector("bp-test-lab")) {
    void opts.audioContext?.close().catch(() => undefined);
    return;
  }
  const lab = document.createElement("bp-test-lab");
  lab.introAudioContext = opts.audioContext ?? null;
  lab.introSoundBytes = opts.vaultSound ?? null;
  document.body.appendChild(lab);
}

declare global {
  interface HTMLElementTagNameMap {
    "bp-test-lab": BattlePassLab;
  }
}
