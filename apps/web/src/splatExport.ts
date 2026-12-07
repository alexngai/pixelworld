// Baked splats, a proof of concept: pixelworld's own bakes turned into splats that render at any angle.
//
// With `?splatExport=1` (and fog=0&steam=0&traffic=0, at zoom 1) the viewer gets `window.__splatExport`:
//   for (const r of [0, 1, 2, 3]) {
//     __pixelworld.setRotation(r); await __pixelworld.lookAt(368, 112); await __pixelworld.ready();
//     await __splatExport.capture();
//   }
//   __splatExport.build({ x0: 352, y0: 96, x1: 384, y1: 128 }, __pixelworld.palette()); // cells; counts
//   __splatExport.show(1200, 800);
//   __splatExport.render({ yaw: 70, pitch: 40 }); // yaw 45, pitch 30 is pixelworld's rotation 0
//   __splatExport.bench();
//
// How: each of the four quarter-turn frames is read back (palette index + 24-bit depth per pixel), every
// pixel unprojected to the point it shows, its face normal taken from its neighbours, and a voxel face an
// earlier rotation showed skipped. Faces first seen in rotations 1-3 are re-shaded for one sun fixed in
// the world (rotation 0's), with the bake's own light-level formula. The result renders in pixelsplat's
// standalone renderer, palette off (pixelworld's ~250 colours are over its 64).
//
// Measured on that Paris tile (paris-walk, 32×32 cells): 793k splats, 48 MB, 0.6 s to build, ~10 ms a
// frame turning on an M4 Pro. Known gaps: courtyards and narrow gaps no 30° view sees stay empty (a
// top-down capture would fill most); splats are softer than baked pixels; cast shadows come from each
// capture's own sun; day palette only (splats store RGB, so night can't swap palettes).
import type { FrameInfo, Layer, LayerContext, OverlayPassContext, ScreenPass } from "@pixelworlds/engine";
import { STEP_WORLD, SUN_DIR, projectionInverse, unrotateXY, type Rotation } from "@pixelworlds/grid";
import { SplatBuffer, createOrbitCamera } from "pixelsplat/core";
import { PixelSplatRenderer } from "pixelsplat/renderer";

interface Capture {
  rotation: Rotation;
  width: number;
  height: number;
  origin: [number, number];
  zoom: number;
  depthRange: [number, number];
  invProj: number[];
  renderScale: number;
  focus: [number, number, number];
  frame: Uint8Array;
  color: Uint8Array;
}

const SHADES = 6;
const SUN = SUN_DIR;
const TOP = SUN[2];
const SPACING = (SUN[2] - SUN[0]) / 2;
/** The bake's light level for a face (GBUFFER_FS): top faces 4, +u faces 2, unlit faces drop 1.6 more, 1..5. */
const levelOf = (ndl: number) => Math.min(5, Math.max(1, 4 + (ndl - TOP) / SPACING - (ndl <= 0 ? 1.6 : 0)));

export function splatExportLayer(): Layer {
  let enabled = true;
  let ctx: LayerContext | null = null;
  let want: ((c: Capture) => void) | null = null;
  const captures = new Map<Rotation, Capture>();
  let buffer: SplatBuffer | null = null;
  let center: [number, number, number] = [0, 0, 0];
  let target: [number, number, number] = [0, 0, 0];
  let renderer: PixelSplatRenderer | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let background: [number, number, number] = [0.05, 0.05, 0.07];

  const read = (gl: WebGL2RenderingContext, tex: WebGLTexture, w: number, h: number) => {
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return { fb, out };
  };

  const api = {
    /** Read back the next complete frame of the current rotation. */
    capture(): Promise<{ rotation: number; width: number; height: number }> {
      return new Promise((resolve) => {
        want = (c) => {
          captures.set(c.rotation, c);
          resolve({ rotation: c.rotation, width: c.width, height: c.height });
        };
        ctx?.invalidate();
      });
    },

    /** The captured frame's own colours (what pixelworld drew) as RGBA rows, top row first. */
    pixelworldImage(rotation: Rotation): { width: number; height: number; data: Uint8ClampedArray } | null {
      const c = captures.get(rotation);
      if (!c) return null;
      const data = new Uint8ClampedArray(c.width * c.height * 4);
      for (let y = 0; y < c.height; y++) data.set(c.color.subarray((c.height - 1 - y) * c.width * 4, (c.height - y) * c.width * 4), y * c.width * 4);
      return { width: c.width, height: c.height, data };
    },

    /** Turn the captures into splats for the cells [x0, x1) × [y0, y1). */
    build(box: { x0: number; y0: number; x1: number; y1: number }, palette: number[], radius = 0.05, opacity = 1, rotations: Rotation[] = [0, 1, 2, 3]) {
      const t0 = performance.now();
      const seen = new Set<number>();
      const tops = new Set<number>();
      const buf = new SplatBuffer(1 << 20);
      const perRotation: Record<number, number> = {};
      // per rotation, what its pixels became: kept, or why not
      const why: Record<number, Record<string, number>> = {};
      background = [palette[0]! / 255, palette[1]! / 255, palette[2]! / 255];
      center = [(box.x0 + box.x1) / 2, 0, (box.y0 + box.y1) / 2];
      const f0 = captures.get(0)?.focus ?? [center[0], center[2], 0];
      target = [f0[0] - center[0], f0[2] * STEP_WORLD, f0[1] - center[2]];
      const voxH = 16; // voxels per cell
      const voxV = 8; // voxels per step
      const kx0 = box.x0 * voxH - 64, ky0 = box.y0 * voxH - 64;
      for (const r of rotations) {
        const c = captures.get(r);
        // a voxel face an earlier rotation showed is skipped; this rotation's own pixels are all kept (pixel centres
        // sit on voxel edges, so two pixels of one rotation can round to one voxel and leave its neighbour empty)
        const mine: number[] = [];
        if (!c) continue;
        const { width: W, height: H, frame, invProj: m, origin, zoom, depthRange, renderScale: rs } = c;
        const n: Record<string, number> = { bg: 0, page1: 0, page2: 0, page3: 0, idx250: 0, noNbr: 0, outBox: 0, dup: 0, kept: 0 };
        why[r] = n;
        // view-space true-3D point per pixel (u, v cells; h in cells via STEP_WORLD), NaN where nothing
        const P = new Float32Array(W * H * 3).fill(NaN);
        const D = new Float32Array(W * H).fill(NaN);
        for (let fy = 0; fy < H; fy++)
          for (let fx = 0; fx < W; fx++) {
            const i = fy * W + fx, o = i * 4;
            if (frame[o] === 0) { n.bg!++; continue; }
            const e = frame[o + 1]! * 65536 + frame[o + 2]! * 256 + frame[o + 3]!;
            if ((e & 3) !== 0) { n['page' + (e & 3)]!++; continue; } // entities and sprites
            const d = depthRange[0] + (1 - e / 16777215) * (depthRange[1] - depthRange[0]);
            const ax = Math.floor(origin[0] + (fx + 0.5) / zoom) + 0.5;
            const ay = Math.floor(origin[1] + (fy + 0.5) / zoom) + 0.5;
            const u = m[0]! * ax + m[3]! * ay + m[6]! * d;
            const v = m[1]! * ax + m[4]! * ay + m[7]! * d;
            const h = m[2]! * ax + m[5]! * ay + m[8]! * d;
            P[i * 3] = u / rs;
            P[i * 3 + 1] = v / rs;
            P[i * 3 + 2] = (h / rs) * STEP_WORLD;
            D[i] = d;
          }
        let kept = 0;
        const pick = (i: number, a: number, b: number) => {
          // the neighbour on the same surface: the nearer in depth of the two (either may be missing)
          const da = Number.isNaN(D[a] ?? NaN) ? Infinity : Math.abs(D[a]! - D[i]!);
          const db = Number.isNaN(D[b] ?? NaN) ? Infinity : Math.abs(D[b]! - D[i]!);
          if (da === Infinity && db === Infinity) return null;
          const j = da <= db ? a : b, s = da <= db ? 1 : -1;
          return [(P[j * 3]! - P[i * 3]!) * s, (P[j * 3 + 1]! - P[i * 3 + 1]!) * s, (P[j * 3 + 2]! - P[i * 3 + 2]!) * s];
        };
        for (let fy = 1; fy < H - 1; fy++)
          for (let fx = 1; fx < W - 1; fx++) {
            const i = fy * W + fx;
            if (Number.isNaN(D[i]!)) continue;
            const idx = frame[i * 4]!;
            if (idx >= 250) { n.idx250!++; continue; }
            const tx = pick(i, i + 1, i - 1), ty = pick(i, i + W, i - W);
            if (!tx || !ty) { n.noNbr!++; continue; }
            let nu = tx[1]! * ty[2]! - tx[2]! * ty[1]!;
            let nv = tx[2]! * ty[0]! - tx[0]! * ty[2]!;
            let nh = tx[0]! * ty[1]! - tx[1]! * ty[0]!;
            const len = Math.hypot(nu, nv, nh);
            if (len < 1e-9) continue;
            nu /= len; nv /= len; nh /= len;
            if (nu + nv + nh * 0.816 < 0) { nu = -nu; nv = -nv; nh = -nh; } // toward the camera
            // voxel faces: snap to their axis
            const au = Math.abs(nu), av = Math.abs(nv), ah = Math.abs(nh);
            if (Math.max(au, av, ah) > 0.9) {
              if (ah >= au && ah >= av) { nu = 0; nv = 0; nh = Math.sign(nh); }
              else if (au >= av) { nu = Math.sign(nu); nv = 0; nh = 0; }
              else { nu = 0; nv = Math.sign(nv); nh = 0; }
            }
            const [x, y] = unrotateXY(P[i * 3]!, P[i * 3 + 1]!, r);
            if (x < box.x0 || x >= box.x1 || y < box.y0 || y >= box.y1) { n.outBox!++; continue; }
            const hz = P[i * 3 + 2]!; // cells, true 3D
            const [wx, wy] = unrotateXY(nu, nv, r);
            // the voxel the sample lies on: half a voxel inside its face
            const kx = Math.floor((x - wx * 0.5 / voxH) * voxH) - kx0;
            const ky = Math.floor((y - wy * 0.5 / voxH) * voxH) - ky0;
            const kh = Math.floor((hz / STEP_WORLD - nh * 0.5 / voxV) * voxV) + 512;
            const face = nh === 1 ? 0 : wx === 1 ? 1 : wx === -1 ? 2 : wy === 1 ? 3 : wy === -1 ? 4 : nh === -1 ? 5 : 6;
            const key = ((kx * 4096 + ky) * 2048 + kh) * 8 + face;
            if (seen.has(key)) { n.dup!++; continue; }
            mine.push(key);
            if (face === 0) tops.add((kx >> 1) * 4096 + (ky >> 1)); // 2×2-voxel blocks
            // shade for the world's sun (rotation 0's): the bake's level for this face, now and as it was lit
            const ramp = Math.floor((idx - 1) / SHADES);
            let shade = (idx - 1) % SHADES;
            const was = levelOf(nu * SUN[0] + nv * SUN[1] + nh * SUN[2]);
            const now = levelOf(wx * SUN[0] + wy * SUN[1] + nh * SUN[2]);
            shade = shade === 0 ? Math.round(now) : Math.min(5, Math.max(1, Math.round(shade + now - was)));
            const p = (1 + ramp * SHADES + shade) * 4;
            buf.addDisc(
              [x - center[0], hz, y - center[2]],
              [wx, nh, wy],
              radius,
              radius * 0.24,
              [palette[p]!, palette[p + 1]!, palette[p + 2]!],
              { opacity },
            );
            kept++;
          }
        perRotation[r] = kept;
        for (const k of mine) seen.add(k);
        n.kept = kept;
      }
      buffer = buf;
      const columns = ((box.x1 - box.x0) * (box.y1 - box.y0) * voxH * voxH) / 4;
      return {
        splats: buf.count,
        perRotation,
        why,
        topCoverage: +(tops.size / columns).toFixed(4),
        buildMs: Math.round(performance.now() - t0),
        gpuMB: Math.round((buf.count * 64) / 1048576),
      };
    },

    /** Put a canvas of the given size over the page with the splats uploaded. */
    show(width: number, height: number) {
      canvas?.remove();
      renderer?.dispose();
      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;z-index:20;image-rendering:pixelated`;
      document.body.appendChild(canvas);
      renderer = new PixelSplatRenderer(canvas);
      renderer.upload(buffer!);
    },

    /** Upload the last build again (after build() with other settings). */
    reupload() {
      renderer!.upload(buffer!);
    },

    hide() {
      canvas?.remove();
      renderer?.dispose();
      canvas = null;
      renderer = null;
    },

    /** Draw at a yaw and pitch (degrees); zoom 1 is pixelworld's zoom 1 (yaw 45, pitch 30 is its rotation 0). */
    render(opts: { yaw?: number; pitch?: number; zoom?: number; outline?: number; pixelSize?: number }) {
      const W = canvas!.width, H = canvas!.height;
      const zoom = opts.zoom ?? 1;
      const scale = 16 * Math.SQRT2 * zoom; // canvas px per cell
      const dist = 400;
      const halfH = H / 2 / scale;
      const cam = createOrbitCamera({
        target,
        dist,
        yaw: ((opts.yaw ?? 45) * Math.PI) / 180,
        pitch: ((opts.pitch ?? 30) * Math.PI) / 180,
        width: W,
        height: H,
        ortho: true,
        fovYDeg: (2 * Math.atan(halfH / dist) * 180) / Math.PI,
        near: 1,
        far: dist * 2,
      });
      return renderer!.render(cam, { pixelSize: opts.pixelSize ?? Math.max(1, Math.round(zoom)), palette: null, background, outlineStrength: opts.outline ?? 0.7 });
    },

    /** Mean and worst frame time while turning, the GPU waited on each frame. */
    bench(frames = 60, zoom = 1) {
      const gl = canvas!.getContext("webgl2")!;
      const px = new Uint8Array(4);
      const times: number[] = [];
      let sortMs = 0;
      for (let i = 0; i < frames + 5; i++) {
        const t0 = performance.now();
        const s = api.render({ yaw: 45 + i * 3, zoom });
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        if (i >= 5) {
          times.push(performance.now() - t0);
          sortMs += s.sortMs;
        }
      }
      times.sort((a, b) => a - b);
      return { median: +times[times.length >> 1]!.toFixed(1), max: +times[times.length - 1]!.toFixed(1), sortMs: +(sortMs / frames).toFixed(1) };
    },

    /** The splat canvas as it is now (call right after render). */
    snapshot(): HTMLCanvasElement {
      const c = document.createElement("canvas");
      c.width = canvas!.width;
      c.height = canvas!.height;
      c.getContext("2d")!.drawImage(canvas!, 0, 0);
      return c;
    },
  };

  return {
    id: "splat-export",
    label: "Splat export",
    get enabled() {
      return enabled;
    },
    setEnabled(on: boolean) {
      enabled = on;
    },
    init(layerCtx: LayerContext) {
      ctx = layerCtx;
      (window as unknown as { __splatExport: typeof api }).__splatExport = api;
      return true;
    },
    screenPass(frame: FrameInfo): ScreenPass | null {
      if (!want) return null;
      return {
        type: "overlay",
        draw(pass: OverlayPassContext) {
          const gl = pass.gl;
          const { width: w, height: h } = pass;
          const a = read(gl, pass.frameTex, w, h);
          gl.deleteFramebuffer(a.fb);
          const b = read(gl, pass.colorTex, w, h);
          // pass the frame through unchanged
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, b.fb);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, pass.outputFb);
          gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.deleteFramebuffer(b.fb);
          const done = want;
          want = null;
          done?.({
            rotation: frame.rotation,
            width: w,
            height: h,
            origin: [pass.origin[0], pass.origin[1]],
            zoom: pass.zoom,
            depthRange: [pass.depthRange[0], pass.depthRange[1]],
            invProj: projectionInverse(pass.projection),
            renderScale: frame.renderScale,
            focus: [frame.focus.x, frame.focus.y, frame.focus.h],
            frame: a.out,
            color: b.out,
          });
        },
      };
    },
    dispose() {
      api.hide();
      ctx = null;
    },
  };
}
