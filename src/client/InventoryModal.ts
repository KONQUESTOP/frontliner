import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  catalogSkin,
  FRONTLINER_SKINS,
  SKIN_RARITIES,
  type SkinRarity,
} from "@openfront/shared/FrontlinerCatalog";
import {
  type CatalogExtra,
  type ExtraKind,
  extraFlare,
  extrasOfKind,
  extraUnlocked,
} from "@openfront/shared/FrontlinerCosmetics";
import { RANKED_COMMON_SKINS } from "@openfront/shared/FrontlinerRewards";
import { isStoreSkin } from "@openfront/shared/FrontlinerStore";
import type { TemplateResult } from "lit";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { fetchUserMeUncached } from "./Api";
import { lockedFilter, rarityColor } from "./battlepass/Rarity";
import { skinSwatch } from "./battlepass/SkinSwatch";
import { TEST_STATE_CHANGED, testState } from "./battlepass/TestState";
import "./components/baseComponents/Button";
import { BaseModal } from "./components/BaseModal";
import { modalHeader } from "./components/ui/ModalHeader";
import { isFrontlinerApi } from "./FrontlinerFlag";
import { lastUserMeResponse } from "./UserMeBroadcast";
import {
  CROWN_KEY,
  FLAG_KEY,
  PATTERN_KEY,
  USER_SETTINGS_CHANGED_EVENT,
  UserSettings,
} from "./UserSettings";
import { translateText } from "./Utils";

// The Inventory: one calm page. Four tabs (Skins, Flags, Crowns, Effects);
// each lists every Frontliner item grouped Common, Rare, Epic, Legendary.
// Unlocked items are in full colour with an Equip button; locked ones are
// greyed with a padlock and one short line saying how to get them. Nothing
// is for sale here and there are no loadouts.
//
// Ownership: with the API, the account's flares from /users/@me (the edge
// derives flag/crown/effect flares from progress, FrontlinerCosmetics.ts).
// In a dev build without the API, the Battle pass sandbox (TestState): its
// owned skins and its pass level.

type Tab = "skins" | "flags" | "crowns" | "effects";
const TABS: readonly Tab[] = ["skins", "flags", "crowns", "effects"];
const TAB_KIND: Record<Exclude<Tab, "skins">, ExtraKind> = {
  flags: "flag",
  crowns: "crown",
  effects: "effect",
};

/** Effects are inventory-only for now: the choice stays on this device. */
const EFFECT_KEY = "frontliner.effect";

function readEffect(): string | null {
  try {
    return localStorage.getItem(EFFECT_KEY);
  } catch {
    return null;
  }
}

function writeEffect(id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(EFFECT_KEY);
    else localStorage.setItem(EFFECT_KEY, id);
  } catch {
    // Storage blocked: the choice just isn't kept.
  }
}

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`inventory.${key}`, params);

/** One card: an item of any kind, or the "None" choice of a tab. */
interface Card {
  key: string;
  name: string;
  rarity: SkinRarity;
  unlocked: boolean;
  equipped: boolean;
  /** How to get it (shown when locked), one short line per way. */
  source: string[];
  /** The preview; `locked` dims it (the skin swatch does its own dimming). */
  art: (locked: boolean) => TemplateResult;
  /** The art draws its own padlock when locked (the skin swatch does). */
  ownLock?: boolean;
  equip: () => void;
}

/** Every way to get a skin, one short entry each. */
export function skinSources(id: string): string[] {
  const s = catalogSkin(id);
  if (!s) return [];
  const store = isStoreSkin(id) ? [t("src_store")] : [];
  if (s.rarity === "legendary")
    return [
      t("src_pass_level", { level: 100 }),
      t("src_rare_crate_bonus"),
      ...store,
    ];
  if (s.rarity === "epic")
    return [
      t("src_ranked_level", { level: 100 }),
      t("src_common_crate_bonus"),
      ...store,
    ];
  const parts: string[] = [];
  if (s.cratePool === "common") parts.push(t("src_common_crate"));
  if (s.cratePool === "rare") parts.push(t("src_rare_crate"));
  const rankedIndex = (RANKED_COMMON_SKINS as readonly string[]).indexOf(id);
  if (rankedIndex >= 0)
    parts.push(t("src_ranked_level", { level: (rankedIndex + 1) * 10 }));
  return [...parts, ...store];
}

/** How a skin is obtained, in one short line. */
export function skinSourceLine(id: string): string {
  return skinSources(id).join(" · ");
}

/** How a prototype flag, crown or effect is obtained, in one short line. */
export function extraSourceLine(e: CatalogExtra): string {
  const s = e.source;
  switch (s.type) {
    case "free":
      return t("src_free");
    case "pass":
      return s.premium
        ? t("src_pass_level", { level: s.level })
        : t("src_free_pass_level", { level: s.level });
    case "ranked":
      return t("src_ranked_level", { level: s.level });
    case "soon":
      return t("src_soon");
  }
}

const LOCK_ICON = html`<svg
  viewBox="0 0 16 16"
  width="12"
  height="12"
  aria-hidden="true"
>
  <path
    d="M4.5 7V5.2a3.5 3.5 0 0 1 7 0V7"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
  />
  <rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="currentColor" />
</svg>`;

@customElement("inventory-modal")
export class InventoryModal extends BaseModal {
  protected routerName = "inventory";

  private userSettings = new UserSettings();
  @state() private userMe: UserMeResponse | false = false;
  @state() private statusMessage = "";
  private statusTimer: ReturnType<typeof setTimeout> | null = null;

  protected modalConfig() {
    return {
      showScrollToTop: true,
      hideTabs: true,
      tabs: TABS.map((key) => ({ key, label: t(`tab_${key}`) })),
    };
  }

  private rerender = () => this.requestUpdate();

  private onUserMe = (event: Event) => {
    this.userMe = (event as CustomEvent<UserMeResponse | false>).detail;
  };

  connectedCallback() {
    super.connectedCallback();
    // Loaded after Main's broadcast: start from the last one.
    this.userMe = lastUserMeResponse()?.response ?? false;
    document.addEventListener("userMeResponse", this.onUserMe);
    testState.addEventListener(TEST_STATE_CHANGED, this.rerender);
    for (const key of [PATTERN_KEY, FLAG_KEY, CROWN_KEY]) {
      window.addEventListener(
        `${USER_SETTINGS_CHANGED_EVENT}:${key}`,
        this.rerender,
      );
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    testState.removeEventListener(TEST_STATE_CHANGED, this.rerender);
    for (const key of [PATTERN_KEY, FLAG_KEY, CROWN_KEY]) {
      window.removeEventListener(
        `${USER_SETTINGS_CHANGED_EVENT}:${key}`,
        this.rerender,
      );
    }
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
  }

  // ---- Ownership ---------------------------------------------------------

  /** Dev build without the API: the Battle pass sandbox decides. */
  private sandbox(): boolean {
    return !isFrontlinerApi();
  }

  private flares(): readonly string[] {
    return this.userMe === false ? [] : (this.userMe.player.flares ?? []);
  }

  private skinUnlocked(id: string): boolean {
    if (this.sandbox()) return testState.owned.has(id);
    const flares = this.flares();
    return flares.includes("skin:*") || flares.includes(`skin:${id}`);
  }

  private extraIsUnlocked(e: CatalogExtra): boolean {
    if (e.source.type === "free") return true;
    if (this.sandbox()) {
      return extraUnlocked(e, {
        passLevel: testState.level,
        passPremium: testState.hasPremium,
        rankedLevel: 0,
      });
    }
    return this.flares().includes(extraFlare(e));
  }

  // ---- Cards -------------------------------------------------------------

  private skinCards(): Card[] {
    const equipped = this.userSettings.getSelectedSkinName();
    const none: Card = {
      key: "none",
      name: t("none_skin"),
      rarity: "common",
      unlocked: true,
      equipped: equipped === null,
      source: [],
      art: () =>
        html`<span
          class="block h-full w-full rounded-[inherit]"
          style="background:#3d7bd1;box-shadow:inset 0 0 0 3px color-mix(in srgb,#3d7bd1 62%,#000)"
        ></span>`,
      equip: () => this.userSettings.setSelectedPatternName(undefined),
    };
    return [
      none,
      ...FRONTLINER_SKINS.filter((s) => s.active).map<Card>((s) => ({
        key: s.id,
        name: translateText(`battle_pass_lab.skins.${s.id}`),
        rarity: s.rarity,
        unlocked: this.skinUnlocked(s.id),
        equipped: equipped === s.id,
        source: skinSources(s.id),
        art: (locked) => skinSwatch(s.id, { scale: 384, locked }),
        ownLock: true,
        equip: () => this.userSettings.setSelectedPatternName(`skin:${s.id}`),
      })),
    ];
  }

  private extraEquipped(kind: ExtraKind): string | null {
    if (kind === "flag") {
      const flag = this.userSettings.getFlag();
      return flag?.startsWith("flag:") ? flag.slice("flag:".length) : null;
    }
    if (kind === "crown") return this.userSettings.getSelectedCrownName();
    return readEffect();
  }

  private extraEquip(kind: ExtraKind, id: string | null): void {
    if (kind === "flag") {
      if (id === null) this.userSettings.clearFlag(true);
      else this.userSettings.setFlag(`flag:${id}`);
    } else if (kind === "crown") {
      this.userSettings.setSelectedCrownName(id ?? undefined);
    } else {
      writeEffect(id);
    }
  }

  private extraCards(kind: ExtraKind): Card[] {
    const equipped = this.extraEquipped(kind);
    const items = extrasOfKind(kind);
    const none: Card = {
      key: "none",
      name: t(`none_${kind}`),
      rarity: "common",
      unlocked: true,
      // A saved selection that is no Frontliner item counts as none.
      equipped: !items.some((e) => e.id === equipped),
      source: [],
      art: () =>
        html`<span
          class="flex h-full w-full items-center justify-center rounded-[inherit] border-2 border-dashed border-white/15 text-2xl text-white/30"
          >—</span
        >`,
      equip: () => this.extraEquip(kind, null),
    };
    return [
      none,
      ...items.map<Card>((e) => ({
        key: e.id,
        name: translateText(`frontliner_cosmetics.${e.id}`),
        rarity: e.rarity,
        unlocked: this.extraIsUnlocked(e),
        equipped: equipped === e.id,
        source: [extraSourceLine(e)],
        art: (locked) =>
          html`<span
            class="flex h-full w-full items-center justify-center rounded-[inherit] bg-[#0f1522]"
            style=${locked ? `filter:${lockedFilter(e.rarity)}` : ""}
            ><img
              src=${assetUrl(e.url)}
              alt=""
              draggable="false"
              class="${
                kind === "flag"
                  ? "w-4/5 rounded-sm shadow-md shadow-black/40"
                  : "w-3/5"
              } object-contain"
          /></span>`,
        equip: () => this.extraEquip(kind, e.id),
      })),
    ];
  }

  private cardsFor(tab: Tab): Card[] {
    return tab === "skins" ? this.skinCards() : this.extraCards(TAB_KIND[tab]);
  }

  // ---- Rendering ---------------------------------------------------------

  private currentTab(): Tab {
    return TABS.includes(this.activeTab as Tab)
      ? (this.activeTab as Tab)
      : "skins";
  }

  protected renderHeaderSlot() {
    const active = this.currentTab();
    return html`
      <div class="relative flex shrink-0 flex-col">
        ${modalHeader({
          title: translateText("inventory.title"),
          onBack: () => this.close(),
          ariaLabel: translateText("common.back"),
        })}
        <div
          role="tablist"
          aria-label=${translateText("inventory.title")}
          class="flex gap-1 overflow-x-auto border-b border-white/10 px-3"
        >
          ${TABS.map((key) => {
            const selected = key === active;
            return html`<button
              type="button"
              role="tab"
              data-inventory-tab=${key}
              aria-selected=${selected ? "true" : "false"}
              class="-mb-px min-h-11 shrink-0 border-b-2 px-4 text-sm font-bold uppercase tracking-wider transition-colors ${
                selected
                  ? "border-sky-400 text-sky-300"
                  : "border-transparent text-white/50 hover:text-white/80"
              }"
              @click=${() => this.setActiveTab(key)}
            >
              ${t(`tab_${key}`)}
            </button>`;
          })}
        </div>
        <p
          data-inventory-status
          role="status"
          aria-live="polite"
          class="pointer-events-none fixed inset-x-0 bottom-6 z-[10000] mx-auto w-max max-w-[calc(100vw-32px)] rounded-full border border-emerald-400/50 bg-slate-900/95 px-4 py-2 text-center text-sm font-semibold text-white shadow-lg shadow-black/40 transition-opacity duration-200 ${
            this.statusMessage === "" ? "opacity-0" : "opacity-100"
          }"
        >
          ${this.statusMessage}
        </p>
      </div>
    `;
  }

  private renderCard(card: Card): TemplateResult {
    const color = rarityColor(card.rarity);
    const locked = !card.unlocked;
    // Locked epic and legendary items keep their colour and glow (the bait);
    // locked commons and rares stay quiet.
    const showcase = card.rarity === "epic" || card.rarity === "legendary";
    return html`<div
      data-inventory-card=${card.key}
      data-state=${locked ? "locked" : card.equipped ? "equipped" : "unlocked"}
      class="flex min-w-0 flex-col gap-2 rounded-xl border p-2 ${
        locked
          ? "border-white/10 bg-white/[0.02]"
          : card.equipped
            ? "bg-emerald-500/10"
            : "bg-white/5"
      }"
      style=${
        locked
          ? showcase
            ? `border-color:color-mix(in srgb, ${color} 45%, transparent);box-shadow:0 0 18px -6px color-mix(in srgb, ${color} 70%, transparent)`
            : ""
          : card.equipped
            ? "border-color:#34d399;box-shadow:0 0 0 1px #34d399"
            : `border-color:color-mix(in srgb, ${color} 55%, transparent)`
      }
    >
      <div class="relative aspect-square overflow-hidden rounded-lg">
        ${card.art(locked)}
        ${
          locked && card.key !== "none" && !card.ownLock
            ? html`<span
                class="absolute right-1.5 top-1.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-black/75 text-white/85"
                >${LOCK_ICON}</span
              >`
            : nothing
        }
      </div>
      <div class="min-w-0 px-0.5">
        <p
          class="truncate text-sm font-bold ${
            locked ? "text-white/60" : "text-white"
          }"
          title=${card.name}
        >
          ${card.name}
        </p>
      </div>
      ${
        locked
          ? html`<ul
              data-inventory-source
              class="flex min-h-9 flex-col justify-center gap-0.5 rounded-lg bg-black/25 px-2 py-1.5 text-[11px] leading-snug text-white/60"
              aria-label=${t("how_to_get")}
            >
              ${card.source.map(
                (line) => html`<li class="truncate" title=${line}>${line}</li>`,
              )}
            </ul>`
          : card.equipped
            ? html`<p
                class="flex min-h-9 items-center justify-center rounded-lg bg-emerald-500/20 text-sm font-bold text-emerald-300"
              >
                ✓ ${t("equipped")}
              </p>`
            : html`<button
                type="button"
                data-inventory-equip=${card.key}
                class="min-h-9 rounded-lg bg-sky-600 text-sm font-bold text-white transition-colors hover:bg-sky-500"
                @click=${() => this.doEquip(card)}
              >
                ${t("equip")}
              </button>`
      }
    </div>`;
  }

  /** The "No skin/flag/…" choice: a slim row above the rarity groups. */
  private renderNone(card: Card): TemplateResult {
    return html`<div
      data-inventory-card="none"
      data-state=${card.equipped ? "equipped" : "unlocked"}
      class="flex items-center gap-3 rounded-xl border border-dashed px-3 py-2 ${
        card.equipped
          ? "border-emerald-400/70 bg-emerald-500/10"
          : "border-white/15 bg-white/[0.03]"
      }"
    >
      <div class="relative h-9 w-9 shrink-0 overflow-hidden rounded-md">
        ${card.art(false)}
      </div>
      <p class="min-w-0 flex-1 truncate text-sm font-bold text-white/80">
        ${card.name}
      </p>
      ${
        card.equipped
          ? html`<span class="text-sm font-bold text-emerald-300"
              >✓ ${t("equipped")}</span
            >`
          : html`<button
              type="button"
              data-inventory-equip="none"
              class="min-h-9 rounded-lg border border-white/20 px-4 text-sm font-bold text-white/85 transition-colors hover:bg-white/10"
              @click=${() => this.doEquip(card)}
            >
              ${t("equip")}
            </button>`
      }
    </div>`;
  }

  private renderGroup(rarity: SkinRarity, cards: Card[]): TemplateResult {
    if (cards.length === 0) return html``;
    const items = cards;
    const unlocked = items.filter((c) => c.unlocked).length;
    return html`<section
      data-inventory-group=${rarity}
      class="flex flex-col gap-2"
    >
      <h3
        class="flex items-baseline gap-2 text-xs font-black uppercase tracking-widest"
        style="color:${rarityColor(rarity)}"
      >
        ${translateText(`battle_pass_lab.rarity_${rarity}`)}
        <span class="font-semibold normal-case tracking-normal text-white/40"
          >${t("unlocked_count", { count: unlocked, total: items.length })}</span
        >
      </h3>
      <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4">
        ${cards.map((c) => this.renderCard(c))}
      </div>
    </section>`;
  }

  protected renderBody(tab: string) {
    if (!this.isModalOpen) return html``;
    const current = (TABS as readonly string[]).includes(tab)
      ? (tab as Tab)
      : "skins";
    const cards = this.cardsFor(current);
    const none = cards.find((c) => c.key === "none");
    const items = cards.filter((c) => c.key !== "none");
    const signedOut = !this.sandbox() && this.userMe === false;
    return html`<div data-inventory-body class="flex flex-col gap-5 p-3 sm:p-4">
      ${
        signedOut
          ? html`<p
              data-inventory-sign-in
              class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white/70"
            >
              <span>${t("sign_in_hint")}</span>
              <button
                type="button"
                class="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-sky-500"
                @click=${() => window.showPage?.("page-account")}
              >
                ${translateText("main.sign_in")}
              </button>
            </p>`
          : nothing
      }
      ${
        current === "effects"
          ? html`<p class="text-xs text-white/50">${t("effects_preview")}</p>`
          : nothing
      }
      ${none ? this.renderNone(none) : nothing}
      ${SKIN_RARITIES.map((rarity) =>
        this.renderGroup(
          rarity,
          items.filter((c) => c.rarity === rarity),
        ),
      )}
    </div>`;
  }

  // ---- Actions -----------------------------------------------------------

  private doEquip(card: Card) {
    if (!card.unlocked) return;
    card.equip();
    this.showMessage(t("item_equipped", { name: card.name }));
    this.requestUpdate();
  }

  /** A short floating confirmation at the bottom (desktop and phone). */
  private showMessage(message: string) {
    this.statusMessage = message;
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.statusMessage = "";
    }, 2000);
  }

  public open(args?: Record<string, unknown>): void {
    const requested =
      typeof args?.tab === "string" && TABS.includes(args.tab as Tab)
        ? args.tab
        : null;
    super.open({ ...args, tab: requested ?? (this.activeTab || "skins") });
  }

  protected onOpen(): void {
    this.userMe = lastUserMeResponse()?.response ?? this.userMe;
    // Crates, claims and ranked games unlock items without a broadcast: read
    // the flares fresh (signed in only; a failure keeps what is shown).
    if (!this.sandbox() && this.userMe !== false) {
      void fetchUserMeUncached().then((me) => {
        if (me !== false && this.isModalOpen) this.userMe = me;
      });
    }
  }

  /** A new tab starts at its top (Common), not where the last one was. */
  protected onTabEnter(): void {
    void this.updateComplete.then(() => this.modalEl?.setScrollTop(0));
  }

  protected onClose(): void {
    this.statusMessage = "";
  }

  public async refresh() {
    this.requestUpdate();
  }
}
