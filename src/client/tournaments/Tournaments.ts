// Tournament data shown by the Tournaments page. Plain data, no UI: every
// user-visible string is a translation key under "tournaments" in
// resources/lang/en.json.

export type TournamentStatus = "live" | "upcoming" | "finished";
export type RegionId = "emea" | "na" | "apac";
export type MatchDay = "friday" | "saturday" | "sunday";

export interface TournamentRegion {
  id: RegionId;
  /** Key of the short name ("EMEA"), the full name under `${nameKey}_full`. */
  nameKey: string;
  matchDay: MatchDay;
  /**
   * Match start time as posted on the Discord #schedule (24h clock). Discord
   * shows each viewer the time in their own time zone.
   */
  matchTime: string;
  /** Regional map pool, as keys under "map" in en.json (e.g. "unitedstates"). */
  maps: readonly string[];
}

export interface TournamentLinks {
  /**
   * Tournament Discord invite. null hides the "Join the Discord" button and
   * shows a disabled "Discord link coming soon" state instead.
   */
  discord: string | null;
  registrationEmail: string;
}

/** One dated stage on the organiser's official schedule. */
export interface TournamentStage {
  /** Key under the tournament's keyPrefix, e.g. "stage_emea_opening". */
  key: string;
  region: RegionId | "ir" | "all";
  /** First and last day of the stage, ISO dates (YYYY-MM-DD). */
  from: string;
  to: string;
}

export interface Tournament {
  id: string;
  /** Prefix of this tournament's own strings, e.g. "tournaments.kon_duos". */
  keyPrefix: string;
  organiser: string;
  mode: "duos";
  status: TournamentStatus;
  /** First day of play, ISO date (YYYY-MM-DD). */
  startDate: string;
  /** Dated stages from the organiser's official schedule, in order. */
  stages: readonly TournamentStage[];
  regions: readonly TournamentRegion[];
  prizePool: string;
  /** Each winning player's equal share of the pool. */
  prizeShare: string;
  /** Extra PLUT for 2nd, 3rd and 4th place, on top of the pool. */
  plutPlacements: readonly [number, number, number];
  /** Special maps playable in every region (keys under "map"). */
  specialMaps: readonly string[];
  registrationOpen: boolean;
  /** Day registration closed, ISO date (YYYY-MM-DD). */
  registrationClosedOn: string;
  /** Teams registered across all regions. */
  teamCount: number;
  /** Matches played and scheduled so far, as on the organiser's website. */
  matchesPlayed: number;
  matchesTotal: number;
  links: TournamentLinks;
  /** Live bracket: who has qualified where. See BRACKET below. */
  bracket?: Bracket;
  /** Match results, newest first per region. See RESULTS below. */
  results?: readonly MatchResult[];
  /** Registered teams. See TEAMS below. */
  teams?: readonly RegisteredTeam[];
  /** The organiser's live results page. */
  resultsUrl?: string;
}

// --- Bracket ----------------------------------------------------------------

/** Every qualifying place in the tournament. IR = Interregional winner. */
export type SlotId =
  | "EMEA1"
  | "EMEA2"
  | "EMEA3"
  | "NA1"
  | "NA2"
  | "NA3"
  | "APAC1"
  | "IR";

export type BracketMatchId =
  | "emea_opening"
  | "emea_elite"
  | "emea_cq"
  | "emea_cf"
  | "na_regional"
  | "apac_q"
  | "apac_finals"
  | "playoff";

export interface BracketSlot {
  region: RegionId | "ir";
  /** Team tag once the place is won; null while it is still to be decided. */
  team: string | null;
  /** The place is decided but the organisers have not named the team yet. */
  tbc?: boolean;
  /** Match that decides this place. */
  from: BracketMatchId;
}

export interface BracketMatch {
  region: RegionId | "ir";
  /** Key of the stage in `Tournament.stages` that dates this match. */
  stage: string;
  /** Played and its results are final. */
  done: boolean;
  /** Teams announced for this match (tags). */
  entrants?: readonly string[];
  /**
   * Where `entrants` come from when it is not the organiser's website, as a
   * key under the tournament's keyPrefix (e.g. "br_src_announcement").
   */
  entrantsSource?: string;
  /**
   * Teams whose place in this match the sources disagree on. They get no
   * status badge (neither entrant nor eliminated) until it is settled.
   */
  disputed?: readonly string[];
  /** Places that enter this match (e.g. the playoff's EMEA3 + NA1–NA3). */
  inputs?: readonly SlotId[];
  /** Places this match decides. */
  slots?: readonly SlotId[];
  /** Where teams go next: the bracket draws a line to each. */
  to: readonly (BracketMatchId | SlotId)[];
}

export interface Bracket {
  matches: Readonly<Record<BracketMatchId, BracketMatch>>;
  slots: Readonly<Record<SlotId, BracketSlot>>;
  /** The four Grand Final places, in display order. */
  grandFinal: readonly SlotId[];
  /** Stage key of the Grand Final. */
  grandFinalStage: string;
  /** Champion's tag once the Grand Final is played. */
  champion: string | null;
}

/*
 * BRACKET: the one place to update results. The Bracket tab and the Grand
 * Final preview on the Overview tab are drawn from this object.
 *
 *  - A match has been played:      set its `done: true`.
 *  - A team wins a place:           set `slots.<ID>.team` to its tag
 *                                   (e.g. slots.EMEA2.team = "ROYS") and
 *                                   remove `tbc`.
 *  - A place is decided but the organisers have not named the team yet:
 *                                   keep `team: null`, set `tbc: true`
 *                                   (shown as "TBC").
 *  - Entrants of a match are announced: list their tags in `entrants`.
 *  - The Grand Final is won:        set `champion` to the winning tag.
 *
 * Team tags are shown exactly as written (they are names, not translated
 * text). Match dates come from the stage named by `stage`.
 */
export const BRACKET: Bracket = {
  matches: {
    emea_opening: {
      region: "emea",
      stage: "stage_emea_opening",
      done: true,
      to: ["emea_elite", "emea_cq"],
    },
    emea_elite: {
      region: "emea",
      stage: "stage_emea_opening",
      done: true,
      slots: ["EMEA1"],
      to: ["EMEA1", "emea_cf"],
    },
    emea_cq: {
      region: "emea",
      stage: "stage_emea_contender_q",
      done: true,
      to: ["emea_cf"],
    },
    emea_cf: {
      region: "emea",
      stage: "stage_emea_contender_final",
      done: false,
      // Not on the organiser's website yet: entrants from the organiser's
      // Discord announcement of 28 November. GER sits out round 1 (penalty).
      entrants: ["ROYS", "YOR", "Bears", "ATR", "LBU", "CYN", "NIMP", "GER"],
      entrantsSource: "br_src_announcement",
      // The website shows Exl and PL as Contender Qualifier winners and Duck
      // as an Elite Bracket non-winner, but the announcement leaves them out.
      disputed: ["Exl", "PL", "Duck"],
      slots: ["EMEA2", "EMEA3"],
      to: ["EMEA2", "playoff"],
    },
    na_regional: {
      region: "na",
      stage: "stage_na_regional",
      done: true,
      slots: ["NA1", "NA2", "NA3"],
      to: ["playoff"],
    },
    apac_q: {
      region: "apac",
      stage: "stage_apac_qualifiers",
      done: true,
      to: ["apac_finals"],
    },
    apac_finals: {
      region: "apac",
      stage: "stage_apac_finals",
      done: false,
      entrants: ["GOF", "CAC", "D-LUX", "BUL"],
      slots: ["APAC1"],
      to: ["APAC1"],
    },
    playoff: {
      region: "ir",
      stage: "stage_playoff",
      done: false,
      inputs: ["EMEA3", "NA1", "NA2", "NA3"],
      slots: ["IR"],
      to: ["IR"],
    },
  },
  slots: {
    // Elite Bracket winner, per the organiser's website.
    EMEA1: { region: "emea", team: "NKVD", from: "emea_elite" },
    EMEA2: { region: "emea", team: null, from: "emea_cf" },
    EMEA3: { region: "emea", team: null, from: "emea_cf" },
    NA1: { region: "na", team: "MH", from: "na_regional" },
    NA2: { region: "na", team: "ZIL", from: "na_regional" },
    NA3: { region: "na", team: "UNC", from: "na_regional" },
    APAC1: { region: "apac", team: null, from: "apac_finals" },
    IR: { region: "ir", team: null, from: "playoff" },
  },
  grandFinal: ["EMEA1", "EMEA2", "APAC1", "IR"],
  grandFinalStage: "stage_grand_final",
  champion: null,
};

// --- Results ----------------------------------------------------------------

/** Format of a played match, shown as a badge. */
export type ResultFormat =
  | "opening"
  | "ft2w"
  | "ft2wp"
  | "ft2wpp"
  | "sd"
  | "bo3";

export interface MatchResult {
  /**
   * Match name: the key res_<name> under the tournament's keyPrefix. Several
   * rounds of one stage share a name and differ by `round`.
   */
  name: string;
  region: RegionId | "ir";
  /** The bracket card this match belongs to. */
  bracket: BracketMatchId;
  /** Optional key of a round label, e.g. "res_r1_a" ("Round 1 · Group A"). */
  round?: string;
  format: ResultFormat;
  done: boolean;
  /** Teams in the match with their game wins (ignored while not done). */
  teams: readonly (readonly [tag: string, wins: number])[];
  /** Places still to be decided that enter this match (e.g. EMEA3). */
  awaiting?: readonly SlotId[];
  /** Tags that qualified from this match. */
  qualified?: readonly string[];
  /** Key of a short note under the match. */
  note?: string;
}

const zero = (...tags: string[]) => tags.map((t) => [t, 0] as const);

/*
 * RESULTS: every match, newest first within each region, from the organiser's
 * live website (https://kon-quest.lovable.app/tournament). Wins are game wins.
 * Upcoming matches list their announced teams.
 */
export const RESULTS: readonly MatchResult[] = [
  // Interregional
  {
    name: "playoff",
    region: "ir",
    bracket: "playoff",
    format: "ft2w",
    done: false,
    teams: zero("MH", "ZIL", "UNC"),
    awaiting: ["EMEA3"],
  },
  // EMEA
  {
    name: "emea_cf",
    region: "emea",
    bracket: "emea_cf",
    // 8 entrants: the handbook's Ft2W++ (Ft2W+ is for 5-7 teams).
    format: "ft2wpp",
    done: false,
    teams: zero("ROYS", "YOR", "Bears", "ATR", "LBU", "CYN", "NIMP", "GER"),
    note: "res_note_cf",
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r_final",
    format: "sd",
    done: true,
    teams: [
      ["Exl", 0],
      ["LBU", 1],
      ["PL", 0],
      ["ANAR", 0],
      ["CZSK", 0],
      ["GER", 0],
    ],
    qualified: ["LBU"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r5_upper3",
    format: "sd",
    done: true,
    teams: [
      ["Exl", 0],
      ["LBU", 0],
      ["PL", 0],
      ["CYN", 1],
    ],
    qualified: ["CYN"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r4_upper2",
    format: "sd",
    done: true,
    teams: [
      ["Exl", 0],
      ["PL", 0],
      ["YOR", 1],
      ["CYN", 0],
    ],
    qualified: ["YOR"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r3_upper1",
    format: "sd",
    done: true,
    teams: [
      ["PL", 0],
      ["YOR", 0],
      ["CYN", 0],
      ["NIMP", 1],
    ],
    qualified: ["NIMP"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r3_lower2",
    format: "sd",
    done: true,
    teams: [
      ["LBU", 1],
      ["ANAR", 0],
      ["CZSK", 0],
      ["GER", 0],
    ],
    qualified: ["LBU"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r3_lower1",
    format: "sd",
    done: true,
    teams: [
      ["Exl", 1],
      ["LBU", 0],
      ["ANAR", 0],
      ["CZSK", 0],
      ["GER", 0],
    ],
    qualified: ["Exl"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r2_b",
    format: "sd",
    done: true,
    teams: [
      ["LBU", 0],
      ["ANAR", 0],
      ["CYN", 0],
      ["NIMP", 1],
    ],
    qualified: ["NIMP"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r2_a",
    format: "sd",
    done: true,
    teams: [
      ["PL", 0],
      ["YOR", 1],
      ["CZSK", 0],
      ["GER", 0],
    ],
    qualified: ["YOR"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r1_b",
    format: "sd",
    done: true,
    teams: [
      ["LBU", 0],
      ["ANAR", 0],
      ["CYN", 1],
      ["NIMP", 0],
    ],
    qualified: ["CYN"],
  },
  {
    name: "emea_cq",
    region: "emea",
    bracket: "emea_cq",
    round: "res_r1_a",
    format: "sd",
    done: true,
    teams: [
      ["PL", 1],
      ["YOR", 0],
      ["CZSK", 0],
      ["GER", 0],
    ],
    qualified: ["PL"],
  },
  {
    name: "emea_elite",
    region: "emea",
    bracket: "emea_elite",
    format: "ft2w",
    done: true,
    teams: [
      ["Bears", 1],
      ["ROYS", 1],
      ["Duck", 1],
      ["NKVD", 2],
    ],
    qualified: ["NKVD"],
  },
  {
    // The website also lists ORZ (an APAC team) here; left out as a glitch.
    name: "emea_opening",
    region: "emea",
    bracket: "emea_opening",
    format: "opening",
    done: true,
    teams: zero(
      "ATR",
      "Exl",
      "Bears",
      "KLPD",
      "LBU",
      "DEEP",
      "PL",
      "ANAR",
      "ROYS",
      "YOR",
      "CZSK",
      "CYN",
      "Duck",
      "GER",
      "SUZ",
      "NIMP",
      "NKVD",
    ),
    note: "res_note_emea_opening",
  },
  // North America
  {
    name: "na_third",
    region: "na",
    bracket: "na_regional",
    format: "sd",
    done: true,
    teams: [
      ["Uhh", 0],
      ["SYN", 0],
      ["UNC", 1],
      ["DUX", 0],
    ],
    qualified: ["UNC"],
  },
  {
    name: "na_remaining",
    region: "na",
    bracket: "na_regional",
    format: "sd",
    done: true,
    teams: [
      ["Uhh", 0],
      ["SYN", 0],
      ["ZIL", 1],
      ["UNC", 0],
      ["DUX", 0],
    ],
    qualified: ["ZIL"],
  },
  {
    name: "na_regional",
    region: "na",
    bracket: "na_regional",
    format: "ft2wp",
    done: true,
    teams: [
      ["Uhh", 0],
      ["MH", 2],
      ["SYN", 0],
      ["ZIL", 0],
      ["UNC", 0],
      ["DUX", 0],
    ],
    qualified: ["MH", "ZIL"],
  },
  // APAC
  {
    name: "apac_finals",
    region: "apac",
    bracket: "apac_finals",
    format: "ft2w",
    done: false,
    teams: zero("GOF", "CAC", "D-LUX", "BUL"),
  },
  {
    name: "apac_sd",
    region: "apac",
    bracket: "apac_q",
    format: "sd",
    done: true,
    teams: [
      ["DA", 0],
      ["D-LUX", 1],
      ["ORZ", 0],
      ["GOF", 0],
      ["RAJ", 0],
    ],
    qualified: ["D-LUX"],
  },
  {
    name: "apac_seed3",
    region: "apac",
    bracket: "apac_q",
    format: "bo3",
    done: true,
    teams: [
      ["GOF", 2],
      ["Ashey", 0],
    ],
    qualified: ["GOF"],
  },
  {
    // The website shows "Qualified: BUL · Ashey"; the organiser said on
    // Discord that Ashey is a mistake (it is not in the Regional Finals).
    name: "apac_ft2w",
    region: "apac",
    bracket: "apac_q",
    format: "ft2wp",
    done: true,
    teams: [
      ["DA", 0],
      ["D-LUX", 0],
      ["BUL", 2],
      ["ORZ", 0],
      ["Ashey", 1],
      ["GOF", 1],
      ["RAJ", 0],
    ],
    qualified: ["BUL"],
    note: "res_note_ashey",
  },
  {
    name: "apac_opening",
    region: "apac",
    bracket: "apac_q",
    format: "opening",
    done: true,
    teams: zero("GOF", "CAC", "D-LUX", "BUL", "RAJ", "ORZ", "Ashey", "DA"),
  },
];

// --- Teams ------------------------------------------------------------------

export interface RegisteredTeam {
  /** Tag used in the bracket and results. */
  tag: string;
  /** Full team name, when it differs from the tag. */
  name?: string;
  region: RegionId;
}

/*
 * TEAMS: every registered duo, from the organiser's registration list. Team
 * tags, names and regions only: the code is public, so no players' Discord
 * names, OpenFront IDs or organiser notes here (owner's decision).
 */
export const TEAMS: readonly RegisteredTeam[] = [
  // EMEA (18)
  { tag: "ATR", region: "emea" },
  { tag: "Exl", region: "emea" },
  { tag: "Astra", region: "emea" },
  {
    tag: "Bears",
    region: "emea",
  },
  {
    tag: "KLPD",
    region: "emea",
  },
  { tag: "LBU", region: "emea" },
  { tag: "DEEP", region: "emea" },
  { tag: "PL", region: "emea" },
  { tag: "ANAR", region: "emea" },
  { tag: "ROYS", region: "emea" },
  { tag: "YOR", region: "emea" },
  {
    tag: "CZSK",
    name: "Czech and Slovak community",
    region: "emea",
  },
  {
    tag: "CYN",
    region: "emea",
  },
  {
    tag: "Duck",
    name: "Hey Racoon",
    region: "emea",
  },
  { tag: "GER", region: "emea" },
  { tag: "NIMP", region: "emea" },
  {
    tag: "NKVD",
    region: "emea",
  },
  { tag: "SUZ", region: "emea" },
  // North America (7)
  { tag: "Uhh", region: "na" },
  {
    tag: "SYN",
    name: "Syndicate",
    region: "na",
  },
  { tag: "ZIL", region: "na" },
  {
    tag: "MH",
    name: "Midnight Hunters",
    region: "na",
  },
  {
    tag: "UNC",
    region: "na",
  },
  { tag: "DUX", region: "na" },
  { tag: "Better", region: "na" },
  // APAC (8)
  {
    tag: "GOF",
    name: "Good of Future",
    region: "apac",
  },
  {
    tag: "D-LUX",
    region: "apac",
  },
  { tag: "BUL", region: "apac" },
  {
    tag: "RAJ",
    name: "Romeo and Juliet",
    region: "apac",
  },
  {
    tag: "CAC",
    name: "Couscous & Croissants",
    region: "apac",
  },
  { tag: "ORZ", region: "apac" },
  { tag: "Ashey", region: "apac" },
  {
    tag: "DA",
    name: "Dumbledore's Army",
    region: "apac",
  },
];

/** Where a team stands, derived from BRACKET and RESULTS. */
export type TeamStanding =
  | { kind: "slot"; slot: SlotId; grandFinal: boolean }
  | { kind: "match"; match: BracketMatchId }
  | { kind: "out" }
  | null;

/**
 * A team's standing: a place it has won, the next match it is announced for,
 * "out" when its region's next stage is set without it after it played, or
 * null when the sources do not say.
 */
export function teamStanding(
  team: RegisteredTeam,
  b: Bracket,
  results: readonly MatchResult[],
): TeamStanding {
  for (const [id, s] of Object.entries(b.slots) as [SlotId, BracketSlot][]) {
    if (s.team === team.tag) {
      return { kind: "slot", slot: id, grandFinal: b.grandFinal.includes(id) };
    }
  }
  const matches = Object.entries(b.matches) as [BracketMatchId, BracketMatch][];
  for (const [id, m] of matches) {
    if (!m.done && m.entrants?.includes(team.tag)) {
      return { kind: "match", match: id };
    }
  }
  if (matches.some(([, m]) => m.disputed?.includes(team.tag))) return null;
  const played = results.some(
    (r) => r.done && r.teams.some(([tag]) => tag === team.tag),
  );
  if (!played) return null;
  const own = matches.filter(([, m]) => m.region === team.region);
  const settled =
    own.every(([, m]) => m.done || m.entrants !== undefined) &&
    Object.values(b.slots).every(
      (s) =>
        s.region !== team.region || !b.matches[s.from].done || s.team !== null,
    );
  return settled ? { kind: "out" } : null;
}

export const TOURNAMENTS: readonly Tournament[] = [
  {
    id: "kon-quest-duos-2026",
    keyPrefix: "tournaments.kon_duos",
    organiser: "KON_QUEST",
    mode: "duos",
    status: "live",
    // EMEA's Opening Round (Friday) was the first match of the opening
    // weekend; NA followed on Saturday 21 and APAC on Sunday 22 November.
    startDate: "2026-11-20",
    // Dates from the organiser's #schedule post on the tournament Discord.
    stages: [
      {
        key: "stage_emea_opening",
        region: "emea",
        from: "2026-11-20",
        to: "2026-11-20",
      },
      {
        key: "stage_na_regional",
        region: "na",
        from: "2026-11-21",
        to: "2026-11-21",
      },
      {
        key: "stage_apac_qualifiers",
        region: "apac",
        from: "2026-11-22",
        to: "2026-11-22",
      },
      {
        key: "stage_emea_contender_q",
        region: "emea",
        from: "2026-11-27",
        to: "2026-11-27",
      },
      {
        key: "stage_emea_contender_final",
        region: "emea",
        from: "2026-12-04",
        to: "2026-12-06",
      },
      {
        key: "stage_apac_finals",
        region: "apac",
        from: "2026-12-04",
        to: "2026-12-06",
      },
      {
        key: "stage_playoff",
        region: "ir",
        from: "2026-12-04",
        to: "2026-12-06",
      },
      {
        key: "stage_grand_final",
        region: "all",
        from: "2026-12-11",
        to: "2026-12-13",
      },
    ],
    regions: [
      {
        id: "emea",
        nameKey: "tournaments.region_emea",
        matchDay: "friday",
        matchTime: "19:00",
        maps: [
          "europeclassic",
          "benelux",
          "achiran",
          "crimea",
          "france",
          "germany",
          "italia",
          "lisbon",
        ],
      },
      {
        id: "na",
        nameKey: "tournaments.region_na",
        matchDay: "saturday",
        matchTime: "19:00",
        maps: [
          "unitedstates",
          "faroeislands",
          "iceland",
          "lemnos",
          "tierradelfuego",
          "deglaciatedantarctica",
          "manicouagan",
        ],
      },
      {
        id: "apac",
        nameKey: "tournaments.region_apac",
        matchDay: "sunday",
        matchTime: "10:00",
        maps: [
          "eastasia",
          "korea",
          "levant",
          "yellowsea",
          "yenisei",
          "china",
          "australia",
        ],
      },
    ],
    // €100 as announced in the Discord's #what-is-the-prize and confirmed by
    // the owner.
    prizePool: "€100",
    prizeShare: "€50",
    plutPlacements: [300, 200, 100],
    specialMaps: ["pluto", "milkyway", "pangaea", "world"],
    // Registration closes when each region's first match begins; play has
    // started in every region.
    registrationOpen: false,
    registrationClosedOn: "2026-11-20",
    // Registered duos on the organiser's website (TEAMS below lists them).
    teamCount: 33,
    matchesPlayed: 19,
    matchesTotal: 20,
    links: {
      // DISCORD INVITE: put the tournament's invite URL here, e.g.
      // "https://discord.gg/xxxxxxx". While null the page shows
      // "Discord link coming soon".
      discord: null,
      registrationEmail: "duos.tournament.registration@gmail.com",
    },
    bracket: BRACKET,
    results: RESULTS,
    teams: TEAMS,
    resultsUrl: "https://kon-quest.lovable.app/tournament",
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Most recent Friday on or before `d` (local midnight). */
function weekendStart(d: Date): number {
  const back = (d.getDay() + 2) % 7; // Fri 0, Sat 1, Sun 2, Mon 3 … Thu 6
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
}

/**
 * Week of play (1-based) on `now`. Matches are played on Fri/Sat/Sun, so a
 * week runs Friday to Thursday and a whole match weekend shares one number.
 */
export function tournamentWeek(t: Tournament, now = new Date()): number {
  const start = weekendStart(parseIsoDate(t.startDate));
  const days = Math.round((weekendStart(now) - start) / DAY_MS);
  return Math.max(1, Math.floor(days / 7) + 1);
}

/** Whether the stage's last day is before `now` (local date). */
export function stageFinished(s: TournamentStage, now = new Date()): boolean {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return parseIsoDate(s.to).getTime() < today.getTime();
}

/** Whether `now` (local date) falls within the stage's days. */
export function stageToday(s: TournamentStage, now = new Date()): boolean {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const t = today.getTime();
  return (
    parseIsoDate(s.from).getTime() <= t && t <= parseIsoDate(s.to).getTime()
  );
}

export function stageDates(s: TournamentStage): [Date, Date] {
  return [parseIsoDate(s.from), parseIsoDate(s.to)];
}

export function isoDate(iso: string): Date {
  return parseIsoDate(iso);
}

export function tournamentStartDate(t: Tournament): Date {
  return parseIsoDate(t.startDate);
}

// Indexed by Date.getDay(): Sunday is 0.
const WEEKDAYS: readonly (MatchDay | null)[] = [
  "sunday",
  null,
  null,
  null,
  null,
  "friday",
  "saturday",
];

/** The match day that falls on `now` (local time), if any. */
export function matchDayToday(now = new Date()): MatchDay | null {
  return WEEKDAYS[now.getDay()];
}

export interface TournamentGroups {
  live: Tournament[];
  upcoming: Tournament[];
  finished: Tournament[];
}

export function groupTournaments(
  list: readonly Tournament[] = TOURNAMENTS,
): TournamentGroups {
  const groups: TournamentGroups = { live: [], upcoming: [], finished: [] };
  for (const t of list) groups[t.status].push(t);
  return groups;
}

export function tournamentById(id: string): Tournament | undefined {
  return TOURNAMENTS.find((t) => t.id === id);
}
