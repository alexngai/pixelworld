/**
 * The live view (`WorldView.live`, D-236): the world drawn every frame at any yaw with the bake's own passes (shadow
 * map, G-buffer, composite) on the view's GPU, nothing baked or read back. Each tile's scene is meshed by a bake worker
 * as its bake meshes it, kept to the cells it owns and its rectangles packed a record each (`BakeHost.meshLive`); a frame
 * draws the tiles in view, each only its own cells, into one image the compositor draws as it draws a baked tile
 * (`LiveTiles`, its own chunk, loaded on first use: the baker's passes stay out of a view that never goes live).
 */
import { project, yawProjection, type Projection, type Rotation } from "@pixelworlds/grid";

/** A tile in or near a live frame: whether it's on screen, and the heights (render steps) its scene stands between. */
export interface LiveTileRef {
  tx: number;
  ty: number;
  visible: boolean;
  lo: number;
  hi: number;
}

/**
 * The view's projection turned `yaw` degrees (`yawProjection`); a whole number of quarter turns exactly, the rotation
 * folded into its rows, so a live frame there lays the world out as the baked rotation does (rotation r: 90 r).
 */
export function turnedProjection(p: Projection, yaw: number): Projection {
  const turns = Math.round(yaw / 90);
  if (Math.abs(yaw - turns * 90) > 1e-9) return yawProjection(p, yaw);
  const q = (((turns % 4) + 4) % 4) as Rotation;
  // project(x, y, h, r, p) = p · (rotateXY(x, y, r), h), rotateXY(x, y, 1) = (-y, x)
  const turn = (row: readonly [number, number, number]): [number, number, number] => {
    const [a, b, c] = row;
    return q === 0 ? [a, b, c] : q === 1 ? [b, -a, c] : q === 2 ? [-a, -b, c] : [-b, a, c];
  };
  return { ...p, x: turn(p.x), y: turn(p.y), d: turn(p.d) };
}

/** The 2:1 view tilted `pitch` degrees down from level (30 is the 2:1 view); depth in its units, so outlines keep their threshold. */
export function pitchedProjection(pitch: number): Projection {
  const p = (pitch * Math.PI) / 180;
  const c30 = Math.cos(Math.PI / 6);
  return {
    x: [16, -16, 0],
    y: [16 * Math.sin(p), 16 * Math.sin(p), (-16 * Math.cos(p)) / Math.sqrt(3)],
    d: [Math.cos(p) / c30, Math.cos(p) / c30, Math.sin(p) / c30 / Math.sqrt(3)],
  };
}

/** Where the camera's focus (render units) puts a live frame's top-left (art px), whole and fraction. */
export function liveOrigin(fx: number, fy: number, fh: number, projection: Projection, width: number, height: number): { left: number; top: number; fracX: number; fracY: number } {
  const c = project(fx, fy, fh, 0, projection);
  const x = c.sx - width / 2;
  const y = c.sy - height / 2;
  const left = Math.floor(x);
  const top = Math.floor(y);
  return { left, top, fracX: x - left, fracY: y - top };
}
