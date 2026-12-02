import { crateBonusSkin } from "@openfront/shared/FrontlinerRewards";
import { css, html, LitElement, nothing, PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { isLowEffects } from "../EffectsQuality";
import { translateText } from "../Translate";
import { CrateKind, crateArt, crateNeon, pedestalArt } from "./CrateArt";
import { CrateAudio, logCrateVisual } from "./CrateAudio";
import { crateDevHooksEnabled } from "./OpenLab";
import { RARITY_PALETTE, rarityHostVars } from "./Rarity";
import { crateOddsLine } from "./SeasonOffer";
import { skinById, skinPool, SkinRarity, TestSkin } from "./Skins";
import { skinSwatch, skinSwatchStyles } from "./SkinSwatch";
import { CrateOutcome } from "./TestState";

type Phase = "ticket" | "crate" | "spin" | "reveal" | "empty";

/** One card on the reel: a skin, or an empty slot. */
type ReelItem = { kind: "skin"; skin: TestSkin } | { kind: "nothing" };

interface Particle {
  dx: number;
  dy: number;
  size: number;
  delay: number;
  hue: string;
}

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`battle_pass_lab.${key}`, params);

// Reel geometry (px). Cards are CARD wide with GAP between them.
const CARD = 132;
const GAP = 10;
const STEP = CARD + GAP;
const REEL_LENGTH = 62;
const WIN_INDEX = 54;

const TICKET_MS = 1100;
/** Crate phase: it drops in, shakes as its light builds, the lid blasts off. */
const CRATE_MS = 1800;
const SPIN_MS = 6800;
const SETTLE_MS = 650;
/** Pause at the end of the creep before settling back. */
const CREEP_HOLD_MS = 120;
/** The skip's quick jump to the stop. */
const SKIP_MS = 250;
/** Hold on the stopped reel before the result. */
const LAND_HOLD_MS = 1000;
/** Under this many px from rest the reel reads as stopped: the landing. */
const STOP_PX = 1;
/** Where in the spin the riser starts (the cards visibly crawl from here). */
const RISER_FROM = 0.45;
/** The `crate-in` animation below (0.55s, var(--ease)). */
const CRATE_IN_MS = 550;
type Bezier = [number, number, number, number];
const CRATE_EASE: Bezier = [0.2, 0.8, 0.2, 1];
const SPIN_EASE: Bezier = [0.06, 0.62, 0.1, 1];
const SETTLE_EASE: Bezier = [0.45, 0, 0.2, 1];
/**
 * How often an opening that did not win the crate's bonus skin (the epic in a
 * common crate, the legendary in a rare one) puts it next to the result.
 */
const TEASE_CHANCE = 0.2;

/**
 * Time fraction (0..1) at which a CSS cubic-bezier easing reaches `progress`,
 * so a sound can be placed on a moment inside a CSS animation.
 */
function bezierTimeFor([x1, y1, x2, y2]: Bezier, progress: number): number {
  const at = (p1: number, p2: number, s: number) =>
    3 * (1 - s) * (1 - s) * s * p1 + 3 * (1 - s) * s * s * p2 + s * s * s;
  const target = Math.max(0, Math.min(1, progress));
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(y1, y2, mid) >= target) hi = mid;
    else lo = mid;
  }
  return at(x1, x2, hi);
}

/** Dev-only hook to force the legendary tease (`__crateForceTease`). */
function forcedTease(): boolean | null {
  const v = (globalThis as { __crateForceTease?: unknown }).__crateForceTease;
  return typeof v === "boolean" && crateDevHooksEnabled() ? v : null;
}

/**
 * Case-opening sequence. The outcome is rolled BEFORE this element opens (see
 * rollCrateOutcome) and this only animates it:
 *   1. the ticket slides in and tears,
 *   2. the crate drops in and pops open,
 *   3. a reel of possible items spins and slows to a stop with the winning
 *      card under the marker,
 *   4. the reward is revealed with its rarity (or an empty result).
 *
 * The tease is visual only. Now and then (TEASE_CHANCE) when the result is
 * not the crate's bonus skin, the reel puts that skin right next to the
 * winning card and stops at the edge nearest to it, creeping toward it before
 * settling back. Only a skin this crate can really drop is ever teased or
 * scrolls past. The card that lands is always the rolled one; the odds never
 * change.
 */
@customElement("bp-crate-opening")
export class CrateOpening extends LitElement {
  @property({ attribute: false }) crate: CrateKind = "common";
  @property({ attribute: false }) outcome: CrateOutcome = { kind: "nothing" };
  /** A host preview: the result is shown but nothing is granted. */
  @property({ type: Boolean }) preview = false;
  /**
   * This opening's sound, made and unlocked by the host inside the click that
   * opened the crate. Without it the opening is silent: this element never
   * makes sound on its own.
   */
  @property({ attribute: false }) audio: CrateAudio | null = null;

  @state() private phase: Phase = "ticket";
  @state() private tickIndex = -1;
  /** The reel has stopped: the winning card is highlighted before the reveal. */
  @state() private landed = false;
  @query(".reel-window") private reelWindow?: HTMLElement;
  @query(".reel-strip") private strip?: HTMLElement;

  private reel: ReelItem[] = [];
  /** Where on the winning card the marker stops, 0..1 from its left edge. */
  private landAt = 0.5;
  /** Overshoot toward the bonus skin before settling, as a card fraction. */
  private creepTo: number | null = null;
  /** Whether the bonus skin was placed next to the winner to tease. */
  private teased = false;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private raf = 0;
  private burst: Particle[] = [];
  private finished = false;
  /** Set once the sequence has run; a later re-connect never replays it. */
  private started = false;
  /** Skipped: the reel is jumping to its stop, so no ticks or riser. */
  private skipping = false;
  /** translateX the reel is heading for; reaching it is the landing. */
  private target = 0;
  /** Whether reaching `target` is the stop (false during the creep). */
  private stopArmed = false;
  /** Card whose centre was last past the marker, for the tick. */
  private centreIndex = -1;
  /** When the last card centre crossed (ms), for the tick pitch. */
  private lastCrossAt = 0;
  /** Card centres that crossed vs ticks that sounded (dev timeline). */
  private crossed = 0;
  private ticked = 0;
  private revealed = false;

  connectedCallback() {
    super.connectedCallback();
    // Low effects (EffectsQuality.ts): fewer burst particles, no looping
    // glows or spinning rays, no backdrop blur.
    this.toggleAttribute("fx-low", isLowEffects());
    document.addEventListener("keydown", this.onKey);
    // Don't leave the button that opened us focused underneath: Enter/Space
    // would click it again.
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    if (active instanceof HTMLElement) active.blur();
    if (this.started) {
      // Re-attached after being removed mid-opening: its timers and sound
      // are gone, so show the result silently rather than replay anything.
      this.audio = null;
      this.finished = true;
      this.landed = true;
      this.revealed = true;
      this.phase = this.outcome.kind === "skin" ? "reveal" : "empty";
      return;
    }
    this.started = true;
    if (this.audio) this.audio.describe = () => this.describeState();
    this.buildReel();
    this.burst = this.makeParticles(isLowEffects() ? 16 : 40, 140, 360);
    this.timers.push(
      setTimeout(() => (this.phase = "crate"), TICKET_MS),
      setTimeout(() => (this.phase = "spin"), TICKET_MS + CRATE_MS),
    );
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.timers.forEach(clearTimeout);
    this.timers = [];
    cancelAnimationFrame(this.raf);
    document.removeEventListener("keydown", this.onKey);
    // Everything stops with the overlay: no queued ticks, no tail.
    this.audio?.dispose();
    this.audio = null;
    logCrateVisual("disconnected", { phase: this.phase });
  }

  protected firstUpdated() {
    this.renderRoot
      .querySelector<HTMLElement>(".stage")
      ?.focus({ preventScroll: true });
  }

  protected updated(changed: PropertyValues) {
    if (!changed.has("phase")) return;
    logCrateVisual(`phase-${this.phase}`);
    if (this.phase === "spin" && !this.finished) this.startSpin();
  }

  /** Dev timeline context for each cue. */
  private describeState(): Record<string, unknown> {
    const x = this.stripX();
    return {
      phase: this.phase,
      landed: this.landed,
      skipping: this.skipping,
      reelX: x === null ? undefined : Math.round(x * 10) / 10,
      crossed: this.crossed,
    };
  }

  /**
   * The sound follows the animations themselves: each cue fires from the
   * animationstart of the thing it belongs to (after its CSS delay), so it
   * cannot drift from what is on screen.
   */
  private onAnimationStart(e: AnimationEvent) {
    const el = e.composedPath()[0];
    if (!(el instanceof Element)) return;
    const cls = el.classList;
    const audio = this.skipping ? null : this.audio;
    switch (e.animationName) {
      case "ticket-in":
        logCrateVisual("ticket-in");
        audio?.ticketIn();
        break;
      case "tear-left":
        logCrateVisual("ticket-tear");
        audio?.tear();
        break;
      case "crate-in": {
        // The thump is the crate settling: when its drop-in reaches 95%.
        // Reduced motion collapses the animation to ~0s, so thump at once.
        const reduced = window.matchMedia?.(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        const settle = reduced
          ? 0
          : (CRATE_IN_MS * bezierTimeFor(CRATE_EASE, 0.95)) / 1000;
        logCrateVisual("crate-in", { thumpIn: settle });
        audio?.thump(settle);
        break;
      }
      case "shake":
        // The crate shaking as its light builds (0.6s, after the drop-in).
        logCrateVisual("crate-shake");
        audio?.rattle();
        break;
      case "lid-off":
        logCrateVisual("crate-lid");
        audio?.lid(this.crate === "rare");
        break;
      case "fade-in":
        // The result block fading in is the reveal (rarity, card, title).
        if (cls.contains("result") && !this.revealed) {
          this.revealed = true;
          logCrateVisual("reveal", { rarity: this.winnerRarity() });
          this.audio?.reveal(this.winnerRarity());
        }
        break;
    }
  }

  // --- Reel -------------------------------------------------------------------

  private winnerItem(): ReelItem {
    if (this.outcome.kind === "nothing") return { kind: "nothing" };
    const skin = skinById(this.outcome.skinId);
    return skin ? { kind: "skin", skin } : { kind: "nothing" };
  }

  private buildReel() {
    const pool = skinPool(this.crate);
    const bonus = skinById(this.bonusId());
    const filler = (): ReelItem => {
      const r = Math.random();
      // What scrolls past is decoration; the result is already decided.
      if (r < 0.04 && bonus) return { kind: "skin", skin: bonus };
      if (r < 0.42) return { kind: "nothing" };
      return {
        kind: "skin",
        skin: pool[Math.floor(Math.random() * pool.length)],
      };
    };
    const reel = Array.from({ length: REEL_LENGTH }, filler);
    const winner = this.winnerItem();
    reel[WIN_INDEX] = winner;
    const wonBonus = winner.kind === "skin" && winner.skin.id === bonus?.id;

    // Keep the bonus skin off the cards beside the winner unless placed on
    // purpose below, so the tease is always deliberate.
    for (const i of [WIN_INDEX - 1, WIN_INDEX + 1]) {
      if (this.isBonus(reel[i])) reel[i] = { kind: "nothing" };
    }

    // Only sometimes: a tease every time stops being exciting (about 1 in 5).
    const tease = forcedTease() ?? Math.random() < TEASE_CHANCE;
    if (!wonBonus && bonus && tease) {
      this.teased = true;
      if (Math.random() < 0.7) {
        // "It almost made it": the bonus skin is the NEXT card, and the reel
        // stops at the right edge of the winner, creeping almost onto it.
        reel[WIN_INDEX + 1] = { kind: "skin", skin: bonus };
        this.landAt = 0.86 + Math.random() * 0.08;
        this.creepTo = 0.995;
      } else {
        // "Just went past": the bonus skin is the card BEFORE the winner.
        reel[WIN_INDEX - 1] = { kind: "skin", skin: bonus };
        this.landAt = 0.06 + Math.random() * 0.08;
      }
    } else {
      this.landAt = 0.2 + Math.random() * 0.6;
    }
    this.reel = reel;
  }

  /** This crate's 1% bonus skin (FrontlinerRewards.CRATE_BONUS). */
  private bonusId(): string {
    return crateBonusSkin(this.crate);
  }

  private isBonus(item: ReelItem | undefined): boolean {
    return item?.kind === "skin" && item.skin.id === this.bonusId();
  }

  /** "So close!", naming the rarity of the skin that was teased. */
  private soClose(): string {
    const rarity = skinById(this.bonusId())?.rarity ?? "legendary";
    return t("so_close", { rarity: t(`rarity_${rarity}`).toLowerCase() });
  }

  /** translateX that puts `frac` of card `index` under the centre marker. */
  private offsetFor(index: number, frac: number): number {
    const half = (this.reelWindow?.clientWidth ?? 800) / 2;
    return half - (index * STEP + frac * CARD);
  }

  /** The reel's translateX as rendered right now. */
  private stripX(): number | null {
    const strip = this.strip;
    if (!strip) return null;
    try {
      return new DOMMatrixReadOnly(getComputedStyle(strip).transform).m41;
    } catch {
      return null;
    }
  }

  private startSpin() {
    const strip = this.strip;
    if (!strip) return;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const spinMs = reduced ? 1200 : SPIN_MS;
    // Start a few cards in, already moving.
    const from = this.offsetFor(3, 0.5);
    strip.style.transition = "none";
    strip.style.transform = `translateX(${from}px)`;
    void strip.offsetWidth;
    const creep = reduced ? null : this.creepTo;
    this.target = this.offsetFor(WIN_INDEX, creep ?? this.landAt);
    this.stopArmed = creep === null;
    // The audio clock and the reel start from the same reading.
    const clock = this.audio?.clock();
    strip.style.transition = `transform ${spinMs}ms cubic-bezier(${SPIN_EASE.join(",")})`;
    strip.style.transform = `translateX(${this.target}px)`;
    strip.addEventListener("transitionend", this.onReelStop);
    this.trackReel();

    // When the reel visibly stops (under a pixel from rest): the landing.
    const spinStop =
      spinMs *
      bezierTimeFor(SPIN_EASE, 1 - STOP_PX / Math.abs(this.target - from));
    let landMs = spinStop;
    if (creep !== null) {
      const back = Math.abs(
        this.offsetFor(WIN_INDEX, creep) -
          this.offsetFor(WIN_INDEX, this.landAt),
      );
      landMs =
        spinMs +
        CREEP_HOLD_MS +
        SETTLE_MS * bezierTimeFor(SETTLE_EASE, 1 - STOP_PX / Math.max(back, 1));
      this.timers.push(
        setTimeout(() => {
          if (this.finished || this.skipping) return;
          this.target = this.offsetFor(WIN_INDEX, this.landAt);
          this.stopArmed = true;
          logCrateVisual("reel-settle-start");
          strip.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(${SETTLE_EASE.join(",")})`;
          strip.style.transform = `translateX(${this.target}px)`;
        }, spinMs + CREEP_HOLD_MS),
      );
    }
    logCrateVisual("reel-start", { spinMs, landMs: Math.round(landMs) });
    // The riser covers the crawl: from where the cards start to visibly slow
    // down to the landing, on the clock read as the reel started.
    if (!reduced && clock && !this.skipping) {
      const riseFrom = spinMs * RISER_FROM;
      this.audio?.riser(clock.ctx + riseFrom / 1000, clock.ctx + landMs / 1000);
    }
    // Backstop if frames stop (hidden tab): land shortly after it should have.
    this.timers.push(setTimeout(() => this.land("timer"), landMs + 1500));
  }

  /** The reel's CSS transition ended: certainly stopped. */
  private onReelStop = (e: TransitionEvent) => {
    if (e.target !== this.strip || e.propertyName !== "transform") return;
    if (this.stopArmed) this.land("transitionend");
  };

  /**
   * Every frame, from the position the reel is rendered at: lights the card
   * under the marker, ticks once per card centre that crossed it, and lands
   * the moment the reel is at rest.
   */
  private trackReel() {
    const half = () => (this.reelWindow?.clientWidth ?? 800) / 2;
    const step = () => {
      if (this.finished) return;
      const x = this.stripX();
      if (x === null) return;
      const pos = half() - x; // reel px under the marker
      const lit = Math.floor(pos / STEP);
      if (lit !== this.tickIndex) this.tickIndex = lit;
      // Card i's centre is at i*STEP + CARD/2.
      const centre = Math.floor((pos - CARD / 2) / STEP);
      if (this.centreIndex === -1) this.centreIndex = centre;
      if (centre > this.centreIndex) {
        const n = centre - this.centreIndex;
        this.centreIndex = centre;
        this.crossed += n;
        const now = performance.now();
        const gap = this.lastCrossAt ? (now - this.lastCrossAt) / n : 0;
        this.lastCrossAt = now;
        if (!this.skipping && this.audio) {
          // 0 while cards fly past, 1 once one takes ~0.45s to cross.
          const slowness = Math.max(0, Math.min(1, (gap - 40) / 400));
          // Several centres in one frame (very fast, or a dropped frame)
          // make one tick; the audio side also caps the rate.
          if (
            this.audio.tick(slowness, this.isBonus(this.reel[centre]), {
              card: centre,
              cards: n,
            })
          ) {
            this.ticked++;
          }
        }
        logCrateVisual("card-centre", {
          card: centre,
          cards: n,
          crossed: this.crossed,
          skipping: this.skipping,
        });
      }
      if (this.stopArmed && Math.abs(x - this.target) < STOP_PX) {
        this.land("at-rest");
        return;
      }
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  private land(why: string) {
    if (this.finished) return;
    this.finished = true;
    cancelAnimationFrame(this.raf);
    this.timers.forEach(clearTimeout);
    this.timers = [];
    const strip = this.strip;
    if (strip) {
      strip.removeEventListener("transitionend", this.onReelStop);
      // Stopped means stopped: under a pixel is left, so snap to the spot and
      // drop the transition rather than let it finish (WebKit draws one
      // stray frame as a transition ends).
      for (const a of strip.getAnimations?.() ?? []) a.cancel();
      strip.style.transition = "none";
      strip.style.transform = `translateX(${this.target}px)`;
    }
    this.tickIndex = WIN_INDEX;
    this.landed = true;
    logCrateVisual("reel-stop", {
      why,
      reelX: this.stripX(),
      crossed: this.crossed,
      ticked: this.ticked,
    });
    this.audio?.land();
    // Hold on the stopped reel so the landed card (and what it just missed)
    // can be seen, then reveal (its sound comes from the result's fade-in).
    this.timers.push(
      setTimeout(() => {
        this.phase = this.outcome.kind === "skin" ? "reveal" : "empty";
      }, LAND_HOLD_MS),
    );
  }

  /** Skip: jump the reel to its final spot, then reveal. */
  private skip() {
    if (this.phase === "reveal" || this.phase === "empty") return;
    // A click is a gesture: resume audio if the browser held it, and drop
    // every sound of the part being skipped; only the landing and the
    // reveal sound from here.
    this.audio?.resume();
    if (!this.skipping) {
      this.skipping = true;
      logCrateVisual("skip", { phase: this.phase });
      this.audio?.cancelPending();
      this.audio?.stopRiser();
    }
    if (this.landed) {
      this.timers.forEach(clearTimeout);
      this.timers = [];
      this.phase = this.outcome.kind === "skin" ? "reveal" : "empty";
      return;
    }
    if (this.phase !== "spin") {
      this.timers.forEach(clearTimeout);
      this.timers = [];
      this.phase = "spin";
      void this.updateComplete.then(() => this.skip());
      return;
    }
    const strip = this.strip;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    if (strip) {
      this.target = this.offsetFor(WIN_INDEX, this.landAt);
      this.stopArmed = true;
      // Glide from where the reel is drawn to the stop. A Web Animation
      // rather than a new CSS transition: re-setting the end value the spin
      // was already heading for would not restart it, and swapping
      // transitions shows a frame at the end first (WebKit).
      const x = this.stripX();
      const end = `translateX(${this.target}px)`;
      // Drop the running spin outright: WebKit keeps a CSS transition going
      // when only transition-property changes and the end value does not.
      for (const a of strip.getAnimations?.() ?? []) a.cancel();
      strip.style.transition = "none";
      strip.style.transform = end;
      if (x !== null && typeof strip.animate === "function") {
        const glide = strip.animate(
          [{ transform: `translateX(${x}px)` }, { transform: end }],
          { duration: SKIP_MS, easing: "ease-out" },
        );
        void glide.finished.then(
          () => this.land("skip-end"),
          () => undefined,
        );
      }
    }
    this.timers.push(setTimeout(() => this.land("timer"), SKIP_MS + 300));
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" && e.key !== "Enter" && e.key !== " ") return;
    // Consume the key: otherwise its default action clicks whatever button
    // is focused under the overlay (e.g. "Open crate"), starting a new
    // opening the moment this one is collected.
    e.preventDefault();
    e.stopPropagation();
    if (this.phase === "reveal" || this.phase === "empty") this.collect();
    else this.skip();
  };

  private collect() {
    this.dispatchEvent(
      new CustomEvent("collect", {
        detail: this.outcome,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private makeParticles(n: number, minR: number, maxR: number): Particle[] {
    const top = this.winnerRarity();
    const epic = RARITY_PALETTE.epic;
    const hues =
      top === "legendary"
        ? ["#ffe0bf", "#ff9a3c", "#ff7a1a", "#ffffff"]
        : top === "epic"
          ? [epic.light, epic.color, "#d9a8ff", "#ffffff"]
          : this.crate === "rare"
            ? ["#cfe6ff", "#3b9cff", "#7cc0ff", "#ffffff"]
            : ["#e2e8f0", "#94a3b8", "#ffffff", "#7dd3fc"];
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
      const r = minR + Math.random() * (maxR - minR);
      return {
        dx: Math.cos(a) * r,
        dy: Math.sin(a) * r,
        size: 3 + Math.random() * 6,
        delay: Math.random() * 0.2,
        hue: hues[i % hues.length],
      };
    });
  }

  private winnerRarity(): SkinRarity | null {
    const w = this.winnerItem();
    return w.kind === "skin" ? w.skin.rarity : null;
  }

  // --- Rendering ----------------------------------------------------------------

  private renderTicket() {
    return html`<div class="ticket-stage">
      <div class="big-ticket ${this.crate}">
        <div class="half left">
          <span
            >${t(this.crate === "rare" ? "ticket_rare" : "ticket_common")}</span
          >
        </div>
        <div class="half right"><span>★</span></div>
      </div>
    </div>`;
  }

  private renderCrate() {
    return html`<div class="crate-stage" style="--k:${crateNeon(this.crate)}">
      <div class="crate-glow-ring"></div>
      <div class="beams"></div>
      <div class="crate-pedestal">${pedestalArt(this.crate)}</div>
      <div class="crate">
        <div class="crate-shake">${crateArt(this.crate)}</div>
      </div>
      <div class="flash"></div>
    </div>`;
  }

  private renderReelCard(item: ReelItem, i: number) {
    const rarity = item.kind === "skin" ? item.skin.rarity : "nothing";
    const lit = i === this.tickIndex;
    const won = i === WIN_INDEX && this.landed;
    return html`<div
      class="card ${rarity} ${lit ? "lit" : ""} ${won ? "won" : ""}"
      style=${item.kind === "skin" ? `--accent:${item.skin.accent}` : ""}
    >
      <div class="card-art">
        ${
          item.kind === "skin"
            ? html`<span class="card-swatch"
                >${skinSwatch(item.skin.id, { scale: 384, border: 3 })}</span
              >`
            : html`<span class="empty-glyph">∅</span>`
        }
      </div>
      <div class="card-name">
        ${
          item.kind === "skin"
            ? t(`skins.${item.skin.nameKey}`)
            : t("reel_nothing")
        }
      </div>
      <div class="card-bar"></div>
    </div>`;
  }

  private renderReel() {
    return html`<div class="reel-stage">
      <div class="reel-title">${t(`crate_${this.crate}`)}</div>
      <div class="reel-window">
        <div class="reel-strip">
          ${this.reel.map((item, i) => this.renderReelCard(item, i))}
        </div>
        <div class="marker"></div>
        <div class="fade left"></div>
        <div class="fade right"></div>
      </div>
      <div class="reel-odds">${crateOddsLine(this.crate, t)}</div>
      <div class="skip-hint">${t("skip_hint")}</div>
    </div>`;
  }

  private renderResult() {
    if (this.phase === "empty") {
      return html`<div class="result empty">
        <div class="empty-icon">∅</div>
        <h2>${t("empty_title")}</h2>
        <p>${this.teased ? this.soClose() : t("empty_body")}</p>
        <button class="collect" @click=${() => this.collect()}>
          ${t("continue")}
        </button>
      </div>`;
    }
    const w = this.winnerItem();
    if (w.kind !== "skin") return nothing;
    const skin = w.skin;
    return html`<div
      class="result ${skin.rarity}"
      style="--accent:${skin.accent}"
    >
      <div class="rays"></div>
      <div class="pillar"></div>
      <div class="reveal-ring"></div>
      <div class="burst">
        ${this.burst.map(
          (p) =>
            html`<i
              class="shard"
              style="--dx:${p.dx}px;--dy:${p.dy}px;--s:${p.size}px;--d:${p.delay}s;--c:${p.hue}"
            ></i>`,
        )}
      </div>
      <div class="rarity ${skin.rarity}">${t(`rarity_${skin.rarity}`)}</div>
      <div class="result-card ${skin.rarity}">
        ${skinSwatch(skin.id, { border: 4 })}
      </div>
      <h2>${t(`skins.${skin.nameKey}`)}</h2>
      ${
        this.teased && skin.id !== this.bonusId()
          ? html`<p>${this.soClose()}</p>`
          : nothing
      }
      ${this.preview ? html`<p class="note">${t("preview_note")}</p>` : nothing}
      <button class="collect" @click=${() => this.collect()}>
        ${this.preview ? t("close_preview") : t("collect")}
      </button>
    </div>`;
  }

  render() {
    const done = this.phase === "reveal" || this.phase === "empty";
    // The crate's 1% bonus (the epic from a common crate, the legendary
    // from a rare one) gets its own backdrop, rays and particles.
    const top = done ? this.winnerRarity() : null;
    const win =
      top === "legendary" ? "legendary-win" : top === "epic" ? "epic-win" : "";
    return html`<div
      class="stage ${this.crate} phase-${this.phase} ${win}"
      @click=${() => this.skip()}
      @animationstart=${(e: AnimationEvent) => this.onAnimationStart(e)}
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label=${t("opening")}
    >
      <div class="backdrop"></div>
      ${this.phase === "ticket" ? this.renderTicket() : nothing}
      ${this.phase === "crate" ? this.renderCrate() : nothing}
      ${
        this.phase === "spin" || done
          ? html`<div class="reel-wrap ${done ? "dim" : ""}">
              ${this.renderReel()}
            </div>`
          : nothing
      }
      ${done ? this.renderResult() : nothing}
    </div>`;
  }

  static styles = css`
    ${rarityHostVars}
    ${skinSwatchStyles}
    :host {
      --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
      --accent: #3fa9f5;
      position: fixed;
      inset: 0;
      z-index: 100001;
      display: block;
      font-family: Inter, Arial, sans-serif;
      color: #fff;
    }
    .stage {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      overflow: hidden;
      outline: none;
    }
    .stage > * {
      grid-area: 1 / 1;
    }
    /* The vault floor: dark steel, lit from the crate. */
    .backdrop {
      position: absolute;
      inset: 0;
      background:
        repeating-linear-gradient(
          90deg,
          transparent 0 219px,
          rgb(0 0 0 / 0.5) 219px 221px,
          rgb(255 255 255 / 0.025) 221px 222px
        ),
        radial-gradient(
          60% 55% at 50% 48%,
          var(--bd-glow, rgb(56 168 255 / 0.22)),
          transparent 70%
        ),
        radial-gradient(
          circle at 50% 45%,
          rgb(18 22 30 / 0.985),
          rgb(4 5 8 / 0.995)
        );
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      animation: fade-in 0.4s var(--ease);
    }
    .rare .backdrop {
      --bd-glow: rgb(176 92 255 / 0.26);
    }
    .legendary-win .backdrop {
      --bd-glow: rgb(255 122 26 / 0.4);
    }
    .epic-win .backdrop {
      --bd-glow: rgb(179 92 255 / 0.42);
    }

    /* 1. Ticket */
    .ticket-stage {
      position: relative;
      display: grid;
      place-items: center;
    }
    .big-ticket {
      display: flex;
      width: 320px;
      height: 136px;
      filter: drop-shadow(0 18px 40px rgb(0 0 0 / 0.6))
        drop-shadow(0 0 22px var(--tk-glow, rgb(200 225 255 / 0.45)));
      animation: ticket-in 0.5s var(--ease) both;
    }
    .rare .big-ticket {
      --tk-glow: rgb(59 156 255 / 0.7);
    }
    .half {
      display: grid;
      place-items: center;
      height: 100%;
      font-weight: 900;
      font-style: italic;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #0b1424;
    }
    .half.left {
      width: 232px;
      border-radius: 8px 0 0 8px;
      border-right: 3px dashed rgb(0 0 0 / 0.35);
      font-size: 19px;
      clip-path: polygon(
        14px 0,
        100% 0,
        100% 100%,
        14px 100%,
        0 calc(100% - 14px),
        0 14px
      );
      animation: tear-left 0.5s 0.6s var(--ease) forwards;
    }
    .half.right {
      width: 88px;
      border-radius: 0 8px 8px 0;
      font-size: 30px;
      clip-path: polygon(
        0 0,
        calc(100% - 14px) 0,
        100% 14px,
        100% calc(100% - 14px),
        calc(100% - 14px) 100%,
        0 100%
      );
      animation: tear-right 0.5s 0.6s var(--ease) forwards;
    }
    .common .half {
      background: linear-gradient(160deg, #ffffff, #c4ccd8 55%, #8a95a6);
    }
    .rare .half {
      background: linear-gradient(160deg, #d6ecff, #3b9cff 55%, #1d5fb8);
      color: #06142b;
    }

    /* 2. Crate: drops onto its pedestal, shakes as its light builds, the
       lid blasts off and beams of its colour pour out. */
    .crate-stage {
      position: relative;
      width: min(84vw, 420px);
      aspect-ratio: 1;
    }
    .crate-pedestal {
      position: absolute;
      left: 50%;
      bottom: 8%;
      width: 112%;
      transform: translateX(-50%);
      animation: fade-in 0.4s var(--ease) both;
    }
    .crate-pedestal svg {
      display: block;
      width: 100%;
      height: auto;
    }
    .crate {
      position: absolute;
      left: 9%;
      right: 9%;
      bottom: 17%;
      animation: crate-in 0.55s var(--ease) both;
    }
    .crate-shake {
      filter: drop-shadow(
        0 0 16px color-mix(in srgb, var(--k) 45%, transparent)
      );
      animation:
        shake 0.6s 0.55s linear both,
        charge 0.6s 0.55s ease-in both;
    }
    .crate svg {
      display: block;
      width: 100%;
      height: auto;
      overflow: visible;
    }
    .crate-glow {
      opacity: 0;
      animation: glow-build 0.65s 0.55s ease-in forwards;
    }
    .crate-lid {
      transform-origin: 120px 80px;
      animation: lid-off 0.55s 1.15s cubic-bezier(0.2, 0.9, 0.3, 1) forwards;
    }
    .crate-glow-ring {
      position: absolute;
      inset: -45%;
      border-radius: 50%;
      background: radial-gradient(
        circle,
        color-mix(in srgb, var(--k) 70%, #fff) 0%,
        color-mix(in srgb, var(--k) 45%, transparent) 25%,
        transparent 60%
      );
      opacity: 0;
      animation: halo 1.2s 0.6s ease-out forwards;
    }
    .beams {
      position: absolute;
      left: 50%;
      top: 44%;
      width: 260%;
      aspect-ratio: 1;
      transform: translate(-50%, -50%) scale(0.3);
      background: repeating-conic-gradient(
        from 0deg,
        color-mix(in srgb, var(--k) 55%, transparent) 0deg 5deg,
        transparent 5deg 22deg
      );
      -webkit-mask-image: radial-gradient(circle, #000 8%, transparent 55%);
      mask-image: radial-gradient(circle, #000 8%, transparent 55%);
      opacity: 0;
      animation: beams 0.8s 1.12s var(--ease) forwards;
    }
    .flash {
      position: fixed;
      inset: 0;
      background: radial-gradient(
        circle at 50% 45%,
        rgb(255 255 255 / 0.9),
        color-mix(in srgb, var(--k) 40%, transparent) 30%,
        transparent 60%
      );
      opacity: 0;
      animation: flash 0.6s 1.18s ease-out forwards;
    }

    /* 3. Reel */
    .reel-wrap {
      position: relative;
      width: min(94vw, 980px);
      transition:
        opacity 0.3s ease-in,
        transform 0.3s ease-in;
      animation: reel-in 0.45s var(--ease) both;
    }
    .reel-wrap.dim {
      opacity: 0;
      transform: translateY(-20px) scale(0.97);
      pointer-events: none;
    }
    .reel-stage {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
    }
    .reel-title {
      font-size: 22px;
      font-weight: 900;
      font-style: italic;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #fff;
      text-shadow: 0 0 18px rgb(255 159 28 / 0.55);
    }
    .reel-window {
      position: relative;
      width: 100%;
      height: 186px;
      overflow: hidden;
      border-radius: 4px;
      background:
        repeating-linear-gradient(
          90deg,
          rgb(255 255 255 / 0.015) 0 1px,
          transparent 1px 4px
        ),
        linear-gradient(180deg, #10141b, #07090d);
      border: 1px solid rgb(255 181 46 / 0.55);
      box-shadow:
        0 0 0 1px #000,
        0 0 30px -6px rgb(255 159 28 / 0.55),
        inset 0 0 40px rgb(0 0 0 / 0.7);
    }
    .reel-strip {
      position: absolute;
      top: 14px;
      left: 0;
      display: flex;
      gap: 10px;
      will-change: transform;
    }
    .card {
      position: relative;
      /* Border inside the 132px, so cards sit exactly STEP apart. */
      box-sizing: border-box;
      flex: 0 0 132px;
      height: 158px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      clip-path: polygon(
        10px 0,
        100% 0,
        100% calc(100% - 10px),
        calc(100% - 10px) 100%,
        0 100%,
        0 10px
      );
      background: linear-gradient(180deg, #1a1f29, #0c0f15);
      border: 1px solid rgb(150 165 190 / 0.22);
      transition:
        transform 0.15s ease,
        box-shadow 0.3s ease;
    }
    .card-art {
      display: grid;
      place-items: center;
      height: 110px;
      background: rgb(0 0 0 / 0.25);
    }
    .card-swatch {
      display: block;
      width: 100px;
      height: 100px;
      border-radius: 8px;
      overflow: hidden;
    }
    .empty-glyph {
      font-size: 44px;
      color: rgb(255 255 255 / 0.18);
    }
    .card-name {
      flex: 1;
      display: grid;
      place-items: center;
      padding: 0 6px;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.04em;
      text-align: center;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.85);
    }
    .card-bar {
      height: 5px;
      background: #475569;
    }
    .card.common .card-bar {
      background: #94a3b8;
    }
    .card.rare .card-bar {
      background: var(--r-rare);
      box-shadow: 0 0 10px var(--r-rare);
    }
    .card.rare {
      background: linear-gradient(180deg, #0f2340, #07101e);
      border-color: rgb(59 156 255 / 0.5);
    }
    /* Epic: the common crate's 1% bonus skin. */
    .card.epic {
      background: linear-gradient(180deg, #2a0f45, #10061d);
      border: 2px solid var(--r-epic);
      box-shadow: 0 0 10px rgb(179 92 255 / 0.55);
    }
    .card.epic .card-bar {
      background: linear-gradient(90deg, var(--r-epic-deep), var(--r-epic));
      box-shadow: 0 0 12px var(--r-epic);
    }
    .card.legendary {
      background: linear-gradient(180deg, #3d1706, #160802);
      border: 2px solid var(--r-legendary);
      box-shadow:
        0 0 12px rgb(255 122 26 / 0.7),
        inset 0 0 14px rgb(255 122 26 / 0.35);
      animation: legendary-glow 1.6s ease-in-out infinite;
    }
    .card.legendary .card-bar {
      background: linear-gradient(
        90deg,
        var(--r-legendary-light),
        var(--r-legendary),
        var(--r-legendary-light)
      );
      box-shadow: 0 0 14px var(--r-legendary);
    }
    .card.legendary .card-name {
      color: var(--r-legendary-light);
    }
    .card.nothing .card-name {
      color: rgb(255 255 255 / 0.4);
    }
    .card.lit {
      transform: translateY(-3px);
    }
    .card.won {
      transform: translateY(-4px) scale(1.04);
      box-shadow:
        0 0 0 2px var(--accent, #94a3b8),
        0 0 24px color-mix(in srgb, var(--accent, #94a3b8) 60%, transparent);
    }
    .marker {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 50%;
      width: 3px;
      margin-left: -1.5px;
      background: linear-gradient(180deg, #ffe29c, #ffb52e);
      box-shadow:
        0 0 12px #ff9f1c,
        0 0 28px rgb(255 159 28 / 0.6);
      z-index: 2;
    }
    .marker::before,
    .marker::after {
      content: "";
      position: absolute;
      left: 50%;
      width: 0;
      height: 0;
      margin-left: -9px;
      border-left: 9px solid transparent;
      border-right: 9px solid transparent;
    }
    .marker::before {
      top: 0;
      border-top: 12px solid #ffb52e;
    }
    .marker::after {
      bottom: 0;
      border-bottom: 12px solid #ffb52e;
    }
    .fade {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 18%;
      z-index: 1;
      pointer-events: none;
    }
    .fade.left {
      left: 0;
      background: linear-gradient(90deg, rgb(5 6 9 / 0.96), transparent);
    }
    .fade.right {
      right: 0;
      background: linear-gradient(270deg, rgb(5 6 9 / 0.96), transparent);
    }
    .reel-odds {
      font-size: 12px;
      color: rgb(255 255 255 / 0.55);
    }
    .skip-hint {
      font-size: 11px;
      color: rgb(255 255 255 / 0.35);
    }

    /* 4. Result */
    .result {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
      padding: 16px;
      text-align: center;
      animation: fade-in 0.45s 0.3s var(--ease) both;
    }
    .rays {
      position: absolute;
      left: 50%;
      top: 44%;
      width: 680px;
      height: 680px;
      margin: -340px 0 0 -340px;
      background: repeating-conic-gradient(
        from 0deg,
        color-mix(in srgb, var(--accent) 22%, transparent) 0deg 7deg,
        transparent 7deg 18deg
      );
      -webkit-mask-image: radial-gradient(circle, #000 12%, transparent 58%);
      mask-image: radial-gradient(circle, #000 12%, transparent 58%);
      animation:
        fade-in 0.8s var(--ease),
        spin 30s linear infinite;
      pointer-events: none;
    }
    .result.epic .rays {
      background: repeating-conic-gradient(
        from 0deg,
        rgb(179 92 255 / 0.34) 0deg 6deg,
        transparent 6deg 14deg
      );
      animation:
        fade-in 0.8s var(--ease),
        spin 18s linear infinite;
    }
    .result.legendary .rays {
      background: repeating-conic-gradient(
        from 0deg,
        rgb(255 122 26 / 0.38) 0deg 6deg,
        transparent 6deg 14deg
      );
      animation:
        fade-in 0.8s var(--ease),
        spin 14s linear infinite;
    }
    .burst {
      position: absolute;
      left: 50%;
      top: 40%;
    }
    .shard {
      position: absolute;
      width: var(--s);
      height: var(--s);
      border-radius: 50%;
      background: var(--c);
      box-shadow: 0 0 10px var(--c);
      animation: explode 1s var(--d) var(--ease) forwards;
    }
    .rarity {
      position: relative;
      padding: 4px 14px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      animation: rise 0.5s 0.15s var(--ease) both;
    }
    .rarity.common {
      background: rgb(148 163 184 / 0.18);
      color: #e2e8f0;
      border: 1px solid rgb(148 163 184 / 0.45);
    }
    .rarity.rare {
      background: rgb(59 156 255 / 0.25);
      color: var(--r-rare-light);
      border: 1px solid rgb(59 156 255 / 0.6);
      box-shadow: 0 0 16px rgb(59 156 255 / 0.45);
    }
    .rarity.epic {
      background: linear-gradient(
        90deg,
        var(--r-epic-deep),
        var(--r-epic),
        var(--r-epic-deep)
      );
      color: #fff;
      box-shadow: 0 0 20px rgb(179 92 255 / 0.6);
    }
    .rarity.legendary {
      background: linear-gradient(
        90deg,
        var(--r-legendary-deep),
        var(--r-legendary),
        var(--r-legendary-deep)
      );
      color: #fff;
      box-shadow: 0 0 24px rgb(255 122 26 / 0.7);
    }
    .pillar {
      position: absolute;
      left: 50%;
      top: -20%;
      width: 280px;
      height: 120%;
      margin-left: -140px;
      background: linear-gradient(
        90deg,
        transparent,
        color-mix(in srgb, var(--accent) 30%, transparent) 35%,
        color-mix(in srgb, var(--accent) 55%, #fff 10%) 50%,
        color-mix(in srgb, var(--accent) 30%, transparent) 65%,
        transparent
      );
      -webkit-mask-image: linear-gradient(
        180deg,
        transparent,
        #000 30%,
        #000 60%,
        transparent
      );
      mask-image: linear-gradient(
        180deg,
        transparent,
        #000 30%,
        #000 60%,
        transparent
      );
      opacity: 0;
      transform: scaleX(0.2);
      animation: pillar 0.9s 0.15s var(--ease) forwards;
      pointer-events: none;
    }
    .reveal-ring {
      position: absolute;
      left: 50%;
      top: 40%;
      width: 260px;
      height: 260px;
      margin: -130px 0 0 -130px;
      border-radius: 50%;
      border: 3px solid color-mix(in srgb, var(--accent) 70%, #fff);
      box-shadow:
        0 0 40px var(--accent),
        inset 0 0 40px var(--accent);
      opacity: 0;
      animation: reveal-ring 0.9s 0.3s var(--ease) both;
      pointer-events: none;
    }
    .result.epic .reveal-ring {
      --accent: var(--r-epic);
    }
    .result.legendary .reveal-ring,
    .result.legendary .pillar {
      --accent: var(--r-legendary);
    }
    .result-card {
      position: relative;
      width: min(56vw, 220px);
      aspect-ratio: 1;
      border-radius: 6px;
      overflow: hidden;
      border: 2px solid var(--accent);
      box-shadow:
        0 20px 50px rgb(0 0 0 / 0.5),
        0 0 30px color-mix(in srgb, var(--accent) 40%, transparent);
      animation: card-in 0.8s var(--ease) both;
    }
    .result-card.epic {
      border-width: 3px;
      border-color: var(--r-epic);
      box-shadow:
        0 20px 50px rgb(0 0 0 / 0.5),
        0 0 50px rgb(179 92 255 / 0.65);
    }
    .result-card.legendary {
      border-width: 3px;
      border-color: var(--r-legendary);
      box-shadow:
        0 20px 50px rgb(0 0 0 / 0.5),
        0 0 60px rgb(255 122 26 / 0.75);
      animation:
        card-in 0.9s var(--ease) both,
        gold-pulse 2s 0.9s ease-in-out infinite;
    }
    h2 {
      position: relative;
      margin: 0;
      font-size: clamp(22px, 5vw, 30px);
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      animation: rise 0.5s 0.3s var(--ease) both;
    }
    .result.epic h2 {
      color: var(--r-epic-light);
      text-shadow: 0 0 18px rgb(179 92 255 / 0.6);
    }
    .result.legendary h2 {
      color: var(--r-legendary-light);
      text-shadow: 0 0 18px rgb(255 122 26 / 0.6);
    }
    p {
      position: relative;
      margin: 0;
      max-width: 340px;
      color: rgb(255 255 255 / 0.65);
      font-size: 14px;
      animation: rise 0.5s 0.35s var(--ease) both;
    }
    .note {
      color: #fcd34d;
    }
    .collect {
      position: relative;
      margin-top: 6px;
      min-width: 200px;
      padding: 12px 28px;
      border: 0;
      border-radius: 999px;
      background: linear-gradient(180deg, #ffd77a, #ffa51f 60%, #e07b06);
      color: #1d1000;
      font: inherit;
      font-size: 14px;
      font-weight: 900;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      cursor: pointer;
      box-shadow:
        0 0 22px -2px rgb(255 159 28 / 0.75),
        inset 0 1px 0 rgb(255 255 255 / 0.5);
      transition:
        background 0.2s var(--ease),
        transform 0.2s var(--ease);
      animation: rise 0.5s 0.45s var(--ease) both;
    }
    .collect:hover {
      filter: brightness(1.1);
      transform: translateY(-1px);
    }
    .empty-icon {
      display: grid;
      place-items: center;
      width: 96px;
      height: 96px;
      border-radius: 50%;
      border: 2px dashed rgb(255 255 255 / 0.25);
      font-size: 52px;
      color: rgb(255 255 255 / 0.4);
      animation: settle 0.9s var(--ease) both;
    }

    @keyframes fade-in {
      from {
        opacity: 0;
      }
    }
    @keyframes ticket-in {
      from {
        opacity: 0;
        transform: translateY(60px) rotate(-6deg) scale(0.9);
      }
    }
    @keyframes tear-left {
      to {
        transform: translate(-60px, 30px) rotate(-14deg);
        opacity: 0;
      }
    }
    @keyframes tear-right {
      to {
        transform: translate(60px, -30px) rotate(18deg);
        opacity: 0;
      }
    }
    @keyframes crate-in {
      from {
        transform: translateY(-140px) scale(0.92);
        opacity: 0;
      }
      70% {
        transform: translateY(4px) scale(1.02, 0.97);
        opacity: 1;
      }
    }
    @keyframes lid-off {
      30% {
        opacity: 1;
      }
      to {
        transform: translate(46px, -190px) rotate(32deg) scale(1.1);
        opacity: 0;
      }
    }
    @keyframes shake {
      0%,
      100% {
        transform: translate(0, 0) rotate(0);
      }
      10% {
        transform: translate(-2px, 0) rotate(-1deg);
      }
      20% {
        transform: translate(2px, -1px) rotate(1deg);
      }
      30% {
        transform: translate(-3px, 1px) rotate(-1.5deg);
      }
      40% {
        transform: translate(3px, -1px) rotate(1.5deg);
      }
      50% {
        transform: translate(-4px, 0) rotate(-2deg);
      }
      60% {
        transform: translate(4px, -2px) rotate(2deg);
      }
      70% {
        transform: translate(-5px, 1px) rotate(-2.5deg);
      }
      80% {
        transform: translate(5px, -2px) rotate(2.5deg);
      }
      90% {
        transform: translate(-3px, 0) rotate(-1deg) scale(1.03);
      }
    }
    @keyframes charge {
      to {
        filter: drop-shadow(0 0 34px var(--k)) drop-shadow(0 0 8px var(--k));
      }
    }
    @keyframes glow-build {
      to {
        opacity: 1;
      }
    }
    @keyframes beams {
      to {
        opacity: 1;
        transform: translate(-50%, -50%) scale(1) rotate(25deg);
      }
    }
    @keyframes pillar {
      30% {
        opacity: 1;
      }
      to {
        opacity: 0.55;
        transform: scaleX(1);
      }
    }
    @keyframes reveal-ring {
      0% {
        opacity: 1;
        transform: scale(0.3);
      }
      100% {
        opacity: 0;
        transform: scale(2.2);
      }
    }
    @keyframes halo {
      50% {
        opacity: 1;
        transform: scale(1.1);
      }
      to {
        opacity: 0;
        transform: scale(1.4);
      }
    }
    @keyframes flash {
      30% {
        opacity: 0.8;
      }
      to {
        opacity: 0;
      }
    }
    @keyframes reel-in {
      from {
        opacity: 0;
        transform: scale(0.96);
      }
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    @keyframes explode {
      from {
        opacity: 1;
        transform: translate(0, 0) scale(1);
      }
      to {
        opacity: 0;
        transform: translate(var(--dx), var(--dy)) scale(0.4);
      }
    }
    @keyframes rise {
      from {
        opacity: 0;
        transform: translateY(10px);
      }
    }
    @keyframes card-in {
      from {
        opacity: 0;
        transform: scale(0.6) translateY(20px);
      }
    }
    @keyframes legendary-glow {
      50% {
        border-color: var(--r-legendary-light);
        box-shadow:
          0 0 26px rgb(255 122 26 / 0.95),
          inset 0 0 20px rgb(255 122 26 / 0.55);
      }
    }
    @keyframes gold-pulse {
      50% {
        box-shadow:
          0 20px 50px rgb(0 0 0 / 0.5),
          0 0 90px rgb(255 122 26 / 0.95);
      }
    }
    @keyframes settle {
      0% {
        transform: scale(0.5);
        opacity: 0;
      }
      60% {
        transform: scale(1.06);
        opacity: 1;
      }
      100% {
        transform: scale(1);
      }
    }
    @media (max-width: 600px) {
      .reel-window {
        height: 186px;
      }
    }
    :host([fx-low]) .backdrop {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
    :host([fx-low]) .card.legendary {
      animation: none;
    }
    :host([fx-low]) .result-card.legendary {
      animation: card-in 0.9s var(--ease) both;
    }
    :host([fx-low]) .beams,
    :host([fx-low]) .pillar,
    :host([fx-low]) .reveal-ring {
      display: none;
    }
    :host([fx-low]) .crate-shake {
      animation: none;
    }
    :host([fx-low]) .rays,
    :host([fx-low]) .result.epic .rays,
    :host([fx-low]) .result.legendary .rays {
      animation: fade-in 0.8s var(--ease);
    }
    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation-duration: 0.01s !important;
        animation-iteration-count: 1 !important;
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "bp-crate-opening": CrateOpening;
  }
}
