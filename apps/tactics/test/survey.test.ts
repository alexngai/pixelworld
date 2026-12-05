import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { cameraRay, openWorld, STEEP_PROJECTION, yawProjection, type OpenedWorld } from "@pixelworlds/engine";
import { Boards, dominantAngle, type Board } from "@pixelworlds/engine/boards";
import { arenaFromBoard, rooftop } from "@pixelworlds/tactics";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { characterZones, hiddenPenalty, occlusion, spearman, surveyCity, titleOf, turnOf, typologyOf, WEIGHTS, type ObjectRecord, type Site, type SurveyResult } from "../src/survey";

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
    // no gate: on past it, faster still (D-229)
    expect(hiddenPenalty(0.45 * 64)).toBeCloseTo(2.25 * WEIGHTS.penalty.hidden);
  });

  it("hides a cell by degree: a house before it a little, a tower all of it (D-229)", () => {
    // a world of 32 × 32 cells, a board at (8, 8); the cell (3, 3) on the ground, a building on (4, 4) between it and the camera
    const W = 32;
    const board = { origin: [8, 8], cell: 1, w: 8, h: 8 } as unknown as Board;
    const g = { struct: new Int16Array(64).fill(-1), roof: new Float32Array(64), structures: [{ object: 7 }] };
    g.struct[4 * 8 + 4] = 0;
    const hidden = (high: number, object = 7) => {
      const wall = new Int32Array(W * W).fill(-1);
      const top = new Float32Array(W * W);
      wall[12 * W + 12] = object;
      top[12 * W + 12] = high;
      const walls = { W, H: W, wall, top, tallest: new Map([[object, high]]) };
      return occlusion(walls, board, g, (k) => k === 3 * 8 + 3, [1, 1, 3], true);
    };
    expect(hidden(2.5)).toBe(0.5); // a unit's feet and waist
    expect(hidden(40)).toBe(1);
    expect(hidden(1)).toBe(0); // below every ray
    expect(hidden(40, 9)).toBe(0); // not the board's: the fight cuts it away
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
    // as the survey measured them before it turned boards, but how hidden, now by degree (D-229)
    expect(measured(site(56, 112, 2))).toEqual({
      angle: 0,
      floor: undefined,
      toward: [1, 1],
      terms: { hidden: 0.5572916666666666, terraced: 0.8639188293424648, clearance: 0.87109375, water: 0, fire: 1, topples: 0, leaps: 0.6666666666666666, bands: 0.6666666666666666, chokepoints: 1, landmark: 0, signature: 0.4313725490196078, richness: 0.3770212270039858, age: 0.5 },
      facts: { buildings: 7, hiddenCells: 8.5, water: 0, burnable: 14, cut: 33, typology: "building.tonglau" },
    });
    expect(measured(site(160, 360, 2))).toEqual({
      angle: 0,
      floor: 13,
      toward: [1, 1],
      terms: { hidden: 0.8880208333333333, terraced: 0.47837665416212527, clearance: 0.625, water: 1, fire: 0, topples: 1, leaps: 1, bands: 0.3333333333333333, chokepoints: 0, landmark: 0.8, signature: 0.6839080459770115, richness: 0.2632642015007799, age: 0.5 },
      facts: { buildings: 10, hiddenCells: 2.15, water: 0, burnable: 0, cut: 96, landmark: "the-peninsula", typology: "building.commercial" },
    });
  });

  it("measures a turned board in its own frame, from a camera turned with it", async () => {
    const m = w.world.manifest;
    const boards = new Boards(w);
    /** The buildings of a site's board cut at an angle (a rooftop map's as the site has it). */
    const buildings = async (s: Site, angle: number) => {
      const board = await boards.add({ x0: s.x0, y0: s.y0, w: 8, h: 8, cell: s.cell, angle });
      const flat = arenaFromBoard(board, w.query, m.surfaces as Record<string, string>, { metersPerCell: m.scale.metersPerCell });
      boards.remove(board);
      return (s.floor === undefined ? flat : rooftop(flat, s.floor)).structures.length;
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
      expect(await buildings(s, s.angle)).toBe(s.facts.buildings);
      // not what the board along the grid holds
      if ((await buildings(s, 0)) !== s.facts.buildings) unlike++;
    }
    expect(unlike).toBeGreaterThan(0);
    boards.dispose();
  });
});
