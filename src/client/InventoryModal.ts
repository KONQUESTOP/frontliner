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
  catalogExtra,
  type ExtraKind,
  extraFlare,
  extrasOfKind,
  extraUnlocked,
} from "@openfront/shared/FrontlinerCosmetics";
import { EFFECT_SLOTS } from "@openfront/shared/FrontlinerEffects";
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
import "./inventory/IslandPreview";
import type { BombKind } from "./inventory/IslandPreview";
import {
  DEFAULT_TERRITORY,
  TERRITORY_SHAPES,
  territoryShape,
} from "./inventory/TerritoryShapes";
import { lastUserMeResponse } from "./UserMeBroadcast";
import {
  CROWN_KEY,
  EFFECTS_KEY,
  FLAG_KEY,
  PATTERN_KEY,
  USER_SETTINGS_CHANGED_EVENT,
  UserSettings,
} from "./UserSettings";
import { translateText } from "./Utils";

// The Inventory: the player's territory, big, in the middle of the page — a
// 3D slab shaped like New Zealand's North Island (inventory/IslandPreview.ts)
// wearing their skin, flag, crown and effect — and beside it (below on
// phones) a compact picker: four tabs (Skins, Flags, Crowns, Effects), each
// listing every Frontliner item grouped Common, Rare, Epic, Legendary.
//
// Hovering (or focusing) any item tries it on the island, locked ones too, so
// players see what they could get; the caption under the island names it and,
// when locked, says how to get it. Clicking an unlocked item equips it;
// tapping a locked one keeps it on the island (phones have no hover). Nothing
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

/**
 * Before effects were drawn in game the Inventory kept the choice under its
 * own key, which the game never read. Moved once into the bomb slots
 * (UserSettings EFFECTS_KEY, what the game sends at join).
 */
const LEGACY_EFFECT_KEY = "frontliner.effect";

function migrateLegacyEffect(settings: UserSettings): void {
  try {
    const id = localStorage.getItem(LEGACY_EFFECT_KEY);
    if (id === null) return;
    localStorage.removeItem(LEGACY_EFFECT_KEY);
    if (
      settings.getSelectedEffectName("atom") === null &&
      catalogExtra("effect", id) !== undefined
    ) {
      setEffectSlots(settings, id);
    }
  } catch {
    // Storage blocked: nothing was kept to move.
  }
}

/** One effect fills every bomb slot (atom, hydrogen, MIRV warheads). */
function setEffectSlots(settings: UserSettings, id: string | null): void {
  const map = { ...settings.getSelectedEffects() };
  for (const slot of EFFECT_SLOTS) {
    if (id === null) delete map[slot];
    else map[slot] = id;
  }
  settings.setSelectedEffects(map);
}

const TERRITORY_KEY = "settings.inventoryTerritory";

function readTerritory(): string {
  try {
    return territoryShape(localStorage.getItem(TERRITORY_KEY)).id;
  } catch {
    return DEFAULT_TERRITORY;
  }
}

function writeTerritory(id: string): void {
  try {
    localStorage.setItem(TERRITORY_KEY, id);
  } catch {
    // No storage: the choice lasts until the page closes.
  }
}

/** The name typed on the home page (UsernameInput), if any. */
function storedName(): string | null {
  try {
    const name = localStorage.getItem("username")?.trim();
    return name === undefined || name === "" ? null : name;
  } catch {
    return null;
  }
}

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`inventory.${key}`, params);

/** One tile: an item of any kind, or the "None" choice of a tab. */
interface Card {
  key: string;
  name: string;
  rarity: SkinRarity;
  unlocked: boolean;
  equipped: boolean;
  /** How to get it (shown when locked), one short line per way. */
  source: string[];
  /** The tile art; `locked` dims it (the skin swatch does its own dimming). */
  art: (locked: boolean) => TemplateResult;
  /** The art draws its own padlock when locked (the skin swatch does). */
  ownLock?: boolean;
  equip: () => void;
}

/** The item a tile shows on the island, per tab. */
interface Focus {
  tab: Tab;
  key: string;
}

/** Every way to get a skin, one short entry each. */
export function skinSources(id: string): string[] {
  const s = catalogSkin(id);
  if (!s) return [];
  if (s.exclusive) return [t("src_beta_exclusive")];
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
    case "exclusive":
      return t("src_beta_exclusive");
  }
}

const LOCK_ICON = html`<svg
  viewBox="0 0 16 16"
  width="11"
  height="11"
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

const CHECK_ICON = html`<svg
  viewBox="0 0 16 16"
  width="11"
  height="11"
  aria-hidden="true"
>
  <path
    d="M3.5 8.5 6.5 11.5 12.5 4.5"
    fill="none"
    stroke="currentColor"
    stroke-width="2.4"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;

@customElement("inventory-modal")
export class InventoryModal extends BaseModal {
  protected routerName = "inventory";

  private userSettings = new UserSettings();
  @state() private userMe: UserMeResponse | false = false;
  @state() private statusMessage = "";
  /** The tile under the pointer or keyboard focus: tried on the island. */
  @state() private hovered: Focus | null = null;
  /** A locked tile tapped to keep it on the island (phones). */
  @state() private pinned: Focus | null = null;
  /** Bomb drops on the island (Effects tab): bumped to play one. */
  @state() private dropSeq = 0;
  @state() private dropKind: BombKind = "atom";
  @state() private dropEffect: string | null = null;
  /** The piece of land the island shows (this device's choice). */
  @state() private territory: string = readTerritory();
  private statusTimer: ReturnType<typeof setTimeout> | null = null;

  protected modalConfig() {
    return {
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
    for (const key of [PATTERN_KEY, FLAG_KEY, CROWN_KEY, EFFECTS_KEY]) {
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
    for (const key of [PATTERN_KEY, FLAG_KEY, CROWN_KEY, EFFECTS_KEY]) {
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
        ownedSkins: [...testState.owned.keys()],
      });
    }
    return this.flares().includes(extraFlare(e));
  }

  // ---- Equipped ----------------------------------------------------------

  private equippedSkin(): string | null {
    const id = this.userSettings.getSelectedSkinName();
    return catalogSkin(id) ? id : null;
  }

  private extraEquipped(kind: ExtraKind): string | null {
    if (kind === "flag") {
      const flag = this.userSettings.getFlag();
      return flag?.startsWith("flag:") ? flag.slice("flag:".length) : null;
    }
    if (kind === "crown") return this.userSettings.getSelectedCrownName();
    migrateLegacyEffect(this.userSettings);
    const id = this.userSettings.getSelectedEffectName("atom");
    return catalogExtra("effect", id) ? id : null;
  }

  private extraEquip(kind: ExtraKind, id: string | null): void {
    if (kind === "flag") {
      if (id === null) this.userSettings.clearFlag(true);
      else this.userSettings.setFlag(`flag:${id}`);
    } else if (kind === "crown") {
      this.userSettings.setSelectedCrownName(id ?? undefined);
    } else {
      setEffectSlots(this.userSettings, id);
    }
  }

  // ---- Cards -------------------------------------------------------------

  private noneArt = () =>
    html`<span
      class="flex h-full w-full items-center justify-center rounded-[inherit] border-2 border-dashed border-white/15 bg-white/[0.03] text-lg font-bold text-white/35"
      >—</span
    >`;

  private skinCards(): Card[] {
    const equipped = this.userSettings.getSelectedSkinName();
    const none: Card = {
      key: "none",
      name: t("none"),
      rarity: "common",
      unlocked: true,
      equipped: catalogSkin(equipped) === undefined,
      source: [],
      art: this.noneArt,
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
        art: (locked) => skinSwatch(s.id, { scale: 512, locked, border: 2 }),
        ownLock: true,
        equip: () => this.userSettings.setSelectedPatternName(`skin:${s.id}`),
      })),
    ];
  }

  private extraCards(kind: ExtraKind): Card[] {
    const equipped = this.extraEquipped(kind);
    const items = extrasOfKind(kind);
    const none: Card = {
      key: "none",
      name: t("none"),
      rarity: "common",
      unlocked: true,
      // A saved selection that is no Frontliner item counts as none.
      equipped: !items.some((e) => e.id === equipped),
      source: [],
      art: this.noneArt,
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
                  ? "w-3/4 rounded-sm shadow-md shadow-black/40"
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

  // ---- The island's look -------------------------------------------------

  /** The tile being tried on: hovered first, then a tapped locked one. */
  private tryingOn(): Focus | null {
    return this.hovered ?? this.pinned;
  }

  /** What the island shows for one tab: the focused tile, else equipped. */
  private shownKey(tab: Tab): string | null {
    const f = this.tryingOn();
    if (f && f.tab === tab) return f.key === "none" ? null : f.key;
    return tab === "skins"
      ? this.equippedSkin()
      : this.extraEquipped(TAB_KIND[tab]);
  }

  private extraUrl(kind: ExtraKind, id: string | null): string | null {
    const e = catalogExtra(kind, id);
    return e ? assetUrl(e.url) : null;
  }

  private playerName(): string {
    const me =
      this.userMe === false ? undefined : this.userMe.player.username?.trim();
    return (
      (me === undefined || me === "" ? null : me) ??
      storedName() ??
      t("preview_name")
    );
  }

  // ---- Rendering ---------------------------------------------------------

  private currentTab(): Tab {
    return TABS.includes(this.activeTab as Tab)
      ? (this.activeTab as Tab)
      : "skins";
  }

  protected renderHeaderSlot() {
    return html`
      <div class="relative flex shrink-0 flex-col">
        ${modalHeader({
          title: translateText("inventory.title"),
          onBack: () => this.close(),
          ariaLabel: translateText("common.back"),
        })}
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

  private renderTabs(active: Tab): TemplateResult {
    return html`<div
      role="tablist"
      aria-label=${translateText("inventory.title")}
      class="grid shrink-0 grid-cols-4 gap-1 rounded-xl border border-white/10 bg-black/30 p-1"
    >
      ${TABS.map((key) => {
        const selected = key === active;
        return html`<button
          type="button"
          role="tab"
          data-inventory-tab=${key}
          aria-selected=${selected ? "true" : "false"}
          class="min-h-9 rounded-lg px-1 text-[11px] font-bold uppercase tracking-wider transition-colors sm:text-xs ${
            selected
              ? "bg-sky-500/20 text-sky-200 shadow-[inset_0_0_0_1px_rgb(56_189_248/0.5)]"
              : "text-white/55 hover:bg-white/5 hover:text-white/85"
          }"
          @click=${() => this.setActiveTab(key)}
        >
          ${t(`tab_${key}`)}
        </button>`;
      })}
    </div>`;
  }

  private renderTile(tab: Tab, card: Card): TemplateResult {
    const color = rarityColor(card.rarity);
    const locked = !card.unlocked;
    const focus = this.tryingOn();
    const focused = focus?.tab === tab && focus.key === card.key;
    const showcase = card.rarity === "epic" || card.rarity === "legendary";
    const label = [
      card.name,
      card.key === "none"
        ? ""
        : translateText(`battle_pass_lab.rarity_${card.rarity}`),
      card.equipped ? t("equipped") : locked ? t("locked") : "",
    ]
      .filter(Boolean)
      .join(", ");
    const ring = card.equipped
      ? "box-shadow:0 0 0 2px #34d399, 0 0 14px -2px rgb(52 211 153 / 0.6)"
      : focused
        ? "box-shadow:0 0 0 2px #e2e8f0"
        : locked
          ? showcase
            ? `box-shadow:0 0 0 1px color-mix(in srgb, ${color} 50%, transparent), 0 0 14px -6px ${color}`
            : "box-shadow:0 0 0 1px rgb(255 255 255 / 0.08)"
          : `box-shadow:0 0 0 1px color-mix(in srgb, ${color} 60%, transparent)`;
    const enter = () => {
      const changed =
        this.hovered?.tab !== tab || this.hovered.key !== card.key;
      this.hovered = { tab, key: card.key };
      // Trying an effect on drops a bomb in its colours.
      if (changed && tab === "effects" && card.key !== "none") {
        this.drop(card.key);
      }
    };
    const leave = () => {
      if (this.hovered?.tab === tab && this.hovered.key === card.key)
        this.hovered = null;
    };
    return html`<div class="flex min-w-0 flex-col items-stretch gap-1">
      <button
        type="button"
        data-inventory-card=${card.key}
        data-state=${locked ? "locked" : card.equipped ? "equipped" : "unlocked"}
        aria-pressed=${card.equipped ? "true" : "false"}
        aria-label=${label}
        title=${locked ? `${card.name} · ${card.source.join(" · ")}` : card.name}
        class="relative aspect-square w-full overflow-hidden rounded-lg transition-transform duration-150 hover:-translate-y-0.5 focus-visible:outline-none ${
          locked ? "cursor-help" : "cursor-pointer"
        }"
        style=${ring}
        @mouseenter=${enter}
        @mouseleave=${leave}
        @focus=${enter}
        @blur=${leave}
        @click=${() => this.onTile(tab, card)}
      >
        ${card.art(locked)}
        ${
          locked && card.key !== "none" && !card.ownLock
            ? html`<span
                class="absolute right-1 top-1 grid h-[18px] w-[18px] place-items-center rounded-full bg-black/75 text-white/85"
                >${LOCK_ICON}</span
              >`
            : nothing
        }
        ${
          card.equipped
            ? html`<span
                class="absolute bottom-1 right-1 grid h-[18px] w-[18px] place-items-center rounded-full bg-emerald-400 text-slate-900 shadow"
                >${CHECK_ICON}</span
              >`
            : nothing
        }
      </button>
      <span
        class="truncate px-0.5 text-center text-[11px] font-semibold leading-tight ${
          locked ? "text-white/45" : "text-white/85"
        }"
        >${card.name}</span
      >
    </div>`;
  }

  private renderGroup(
    tab: Tab,
    rarity: SkinRarity,
    cards: Card[],
  ): TemplateResult {
    if (cards.length === 0) return html``;
    const unlocked = cards.filter((c) => c.unlocked).length;
    return html`<section
      data-inventory-group=${rarity}
      class="flex flex-col gap-2"
    >
      <h3
        class="flex items-baseline gap-2 text-[11px] font-black uppercase tracking-widest"
        style="color:${rarityColor(rarity)}"
      >
        ${translateText(`battle_pass_lab.rarity_${rarity}`)}
        <span class="font-semibold normal-case tracking-normal text-white/40"
          >${t("unlocked_count", { count: unlocked, total: cards.length })}</span
        >
      </h3>
      <div class="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-4">
        ${cards.map((c) => this.renderTile(tab, c))}
      </div>
    </section>`;
  }

  /** Under the island: the item being looked at, and what can be done. */
  private renderCaption(tab: Tab, cards: Card[]): TemplateResult {
    const f = this.tryingOn();
    const card =
      (f && f.tab === tab ? cards.find((c) => c.key === f.key) : undefined) ??
      cards.find((c) => c.equipped) ??
      cards[0];
    const locked = !card.unlocked;
    const none = card.key === "none";
    return html`<div
      data-inventory-caption=${card.key}
      class="flex min-h-[60px] items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2"
    >
      <div class="min-w-0 flex-1">
        <p
          class="text-[10px] font-black uppercase tracking-widest"
          style="color:${none ? "rgb(255 255 255 / 0.45)" : rarityColor(card.rarity)}"
        >
          ${
            none
              ? t(`tab_${tab}`)
              : translateText(`battle_pass_lab.rarity_${card.rarity}`)
          }
        </p>
        <p class="truncate text-base font-bold text-white">${card.name}</p>
        ${
          locked
            ? html`<p
                data-inventory-source
                class="flex items-center gap-1.5 text-xs text-white/60"
                aria-label=${t("how_to_get")}
              >
                <span class="shrink-0 text-white/70">${LOCK_ICON}</span>
                <span class="min-w-0 truncate" title=${card.source.join(" · ")}
                  >${card.source.join(" · ")}</span
                >
              </p>`
            : nothing
        }
      </div>
      ${
        locked
          ? html`<span
              class="shrink-0 rounded-full border border-white/15 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white/60"
              >${t("locked")}</span
            >`
          : card.equipped
            ? html`<span
                class="flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1.5 text-sm font-bold text-emerald-300"
                >${CHECK_ICON} ${t("equipped")}</span
              >`
            : html`<button
                type="button"
                data-inventory-equip=${card.key}
                class="min-h-9 shrink-0 rounded-lg bg-sky-600 px-4 text-sm font-bold text-white transition-colors hover:bg-sky-500"
                @click=${() => this.doEquip(card)}
              >
                ${t("equip")}
              </button>`
      }
    </div>`;
  }

  protected renderBody(tab: string) {
    if (!this.isModalOpen) return html``;
    const current = (TABS as readonly string[]).includes(tab)
      ? (tab as Tab)
      : "skins";
    const cards = this.cardsFor(current);
    const signedOut = !this.sandbox() && this.userMe === false;

    // The island: each slot shows the tile being tried on, else equipped.
    const focus = this.tryingOn();
    const focusCard =
      focus && focus.tab === current
        ? cards.find((c) => c.key === focus.key)
        : undefined;
    const previewing = focusCard !== undefined && !focusCard.equipped;
    const skin = this.shownKey("skins");
    const flag = this.extraUrl("flag", this.shownKey("flags"));
    const crown = this.extraUrl("crown", this.shownKey("crowns"));
    const effect = this.extraUrl("effect", this.shownKey("effects"));

    return html`<div
      data-inventory-body
      class="flex flex-col gap-4 p-3 sm:p-4 lg:grid lg:h-full lg:grid-cols-[minmax(0,1fr)_minmax(260px,300px)] lg:gap-5"
    >
      <div class="flex flex-col gap-2 lg:min-h-0">
        <island-preview
          data-inventory-island
          class="h-[52vh] max-h-[560px] lg:h-auto lg:max-h-none lg:min-h-0 lg:flex-1"
          .skin=${skin}
          .flagUrl=${flag}
          .crownUrl=${crown}
          .effectUrl=${effect}
          .name=${this.playerName()}
          .previewing=${previewing}
          .previewLocked=${previewing && !focusCard?.unlocked}
          .dropSeq=${this.dropSeq}
          .dropKind=${this.dropKind}
          .dropEffect=${this.dropEffect}
          .territory=${this.territory}
        ></island-preview>
        ${this.renderTerritoryPicker()}
        ${current === "effects" ? this.renderDropControls() : nothing}
        ${this.renderCaption(current, cards)}
      </div>
      <div
        data-inventory-picker
        class="flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto lg:pr-1"
      >
        ${this.renderTabs(current)}
        ${
          signedOut
            ? html`<p
                data-inventory-sign-in
                class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white/70"
              >
                <span>${t("sign_in_hint")}</span>
                <button
                  type="button"
                  class="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-500"
                  @click=${() => window.showPage?.("page-account")}
                >
                  ${translateText("main.sign_in")}
                </button>
              </p>`
            : nothing
        }
        ${
          current === "effects"
            ? html`<p class="text-xs text-white/50">${t("effects_in_game")}</p>`
            : nothing
        }
        ${SKIN_RARITIES.map((rarity) =>
          this.renderGroup(
            current,
            rarity,
            cards.filter(
              (c) =>
                c.rarity === rarity &&
                // "None" leads the commons.
                (c.key !== "none" || rarity === "common"),
            ),
          ),
        )}
      </div>
    </div>`;
  }

  // ---- Actions -----------------------------------------------------------

  /** Which piece of land the island is: one chip per traced territory. */
  private renderTerritoryPicker(): TemplateResult {
    return html`<div
      data-inventory-territory
      role="radiogroup"
      aria-label=${t("territory")}
      class="flex items-center gap-1.5 overflow-x-auto pb-0.5"
    >
      <span
        class="shrink-0 text-[11px] font-bold uppercase tracking-wider text-white/45"
        >${t("territory")}</span
      >
      ${TERRITORY_SHAPES.map(
        (s) =>
          html`<button
            type="button"
            role="radio"
            aria-checked=${this.territory === s.id ? "true" : "false"}
            class="shrink-0 rounded-full px-3 py-1 text-xs font-semibold ${
              this.territory === s.id
                ? "bg-sky-500/25 text-sky-100 ring-1 ring-sky-400/60"
                : "bg-white/5 text-white/65 hover:bg-white/10"
            }"
            @click=${() => {
              this.territory = s.id;
              writeTerritory(s.id);
            }}
          >
            ${t(`territory_${s.id}`)}
          </button>`,
      )}
    </div>`;
  }

  /** Atom / Hydrogen switch and "Drop again", under the island. */
  private renderDropControls(): TemplateResult {
    const kinds: BombKind[] = ["atom", "hydrogen"];
    return html`<div
      data-inventory-drop
      class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2"
    >
      <div class="flex gap-1" role="radiogroup" aria-label=${t("drop_bomb")}>
        ${kinds.map(
          (k) =>
            html`<button
              type="button"
              role="radio"
              aria-checked=${this.dropKind === k ? "true" : "false"}
              class="rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wider ${
                this.dropKind === k
                  ? "bg-orange-500/25 text-orange-200 ring-1 ring-orange-400/60"
                  : "text-white/60 hover:bg-white/10"
              }"
              @click=${() => {
                this.dropKind = k;
                this.drop(this.shownKey("effects"));
              }}
            >
              ${t(`bomb_${k}`)}
            </button>`,
        )}
      </div>
      <button
        type="button"
        class="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-white hover:bg-orange-500"
        @click=${() => this.drop(this.shownKey("effects"))}
      >
        ${t("drop_again")}
      </button>
    </div>`;
  }

  /**
   * Plays a bomb drop on the island in the colours of effect `key` (null:
   * the plain nuke). The buttons drop what the island shows: the tile being
   * tried on, else the equipped effect, never a stale earlier one.
   */
  private drop(key: string | null) {
    this.dropEffect = key;
    this.dropSeq++;
  }

  private onTile(tab: Tab, card: Card) {
    // Equipping drops one itself (doEquip); a locked or already equipped
    // effect is shown with a drop here.
    if (tab === "effects" && (!card.unlocked || card.equipped)) {
      this.drop(card.key === "none" ? null : card.key);
    }
    if (!card.unlocked) {
      // Keep it on the island (phones have no hover); tap again to let go.
      const same = this.pinned?.tab === tab && this.pinned.key === card.key;
      this.pinned = same ? null : { tab, key: card.key };
      return;
    }
    this.pinned = null;
    if (!card.equipped) this.doEquip(card);
  }

  private doEquip(card: Card) {
    if (!card.unlocked) return;
    card.equip();
    this.pinned = null;
    // An effect just equipped (or "None") shows on the island at once.
    if (this.currentTab() === "effects") {
      this.drop(card.key === "none" ? null : card.key);
    }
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

  /** A new tab starts at its top (Common), with nothing tried on. */
  protected onTabEnter(): void {
    this.hovered = null;
    this.pinned = null;
    void this.updateComplete.then(() => {
      this.querySelector("[data-inventory-picker]")?.scrollTo?.({ top: 0 });
    });
  }

  protected onClose(): void {
    this.statusMessage = "";
    this.hovered = null;
    this.pinned = null;
  }

  public async refresh() {
    this.requestUpdate();
  }
}
