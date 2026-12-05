import type { Weapon } from "@pixelworlds/tactics";

/**
 * Each action drawn as a small pixel diagram of what it does (D-232), from
 * the side on a strip of ground: the rig (blue) on the left, what it strikes
 * (red) where it reaches, and the strike between them: a blow's burst on the
 * next cell, a shot's line, a lob's arc, a hoist's lift, a charge's run, an
 * evacuation's people leaving their building. A push is a chevron on past
 * the target, a pull one back toward the rig; a weapon that sets alight or
 * douses has a flame or a drop in its corner. 16 × 16 pixels, as an SVG of
 * crisp squares, drawn at a whole multiple.
 */

const N = 16;
const INK = {
  R: "#7fc8ff", // the rig
  r: "#3f6f99", // its shade
  E: "#ff7a6b", // what it strikes
  e: "#a8463d",
  W: "#e8dcbc", // the strike
  Y: "#ffd166", // a hit, people
  G: "#4a4760", // the ground
  H: "#8a826e", // a building
  K: "#14131f", // a building's windows and door
  F: "#ff8c3a", // fire
  B: "#5fb4ff", // water
} as const;
type Ink = keyof typeof INK;

class Grid {
  readonly px: (Ink | null)[] = new Array<Ink | null>(N * N).fill(null);
  set(x: number, y: number, c: Ink): void {
    if (x >= 0 && y >= 0 && x < N && y < N) this.px[y * N + x] = c;
  }
  rect(x0: number, y0: number, x1: number, y1: number, c: Ink): void {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, c);
  }
  /** A unit four pixels wide standing on the ground, its left at `x`: a rig on wheels, an invader on legs. */
  unit(x: number, rig: boolean, y = 11): void {
    const [c, s] = rig ? (["R", "r"] as const) : (["E", "e"] as const);
    const rows = rig ? [".##.", "####", "#ss#", "s..s"] : ["#..#", "####", "#s#s", "s..s"];
    rows.forEach((row, j) => [...row].forEach((ch, i) => ch !== "." && this.set(x + i, y + j, ch === "s" ? s : c)));
  }
  /** A chevron three pixels tall pointing right (or left), its point at (x, y). */
  chevron(x: number, y: number, right = true, c: Ink = "W"): void {
    const d = right ? -1 : 1;
    this.set(x + d, y - 1, c);
    this.set(x, y, c);
    this.set(x + d, y + 1, c);
  }
  /** A hit: a small star. */
  burst(x: number, y: number): void {
    for (const [i, j] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]] as const) this.set(x + i, y + j, Math.abs(i) + Math.abs(j) === 2 ? "W" : "Y");
  }
  svg(title: string): string {
    let rects = "";
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; ) {
        const c = this.px[y * N + x];
        let run = 1;
        while (c && x + run < N && this.px[y * N + x + run] === c) run++;
        if (c) rects += `<rect x="${x}" y="${y}" width="${run}" height="1" fill="${INK[c]}"/>`;
        x += run;
      }
    return `<svg class="act-art" viewBox="0 0 ${N} ${N}" shape-rendering="crispEdges" role="img"><title>${title.replace(/[<>&"]/g, "")}</title>${rects}</svg>`;
  }
}

const ground = (g: Grid) => g.rect(0, 15, N - 1, 15, "G");

/** A flame or a drop in the top right corner. */
function badge(g: Grid, w: Weapon): void {
  if (w.ignites) {
    g.rect(13, 1, 13, 4, "F");
    g.rect(12, 2, 14, 4, "F");
    g.set(13, 0, "Y");
    g.set(13, 3, "Y");
  } else if (w.douses) {
    g.set(13, 0, "B");
    g.rect(12, 1, 14, 3, "B");
    g.rect(13, 4, 13, 4, "B");
    g.set(12, 2, "W");
  }
}

/** A weapon's action as a pixel diagram (SVG markup), its name and what it does on hover. */
export function weaponArt(w: Weapon, what: string): string {
  const g = new Grid();
  ground(g);
  switch (w.kind) {
    case "melee":
      g.unit(1, true);
      g.burst(6, 12);
      g.unit(8, false);
      if (w.push) g.chevron(14, 12);
      if (w.pull) g.chevron(8, 8, false);
      break;
    case "shot":
      g.unit(0, true);
      g.rect(4, 12, 7, 12, "W");
      g.set(8, 12, "Y");
      g.unit(w.push ? 9 : 11, false);
      if (w.push) g.chevron(15, 12);
      if (w.pull) g.chevron(10, 8, false);
      break;
    case "lob": {
      g.unit(0, true);
      // dots along the arc, from over the rig to over the target
      for (const [x, y] of [[3, 9], [4, 6], [6, 4], [8, 3], [10, 4], [12, 7]] as const) g.set(x, y, "W");
      g.unit(11, false);
      g.burst(13, 9);
      if (w.push) {
        g.chevron(9, 12, false);
        g.set(15, 12, "W");
      }
      break;
    }
    case "hoist":
      // lifted from beside the rig, over, and set down two cells on
      g.unit(0, true);
      for (const [x, y] of [[5, 10], [5, 8], [6, 6], [11, 6], [12, 8], [12, 10]] as const) g.set(x, y, "W");
      g.unit(7, false, 3);
      g.chevron(12, 12, true);
      g.rect(11, 14, 14, 14, "W");
      break;
    case "evacuate":
      // a building, its people leaving it
      g.rect(1, 3, 8, 14, "H");
      for (const [x, y] of [[2, 5], [4, 5], [6, 5], [2, 8], [4, 8], [6, 8]] as const) g.set(x, y, "K");
      g.rect(4, 11, 5, 14, "K");
      for (const x of [10, 13]) {
        g.set(x, 11, "Y");
        g.rect(x, 12, x, 14, "Y");
        g.set(x - 1, 13, "Y");
      }
      g.chevron(15, 12);
      break;
    case "charge":
      // a run along the line into the first unit on it
      g.rect(0, 11, 2, 11, "W");
      g.rect(1, 13, 3, 13, "W");
      g.unit(4, true);
      g.burst(10, 12);
      g.unit(11, false);
      break;
  }
  badge(g, w);
  return g.svg(`${w.name}: ${what}`);
}

/** Holding fire: the rig, waiting. */
export function holdArt(): string {
  const g = new Grid();
  ground(g);
  g.unit(6, true);
  g.rect(6, 3, 7, 8, "W");
  g.rect(9, 3, 10, 8, "W");
  return g.svg("Hold fire: this rig does nothing more this turn (X)");
}
