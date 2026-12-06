#!/usr/bin/env node
/**
 * The live front, simulated (docs/tactics/live-front.md): a squad alone with
 * the front's allied crews (packages/tactics/src/front.ts), fights replaced by
 * odds, to tune the crews' odds, the trust, the operation's length and the
 * prizes. Each wave the crews have taken their blocks; the squad takes an open
 * block or answers a call, by a policy, and the wave closes.
 *
 *   node tools/front-sim.mjs                                   # New York, 400 runs a row
 *   node tools/front-sim.mjs --city paris-walk --runs 1000
 *   node tools/front-sim.mjs --city kyoto-walk --crews 0       # alone, as the game is today
 *
 * Options: --runs, --waves, --trust (before the crews'), --crews 0 (none), --crew 0.75,0.55 (the crews' held odds,
 * threatened and under attack), --per-crew (districts a crew), --per (boards a district).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const CITY = opt("city", "nyc-walk");
const RUNS = Number(opt("runs", 400));
const WAVES = Number(opt("waves", 4));
const TRUST = Number(opt("trust", 7));
const CREWS = opt("crews", "1") !== "0";

/** The squad's chance to hold a block clean at risk 1, by skill; 10 points less each risk above; of the rest, two thirds held with losses. */
const SKILLS = [0.4, 0.6, 0.8];
const RISK_DROP = 0.1;
/** city: a call first, else the most pressed; greedy: the most prize to expect; chase: salvage wherever it is, else as city; safe: the least risk, no calls; random. */
const POLICIES = ["city", "greedy", "chase", "safe", "random"];

const server = await createServer({
  configFile: false,
  root: REPO,
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const { FRONT, PRIZES, frontAct, isCrew, newFront, prizeWorth, riskOf, trustCost } = await server.ssrLoadModule("/packages/tactics/src/front.ts");
await server.close();
FRONT.perDistrict = Number(opt("per", FRONT.perDistrict));
FRONT.perCrew = Number(opt("per-crew", FRONT.perCrew));
const odds = opt("crew", null)?.split(",").map(Number);
if (odds) FRONT.crewOdds = odds.map((held) => [held, 0.2]);

const pool = JSON.parse(readFileSync(`${REPO}apps/tactics/survey/boards.json`, "utf8"))[CITY];
if (!pool) throw new Error(`no boards for ${CITY}`);
const sites = pool.map((b) => ({ name: b.name, x: b.x0 + 4 * b.cell, y: b.y0 + 4 * b.cell, score: b.score }));

function mulberry(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const squadOdds = (skill, risk) => {
  const held = Math.max(0.05, skill - RISK_DROP * (risk - 1));
  return [held, ((1 - held) * 2) / 3];
};
const PAID = { held: 1, losses: 0.5, lost: 0 };

function operation(seed, skill, policy) {
  const rand = mulberry(seed);
  const f = newFront(sites, { seed, waves: WAVES, trust: TRUST, crews: CREWS });
  const s = { trust0: f.trust, calls: 0, answered: 0, options: 0, lostBlocks: 0, trustMe: 0, trustCrews: 0, prize: Object.fromEntries(PRIZES.map((k) => [k, 0])), stuck: false };
  while (!f.over) {
    const wave = f.wave;
    const calls = f.threats.filter((t) => isCrew(t.by) && t.roll === "lost" && !t.result);
    const options = [...f.threats.filter((t) => !t.by && !t.result).map((t) => ({ t, rescue: false })), ...calls.map((t) => ({ t, rescue: true }))];
    s.calls += calls.length;
    s.options += options.length;
    const risk = (o) => riskOf(f, o.t);
    const pressure = (o) => f.pressure[o.t.district];
    const worth = (o) => {
      const [held, losses] = squadOdds(skill, risk(o));
      return prizeWorth(f, o.t) * (held + losses / 2);
    };
    const by = (key) => options.reduce((a, b) => (key(b) > key(a) ? b : a));
    const pick = !options.length
      ? null
      : policy === "city"
        ? by((o) => (o.rescue ? 10 : 0) + pressure(o) + rand() * 0.1)
        : policy === "greedy"
          ? by((o) => worth(o) + rand() * 0.01)
          : policy === "chase"
            ? by((o) => (o.t.prize === "salvage" ? 100 : 0) + (o.rescue ? 10 : 0) + pressure(o) + rand() * 0.1)
            : policy === "safe"
              ? by((o) => (o.rescue ? -10 : 0) - risk(o) + rand() * 0.1)
              : options[Math.floor(rand() * options.length)];
    // the crews' blocks the squad leaves cost as they rolled
    for (const t of f.threats) if (isCrew(t.by) && t !== pick?.t) s.trustCrews += trustCost(t.roll);
    if (pick) {
      const r = rand();
      const [held, losses] = squadOdds(skill, risk(pick));
      const grade = r < held ? "held" : r < held + losses ? "losses" : "lost";
      s.prize[pick.t.prize] += prizeWorth(f, pick.t) * PAID[grade];
      s.trustMe += trustCost(grade);
      if (grade === "lost") s.lostBlocks++;
      if (pick.rescue) {
        s.answered++;
        frontAct(f, sites, ["me"], "me", { k: "rescue", threat: pick.t.id });
      } else frontAct(f, sites, ["me"], "me", { k: "claim", threat: pick.t.id });
      frontAct(f, sites, ["me"], "me", { k: "report", threat: pick.t.id, held: grade !== "lost", lost: grade === "held" ? 0 : 50, razed: [], grade });
    } else frontAct(f, sites, ["me"], "me", { k: "pass" });
    if (!f.over && f.wave === wave) {
      s.stuck = true;
      break;
    }
  }
  return { ...s, over: f.over, trust: f.trust, waves: f.wave };
}

const pct = (n) => `${Math.round(n * 100)}%`.padStart(4);
const num = (n) => n.toFixed(1).padStart(5);
const f0 = newFront(sites, { seed: 1, waves: WAVES, trust: TRUST, crews: CREWS });
console.log(`${CITY}: ${sites.length} boards, ${f0.districts.length} districts; ${WAVES} waves, ${f0.crews.length} crews (held ${FRONT.crewOdds.map(([h]) => h).join("/")}), trust ${f0.trust}; ${RUNS} runs a row`);
console.log(`skill policy  held  trust  waves  calls answered lost-blocks options  prize★ (${PRIZES.join(" ")})  trust spent: me crews overruns`);
for (const skill of SKILLS)
  for (const policy of POLICIES) {
    const rs = Array.from({ length: RUNS }, (_, i) => operation(1000 + i, skill, policy));
    const avg = (k) => rs.reduce((n, r) => n + k(r), 0) / rs.length;
    const kinds = PRIZES.map((k) => avg((r) => r.prize[k]));
    console.log(
      `${pct(skill)}  ${policy.padEnd(6)} ${pct(avg((r) => +(r.over === "held")))}  ${num(avg((r) => r.trust))}  ${num(avg((r) => r.waves))}  ${num(avg((r) => r.calls))} ${num(avg((r) => r.answered)).padStart(8)} ${num(avg((r) => r.lostBlocks)).padStart(11)} ${num(avg((r) => r.options / r.waves)).padStart(7)}  ${num(kinds.reduce((a, b) => a + b, 0)).padStart(6)} (${kinds.map(num).join(" ")})  ${num(avg((r) => r.trustMe))} ${num(avg((r) => r.trustCrews))} ${num(avg((r) => r.trust0 - Math.max(0, r.trust) - r.trustMe - r.trustCrews))}${rs.some((r) => r.stuck) ? "  STUCK" : ""}`,
    );
  }
