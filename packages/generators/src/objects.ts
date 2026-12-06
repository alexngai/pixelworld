import { STEP_WORLD } from "@pixelworlds/grid";
import { DIRECT_RAMP_BASE, FACE_OBJECT, MeshBuilder, type MeshData } from "./mesh";
import type { VoxelModel, VoxelScale } from "./voxel";

/** Axis-aligned box in object-local grid space (cells, cells, steps). */
export interface Box {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  ramp: number; // ramp id in the palette
  /** Turn about the vertical axis through the origin (radians, x toward y); vehicles. */
  rot?: number;
  /**
   * Tilt before the turn, about a point on the vertical axis at height `pivot`
   * (steps): `roll` about x (radians, +y down) then `pitch` about y (radians,
   * +x up); a plane banking and climbing. In cubic voxels (VOXEL: a cell is
   * as wide as 2 steps are tall).
   */
  pitch?: number;
  roll?: number;
  pivot?: number;
  /**
   * Drawn round within its bounds, not as a box (D-223): an `ellipsoid`, or a
   * `cylinder` along `axis` (default z) narrowing to `taper` of its width at
   * its far end (default 1; 0 a cone). Lit by its true normals, so it shades
   * in bands of its ramp; a creature's body, a wheel, a tank.
   */
  shape?: "ellipsoid" | "cylinder";
  axis?: "x" | "y" | "z";
  taper?: number;
  /**
   * Cut with this many flat faces round it, not smooth (D-223): each face
   * one shade, as armour or a chitin plate, where smooth reads as flesh.
   */
  facets?: number;
  /**
   * Moved by this after its tilt, before its turn (cells, cells, steps;
   * D-223): a part built about the origin, tilted there, then put where it
   * goes, as a limb at a slant. The turn takes it round with the rest.
   */
  shift?: readonly [number, number, number];
}

/** Steps as tall as a cell is wide, in cubic voxels: for tilting. */
const STEPS_PER_CELL = 2;
/** Facets round a round box, and bands from pole to pole of an ellipsoid. */
const ROUND_SEGMENTS = 16;
const ROUND_RINGS = 8;

type V3 = [number, number, number];

/**
 * A round box's triangles (D-223), each vertex with its normal, in true 3D
 * (cells; heights in cells, a step STEP_WORLD): the caller takes heights back
 * to steps.
 */
function roundTriangles(b: Box, emit: (p: V3, n: V3) => void): void {
  const lo: V3 = [b.x0, b.y0, b.z0 * STEP_WORLD];
  const hi: V3 = [b.x1, b.y1, b.z1 * STEP_WORLD];
  const c: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const r: V3 = [(hi[0] - lo[0]) / 2, (hi[1] - lo[1]) / 2, (hi[2] - lo[2]) / 2];
  const unit = (v: V3): V3 => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const segments = b.facets ?? ROUND_SEGMENTS;
  const rings = b.facets ? Math.max(2, Math.round(b.facets / 2)) : ROUND_RINGS;
  // faceted, a triangle takes its own face's normal, the way its smooth normals face
  const face = (tri: [V3, V3][]): V3 | null => {
    const [a, q, d] = tri.map((v) => v[0]) as [V3, V3, V3];
    const e1: V3 = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
    const e2: V3 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n: V3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (Math.hypot(...n) < 1e-12) return null;
    const along = tri.reduce((sum, [, m]) => sum + n[0] * m[0] + n[1] * m[1] + n[2] * m[2], 0);
    return unit(along < 0 ? [-n[0], -n[1], -n[2]] : n);
  };
  const quad = (a: [V3, V3], q: [V3, V3], d: [V3, V3], e: [V3, V3]) => {
    for (const tri of [[a, q, d], [a, d, e]]) {
      const n = b.facets ? face(tri) : null;
      if (b.facets && !n) continue;
      for (const [p, pn] of tri) emit(p, n ?? pn);
    }
  };
  if (b.shape === "ellipsoid") {
    const at = (i: number, j: number): [V3, V3] => {
      const t = (i / segments) * 2 * Math.PI;
      const f = (j / rings) * Math.PI - Math.PI / 2;
      const s: V3 = [Math.cos(f) * Math.cos(t), Math.cos(f) * Math.sin(t), Math.sin(f)];
      return [[c[0] + r[0] * s[0], c[1] + r[1] * s[1], c[2] + r[2] * s[2]], unit([s[0] / r[0], s[1] / r[1], s[2] / r[2]])];
    };
    for (let j = 0; j < rings; j++) for (let i = 0; i < segments; i++) quad(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
    return;
  }
  // a cylinder: w along its axis, u and v across
  const [w, u, v] = b.axis === "x" ? [0, 1, 2] : b.axis === "y" ? [1, 2, 0] : [2, 0, 1];
  const taper = b.taper ?? 1;
  const len = hi[w]! - lo[w]!;
  const put = (pu: number, pv: number, pw: number): V3 => {
    const p: V3 = [0, 0, 0];
    [p[u], p[v], p[w]] = [pu, pv, pw];
    return p;
  };
  const ring = (i: number, end: 0 | 1): [V3, V3] => {
    const t = (i / segments) * 2 * Math.PI;
    const s = end ? taper : 1;
    const p = put(c[u]! + r[u]! * s * Math.cos(t), c[v]! + r[v]! * s * Math.sin(t), end ? hi[w]! : lo[w]!);
    return [p, unit(put(Math.cos(t) / r[u]!, Math.sin(t) / r[v]!, (1 - taper) / len))];
  };
  const cap = (end: 0 | 1, i: number): [V3, V3] => [ring(i, end)[0], put(0, 0, end ? 1 : -1)];
  const mid = (end: 0 | 1): [V3, V3] => [put(c[u]!, c[v]!, end ? hi[w]! : lo[w]!), put(0, 0, end ? 1 : -1)];
  for (let i = 0; i < segments; i++) {
    quad(ring(i, 0), ring(i + 1, 0), ring(i + 1, 1), ring(i, 1));
    for (const end of [0, 1] as const) if (end === 0 || taper > 0) for (const p of [mid(end), cap(end, i), cap(end, i + 1)]) emit(...p);
  }
}

/** Closed boxes as a mesh (all six faces; the depth test hides the rest). */
export function buildBoxesMesh(boxes: Box[]): MeshData {
  const mb = new MeshBuilder();
  for (const b of boxes) {
    const mat = DIRECT_RAMP_BASE + b.ramp;
    const cos = Math.cos(b.rot ?? 0);
    const sin = Math.sin(b.rot ?? 0);
    const tilted = !!(b.pitch || b.roll);
    const cp = Math.cos(b.pitch ?? 0);
    const sp = Math.sin(b.pitch ?? 0);
    const cr = Math.cos(b.roll ?? 0);
    const sr = Math.sin(b.roll ?? 0);
    const pivot = b.pivot ?? 0;
    // roll, then pitch, about the pivot (in cubic units); a normal turns without the shift
    const tilt = (v: [number, number, number], normal: boolean): [number, number, number] => {
      if (!tilted) return v;
      const z = normal ? v[2] : (v[2] - pivot) / STEPS_PER_CELL;
      const y1 = v[1] * cr + z * sr;
      const z1 = -v[1] * sr + z * cr;
      const x2 = v[0] * cp - z1 * sp;
      const z2 = v[0] * sp + z1 * cp;
      return [x2, y1, normal ? z2 : z2 * STEPS_PER_CELL + pivot];
    };
    const shift = b.shift;
    const turn = (v: [number, number, number], normal = false): [number, number, number] => {
      let t = tilt(v, normal);
      if (shift && !normal) t = [t[0] + shift[0], t[1] + shift[1], t[2] + shift[2]];
      return b.rot ? [t[0] * cos - t[1] * sin, t[0] * sin + t[1] * cos, t[2]] : t;
    };
    const quad = (
      a: [number, number, number],
      c: [number, number, number],
      d: [number, number, number],
      e: [number, number, number],
      n: [number, number, number],
    ) => {
      for (const v of [a, c, d, a, d, e]) mb.vertex(turn(v), turn(n, true), mat, FACE_OBJECT, 1, 0, 0);
    };
    if (b.shape) {
      roundTriangles(b, (p, n) => mb.vertex(turn([p[0], p[1], p[2] / STEP_WORLD]), turn(n, true), mat, FACE_OBJECT, 1, 0, 0));
      continue;
    }
    const { x0, y0, z0, x1, y1, z1 } = b;
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1]);
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]);
    quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [-1, 0, 0]);
    quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0]);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
  }
  return mb.build();
}

/** M0 placeholder vehicle: a small rover with a cab, centred on the origin. */
export function roverBoxes(bodyRamp: number, cabRamp: number): Box[] {
  return [
    { x0: -0.375, y0: -0.25, z0: 0, x1: 0.375, y1: 0.25, z1: 0.75, ramp: bodyRamp },
    { x0: -0.125, y0: -0.25, z0: 0.75, x1: 0.25, y1: 0.25, z1: 1.5, ramp: cabRamp },
  ];
}

/**
 * A voxel model as boxes, for sprites baked from boxes (traffic vehicles,
 * D-064): runs of one material along x merge, and equal runs in neighbouring
 * rows merge across y. The model is centred on the origin and stands on z = 0;
 * `rot` turns every box with it.
 */
export function modelBoxes(model: VoxelModel, voxel: VoxelScale, rot = 0): Box[] {
  const out: Box[] = [];
  const ox = (model.sx * voxel.h) / 2;
  const oy = (model.sy * voxel.h) / 2;
  for (let z = 0; z < model.sz; z++) {
    let open = new Map<string, Box>();
    for (let y = 0; y < model.sy; y++) {
      const next = new Map<string, Box>();
      for (let x = 0; x < model.sx; ) {
        const m = model.get(x, y, z);
        if (!m) {
          x++;
          continue;
        }
        let x1 = x + 1;
        while (x1 < model.sx && model.get(x1, y, z) === m) x1++;
        const key = `${x},${x1},${m}`;
        const prev = open.get(key);
        if (prev) prev.y1 = (y + 1) * voxel.h - oy;
        const b = prev ?? {
          x0: x * voxel.h - ox,
          x1: x1 * voxel.h - ox,
          y0: y * voxel.h - oy,
          y1: (y + 1) * voxel.h - oy,
          z0: z * voxel.v,
          z1: (z + 1) * voxel.v,
          ramp: model.materials[m]!,
          rot,
        };
        if (!prev) out.push(b);
        next.set(key, b);
        x = x1;
      }
      open = next;
    }
  }
  return out;
}
