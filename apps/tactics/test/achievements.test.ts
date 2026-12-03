import { noFeats } from "@pixelworlds/tactics";
import { describe, expect, it } from "vitest";
import { difficultyOpen, earn, noTally, squadOpen, weaponOpen } from "../src/achievements";
import type { FightOutcome } from "../src/fight";
import type { Profile } from "../src/runs";

const fresh = (): Profile => ({ blocksHeld: 0, operationsHeld: 0, runs: 0 });
const outcome = (o: Partial<FightOutcome>): FightOutcome =>
  ({ held: true, grade: "held", rigsDown: 0, rigsLost: [], feats: noFeats(), routed: false, bonuses: [], lost: 0, atStake: 100, squadDown: false, roundsHeld: 3, rounds: 3, invadersDown: 0, razed: [], turns: [], ...o }) as FightOutcome;

describe("achievements (D-211)", () => {
  it("are earned once, by what a block did, and unlock what they name", () => {
    const p = fresh();
    expect(weaponOpen(p, "foam")).toBe(false);
    const m = { at: "block", outcome: outcome({ feats: { ...noFeats(), drowned: 2 } }), run: noTally(), difficulty: "standard", pressure: 0 } as const;
    expect(earn(p, m).map((a) => a.id)).toEqual(["drink"]);
    expect(earn(p, m)).toEqual([]);
    expect(weaponOpen(p, "foam")).toBe(true);
    expect(weaponOpen(p, "ram")).toBe(true); // a squad's own: open from the start
  });

  it("open a squad by its feat over the run, and Mastery once a city is held on Standard", () => {
    const p = fresh();
    expect(squadOpen(p, "demolition")).toBe(true);
    expect(squadOpen(p, "brigade")).toBe(false);
    earn(p, { at: "block", outcome: outcome({}), run: { ...noTally(), feats: { ...noFeats(), doused: 3 } }, difficulty: "steady", pressure: 0 });
    expect(squadOpen(p, "brigade")).toBe(true);
    expect(difficultyOpen(p, "mastery")).toBe(false);
    earn(p, { at: "run", held: true, run: noTally(), difficulty: "steady", pressure: 0 });
    expect(difficultyOpen(p, "mastery")).toBe(false);
    earn(p, { at: "run", held: true, run: noTally(), difficulty: "standard", pressure: 0 });
    expect(difficultyOpen(p, "mastery")).toBe(true);
  });
});
