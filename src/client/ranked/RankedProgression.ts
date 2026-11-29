import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  rankedPlutonium,
  trackDuplicatePlutonium,
} from "@openfront/shared/FrontlinerRewards";
import { css, html, LitElement, nothing, PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { battlePassLabAvailable } from "../battlepass/OpenLab";
import { rarityHostVars } from "../battlepass/Rarity";
import { skinById } from "../battlepass/Skins";
import { skinSwatch, skinSwatchStyles } from "../battlepass/SkinSwatch";
import { TEST_STATE_CHANGED, testState } from "../battlepass/TestState";
import { translateText } from "../Translate";
import {
  RANKED_MAX_LEVEL,
  RANKED_STATE_CHANGED,
  RANKED_XP_PER_LEVEL,
  RankedClaimResult,
  RankedReward,
  rankedProgress,
  rankedReward,
} from "./RankedProgress";

const CAPS_ICON = () => assetUrl("images/BottleCapIcon.svg");
const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`ranked_progression.${key}`, params);
const LEVELS = Array.from({ length: RANKED_MAX_LEVEL }, (_, i) => i + 1);

/**
 * Host tools: the sandbox's in the local dev build. With FRONTLINER_API,
 * admins get grant tools instead (ranked XP through /papi/admin/grant).
 */
function sandboxHostTools(): boolean {
  return !testState.remote && battlePassLabAvailable();
}

/**
 * The ranked progression card shown inside the Ranked modal: one 1-100 track
 * that 1v1 and 2v2 ranked games both feed, with CAPS on normal levels, a common skin every 10th
 * and the epic at 100. In-memory test mode (see RankedProgress.ts).
 */
@customElement("ranked-progression")
export class RankedProgression extends LitElement {
  @state() private shownCaps = testState.caps;
  @state() private floater: { id: number; text: string } | null = null;
  @state() private toast: { id: number; text: string; level: boolean } | null =
    null;
  @state() private hostOpen = false;
  /** Remote mode: the signed-in account is an admin. */
  @state() private isAdmin = false;
  @state() private levelInput = 50;
  @query(".caps-chip img") private capsEl!: HTMLElement;
  @query(".track-scroller") private scroller!: HTMLElement;

  private nextId = 1;
  private countRaf = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollPending = true;

  connectedCallback() {
    super.connectedCallback();
    rankedProgress.addEventListener(RANKED_STATE_CHANGED, this.onState);
    testState.addEventListener(TEST_STATE_CHANGED, this.onWallet);
    this.shownCaps = testState.caps;
    this.scrollPending = true;
    if (testState.remote) {
      // The wallet and collection come with the battle pass state.
      void Promise.all([rankedProgress.refresh(), testState.refresh()]).then(
        () => {
          this.scrollPending = true;
          this.requestUpdate();
        },
      );
      void import("../FrontlinerApi")
        .then((api) => api.isAdminAccount())
        .then((admin) => (this.isAdmin = admin));
    }
  }

  private hostTools(): boolean {
    return testState.remote ? this.isAdmin : sandboxHostTools();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    rankedProgress.removeEventListener(RANKED_STATE_CHANGED, this.onState);
    testState.removeEventListener(TEST_STATE_CHANGED, this.onWallet);
    cancelAnimationFrame(this.countRaf);
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }

  protected updated(changed: PropertyValues) {
    if (this.scrollPending) {
      this.scrollPending = false;
      this.scrollToLevel(this.progress().level, "instant");
    }
  }

  private onState = () => this.requestUpdate();

  // The wallet changed elsewhere (battle pass lab, reset): follow it, unless
  // a count-up animation is running.
  private onWallet = () => {
    if (!this.countRaf) this.shownCaps = testState.caps;
    this.requestUpdate();
  };

  private progress() {
    return rankedProgress.track();
  }

  private showToast(text: string, level = false) {
    this.toast = { id: this.nextId++, text, level };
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

  // --- CAPS collect animation (same look as the battle pass) -----------------

  private collectCaps(amount: number, origin?: { x: number; y: number }) {
    if (amount <= 0) return;
    const from = this.shownCaps;
    testState.addCaps(amount);
    const to = testState.caps;

    const id = this.nextId++;
    this.floater = {
      id,
      text: `+${t("n_caps", { n: amount.toLocaleString() })}`,
    };
    setTimeout(() => {
      if (this.floater?.id === id) this.floater = null;
    }, 1800);

    // The caps fly on a body-level layer, so a transformed modal ancestor
    // can't offset their fixed positions.
    const target = this.capsEl?.getBoundingClientRect();
    const tx = target ? target.left : 40;
    const ty = target ? target.top : 40;
    const ox = origin?.x ?? window.innerWidth / 2;
    const oy = origin?.y ?? window.innerHeight / 2;
    const n = Math.min(12, 4 + Math.floor(amount / 100));
    for (let i = 0; i < n; i++) {
      const img = document.createElement("img");
      img.src = CAPS_ICON();
      img.alt = "";
      Object.assign(img.style, {
        position: "fixed",
        left: "0",
        top: "0",
        width: "24px",
        height: "24px",
        pointerEvents: "none",
        zIndex: "100001",
        filter: "drop-shadow(0 0 6px rgb(250 204 21 / 0.6))",
        opacity: "0",
      });
      document.body.appendChild(img);
      const x = ox + (Math.random() - 0.5) * 90;
      const y = oy + (Math.random() - 0.5) * 60;
      const anim = img.animate(
        [
          { transform: `translate(${x}px, ${y}px) scale(0)`, opacity: 0 },
          {
            transform: `translate(${x}px, ${y - 24}px) scale(1.15)`,
            opacity: 1,
            offset: 0.25,
          },
          { transform: `translate(${tx}px, ${ty}px) scale(0.6)`, opacity: 0 },
        ],
        {
          duration: 1050,
          delay: i * 45,
          easing: "cubic-bezier(0.55, 0, 0.45, 1)",
          fill: "both",
        },
      );
      anim.onfinish = () => img.remove();
      anim.oncancel = () => img.remove();
    }

    cancelAnimationFrame(this.countRaf);
    const start = performance.now() + 500;
    const dur = 1000;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / dur));
      const eased = 1 - (1 - k) ** 3;
      this.shownCaps = Math.round(from + (to - from) * eased);
      if (k < 1) this.countRaf = requestAnimationFrame(step);
      else {
        this.countRaf = 0;
        this.capsEl?.animate(
          [
            { transform: "scale(1)" },
            { transform: "scale(1.2)" },
            { transform: "scale(1)" },
          ],
          { duration: 400, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
      }
    };
    this.countRaf = requestAnimationFrame(step);
  }

  // --- Claiming ----------------------------------------------------------------

  private claim(levels: number[], origin?: { x: number; y: number }) {
    if (levels.length === 0) {
      this.showToast(t("nothing_to_claim"));
      return;
    }
    if (testState.remote) {
      void rankedProgress.claimRemote(levels).then((got) => {
        if ("error" in got) {
          this.showToast(
            got.error === "signed_out" || got.error === "unauthorized"
              ? translateText("battle_pass_lab.sign_in_required")
              : translateText("battle_pass_lab.error_generic"),
          );
          return;
        }
        this.showRankedClaim(got, origin);
      });
      return;
    }
    this.showRankedClaim(rankedProgress.claim(levels), origin);
  }

  private showRankedClaim(
    got: RankedClaimResult,
    origin?: { x: number; y: number },
  ) {
    this.collectCaps(got.caps, origin);
    const lab = (key: string, params?: Record<string, string | number>) =>
      translateText(`battle_pass_lab.${key}`, params);
    const parts = got.skins.map((id) =>
      got.duplicates.includes(id)
        ? lab("duplicate_paid", {
            name: this.skinName(id),
            n: trackDuplicatePlutonium(id).toLocaleString(),
          })
        : this.skinName(id),
    );
    if (got.plutonium > 0) {
      // Plutonium first, as the battle pass lists it.
      parts.unshift(lab("n_plutonium", { n: got.plutonium.toLocaleString() }));
      this.showToast(lab("claimed", { list: parts.join(" · ") }));
    } else if (parts.length)
      this.showToast(t("claimed_skins", { list: parts.join(" · ") }));
  }

  private claimOne(level: number, e: Event) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.claim([level], { x: r.left + r.width / 2, y: r.top + r.height / 2 });
  }

  private hostAddXp(amount: number) {
    if (testState.remote) {
      const before = this.progress().level;
      void (async () => {
        const api = await import("../FrontlinerApi");
        if (!testState.publicId) await testState.refresh();
        if (!testState.publicId) return;
        const res = await api.adminGrant({
          publicId: testState.publicId,
          rankedXp: { xp: amount },
        });
        if (!res.ok) {
          this.showToast(translateText("battle_pass_lab.error_generic"));
          return;
        }
        await rankedProgress.refresh();
        if (this.progress().level > before)
          this.showToast(t("level_up", { level: this.progress().level }), true);
      })();
      return;
    }
    const gained = rankedProgress.addXp(amount);
    if (gained > 0) {
      this.showToast(t("level_up", { level: this.progress().level }), true);
      void this.updateComplete.then(() =>
        this.scrollToLevel(this.progress().level),
      );
    }
  }

  private hostSetLevel(level: number) {
    rankedProgress.setLevel(level);
    void this.updateComplete.then(() =>
      this.scrollToLevel(this.progress().level),
    );
  }

  // --- Reward pieces -------------------------------------------------------------

  private skinName(id: string): string {
    const s = skinById(id);
    return s ? translateText(`battle_pass_lab.skins.${s.nameKey}`) : id;
  }

  private rewardIcon(r: RankedReward, big = false) {
    if (r.type === "caps")
      return html`<img class="ri-caps" src=${CAPS_ICON()} alt="" />`;
    const s = skinById(r.skinId);
    return html`<span
      class="ri-skin ${s?.rarity ?? ""} ${big ? "big" : ""}"
      style="--accent:${s?.accent ?? "#fff"}"
      >${skinSwatch(r.skinId, { scale: 384, border: big ? 3 : 2 })}</span
    >`;
  }

  private rewardLabel(r: RankedReward): string {
    if (r.type === "caps") return t("n_caps", { n: r.amount.toLocaleString() });
    return this.skinName(r.skinId);
  }

  /** The level's reward, plus the Plutonium every 25th level pays on top. */
  private levelLabel(level: number): string {
    const label = this.rewardLabel(rankedReward(level));
    const plutonium = rankedPlutonium(level);
    return plutonium > 0
      ? translateText("frontliner_store.with_plutonium", {
          label,
          amount: plutonium,
        })
      : label;
  }

  private rarityLabel(r: RankedReward): string | null {
    if (r.type !== "skin") return null;
    const s = skinById(r.skinId);
    return s ? t(`rarity_${s.rarity}`) : null;
  }

  private tile(level: number) {
    const p = this.progress();
    const r = rankedReward(level);
    const claimed = p.isClaimed(level);
    const ready = p.canClaim(level);
    const finale = level === RANKED_MAX_LEVEL;
    const status = claimed
      ? "claimed"
      : ready
        ? "ready"
        : level <= p.level
          ? "reached"
          : "locked";
    const rarity = r.type === "skin" ? skinById(r.skinId)?.rarity : undefined;
    return html`<button
      class="tile ${status} ${r.type === "skin" ? `is-skin ${rarity}` : ""} ${
        finale ? "finale" : ""
      }"
      ?disabled=${!ready}
      title=${this.levelLabel(level)}
      aria-label=${`${t("level", { level })}: ${this.levelLabel(level)}`}
      @click=${(e: Event) => this.claimOne(level, e)}
    >
      ${
        finale
          ? html`<span class="finale-tag">${t("finale_tag")}</span>`
          : nothing
      }
      <span class="tile-icon">${this.rewardIcon(r, finale)}</span>
      <span class="tile-label">${this.rewardLabel(r)}</span>
      ${claimed ? html`<span class="tile-check">✓</span>` : nothing}
      ${ready ? html`<span class="tile-claim">${t("claim")}</span>` : nothing}
    </button>`;
  }

  // --- Rendering -------------------------------------------------------------------

  private renderHead() {
    return html`<div class="head">
      <div class="title">
        <h2>${t("title")}</h2>
        ${
          testState.remote
            ? nothing
            : html`<span class="test-pill">${t("test_mode")}</span>`
        }
      </div>
      <div class="head-right">
        <div class="chip caps-chip" title=${t("caps_wallet")}>
          <img src=${CAPS_ICON()} alt="" />
          <span class="num">${this.shownCaps.toLocaleString()}</span>
          ${
            this.floater
              ? html`<span class="floater">${this.floater.text}</span>`
              : nothing
          }
        </div>
        ${
          this.hostTools()
            ? html`<button
                class="ghost host-btn ${this.hostOpen ? "on" : ""}"
                aria-expanded=${this.hostOpen}
                @click=${() => (this.hostOpen = !this.hostOpen)}
              >
                ${t("host_title")}
              </button>`
            : nothing
        }
      </div>
    </div>`;
  }

  // One track for both ranked modes: say so where the mode tabs used to be.
  private renderShared() {
    return html`<p class="shared-note">${t("shared_track")}</p>`;
  }

  private renderSummary() {
    const p = this.progress();
    const level = p.level;
    const maxed = level >= RANKED_MAX_LEVEL;
    const pct = maxed ? 100 : (p.xp / RANKED_XP_PER_LEVEL) * 100;
    const claimable = p.claimable();
    const nextLevel = maxed ? null : level + 1;
    const skinLevel = p.nextSkinLevel();
    return html`<div class="summary">
      <section class="card progress-card">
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
                        xp: p.xp.toLocaleString(),
                        total: RANKED_XP_PER_LEVEL.toLocaleString(),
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
                  ? t("all_done")
                  : t("xp_to_next", {
                      xp: (RANKED_XP_PER_LEVEL - p.xp).toLocaleString(),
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
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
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
        ${
          nextLevel !== null
            ? this.nextItem(t("next_reward", { level: nextLevel }), nextLevel)
            : nothing
        }
        ${
          skinLevel !== null && skinLevel !== nextLevel
            ? this.nextItem(t("next_skin", { level: skinLevel }), skinLevel)
            : nothing
        }
        ${
          // The epic finale stays in view until it's claimed.
          skinLevel !== RANKED_MAX_LEVEL && nextLevel !== RANKED_MAX_LEVEL
            ? this.nextItem(t("finale_tag"), RANKED_MAX_LEVEL)
            : nothing
        }
        ${
          maxed
            ? html`<p class="muted finale-status">
                ${
                  p.isClaimed(RANKED_MAX_LEVEL)
                    ? t("finale_owned", {
                        name: this.rewardLabel(rankedReward(RANKED_MAX_LEVEL)),
                      })
                    : t("finale_ready")
                }
              </p>`
            : nothing
        }
      </section>
    </div>`;
  }

  private nextItem(kicker: string, level: number) {
    const r = rankedReward(level);
    const rarity = this.rarityLabel(r);
    const finale = level === RANKED_MAX_LEVEL;
    return html`<div class="next-item ${finale ? "finale-mini" : ""}">
      <span class="next-icon">${this.rewardIcon(r)}</span>
      <div class="next-text">
        <span class="next-kicker">${kicker}</span>
        <span class="next-name">${this.levelLabel(level)}</span>
        ${
          rarity
            ? html`<span
                class="rarity-tag ${r.type === "skin" ? skinById(r.skinId)?.rarity : ""}"
                >${rarity}</span
              >`
            : nothing
        }
      </div>
    </div>`;
  }

  private renderTrack() {
    const p = this.progress();
    const level = p.level;
    const maxed = level >= RANKED_MAX_LEVEL;
    const fill = maxed
      ? 1
      : (level - 1 + p.xp / RANKED_XP_PER_LEVEL) / (RANKED_MAX_LEVEL - 1);
    return html`<section class="card track-card">
      <div class="track-head">
        <div class="card-title">${t("reward_track")}</div>
        <div class="track-nav">
          <button
            class="ghost"
            @click=${() => this.scrollTrack(-1)}
            aria-label=${t("scroll_left")}
          >
            ◀
          </button>
          <button class="ghost" @click=${() => this.scrollToLevel(level)}>
            ${t("jump_to_level")}
          </button>
          <button
            class="ghost"
            @click=${() => this.scrollToLevel(RANKED_MAX_LEVEL)}
          >
            ${t("jump_to_end")}
          </button>
          <button
            class="ghost"
            @click=${() => this.scrollTrack(1)}
            aria-label=${t("scroll_right")}
          >
            ▶
          </button>
        </div>
      </div>
      <div class="track-scroller">
        <div class="track-row" style="--fill:${fill}">
          <div class="track-line"><div class="track-line-fill"></div></div>
          ${LEVELS.map(
            (l) =>
              html`<div
                class="node ${l <= level ? "passed" : ""} ${
                  l === level ? "current" : ""
                } ${l === RANKED_MAX_LEVEL ? "last" : ""}"
                data-level=${l}
              >
                ${this.tile(l)}
                <div class="dot"><span>${l}</span></div>
              </div>`,
          )}
        </div>
      </div>
    </section>`;
  }

  private renderHost() {
    if (!this.hostTools() || !this.hostOpen) return nothing;
    const p = this.progress();
    return html`<section class="card host">
      <div class="host-top">
        <span class="card-title">${t("host_title")}</span>
        <span class="muted small"
          >${
            testState.remote
              ? translateText("battle_pass_lab.host_note_admin")
              : t("host_note")
          }</span
        >
      </div>
      <div class="host-row">
        <span class="host-label">${t("host_xp")}</span>
        ${[250, 1000, 5000, 25000].map(
          (n) =>
            html`<button class="ghost" @click=${() => this.hostAddXp(n)}>
              +${n.toLocaleString()}
            </button>`,
        )}
      </div>
      ${
        testState.remote
          ? nothing
          : html`<div class="host-row">
              <span class="host-label">${t("host_set_level")}</span>
              <input
                type="number"
                min="1"
                max=${RANKED_MAX_LEVEL}
                .value=${String(this.levelInput)}
                @input=${(e: Event) =>
                  (this.levelInput = Number(
                    (e.target as HTMLInputElement).value,
                  ))}
              />
              <button
                class="ghost"
                @click=${() => this.hostSetLevel(this.levelInput)}
              >
                ${t("host_set")}
              </button>
              <button
                class="ghost"
                ?disabled=${p.level >= RANKED_MAX_LEVEL}
                @click=${() => this.hostSetLevel(RANKED_MAX_LEVEL)}
              >
                ${t("host_max")}
              </button>
            </div>`
      }
      <div class="host-row">
        <button
          class="ghost"
          @click=${(e: Event) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            this.claim(p.claimable(), { x: r.left + r.width / 2, y: r.top });
          }}
        >
          ${t("host_claim_all")}
        </button>
        ${
          testState.remote
            ? nothing
            : html`<button
                class="ghost danger"
                @click=${() => {
                  rankedProgress.reset();
                  void this.updateComplete.then(() => this.scrollToLevel(1));
                }}
              >
                ${t("host_reset")}
              </button>`
        }
      </div>
    </section>`;
  }

  render() {
    return html`<div class="wrap">
      ${this.renderHead()} ${this.renderShared()} ${this.renderHost()}
      ${this.renderSummary()} ${this.renderTrack()}
      <p class="note">${testState.remote ? t("note_live") : t("note")}</p>
      ${
        this.toast
          ? html`<div class="toast-dock">
              <div class="toast ${this.toast.level ? "level" : ""}">
                ${this.toast.text}
              </div>
            </div>`
          : nothing
      }
    </div>`;
  }

  static styles = css`
    ${rarityHostVars}
    ${skinSwatchStyles}
    :host {
      --blue: #0084d1;
      --aqua: #3fa9f5;
      --gold: #facc15;
      --gold-soft: #fde68a;
      --ember: var(--r-epic);
      --card: rgb(255 255 255 / 0.04);
      --line: rgb(255 255 255 / 0.1);
      --muted: rgb(255 255 255 / 0.55);
      --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
      display: block;
      color: #fff;
      font-family: inherit;
    }
    button {
      font: inherit;
    }
    .wrap {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .title {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    h2 {
      margin: 0;
      font-size: 16px;
      font-weight: 900;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .test-pill {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid rgb(250 204 21 / 0.4);
      background: rgb(250 204 21 / 0.08);
      color: #fcd34d;
      font-size: 11px;
      font-weight: 700;
    }
    .head-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .chip {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      height: 32px;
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
      font-size: 13px;
      white-space: nowrap;
      pointer-events: none;
      text-shadow: 0 0 10px rgb(250 204 21 / 0.6);
      animation: float 1.8s var(--ease) forwards;
      z-index: 3;
    }
    .ghost {
      height: 32px;
      min-width: 32px;
      padding: 0 10px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: var(--card);
      color: rgb(255 255 255 / 0.8);
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition:
        background 0.2s var(--ease),
        color 0.2s var(--ease);
    }
    .ghost:hover:not(:disabled) {
      background: rgb(255 255 255 / 0.1);
      color: #fff;
    }
    .ghost:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .host-btn {
      color: #fcd34d;
      border-color: rgb(250 204 21 / 0.35);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .host-btn.on {
      background: rgb(250 204 21 / 0.15);
    }
    .danger {
      color: #fca5a5;
      border-color: rgb(248 113 113 / 0.35);
    }

    /* One track for 1v1 and 2v2 */
    .shared-note {
      margin: 0;
      padding: 8px 12px;
      border-radius: 10px;
      background: rgb(0 0 0 / 0.25);
      border: 1px solid var(--line);
      color: rgb(255 255 255 / 0.75);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-align: center;
    }

    .card {
      padding: 14px 16px;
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
    .muted {
      margin: 0;
      color: var(--muted);
      font-size: 13px;
    }
    .small {
      font-size: 11px;
    }
    .primary {
      padding: 10px 16px;
      border: 0;
      border-radius: 10px;
      background: var(--blue);
      color: #fff;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
      box-shadow: 0 0 15px rgb(0 132 209 / 0.25);
      transition:
        background 0.2s var(--ease),
        transform 0.2s var(--ease);
    }
    .primary:hover:not(:disabled) {
      background: #0a95e8;
      transform: translateY(-1px);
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
      gap: 12px;
    }
    .progress-card,
    .next-card {
      display: flex;
      flex-direction: column;
      gap: 12px;
      justify-content: center;
    }
    .progress-row {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .level-badge {
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 58px;
      height: 58px;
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
      font-size: 22px;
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
      font-size: 17px;
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .xp-text {
      font-size: 12px;
      font-weight: 700;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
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
    .next-item {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 8px 10px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.2);
    }
    .next-item.finale-mini {
      border-color: rgb(250 204 21 / 0.45);
      background: linear-gradient(
        135deg,
        rgb(179 92 255 / 0.18),
        rgb(250 204 21 / 0.08) 60%,
        rgb(0 0 0 / 0.2)
      );
    }
    .next-icon {
      flex-shrink: 0;
      display: grid;
      place-items: center;
      width: 46px;
      height: 46px;
      border-radius: 10px;
      background: rgb(255 255 255 / 0.05);
    }
    .next-text {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      min-width: 0;
    }
    .next-kicker {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .finale-mini .next-kicker {
      color: #fcd34d;
    }
    .next-name {
      font-size: 14px;
      font-weight: 800;
    }
    .rarity-tag {
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      background: rgb(148 163 184 / 0.18);
      color: #cbd5e1;
    }
    .rarity-tag.epic {
      background: linear-gradient(90deg, var(--r-epic-deep), var(--r-epic));
      color: #fff;
    }

    /* Reward icons */
    .ri-caps {
      width: 28px;
      height: 28px;
    }
    .ri-skin {
      display: block;
      width: 40px;
      height: 40px;
      border-radius: 8px;
      overflow: hidden;
      border: 2px solid var(--accent);
    }
    .ri-skin.big {
      width: 58px;
      height: 58px;
      border-radius: 10px;
    }
    .ri-skin.epic {
      border-color: var(--r-epic);
      box-shadow: 0 0 12px rgb(179 92 255 / 0.6);
    }

    /* Reward track */
    .track-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .track-nav {
      display: flex;
      gap: 6px;
    }
    .track-scroller {
      overflow-x: auto;
      scrollbar-width: thin;
      scrollbar-color: rgb(255 255 255 / 0.2) transparent;
      -webkit-mask-image: linear-gradient(
        90deg,
        transparent,
        #000 20px,
        #000 calc(100% - 20px),
        transparent
      );
      mask-image: linear-gradient(
        90deg,
        transparent,
        #000 20px,
        #000 calc(100% - 20px),
        transparent
      );
    }
    .track-row {
      position: relative;
      display: flex;
      align-items: flex-end;
      width: max-content;
      padding: 14px 20px 8px;
    }
    .track-line {
      position: absolute;
      bottom: calc(8px + 20px - 2px);
      left: calc(20px + 42px);
      right: calc(20px + 60px);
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
      gap: 8px;
      flex: 0 0 84px;
      width: 84px;
    }
    .node.last {
      flex-basis: 120px;
      width: 120px;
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
      font-size: 11px;
      font-weight: 800;
    }
    .node.passed .dot span {
      background: var(--gold);
      border-color: var(--gold-soft);
      color: #1a1300;
    }
    .node.current .dot span {
      width: 34px;
      height: 34px;
      font-size: 13px;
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
      width: 76px;
      height: 92px;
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
    .tile.is-skin {
      border-color: rgb(203 213 225 / 0.45);
      background: linear-gradient(
        160deg,
        rgb(148 163 184 / 0.14),
        rgb(0 0 0 / 0.25)
      );
    }
    .tile.locked {
      opacity: 0.5;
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
    /* Level 100: the violet-framed epic finale. */
    .tile.finale {
      width: 112px;
      height: 132px;
      border: 2px solid var(--r-epic);
      background:
        radial-gradient(
          circle at 50% 40%,
          rgb(179 92 255 / 0.35),
          transparent 70%
        ),
        linear-gradient(170deg, #2a0f45, #10061d);
      box-shadow:
        0 0 18px rgb(179 92 255 / 0.45),
        inset 0 0 18px rgb(179 92 255 / 0.35);
      animation: finale-glow 2s ease-in-out infinite;
    }
    .tile.finale.locked {
      opacity: 0.85;
    }
    .tile.finale.claimed {
      opacity: 0.7;
      animation: none;
    }
    .finale-tag {
      position: absolute;
      top: -10px;
      padding: 1px 8px;
      border-radius: 999px;
      background: linear-gradient(
        90deg,
        var(--r-epic-deep),
        var(--r-epic),
        var(--r-epic-deep)
      );
      color: #fff;
      font-size: 9px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .tile-icon {
      display: grid;
      place-items: center;
      min-height: 42px;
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
    .tile.finale .tile-label {
      color: #ffd9c9;
      font-weight: 900;
    }
    .tile-check {
      position: absolute;
      top: 4px;
      right: 6px;
      color: #4ade80;
      font-size: 13px;
      font-weight: 900;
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

    /* Host tools */
    .host {
      display: flex;
      flex-direction: column;
      gap: 10px;
      border-color: rgb(250 204 21 / 0.35);
      background: rgb(250 204 21 / 0.05);
    }
    .host-top {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .host-top .card-title {
      color: #fcd34d;
    }
    .host-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .host-label {
      min-width: 70px;
      font-size: 12px;
      font-weight: 700;
      color: var(--muted);
    }
    .host input {
      width: 72px;
      height: 32px;
      padding: 0 8px;
      border-radius: 8px;
      border: 1px solid var(--line);
      background: rgb(0 0 0 / 0.35);
      color: #fff;
      font: inherit;
      font-size: 13px;
    }

    .note {
      margin: 0;
      color: rgb(255 255 255 / 0.5);
      font-size: 11px;
      line-height: 1.4;
      text-align: center;
    }
    /* Sticks to the bottom of the modal's scroll area, wherever the claim was. */
    .toast-dock {
      position: sticky;
      bottom: 16px;
      z-index: 4;
      height: 0;
    }
    .finale-status {
      text-align: center;
      font-weight: 700;
    }
    .toast {
      position: absolute;
      left: 50%;
      bottom: 0;
      width: max-content;
      max-width: calc(100% - 24px);
      padding: 9px 16px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: #0e1a2e;
      box-shadow: 0 10px 30px rgb(0 0 0 / 0.5);
      font-size: 13px;
      font-weight: 700;
      text-align: center;
      transform: translateX(-50%);
      animation: toast-in 0.35s var(--ease);
    }
    .toast.level {
      border-color: rgb(250 204 21 / 0.7);
      color: #fde68a;
    }

    @keyframes ready {
      50% {
        box-shadow: 0 0 22px rgb(250 204 21 / 0.45);
      }
    }
    @keyframes finale-glow {
      50% {
        border-color: var(--r-epic-light);
        box-shadow:
          0 0 30px rgb(179 92 255 / 0.7),
          inset 0 0 24px rgb(179 92 255 / 0.5);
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
    @keyframes toast-in {
      from {
        opacity: 0;
        transform: translate(-50%, 8px);
      }
    }

    @media (max-width: 640px) {
      .summary {
        grid-template-columns: 1fr;
      }
      .track-nav .ghost {
        padding: 0 8px;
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

declare global {
  interface HTMLElementTagNameMap {
    "ranked-progression": RankedProgression;
  }
}
