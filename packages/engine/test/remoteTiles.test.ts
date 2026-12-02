import { describe, expect, it, vi } from "vitest";
import { decodeBakedTile, encodeBakedTile, RemoteTiles, remoteTileFile, tilePrefixHash, type RemoteTilesIndex } from "../src/runtime";

const sampleImage = () => ({
  left: -120,
  top: 48,
  width: 4,
  height: 2,
  depthBase: 12.5,
  pixels: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]),
});

describe("remote pre-baked tiles (.pxbt + RemoteTiles)", () => {
  it("encodes and decodes a .pxbt tile losslessly", async () => {
    const img = sampleImage();
    const bytes = await encodeBakedTile(img);
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("PXBT");
    const decoded = await decodeBakedTile(bytes);
    expect(decoded).not.toBeNull();
    expect(decoded!.left).toBe(img.left);
    expect(decoded!.top).toBe(img.top);
    expect(decoded!.width).toBe(img.width);
    expect(decoded!.height).toBe(img.height);
    expect(decoded!.depthBase).toBe(img.depthBase);
    expect([...decoded!.pixels]).toEqual([...img.pixels]);
    expect(await decodeBakedTile(new Uint8Array([0, 1, 2]))).toBeNull();
  });

  it("maps only unmodified, index-covered tile keys to filenames", () => {
    const steepKey = "p16,-16,0;12,12,-14;0.8,0.8,0.6";
    const idx: RemoteTilesIndex = {
      projections: { iso: [0, 2], [steepKey]: [0] },
      topDown: ["64:4:0:1"],
    };
    const p = "sf-walk|abc|def|bake:123|objects";
    expect(remoteTileFile(`${p}|0:12,8`, idx)).toBe("r0_12_8.pxbt");
    expect(remoteTileFile(`${p}|2:12,8`, idx)).toBe("r2_12_8.pxbt");
    expect(remoteTileFile(`${p}|1:12,8`, idx)).toBeNull(); // unbaked rotation
    expect(remoteTileFile(`${p}|0:12,8@${steepKey}`, idx)).toMatch(/^r0_12_8@[0-9a-f]{8}\.pxbt$/);
    expect(remoteTileFile(`${p}|1:12,8@${steepKey}`, idx)).toBeNull();
    expect(remoteTileFile(`${p}|0:12,8@p15,-17,0;13,11,-14;0.7,0.9,0.6`, idx)).toBeNull(); // yawed fight board
    expect(remoteTileFile(`${p}|0:12,8:bare`, idx)).toBeNull();
    expect(remoteTileFile(`${p}|0:12,8:cutaway`, idx)).toBeNull();
    expect(remoteTileFile(`${p}|0:12,8|edits:42`, idx)).toBeNull();
    expect(remoteTileFile(`${p}|0:12,8|cells:1,2,rock,,`, idx)).toBeNull();
    expect(remoteTileFile(`${p}|0:12,8|cut:7`, idx)).toBeNull();
    // TopDownMap tiles (including partial edge tiles)
    expect(remoteTileFile(`${p}|top:0,0,64,64:4:0:1`, idx)).toBe("top_0_0_64_64_4_0_1.pxbt");
    expect(remoteTileFile(`${p}|top:576,576,618,590:4:0:1`, idx)).toBe("top_576_576_618_590_4_0_1.pxbt");
    expect(remoteTileFile(`${p}|top:10,0,74,64:4:0:1`, idx)).toBeNull(); // misaligned
    expect(remoteTileFile(`${p}|top:0,0,64,64:8:0:1`, idx)).toBeNull(); // wrong px
    expect(remoteTileFile(`${p}|top:0,0,64,64:4:0:1|edits:9`, idx)).toBeNull();
  });

  it("loads index.json once, fetches covered tiles with deduplication, and skips uncovered keys", async () => {
    const img = sampleImage();
    const pxbt = await encodeBakedTile(img);
    const prefix = "sf-walk|abc|def|bake:123|objects";
    const ph = tilePrefixHash(prefix);
    expect(ph).toMatch(/^[0-9a-f]{16}$/);

    const calls: string[] = [];
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/index.json")) {
        return new Response(JSON.stringify({ projections: { iso: [0] }, topDown: ["64:4:0:1"] }), { status: 200 });
      }
      if (url.endsWith("/r0_3_4.pxbt") || url.endsWith("/top_0_0_64_64_4_0_1.pxbt")) {
        return new Response(pxbt as BodyInit, { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const remote = await RemoteTiles.load("https://worlds.example.test/_tiles/", "sf-walk", ph, fetcher as unknown as typeof fetch);
    expect(remote).not.toBeNull();
    expect(calls).toEqual([`https://worlds.example.test/_tiles/sf-walk/${ph}/index.json`]);

    // Deduplicated concurrent fetches for the same tile
    const [a, b] = await Promise.all([remote!.get(`${prefix}|0:3,4`), remote!.get(`${prefix}|0:3,4`)]);
    expect(a?.left).toBe(img.left);
    expect(b?.left).toBe(img.left);
    expect(calls.filter((u) => u.endsWith("/r0_3_4.pxbt"))).toHaveLength(1);

    // TopDownMap tile hit
    const top = await remote!.get(`${prefix}|top:0,0,64,64:4:0:1`);
    expect(top?.width).toBe(img.width);

    // Unbaked rotation or edited tile triggers zero network calls
    const before = calls.length;
    expect(await remote!.get(`${prefix}|1:3,4`)).toBeNull();
    expect(await remote!.get(`${prefix}|0:3,4|edits:5`)).toBeNull();
    expect(calls.length).toBe(before);

    // Missing index.json returns null cleanly
    const missing = await RemoteTiles.load("https://worlds.example.test/_tiles/", "unknown", "0000000000000000", (async () => new Response(null, { status: 404 })) as unknown as typeof fetch);
    expect(missing).toBeNull();
  });
});
