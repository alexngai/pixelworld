import type { WorldQuery, WorldView } from "@pixelworlds/engine";
import { toWorld, type Board } from "@pixelworlds/engine/boards";
import { riseAt, standAt, structureAt, type Arena, type Arrow, type Combat, type Mark } from "@pixelworlds/tactics";
import { band } from "./map";
import { PixelLayer, rgba } from "./pixels";

/**
 * The board over the city view in the screen's own pixels (D-156). Where
 * each cell is, a small cross at its middle, and the board's edge on the
 * ground; no grid of lines to lay over the city's own (D-233). What's marked
 * the view paints into the world as drawn (`cellDecal`): each marked cell's
 * ground, walls and roof tinted, a region of them (where a rig moves, what
 * the invaders strike) outlined once round the whole, over curbs, walls and
 * roofs; a marked cell a building hides is drawn here, dashed. On a roof,
 * what of the roof each cell holds is tinted in its height's colour and
 * edged (sampled from the building as drawn, D-227). The chosen cell
 * breathes. The pointer's and the keyboard's cells are
 * outlined, with lines down to the ground when they stand on a roof. A cell
 * hidden behind a building is outlined dashed, seen through it; a building
 * of the fight cut down in front of a unit (D-159) is outlined whole. A cell
 * the invaders will strike is striped red, and a building of theirs outlined
 * red whole (D-170). Arrows (an invader's aim, a push, a hint) are arcs with
 * heads, a dash running along them; cells invaders land on have a beacon within them;
 * the chosen cell pulses, a building struck flashes, a shot flies (D-171). Redrawn
 * every frame (the camera moves), on 2D canvases: no bakes, so the cursor moves
 * at once. What lies on the board (the grid, the marked cells, the buildings
 * picked out, where invaders land, the arrows, D-231) is laid under the units, the
 * view drawing it over the world and under its entities (`under`, D-226); what
 * flies or points (shots, lines of fire, the cursor) over everything.
 */

export interface GlassState {
  state: Combat;
  marks: readonly Mark[];
  cursor: number;
  hover: number;
  /** Cells the selected rig could strike from the cell pointed at (outlined, faint). */
  reach: readonly number[];
  /** Per cell: still hidden behind a building (dashed). */
  hidden: Uint8Array;
  /** The fight's buildings cut down (D-159), far to near, outlined whole; and how high their stumps stand (steps). */
  ghosts: readonly number[];
  stump: number;
  /** Arrows over the board (D-171). */
  arrows: readonly Arrow[];
  /** Cells invaders land on at the round's end. */
  arrivals: readonly number[];
  /** Buildings struck, by when (ms, `performance.now()`): each flashes a moment. */
  flashes: ReadonlyMap<number, number>;
  /** Shots in flight: from a cell to a cell, from when, for how long (ms). */
  shots: readonly Shot[];
  /** A strike looked at (D-191): the buildings it hurts (pulsing red), and the units it moves (a ghost sliding from cell to cell, again and again). */
  hurt?: readonly number[];
  slides?: readonly { from: number; to: number }[];
  /** Buildings a bonus objective names (D-199), outlined gold until it's met. */
  goals?: readonly number[];
  /** Cells the rig in hand would reach but for a climb (D-201): each with the climb onto it (m), Infinity when none is beside. */
  blocked?: ReadonlyMap<number, number>;
  /** Lines of fire (D-201): a shot's or a charge's, from the rig to what it strikes first or the board's edge. */
  lines?: readonly FireLine[];
}

/** A line of fire: from a cell to the one it ends on, and what it ends at. */
export interface FireLine {
  from: number;
  to: number;
  ends: "unit" | "wall" | "edge";
}

export interface Shot {
  from: number;
  to: number;
  t0: number;
  ms: number;
  kind: Mark["kind"];
}

const COLOUR: Record<Mark["kind"], string> = {
  move: "89,195,106",
  attack: "242,193,78",
  danger: "229,72,77",
  select: "255,255,255",
  ally: "127,200,255",
  enemy: "255,122,107",
  info: "242,193,78",
};
/** How a building of the fight is drawn whole: its roof's edge (alpha, glow, width), its corners down, the faint panes of its sides and roof. */
interface Whole {
  edge: number;
  glow: number;
  width: number;
  corner: number;
  pane: number;
  roof: number;
}
const GLASS: Whole = { edge: 0.5, glow: 6, width: 1.2, corner: 0.2, pane: 0.012, roof: 0.03 };
const GLASS_LIT: Whole = { edge: 0.95, glow: 10, width: 1.8, corner: 0.55, pane: 0.08, roof: 0.14 };
/** A building the invaders will strike (D-170): outlined, barely filled (its roof is striped). */
const THREAT: Whole = { edge: 1, glow: 10, width: 2.2, corner: 0.85, pane: 0.14, roof: 0.22 };
/** The rest of a building struck (D-192): outlined faintly. */
const THREAT_FAINT: Whole = { edge: 0.35, glow: 3, width: 1, corner: 0.15, pane: 0, roof: 0 };
/** A building a bonus objective names (D-199). */
const GOAL: Whole = { edge: 0.8, glow: 8, width: 1.6, corner: 0.5, pane: 0.04, roof: 0.1 };
/** A building struck (D-171): white, fading. */
const FLASH_MS = 450;
/** Arrows' colours by what they mean: an invader's aim red, a push or a move blue, a hint's strike yellow. */
const ARROW: Partial<Record<Mark["kind"], string>> = { attack: "235,70,60", move: "150,210,255", info: "242,193,78" };
const FILL: Partial<Record<Mark["kind"], number>> = { move: 0.26, attack: 0.34, info: 0.16, select: 0.12, ally: 0.18, enemy: 0.18 };

/** A roof cell's sample points a side (D-228), and how far a point's drawn top may lie from where a unit there stands and be its roof (m). */
export const ROOF_N = 8;
const ROOF_TOL_M = 2;

/** What of its roof a cell holds (D-228), in board cells: rectangles (x0, x1, y0, y1 each), and segments (x0, y0, x1, y1 each). */
interface RoofCell {
  runs: number[];
  /** Where the roof ends: it drops, or another building's begins. */
  rims: number[];
  /** Where it runs on into the next cell to the right or below: the grid on the roof, each line once. */
  seams: number[];
  /** The rims and its seams all round: the cell's own outline on the roof. */
  outline: number[];
}

/** How far over or under a cell's ground and roof a surface may stand and be the cell's, painted with it (D-233), m. */
const PAINT_TOL_M = 2;
/** How far a cell's cross reaches each way along the board's two sides (D-233), cells: lying flat on the ground, as the city is drawn. */
const CROSS_ARM = 0.1;
/** The lines between cells, painted into the city as it's drawn (D-233): faint, the board edge's light colour. */
const GRID = [232 / 255, 220 / 255, 188 / 255, 0.3] as const;
/** How a mark paints its cell (D-233): its tint (the strongest a cell has wins), striped for a strike. */
const PAINT: Record<Mark["kind"], { rank: number; tint: number }> = {
  ally: { rank: 0, tint: 0.28 },
  enemy: { rank: 1, tint: 0.28 },
  info: { rank: 2, tint: 0.25 },
  move: { rank: 3, tint: 0.34 },
  attack: { rank: 4, tint: 0.4 },
  select: { rank: 5, tint: 0.42 },
  danger: { rank: 6, tint: 0.6 },
};

/**
 * Each cell's lowest and highest surface to paint (D-233), steps: its ground,
 * and the top of its building standing as drawn (the highest of its model's
 * tops over the cell), each with PAINT_TOL_M to spare; a building beside the
 * board, taller, isn't painted where it overhangs a cell.
 */
function cellHeights(a: Arena, board: Board, query: WorldQuery, alive: (sid: number) => boolean): Float32Array {
  const out = new Float32Array(a.w * a.h * 2);
  const tol = PAINT_TOL_M / a.metersPerStep;
  for (let k = 0; k < a.w * a.h; k++) {
    const ground = a.height[k]!;
    const sid = a.struct[k]!;
    let top = ground;
    if (sid >= 0 && alive(sid)) {
      top = a.roof[k]!;
      const want = a.structures[sid]?.object ?? -1;
      const [i, j] = [k % a.w, Math.floor(k / a.w)];
      for (const [u, v] of [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.85, 0.85], [0.15, 0.85]] as const) {
        const p = toWorld(board, { x: i + u, y: j + v });
        for (const o of query.objectsAt(p.x, p.y, { drawn: true })) if (o.index === want && o.top !== null) top = Math.max(top, o.top);
      }
    }
    out.set([ground - tol, top + tol], k * 2);
  }
  return out;
}

/** Which of a board's sample points (ROOF_N a cell side) are their cell's roof: its building drawn within ROOF_TOL_M of where a unit stands (D-227). */
function roofMask(a: Arena, board: Board, query: WorldQuery): Uint8Array {
  const n = ROOF_N;
  const W = a.w * n;
  const on = new Uint8Array(W * a.h * n);
  const tol = ROOF_TOL_M / a.metersPerStep;
  for (let k = 0; k < a.w * a.h; k++) {
    const sid = a.struct[k]!;
    if (sid < 0) continue;
    const want = a.structures[sid]?.object ?? -1;
    const [i, j] = [k % a.w, Math.floor(k / a.w)];
    let any = false;
    for (let v = 0; v < n; v++)
      for (let u = 0; u < n; u++) {
        const p = toWorld(board, { x: i + (u + 0.5) / n, y: j + (v + 0.5) / n });
        if (query.objectsAt(p.x, p.y, { drawn: true }).some((o) => (want < 0 || o.index === want) && o.top !== null && Math.abs(o.top - a.roof[k]!) <= tol)) {
          on[(j * n + v) * W + i * n + u] = 1;
          any = true;
        }
      }
    // none of it found where it stands: the whole cell
    if (!any) for (let v = 0; v < n; v++) on.fill(1, (j * n + v) * W + i * n, (j * n + v) * W + i * n + n);
  }
  return on;
}

/** Each standing building's cell's roof (D-228), from the mask: rows of points run together, edges along a side merged. */
export function roofCells(a: Arena, on: Uint8Array, alive: (sid: number) => boolean): Map<number, RoofCell> {
  const n = ROOF_N;
  const W = a.w * n;
  const H = a.h * n;
  const cellOf = (x: number, y: number) => Math.floor(y / n) * a.w + Math.floor(x / n);
  const live = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && on[y * W + x] === 1 && alive(a.struct[cellOf(x, y)]!);
  const out = new Map<number, RoofCell>();
  for (let k = 0; k < a.w * a.h; k++) {
    const sid = a.struct[k]!;
    if (sid < 0 || !alive(sid)) continue;
    const r: RoofCell = { runs: [], rims: [], seams: [], outline: [] };
    const [x0, y0] = [(k % a.w) * n, Math.floor(k / a.w) * n];
    // from a point toward the next: 0 nothing (off the roof, or the same cell's roof), 1 a rim, 2 a seam
    const edge = (x: number, y: number, dx: number, dy: number) => {
      if (!live(x, y)) return 0;
      if (!live(x + dx, y + dy)) return 1;
      const kb = cellOf(x + dx, y + dy);
      if (kb === k) return 0;
      return a.struct[kb] === sid && Math.abs(a.roof[kb]! - a.roof[k]!) * a.metersPerStep < 0.5 ? 2 : 1;
    };
    const put = (t: number, forward: boolean, s: [number, number, number, number]) => {
      if (!t) return;
      const seg = s.map((v) => v / n);
      r.outline.push(...seg);
      if (t === 1) r.rims.push(...seg);
      else if (forward) r.seams.push(...seg);
    };
    for (let m = 0; m < n; m++) {
      // along row m (and down column m): each side's edges, a run of one kind at a time
      for (const d of [-1, 1]) {
        let [hs, ht, vs, vt] = [0, 0, 0, 0];
        for (let e = 0; e <= n; e++) {
          const h = e < n ? edge(x0 + e, y0 + m, 0, d) : -1;
          if (h !== ht) {
            const yy = y0 + m + (d > 0 ? 1 : 0);
            put(ht, d > 0, [x0 + hs, yy, x0 + e, yy]);
            [hs, ht] = [e, h];
          }
          const v = e < n ? edge(x0 + m, y0 + e, d, 0) : -1;
          if (v !== vt) {
            const xx = x0 + m + (d > 0 ? 1 : 0);
            put(vt, d > 0, [xx, y0 + vs, xx, y0 + e]);
            [vs, vt] = [e, v];
          }
        }
      }
      let start = -1;
      for (let e = 0; e <= n; e++) {
        const in_ = e < n && live(x0 + e, y0 + m);
        if (in_ && start < 0) start = e;
        else if (!in_ && start >= 0) {
          r.runs.push((x0 + start) / n, (x0 + e) / n, (y0 + m) / n, (y0 + m + 1) / n);
          start = -1;
        }
      }
    }
    out.set(k, r);
  }
  return out;
}

/** The pixel indicators' outline, highlight and ghost (D-193). */
const DARK = rgba(14, 12, 26);
const WHITE = rgba(255, 255, 255);
const GHOST = rgba(150, 210, 255);
/** A dotted flight's second colour, by turns with the arrow's (D-194). */
const DOT2 = rgba(255, 240, 200);
/** "r,g,b" as the pixel layer's colour. */
const pixelColour = (rgb: string) => {
  const [r, g, b] = rgb.split(",").map(Number) as [number, number, number];
  return rgba(r, g, b);
};
/** A pixel diamond (|dx| + |dy| ≤ r) centred on a pixel. */
const diamond = (px: PixelLayer, x: number, y: number, r: number, c: number) => {
  for (let j = -r; j <= r; j++) for (let i = -(r - Math.abs(j)); i <= r - Math.abs(j); i++) px.set(x + i, y + j, c);
};

export class BoardGlass {
  readonly el: HTMLCanvasElement;
  /** What lies on the board, for the view to lay under its entities (D-226): the view's canvas's size. */
  readonly under = document.createElement("canvas");
  private s: GlassState | null = null;
  private readonly px = new PixelLayer();
  private readonly pxUnder = new PixelLayer();
  /** The roofs' sample mask, sampled once an arena (D-228); and their cells, for the buildings standing. */
  private mask: { arena: Arena; on: Uint8Array } | null = null;
  private roofs: { key: string; cells: Map<number, RoofCell> } | null = null;
  /** The cells' heights to paint, for the buildings standing (D-233); and what was last sent to the view. */
  private heights: { arena: Arena; key: string; heights: Float32Array } | null = null;
  private painted = "";

  constructor(
    parent: HTMLElement,
    private readonly view: WorldView,
    private readonly board: Board,
  ) {
    this.el = document.createElement("canvas");
    this.el.className = "glass";
    parent.before(this.el);
  }

  set(s: GlassState): void {
    this.s = s;
  }

  /** Draw both canvases where the camera is now; the one under the units returned. */
  frame(): HTMLCanvasElement {
    const s = this.s;
    const canvas = this.view.canvas;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (this.el.width !== Math.round(W * dpr) || this.el.height !== Math.round(H * dpr)) {
      this.el.width = Math.round(W * dpr);
      this.el.height = Math.round(H * dpr);
    }
    const over = this.el.getContext("2d")!;
    over.setTransform(dpr, 0, 0, dpr, 0, 0);
    over.clearRect(0, 0, W, H);
    const u = this.under;
    if (u.width !== canvas.width || u.height !== canvas.height) [u.width, u.height] = [canvas.width, canvas.height];
    let g = u.getContext("2d")!;
    g.setTransform(u.width / W, 0, 0, u.height / H, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!s) return u;
    const c = s.state;
    const a = c.arena;
    const { camera } = this.view;
    if (this.mask?.arena !== a) [this.mask, this.roofs] = [{ arena: a, on: roofMask(a, this.board, this.view.query) }, null];
    const key = a.structures.map((_, sid) => (c.structHp[sid]! > 0 ? 1 : 0)).join("");
    if (this.roofs?.key !== key) this.roofs = { key, cells: roofCells(a, this.mask!.on, (sid) => c.structHp[sid]! > 0) };
    const roofs = this.roofs.cells;
    const quad = (k: number, h: number, inset = 0): [number, number][] =>
      [
        [inset, inset],
        [1 - inset, inset],
        [1 - inset, 1 - inset],
        [inset, 1 - inset],
      ].map(([di, dj]) => {
        const p = toWorld(this.board, { x: (k % a.w) + di!, y: Math.floor(k / a.w) + dj! });
        const q = camera.project(p.x, p.y, h);
        return [q.x, q.y];
      });
    const path = (pts: [number, number][]) => {
      g.beginPath();
      pts.forEach(([x, y], n) => (n ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
    };
    const lift = 0.08;
    const now = performance.now();
    const centre = (k: number) => toWorld(this.board, { x: (k % a.w) + 0.5, y: Math.floor(k / a.w) + 0.5 });
    // an arrow's or a shot's path (D-171): from above where a unit stands to the cell struck, arcing over what's between when it's a
    // shot, low when it's a push or a move
    const arc = (ka: number, kb: number, high: boolean, low = false) => {
      const pa = centre(ka);
      const pb = centre(kb);
      const ha = standAt(c, ka) + 1;
      // the arc comes down on the cell's own plane, where its marker is (D-192)
      const hb = standAt(c, kb) + 0.1;
      const len = Math.hypot(pb.x - pa.x, pb.y - pa.y);
      const up = high ? (low ? Math.max(0.8, len * 0.3) : Math.max(1.5, len * 0.8)) + Math.abs(hb - ha) * 0.3 : 0.5 + Math.abs(hb - ha) * 0.3;
      return (f: number) => {
        const q = camera.project(pa.x + (pb.x - pa.x) * f, pa.y + (pb.y - pa.y) * f, ha + (hb - ha) * f + up * 4 * f * (1 - f));
        return [q.x, q.y] as [number, number];
      };
    };
    // a point of the board (cells, continuous) at a height, on screen
    const plane = (x: number, y: number, h: number): [number, number] => {
      const p = toWorld(this.board, { x, y });
      const q = camera.project(p.x, p.y, h);
      return [q.x, q.y];
    };
    // a straight run from part of the way from one cell's middle toward another's to further along it, rising from one height to another
    const toward = (ka: number, kb: number, f0: number, f1: number, ha: number, hb: number) => {
      const pa = centre(ka);
      const pb = centre(kb);
      return (f: number) => {
        const e = f0 + (f1 - f0) * f;
        const q = camera.project(pa.x + (pb.x - pa.x) * e, pa.y + (pb.y - pa.y) * e, ha + (hb - ha) * f);
        return [q.x, q.y] as [number, number];
      };
    };
    // hazard stripes across a cell (D-170): bands running corner to corner, across its sides, every other one filled (D-231)
    const stripes = (pts: [number, number][], rgb: string, alpha: number) => {
      const at = (u: number, v: number): [number, number] => [
        pts[0]![0] + u * (pts[1]![0] - pts[0]![0]) + v * (pts[3]![0] - pts[0]![0]),
        pts[0]![1] + u * (pts[1]![1] - pts[0]![1]) + v * (pts[3]![1] - pts[0]![1]),
      ];
      g.save();
      path(pts);
      g.clip();
      g.fillStyle = `rgba(${rgb},${alpha})`;
      // bands of u + v, a twelfth of the cell's diagonal wide, each long enough to cross the cell
      const n = 12;
      for (let b = 0; b < n; b += 2) {
        const [t0, t1] = [(2 * b) / n, (2 * (b + 1)) / n];
        path([at(t0 + 1, -1), at(t0 - 1, 1), at(t1 - 1, 1), at(t1 + 1, -1)]);
        g.fill();
      }
      g.restore();
      // the cell's own outline the path again, for its edge
      path(pts);
    };
    // a cell's roof's runs as one shape (for a fill or a clip), and segments as one path, at a height
    const runs = (r: number[], h: number) => {
      g.beginPath();
      for (let n = 0; n < r.length; n += 4) {
        const [x0, x1, y0, y1] = [r[n]!, r[n + 1]!, r[n + 2]!, r[n + 3]!];
        g.moveTo(...plane(x0, y0, h));
        g.lineTo(...plane(x1, y0, h));
        g.lineTo(...plane(x1, y1, h));
        g.lineTo(...plane(x0, y1, h));
        g.closePath();
      }
    };
    const segs = (r: number[], h: number) => {
      g.beginPath();
      for (let n = 0; n < r.length; n += 4) {
        g.moveTo(...plane(r[n]!, r[n + 1]!, h));
        g.lineTo(...plane(r[n + 2]!, r[n + 3]!, h));
      }
    };
    // the ground under every cell
    const base = (k: number) => a.height[k]!;
    // what's marked painted into the city by the view (D-233): each cell tinted, a region outlined once round the whole
    this.paint(s);
    // the board's own edge on the ground: each outer side of its border cells, light over a dark line, so the board reads against
    // the city round it
    for (const [rgb, width] of [["14,12,26", 4.5], ["232,220,188", 2]] as const) {
      g.lineWidth = width;
      for (let k = 0; k < a.w * a.h; k++) {
        const i = k % a.w;
        const j = Math.floor(k / a.w);
        const q = quad(k, base(k) + lift);
        const seen = !s.hidden[k] && !(structureAt(c, k) >= 0 && standAt(c, k) - base(k) > 1);
        g.setLineDash(seen ? [] : [4, 3]);
        g.strokeStyle = `rgba(${rgb},${seen ? 0.85 : 0.45})`;
        ([[j === 0, 0, 1], [i === a.w - 1, 1, 2], [j === a.h - 1, 2, 3], [i === 0, 3, 0]] as const).forEach(([outer, p, r]) => {
          if (!outer) return;
          g.beginPath();
          g.moveTo(...q[p]!);
          g.lineTo(...q[r]!);
          g.stroke();
        });
      }
    }
    g.setLineDash([]);
    // what of its roof each cell holds (D-228), in its height's colour (D-201, as the map's, D-163): tinted, edged where it ends, so
    // what a rig climbs onto reads on the board (the cells' corners on it are painted, D-233)
    for (const [k, r] of roofs) {
      const h = standAt(c, k) + lift;
      const colour = band(riseAt(c, k)).colour;
      runs(r.runs, h);
      g.fillStyle = `${colour}${s.hidden[k] ? "14" : "24"}`;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = `${colour}${s.hidden[k] ? "66" : "b3"}`;
      segs(r.rims, h);
      g.stroke();
    }
    // a building of the fight whole, from its foot to its roof: the roof faintly filled, its outer sides as faint panes, the roof's
    // edge plainly, its corners down faintly
    // `only`: just these of its cells, each a column from its foot to its roof (D-192)
    const building = (id: number, rgb: string, w: Whole, foot: (k: number) => number, only?: ReadonlySet<number>) => {
      const st = a.structures[id];
      if (!st || c.structHp[id]! <= 0) return;
      const mine = new Set(only ? st.cells.filter((k) => only.has(k)) : st.cells);
      for (const k of mine) {
        const i = k % a.w;
        const j = Math.floor(k / a.w);
        const roof = quad(k, standAt(c, k));
        const base = quad(k, foot(k));
        path(roof);
        g.fillStyle = `rgba(${rgb},${w.roof})`;
        g.fill();
        ([[i, j - 1, 0, 1], [i + 1, j, 1, 2], [i, j + 1, 2, 3], [i - 1, j, 3, 0]] as const).forEach(([ni, nj, p, q]) => {
          if (ni >= 0 && nj >= 0 && ni < a.w && nj < a.h && mine.has(nj * a.w + ni)) return;
          path([roof[p]!, roof[q]!, base[q]!, base[p]!]);
          g.fillStyle = `rgba(${rgb},${w.pane})`;
          g.fill();
          g.strokeStyle = `rgba(${rgb},${w.edge})`;
          g.shadowColor = `rgba(${rgb},0.8)`;
          g.shadowBlur = w.glow;
          g.lineWidth = w.width;
          g.beginPath();
          g.moveTo(...roof[p]!);
          g.lineTo(...roof[q]!);
          g.stroke();
          g.strokeStyle = `rgba(${rgb},${w.corner})`;
          g.shadowBlur = 0;
          g.lineWidth = 1.2;
          g.beginPath();
          g.moveTo(...roof[p]!);
          g.lineTo(...base[p]!);
          g.stroke();
        });
      }
    };
    // the fight's buildings cut down (D-159): as glass, from the stump; the looked-at one brighter
    const focus = s.hover >= 0 ? s.hover : s.cursor;
    const focused = focus >= 0 ? a.struct[focus]! : -1;
    // the invaders' targets among the buildings (D-170): red, whole, from the ground, over the glass
    const threatened = new Set(s.marks.filter((m) => m.kind === "danger").map((m) => a.struct[m.j * a.w + m.i]!).filter((id) => id >= 0));
    g.save();
    for (const id of s.ghosts) if (!threatened.has(id)) building(id, "170,215,255", id === focused ? GLASS_LIT : GLASS, (k) => a.height[k]! + s.stump);
    // a building the invaders strike (D-192): the cells struck red, each its column from the ground to the roof; the rest of the
    // building outlined faintly, so it still reads as the one building whose hit points they take
    const struck = new Set(s.marks.filter((m) => m.kind === "danger").map((m) => m.j * a.w + m.i));
    // a building a bonus objective names (D-199): gold, whole, under the red of a strike on it
    for (const id of s.goals ?? []) building(id, "255,209,102", GOAL, (k) => a.height[k]!);
    for (const id of threatened) {
      building(id, COLOUR.danger, THREAT_FAINT, (k) => a.height[k]!);
      building(id, COLOUR.danger, THREAT, (k) => a.height[k]!, struck);
    }
    g.restore();
    // marked cells a building hides (the view paints the rest, D-233): see-through fills, glowing edges, dashed; and the chosen cell's
    // breath
    for (const m of s.marks) {
      const k = m.j * a.w + m.i;
      if (!s.hidden[k] && m.kind !== "select") continue;
      const rgb = COLOUR[m.kind];
      const fill = s.hidden[k] ? FILL[m.kind] : 0;
      const h = standAt(c, k) + lift;
      const pts = quad(k, h, 0.04);
      // on a roof, just what of the roof the cell holds (D-228), outlined round it; and its place on the ground's grid glows
      // too, fainter and dashed (seen through the building), so where it is on the board reads at a glance
      const roof = structureAt(c, k) >= 0 ? roofs.get(k) : undefined;
      if (roof && h - lift - base(k) > 1) {
        path(quad(k, base(k) + lift, 0.04));
        if (fill) {
          g.fillStyle = `rgba(${rgb},${fill * 0.25})`;
          g.fill();
        }
        g.save();
        g.shadowColor = `rgba(${rgb},0.8)`;
        g.shadowBlur = 6;
        g.setLineDash([4, 3]);
        g.strokeStyle = `rgba(${rgb},0.6)`;
        g.lineWidth = 1.5;
        g.stroke();
        g.restore();
      }
      if (roof) {
        g.save();
        runs(roof.runs, h);
        g.clip();
      }
      path(pts);
      if (fill) {
        g.fillStyle = `rgba(${rgb},${fill * 0.7})`;
        g.fill();
      }
      if (m.kind === "danger") stripes(pts, rgb, 0.32);
      if (roof) {
        g.restore();
        segs(roof.outline, h);
      }
      g.save();
      // the chosen cell breathes
      const pulse = m.kind === "select" ? 0.5 + 0.5 * Math.sin(now / 240) : 0;
      g.shadowColor = `rgba(${rgb},0.9)`;
      g.shadowBlur = 8 + 10 * pulse;
      g.setLineDash(s.hidden[k] ? [4, 3] : []);
      // a unit's cell a base in its side's colour, plainer than the cells it could move to or strike
      const unit = m.kind === "ally" || m.kind === "enemy";
      g.strokeStyle = `rgba(${rgb},${unit ? 0.95 : 0.85})`;
      g.lineWidth = m.kind === "select" ? 2.2 + 1.3 * pulse : unit ? 2.4 : 1.5;
      g.stroke();
      g.restore();
    }
    // buildings struck just now: white, fading
    g.save();
    for (const [id, t0] of s.flashes) {
      const f = 1 - (now - t0) / FLASH_MS;
      if (f > 0) building(id, "255,255,255", { edge: f, glow: 16, width: 3, corner: f * 0.8, pane: 0.22 * f, roof: 0.3 * f }, (k) => a.height[k]!);
    }
    // buildings the strike looked at would hurt (D-191): red, breathing
    const breath = 0.5 + 0.5 * Math.sin(now / 160);
    for (const id of s.hurt ?? []) building(id, "255,90,80", { edge: 0.6 + 0.4 * breath, glow: 8 + 10 * breath, width: 2.4, corner: 0.6, pane: 0.06 + 0.12 * breath, roof: 0.1 + 0.2 * breath }, (k) => a.height[k]!);
    g.restore();
    // where invaders land at the round's end, kept within the cell (D-231): rings closing in from its edge to its middle, and marks
    // falling to its middle from its far corner
    for (const k of s.arrivals) {
      const h = standAt(c, k) + lift;
      const cell = quad(k, h);
      g.save();
      path(cell);
      g.clip();
      g.fillStyle = "rgba(255,170,60,0.12)";
      g.fill();
      g.lineWidth = 2;
      g.shadowColor = "rgba(255,170,60,0.9)";
      g.shadowBlur = 6;
      for (let r = 0; r < 2; r++) {
        const ph = (now / 1400 + r / 2) % 1;
        path(quad(k, h, 0.04 + 0.36 * ph));
        g.strokeStyle = `rgba(255,170,60,${0.9 * Math.min(1, ph * 3) * (1 - ph)})`;
        g.stroke();
      }
      const p = centre(k);
      const mid = camera.project(p.x, p.y, h);
      const top = cell.reduce((t, q) => (q[1] < t[1] ? q : t));
      const half = (Math.max(...cell.map((q) => q[0])) - Math.min(...cell.map((q) => q[0]))) / 2;
      g.shadowBlur = 0;
      g.strokeStyle = "rgba(255,190,90,0.9)";
      g.lineWidth = 2;
      for (let n = 0; n < 2; n++) {
        const f = (now / 900 + n / 2) % 1;
        const [x, y] = [top[0] + (mid.x - top[0]) * f, top[1] + (mid.y - top[1]) * f];
        const w = half * 0.22;
        g.globalAlpha = Math.min(1, f * 4) * (1 - f * 0.6);
        g.beginPath();
        g.moveTo(x - w, y - w * 0.8);
        g.lineTo(x, y);
        g.lineTo(x + w, y - w * 0.8);
        g.stroke();
      }
      g.restore();
    }
    // the action indicators as pixel art (D-193): arrows, where a strike lands, a push's ghost, a shot; drawn pixel by pixel at the
    // world's own pixel size (a render pixel is `zoom` device pixels, as the city and the units are drawn), flat over the screen, and
    // laid on unsmoothed. The arrows lie under the units (D-231), so a unit stands over the arrow it strikes along
    const P = Math.max(1, Math.round(camera.zoom));
    // laid on the city's own pixels, not the screen's: the view's top-left falls between art pixels as it pans, by (fx, fy) of
    // one (the world's (0, 0, 0) projects to it, negated), so the layers are a pixel larger and drawn that much up and left; a
    // mark then keeps its shape and moves with the city rather than redrawn on a grid of its own each frame (it jittered)
    const o = camera.project(0, 0, 0);
    const [fx, fy] = [-o.x, -o.y].map((v) => ((((v * dpr) / P) % 1) + 1) % 1) as [number, number];
    const [pw, ph] = [Math.ceil((W * dpr) / P) + 1, Math.ceil((H * dpr) / P) + 1];
    let px = this.pxUnder;
    px.begin(pw, ph);
    const lo = ([x, y]: [number, number]): [number, number] => [(x * dpr) / P + fx, (y * dpr) / P + fy];
    const beat = Math.floor(now / 70);
    // a cross lying flat at a board point (D-233): its arms along the board's sides as the city's own edges are drawn, each stepped out
    // from the middle pixel and mirrored back, so the two halves match
    const flatCross = (bx: number, by: number, h: number, reach: number) => {
      const at = (x: number, y: number) => {
        const w = toWorld(this.board, { x, y });
        const q = camera.project(w.x, w.y, h);
        return lo([q.x, q.y]);
      };
      const [x, y] = at(bx, by).map(Math.round) as [number, number];
      const arm = (p: [number, number]) =>
        PixelLayer.line(0, 0, p[0] - x, p[1] - y).flatMap(([i, j]) => [[x + i, y + j], [x - i, y - j]] as [number, number][]);
      return [...arm(at(bx + reach, by)), ...arm(at(bx, by + reach))];
    };
    // a cross at each cell's middle where a unit stands, so each cell is found without a grid to fit the city to; with a soft shadow a
    // pixel under it, not an outline, so it marks the cell without drawing over the city; fainter, unshadowed, where a building hides it
    for (let k = 0; k < a.w * a.h; k++) {
      const cross = flatCross((k % a.w) + 0.5, Math.floor(k / a.w) + 0.5, standAt(c, k) + lift, CROSS_ARM);
      if (!s.hidden[k]) {
        const on = new Set(cross.map(([i, j]) => i * 4096 + j));
        for (const [i, j] of cross) if (!on.has(i * 4096 + j + 1)) px.set(i, j + 1, rgba(14, 12, 26, 90));
      }
      for (const [i, j] of cross) px.set(i, j, s.hidden[k] ? rgba(232, 220, 188, 60) : rgba(232, 220, 188, 150));
    }
    for (const ar of s.arrows) {
      const ka = ar.from[1] * a.w + ar.from[0];
      const kb = ar.to[1] * a.w + ar.to[0];
      const colour = pixelColour(ARROW[ar.kind] ?? COLOUR[ar.kind]);
      // its style (D-192): a ranged strike arcs onto the cell's plane; a blow is short and level, from the striker into the face of
      // the cell it hits; a move or a push runs straight from cell to cell
      const style = ar.style ?? (ar.kind === "move" ? "path" : "arc");
      // a blow (D-194): a thick arrow lying on the striker's own plane, from its cell across the edge into the cell it hits, nudging
      // forward and back
      if (style === "flat") {
        const h = standAt(c, ka) + lift;
        const [ai, aj, bi, bj] = [ka % a.w, Math.floor(ka / a.w), kb % a.w, Math.floor(kb / a.w)];
        const [ux, uy] = [Math.sign(bi - ai), Math.sign(bj - aj)];
        const nudge = 0.05 * Math.sin(now / 180);
        // along the blow from the striker's middle (0) to the target's (1), across it either way
        const on = (along: number, across: number) => lo(plane(ai + 0.5 + ux * (along + nudge) - uy * across, aj + 0.5 + uy * (along + nudge) + ux * across, h));
        const shape = (grow: number): [number, number][] => [
          on(0.12 - grow, -0.11 - grow),
          on(0.46, -0.11 - grow),
          on(0.46 - grow * 0.5, -0.27 - grow),
          on(0.82 + grow * 1.6, 0),
          on(0.46 - grow * 0.5, 0.27 + grow),
          on(0.46, 0.11 + grow),
          on(0.12 - grow, 0.11 + grow),
        ];
        px.fill(shape(0.05), DARK);
        px.fill(shape(0), colour);
        continue;
      }
      const at = style === "arc" || style === "shot" ? arc(ka, kb, true, style === "shot") : toward(ka, kb, 0, 1, standAt(c, ka) + 0.4, standAt(c, kb) + 0.4);
      // where an arc comes down: the cell marked (sparsely dithered, a one-pixel edge blinking), so which one it is reads at once
      if (style === "arc" || style === "shot") {
        const q = quad(kb, standAt(c, kb) + lift, 0.14).map(lo);
        px.fill(q, colour, 4);
        const blink = Math.floor(now / 380) % 2 ? colour : WHITE;
        for (const [x, y] of PixelLayer.path([...q, q[0]!])) px.set(x, y, blink);
      }
      const pts: [number, number][] = [];
      for (let n = 0; n <= 24; n++) pts.push(lo(at(n / 24)));
      // a shot, a lob or a lift (D-194): dots along its flight, evenly spaced on screen, two colours by turns, drifting toward where it lands
      if (style === "arc" || style === "shot") {
        const fine: [number, number][] = [];
        for (let n = 0; n <= 96; n++) fine.push(lo(at(n / 96)));
        const gap = 5;
        const drift = (now / 90) % (gap * 2);
        let run = 0;
        for (let n = 1; n < fine.length; n++) {
          const [x0, y0] = fine[n - 1]!;
          const [x1, y1] = fine[n]!;
          const d = Math.hypot(x1 - x0, y1 - y0);
          // each dot where the distance run passes the next mark
          for (let m = Math.ceil((run - drift) / gap); m * gap + drift <= run + d; m++) {
            const f = (m * gap + drift - run) / (d || 1);
            if (f < 0 || f > 1) continue;
            const [x, y] = [Math.round(x0 + (x1 - x0) * f), Math.round(y0 + (y1 - y0) * f)];
            px.dot(x, y, 4, DARK);
            px.dot(x, y, 2, m % 2 ? colour : DOT2);
          }
          run += d;
        }
        continue;
      }
      // the shaft stops where the head begins, its head a pixel triangle along its last stretch
      const tip = pts[pts.length - 1]!;
      let back = pts.length - 1;
      while (back > 0 && Math.hypot(pts[back]![0] - tip[0], pts[back]![1] - tip[1]) < 2.5) back--;
      const shaft = PixelLayer.path(pts.slice(0, back + 1));
      const base = pts[back]!;
      const len = Math.hypot(tip[0] - base[0], tip[1] - base[1]) || 1;
      const [dx, dy] = [(tip[0] - base[0]) / len, (tip[1] - base[1]) / len];
      const head = (grow: number): [number, number][] => [
        [tip[0] + dx * grow, tip[1] + dy * grow],
        [base[0] - dy * (1.8 + grow) - dx * grow, base[1] + dx * (1.8 + grow) - dy * grow],
        [base[0] + dy * (1.8 + grow) - dx * grow, base[1] - dx * (1.8 + grow) - dy * grow],
      ];
      // a one-pixel line inside a one-pixel outline
      for (const [x, y] of shaft) px.dot(x, y, 3, DARK);
      px.fill(head(0.9), DARK);
      for (const [x, y] of shaft) px.set(x, y, colour);
      px.fill(head(0), colour);
      // a dash running along it toward the head
      shaft.forEach(([x, y], i) => {
        if ((((i - beat) % 6) + 6) % 6 === 0) px.set(x, y, WHITE);
      });
    }
    g.save();
    g.setTransform(u.width / (W * dpr), 0, 0, u.height / (H * dpr), 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(px.end(), -fx * P, -fy * P, px.w * P, px.h * P);
    g.restore();
    // from here, over the units
    g = over;
    px = this.px;
    px.begin(pw, ph);
    // units the strike looked at would move (D-191): a ghost of each sliding along its arrow, easing in, again and again
    for (const sl of s.slides ?? []) {
      const at = toward(sl.from, sl.to, 0, 1, standAt(c, sl.from) + 0.4, standAt(c, sl.to) + 0.4);
      const t = (now / 1100) % 1;
      if (t > 0.85) continue;
      const [x, y] = lo(at(1 - (1 - Math.min(1, t / 0.7)) ** 3));
      diamond(px, x, y, 3, DARK);
      diamond(px, x, y, 2, GHOST);
      px.set(x, y, WHITE);
    }
    // shots in flight: a bright pixel ball along the arc, a short trail behind
    for (const sh of s.shots) {
      const f = (now - sh.t0) / sh.ms;
      if (f < 0 || f > 1) continue;
      const at = arc(sh.from, sh.to, true);
      const colour = pixelColour(ARROW[sh.kind] ?? COLOUR[sh.kind]);
      for (let n = 3; n >= 1; n--) {
        const [x, y] = lo(at(Math.max(0, f - 0.05 * n)));
        px.set(x, y, colour);
      }
      const [x, y] = lo(at(f));
      px.dot(x, y, 3, colour);
      px.set(x, y, WHITE);
    }
    // lines of fire (D-201): level at the rig's height, from it to what stops the shot (a unit: yellow, to its middle; a building:
    // white, to its face, with a bar) or out to the board's edge (faint)
    for (const ln of s.lines ?? []) {
      const ha = standAt(c, ln.from) + 0.6;
      const [fi, fj, ti, tj] = [ln.from % a.w, Math.floor(ln.from / a.w), ln.to % a.w, Math.floor(ln.to / a.w)];
      const len = Math.max(Math.abs(ti - fi), Math.abs(tj - fj)) || 1;
      const stop = ln.ends === "wall" ? 1 - 0.5 / len : ln.ends === "edge" ? 1 + 0.5 / len : 1;
      const at = (f: number) => lo(plane(fi + 0.5 + (ti - fi) * f, fj + 0.5 + (tj - fj) * f, ln.ends === "unit" ? ha + (standAt(c, ln.to) + 0.6 - ha) * f : ha));
      const colour = ln.ends === "unit" ? pixelColour("242,193,78") : ln.ends === "wall" ? WHITE : rgba(190, 190, 205);
      // dashes as thick as a shot's dots (D-194); off the board, sparser
      const pts = PixelLayer.path([at(0.3 / len), at(stop)]);
      pts.forEach(([x, y], n) => {
        if (n % 6 < (ln.ends === "edge" ? 2 : 4)) px.dot(x, y, 4, DARK);
      });
      pts.forEach(([x, y], n) => {
        if (n % 6 < (ln.ends === "edge" ? 2 : 4)) px.dot(x, y, 2, colour);
      });
      if (ln.ends !== "edge") {
        // a bar across its end: where it stops
        const [x1, y1] = at(stop);
        const [x0, y0] = at(stop - 0.2 / len);
        const d = Math.hypot(x1 - x0, y1 - y0) || 1;
        const [nx, ny] = [-(y1 - y0) / d, (x1 - x0) / d];
        const bar = PixelLayer.path([
          [x1 - nx * 4, y1 - ny * 4],
          [x1 + nx * 4, y1 + ny * 4],
        ]);
        for (const [x, y] of bar) px.dot(x, y, 4, DARK);
        for (const [x, y] of bar) px.dot(x, y, 2, colour);
      }
    }
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(px.end(), -fx * P, -fy * P, px.w * P, px.h * P);
    g.restore();
    // what could be struck from where the rig would go
    g.save();
    g.setLineDash([3, 2]);
    g.lineWidth = 1.5;
    g.strokeStyle = "rgba(242,193,78,0.85)";
    for (const k of s.reach) {
      path(quad(k, standAt(c, k) + lift, 0.18));
      g.stroke();
    }
    g.restore();
    // out of reach by a climb (D-201): outlined dashed orange, with how far up
    if (s.blocked?.size) {
      g.save();
      g.font = "bold 10px ui-monospace, Menlo, monospace";
      g.textAlign = "center";
      g.textBaseline = "middle";
      for (const [k, up] of s.blocked) {
        const h = standAt(c, k) + lift;
        g.setLineDash([3, 3]);
        g.lineWidth = 1.2;
        g.strokeStyle = "rgba(255,150,80,0.75)";
        path(quad(k, h, 0.12));
        g.stroke();
        if (!Number.isFinite(up)) continue;
        const p = centre(k);
        const q = camera.project(p.x, p.y, h);
        const text = `↑${Math.ceil(up)}m`;
        const tw = g.measureText(text).width + 6;
        g.fillStyle = "rgba(14,12,26,0.8)";
        g.fillRect(q.x - tw / 2, q.y - 7, tw, 14);
        g.fillStyle = "rgb(255,170,110)";
        g.fillText(text, q.x, q.y + 0.5);
      }
      g.restore();
    }
    // the pointer's and the keyboard's cells; down to the ground from a roof
    for (const [k, rgb, w] of [
      [s.hover, "255,255,255", 1.5],
      [s.cursor, "255,209,102", 2.5],
    ] as const) {
      if (k < 0) continue;
      const h = standAt(c, k) + lift;
      const top = quad(k, h, 0.02);
      g.save();
      g.shadowColor = `rgba(${rgb},1)`;
      g.shadowBlur = 10;
      g.strokeStyle = `rgba(${rgb},0.95)`;
      g.lineWidth = w;
      const roof = structureAt(c, k) >= 0 ? roofs.get(k) : undefined;
      if (roof) segs(roof.outline, h);
      else path(top);
      g.stroke();
      const ground = a.height[k]!;
      if (h - ground > 1.5) {
        const foot = quad(k, ground + lift, 0.02);
        g.shadowBlur = 0;
        g.lineWidth = 1;
        g.setLineDash([2, 3]);
        g.strokeStyle = `rgba(${rgb},0.5)`;
        for (let n = 0; n < 4; n++) {
          g.beginPath();
          g.moveTo(...top[n]!);
          g.lineTo(...foot[n]!);
          g.stroke();
        }
        path(foot);
        g.stroke();
      }
      g.restore();
    }
    return u;
  }

  /** The marks as the view's cell decal (D-233): each cell its strongest mark's colour and tint, sent when they change. */
  private paint(s: GlassState): void {
    const c = s.state;
    const a = c.arena;
    const alive = a.structures.map((_, sid) => (c.structHp[sid]! > 0 ? 1 : 0)).join("");
    if (this.heights?.arena !== a || this.heights.key !== alive)
      this.heights = { arena: a, key: alive, heights: cellHeights(a, this.board, this.view.query, (sid) => c.structHp[sid]! > 0) };
    const cells = new Uint8Array(a.w * a.h * 4);
    const best = new Map<number, Mark["kind"]>();
    for (const m of s.marks) {
      const k = m.j * a.w + m.i;
      const was = best.get(k);
      if (!was || PAINT[m.kind].rank > PAINT[was].rank) best.set(k, m.kind);
    }
    for (const [k, kind] of best) {
      const [r, g, b] = COLOUR[kind].split(",").map(Number) as [number, number, number];
      cells.set([r, g, b, Math.round(PAINT[kind].tint * 127) + (kind === "danger" ? 128 : 0)], k * 4);
    }
    const key = `${alive}|${cells.join(",")}`;
    if (key === this.painted) return;
    this.painted = key;
    this.view.cellDecal = {
      toWorld: (x, y) => toWorld(this.board, { x, y }),
      w: a.w,
      h: a.h,
      cells,
      heights: this.heights.heights,
      grid: GRID,
    };
  }

  dispose(): void {
    if (this.painted) this.view.cellDecal = null;
    this.el.remove();
  }
}
