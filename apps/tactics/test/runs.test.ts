import { describe, expect, it } from "vitest";
import { playedGrade, reward } from "../src/runs";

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
