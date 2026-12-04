import type { WorldView } from "@pixelworlds/engine";
import { toWorld, type Board } from "@pixelworlds/engine/boards";
import { A_CHASM, planeAt, riseAt, standAt, type Arrow, type Combat, type Mark } from "@pixelworlds/tactics";
import { band } from "./map";
import { PixelLayer, rgba } from "./pixels";

/**
 * The board over the city view in the screen's own pixels (D-156). Every cell
 * is a quad where a unit there would stand (the ground, or a roof), so the
 * grid reads on stepped roofs and in every rotation. Marked cells are filled
 * see-through, with a glow. The pointer's and the keyboard's cells are
 * outlined, with lines down to the ground when they stand on a roof. A cell
 * hidden behind a building is outlined dashed, seen through it; a building
 * of the fight cut down in front of a unit (D-159) is outlined whole. A cell
 * the invaders will strike is striped red, and a building of theirs outlined
 * red whole (D-170). Arrows (an invader's aim, a push, a hint) are arcs with
 * heads, a dash running along them; cells invaders land on have a beacon;
 * the chosen cell pulses, a building struck flashes, a shot flies (D-171). Redrawn
 * every frame (the camera moves), on a 2D canvas over the world: no bakes, so
 * the cursor moves at once.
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
  private s: GlassState | null = null;
  private readonly px = new PixelLayer();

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

  frame(): void {
    const s = this.s;
    const canvas = this.view.canvas;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (this.el.width !== Math.round(W * dpr) || this.el.height !== Math.round(H * dpr)) {
      this.el.width = Math.round(W * dpr);
      this.el.height = Math.round(H * dpr);
    }
    const g = this.el.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!s) return;
    const c = s.state;
    const a = c.arena;
    const { camera } = this.view;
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
      const ha = planeAt(c, ka) + 1;
      // the arc comes down on the cell's own plane, where its marker is (D-192)
      const hb = planeAt(c, kb) + 0.1;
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
    // hazard stripes across a cell (D-170): bands along the edge of it that runs up to the right on screen, every other one filled
    const stripes = (pts: [number, number][], rgb: string, alpha: number) => {
      const up = (p: number, q: number) => (pts[q]![0] - pts[p]![0]) * (pts[q]![1] - pts[p]![1]) < 0;
      const [p0, p1, p3] = up(0, 1) ? [0, 1, 3] : [0, 3, 1];
      const at = (u: number, v: number): [number, number] => [
        pts[p0]![0] + u * (pts[p1]![0] - pts[p0]![0]) + v * (pts[p3]![0] - pts[p0]![0]),
        pts[p0]![1] + u * (pts[p1]![1] - pts[p0]![1]) + v * (pts[p3]![1] - pts[p0]![1]),
      ];
      g.fillStyle = `rgba(${rgb},${alpha})`;
      const n = 8;
      for (let b = 0; b < n; b += 2) {
        path([at(0, b / n), at(1, b / n), at(1, (b + 1) / n), at(0, (b + 1) / n)]);
        g.fill();
      }
    };
    // the grid: light, dashed through a building (a little brighter over the veiled city, D-197); a rooftop board's chasm (D-180),
    // the street between its roofs, filled dark at the roofs' floor, so it reads as a drop and not as more floor
    g.lineWidth = 1;
    for (let k = 0; k < a.w * a.h; k++) {
      path(quad(k, planeAt(c, k) + lift));
      if (a.floor !== undefined && a.flags[k]! & A_CHASM && !(a.struct[k]! >= 0 && c.structHp[a.struct[k]!]! > 0)) {
        g.fillStyle = "rgba(8,6,18,0.62)";
        g.fill();
      }
      g.setLineDash(s.hidden[k] ? [3, 3] : []);
      g.strokeStyle = s.hidden[k] ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.2)";
      g.stroke();
    }
    g.setLineDash([]);
    // the board's own edge: each outer side of its border cells at that cell's plane, light over a dark line, so the board reads
    // against the city round it
    for (const [rgb, width] of [["14,12,26", 4.5], ["232,220,188", 2]] as const) {
      g.lineWidth = width;
      for (let k = 0; k < a.w * a.h; k++) {
        const i = k % a.w;
        const j = Math.floor(k / a.w);
        const q = quad(k, planeAt(c, k) + lift);
        g.setLineDash(s.hidden[k] ? [4, 3] : []);
        g.strokeStyle = `rgba(${rgb},${s.hidden[k] ? 0.45 : 0.85})`;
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
    // each building's roof edge in its height's colour (D-201, as the map's, D-163): what a rig climbs onto reads on the board too
    g.lineWidth = 1.5;
    for (let k = 0; k < a.w * a.h; k++) {
      const sid = a.struct[k]!;
      if (sid < 0 || c.structHp[sid]! <= 0) continue;
      const i = k % a.w;
      const j = Math.floor(k / a.w);
      const roof = quad(k, standAt(c, k) + lift);
      g.strokeStyle = `${band(riseAt(c, k)).colour}${s.hidden[k] ? "66" : "b3"}`;
      ([[i, j - 1, 0, 1], [i + 1, j, 1, 2], [i, j + 1, 2, 3], [i - 1, j, 3, 0]] as const).forEach(([ni, nj, p, q]) => {
        if (ni >= 0 && nj >= 0 && ni < a.w && nj < a.h && a.struct[nj * a.w + ni] === sid) return;
        g.beginPath();
        g.moveTo(...roof[p]!);
        g.lineTo(...roof[q]!);
        g.stroke();
      });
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
    // marked cells: see-through fills, glowing edges
    for (const m of s.marks) {
      const k = m.j * a.w + m.i;
      const rgb = COLOUR[m.kind];
      const fill = FILL[m.kind];
      const pts = quad(k, planeAt(c, k) + lift, 0.04);
      path(pts);
      if (fill) {
        g.fillStyle = `rgba(${rgb},${s.hidden[k] ? fill * 0.7 : fill})`;
        g.fill();
      }
      if (m.kind === "danger") stripes(pts, rgb, s.hidden[k] ? 0.32 : 0.45);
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
    // where invaders land at the round's end: rings closing in on the cell, and marks falling to it from the sky
    for (const k of s.arrivals) {
      const h = planeAt(c, k) + lift;
      g.save();
      g.lineWidth = 2;
      g.shadowColor = "rgba(255,170,60,0.9)";
      g.shadowBlur = 8;
      for (let r = 0; r < 2; r++) {
        const ph = (now / 1400 + r / 2) % 1;
        path(quad(k, h, -0.35 + 0.4 * ph));
        g.strokeStyle = `rgba(255,170,60,${0.9 * Math.min(1, ph * 3) * (1 - ph)})`;
        g.stroke();
      }
      const p = centre(k);
      const top = camera.project(p.x, p.y, h + 14);
      const foot = camera.project(p.x, p.y, h);
      const beam = g.createLinearGradient(top.x, top.y, foot.x, foot.y);
      beam.addColorStop(0, "rgba(255,170,60,0)");
      beam.addColorStop(1, "rgba(255,170,60,0.55)");
      g.strokeStyle = beam;
      g.lineWidth = 3;
      g.shadowBlur = 0;
      g.beginPath();
      g.moveTo(top.x, top.y);
      g.lineTo(foot.x, foot.y);
      g.stroke();
      g.strokeStyle = "rgba(255,190,90,0.9)";
      g.lineWidth = 2;
      for (let n = 0; n < 3; n++) {
        const f = (now / 900 + n / 3) % 1;
        const x = top.x + (foot.x - top.x) * f;
        const y = top.y + (foot.y - top.y) * f;
        g.globalAlpha = Math.min(1, f * 4) * (1 - f * 0.6);
        g.beginPath();
        g.moveTo(x - 6, y - 5);
        g.lineTo(x, y);
        g.lineTo(x + 6, y - 5);
        g.stroke();
      }
      g.restore();
    }
    // the action indicators as pixel art (D-193): arrows, where a strike lands, a push's ghost, a shot; drawn pixel by pixel at the
    // world's own pixel size (a render pixel is `zoom` device pixels, as the city and the units are drawn), flat over the screen, and
    // laid on unsmoothed
    const P = Math.max(1, Math.round(camera.zoom));
    const px = this.px;
    px.begin(Math.ceil((W * dpr) / P), Math.ceil((H * dpr) / P));
    const lo = ([x, y]: [number, number]): [number, number] => [(x * dpr) / P, (y * dpr) / P];
    const beat = Math.floor(now / 70);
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
        const h = planeAt(c, ka) + lift;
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
      const at = style === "arc" || style === "shot" ? arc(ka, kb, true, style === "shot") : toward(ka, kb, 0, 1, planeAt(c, ka) + 0.4, planeAt(c, kb) + 0.4);
      // where an arc comes down: the cell marked (sparsely dithered, a one-pixel edge blinking), so which one it is reads at once
      if (style === "arc" || style === "shot") {
        const q = quad(kb, planeAt(c, kb) + lift, 0.14).map(lo);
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
    // units the strike looked at would move (D-191): a ghost of each sliding along its arrow, easing in, again and again
    for (const sl of s.slides ?? []) {
      const at = toward(sl.from, sl.to, 0, 1, planeAt(c, sl.from) + 0.4, planeAt(c, sl.to) + 0.4);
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
      const at = (f: number) => lo(plane(fi + 0.5 + (ti - fi) * f, fj + 0.5 + (tj - fj) * f, ln.ends === "unit" ? ha + (planeAt(c, ln.to) + 0.6 - ha) * f : ha));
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
    g.drawImage(px.end(), 0, 0, px.w * P, px.h * P);
    g.restore();
    // what could be struck from where the rig would go
    g.save();
    g.setLineDash([3, 2]);
    g.lineWidth = 1.5;
    g.strokeStyle = "rgba(242,193,78,0.85)";
    for (const k of s.reach) {
      path(quad(k, planeAt(c, k) + lift, 0.18));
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
        const h = planeAt(c, k) + lift;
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
      const h = planeAt(c, k) + lift;
      const top = quad(k, h, 0.02);
      g.save();
      g.shadowColor = `rgba(${rgb},1)`;
      g.shadowBlur = 10;
      g.strokeStyle = `rgba(${rgb},0.95)`;
      g.lineWidth = w;
      path(top);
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
  }

  dispose(): void {
    this.el.remove();
  }
}
