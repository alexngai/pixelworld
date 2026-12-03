import { oklab, parseHex } from "@pixelworlds/style";
import { generateContained, type ModelFailure, type ModelSite } from "./failures";
import { MeshBuilder, type MeshData } from "./mesh";
import { getGenerator } from "./registry";
import { VoxelModel, meshLines, meshVoxels, rng, type VoxelScale } from "./voxel";

/**
 * Procedural assets for semantic groups (D-030). A style pack maps group
 * names to a generator and its parameters; the pipeline only names groups.
 * Generators are looked up by name in the registry (registry.ts): the
 * built-ins, and whatever plugins registered (D-071).
 *
 * Objects use a fixed pixel scale: one voxel is a 2×1 px top and 1 px tall
 * at native zoom, whatever the map's layout scale (object scale, D-010).
 */

/** An object placed by the pipeline (world cell coordinates). */
export interface ObjectInstance {
  /** Semantic group, e.g. "tree.conifer" or "building.tower". */
  g: string;
  x: number;
  y: number;
  /** Seed: picks the variant and drives the generator. */
  s: number;
  /** Quarter turns (vegetation, and landmarks without a footprint). */
  r?: number;
  /** Footprint polygon in world cells (buildings). */
  fp?: [number, number][];
  /** The footprint's courtyards: rings in world cells, left out of it (buildings; D-088). */
  fh?: [number, number][][];
  /** Real height in metres (buildings, landmarks). */
  hm?: number;
  /** Real metres per cell at the instance (warped worlds; the world's scale otherwise). */
  m?: number;
  /** Absolute top height in steps (dam crests), overriding hm. */
  top?: number;
  /** Landmark registry id (landmarks, M3). */
  id?: string;
  /** Overture roof shape (buildings, M3): flat, pyramidal, dome, hipped, gabled, … */
  rs?: string;
  /** A measured gable's ridge direction (D-220): 0-3 in 45° steps from +x, y growing south (as fr, modulo a half turn). */
  rd?: number;
  /** Overture facade material, e.g. glass (buildings, M3). */
  fm?: string;
  /** Overture facade colour (#rrggbb), kept for later use. */
  fc?: string;
  /** Roof colour (#rrggbb): Overture's, or measured from above (D-216); drawn in the nearest roof ramp. */
  rc?: string;
  /** Typology hints (D-055): the direction the front faces (0-7, 45° steps from +x), a corner lot, year built, storeys. */
  fr?: number;
  cn?: number;
  yr?: number;
  fl?: number;
  /** Base height in steps (long landmarks, so every tile builds them alike). */
  z0?: number;
  /** A piece of a long landmark: the whole line's ends [ax, ay, bx, by] and half-width, in cells. */
  ln?: [number, number, number, number];
  lw?: number;
  /** A bridge's approaches (D-131): how far its line runs on past each anchorage over land, in cells, at a and at b. */
  ap?: [number, number];
  /** The ground (steps) where each approach lands, at a and at b. */
  az?: [number, number];
}

/** Footprints wider than this (cells) are owned per voxel column (see meshVoxels). */
export const BIG_FOOTPRINT_CELLS = 16;

/** A footprint's bounding box in cells: [x0, y0, x1, y1]. */
export function footprintBounds(fp: [number, number][]): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of fp) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

/** Style-pack entry for a group: generator name, role → ramp name, parameters. */
export interface AssetSpec {
  generator: string;
  ramps: Record<string, string>;
  params?: Record<string, number | number[]>;
  /** Ramps a roof measured from above (an instance's `rc`, D-216) may take, besides the `roof` roles. */
  roofColors?: string[];
}

export type AssetCatalog = Record<string, AssetSpec>;

/** Find the spec for a group by longest dotted prefix ("tree.conifer.ponderosa" → "tree.conifer"). */
export function resolveAsset(catalog: AssetCatalog, group: string): AssetSpec | null {
  for (let g = group; g; g = g.includes(".") ? g.slice(0, g.lastIndexOf(".")) : "") {
    const spec = catalog[g];
    if (spec) return spec;
  }
  return null;
}

export interface GenContext {
  rand: () => number;
  /** The ramp id of a role the generator needs; a MissingRoleError naming the asset, generator and role if the asset has none. */
  ramp: (role: string) => number;
  /**
   * Ramp ids of every role named `role` or `role.<variant>` (e.g. wall, wall.gold), sorted by role.
   * Empty when the asset has none: for an optional role (fall back, or call `ramp(role)` to require it).
   */
  ramps: (role: string) => number[];
  param: (name: string, fallback: number) => number;
  /** Footprint mask in voxels (buildings). */
  mask?: { sx: number; sy: number; on: Uint8Array };
  /** Target height in voxels (buildings, landmarks). */
  heightVox?: number;
  /**
   * Hints from the data (buildings): Overture roof shape and facade material,
   * a measured gable's ridge direction (0-3, 45° steps from +x in the model's
   * frame, D-220), and the typology's street front, corner lot, year built and
   * storeys (D-055).
   */
  hints?: { roof?: string; ridge?: number; facade?: string; front?: number; corner?: boolean; year?: number; floors?: number };
  /**
   * Where the model sits (footprint objects): its (0, 0) corner in world cells
   * and the voxel size in cells; for a piece of a long landmark, the whole line.
   */
  frame?: {
    x0: number;
    y0: number;
    voxel: number;
    /** A line object's ends and half-width (cells), and the ground's height at its ends above its base (voxels; D-098). */
    line?: {
      a: [number, number];
      b: [number, number];
      half: number;
      /** the ground at a and at b, in voxels above the model's base */
      rise?: [number, number];
      /** a bridge's approaches at a and at b (cells): the line beyond its anchorages, over land (D-131) */
      approach?: [number, number];
    };
  };
  /** Target size in voxels (traffic vehicles, D-064): along, across, up. */
  size?: { length: number; width: number; height: number };
  /** Which car of a consist (traffic vehicles): 0 the head, then its wagons. */
  part?: number;
  /** The vehicle's variant (traffic vehicles), as the simulation picked it. */
  variant?: number;
}

export type Generator = (ctx: GenContext) => VoxelModel;

/**
 * Generate one model for a group, as buildObjects would (used by tests and
 * the offline hero bake): footprint mask, height in voxels, seed and hints.
 */
export function generateModel(
  catalog: AssetCatalog,
  rampIds: Map<string, number>,
  group: string,
  opts: {
    seed: number;
    mask?: { sx: number; sy: number; on: Uint8Array };
    heightVox?: number;
    hints?: GenContext["hints"];
    frame?: GenContext["frame"];
    size?: GenContext["size"];
    part?: number;
    variant?: number;
  },
): VoxelModel {
  const spec = resolveAsset(catalog, group);
  if (!spec) throw new Error(`no asset for group ${group}`);
  const gen = getGenerator(spec.generator, group);
  const ctx = makeContext(spec, { rampIds, catalog } as ObjectBuildOptions, opts.seed);
  ctx.mask = opts.mask;
  ctx.heightVox = opts.heightVox;
  ctx.hints = opts.hints;
  ctx.frame = opts.frame;
  ctx.size = opts.size;
  ctx.part = opts.part;
  ctx.variant = opts.variant;
  return gen(ctx);
}

/** Rotate a model by quarter turns around the vertical axis. */
export function rotateModel(model: VoxelModel, quarters: number): VoxelModel {
  let m = model;
  for (let q = 0; q < (((quarters % 4) + 4) % 4); q++) {
    const out = new VoxelModel(m.sy, m.sx, m.sz, [...m.materials]);
    for (let z = 0; z < m.sz; z++)
      for (let y = 0; y < m.sy; y++) for (let x = 0; x < m.sx; x++) out.set(m.sy - 1 - y, x, z, m.get(x, y, z));
    // a voxel at (x, y) spans [x, x+1): its corner point turns to (sy - y, x)
    for (const l of m.lines) out.line([m.sy - l.a[1], l.a[0], l.a[2]], [m.sy - l.b[1], l.b[0], l.b[2]], l.m);
    m = out;
  }
  return m;
}

/**
 * Voxel size in world units for a render scale: objects keep a fixed pixel
 * size (2×1 px voxel tops, 1 px tall) however large a world cell is drawn.
 */
export function objectVoxelScale(renderScale: number): VoxelScale {
  return { h: 1 / (16 * renderScale), v: 1 / (8 * renderScale) };
}

export interface ObjectBuildOptions {
  catalog: AssetCatalog;
  rampIds: Map<string, number>;
  /** Voxel size in world units. */
  voxel: VoxelScale;
  /** Voxel size in metres (horizontal), for converting building footprints and heights. */
  voxelMeters: number;
  /** Extra vertical stretch for buildings and landmarks (pixel-art cities read taller). */
  heightStretch: number;
  /** Terrain height (world steps) under a point. */
  heightAt: (x: number, y: number) => number;
  /** Variants generated per group for instanced objects. */
  variants?: number;
  /** Merge buildings' and landmarks' faces of several colours, the colours kept as texels (MeshData.texels). */
  texels?: boolean;
  /**
   * Each ramp's colour (sRGB 0–255) by ramp id, as a roof shows it from above:
   * a building with a measured roof colour (`rc`, D-216) takes the nearest of
   * the ramps its asset allows. Without it, `rc` is ignored.
   */
  rampColors?: readonly (readonly [number, number, number])[];
  /**
   * View yaw in degrees (`Projection.yaw`, D-205 Phase 2): when non-zero,
   * footprint buildings are voxelised in the view's turned frame and rotated
   * back to world space when meshed, so angled street grids render without
   * staircased roof edges or facades.
   */
  yaw?: number;
}

export interface InstancedBatch {
  mesh: MeshData;
  /** xyz per instance, world units. */
  offsets: Float32Array;
  /** owning cell per instance. */
  cells: Float32Array;
}

export interface ObjectMeshes {
  /** Unique objects (buildings, landmarks) merged into one mesh. */
  merged: MeshData;
  /** Their one-pixel lines (VoxelModel.lines, D-098), a "lines" mesh. */
  lines: MeshData;
  /** Repeated objects (vegetation, rocks) drawn instanced per variant. */
  batches: InstancedBatch[];
  skipped: number;
  /** Models that failed to generate, drawn as missing-model markers instead (D-072). */
  failures: ModelFailure[];
}

/**
 * A generator asked for a role its style asset doesn't map to a ramp in the
 * palette. The message names the asset (its key in the pack's `assets`), the
 * generator and the role, and lists the roles the asset has (D-075).
 */
export class MissingRoleError extends Error {
  override name = "MissingRoleError";

  constructor(
    readonly role: string,
    readonly generator: string,
    /** The asset's key in the style pack's `assets`, if known. */
    readonly asset: string | null,
    /** The ramp the role names, when it names one the palette doesn't have. */
    readonly ramp?: string,
    roles: string[] = [],
  ) {
    const where = asset !== null ? `assets[${JSON.stringify(asset)}]` : "the style asset";
    super(
      ramp !== undefined
        ? `${where}.ramps[${JSON.stringify(role)}] names the ramp '${ramp}', which isn't in the palette (generator '${generator}')`
        : `${where} has no ramp for the role '${role}', which its generator '${generator}' draws with: ` +
            `add "${role}": "<ramp>" to its "ramps" (it has ${roles.length ? roles.join(", ") : "none"})`,
    );
  }
}

/**
 * The ramp a measured roof colour (`rc`, "#rrggbb") is drawn in: of the asset's
 * `roof` roles and its `roofColors`, the one whose colour is nearest in OKLab;
 * null without colours, candidates or a readable `rc`.
 */
export function roofRamp(spec: AssetSpec, rc: string, opts: Pick<ObjectBuildOptions, "rampIds" | "rampColors">): number | null {
  if (!opts.rampColors || !/^#[0-9a-f]{6}$/i.test(rc)) return null;
  const names = [
    ...Object.entries(spec.ramps)
      .filter(([role]) => role === "roof" || role.startsWith("roof."))
      .map(([, name]) => name),
    ...(spec.roofColors ?? []),
  ];
  const want = oklab(...parseHex(rc));
  let best: number | null = null;
  let bestD = Infinity;
  for (const name of names) {
    const id = opts.rampIds.get(name);
    const rgb = id !== undefined ? opts.rampColors[id] : undefined;
    if (id === undefined || !rgb) continue;
    const [L, a, b] = oklab(rgb[0], rgb[1], rgb[2]);
    const d = (L - want[0]) ** 2 + (a - want[1]) ** 2 + (b - want[2]) ** 2;
    if (d < bestD) [best, bestD] = [id, d];
  }
  return best;
}

function makeContext(spec: AssetSpec, opts: ObjectBuildOptions, seed: number, roles: Record<string, number> = {}): GenContext {
  const rand = rng(seed);
  // a missing role's error names the asset by its key in the catalog (only looked up then)
  const rampOf = (role: string): number => {
    if (roles[role] !== undefined) return roles[role]!;
    const name = spec.ramps[role];
    const id = name !== undefined ? opts.rampIds.get(name) : undefined;
    if (id !== undefined) return id;
    const asset = Object.entries(opts.catalog ?? {}).find(([, s]) => s === spec)?.[0] ?? null;
    throw new MissingRoleError(role, spec.generator, asset, name, Object.keys(spec.ramps));
  };
  return {
    rand,
    ramp: rampOf,
    ramps: (role) =>
      roles[role] !== undefined
        ? [roles[role]!]
        : Object.keys(spec.ramps)
        .filter((k) => k === role || k.startsWith(role + "."))
        .sort()
        .map(rampOf),
    param: (name, fallback) => {
      const v = spec.params?.[name];
      return typeof v === "number" ? v : fallback;
    },
  };
}

/** Rasterize a footprint polygon (world cells) into voxel columns, leaving out its courtyards (`holes`). */
export function footprintMask(
  fp: [number, number][],
  voxelCells: number,
  holes: readonly [number, number][][] = [],
): { mask: { sx: number; sy: number; on: Uint8Array }; x0: number; y0: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of fp) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const x0 = Math.floor(minX / voxelCells) * voxelCells;
  const y0 = Math.floor(minY / voxelCells) * voxelCells;
  const sx = Math.max(1, Math.ceil((maxX - x0) / voxelCells));
  const sy = Math.max(1, Math.ceil((maxY - y0) / voxelCells));
  const on = new Uint8Array(sx * sy);
  const within = (ring: readonly [number, number][], px: number, py: number) => {
    let inside = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
      const [xa, ya] = ring[a]!;
      const [xb, yb] = ring[b]!;
      if (ya > py !== yb > py && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) inside = !inside;
    }
    return inside;
  };
  for (let j = 0; j < sy; j++)
    for (let i = 0; i < sx; i++) {
      const px = x0 + (i + 0.5) * voxelCells;
      const py = y0 + (j + 0.5) * voxelCells;
      on[j * sx + i] = within(fp, px, py) && !holes.some((h) => within(h, px, py)) ? 1 : 0;
    }
  // tiny footprints still get one column
  if (!on.some((v) => v)) on[Math.floor(sy / 2) * sx + Math.floor(sx / 2)] = 1;
  return { mask: { sx, sy, on }, x0, y0 };
}

/** Build meshes for a set of instances. */
export function buildObjects(instances: ObjectInstance[], opts: ObjectBuildOptions): ObjectMeshes {
  const merged = new MeshBuilder({ texels: opts.texels });
  const lines = new MeshBuilder();
  // a model's one-pixel lines (D-098), placed as its voxels are, owned by the object's cell
  const addLines = (model: VoxelModel, origin: [number, number, number], cell: [number, number], into = lines, yaw = 0) =>
    meshLines(model, opts.voxel, origin, cell, into, yaw);
  const yawDeg = opts.yaw ?? 0;
  const yawRad = (yawDeg * Math.PI) / 180;
  const yCos = yawRad ? Math.cos(yawRad) : 1;
  const ySin = yawRad ? Math.sin(yawRad) : 0;
  const toFrame = ([x, y]: readonly [number, number]): [number, number] => [x * yCos - y * ySin, x * ySin + y * yCos];
  const variants = new Map<string, { mesh: MeshData; lines: MeshData | null; offsets: number[]; cells: number[] }>();
  const nVariants = opts.variants ?? 6;
  let skipped = 0;
  const failures: ModelFailure[] = [];
  for (const inst of instances) {
    const spec = resolveAsset(opts.catalog, inst.g);
    if (!spec) {
      skipped++;
      continue;
    }
    // a model that fails to generate is drawn as a marker, not left to fail the whole bake (D-072)
    const gen = (ctx: GenContext, site: Partial<ModelSite> = {}) =>
      generateContained(spec, ctx, { group: inst.g, seed: inst.s, x: inst.x, y: inst.y, ...site }, opts.rampIds, failures);
    const cell: [number, number] = [Math.floor(inst.x), Math.floor(inst.y)];
    // Footprints sit on their lowest corner so slopes don't leave them floating.
    const base =
      inst.z0 !== undefined
        ? inst.z0
        : inst.fp
          ? Math.min(...inst.fp.map(([x, y]) => opts.heightAt(x, y)))
          : opts.heightAt(inst.x, inst.y);
    if (inst.fp || inst.hm !== undefined || inst.top !== undefined) {
      // unique object: footprint building or landmark; a roof seen from above in its nearest ramp (D-216)
      const roof = inst.rc ? roofRamp(spec, inst.rc, opts) : null;
      const ctx = makeContext(spec, opts, inst.s, roof !== null ? { roof } : {});
      if (inst.rs || inst.fm || inst.fr !== undefined || inst.fl !== undefined)
        ctx.hints = {
          roof: inst.rs,
          ridge: inst.rd,
          facade: inst.fm,
          front: inst.fr,
          corner: inst.cn === 1,
          year: inst.yr,
          floors: inst.fl,
        };
      // voxel metres follow the local scale on warped worlds
      const voxelMeters = inst.m !== undefined ? opts.voxel.h * inst.m : opts.voxelMeters;
      if (inst.hm !== undefined) ctx.heightVox = (inst.hm / voxelMeters) * opts.heightStretch;
      if (inst.top !== undefined) ctx.heightVox = Math.max(1, (inst.top - base) / opts.voxel.v);
      let origin: [number, number, number];
      let model: VoxelModel;
      if (inst.fp) {
        const fp = yawRad ? inst.fp.map(toFrame) : inst.fp;
        const fh = yawRad && inst.fh ? inst.fh.map((ring) => ring.map(toFrame)) : inst.fh;
        if (yawRad && ctx.hints?.front !== undefined) ctx.hints.front = ((Math.round(ctx.hints.front + yawDeg / 45) % 8) + 8) % 8;
        if (yawRad && ctx.hints?.ridge !== undefined) ctx.hints.ridge = ((Math.round(ctx.hints.ridge + yawDeg / 45) % 4) + 4) % 4;
        const fpm = footprintMask(fp, opts.voxel.h, fh);
        ctx.mask = fpm.mask;
        ctx.frame = { x0: fpm.x0, y0: fpm.y0, voxel: opts.voxel.h };
        if (inst.ln && inst.lw !== undefined) {
          const rise = (x: number, y: number) => (opts.heightAt(x, y) - base) / opts.voxel.v;
          ctx.frame.line = {
            a: yawRad ? toFrame([inst.ln[0], inst.ln[1]]) : [inst.ln[0], inst.ln[1]],
            b: yawRad ? toFrame([inst.ln[2], inst.ln[3]]) : [inst.ln[2], inst.ln[3]],
            half: inst.lw,
            // where a bridge's approaches land, as the pipeline found it (its routes follow the same)
            rise: inst.az
              ? [(inst.az[0] - base) / opts.voxel.v, (inst.az[1] - base) / opts.voxel.v]
              : [rise(inst.ln[0], inst.ln[1]), rise(inst.ln[2], inst.ln[3])],
            ...(inst.ap ? { approach: inst.ap } : {}),
          };
        }
        const [bx0, by0, bx1, by1] = footprintBounds(inst.fp);
        model = gen(ctx, { footprint: { cells: [bx1 - bx0, by1 - by0], voxels: [fpm.mask.sx, fpm.mask.sy] } });
        origin = [fpm.x0, fpm.y0, base];
        addLines(model, origin, cell, lines, yawRad);
        if (Math.max(bx1 - bx0, by1 - by0) > BIG_FOOTPRINT_CELLS) {
          meshVoxels(model, opts.voxel, origin, "column", merged, yawRad);
          continue;
        }
        meshVoxels(model, opts.voxel, origin, cell, merged, yawRad);
        continue;
      } else {
        // landmarks may be turned (an observation wheel's plane)
        model = inst.r ? rotateModel(gen(ctx), inst.r) : gen(ctx);
        origin = [inst.x - (model.sx * opts.voxel.h) / 2, inst.y - (model.sy * opts.voxel.h) / 2, base];
        addLines(model, origin, cell);
      }
      meshVoxels(model, opts.voxel, origin, cell, merged);
      continue;
    }
    const variant = Math.abs(inst.s) % nVariants;
    const key = `${inst.g}#${variant}#${inst.r ?? 0}`;
    let batch = variants.get(key);
    if (!batch) {
      const seed = 1000 + variant * 7919 + hash(inst.g);
      const model = rotateModel(gen(makeContext(spec, opts, seed), { seed, repeated: true }), inst.r ?? 0);
      // instance origin is the model's bottom centre
      const origin: [number, number, number] = [-(model.sx * opts.voxel.h) / 2, -(model.sy * opts.voxel.h) / 2, 0];
      const lb = new MeshBuilder();
      addLines(model, origin, [0, 0], lb);
      const ln = lb.vertexCount ? { ...lb.build(), primitive: "lines" as const } : null;
      batch = { mesh: meshVoxels(model, opts.voxel, origin, [0, 0]).build(), lines: ln, offsets: [], cells: [] };
      variants.set(key, batch);
    }
    batch.offsets.push(inst.x, inst.y, base);
    batch.cells.push(cell[0], cell[1]);
  }
  return {
    merged: merged.build(),
    lines: { ...lines.build(), primitive: "lines" },
    // an empty variant would have no bounds: leave it out; a variant's lines are a batch of their own
    // (a "lines" mesh, D-098), with copies of its offsets, which a render scale scales per batch
    batches: [...variants.values()].flatMap((b) =>
      [b.mesh, b.lines]
        .filter((mesh): mesh is MeshData => !!mesh && mesh.vertexCount > 0)
        .map((mesh) => ({ mesh, offsets: new Float32Array(b.offsets), cells: new Float32Array(b.cells) })),
    ),
    skipped,
    failures,
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
