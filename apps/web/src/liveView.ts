// The live view prototype (@pixelworlds/engine/live) in the viewer: with `?live=1`, `window.__live`:
//   await __live.build(352, 96, 416, 160);                      // mesh cells once: stats
//   __live.show(1200, 800, 1);                                  // a canvas over the view: art px, and zoom
//   __live.frame({ x: 384, y: 128, yaw: 25, pitch: 40 });       // draw one
//   __live.bench({ x: 384, y: 128, yaw: 25, pitch: 40 }, 30);  // ms a frame, and by pass
import type { WorldView } from "@pixelworlds/engine";
import { LiveView, type LiveCamera } from "@pixelworlds/engine/live";

export function installLiveView(view: WorldView): void {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;left:0;top:0;image-rendering:pixelated;z-index:50;display:none";
  document.body.append(canvas);
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error("WebGL2 is required");
  const live = new LiveView(gl, view.tools.liveSource(), view.world.palette.rgba);
  const api = {
    live,
    build: (x0: number, y0: number, x1: number, y1: number, opts?: { pack?: boolean }) => live.build(x0, y0, x1, y1, opts),
    show(width = 1200, height = 800, zoom = 1) {
      canvas.width = Math.round(width / zoom);
      canvas.height = Math.round(height / zoom);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      canvas.style.display = "block";
    },
    hide: () => void (canvas.style.display = "none"),
    frame: (cam: LiveCamera) => live.frame(cam),
    bench: (cam: LiveCamera, frames?: number, shadow?: boolean | number) => live.bench(cam, frames, shadow),
    /** The canvas as a PNG data URL, scaled up by `zoom` (nearest). */
    snapshot(zoom = 1) {
      const c = document.createElement("canvas");
      c.width = canvas.width * zoom;
      c.height = canvas.height * zoom;
      const x = c.getContext("2d")!;
      x.imageSmoothingEnabled = false;
      x.drawImage(canvas, 0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    },
  };
  (window as unknown as { __live: typeof api }).__live = api;
}
