import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { assetUrl } from "@openfront/shared/AssetUrls";
import {
  FRONTLINER_SKINS,
  type SkinRarity,
} from "@openfront/shared/FrontlinerCatalog";
import {
  type CatalogExtra,
  type ExtraKind,
  extrasOfKind,
} from "@openfront/shared/FrontlinerCosmetics";
import {
  PARTY_LAND_IDS,
  PARTY_SLOT_SHAPES,
  type PartyLandId,
} from "@openfront/shared/party/PartySchemas";
import { html, LitElement, nothing, svg, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { skinSwatch } from "../battlepass/SkinSwatch";
import { TEST_STATE_CHANGED, testState } from "../battlepass/TestState";
import { ATOM_BOMB_ART } from "../inventory/BombArt";
import {
  equipExtra,
  extraEquipped,
  extraSourceLine,
  extraUnlockedFor,
  LAND_BOMB_EVENT,
  LAND_CHANGED_EVENT,
  type LandBombDetail,
  readLandChoice,
  skinSourceLine,
  writeLandChoice,
} from "../inventory/Loadout";
import {
  equippedSkinId,
  equipSkin,
  skinSandbox,
  skinUnlocked,
} from "../inventory/OwnedSkins";
import { territoryShape } from "../inventory/TerritoryShapes";
import { lastUserMeResponse } from "../UserMeBroadcast";
import {
  CROWN_KEY,
  EFFECTS_KEY,
  FLAG_KEY,
  PATTERN_KEY,
  USER_SETTINGS_CHANGED_EVENT,
} from "../UserSettings";
import { translateText } from "../Utils";
import { type LockerPreview, setLockerPreview } from "./LockerPreview";
import { PARTY_CHANGED_EVENT, partyState } from "./PartyState";

// The locker on the front page: everything you wear, one click from the
// scene, with no page change. A HUD panel docked on the right of the scene
// (desktop) or a strip under your name (phones): tabs Land / Skins / Crowns /
// Flags / Effects, each a set of square tiles. One click on an owned tile
// equips it and your land updates live; a locked tile says how to get it.
// Picking an effect also drops a bomb with it on your land (PartyLand.ts),
// and the header's bomb button drops one with what you wear.
//
// Ownership and equip logic are the Inventory's (inventory/Loadout.ts,
// inventory/OwnedSkins.ts). The Inventory page (#modal=inventory) still
// exists, but nothing here links to it. Styles: styles/home/locker.css.

type Tab = "land" | "skins" | "crowns" | "flags" | "effects";
const TABS: readonly Tab[] = ["land", "skins", "crowns", "flags", "effects"];
const TAB_KIND: Record<"crowns" | "flags" | "effects", ExtraKind> = {
  crowns: "crown",
  flags: "flag",
  effects: "effect",
};
const TAB_KEY = "fl.lockerTab";
const STATUS_MS = 4500;
/** Touch: holding a tile this long previews it on your land. */
const HOLD_MS = 260;

function readTab(): Tab {
  try {
    const t = localStorage.getItem(TAB_KEY);
    return (TABS as readonly string[]).includes(t ?? "") ? (t as Tab) : "land";
  } catch {
    return "land";
  }
}

function writeTab(tab: Tab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // No storage: the tab resets next visit.
  }
}

/** One tile: an item of any kind, or the "None" / default choice of a tab. */
interface Tile {
  key: string;
  name: string;
  rarity: SkinRarity;
  unlocked: boolean;
  equipped: boolean;
  /** How to get it, shown when a locked tile is clicked. */
  source: string;
  art: (locked: boolean) => TemplateResult;
  /** Counts in the owned counter ("None" and defaults do not). */
  item: boolean;
  /** Equips it (unlocked only). */
  equip: () => void;
  /** The status line after equipping. */
  done: string;
  /** What hovering it shows on your land (null: nothing to preview). */
  preview: LockerPreview | null;
}

const ICON_LOCK = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M4.5 7V5.2a3.5 3.5 0 0 1 7 0V7"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
  />
  <rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="currentColor" />
</svg>`;
const ICON_CHECK = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path
    d="M3.5 8.5 6.5 11.5 12.5 4.5"
    fill="none"
    stroke="currentColor"
    stroke-width="2.6"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;
const ICON_BOMB = html`<svg viewBox="0 0 20 20" aria-hidden="true">
  <circle cx="8.5" cy="11.5" r="6" fill="currentColor" />
  <path
    d="M12.6 7.3 14.6 5.3M14.2 3.2l.5 1.4M17 5.6l-1.4.5M16.6 2.6l-.9 1.2"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
  />
  <circle cx="6.4" cy="9.4" r="1.5" fill="#fff" opacity=".45" />
</svg>`;

@customElement("party-locker")
export class PartyLocker extends LitElement {
  @state() private tab: Tab = readTab();
  @state() private userMe: UserMeResponse | false =
    lastUserMeResponse()?.response ?? false;
  @state() private status: { text: string; tone: "ok" | "info" } | null = null;
  /** Bumped when anything the tiles show changes outside this element. */
  @state() private seq = 0;

  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  /** Touch press-and-hold preview: the pending timer, and whether it fired. */
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private held = false;
  private swallowClick = false;

  createRenderRoot() {
    return this;
  }

  private rerender = () => {
    this.seq++;
  };

  private onUserMe = (e: Event) => {
    this.userMe = (e as CustomEvent<UserMeResponse | false>).detail;
  };

  private settingsEvents(): string[] {
    return [PATTERN_KEY, FLAG_KEY, CROWN_KEY, EFFECTS_KEY].map(
      (k) => `${USER_SETTINGS_CHANGED_EVENT}:${k}`,
    );
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.userMe = lastUserMeResponse()?.response ?? false;
    document.addEventListener("userMeResponse", this.onUserMe);
    testState.addEventListener(TEST_STATE_CHANGED, this.rerender);
    window.addEventListener(LAND_CHANGED_EVENT, this.rerender);
    document.addEventListener(PARTY_CHANGED_EVENT, this.rerender);
    for (const ev of this.settingsEvents()) {
      window.addEventListener(ev, this.rerender);
    }
    document.addEventListener("visibilitychange", this.onHidden);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("userMeResponse", this.onUserMe);
    testState.removeEventListener(TEST_STATE_CHANGED, this.rerender);
    window.removeEventListener(LAND_CHANGED_EVENT, this.rerender);
    document.removeEventListener(PARTY_CHANGED_EVENT, this.rerender);
    for (const ev of this.settingsEvents()) {
      window.removeEventListener(ev, this.rerender);
    }
    document.removeEventListener("visibilitychange", this.onHidden);
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.endHold();
    setLockerPreview(null);
  }

  /** Leaving the page mid-hover (no pointerleave follows): back to what you wear. */
  private onHidden = () => {
    if (!document.hidden) return;
    this.endHold();
    setLockerPreview(null);
  };

  // ---- Actions -------------------------------------------------------------

  private signedIn(): boolean {
    return this.userMe !== false && !!this.userMe.player.publicId;
  }

  private say(text: string, tone: "ok" | "info"): void {
    this.status = { text, tone };
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.status = null;
      this.statusTimer = null;
    }, STATUS_MS);
  }

  private pickTab(tab: Tab): void {
    if (tab === this.tab) return;
    this.tab = tab;
    this.status = null;
    this.endHold();
    setLockerPreview(null);
    writeTab(tab);
    // The new tab's tiles start at the beginning.
    void this.updateComplete.then(() => {
      const body = this.querySelector<HTMLElement>(".locker-items");
      body?.scrollTo?.({ left: 0, top: 0 });
    });
  }

  private onTabKey(e: KeyboardEvent): void {
    const i = TABS.indexOf(this.tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    this.pickTab(TABS[next]);
    void this.updateComplete.then(() =>
      this.querySelector<HTMLElement>(`#locker-tab-${TABS[next]}`)?.focus(),
    );
  }

  private bomb(effect?: string | null): void {
    const detail: LandBombDetail = effect === undefined ? {} : { effect };
    document.dispatchEvent(
      new CustomEvent<LandBombDetail>(LAND_BOMB_EVENT, { detail }),
    );
  }

  private onTile(tile: Tile): void {
    // A press-and-hold preview ends on release: no equip.
    if (this.swallowClick) {
      this.swallowClick = false;
      return;
    }
    const effects = this.tab === "effects";
    if (!tile.unlocked) {
      this.say(
        translateText("locker.how_to_get", { how: tile.source }),
        "info",
      );
      // Effects can still be tried on: the bomb shows the look.
      if (effects) this.bomb(tile.key === "none" ? null : tile.key);
      return;
    }
    if (!tile.equipped) {
      tile.equip();
      // Worn now: no longer a preview.
      setLockerPreview(null);
      this.say(tile.done, "ok");
    }
    if (effects) this.bomb(tile.key === "none" ? null : tile.key);
  }

  // ---- Preview (hover, or press and hold on touch) ---------------------------

  /** Shows tile `t` on your land (the equipped one shows as it is). */
  private preview(t: Tile): void {
    setLockerPreview(t.preview === null || t.equipped ? null : t.preview);
  }

  private onTileEnter(e: PointerEvent, t: Tile): void {
    if (e.pointerType === "touch") return;
    this.preview(t);
  }

  private onTileLeave(e: PointerEvent): void {
    if (e.pointerType === "touch") {
      this.endHold();
      return;
    }
    setLockerPreview(null);
  }

  private onTileDown(e: PointerEvent, t: Tile): void {
    if (e.pointerType !== "touch") return;
    this.endHold();
    this.swallowClick = false;
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      this.held = true;
      this.preview(t);
    }, HOLD_MS);
  }

  private onTileUp(e: PointerEvent): void {
    if (e.pointerType !== "touch") return;
    // A hold that showed a preview swallows the click that follows.
    if (this.held) this.swallowClick = true;
    this.endHold();
  }

  /** Ends a touch hold: the timer, and its preview if it showed. */
  private endHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    if (this.held) {
      this.held = false;
      setLockerPreview(null);
    }
  }

  // ---- Tiles ---------------------------------------------------------------

  private noneArt = () =>
    html`<span class="locker-art-none" aria-hidden="true"></span>`;

  private landTiles(): Tile[] {
    const chosen = readLandChoice();
    // Your slot's own land: your place in the party (slot 0 solo).
    const v = partyState();
    const slot = Math.max(
      0,
      v?.members.findIndex((m) => m.publicId === v.you) ?? 0,
    );
    const slotLand = PARTY_SLOT_SHAPES[slot % PARTY_SLOT_SHAPES.length];
    const def: Tile = {
      key: "none",
      name: translateText("locker.slot_default"),
      rarity: "common",
      unlocked: true,
      equipped: chosen === null,
      source: "",
      item: false,
      art: () =>
        html`<span class="locker-art-land is-default" aria-hidden="true"
          >${landSvg(slotLand)}</span
        >`,
      equip: () => writeLandChoice(null),
      done: translateText("locker.land_equipped", {
        name: translateText("locker.slot_default"),
      }),
      preview: { kind: "land", id: null },
    };
    return [
      def,
      ...PARTY_LAND_IDS.map<Tile>((id: PartyLandId) => {
        const name = translateText(`inventory.territory_${id}`);
        return {
          key: id,
          name,
          rarity: "common",
          unlocked: true,
          equipped: chosen === id,
          source: "",
          item: true,
          art: () =>
            html`<span class="locker-art-land" aria-hidden="true"
              >${landSvg(id)}</span
            >`,
          equip: () => writeLandChoice(id),
          done: translateText("locker.land_equipped", { name }),
          preview: { kind: "land", id },
        };
      }),
    ];
  }

  private skinTiles(): Tile[] {
    const me = this.userMe;
    const equipped = equippedSkinId();
    const none: Tile = {
      key: "none",
      name: translateText("locker.none"),
      rarity: "common",
      unlocked: true,
      equipped: equipped === null,
      source: "",
      item: false,
      art: this.noneArt,
      equip: () => equipSkin(null),
      done: translateText("locker.item_equipped", {
        name: translateText("locker.none"),
      }),
      preview: { kind: "skin", id: null },
    };
    const skins = FRONTLINER_SKINS.map((s) => ({
      s,
      owned: skinUnlocked(s.id, me),
    }))
      // Retired skins show to their owners only; exclusives nobody can earn
      // stay hidden unless owned.
      .filter(({ s, owned }) => owned || (s.active && !s.exclusive))
      .sort((a, b) => Number(b.owned) - Number(a.owned));
    return [
      none,
      ...skins.map<Tile>(({ s, owned }) => {
        const name = translateText(`battle_pass_lab.skins.${s.id}`);
        return {
          key: s.id,
          name,
          rarity: s.rarity,
          unlocked: owned,
          equipped: equipped === s.id,
          source: skinSourceLine(s.id),
          item: true,
          art: (locked) => skinSwatch(s.id, { scale: 256, locked, border: 2 }),
          equip: () => equipSkin(s.id),
          done: translateText("locker.item_equipped", { name }),
          preview: { kind: "skin", id: s.id },
        };
      }),
    ];
  }

  private extraTiles(kind: ExtraKind): Tile[] {
    const equipped = extraEquipped(kind);
    const items = extrasOfKind(kind);
    const sandbox = skinSandbox();
    const effect = kind === "effect";
    // Crowns and flags preview on your piece; an effect is tried by clicking
    // (it drops a bomb), not by hovering.
    const previewKind = kind === "effect" ? null : kind;
    const noneName = translateText(
      effect ? "locker.effect_default" : "locker.none",
    );
    const none: Tile = {
      key: "none",
      name: noneName,
      rarity: "common",
      unlocked: true,
      equipped: !items.some((e) => e.id === equipped),
      source: "",
      item: false,
      art: effect
        ? () =>
            html`<span
              class="locker-art-bomb"
              style="background-image:${ATOM_BOMB_ART}"
              aria-hidden="true"
            ></span>`
        : this.noneArt,
      equip: () => equipExtra(kind, null),
      done: translateText("locker.item_equipped", { name: noneName }),
      preview: previewKind === null ? null : { kind: previewKind, id: null },
    };
    const tiles = items.map<Tile>((e: CatalogExtra) => {
      const name = translateText(`frontliner_cosmetics.${e.id}`);
      return {
        key: e.id,
        name,
        rarity: e.rarity,
        unlocked: extraUnlockedFor(e, this.userMe, sandbox),
        equipped: equipped === e.id,
        source: extraSourceLine(e),
        item: true,
        art: () =>
          html`<img
            class="locker-art-img is-${kind}"
            src=${assetUrl(e.url)}
            alt=""
            loading="lazy"
            draggable="false"
          />`,
        equip: () => equipExtra(kind, e.id),
        done: translateText("locker.item_equipped", { name }),
        preview: previewKind === null ? null : { kind: previewKind, id: e.id },
      };
    });
    // Owned first, catalog order otherwise.
    tiles.sort((a, b) => Number(b.unlocked) - Number(a.unlocked));
    return [none, ...tiles];
  }

  private tiles(): Tile[] {
    switch (this.tab) {
      case "land":
        return this.landTiles();
      case "skins":
        return this.skinTiles();
      default:
        return this.extraTiles(TAB_KIND[this.tab]);
    }
  }

  // ---- Render --------------------------------------------------------------

  render() {
    void this.seq;
    const tiles = this.tiles();
    const items = tiles.filter((t) => t.item);
    const owned = items.filter((t) => t.unlocked).length;
    const signedIn = this.signedIn() || skinSandbox();
    return html`<section
      class="scene-locker hud relative isolate text-white"
      style="--hud: 34 168 240"
      aria-label=${translateText("locker.title")}
    >
      <span class="hud-fill -inset-px" aria-hidden="true"></span>
      <span class="hud-ring -inset-px" aria-hidden="true"></span>
      <span class="hud-brackets" aria-hidden="true"></span>
      <header class="locker-head">
        <span class="party-title-pip" aria-hidden="true"></span>
        <h2 class="locker-title">${translateText("locker.title")}</h2>
        <span class="locker-count hud-mono"
          >${translateText("locker.owned_count", {
            owned,
            total: items.length,
          })}</span
        >
        <button
          type="button"
          class="locker-bomb-btn"
          title=${translateText("locker.drop_bomb")}
          aria-label=${translateText("locker.drop_bomb")}
          @click=${() => this.bomb()}
        >
          ${ICON_BOMB}<span class="locker-bomb-label"
            >${translateText("locker.drop_bomb")}</span
          >
        </button>
      </header>
      <div
        class="locker-tabs"
        role="tablist"
        aria-label=${translateText("locker.title")}
        @keydown=${(e: KeyboardEvent) => this.onTabKey(e)}
      >
        ${TABS.map(
          (tab) =>
            html`<button
              type="button"
              role="tab"
              id="locker-tab-${tab}"
              class="locker-tab ${tab === this.tab ? "is-active" : ""}"
              aria-selected=${tab === this.tab ? "true" : "false"}
              aria-controls="locker-items"
              tabindex=${tab === this.tab ? 0 : -1}
              @click=${() => this.pickTab(tab)}
            >
              ${translateText(`locker.tab_${tab}`)}
            </button>`,
        )}
      </div>
      <div
        id="locker-items"
        class="locker-items"
        role="tabpanel"
        aria-labelledby="locker-tab-${this.tab}"
        data-tab=${this.tab}
      >
        ${tiles.map((t) => this.renderTile(t))}
      </div>
      <div class="locker-foot">
        ${
          this.status !== null
            ? html`<p
                class="locker-status ${this.status.tone === "ok" ? "is-ok" : ""}"
                role="status"
              >
                ${this.status.text}
              </p>`
            : !signedIn
              ? html`<button
                  type="button"
                  class="locker-signin"
                  @click=${() => window.showPage?.("page-account")}
                >
                  ${translateText("locker.sign_in_more")} →
                </button>`
              : html`<p class="locker-status is-hint" aria-hidden="true">
                  ${translateText("locker.drop_bomb_hint")}
                </p>`
        }
      </div>
    </section>`;
  }

  private renderTile(t: Tile): TemplateResult {
    const locked = !t.unlocked;
    const label = locked
      ? `${t.name} · ${translateText("locker.locked")}`
      : t.equipped
        ? `${t.name} · ${translateText("locker.equipped")}`
        : t.name;
    return html`<button
      type="button"
      class="locker-tile rarity-${t.rarity} ${t.equipped ? "is-equipped" : ""} ${
        locked ? "is-locked" : ""
      }"
      title=${locked && t.source !== "" ? `${label} · ${t.source}` : label}
      aria-label=${label}
      aria-pressed=${t.equipped ? "true" : "false"}
      @click=${() => this.onTile(t)}
      @pointerenter=${(e: PointerEvent) => this.onTileEnter(e, t)}
      @pointerleave=${(e: PointerEvent) => this.onTileLeave(e)}
      @pointerdown=${(e: PointerEvent) => this.onTileDown(e, t)}
      @pointerup=${(e: PointerEvent) => this.onTileUp(e)}
      @pointercancel=${() => this.endHold()}
      @contextmenu=${(e: Event) => {
        if (this.held || this.holdTimer !== null) e.preventDefault();
      }}
    >
      <span class="locker-art">
        ${t.art(locked)}
        ${locked ? html`<span class="locker-lock">${ICON_LOCK}</span>` : nothing}
        ${
          t.equipped
            ? html`<span
                class="locker-check"
                title=${translateText("locker.equipped")}
                >${ICON_CHECK}</span
              >`
            : nothing
        }
      </span>
      <span class="locker-name">${t.name}</span>
    </button>`;
  }
}

const landSvgs = new Map<string, TemplateResult>();

/** A territory's coastline as a small filled outline. */
function landSvg(id: string): TemplateResult {
  let out = landSvgs.get(id);
  if (out === undefined) {
    const s = territoryShape(id);
    out = html`${svg`<svg viewBox="0 0 ${s.w} ${s.h}" preserveAspectRatio="xMidYMid meet"><path d=${s.path} vector-effect="non-scaling-stroke"></path></svg>`}`;
    landSvgs.set(id, out);
  }
  return out;
}

declare global {
  interface HTMLElementTagNameMap {
    "party-locker": PartyLocker;
  }
}
