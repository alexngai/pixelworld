import { rotateXY, type Rotation } from "@pixelworlds/grid";
import { describe, expect, it } from "vitest";
import { decalTransform } from "../../src/runtime/compositor";

/** A board's cells painted into the world (D-233): the view's (u, v) back to the board's (x, y). */
describe("the cell decal's transform", () => {
  // a board turned 30°, 2.5 world cells a board cell, its corner at (40, 12)
  const turn = (30 * Math.PI) / 180;
  const toWorld = (x: number, y: number) => ({
    x: 40 + 2.5 * (x * Math.cos(turn) - y * Math.sin(turn)),
    y: 12 + 2.5 * (x * Math.sin(turn) + y * Math.cos(turn)),
  });

  it("takes a board point, seen from any side, back to itself", () => {
    const rs = 3;
    for (const r of [0, 1, 2, 3] as Rotation[]) {
      const m = decalTransform(toWorld, rs, r);
      for (const [x, y] of [[0, 0], [8, 0], [3.25, 5.5], [-1, 9]] as const) {
        const w = toWorld(x, y);
        const [u, v] = rotateXY(w.x * rs, w.y * rs, r);
        // columns: x = m0 u + m3 v + m6, y = m1 u + m4 v + m7
        expect(m[0]! * u + m[3]! * v + m[6]!).toBeCloseTo(x, 9);
        expect(m[1]! * u + m[4]! * v + m[7]!).toBeCloseTo(y, 9);
      }
      expect([m[2], m[5], m[8]]).toEqual([0, 0, 1]);
    }
  });
});
