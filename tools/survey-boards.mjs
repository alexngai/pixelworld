#!/usr/bin/env node
/**
 * The boards the game draws from (D-178, docs/tactics/map-survey.md): each
 * city's surveyed pool with the gallery's ratings applied, written to
 * apps/tactics/survey/boards.json. A site rated bad is left out, and one no
 * fight could be made on (tools/survey-play.mjs); one rated good is drawn more
 * often, and a sample (not elected) rated good is put in. A board's score is
 * the survey's and the simulation's (D-181) together. Each board's `angle`
 * is the one its fight's view turns to (D-205): its buildings' dominant
 * angle, whole degrees, 0 where they don't keep to one or keep to the grid.
 * The survey scores each board so turned and keeps its angle in the pool;
 * it's worked out here only for a pool written before it did.
 *
 *   node tools/survey-boards.mjs     # after rating; tools/survey-sites.mjs runs it too
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../apps/tactics/survey/", import.meta.url));
const WORLDS = ["nyc-walk", "hongkong-walk", "kyoto-walk", "paris-walk", "sf-walk", "tokyo-walk"];
/** Added to the score of a site rated good: about one rank in ten of a city's pool. */
const GOOD = 0.05;
/** The simulation's share of a board's score (its bots' fights measured, apps/tactics/src/sim.ts); the survey's is the rest. */
const SIM = 0.25;

const read = (f) => (existsSync(`${DIR}${f}`) ? JSON.parse(readFileSync(`${DIR}${f}`, "utf8")) : {});
const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
/** A board turns to its buildings' angle where they keep to one this well and it's at least this far off the grid (D-205). */
const COHERENT = 0.5;
const LEAST_TURN = 10;
const SIZE = 8;

/** A world's footprints in cells (objects file v2: hundredths of a cell from the anchor, D-074), with their boxes. */
function footprints(world) {
  const file = `${FIXTURES}${world}/objects.json.gz`;
  if (!existsSync(file)) return null;
  const { instances } = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
  return instances.flatMap((o) => {
    if (!o.fp || o.fp.length < 2) return [];
    const [ax, ay] = [Math.floor(100 * o.x + 0.5), Math.floor(100 * o.y + 0.5)];
    const pts = o.fp.map(([dx, dy]) => [(ax + dx) / 100, (ay + dy) / 100]);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return [{ pts, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }];
  });
}
const inside = (pts, x, y) => {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
/**
 * The angle a board's fight turns to: `dominantAngle` (packages/engine/src/boards.ts) over the footprints its
 * half-cell samples fall in, rounded, or 0.
 */
function boardAngle(fps, s) {
  const [x0, y0, x1, y1] = [s.x0, s.y0, s.x0 + SIZE * s.cell, s.y0 + SIZE * s.cell];
  let [re, im, total] = [0, 0, 0];
  for (const { pts, box } of fps) {
    if (box[2] < x0 || box[0] > x1 || box[3] < y0 || box[1] > y1) continue;
    let hit = false;
    for (let y = y0 + 0.25; y < y1 && !hit; y += 0.5) for (let x = x0 + 0.25; x < x1 && !hit; x += 0.5) hit = inside(pts, x, y);
    if (!hit) continue;
    pts.forEach(([ax, ay], k) => {
      const [bx, by] = pts[(k + 1) % pts.length];
      const len = Math.hypot(bx - ax, by - ay);
      if (!len) return;
      const phi = 4 * Math.atan2(by - ay, bx - ax);
      re += len * Math.cos(phi);
      im += len * Math.sin(phi);
      total += len;
    });
  }
  if (!total) return 0;
  let deg = (Math.atan2(im, re) * 45) / Math.PI;
  if (deg <= -45) deg += 90;
  return Math.hypot(re, im) / total >= COHERENT && Math.abs(deg) >= LEAST_TURN ? Math.round(deg) : 0;
}
const ratings = read("ratings.json");
const play = read("play.json");
const out = {};
for (const world of WORLDS) {
  if (!existsSync(`${DIR}${world}.json`)) continue;
  const pool = JSON.parse(readFileSync(`${DIR}${world}.json`, "utf8"));
  let fps;
  const angleOf = (s) => {
    if (s.angle !== undefined) return s.angle;
    if (fps === undefined) fps = footprints(world);
    return fps ? boardAngle(fps, s) : undefined;
  };
  const key = (s) => `${world}:${s.x0},${s.y0},${s.cell}`;
  const rated = (s) => ratings[key(s)]?.rating;
  // a rooftop map's fight is its own (D-180), and a turned board's (D-205)
  const tried = (s) => play[`${key(s)}${s.floor === undefined ? "" : `^${s.floor}`}${s.angle ? `@${s.angle}` : ""}`];
  const listed = [...pool.sites.filter((s) => rated(s) !== "bad"), ...pool.samples.filter((s) => rated(s) === "good")];
  // boards not yet tried are kept: the game draws another when no fight comes of one
  const sites = listed.filter((s) => tried(s)?.ok !== false);
  out[world] = sites
    .map((s) => ({
      name: s.name[0].toUpperCase() + s.name.slice(1),
      zone: s.zone,
      x0: s.x0,
      y0: s.y0,
      cell: s.cell,
      ...(s.floor !== undefined ? { floor: s.floor } : {}),
      ...(angleOf(s) !== undefined ? { angle: angleOf(s) } : {}),
      score: Math.round(((1 - SIM) * s.score + SIM * (tried(s)?.sim?.score ?? s.score) + (rated(s) === "good" ? GOOD : 0)) * 1000) / 1000,
    }))
    .sort((a, b) => b.score - a.score);
  const n = (g) => pool.sites.concat(pool.samples).filter((s) => rated(s) === g).length;
  const untried = sites.filter((s) => !tried(s)).length;
  console.log(`${world}: ${out[world].length} boards (${pool.sites.length} elected, ${n("bad")} rated bad left out, ${n("good")} rated good, ${listed.length - sites.length} without a fight left out${untried ? `, ${untried} not tried` : ""})`);
}
// a board a line, so the file diffs as the ratings and weights change
const body = Object.entries(out)
  .map(([w, bs]) => `"${w}": [\n${bs.map((b) => `  ${JSON.stringify(b)}`).join(",\n")}\n]`)
  .join(",\n");
writeFileSync(`${DIR}boards.json`, `{\n${body}\n}\n`);
