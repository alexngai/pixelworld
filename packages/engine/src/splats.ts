/**
 * The weather in Gaussian splats (D-245), drawn with pixelsplat: `pixelworld/splats`. Not in the engine's index, so
 * only an app that imports it needs pixelsplat (an optional peer dependency).
 */
import { framebuffer, rgba8Texture, type GL } from "@pixelworlds/bake";
import { projectionInverse, unprojectView } from "@pixelworlds/grid";
import type { HybridOverlayRenderer } from "pixelsplat/renderer";
import type { FrameInfo, Layer, LayerContext, OverlayPassContext, WorldQuery } from "./types";
import { cloudField, cloudWind, flashAt, type CloudSky, type Strike, type WeatherLayer, type WeatherState } from "./weather";

type Rgb = readonly [number, number, number];
type Colours = ReturnType<WeatherLayer["cloudColours"]>;
/** The world's places a view shows (render units): u from, to, v from, to. */
type Bounds = readonly [number, number, number, number];

/** How a weather's clouds look as splats. Lengths are render units (a cell is `renderScale`). */
interface Look {
  /** How much higher than its base the thickest cores stand. */
  tower: number;
  /** A puff's height over its width (1 round billows, less flat sheets). */
  round: number;
  /** How solid a puff is at its core, at most 1 (pixelsplat's volumes are premultiplied in 8 bits: more washes them white). */
  opacity: number;
  /** The puffs' spacing and size, as a multiple of the finest (bigger, fewer puffs for heavy cloud). */
  puff: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number) => {
  const s = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return s * s * (3 - 2 * s);
};
const mix = (a: Rgb, b: Rgb, s: number): Rgb => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
/** A colour 0–255 as 0–1. */
const scale = (c: Rgb): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];

/** Towering cumulus as `towers` builds, low broad cloud as the sky closes without them. */
function lookFor(w: WeatherState): Look {
  const flat = smooth(0.6, 0.85, w.cover) * (1 - w.towers);
  return {
    tower: lerp(2, 10, w.towers) * (1 - 0.6 * flat),
    round: lerp(0.7, 0.9, w.towers) - 0.2 * flat,
    opacity: w.cover < 0.15 ? 0.75 : 1,
    puff: 1 + 0.5 * clamp01((Math.max(w.cover, w.towers) - 0.4) / 0.5),
  };
}

/** Options for {@link splatLayer}. */
export interface SplatLayerOptions {
  /** On from the start (default false: pixelsplat loads the first time the layer is turned on). */
  enabled?: boolean;
  /** The weather to draw; nothing without it, or while it's off. */
  weather?: WeatherLayer | null;
}

/**
 * The weather in Gaussian splats over the world (pixelsplat's `HybridOverlayRenderer`, docs/pixelsplat.md), drawn into
 * the composed frame by its depth (over the night glow, D-244):
 *
 * - the clouds (D-245), grown from the weather's cloud field, so they're where its rain falls and its shadows lie, in
 *   its palette's colours; lightning lights their undersides, and by night the city's lights do. Up close the view is
 *   under them: they thin as it zooms in, with a clearing round the middle, and are gone from 4×;
 * - rain shafts under the cores of towering cloud, leaning downwind;
 * - fog banks lying on the ground in mist (haze without dust), drifting with the wind;
 * - in a dust storm, walls of dust coming with the wind, a pall behind each.
 *
 * Nothing while the weather is off. pixelsplat loads the first time the layer is on. Add it after the weather layer:
 *
 * ```ts
 * const weather = weatherLayer();
 * await createWorldView({ canvas, worldUrl, style, layers: [weather, splatLayer({ enabled: true, weather })] });
 * ```
 */
export function splatLayer(opts: SplatLayerOptions = {}): Layer {
  let enabled = opts.enabled ?? false;
  const weather = opts.weather ?? null;
  let ctx: LayerContext | null = null;
  let mod: typeof import("pixelsplat/renderer") | null = null;
  // two passes, each with its own edge: what's see-through (fog, dust, rain shafts), then the solid clouds over it
  let soft: HybridOverlayRenderer | null = null;
  let solid: HybridOverlayRenderer | null = null;
  /** The frame with the see-through weather over it, for the clouds' pass to draw on. */
  let between: { gl: GL; tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number } | null = null;
  const release = () => {
    if (!between) return;
    between.gl.deleteFramebuffer(between.fb);
    between.gl.deleteTexture(between.tex);
    between = null;
  };
  const load = () =>
    void import("pixelsplat/renderer").then(
      (m) => {
        mod = m;
        ctx?.invalidate();
      },
      (e: unknown) => console.error("pixelsplat:", e),
    );
  return {
    id: "splats",
    label: "Gaussian splats",
    get enabled() {
      return enabled;
    },
    setEnabled(on) {
      enabled = on;
      if (on && !mod) load();
      ctx?.invalidate();
    },
    init(c) {
      ctx = c;
      if (enabled) load();
      return true;
    },
    update() {
      return enabled && !!mod && !!weather?.enabled;
    },
    screenPass(frame) {
      if (!enabled || !mod || !weather?.enabled) return null;
      const { HybridOverlayRenderer } = mod;
      const sky = weather.clouds;
      const state = weather.state;
      const colours = weather.cloudColours(frame.night);
      const strike = weather.strike;
      return {
        type: "overlay",
        draw(pass) {
          const gl = pass.gl;
          soft ??= new HybridOverlayRenderer(gl);
          solid ??= new HybridOverlayRenderer(gl);
          soft.beginFrame();
          solid.beginFrame();
          const seeThrough = ctx ? emit(solid, soft, frame, pass, sky, state, colours, ctx.view.query, strike) : 0;
          const P = pass.projection;
          const target = {
            frameTex: pass.frameTex,
            colorTex: pass.colorTex,
            paletteTex: pass.paletteTex,
            lutRow: pass.lutRow,
            entityRow: pass.entityRow,
            width: pass.width,
            height: pass.height,
            origin: pass.origin,
            zoom: pass.zoom,
            depthRange: pass.depthRange,
            projX: P.x,
            projY: P.y,
            invProj: projectionInverse(P),
          };
          const common = {
            night: pass.night,
            bayerQuantize: true,
            // at full resolution while a bolt shows: it's nearer than everything, and a half-res texel would average it away
            halfResVol: !(strike && flashAt(strike.age) >= 0.75),
            outputWidth: pass.width,
            outputHeight: pass.height,
          };
          if (seeThrough > 0) {
            if (!between || between.gl !== gl || between.w !== pass.width || between.h !== pass.height) {
              release();
              const tex = rgba8Texture(gl, pass.width, pass.height);
              between = { gl, tex, fb: framebuffer(gl, tex, null), w: pass.width, h: pass.height };
            }
            // see-through as their opacity sums (pixelsplat's own edge)
            soft.renderComposedIsometric(target, { ...common, outputFramebuffer: between.fb });
            target.colorTex = between.tex;
          }
          solid.renderComposedIsometric(target, {
            ...common,
            // the puffs drawn as one solid shape with a crisp outline (their opacity summed: none below 0.4, all past 0.46)
            volumeEdge: { edge: [0.4, 0.46], max: 1 },
            outputFramebuffer: pass.outputFb,
          });
        },
      };
    },
    dispose() {
      soft?.dispose();
      solid?.dispose();
      soft = solid = null;
      release();
      ctx = null;
    },
  };
}

/**
 * Cloud puffs a frame at most: a lattice coarse enough to keep under it. Two splats a puff, and the view holds under
 * half the lattice, at most half of it cloud: under pixelsplat's 4,096 splats.
 */
const MAX_POINTS = 4000;
/** The finest puff lattice (render units), doubled as the view holds more. */
const SPACING = 1.5;
/** The ground things stand on is smoothed on a grid this coarse (render units), so they rise over hills, not steps. */
const GROUND_GRID = 12;
/** How far toward the city's lights by night the clouds' undersides are coloured, at their thickest. */
const CITY_GLOW = 0.6;
/** Fog banks: their lattice (render units) and most points, how deep they lie, how solid a puff is. */
const FOG_SPACING = 2;
const MAX_FOG = 1600;
const FOG_DEPTH = 3;
const FOG_OPACITY = 0.32;
/**
 * A dust storm's walls (render units): one every `DUST_PERIOD` along the wind, `DUST_DEPTH` of dust behind each, as
 * tall as `DUST_HEIGHT` at its front, which is ragged by as much as `DUST_RAGGED`; their lattice and most points.
 */
const DUST_PERIOD = 160;
const DUST_DEPTH = 70;
const DUST_HEIGHT = 14;
const DUST_RAGGED = 30;
const DUST_SPACING = 2.5;
const MAX_DUST = 2400;

/** A hash for the lattice's jitter, in [0, 1). */
function hash(i: number, j: number, k: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A lattice's spacing: `S` (render units), doubled while the bounds would hold more than `most` of its points. */
function spacing(b: Bounds, S: number, most: number): number {
  while (((b[1] - b[0]) / S) * ((b[3] - b[2]) / S) > most) S *= 2;
  return S;
}

/** Each point (render units, the world's) of a lattice `S` apart carried `drift` by the wind over the bounds, jittered so it doesn't show. */
function eachPoint(b: Bounds, drift: readonly [number, number], S: number, k: number, at: (u: number, v: number, i: number, j: number) => void): void {
  const [wu, wv] = drift;
  for (let i = Math.floor((b[0] - wu) / S); i <= Math.ceil((b[1] - wu) / S); i++)
    for (let j = Math.floor((b[2] - wv) / S); j <= Math.ceil((b[3] - wv) / S); j++)
      at((i + 0.15 + 0.7 * hash(i, j, k)) * S + wu, (j + 0.15 + 0.7 * hash(i, j, k + 1)) * S + wv, i, j);
}

/** A height (cells, steps) as render units on a grid fixed in the world, bilinear between: smooth, so what stands on it rises over hills, not steps. */
function smoothed(at: (x: number, y: number) => number, rs: number): (u: number, v: number) => number {
  const corners = new Map<number, number>();
  const corner = (i: number, j: number) => {
    const key = i * 65536 + j;
    let g = corners.get(key);
    if (g === undefined) corners.set(key, (g = at((i * GROUND_GRID) / rs, (j * GROUND_GRID) / rs) * rs));
    return g;
  };
  return (u, v) => {
    const i = Math.floor(u / GROUND_GRID);
    const j = Math.floor(v / GROUND_GRID);
    const a = u / GROUND_GRID - i;
    const b = v / GROUND_GRID - j;
    const g0 = corner(i, j) + a * (corner(i + 1, j) - corner(i, j));
    const g1 = corner(i, j + 1) + a * (corner(i + 1, j + 1) - corner(i, j + 1));
    return g0 + b * (g1 - g0);
  };
}

/** A frame as the weather's splats are laid over it. Lengths are render units; places the world's (cells × renderScale). */
interface Scene {
  frame: FrameInfo;
  rs: number;
  /** Art px a render unit across the screen, and up it; a flat circle's height over its width on screen. */
  art: number;
  tall: number;
  squash: number;
  /** How far the view has zoomed in toward being under the clouds: 0 at 1×, 1 from 4×. */
  near: number;
  /** The places the view shows, standing up to `rise` over them, `pad` art px past its edges (any yaw). */
  bounds(rise: number, pad: number): Bounds;
  /** Whether a splat at a screen point (art px), `r` across, reaching `below` further down, may show. */
  shows(sx: number, sy: number, r: number, below?: number): boolean;
  /** The highest ground or roof round a place (what clouds and dust stand over), and the ground (fog lies on it), smoothed. */
  tops(u: number, v: number): number;
  ground(u: number, v: number): number;
}

/** The weather's splats for a frame: the clouds into `solid`, what's see-through into `soft`; how many went into `soft`. */
function emit(
  solid: HybridOverlayRenderer,
  soft: HybridOverlayRenderer,
  frame: FrameInfo,
  pass: OverlayPassContext,
  sky: CloudSky,
  state: WeatherState,
  colours: Colours,
  query: Pick<WorldQuery, "heightAt" | "coarseHeightAt">,
  strike: Strike | null,
): number {
  const P = pass.projection;
  const rs = frame.renderScale;
  const flash = strike ? flashAt(strike.age) : 0;
  const { x: fx, y: fy, h: fh } = frame.focus;
  const { left, top, width, height } = frame.view;

  // the ground round where lightning strikes
  if (strike && flash > 0) {
    const s = frame.project(strike.x, strike.y, strike.h);
    const [su, sv] = unprojectView(s.sx, s.sy, strike.h * rs, P);
    solid.pushLight(su, sv, strike.h * rs, 30, 40, 4 * flash, false, 0.85, 0.9, 1);
  }

  // the view's corners taken to the focus's height, the bottom further by as high as things stand and half the view
  // again (what stands over lower ground or past the view's foot may reach into it)
  const art = Math.hypot(P.x[0], P.x[1]) / Math.SQRT2;
  const tall = Math.abs(P.y[2]);
  const o = frame.project(fx, fy, fh);
  const ex = frame.project(fx + 1, fy, fh);
  const ey = frame.project(fx, fy + 1, fh);
  const [ax, ay, bx, by] = [ex.sx - o.sx, ex.sy - o.sy, ey.sx - o.sx, ey.sy - o.sy];
  const det = ax * by - bx * ay || 1;
  const scene: Scene = {
    frame,
    rs,
    art,
    tall,
    squash: Math.hypot(P.y[0], P.y[1]) / Math.hypot(P.x[0], P.x[1]),
    near: clamp01((frame.zoom - 1) / 3),
    bounds(rise, pad) {
      const [x0, x1, y0, y1] = [left - pad, left + width + pad, top - pad, top + 1.5 * height + rise * tall + pad];
      const ends = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([sx, sy]) => [
        (fx + (by * (sx! - o.sx) - bx * (sy! - o.sy)) / det) * rs,
        (fy + (ax * (sy! - o.sy) - ay * (sx! - o.sx)) / det) * rs,
      ]);
      const us = ends.map((c) => c[0]!);
      const vs = ends.map((c) => c[1]!);
      return [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    },
    shows: (sx, sy, r, below = 0) => sx >= left - 3 * r && sx <= left + width + 3 * r && sy >= top - 3 * r && sy <= top + height + 3 * r + below,
    // the world's coarse blocks, loaded or not, so a cloud clears the towers and peaks round it
    tops: smoothed((x, y) => query.coarseHeightAt(x, y)?.hi ?? query.heightAt(x, y) ?? fh, rs),
    ground: smoothed((x, y) => query.heightAt(x, y) ?? query.coarseHeightAt(x, y)?.lo ?? fh, rs),
  };
  return clouds(solid, soft, scene, sky, state, colours, flash) + fogBanks(soft, scene, sky, state, colours) + dustWalls(soft, scene, sky, state, colours);
}

/** The clouds, puffs where the field is over the sky's threshold, and the rain shafts under them (into `soft`); how many shafts. */
function clouds(solid: HybridOverlayRenderer, soft: HybridOverlayRenderer, s: Scene, sky: CloudSky, state: WeatherState, colours: Colours, flash: number): number {
  const { frame, rs, art, tall, near } = s;
  // up close the view is under the clouds: thinner as it zooms in (a thinner puff's edge falls inside its neighbours'
  // sum, so a cloud shrinks rather than fades), none from 4×, and a clearing round the middle of the view
  const thin = 1 - near ** 1.5;
  if (thin <= 0) return 0;
  const hole = 0.55 * near;
  const { left, top, width, height } = frame.view;
  const [cx, cy, half] = [left + width / 2, top + height / 2, Math.hypot(width, height) / 2];
  const look = lookFor(state);
  // the lattice in the wind's frame, a puff at each point where the field is over the cover's threshold; coarser as the
  // view holds more
  const b = s.bounds(sky.base + look.tower, sky.size * art);
  const S = spacing(b, SPACING * look.puff, MAX_POINTS);
  // a puff reaches past its point, more the coarser the lattice is beside the field: the threshold rises to make up for it
  // (as much as keeps the drawn clouds' share of the view the field's)
  const threshold = sky.threshold + 0.15 * Math.min(1, S / sky.size);
  // the palette's colours (0–255); lightning lights their undersides (not so much that the bolt is lost against them),
  // and by night the city's lights do
  const lit = scale(colours.lit);
  const shade = mix(scale(colours.shade), lit, 0.6 * flash);
  const glow = colours.glow ? scale(colours.glow) : null;
  // rain shafts under the clouds where towers build (seen under their nearer edges), from most of the points, their
  // foot carried downwind
  const shafts = state.rain * smooth(0.15, 0.6, state.towers);
  const [wu, wv] = cloudWind(state);
  const lean = (Math.min(0.6, state.wind.speed / 20) * sky.base) / (Math.hypot(wu, wv) || 1);
  const rain = mix(shade, lit, 0.65);
  let n = 0;

  eachPoint(b, sky.drift, S, 1, (u, v, i, j) => {
    const f = cloudField(sky, u, v);
    const d = smooth(threshold, threshold + 0.14, f.value);
    if (d <= 0) return;
    const x = u / rs;
    const y = v / rs;
    if (!frame.isDrawn(x, y)) return; // nothing over the void past the world, or a tile still baking
    const g = s.tops(u, v);
    const h = g + sky.base; // the cloud's flat base
    const rise = look.tower * d * smooth(threshold - 0.15, threshold + 0.3, f.low) ** 1.5; // thicker cores stand higher
    const m = frame.project(x, y, (h + rise / 2) / rs);
    const fade = thin * (near > 0 ? smooth(hole, hole + 0.35, Math.hypot(m.sx - cx, m.sy - cy) / half) : 1);

    const core = shafts * fade;
    if (core > 0.05 && d > 0.15 && hash(i, j, 9) < 0.7) {
      const head = frame.project(x, y, h / rs);
      const foot = frame.project(x + (wu * lean) / rs, y + (wv * lean) / rs, g / rs);
      const [dx, dy] = [foot.sx - head.sx, foot.sy - head.sy];
      const len = Math.hypot(dx, dy);
      const w = 0.35 * S * art;
      const [mx, my] = [(head.sx + foot.sx) / 2, (head.sy + foot.sy) / 2];
      if (len > 2 && s.shows(mx, my, Math.max(w, len / 3)))
        if (soft.pushVolumetric(mx, my, (head.depth + foot.depth) / 2 + 0.25 * rs, 4, w, len / 2.2, Math.atan2(-dx, dy), ...rain, 0.85 * core)) n++;
    }

    const p = frame.project(x, y, (h + rise) / rs);
    const rx = 0.9 * S * art * (0.45 + 0.55 * d);
    if (!s.shows(p.sx, p.sy, rx, rise * tall)) return;
    const opacity = look.opacity * (0.6 + 0.4 * d) * fade;
    if (opacity < 0.05) return;
    // the cloud's side, base to crown, grey where it is thick (nearer billows cover it but at the cloud's front edge),
    // then the sunlit billow over it, nudged toward the sun (up left)
    let side = mix(lit, shade, 0.4 + 0.6 * d ** 0.7);
    if (glow) side = mix(side, glow, CITY_GLOW * (0.4 + 0.6 * d));
    solid.pushVolumetric(m.sx, m.sy, m.depth + 0.25 * rs, 3, 1.05 * rx, Math.max(0.45 * rx * look.round, (rise * tall) / 2 + 0.35 * rx), 0, ...side, opacity);
    solid.pushVolumetric(p.sx - 0.1 * rx, p.sy - 0.1 * rx, p.depth + 0.25 * rs, 3, rx, rx * look.round, 0, ...mix(side, lit, 0.35 + 0.65 * (rise / look.tower) ** 0.5), opacity);
  });
  return n;
}

/**
 * Fog banks in mist (haze, unless dust makes it): see-through, lying on the ground where a field of broad features is
 * over a threshold that falls as the haze thickens, drifting with the wind. Up close a little thinner. How many puffs.
 */
function fogBanks(soft: HybridOverlayRenderer, s: Scene, sky: CloudSky, state: WeatherState, colours: Colours): number {
  const fog = smooth(0.2, 0.45, state.haze) * (1 - smooth(0, 0.3, state.dust));
  if (fog < 0.02) return 0;
  const { frame, rs, art, tall, squash, near } = s;
  const b = s.bounds(FOG_DEPTH, 3 * FOG_SPACING * art);
  const S = spacing(b, FOG_SPACING, MAX_FOG);
  const banks: CloudSky = { ...sky, size: 2.5 * sky.size, threshold: lerp(0.66, 0.52, fog) };
  const colour = mix(scale(colours.lit), scale(colours.shade), 0.15);
  let n = 0;
  eachPoint(b, sky.drift, S, 5, (u, v) => {
    const d = smooth(banks.threshold, banks.threshold + 0.12, cloudField(banks, u, v).value);
    if (d <= 0) return;
    const x = u / rs;
    const y = v / rs;
    if (!frame.isDrawn(x, y)) return;
    const deep = FOG_DEPTH * (0.5 + 0.5 * d); // thicker, deeper
    const p = frame.project(x, y, (s.ground(u, v) + deep / 2) / rs);
    const rx = 0.9 * S * art;
    if (!s.shows(p.sx, p.sy, rx)) return;
    // brought half a puff nearer, and faded over more than one, so the ground in front of its middle doesn't cut it
    const opacity = FOG_OPACITY * fog * (0.5 + 0.5 * d) * (1 - 0.4 * near);
    if (soft.pushVolumetric(p.sx, p.sy, p.depth + 0.5 * S, 1.5 * S, rx, rx * squash + (deep * tall) / 2, 0, ...colour, opacity)) n++;
  });
  return n;
}

/**
 * A dust storm's walls (a haboob): fronts across the wind, carried with it, each a towering, billowing edge of the
 * dust's colour and a lower pall behind that thins upwind. How many puffs.
 */
function dustWalls(soft: HybridOverlayRenderer, s: Scene, sky: CloudSky, state: WeatherState, colours: Colours): number {
  const [wu, wv] = cloudWind(state);
  const w = Math.hypot(wu, wv);
  if (state.dust < 0.02 || w < 1e-6) return 0;
  const { frame, rs, art, tall, squash, near } = s;
  const b = s.bounds(DUST_HEIGHT, 2 * DUST_SPACING * art);
  const S = spacing(b, DUST_SPACING, MAX_DUST);
  const billows: CloudSky = { ...sky, size: 2 * sky.size };
  const ragged: CloudSky = { ...sky, size: 8 * sky.size };
  const body = scale(colours.dust);
  const foot = mix(body, scale(colours.shade), 0.25);
  const crown = mix(body, scale(colours.lit), 0.3);
  let n = 0;
  eachPoint(b, sky.drift, S, 7, (u, v) => {
    const f = cloudField(billows, u, v);
    const behind = dustBehind(u - sky.drift[0], v - sky.drift[1], wu / w, wv / w, cloudField(ragged, u, v).low);
    if (behind > DUST_DEPTH) return;
    const x = u / rs;
    const y = v / rs;
    if (!frame.isDrawn(x, y)) return;
    const edge = Math.exp(-behind / 12); // 1 at the front
    const high = DUST_HEIGHT * (0.25 + 0.75 * edge) * (0.7 + 0.6 * f.value);
    const thick = state.dust * (0.35 + 0.65 * edge) * smooth(DUST_DEPTH, 0.6 * DUST_DEPTH, behind) * (1 - 0.5 * near);
    const g = s.tops(u, v);
    const m = frame.project(x, y, (g + high / 2) / rs);
    const rx = 0.8 * S * art;
    const ry = (high * tall) / 2 + rx * squash;
    if (!s.shows(m.sx, m.sy, Math.max(rx, ry))) return;
    if (soft.pushVolumetric(m.sx, m.sy, m.depth + 0.25 * rs, 4, rx, ry, 0, ...mix(foot, body, edge), 0.6 * thick)) n++;
    // the front billows over it
    if (edge < 0.4) return;
    const p = frame.project(x, y, (g + high) / rs);
    if (soft.pushVolumetric(p.sx, p.sy, p.depth + 0.25 * rs, 4, 1.3 * rx, 1.1 * rx, 0, ...crown, 0.7 * thick * edge)) n++;
  });
  return n;
}

/**
 * How far upwind of a dust storm's nearest front a place is (render units, in the wind's frame: as carried, so a
 * parcel of air keeps it): 0 at a front, up to `DUST_PERIOD`. `ragged` (0–1) moves the front by up to `DUST_RAGGED`.
 */
export function dustBehind(u: number, v: number, au: number, av: number, ragged: number): number {
  const along = u * au + v * av; // the fronts at whole periods, the dust upwind of each
  const behind = (-along + DUST_RAGGED * (ragged - 0.5)) % DUST_PERIOD;
  return behind < 0 ? behind + DUST_PERIOD : behind;
}
