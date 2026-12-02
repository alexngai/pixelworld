import { describe, expect, it } from "vitest";
import { pressed, pressureCap, pressureOf } from "../src/pressures";
import { DIFFICULTIES } from "../src/runs";

describe("pressures (D-211)", () => {
  it("sum their points, capped at two more than the most a city was held under", () => {
    expect(pressureOf(["thin", "crowded"])).toBe(3);
    expect(pressureOf(["nope"])).toBe(0);
    expect(pressureCap(0)).toBe(2);
    expect(pressureCap(3)).toBe(5);
  });

  it("change Mastery's numbers and the fights it makes", () => {
    const p = pressed(DIFFICULTIES.mastery, ["thin", "noreset", "crowded", "reinforced", "lean", "relentless"]);
    expect(p.level.trust).toBe(DIFFICULTIES.mastery.trust - 1);
    expect(p.level.resets).toBe(0);
    expect(p).toMatchObject({ invaders: 1, arrivals: 1, markup: 1 });
    expect(p.level.ramp[2]?.[0]).toBeGreaterThan(0);
    expect(p.level.ramp[4]![0]).toBeGreaterThan(DIFFICULTIES.mastery.ramp[4]![0]);
    expect(pressed(DIFFICULTIES.mastery, [])).toMatchObject({ level: DIFFICULTIES.mastery, invaders: 0, arrivals: 0, markup: 0 });
  });
});
