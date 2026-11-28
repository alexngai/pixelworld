import { describe, expect, it } from "vitest";
import {
  ISO_PROJECTION,
  ROTATIONS,
  STEEP_PROJECTION,
  STEP_WORLD,
  SUN_DIR,
  cameraRay,
  project,
  projectView,
  projectionInverse,
  projectionKey,
  projectionYaw,
  rayRise,
  rotateXY,
  sumUV,
  tileAspect,
  unprojectAtHeight,
  unprojectView,
  unrotateXY,
  yawProjection,
} from "../src/index";

describe("integer projection", () => {
  it("maps unit steps to exact pixel offsets", () => {
    expect(project(1, 0, 0, 0)).toMatchObject({ sx: 16, sy: 8 });
    expect(project(0, 1, 0, 0)).toMatchObject({ sx: -16, sy: 8 });
    expect(project(0, 0, 1, 0)).toMatchObject({ sx: 0, sy: -8 });
  });

  it("projects every integer grid point to integer pixels in all rotations", () => {
    for (const r of ROTATIONS) {
      for (let x = -3; x <= 3; x++)
        for (let y = -3; y <= 3; y++)
          for (let h = -2; h <= 2; h++) {
            const p = project(x, y, h, r);
            expect(Number.isInteger(p.sx)).toBe(true);
            expect(Number.isInteger(p.sy)).toBe(true);
          }
    }
  });

  it("matches an orthographic camera at 45° yaw / 30° pitch with step = 1/√6 cell", () => {
    const th = (30 * Math.PI) / 180;
    const s = 16 * Math.SQRT2; // pixels per world unit
    const right = [Math.SQRT1_2, -Math.SQRT1_2, 0];
    const up = [-Math.sin(th) / Math.SQRT2, -Math.sin(th) / Math.SQRT2, Math.cos(th)];
    const toCam = [Math.cos(th) / Math.SQRT2, Math.cos(th) / Math.SQRT2, Math.sin(th)];
    const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    for (const [x, y, h] of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [3, 5, 7],
      [-2, 4, -3],
    ] as const) {
      const p = [x, y, h * STEP_WORLD];
      const q = project(x, y, h, 0);
      expect(s * dot(p, right)).toBeCloseTo(q.sx, 9);
      expect(-s * dot(p, up)).toBeCloseTo(q.sy, 9);
      // camera depth is proportional to x + y + h/3
      expect(dot(p, toCam) / q.depth).toBeCloseTo(Math.sqrt(3) / (2 * Math.SQRT2), 9);
    }
  });

  it("depth increases toward the camera", () => {
    // moving toward the viewer (+x+y) or up increases depth
    expect(project(1, 1, 0, 0).depth).toBeGreaterThan(project(0, 0, 0, 0).depth);
    expect(project(0, 0, 1, 0).depth).toBeGreaterThan(project(0, 0, 0, 0).depth);
  });

  it("rotations are proper, invertible and cycle with period 4", () => {
    for (const r of ROTATIONS) {
      const [ax, ay] = rotateXY(1, 0, r);
      const [bx, by] = rotateXY(0, 1, r);
      expect(ax * by - ay * bx).toBe(1);
      const [u, v] = rotateXY(3, -7, r);
      expect(unrotateXY(u, v, r)).toEqual([3, -7]);
    }
    let p: [number, number] = [2, 5];
    for (let i = 0; i < 4; i++) p = rotateXY(p[0], p[1], 1);
    expect(p).toEqual([2, 5]);
  });

  it("unprojects onto a height plane", () => {
    for (const r of ROTATIONS) {
      const q = project(4.25, -1.5, 3, r);
      const [x, y] = unprojectAtHeight(q.sx, q.sy, 3, r);
      expect(x).toBeCloseTo(4.25, 9);
      expect(y).toBeCloseTo(-1.5, 9);
    }
  });

  it("lights the three canonical faces at evenly spaced levels", () => {
    const top = SUN_DIR[2];
    const left = SUN_DIR[1]; // +y face appears on the left
    const right = SUN_DIR[0]; // +x face appears on the right
    expect(top).toBeGreaterThan(left);
    expect(left).toBeGreaterThan(right);
    expect(right).toBeGreaterThan(0);
    expect(top - left).toBeCloseTo(left - right, 1);
  });
});

describe("projections (D-195)", () => {
  const PROJECTIONS = [
    ["2:1", ISO_PROJECTION],
    ["4:3", STEEP_PROJECTION],
  ] as const;

  it("the 2:1 projection is the default", () => {
    for (const [x, y, h, r] of [
      [3, -2, 5, 0],
      [-4, 7, 1, 3],
    ] as const)
      expect(project(x, y, h, r, ISO_PROJECTION)).toEqual(project(x, y, h, r));
    expect(projectionKey(ISO_PROJECTION)).toBe("");
    expect(projectionKey(STEEP_PROJECTION)).not.toBe("");
  });

  it("the higher camera's tiles are 4:3 and its steps 8 px, in whole pixels", () => {
    expect(project(1, 0, 0, 0, STEEP_PROJECTION)).toMatchObject({ sx: 16, sy: 12 });
    expect(project(0, 1, 0, 0, STEEP_PROJECTION)).toMatchObject({ sx: -16, sy: 12 });
    expect(project(0, 0, 1, 0, STEEP_PROJECTION)).toMatchObject({ sx: 0, sy: -8 });
  });

  it("a tile's height over its width is 1/2 at 2:1 and 3/4 at 4:3", () => {
    expect(tileAspect(ISO_PROJECTION)).toBe(0.5);
    expect(tileAspect(STEEP_PROJECTION)).toBe(0.75);
  });

  for (const [name, p] of PROJECTIONS) {
    it(`${name}: unprojecting at a height undoes projecting, in every rotation`, () => {
      for (const r of ROTATIONS)
        for (const [x, y, h] of [
          [2.5, -1.25, 3],
          [-7, 4, -2],
          [0.3, 0.9, 11],
        ] as const) {
          const s = project(x, y, h, r, p);
          const [gx, gy] = unprojectAtHeight(s.sx, s.sy, h, r, p);
          expect(gx).toBeCloseTo(x, 9);
          expect(gy).toBeCloseTo(y, 9);
        }
    });

    it(`${name}: the inverse turns a screen point and depth back into (u, v, h)`, () => {
      const m = projectionInverse(p);
      const k = sumUV(p);
      for (const [u, v, h] of [
        [1, 2, 3],
        [-5, 0.5, 7],
      ] as const) {
        const s = projectView(u, v, h, p);
        const at = [0, 1, 2].map((row) => m[row]! * s.sx + m[3 + row]! * s.sy + m[6 + row]! * s.depth);
        expect(at[0]).toBeCloseTo(u, 9);
        expect(at[1]).toBeCloseTo(v, 9);
        expect(at[2]).toBeCloseTo(h, 9);
        expect(k[0] * s.sx + k[1] * s.sy + k[2] * s.depth).toBeCloseTo(u + v, 9);
        const [gu, gv] = unprojectView(s.sx, s.sy, h, p);
        expect(gu).toBeCloseTo(u, 9);
        expect(gv).toBeCloseTo(v, 9);
      }
    });

    it(`${name}: depth grows toward the camera along a view ray`, () => {
      // a ray: a cell nearer each way and as many steps up as keep it on one screen point
      const rise = (p.y[0] + p.y[1]) / -p.y[2];
      const a = projectView(0, 0, 0, p);
      const b = projectView(1, 1, rise, p);
      expect(b.sx).toBeCloseTo(a.sx, 9);
      expect(b.sy).toBeCloseTo(a.sy, 9);
      expect(b.depth).toBeGreaterThan(a.depth);
    });
  }

  it("the 2:1 reveal sum is the old sy / 32 + 0.75 depth", () => {
    const [a, b, c] = sumUV(ISO_PROJECTION);
    expect(a).toBeCloseTo(0, 12);
    expect(b).toBeCloseTo(1 / 32, 12);
    expect(c).toBeCloseTo(0.75, 12);
  });
});

describe("a view turned by a yaw (D-205)", () => {
  const YAWED = [
    ["2:1 at -29°", yawProjection(ISO_PROJECTION, -29)],
    ["4:3 at -29°", yawProjection(STEEP_PROJECTION, -29)],
    ["4:3 at 12.5°", yawProjection(STEEP_PROJECTION, 12.5)],
  ] as const;

  it("no yaw is the projection itself; a yaw's rows are rounded, so its key is stable", () => {
    expect(yawProjection(STEEP_PROJECTION, 0)).toBe(STEEP_PROJECTION);
    const a = yawProjection(STEEP_PROJECTION, -29);
    expect(projectionKey(a)).toBe(projectionKey(yawProjection(STEEP_PROJECTION, -29)));
    expect(projectionKey(a)).not.toBe(projectionKey(STEEP_PROJECTION));
    for (const row of [a.x, a.y, a.d]) for (const n of row.slice(0, 2)) expect(n * 1024).toBe(Math.round(n * 1024));
    expect(a.y[2]).toBe(-8); // heights stay 8 px a step
    // it says it's turned (the bake snaps it), which doesn't change what it lays out
    expect(a.yaw).toBe(-29);
    expect(STEEP_PROJECTION.yaw).toBeUndefined();
    expect(projectionKey({ ...a, yaw: undefined })).toBe(projectionKey(a));
  });

  it("the turn is the world turned before the projection lays it out", () => {
    const p = yawProjection(ISO_PROJECTION, 30);
    const t = (30 * Math.PI) / 180;
    const [u, v] = [2, -1];
    const turned = projectView(u * Math.cos(t) - v * Math.sin(t), u * Math.sin(t) + v * Math.cos(t), 3);
    const s = projectView(u, v, 3, p);
    expect(s.sx).toBeCloseTo(turned.sx, 1);
    expect(s.sy).toBeCloseTo(turned.sy, 1);
    // Manhattan's grid (streets at 29°, x toward y) turned by -29° runs along the view's axes: the diagonals of the screen
    const m = yawProjection(STEEP_PROJECTION, -29);
    const along = projectView(Math.cos((29 * Math.PI) / 180), Math.sin((29 * Math.PI) / 180), 0, m);
    expect(along.sx / along.sy).toBeCloseTo(16 / 12, 2);
  });

  it("the unturned views' rays are as before: (1, 1) rising 2 and 3", () => {
    expect(cameraRay(ISO_PROJECTION)).toEqual([1, 1, 2]);
    expect(cameraRay(STEEP_PROJECTION)).toEqual([1, 1, 3]);
    expect(rayRise(ISO_PROJECTION)).toBe(2);
    expect(rayRise(STEEP_PROJECTION)).toBe(3);
    expect(cameraRay(ISO_PROJECTION, 1)).toEqual([1, -1, 2]);
    expect(projectionYaw(STEEP_PROJECTION)).toBeCloseTo(0, 9);
  });

  for (const [name, p] of YAWED) {
    it(`${name}: unprojecting at a height undoes projecting, in every rotation`, () => {
      for (const r of ROTATIONS)
        for (const [x, y, h] of [
          [2.5, -1.25, 3],
          [-7, 4, -2],
          [0.3, 0.9, 11],
        ] as const) {
          const s = project(x, y, h, r, p);
          const [gx, gy] = unprojectAtHeight(s.sx, s.sy, h, r, p);
          expect(gx).toBeCloseTo(x, 9);
          expect(gy).toBeCloseTo(y, 9);
        }
    });

    it(`${name}: a view ray keeps its screen point, rises as the unturned view's, and grows in depth`, () => {
      const rise = p === YAWED[0][1] ? 2 : 3;
      expect(rayRise(p)).toBeCloseTo(rise, 3);
      for (const r of ROTATIONS) {
        const [gx, gy, dh] = cameraRay(p, r);
        expect(Math.hypot(gx, gy)).toBeCloseTo(Math.SQRT2, 5);
        const a = project(3, -2, 1, r, p);
        const b = project(3 + gx, -2 + gy, 1 + dh, r, p);
        expect(b.sx).toBeCloseTo(a.sx, 3);
        expect(b.sy).toBeCloseTo(a.sy, 3);
        expect(b.depth).toBeGreaterThan(a.depth);
      }
    });

    it(`${name}: the reveal's nearness is the distance along the ray over the ground`, () => {
      const k = sumUV(p);
      const [a, b] = cameraRay(p);
      for (const [u, v, h] of [
        [1, 2, 3],
        [-5, 0.5, 7],
      ] as const) {
        const s = projectView(u, v, h, p);
        expect(k[0] * s.sx + k[1] * s.sy + k[2] * s.depth).toBeCloseTo(a * u + b * v, 6);
      }
    });
  }

  it("a projection's yaw is the turn given", () => {
    expect(projectionYaw(yawProjection(STEEP_PROJECTION, -29))).toBeCloseTo(-29, 1);
    expect(projectionYaw(yawProjection(ISO_PROJECTION, 12.5))).toBeCloseTo(12.5, 1);
  });
});
