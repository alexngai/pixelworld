import { ISO_PROJECTION, STEEP_PROJECTION, project, yawProjection, type Rotation } from "@pixelworlds/grid";
import { describe, expect, it } from "vitest";
import { pitchedProjection, turnedProjection } from "../src/live";

describe("turnedProjection", () => {
  const points = [
    [3, 7, 2],
    [-11.5, 4.25, 9],
    [128, 96, -3],
  ] as const;

  for (const base of [ISO_PROJECTION, STEEP_PROJECTION, yawProjection(ISO_PROJECTION, -29)])
    it(`lays the world out at 90 r exactly as rotation r does (${base.yaw ?? 0}°)`, () => {
      for (const r of [0, 1, 2, 3] as Rotation[])
        for (const yaw of [90 * r, 90 * r + 360, 90 * r - 360]) {
          const live = turnedProjection(base, yaw);
          for (const [x, y, h] of points) expect(project(x, y, h, 0, live)).toEqual(project(x, y, h, r, base));
          // the bake's own snapping and sun go by the view's yaw, as rotation r's do
          expect(live.yaw).toBe(base.yaw);
        }
    });

  it("turns any other yaw as yawProjection does", () => {
    expect(turnedProjection(ISO_PROJECTION, 37.5)).toEqual(yawProjection(ISO_PROJECTION, 37.5));
  });
});

describe("pitchedProjection", () => {
  it("is the 2:1 view at 30°", () => {
    const p = pitchedProjection(30);
    for (const row of ["x", "y", "d"] as const) p[row].forEach((v, i) => expect(v).toBeCloseTo(ISO_PROJECTION[row][i]!, 10));
  });
});
