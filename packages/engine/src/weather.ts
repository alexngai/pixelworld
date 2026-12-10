import {
  INDEX_SILHOUETTE,
  SHADES,
  WEATHERS,
  buildPalette,
  oklab,
  paletteIndex,
  parseHex,
  type Palette,
  type StylePack,
  type WeatherConditions,
  type WeatherStyle,
} from "@pixelworlds/style";
import { MAX_BOLT_POINTS } from "./runtime";
import type { FrameInfo, Layer, LayerContext, ScreenPass, WeatherPassFrame } from "./types";

/**
 * Weather (D-245), an atmosphere layer: the light the world is seen in (a grade of the palette, as night's), what falls
 * (rain, snow, dust), what it leaves on the ground (lying snow, damp patches) and lightning, all in the palette, drawn by the
 * compositor's weather pass. A weather is a set of conditions (`WEATHERS`, or a pack's own); held at one, or the world's
 * climate (`atmosphere.weather`): a spell of each in turn, picked by weight from the clock, so two views agree.
 *
 * Its clouds are one field (`clouds`, `cloudField`) everything shares: the rain and snow fall under them, they shade the
 * ground, lightning strikes from the thickest, and whoever draws the clouds themselves (the viewer's splats) grows them
 * from it, in the palette's colours (`cloudColours`).
 */

type Rgb = readonly [number, number, number];

/** A weather's conditions, the tint as rgb (0–255). */
export interface WeatherState extends Omit<WeatherConditions, "tint"> {
  tint: Rgb;
}

/** How the palette is lit: as night's (`NightStyle`), saturation then a per-channel multiply and add (0–255). */
export interface WeatherGrade {
  saturation: number;
  multiply: readonly [number, number, number];
  add: readonly [number, number, number];
}

/** A lightning strike: where (cells, steps) and how long ago (seconds). */
export interface Strike {
  x: number;
  y: number;
  h: number;
  age: number;
}

/** The climate of a world whose pack names none: fair, mostly. */
export const DEFAULT_CLIMATE: WeatherStyle = { weathers: { clear: 2, fair: 3, cloudy: 2, overcast: 1, drizzle: 1 } };

const SPELL_SECONDS = 240;
const CHANGE_SECONDS = 30;
/** Seconds a strike may come in: at most one each. */
const LIGHTNING_SLOT = 1.5;
/** Redraws a second while something falls, while the weather turns, and while lightning flashes (every frame). */
const FALL_FPS = 24;
const TURN_FPS = 8;
/** Art px a second what falls drifts per m/s of wind. */
const DRIFT_PX = 6;

function hash(...n: number[]): number {
  let h = 0x9e3779b9;
  for (const v of n) {
    h = Math.imul(h ^ (v | 0), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function toState(c: WeatherConditions): WeatherState {
  return { ...c, wind: { ...c.wind }, tint: parseHex(c.tint) };
}

/** The conditions of a weather by name: every pack's, or one of the climate's own; unknown names are fair. */
export function weatherConditions(name: string, climate?: WeatherStyle): WeatherState {
  const own = climate?.custom?.[name];
  if (own) {
    const { like, ...rest } = own;
    return toState({ ...WEATHERS[like ?? "fair"], ...rest });
  }
  return toState(WEATHERS[name as keyof typeof WEATHERS] ?? WEATHERS.fair);
}

/** Part way from one weather to another: `t` for the sky and what falls, `ground` for lying snow and wet. */
export function mixWeather(a: WeatherState, b: WeatherState, t: number, ground = t): WeatherState {
  const turn = ((((b.wind.toward - a.wind.toward) % 360) + 540) % 360) - 180;
  return {
    cover: lerp(a.cover, b.cover, t),
    towers: lerp(a.towers, b.towers, t),
    gloom: lerp(a.gloom, b.gloom, t),
    haze: lerp(a.haze, b.haze, t),
    tint: [0, 1, 2].map((k) => lerp(a.tint[k]!, b.tint[k]!, t)) as unknown as WeatherState["tint"],
    rain: lerp(a.rain, b.rain, t),
    snow: lerp(a.snow, b.snow, t),
    dust: lerp(a.dust, b.dust, t),
    wind: { toward: (a.wind.toward + turn * t + 360) % 360, speed: lerp(a.wind.speed, b.wind.speed, t) },
    lightning: lerp(a.lightning, b.lightning, t),
    wet: lerp(a.wet, b.wet, ground),
    snowCover: lerp(a.snowCover, b.snowCover, ground),
  };
}

/** The climate's weather in a spell (its index from the clock's start), picked by weight. */
export function climateWeather(climate: WeatherStyle, spell: number, seed = 0): string {
  const entries = Object.entries(climate.weathers);
  let r = hash(seed, spell, 7) * entries.reduce((s, [, w]) => s + w, 0);
  for (const [name, w] of entries) if ((r -= w) < 0) return name;
  return entries[entries.length - 1]![0];
}

/** The climate at a time (seconds): its spell's weather, turned to from the last over the spell's start. */
export function climateAt(climate: WeatherStyle, time: number, seed = 0): { name: string; state: WeatherState } {
  const spell = climate.spellSeconds ?? SPELL_SECONDS;
  const change = Math.min(climate.changeSeconds ?? CHANGE_SECONDS, spell);
  const n = Math.floor(time / spell);
  const into = time - n * spell;
  const name = climateWeather(climate, n, seed);
  const before = weatherConditions(climateWeather(climate, n - 1, seed), climate);
  const now = weatherConditions(name, climate);
  return { name, state: mixWeather(before, now, smooth(into / Math.max(change, 1e-6)), smooth(into / Math.max(Math.min(3 * change, spell), 1e-6))) };
}

/** The grade a weather lights the palette with (null: as it is). Gloom and haze are half as strong by night; a flash lights everything. */
export function weatherGrade(w: WeatherState, night: boolean, flash = 0): WeatherGrade | null {
  const k = night ? 0.5 : 1;
  const gloom = w.gloom * k;
  const haze = 0.5 * w.haze * k;
  if (gloom < 0.005 && haze < 0.005 && w.wet < 0.01 && flash < 0.01) return null;
  const dim = (1 - 0.45 * gloom) * (1 - haze) * (1 - 0.1 * w.wet);
  return {
    saturation: Math.max(0, (1 - 0.45 * gloom - 0.6 * haze) * (1 + 0.15 * w.wet)),
    multiply: [dim, dim * (1 - 0.03 * gloom), dim * (1 + 0.06 * gloom)],
    // a flash shows more by night, against the dark
    add: [0, 1, 2].map((c) => w.tint[c]! * haze + [60, 64, 76][c]! * flash * (night ? 1 : 0.5)) as unknown as WeatherGrade["add"],
  };
}

/** A colour (0–255) lit by a grade. */
export function gradeColour(rgb: Rgb, grade: WeatherGrade): [number, number, number] {
  const l = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return [0, 1, 2].map((c) => {
    const s = l + (rgb[c]! - l) * grade.saturation;
    return Math.round(Math.min(255, Math.max(0, s * grade.multiply[c]! + grade.add[c]!)));
  }) as [number, number, number];
}

/** A palette lit by a grade: the indices in `keep` (glowing by night) and the silhouette as they are. */
export function gradePalette(rgba: Uint8Array, grade: WeatherGrade, keep: ReadonlySet<number> = new Set()): Uint8Array {
  const out = rgba.slice();
  for (let i = 0; i < 256; i++) {
    if (i === INDEX_SILHOUETTE || keep.has(i)) continue;
    out.set(gradeColour([rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!], grade), i * 4);
  }
  return out;
}

/**
 * Per palette index, what weather turns it to (the pass's `remap`: snowed, damp, streaked, in a cloud's shadow; 0 leaves
 * it), and the flakes', the dust's and the bolt's indices. Snow is the pack's `snow` ramp (`snowRamp`), else its
 * whitest, a shade lighter than what it lies on; damp and shadow are a shade darker; rain streaks a shade lighter; the
 * outline is kept. Water takes no snow and doesn't dampen; ramps that glow by night take none of it. By night the bolt
 * is the night palette's whitest (`night`, null for a pack without one).
 */
export function weatherInks(
  style: StylePack,
  palette: Palette,
  dustTint = WEATHERS.dust.tint,
): { remap: Uint8Array; ink: [number, number, number]; nightBolt: number; snowRamp: number; night: Uint8Array | null } {
  const glowing = new Set(Object.keys(style.night?.emissive ?? {}));
  const ramps = [...palette.rampIds].filter(([name]) => !glowing.has(name)).map(([, id]) => id);
  const labIn = (rgba: Uint8Array, i: number) => oklab(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
  const lab = (i: number) => labIn(palette.rgba, i);
  const nearest = (score: (i: number) => number, shades: readonly number[], among = ramps) => {
    let best = -1;
    let bestScore = Infinity;
    for (const id of among)
      for (const s of shades) {
        const i = paletteIndex(id, s);
        const v = score(i);
        if (v < bestScore) [best, bestScore] = [i, v];
      }
    return best;
  };
  // the whitest: light and grey
  const whiteIn = (rgba: Uint8Array) => (i: number) => {
    const [L, a, b] = labIn(rgba, i);
    return 1 - L + 2 * Math.hypot(a, b);
  };
  const white = whiteIn(palette.rgba);
  const snowRamp = palette.rampIds.get("snow") ?? (nearest(white, [4]) - 1 - 4) / SHADES;
  const water = palette.rampIds.get("water");
  const remap = new Uint8Array(256 * 4);
  for (const id of ramps)
    for (let s = 1; s < SHADES; s++) {
      const i = paletteIndex(id, s);
      const up = Math.min(SHADES - 1, s + 1);
      if (id !== water) {
        remap[i] = paletteIndex(snowRamp, up);
        if (s > 1) remap[256 + i] = paletteIndex(id, s - 1);
      }
      if (up !== s) remap[512 + i] = paletteIndex(id, up);
      if (s > 1) remap[768 + i] = paletteIndex(id, s - 1);
    }
  const [dl, da, db] = oklab(...parseHex(dustTint));
  const dust = nearest(
    (i) => {
      const [L, a, b] = lab(i);
      return Math.hypot(L - dl, a - da, b - db);
    },
    [2, 3, 4, 5],
  );
  const flake = paletteIndex(snowRamp, SHADES - 1);
  const night = style.night ? buildPalette(style, "night").rgba : null;
  const nightBolt = night ? nearest(whiteIn(night), [SHADES - 1], [...palette.rampIds.values()]) : flake;
  return { remap, ink: [flake, dust, flake], nightBolt, snowRamp, night };
}

/** A bolt from its top down to where it strikes (art px), jagged, with two branches: the pass's `bolt`. */
export function boltPoints(top: readonly [number, number], foot: readonly [number, number], seed: number): Float32Array {
  const out: number[] = [];
  const len = foot[1] - top[1];
  const main = 12;
  const xs: number[] = [];
  for (let i = 0; i < main; i++) {
    const t = i / (main - 1);
    const jag = i === 0 || i === main - 1 ? 0 : (hash(seed, i, 1) - 0.5) * len * 0.12;
    xs.push(lerp(top[0], foot[0], t) + jag);
    out.push(xs[i]!, lerp(top[1], foot[1], t));
  }
  for (let b = 0; b < 2; b++) {
    const from = 3 + Math.floor(hash(seed, b, 2) * 5);
    const dir = hash(seed, b, 3) < 0.5 ? -1 : 1;
    let [x, y] = [out[from * 2]!, out[from * 2 + 1]!];
    out.push(-1e9, 0, x, y);
    for (let i = 0; i < 4; i++) {
      x += dir * len * (0.03 + 0.04 * hash(seed, b, i, 4));
      y += len * (0.04 + 0.03 * hash(seed, b, i, 5));
      out.push(x, y);
    }
  }
  return new Float32Array(out.slice(0, MAX_BOLT_POINTS * 2));
}

/** How bright lightning's flash is, `age` seconds after it struck: two pulses and a fade. */
export function flashAt(age: number): number {
  if (age < 0 || age > 0.7) return 0;
  if (age < 0.07) return 1;
  if (age < 0.13) return 0.25;
  if (age < 0.2) return 0.75;
  return 0.75 * (1 - (age - 0.2) / 0.5);
}

// ---------------------------------------------------------------- clouds

/** The most of the view the clouds cover, whatever the weather: the world stays readable (the palette's grade dims it). */
const MAX_COVER = 0.5;
/** Render units a second the clouds drift per m/s of wind. */
const CLOUD_DRIFT = 0.058;
/** How fast the field changes shape (feature sizes a second). */
const EVOLVE = 0.006;
/**
 * The climate's drift is summed from the start of the last of so many spells (≈ 68 hours at the default spell), so it
 * jumps once in that long. ponytail: carry the sum across if a clock is ever kept running for days.
 */
const DRIFT_SPELLS = 1024;

/**
 * A weather's clouds, as everything that draws them shares them: the splats' shapes, the rain under them, their
 * shadows, where lightning strikes. Lengths are render units (a cell is `renderScale`); places are the world's (cells ×
 * renderScale), whichever way the view turns.
 */
export interface CloudSky {
  /** The share of the sky under cloud, 0–1: at most a half, less as towers build (they hide more of what's behind). */
  cover: number;
  /** How tall they build, 0–1 (storm towers). */
  towers: number;
  /** The field's feature size: a cloud is about this across. */
  size: number;
  /** The cloud base over the ground. */
  base: number;
  /** How far the wind has carried the field, toward +x and +y. */
  drift: readonly [number, number];
  /** Seconds of the weather's clock: the field changes shape as it goes. */
  time: number;
  /** The field's value at a cloud's edge (`cloudField`). */
  threshold: number;
  /** How dark their shadows are, 0–1: less under a closed sky, its light diffuse. */
  shadow: number;
}

/** Render units a second a weather's wind carries the clouds, toward +x and +y. */
export function cloudWind(w: WeatherState): [number, number] {
  const b = (w.wind.toward * Math.PI) / 180;
  const s = CLOUD_DRIFT * w.wind.speed;
  return [Math.sin(b) * s, -Math.cos(b) * s];
}

/** A weather's clouds, carried `drift` by the wind, at a time of its clock. */
export function cloudSky(w: WeatherState, drift: readonly [number, number], time: number): CloudSky {
  const cover = Math.min(w.cover, MAX_COVER - 0.15 * w.towers);
  const flat = smooth((w.cover - 0.6) / 0.25) * (1 - w.towers);
  return {
    cover,
    towers: w.towers,
    size: 6 + 3 * w.cover + 4 * w.towers,
    base: lerp(11, 7, w.towers),
    drift,
    time,
    threshold: 0.5 + 0.55 * (0.5 - cover),
    shadow: lerp(0.5, 0.2, flat) + 0.1 * w.towers,
  };
}

/** A number in [0, 1) for a lattice cell and a channel: the weather pass's `cloudHash`, bit for bit. */
function cloudHash(i: number, j: number, k: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1). */
function cloudNoise(x: number, y: number, k: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const sx = smooth(x - i);
  const sy = smooth(y - j);
  const a = lerp(cloudHash(i, j, k), cloudHash(i + 1, j, k), sx);
  return a + sy * (lerp(cloudHash(i, j + 1, k), cloudHash(i + 1, j + 1, k), sx) - a);
}

/**
 * The cloud field at a place (render units, the world's): three octaves of noise, warped by noise that itself changes,
 * in the wind's frame, so clouds bulge, split and merge as they go. About 0.5 on average, 0.2–0.8 nearly everywhere: cloud
 * where it's over the sky's `threshold`. `low`, the first octave alone, shapes their tops, so they swell smoothly rather
 * than with every ragged edge. The weather pass works out the same field.
 */
export function cloudField(sky: CloudSky, u: number, v: number): { value: number; low: number } {
  const x = (u - sky.drift[0]) / sky.size;
  const y = (v - sky.drift[1]) / sky.size;
  const e = sky.time * EVOLVE;
  const px = x + 1.2 * (cloudNoise(0.6 * x + e, 0.6 * y, 40) - 0.5);
  const py = y + 1.2 * (cloudNoise(0.6 * x + 7.3, 0.6 * y - e, 41) - 0.5);
  const low = cloudNoise(px, py, 42);
  return { value: 0.55 * low + 0.3 * cloudNoise(2.1 * px + 3.1, 2.1 * py + 1.7, 43) + 0.15 * cloudNoise(4.3 * px + 9.2, 4.3 * py + 5.5, 44), low };
}

export interface WeatherLayerOptions {
  /** Start switched on (default true). */
  enabled?: boolean;
  /** A weather to hold (`WEATHERS`, or one of the pack's own), or "climate" (default): the pack's, else `DEFAULT_CLIMATE`. */
  weather?: string;
  /** The weather's clock at the start (seconds of play). */
  time?: number;
  /** Hold everything still. */
  paused?: boolean;
  /** Picks the climate's spells and the lightning (default 0): views with the same seed and clock agree. */
  seed?: number;
}

export class WeatherLayer implements Layer {
  readonly id = "weather";
  readonly label = "Weather";
  private on: boolean;
  private hold: boolean;
  private clock: number;
  private chosen: string;
  private seed: number;
  private ctx: LayerContext | null = null;
  private climate: WeatherStyle = DEFAULT_CLIMATE;
  private inks: ReturnType<typeof weatherInks> | null = null;
  private day: Uint8Array | null = null;
  /** The first of the style's ramps that glow by night: the city's light on the clouds. */
  private glowRamp: number | null = null;
  /** How far the clouds had drifted besides what the clock gives, when the weather was last chosen: so they don't jump. */
  private driftOffset: readonly [number, number] = [0, 0];
  /** The climate's drift summed over whole spells: from one, up to another. */
  private driftSum = { from: NaN, to: 0, x: 0, y: 0 };
  /** Turning from a weather to what's chosen: from what, since when, over how long. */
  private turn: { from: WeatherState; at: number; over: number } | null = null;
  private lastStrike: { slot: number; at: number; x: number; y: number; h: number } | null = null;
  private seen = "";

  constructor(opts: WeatherLayerOptions = {}) {
    this.on = opts.enabled ?? true;
    this.clock = opts.time ?? 0;
    this.hold = opts.paused ?? false;
    this.chosen = opts.weather ?? "climate";
    this.seed = opts.seed ?? 0;
  }

  get enabled(): boolean {
    return this.on;
  }

  setEnabled(on: boolean): void {
    this.on = on;
    this.ctx?.invalidate();
  }

  /** What was chosen: a weather's name, or "climate". */
  get weather(): string {
    return this.chosen;
  }

  /** The weather now: what's held, or the climate's spell. */
  get current(): string {
    return this.chosen === "climate" ? climateAt(this.climate, this.clock, this.seed).name : this.chosen;
  }

  /** The weathers there are to choose: every pack's and this one's own. */
  get weathers(): string[] {
    return [...Object.keys(WEATHERS), ...Object.keys(this.climate.custom ?? {})];
  }

  get time(): number {
    return this.clock;
  }

  /** The conditions now, mid-turn included. */
  get state(): WeatherState {
    const target = this.chosen === "climate" ? climateAt(this.climate, this.clock, this.seed).state : weatherConditions(this.chosen, this.climate);
    const turn = this.turn;
    if (!turn) return target;
    const t = (this.clock - turn.at) / Math.max(turn.over, 1e-6);
    if (t >= 3) this.turn = null;
    return mixWeather(turn.from, target, smooth(t), smooth(t / 3));
  }

  /** The last lightning strike while it flashes, or null. */
  get strike(): Strike | null {
    const s = this.lastStrike;
    const age = s ? this.clock - s.at : Infinity;
    return s && age >= 0 && age <= 0.7 ? { x: s.x, y: s.y, h: s.h, age } : null;
  }

  /** How bright lightning lights everything now, 0–1. */
  get flash(): number {
    const s = this.strike;
    return s ? flashAt(s.age) : 0;
  }

  /** The clouds now: what the splats draw, the rain falls under and shades the ground. */
  get clouds(): CloudSky {
    return cloudSky(this.state, this.drift, this.clock);
  }

  /**
   * How far the wind has carried the clouds (render units, toward +x and +y), from the clock: views with the same
   * clock, weather and seed agree.
   */
  get drift(): [number, number] {
    const [x, y] = this.clockDrift();
    return [this.driftOffset[0] + x, this.driftOffset[1] + y];
  }

  /** The drift the clock gives as the wind blows: a held weather's wind × the clock; the climate's spells', each turned to over its change. */
  private clockDrift(): [number, number] {
    const c = this.climate;
    if (this.chosen !== "climate") {
      const [x, y] = cloudWind(weatherConditions(this.chosen, c));
      return [x * this.clock, y * this.clock];
    }
    const spell = c.spellSeconds ?? SPELL_SECONDS;
    const change = Math.min(c.changeSeconds ?? CHANGE_SECONDS, spell);
    const wind = (n: number) => cloudWind(weatherConditions(climateWeather(c, n, this.seed), c));
    // a spell's drift over its first `t` seconds: its wind turned to from the last's (smoothstep, whose integral is x³ − x⁴/2)
    const over = (n: number, t: number): [number, number] => {
      const [a, b] = [wind(n - 1), wind(n)];
      const x = Math.min(1, t / Math.max(change, 1e-6));
      const into = change * (x ** 3 - x ** 4 / 2);
      const was = change * x - into;
      const after = Math.max(0, t - change);
      return [a[0] * was + b[0] * (into + after), a[1] * was + b[1] * (into + after)];
    };
    const n = Math.floor(this.clock / spell);
    const from = n - (((n % DRIFT_SPELLS) + DRIFT_SPELLS) % DRIFT_SPELLS);
    const s = this.driftSum;
    if (s.from !== from || s.to > n) Object.assign(s, { from, to: from, x: 0, y: 0 });
    for (; s.to < n; s.to++) {
      const [x, y] = over(s.to, spell);
      s.x += x;
      s.y += y;
    }
    const [x, y] = over(n, this.clock - n * spell);
    return [s.x + x, s.y + y];
  }

  /**
   * The colours (0–255) of what's drawn in the sky, from the palette, lit as the weather lights it; by night the night
   * palette's. The clouds' from its whitest ramp (the pack's snow): their sunlit tops (`lit`), greyer in the gloom, and
   * the undersides of the thickest (`shade`), darker as storm towers build. The dust's, as its grains are drawn. By
   * night, what the city's lights cast up on them (`glow`: the first of the style's ramps that glow, null without one).
   * A flash isn't in them (whoever draws them lights them as they like): the bolt shows against them.
   */
  cloudColours(night: boolean): { lit: Rgb; shade: Rgb; dust: Rgb; glow: Rgb | null } {
    const s = this.state;
    const rgba = (night ? this.inks?.night : null) ?? this.day;
    if (!rgba || !this.inks) return { lit: [255, 255, 255], shade: [150, 160, 190], dust: parseHex(WEATHERS.dust.tint), glow: null };
    const rgb = (i: number): Rgb => [rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!];
    const at = (shade: number) => rgb(paletteIndex(this.inks!.snowRamp, shade));
    const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    const lit = mix(at(SHADES - 1), at(SHADES - 2), clamp(2 * s.gloom) * (1 - 0.5 * s.towers));
    const shade = mix(at(3), at(1), s.towers * clamp(s.gloom / 0.4));
    const dust = rgb(this.inks.ink[1]);
    const glow = night && this.glowRamp !== null ? rgb(paletteIndex(this.glowRamp, SHADES - 2)) : null;
    const grade = weatherGrade(s, night);
    return grade ? { lit: gradeColour(lit, grade), shade: gradeColour(shade, grade), dust: gradeColour(dust, grade), glow } : { lit, shade, dust, glow };
  }

  /**
   * Choose a weather (or "climate"), turning to it over `over` seconds (default: at once; lying snow and wet ground
   * take three times as long); hold everything, or set the clock.
   */
  set(opts: { weather?: string; over?: number; paused?: boolean; time?: number }): void {
    if (opts.weather !== undefined && opts.weather !== this.chosen) {
      if (opts.over) this.turn = { from: this.state, at: this.clock, over: opts.over };
      else this.turn = null;
      // the clouds carry on from where they are, in the new weather's wind
      const [x, y] = this.drift;
      this.chosen = opts.weather;
      const [cx, cy] = this.clockDrift();
      this.driftOffset = [x - cx, y - cy];
    }
    if (opts.paused !== undefined) this.hold = opts.paused;
    if (opts.time !== undefined) this.clock = opts.time;
    this.ctx?.invalidate();
  }

  async init(ctx: LayerContext): Promise<boolean> {
    const w = ctx.view.world;
    this.climate = w.style.atmosphere?.weather ?? DEFAULT_CLIMATE;
    this.inks = weatherInks(w.style, w.palette);
    this.day = w.palette.rgba;
    const glowing = Object.keys(w.style.night?.emissive ?? {})[0];
    this.glowRamp = (glowing === undefined ? undefined : w.palette.rampIds.get(glowing)) ?? null;
    this.driftSum.from = NaN;
    this.ctx = ctx;
    return true;
  }

  /** The strike in the clock's lightning slot or the one before, if one has come. */
  private strikeSlot(rate: number): { slot: number; at: number } | null {
    const now = Math.floor(this.clock / LIGHTNING_SLOT);
    for (let slot = now; slot >= now - 1; slot--) {
      if (hash(this.seed, slot, 11) >= (rate * LIGHTNING_SLOT) / 60) continue;
      const at = (slot + hash(this.seed, slot, 12)) * LIGHTNING_SLOT;
      if (at <= this.clock) return { slot, at };
    }
    return null;
  }

  update(dt: number): boolean {
    if (this.hold || !this.on) return false;
    const before = this.clock;
    this.clock += dt;
    const s = this.state;
    const hit = s.lightning > 0 ? this.strikeSlot(s.lightning) : null;
    if (this.flash > 0 || (hit && hit.at > before)) return true;
    const changed = (fps: number) => Math.floor(this.clock * fps) !== Math.floor(before * fps);
    if (s.rain + s.snow + s.dust > 0.01) return changed(FALL_FPS);
    // the clouds' shadows drift
    if (s.cover > 0.02 && s.wind.speed > 0) return changed(TURN_FPS);
    const key = JSON.stringify(s);
    if (key !== this.seen) {
      this.seen = key;
      return changed(TURN_FPS);
    }
    return false;
  }

  screenPass(frame: FrameInfo): Extract<ScreenPass, { type: "weather" }> | null {
    if (!this.on || !this.inks || !this.ctx) return null;
    const s = this.state;
    const sky = cloudSky(s, this.drift, this.clock);
    const rs = frame.renderScale;
    // lightning: where a strike in view lands, under the thickest cloud of a few places round the focus, picked when it
    // comes and kept while it flashes
    const hit = s.lightning > 0 ? this.strikeSlot(s.lightning) : null;
    if (hit && hit.slot !== this.lastStrike?.slot) {
      const f = frame.focus;
      const o = frame.project(f.x, f.y, f.h);
      const e = frame.project(f.x + 1, f.y, f.h);
      const reach = (0.35 * frame.view.width) / Math.max(Math.hypot(e.sx - o.sx, e.sy - o.sy), 1e-6);
      let [x, y, thickest] = [f.x, f.y, -Infinity];
      for (let c = 0; c < 8; c++) {
        const cx = f.x + (hash(this.seed, hit.slot, 13, c) - 0.5) * 2 * reach;
        const cy = f.y + (hash(this.seed, hit.slot, 14, c) - 0.5) * 2 * reach;
        const v = cloudField(sky, cx * rs, cy * rs).value;
        if (v > thickest) [x, y, thickest] = [cx, cy, v];
      }
      const q = this.ctx.view.query;
      this.lastStrike = { ...hit, x, y, h: q.heightAt(x, y) ?? q.coarseHeightAt(x, y)?.hi ?? f.h };
    }
    const strike = this.strike;
    const flash = strike ? flashAt(strike.age) : 0;
    let bolt: Float32Array | null = null;
    if (strike && flash >= 0.75 && frame.isDrawn(strike.x, strike.y)) {
      // from the cloud base down
      const foot = frame.project(strike.x, strike.y, strike.h);
      const top = Math.max(frame.view.top - 4, frame.project(strike.x, strike.y, strike.h + sky.base / rs).sy);
      if (foot.sy > top + 8) bolt = boltPoints([foot.sx + (hash(this.seed, this.lastStrike!.slot, 15) - 0.5) * 0.25 * (foot.sy - top), top], [foot.sx, foot.sy], this.lastStrike!.slot);
    }
    // the wind across the screen: the way it blows, as the view lays the world out
    const f = frame.focus;
    const bearing = (s.wind.toward * Math.PI) / 180;
    const a = frame.project(f.x, f.y, f.h);
    const b = frame.project(f.x + Math.sin(bearing), f.y - Math.cos(bearing), f.h);
    const d = Math.hypot(b.sx - a.sx, b.sy - a.sy) || 1;
    const drift = s.wind.speed * DRIFT_PX;
    // their shadows by day, where they're crisp: a closed sky's light is diffuse
    const shadows = !frame.night && sky.shadow >= 0.3 && sky.cover > 0.02;
    const falling = s.rain + s.snow + s.dust > 0.01 || s.wet > 0.01 || s.snowCover > 0.01 || bolt !== null || shadows;
    const pass: WeatherPassFrame | null = falling
      ? {
          time: this.clock,
          rain: s.rain,
          snow: s.snow,
          dust: s.dust,
          wind: [((b.sx - a.sx) / d) * drift, ((b.sy - a.sy) / d) * drift],
          snowCover: s.snowCover,
          wet: s.wet,
          remap: this.inks.remap,
          ink: frame.night ? [this.inks.ink[0], this.inks.ink[1], this.inks.nightBolt] : this.inks.ink,
          bolt,
          clouds: {
            size: sky.size,
            drift: sky.drift,
            threshold: sky.threshold,
            change: sky.time * EVOLVE,
            // what falls clear of them: most of it from a closed sky's rain, little from a storm's showers
            clear: lerp(0.75, 0.1, s.towers),
            shadow: shadows ? sky.base : 0,
          },
        }
      : null;
    return { type: "weather", frame: pass, grade: weatherGrade(s, frame.night, flash) };
  }

  serialize(): { enabled: boolean; paused: boolean; time: number; weather: string } {
    return { enabled: this.on, paused: this.hold, time: this.clock, weather: this.chosen };
  }

  restore(state: unknown): void {
    const s = state as { enabled?: boolean; paused?: boolean; time?: number; weather?: string };
    if (s.enabled !== undefined) this.on = s.enabled;
    if (s.paused !== undefined) this.hold = s.paused;
    if (s.time !== undefined) this.clock = s.time;
    if (s.weather !== undefined) this.chosen = s.weather;
    this.turn = null;
    this.driftOffset = [0, 0];
    this.ctx?.invalidate();
  }

  dispose(): void {
    this.ctx = null;
  }
}

/** Weather over the world (D-245): one held, or the pack's climate. */
export function weatherLayer(opts: WeatherLayerOptions = {}): WeatherLayer {
  return new WeatherLayer(opts);
}
