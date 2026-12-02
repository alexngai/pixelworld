import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentTypeFor, indexWorld, publishWorld, signS3Request, syncWorld } from "./fixtures.mjs";
import { resolveStartTiles, resolveTileSource, resolveWorldUrl, worldIdFromUrl, WORLDS_LOCK } from "../apps/site/src/worlds.ts";

const temps = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "pw-fixtures-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true });
});

function makeWorld(root, name, extra = {}) {
  const dir = join(root, name);
  mkdirSync(join(dir, "chunks"), { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ id: name, format: "pixelworld-world" }));
  writeFileSync(join(dir, "chunks", "0_0.pxwc.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
  for (const [rel, val] of Object.entries(extra)) {
    const p = join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, val);
  }
  return dir;
}

describe("fixtures tooling", () => {
  it("indexes a world deterministically and ignores local-only files", () => {
    const root = tempDir();
    const dir = makeWorld(root, "demo", {
      "start-tiles.bin": "local-prebake",
      ".synced-hash": "old-hash\n",
      ".DS_Store": "junk",
    });
    const a = indexWorld(dir, "demo");
    expect(a.world).toBe("demo");
    expect(a.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(a.files.map((f) => f.path)).toEqual(["chunks/0_0.pxwc.gz", "manifest.json"]);

    writeFileSync(join(dir, "start-tiles.bin"), "changed-prebake");
    expect(indexWorld(dir, "demo").hash).toBe(a.hash);

    writeFileSync(join(dir, "chunks", "0_0.pxwc.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x01]));
    expect(indexWorld(dir, "demo").hash).not.toBe(a.hash);
  });

  it("picks safe content types without gzip content-encoding", () => {
    expect(contentTypeFor("manifest.json")).toBe("application/json; charset=utf-8");
    expect(contentTypeFor("heroes/bridge.png")).toBe("image/png");
    expect(contentTypeFor("chunks/0_0.pxwc.gz")).toBe("application/octet-stream");
    expect(contentTypeFor("geo.i32.gz")).toBe("application/octet-stream");
  });

  it("signs S3 requests deterministically with SigV4", () => {
    const now = new Date("2026-11-30T08:00:00.000Z");
    const req = signS3Request({
      method: "PUT",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      bucket: "pixelworld-worlds",
      key: "sf/abcd1234/chunks/0_0.pxwc.gz",
      body: Buffer.from("hello"),
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "SECRETEXAMPLE",
      now,
    });
    expect(req.url).toBe("https://acct.r2.cloudflarestorage.com/pixelworld-worlds/sf/abcd1234/chunks/0_0.pxwc.gz");
    expect(req.headers["x-amz-date"]).toBe("20261130T080000Z");
    expect(req.headers["Authorization"]).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261130\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
  });

  it("publishes files with _index.json last and skips when already present", async () => {
    const root = tempDir();
    makeWorld(root, "demo");
    const uploaded = [];
    const store = new Map();
    const fetcher = async (url, init = {}) => {
      const method = (init.method ?? "GET").toUpperCase();
      if (method === "HEAD") {
        const key = new URL(url).pathname.slice(1);
        return new Response(null, { status: store.has(key) ? 200 : 404 });
      }
      if (method === "PUT") {
        const key = new URL(url).pathname.replace(/^\/pixelworld-worlds\//, "");
        uploaded.push({ key, cacheControl: init.headers["Cache-Control"], contentType: init.headers["Content-Type"] });
        store.set(key, Buffer.from(init.body));
        return new Response(null, { status: 200 });
      }
      return new Response(null, { status: 405 });
    };

    const first = await publishWorld("demo", {
      fixturesDir: root,
      origin: "https://worlds.example.test",
      bucket: "pixelworld-worlds",
      accountId: "acct",
      accessKeyId: "key",
      secretAccessKey: "secret",
      fetcher,
    });
    expect(first.status).toBe("uploaded");
    expect(uploaded.map((u) => u.key)).toEqual([
      `demo/${first.hash}/chunks/0_0.pxwc.gz`,
      `demo/${first.hash}/manifest.json`,
      `demo/${first.hash}/_index.json`,
    ]);
    expect(uploaded.every((u) => u.cacheControl === "public, max-age=31536000, immutable")).toBe(true);

    // Second publish sees _index.json via HEAD and skips upload.
    const second = await publishWorld("demo", {
      fixturesDir: root,
      origin: "https://worlds.example.test",
      bucket: "pixelworld-worlds",
      accountId: "acct",
      accessKeyId: "key",
      secretAccessKey: "secret",
      fetcher,
    });
    expect(second.status).toBe("exists");
    expect(uploaded).toHaveLength(3);
  });

  it("syncs a world from public HTTPS, verifies hashes, preserves start-tiles, and caches", async () => {
    const srcRoot = tempDir();
    const dstRoot = tempDir();
    const srcDir = makeWorld(srcRoot, "demo");
    const index = indexWorld(srcDir, "demo");

    // Pre-seed a local start-tiles.bin to verify it survives a re-sync.
    mkdirSync(join(dstRoot, "demo"), { recursive: true });
    writeFileSync(join(dstRoot, "demo", "start-tiles.bin"), "prebaked");

    let gets = 0;
    const fetcher = async (url) => {
      gets++;
      const rel = url.split(`/demo/${index.hash}/`)[1];
      if (rel === "_index.json") return new Response(JSON.stringify(index), { status: 200 });
      return new Response(readFileSync(join(srcDir, rel)), { status: 200 });
    };

    const entry = { hash: index.hash, files: index.files.length, bytes: index.bytes };
    const r1 = await syncWorld("demo", entry, { origin: "https://worlds.example.test", fixturesDir: dstRoot, fetcher });
    expect(r1.status).toBe("downloaded");
    expect(gets).toBe(3); // _index.json + 2 files
    expect(readFileSync(join(dstRoot, "demo", "start-tiles.bin"), "utf8")).toBe("prebaked");
    expect(existsSync(join(dstRoot, "demo", "chunks", "0_0.pxwc.gz"))).toBe(true);

    // Second sync hits local marker and performs zero HTTP requests.
    const r2 = await syncWorld("demo", entry, { origin: "https://worlds.example.test", fixturesDir: dstRoot, fetcher });
    expect(r2.status).toBe("cached");
    expect(gets).toBe(3);
  });

  it("rejects corrupted downloads on sha256 mismatch", async () => {
    const srcRoot = tempDir();
    const dstRoot = tempDir();
    const srcDir = makeWorld(srcRoot, "demo");
    const index = indexWorld(srcDir, "demo");
    const fetcher = async (url) => {
      const rel = url.split(`/demo/${index.hash}/`)[1];
      if (rel === "_index.json") return new Response(JSON.stringify(index), { status: 200 });
      return new Response(Buffer.from("corrupted"), { status: 200 });
    };
    const entry = { hash: index.hash, files: index.files.length, bytes: index.bytes };
    await expect(syncWorld("demo", entry, { origin: "https://worlds.example.test", fixturesDir: dstRoot, fetcher })).rejects.toThrow(/sha256 mismatch/);
  });
});

describe("world URL resolution", () => {
  it("resolves locked worlds to R2 in remote mode and keeps local paths in dev mode", () => {
    const sfHash = WORLDS_LOCK.worlds["sf-walk"].hash;
    expect(resolveWorldUrl("/sf-walk/", { remote: false })).toBe("/sf-walk/");
    expect(resolveWorldUrl("/sf-walk/", { remote: true })).toBe(`${WORLDS_LOCK.origin}/sf-walk/${sfHash}/`);
    expect(resolveWorldUrl("sf-walk", { remote: true })).toBe(`${WORLDS_LOCK.origin}/sf-walk/${sfHash}/`);
    // Explicit http URLs and unlocked scratch worlds are never rewritten.
    expect(resolveWorldUrl("http://127.0.0.1:8000/", { remote: true })).toBe("http://127.0.0.1:8000/");
    expect(resolveWorldUrl("/_try/", { remote: true })).toBe("/_try/");
  });

  it("extracts world ids from both relative paths and R2 URLs", () => {
    const sfHash = WORLDS_LOCK.worlds["sf-walk"].hash;
    expect(worldIdFromUrl("/sf-walk/")).toBe("sf-walk");
    expect(worldIdFromUrl(`${WORLDS_LOCK.origin}/sf-walk/${sfHash}/`)).toBe("sf-walk");
    expect(worldIdFromUrl("http://127.0.0.1:8000/")).toBeNull();
  });

  it("resolves remote tile source and disables redundant local start-tiles for locked R2 worlds", () => {
    expect(resolveTileSource({ remote: false })).toBeUndefined();
    expect(resolveTileSource({ remote: true })).toBe(`${WORLDS_LOCK.origin}/_tiles/`);
    expect(resolveStartTiles("/sf-walk/", false, { remote: true })).toBe(false);
    expect(resolveStartTiles("/sf-walk/", true, { remote: false })).toBe(true);
    expect(resolveStartTiles("/sf-walk/", true, { remote: true })).toBe(false);
    expect(resolveStartTiles("http://127.0.0.1:8000/", true, { remote: true })).toBe(true);
  });
});
