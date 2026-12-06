import { describe, expect, it } from "vitest";
import { ATTACKED, CALM, FRONT, OVERRUN, PRIZES, THREATENED, choosing, districtsOf, frontAct, frontJoined, frontLeft, frontMessage, isCrew, newFront, prizeWorth, riskOf, waveDone, type Front, type FrontSite } from "../src/front";

// 72 sites on a 12 × 6 grid, 40 cells apart, named after three places
const SITES: FrontSite[] = Array.from({ length: 72 }, (_, i) => ({
  name: ["Towers near SoHo", "By the Bridge", "Brownstone blocks"][i % 3]!,
  x: (i % 12) * 40,
  y: Math.floor(i / 12) * 40,
  score: 0.5 + ((i * 7) % 10) / 100,
}));

describe("the city's front (D-179)", () => {
  it("groups the sites into named, connected districts, the same each time", () => {
    const d = districtsOf(SITES);
    expect(d.length).toBeGreaterThanOrEqual(4);
    expect(districtsOf(SITES)).toEqual(d);
    expect(d.flatMap((x) => x.sites).sort((a, b) => a - b)).toEqual(SITES.map((_, i) => i));
    expect(new Set(d.map((x) => x.name)).size).toBe(d.length);
    // leading "the " stripped from "By the Bridge" -> "Bridge"
    expect(d.every((x) => !/^the /i.test(x.name))).toBe(true);
    // every district reached from the first along neighbours
    const seen = new Set([0]);
    for (const j of seen) for (const n of d[j]!.neighbours) seen.add(n);
    expect(seen.size).toBe(d.length);
    expect(d.some((x) => x.edge) && d.some((x) => !x.edge)).toBe(true);
  });

  it("opens one more threat than there are players, in districts under pressure", () => {
    const f = newFront(SITES, { seed: 7 });
    expect(f.threats.length).toBe(2);
    expect(new Set(f.threats.map((t) => t.district)).size).toBe(2);
    for (const t of f.threats) expect(f.pressure[t.district]).toBeGreaterThan(CALM);
    // a second player joins: a third threat
    frontJoined(f, SITES, ["a", "b"]);
    expect(f.threats.length).toBe(3);
  });

  it("closes a wave once every player has fought: held calms, left alone presses harder", () => {
    const f = newFront(SITES, { seed: 3 });
    const [mine, other] = f.threats;
    expect(frontAct(f, SITES, ["a"], "a", { k: "claim", threat: mine!.id })).toBeNull();
    expect(frontAct(f, SITES, ["a"], "a", { k: "claim", threat: other!.id })).toMatch(/its block/);
    expect(frontAct(f, SITES, ["a"], "b", { k: "report", threat: mine!.id, held: true, lost: 0, razed: [] })).toMatch(/isn't yours/);
    frontAct(f, SITES, ["a"], "a", { k: "report", threat: mine!.id, held: true, lost: 0, razed: [5, 9] });
    expect(f.wave).toBe(2);
    expect(f.pressure[mine!.district]).toBe(CALM);
    expect(f.pressure[other!.district]).toBe(ATTACKED);
    expect(f.razed).toEqual([5, 9]);
    expect(f.trust).toBe(7);
    // the district pressed hardest is offered again
    expect(f.threats.some((t) => t.district === other!.district)).toBe(true);
    expect(f.news.some((n) => /left alone/.test(n))).toBe(true);
  });

  it("costs trust by a block's grade (D-208): held with losses one, lost two, a result kept without a grade one", () => {
    const after = (report: { held: boolean; lost: number; grade?: "held" | "losses" | "lost" }) => {
      const f = newFront(SITES, { seed: 3 });
      const t = f.threats[0]!;
      frontAct(f, SITES, ["a"], "a", { k: "claim", threat: t.id });
      frontAct(f, SITES, ["a"], "a", { k: "report", threat: t.id, razed: [], ...report });
      return f;
    };
    expect(after({ held: true, lost: 0, grade: "held" }).trust).toBe(7);
    expect(after({ held: false, lost: 9, grade: "losses" }).trust).toBe(6);
    const lost = after({ held: false, lost: 90, grade: "lost" });
    expect(lost.trust).toBe(5);
    expect(lost.news[0]).toMatch(/lost, 90 people lost: still threatened \(trust −2\)/);
    expect(after({ held: false, lost: 9 }).trust).toBe(6);
    // a district under attack: held with losses eases it to threatened; lost leaves it under attack
    const attacked = (grade: "losses" | "lost") => {
      const f = newFront(SITES, { seed: 3 });
      const t = f.threats[0]!;
      f.pressure[t.district] = ATTACKED;
      frontAct(f, SITES, ["a"], "a", { k: "claim", threat: t.id });
      frontAct(f, SITES, ["a"], "a", { k: "report", threat: t.id, held: grade !== "lost", lost: 50, razed: [], grade });
      return { pressure: f.pressure[t.district], news: f.news[0] };
    };
    expect(attacked("losses").pressure).toBe(THREATENED);
    expect(attacked("lost")).toMatchObject({ pressure: ATTACKED, news: expect.stringMatching(/lost, 50 people lost: still under attack/) });
    // a page's grade taken only when it is one
    expect(frontMessage({ k: "report", threat: 1, held: false, lost: 9, razed: [], grade: "lost" })).toMatchObject({ grade: "lost" });
    expect(frontMessage({ k: "report", threat: 1, held: false, lost: 9, razed: [], grade: "won" })).not.toHaveProperty("grade");
  });

  it("a district left alone is overrun: trust lost, a calm neighbour threatened", () => {
    const f = newFront(SITES, { seed: 11 });
    const ignored = f.threats[1]!.district;
    for (let w = 0; w < 2; w++) {
      const t = f.threats.find((x) => x.district !== ignored)!;
      frontAct(f, SITES, ["a"], "a", { k: "claim", threat: t.id });
      frontAct(f, SITES, ["a"], "a", { k: "report", threat: t.id, held: true, lost: 0, razed: [] });
    }
    expect(f.pressure[ignored]).toBe(OVERRUN);
    expect(f.trust).toBe(5);
    expect(f.news.find((n) => /overrun/.test(n))).toMatch(/spreads to/);
    expect(f.threats.every((t) => t.district !== ignored)).toBe(true);
  });

  it("waits for every player, lets go of a leaver's block, and ends held or lost", () => {
    const f = newFront(SITES, { seed: 5, players: 2 });
    const [a, b] = f.threats;
    frontAct(f, SITES, ["p", "q"], "p", { k: "claim", threat: a!.id });
    frontAct(f, SITES, ["p", "q"], "q", { k: "claim", threat: b!.id });
    frontAct(f, SITES, ["p", "q"], "p", { k: "report", threat: a!.id, held: false, lost: 3, razed: [] });
    expect(waveDone(f, ["p", "q"])).toBe(false);
    expect(f.wave).toBe(1);
    // q leaves without fighting: the wave closes on p's fight alone
    frontLeft(f, SITES, ["p"], "q");
    expect(f.wave).toBe(2);
    expect(f.trust).toBe(8);
    expect(f.pressure[a!.district]).toBe(THREATENED);
    // the rest fought and held
    while (!f.over) {
      const t = f.threats[0]!;
      frontAct(f, SITES, ["p"], "p", { k: "claim", threat: t.id });
      frontAct(f, SITES, ["p"], "p", { k: "report", threat: t.id, held: true, lost: 0, razed: [] });
    }
    expect(f.wave).toBe(4);
    expect(f.trust).toBeGreaterThan(0);
    // losing every fight loses the city
    const g = newFront(SITES, { seed: 5, trust: 2 });
    while (!g.over) {
      const t = g.threats[0]!;
      frontAct(g, SITES, ["p"], "p", { k: "claim", threat: t.id });
      frontAct(g, SITES, ["p"], "p", { k: "report", threat: t.id, held: false, lost: 4, razed: [] });
    }
    expect(g.over).toBe("lost");
  });

  it("lets a squad sit a wave out (D-182): the wave waits only on those choosing", () => {
    const f = newFront(SITES, { seed: 9, players: 2 });
    const [a] = f.threats;
    frontAct(f, SITES, ["p", "q"], "p", { k: "claim", threat: a!.id });
    expect(choosing(f, ["p", "q"])).toEqual(["q"]);
    frontAct(f, SITES, ["p", "q"], "p", { k: "report", threat: a!.id, held: true, lost: 0, razed: [] });
    expect(f.wave).toBe(1);
    expect(frontAct(f, SITES, ["p", "q"], "p", { k: "pass" })).toMatch(/its block/);
    frontAct(f, SITES, ["p", "q"], "q", { k: "pass" });
    expect(f.wave).toBe(2);
    expect(f.passed).toEqual([]);
    // a squad that sat out can't then take one
    frontAct(f, SITES, ["p", "q"], "q", { k: "pass" });
    expect(frontAct(f, SITES, ["p", "q"], "q", { k: "claim", threat: f.threats[0]!.id })).toMatch(/sits this wave out/);
    // nobody left: the wave doesn't close on its own
    expect(waveDone(f, [])).toBe(false);
  });

  it("makes the last wave's most pressed threat a finale for two squads (D-187)", () => {
    const ids = ["p", "q", "r"];
    const f = newFront(SITES, { seed: 4, players: 3, waves: 2 });
    expect(f.threats.some((t) => t.joint)).toBe(false);
    for (const [i, p] of ids.entries()) frontAct(f, SITES, ids, p, { k: "claim", threat: f.threats[i]!.id });
    for (const p of ids) frontAct(f, SITES, ids, p, { k: "report", threat: f.threats.find((t) => t.by === p)!.id, held: true, lost: 0, razed: [] });
    expect(f.wave).toBe(2);
    const fin = f.threats[0]!;
    expect(fin.joint).toBe(true);
    expect(f.threats.filter((t) => t.joint)).toHaveLength(1);
    frontAct(f, SITES, ids, "p", { k: "claim", threat: fin.id });
    expect(choosing(f, ids)).toEqual(["q", "r"]);
    frontAct(f, SITES, ids, "q", { k: "claim", threat: fin.id });
    expect(fin.with).toBe("q");
    expect(frontAct(f, SITES, ids, "r", { k: "claim", threat: fin.id })).toMatch(/another squad/);
    // the lead leaves: the second leads
    frontLeft(f, SITES, ["q", "r"], "p");
    expect([fin.by, fin.with]).toEqual(["q", null]);
    // nobody to join: q fights it alone
    frontAct(f, SITES, ["q", "r"], "r", { k: "pass" });
    expect(frontAct(f, SITES, ["q", "r"], "q", { k: "alone", threat: fin.id })).toBeNull();
    expect(fin.joint).toBe(false);
    frontAct(f, SITES, ["q", "r"], "q", { k: "report", threat: fin.id, held: true, lost: 0, razed: [] });
    expect(f.over).toBe("held");
  });

  it("swaps a block no fight could be made on, the squad's or one nobody has taken, not another squad's", () => {
    const f = newFront(SITES, { seed: 5 });
    const [mine, open] = f.threats;
    const was = open!.site;
    expect(frontAct(f, SITES, ["a", "b"], "a", { k: "swap", threat: open!.id, site: was })).toBeNull();
    expect(open!.site).not.toBe(was);
    // the other page that made no fight there, a moment later: swapped once
    const now = open!.site;
    expect(frontAct(f, SITES, ["a", "b"], "b", { k: "swap", threat: open!.id, site: was })).toMatch(/moved/);
    expect(open!.site).toBe(now);
    expect(SITES.map((_, i) => i).filter((i) => f.threats.some((t) => t.site === i)).length).toBe(f.threats.length);
    frontAct(f, SITES, ["a", "b"], "b", { k: "claim", threat: mine!.id });
    expect(frontAct(f, SITES, ["a", "b"], "a", { k: "swap", threat: mine!.id })).toMatch(/isn't yours/);
  });

  it("checks what a page sends", () => {
    expect(frontMessage({ k: "claim", threat: 3 })).toEqual({ k: "claim", threat: 3 });
    expect(frontMessage({ k: "claim", threat: "3" })).toBeNull();
    expect(frontMessage({ k: "swap", threat: 3, site: 7 })).toEqual({ k: "swap", threat: 3, site: 7 });
    expect(frontMessage({ k: "swap", threat: 3, site: "7" })).toEqual({ k: "swap", threat: 3 });
    expect(frontMessage({ k: "report", threat: 1, held: true, lost: -2, razed: [1, -1, 2.5, "x", 4] })).toEqual({ k: "report", threat: 1, held: true, lost: 0, razed: [1, 4] });
    expect(frontMessage({ k: "nuke", threat: 1 })).toBeNull();
    expect(frontMessage({ k: "pass" })).toEqual({ k: "pass" });
    expect(frontMessage({ k: "rescue", threat: 2 })).toEqual({ k: "rescue", threat: 2 });
  });
});

// 120 sites on a 12 × 10 grid: 10 districts, two crews
const CITY: FrontSite[] = Array.from({ length: 120 }, (_, i) => ({ name: `Block ${i}`, x: (i % 12) * 40, y: Math.floor(i / 12) * 40, score: 0.5 + ((i * 7) % 10) / 100 }));

describe("the live front (docs/tactics/live-front.md)", () => {
  /** A front with crews whose every roll comes up as asked. */
  const rolled = (held: number, opts: { waves?: number } = {}) => {
    const was = FRONT.crewOdds;
    FRONT.crewOdds = [
      [held, 0],
      [held, 0],
    ];
    try {
      return newFront(CITY, { seed: 6, crews: true, ...opts });
    } finally {
      FRONT.crewOdds = was;
    }
  };
  const crewsOf = (f: Front) => f.threats.filter((t) => isCrew(t.by));

  it("makes at least five districts, even of a small city's boards", () => {
    expect(districtsOf(SITES.slice(0, 21))).toHaveLength(5);
  });

  it("puts a crew in for every four districts, each bringing as much trust as there are crews", () => {
    const f = newFront(CITY, { seed: 6, crews: true });
    expect(f.districts).toHaveLength(10);
    expect(f.crews).toEqual(["crew:Bravo", "crew:Charlie"]);
    expect(f.trust).toBe(11);
    expect(newFront(SITES, { seed: 6, crews: true }).crews).toHaveLength(1);
    expect(newFront(CITY, { seed: 6 }).crews).toEqual([]);
    // a threat for each squad and crew, and one more; each with a prize
    expect(f.threats).toHaveLength(4);
    expect(f.threats.every((t) => PRIZES.includes(t.prize!))).toBe(true);
    // the crews on the most pressed blocks, rolled
    const taken = crewsOf(f);
    expect(taken.map((t) => t.by).sort()).toEqual(f.crews);
    expect(taken.every((t) => t.roll)).toBe(true);
    const top = Math.max(...f.threats.map((t) => f.pressure[t.district]!));
    expect(taken.every((t) => f.pressure[t.district] === top)).toBe(true);
  });

  it("closes the wave on the squad's fight, the crews' blocks as they rolled", () => {
    const f = rolled(1);
    const mine = f.threats.find((t) => !t.by)!;
    expect(frontAct(f, CITY, ["me"], "me", { k: "claim", threat: crewsOf(f)[0]!.id })).toMatch(/another squad/);
    expect(frontAct(f, CITY, ["me"], "me", { k: "rescue", threat: crewsOf(f)[0]!.id })).toMatch(/nobody is calling/);
    frontAct(f, CITY, ["me"], "me", { k: "claim", threat: mine.id });
    expect(waveDone(f, ["me"])).toBe(false);
    frontAct(f, CITY, ["me"], "me", { k: "report", threat: mine.id, held: true, lost: 0, razed: [] });
    expect(f.wave).toBe(2);
    expect(f.news.filter((n) => /^(Bravo|Charlie) held .*: calm again\./.test(n))).toHaveLength(2);
    expect(f.trust).toBe(11);
    // the crews take blocks again
    expect(crewsOf(f)).toHaveLength(2);
  });

  it("a call nobody answers loses its block and rests its crew; one answered is the squad's to fight", () => {
    const f = rolled(0);
    const [called, left] = crewsOf(f);
    expect(called!.roll).toBe("lost");
    // a called block is a step riskier
    expect(riskOf(f, called!)).toBe(f.pressure[called!.district]! + 1);
    expect(prizeWorth(f, called!)).toBe(FRONT.prizeWorth[riskOf(f, called!)]);
    expect(frontAct(f, CITY, ["me"], "me", { k: "rescue", threat: called!.id })).toBeNull();
    expect(called!.by).toBe("me");
    expect(frontAct(f, CITY, ["me"], "me", { k: "rescue", threat: left!.id })).toMatch(/its block/);
    const crew = left!.by!;
    frontAct(f, CITY, ["me"], "me", { k: "report", threat: called!.id, held: true, lost: 0, razed: [] });
    expect(f.wave).toBe(2);
    expect(f.trust).toBe(11 - 2);
    expect(f.news.some((n) => n.startsWith(`${crew.slice(5)} fell back`) && /sits the next wave out/.test(n))).toBe(true);
    // the crew that went unanswered sits this wave out; the one rescued fights
    expect(f.passed).toEqual([crew]);
    expect(crewsOf(f).map((t) => t.by)).toEqual(f.crews!.filter((c) => c !== crew));
  });

  it("makes the last wave a step riskier, and no finale for two with only crews beside the squad", () => {
    const f = newFront(CITY, { seed: 6, crews: true, waves: 1 });
    const t = f.threats.find((x) => !x.by)!;
    expect(riskOf(f, t)).toBe(f.pressure[t.district]! + 1);
    expect(f.threats.some((x) => x.joint)).toBe(false);
  });
});
