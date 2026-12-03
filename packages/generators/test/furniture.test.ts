import { describe, expect, it } from "vitest";
import { buildObjects, footprintMask, generateModel, rotateModel, type AssetCatalog, type VoxelModel } from "../src/index";

/** Street and park furniture (D-215) and stairs (D-217). */

const catalog: AssetCatalog = {
  "prop.bench": { generator: "bench", ramps: { seat: "wood", frame: "iron" } },
  "prop.picnic": { generator: "picnicTable", ramps: { top: "wood" } },
  "prop.fountain": { generator: "drinkingFountain", ramps: { body: "stone", basin: "white" } },
  "prop.playground": {
    generator: "playStructure",
    ramps: { frame: "iron", "frame.red": "red", deck: "wood", slide: "white", roof: "red", "roof.blue": "stone" },
  },
  "prop.shelter": { generator: "busShelter", ramps: { glass: "glass", roof: "stone", frame: "iron", ad: "lit" } },
  "prop.lamppost": { generator: "lampPost", ramps: { pole: "iron", lamp: "lit" } },
  "prop.stairs": { generator: "stairs", ramps: { tread: "stone", cheek: "iron" } },
  "prop.bin": { generator: "post", ramps: { body: "wood", "body.stone": "stone", cap: "iron" } },
  "prop.bollard": { generator: "post", ramps: { body: "iron" } },
  "prop.sign": { generator: "parkSign", ramps: { board: "white", post: "iron" } },
  "prop.hoop": { generator: "basketballHoop", ramps: { pole: "iron", board: "white", rim: "red" } },
};
const rampIds = new Map(["wood", "iron", "stone", "white", "red", "glass", "lit"].map((n, i) => [n, i + 1]));
const ramp = (m: VoxelModel, x: number, y: number, z: number) => {
  const k = m.get(x, y, z);
  return k ? m.materials[k] : 0;
};

describe("furniture", () => {
  it("draws each piece in its roles, with its front on −y", () => {
    const bench = generateModel(catalog, rampIds, "prop.bench", { seed: 1 });
    expect([bench.sx, bench.sy, bench.sz]).toEqual([3, 2, 3]);
    // the seat in front, a voxel up; the back behind it, a voxel higher
    expect([ramp(bench, 1, 0, 1), ramp(bench, 1, 1, 2), ramp(bench, 1, 0, 0)]).toEqual([1, 1, 0]);
    expect(ramp(bench, 0, 0, 0)).toBe(2); // a leg
    const shelter = generateModel(catalog, rampIds, "prop.shelter", { seed: 1 });
    // open to the street on −y between the advert and the side wing; glass behind
    expect([ramp(shelter, 1, 0, 1), ramp(shelter, 2, 0, 1), ramp(shelter, 2, 1, 1)]).toEqual([0, 0, 6]);
    expect([ramp(shelter, 0, 0, 1), ramp(shelter, 3, 0, 1), ramp(shelter, 2, 0, 3)]).toEqual([7, 6, 3]);
    const lamp = generateModel(catalog, rampIds, "prop.lamppost", { seed: 1 });
    expect([lamp.sz, ramp(lamp, 0, 0, 5), ramp(lamp, 0, 0, 6)]).toEqual([7, 7, 2]);
    for (const g of ["prop.picnic", "prop.fountain", "prop.playground"])
      expect(generateModel(catalog, rampIds, g, { seed: 3 }).count()).toBeGreaterThan(0);
  });

  it("turns its front to face the way an instance's quarter turn says", () => {
    const bench = generateModel(catalog, rampIds, "prop.bench", { seed: 1 });
    // a quarter turn takes −y to +x: the seat (front) now on the +x side
    const turned = rotateModel(bench, 1);
    expect([turned.sx, turned.sy]).toEqual([2, 3]);
    expect([ramp(turned, 1, 1, 1), ramp(turned, 0, 1, 2)]).toEqual([1, 1]);
  });

  it("draws bins, bollards, signs and hoops (D-220)", () => {
    const bins = Array.from({ length: 12 }, (_, s) => generateModel(catalog, rampIds, "prop.bin", { seed: s }));
    // a can under its lid, in either body colour by seed
    for (const bin of bins) expect([bin.sx, bin.sy, bin.sz, ramp(bin, 0, 0, 1)]).toEqual([1, 1, 2, 2]);
    expect(new Set(bins.map((b) => ramp(b, 0, 0, 0)))).toEqual(new Set([1, 3]));
    const bollard = generateModel(catalog, rampIds, "prop.bollard", { seed: 1 });
    expect([ramp(bollard, 0, 0, 0), ramp(bollard, 0, 0, 1)]).toEqual([2, 2]);
    // a board on two posts, open between them
    const sign = generateModel(catalog, rampIds, "prop.sign", { seed: 1 });
    expect([ramp(sign, 0, 0, 0), ramp(sign, 1, 0, 0), ramp(sign, 2, 0, 0), ramp(sign, 1, 0, 2)]).toEqual([2, 0, 2, 4]);
    // the rim in front of the board, toward the court (−y); the pole behind it
    const hoop = generateModel(catalog, rampIds, "prop.hoop", { seed: 1 });
    expect([ramp(hoop, 1, 0, 5), ramp(hoop, 0, 1, 6), ramp(hoop, 1, 2, 0), ramp(hoop, 1, 0, 0)]).toEqual([5, 4, 2, 0]);
  });

  it("varies a play structure's colours by seed", () => {
    const roofs = new Set(
      Array.from({ length: 12 }, (_, s) => {
        const m = generateModel(catalog, rampIds, "prop.playground", { seed: s });
        return ramp(m, 1, 1, m.sz - 2);
      }),
    );
    expect(roofs.size).toBeGreaterThan(1);
  });
});

describe("stairs", () => {
  // a flight 8 voxels long and 4 across along +x, its line through the middle
  const fp: [number, number][] = [
    [0, 0],
    [8, 0],
    [8, 4],
    [0, 4],
  ];
  const { mask } = footprintMask(fp, 1);
  const frame = (rise: [number, number]) => ({ x0: 0, y0: 0, voxel: 1, line: { a: [0, 2] as [number, number], b: [8, 2] as [number, number], half: 2, rise } });
  const heights = (m: VoxelModel, y: number) =>
    Array.from({ length: m.sx }, (_, x) => {
      let top = 0;
      for (let z = 0; z < m.sz; z++) if (ramp(m, x, y, z) === 3) top = z + 1;
      return top;
    });

  it("climbs a voxel a tread from the ground at one end to the ground at the other", () => {
    const up = generateModel(catalog, rampIds, "prop.stairs", { seed: 1, mask, frame: frame([0, 4]) });
    expect(heights(up, 2)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    // the other way: from b down to a
    const down = generateModel(catalog, rampIds, "prop.stairs", { seed: 1, mask, frame: frame([4, 0]) });
    expect(heights(down, 2)).toEqual([4, 4, 3, 3, 2, 2, 1, 1]);
    // cheek walls a voxel above the treads at its sides, none in its middle
    expect([ramp(up, 3, 0, 2), ramp(up, 3, 3, 2), ramp(up, 3, 2, 2)]).toEqual([2, 2, 0]);
  });

  it("leaves a short flight's cheeks off: they would read as rails on the path", () => {
    const short = generateModel(catalog, rampIds, "prop.stairs", { seed: 1, mask, frame: frame([0, 2]) });
    expect(heights(short, 2)).toEqual([1, 1, 1, 1, 2, 2, 2, 2]);
    expect([ramp(short, 3, 0, 1), ramp(short, 3, 3, 1)]).toEqual([0, 0]);
  });

  it("draws nothing on the level: the path's paint is the stairway there", () => {
    expect(generateModel(catalog, rampIds, "prop.stairs", { seed: 1, mask, frame: frame([0.3, 0.6]) }).count()).toBe(0);
  });

  it("takes its rise from the ground under its line's ends in a bake", () => {
    const inst = { g: "prop.stairs", x: 4, y: 2, s: 1, fp, ln: [0, 2, 8, 2] as [number, number, number, number], lw: 2 };
    const out = buildObjects([inst], {
      catalog,
      rampIds,
      voxel: { h: 1, v: 1 },
      voxelMeters: 1,
      heightStretch: 1,
      heightAt: (x) => x / 2, // the ground climbs half a voxel a voxel along x
    });
    expect(out.failures).toEqual([]);
    expect(out.merged.vertexCount).toBeGreaterThan(0);
  });
});
