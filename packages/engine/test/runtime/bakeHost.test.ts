import { describe, expect, it, vi } from "vitest";
import type { Projection } from "@pixelworlds/grid";
import type { BakeTileMessage } from "../../src/runtime/protocol";

/** The bake worker's host (D-207): a tile in a projection of its own is baked in it, and scenes are kept by yaw. */

const rec = vi.hoisted(() => ({ bakes: [] as { scene: object; yaw?: number }[], released: [] as object[] }));
vi.mock("@pixelworlds/bake", () => ({
  // no WebGL here: a baker that records what it bakes and lets go
  Baker: class {
    setStyle(): void {}
    bake(scene: object, _r: number, _owned: unknown, opts: { projection?: Projection }) {
      rec.bakes.push({ scene, yaw: opts.projection?.yaw });
      return null;
    }
    releaseScene(scene: object): void {
      rec.released.push(scene);
    }
  },
}));
const { BakeHost, sceneOut } = await import("../../src/runtime/bakeHost");

const gl = { getExtension: () => null } as unknown as WebGL2RenderingContext;
const turned: Projection = { x: [14, -18, 0], y: [13, 11, -8], d: [1.2, 0.7, 1 / 3], yaw: -29 };
const tile = (id: number, projection?: Projection, tx = 0): BakeTileMessage => ({
  type: "bakeTile",
  id,
  rotation: 0,
  tx,
  ty: 0,
  slice: { x0: 0, y0: 0, width: 4, height: 4, layers: {} as never },
  ...(projection ? { projection } : {}),
});

describe("the bake host", () => {
  it("bakes a tile in its own projection, keeps scenes by yaw, and lets none go when the view turns", () => {
    const posted: { type: string; id?: number }[] = [];
    const host = new BakeHost(gl, (m) => posted.push(m));
    host.handle({ type: "init", style: {} as never, tileSize: 4, margin: 0, floor: 0, worldWidth: 8, worldHeight: 8 });
    host.handle(tile(1)); // the view's (unturned): meshed
    host.handle(tile(2, turned)); // baked ahead at a yaw: baked in it, meshed at it
    host.handle(tile(3)); // the view's again: its scene kept, not meshed again
    host.handle({ type: "projection", projection: turned });
    host.handle(tile(4)); // the view turned: the turned scene kept
    expect(posted.filter((m) => m.type === "baked").map((m) => m.id)).toEqual([1, 2, 3, 4]);
    expect(rec.bakes.map((b) => b.yaw)).toEqual([undefined, -29, undefined, -29]);
    const [a, b, c, d] = rec.bakes.map((x) => x.scene);
    expect(b).not.toBe(a);
    expect(c).toBe(a);
    expect(d).toBe(b);
    expect(rec.released).toEqual([]);
  });

  it("keeps the scenes of tiles baked ahead apart from the view's: the view's own bakes don't push them out", () => {
    rec.bakes.length = 0;
    rec.released.length = 0;
    const host = new BakeHost(gl, () => {});
    host.handle({ type: "init", style: {} as never, tileSize: 4, margin: 0, floor: 0, worldWidth: 16, worldHeight: 8, meshScenes: 1 });
    host.handle(tile(1, turned, 0)); // baked ahead
    host.handle(tile(2, undefined, 1)); // the view's: one kept
    host.handle(tile(3, undefined, 2)); // the view's next pushes its last out, not the one baked ahead
    expect(rec.released).toEqual([rec.bakes[1]!.scene]);
    host.handle({ type: "projection", projection: turned });
    host.handle(tile(4, undefined, 0)); // turned to it: the scene baked ahead, not meshed again
    expect(rec.bakes[3]!.scene).toBe(rec.bakes[0]!.scene);
  });

  it("keeps the first scenes of a yaw baked ahead, its last place taking each tile as it comes, for its other rotations", () => {
    rec.bakes.length = 0;
    rec.released.length = 0;
    const host = new BakeHost(gl, () => {});
    host.handle({ type: "init", style: {} as never, tileSize: 4, margin: 0, floor: 0, worldWidth: 16, worldHeight: 8, meshScenes: 2 });
    for (const tx of [0, 1, 2, 2, 3, 3]) host.handle(tile(tx + 1, turned, tx)); // each tile in two rotations, nearest first
    const [a, b, c, c2, d, d2] = rec.bakes.map((x) => x.scene);
    expect(c2).toBe(c); // tile 2's second rotation: not meshed again
    expect(d2).toBe(d);
    expect(rec.released).toEqual([b, c]); // the first kept, the last place rolling
    host.handle(tile(7, turned, 0));
    expect(rec.bakes[6]!.scene).toBe(a);
  });
});

describe("which scene a bake worker lets go", () => {
  it("lets the view's oldest go, and of tiles baked ahead a yaw's newest", () => {
    expect(sceneOut(["0|1,1", "0|2,1"], "0|3,1", 2, false)).toBe("0|1,1");
    expect(sceneOut(["-29|1,1"], "-29|3,1", 2, true)).toBeUndefined();
    expect(sceneOut(["-29|1,1", "-29|2,1"], "-29|3,1", 2, true)).toBe("-29|2,1");
    // another yaw's in the lane: the oldest goes, as the view's do
    expect(sceneOut(["13|1,1", "-29|2,1"], "-29|3,1", 2, true)).toBe("13|1,1");
  });
});
