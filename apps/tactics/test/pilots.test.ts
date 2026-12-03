import { FIGHTERS, noFeats } from "@pixelworlds/tactics";
import { describe, expect, it } from "vitest";
import type { FightOutcome } from "../src/fight";
import { afterBlock, crewFor, fillRoster, piloted, rankOf, recruit, seatOf } from "../src/pilots";
import type { Profile } from "../src/runs";

const fresh = (): Profile => ({ blocksHeld: 0, operationsHeld: 0, runs: 0 });
const outcome = (o: Partial<FightOutcome>): FightOutcome =>
  ({ held: true, grade: "held", rigsDown: 0, rigsLost: [], feats: noFeats(), routed: false, bonuses: [], lost: 0, atStake: 100, squadDown: false, roundsHeld: 3, rounds: 3, invadersDown: 0, razed: [], turns: [], ...o }) as FightOutcome;

describe("pilots (D-211)", () => {
  it("fill the roster to three, and a veteran earned joins once, ranked", () => {
    const p = fresh();
    fillRoster(p, 1, []);
    expect(p.pilots).toHaveLength(3);
    fillRoster(p, 9, ["Ines Okafor"]);
    fillRoster(p, 17, ["Ines Okafor"]);
    expect(p.pilots!.filter((x) => x.name === "Ines Okafor")).toHaveLength(1);
    expect(rankOf(p.pilots!.find((x) => x.name === "Ines Okafor")!)).toBe(2);
    expect(new Set(p.pilots!.map((x) => x.name)).size).toBe(p.pilots!.length);
  });

  it("rank up on blocks held, and are lost for good with their rig", () => {
    const p = fresh();
    p.pilots = [recruit(p, 0), recruit(p, 1)];
    const crew = p.pilots.map(seatOf);
    afterBlock(p, crew, outcome({ grade: "held" }));
    const r = afterBlock(p, crew, outcome({ grade: "losses", rigsLost: [1] }));
    expect(r.lost.map((x) => x.rig)).toEqual([1]);
    expect(p.pilots).toHaveLength(1);
    expect(p.fallen).toHaveLength(1);
    expect(rankOf(p.pilots[0]!)).toBe(2); // 2 + 1 xp
    expect(r.promoted).toHaveLength(1);
    expect(crewFor(p, 3)).toHaveLength(1);
  });

  it("give their perks to the rig's loadout", () => {
    const l = { kind: "wrecker" as const, arms: FIGHTERS.wrecker.weapons };
    const out = piloted(l, ["plated", "hitter"]);
    expect(out.hp).toBe(FIGHTERS.wrecker.hp + 1);
    expect(out.arms[0]!.damage).toBe(FIGHTERS.wrecker.weapons[0]!.damage + 1);
    expect(out.arms[1]!.kind).toBe("evacuate");
    expect(piloted(l, [])).toBe(l);
  });
});
