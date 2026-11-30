// "Watch an ad" for CAPS or battle pass XP, inside CrazyGames only. The
// player chooses to watch; nothing else in Frontliner plays an ad (owner's
// rule, 2026-11-30). The reward is granted by the edge after the ad finishes
// (edge/src/core/economy/adRewards.ts), bounded per day there.
//
// Own shadow DOM and styles: it is placed in the store (light DOM, Tailwind)
// and in the battle pass (shadow DOM with its own styles).

import {
  AD_REWARD_COOLDOWN_MS,
  AD_REWARDS,
  type AdRewardKind,
} from "@openfront/shared/FrontlinerAdRewards";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { getApiBase } from "./Api";
import { userAuth } from "./Auth";
import { broadcastFreshUserMe } from "./Cosmetics";
import { gamePortal } from "./GamePortal";
import { translateText } from "./Utils";

/** Shared by every button: the server's cooldown and daily limits, mirrored. */
let lastGrantAt = 0;
const exhaustedOn: Partial<Record<AdRewardKind, number>> = {};
const utcDay = (ms: number) => Math.floor(ms / 86_400_000);

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`ad_reward.${key}`, params);

/** Game sound off while an ad plays (CrazyGames requires it). */
async function muteGame(muted: boolean): Promise<void> {
  try {
    const { Howler } = await import("howler");
    Howler.mute(muted);
  } catch {
    // No audio engine loaded: nothing to mute.
  }
}

@customElement("ad-reward-button")
export class AdRewardButton extends LitElement {
  @property() kind: AdRewardKind = "caps";

  @state() private busy = false;
  @state() private message: { text: string; good: boolean } | null = null;

  static styles = css`
    :host {
      display: inline-flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }
    button {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-radius: 10px;
      border: 1px solid rgba(250, 204, 21, 0.55);
      background: linear-gradient(
        180deg,
        rgba(250, 204, 21, 0.22),
        rgba(250, 204, 21, 0.08)
      );
      color: #fde68a;
      font:
        700 13px/1 Inter,
        Arial,
        sans-serif;
      letter-spacing: 0.02em;
      cursor: pointer;
      transition:
        transform 0.12s ease,
        background 0.12s ease;
    }
    button:hover:not([disabled]) {
      background: linear-gradient(
        180deg,
        rgba(250, 204, 21, 0.32),
        rgba(250, 204, 21, 0.12)
      );
    }
    button:active:not([disabled]) {
      transform: scale(0.97);
    }
    button[disabled] {
      opacity: 0.6;
      cursor: default;
    }
    .play {
      width: 0;
      height: 0;
      border-left: 8px solid currentColor;
      border-top: 5px solid transparent;
      border-bottom: 5px solid transparent;
    }
    .msg {
      font:
        600 12px/1.3 Inter,
        Arial,
        sans-serif;
      color: rgba(255, 255, 255, 0.7);
    }
    .msg.good {
      color: #86efac;
    }
  `;

  render() {
    if (gamePortal.name() !== "crazygames") return nothing;
    const { amount } = AD_REWARDS[this.kind];
    return html`<button
        type="button"
        data-ad-reward=${this.kind}
        ?disabled=${this.busy}
        @click=${() => void this.watch()}
      >
        <span class="play" aria-hidden="true"></span>
        ${
          this.busy
            ? t("playing")
            : t(this.kind === "caps" ? "watch_caps" : "watch_bp", { amount })
        }
      </button>
      ${
        this.message
          ? html`<span
              class="msg ${this.message.good ? "good" : ""}"
              role="status"
              aria-live="polite"
              >${this.message.text}</span
            >`
          : nothing
      }`;
  }

  private async watch(): Promise<void> {
    if (this.busy) return;
    this.message = null;
    // Mirror the server's limits so nobody sits through an ad for nothing.
    if (exhaustedOn[this.kind] === utcDay(Date.now())) {
      this.message = { text: t("daily_limit"), good: false };
      return;
    }
    if (Date.now() - lastGrantAt < AD_REWARD_COOLDOWN_MS) {
      this.message = { text: t("cooldown"), good: false };
      return;
    }
    const auth = await userAuth();
    if (auth === false) {
      // Rewards are saved to an account: CrazyGames' sign-in first.
      void gamePortal.showAuthPrompt();
      this.message = { text: t("sign_in"), good: false };
      return;
    }
    this.busy = true;
    try {
      const watched = await gamePortal.requestRewardedAd({
        onStart: () => void muteGame(true),
      });
      void muteGame(false);
      if (!watched) {
        this.message = { text: t("no_ad"), good: false };
        return;
      }
      const fresh = await userAuth();
      if (fresh === false) return;
      const res = await fetch(`${getApiBase()}/ads/reward`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${fresh.jwt}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind: this.kind }),
      });
      if (res.ok) {
        const { amount, left } = (await res.json()) as {
          amount: number;
          left: number;
        };
        lastGrantAt = Date.now();
        if (left <= 0) exhaustedOn[this.kind] = utcDay(Date.now());
        this.message = {
          text: t(this.kind === "caps" ? "got_caps" : "got_bp", { amount }),
          good: true,
        };
        await broadcastFreshUserMe().catch(() => false);
        this.dispatchEvent(
          new CustomEvent("ad-reward-granted", {
            detail: { kind: this.kind, amount },
            bubbles: true,
            composed: true,
          }),
        );
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (body.code === "daily_limit") {
        exhaustedOn[this.kind] = utcDay(Date.now());
      }
      if (body.code === "cooldown") lastGrantAt = Date.now();
      this.message = {
        text:
          body.code === "daily_limit"
            ? t("daily_limit")
            : body.code === "cooldown"
              ? t("cooldown")
              : t("failed"),
        good: false,
      };
    } catch {
      void muteGame(false);
      this.message = { text: t("failed"), good: false };
    } finally {
      this.busy = false;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ad-reward-button": AdRewardButton;
  }
}
