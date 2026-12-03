import { describe, expect, it } from "vitest";
import { noFeats, tallyFeats, type Combat, type CombatEvent } from "../src";

// a roster's teams are all tallyFeats reads: a rig, then two invaders
const c = { roster: ["wrecker", "crawler", "brute"] } as unknown as Combat;

describe("feats (D-211)", () => {
  it("counts invaders drowned, fallen, crushed under a topple, and struck by their own", () => {
    const f = noFeats();
    tallyFeats(f, c, [{ t: "down", unit: 1, at: 3, drowned: true }, { t: "fall", unit: 2, drop: 3 }] as CombatEvent[], false);
    tallyFeats(f, c, [{ t: "topple", id: 0, dir: 1, cells: [4] }, { t: "crush", at: 4 }, { t: "damage", unit: 2, amount: 2 }, { t: "down", unit: 2, at: 4, drowned: false }] as CombatEvent[], false);
    tallyFeats(f, c, [{ t: "damage", unit: 1, amount: 1 }, { t: "damage", unit: 0, amount: 1 }] as CombatEvent[], true);
    expect(f).toMatchObject({ drowned: 1, fell: 1, crushed: 1, turned: 1 });
  });

  it("counts a rig hurt by an invader as nothing, and a squad's own blow on an invader as no turn", () => {
    const f = tallyFeats(noFeats(), c, [{ t: "damage", unit: 1, amount: 2 }] as CombatEvent[], false);
    expect(f.turned).toBe(0);
  });
});
