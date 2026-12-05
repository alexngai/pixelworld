import type { Box, EntityModel } from "@pixelworlds/engine";

/**
 * Voxel models for tactics units and effects (D-149), as boxes an entity or
 * a layer bakes into sprites: the emergency rigs, the invaders, and fire,
 * smoke, rubble, water and blasts. They need nothing from a style pack but
 * its palette: each colour role takes the first ramp the city's style has
 * from a list of likely ones (New York's `sign-red`, Kyoto's `vermilion`).
 *
 * Models are drawn in voxels: 16 across a cell, 8 up a step (so a voxel looks
 * cubic), facing +x, centred on the origin, standing on z = 0. `scale` fits
 * one to a board cell: 1 on a board of world cells, 0.5 on half cells.
 */

/** The invaders' own colours (D-223), in a palette of their own (`invaderPalette`): each kind's body and pattern in two of these (`COLOURS`). */
type Hue = "orange" | "pink" | "cyan" | "lime" | "violet" | "crimson" | "ochre" | "teal";

export type Role =
  | "red"
  | "yellow"
  | "steel"
  | "dark"
  | "glass"
  | "white"
  | "alien"
  | "alienDark"
  | "glow"
  | "eye"
  | "beacon"
  | "pattern"
  | Hue
  | "fire"
  | "flame"
  | "smoke"
  | "rubble"
  | "rubbleDark"
  | "water";

const CANDIDATES: Record<Exclude<Role, Hue>, string[]> = {
  red: ["sign-red", "awning-red", "vermilion", "neon-red", "chinatown-red", "marker"],
  yellow: ["taxi", "paint-yellow", "neon-yellow", "paint-butter", "tower-gold", "gold"],
  steel: ["bridge-steel", "steel", "steel-grey", "zinc", "concrete", "iron"],
  dark: ["iron", "asphalt", "pole", "rust", "bark"],
  glass: ["glass", "curtain-glass", "lit-cool"],
  white: ["paint-white", "sign-white", "tower-white", "marking", "plaster"],
  alien: ["verdigris", "jade", "jr-green", "wallace-green", "copper-green", "sign-green", "neon-green", "moss", "leaf"],
  alienDark: ["iron", "bark", "asphalt", "pole"],
  glow: ["neon-pink", "neon-cyan", "paint-lavender", "neon-green", "lit-cool", "marker"],
  /** The invaders' eyes and seams (D-223): marker, the same red-orange in every city, as the enemy's colour on screen. */
  eye: ["marker"],
  /** The rigs' lamps (D-223): a blue, as the squad's colour on screen. */
  beacon: ["paint-slate", "paint-navy", "shop-navy", "ai", "taxi", "paint-sky", "curtain-glass"],
  /** An invader's second colour, where it has none of its own (`COLOURS`). */
  pattern: ["iron", "bark", "asphalt", "pole"],
  fire: ["marker", "ferry-orange", "bridge-orange", "neon-red", "vermilion", "awning-red", "sign-red"],
  flame: ["taxi", "neon-yellow", "paint-yellow", "chochin", "paint-butter", "tower-gold", "gold"],
  smoke: ["concrete", "shotcrete", "stone-grey", "mortar", "steel", "iron"],
  rubble: ["concrete", "brownstone", "brick", "granite", "gravel", "stone", "limestone"],
  rubbleDark: ["iron", "asphalt", "bark", "grime"],
  water: ["water"],
};

/**
 * Roles picked by colour where the palette's colours are given (D-223), not
 * by name: a city's taxi is yellow in New York, red in Hong Kong, navy in
 * Tokyo. Of the candidates the palette has, the one whose middle shade leans
 * most the way this colour does from grey.
 */
const TARGETS: Partial<Record<Role, readonly [number, number, number]>> = {
  yellow: [212, 160, 23],
  beacon: [58, 92, 176],
};

/**
 * The invaders' hues (D-223), brighter than a city's: hue (degrees),
 * saturation, and the lightness of the middle shade. None the squad's
 * yellow or blue.
 */
const HUES: Record<Hue, readonly [h: number, s: number, l: number]> = {
  orange: [24, 0.92, 0.5],
  pink: [326, 0.82, 0.58],
  cyan: [186, 0.88, 0.45],
  teal: [164, 0.78, 0.38],
  crimson: [350, 0.78, 0.38],
  lime: [84, 0.82, 0.46],
  ochre: [40, 0.85, 0.52],
  violet: [272, 0.7, 0.56],
};

/** Slight variations of each hue (D-223), one a unit (`invaderPalette`): no two of a kind quite alike. */
export const INVADER_VARIANTS = 3;

/** The ramps a palette holds (`MAX_RAMPS` in @pixelworlds/style). */
const MAX_RAMPS = 42;

/** An HSL colour (degrees, 0–1, 0–1) as 0–255 RGB. */
function hsl(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** Turn `h` toward `to` (degrees) by `t` of the way, the short way round. */
const toward = (h: number, to: number, t: number) => h + ((((to - h) % 360) + 540) % 360 - 180) * t;

/**
 * A hue's six shades, dark to light, as a city's ramps run: the shadows
 * turned toward violet, the lights toward gold.
 */
function hueRamp(h: number, s: number, l: number): [number, number, number][] {
  return [0, 1, 2, 3, 4, 5].map((i) => {
    const t = (i - 3) / 3;
    const hue = t < 0 ? toward(h, 280, -t * 0.18) : toward(h, 50, t * 0.14);
    // shades 0.12 apart, closer for a dark hue so its darkest stays above black
    return hsl(((hue % 360) + 360) % 360, s * (1 - Math.abs(t) * 0.15), Math.min(0.86, l + (i - 3) * Math.min(0.12, (l - 0.04) / 3)));
  });
}

/**
 * The invaders' own palette (D-223), for `view.entities.setPalette`: their
 * hues bright, past what a city's palette has room for, each in
 * `INVADER_VARIANTS` slight variations (a little turned, lighter or darker,
 * more or less vivid); and the city's own ramps for their other roles (eyes,
 * fire, stone, white), so those read as the city's; their chitin a dark of their own. `ramps[v]` is the roles'
 * ramps in it with the hues' variation v; a unit's model marked `ownPalette`
 * (`ModelOptions`) takes them.
 */
export function invaderPalette(worldRgba: ArrayLike<number>, world: Record<Role, number>): { rgba: Uint8Array; ramps: Record<Role, number>[] } {
  const w = Array.from(worldRgba);
  const rgba = new Uint8Array(256 * 4);
  rgba.set(w.slice(0, 256 * 4)); // the background and the silhouette colours as the world's
  const at = (id: number) => (1 + id * 6) * 4;
  let next = 0;
  // the city's ramps the roles take, each once
  const copied = new Map<number, number>();
  const base = {} as Record<Role, number>;
  for (const role of Object.keys(CANDIDATES) as Exclude<Role, Hue>[]) {
    if (role === "alienDark") continue;
    const id = world[role];
    if (!copied.has(id)) {
      copied.set(id, next);
      rgba.set(w.slice(at(id), at(id) + 24), at(next++));
    }
    base[role] = copied.get(id)!;
  }
  // their legs and chitin a dark violet of their own, not the city's iron or bark
  hueRamp(290, 0.3, 0.3).forEach((c, i) => rgba.set([...c, 255], at(next) + i * 4));
  base.alienDark = next++;
  const ramps = Array.from({ length: INVADER_VARIANTS }, () => ({ ...base }));
  const rand = mulberry(223);
  for (const [hue, [h, s, l]] of Object.entries(HUES) as [Hue, readonly [number, number, number]][])
    for (let v = 0; v < INVADER_VARIANTS; v++) {
      // the first as it is; the others a little off it
      const [dh, ds, dl] = v === 0 ? [0, 0, 0] : [(rand() * 2 - 1) * 9, (rand() * 2 - 1) * 0.1, (rand() * 2 - 1) * 0.045];
      if (next >= MAX_RAMPS) throw new Error(`invaderPalette: more than ${MAX_RAMPS} ramps`);
      hueRamp(h + dh, Math.min(1, s + ds), l + dl).forEach((c, i) => rgba.set([...c, 255], at(next) + i * 4));
      ramps[v]![hue] = next++;
    }
  return { rgba, ramps };
}

/** How much a colour leans as a target does from grey (-1 to 1), less for a greyish one. */
function leaning(rgb: ArrayLike<number>, at: number, target: readonly [number, number, number]): number {
  const away = (c: ArrayLike<number>, i: number) => {
    const m = (c[i]! + c[i + 1]! + c[i + 2]!) / 3;
    return [c[i]! - m, c[i + 1]! - m, c[i + 2]! - m];
  };
  const a = away(rgb, at);
  const t = away(target, 0);
  const la = Math.hypot(a[0]!, a[1]!, a[2]!);
  if (la === 0) return -1;
  return ((a[0]! * t[0]! + a[1]! * t[1]! + a[2]! * t[2]!) / (la * Math.hypot(t[0]!, t[1]!, t[2]!))) * Math.min(1, la / 80);
}

/**
 * Each role's ramp id in a palette (`view.world.palette.rampIds`): its first
 * candidate the palette has, else ramp 0; with the palette's colours
 * (`palette.rgba`), the roles with a target colour take the candidate nearest it.
 */
export function rampsFor(rampIds: ReadonlyMap<string, number>, rgba?: ArrayLike<number>): Record<Role, number> {
  const out = {} as Record<Role, number>;
  for (const role of Object.keys(CANDIDATES) as Exclude<Role, Hue>[]) {
    const have = CANDIDATES[role].filter((n) => rampIds.has(n));
    const target = TARGETS[role];
    // the middle shade's palette index: 0 the background, then six shades a ramp
    const score = (n: string) => leaning(rgba!, (1 + rampIds.get(n)! * 6 + 3) * 4, target!);
    const name = rgba && target && have.length ? have.reduce((a, b) => (score(b) > score(a) ? b : a)) : have[0];
    out[role] = name !== undefined ? rampIds.get(name)! : 0;
  }
  // the hues are the invaders' own palette's (`invaderPalette`): in the city's, its alien green
  for (const hue of Object.keys(HUES) as Hue[]) out[hue] = out.alien;
  return out;
}

export interface ModelOptions {
  /** Size relative to a world cell (a board's `cell`; default 1). */
  scale?: number;
  /** The world's render scale (`view.world.renderScale`; default 1). */
  renderScale?: number;
  /** Seed for what varies (rubble's pile, fire's flames). */
  seed?: number;
  /** Animation frame (fire, smoke): 0, 1, 2… */
  frame?: number;
  /** Its ramps are `invaderPalette`'s: the model is drawn in the entities' own palette (`EntityModel.ownPalette`). */
  ownPalette?: boolean;
}

/** A box drawn round (D-223), or tilted about a height (voxels). */
type Round = Pick<Box, "shape" | "axis" | "taper" | "facets" | "pitch" | "pivot" | "rot" | "shift">;
type Vox = [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, role: Role, round?: Round];
type V3 = [number, number, number];

/** Voxel boxes to render-unit boxes. */
function toBoxes(vox: readonly Vox[], ramps: Record<Role, number>, o: ModelOptions): Box[] {
  const k = (o.scale ?? 1) * (o.renderScale ?? 1);
  const h = k / 16;
  const v = k / 8;
  return vox.map(([x0, y0, z0, x1, y1, z1, role, round]) => ({
    x0: x0 * h,
    y0: y0 * h,
    z0: z0 * v,
    x1: x1 * h,
    y1: y1 * h,
    z1: z1 * v,
    ramp: ramps[role],
    ...round,
    ...(round?.pivot === undefined ? {} : { pivot: round.pivot * v }),
    ...(round?.shift === undefined
      ? {}
      : {
          shift: [round.shift[0] * h, round.shift[1] * h, round.shift[2] * v] as const,
        }),
  }));
}

/** An ellipsoid round (x, y, z) with radii (rx, ry, rz) (voxels, D-223). */
const ball = (x: number, y: number, z: number, rx: number, ry: number, rz: number, role: Role): Vox => [x - rx, y - ry, z - rz, x + rx, y + ry, z + rz, role, { shape: "ellipsoid" }];

/** A cone standing at (x, y, z), r across and h tall (voxels). */
const cone = (x: number, y: number, z: number, r: number, h: number, role: Role): Vox => [x - r, y - r, z, x + r, y + r, z + h, role, { shape: "cylinder", taper: 0 }];

/**
 * A tube from a to b, ra across at a narrowing to rb at b (voxels, which are
 * cubic): a cylinder along x from the origin, tilted up or down there, moved
 * to a (turned back by its yaw) and turned to its yaw. `wide` and `tall`
 * flatten it across: level and across its run, and the other way (a wing
 * flat, a blade or fin on edge). An entity tilted as a whole (a flyer's
 * pitch) tilts its boxes afresh, so not where an entity is tilted.
 */
function tube(a: V3, b: V3, ra: number, rb: number, role: Role, wide = 1, tall = 1): Vox {
  const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const shift: V3 = [a[0] * Math.cos(yaw) + a[1] * Math.sin(yaw), -a[0] * Math.sin(yaw) + a[1] * Math.cos(yaw), a[2]];
  const round: Round = {
    shape: "cylinder",
    axis: "x",
    taper: rb / ra,
    rot: yaw,
    pitch: Math.atan2(b[2] - a[2], run),
    pivot: 0,
    shift,
  };
  return [0, -ra * wide, -ra * tall, Math.hypot(run, b[2] - a[2]), ra * wide, ra * tall, role, round];
}

/** A round part cut with n flat faces (D-223): armour, chitin, stone, a blade (4: a diamond across). */
const cut = (v: Vox, n = 6): Vox => [v[0], v[1], v[2], v[3], v[4], v[5], v[6], { ...v[7], facets: n }];

/** A body bending through points, r across at each: tubes, smoothed at each bend by a ball (voxels). */
function spine(pts: readonly V3[], r: readonly number[], role: Role): Vox[] {
  const out: Vox[] = [];
  for (let i = 1; i < pts.length; i++) out.push(tube(pts[i - 1]!, pts[i]!, r[i - 1]!, r[i]!, role));
  for (let i = 1; i < pts.length - 1; i++) out.push(ball(...pts[i]!, r[i]!, r[i]!, r[i]!, role));
  return out;
}

/** A thin jointed leg through points, r across at the hip tapering to half that at the foot; bare joints (voxels). */
function leg(pts: readonly V3[], r: number, role: Role): Vox[] {
  const n = pts.length - 1;
  return pts.slice(1).map((p, i) => tube(pts[i]!, p, r * (1 - i / n / 2), r * (1 - (i + 1) / n / 2), role));
}

/** A limb from a to b with a ball at each joint (voxels). */
const limb = (a: V3, b: V3, ra: number, rb: number, role: Role): Vox[] => [ball(...a, ra, ra, ra, role), tube(a, b, ra, rb, role), ball(...b, rb, rb, rb, role)];

/** Cubes of size s along a line from a to b (voxels). */
function line(a: [number, number, number], b: [number, number, number], s: number, role: Role): Vox[] {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / (s * 0.75)));
  const out: Vox[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const z = a[2] + (b[2] - a[2]) * t;
    out.push([x - s / 2, y - s / 2, z - s / 2, x + s / 2, y + s / 2, z + s / 2, role]);
  }
  return out;
}

/** Four wheels under a chassis 14 long and 7 wide. */
const wheels = (): Vox[] =>
  [-5, 4].flatMap((x) => [-3.8, 2.6].map((y): Vox => [x, y, 0, x + 2.6, y + 1.2, 2.6, "dark", { shape: "cylinder", axis: "y" }]));

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- units

/** The pumper with one lamp or the other lit, its cannon kicked back as it fires. */
function pumper(lamp: 0 | 1, firing: boolean): Vox[] {
  const back = firing ? 1 : 0;
  return [
    ...wheels(),
    [-7, -3.5, 1.5, 7, 3.5, 3, "dark"],
    [3, -3.5, 3, 7, 3.5, 9, "yellow"],
    [6.6, -3, 6, 7.1, 3, 8.5, "glass"],
    [4, -2.4, 9, 6, -0.4, 10.6, lamp === 0 ? "beacon" : "dark"],
    [4, 0.4, 9, 6, 2.4, 10.6, lamp === 1 ? "beacon" : "dark"],
    [-7, -3.4, 3, 2.8, 3.4, 9, "yellow", { shape: "cylinder", axis: "x" }],
    ...[-5.2, -1.2].map((x): Vox => [x, -3.55, 2.9, x + 0.9, 3.55, 9.1, "white", { shape: "cylinder", axis: "x" }]),
    [-1.4, -1.4, 8.4, 1.4, 1.4, 10.2, "steel", { shape: "cylinder" }],
    tube([-1 - back, 0, 10], firing ? [5 - back, 0, 15] : [7, 0, 13], 1, 0.7, "steel"),
  ];
}

/**
 * The brute (D-223), an anvil: a wedge of a torso from a narrow waist to
 * plated shoulders, forearms thicker than its legs ending in fists of
 * armour, a small head sunk forward between them. Breathing in (0 to 1), its
 * fists down on its knuckles, raised over its head or slammed down before it.
 */
function brute(breath: number, arms: "down" | "up" | "slam"): Vox[] {
  const lean = arms === "up" ? -1 : arms === "slam" ? 2.5 : 0;
  const up = 0.5 * breath + (arms === "slam" ? -2 : 0);
  const head = lean * 1.2;
  const out: Vox[] = [
    ball(-0.8, 0, 7.5, 2.6, 3.2, 2, "alien"),
    // the torso: wide across, shallow front to back
    tube([-0.8, 0, 7.5], [-0.8 + lean, 0, 17.5 + up], 2.8, 6, "alien", 1.15, 0.7),
    ball(-2 + lean, 0, 19.5 + up, 3.4, 5, 2.4, "alien"),
    ...[-3.4, -1.8, -0.2].map((x, i): Vox => cut(cone(x + lean, 0, 20.8 + up - i * 0.3, 1, 3.2 - i * 0.5, "eye"), 4)),
    ball(2.6 + head, 0, 16.6 + up, 1.9, 1.9, 1.7, "alien"),
    cut(ball(3.5 + head, 0, 17.7 + up, 1.3, 2.3, 0.7, "alienDark"), 4),
    cut(ball(3.3 + head, 0, 15.4 + up, 1.4, 1.7, 0.9, "alienDark"), 6),
    ...[-1, 1].map((s): Vox => [4.3 + head, s * 0.9 - 0.4, 16.4 + up, 4.9 + head, s * 0.9 + 0.4, 17.1 + up, "eye"]),
  ];
  const reach: Record<typeof arms, V3[]> = {
    down: [
      [2.5, 8.6, 11.5],
      [4, 8.2, 5.5],
      [4.6, 7.8, 3],
    ],
    up: [
      [0.5, 8.5, 25],
      [2, 6, 30],
      [2.5, 5, 32.5],
    ],
    slam: [
      [6, 8, 14],
      [11, 6, 6.5],
      [12.5, 5, 3],
    ],
  };
  for (const s of [-1, 1]) {
    // tiny legs on armoured feet
    out.push(tube([-1, s * 2.2, 7], [-0.6, s * 2.6, 1.2], 1.6, 1.3, "alienDark"), cut(ball(0.2, s * 2.6, 0.8, 2.1, 1.4, 0.8, "alienDark"), 6));
    // plated shoulders; arms swelling from the elbow to the fist
    const [elbow, wrist, fist] = reach[arms].map(([x, y, z]): V3 => [x, s * y, z]);
    const shoulder: V3 = [lean, s * 6.4, 18 + up];
    out.push(cut(ball(-0.4 + lean, s * 6, 18.6 + up, 3.4, 3, 3, "pattern"), 6));
    out.push(tube(shoulder, elbow!, 2, 1.7, "alien"), tube(elbow!, wrist!, 1.9, 2.9, "alien"), cut(ball(...fist!, 2.9, 2.4, 2.6, "pattern"), 6));
  }
  return out;
}

/**
 * The Oni (D-223): Kyoto's boss, a sumo wrestler of a demon: a great belly
 * over a faceted belt on short, splayed legs, a small horned head, a burning
 * iron club. Breathing in (0 to 1); its club on its shoulder, raised over
 * its head (the wind-up) or brought down before it (the blow).
 */
function oni(breath: number, club: "rest" | "up" | "down"): Vox[] {
  const lean = club === "up" ? -1 : club === "down" ? 3 : 0;
  const rise = 0.6 * breath + (club === "down" ? -2.5 : 0);
  // what stands over its hips leans and breathes with it
  const U = (x: number, y: number, z: number): V3 => [x + (lean * Math.max(0, z - 8)) / 16, y, z + rise * Math.min(1, Math.max(0, z - 8) / 8)];
  const out: Vox[] = [
    ball(...U(2.4, 0, 12.5), 7.6, 7.2, 6, "alien"),
    cut(ball(...U(1.2, 0, 8.8), 7.6, 7.6, 2.3, "pattern"), 8),
    cut(ball(...U(8.9, 0, 8.7), 0.9, 1.6, 2.2, "eye"), 4),
    ball(...U(-1, 0, 20.5), 5.2, 10, 4.6, "alien"),
    cut(tube(U(1.6, 0, 26.8), U(-0.6, 0, 28.6), 0.9, 0.6, "alienDark"), 6),
    // the head: a brow, a jaw with its tusks, horns
    ball(...U(3, 0, 25), 2.5, 2.5, 2.4, "alien"),
    cut(ball(...U(4.2, 0, 26.1), 1.3, 2.6, 0.8, "alienDark"), 4),
    cut(ball(...U(4, 0, 23.7), 1.6, 2.2, 1.1, "alienDark"), 6),
    ...[-1, 1].flatMap((s): Vox[] => {
      const eye = U(5.1, s * 1.1, 25.2);
      return [
        [eye[0] - 0.35, eye[1] - 0.4, eye[2] - 0.35, eye[0] + 0.35, eye[1] + 0.4, eye[2] + 0.4, "eye"],
        cut(cone(...U(5.2, s * 1.3, 23.9), 0.45, 1.7, "white"), 4),
        cut(tube(U(2.8, s * 1.6, 26.7), U(1.4, s * 4.2, 31.3), 1, 0, "eye"), 4),
      ];
    }),
  ];
  for (const s of [-1, 1]) {
    out.push(cut(ball(0.8, s * 8.5, 0.9, 3.2, 2.4, 0.9, "alienDark"), 6), tube([0.3, s * 8.5, 1.5], [0, s * 8.5, 5.5], 2.8, 3.2, "alien"), tube([0, s * 8.5, 5.5], [-1, s * 4.5, 10], 3.4, 3.8, "alien"));
    out.push(cut(ball(...U(-1, s * 9.8, 22), 3.4, 2.8, 2.8, "pattern"), 6));
  }
  // its free arm down by its belly
  out.push(tube(U(-0.5, 10.5, 21), U(1, 12, 15), 2.4, 2.1, "alien"), tube(U(1, 12, 15), U(4, 10.8, 10.5), 2.1, 2.5, "alien"), cut(ball(...U(4.3, 10.6, 9.9), 2.5, 2.3, 2.3, "alienDark"), 6));
  // the club arm, and the club: an iron bar thickening to its head, which burns
  const [elbow, grip, end]: V3[] =
    club === "up"
      ? [
          [0, -11, 27],
          [2.5, -8.5, 31],
          [-4, -6, 40],
        ]
      : club === "down"
        ? [
            [5, -10.5, 16],
            [10, -7, 11],
            [20, -4, 1.8],
          ]
        : [
            [1, -12, 15],
            [3.5, -10, 18.5],
            [-6, -11.5, 30.5],
          ];
  const along = (t: number): V3 => [grip![0] + (end![0] - grip![0]) * t, grip![1] + (end![1] - grip![1]) * t, grip![2] + (end![2] - grip![2]) * t];
  out.push(tube(U(-0.5, -10.5, 21), elbow!, 2.4, 2.1, "alien"), tube(elbow!, grip!, 2.1, 2.3, "alien"));
  out.push(cut(tube(along(-0.1), end!, 1.1, 2.6, "dark"), 8), cut(tube(along(0.62), along(0.68), 2.5, 2.5, "eye"), 8), cut(ball(...grip!, 2.1, 2.1, 2.1, "alienDark"), 6));
  out.push(cone(end![0], end![1], end![2] - 1.5, 2.2, 4.5, "fire"), cone(end![0], end![1], end![2] + 1, 1.2, 4, "flame"));
  return out;
}

/**
 * What a unit's model shows (D-223): itself at rest, the other frame of its
 * idle, aiming (`windup`, and `aim`, the other frame of it held: a monster
 * breathes as it aims), striking, mid-stride.
 */
type Act = "rest" | "idle" | "windup" | "aim" | "strike" | "walk";

/** A value for what the model shows, else (aiming) its wind-up's, else its value at rest. */
const pick = <T>(a: Act, by: Partial<Record<Act, T>>, rest: T): T => by[a] ?? (a === "aim" ? by.windup : undefined) ?? rest;

/** Aiming, in either frame of it. */
const held = (a: Act): boolean => a === "windup" || a === "aim";

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** The point t of the way from a to b. */
const along = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** p turned up by `angle` (radians) about c, in the x–z plane. */
function swing(p: V3, c: V3, angle: number): V3 {
  const [dx, dz] = [p[0] - c[0], p[2] - c[2]];
  return [c[0] + dx * Math.cos(angle) - dz * Math.sin(angle), p[1], c[2] + dx * Math.sin(angle) + dz * Math.cos(angle)];
}

/** Mid-stride (D-223), where leg i on side s puts its foot: every other leg forward and lifted, the rest back, the other side the other way round. */
const stride = (a: Act, i: number, s: number, k = 1): V3 => (a !== "walk" ? [0, 0, 0] : (i + (s > 0 ? 1 : 0)) % 2 ? [1.4 * k, 0, 1.4 * k] : [-k, 0, 0]);

/** Two blue lamps side by side across y at (x, z) on a roof (voxels), one lit and then the other (D-223). */
const lamps = (x: number, y: number, z: number, lit: number): Vox[] =>
  [-1, 1].map((s, i): Vox => [x, y + (s < 0 ? -1.6 : 0.2), z, x + 1.4, y + (s < 0 ? -0.2 : 1.6), z + 1.2, i === lit ? "beacon" : "dark"]);

/** A track either side from x0 to x1, out to `out` across, its ends round, its cleats on half a link mid-stride (voxels). */
function tracks(x0: number, x1: number, out: number, a: Act): Vox[] {
  const res: Vox[] = [];
  for (const s of [-1, 1]) {
    const [y0, y1] = s < 0 ? [-out, -out + 2] : [out - 2, out];
    res.push([x0 + 1.3, y0, 0, x1 - 1.3, y1, 2.6, "dark"], ...[x0, x1 - 2.6].map((x): Vox => [x, y0, 0, x + 2.6, y1, 2.6, "dark", { shape: "cylinder", axis: "y" }]));
    for (let x = x0 + 1.5 + (a === "walk" ? 1 : 0); x < x1 - 1.5; x += 2) res.push([x - 0.35, y0 - 0.05, 2.4, x + 0.35, y1 + 0.05, 2.8, "steel"]);
  }
  return res;
}

/** A crane: a truck crane, its boom raised and a hook hanging; the hook swinging at idle, dropped in a blow. */
function crane(a: Act): Vox[] {
  const [hx, hz] = pick<[number, number]>(a, { idle: [0.7, 0], strike: [0, -7] }, [0, 0]);
  return [
    ...wheels(),
    [-7, -3.5, 1.5, 7, 3.5, 3, "dark"],
    [-7, -3.5, 3, 7, 3.5, 4.5, "yellow"],
    [3, -3.5, 4.5, 6.5, -0.5, 9, "yellow"],
    [6.2, -3.2, 6.5, 6.6, -0.8, 8.5, "glass"],
    ...lamps(3.8, -2, 9, a === "idle" ? 1 : 0),
    [-5, -2.2, 4.5, 1, 2.2, 7.5, "yellow"],
    [-7, -2, 4.5, -5, 2, 7, "dark"], // counterweight
    ...line([-2, 0, 8], [10, 0, 26], 1.6, "yellow"),
    tube([10, 0, 25], [10 + hx, 0, 14.5 + hz], 0.35, 0.35, "steel"),
    [8.9 + hx, -1.1, 12.5 + hz, 11.1 + hx, 1.1, 14.8 + hz, "yellow"],
    [9.4 + hx, -0.4, 11 + hz, 10.6 + hx, 0.4, 12.5 + hz, "dark"],
  ];
}

/** A wrecker: an excavator on tracks with a demolition claw, its arm swung out and down in a blow. */
function wrecker(a: Act): Vox[] {
  const elbow: V3 = a === "strike" ? [9.5, -1.2, 13] : [8, -1.2, 15];
  const wrist: V3 = a === "strike" ? [14.5, -1.2, 4.5] : [11, -1.2, 6];
  return [
    ...tracks(-7, 7, 4, a),
    [-5, -2.8, 2.6, 3, 2.8, 6.5, "yellow"],
    [-7, -2.8, 2.6, -5, 2.8, 5.5, "dark"],
    [0.5, 0, 6.5, 4, 2.8, 11, "yellow"],
    [3.6, 0.3, 8, 4.1, 2.5, 10.5, "glass"],
    ...lamps(1.2, 1.4, 11, a === "idle" ? 1 : 0),
    cut(tube([2, -1.2, 7], elbow, 1, 0.8, "yellow"), 4),
    ball(...elbow, 0.9, 0.9, 0.9, "steel"),
    cut(tube(elbow, wrist, 0.8, 0.7, "yellow"), 4),
    [wrist[0] - 1.5, -2.8, wrist[2] - 4, wrist[0] + 1.5, 0.4, wrist[2], "steel"],
  ];
}

/** A dozer: a bulldozer on tracks (D-172), its blade lifted a little at idle, run forward in a blow. */
function dozer(a: Act): Vox[] {
  const [bx, bz] = pick<[number, number]>(a, { idle: [0, 0.6], strike: [2, 0] }, [0, 0]);
  return [
    ...tracks(-6, 5, 4, a),
    [-5, -2.6, 2.6, 4.5, 2.6, 6, "yellow"],
    [-5, -2.2, 6, -0.5, 2.2, 10.5, "yellow"],
    [-0.7, -1.8, 7, -0.3, 1.8, 9.8, "glass"],
    [-5.2, -2.4, 10.5, -0.3, 2.4, 11, "dark"],
    ...lamps(-3.6, 0, 11, a === "idle" ? 1 : 0),
    [2.4, -1.6, 6, 3.6, -0.4, 9.5, "dark", { shape: "cylinder" }],
    ...[-3, 3].flatMap((y) => line([4, y, 3.5], [7.2 + bx, y, 2 + bz], 0.9, "steel")),
    [7 + bx, -4.6, bz, 8.3 + bx, 4.6, 4.4 + bz, "steel"],
  ];
}

/** A ladder: a fire truck in the squad's paint (D-172, D-223), its aerial ladder over the cab from a turntable, run out further in a blow. */
function ladder(a: Act): Vox[] {
  const base: V3 = [-4, 0, 8];
  const tip: V3 = a === "strike" ? [14, 0, 23] : [9, 0, 18];
  return [
    ...wheels(),
    [-7, -3.5, 1.5, 7, 3.5, 3, "dark"],
    [-7, -3.5, 3, 3, 3.5, 6.5, "yellow"],
    [3, -3.5, 3, 7, 3.5, 8.5, "yellow"],
    [6.6, -3, 5.5, 7.1, 3, 8, "glass"],
    [-7.1, -3.6, 4.5, 3, 3.6, 5.2, "white"],
    ...lamps(4.5, 0, 8.5, a === "idle" ? 1 : 0),
    [-5.8, -2, 6.5, -2.2, 2, 8, "steel", { shape: "cylinder" }],
    ...[-1.1, 1.1].map((y) => tube(add(base, [0, y, 0]), add(tip, [0, y, 0]), 0.4, 0.4, "white")),
    ...[0.25, 0.45, 0.65, 0.85].map((t): Vox => {
      const [x, , z] = along(base, tip, t);
      return [x - 0.3, -1.1, z - 0.1, x + 0.3, 1.1, z + 0.5, "white"];
    }),
    [tip[0] - 0.4, -1.8, tip[2] - 0.8, tip[0] + 1.4, 1.8, tip[2] + 0.8, "steel"],
  ];
}

/** A drone: four rotors over a round body with a camera, hovering, its lamp blinking; dipped as it strikes. */
function drone(a: Act): Vox[] {
  const dz = pick(a, { idle: 0.5, strike: -1 }, 0);
  return [
    ball(0, 0, 13 + dz, 3, 3, 1.6, "white"),
    ball(2.6, 0, 12 + dz, 1.1, 1.1, 1.1, "glass"),
    ...[-1, 1].map((s): Vox => [-1.5, s * 1.8 - 0.3, 10 + dz, 1.5, s * 1.8 + 0.3, 11.6 + dz, "steel"]),
    ...[-1, 1].flatMap((sx) =>
      [-1, 1].flatMap((sy): Vox[] => [
        tube([0, 0, 13.5 + dz], [sx * 4.6, sy * 4.6, 14 + dz], 0.8, 0.6, "white"),
        [sx * 4.6 - 0.8, sy * 4.6 - 0.8, 12.8 + dz, sx * 4.6 + 0.8, sy * 4.6 + 0.8, 14.6 + dz, "dark", { shape: "cylinder" }],
        [sx * 4.6 - 2.4, sy * 4.6 - 2.4, 14.6 + dz, sx * 4.6 + 2.4, sy * 4.6 + 2.4, 14.9 + dz, a === "idle" ? "steel" : "dark", { shape: "cylinder" }],
      ]),
    ),
    [-0.7, -0.7, 14.4 + dz, 0.7, 0.7, 15.8 + dz, a === "idle" ? "dark" : "beacon", { shape: "cylinder" }],
  ];
}

/** A crawler (D-223): a stilt spider, a small plated body slung high between eight long legs that arch over it; its front pair raised to strike, stabbed down before it. */
function crawler(a: Act): Vox[] {
  const [dx, dz] = pick<[number, number]>(a, { idle: [0, -0.6], windup: [-1.2, 1.2], aim: [-1, 0.3], strike: [2, -1.5], walk: [0, 0.4] }, [0, 0]);
  const legs = [
    [2.5, 6, 10],
    [1.2, 2.5, 4],
    [-0.2, -2, -3.5],
    [-1.5, -6, -9.5],
  ] as const;
  return [
    ball(-2.5 + dx, 0, 12.5 + dz, 3.8, 2.8, 2.6, "alien"),
    cut(ball(1.5 + dx, 0, 12 + dz, 2.6, 2.4, 1.8, "alienDark"), 6),
    cut(ball(-3 + dx, 0, 14.6 + dz, 1.8, 1, 0.7, "eye"), 4),
    ...[-4.6, -3.1, -1.6].map((x) => ball(x + dx, 0, 12.5 + dz, 0.45, 2.75, 2.65, "pattern")),
    ...[-1, 1].map((s): Vox => [3.5 + dx, s * 0.9 - 0.4, 12 + dz, 4.3 + dx, s * 0.9 + 0.4, 12.8 + dz, "eye"]),
    ...legs.flatMap(([hip, knee, foot], i) =>
      [-1, 1].flatMap((s) => {
        const raised = i === 0 && (held(a) || a === "strike");
        const k: V3 = raised ? pick<V3>(a, { windup: [5, s * 6, 21], aim: [5.6, s * 6.5, 20], strike: [8, s * 5, 17] }, [0, 0, 0]) : [knee + dx * 0.5, s * 6, 19 + dz * 0.5];
        const f: V3 = raised ? pick<V3>(a, { windup: [9, s * 7, 11], aim: [10, s * 7.8, 9.6], strike: [13, s * 4, 2] }, [0, 0, 0]) : add([foot, s * 10, 0], stride(a, i, s));
        return leg([[hip + dx, s * 1.8, 12 + dz], k, f], 0.9, "alienDark");
      }),
    ),
  ];
}

/** A flyer (D-223): a manta, wings swept back and flat, a whip of a tail; its wings beating at idle, raised as it aims, swept down as it dives. */
function flyer(a: Act): Vox[] {
  const [dx, dz] = pick<[number, number]>(a, { windup: [-1.5, 0.6], aim: [-1.5, 0], strike: [2, -1.5] }, [0, 0]);
  const tipZ = pick(a, { idle: 20, windup: 20.5, aim: 17.5, strike: 12 }, 16.5);
  const tail = pick(a, { windup: 17, aim: 15.5, strike: 11 }, 12.8);
  return [
    ball(dx, 0, 14 + dz, 6, 3.6, 2, "alien"),
    cut(ball(0.5 + dx, 0, 15.2 + dz, 4, 2, 1.2, "pattern"), 6),
    tube([-4 + dx, 0, 14 + dz], [-15 + dx, 0, tail + dz], 0.8, 0.3, "alienDark"),
    ...[-1, 1].flatMap((s): Vox[] => {
      const root: V3 = [2 + dx, s * 1.5, 14.2 + dz];
      const tip: V3 = [-6 + dx + (a === "strike" ? 2 : 0), s * 13, tipZ + dz];
      return [
        tube(root, tip, 4.6, 0.3, "alien", 1, 0.2),
        tube([4 + dx, s * 1.6, 14 + dz], [7.5 + dx, s * 2.2, 13.4 + dz], 0.9, 0.3, "alienDark"),
        [4.6 + dx, s * 1.3 - 0.4, 14.2 + dz, 5.4 + dx, s * 1.3 + 0.4, 15 + dz, "eye"],
        ball(...add(along(root, tip, 0.42), [0, 0, 0.4]), 1.1, 0.7, 0.4, "pattern"),
        ball(...add(along(root, tip, 0.7), [0, 0, 0.15]), 0.8, 0.5, 0.3, "pattern"),
      ];
    }),
  ];
}

/** A mortar (D-223): a bombardier beetle, its tail curled up over its plated back into a barrel aimed forward; aimed higher as it aims, kicked back with a flash as it fires. */
function mortar(a: Act): Vox[] {
  const dz = pick(a, { idle: 0.3, windup: -0.6, aim: -0.1, strike: -1, walk: 0.3 }, 0);
  const b0: V3 = [-4.5, 0, 16.5 + dz];
  const [ax, az] = pick<[number, number]>(a, { windup: [3.6, 5.4], aim: [4, 5] }, [5, 3.5]);
  const len = Math.hypot(ax, az);
  const kick = a === "strike" ? -1.2 : 0;
  const at = (d: number): V3 => add(b0, [(ax * (d + kick)) / len, 0, (az * (d + kick)) / len]);
  return [
    ball(-0.5, 0, 4.5 + dz, 6, 3.8, 2.6, "alien"),
    cut(ball(-1, 0, 6.2 + dz, 5.6, 4.4, 2.8, "alienDark"), 8),
    ...[-4, -1, 2].map((x) => cut(ball(x, 0, 6.2 + dz, 0.55, 4.45, 2.85, "pattern"), 8)),
    ball(5, 0, 4.5 + dz, 2, 2.2, 1.8, "alien"),
    ...spine(
      [
        [-5.5, 0, 5 + dz],
        [-9, 0, 9 + dz],
        [-8, 0, 14 + dz],
        b0,
      ],
      [2.6, 2.4, 2.2, 2.2],
      "alien",
    ),
    cut(tube(at(0), at(len), 2.3, 2.3, "alienDark"), 8),
    cut(tube(at(len - 0.4), at(len), 2.7, 2.7, "eye"), 8),
    tube(at(len - 0.05), at(len + 0.12), 1.6, 1.6, "alienDark"),
    ...(a === "strike" ? [ball(...at(len + 1.8), 2.2, 2.2, 2.2, "fire"), ball(...at(len + 3.2), 1.4, 1.4, 1.4, "flame")] : []),
    ...[-1, 1].flatMap((s): Vox[] => [
      [6.6, s - 0.4, 4.8 + dz, 7.2, s + 0.4, 5.6 + dz, "eye"],
      tube([6.4, s, 4 + dz], [8, s * 0.4, 3.3 + dz], 0.6, 0.2, "alienDark"),
      ...[3, 0, -3].flatMap((x, i) =>
        leg(
          [
            [x, s * 3, 4 + dz],
            [x + Math.sign(x) * 0.5, s * 6.5, 6.5 + dz * 0.5],
            add([x + Math.sign(x) * 1.5, s * 8, 0], stride(a, i, s)),
          ],
          0.9,
          "alienDark",
        ),
      ),
    ]),
  ];
}

/** A burrower (D-223): a lamprey reared out of the broken street in an S, its round mouth ringed with teeth; reared back as it aims, mouth wide, lunging as it strikes. */
function burrower(a: Act): Vox[] {
  const pts = pick<V3[]>(
    a,
    {
      idle: [[-4, 0, 0.5], [-1.8, 0, 6], [-4.6, 0, 11], [-1, 0, 16], [2.4, 0, 17.6]],
      windup: [[-4, 0, 0.5], [-3, 0, 6.5], [-5.5, 0, 12], [-4, 0, 17.5], [-1, 0, 20.5]],
      aim: [[-4, 0, 0.5], [-2.4, 0, 6.3], [-4.8, 0, 11.6], [-3.2, 0, 16.8], [-0.2, 0, 19.6]],
      strike: [[-4, 0, 0.5], [-1.5, 0, 5.5], [1, 0, 9.5], [4.5, 0, 12], [8, 0, 11.5]],
    },
    [[-4, 0, 0.5], [-2.5, 0, 6], [-4, 0, 11], [-1.5, 0, 16], [2, 0, 18]],
  );
  const [fx, fz] = pick<[number, number]>(a, { windup: [1.6, 1.2], aim: [1.9, 0.8], strike: [2, -1.1] }, [2, -0.8]);
  const gape = pick(a, { windup: 1.25, aim: 1.1, strike: 1.25 }, 1);
  const head = pts[4]!;
  const out = (d: number): V3 => add(head, [(fx * d) / Math.hypot(fx, fz), 0, (fz * d) / Math.hypot(fx, fz)]);
  return grow(
    [
      cut(ball(-3.5, 0, 0.6, 6, 5, 0.9, "rubbleDark"), 7),
      ...(
        [
          [-8, -3],
          [0, 4],
          [-1, -4.5],
          [-7, 3.5],
        ] as const
      ).map(([x, y]) => cut(ball(x, y, 1, 1.5, 1.2, 1, "rubble"), 5)),
      ...spine(pts, [2.6, 2.6, 2.4, 2.2, 2.2], "alien"),
      tube(head, out(2.15), 2.2, 2.9 * gape, "pattern"),
      tube(out(1.95), out(2.4), 2.3 * gape, 2.3 * gape, "eye"),
      tube(out(2.3), out(2.6), gape, gape, "alienDark"),
      ...[-1, 1].flatMap((s) => [along(pts[2]!, pts[3]!, 0.4), along(pts[2]!, pts[3]!, 0.72), along(pts[3]!, head, 0.1)].map(([x, , z]) => ball(x, s * 2.15, z, 0.55, 0.45, 0.55, "pattern"))),
    ],
    1.25,
  );
}

/** A sniper (D-223): a fiddler crab, one claw grown into a gun as long as it is, sighted down by eyes on stalks; the gun raised as it aims, kicked back with a flash as it fires. */
function sniper(a: Act): Vox[] {
  const dz = pick(a, { windup: -0.8, aim: -0.3, strike: -0.4 }, 0);
  const raise = pick(a, { windup: 0.22, aim: 0.18, strike: 0.08 }, 0);
  const kick = a === "strike" ? -1.5 : 0;
  const up = (p: V3): V3 => add(p, [0, 0, dz]);
  // the great claw turned up about its shoulder, kicked back along the barrel
  const g = (p: V3): V3 => add(swing(p, [2.5, 8.5, 11], raise), [kick * 0.95, 0, kick * 0.3 + dz]);
  const muzzle = g([17.55, 7, 16.02]);
  const small: [V3, V3] = a === "idle" || a === "aim" ? [[5, -5.5, 6.5], [5.7, -5.5, 6.8]] : [[5.5, -5.5, 4], [6.2, -5.5, 4]];
  return [
    ball(-0.5, 0, 4.6 + dz, 4, 5.4, 1.8, "pattern"),
    cut(ball(-0.5, 0, 6 + dz, 4.5, 6, 2.4, "alien"), 6),
    ...[-2.2, 0.8].map((x) => cut(ball(x, 0, 6.1 + dz, 0.5, 5.4, 2.5, "pattern"), 6)),
    ...[-1, 1].flatMap((s): Vox[] => {
      // the eyes on their stalks, ducked back a moment at idle
      const eye = up(pick<V3>(a, { idle: [3.4, s * 2.6, 10.4], aim: [4.3, s * 1.7, 10.5] }, [4, s * 2, 10.8]));
      return [
        tube(up([3, s * 1.6, 7]), add(eye, [0, 0, -0.3]), 0.45, 0.35, "alien"),
        cut(ball(...eye, 0.8, 0.8, 0.8, "eye"), 6),
        ...[2, 0.5, -1, -2.5].flatMap((x, i) => leg([up([x, s * 5, 5]), up([x * 1.4, s * 8.5, 8]), add([x * 2.4, s * 11, 0], stride(a, i, s))], 0.8, "alienDark")),
      ];
    }),
    // the small claw, lifted at idle
    tube(up([3, -4.5, 5]), up(small[0]), 0.9, 0.8, "alien"),
    cut(ball(...up(small[1]), 1.2, 0.8, 0.9, "pattern"), 4),
    // the great claw: an arm up to a breech of a fist, a barrel out of it, a finger under it as a stock
    tube(up([2, 5, 6]), g([3.5, 8.5, 11]), 1.7, 1.6, "alien"),
    cut(tube(g([2.5, 8.5, 11]), g([8, 8, 12.8]), 3.2, 2.6, "pattern"), 6),
    cut(tube(g([7.5, 8, 10.6]), g([12.5, 7.6, 10.6]), 1.6, 0, "pattern", 0.6, 1), 4),
    cut(tube(g([7.5, 8, 12.8]), g([17.5, 7, 16]), 1.2, 0.85, "alienDark"), 8),
    cut(tube(g([17.05, 7.05, 15.86]), muzzle, 1.3, 1.3, "eye"), 8),
    cut(cone(...g([6, 8.1, 15.4]), held(a) ? 0.8 : 0.5, pick(a, { windup: 2, aim: 1.7 }, 1.4), "glow"), 4),
    ...(a === "strike" ? [ball(...add(muzzle, [1.6, 0, 0.6]), 1.6, 1.6, 1.6, "fire"), ball(...add(muzzle, [2.8, 0, 1]), 1, 1, 1, "flame")] : []),
  ];
}

/** A shover (D-223): a rhino, a barrel of a body on four stout legs under plated hide, its head down behind a frill and a great horn; head lowered to charge, tossed up as it strikes. */
function shover(a: Act): Vox[] {
  const dx = pick(a, { windup: -1, aim: -0.5, strike: 2.5 }, 0);
  const nod = pick(a, { idle: -0.1, windup: -0.3, aim: -0.2, strike: 0.25 }, 0);
  // the head and horn turned about the neck
  const h = (p: V3): V3 => add(swing(p, [4.5, 0, 8.5], nod), [dx, 0, 0]);
  const [ex, , ez] = h([7.7, 0, 7.65]);
  return [
    ball(-1 + dx, 0, 8, 7, 4.2, 4, "alien"),
    ball(2.5 + dx, 0, 9.5, 3.5, 4, 3.6, "alien"),
    cut(ball(-1.5 + dx, 0, 10.6, 5, 3.4, 2, "pattern"), 6),
    cut(ball(2.5 + dx, 0, 12, 2.6, 3.4, 1.6, "pattern"), 6),
    tube(h([4.5, 0, 8.5]), h([9.5, 0, 5.5]), 2.8, 2, "alien"),
    cut(tube(h([5.5, 0, 7.5]), h([6.5, 0, 13]), 3.6, 2.6, "pattern", 1, 0.3), 4),
    cut(tube(h([9, 0, 6.6]), h([13.5, 0, 13.5]), 2, 0, "eye"), 4),
    cut(tube(h([7, 0, 8.6]), h([8.3, 0, 11]), 0.9, 0, "eye"), 4),
    tube([-7.5 + dx, 0, 9], [(a === "idle" || a === "aim" ? -9.8 : -9.5) + dx, 0, a === "idle" || a === "aim" ? 8 : 6.5], 0.6, 0.3, "alien"),
    ...[-1, 1].flatMap((s): Vox[] => [
      [ex - 0.3, s * 1.9 - 0.4, ez - 0.35, ex + 0.3, s * 1.9 + 0.4, ez + 0.35, "eye"],
      ...[4, -5].flatMap((x, i): Vox[] => {
        // planted feet: the front ones out ahead in a charge, braced as it rocks back to aim
        const f = add([x + 0.5 + pick(a, { strike: i ? 0.8 : 3, windup: i ? -1 : 0.5 }, 0), s * 3.2, 0.8], stride(a, i, s));
        return [tube([x + dx, s * 2.8, 7], f, 1.8, 1.5, "alien"), cut(ball(f[0] + 0.2, s * 3.2, f[2] - 0.2, 1.9, 1.7, 0.6, "alienDark"), 6)];
      }),
    ]),
  ];
}

/** An ember (D-223): a toad as a bellows, its throat glowing, two vents on its back breathing fire; puffed up as it aims, belching flame as it strikes, up off its feet mid-hop. */
function ember(a: Act): Vox[] {
  const dz = pick(a, { walk: 1.2 }, 0);
  const puff = pick(a, { windup: 1.12, aim: 1.05, strike: 0.92 }, 1);
  const sac = pick(a, { idle: 1.3, windup: 1.3, aim: 0.95, strike: 0.6 }, 1);
  const flame = pick(a, { windup: 1.5, aim: 1.1, strike: 0.7 }, 1);
  const vent = (puff - 1) * 4.6 + dz;
  return [
    ball(-1, 0, 5 + dz, 6.5 * puff, 5.5 * puff, 4.6 * puff, "alien"),
    cut(ball(-1.5, 0, 7.5 + vent, 4.5, 3.6, 2.6, "pattern"), 7),
    ball(4, 0, 5.8 + dz, 3, 4.2, 2.6, "alien"),
    ...([[-5, 4.6, 6.5], [-2, 5.1, 5.5], [1, 4.8, 4.5], [-4, 4.2, 8.5], [1.5, 3.9, 7.5]] as const).flatMap(([x, y, z]) => [-1, 1].map((s) => ball(-1 + (x + 1) * puff, s * y * puff, 5 + dz + (z - 5) * puff, 0.8, 0.6, 0.8, "pattern"))),
    ball(5.6, 0, 3.2 + dz + (sac - 1), 2.6 * sac, 3.2 * sac, 2.2 * sac, "fire"),
    // a jet of flame from its sac, white-hot at the mouth, billowing out
    ...(a === "strike"
      ? [0, 1, 2, 3].flatMap((i): Vox[] => {
          const [x, y, z] = along([7.5, 0, 4.6], [14, 0, 3.8], i / 3);
          const r = 1.1 + i * 0.5;
          return i < 2 ? [ball(x, y, z, r, r, r * 0.8, "flame")] : [ball(x, y, z, r, r, r * 0.8, "fire"), ball(x - 0.4, y, z + 0.5, r * 0.6, r * 0.6, r * 0.6, "flame")];
        })
      : []),
    ...[-1, 1].flatMap((s): Vox[] => [
      cut(ball(4.2, s * 2.6, 8.4 + dz, 1.1, 1.1, 1.1, "eye"), 6),
      cut(tube([-2.5, s * 1.6, 9 + vent], [-4, s * 2.4, 13 + vent], 1.3, 1.7, "alienDark"), 6),
      cone(-4, s * 2.4, 12.6 + vent, 1.4, 3.6 * flame, "fire"),
      cone(-4.2, s * 2.5, 14.2 + vent, 0.8, 3.2 * flame, "flame"),
      ball(-4.5, s * 5, 3.5 + dz, 3.2, 2.2, 3.2, "alien"),
      cut(ball(a === "walk" ? -4.5 : -2.5, s * 6.2, 0.6, 2.4, 1.6, 0.6, "alienDark"), 5),
      tube([3, s * 3.5, 4 + dz], [4.5, s * 5, 0.8], 1.2, 1, "alien"),
      cut(ball(5.2, s * 5.2, 0.5, 1.6, 1.2, 0.5, "alienDark"), 5),
    ]),
  ];
}

/** A leaper (D-223): a flea, narrow and plated, folded on great Z-bent hind legs; folded deeper as it aims, kicked out straight as it strikes or leaps. */
function leaper(a: Act): Vox[] {
  // its hind legs folded (1) or kicked out behind it (-1), its body down or up with them
  const c = pick(a, { idle: 0.3, windup: 1, aim: 0.75, strike: -1, walk: -0.8 }, 0);
  const bend = (rest: V3, folded: V3, out: V3): V3 => (c >= 0 ? along(rest, folded, c) : along(rest, out, -c));
  const [dx, dz] = c >= 0 ? [0, -2 * c] : [-1.5 * c, -3 * c];
  const b = (p: V3): V3 => add(p, [dx, 0, dz]);
  return [
    cut(ball(-0.5 + dx, 0, 9 + dz, 5, 2.6, 4, "alien"), 7),
    ...[-3, -0.5, 2].map((x) => cut(ball(x + dx, 0, 9.3 + dz, 1, 2.75, 4, "pattern"), 6)),
    ball(4.5 + dx, 0, 7.5 + dz, 2, 1.8, 2, "alien"),
    tube(b([6, 0, 7]), b([8.5, 0, 4.5]), 0.5, 0.15, "alienDark"),
    ...[-1, 1].flatMap((s): Vox[] => {
      const hip = b([-2, s * 2.4, 8]);
      const knee = bend([-7.5, s * 3.2, 15], [-8.5, s * 3.2, 13], [-6, s * 3.2, 8]);
      const ankle = bend([-3.5, s * 3.6, 4], [-3, s * 3.6, 2.6], [-10, s * 3.6, 4]);
      const foot = bend([-7, s * 4, 0.4], [-7, s * 4, 0.4], [-13, s * 4, 1.2]);
      // its front legs on the ground, or tucked under it in the air
      const front = (x: number, kx: number, ky: number, fx: number, fy: number) =>
        leg([b([x, s * 1.8, 6]), c < 0 ? b([kx, s * ky, 4]) : [kx, s * ky, 4 + dz * 0.5], c < 0 ? b([fx + 1, s * fy, 1]) : [fx, s * fy, 0]], 0.7, "alienDark");
      return [
        [5.6 + dx, s * 1.2 - 0.4, 8 + dz, 6.2 + dx, s * 1.2 + 0.4, 8.7 + dz, "eye"],
        tube(hip, knee, 1.7, 1.2, "alienDark"),
        tube(knee, ankle, 1.2, 0.8, "alienDark"),
        tube(ankle, foot, 0.8, 0.4, "alienDark"),
        cut(cone(...knee, 0.7, 2.2, "eye"), 4),
        ...front(3, 5, 3, 6, 3.5),
        ...front(0.5, 1.5, 3.8, 1, 4.5),
      ];
    }),
  ];
}

/** Swarmers (D-223): three skittering things, small plated bodies high on long legs; shuffling, bunched and reared as they aim, rushing forward as they strike. */
function swarmer(a: Act): Vox[] {
  const at = pick<[number, number, number][]>(
    a,
    {
      idle: [[-3, -4.9, 0], [2.5, 0.5, 0], [-4, 4, 0]],
      windup: [[-2.5, -3.5, 0.8], [2, 0, 0.8], [-2.5, 3.5, 0.8]],
      aim: [[-2.9, -3.9, 0.3], [2.4, 0.5, 0.5], [-2.1, 3.1, 0.2]],
      strike: [[0, -4, -0.5], [6, 0, -0.5], [0, 4, -0.5]],
    },
    [[-3.5, -4.5, 0], [3, 0, 0], [-3.5, 4.5, 0]],
  );
  const rear = pick(a, { windup: 0.6, aim: 0.3 }, 0);
  return at.flatMap(([x, y, dz], n): Vox[] => [
    cut(ball(x, y, 5 + dz, 1.8, 1.4, 1.2, "alien"), 6),
    ball(x - 1.8, y, 5.3 + dz - rear, 1.3, 1, 1, "pattern"),
    [x + 1.4, y - 0.3, 5.2 + dz + rear, x + 2, y + 0.3, 5.8 + dz + rear, "eye"],
    ...[-1, 1].flatMap((s) =>
      [1, -1].flatMap((f, i) =>
        leg(
          [
            [x + f * 0.6, y + s * 0.8, 5 + dz],
            [x + f * 1.6, y + s * 2.5, 8 + dz],
            add([x + f * 2.8, y + s * 3.8, 0], stride(a, i + n, s, 0.6)),
          ],
          0.45,
          "alienDark",
        ),
      ),
    ),
  ]);
}

const BASE = {
  /** A pumper (D-223): a water tender in the squad's paint, its tank round, a cannon on it, blue lamps on the cab. */
  pumper: (): Vox[] => pumper(0, false),
  /** A crane (`crane`). */
  crane: (): Vox[] => crane("rest"),
  /** A wrecker (`wrecker`). */
  wrecker: (): Vox[] => wrecker("rest"),
  /** A dozer (`dozer`). */
  dozer: (): Vox[] => dozer("rest"),
  /** A ladder (`ladder`). */
  ladder: (): Vox[] => ladder("rest"),
  /** A drone (`drone`). */
  drone: (): Vox[] => drone("rest"),
  /** A crawler (`crawler`). */
  crawler: (): Vox[] => crawler("rest"),
  /** A brute (D-223): an anvil of an invader (`brute`). */
  brute: (): Vox[] => brute(0, "down"),
  /** A flyer (`flyer`). */
  flyer: (): Vox[] => flyer("rest"),
  /** A mortar (`mortar`). */
  mortar: (): Vox[] => mortar("rest"),
  // a city's own invaders (D-211)
  /** A burrower (`burrower`). */
  burrower: (): Vox[] => burrower("rest"),
  /** A sniper (`sniper`). */
  sniper: (): Vox[] => sniper("rest"),
  /** A shover (`shover`). */
  shover: (): Vox[] => shover("rest"),
  /** An ember (`ember`). */
  ember: (): Vox[] => ember("rest"),
  /** A leaper (`leaper`). */
  leaper: (): Vox[] => leaper("rest"),
  /** Swarmers (`swarmer`). */
  swarmer: (): Vox[] => swarmer("rest"),
} as const;

/** A model s times as large (a tube's turn and tilt kept: they are angles). */
const grow = (vox: Vox[], s: number): Vox[] =>
  vox.map(([x0, y0, z0, x1, y1, z1, r, round]): Vox => [
    x0 * s,
    y0 * s,
    z0 * s,
    x1 * s,
    y1 * s,
    z1 * s,
    r,
    round && {
      ...round,
      ...(round.pivot === undefined ? {} : { pivot: round.pivot * s }),
      ...(round.shift
        ? {
            shift: [round.shift[0] * s, round.shift[1] * s, round.shift[2] * s] as const,
          }
        : {}),
    },
  ]);

/** A spine standing on a reptile's back, swept back: a shard in its pattern, flat across, about twice `size` long (voxels). */
const plate = (x: number, y: number, z: number, size: number): Vox => cut(tube([x, y, z - 0.3], [x - size * 0.55, y, z + size * 2.1], size * 0.7, 0, "pattern", 0.3, 1), 4);

/** Three claws from a foot or hand at (x, y, z), pointing forward (voxels). */
const claws = (x: number, y: number, z: number, r: number): Vox[] => [-1, 0, 1].map((d) => tube([x, y + d * r, z], [x + r * 1.8, y + d * r * 1.3, z - r * 0.8], r * 0.55, 0, "alienDark"));

/**
 * Gridlock (D-223): New York's boss, a sewer gator the size of a bus, built as
 * a crocodile: its belly near the ground on short legs splayed out to its
 * sides, a long flat snout with its teeth showing, eyes and nostrils raised on
 * top, rows of scutes down its back, and a tail as long as the rest of it,
 * flat sided, with a double crest of glowing spikes that runs into one. Its
 * head raised (1, jaws wide: the wind-up) or thrust forward (-1, snapped
 * shut: the blow); its tail swung across (-1 to 1).
 */
function gator(head: number, jaw: number, sway: number): Vox[] {
  // a keel of glowing armour h high on its back or tail, flat across
  const crest = (x: number, y: number, z: number, h: number): Vox => cut(ball(x, y, z + h * 0.4, h * 0.6, 0.35, h * 0.8, "eye"), 4);
  const fwd = head < 0 ? 2 : 0;
  const lift = Math.max(0, head) * 2.4;
  // the trunk's top over x at y across
  const top = (x: number, y: number) => 3.6 + 2.4 * Math.sqrt(Math.max(0, 1 - ((x + 0.5) / 7.5) ** 2 - (y / 5.2) ** 2));
  // the snout from the skull to its tip (its centre and radius), raised twice as much as the skull; the lower jaw dropped by `jaw`
  const snout: [V3, V3] = [[11.5 + fwd, 0, 4.8 + lift], [19 + fwd, 0, 3.9 + lift * 2.2]];
  const [sr0, sr1] = [2.1, 1.35];
  const jawEnd: V3 = [18.6 + fwd, 0, Math.max(0.8, 2.8 + lift * 0.4 - jaw * 3.5)];
  const jawStart: V3 = [10 + fwd, 0, 3.2 + lift * 0.4];
  const [jr0, jr1] = [2, 1.2];
  const out: Vox[] = [
    ball(-0.5, 0, 3.6, 7.5, 5.2, 2.4, "alien"),
    ball(-0.5, 0, 2.4, 6.8, 4.6, 1.3, "pattern"),
    ball(6.4 + fwd * 0.4, 0, 4 + lift * 0.3, 3.4, 4.2, 2.3, "alien"),
    // the head, a third of its length: a broad flat skull bulging over the jaws' hinges, the eyes and nostrils on bumps on top,
    // a long flat snout over a heavy lower jaw
    ball(9.5 + fwd, 0, 4.6 + lift, 3.4, 3.8, 2, "alien"),
    ...[-1, 1].map((s) => ball(9.6 + fwd, s * 2.7, 3.4 + lift * 0.4, 1.7, 1.1, 1.3, "alien")),
    tube(...snout, sr0, sr1, "alien", 1.25, 0.6),
    ball(...snout[1], 1.6, 1.9, 0.9, "alien"),
    ball(snout[1][0] + 0.3, 0, snout[1][2] + 0.8, 0.8, 1.1, 0.5, "alienDark"),
    tube(jawStart, jawEnd, jr0, jr1, "alien", 1.25, 0.55),
    // its mouth's pale lining, inside the jaws until they open
    tube(along(jawStart, jawEnd, 0.05), along(jawEnd, jawStart, 0.06), 1.6, 0.9, "pattern", 1.1, 0.35),
    ...[-1, 1].flatMap((s): Vox[] => [ball(10 + fwd, s * 1.8, 6.2 + lift, 1.1, 1, 1, "alien"), [9.9 + fwd, s * 1.8 - 0.55, 6.7 + lift, 11 + fwd, s * 1.8 + 0.55, 7.4 + lift, "eye"]]),
    // its teeth down both jaws' edges, interlocking: the upper hanging, the lower between them standing over the snout's sides
    ...[0.1, 0.34, 0.58, 0.82].flatMap((t) => {
      const [x, , z] = along(...snout, t);
      const r = sr0 + (sr1 - sr0) * t;
      return [-1, 1].map((s): Vox => [x - 0.4, s * (r * 1.25 - 0.35) - 0.4, z - r * 0.6 - 1.4, x + 0.4, s * (r * 1.25 - 0.35) + 0.4, z - r * 0.6 + 0.3, "white"]);
    }),
    ...[0.26, 0.5, 0.74].flatMap((t) => {
      const [x, , z] = along(jawStart, jawEnd, t);
      const r = jr0 + (jr1 - jr0) * t;
      return [-1, 1].map((s): Vox => [x - 0.4, s * (r * 1.25 - 0.15) - 0.4, z + r * 0.55 - 0.3, x + 0.4, s * (r * 1.25 - 0.15) + 0.4, z + r * 0.55 + 1.1, "white"]);
    }),
    // armour down its back: a double crest of glowing keels from the neck, running on down the tail; plain scutes either side
    ...[-6, -4, -2, 0, 2, 4].flatMap((x) => [-1.2, 1.2].map((y) => crest(x, y, top(x, y) - 0.3, 1.1))),
    ...[-5, -2.5, 0, 2.5].flatMap((x) => [-3, 3].map((y) => cut(ball(x, y, top(x, y) - 0.1, 0.9, 0.7, 0.45, "alien"), 4))),
  ];
  // the tail: flat sided, its tip near the ground, swung across; a double crest of spikes that runs into one
  const tail = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => ({ t, p: [-6.5 - 15.5 * t, sway * 5 * t * t, 3.3 - 2.3 * t] as V3, r: 2.5 * (1 - 0.82 * t) }));
  tail.forEach(({ p, r }, i) => {
    const next = tail[i + 1];
    if (next) out.push(tube(p, next.p, r, next.r, "alien", 0.8, 1));
    if (i > 0) out.push(ball(...p, r, r * 0.8, r, "alien"));
  });
  for (let t = 0.05; t < 1; t += 0.1) {
    const [x, y, z] = [-6.5 - 15.5 * t, sway * 5 * t * t, 3.3 - 2.3 * t];
    const [r, h] = [2.5 * (1 - 0.82 * t), 1.6 * (1 - 0.5 * t)];
    for (const dy of t < 0.5 ? [-r * 0.45, r * 0.45] : [0]) out.push(crest(x, y + dy, z + r - 0.3, h));
  }
  // four short legs splayed out to its sides, elbows out, on flat clawed feet; the hind ones larger
  for (const [x, k] of [
    [4, 0.85],
    [-4.5, 1],
  ] as const)
    for (const s of [-1, 1]) {
      const elbow: V3 = [x + 0.4, s * 7, 3.4];
      const foot: V3 = [x + 1, s * 7.6, 0.9];
      out.push(...limb([x, s * 4.2, 3.2], elbow, 1.6 * k, 1.3 * k, "alien"), tube(elbow, foot, 1.3 * k, 1.1 * k, "alien"));
      out.push(ball(foot[0] + 1.1, foot[1], 0.45, 1.8 * k, 1.3 * k, 0.45, "alien"), ...claws(foot[0] + 2.4 * k, foot[1], 0.45, 0.65 * k));
    }
  return out;
}

/**
 * The Kaiju (D-223): Tokyo's boss, a reptile risen on its hind legs, a long
 * heavy tail dragged behind and a row of tall swept-back spines from its neck
 * to the tail's tip. It
 * leans forward (voxels: back, the wind-up; forward, the blow), its jaw open
 * (0 to 1), its tail swung across (-1 to 1).
 */
function saurian(lean: number, jaw: number, sway: number): Vox[] {
  // what stands over its hips leans with it, the higher the further
  const up = (x: number, y: number, z: number): V3 => [x + (lean * Math.max(0, z - 11)) / 15, y, z];
  const tailY = (x: number) => sway * Math.max(0, (-4 - x) / 3);
  const out: Vox[] = [
    // the tail, its last half along the ground
    ...limb([-4, 0, 11], [-9.5, tailY(-9.5), 7], 4.5, 3.2, "alien"),
    ...limb([-9.5, tailY(-9.5), 7], [-15, tailY(-15), 3.6], 3.2, 2.2, "alien"),
    ...limb([-15, tailY(-15), 3.6], [-19.5, tailY(-19.5), 1.8], 2.2, 1.3, "alien"),
    tube([-19.5, tailY(-19.5), 1.8], [-23.5, tailY(-23.5), 1], 1.3, 0.35, "alien"),
    // the body and neck, leaning forward over the hips; a belly before
    ...limb(up(-1, 0, 11), up(2.5, 0, 21), 5.2, 4.2, "alien"),
    ball(...up(1.8, 0, 14.5), 3.4, 4, 4.8, "alien"),
    ...limb(up(2.5, 0, 21), up(5.5, 0, 25), 3.6, 2.8, "alien"),
    // the head: a brow over its eyes, a snout, a jaw that opens
    ball(...up(7, 0, 26), 3.2, 2.8, 2.6, "alien"),
    ball(...up(8.8, 0, 27.7), 1.8, 2.4, 0.8, "alienDark"),
    tube(up(8, 0, 26.4), up(12.8, 0, 25.4), 2.2, 1.5, "alien"),
    tube(up(7.5, 0, 24.4), up(12.2, 0, 23.9 - jaw * 3), 1.6, 1, "alienDark"),
    ...[-1, 1].map((s): Vox => {
      const [x, , z] = up(9.2, 0, 26.6);
      return [x - 0.4, s * 1.5 - 0.45, z - 0.4, x + 0.4, s * 1.5 + 0.45, z + 0.5, "eye"];
    }),
    // the spines, longest over the shoulders, down to the tail's tip
    ...(
      [
        [1.5, 25.6, 2],
        [-0.3, 24.2, 2.8],
        [-2.2, 22.4, 3.5],
        [-3.4, 19.6, 3.8],
        [-4.6, 16.8, 3.5],
        [-5.8, 14.2, 3],
        [-8.4, 11.1, 2.6],
        [-11.2, 8.6, 2.2],
        [-13.8, 6.6, 1.8],
        [-16.4, 5, 1.4],
        [-18.8, 3.7, 1.1],
        [-21.2, 2.6, 0.8],
      ] as const
    ).map(([x, z, size]) => plate(...up(x, tailY(x), z), size)),
  ];
  for (const s of [-1, 1]) {
    // legs: a great thigh, a shin back to the heel, a clawed foot
    out.push(ball(-1.5, s * 4.2, 9, 3.8, 2.8, 4.6, "alien"), ...limb([1, s * 4.6, 6], [-0.5, s * 4.6, 2], 2.4, 2, "alien"));
    out.push(ball(1.5, s * 4.6, 1.1, 3.6, 2.2, 1.1, "alien"), ...claws(4.6, s * 4.6, 1, 0.9));
    // small arms held before it
    out.push(...limb(up(3.5, s * 4.2, 19), up(5, s * 5.2, 15.5), 1.7, 1.4, "alien"), ...limb(up(5, s * 5.2, 15.5), up(7, s * 4.4, 14.8), 1.4, 1.1, "alien"));
    out.push(...claws(...up(7.6, s * 4.4, 14.8), 0.6));
  }
  return out;
}

/**
 * Fogbank (D-223): San Francisco's boss, a whale swimming through the air on
 * its own fog: a great smooth body under a plated back, fins and flukes cut
 * flat, lights down its flanks, a blowhole it lobs its squalls from. Its
 * flukes and fins beat at idle; its blowhole swells as it aims and spouts a
 * column of cloud as it strikes.
 */
function whale(a: Act): Vox[] {
  const fluke = pick(a, { idle: 21.5, windup: 22.5, aim: 19.5, strike: 14.5 }, 18.5);
  const fin = pick(a, { idle: 12, aim: 11.5, strike: 7.5 }, 9.5);
  const swell = pick(a, { windup: 1.4, aim: 1.2 }, 1);
  const out: Vox[] = [
    ...([[-3, 3, 7, 2.6], [3, -3, 6, 2.2], [-9, -2, 8.5, 2], [8, 2.5, 7.5, 1.6], [-15, 1, 11.5, 1.6]] as const).map(([x, y, z, r]) => ball(x, y, z, r * 1.6, r * 1.3, r * 0.8, "white")),
    ball(0, 0, 15, 11, 6.5, 6, "alien"),
    ball(5.5, 0, 13.5, 6, 6, 5.5, "alien"),
    ball(0.5, 0, 12.6, 10.4, 5.6, 4, "pattern"),
    ball(6, 0, 11.4, 5.4, 5.3, 3.6, "pattern"),
    cut(ball(-1, 0, 19, 8, 4, 2.6, "alienDark"), 7),
    tube([-10, 0, 15.5], [-17.5, 0, 17.5], 4, 1.6, "alien"),
    cut(cone(2.5, 0, 20.6, 1.1, 1.4, "eye"), 6),
    ...(a === "strike"
      ? ([[25, 2.4], [28.5, 3], [32.5, 3.4]] as const).map(([z, r]) => ball(2.5, 0, z, r, r * 0.9, r * 0.8, "white"))
      : [ball(2.5, 0, 24 + (swell - 1) * 1.5, 2.2 * swell, 2 * swell, 1.6 * swell, "smoke")]),
  ];
  for (const s of [-1, 1]) {
    out.push(cut(tube([-17, 0, 17.5], [-20.5, s * 6.5, fluke], 2.2, 0.4, "alienDark", 1, 0.3), 4));
    out.push(cut(tube([3, s * 5.5, 11.5], [-2.5, s * 11, fin], 2.4, 0.5, "alienDark", 1, 0.3), 4));
    out.push(tube([11.2, 0, 12], [5, s * 5.4, 11], 0.5, 0.5, "alienDark"), cut(ball(7, s * 5.3, 14, 0.8, 0.6, 0.8, "eye"), 6));
    for (const x of [-6, -3, 0, 3]) out.push(ball(x, s * 6.5 * Math.sqrt(1 - (x / 11) ** 2), 14, 0.6, 0.5, 0.6, "glow"));
  }
  return out;
}

/**
 * The Gargoyle (D-223): Paris's boss, cut from stone: crouched on its
 * haunches and its knuckles, hunched, horned, its wings folded up behind it
 * in three blades taller than it is. Its wings stir at idle and spread wide
 * with its claws raised as it aims; it lunges, wings swept forward, as it
 * strikes.
 */
function gargoyle(a: Act): Vox[] {
  const dx = pick(a, { strike: 2.5 }, 0);
  const spread = pick(a, { idle: 1.15, windup: 1.9, aim: 1.65 }, 1);
  const rise = pick(a, { windup: 1.5, aim: 0.7 }, 0);
  const out: Vox[] = [
    cut(tube([-3.5, 0, 6], [2 + dx, 0, 15], 4.6, 4, "alien"), 7),
    cut(ball(2.5 + dx, 0, 13.5, 3.4, 4.6, 3.8, "alien"), 7),
    cut(ball(5.8 + dx, 0, 16.5, 2.6, 2.6, 2.4, "alien"), 6),
    cut(ball(7.6 + dx, 0, 15.6, 1.8, 1.8, 1.2, "alienDark"), 5),
    tube([-6, 0, 4], [-10.5, 2, 1.5], 1.2, 0.6, "alien"),
    cut(ball(-11.3, 2.4, 1.4, 1.6, 1.2, 0.5, "eye"), 4),
  ];
  for (const s of [-1, 1]) {
    // its arms down on its knuckles, claws raised as it aims, reaching down before it as it strikes
    const [elbow, hand]: [V3, V3] = pick<[V3, V3]>(
      a,
      {
        windup: [[7, s * 6.5, 13], [9, s * 6, 17]],
        aim: [[7.2, s * 6.8, 12.2], [9.6, s * 6.6, 15.8]],
        strike: [[10, s * 5.2, 8], [12.5, s * 5, 1]],
      },
      [[6.5, s * 5.2, 7], [7.5, s * 5.2, 1]],
    );
    out.push(cut(ball(-3, s * 4.2, 5, 4, 2.6, 4.6, "alien"), 7), cut(ball(-1, s * 4.6, 0.8, 2.6, 1.6, 0.8, "alienDark"), 5), ...claws(1.5, s * 4.6, 0.7, 0.8));
    out.push(cut(tube([3.5 + dx, s * 4.8, 15], elbow, 1.7, 1.4, "alien"), 6), cut(tube(elbow, hand, 1.4, 1.2, "alien"), 6), ...claws(hand[0] + 0.5, hand[1], hand[2] - 0.2, 0.8));
    out.push([7.1 + dx, s * 1.1 - 0.4, 16.9, 7.8 + dx, s * 1.1 + 0.4, 17.6, "eye"], cut(tube([5 + dx, s * 1.6, 18.5], [1.5 + dx, s * 3.2, 22], 0.9, 0, "eye"), 4));
    const blades: [V3, number][] =
      a === "strike"
        ? [
            [[3, s * 10, 30], 3.6],
            [[-3, s * 13, 26], 3.2],
            [[-6, s * 12, 18], 2.6],
          ]
        : [
            [[-4, s * 6 * spread, 33 + rise], 3.6],
            [[-9, s * 6.5 * spread, 27 + rise], 3.2],
            [[-10.5, s * 6.5 * spread, 19 + rise], 2.6],
          ];
    for (const [tip, r] of blades) out.push(cut(tube([-0.5 + dx, s * 4, 16], tip, r, 0, "pattern", 0.25, 1), 4));
  }
  return out;
}

/**
 * The Typhoon (D-223): Hong Kong's boss, a storm dragon riding the air in an
 * S, long and thin, a row of glowing spikes down its back, horns swept back,
 * whiskers trailing. Its coils roll at idle; it draws its head back, jaws
 * open, as it aims, and lunges breathing storm as it strikes.
 */
function dragon(a: Act): Vox[] {
  const n = 9;
  const phase = pick(a, { idle: 0.7, aim: 0.45 }, 0);
  const [hdx, hdz] = pick<[number, number]>(a, { windup: [-3, 3], aim: [-2.4, 2.2], strike: [4, -3] }, [0, 0]);
  const jaw = pick(a, { windup: 1.8, aim: 1.2, strike: 1.8 }, 0);
  const pts: V3[] = [];
  const r: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const head = (1 - t) ** 2;
    pts.push([10 - t * 27 + hdx * head, 6 * Math.sin(t * Math.PI * 2 + phase), 15 + 7 * Math.cos(t * Math.PI * 2.2 + phase * 0.5) + hdz * head]);
    r.push(3.6 * (1 - 0.75 * t * t));
  }
  const [hx, hy, hz] = pts[0]!;
  const out: Vox[] = [
    ...spine(pts, r, "alien"),
    cut(ball(hx + 2, hy, hz + 0.5, 3.4, 2.8, 2.6, "alien"), 6),
    cut(tube([hx + 3, hy, hz + 0.8], [hx + 7.5, hy, hz - 0.2], 2, 1.3, "alien"), 6),
    cut(tube([hx + 2.5, hy, hz - 1.2], [hx + 7, hy, hz - 2.6 - jaw], 1.4, 0.8, "alienDark"), 6),
    cut(tube(pts[n]!, [pts[n]![0] - 3, pts[n]![1], pts[n]![2] + 1.5], 1.8, 0, "pattern", 0.3, 1), 4),
    ...pts.slice(1, n).map(([x, y, z], i) => cut(cone(x, y, z + r[i + 1]! * 0.6, r[i + 1]! * 0.45, r[i + 1]! * 1.2, "eye"), 4)),
    // its breath, a squall from its jaws
    ...(a === "strike" ? ([[8.5, 1.2, "glow"], [10.5, 1.8, "white"], [13.2, 2.4, "white"]] as const).map(([x, r, role], i) => ball(hx + x, hy, hz - 1.6 - i * 0.7, r, r * 0.9, r * 0.8, role)) : []),
  ];
  for (const s of [-1, 1]) {
    out.push([hx + 3.2, hy + s * 1.1 - 0.4, hz + 1.2, hx + 3.9, hy + s * 1.1 + 0.4, hz + 1.9, "eye"]);
    out.push(cut(tube([hx + 1.5, hy + s * 1.3, hz + 2], [hx - 2.5, hy + s * 2.8, hz + 4.5], 0.9, 0, "eye"), 4));
    out.push(tube([hx + 5, hy + s * 1.2, hz - 0.4], [hx + 2, hy + s * 5, hz - 4], 0.45, 0.2, "pattern"));
    for (const i of [2, 6]) {
      const [x, y, z] = pts[i]!;
      out.push(tube([x, y + s * r[i]! * 0.6, z - r[i]! * 0.5], [x + 1.5, y + s * (r[i]! + 1.5), z - r[i]! - 2], 0.6, 0.45, "alien"), ...claws(x + 1.6, y + s * (r[i]! + 1.5), z - r[i]! - 2.2, 0.5));
    }
  }
  return out;
}

/** The Kaiju's size: the largest of them. */
const KAIJU = 1.2;

const UNITS = {
  ...BASE,
  /** Gridlock: New York's boss, a sewer gator the size of a bus (`gator`). */
  titan: (): Vox[] => gator(0, 0.15, -0.5),
  /** Fogbank: San Francisco's, a whale on its own fog (`whale`). */
  fogbank: (): Vox[] => whale("rest"),
  /** The Gargoyle: Paris's, crouched stone (`gargoyle`). */
  gargoyle: (): Vox[] => gargoyle("rest"),
  /** The Oni: Kyoto's, a sumo demon with a burning club (`oni`). */
  oni: (): Vox[] => oni(0, "rest"),
  /** The Typhoon: Hong Kong's, a storm dragon (`dragon`). */
  typhoon: (): Vox[] => dragon("rest"),
  /** The Kaiju: Tokyo's, a reptile risen on its hind legs (`saurian`). */
  kaiju: (): Vox[] => grow(saurian(0, 0.25, -0.5), KAIJU),
} as const;

export type UnitKind = keyof typeof UNITS;
export const UNIT_KINDS = Object.keys(UNITS) as UnitKind[];

/**
 * Units' other poses (D-223), each the whole model again: `idle` the other
 * frame of its idle (the model itself the first), `windup` held while an
 * invader aims, `strike` while it strikes.
 */
/** What a monster can be caught doing (D-223). */
const FOE: Act[] = ["idle", "windup", "aim", "strike"];

/** The units drawn by what they're doing (D-223), and what they can be caught doing. */
const ACTED: [UnitKind, (a: Act) => Vox[], Act[]][] = [
  ["crane", crane, ["idle", "strike"]],
  ["wrecker", wrecker, ["idle", "strike", "walk"]],
  ["dozer", dozer, ["idle", "strike", "walk"]],
  ["ladder", ladder, ["idle", "strike"]],
  ["drone", drone, ["idle", "strike"]],
  ["crawler", crawler, [...FOE, "walk"]],
  ["flyer", flyer, FOE],
  ["mortar", mortar, [...FOE, "walk"]],
  ["burrower", burrower, FOE],
  ["sniper", sniper, [...FOE, "walk"]],
  ["shover", shover, [...FOE, "walk"]],
  ["ember", ember, [...FOE, "walk"]],
  ["leaper", leaper, [...FOE, "walk"]],
  ["swarmer", swarmer, [...FOE, "walk"]],
  ["fogbank", whale, FOE],
  ["gargoyle", gargoyle, FOE],
  ["typhoon", dragon, FOE],
];

const POSES: Partial<Record<UnitKind, Record<string, () => Vox[]>>> = {
  ...Object.fromEntries(ACTED.map(([kind, draw, acts]) => [kind, Object.fromEntries(acts.map((a) => [a, () => draw(a)]))])),
  pumper: { idle: () => pumper(1, false), strike: () => pumper(0, true) },
  brute: {
    idle: () => brute(1, "down"),
    windup: () => brute(0.5, "up"),
    aim: () => brute(-0.6, "up"),
    strike: () => brute(0, "slam"),
  },
  oni: {
    idle: () => oni(1, "rest"),
    windup: () => oni(0.5, "up"),
    aim: () => oni(-0.5, "up"),
    strike: () => oni(0, "down"),
  },
  titan: {
    idle: () => gator(0, 0.3, 0.5),
    windup: () => gator(1, 1, 0),
    aim: () => gator(0.75, 0.7, 0.35),
    strike: () => gator(-1, 0, -0.3),
  },
  kaiju: {
    idle: () => grow(saurian(0, 0.4, 0.5), KAIJU),
    windup: () => grow(saurian(-2.5, 1, 0), KAIJU),
    aim: () => grow(saurian(-1.9, 0.7, 0.35), KAIJU),
    strike: () => grow(saurian(3.5, 0, -0.3), KAIJU),
  },
};

/**
 * Each invader's colours (D-223): its body (`alien` in its model) and its
 * pattern (`pattern`): stripes, spots, plates. Its eyes and seams stay the
 * invaders' marker, the one colour they share.
 */
const COLOURS: Partial<Record<UnitKind, readonly [body: Role, pattern: Role]>> = {
  crawler: ["violet", "ochre"],
  brute: ["crimson", "ochre"],
  flyer: ["cyan", "pink"],
  mortar: ["ochre", "teal"],
  burrower: ["pink", "crimson"],
  sniper: ["orange", "teal"],
  shover: ["teal", "ochre"],
  ember: ["orange", "crimson"],
  leaper: ["lime", "pink"],
  swarmer: ["pink", "cyan"],
  titan: ["alien", "ochre"],
  fogbank: ["teal", "white"],
  gargoyle: ["rubble", "teal"],
  oni: ["crimson", "ochre"],
  typhoon: ["cyan", "pink"],
  kaiju: ["alien", "cyan"],
};

/** The names of a unit's poses (`POSES`). */
export const unitPoses = (kind: UnitKind): readonly string[] => Object.keys(POSES[kind] ?? {});

/** A unit's boxes (render units), facing +x; in a pose of its (`unitPoses`), else its own. */
export function unitBoxes(kind: UnitKind, ramps: Record<Role, number>, o: ModelOptions = {}, pose?: string): Box[] {
  const [body, pattern] = COLOURS[kind] ?? ["alien", "pattern"];
  // a palette with too few colours for both: the pattern dark
  const own = { ...ramps, alien: ramps[body], pattern: ramps[pattern] === ramps[body] ? ramps.pattern : ramps[pattern] };
  return toBoxes((pose !== undefined ? POSES[kind]?.[pose] : undefined)?.() ?? UNITS[kind](), own, o);
}

// ---------------------------------------------------------------- effects

const FX = {
  /** Flames filling a cell: red at the base, yellow at the tips, leaping by frame. */
  fire: (rand: () => number, frame: number): Vox[] => {
    const out: Vox[] = [];
    const flick = mulberry(frame * 7919 + 1);
    for (let i = 0; i < 9; i++) {
      const x = -6 + rand() * 11;
      const y = -6 + rand() * 11;
      const w = 2 + rand() * 2;
      const tall = 4 + rand() * 6 + flick() * 5;
      out.push([x, y, 0, x + w, y + w, tall * 0.6, "fire"]);
      out.push([x + w * 0.2, y + w * 0.2, tall * 0.6, x + w * 0.8, y + w * 0.8, tall, "flame"]);
      if (flick() > 0.5) out.push([x + w * 0.35, y + w * 0.35, tall + 1 + flick() * 2, x + w * 0.65, y + w * 0.65, tall + 2 + flick() * 2, "flame"]);
    }
    return out;
  },
  /** Smoke puffs climbing over a fire, drifting by frame. */
  smoke: (rand: () => number, frame: number): Vox[] => {
    const out: Vox[] = [];
    for (let i = 0; i < 5; i++) {
      const rise = ((i * 6 + frame * 2) % 30) + 12;
      const s = 1.5 + rise / 14;
      const x = -2 + rand() * 4 + rise / 5; // drifting downwind
      const y = -2 + rand() * 4;
      out.push([x - s / 2, y - s / 2, rise, x + s / 2, y + s / 2, rise + s * 0.8, "smoke"]);
    }
    return out;
  },
  /** A heap of broken masonry and steel where a building stood. */
  rubble: (rand: () => number): Vox[] => {
    const out: Vox[] = [];
    for (let i = 0; i < 22; i++) {
      const x = -7 + rand() * 12;
      const y = -7 + rand() * 12;
      const d = Math.hypot(x + 1, y + 1) / 9; // higher in the middle
      const w = 1.5 + rand() * 3;
      const z = Math.max(0, (1 - d) * 5 * rand());
      out.push([x, y, 0, x + w, y + w * (0.6 + rand()), z + 1 + rand() * 2.5, rand() < 0.75 ? "rubble" : "rubbleDark"]);
    }
    for (let i = 0; i < 3; i++) out.push(...line([-5 + rand() * 10, -5 + rand() * 10, 0.5], [-5 + rand() * 10, -5 + rand() * 10, 3 + rand() * 4], 0.6, "dark"));
    return out;
  },
  /** A jet of water from the origin forward (+x) across a cell and down. */
  jet: (rand: () => number, frame: number): Vox[] => {
    const out: Vox[] = [];
    for (let i = 0; i <= 16; i++) {
      const x = i;
      const z = 10 + i * 0.6 - (i * i) / 22;
      const s = 1 + i / 12 + (rand() - 0.5) * 0.4;
      out.push([x - s / 2, -s / 2, z - s / 2, x + s / 2, s / 2, z + s / 2, (i + frame) % 3 === 0 ? "white" : "water"]);
    }
    return out;
  },
  /** A blast: a fireball and flying debris. */
  blast: (rand: () => number, frame: number): Vox[] => {
    const out: Vox[] = [];
    const r = 4 + frame * 2;
    for (let i = 0; i < 14; i++) {
      const a = rand() * Math.PI * 2;
      const e = rand() * Math.PI * 0.5;
      const d = r * (0.4 + rand() * 0.6);
      const x = Math.cos(a) * Math.cos(e) * d;
      const y = Math.sin(a) * Math.cos(e) * d;
      const z = 3 + Math.sin(e) * d;
      const s = 2 + rand() * 2.5;
      out.push([x - s / 2, y - s / 2, z - s / 2, x + s / 2, y + s / 2, z + s / 2, i % 3 === 0 ? "flame" : i % 3 === 1 ? "fire" : "smoke"]);
    }
    return out;
  },
} as const;

export type FxKind = keyof typeof FX;
export const FX_KINDS = Object.keys(FX) as FxKind[];

/** An effect's boxes (render units). */
export function fxBoxes(kind: FxKind, ramps: Record<Role, number>, o: ModelOptions = {}): Box[] {
  return toBoxes(FX[kind](mulberry(o.seed ?? 1), o.frame ?? 0), ramps, o);
}

/** An entity model for a unit or effect, keyed so entities with the same model share their sprites. */
export function entityModel(kind: UnitKind | FxKind, ramps: Record<Role, number>, o: ModelOptions = {}): EntityModel {
  const unit = kind in UNITS ? (kind as UnitKind) : null;
  const boxes = unit ? unitBoxes(unit, ramps, o) : fxBoxes(kind as FxKind, ramps, o);
  const own = o.ownPalette ? { ownPalette: true } : {};
  const key = `tactics:${kind}:${o.scale ?? 1}:${o.renderScale ?? 1}:${o.seed ?? 1}:${o.frame ?? 0}:${o.ownPalette ? "own:" : ""}${Object.values(ramps).join(",")}`;
  const poses = unit ? unitPoses(unit) : [];
  return poses.length
    ? {
        boxes,
        key,
        poses: Object.fromEntries(poses.map((p) => [p, unitBoxes(unit!, ramps, o, p)])),
        ...own,
      }
    : { boxes, key, ...own };
}
