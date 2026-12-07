# Integrating `pixelsplat` (Hybrid Lighting & Volumetric Overlays)

`pixelworld` exposes a post-palette WebGL2 [`ScreenPass`](../packages/engine/src/types.ts) hook (`{ type: "overlay", draw(ctx: OverlayPassContext) }`) so external depth-composited WebGL2 renderers—such as [`pixelsplat`](https://github.com/alexngai/pixelsplat)'s `HybridOverlayRenderer`—can plug directly into `createWorldView` as a standard [`Layer`](../packages/engine/src/types.ts) without duplicating tile baking or re-stitching chunks.

## How it works

Each frame, `Compositor.render` composites all baked tiles, sprites, fog, and steam into:

- `ctx.frameTex`: `RGBA8` texture (top-down canvas rows) with `R = paletteIndex` (`0` = empty/sky) and `G/B/A = 24-bit depth` spanning `ctx.depthRange`. The depth's last two bits are the pixel's page: `1` the entities' own palette (D-223), `2` a sprite (D-226).
- `ctx.colorTex`: `RGBA8` resolved color texture (bottom-up canvas rows), with board decals and the underlay already applied.
- `ctx.paletteTex`: `RGBA8` palette lookup texture, 256 wide. `ctx.lutRow` is the world's row (the active palette: night swaps the night palette into it), and `ctx.entityRow` the entities' own row, for pixels whose page includes `1`. `ctx.night` says whether the night palette is active.
- `ctx.outputFb`: target framebuffer (`null` for the canvas, or an offscreen ping-pong FBO when chained with additional overlays or depth of field).

After each overlay returns, the compositor automatically restores its baseline WebGL2 state (`BLEND`, `DEPTH_TEST`, VAO, and viewport) before running depth of field, lone buildings, and sprite outlines.

## Example: Mounting `pixelsplat` as a `pixelworld` Layer

Needs `pixelsplat` 0.1.2 or later (`npm install pixelsplat`), which reads `entityRow` and keeps decals and the underlay under its lights.

```ts
import {
  createWorldView,
  type FrameInfo,
  type Layer,
  type LayerContext,
  type OverlayPassContext,
  type ScreenPass,
} from "pixelworld";
import { projectionInverse } from "pixelworld/grid";
import { HybridOverlayRenderer } from "pixelsplat/renderer";

export function pixelsplatLayer(
  emitSplats: (renderer: HybridOverlayRenderer, frame: FrameInfo, time: number) => void,
): Layer {
  let enabled = true;
  let time = 0;
  let ctx: LayerContext | null = null;
  let renderer: HybridOverlayRenderer | null = null;

  return {
    id: "pixelsplat",
    label: "Pixel Splats",
    get enabled() {
      return enabled;
    },
    setEnabled(on: boolean) {
      enabled = on;
      ctx?.invalidate();
    },
    init(layerCtx: LayerContext) {
      ctx = layerCtx;
      return true;
    },
    update(dt: number) {
      if (!enabled || dt <= 0) return false;
      time += dt;
      return true;
    },
    screenPass(frame: FrameInfo): ScreenPass | null {
      if (!enabled) return null;
      return {
        type: "overlay",
        draw(pass: OverlayPassContext) {
          renderer ??= new HybridOverlayRenderer(pass.gl);
          renderer.beginFrame();
          emitSplats(renderer, frame, time);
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
              projX: pass.projection.x,
              projY: pass.projection.y,
              invProj: projectionInverse(pass.projection),
            },
            {
              night: pass.night,
              bayerQuantize: true,
              halfResVol: true,
              outputFramebuffer: pass.outputFb,
              outputWidth: pass.width,
              outputHeight: pass.height,
            },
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
```

## Placing lights and volumetrics

`HybridOverlayRenderer` takes lights in the view's `(u, v, h)` and volumetrics on the screen, both in render units: a place in cells and steps is rotated into the view and scaled by `frame.renderScale`, the same as `frame.project` does.

```ts
import { rotateXY } from "pixelworld/grid";

// A warm lamp 1.4 steps above cell (12.5, 8.5), and the glow round it
function emitSplats(renderer: HybridOverlayRenderer, frame: FrameInfo, time: number) {
  const [x, y, h] = [12.5, 8.5, 1.4];
  const rs = frame.renderScale;
  const [u, v] = rotateXY(x * rs, y * rs, frame.rotation);
  const flicker = 1.4 + 0.1 * Math.sin(time * 7);
  // radii in render units: 3 cells across, 2.5 steps high
  renderer.pushLight(u, v, h * rs, 3 * rs, 2.5 * rs, flicker, false, 1.0, 0.72, 0.34);
  // screen point and depth; the glow sits just in front of the lamp, 9 art px across
  const p = frame.project(x, y, h);
  renderer.pushVolumetric(p.sx, p.sy, p.depth + 0.25 * rs, 1.4 * rs, 9, 9, 0, 1.0, 0.72, 0.34, 0.45);
}
```

A shadow (`isShadow = true`, such as a cloud's) darkens what is near the ground it is pushed at, so push it at that ground's height.

Pass the layer into `createWorldView({ ..., layers: [fogLayer(), pixelsplatLayer(...)] })` (or add/remove it dynamically through `view.layers.add(...)`).
