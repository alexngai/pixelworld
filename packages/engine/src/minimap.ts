import { project, unprojectAtHeight, type Projection, type Rotation } from "@pixelworlds/grid";
import type { ViewCamera } from "./types";

/**
 * A minimap of a world's roads and landmarks (D-146), drawn on a canvas the
 * app places, with a player over it. North up by default (the example game's,
 * with a heading arrow); `iso` draws the world as the view sees it from
 * above, a diamond turning with the view, with the ground on screen and
 * north marked (the viewer's). Like the view, it draws and owns no input:
 * `toCell` turns a click into a cell.
 *
 *   const map = new Minimap(canvas, { iso: true });
 *   map.setWorld(view.world, await loadRoutes(view.world.url, view.world.manifest), view.query.landmarks());
 *   view.onFrame(() => map.draw(rover.x, rover.y, { view }));
 */

/** The roads a minimap draws: a world's routes (`RouteNetwork`, `loadRoutes` in pixelworld/traffic), or anything of that shape. */
export interface MinimapRoads {
  readonly routes: readonly {
    /** Only "road" routes are drawn. */
    readonly net: string;
    /** Road class: motorway, trunk, primary and secondary have their own colours. */
    readonly cls: string;
    /** x, y, h per vertex (cells). */
    readonly pts: ArrayLike<number>;
  }[];
}

/** What a minimap reads of a view (a `WorldView` is one). */
export interface MinimapView {
  readonly camera: Pick<ViewCamera, "x" | "y" | "rotation" | "internalWidth" | "internalHeight"> & { readonly projection?: Projection };
  readonly world: { readonly renderScale: number };
}

export interface MinimapOptions {
  /** Draw the world as the view projects it, turning with the view (default north up). */
  iso?: boolean;
}

const CLASS_COLOUR: Record<string, string> = {
  motorway: "#f2c35b",
  trunk: "#e0a35a",
  primary: "#c9b48a",
  secondary: "#8f8a7a",
};

/** The ground a view shows, as cells: its four corners at the focus height, clockwise from the top left. */
export function viewOnGround(view: MinimapView): [number, number][] {
  const { x, y, rotation, projection, internalWidth: w, internalHeight: h } = view.camera;
  const rs = view.world.renderScale;
  return [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ].map(([sx, sy]) => {
    const [dx, dy] = unprojectAtHeight(sx!, sy!, 0, rotation, projection);
    return [x + dx / rs, y + dy / rs];
  });
}

export class Minimap {
  readonly iso: boolean;
  /** The view's rotation (`iso`): `draw` with a view sets it. */
  rotation: Rotation = 0;
  /** The view's projection (`iso`): `draw` with a view sets it, so turned views (D-205) turn the minimap too. */
  projection: Projection | undefined = undefined;
  private world = { cellsX: 1, cellsY: 1 };
  private roads: MinimapRoads | null = null;
  private landmarks: readonly { x: number; y: number }[] = [];
  private readonly bases = new Map<string, HTMLCanvasElement>();

  constructor(
    readonly canvas: HTMLCanvasElement,
    opts: MinimapOptions = {},
  ) {
    this.iso = opts.iso ?? false;
  }

  /** The world's size (cells), roads and landmarks; sizes the canvas (180 px wide north up, 200×100 `iso`). */
  setWorld(world: { cellsX: number; cellsY: number }, roads: MinimapRoads | null, landmarks: readonly { x: number; y: number }[]): void {
    const { cellsX, cellsY } = world;
    this.world = { cellsX, cellsY };
    this.roads = roads;
    this.landmarks = landmarks;
    this.bases.clear();
    // iso: a world of any shape is a diamond in a 2:1 box, as the view projects it
    const w = this.iso ? 200 : 180;
    this.canvas.width = w;
    this.canvas.height = this.iso ? w / 2 : Math.max(60, Math.min(200, Math.round((w * cellsY) / cellsX)));
  }

  /** Uniform pixel scale fitting the projected world inside the `iso` canvas box. */
  private isoScale(): number {
    const { cellsX: W, cellsY: H } = this.world;
    const { width: w, height: h } = this.canvas;
    if (!this.projection) return w / (16 * (W + H));
    let rx = 0;
    let ry = 0;
    for (const [x, y] of [[0, 0], [W, 0], [W, H], [0, H]] as const) {
      const p = project(x - W / 2, y - H / 2, 0, this.rotation, this.projection);
      rx = Math.max(rx, Math.abs(p.sx));
      ry = Math.max(ry, Math.abs(p.sy));
    }
    return Math.min(rx ? w / (2 * rx) : 1, ry ? h / (2 * ry) : 1);
  }

  /** Where a cell is on the map (canvas px). */
  toMap(x: number, y: number): [number, number] {
    const { cellsX: W, cellsY: H } = this.world;
    const { width: w, height: h } = this.canvas;
    if (!this.iso) return [(x * w) / W, (y * h) / H];
    const k = this.isoScale();
    const p = project(x - W / 2, y - H / 2, 0, this.rotation, this.projection);
    return [w / 2 + p.sx * k, h / 2 + p.sy * k];
  }

  /** The cell at a point of the map (canvas px, e.g. a click's `offsetX`, `offsetY`): `toMap` inverted. */
  toCell(px: number, py: number): [number, number] {
    const { cellsX: W, cellsY: H } = this.world;
    const { width: w, height: h } = this.canvas;
    if (!this.iso) return [(px * W) / w, (py * H) / h];
    const k = this.isoScale();
    const [dx, dy] = unprojectAtHeight((px - w / 2) / k, (py - h / 2) / k, 0, this.rotation, this.projection);
    return [W / 2 + dx, H / 2 + dy];
  }

  /** The roads and landmarks over the world's ground, in the current rotation and projection. */
  private base(): HTMLCanvasElement {
    const p = this.iso ? this.projection : undefined;
    const key = `${this.iso ? this.rotation : 0}:${p ? [...p.x, ...p.y].join(",") : ""}`;
    let base = this.bases.get(key);
    if (base) return base;
    if (this.bases.size >= 8) this.bases.clear();
    base = document.createElement("canvas");
    base.width = this.canvas.width;
    base.height = this.canvas.height;
    const ctx = base.getContext("2d")!;
    const { cellsX: W, cellsY: H } = this.world;
    ctx.fillStyle = "#1e1c2b";
    ctx.strokeStyle = "#3b3a4c";
    ctx.beginPath();
    for (const [x, y] of [[0, 0], [W, 0], [W, H], [0, H]] as const) ctx.lineTo(...this.toMap(x, y));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    for (const cls of ["secondary", "primary", "trunk", "motorway", ""]) {
      ctx.strokeStyle = CLASS_COLOUR[cls] ?? "#6d6a60";
      ctx.lineWidth = cls === "motorway" || cls === "trunk" ? 1.2 : 0.7;
      ctx.beginPath();
      for (const route of this.roads?.routes ?? []) {
        if (route.net !== "road") continue;
        const known = route.cls in CLASS_COLOUR;
        if ((cls && route.cls !== cls) || (!cls && known)) continue;
        for (let i = 0; i < route.pts.length; i += 3) {
          const [x, y] = this.toMap(route.pts[i]!, route.pts[i + 1]!);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    ctx.fillStyle = "#7fd0c8";
    for (const l of this.landmarks) {
      const [x, y] = this.toMap(l.x, l.y);
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
    this.bases.set(key, base);
    return base;
  }

  /**
   * The map with the player at a cell: an arrow along `heading` (radians in
   * the grid, 0 east) or a dot without one, in `colour` (default yellow).
   * With a `view`, an `iso` map turns to its rotation and projection, and the
   * ground on screen is outlined. Not drawn while the canvas has the class `hidden`.
   */
  draw(x: number, y: number, opts: { heading?: number; colour?: string; view?: MinimapView } = {}): void {
    if (this.canvas.classList.contains("hidden")) return;
    const { heading, colour = "#ffe36e", view } = opts;
    if (view && this.iso) {
      this.rotation = view.camera.rotation;
      this.projection = view.camera.projection;
    }
    const ctx = this.canvas.getContext("2d")!;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.base(), 0, 0);
    const [px, py] = this.toMap(x, y);
    ctx.fillStyle = colour;
    ctx.strokeStyle = "#141320";
    ctx.beginPath();
    if (heading === undefined) ctx.arc(px, py, 3, 0, 2 * Math.PI);
    else {
      const [hx, hy] = this.toMap(x + Math.cos(heading), y + Math.sin(heading));
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(hy - py, hx - px));
      ctx.moveTo(6, 0);
      ctx.lineTo(-4, 4);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-4, -4);
      ctx.closePath();
      ctx.restore();
    }
    ctx.fill();
    ctx.stroke();
    // over the player: on a large level the view is only a few pixels across
    if (view) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [cx, cy] of viewOnGround(view)) ctx.lineTo(...this.toMap(cx, cy));
      ctx.closePath();
      ctx.stroke();
    }
    if (this.iso) this.compass(ctx);
  }

  /** North (grid −y) as the view shows it: a needle in the top-left corner, which the diamond leaves empty. */
  private compass(ctx: CanvasRenderingContext2D): void {
    const [ax, ay] = this.toMap(0, 0);
    const [bx, by] = this.toMap(0, -1);
    const len = Math.hypot(bx - ax, by - ay);
    const [nx, ny] = [(bx - ax) / len, (by - ay) / len];
    const [cx, cy] = [16, 16];
    ctx.lineWidth = 2;
    for (const [end, colour] of [[-6, "#6d6a60"], [7, "#ffe36e"]] as const) {
      ctx.strokeStyle = colour;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + nx * end, cy + ny * end);
      ctx.stroke();
    }
    ctx.fillStyle = "#ffe36e";
    ctx.font = "bold 9px ui-monospace, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", cx + nx * 13, cy + ny * 13);
  }
}
