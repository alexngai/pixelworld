# Integrating `pixelsplat` (Hybrid Lighting & Volumetric Overlays)

`pixelworld` exposes a post-palette WebGL2 [`ScreenPass`](../packages/engine/src/types.ts) hook (`{ type: "overlay", draw(ctx: OverlayPassContext) }`) so external depth-composited WebGL2 renderers—such as [`pixelsplat`](https://github.com/alexngai/gaussian-splats)'s `HybridOverlayRenderer`—can plug directly into `createWorldView` as a standard [`Layer`](../packages/engine/src/types.ts) without duplicating tile baking or re-stitching chunks.

## How it works

Each frame, `Compositor.render` composites all baked tiles, sprites, fog, and steam into:

- `ctx.frameTex`: `RGBA8` texture (top-down canvas rows) with `R = paletteIndex` (`0` = empty/sky) and `G/B/A = 24-bit depth` spanning `ctx.depthRange`.
- `ctx.colorTex`: `RGBA8` resolved base color texture (bottom-up canvas rows).
- `ctx.paletteTex` & `ctx.lutRow`: active `256×2` palette lookup texture (`0` = day, `1` = night).
- `ctx.outputFb`: target framebuffer (`null` for the canvas, or an offscreen ping-pong FBO when chained with additional overlays or depth of field).

After each overlay returns, the compositor automatically restores its baseline WebGL2 state (`BLEND`, `DEPTH_TEST`, VAO, and viewport) before running depth of field, lone buildings, and sprite outlines.

## Example: Mounting `pixelsplat` as a `pixelworld` Layer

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

Pass the layer into `createWorldView({ ..., layers: [fogLayer(), pixelsplatLayer(...)] })` (or add/remove it dynamically through `view.layers.add(...)`).
