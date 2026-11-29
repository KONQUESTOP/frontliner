import { assetUrl } from "@openfront/shared/AssetUrls";
import type { AdminGrantRequest } from "@openfront/shared/FrontlinerApiSchemas";
import { RANKED_COMMON_SKINS } from "@openfront/shared/FrontlinerRewards";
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
import { translateText } from "../Translate";
import { UserSettings } from "../UserSettings";
import { CrateKind, crateArt } from "./CrateArt";
import { CrateAudio } from "./CrateAudio";
import "./CrateOpening";
import { battlePassLabAvailable } from "./OpenLab";
import {
  skinById,
  skinPool,
  skinsOfRarity,
  TEST_SKINS,
  TestSkin,
} from "./Skins";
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
const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`battle_pass_lab.${key}`, params);
const LEVELS = Array.from({ length: MAX_LEVEL }, (_, i) => i + 1);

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
    if (this.previewSkin) this.previewSkin = null;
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
    const parts: string[] = [];
    if (got.common) parts.push(t("n_common_tickets", { n: got.common }));
    if (got.rare) parts.push(t("n_rare_tickets", { n: got.rare }));
    for (const id of got.skins) {
      const s = skinById(id);
      if (s) parts.push(t(`skins.${s.nameKey}`));
    }
    if (parts.length) this.showToast(t("claimed", { list: parts.join(" · ") }));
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
    const isRare =
      (r.type === "skin" && skinById(r.skinId)?.rarity !== "common") ||
      (r.type === "ticket" && r.crate === "rare");
    return html`<button
      class="tile ${track} ${status} ${isRare ? "is-rare" : ""} ${
        r.type === "skin" ? "is-skin" : ""
      }"
      ?disabled=${!ready}
      title=${this.rewardLabel(r)}
      @click=${(e: Event) => this.claimOne(track, level, e)}
    >
      <span class="tile-icon">${this.rewardIcon(r)}</span>
      <span class="tile-label">${this.rewardLabel(r)}</span>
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
        <div class="wallet">
          <div class="chip caps-chip">
            <img src=${CAPS_ICON()} alt="" />
            <span class="num">${this.shownCaps.toLocaleString()}</span>
            ${this.floaters.map(
              (f) => html`<span class="floater">${f.text}</span>`,
            )}
          </div>
          <div class="chip" title=${t("common_tickets")}>
            <span class="ticket common"></span
            ><span class="num">${testState.commonTickets}</span>
          </div>
          <div class="chip" title=${t("rare_tickets")}>
            <span class="ticket rare"></span
            ><span class="num">${testState.rareTickets}</span>
          </div>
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
            class="icon-btn"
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
                    return html`<div class="next-item ${track}">
                      <span class="next-icon">${this.rewardIcon(r)}</span>
                      <div class="next-text">
                        <span class="next-track"
                          >${t(
                            track === "free" ? "free_pass" : "frontliner_pass",
                          )}</span
                        >
                        <span class="next-name">${this.rewardLabel(r)}</span>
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
            <p class="muted">${t("odds", { pool: t(`rarity_${kind}`) })}</p>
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
          </section>`;
        })}
      </div>
    </div>`;
  }

  private renderCollection() {
    const ownedCount = TEST_SKINS.filter((s) =>
      testState.owned.has(s.id),
    ).length;
    return html`<div class="pane">
      <p class="pane-intro">
        ${t("collection_count", {
          owned: ownedCount,
          total: TEST_SKINS.length,
        })}
      </p>
      ${(["legendary", "epic", "rare", "common"] as const).map(
        (rarity) =>
          html`<div class="card-title spaced">${t(`rarity_${rarity}`)}</div>
            <div class="skins">
              ${skinsOfRarity(rarity).map((s) => this.renderSkinCard(s))}
            </div>`,
      )}
    </div>`;
  }

  private renderSkinCard(skin: TestSkin) {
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
      </div>
      ${
        owned && owned.count > 1
          ? html`<span class="count">×${owned.count}</span>`
          : nothing
      }
      ${
        owned?.hostGranted
          ? html`<span class="test-tag">${t("test_grant")}</span>`
          : skin.rankedOnly && !owned
            ? html`<span class="test-tag ranked-tag"
                >${t("ranked_reward")}</span
              >`
            : nothing
      }
    </button>`;
  }

  /** Where a skin comes from, as the preview says it. */
  private skinSource(skin: TestSkin): string {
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
   * Dev build only: equips the skin as the in-game territory skin, through the
   * same setting as the Inventory's Equip (the dev catalog lists every test
   * skin as owned, see devTestSkinsEnabled in Cosmetics.ts).
   */
  private renderEquipInGame(skin: TestSkin) {
    // With the API: any owned skin (the join check enforces ownership).
    if (testState.remote ? !testState.owned.has(skin.id) : !hostToolsEnabled())
      return nothing;
    const settings = new UserSettings();
    const equippedId = settings.getSelectedSkinName();
    const equipped = skinById(equippedId ?? "");
    const isThis = equippedId === skin.id;
    return html`<div class="equip-in-game">
      <button
        class="primary"
        ?disabled=${isThis}
        @click=${() => {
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
              ${[...pool, ...skinPool("legendary")].map(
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
        class="panel"
        role="dialog"
        aria-modal="true"
        aria-label=${t("title")}
      >
        ${this.renderHeader()}
        <div class="body">
          ${
            testState.remote && testState.signedOut
              ? html`<p class="pane-intro">${t("sign_in_required")}</p>`
              : pane
          }
        </div>
        ${this.renderHost()}
        ${
          this.toast
            ? html`<div class="toast ${this.toast.kind}">
                ${this.toast.text}
              </div>`
            : nothing
        }
        ${this.renderPreview()}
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
    :host {
      --blue: #0084d1;
      --aqua: #3fa9f5;
      --gold: #facc15;
      --gold-soft: #fde68a;
      --purple: #c084fc;
      --surface: #0b1424;
      --card: rgb(255 255 255 / 0.04);
      --line: rgb(255 255 255 / 0.1);
      --muted: rgb(255 255 255 / 0.55);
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
      background: rgb(2 6 15 / 0.6);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      animation: fade 0.3s var(--ease);
    }
    .panel {
      position: relative;
      display: flex;
      flex-direction: column;
      width: min(1180px, calc(100vw - 32px));
      height: min(880px, calc(100dvh - 32px));
      background: linear-gradient(180deg, #0e1a2e, var(--surface) 30%);
      border: 1px solid var(--line);
      border-radius: 18px;
      box-shadow: 0 30px 80px rgb(0 0 0 / 0.6);
      overflow: hidden;
      animation: panel-in 0.4s var(--ease);
    }

    /* Header */
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 16px 20px 10px;
    }
    h1 {
      margin: 0;
      font-size: 22px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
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
      border-radius: 999px;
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
      display: flex;
      align-items: center;
      gap: 6px;
      height: 34px;
      padding: 0 12px 0 8px;
      border-radius: 10px;
      background: var(--card);
      border: 1px solid var(--line);
      font-weight: 800;
      font-size: 14px;
      font-variant-numeric: tabular-nums;
    }
    .chip img {
      width: 22px;
      height: 22px;
    }
    .floater {
      position: absolute;
      right: 0;
      top: calc(100% + 4px);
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
      border-radius: 10px;
      border: 1px solid var(--line);
      background: var(--card);
      color: rgb(255 255 255 / 0.8);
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

    /* Tabs, like the main nav: uppercase, blue when active. */
    .tabs {
      display: flex;
      gap: 4px;
      padding: 0 20px;
      border-bottom: 1px solid var(--line);
    }
    .tabs button {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 12px 14px;
      border: 0;
      background: none;
      color: rgb(255 255 255 / 0.6);
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      cursor: pointer;
      transition: color 0.2s var(--ease);
    }
    .tabs button:hover,
    .tabs button.active {
      color: var(--aqua);
    }
    .tabs button::after {
      content: "";
      position: absolute;
      left: 14px;
      right: 14px;
      bottom: -1px;
      height: 2px;
      border-radius: 2px;
      background: var(--blue);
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

    .body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 18px 20px 24px;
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
      border-radius: 14px;
      border: 1px solid var(--line);
      background: var(--card);
    }
    .card-title {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: rgb(255 255 255 / 0.45);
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
      padding: 11px 18px;
      border: 0;
      border-radius: 10px;
      background: var(--blue);
      color: #fff;
      font-size: 14px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
      box-shadow: 0 0 15px rgb(0 132 209 / 0.25);
      transition:
        background 0.2s var(--ease),
        transform 0.2s var(--ease),
        box-shadow 0.2s var(--ease);
    }
    .primary:hover:not(:disabled) {
      background: #0a95e8;
      transform: translateY(-1px);
      box-shadow: 0 0 20px rgb(0 132 209 / 0.45);
    }
    .primary.rare {
      background: #7c3aed;
      box-shadow: 0 0 15px rgb(124 58 237 / 0.35);
    }
    .primary.rare:hover:not(:disabled) {
      background: #8b4cf5;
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
      background: linear-gradient(135deg, #d8b4fe, #7c3aed);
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
      height: 4px;
      border-radius: 2px;
      background: rgb(255 255 255 / 0.12);
    }
    .track-line-fill {
      height: 100%;
      width: calc(var(--fill) * 100%);
      border-radius: 2px;
      background: linear-gradient(90deg, #facc15, #fbbf24);
      box-shadow: 0 0 8px rgb(250 204 21 / 0.6);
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
      border-color: rgb(192 132 252 / 0.45);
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
      border-color: rgb(192 132 252 / 0.35);
      background: linear-gradient(180deg, rgb(124 58 237 / 0.14), var(--card));
    }
    .crate-art {
      width: 190px;
      height: 190px;
      animation: hover 4s ease-in-out infinite;
    }
    .crate-card.rare .crate-art {
      filter: drop-shadow(0 0 14px rgb(178 107 255 / 0.45));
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
      border-color: rgb(192 132 252 / 0.45);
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
    .rarity-tag.common {
      background: rgb(148 163 184 / 0.18);
      color: #cbd5e1;
    }
    .rarity-tag.rare {
      background: rgb(168 85 247 / 0.22);
      color: #e9d5ff;
    }
    .rarity-tag.epic {
      background: linear-gradient(90deg, #9f1239, #ff4d2e);
      color: #fff1ec;
    }
    /* Epic: a crimson ember border, a step below the legendary's gold. */
    .skin.epic,
    .preview-art.epic,
    .ri-skin.epic {
      border: 2px solid #ff4d2e;
      box-shadow: 0 0 12px rgb(255 77 46 / 0.55);
    }
    .test-tag.ranked-tag {
      background: #9f1239;
      color: #fff1ec;
    }
    .rarity-tag.legendary {
      background: linear-gradient(90deg, #b7791f, #ffcf40, #b7791f);
      color: #2a1900;
    }
    /* The legendary always has a glowing gold border, owned or not. */
    .skin.legendary,
    .preview-art.legendary,
    .ri-skin.legendary {
      border: 2px solid #ffcf40;
      box-shadow: 0 0 14px rgb(255 207 64 / 0.65);
      animation: legendary-glow 1.6s ease-in-out infinite;
    }
    .preview-art.legendary {
      border-width: 3px;
    }
    @keyframes legendary-glow {
      50% {
        border-color: #fff1b8;
        box-shadow: 0 0 28px rgb(255 207 64 / 0.95);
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
      top: 6px;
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
      border-color: rgb(192 132 252 / 0.35);
      background: rgb(124 58 237 / 0.18);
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
    @keyframes panel-in {
      from {
        opacity: 0;
        transform: translateY(12px) scale(0.985);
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

    @media (max-width: 760px) {
      .panel {
        width: 100vw;
        height: 100dvh;
        border-radius: 0;
        border: 0;
      }
      header {
        padding: 12px 14px 8px;
      }
      .tabs {
        padding: 0 8px;
      }
      .tabs button {
        padding: 12px 10px;
        font-size: 13px;
      }
      .body {
        padding: 14px;
      }
      .summary,
      .next-grid {
        grid-template-columns: 1fr;
      }
      .track-labels {
        width: 56px;
      }
      .lbl {
        font-size: 9px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation-duration: 0.01s !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01s !important;
      }
    }
  `;
}

/** Opens the lab (one at a time). */
export function openBattlePassLab(): void {
  if (document.querySelector("bp-test-lab")) return;
  document.body.appendChild(document.createElement("bp-test-lab"));
}

declare global {
  interface HTMLElementTagNameMap {
    "bp-test-lab": BattlePassLab;
  }
}
