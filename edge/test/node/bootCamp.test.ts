// Boot Camp (src/client/hud/BootCamp.ts): the tutorial's steps, rules and
// pacing, which are pure and DOM-free. Spec section 13.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARMY_DONE_RATIO,
  armyRatioDone,
  BEATS,
  BootCampFacts,
  clampCenter,
  drifted,
  EXPAND_COUNT,
  EXPAND_TILES,
  hudFor,
  IDLE_HAND_MS,
  IDLE_REPAUSE_MS,
  initialPacer,
  judge,
  LOW_TROOP_SHARE,
  nudgeKey,
  pacer,
  PacerEffect,
  PacerEvent,
  PacerState,
  pickSafeTarget,
  progressIndex,
  RESULT_MS,
  rivalBySpawnX,
  SEGMENTS,
  showIdleHand,
  Step,
  STEP_INDEX,
  stepFor,
  STEPS,
  STRAIT_X,
  SUGGESTED_RATIO,
  WATCHDOG_MS,
} from "src/client/hud/BootCamp";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

const start: BootCampFacts = {
  deployed: false,
  hasSpawned: false,
  peakTiles: 0,
  expansionsDone: 0,
  armyDone: false,
  rustwallAlive: true,
  tidebreakerAlive: true,
  ownsSilo: false,
  siloReloading: false,
  bombPicked: false,
  bombFired: false,
  bombLanded: false,
  boatToTidebreaker: false,
  ashore: false,
};
const facts = (f: Partial<BootCampFacts>): BootCampFacts => ({
  ...start,
  ...f,
});
const spawned = facts({ deployed: true, hasSpawned: true, peakTiles: 40 });
const grownF = { ...spawned, peakTiles: EXPAND_TILES };
const armed = { ...grownF, armyDone: true };
const siloTaken = {
  ...armed,
  rustwallAlive: false,
  ownsSilo: true,
};
const afterBomb = { ...siloTaken, bombFired: true, bombLanded: true };

describe("constants", () => {
  it("keep the spec values", () => {
    expect(EXPAND_TILES).toBe(150);
    expect(SUGGESTED_RATIO).toBe(0.4);
    expect(LOW_TROOP_SHARE).toBe(0.1);
    expect(STRAIT_X).toBe(142);
    expect(IDLE_REPAUSE_MS).toBe(8000);
    expect(WATCHDOG_MS).toBe(45000);
    expect(STEPS).toEqual([
      "briefing",
      "drop",
      "grow",
      "army",
      "silo",
      "launch",
      "land",
    ]);
    expect(BEATS.launch).toEqual(["charging", "pick", "aim"]);
    expect(BEATS.land).toEqual(["boat", "en_route", "push"]);
  });
  it("sorts rivals by the side of the strait", () => {
    expect(rivalBySpawnX(38)).toBe("rustwall");
    expect(rivalBySpawnX(175)).toBe("tidebreaker");
  });
});

describe("stepFor", () => {
  it("starts on the briefing, then drop until spawned", () => {
    expect(stepFor(start)).toEqual({ step: "briefing", beat: null });
    expect(stepFor(facts({ deployed: true }))).toEqual({
      step: "drop",
      beat: null,
    });
  });
  it("after spawn with tiles < 150 is grow", () => {
    expect(stepFor(spawned).step).toBe("grow");
    expect(stepFor({ ...spawned, peakTiles: EXPAND_TILES - 1 }).step).toBe(
      "grow",
    );
  });
  it("grow ends at 150 tiles or after 3 expansions", () => {
    expect(stepFor({ ...spawned, peakTiles: EXPAND_TILES }).step).toBe("army");
    expect(stepFor({ ...spawned, expansionsDone: EXPAND_COUNT }).step).toBe(
      "army",
    );
  });
  it("after grow is army until the ratio or OK", () => {
    expect(stepFor(grownF).step).toBe("army");
    expect(armyRatioDone(ARMY_DONE_RATIO - 0.01)).toBe(false);
    expect(armyRatioDone(ARMY_DONE_RATIO)).toBe(true);
    expect(armyRatioDone(SUGGESTED_RATIO)).toBe(true);
    expect(stepFor(armed).step).toBe("silo");
  });
  it("Rustwall alive is silo", () => {
    expect(stepFor(armed)).toEqual({ step: "silo", beat: null });
    // Losing tiles below 150 later doesn't send the player back to grow.
    expect(stepFor({ ...armed, peakTiles: 400 }).step).toBe("silo");
  });
  it("silo captured but on cooldown is launch.charging", () => {
    expect(stepFor({ ...siloTaken, siloReloading: true })).toEqual({
      step: "launch",
      beat: "charging",
    });
  });
  it("silo ready is launch.pick, bomb picked is launch.aim", () => {
    expect(stepFor(siloTaken)).toEqual({ step: "launch", beat: "pick" });
    expect(stepFor({ ...siloTaken, bombPicked: true })).toEqual({
      step: "launch",
      beat: "aim",
    });
    // In flight (silo reloading again) it stays on aim until it lands.
    expect(
      stepFor({ ...siloTaken, bombFired: true, siloReloading: true }),
    ).toEqual({ step: "launch", beat: "aim" });
  });
  it("after the bomb lands is land.boat", () => {
    expect(stepFor(afterBomb)).toEqual({ step: "land", beat: "boat" });
    // No silo (lost or never taken): straight to land.
    expect(stepFor({ ...siloTaken, ownsSilo: false }).step).toBe("land");
  });
  it("boat in flight is land.en_route, ashore is land.push", () => {
    expect(stepFor({ ...afterBomb, boatToTidebreaker: true })).toEqual({
      step: "land",
      beat: "en_route",
    });
    expect(
      stepFor({ ...afterBomb, boatToTidebreaker: true, ashore: true }),
    ).toEqual({ step: "land", beat: "push" });
  });
  it("both rivals gone is won", () => {
    expect(stepFor({ ...afterBomb, tidebreakerAlive: false }).step).toBe("won");
  });
});

describe("progressIndex", () => {
  it("has 6 segments and beats share their step's index", () => {
    expect(SEGMENTS).toBe(6);
    expect(STEP_INDEX.briefing).toBe(0);
    expect(STEP_INDEX.land).toBe(SEGMENTS);
    const indexes = STEPS.slice(1).map((s) => STEP_INDEX[s]);
    expect(indexes).toEqual([1, 2, 3, 4, 5, 6]);
    // Beats aren't in the table: launch.* and land.* all read their step.
    expect(stepFor({ ...siloTaken, siloReloading: true }).step).toBe("launch");
  });
  it("never decreases for any sequence of steps", () => {
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const all: Step[] = [...STEPS, "won"];
    for (let run = 0; run < 200; run++) {
      let max = 0;
      for (let i = 0; i < 50; i++) {
        const step = all[Math.floor(rand() * all.length)];
        const next = progressIndex(max, step);
        expect(next).toBeGreaterThanOrEqual(max);
        expect(next).toBeGreaterThanOrEqual(STEP_INDEX[step]);
        max = next;
      }
    }
    // The 3 -> 2 regression from the old overlay.
    expect(progressIndex(3, "grow")).toBe(3);
  });
  it("unlocks the HUD by index", () => {
    expect(hudFor(1)).toEqual({
      troopBar: true,
      slider: false,
      gold: false,
      buildBar: false,
    });
    expect(hudFor(3).slider).toBe(true);
    expect(hudFor(4).buildBar).toBe(false);
    expect(hudFor(5)).toEqual({
      troopBar: true,
      slider: true,
      gold: true,
      buildBar: true,
    });
  });
});

describe("judge", () => {
  const full = 0.5;
  it("drop: in zone ok, out of zone wrong_target", () => {
    expect(judge("drop", null, { kind: "spawn", inZone: true }, full)).toBe(
      "ok",
    );
    expect(judge("drop", null, { kind: "spawn", inZone: false }, full)).toBe(
      "wrong_target",
    );
    expect(nudgeKey("drop", "wrong_target")).toBe("ftut.nudge.ring");
  });
  it("grow: free land ok, a rival tile wrong_target (not yet)", () => {
    expect(judge("grow", null, { kind: "attack", target: "free" }, full)).toBe(
      "ok",
    );
    for (const target of ["rustwall", "tidebreaker"] as const) {
      expect(judge("grow", null, { kind: "attack", target }, full)).toBe(
        "wrong_target",
      );
    }
    expect(nudgeKey("grow", "wrong_target")).toBe("ftut.nudge.not_yet");
    expect(judge("grow", null, { kind: "boat", target: "free" }, full)).toBe(
      "wrong_target",
    );
  });
  it("silo: any Rustwall tile ok, Tidebreaker wrong_target", () => {
    expect(
      judge("silo", null, { kind: "attack", target: "rustwall" }, full),
    ).toBe("ok");
    expect(judge("silo", null, { kind: "attack", target: "free" }, full)).toBe(
      "ok",
    );
    expect(
      judge("silo", null, { kind: "attack", target: "tidebreaker" }, full),
    ).toBe("wrong_target");
  });
  it("launch: on-target bomb ok, off-target wrong_target", () => {
    const bomb = (onTarget: boolean) =>
      ({ kind: "build", atomBomb: true, onTarget }) as const;
    expect(judge("launch", "aim", bomb(true), full)).toBe("ok");
    expect(judge("launch", "aim", bomb(false), full)).toBe("wrong_target");
    expect(judge("launch", "charging", bomb(true), full)).toBe("wrong_target");
    expect(
      judge(
        "launch",
        "aim",
        { kind: "build", atomBomb: false, onTarget: true },
        full,
      ),
    ).toBe("wrong_target");
    expect(judge("silo", null, bomb(true), full)).toBe("wrong_target");
  });
  it("land: boat to Tidebreaker ok", () => {
    expect(
      judge("land", "boat", { kind: "boat", target: "tidebreaker" }, full),
    ).toBe("ok");
    expect(
      judge("land", "push", { kind: "attack", target: "tidebreaker" }, full),
    ).toBe("ok");
    expect(
      judge("land", "boat", { kind: "attack", target: "rustwall" }, full),
    ).toBe("wrong_target");
  });
  it("delete_unit is always refused", () => {
    for (const step of [...STEPS, "won"] as Step[]) {
      expect(judge(step, null, { kind: "delete_unit" }, full)).toBe(
        "wrong_target",
      );
    }
  });
  it("troop share below 0.1 is low_troops", () => {
    expect(judge("grow", null, { kind: "attack", target: "free" }, 0.09)).toBe(
      "low_troops",
    );
    expect(
      judge("land", "boat", { kind: "boat", target: "tidebreaker" }, 0.05),
    ).toBe("low_troops");
    expect(judge("grow", null, { kind: "attack", target: "free" }, 0.1)).toBe(
      "ok",
    );
    // A wrong target is reported as such, whatever the troops.
    expect(
      judge("grow", null, { kind: "attack", target: "rustwall" }, 0.01),
    ).toBe("wrong_target");
    expect(nudgeKey("grow", "low_troops")).toBe("ftut.low_troops");
  });
  it("other intents are never gated", () => {
    expect(judge("briefing", null, { kind: "other" }, 0)).toBe("ok");
  });
});

/** Runs events through the pacer, returning the final state and all effects. */
function run(
  events: PacerEvent[],
  state: PacerState = initialPacer(),
): { state: PacerState; effects: PacerEffect[] } {
  const effects: PacerEffect[] = [];
  for (const e of events) {
    const r = pacer(state, e);
    state = r.state;
    effects.push(...r.effects);
  }
  return { state, effects };
}
const kinds = (fx: PacerEffect[]) => fx.map((e) => e.kind);
const tick = (dtMs: number, busy = false, tiles = 100): PacerEvent => ({
  type: "tick",
  dtMs,
  tiles,
  busy,
});
const enter = (step: Step, beat: PacerState["beat"] = null): PacerEvent => ({
  type: "enter",
  step,
  beat,
});
/** On the grow card, WAITING and paused. */
function onGrow(): PacerState {
  return run([
    enter("briefing"),
    enter("drop"),
    { type: "accepted" },
    enter("grow"),
    tick(RESULT_MS),
  ]).state;
}

describe("pacer", () => {
  it("entering WAITING emits pause", () => {
    const r = run([enter("briefing")]);
    expect(r.state.phase).toBe("WAITING");
    expect(r.state.paused).toBe(true);
    expect(kinds(r.effects)).toEqual(["pause", "show"]);
    // Deploy: the next card is already paused, so no second pause.
    const d = pacer(r.state, enter("drop"));
    expect(kinds(d.effects)).toEqual(["show"]);
  });
  it("an accepted intent emits unpause before allow", () => {
    const s = run([enter("briefing"), enter("drop")]).state;
    const r = pacer(s, { type: "accepted" });
    expect(kinds(r.effects)).toEqual(["unpause", "allow"]);
    expect(r.state.phase).toBe("RUNNING");
  });
  it("a finished step flashes its result, paused, then shows the next", () => {
    const s = run([
      enter("briefing"),
      enter("drop"),
      { type: "accepted" },
    ]).state;
    const r = pacer(s, enter("grow"));
    expect(kinds(r.effects)).toEqual(["pause", "result"]);
    expect(r.effects[1]).toEqual({ kind: "result", step: "drop" });
    expect(r.state.phase).toBe("RESULT");
    const mid = pacer(r.state, tick(RESULT_MS / 2));
    expect(mid.effects).toEqual([]);
    const after = pacer(mid.state, tick(RESULT_MS / 2));
    expect(after.effects).toEqual([{ kind: "show", step: "grow", beat: null }]);
    expect(after.state.phase).toBe("WAITING");
  });
  it("no re-pause from intents alone", () => {
    let s = onGrow();
    const all: PacerEffect[] = [];
    for (let i = 0; i < 20; i++) {
      const r = pacer(s, { type: "accepted" });
      s = r.state;
      all.push(...r.effects);
    }
    expect(kinds(all).filter((k) => k === "pause")).toEqual([]);
    expect(kinds(all).filter((k) => k === "unpause")).toHaveLength(1);
    expect(kinds(all).filter((k) => k === "allow")).toHaveLength(20);
  });
  it("idle 8 s in RUNNING re-pauses and pulses", () => {
    const s = pacer(onGrow(), { type: "accepted" }).state;
    const almost = run([tick(IDLE_REPAUSE_MS - 1)], s);
    expect(almost.effects).toEqual([]);
    const r = run([tick(IDLE_REPAUSE_MS - 1), tick(1)], s);
    expect(kinds(r.effects)).toEqual(["pause", "pulse"]);
    expect(r.state.phase).toBe("WAITING");
  });
  it("does not count idle while the player's attacks are in motion", () => {
    const s = pacer(onGrow(), { type: "accepted" }).state;
    const r = run([tick(5000, true), tick(5000, true), tick(5000)], s);
    expect(r.effects).toEqual([]);
    expect(r.state.phase).toBe("RUNNING");
  });
  it("shows the idle hand after 4 s on a WAITING card", () => {
    const s = onGrow();
    expect(showIdleHand(s)).toBe(false);
    expect(showIdleHand(run([tick(IDLE_HAND_MS)], s).state)).toBe(true);
    const acted = run([tick(IDLE_HAND_MS), { type: "accepted" }], s).state;
    expect(showIdleHand(acted)).toBe(false);
  });
  it("re-shows the silo card when an attack ends with Rustwall alive", () => {
    // grow -> army (result flash) -> silo, then an attack on the silo card.
    let s = run(
      [enter("army"), enter("silo"), tick(RESULT_MS), { type: "accepted" }],
      onGrow(),
    ).state;
    expect(s.step).toBe("silo");
    const r = pacer(s, { type: "settled" });
    expect(kinds(r.effects)).toEqual(["pause", "again"]);
    // Not on grow.
    s = pacer(onGrow(), { type: "accepted" }).state;
    expect(pacer(s, { type: "settled" }).effects).toEqual([]);
  });
  it("watchdog: 45 s unpaused without progress restarts", () => {
    const s = pacer(onGrow(), { type: "accepted" }).state;
    let r = run([], s);
    for (let i = 0; i < 45; i++) r = run([tick(1000, true)], r.state);
    expect(kinds(r.effects)).toEqual(["pause", "speed", "regroup"]);
    expect(r.state.ended).toBe("regroup");
    // Over and done: later events do nothing.
    expect(pacer(r.state, tick(1000)).effects).toEqual([]);
  });
  it("watchdog: new land counts as progress", () => {
    let r = run([], pacer(onGrow(), { type: "accepted" }).state);
    // 80 s of a long push that keeps taking land: no restart.
    for (let i = 0; i < 80; i++) r = run([tick(1000, true, 100 + i)], r.state);
    expect(r.state.ended).toBe(null);
    // Then the front stops: 45 s later, Regroup.
    for (let i = 0; i < 45; i++) r = run([tick(1000, true, 179)], r.state);
    expect(r.state.ended).toBe("regroup");
  });
  it("watchdog does not count paused time", () => {
    const r = run([tick(WATCHDOG_MS * 2)], onGrow());
    expect(r.state.ended).toBe(null);
  });
  it("watchdog: 0 tiles after spawn restarts", () => {
    const s = pacer(onGrow(), { type: "accepted" }).state;
    const r = pacer(s, tick(16, true, 0));
    expect(kinds(r.effects)).toEqual(["pause", "speed", "regroup"]);
    // Before spawning 0 tiles is normal.
    const drop = run([enter("briefing"), enter("drop"), tick(16, false, 0)]);
    expect(drop.state.ended).toBe(null);
  });
  it("fast-forwards on launch.charging and restores 1x on the next card", () => {
    const silo = run([enter("silo"), tick(RESULT_MS)], onGrow()).state;
    const ran = pacer(silo, { type: "accepted" }).state;
    const charge = run([enter("launch", "charging"), tick(RESULT_MS)], ran);
    expect(charge.effects).toContainEqual({ kind: "speed", fast: true });
    expect(charge.state.fast).toBe(true);
    expect(charge.state.paused).toBe(false);
    expect(charge.state.phase).toBe("RUNNING");
    // No idle re-pause while fast-forwarding.
    expect(run([tick(IDLE_REPAUSE_MS * 2)], charge.state).effects).toEqual([]);
    const pick = pacer(charge.state, enter("launch", "pick"));
    expect(kinds(pick.effects)).toEqual(["pause", "speed", "show"]);
    expect(pick.effects[1]).toEqual({ kind: "speed", fast: false });
  });
  it("fast-forwards on land.en_route, restored on land.push", () => {
    const boat = run(
      [enter("land", "boat"), tick(RESULT_MS), { type: "accepted" }],
      run([enter("launch", "aim")], onGrow()).state,
    ).state;
    const go = pacer(boat, enter("land", "en_route"));
    expect(kinds(go.effects)).toEqual(["speed", "show"]);
    expect(go.state.fast).toBe(true);
    const push = pacer(go.state, enter("land", "push"));
    expect(kinds(push.effects)).toEqual(["pause", "speed", "show"]);
    expect(push.state.fast).toBe(false);
  });
  it("restores normal speed on skip and on win", () => {
    const fast = run([enter("launch", "charging")], onGrow());
    const fastState = run([tick(RESULT_MS)], fast.state).state;
    expect(fastState.fast).toBe(true);
    const skip = pacer(fastState, { type: "skip" });
    expect(skip.effects).toEqual([
      { kind: "speed", fast: false },
      { kind: "skip" },
    ]);
    expect(skip.state.ended).toBe("skipped");
    const won = pacer(fastState, enter("won"));
    expect(won.effects).toEqual([
      { kind: "speed", fast: false },
      { kind: "won" },
    ]);
  });
  it("an accepted intent during the result flash cuts it short", () => {
    const s = run([
      enter("briefing"),
      enter("drop"),
      { type: "accepted" },
    ]).state;
    const result = pacer(s, enter("grow")).state;
    const r = pacer(result, { type: "accepted" });
    expect(kinds(r.effects)).toEqual(["show", "unpause", "allow"]);
    expect(r.state.step).toBe("grow");
    expect(r.state.phase).toBe("RUNNING");
  });
});

describe("pickSafeTarget", () => {
  const view = { left: 0, top: 0, right: 800, bottom: 600 };
  const bottomHud = { left: 0, top: 480, right: 800, bottom: 600 };
  const card = { left: 0, top: 0, right: 300, bottom: 80 };
  const safe = { view, blocked: [bottomHud, card], radiusPx: 20 };
  const bounds = { width: 224, height: 168, viewTilesW: 80, viewTilesH: 60 };
  // 1 tile = 10 px, camera at the origin.
  const toScreen = (c: { x: number; y: number }) => ({
    x: c.x * 10,
    y: c.y * 10,
  });

  it("skips a candidate under the bottom HUD rect", () => {
    const under = { x: 40, y: 52 };
    const ok = { x: 40, y: 30 };
    const pick = pickSafeTarget([under, ok], safe, toScreen, bounds);
    expect(pick).toEqual({
      kind: "marker",
      target: ok,
      screen: { x: 400, y: 300 },
    });
  });
  it("skips one under the card or off screen", () => {
    const pick = pickSafeTarget(
      [
        { x: 10, y: 4 },
        { x: 100, y: 30 },
        { x: 60, y: 20 },
      ],
      safe,
      toScreen,
      bounds,
    );
    expect(pick?.kind === "marker" && pick.target).toEqual({ x: 60, y: 20 });
  });
  it("keeps half the 44 px hit area clear of the HUD", () => {
    const tight = { view, blocked: [bottomHud] };
    // 470 + 22 > 480: too close; 450 + 22 < 480: fine.
    expect(
      pickSafeTarget([{ x: 40, y: 47 }], tight, toScreen, bounds)?.kind,
    ).toBe("pan");
    expect(
      pickSafeTarget([{ x: 40, y: 45 }], tight, toScreen, bounds)?.kind,
    ).toBe("marker");
  });
  it("returns pan with a clamped centre if none fit", () => {
    const pick = pickSafeTarget(
      [
        { x: 220, y: 165 },
        { x: 5, y: 55 },
      ],
      safe,
      toScreen,
      bounds,
    );
    expect(pick).toEqual({
      kind: "pan",
      target: { x: 220, y: 165 },
      center: { x: 224 - 40, y: 168 - 30 },
    });
    expect(clampCenter({ x: 1, y: 2 }, bounds)).toEqual({ x: 40, y: 30 });
    // A view wider than the map centres it.
    expect(
      clampCenter(
        { x: 1, y: 2 },
        { width: 100, height: 50, viewTilesW: 200, viewTilesH: 100 },
      ),
    ).toEqual({ x: 50, y: 25 });
  });
  it("returns null with no candidates", () => {
    expect(pickSafeTarget([], safe, toScreen, bounds)).toBe(null);
  });
  it("re-pans when the target drifts over a third of the viewport", () => {
    expect(drifted({ x: 400, y: 300 }, { x: 600, y: 300 }, view)).toBe(false);
    expect(drifted({ x: 400, y: 300 }, { x: 700, y: 300 }, view)).toBe(true);
    expect(drifted({ x: 400, y: 300 }, { x: 400, y: 520 }, view)).toBe(true);
  });
});

/**
 * A copy of LocalServer.onMessage's intent handling (src/client/LocalServer.ts,
 * the toggle_pause branch and the "dropped while paused" rule).
 */
class FakeLocalServer {
  paused = false;
  intents: { type: string; paused?: boolean }[] = [];
  turns = 0;
  endTurn() {
    this.turns++;
  }
  onMessage(intent: { type: string; paused?: boolean }) {
    if (intent.type === "toggle_pause") {
      if (intent.paused) {
        this.intents.push(intent);
        this.endTurn();
        this.paused = true;
      } else {
        this.paused = false;
        this.intents.push(intent);
        this.endTurn();
      }
      return;
    }
    if (this.paused) return;
    this.intents.push(intent);
  }
}

/**
 * What the overlay does with the pacer's effects: pause/unpause become
 * toggle_pause intents sent synchronously, and `allow` lets the gated
 * intent through to the server after them.
 */
function apply(
  server: FakeLocalServer,
  effects: PacerEffect[],
  intent: { type: string } | null,
) {
  for (const e of effects) {
    if (e.kind === "pause") {
      server.onMessage({ type: "toggle_pause", paused: true });
    }
    if (e.kind === "unpause") {
      server.onMessage({ type: "toggle_pause", paused: false });
    }
    if (e.kind === "allow" && intent !== null) server.onMessage(intent);
  }
}

describe("fake LocalServer ordering", () => {
  it("drops nothing accepted on a fast double click", () => {
    const server = new FakeLocalServer();
    let s = initialPacer();
    const send = (e: PacerEvent, intent: { type: string } | null = null) => {
      const r = pacer(s, e);
      s = r.state;
      apply(server, r.effects, intent);
    };
    send(enter("briefing"));
    send(enter("drop"));
    send({ type: "accepted" }, { type: "spawn" });
    send(enter("grow"));
    send(tick(RESULT_MS));
    expect(server.paused).toBe(true);
    // Two clicks in the same frame, then a third after an idle re-pause.
    send({ type: "accepted" }, { type: "attack" });
    send({ type: "accepted" }, { type: "attack" });
    send(tick(IDLE_REPAUSE_MS));
    expect(server.paused).toBe(true);
    send({ type: "accepted" }, { type: "attack" });
    send({ type: "accepted" }, { type: "attack" });
    const sent = server.intents.filter((i) => i.type !== "toggle_pause");
    expect(sent.map((i) => i.type)).toEqual([
      "spawn",
      "attack",
      "attack",
      "attack",
      "attack",
    ]);
  });
  it("the stub drops an intent allowed before the unpause", () => {
    const server = new FakeLocalServer();
    server.onMessage({ type: "toggle_pause", paused: true });
    server.onMessage({ type: "attack" });
    expect(server.intents.some((i) => i.type === "attack")).toBe(false);
  });
});

describe("layer check", () => {
  const src = readFileSync(
    join(here, "../../../src/client/hud/BootCamp.ts"),
    "utf8",
  );
  it("imports only engine-api types", () => {
    const imports = [...src.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gms)];
    for (const m of imports) {
      expect(m[0].startsWith("import type")).toBe(true);
      expect(m[1].startsWith("@openfront/engine-api/")).toBe(true);
    }
    expect(src).not.toMatch(/\brequire\(|\bimport\(/);
  });
  it("uses no DOM", () => {
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(
      /\b(document|window|localStorage|requestAnimationFrame|HTMLElement|performance)\b/,
    );
  });
});
