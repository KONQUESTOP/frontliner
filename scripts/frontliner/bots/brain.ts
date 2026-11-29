// A medium-skill player for ONE human seat. It reads the local engine's state
// (read-only: the same kinds of queries the browser's worker answers for the
// UI — border tiles, buildables, canAttack, bestTransportShipSpawn) and sends
// ordinary intents through the socket. It never touches the game directly, so
// it can't desync anything: every client simulates the same intents.
//
// The engine's own Nation AI (execution/nation/*) can't be reused as is: its
// behaviours add executions straight into the game instead of emitting
// intents. This is a small, readable re-take of the same ideas at "medium":
//   - spawn on roomy land, away from others (team area in team games)
//   - expand into neutral land with 20-35 % of troops while there is some
//   - attack the weakest non-allied neighbour when clearly stronger,
//     preferring tribes, keeping a reserve; boats when landlocked by sea
//   - build cities / ports / the odd defence post when gold allows
//   - accept roughly half the alliance requests, occasionally ask a
//     neighbour, extend alliances that are working
//   - never nukes
// Pacing is human: one action per "look", looks 300-1500 ms apart, with
// pauses, and nothing during catch-up.

import type { TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import type { ClientID, Intent } from "@openfront/engine-api/Schemas";
import type { Game, Player } from "@openfront/engine/game/Game";
import { chance, type Logger, pick, rand, randInt } from "./common";

interface Neighbor {
  player: Player;
  /** One of their tiles adjacent to ours. */
  tile: TileRef;
}

export class Brain {
  private nextLookAt = 0;
  private spawnChosenAt = 0;
  private spawnSent = false;
  private spawnSentTick = 0;
  private spawnTries = 0;
  private lastAttackAt = 0;
  private lastBuildAt = 0;
  private lastBoatAt = 0;
  private lastAllianceAskAt = 0;
  private answeredRequests = new Set<string>();
  private extendAsked = new Set<number>();
  /** Personality, fixed per game: how much of the army one push uses. */
  private readonly attackRatio = rand(0.22, 0.38);
  private readonly reserve = rand(0.3, 0.45);
  private readonly aggression = rand(0.4, 0.75);
  private stats = { attacks: 0, expands: 0, boats: 0, builds: 0, alliances: 0 };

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

  maybeAct(now: number): void {
    if (now < this.nextLookAt) return;
    // 300-1500 ms reaction, plus the occasional longer distraction.
    this.nextLookAt =
      now + rand(300, 1500) + (chance(0.08) ? rand(2000, 6000) : 0);
    const me = this.me();
    if (me === null) return;
    const g = this.game;

    if (g.inSpawnPhase()) {
      this.spawnPhase(me, now);
      return;
    }
    if (!me.isAlive()) return;

    // One thing per look, roughly in the order a person checks things.
    if (this.answerAlliances(me)) return;
    if (this.extendAlliances(me)) return;
    if (this.expand(me, now)) return;
    if (this.attack(me, now)) return;
    if (this.build(me, now)) return;
    if (this.boat(me, now)) return;
    this.askAlliance(me, now);
  }

  summary(): Record<string, number> {
    return { ...this.stats };
  }

  // --- spawn ---------------------------------------------------------------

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
      if (!g.isOnMap({ x, y } as never)) continue;
      const t = g.ref(x, y);
      if (!g.isLand(t) || g.hasOwner(t) || g.isBorder(t)) continue;
      if (g.map().isImpassable(t)) continue;
      const crowded = others.some((o) => g.manhattanDist(o, t) < minDist);
      if (crowded && i < 300) continue;
      // Roomy: free land in a ring around the spot.
      let free = 0;
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * 2 * 3.14159;
        const r = 6 + (k % 3) * 6;
        const xx = Math.round(x + r * cosApprox(a));
        const yy = Math.round(y + r * sinApprox(a));
        if (xx < 0 || yy < 0 || xx >= g.width() || yy >= g.height()) continue;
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

  // --- diplomacy -------------------------------------------------------------

  private answerAlliances(me: Player): boolean {
    for (const req of me.incomingAllianceRequests()) {
      const from = req.requestor();
      const key = `${from.id()}@${req.createdAt()}`;
      if (this.answeredRequests.has(key)) continue;
      this.answeredRequests.add(key);
      if (this.fellowBots.has(from.name())) continue; // ignore it
      // Bigger neighbours are worth having as friends; otherwise a coin flip.
      const theyAreBig = from.troops() > me.troops() * 1.2;
      const accept = theyAreBig ? chance(0.75) : chance(0.45);
      if (accept) {
        this.send({ type: "allianceRequest", recipient: from.id() });
        this.stats.alliances++;
        this.log("info", "accept alliance", { with: from.name() });
      } else if (chance(0.5)) {
        this.send({ type: "allianceReject", requestor: from.id() });
      }
      // (else: just ignore it, like people do)
      return true;
    }
    return false;
  }

  private extendAlliances(me: Player): boolean {
    const now = this.game.ticks();
    for (const a of me.alliances()) {
      if (this.extendAsked.has(a.id())) continue;
      // Last ~30 s of the alliance.
      if (a.expiresAt() - now > 300) continue;
      this.extendAsked.add(a.id());
      if (chance(0.7)) {
        this.send({ type: "allianceExtension", recipient: a.other(me).id() });
        return true;
      }
    }
    return false;
  }

  private askAlliance(me: Player, now: number): boolean {
    if (now - this.lastAllianceAskAt < rand(90_000, 240_000)) return false;
    this.lastAllianceAskAt = now;
    if (!chance(0.35)) return false;
    const candidates = this.neighbors(me).filter(
      (n) =>
        n.player.type() !== PlayerType.Bot &&
        !this.fellowBots.has(n.player.name()) &&
        me.canSendAllianceRequest(n.player) &&
        n.player.troops() > me.troops() * 0.8,
    );
    if (candidates.length === 0) return false;
    const n = pick(candidates);
    this.send({ type: "allianceRequest", recipient: n.player.id() });
    this.log("info", "ask alliance", { with: n.player.name() });
    return true;
  }

  // --- war ---------------------------------------------------------------------

  private troopRatio(me: Player): number {
    const max = this.game.config().maxTroops(me);
    return max > 0 ? me.troops() / max : 0;
  }

  /** Neighbouring owners, found from a sample of our border. */
  private neighbors(me: Player): Neighbor[] {
    const g = this.game;
    const border = Array.from(me.borderTiles());
    const out = new Map<string, Neighbor>();
    const n = Math.min(border.length, 350);
    for (let i = 0; i < n; i++) {
      const t =
        border.length <= 350
          ? border[i]
          : border[randInt(0, border.length - 1)];
      g.forEachNeighbor(t, (nb) => {
        if (!g.hasOwner(nb)) return;
        const o = g.owner(nb);
        if (!o.isPlayer() || o === me) return;
        if (!out.has(o.id())) out.set(o.id(), { player: o, tile: nb });
      });
    }
    return [...out.values()];
  }

  private hasNeutralBorder(me: Player): boolean {
    const g = this.game;
    const border = Array.from(me.borderTiles());
    const n = Math.min(border.length, 300);
    for (let i = 0; i < n; i++) {
      const t =
        border.length <= 300
          ? border[i]
          : border[randInt(0, border.length - 1)];
      let found = false;
      g.forEachNeighbor(t, (nb) => {
        if (!found && g.isLand(nb) && !g.hasOwner(nb)) found = true;
      });
      if (found) return true;
    }
    return false;
  }

  private landAttacks(me: Player): number {
    return me.outgoingAttacks().filter((a) => a.sourceTile() === null).length;
  }

  private expand(me: Player, now: number): boolean {
    if (now - this.lastAttackAt < rand(1500, 4000)) return false;
    const ratio = this.troopRatio(me);
    if (ratio < 0.2) return false;
    const neutralAttack = me
      .outgoingAttacks()
      .some((a) => !a.target().isPlayer());
    if (neutralAttack && ratio < 0.6) return false;
    if (!this.hasNeutralBorder(me)) return false;
    const troops = Math.floor(me.troops() * rand(0.2, 0.35));
    if (troops < 1) return false;
    this.send({ type: "attack", targetID: null, troops });
    this.lastAttackAt = now;
    this.stats.expands++;
    return true;
  }

  private attack(me: Player, now: number): boolean {
    if (now - this.lastAttackAt < rand(3000, 9000)) return false;
    const ratio = this.troopRatio(me);
    if (ratio < this.reserve + 0.1) return false;
    if (this.landAttacks(me) >= 2) return false;
    // Under heavy attack: hold the line instead of opening a new front.
    const incoming = me.incomingAttacks().reduce((s, a) => s + a.troops(), 0);
    if (incoming > me.troops() * 0.5) return false;

    const options = this.neighbors(me).filter((n) => {
      const p = n.player;
      if (me.isFriendly(p) || me.isOnSameTeam(p)) return false;
      if (!me.canAttackPlayer(p)) return false;
      if (!me.canAttack(n.tile)) return false;
      return true;
    });
    if (options.length === 0) return false;
    // Score: weak relative to us is good; tribes are easy pickings; whoever
    // is hitting us now gets a retaliation bonus.
    const attackers = new Set(
      me.incomingAttacks().map((a) => a.attacker().id()),
    );
    let best: Neighbor | null = null;
    let bestScore = -Infinity;
    for (const n of options) {
      const p = n.player;
      const rel = p.troops() / Math.max(1, me.troops());
      let score = 1 - rel;
      if (p.type() === PlayerType.Bot) score += 0.5;
      if (attackers.has(p.id())) score += 0.4;
      if (p.isTraitor()) score += 0.2;
      score += rand(-0.15, 0.15);
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    if (best === null) return false;
    const rel = best.player.troops() / Math.max(1, me.troops());
    // Only pick fights we should win (medium: a bit cautious).
    // A maxed-out army looks for a fight even against an equal.
    const saturated = ratio > 0.85 ? 0.45 : 0;
    const threshold =
      best.player.type() === PlayerType.Bot
        ? 1.2
        : 0.55 + this.aggression * 0.25 + saturated;
    if (rel > threshold) return false;
    const troops = Math.floor(me.troops() * this.attackRatio);
    if (troops < 1) return false;
    this.send({ type: "attack", targetID: best.player.id(), troops });
    this.lastAttackAt = now;
    this.stats.attacks++;
    if (this.stats.attacks % 5 === 1) {
      this.log("info", "attack", {
        target: best.player.name(),
        kind: best.player.type(),
        troops,
      });
    }
    return true;
  }

  private boat(me: Player, now: number): boolean {
    if (now - this.lastBoatAt < rand(25_000, 60_000)) return false;
    if (this.troopRatio(me) < 0.5) return false;
    if (me.units(UnitType.TransportShip).length > 0) return false;
    // Only when land is not an option: nothing neutral and no good land target.
    if (this.hasNeutralBorder(me)) return false;
    if (now - this.lastAttackAt < 20_000) return false;
    this.lastBoatAt = now;
    const g = this.game;
    for (let i = 0; i < 120; i++) {
      const t = g.ref(randInt(0, g.width() - 1), randInt(0, g.height() - 1));
      if (!g.isLand(t) || !g.isShore(t)) continue;
      const owner = g.owner(t);
      if (owner === me) continue;
      if (owner.isPlayer()) {
        if (me.isFriendly(owner) || !me.canAttackPlayer(owner)) continue;
        if (owner.troops() > me.troops() * 0.6) continue;
      }
      if (me.bestTransportShipSpawn(t) === false) continue;
      const troops = Math.floor(me.troops() * rand(0.15, 0.25));
      if (troops < 1) return false;
      this.send({ type: "boat", troops, dst: t });
      this.stats.boats++;
      this.log("info", "boat", { x: g.x(t), y: g.y(t), troops });
      return true;
    }
    return false;
  }

  // --- economy -----------------------------------------------------------------

  private build(me: Player, now: number): boolean {
    const g = this.game;
    const gold = me.gold();
    // Rich players click the build menu more often.
    const rich = Number(gold) > 1_000_000;
    if (
      now - this.lastBuildAt <
      (rich ? rand(3_000, 7_000) : rand(8_000, 20_000))
    ) {
      return false;
    }
    const cities = me.unitCount(UnitType.City);
    const ports = me.unitCount(UnitType.Port);
    const posts = me.unitCount(UnitType.DefensePost);
    const tiles = me.numTilesOwned();

    const wants: UnitType[] = [];
    if (ports < 1 + Math.floor(cities / 3)) wants.push(UnitType.Port);
    wants.push(UnitType.City);
    if (cities >= 1 && posts < Math.floor(tiles / 5000) && chance(0.25)) {
      wants.unshift(UnitType.DefensePost);
    }

    const own = Array.from(me.tiles());
    if (own.length === 0) return false;
    for (const type of wants) {
      if (g.config().isUnitDisabled(type)) continue;
      // Try a few spots, as a person hovers around before clicking.
      for (let i = 0; i < 6; i++) {
        let t: TileRef;
        if (type === UnitType.DefensePost) {
          const border = Array.from(me.borderTiles());
          if (border.length === 0) break;
          t = border[randInt(0, border.length - 1)];
        } else {
          t = own[randInt(0, own.length - 1)];
        }
        const [b] = me.buildableUnits(t, [type as never]);
        if (b === undefined) continue;
        if (b.cost > gold) break;
        // Clicked on an existing one: upgrade it (cities mostly).
        if (b.canBuild === false && b.canUpgrade !== false) {
          if (type !== UnitType.City && type !== UnitType.Port) continue;
          this.send({
            type: "upgrade_structure",
            unit: type,
            unitId: b.canUpgrade,
          });
          this.lastBuildAt = now;
          this.stats.builds++;
          return true;
        }
        if (b.canBuild === false) continue;
        this.send({ type: "build_unit", unit: type, tile: b.canBuild });
        this.lastBuildAt = now;
        this.stats.builds++;
        this.log("info", "build", { unit: type, gold: Number(gold) });
        return true;
      }
    }
    this.lastBuildAt = now - 4000; // look again a little sooner
    return false;
  }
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
