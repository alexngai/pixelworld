import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeBakedTile, tilePrefixHash as enginePrefixHash } from "../packages/engine/src/runtime/tileCache.ts";
import { pluginCodeHash, REPO } from "./bake-code.mjs";
import { encodePxbt, tileFileFromKey, tilePrefixHash } from "./tiles.mjs";

describe("tiles prebake and R2 tooling", () => {
  it("matches the engine's tilePrefixHash exactly", () => {
    for (const s of ["sf-walk|abc|def|bake:123|objects", "nyc-walk|123|456|bake:789|objects|plugins:@pixelworlds/city-nyc@0.4.0#deadbeef"]) {
      expect(tilePrefixHash(s)).toBe(enginePrefixHash(s));
    }
  });

  it("encodes .pxbt files that the engine's decodeBakedTile decodes losslessly", async () => {
    const raw = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80]);
    const buf = encodePxbt({ left: -32, top: 16, width: 2, height: 1, depthBase: 4.25, pixels: gzipSync(raw) });
    const img = await decodeBakedTile(new Uint8Array(buf));
    expect(img).not.toBeNull();
    expect({ left: img.left, top: img.top, width: img.width, height: img.height, depthBase: img.depthBase }).toEqual({
      left: -32,
      top: 16,
      width: 2,
      height: 1,
      depthBase: 4.25,
    });
    expect([...img.pixels]).toEqual([...raw]);
  });

  it("maps unmodified tile keys to .pxbt filenames and rejects modified ones", () => {
    expect(tileFileFromKey("sf|h|s|bake:1|objects|0:3,4")).toBe("r0_3_4.pxbt");
    expect(tileFileFromKey("sf|h|s|bake:1|objects|2:3,4@p16,-16,0;12,12,-14;0.8,0.8,0.6")).toMatch(/^r2_3_4@[0-9a-f]{8}\.pxbt$/);
    expect(tileFileFromKey("sf|h|s|bake:1|objects|top:0,0,64,64:4:0:1")).toBe("top_0_0_64_64_4_0_1.pxbt");
    expect(tileFileFromKey("sf|h|s|bake:1|objects|0:3,4|edits:1")).toBeNull();
    expect(tileFileFromKey("sf|h|s|bake:1|objects|0:3,4|cut:2")).toBeNull();
    expect(tileFileFromKey("sf|h|s|bake:1|objects|0:3,4:bare")).toBeNull();
  });

  it("computes deterministic 16-hex source hashes for all six city packs", () => {
    for (const city of ["city-sf", "city-nyc", "city-kyoto", "city-hongkong", "city-paris", "city-tokyo"]) {
      const h = pluginCodeHash(join(REPO, "packages", city));
      expect(h).toMatch(/^[0-9a-f]{16}$/);
    }
  });
});
