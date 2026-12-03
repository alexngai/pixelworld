import type { Generator } from "./assets";
import { VoxelModel } from "./voxel";

/**
 * Street and park furniture (D-215, D-217, D-220): benches, picnic tables,
 * drinking fountains, play structures, bus shelters, park lamp posts, bins,
 * bollards, signs and basketball hoops, placed where a city records them
 * (`recordedProps`), and stairs on a stairway's line.
 *
 * At the walking level a voxel is about 0.6 m, so a bench is three voxels long
 * and a shelter four: shapes read by their silhouette, not their detail. Each
 * is drawn with its front (a bench's seat, a shelter's open side) facing −y; an
 * instance's quarter turn (`r`) turns it to face its path or street.
 */

/** A ramp of a role, or one of its variants by seed (`frame`, `frame.red` …), or a fallback role's. */
function pickRamp(ramps: (role: string) => number[], ramp: (role: string) => number, rand: () => number, role: string, fallback?: string): number {
  const all = ramps(role);
  if (all.length) return all[Math.floor(rand() * all.length)]!;
  return ramp(fallback ?? role);
}

export const FURNITURE_GENERATORS: Record<string, Generator> = {
  /**
   * Park bench: legs at the ends, a seat, and a back raised behind it.
   * roles: seat (slats), frame (legs and back supports). params: length (3).
   */
  bench: ({ ramp, param }) => {
    const L = Math.max(2, Math.round(param("length", 3)));
    const m = new VoxelModel(L, 2, 3);
    const seat = m.material(ramp("seat"));
    const frame = m.material(ramp("frame"));
    for (const x of [0, L - 1]) {
      m.set(x, 0, 0, frame);
      m.set(x, 1, 0, frame);
      m.set(x, 1, 1, frame);
    }
    for (let x = 0; x < L; x++) {
      m.set(x, 0, 1, seat);
      m.set(x, 1, 2, seat);
    }
    return m;
  },

  /**
   * Picnic table: a top on a frame with a bench along each side.
   * roles: top, seat (default the top's). params: length (3).
   */
  picnicTable: ({ ramp, ramps, param }) => {
    const L = Math.max(2, Math.round(param("length", 3)));
    const m = new VoxelModel(L, 3, 2);
    const top = m.material(ramp("top"));
    const seat = m.material(ramps("seat")[0] ?? ramp("top"));
    for (let x = 0; x < L; x++) {
      m.set(x, 1, 1, top);
      m.set(x, 0, 0, seat);
      m.set(x, 2, 0, seat);
    }
    m.set(0, 1, 0, seat);
    m.set(L - 1, 1, 0, seat);
    return m;
  },

  /** Drinking fountain: a pedestal and its basin. roles: body, basin. params: height (2). */
  drinkingFountain: ({ ramp, param }) => {
    const h = Math.max(2, Math.round(param("height", 2)));
    const m = new VoxelModel(1, 1, h);
    m.fill(0, 0, 0, 1, 1, h - 1, m.material(ramp("body")));
    m.set(0, 0, h - 1, m.material(ramp("basin")));
    return m;
  },

  /**
   * Play structure: a deck on four posts under a peaked roof, rails on two
   * sides, and a slide from the deck down to the ground on +x.
   * roles: frame (posts, rails; variants by seed), deck, slide (variants by
   * seed), roof (variants by seed). params: size (4, the deck's side).
   */
  playStructure: ({ rand, ramp, ramps, param }) => {
    const S = Math.max(3, Math.round(param("size", 4)));
    const deckZ = 2;
    const m = new VoxelModel(S + 2, S, deckZ + 5);
    const frame = m.material(pickRamp(ramps, ramp, rand, "frame"));
    const deck = m.material(ramp("deck"));
    const slide = m.material(pickRamp(ramps, ramp, rand, "slide"));
    const roof = m.material(pickRamp(ramps, ramp, rand, "roof"));
    for (const [x, y] of [
      [0, 0],
      [S - 1, 0],
      [0, S - 1],
      [S - 1, S - 1],
    ] as const)
      m.fill(x, y, 0, x + 1, y + 1, deckZ + 3, frame);
    m.fill(0, 0, deckZ, S, S, deckZ + 1, deck);
    for (let x = 1; x < S - 1; x++) {
      m.set(x, 0, deckZ + 1, frame);
      m.set(x, S - 1, deckZ + 1, frame);
    }
    m.fill(0, 0, deckZ + 3, S, S, deckZ + 4, roof);
    m.fill(1, 1, deckZ + 4, S - 1, S - 1, deckZ + 5, roof);
    // the slide: off the deck's +x edge, a voxel down each voxel out
    const y0 = Math.floor((S - 2) / 2);
    for (let k = 0; k < 2; k++) for (let y = y0; y < y0 + 2; y++) m.set(S + k, y, deckZ - 1 - k, slide);
    return m;
  },

  /**
   * Bus shelter: a glass back and side wing under a flat roof, a lit advert
   * panel at one end, open to the street on −y.
   * roles: glass, roof, frame (the advert's case), ad (the advert). params: length (4).
   */
  busShelter: ({ ramp, param }) => {
    const L = Math.max(3, Math.round(param("length", 4)));
    const m = new VoxelModel(L, 2, 4);
    const glass = m.material(ramp("glass"));
    const roof = m.material(ramp("roof"));
    const frame = m.material(ramp("frame"));
    const ad = m.material(ramp("ad"));
    m.fill(1, 1, 0, L, 2, 3, glass);
    m.fill(L - 1, 0, 0, L, 1, 3, glass);
    m.fill(0, 0, 0, 1, 2, 3, frame);
    m.fill(0, 0, 1, 1, 1, 3, ad);
    m.fill(0, 0, 3, L, 2, 4, roof);
    return m;
  },

  /**
   * A post a voxel square under a cap (D-220): a litter bin under its lid, a
   * bollard. roles: body (variants by seed: `body.concrete` …), cap (default
   * the body's). params: height (2).
   */
  post: ({ rand, ramp, ramps, param }) => {
    const h = Math.max(1, Math.round(param("height", 2)));
    const m = new VoxelModel(1, 1, h);
    const body = m.material(pickRamp(ramps, ramp, rand, "body"));
    if (h > 1) m.fill(0, 0, 0, 1, 1, h - 1, body);
    m.set(0, 0, h - 1, ramps("cap").length ? m.material(ramp("cap")) : body);
    return m;
  },

  /**
   * Park sign (D-220): a board `width` voxels wide and two high on a post at
   * each end (one post under a board a voxel wide). Its face is either side.
   * roles: board, post. params: width (3).
   */
  parkSign: ({ ramp, param }) => {
    const W = Math.max(1, Math.round(param("width", 3)));
    const m = new VoxelModel(W, 1, 3);
    const post = m.material(ramp("post"));
    for (const x of new Set([0, W - 1])) m.set(x, 0, 0, post);
    m.fill(0, 0, 1, W, 1, 3, m.material(ramp("board")));
    return m;
  },

  /**
   * Basketball hoop (D-220): a backboard three voxels wide and two high on a
   * pole behind it, its bottom about 3 m up, the rim in front at the board's
   * foot. Its front (the court) faces −y. roles: pole, board, rim.
   */
  basketballHoop: ({ ramp }) => {
    const m = new VoxelModel(3, 3, 7);
    const pole = m.material(ramp("pole"));
    m.fill(1, 2, 0, 2, 3, 7, pole);
    m.fill(0, 1, 5, 3, 2, 7, m.material(ramp("board")));
    m.set(1, 0, 5, m.material(ramp("rim")));
    return m;
  },

  /** Park lamp post: a slender post and a lantern under a cap. roles: pole, lamp. params: height (6). */
  lampPost: ({ ramp, param }) => {
    const h = Math.max(3, Math.round(param("height", 6)));
    const m = new VoxelModel(1, 1, h + 1);
    const pole = m.material(ramp("pole"));
    m.fill(0, 0, 0, 1, 1, h - 1, pole);
    m.set(0, 0, h - 1, m.material(ramp("lamp")));
    m.set(0, 0, h, pole);
    return m;
  },

  /**
   * Stairs (D-217): a flight up a stairway's line, from the ground at one end
   * to the ground at the other (`frame.line.rise`), a voxel a tread, with a
   * cheek wall a voxel above the treads on either side where the flight is wide
   * enough and climbs three voxels or more (on a shorter one a cheek reads as a
   * rail lying on the path). Nothing where its ends are within a voxel of
   * level: the path's paint is the stairway there.
   * roles: tread, cheek (default the tread's).
   */
  stairs: ({ ramp, ramps, mask, frame }) => {
    const line = frame?.line;
    if (!mask || !line || !frame) throw new Error("stairs needs a footprint and its line");
    const [ra, rb] = line.rise ?? [0, 0];
    const rise = Math.round(Math.abs(rb - ra));
    const m = new VoxelModel(mask.sx, mask.sy, Math.max(1, Math.ceil(Math.max(ra, rb)) + 3));
    if (rise < 1) return m;
    const tread = m.material(ramp("tread"));
    const cheek = m.material(ramps("cheek")[0] ?? ramp("tread"));
    const v = frame.voxel;
    const L = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]);
    const ux = (line.b[0] - line.a[0]) / Math.max(L, 1e-9);
    const uy = (line.b[1] - line.a[1]) / Math.max(L, 1e-9);
    const half = line.half / v;
    const low = Math.max(0, Math.round(Math.min(ra, rb)));
    for (let y = 0; y < mask.sy; y++)
      for (let x = 0; x < mask.sx; x++) {
        if (!mask.on[y * mask.sx + x]) continue;
        const wx = frame.x0 + (x + 0.5) * v - line.a[0];
        const wy = frame.y0 + (y + 0.5) * v - line.a[1];
        const t = Math.min(1, Math.max(0, (wx * ux + wy * uy) / Math.max(L, 1e-9)));
        const across = Math.abs(-wx * uy + wy * ux) / v;
        const up = ra <= rb ? t : 1 - t; // from the low end
        const top = low + Math.min(rise - 1, Math.floor(up * rise)) + 1;
        m.fill(x, y, 0, x + 1, y + 1, top, tread);
        if (rise >= 3 && half >= 1.5 && across > half - 1) m.set(x, y, top, cheek);
      }
    return m;
  },
};
