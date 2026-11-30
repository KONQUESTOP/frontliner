// The host's Create / Edit match dialog on the Tournaments page. Light DOM
// (Tailwind) so it can reuse the Create Lobby settings (<game-config-settings>:
// map picker, mode, teams, tribes, nations, toggles, disabled units). Appended
// to <body> above the Tournaments overlay; keys stay inside it.

import {
  Difficulty,
  Duos,
  GameMapSize,
  GameMapType,
  GameMode,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { TeamCountConfig } from "@openfront/engine-api/Schemas";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import "../components/GameConfigSettings";
import "../components/InputCard";
import "../components/ToggleInputCard";
import { translateText } from "../Translate";
import {
  getBotsForCompactMap,
  getRandomMapType,
  getUpdatedDisabledUnits,
  parseBoundedFloatFromInput,
  parseBoundedIntegerFromInput,
  preventDisallowedKeys,
  toOptionalNumber,
} from "../utilities/GameConfigHelpers";
import {
  type MatchConfig,
  type MatchEntry,
  type MatchInput,
  matchApi,
  type TournamentMatch,
} from "./MatchesApi";
import { signupErrorText } from "./Signups";

const t = (key: string, params?: Record<string, string | number>) =>
  translateText(`tournament_matches.${key}`, params);

export interface StagePreset {
  /** Bracket id stored with the match, e.g. "emea_cf" or "grand_final". */
  id: string;
  label: string;
}

export interface EditorTeam {
  id: string;
  tag: string;
  name: string;
}

// Create Lobby's on/off settings (its labels), by group. The doomsday clock
// is left out on purpose: tournament matches never use it.
const RULE_TOGGLES = [
  ["game_settings.instant_build", "instantBuild"],
  ["game_settings.random_spawn", "randomSpawn"],
  ["game_settings.compact_map", "compactMap"],
  ["game_settings.water_nukes", "waterNukes"],
] as const;
const ECONOMY_TOGGLES = [
  ["host_modal.donate_gold", "donateGold"],
  ["host_modal.donate_troops", "donateTroops"],
  ["game_settings.infinite_gold", "infiniteGold"],
  ["game_settings.infinite_troops", "infiniteTroops"],
] as const;
const PLAYER_TOGGLES = [
  ["host_modal.anonymous_players", "anonymizeNames"],
] as const;
const TOGGLES = [...RULE_TOGGLES, ...ECONOMY_TOGGLES, ...PLAYER_TOGGLES];
type ToggleKey = (typeof TOGGLES)[number][1];

/**
 * Create Lobby's on/off + number settings, with its labels, limits and the
 * value a card starts at when switched on. `value` is what the card shows
 * (minutes, %, millions); config() converts it to the GameConfig unit.
 */
interface NumberSetting {
  labelKey: string;
  min: number;
  max: number;
  step: number | string;
  def: number;
  placeholder: string;
  integer: boolean;
  zeroLabel?: string;
}
const NUMBER_SETTINGS = {
  maxTimer: {
    labelKey: "game_settings.max_timer",
    min: 1,
    max: 120,
    step: 1,
    def: 30,
    placeholder: "mins",
    integer: true,
  },
  overtime: {
    labelKey: "game_settings.overtime",
    min: 1,
    max: 120,
    step: 1,
    def: 30,
    placeholder: "mins",
    integer: true,
  },
  winThreshold: {
    labelKey: "game_settings.win_threshold",
    min: 10,
    max: 99.9,
    step: "0.1",
    def: 80,
    placeholder: "80",
    integer: false,
  },
  spawnImmunity: {
    labelKey: "host_modal.player_immunity_duration",
    min: 0,
    max: 120,
    step: 1,
    def: 5,
    placeholder: "mins",
    integer: true,
  },
  customAlliances: {
    labelKey: "game_settings.custom_alliances",
    min: 0,
    max: 15,
    step: 1,
    def: 0,
    placeholder: "mins",
    integer: true,
    zeroLabel: "public_game_modifier.disable_alliances",
  },
  goldMultiplier: {
    labelKey: "game_settings.gold_multiplier",
    min: 0.1,
    max: 1000,
    step: "any",
    def: 2,
    placeholder: "2.0x",
    integer: false,
  },
  startingGold: {
    labelKey: "game_settings.starting_gold",
    min: 0.1,
    max: 1000,
    step: "any",
    def: 5,
    placeholder: "5",
    integer: false,
  },
} satisfies Record<string, NumberSetting>;
type NumberKey = keyof typeof NUMBER_SETTINGS;
type NumberState = Record<NumberKey, { on: boolean; value?: number }>;

const off = (): NumberState => ({
  maxTimer: { on: false },
  overtime: { on: false },
  winThreshold: { on: false },
  spawnImmunity: { on: false },
  customAlliances: { on: false },
  goldMultiplier: { on: false },
  startingGold: { on: false },
});

/** A stored number setting → its card (null/absent: off). */
function loaded(v: number | null | undefined, scale = 1) {
  return v === null || v === undefined
    ? { on: false }
    : { on: true, value: Math.round((v / scale) * 1000) / 1000 };
}

/** Public ids typed into a card: comma/space separated, at most 200. */
function parseIds(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
    .slice(0, 200);
}

/** ms → the value of an <input type="datetime-local"> (local time). */
function toLocalInput(ms: number | null): string {
  if (ms === null) return "";
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

@customElement("tournament-match-editor")
export class TournamentMatchEditor extends LitElement {
  @property({ attribute: false }) tournament = "";
  @property({ attribute: false }) tournamentName = "";
  /** Sign-up tournaments: approved teams; null for a static tournament. */
  @property({ attribute: false }) teams: EditorTeam[] | null = null;
  @property({ attribute: false }) stages: StagePreset[] = [];
  /** Team size of the tournament (2 = Duos default). */
  @property({ attribute: false }) teamSize = 2;
  /** Set to edit; otherwise a new match. */
  @property({ attribute: false }) match: TournamentMatch | null = null;
  @property({ attribute: false }) onSaved: (m: TournamentMatch) => void =
    () => {};

  @state() private label = "";
  @state() private bracket: string | null = null;
  @state() private entry: MatchEntry = "open";
  @state() private teamIds: string[] = [];
  @state() private scheduled = false;
  @state() private scheduledAt = "";
  @state() private maxPlayers = 8;
  @state() private gameMap: GameMapType = GameMapType.World;
  @state() private useRandomMap = false;
  @state() private gameMode: GameMode = GameMode.Team;
  @state() private teamCount: TeamCountConfig = Duos;
  @state() private difficulty: Difficulty = Difficulty.Medium;
  @state() private bots = 0;
  @state() private nations = 0;
  @state() private flags: Record<ToggleKey, boolean> = {
    instantBuild: false,
    randomSpawn: false,
    donateGold: false,
    donateTroops: false,
    infiniteGold: false,
    infiniteTroops: false,
    compactMap: false,
    waterNukes: false,
    anonymizeNames: false,
  };
  @state() private nums: NumberState = off();
  /** Seconds between Start and the game; empty: right away. */
  @state() private startDelay: number | undefined = undefined;
  @state() private whitelist = false;
  @state() private allowedIds = "";
  @state() private reveals = false;
  @state() private revealIds = "";
  @state() private disabledUnits: UnitType[] = [];
  @state() private busy = false;
  @state() private error: string | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    const m = this.match;
    if (m !== null) {
      const c = m.config;
      this.label = m.label;
      this.bracket = m.bracket;
      this.entry = m.entry;
      this.teamIds = m.teams.map((x) => x.id);
      this.scheduled = m.scheduledAt !== null;
      this.scheduledAt = toLocalInput(m.scheduledAt);
      this.maxPlayers = c.maxPlayers;
      this.gameMap = c.gameMap as GameMapType;
      this.gameMode = c.gameMode as GameMode;
      this.teamCount = (c.playerTeams ?? Duos) as TeamCountConfig;
      this.difficulty = (c.difficulty ?? Difficulty.Medium) as Difficulty;
      this.bots = c.bots ?? 0;
      this.nations =
        c.nations === undefined || c.nations === "disabled"
          ? 0
          : c.nations === "default"
            ? 1
            : c.nations;
      this.flags = {
        instantBuild: c.instantBuild === true,
        randomSpawn: c.randomSpawn === true,
        donateGold: c.donateGold === true,
        donateTroops: c.donateTroops === true,
        infiniteGold: c.infiniteGold === true,
        infiniteTroops: c.infiniteTroops === true,
        compactMap: c.gameMapSize === GameMapSize.Compact,
        waterNukes: c.waterNukes === true,
        anonymizeNames: c.anonymizeNames === true,
      };
      this.nums = {
        maxTimer: loaded(c.maxTimerValue),
        overtime:
          c.overtime?.enabled === true
            ? { on: true, value: c.overtime.startMinutes ?? 30 }
            : { on: false },
        winThreshold: loaded(c.winThresholdTenths, 10),
        spawnImmunity: loaded(c.spawnImmunityDuration, 600),
        customAlliances: loaded(c.customAllianceDuration),
        goldMultiplier: loaded(c.goldMultiplier),
        startingGold: loaded(c.startingGold, 1_000_000),
      };
      this.startDelay = c.startDelay ?? undefined;
      this.allowedIds = (c.allowedPublicIds ?? []).join(", ");
      this.whitelist = this.allowedIds.length > 0;
      this.revealIds = (c.nameRevealPublicIds ?? []).join(", ");
      this.reveals = this.revealIds.length > 0;
      this.disabledUnits = (c.disabledUnits ?? []) as UnitType[];
    } else {
      const size = this.teamSize;
      this.teamCount = size === 3 ? "Trios" : size === 4 ? "Quads" : Duos;
      this.gameMode = size === 1 ? GameMode.FFA : GameMode.Team;
      this.label = this.stages[0]?.label ?? "";
      this.bracket = this.stages[0]?.id ?? null;
      this.teamIds = (this.teams ?? []).map((x) => x.id);
    }
    this.addEventListener("keydown", this.onKey);
    void this.updateComplete.then(() =>
      this.querySelector<HTMLElement>("[data-match-label]")?.focus(),
    );
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.removeEventListener("keydown", this.onKey);
  }

  /** Keys belong to this dialog while it is open (not the page under it). */
  private onKey = (e: KeyboardEvent) => {
    // Never reaches the Tournaments page's document listener (its Escape
    // and Tab trap belong to the page under this dialog).
    e.stopPropagation();
    if (e.key === "Escape") this.close();
  };

  private close() {
    this.remove();
  }

  /** A number card's value when it is on (null: off). */
  private num(k: NumberKey): number | null {
    const n = this.nums[k];
    return n.on && n.value !== undefined ? n.value : null;
  }

  private config(): MatchConfig {
    const f = this.flags;
    const timer = this.num("maxTimer");
    const overtime = this.num("overtime");
    const win = this.num("winThreshold");
    const immunity = this.num("spawnImmunity");
    const gold = this.num("startingGold");
    const allowed = this.whitelist ? parseIds(this.allowedIds) : [];
    const reveals =
      f.anonymizeNames && this.reveals ? parseIds(this.revealIds) : [];
    return {
      gameMap: this.useRandomMap ? getRandomMapType() : this.gameMap,
      gameMapSize: f.compactMap ? GameMapSize.Compact : GameMapSize.Normal,
      gameMode: this.gameMode,
      playerTeams:
        this.gameMode === GameMode.Team
          ? (this.teamCount as string | number)
          : undefined,
      maxPlayers: this.maxPlayers,
      difficulty: this.difficulty,
      bots: this.bots,
      nations: this.nations > 0 ? this.nations : "disabled",
      instantBuild: f.instantBuild,
      randomSpawn: f.randomSpawn,
      donateGold: f.donateGold,
      donateTroops: f.donateTroops,
      infiniteGold: f.infiniteGold,
      infiniteTroops: f.infiniteTroops,
      disabledUnits: this.disabledUnits,
      maxTimerValue: timer,
      overtime:
        overtime !== null
          ? { enabled: true, startMinutes: overtime }
          : { enabled: false },
      winThresholdTenths: win === null ? null : Math.round(win * 10),
      startDelay: this.startDelay ?? null,
      spawnImmunityDuration:
        immunity === null ? null : Math.round(immunity * 60 * 10),
      customAllianceDuration: this.num("customAlliances"),
      goldMultiplier: this.num("goldMultiplier"),
      startingGold: gold === null ? null : Math.round(gold * 1_000_000),
      waterNukes: f.waterNukes ? true : null,
      anonymizeNames: f.anonymizeNames,
      ...(reveals.length > 0 ? { nameRevealPublicIds: reveals } : {}),
      ...(allowed.length > 0 ? { allowedPublicIds: allowed } : {}),
    };
  }

  private setNum(k: NumberKey, next: { on: boolean; value?: number }) {
    this.nums = { ...this.nums, [k]: next };
  }

  /** Create Lobby's toggle + number card for one setting. */
  private numberCard(k: NumberKey) {
    const spec: NumberSetting = NUMBER_SETTINGS[k];
    const n = this.nums[k];
    const onValue = (e: Event) => {
      const input = e.target as HTMLInputElement;
      const v = spec.integer
        ? parseBoundedIntegerFromInput(input, { min: spec.min, max: spec.max })
        : parseBoundedFloatFromInput(input, { min: spec.min, max: spec.max });
      if (v === undefined) return;
      this.setNum(k, {
        on: n.on,
        // Tenths at most for a percentage, like Create Lobby.
        value: k === "winThreshold" ? Math.round(v * 10) / 10 : v,
      });
    };
    return html`<toggle-input-card
      data-setting=${k}
      .labelKey=${spec.labelKey}
      .checked=${n.on}
      .inputMin=${spec.min}
      .inputMax=${spec.max}
      .inputStep=${spec.step}
      .inputValue=${n.value}
      .inputAriaLabel=${translateText(spec.labelKey)}
      .inputPlaceholder=${
        spec.placeholder === "mins"
          ? translateText("game_settings.mins_placeholder")
          : spec.placeholder
      }
      .defaultInputValue=${spec.def}
      .minValidOnEnable=${spec.min}
      .zeroLabel=${
        spec.zeroLabel ? `(${translateText(spec.zeroLabel)})` : undefined
      }
      .onToggle=${(checked: boolean, value: number | string | undefined) =>
        this.setNum(k, { on: checked, value: toOptionalNumber(value) })}
      .onInput=${spec.integer ? onValue : undefined}
      .onChange=${spec.integer ? undefined : onValue}
      .onKeyDown=${(e: KeyboardEvent) =>
        preventDisallowedKeys(
          e,
          spec.integer ? ["-", "+", "e", "E", "."] : ["-", "+", "e", "E"],
        )}
    ></toggle-input-card>`;
  }

  /** A toggle + text card of public ids (whitelist, name reveals). */
  private idsCard(
    labelKey: string,
    placeholderKey: string,
    on: boolean,
    value: string,
    set: (on: boolean, value: string) => void,
    id: string,
  ) {
    return html`<toggle-input-card
      data-setting=${id}
      .labelKey=${labelKey}
      .checked=${on}
      .inputType=${"text"}
      .inputValue=${value}
      .inputAriaLabel=${translateText(labelKey)}
      .inputPlaceholder=${translateText(placeholderKey)}
      .onToggle=${(checked: boolean) => set(checked, value)}
      .onChange=${(e: Event) => set(on, (e.target as HTMLInputElement).value)}
    ></toggle-input-card>`;
  }

  private toggles(list: readonly (readonly [string, ToggleKey])[]) {
    return list.map(([labelKey, k]) => ({
      labelKey,
      checked: this.flags[k],
    }));
  }

  /** Create Lobby's settings, grouped (the doomsday clock left out). */
  private settingGroups() {
    return [
      {
        titleKey: "tournament_matches.group_rules",
        toggles: this.toggles(RULE_TOGGLES),
        inputCards: [
          this.numberCard("maxTimer"),
          this.numberCard("overtime"),
          this.numberCard("winThreshold"),
          this.numberCard("spawnImmunity"),
          html`<input-card
            data-setting="startDelay"
            .labelKey=${"host_modal.start_delay"}
            .inputMin=${0}
            .inputMax=${600}
            .inputStep=${"1"}
            .inputValue=${this.startDelay}
            .inputAriaLabel=${translateText("host_modal.start_delay")}
            .inputPlaceholder=${"0"}
            .onChange=${(e: Event) => {
              const input = e.target as HTMLInputElement;
              const v = parseBoundedIntegerFromInput(input, {
                min: 0,
                max: 600,
              });
              this.startDelay = v;
              if (v === undefined) input.value = "";
            }}
            .onKeyDown=${(e: KeyboardEvent) =>
              preventDisallowedKeys(e, ["-", "+", "e", "E", "."])}
          ></input-card>`,
        ],
      },
      {
        titleKey: "tournament_matches.group_economy",
        toggles: this.toggles(ECONOMY_TOGGLES),
        inputCards: [
          this.numberCard("goldMultiplier"),
          this.numberCard("startingGold"),
        ],
      },
      {
        titleKey: "tournament_matches.group_players",
        toggles: this.toggles(PLAYER_TOGGLES),
        inputCards: [
          ...(this.flags.anonymizeNames
            ? [
                this.idsCard(
                  "tournament_matches.name_reveals",
                  "host_modal.player_whitelist_placeholder",
                  this.reveals,
                  this.revealIds,
                  (on, v) => {
                    this.reveals = on;
                    this.revealIds = v;
                  },
                  "nameReveals",
                ),
              ]
            : []),
          this.numberCard("customAlliances"),
          ...(this.entry === "open"
            ? [
                this.idsCard(
                  "host_modal.player_whitelist",
                  "host_modal.player_whitelist_placeholder",
                  this.whitelist,
                  this.allowedIds,
                  (on, v) => {
                    this.whitelist = on;
                    this.allowedIds = v;
                  },
                  "whitelist",
                ),
              ]
            : []),
        ],
      },
    ];
  }

  private async save() {
    if (this.busy) return;
    this.error = null;
    const label = this.label.trim();
    if (label.length === 0) {
      this.error = t("error_label");
      return;
    }
    let scheduledAt: number | null = null;
    if (this.scheduled) {
      const ms = new Date(this.scheduledAt).getTime();
      if (!Number.isFinite(ms)) {
        this.error = t("error_time");
        return;
      }
      scheduledAt = ms;
    }
    const body: MatchInput = {
      tournament: this.tournament,
      label,
      bracket: this.bracket,
      entry: this.entry,
      teams: this.entry === "registered" ? this.teamIds : [],
      config: this.config(),
      scheduledAt,
    };
    this.busy = true;
    try {
      const m = this.match;
      let saved: TournamentMatch;
      if (m === null) {
        saved = await matchApi.create(body);
      } else {
        const open = m.status !== "scheduled";
        saved = await matchApi.update(m.id, {
          label: body.label,
          bracket: body.bracket,
          config: m.status === "live" ? undefined : body.config,
          scheduledAt: body.scheduledAt,
          ...(open ? {} : { entry: body.entry, teams: body.teams }),
        });
      }
      this.onSaved(saved);
      this.close();
    } catch (e) {
      this.error = matchErrorText(e);
    } finally {
      this.busy = false;
    }
  }

  private onStage(e: Event) {
    const v = (e.target as HTMLSelectElement).value;
    const s = this.stages.find((x) => x.id === v);
    if (s) {
      this.bracket = s.id;
      this.label = s.label;
    } else {
      this.bracket = null;
    }
  }

  private field(label: string, body: unknown) {
    return html`<label class="flex flex-col gap-1.5">
      <span class="text-xs font-bold uppercase tracking-wider text-white/70"
        >${label}</span
      >
      ${body}
    </label>`;
  }

  private radio(
    name: string,
    value: string,
    checked: boolean,
    text: string,
    onPick: () => void,
    disabled = false,
  ) {
    return html`<label
      class="flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer ${
        checked
          ? "border-malibu-blue/60 bg-malibu-blue/15"
          : "border-white/10 bg-white/5"
      } ${disabled ? "opacity-40 cursor-not-allowed" : ""}"
    >
      <input
        type="radio"
        name=${name}
        value=${value}
        class="mt-1"
        .checked=${checked}
        ?disabled=${disabled}
        @change=${onPick}
      />
      <span class="text-sm text-white">${text}</span>
    </label>`;
  }

  private renderMatchFields() {
    const input =
      "w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm text-white";
    const m = this.match;
    const entryLocked = m !== null && m.status !== "scheduled";
    const teams = this.teams;
    return html`<section class="space-y-4" data-match-fields>
      <div class="grid gap-4 md:grid-cols-2">
        ${
          this.stages.length > 0
            ? this.field(
                t("stage"),
                html`<select
                  class=${input}
                  data-match-stage
                  @change=${(e: Event) => this.onStage(e)}
                >
                  ${this.stages.map(
                    (s) =>
                      html`<option
                        value=${s.id}
                        ?selected=${this.bracket === s.id}
                      >
                        ${s.label}
                      </option>`,
                  )}
                  <option value="" ?selected=${this.bracket === null}>
                    ${t("stage_custom")}
                  </option>
                </select>`,
              )
            : nothing
        }
        ${this.field(
          t("label"),
          html`<input
            class=${input}
            data-match-label
            maxlength="80"
            .value=${this.label}
            placeholder=${t("label_placeholder")}
            @input=${(e: Event) =>
              (this.label = (e.target as HTMLInputElement).value)}
          />`,
        )}
        ${this.field(
          t("max_players"),
          html`<input
            class=${input}
            data-match-max
            type="number"
            min="2"
            max="150"
            .value=${String(this.maxPlayers)}
            @input=${(e: Event) => {
              const v = Number((e.target as HTMLInputElement).value);
              if (Number.isInteger(v) && v >= 2 && v <= 150) {
                this.maxPlayers = v;
              }
            }}
          />`,
        )}
      </div>

      <fieldset class="space-y-2">
        <legend
          class="text-xs font-bold uppercase tracking-wider text-white/70 mb-1.5"
        >
          ${t("start")}
        </legend>
        <div class="grid gap-2 md:grid-cols-2">
          ${this.radio(
            "match-start",
            "host",
            !this.scheduled,
            t("start_host"),
            () => {
              this.scheduled = false;
            },
          )}
          ${this.radio(
            "match-start",
            "scheduled",
            this.scheduled,
            t("start_scheduled"),
            () => {
              this.scheduled = true;
            },
          )}
        </div>
        ${
          this.scheduled
            ? html`<input
                  class=${input}
                  type="datetime-local"
                  data-match-time
                  .value=${this.scheduledAt}
                  @input=${(e: Event) =>
                    (this.scheduledAt = (e.target as HTMLInputElement).value)}
                />
                <p class="text-xs text-white/60">
                  ${t("start_scheduled_hint")}
                </p>`
            : nothing
        }
      </fieldset>

      <fieldset class="space-y-2">
        <legend
          class="text-xs font-bold uppercase tracking-wider text-white/70 mb-1.5"
        >
          ${t("entry")}
        </legend>
        <div class="grid gap-2 md:grid-cols-2">
          ${this.radio(
            "match-entry",
            "open",
            this.entry === "open",
            t("entry_open"),
            () => (this.entry = "open"),
            entryLocked,
          )}
          ${this.radio(
            "match-entry",
            "registered",
            this.entry === "registered",
            t("entry_registered"),
            () => (this.entry = "registered"),
            entryLocked || teams === null,
          )}
        </div>
        ${
          teams === null
            ? html`<p class="text-xs text-white/60">
                ${t("entry_static_hint")}
              </p>`
            : nothing
        }
        ${
          this.entry === "registered" && teams !== null
            ? html`<div class="space-y-1" data-match-teams>
                <p class="text-xs text-white/60">${t("teams_pick")}</p>
                ${
                  teams.length === 0
                    ? html`<p class="text-sm text-white/70">
                        ${t("no_teams")}
                      </p>`
                    : teams.map(
                        (x) =>
                          html`<label
                            class="flex items-center gap-2 text-sm text-white"
                          >
                            <input
                              type="checkbox"
                              ?disabled=${entryLocked}
                              .checked=${this.teamIds.includes(x.id)}
                              @change=${(e: Event) => {
                                const on = (e.target as HTMLInputElement)
                                  .checked;
                                this.teamIds = on
                                  ? [...this.teamIds, x.id]
                                  : this.teamIds.filter((y) => y !== x.id);
                              }}
                            />
                            <b>[${x.tag}]</b> ${x.name}
                          </label>`,
                      )
                }
              </div>`
            : nothing
        }
      </fieldset>
    </section>`;
  }

  render() {
    const locked = this.match?.status === "live";
    return html`<div
      class="fixed inset-0 flex items-center justify-center p-4"
      style="z-index: 100010"
      data-match-editor
    >
      <div
        class="absolute inset-0 bg-black/70 backdrop-blur-sm"
        @click=${() => this.close()}
      ></div>
      <div
        role="dialog"
        aria-modal="true"
        aria-label=${this.match ? t("edit_title") : t("create_title")}
        class="relative flex flex-col w-full max-w-[920px] max-h-[calc(100dvh-32px)] rounded-2xl border border-white/10 bg-[#0c172a] text-white shadow-2xl overflow-hidden"
      >
        <header
          class="flex items-center justify-between gap-3 px-5 py-3 border-b border-white/10"
        >
          <div>
            <h2 class="text-lg font-bold uppercase tracking-wider">
              ${this.match ? t("edit_title") : t("create_title")}
            </h2>
            <p class="text-xs text-white/60">${this.tournamentName}</p>
          </div>
          <button
            class="rounded-lg px-3 py-1.5 bg-white/5 hover:bg-white/10"
            aria-label=${t("close")}
            @click=${() => this.close()}
          >
            ✕
          </button>
        </header>
        <div class="flex-1 overflow-y-auto p-5 space-y-8">
          ${this.renderMatchFields()}
          <game-config-settings
            class="block"
            .locked=${locked}
            .advancedOpen=${true}
            .sectionGapClass=${"space-y-8"}
            .settings=${{
              map: {
                selected: this.gameMap,
                useRandom: this.useRandomMap,
                randomMapDivider: true,
              },
              difficulty: {
                selected: this.difficulty,
                disabled: this.nations === 0,
              },
              gameMode: { selected: this.gameMode },
              teamCount: { selected: this.teamCount },
              options: {
                bots: {
                  value: this.bots,
                  labelKey: "game_settings.bots",
                  disabledKey: "common.disabled",
                },
                nations: {
                  value: this.nations,
                  labelKey: "game_settings.nations",
                  disabledKey: "common.disabled",
                },
                toggles: [],
                inputCards: [],
                groups: this.settingGroups(),
              },
              unitTypes: {
                titleKey: "game_settings.disable_units",
                disabledUnits: this.disabledUnits,
              },
            }}
            @map-selected=${(e: CustomEvent<{ map: GameMapType }>) => {
              this.gameMap = e.detail.map;
              this.useRandomMap = false;
            }}
            @random-map-selected=${() => {
              this.useRandomMap = true;
            }}
            @difficulty-selected=${(
              e: CustomEvent<{ difficulty: Difficulty }>,
            ) => (this.difficulty = e.detail.difficulty)}
            @game-mode-selected=${(e: CustomEvent<{ mode: GameMode }>) =>
              (this.gameMode = e.detail.mode)}
            @team-count-selected=${(
              e: CustomEvent<{ count: TeamCountConfig }>,
            ) => (this.teamCount = e.detail.count)}
            @bots-changed=${(e: CustomEvent<{ value: number }>) => {
              if (Number.isInteger(e.detail.value)) this.bots = e.detail.value;
            }}
            @nations-changed=${(e: CustomEvent<{ value: number }>) => {
              if (Number.isInteger(e.detail.value)) {
                this.nations = e.detail.value;
              }
            }}
            @option-toggle-changed=${(
              e: CustomEvent<{ labelKey: string; checked: boolean }>,
            ) => {
              const k = TOGGLES.find(([l]) => l === e.detail.labelKey)?.[1];
              if (k === undefined) return;
              this.flags = { ...this.flags, [k]: e.detail.checked };
              // Like Create Lobby: a compact map holds fewer bots.
              if (k === "compactMap") {
                this.bots = getBotsForCompactMap(this.bots, e.detail.checked);
              }
            }}
            @unit-toggle-changed=${(
              e: CustomEvent<{ unit: UnitType; checked: boolean }>,
            ) => {
              this.disabledUnits = getUpdatedDisabledUnits(
                this.disabledUnits,
                e.detail.unit,
                e.detail.checked,
              );
            }}
          ></game-config-settings>
        </div>
        <footer
          class="flex flex-wrap items-center justify-end gap-3 px-5 py-3 border-t border-white/10 bg-black/20"
        >
          ${
            this.error
              ? html`<p
                  class="mr-auto text-sm text-red-300"
                  role="alert"
                  data-match-error
                >
                  ${this.error}
                </p>`
              : nothing
          }
          <button
            class="rounded-lg px-4 py-2 bg-white/5 hover:bg-white/10 font-bold"
            @click=${() => this.close()}
          >
            ${t("cancel")}
          </button>
          <button
            class="rounded-lg px-5 py-2 bg-malibu-blue hover:brightness-110 font-bold uppercase tracking-wider disabled:opacity-50"
            data-match-save
            ?disabled=${this.busy}
            @click=${() => void this.save()}
          >
            ${this.match ? t("save") : t("create")}
          </button>
        </footer>
      </div>
    </div>`;
  }
}

const KNOWN = new Set([
  "bad_teams",
  "team_not_approved",
  "no_registered_teams",
  "match_locked",
  "match_not_scheduled",
  "match_not_open",
  "match_empty",
  "match_started",
  "match_room_open",
  "server_at_capacity",
  "bad_config",
  "tournament_not_found",
  "match_not_found",
]);

export function matchErrorText(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === "string" && KNOWN.has(code)) return t(`error.${code}`);
  return signupErrorText(e);
}

declare global {
  interface HTMLElementTagNameMap {
    "tournament-match-editor": TournamentMatchEditor;
  }
}
