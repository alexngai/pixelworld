import { describe, expect, it } from "vitest";
import { dustBehind } from "../src/splats";

/** A dust storm's walls (D-245): fronts across the wind, a period apart, carried with it. */
describe("dustBehind", () => {
  const east = [1, 0] as const;

  it("is 0 at a front and grows upwind of it, to the next front's", () => {
    expect(dustBehind(0, 0, ...east, 0.5)).toBe(0);
    expect(dustBehind(-10, 0, ...east, 0.5)).toBeCloseTo(10);
    expect(dustBehind(10, 0, ...east, 0.5)).toBeCloseTo(150); // just downwind: as far as can be from the front behind it
    expect(dustBehind(-170, 0, ...east, 0.5)).toBeCloseTo(10); // the next period's
    expect(dustBehind(0, 55, ...east, 0.5)).toBe(0); // across the wind, the same
  });

  it("follows the wind's way, and the front is ragged", () => {
    expect(dustBehind(0, -10, 0, 1, 0.5)).toBeCloseTo(10);
    expect(dustBehind(0, 0, ...east, 1)).toBeCloseTo(15);
    expect(dustBehind(0, 0, ...east, 0)).toBeCloseTo(145);
  });
});
