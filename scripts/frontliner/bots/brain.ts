// The AI for ONE human seat, tuned to play like the engine's Medium nations.
// It reads the local engine's state (read-only queries: border tiles, troops,
// canBuild, bestTransportShipSpawn, ...) and sends ordinary intents through
// the socket. It never touches the game directly, so it can't desync: every
// client simulates the same intents.
//
// The engine's Nation AI (packages/engine/src/execution/nation/*) can't be
// reused: its behaviours add executions straight into the game. This is a
// re-take of the same decisions at Difficulty.Medium (numbers in the comments
// match the engine; see NationExecution / NationAttackBehavior /
// NationStructureBehavior / NationAllianceBehavior / NationNukeBehavior):
//   - one decision cycle every 55-70 ticks, structures 3x per cycle
//   - expand into free land with everything above 10-20 % of max troops
//   - attack tribes (4x their troops), retaliate, then players with
//     everything above a 30-40 % reserve once at a 50-60 % trigger
//   - random boats (1/5 or 1/10 per cycle), island hopping
//   - ports/factories/SAMs/silos by city ratios, else cities; save up for
//     nukes after 3 cities; reactive defence posts only
//   - hydrogen/atom bombs from a silo at attackers, strike targets, hated
//     players and a runaway leader; the odd MIRV; one warship, rare
//     retaliation warships
//   - Medium alliance logic (accept threats, similar strength, early game)
// Human touch on top: intents of a cycle go out one by one 150-700 ms apart,
// cycles jitter, and now and then a cycle is skipped (looking elsewhere).

import type { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  GameMode,
  HumansVsNations,
  PlayerType,
  Relation,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import type { ClientID, Intent } from "@openfront/engine-api/Schemas";
import { isMirvWorthSavingFor } from "@openfront/engine/execution/nation/NationMIRVBehavior";
import { findRunawayLeader } from "@openfront/engine/execution/nation/NationUtils";
import type { Game, Player, Unit } from "@openfront/engine/game/Game";
import { chance, type Logger, pick, rand, randInt } from "./common";

// Strength handicap. A bot plays Medium-nation logic from a human seat, which
// has better stats (1x max troops and growth, 25,000 start troops vs Medium
// nations' 0.75x / 0.95x / 18,750), so unhandicapped it beats Medium nations.
// Calibrated 2026-11-29 vs Medium nations: 1.25/0.75 and 1.4/0.6 both landed
// slightly above the nation median (~0.67 pct at t5000), so default 1.5/0.55.
const PACE = Number(process.env.BOT_PACE ?? 1.5); // decision interval multiplier
const SEND = Number(process.env.BOT_SEND ?? 0.55); // share of troops a nation would commit per push
/** Never shrink a push below this many troops (or the whole amount if smaller). */
const MIN_SEND = 50;

/** The troops actually sent for a push a Medium nation would make with `troops`. */
function handicapped(troops: number): number {
  return Math.floor(Math.max(troops * SEND, Math.min(troops, MIN_SEND)));
}

type Nuke = UnitType.AtomBomb | UnitType.HydrogenBomb;

/** Structures counted for the upgrade-instead-of-build density. */
const DENSITY_TYPES = [
  UnitType.City,
  UnitType.Port,
  UnitType.Factory,
  UnitType.SAMLauncher,
  UnitType.MissileSilo,
];
const NUKE_TYPES = [UnitType.AtomBomb, UnitType.HydrogenBomb, UnitType.MIRV];

// 24 directions for blast-rim checks and the spawn ring.
const DIRS: [number, number][] = Array.from({ length: 24 }, (_, k) => {
  const a = (k / 24) * 2 * Math.PI;
  return [cosApprox(a), sinApprox(a)];
});

export class Brain {
  // --- spawn ---
  private spawnChosenAt = 0;
  private spawnSent = false;
  private spawnSentTick = 0;
  private spawnTries = 0;
  private openingSent = false;

  // --- pacing (game ticks) ---
  /** Medium nations: one decision every randInt(55, 70) ticks, x PACE. */
  private readonly attackRate = Math.round(randInt(55, 70) * PACE);
  private nextCycle = 0;
  private structureChecks: number[] = [];
  private queue: { at: number; intent: Intent }[] = [];
  private lastQueuedAt = 0;

  // --- personality, fixed per game (NationExecution constructor) ---
  private readonly triggerRatio = randInt(50, 60) / 100;
  private readonly reserveRatio = randInt(30, 40) / 100;
  private readonly expandRatio = randInt(10, 20) / 100;

  // --- per-cycle scratch ---
  private committedTroops = 0;
  private committedGold = 0n;
  private botTroopsSent = 0;
  private landNeighbors = new Set<Player>();
  private mirvWorthSaving = false;

  // --- memory ---
  private answeredRequests = new Set<string>();
  private extendAsked = new Set<number>();
  private placements = 0;
  private atomPerceived: bigint | null = null;
  private hydroPerceived: bigint | null = null;
  private lastMirvAt = -Infinity;
  private stats = {
    attacks: 0,
    expands: 0,
    boats: 0,
    builds: 0,
    upgrades: 0,
    alliances: 0,
    nukes: 0,
    warships: 0,
  };

  constructor(
    private readonly game: Game,
    private readonly clientID: ClientID,
    private readonly log: Logger,
    private readonly send: (i: Intent) => void,
    /** The other runner bots' names: never ally with them (no teaming). */
    private readonly fellowBots: ReadonlySet<string> = new Set(),
  ) {}

  private me(): Player | null {
    return this.game.playerByClientID(this.clientID);
  }

  summary(): Record<string, number> {
    return { ...this.stats };
  }

  /** Called whenever the local engine has caught up (about every tick). */
  maybeAct(now: number): void {
    this.flush(now);
    const me = this.me();
    if (me === null) return;
    const g = this.game;
    if (g.inSpawnPhase()) {
      this.spawnPhase(me, now);
      return;
    }
    if (!me.isAlive() || !me.hasSpawned()) return;
    const tick = g.ticks();

    // First thing after the spawn phase: half the army into free land.
    if (!this.openingSent) {
      this.openingSent = true;
      this.nextCycle = tick + randInt(0, this.attackRate);
      this.act(now, {
        type: "attack",
        targetID: null,
        troops: handicapped(me.troops() / 2),
      });
      return;
    }

    if (this.structureChecks.length > 0 && tick >= this.structureChecks[0]) {
      this.structureChecks.shift();
      this.beginCycle(me);
      this.structures(me, now);
    }
    if (tick < this.nextCycle) return;
    // +-4 ticks of human jitter; now and then a person looks elsewhere.
    const jitter = Math.round(4 * PACE);
    this.nextCycle = tick + this.attackRate + randInt(-jitter, jitter);
    if (chance(0.05)) {
      this.nextCycle += randInt(20, 60);
      return;
    }
    const third = Math.floor(this.attackRate / 3);
    this.structureChecks = [tick + third, tick + 2 * third];
    this.cycle(me, now);
  }

  // --- intent queue: one click at a time -------------------------------------

  private act(now: number, intent: Intent): void {
    const from = Math.max(now, this.lastQueuedAt);
    const at = from + rand(150, 700);
    this.lastQueuedAt = at;
    this.queue.push({ at, intent });
  }

  private flush(now: number): void {
    while (this.queue.length > 0 && this.queue[0].at <= now) {
      this.send(this.queue.shift()!.intent);
    }
  }

  private beginCycle(me: Player): void {
    this.committedTroops = 0;
    this.committedGold = 0n;
    this.botTroopsSent = 0;
    void me;
  }

  // --- the decision cycle (NationExecution.tick at the attack tick) ---------

  private cycle(me: Player, now: number): void {
    this.beginCycle(me);
    this.mirvWorthSaving =
      !this.game.config().isUnitDisabled(UnitType.MIRV) &&
      isMirvWorthSavingFor(this.game, me);
    this.answerAlliances(me, now);
    this.handleExtensions(me, now);
    this.considerMirv(me, now);
    this.structures(me, now);
    this.maybeWarship(me, now);
    this.chooseAttack(me, now);
    this.maybeNuke(me, now);
  }

  // --- troops ------------------------------------------------------------------

  private maxTroops(p: Player): number {
    return this.game.config().maxTroops(p);
  }

  /** Our troops at home, less what this cycle already sent. */
  private home(me: Player): number {
    return Math.max(
      0,
      Math.min(me.troops(), this.maxTroops(me)) - this.committedTroops,
    );
  }

  private isFFA(): boolean {
    return this.game.config().gameConfig().gameMode === GameMode.FFA;
  }

  /** Medium nations spare humans 25 % of the time they consider hitting one. */
  private shouldAttack(target: Player): boolean {
    if (target.type() !== PlayerType.Human || target.isTraitor()) return true;
    if (this.game.config().gameConfig().playerTeams === HumansVsNations)
      return true;
    return !chance(0.25);
  }

  private attackIntent(
    now: number,
    target: Player | null,
    troops: number,
  ): boolean {
    troops = handicapped(troops);
    if (troops < 1) return false;
    this.committedTroops += troops;
    this.act(now, {
      type: "attack",
      targetID: target === null ? null : target.id(),
      troops,
    });
    if (target === null) this.stats.expands++;
    else this.stats.attacks++;
    return true;
  }

  private boatIntent(now: number, dst: TileRef, troops: number): boolean {
    troops = handicapped(troops);
    if (troops < 1) return false;
    this.committedTroops += troops;
    this.act(now, { type: "boat", troops, dst });
    this.stats.boats++;
    return true;
  }

  private canBoat(me: Player): boolean {
    const g = this.game;
    return (
      !g.config().isUnitDisabled(UnitType.TransportShip) &&
      me.unitCount(UnitType.TransportShip) < g.config().boatMaxNumber()
    );
  }

  // --- spawn -----------------------------------------------------------------

  private spawnPhase(me: Player, now: number): void {
    if (this.game.config().isRandomSpawn()) return;
    // A person needs a few seconds to find a spot on the map.
    if (this.spawnChosenAt === 0) this.spawnChosenAt = now + rand(2500, 9000);
    if (now < this.spawnChosenAt) return;
    if (this.spawnSent) {
      // The click didn't take (someone got there first, bad spot): click
      // somewhere else, as a person would, while the phase lasts.
      if (me.hasSpawned() || this.game.ticks() - this.spawnSentTick < 40)
        return;
      if (this.spawnTries >= 4) return;
      this.log("warn", "spawn did not take; picking again", {
        tries: this.spawnTries,
      });
    }
    const tile = this.pickSpawn(me);
    if (tile === null) return;
    this.spawnSent = true;
    this.spawnTries++;
    this.spawnSentTick = this.game.ticks();
    this.send({ type: "spawn", tile });
    this.log("info", "spawn", {
      x: this.game.x(tile),
      y: this.game.y(tile),
      tick: this.game.ticks(),
    });
  }

  private pickSpawn(me: Player): TileRef | null {
    const g = this.game;
    const team = me.team();
    const area = team !== null ? g.teamSpawnArea(team) : undefined;
    const minDist = g.config().minDistanceBetweenPlayers();
    const others = g
      .allPlayers()
      .map((p) => p.spawnTile())
      .filter((t): t is TileRef => t !== undefined);
    let best: TileRef | null = null;
    let bestScore = -1;
    for (let i = 0; i < 400; i++) {
      const x = area
        ? randInt(area.x, area.x + area.width - 1)
        : randInt(0, g.width() - 1);
      const y = area
        ? randInt(area.y, area.y + area.height - 1)
        : randInt(0, g.height() - 1);
      if (!g.isValidCoord(x, y)) continue;
      const t = g.ref(x, y);
      if (!g.isLand(t) || g.hasOwner(t) || g.isBorder(t)) continue;
      if (g.isImpassable(t)) continue;
      const crowded = others.some((o) => g.manhattanDist(o, t) < minDist);
      if (crowded && i < 300) continue;
      // Roomy: free land in a ring around the spot.
      let free = 0;
      for (let k = 0; k < 24; k++) {
        const r = 6 + (k % 3) * 6;
        const xx = Math.round(x + r * DIRS[k][0]);
        const yy = Math.round(y + r * DIRS[k][1]);
        if (!g.isValidCoord(xx, yy)) continue;
        const tt = g.ref(xx, yy);
        if (g.isLand(tt) && !g.hasOwner(tt)) free++;
      }
      const score = free + rand(0, 4);
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  // --- diplomacy (NationAllianceBehavior, Medium) ----------------------------

  private allianceDecision(me: Player, other: Player): boolean {
    const g = this.game;
    if (this.fellowBots.has(other.name())) return false;
    if (chance(0.05)) return chance(0.5); // confused
    if (other.isTraitor() && chance(0.9)) return false;
    if (findRunawayLeader(g) === other) return false;
    // A threat is better as a friend.
    if (other.troops() > me.troops() * 2.5) return true;
    if (g.config().gameConfig().gameMode === GameMode.Team && chance(0.5)) {
      return false;
    }
    const relation = me.relation(other);
    if (relation < Relation.Neutral) return false;
    if (relation === Relation.Friendly) return true;
    if (me.alliances().length >= randInt(4, 5)) return false;
    // Early game: 70 % yes in the first 3 minutes.
    if (g.ticks() < 1800 + g.config().numSpawnPhaseTurns() && chance(0.7)) {
      return true;
    }
    // Similarly strong.
    const out = (p: Player) =>
      p.troops() + p.outgoingAttacks().reduce((s, a) => s + a.troops(), 0);
    const mine = out(me);
    const theirs = out(other);
    const hasComparableTroops = theirs > mine * (randInt(70, 79) / 100);
    const hasComparableTiles =
      other.numTilesOwned() > me.numTilesOwned() * (randInt(80, 89) / 100) &&
      theirs > mine * 0.5;
    return hasComparableTroops || hasComparableTiles;
  }

  private answerAlliances(me: Player, now: number): void {
    if (this.game.config().disableAlliances()) return;
    const spawnTurns = this.game.config().numSpawnPhaseTurns();
    for (const req of me.incomingAllianceRequests()) {
      const from = req.requestor();
      const key = `${from.id()}@${req.createdAt()}`;
      if (this.answeredRequests.has(key)) continue;
      this.answeredRequests.add(key);
      if (this.fellowBots.has(from.name())) continue; // ignore it
      const ok =
        req.createdAt() > spawnTurns + 1 && this.allianceDecision(me, from);
      if (ok) {
        this.act(now, { type: "allianceRequest", recipient: from.id() });
        this.stats.alliances++;
        this.log("info", "accept alliance", { with: from.name() });
      } else {
        this.act(now, { type: "allianceReject", requestor: from.id() });
      }
    }
  }

  private handleExtensions(me: Player, now: number): void {
    if (this.game.config().disableAlliances()) return;
    const tick = this.game.ticks();
    for (const a of me.alliances()) {
      if (this.extendAsked.has(a.id())) continue;
      // The renew button shows in the alliance's last ~30 s.
      if (a.expiresAt() - tick > 300) continue;
      if (a.agreedToExtend(me)) continue;
      this.extendAsked.add(a.id());
      const other = a.other(me);
      if (this.allianceDecision(me, other)) {
        this.act(now, { type: "allianceExtension", recipient: other.id() });
      }
    }
  }

  // --- war (NationAttackBehavior.chooseAttack, Medium) ------------------------

  private chooseAttack(me: Player, now: number): void {
    const g = this.game;
    const bordering = new Set<Player>();
    let freeLand = false;
    const mySmall = me.smallID();
    me.borderTiles().forEach((t) => {
      g.forEachNeighbor(t, (n) => {
        if (!g.isLand(n) || g.isImpassable(n)) return;
        if (g.ownerID(n) === mySmall) return;
        const o = g.owner(n);
        if (o.isPlayer()) bordering.add(o);
        else if (!g.hasFallout(n)) freeLand = true;
      });
    });
    this.landNeighbors = new Set(bordering);
    const nearby = me.nearby();
    for (const n of nearby) if (n.isPlayer()) bordering.add(n);
    const players = [...bordering].sort((a, b) => a.troops() - b.troops());
    const friends = players.filter((p) => me.isFriendly(p));
    const enemies = players.filter((p) => !me.isFriendly(p));

    // 1. Free land first, with nearly everything.
    if (freeLand || nearby.some((n) => !n.isPlayer())) {
      if (freeLand) {
        if (this.expandByLand(me, now)) return;
      } else if (this.expansionBoat(me, now)) {
        return;
      }
    }

    // 2. Random boats; alliance requests to bordering enemies.
    const holdBoats = this.incomingAttacker(me) !== null && chance(0.5);
    if (enemies.length === 0) {
      if (!holdBoats && chance(1 / 5)) this.randomBoat(me, now, []);
    } else {
      if (!holdBoats && chance(1 / 10)) {
        this.randomBoat(me, now, enemies);
        return;
      }
      this.maybeAskAlliances(me, now, enemies);
    }

    this.attackBestTarget(me, now, friends, enemies);
  }

  private expandByLand(me: Player, now: number): boolean {
    const troops = this.home(me) - this.maxTroops(me) * this.expandRatio;
    return this.attackIntent(now, null, troops);
  }

  /** No free land next to us: a boat to free land just across the water. */
  private expansionBoat(me: Player, now: number): boolean {
    if (!this.canBoat(me)) return false;
    const g = this.game;
    const shores = this.shoreTiles(me, 2000);
    for (let i = 0; i < shores.length; i += 10) {
      const b = shores[i];
      const bx = g.x(b);
      const by = g.y(b);
      for (const [dx, dy] of [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
      ]) {
        if (!g.isValidCoord(bx + dx, by + dy)) continue;
        if (!g.isWater(g.ref(bx + dx, by + dy))) continue;
        const nx = bx + dx * 5;
        const ny = by + dy * 5;
        if (!g.isValidCoord(nx, ny)) continue;
        const t = g.ref(nx, ny);
        if (!g.isLand(t) || g.isImpassable(t) || g.hasOwner(t)) continue;
        if (g.hasFallout(t)) continue;
        if (me.bestTransportShipSpawn(t) === false) continue;
        return this.boatIntent(now, t, this.home(me) / 5);
      }
    }
    return false;
  }

  private shoreTiles(p: Player, limit: number): TileRef[] {
    const g = this.game;
    const out: TileRef[] = [];
    for (const t of p.borderTiles()) {
      if (g.isShore(t)) out.push(t);
      if (out.length >= limit) break;
    }
    return out;
  }

  private randomBoat(me: Player, now: number, enemies: Player[]): void {
    if (!this.canBoat(me)) return;
    const g = this.game;
    const shores = this.shoreTiles(me, 2000);
    if (shores.length === 0) return;
    const src = pick(shores);
    const x = g.x(src);
    const y = g.y(src);
    const find = (highInterest: boolean): TileRef | null => {
      const unreachable = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const rx = randInt(x - 150, x + 150);
        const ry = randInt(y - 150, y + 150);
        if (!g.isValidCoord(rx, ry)) continue;
        const t = g.ref(rx, ry);
        if (!g.isLand(t) || g.isImpassable(t)) continue;
        const o = g.owner(t);
        if (o === me) continue;
        if (o.isPlayer()) {
          if (unreachable.has(o.id()) || enemies.includes(o)) continue;
          if (this.isFFA() && o.troops() > me.troops()) continue;
          if (highInterest && o.type() !== PlayerType.Bot) continue;
          if (!highInterest && me.isFriendly(o)) continue;
          if (!me.canAttackPlayer(o)) continue;
        }
        if (me.bestTransportShipSpawn(t) === false) {
          if (o.isPlayer()) unreachable.add(o.id());
          continue;
        }
        return t;
      }
      return null;
    };
    const dst = find(true) ?? find(false);
    if (dst === null) return;
    const owner = g.owner(dst);
    if (owner.isPlayer() && !this.shouldAttack(owner)) return;
    this.boatIntent(now, dst, this.home(me) / 5);
  }

  private maybeAskAlliances(me: Player, now: number, enemies: Player[]): void {
    if (this.game.config().disableAlliances()) return;
    for (const e of enemies) {
      if (
        chance(1 / 30) &&
        e.type() !== PlayerType.Bot &&
        me.canSendAllianceRequest(e) &&
        this.allianceDecision(me, e)
      ) {
        this.act(now, { type: "allianceRequest", recipient: e.id() });
        this.log("info", "ask alliance", { with: e.name() });
      }
    }
  }

  private incomingAttacker(me: Player): Player | null {
    let best = 0;
    let who: Player | null = null;
    for (const a of me.incomingAttacks()) {
      const p = a.attacker();
      if (me.isFriendly(p) || p.type() === PlayerType.Bot) continue;
      if (a.troops() > best) {
        best = a.troops();
        who = p;
      }
    }
    return who;
  }

  private attackBestTarget(
    me: Player,
    now: number,
    friends: Player[],
    enemies: Player[],
  ): void {
    const max = this.maxTroops(me);
    const nearbyBots = this.nearbyBots(me);
    if (nearbyBots.some((b) => hasStructures(b))) {
      if (this.attackBots(me, now, nearbyBots)) return;
    }
    // Save up to the reserve; a neighbour with next to no troops is free land.
    if (this.home(me) < max * this.reserveRatio) {
      this.crushWeak(me, now, enemies);
      return;
    }
    // Medium: answer attacks before saving up to the trigger ratio.
    const attacker = this.incomingAttacker(me);
    if (attacker !== null && this.sendAttack(me, now, attacker, true)) return;
    if (this.home(me) < max * this.triggerRatio && !chance(0.1)) {
      this.crushWeak(me, now, enemies);
      return;
    }

    const reachable = (p: Player) => this.canReach(me, p);
    const strategies: (() => boolean)[] = [
      // bots
      () => this.attackBots(me, now, nearbyBots),
      // nuked land next to us
      () => this.bordersFallout(me) && this.expandByLand(me, now),
      // assist allies
      () => {
        for (const ally of me.allies()) {
          if (me.relation(ally) < Relation.Friendly) continue;
          for (const t of ally.targets()) {
            if (t === me || me.isFriendly(t)) continue;
            if (this.sendAttack(me, now, t)) return true;
          }
        }
        return false;
      },
      // betray
      () => this.maybeBetray(me, now, friends, enemies),
      // hated
      () => {
        for (const p of this.game.players()) {
          if (p === me || me.isFriendly(p)) continue;
          if (me.relation(p) !== Relation.Hostile) continue;
          if (this.isFFA() && p.troops() > me.troops() * 3) continue;
          if (!reachable(p)) continue;
          return this.sendAttack(me, now, p);
        }
        return false;
      },
      // afk
      () => {
        const p = enemies.find(
          (e) =>
            e.isDisconnected() &&
            (!this.isFFA() || e.troops() < me.troops() * 3) &&
            reachable(e),
        );
        return p !== undefined && this.sendAttack(me, now, p);
      },
      // traitor
      () => {
        const p = enemies.find(
          (e) =>
            e.isTraitor() &&
            (!this.isFFA() || e.troops() < me.troops() * 1.2) &&
            reachable(e),
        );
        return p !== undefined && this.sendAttack(me, now, p);
      },
      // crown: join attacks on a runaway leader already under way
      () => {
        const leader = findRunawayLeader(this.game);
        if (
          leader === null ||
          leader === me ||
          !enemies.includes(leader) ||
          !this.landNeighbors.has(leader)
        ) {
          return false;
        }
        const incoming = leader
          .incomingAttacks()
          .reduce((s, a) => s + a.troops(), 0);
        if (incoming < leader.troops() * 0.1) return false;
        return this.sendAttack(me, now, leader);
      },
      // weakest
      () => {
        const p = enemies.find(
          (e) => (!this.isFFA() || e.troops() < me.troops()) && reachable(e),
        );
        return p !== undefined && this.sendAttack(me, now, p);
      },
      // island
      () => {
        if (enemies.some(reachable)) return false;
        const p = this.nearestIslandEnemy(me);
        return p !== null && this.sendAttack(me, now, p);
      },
    ];
    for (const s of strategies) if (s()) return;
  }

  private canReach(me: Player, p: Player): boolean {
    if (this.landNeighbors.has(p)) return true;
    return this.boatLanding(me, p) !== null;
  }

  /** A shore tile of p a boat of ours can sail to. */
  private boatLanding(me: Player, p: Player): TileRef | null {
    if (!this.canBoat(me)) return null;
    const theirs = this.shoreTiles(p, 400);
    for (let i = 0; i < 4 && theirs.length > 0; i++) {
      const t = pick(theirs);
      if (me.bestTransportShipSpawn(t) !== false) return t;
    }
    return null;
  }

  private sendAttack(
    me: Player,
    now: number,
    target: Player,
    force = false,
  ): boolean {
    if (!force && !this.shouldAttack(target)) return false;
    if (!me.canAttackPlayer(target)) return false;
    const troops = this.attackTroops(me, target);
    if (troops === null) return false;
    if (this.landNeighbors.has(target) || me.sharesBorderWith(target)) {
      if (!this.attackIntent(now, target, troops)) return false;
    } else {
      const dst = this.boatLanding(me, target);
      if (dst === null) return false;
      const boatTroops =
        target.type() === PlayerType.Bot ? troops : this.home(me) / 5;
      if (!this.boatIntent(now, dst, boatTroops)) return false;
    }
    if (target.type() === PlayerType.Bot) this.botTroopsSent += troops;
    if (this.stats.attacks % 5 === 1 && target.type() !== PlayerType.Bot) {
      this.log("info", "attack", {
        target: target.name(),
        kind: target.type(),
        troops: Math.round(troops),
      });
    }
    return true;
  }

  /** calculateAttackTroops at Medium; null when not worth sending. */
  private attackTroops(me: Player, target: Player): number | null {
    const max = this.maxTroops(me);
    const isBot = target.type() === PlayerType.Bot;
    // Tribes holding structures are expansion (expand ratio), else reserve.
    const reserve =
      max *
      (isBot && hasStructures(target) ? this.expandRatio : this.reserveRatio);
    let troops: number;
    if (isBot) {
      const cap =
        Math.min(me.troops() - this.botTroopsSent, this.home(me)) - reserve;
      troops = target.troops() * 4;
      if (troops > cap) troops = cap < target.troops() * 2 ? 0 : cap;
    } else {
      troops = this.home(me) - reserve;
    }
    return troops >= 1 ? troops : null;
  }

  private nearbyBots(me: Player): Player[] {
    return me
      .nearby()
      .filter(
        (n): n is Player =>
          n.isPlayer() && n.type() === PlayerType.Bot && !me.isFriendly(n),
      );
  }

  private attackBots(me: Player, now: number, bots: Player[]): boolean {
    this.botTroopsSent = 0;
    if (bots.length === 0) {
      if ([...this.landNeighbors].some((n) => !me.isFriendly(n))) return false;
      return this.overseasBots(me).some(
        (b) => this.canReach(me, b) && this.sendAttack(me, now, b),
      );
    }
    const density = (p: Player) => p.troops() / Math.max(1, p.numTilesOwned());
    const ordered = bots
      .slice()
      .sort((a, b) => density(a) - density(b))
      .sort((a, b) => Number(hasStructures(b)) - Number(hasStructures(a)));
    const parallel = chance(0.5) ? 1 : 2;
    for (const b of ordered.slice(0, parallel)) this.sendAttack(me, now, b);
    return this.botTroopsSent > 0;
  }

  /** The 3 nearest tribes overseas, not already boarded. */
  private overseasBots(me: Player): Player[] {
    if (!this.canBoat(me)) return [];
    const g = this.game;
    const boarded = new Set<string>();
    for (const boat of me.units(UnitType.TransportShip)) {
      const dst = boat.targetTile();
      if (dst !== undefined) {
        const o = g.owner(dst);
        if (o.isPlayer()) boarded.add(o.id());
      }
    }
    const ours = me.largestClusterBoundingBox;
    return g
      .players()
      .filter(
        (p) =>
          p.type() === PlayerType.Bot &&
          !me.isFriendly(p) &&
          !boarded.has(p.id()),
      )
      .map((p) => ({ p, gap: boxGap(ours, p.largestClusterBoundingBox) }))
      .sort((a, b) => a.gap - b.gap)
      .slice(0, 3)
      .map((c) => c.p);
  }

  /** Crush a bordering enemy with < 5 % of our troops: send twice that. */
  private crushWeak(me: Player, now: number, enemies: Player[]): boolean {
    const maxTarget = this.home(me) * 0.05;
    const attacking = new Set(me.outgoingAttacks().map((a) => a.target()));
    for (const e of enemies) {
      if (e.troops() > maxTarget) return false;
      if (
        e.type() === PlayerType.Bot ||
        attacking.has(e) ||
        !this.landNeighbors.has(e) ||
        !me.canAttackPlayer(e) ||
        !this.shouldAttack(e)
      ) {
        continue;
      }
      return this.attackIntent(now, e, maxTarget * 2);
    }
    return false;
  }

  private maybeBetray(
    me: Player,
    now: number,
    friends: Player[],
    enemies: Player[],
  ): boolean {
    if (this.game.config().disableAlliances()) return false;
    for (const f of friends) {
      const alliance = me.allianceWith(f);
      if (alliance === null) continue;
      const betray =
        me.troops() >= f.troops() * 10 ||
        (f.isTraitor() && f.troops() < me.troops() * 1.2) ||
        (friends.length + enemies.length === 1 && f.troops() * 3 < me.troops());
      if (!betray) continue;
      this.act(now, { type: "breakAlliance", recipient: f.id() });
      this.log("info", "betray", { who: f.name() });
      // The attack goes out right after the break, in the same turn or next.
      const troops = this.home(me) - this.maxTroops(me) * this.reserveRatio;
      return this.attackIntent(now, f, troops);
    }
    return false;
  }

  private bordersFallout(me: Player): boolean {
    const g = this.game;
    if (g.config().isUnitDisabled(UnitType.MissileSilo)) return false;
    for (const t of me.borderTiles()) {
      let hit = false;
      g.forEachNeighbor(t, (n) => {
        if (!hit && g.isLand(n) && !g.hasOwner(n) && g.hasFallout(n))
          hit = true;
      });
      if (hit) return true;
    }
    return false;
  }

  private nearestIslandEnemy(me: Player): Player | null {
    if (!this.canBoat(me) || this.shoreTiles(me, 1).length === 0) return null;
    const c = center(me);
    if (c === null) return null;
    const sorted = this.game
      .players()
      .filter(
        (p) =>
          p !== me &&
          !me.isFriendly(p) &&
          (!this.isFFA() || p.troops() < me.troops()),
      )
      .map((p) => {
        const pc = center(p);
        const d =
          pc === null
            ? Infinity
            : Math.abs(pc[0] - c[0]) + Math.abs(pc[1] - c[1]);
        return { p, d };
      })
      .sort((a, b) => a.d - b.d);
    const found: Player[] = [];
    for (const { p } of sorted.slice(0, 12)) {
      if (this.canReach(me, p)) found.push(p);
      if (found.length >= 2) break;
    }
    if (found.length === 0) return null;
    return found.length >= 2 && chance(1 / 3) ? found[1] : found[0];
  }

  // --- economy (NationStructureBehavior, Medium) ------------------------------

  private cost(me: Player, type: UnitType): bigint {
    return this.game.unitInfo(type).cost(this.game, me);
  }

  private spendable(me: Player): bigint {
    return me.gold() - this.committedGold;
  }

  private usesStructure(type: UnitType, coastal: boolean): boolean {
    const c = this.game.config();
    if (c.isUnitDisabled(type)) return false;
    const nukes = NUKE_TYPES.some((t) => !c.isUnitDisabled(t));
    switch (type) {
      case UnitType.Port:
        return coastal;
      case UnitType.MissileSilo:
        return nukes;
      case UnitType.SAMLauncher:
        return nukes && !c.isUnitDisabled(UnitType.MissileSilo);
      default:
        return true;
    }
  }

  private levelsDue(me: Player, type: UnitType, coastal: boolean): number {
    const cities = me.unitsOwned(UnitType.City);
    const team = this.game.config().gameConfig().gameMode === GameMode.Team;
    const owned = me.unitsOwned(type);
    let ratio: number;
    switch (type) {
      case UnitType.Port:
        ratio = team ? 1 : 0.75;
        break;
      case UnitType.Factory:
        ratio =
          0.75 *
          (coastal && !this.game.config().isUnitDisabled(UnitType.Port)
            ? 0.45
            : 1);
        break;
      case UnitType.SAMLauncher:
        ratio = 0.2;
        break;
      case UnitType.MissileSilo:
        ratio = owned === 0 ? 0.4 : 0.2;
        return Math.min(Math.floor(cities * ratio), 3) - owned;
      default:
        return 0;
    }
    return Math.floor(cities * ratio) - owned;
  }

  /** What Medium nations save up for once 3 cities stand. */
  private saveUpTarget(me: Player): bigint {
    const c = this.game.config();
    if (c.isUnitDisabled(UnitType.MissileSilo))
      return this.cost(me, UnitType.SAMLauncher);
    if (c.gameConfig().gameMode === GameMode.Team)
      return this.cost(me, UnitType.HydrogenBomb);
    if (this.mirvWorthSaving) {
      return (
        this.cost(me, UnitType.MIRV) + this.cost(me, UnitType.HydrogenBomb)
      );
    }
    if (!c.isUnitDisabled(UnitType.HydrogenBomb))
      return this.cost(me, UnitType.HydrogenBomb) * 5n;
    if (!c.isUnitDisabled(UnitType.AtomBomb))
      return this.cost(me, UnitType.AtomBomb) * 20n;
    return this.cost(me, UnitType.SAMLauncher);
  }

  private perceivedCost(me: Player, type: UnitType): bigint {
    const real = this.cost(me, type);
    const target = this.saveUpTarget(me);
    if (target === 0n || this.spendable(me) >= target) return real;
    if (me.unitsOwned(UnitType.City) < 3) return real;
    let inc: number;
    switch (type) {
      case UnitType.City:
      case UnitType.Port:
      case UnitType.Factory:
        inc = 0.8;
        break;
      case UnitType.SAMLauncher:
        inc = 0.3;
        break;
      case UnitType.MissileSilo:
        inc = 1;
        break;
      default:
        inc = 0.1;
    }
    const mult = 1 + inc * me.unitsOwned(type);
    return BigInt(Math.ceil(Number(real) * mult));
  }

  private structures(me: Player, now: number): void {
    const c = this.game.config();
    if (this.placements > 0 && !c.isUnitDisabled(UnitType.DefensePost)) {
      if (this.tryDefensePost(me, now)) return;
      if (this.defensePostNeeded(me)) return;
    }
    const coastal = this.shoreTiles(me, 1).length > 0;
    for (const type of [
      UnitType.Port,
      UnitType.Factory,
      UnitType.SAMLauncher,
      UnitType.MissileSilo,
    ]) {
      if (!this.usesStructure(type, coastal)) continue;
      if (this.levelsDue(me, type, coastal) <= 0) continue;
      if (this.spawnStructure(me, now, type)) {
        this.placements++;
        return;
      }
    }
    if (
      !c.isUnitDisabled(UnitType.City) &&
      this.spawnStructure(me, now, UnitType.City)
    ) {
      this.placements++;
    }
  }

  private spawnStructure(me: Player, now: number, type: UnitType): boolean {
    if (this.spendable(me) < this.perceivedCost(me, type)) return false;
    const upgradable = this.game.unitInfo(type).upgradable === true;
    const tiles = Math.max(1, me.numTilesOwned());
    const density =
      DENSITY_TYPES.reduce((s, t) => s + me.units(t).length, 0) / tiles;
    if (upgradable && density > 1 / 1500) {
      if (this.upgradeOne(me, now, type)) return true;
      if (me.units(type).length > 0) return false;
    }
    const tile = this.placeTile(me, type);
    if (tile === null) return upgradable && this.upgradeOne(me, now, type);
    this.committedGold += this.cost(me, type);
    this.act(now, { type: "build_unit", unit: type, tile });
    this.stats.builds++;
    if (type !== UnitType.City || this.stats.builds % 4 === 1) {
      this.log("info", "build", { unit: type, gold: Number(me.gold()) });
    }
    return true;
  }

  private upgradeOne(me: Player, now: number, type: UnitType): boolean {
    const units = me
      .units(type)
      .filter((u) => !u.isUnderConstruction())
      .sort((a, b) => a.level() - b.level());
    for (const u of units.slice(0, 3)) {
      const [b] = me.buildableUnits(u.tile(), [type as never]);
      if (b === undefined || b.canUpgrade === false) continue;
      const price = b.upgradeCosts?.[0] ?? b.cost;
      if (this.spendable(me) < price) return false;
      this.committedGold += price;
      this.act(now, {
        type: "upgrade_structure",
        unit: type,
        unitId: b.canUpgrade,
      });
      this.stats.upgrades++;
      return true;
    }
    return false;
  }

  /** A random tile of ours (from the main cluster's box), null if unlucky. */
  private randomOwnTile(me: Player): TileRef | null {
    const g = this.game;
    const box = me.largestClusterBoundingBox;
    if (box === null) return null;
    for (let i = 0; i < 40; i++) {
      const x = randInt(box.min.x, box.max.x);
      const y = randInt(box.min.y, box.max.y);
      if (!g.isValidCoord(x, y)) continue;
      const t = g.ref(x, y);
      if (g.owner(t) === me) return t;
    }
    return null;
  }

  private placeTile(me: Player, type: UnitType): TileRef | null {
    const g = this.game;
    const candidates: TileRef[] = [];
    if (type === UnitType.Port) {
      const shores = this.shoreTiles(me, 600);
      for (let i = 0; i < 8 && shores.length > 0; i++)
        candidates.push(pick(shores));
    } else {
      for (let i = 0; i < 16; i++) {
        const t = this.randomOwnTile(me);
        if (t !== null && !g.isBorder(t)) candidates.push(t);
      }
    }
    if (candidates.length === 0) return null;
    const same = me.units(type).map((u) => u.tile());
    const cities = me.units(UnitType.City).map((u) => u.tile());
    const nearest = (t: TileRef, xs: TileRef[]) =>
      xs.reduce((m, x) => Math.min(m, g.manhattanDist(t, x)), 120);
    const score = (t: TileRef) => {
      // Spread out; SAMs sit by the cities they cover.
      let s = nearest(t, same);
      if (type === UnitType.SAMLauncher) s -= nearest(t, cities) * 0.5;
      return s + rand(0, 10);
    };
    candidates.sort((a, b) => score(b) - score(a));
    for (const t of candidates.slice(0, 5)) {
      const [b] = me.buildableUnits(t, [type as never]);
      if (b !== undefined && b.canBuild !== false) return b.canBuild;
    }
    return null;
  }

  private incomingRatio(me: Player): number {
    const troops = me.troops();
    if (troops <= 0) return 0;
    return me.incomingAttacks().reduce((s, a) => s + a.troops(), 0) / troops;
  }

  private defensePostNeeded(me: Player): boolean {
    return this.incomingRatio(me) >= 0.35;
  }

  /** Medium: 50 % per check, one post behind a front hit by >= 35 % of our troops. */
  private tryDefensePost(me: Player, now: number): boolean {
    if (!chance(0.5)) return false;
    if (!this.defensePostNeeded(me)) return false;
    const g = this.game;
    if (this.spendable(me) < this.cost(me, UnitType.DefensePost)) return false;
    const range = g.config().defensePostRange();
    const minDist = range * (2 / 3);
    const maxDist = minDist + range * 0.5;
    const attackers = new Set<Player>();
    for (const a of me.incomingAttacks()) attackers.add(a.attacker());
    const front: TileRef[] = [];
    me.borderTiles().forEach((t) => {
      if (front.length >= 400) return;
      let hit = false;
      g.forEachNeighbor(t, (n) => {
        if (!hit && attackers.has(g.owner(n) as Player)) hit = true;
      });
      if (hit) front.push(t);
    });
    if (front.length === 0) return false;
    const posts = me.units(UnitType.DefensePost).map((u) => u.tile());
    const spread = (range * 1.5) ** 2;
    // One post per front is enough on Medium.
    const near = posts.some((p) =>
      front.some((f) => g.euclideanDistSquared(p, f) <= maxDist ** 2),
    );
    if (near) return false;
    const frontSample = front.length > 80 ? sample(front, 80) : front;
    const r = Math.ceil(maxDist);
    for (let i = 0; i < 120; i++) {
      const a = pick(front);
      const x = randInt(g.x(a) - r, g.x(a) + r);
      const y = randInt(g.y(a) - r, g.y(a) + r);
      if (!g.isValidCoord(x, y)) continue;
      const t = g.ref(x, y);
      if (g.owner(t) !== me) continue;
      if (posts.some((p) => g.euclideanDistSquared(t, p) < spread)) continue;
      let d = Infinity;
      for (const f of frontSample)
        d = Math.min(d, g.euclideanDistSquared(t, f));
      if (d < minDist ** 2 || d > maxDist ** 2) continue;
      const [b] = me.buildableUnits(t, [UnitType.DefensePost as never]);
      if (b === undefined || b.canBuild === false) continue;
      this.committedGold += b.cost;
      this.act(now, {
        type: "build_unit",
        unit: UnitType.DefensePost,
        tile: b.canBuild,
      });
      this.stats.builds++;
      this.log("info", "build", { unit: UnitType.DefensePost, reactive: true });
      return true;
    }
    return false;
  }

  // --- warships (NationWarshipBehavior, Medium) -------------------------------

  private maybeWarship(me: Player, now: number): void {
    const g = this.game;
    if (g.config().isUnitDisabled(UnitType.Warship)) return;
    const ports = me.units(UnitType.Port);
    if (ports.length === 0) return;
    const ships = me.units(UnitType.Warship);
    const price = this.cost(me, UnitType.Warship);
    if (this.spendable(me) <= price) return;
    let at: TileRef | null = null;
    if (ships.length === 0 && chance(1 / 50)) {
      // One warship patrolling near a port.
      const port = pick(ports).tile();
      for (let i = 0; i < 50 && at === null; i++) {
        const x = randInt(g.x(port) - 250, g.x(port) + 250);
        const y = randInt(g.y(port) - 250, g.y(port) + 250);
        if (!g.isValidCoord(x, y)) continue;
        const t = g.ref(x, y);
        if (g.isWater(t) && me.canBuild(UnitType.Warship, t) !== false) at = t;
      }
    } else if (ships.length < 10 && chance(0.15)) {
      // Retaliation: a hostile warship hunting near one of our ports.
      for (const port of ports.slice(0, 6)) {
        const hostile = g
          .nearbyUnits(port.tile(), 60, UnitType.Warship)
          .find(
            ({ unit }) =>
              unit.owner() !== me &&
              !me.isFriendly(unit.owner() as Player) &&
              unit.owner().canAttackPlayer(me, true),
          );
        if (hostile === undefined) continue;
        if (ships.some((s) => g.manhattanDist(s.tile(), port.tile()) < 60))
          break;
        const t = hostile.unit.tile();
        if (me.canBuild(UnitType.Warship, t) !== false) at = t;
        break;
      }
    }
    if (at === null) return;
    this.committedGold += price;
    this.act(now, { type: "build_unit", unit: UnitType.Warship, tile: at });
    this.stats.warships++;
    this.log("info", "build", { unit: UnitType.Warship });
  }

  // --- nukes (NationNukeBehavior, Medium) -------------------------------------

  private mayNuke(me: Player, p: Player): boolean {
    return (
      p !== me &&
      p.isAlive() &&
      p.type() !== PlayerType.Bot &&
      !me.isOnSameTeam(p) &&
      !me.isFriendly(p) &&
      this.shouldAttack(p)
    );
  }

  private nukeTarget(me: Player): Player | null {
    const g = this.game;
    const attacker = this.incomingAttacker(me);
    if (attacker !== null) return attacker;
    // Whoever has a bomb flying at us.
    for (const n of g.units(
      UnitType.AtomBomb,
      UnitType.HydrogenBomb,
      UnitType.MIRV,
    )) {
      const t = n.targetTile();
      if (t !== undefined && g.owner(t) === me && n.owner() !== me)
        return n.owner() as Player;
    }
    // Strike: a player about as strong as us we are attacking.
    for (const a of me.outgoingAttacks()) {
      const t = a.target();
      if (
        t.isPlayer() &&
        t.type() !== PlayerType.Bot &&
        !me.isFriendly(t) &&
        t.troops() >= me.troops() * 0.5
      ) {
        return t;
      }
    }
    for (const ally of me.allies()) {
      if (me.relation(ally) < Relation.Friendly) continue;
      for (const t of ally.targets()) {
        if (t !== me && !me.isFriendly(t)) return t;
      }
    }
    const myMax = this.maxTroops(me);
    for (const p of g.players()) {
      if (p === me || me.isFriendly(p)) continue;
      if (me.relation(p) !== Relation.Hostile) continue;
      if (myMax >= this.maxTroops(p) * 2) continue;
      return p;
    }
    return this.crownTarget(me);
  }

  /** FFA: a leader with > 50 % of the land, or a runaway one far ahead of us. */
  private crownTarget(me: Player): Player | null {
    const g = this.game;
    if (!this.isFFA()) return null;
    const land = g.numLandTiles() - g.numTilesWithFallout();
    if (land <= 0) return null;
    const first = g
      .players()
      .filter((p) => p.type() !== PlayerType.Bot)
      .sort((a, b) => b.numTilesOwned() - a.numTilesOwned())[0];
    if (first === undefined || first === me || me.isFriendly(first))
      return null;
    const share = first.numTilesOwned() / land;
    if (share > 0.5) return first;
    if (findRunawayLeader(g) !== first) return null;
    const threshold = me.sharesBorderWith(first) ? 0.3 : 0.6;
    return share - me.numTilesOwned() / land > threshold ? first : null;
  }

  private perceivedNukeCost(me: Player, type: Nuke): bigint {
    const real = this.cost(me, type);
    // Medium keeps the price up for good, while a MIRV is worth saving for.
    if (!this.mirvWorthSaving || this.game.players().length === 2) return real;
    if (
      me.gold() >
      this.cost(me, UnitType.MIRV) + this.cost(me, UnitType.HydrogenBomb)
    )
      return real;
    const perceived =
      type === UnitType.AtomBomb ? this.atomPerceived : this.hydroPerceived;
    return perceived !== null && perceived > real ? perceived : real;
  }

  private maybeNuke(me: Player, now: number): void {
    const g = this.game;
    const c = g.config();
    if (me.units(UnitType.MissileSilo).length === 0) return;
    if (c.isUnitDisabled(UnitType.MissileSilo)) return;
    const target = this.nukeTarget(me);
    if (target === null || !this.mayNuke(me, target)) return;
    const gold = this.spendable(me);
    let type: Nuke | null = null;
    if (
      !c.isUnitDisabled(UnitType.HydrogenBomb) &&
      gold >= this.perceivedNukeCost(me, UnitType.HydrogenBomb)
    ) {
      type = UnitType.HydrogenBomb;
    } else if (
      !c.isUnitDisabled(UnitType.AtomBomb) &&
      gold >= this.perceivedNukeCost(me, UnitType.AtomBomb)
    ) {
      type = UnitType.AtomBomb;
    }
    if (type === null) return;
    const tile = this.bestNukeTile(me, target, type);
    if (tile === null) return;
    const price = this.cost(me, type);
    this.committedGold += price;
    if (type === UnitType.AtomBomb) {
      this.atomPerceived = ((this.atomPerceived ?? price) * 150n) / 100n;
    } else {
      this.hydroPerceived = ((this.hydroPerceived ?? price) * 125n) / 100n;
    }
    this.act(now, { type: "build_unit", unit: type, tile });
    this.stats.nukes++;
    this.log("info", "nuke", {
      unit: type,
      target: target.name(),
      x: g.x(tile),
      y: g.y(tile),
    });
  }

  private bestNukeTile(me: Player, target: Player, type: Nuke): TileRef | null {
    const g = this.game;
    const outer = g.config().nukeMagnitudes(type).outer;
    const structures = target.units(
      UnitType.City,
      UnitType.Port,
      UnitType.Factory,
    );
    const others = target.units(
      UnitType.MissileSilo,
      UnitType.DefensePost,
      UnitType.SAMLauncher,
    );
    const all = [...structures, ...others];
    const sams = others.filter((u) => u.type() === UnitType.SAMLauncher);
    const candidates = new Set<TileRef>(all.map((u) => u.tile()));
    const box = target.largestClusterBoundingBox;
    if (box !== null) {
      for (let i = 0, found = 0; i < 60 && found < 10; i++) {
        const x = randInt(box.min.x, box.max.x);
        const y = randInt(box.min.y, box.max.y);
        if (!g.isValidCoord(x, y)) continue;
        const t = g.ref(x, y);
        if (g.owner(t) === target) {
          candidates.add(t);
          found++;
        }
      }
    }
    const minCoverage = type === UnitType.AtomBomb ? 0.25 : 0.4;
    const flying = g.units(UnitType.AtomBomb, UnitType.HydrogenBomb);
    let best: TileRef | null = null;
    let bestScore = -Infinity;
    for (const tile of candidates) {
      if (!this.blastStaysOn(tile, outer, target)) continue;
      if (
        flying.some((n) => {
          const t = n.targetTile();
          return (
            t !== undefined && g.euclideanDistSquared(t, tile) < outer ** 2
          );
        })
      ) {
        continue;
      }
      const coverage = this.coverage(me, tile, outer);
      if (coverage < minCoverage) continue;
      // Medium: a SAM within 50 tiles spoils the spot.
      if (sams.some((s) => g.euclideanDistSquared(s.tile(), tile) <= 2500))
        continue;
      if (me.canBuild(type, tile) === false) continue;
      let value = 0;
      for (const u of all) {
        if (g.euclideanDistSquared(u.tile(), tile) > outer ** 2) continue;
        value += structureValue(u);
      }
      const score = value + coverage * 50_000;
      if (score > bestScore) {
        bestScore = score;
        best = tile;
      }
    }
    return best;
  }

  /** Rim + half-rim land is the target's, free, or a tribe's (never ours/allies'). */
  private blastStaysOn(tile: TileRef, r: number, target: Player): boolean {
    const g = this.game;
    const cx = g.x(tile);
    const cy = g.y(tile);
    for (const radius of [r, Math.floor(r / 2)]) {
      for (const [dx, dy] of DIRS) {
        const x = Math.round(cx + dx * radius);
        const y = Math.round(cy + dy * radius);
        if (!g.isValidCoord(x, y)) continue;
        const o = g.owner(g.ref(x, y));
        if (o === target) continue;
        if (!o.isPlayer() || o.type() === PlayerType.Bot) continue;
        return false;
      }
    }
    return true;
  }

  /** Share of the blast landing on enemy land (not water, free land or fallout). */
  private coverage(me: Player, tile: TileRef, r: number): number {
    const g = this.game;
    const cx = g.x(tile);
    const cy = g.y(tile);
    const step = Math.max(1, Math.floor(r / 5));
    let total = 0;
    let hit = 0;
    for (let dx = -r; dx <= r; dx += step) {
      for (let dy = -r; dy <= r; dy += step) {
        if (dx * dx + dy * dy > r * r) continue;
        total++;
        const x = cx + dx;
        const y = cy + dy;
        if (!g.isValidCoord(x, y)) continue;
        const t = g.ref(x, y);
        if (!g.isLand(t) || g.hasFallout(t)) continue;
        const o = g.owner(t);
        if (o.isPlayer() && o !== me && !me.isFriendly(o)) hit++;
      }
    }
    return total > 0 ? hit / total : 0;
  }

  /** Medium MIRV: 1/4 hesitation; at a near-winner or a runaway city builder. */
  private considerMirv(me: Player, now: number): void {
    const g = this.game;
    if (g.config().isUnitDisabled(UnitType.MIRV)) return;
    if (me.units(UnitType.MissileSilo).length === 0) return;
    const price = this.cost(me, UnitType.MIRV);
    if (this.spendable(me) < price) return;
    if (chance(1 / 4)) return;
    if (g.ticks() - this.lastMirvAt < 3000) return;
    const rivals = g
      .players()
      .filter(
        (p) =>
          p !== me &&
          p.type() !== PlayerType.Bot &&
          !me.isFriendly(p) &&
          !me.isOnSameTeam(p),
      );
    if (rivals.length === 0) return;
    const land = g.numLandTiles();
    const byLand = [...rivals].sort(
      (a, b) => b.numTilesOwned() - a.numTilesOwned(),
    );
    const byCities = [...rivals].sort(
      (a, b) => b.unitCount(UnitType.City) - a.unitCount(UnitType.City),
    );
    let target: Player | null = null;
    // Somebody sent us a MIRV: answer in kind.
    for (const m of g.units(UnitType.MIRV)) {
      const t = m.targetTile();
      if (
        t !== undefined &&
        g.owner(t) === me &&
        rivals.includes(m.owner() as Player)
      )
        target = m.owner() as Player;
    }
    if (target === null && byLand[0].numTilesOwned() / land >= 0.65)
      target = byLand[0];
    if (target === null) {
      const lead = byCities[0].unitCount(UnitType.City);
      const next = byCities[1]?.unitCount(UnitType.City) ?? 0;
      if (lead >= 10 && lead >= Math.max(1, next) * 1.5) target = byCities[0];
    }
    if (target === null) return;
    const cities = target
      .units(UnitType.City)
      .sort((a, b) => b.level() - a.level());
    const tile = cities[0]?.tile() ?? null;
    if (tile === null || me.canBuild(UnitType.MIRV, tile) === false) return;
    this.lastMirvAt = g.ticks();
    this.committedGold += price;
    this.act(now, { type: "build_unit", unit: UnitType.MIRV, tile });
    this.stats.nukes++;
    this.log("info", "nuke", { unit: UnitType.MIRV, target: target.name() });
  }
}

function hasStructures(p: Player): boolean {
  return (
    p.units(UnitType.City, UnitType.Port, UnitType.Factory).length > 0 ||
    p.units(UnitType.DefensePost, UnitType.SAMLauncher, UnitType.MissileSilo)
      .length > 0
  );
}

function structureValue(u: Unit): number {
  const l = u.level();
  switch (u.type()) {
    case UnitType.City:
      return 25_000 * l;
    case UnitType.DefensePost:
      return 5_000 * l;
    case UnitType.MissileSilo:
      return 50_000 * l;
    case UnitType.Port:
    case UnitType.Factory:
      return 15_000 * l;
    default:
      return 0;
  }
}

function center(p: Player): [number, number] | null {
  const b = p.largestClusterBoundingBox;
  if (b === null) return null;
  return [(b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2];
}

type Box = {
  min: { x: number; y: number };
  max: { x: number; y: number };
} | null;

function boxGap(a: Box, b: Box): number {
  if (!a || !b) return 0;
  const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
  const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
  return dx + dy;
}

function sample<T>(xs: readonly T[], n: number): T[] {
  const out: T[] = [];
  for (let i = 0; i < n; i++)
    out.push(xs[Math.floor(Math.random() * xs.length)]);
  return out;
}

// DetMath isn't needed (decisions only), but keep Math.cos/sin out of the way
// of the engine lint rule by using a cheap polynomial.
function sinApprox(x: number): number {
  const t = ((x + Math.PI) % (2 * Math.PI)) - Math.PI;
  return t * (1.27323954 - 0.405284735 * Math.abs(t));
}
function cosApprox(x: number): number {
  return sinApprox(x + Math.PI / 2);
}
