import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { cameraRay, openWorld, STEEP_PROJECTION, yawProjection, type OpenedWorld } from "@pixelworlds/engine";
import { Boards, dominantAngle } from "@pixelworlds/engine/boards";
import { arenaFromBoard, hiddenFrom, rooftop } from "@pixelworlds/tactics";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { characterZones, hiddenPenalty, spearman, surveyCity, titleOf, turnOf, typologyOf, WEIGHTS, type ObjectRecord, type Site, type SurveyResult } from "../src/survey";

/** The map survey's pieces (D-174, docs/tactics/map-survey.md). */
describe("the map survey", () => {
  it("measures terracing as a rank correlation: rising, flat or falling", () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([4, 3, 2, 1], [10, 20, 30, 40])).toBeCloseTo(-1);
    expect(spearman([5, 5, 5, 5], [1, 2, 3, 4])).toBe(0);
  });

  it("takes more off for each hidden cell than for the one before (D-177)", () => {
    expect(hiddenPenalty(0)).toBe(0);
    expect(hiddenPenalty(8)).toBeGreaterThan(2 * hiddenPenalty(4));
    expect(hiddenPenalty(0.3 * 64)).toBeCloseTo(WEIGHTS.penalty.hidden);
  });

  it("zones a city by character where its building types tell places apart, a grid where they can't", () => {
    const W = 128;
    const H = 128;
    const none = new Uint8Array(W * H);
    // the west of brownstones, the east of towers, a few apartments everywhere: two characters
    const objects: ObjectRecord[] = [];
    for (let y = 0; y < H; y += 3)
      for (let x = 0; x < W; x += 3) objects.push({ g: x < 64 ? "building.brownstone" : x % 9 ? "building.tower" : "building.apartment", x, y });
    const z = characterZones(W, H, objects, none, none);
    expect(z.mode).toBe("character");
    expect(z.zoneAt(10, 10)).not.toBe(z.zoneAt(120, 10));
    // one kind of building everywhere: nothing to tell places apart
    const same = objects.map((o) => ({ ...o, g: "building.residential" }));
    expect(characterZones(W, H, same, none, none).mode).toBe("grid");
  });

  it("names landmarks and kinds of place", () => {
    expect(titleOf("flatiron-building")).toBe("Flatiron Building");
    expect(titleOf("pont-neuf-north")).toBe("Pont Neuf");
    expect(titleOf("ntt-docomo-yoyogi-building")).toBe("NTT Docomo Yoyogi Building");
    expect(typologyOf("building.brownstone")).toBe("brownstone blocks");
    expect(typologyOf("building.tower")).toBe("towers");
  });
});

/**
 * Boards scored as they're played (D-205): turned to their buildings' angle,
 * seen from a view turned with them. Hong Kong surveyed as
 * tools/survey-sites.mjs does (its idf over the six cities), on a coarser
 * stride.
 */
describe("the map survey's turned boards", () => {
  const ROOT = new URL("../../../", import.meta.url);
  const CITIES = ["nyc-walk", "hongkong-walk", "kyoto-walk", "paris-walk", "sf-walk", "tokyo-walk"];
  const objectsOf = (world: string) => (JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/${world}/objects.json.gz`, ROOT))).toString()) as { instances: ObjectRecord[] }).instances;
  let w: OpenedWorld;
  let survey: SurveyResult;
  const site = (x0: number, y0: number, cell: number) => survey.sites.find((s) => s.x0 === x0 && s.y0 === y0 && s.cell === cell)!;

  beforeAll(async () => {
    vi.stubGlobal("fetch", async (url: string | URL) => {
      try {
        return new Response(readFileSync(new URL(`fixtures${new URL(String(url)).pathname}`, ROOT)));
      } catch {
        return new Response("not found", { status: 404 });
      }
    });
    const style = (id: string) => JSON.parse(readFileSync(new URL(`worlds/_styles/${id}/style.json`, ROOT), "utf8")) as object;
    w = await openWorld({ worldUrl: "hongkong-walk/", base: "https://pixelworld.test/", style });
    const groups = CITIES.map((c) => new Set(objectsOf(c).map((o) => o.g)));
    const idf = new Map([...new Set(groups.flatMap((g) => [...g]))].map((g) => [g, Math.log(CITIES.length / groups.filter((s) => s.has(g)).length)]));
    survey = await surveyCity(w, { objects: objectsOf("hongkong-walk"), idf, cities: CITIES.length, step: 8 });
  }, 60_000);

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("measures a board its buildings don't turn exactly as before", () => {
    const measured = ({ angle, floor, toward, terms, facts }: Site) => ({ angle, floor, toward, terms, facts });
    // as the survey measured them before it turned boards
    expect(measured(site(72, 40, 1))).toEqual({
      angle: 0,
      floor: undefined,
      toward: [-1, -1],
      terms: { hidden: 1, terraced: 0.8513538300524479, clearance: 0.828125, water: 0, fire: 0.6666666666666666, topples: 1, leaps: 0.6666666666666666, bands: 0.6666666666666666, chokepoints: 0.3333333333333333, landmark: 0, signature: 0.6302635695090206, richness: 0.21207572888698567, age: 0.27749999999999997 },
      facts: { buildings: 11, hiddenCells: 9, water: 0, burnable: 2, cut: 11, typology: "building.tonglau" },
    });
    expect(measured(site(160, 360, 2))).toEqual({
      angle: 0,
      floor: 13,
      toward: [1, -1],
      terms: { hidden: 1, terraced: 0.2115878597663013, clearance: 0.40234375, water: 1, fire: 0, topples: 1, leaps: 1, bands: 0.3333333333333333, chokepoints: 0, landmark: 0.8, signature: 0.6839080459770115, richness: 0.2632642015007799, age: 0.5 },
      facts: { buildings: 10, hiddenCells: 1, water: 0, burnable: 0, cut: 153, landmark: "the-peninsula", typology: "building.commercial" },
    });
  });

  it("measures a turned board in its own frame, from a camera turned with it", async () => {
    const m = w.world.manifest;
    const boards = new Boards(w);
    /** A site's board cut at an angle, its arena (a rooftop map's as the site has it), and the cells hidden from a side. */
    const hidden = async (s: Site, angle: number, toward: readonly [number, number]) => {
      const board = await boards.add({ x0: s.x0, y0: s.y0, w: 8, h: 8, cell: s.cell, angle });
      const flat = arenaFromBoard(board, w.query, m.surfaces as Record<string, string>, { metersPerCell: m.scale.metersPerCell });
      const a = s.floor === undefined ? flat : rooftop(flat, s.floor);
      boards.remove(board);
      // on rooftops, only the roofs count
      return { buildings: a.structures.length, cells: hiddenFrom(board, a, toward).reduce((n, v, k) => n + (s.floor !== undefined && a.struct[k]! < 0 ? 0 : v), 0) };
    };
    const turned = survey.sites.filter((s) => s.angle);
    expect(turned.length).toBeGreaterThanOrEqual(4);
    let unlike = 0;
    for (const s of turned) {
      const span = 8 * s.cell;
      // turned as the game turns its fight
      expect(s.angle).toBe(turnOf(dominantAngle(w.query, [s.x0, s.y0, s.x0 + span, s.y0 + span])));
      // its side a diagonal of the board's frame, its camera's ray that diagonal turned with the view
      const r = ([0, 1, 2, 3] as const).find((q) => cameraRay(STEEP_PROJECTION, q)[0] === s.toward[0] && cameraRay(STEEP_PROJECTION, q)[1] === s.toward[1])!;
      const [rx, ry] = cameraRay(yawProjection(STEEP_PROJECTION, -s.angle), r);
      expect(Math.hypot(rx - s.toward[0], ry - s.toward[1])).toBeGreaterThan(0.2);
      expect(await hidden(s, s.angle, [rx, ry])).toEqual({ buildings: s.facts.buildings, cells: s.facts.hiddenCells });
      // not what the board along the grid shows from that diagonal
      const flat = await hidden(s, 0, s.toward);
      if (flat.buildings !== s.facts.buildings || flat.cells !== s.facts.hiddenCells) unlike++;
    }
    expect(unlike).toBeGreaterThan(0);
    boards.dispose();
  });
});
