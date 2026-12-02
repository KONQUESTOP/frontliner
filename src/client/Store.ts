// The Frontliner store: one page, today's rotation of six skins.
//
// Every UTC day the edge offers the same six skins to everyone (3 commons,
// 2 rares, and the epic or the legendary: packages/shared/src/FrontlinerStore.ts),
// each for Plutonium, two of the commons and one of the rares also for CAPS.
// The edge is the authority for the rotation, the prices, ownership and the
// balance (edge/src/core/economy/store.ts); this page shows them and asks it
// to buy. Nothing here is sold for real money: Plutonium is earned on the
// battle pass, the ranked track and in tournaments, and the page says how.
//
// Without FRONTLINER_API (a dev build), the page previews the rotation the
// public default seed gives and cannot buy.

import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import type {
  StoreRotationResponse,
  Wallet,
} from "@openfront/shared/FrontlinerApiSchemas";
import { ApiErrorCode } from "@openfront/shared/FrontlinerApiSchemas";
import {
  skinIdFromFlare,
  type SkinRarity,
} from "@openfront/shared/FrontlinerCatalog";
import {
  RANKED_MAX_LEVEL,
  RANKED_PLUTONIUM,
  RANKED_PLUTONIUM_EVERY,
  passPlutonium,
  seasonPlutonium,
  BP_MAX_LEVEL,
  PASS_LEGENDARY_LEVEL,
} from "@openfront/shared/FrontlinerRewards";
import {
  DEFAULT_STORE_ROTATION_SEED,
  STORE_CAPS_PRICES,
  STORE_PRICES,
  type StoreCurrency,
  type StoreOffer,
  storeDay,
  storeRotation,
} from "@openfront/shared/FrontlinerStore";
import type { TemplateResult } from "lit";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import "./AdRewardButton";
import { fetchUserMeUncached, invalidateUserMe } from "./Api";
import { rarityColor } from "./battlepass/Rarity";
import { skinSwatch } from "./battlepass/SkinSwatch";
import { BaseModal } from "./components/BaseModal";
import "./components/CapIcon";
import "./components/PlutoniumIcon";
import { pageHead } from "./components/page/PageKit";
import {
  fetchStoreRotation,
  isFrontlinerApi,
  purchaseStoreSkin,
} from "./FrontlinerApi";
import { RolloverGate, sameOffers } from "./StoreRollover";
import { lastUserMeResponse } from "./UserMeBroadcast";
import { translateText } from "./Utils";

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`frontliner_store.${key}`, params);

const rarityName = (r: SkinRarity) =>
  translateText(`battle_pass_lab.rarity_${r}`);
const skinName = (id: string) => translateText(`battle_pass_lab.skins.${id}`);
const currencyName = (c: StoreCurrency) => t(`currency_${c}`);
const fmt = (n: number) => n.toLocaleString();

/** "5h 04m 09s" / "4m 09s" / "9s" until `ms` from now. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
  if (m > 0) return `${m}m ${pad(s)}s`;
  return `${s}s`;
}

/** The error code of a refused purchase, as the line the card shows. */
function purchaseError(code: string, currency: StoreCurrency): string {
  switch (code) {
    case ApiErrorCode.NotInRotation:
      return t("err_not_in_rotation");
    case ApiErrorCode.PriceMismatch:
      return t("err_price");
    case ApiErrorCode.AlreadyOwned:
      return t("err_owned");
    case ApiErrorCode.InsufficientBalance:
      return t("err_balance", { currency: currencyName(currency) });
    case ApiErrorCode.DailyLimit:
      return t("err_daily");
    case ApiErrorCode.RateLimited:
      return t("err_rate_limited");
    case "signed_out":
    case ApiErrorCode.Unauthorized:
      return t("sign_in_hint");
    default:
      return t("err_generic");
  }
}

type Pending = { skinId: string; currency: StoreCurrency };

@customElement("store-modal")
export class StoreModal extends BaseModal {
  protected routerName = "store";

  @state() private userMe: UserMeResponse | false = false;
  @state() private rotation: StoreRotationResponse | null = null;
  @state() private loadState: "idle" | "loading" | "failed" = "idle";
  /** The offer whose purchase is being confirmed. */
  @state() private confirming: Pending | null = null;
  /** The purchase in flight (its requestId is reused on a retry). */
  @state() private buying: (Pending & { requestId: string }) | null = null;
  @state() private cardError: { skinId: string; message: string } | null = null;
  @state() private statusMessage = "";
  /** Bought on this page since the last /users/@me read. */
  @state() private boughtHere = new Set<string>();
  /** The wallet a purchase returned, newer than /users/@me's. */
  @state() private wallet: Wallet | null = null;
  @state() private now = Date.now();

  private ticker: ReturnType<typeof setInterval> | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private loadGeneration = 0;
  /** The rotation fetch in flight, if any: callers join it. */
  private rotationFetch: Promise<void> | null = null;
  /** When the ticker refetches an ended rotation (one at a time, backing off). */
  private rollover = new RolloverGate();

  protected modalConfig() {
    return { showScrollToTop: true };
  }

  private onUserMeEvent = (event: Event) => {
    this.userMe = (event as CustomEvent<UserMeResponse | false>).detail;
    this.wallet = null;
  };

  connectedCallback() {
    super.connectedCallback();
    // Loaded after Main's broadcast: start from the last one.
    this.userMe = lastUserMeResponse()?.response ?? false;
    document.addEventListener("userMeResponse", this.onUserMeEvent);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMeEvent);
    this.stopTicker();
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
  }

  // ---- State -------------------------------------------------------------

  private sandbox(): boolean {
    return !isFrontlinerApi();
  }

  private signedIn(): boolean {
    return this.userMe !== false;
  }

  private balance(currency: StoreCurrency): number {
    if (this.wallet) {
      return currency === "caps" ? this.wallet.caps : this.wallet.plutonium;
    }
    if (this.userMe === false) return 0;
    const c = this.userMe.player.currency;
    if (!c) return 0;
    return Number(currency === "caps" ? c.soft : c.hard) || 0;
  }

  private owns(skinId: string): boolean {
    if (this.boughtHere.has(skinId)) return true;
    if (this.userMe === false) return false;
    const flares = this.userMe.player.flares ?? [];
    return (
      flares.includes("skin:*") ||
      flares.some((f) => skinIdFromFlare(f) === skinId)
    );
  }

  /**
   * Today's rotation; a preview from the public seed in a dev build. A call
   * while a fetch is in flight joins it.
   */
  private loadRotation(): Promise<void> {
    if (this.rotationFetch === null) {
      this.rollover.started();
      this.rotationFetch = this.fetchRotation()
        .then((endsAt) => this.rollover.finished(endsAt, Date.now()))
        .finally(() => {
          this.rotationFetch = null;
        });
    }
    return this.rotationFetch;
  }

  /** The answered rotation's end, or null when the fetch failed (or was superseded). */
  private async fetchRotation(): Promise<number | null> {
    const generation = ++this.loadGeneration;
    if (this.sandbox()) {
      const r = storeRotation(
        storeDay(Date.now()),
        DEFAULT_STORE_ROTATION_SEED,
      );
      this.applyRotation({ ...r, offers: r.offers.map((o) => ({ ...o })) });
      this.loadState = "idle";
      return r.endsAt;
    }
    if (this.rotation === null) this.loadState = "loading";
    const res = await fetchStoreRotation();
    if (generation !== this.loadGeneration) return null;
    if (res.ok) {
      this.applyRotation(res.data);
      this.loadState = "idle";
      return res.data.endsAt;
    }
    if (this.rotation === null) this.loadState = "failed";
    return null;
  }

  /**
   * Shows a rotation. An open confirm survives a refetch that changed
   * nothing; it closes when the offers or their prices changed.
   */
  private applyRotation(next: StoreRotationResponse): void {
    if (!sameOffers(this.rotation, next)) this.confirming = null;
    this.rotation = next;
  }

  /** Ownership and balance, read fresh (crates and claims change them). */
  private async refreshUserMe(): Promise<void> {
    if (this.sandbox() || this.userMe === false) return;
    const me = await fetchUserMeUncached();
    if (me === false || !this.isModalOpen) return;
    this.userMe = me;
    this.wallet = null;
    this.boughtHere = new Set();
  }

  private startTicker(): void {
    this.stopTicker();
    this.now = Date.now();
    this.ticker = setInterval(() => {
      this.now = Date.now();
      // The day rolled over: fetch the new rotation (the edge's cache lasts
      // at most until the rotation ends, so it is normally the new one). One
      // fetch at a time, backing off while the answer is still the old day.
      if (this.rollover.due(this.rotation?.endsAt ?? null, this.now))
        void this.loadRotation();
    }, 1000);
  }

  private stopTicker(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
  }

  // ---- Actions -----------------------------------------------------------

  private ask(offer: StoreOffer, currency: StoreCurrency): void {
    this.cardError = null;
    this.confirming = { skinId: offer.skinId, currency };
  }

  private async buy(offer: StoreOffer, currency: StoreCurrency) {
    const price = currency === "caps" ? offer.caps : offer.plutonium;
    if (price === null || this.buying !== null) return;
    // A retry of the same offer and currency keeps its requestId, so a
    // purchase whose answer was lost is never charged twice.
    const requestId =
      this.buying === null &&
      this.lastAttempt?.skinId === offer.skinId &&
      this.lastAttempt.currency === currency
        ? this.lastAttempt.requestId
        : crypto.randomUUID();
    this.buying = { skinId: offer.skinId, currency, requestId };
    this.lastAttempt = this.buying;
    const res = await purchaseStoreSkin({
      skinId: offer.skinId,
      currency,
      price,
      requestId,
    });
    this.buying = null;
    this.confirming = null;
    if (res.ok) {
      this.lastAttempt = null;
      this.wallet = res.data.wallet;
      this.boughtHere = new Set([...this.boughtHere, offer.skinId]);
      this.showMessage(t("bought", { name: skinName(offer.skinId) }));
      // Everyone else's copy (the Inventory, the header) is stale now.
      invalidateUserMe();
      void this.refreshUserMe().then(() => {
        // Keep the card owned even if the read raced the purchase.
        if (!this.owns(offer.skinId))
          this.boughtHere = new Set([...this.boughtHere, offer.skinId]);
      });
      return;
    }
    // A definite refusal: the next try is a new request. A network failure
    // keeps lastAttempt so the retry reuses its id.
    if (res.code !== "network") this.lastAttempt = null;
    this.cardError = {
      skinId: offer.skinId,
      message:
        res.code === "network"
          ? t("err_network")
          : purchaseError(res.code, currency),
    };
    // The card's offer is out of date: show the server's rotation and prices.
    if (
      res.code === ApiErrorCode.NotInRotation ||
      res.code === ApiErrorCode.PriceMismatch
    )
      void this.loadRotation();
    if (
      res.code === ApiErrorCode.AlreadyOwned ||
      res.code === ApiErrorCode.InsufficientBalance
    )
      void this.refreshUserMe();
  }

  private lastAttempt: (Pending & { requestId: string }) | null = null;

  private showMessage(message: string) {
    this.statusMessage = message;
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.statusMessage = "";
    }, 3500);
  }

  // ---- Rendering ---------------------------------------------------------

  private renderBalance(): TemplateResult | typeof nothing {
    if (!this.signedIn() || this.sandbox()) return nothing;
    return html`<div
      data-store-balance
      class="flex h-9 items-center gap-4 rounded-full border border-white/12 bg-[rgb(8_18_34/0.72)] px-4 backdrop-blur-md text-sm font-bold tabular-nums"
    >
      <span
        class="flex items-center gap-1.5 text-green-400"
        title=${t("plutonium_title")}
        ><plutonium-icon .size=${16}></plutonium-icon
        ><span data-store-balance-plutonium
          >${fmt(this.balance("plutonium"))}</span
        ></span
      >
      <span
        class="flex items-center gap-1.5 text-amber-500"
        title=${t("currency_caps")}
        ><cap-icon .size=${18}></cap-icon
        ><span data-store-balance-caps>${fmt(this.balance("caps"))}</span></span
      >
    </div>`;
  }

  protected renderHeaderSlot() {
    return html`<div class="relative flex shrink-0 flex-col">
      ${pageHead({
        title: t("title"),
        onBack: () => this.close(),
        backLabel: translateText("common.back"),
        actions: html`<div class="flex items-center gap-3">
          <ad-reward-button kind="caps"></ad-reward-button
          >${this.renderBalance()}
        </div>`,
      })}
      <p
        data-store-status
        role="status"
        aria-live="polite"
        class="pointer-events-none fixed inset-x-0 bottom-6 z-[10000] mx-auto w-max max-w-[calc(100vw-32px)] rounded-full border border-emerald-400/50 bg-slate-950/95 px-4 py-2 text-center text-sm font-semibold text-white transition-opacity duration-200 ${
          this.statusMessage === "" ? "opacity-0" : "opacity-100"
        }"
      >
        ${this.statusMessage}
      </p>
    </div>`;
  }

  private renderPriceButton(
    offer: StoreOffer,
    currency: StoreCurrency,
  ): TemplateResult | typeof nothing {
    const price = currency === "caps" ? offer.caps : offer.plutonium;
    if (price === null) return nothing;
    const canBuy = this.signedIn() && !this.sandbox();
    const short = canBuy ? Math.max(0, price - this.balance(currency)) : 0;
    const disabled = !canBuy || short > 0 || this.buying !== null;
    const name = skinName(offer.skinId);
    const plutonium = currency === "plutonium";
    return html`<button
      type="button"
      data-store-buy=${`${offer.skinId}:${currency}`}
      aria-label=${t("buy_aria", {
        name,
        amount: fmt(price),
        currency: currencyName(currency),
      })}
      ?disabled=${disabled}
      title=${short > 0 ? t("need_more", { amount: fmt(short), currency: currencyName(currency) }) : ""}
      class="flex h-9 w-full items-center justify-center gap-2 rounded-xl px-2 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed ${
        plutonium
          ? "border border-emerald-400/50 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25 disabled:border-emerald-400/20 disabled:bg-transparent disabled:text-emerald-100/60"
          : "border border-amber-400/40 bg-transparent text-amber-200 hover:bg-amber-500/10 disabled:border-amber-400/15 disabled:text-amber-100/55"
      }"
      @click=${() => this.ask(offer, currency)}
    >
      ${
        plutonium
          ? html`<plutonium-icon .size=${16}></plutonium-icon>`
          : html`<cap-icon .size=${18}></cap-icon>`
      }
      <span class="tabular-nums"
        >${fmt(price)}
        <span class="font-semibold">${currencyName(currency)}</span></span
      >
    </button>`;
  }

  private renderConfirm(offer: StoreOffer, p: Pending): TemplateResult {
    const price = (p.currency === "caps" ? offer.caps : offer.plutonium) ?? 0;
    const left = this.balance(p.currency) - price;
    const busy = this.buying?.skinId === offer.skinId;
    return html`<div
      data-store-confirm=${offer.skinId}
      class="flex flex-col gap-2 rounded-xl border border-white/15 bg-black/30 p-2.5"
    >
      <p class="text-xs leading-snug text-white/80">
        ${t("confirm", {
          name: skinName(offer.skinId),
          amount: fmt(price),
          currency: currencyName(p.currency),
        })}
        <span class="text-white/50"
          >${t("confirm_left", {
            left: fmt(Math.max(0, left)),
            currency: currencyName(p.currency),
          })}</span
        >
      </p>
      <div class="flex gap-2">
        <button
          type="button"
          data-store-confirm-yes
          ?disabled=${busy}
          class="pg-btn pg-btn--primary pg-btn--sm flex-1"
          @click=${() => this.buy(offer, p.currency)}
        >
          ${busy ? t("buying") : t("confirm_yes")}
        </button>
        <button
          type="button"
          data-store-confirm-no
          ?disabled=${busy}
          class="pg-btn pg-btn--sm flex-1"
          @click=${() => (this.confirming = null)}
        >
          ${t("confirm_cancel")}
        </button>
      </div>
    </div>`;
  }

  private renderOffer(offer: StoreOffer): TemplateResult {
    const color = rarityColor(offer.rarity);
    const owned = this.owns(offer.skinId);
    const confirming =
      this.confirming?.skinId === offer.skinId ? this.confirming : null;
    const error =
      this.cardError?.skinId === offer.skinId ? this.cardError.message : null;
    const top = offer.rarity === "epic" || offer.rarity === "legendary";
    return html`<article
      data-store-offer=${offer.skinId}
      data-rarity=${offer.rarity}
      data-state=${owned ? "owned" : "for-sale"}
      class="relative flex min-w-0 flex-col gap-2 overflow-hidden rounded-2xl border border-[var(--pg-edge)] bg-[rgb(14_28_50/0.5)] p-2.5 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_14px_30px_-18px_rgb(0_0_0/0.7)] transition-[border-color,box-shadow] hover:border-[var(--pg-edge-2)] hover:shadow-[inset_0_1px_0_rgb(255_255_255/0.08),0_0_24px_-8px_var(--pg-glow)]"
    >
      <span
        class="absolute inset-x-6 top-0 h-0.5 rounded-full"
        style="background:${color};opacity:${owned ? 0.4 : top ? 1 : 0.75}"
        aria-hidden="true"
      ></span>
      <div class="relative aspect-square overflow-hidden rounded-xl">
        ${skinSwatch(offer.skinId, { scale: 384 })}
        ${
          owned
            ? html`<span
                data-store-owned
                class="pg-chip absolute right-2 top-2 border-emerald-300/50! bg-[rgb(6_24_18/0.85)]! text-emerald-200!"
                ><svg
                  viewBox="0 0 24 24"
                  class="size-3"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.4"
                  aria-hidden="true"
                >
                  <path d="M5 12.5l4.5 4.5L19 7.5" /></svg
                >${t("owned")}</span
              >`
            : nothing
        }
      </div>
      <div class="flex min-w-0 items-baseline justify-between gap-2 px-0.5">
        <p
          class="truncate text-sm font-semibold text-white"
          title=${skinName(offer.skinId)}
        >
          ${skinName(offer.skinId)}
        </p>
        <span
          class="shrink-0 text-[10px] font-bold uppercase tracking-[0.1em]"
          style="color:${color}"
          >${rarityName(offer.rarity)}</span
        >
      </div>
      ${
        owned
          ? html`<button
              type="button"
              class="pg-btn w-full"
              @click=${() => window.showPage?.("page-inventory")}
            >
              ${t("open_inventory")}
            </button>`
          : confirming
            ? this.renderConfirm(offer, confirming)
            : html`<div class="flex flex-col gap-1.5">
                ${this.renderPriceButton(offer, "plutonium")}
                ${this.renderPriceButton(offer, "caps")}
                ${
                  offer.caps === null
                    ? html`<p
                        class="text-center text-[11px] leading-4 text-white/40"
                      >
                        ${t("plutonium_only")}
                      </p>`
                    : nothing
                }
              </div>`
      }
      ${
        error
          ? html`<p
              data-store-error
              role="alert"
              class="rounded-lg border border-red-400/40 bg-red-500/10 px-2 py-1 text-xs leading-snug text-red-200"
            >
              ${error}
            </p>`
          : nothing
      }
    </article>`;
  }

  private renderRotation(): TemplateResult {
    const r = this.rotation;
    if (r === null) {
      if (this.loadState === "failed") {
        return html`<div data-store-failed class="pg-empty">
          <p class="pg-empty__title">${t("load_failed")}</p>
          <button
            type="button"
            class="pg-btn pg-btn--primary mt-2"
            @click=${() => void this.loadRotation()}
          >
            ${t("retry")}
          </button>
        </div>`;
      }
      return html`<div
        data-store-loading
        class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6"
      >
        ${Array.from(
          { length: 6 },
          () =>
            html`<div
              class="aspect-[3/4] animate-pulse rounded-2xl border border-white/5 bg-white/[0.04]"
            ></div>`,
        )}
      </div>`;
    }
    const left = r.endsAt - this.now;
    return html`<section data-store-rotation class="flex flex-col gap-3">
      <div
        class="flex flex-wrap items-end justify-between gap-2 border-b border-white/10 pb-2"
      >
        <div>
          <h2 class="pg-section-title">${t("daily_title")}</h2>
          <p class="mt-1 text-xs text-white/50">${t("daily_sub")}</p>
        </div>
        <p data-store-countdown class="pg-chip pg-chip--accent pg-num">
          ${
            left > 0
              ? t("refresh_in", { time: formatCountdown(left) })
              : t("refreshing")
          }
        </p>
      </div>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        ${r.offers.map((o) => this.renderOffer(o))}
      </div>
    </section>`;
  }

  private renderEarn(): TemplateResult {
    const levels = (track: "free" | "premium") => {
      let n = 0;
      for (let l = 1; l <= BP_MAX_LEVEL; l++)
        if (passPlutonium(track, l) > 0) n++;
      return n;
    };
    // Everything one season can pay: both pass rows and the whole ranked track.
    const seasonTotal =
      seasonPlutonium("free") +
      seasonPlutonium("premium") +
      RANKED_PLUTONIUM * Math.floor(RANKED_MAX_LEVEL / RANKED_PLUTONIUM_EVERY);
    const row = (text: string) =>
      html`<li class="flex items-start gap-2">
        <plutonium-icon class="mt-0.5 shrink-0" .size=${12}></plutonium-icon
        ><span>${text}</span>
      </li>`;
    return html`<section
      data-store-earn
      class="pg-panel grid text-sm text-white/75 sm:grid-cols-2 [&>div]:p-4 sm:[&>div+div]:border-l [&>div+div]:border-white/10 max-sm:[&>div+div]:border-t"
    >
      <div class="flex flex-col gap-2">
        <h3 class="pg-section-title text-emerald-300!">${t("earn_title")}</h3>
        <p class="text-xs text-white/55">${t("earn_body")}</p>
        <ul class="flex flex-col gap-1.5 text-xs">
          ${row(
            t("earn_free", {
              amount: seasonPlutonium("free"),
              levels: levels("free"),
            }),
          )}
          ${row(
            t("earn_premium", {
              amount: seasonPlutonium("premium"),
              levels: levels("premium"),
            }),
          )}
          ${row(
            t("earn_ranked", {
              amount: RANKED_PLUTONIUM,
              every: RANKED_PLUTONIUM_EVERY,
            }),
          )}
          ${row(t("earn_tournaments"))}
        </ul>
        ${
          seasonTotal < STORE_PRICES.legendary
            ? html`<p data-store-earn-goal class="text-xs text-white/55">
                ${t("earn_legendary_goal", {
                  total: fmt(seasonTotal),
                  price: fmt(STORE_PRICES.legendary),
                  level: PASS_LEGENDARY_LEVEL,
                })}
              </p>`
            : nothing
        }
      </div>
      <div class="flex flex-col gap-2">
        <h3 class="pg-section-title">${t("prices_title")}</h3>
        <ul class="grid grid-cols-2 gap-1.5 text-xs">
          ${(["common", "rare", "epic", "legendary"] as const).map(
            (r) =>
              html`<li
                class="flex items-center justify-between gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1"
              >
                <span style="color:${rarityColor(r)}" class="font-bold"
                  >${rarityName(r)}</span
                >
                <span class="flex items-center gap-1 tabular-nums"
                  ><plutonium-icon .size=${11}></plutonium-icon
                  >${fmt(STORE_PRICES[r])}</span
                >
              </li>`,
          )}
        </ul>
        <p class="text-xs text-white/55">
          ${t("caps_line", {
            common: fmt(STORE_CAPS_PRICES.common),
            rare: fmt(STORE_CAPS_PRICES.rare),
          })}
        </p>
      </div>
    </section>`;
  }

  protected renderBody(): TemplateResult {
    if (!this.isModalOpen) return html``;
    const notice = this.sandbox()
      ? t("sandbox_hint")
      : !this.signedIn()
        ? t("sign_in_hint")
        : null;
    return html`<div data-store-body class="pg-page flex flex-col gap-6">
      ${
        notice
          ? html`<p
              data-store-notice
              class="pg-panel flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm text-white/70"
            >
              <span>${notice}</span>
              ${
                !this.sandbox()
                  ? html`<button
                      type="button"
                      class="pg-btn pg-btn--primary pg-btn--sm"
                      @click=${() => window.showPage?.("page-account")}
                    >
                      ${translateText("main.sign_in")}
                    </button>`
                  : nothing
              }
            </p>`
          : nothing
      }
      ${this.renderRotation()} ${this.renderEarn()}
    </div>`;
  }

  // ---- Lifecycle -----------------------------------------------------------

  protected onOpen(): void {
    this.userMe = lastUserMeResponse()?.response ?? this.userMe;
    this.confirming = null;
    this.cardError = null;
    this.startTicker();
    // Refetched on every open: the day may have rolled over.
    void this.loadRotation();
    void this.refreshUserMe();
  }

  protected onClose(): void {
    this.stopTicker();
    this.confirming = null;
    this.cardError = null;
    this.statusMessage = "";
  }

  public async refresh() {
    this.requestUpdate();
  }
}
