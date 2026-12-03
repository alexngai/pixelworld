import { describe, expect, it } from "vitest";
import { SQUADS, gradeOf } from "@pixelworlds/tactics";
import { DIFFICULTIES, DIFFICULTY_IDS, newRun, playedGrade, reward } from "../src/runs";

/** What a block pays by its grade (D-208). */
describe("a block's pay", () => {
  const bonuses = [{ met: true }, { met: false }];
  it("pays a held block most, one held with losses less, a lost one nothing", () => {
    const held = reward({ grade: "held", roundsHeld: 3, rounds: 3, bonuses });
    const losses = reward({ grade: "losses", roundsHeld: 1, rounds: 3, bonuses });
    expect(held.cores).toBe(1);
    expect(losses.cores).toBe(0);
    expect(held.reputation).toBeGreaterThan(losses.reputation);
    expect(reward({ grade: "losses", roundsHeld: 0, rounds: 3 }).reputation).toBe(1);
    expect(reward({ grade: "lost", roundsHeld: 2, rounds: 3, bonuses })).toEqual({ reputation: 0, cores: 0 });
  });

  it("reads a result kept before grades as held, or held with losses", () => {
    expect(playedGrade({ held: true, lost: 0 })).toBe("held");
    expect(playedGrade({ held: false, lost: 50 })).toBe("losses");
    expect(playedGrade({ held: false, lost: 50, grade: "lost" })).toBe("lost");
  });
});

describe("difficulty", () => {
  it("steps from Steady to Mastery: less trust, fewer of the people forgiven, fewer resets and hints, a harsher last wave", () => {
    const [steady, standard, mastery] = DIFFICULTY_IDS.map((id) => DIFFICULTIES[id]);
    for (const [easier, harder] of [
      [steady!, standard!],
      [standard!, mastery!],
    ] as const) {
      expect(easier.trust).toBeGreaterThan(harder.trust);
      expect(easier.minorLost).toBeGreaterThan(harder.minorLost);
      expect(easier.resets + easier.hints).toBeGreaterThan(harder.resets + harder.hints);
      expect(easier.ramp[4]?.[0] ?? 0).toBeLessThan(harder.ramp[4]?.[0] ?? 0);
    }
  });

  it("grades a block that loses a few as held on Standard, held with losses on Mastery", () => {
    const r = { held: false, squadDown: false, lost: 3, rigsDown: 0 };
    expect(gradeOf(r, 200, DIFFICULTIES.standard.minorLost)).toBe("held");
    expect(gradeOf(r, 200, DIFFICULTIES.mastery.minorLost)).toBe("losses");
  });

  it("starts a run at the difficulty asked for, Standard by default", () => {
    expect(newRun(SQUADS[0]!).difficulty).toBe("standard");
    expect(newRun(SQUADS[0]!, "mastery").difficulty).toBe("mastery");
  });
});
