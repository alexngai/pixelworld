import type { FrameInfo, Layer, LayerContext, OverlayPassContext } from "@pixelworlds/engine";
import { projectionInverse, unprojectView } from "@pixelworlds/grid";
import type { HybridOverlayRenderer } from "pixelsplat/renderer";

type Rgb = readonly [number, number, number];

/**
 * Gaussian splats over the world (pixelsplat's `HybridOverlayRenderer`, docs/pixelsplat.md): a field of clouds drifting
 * over every world, white by day and moonlit by night, their shadows on the ground, drawn into the composed frame by its
 * depth (over the night glow, D-244). pixelsplat loads the first time the layer is on.
 */
export function splatLayer(opts: { enabled?: boolean } = {}): Layer {
  let enabled = opts.enabled ?? false;
  let time = 0;
  let ctx: LayerContext | null = null;
  let mod: typeof import("pixelsplat/renderer") | null = null;
  let renderer: HybridOverlayRenderer | null = null;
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
    update(dt) {
      if (!enabled || !mod) return false;
      time += dt;
      return true;
    },
    screenPass(frame) {
      if (!enabled || !mod) return null;
      const { HybridOverlayRenderer } = mod;
      return {
        type: "overlay",
        draw(pass) {
          renderer ??= new HybridOverlayRenderer(pass.gl);
          renderer.beginFrame();
          emit(renderer, frame, pass, (x, y) => ctx?.view.query.heightAt(x, y) ?? null, time);
          const P = pass.projection;
          renderer.renderComposedIsometric(
            {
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
            },
            { night: pass.night, bayerQuantize: true, halfResVol: true, outputFramebuffer: pass.outputFb, outputWidth: pass.width, outputHeight: pass.height },
          );
        },
      };
    },
    dispose() {
      renderer?.dispose();
      renderer = null;
      ctx = null;
    },
  };
}

// The cloud field, in render units (a cell is `renderScale` of them) and art px, so clouds keep their size on screen
// whatever the world's scale and grow and shrink with the zoom like the world does
const CLOUD_CELL = 6; // the lattice a cloud is placed in, one at most per cell
const CLOUD_COVER = 0.45; // the share of lattice cells with a cloud
const WIND: readonly [number, number] = [0.22, 0.08]; // drift per second
const BLACK: Rgb = [0, 0, 0];

/** A number in [0, 1) for a lattice cell and a channel. */
function hash(i: number, j: number, k: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function emit(r: HybridOverlayRenderer, frame: FrameInfo, pass: OverlayPassContext, groundAt: (x: number, y: number) => number | null, t: number): void {
  const P = pass.projection;
  const rs = frame.renderScale;
  const night = pass.night;
  // a light at a place (cells, steps): the pass's (u, v, h) in render units, the frame's own point solved back through
  // the pass's projection, so it holds baked at any quarter turn and live at any yaw; sizes in render units
  const light = (x: number, y: number, h: number, radius: number, height: number, strength: number, shadow: boolean, c: Rgb) => {
    const p = frame.project(x, y, h);
    const [u, v] = unprojectView(p.sx, p.sy, h * rs, P);
    r.pushLight(u, v, h * rs, radius, height, strength, shadow, c[0], c[1], c[2]);
  };
  // a volumetric splat at a place, `rx` by `ry` art px, fading over `thickness` render units of depth
  const puff = (x: number, y: number, h: number, rx: number, ry: number, thickness: number, c: Rgb, opacity: number) => {
    const p = frame.project(x, y, h);
    r.pushVolumetric(p.sx, p.sy, p.depth + 0.25 * rs, thickness, rx, ry, 0, c[0], c[1], c[2], opacity);
  };
  const { x: fx, y: fy, h: fh } = frame.focus;

  // clouds: one in some cells of a lattice fixed in the world and drifting with the wind, each at its own height over
  // the ground under it with its shadow on that ground; every cell the view can see (any yaw: a square round the focus
  // past the view's diagonal, and a cell more for clouds standing up into it from below)
  const C = CLOUD_CELL / rs;
  const reach = (frame.view.width + frame.view.height) / Math.hypot(P.x[0], P.x[1]) / rs + 2 * C;
  const wx = (t * WIND[0]) / rs;
  const wy = (t * WIND[1]) / rs;
  const base: Rgb = night ? [0.26, 0.3, 0.44] : [0.8, 0.83, 0.88];
  const top: Rgb = night ? [0.48, 0.54, 0.72] : [0.99, 0.98, 0.95];
  const opacity = night ? 0.34 : 0.42;
  for (let i = Math.floor((fx - reach - wx) / C); i <= Math.floor((fx + reach - wx) / C); i++)
    for (let j = Math.floor((fy - reach - wy) / C); j <= Math.floor((fy + reach - wy) / C); j++) {
      if (hash(i, j, 0) >= CLOUD_COVER) continue;
      const cx = (i + 0.2 + 0.6 * hash(i, j, 1)) * C + wx;
      const cy = (j + 0.2 + 0.6 * hash(i, j, 2)) * C + wy;
      const size = 0.5 + 0.6 * hash(i, j, 3);
      const ground = groundAt(cx, cy) ?? fh;
      const h = ground + (5 + 3 * hash(i, j, 4)) / rs;
      light(cx, cy, ground, 3 * size, 4, night ? 0.4 : 1, true, BLACK);
      // a grey base and white tops, strung out along the wind
      const n = 3 + Math.floor(hash(i, j, 5) * 3);
      for (let k = 0; k < n; k++) {
        const along = ((k - (n - 1) / 2) * 1.1 * size) / rs;
        const across = ((hash(i, j, 6 + k) - 0.5) * size) / rs;
        const rx = (12 + 8 * hash(i, j, 12 + k)) * size;
        puff(cx + along - across * 0.35, cy + along * 0.35 + across, h, rx * 1.15, rx * 0.5, 3, base, opacity);
        puff(cx + along, cy + along * 0.35, h + (0.5 + 0.3 * hash(i, j, 18 + k)) / rs, rx, rx * 0.62, 3, top, opacity);
      }
    }
}
