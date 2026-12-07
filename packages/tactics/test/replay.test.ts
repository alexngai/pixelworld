import { describe, expect, it } from "vitest";
import { FEW_LOST, FightRun, INVADERS, MINOR_LOST, SQUAD, aimOf, gradeOf, cloneCombat, fromWire, joinSquad, reinforce, loadoutOf, moveUnit, strikeCell, teamOf, newCombat, planInvaders, replayFight, resolveInvaders, endRound, solveTurn, strike, toWire, type Action, type Arena, type Combat } from "../src/index";

/** A small arena: open ground, `#` a low building (1 hp, 100 people). */
function arena(rows: string[]): Arena {
  const [w, h] = [rows[0]!.length, rows.length];
  const n = w * h;
  const a: Arena = { w, h, flags: new Uint8Array(n), height: new Float32Array(n), roof: new Float32Array(n), struct: new Int16Array(n).fill(-1), structures: [], metersPerStep: 3, climb: 1, fall: 2, reach: 2 };
  for (let k = 0; k < n; k++) {
    if (rows[Math.floor(k / w)]![k % w] !== "#") continue;
    a.struct[k] = a.structures.length;
    a.roof[k] = 2;
    a.structures.push({ object: -1, name: "#", hp: 1, people: 100, flammable: false, cells: [k], topple: 0 });
  }
  return a;
}

/** A fight played by the solver's best turn each round, recorded as a page records it. */
function played(start: Combat, rounds: number): Action[][] {
  const c = cloneCombat(start);
  const turns: Action[][] = [];
  for (let r = 0; r < rounds; r++) {
    // the solver's best turn, but for a rig an earlier action that turn has downed (a page can't act with one)
    const plan = solveTurn(c, { mode: "best", maxNodes: 20_000 }).best?.plan ?? [];
    const turn: Action[] = [];
    for (const a of plan) {
      if (c.hp[a.unit]! <= 0) continue;
      turn.push(a);
      if (a.dest !== c.pos[a.unit]) moveUnit(c, a.unit, a.dest);
      if (a.strike) strike(c, a.unit, a.strike);
    }
    turns.push(turn);
    resolveInvaders(c);
    endRound(c);
    planInvaders(c);
  }
  return turns;
}

describe("a fight replayed (D-186)", () => {
  const a = arena(["......", "..#...", "......", "...#..", "......", "......"]);
  const cell = (x: number, y: number) => y * a.w + x;
  const start = newCombat(a, [
    { kind: "wrecker", at: cell(0, 0) },
    { kind: "pumper", at: cell(5, 0) },
    { kind: "crane", at: cell(0, 5) },
    { kind: "brute", at: cell(2, 2) },
    { kind: "crawler", at: cell(4, 3) },
  ]);
  planInvaders(start);

  it("plays the recorded turns through the rules to the fight's end, the same each time and over the wire", () => {
    const turns = played(start, 2);
    const r = replayFight(start, turns, 2);
    expect(r).not.toBeNull();
    expect(r!.rounds).toBe(2);
    const wired = fromWire<Combat>(toWire(start));
    expect(wired.pos).toBeInstanceOf(Int16Array);
    expect(replayFight(wired, fromWire<Action[][]>(toWire(turns)), 2)).toEqual(r);
  });

  it("ends once no invader is left and none still to come can land, as the page counts it", () => {
    // the only arrival is due on a standing building, where it can't land
    const c = newCombat(a, [{ kind: "wrecker", at: cell(0, 0) }], [[], [{ kind: "crawler", at: cell(2, 1) }]]);
    planInvaders(c);
    expect(replayFight(c, [[]], 3)).toMatchObject({ rounds: 1, held: true, grade: "held" });
  });

  it("refuses moves the rules don't allow, an invader moved, a rig acting twice, and turns that stop short", () => {
    const turns = played(start, 2);
    expect(replayFight(start, turns.slice(0, 1), 2)).toBeNull();
    expect(replayFight(start, [[{ unit: 0, dest: cell(5, 5), strike: null }], []], 2)).toBeNull();
    expect(replayFight(start, [[{ unit: 3, dest: start.pos[3]!, strike: null }], []], 2)).toBeNull();
    expect(replayFight(start, [[{ unit: 0, dest: start.pos[0]!, strike: null }, { unit: 0, dest: start.pos[0]!, strike: null }], []], 2)).toBeNull();
    expect(replayFight(start, [[{ unit: 0, dest: start.pos[0]!, strike: { weapon: 0, dir: 2, range: 9 } }], []], 2)).toBeNull();
  });

  it("takes a move alone, the rig's strike to come from where it stands, and refuses a second move (D-242)", () => {
    const [w] = played(start, 1)[0]!.filter((a) => a.strike && a.dest !== start.pos[a.unit]);
    expect(w).toBeDefined();
    const run = new FightRun(start, 2);
    expect(run.act({ unit: w!.unit, dest: w!.dest, strike: null, wait: true })).toBe(true);
    expect(run.acted.has(w!.unit)).toBe(false);
    expect(run.act({ unit: w!.unit, dest: start.pos[w!.unit]!, strike: null })).toBe(false);
    expect(run.act({ ...w!, wait: true })).toBe(false);
    expect(run.act(w!)).toBe(true);
    expect(run.act(w!)).toBe(false);
    // and the solver strikes such a rig from where it stands
    const moved = cloneCombat(start);
    moveUnit(moved, w!.unit, w!.dest);
    for (const a of solveTurn(moved, { mode: "best", moved: [w!.unit], maxNodes: 20_000 }).best!.plan) if (a.unit === w!.unit) expect(a.dest).toBe(w!.dest);
  });

  it("joins a second squad's rigs on free cells out of the invaders' way (D-187), and the fight goes on with them", () => {
    const c = cloneCombat(start);
    const rigs = [loadoutOf("pumper", [{ id: "waterCannon", ups: [0] }, null]), loadoutOf("ladder", [{ id: "deluge", ups: [] }, null])];
    const added = joinSquad(c, rigs);
    expect(added).toEqual([5, 6]);
    for (const u of added) {
      expect(teamOf(c, u)).toBe(SQUAD);
      expect(c.occ[c.pos[u]!]).toBe(u);
    }
    expect(c.arms[5]![0]!.damage).toBe(2);
    const struck = c.roster.flatMap((_, u) => (teamOf(c, u) === INVADERS && c.aim[u]! >= 0 ? [strikeCell(c, u, aimOf(c, u))] : []));
    for (const u of added) expect(struck).not.toContain(c.pos[u]);
    expect(replayFight(c, played(c, 2), 2)).not.toBeNull();
    // and two more invaders, each beside a building it aims at, out of the rigs' reach
    const more = reinforce(c, 2);
    expect(more).toHaveLength(2);
    for (const u of more) {
      expect(teamOf(c, u)).toBe(INVADERS);
      expect(c.arena.struct[strikeCell(c, u, aimOf(c, u))]).toBeGreaterThanOrEqual(0);
    }
    expect(replayFight(c, played(c, 2), 2)).not.toBeNull();
  });
});

describe("a round held (D-202)", () => {
  it("counts the squad's own blows: a rig pushing an invader into a full building doesn't hold the round", () => {
    const a = arena(["......", "..#...", "......", "......"]);
    const cell = (x: number, y: number) => y * a.w + x;
    const start = newCombat(a, [
      { kind: "wrecker", at: cell(2, 3) },
      { kind: "brute", at: cell(2, 2) },
    ]);
    // the brute aims at nothing: whatever is lost, the wrecker's ram loses it
    start.aim[1] = -1;
    const r = replayFight(start, [[{ unit: 0, dest: cell(2, 3), strike: { weapon: 0, dir: 0, range: 1 } }]], 1);
    expect(r?.lost).toBeGreaterThan(0);
    expect(r?.held).toBe(false);
    expect(r?.roundsHeld).toBe(0);
  });
});

describe("a fight's grade (D-208)", () => {
  it("is held with nobody lost, held with losses while the squad stands and a few are lost, else lost", () => {
    expect(gradeOf({ held: true, squadDown: false, lost: 0, rigsDown: 0 }, 200)).toBe("held");
    expect(gradeOf({ held: false, squadDown: false, lost: 0, rigsDown: 1 }, 200)).toBe("losses"); // a rig down, nobody lost
    expect(gradeOf({ held: false, squadDown: false, lost: FEW_LOST * 200, rigsDown: 0 }, 200)).toBe("losses");
    expect(gradeOf({ held: false, squadDown: false, lost: FEW_LOST * 200 + 1, rigsDown: 0 }, 200)).toBe("lost");
    expect(gradeOf({ held: false, squadDown: true, lost: 0, rigsDown: 3 }, 200)).toBe("lost");
  });

  it("is held when a fiftieth of the people at stake or fewer are lost and every rig stands", () => {
    expect(gradeOf({ held: false, squadDown: false, lost: MINOR_LOST * 200, rigsDown: 0 }, 200)).toBe("held");
    expect(gradeOf({ held: false, squadDown: false, lost: MINOR_LOST * 200 + 1, rigsDown: 0 }, 200)).toBe("losses");
    expect(gradeOf({ held: false, squadDown: false, lost: 1, rigsDown: 1 }, 200)).toBe("losses"); // a rig down costs the clean hold
  });
});
