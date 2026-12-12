#!/usr/bin/env node
/**
 * Pre-bake and publish pixel-art tiles to Cloudflare R2 (`worlds.pixelworld.site/_tiles/`).
 *
 * Tiles live under a build-specific, content-addressed prefix:
 *
 *   https://worlds.pixelworld.site/_tiles/<world>/<prefixHash>/
 *     index.json          what is pre-baked here (startTiles, projections, topDown)
 *     start.pxst          first-view pack (same format as tools/prebake.mjs)
 *     r0_12_8.pxbt        individual gzipped tile (24-byte "PXBT" header + gzip pixels)
 *     r0_12_8@steep.pxbt  steep-projection tile (Skyline Tactics)
 *     top_0_0_64_64_4_0_1.pxbt  TopDownMap tile (Skyline Tactics overworld)
 *
 * Commands:
 *   node tools/tiles.mjs start --world <id> [--url URL] [--sizes 1440x900] [--force] [--dry-run]
 *       Checks HEAD on R2 first; if start.pxst is already published for this build's
 *       tile key prefix, exits immediately without baking. Otherwise bakes in Chromium
 *       and uploads start.pxst + index.json to R2.
 *
 *   node tools/tiles.mjs publish --world <id> [--url URL] [--projections iso] [--rotations 0] [--topdown] [--force] [--dry-run]
 *       Bakes full-world tiles for the requested projections/rotations (and/or 64x64@4px
 *       TopDownMap tiles) in Chromium, uploads individual .pxbt files + index.json to R2.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { DEFAULT_ACCOUNT_ID, DEFAULT_BUCKET, DEFAULT_ORIGIN, REPO, loadEnvFile, readLock, signS3Request } from "./fixtures.mjs";
import { encodePack } from "./prebake.mjs";

const TILES_PREFIX = "_tiles";
const CONCURRENCY = 20;

/** Matches packages/engine/src/runtime/tileCache.ts `hashString`. */
export function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Matches packages/engine/src/runtime/tileCache.ts `tilePrefixHash`. */
export function tilePrefixHash(prefix) {
  return hashString(prefix) + hashString(`\0${prefix}`);
}

/** Wrap a tile's already-gzipped IndexedDB pixel buffer in a 24-byte "PXBT" header. */
export function encodePxbt({ left, top, width, height, depthBase, pixels }) {
  const head = Buffer.alloc(24);
  head.write("PXBT", 0, "ascii");
  head.writeInt32LE(left, 4);
  head.writeInt32LE(top, 8);
  head.writeUInt32LE(width, 12);
  head.writeUInt32LE(height, 16);
  head.writeFloatLE(depthBase, 20);
  return Buffer.concat([head, pixels]);
}

/** Convert an unmodified tile cache key into its `.pxbt` filename and projection metadata, or null. */
export function tileFileFromKey(key) {
  const parts = key.split("|");
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith("edits:") || p.startsWith("cells:") || p.startsWith("cut:")) return null;
  }
  const tile = parts[parts.length - 1] ?? "";
  if (/^top:\d+,\d+,\d+,\d+:\d+:\d+:[01]$/.test(tile)) return `${tile.replace(/[:,]/g, "_")}.pxbt`;
  const m = /^([0-3]):(-?\d+),(-?\d+)(?:@(.+))?$/.exec(tile);
  if (m) return `r${m[1]}_${m[2]}_${m[3]}${m[4] ? `@${hashString(m[4])}` : ""}.pxbt`;
  return null;
}

/** Extract `{ proj, rot }` from a view tile cache key, or null for non-view tiles. */
export function tileProjectionFromKey(key) {
  const tile = key.split("|").at(-1) ?? "";
  const m = /^([0-3]):(-?\d+),(-?\d+)(?:@(.+))?$/.exec(tile);
  return m ? { proj: m[4] ?? "iso", rot: Number(m[1]) } : null;
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        await fn(items[idx], idx);
      }
    }),
  );
}

async function withRetry(fn, attempts = 5) {
  let last;
  for (let n = 0; n < attempts; n++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (e?.retryable === false || n === attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, 250 * 2 ** n));
    }
  }
  throw last;
}

async function putR2Object({ accountId, bucket, accessKeyId, secretAccessKey, key, body, contentType, cacheControl }) {
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required to upload tiles to R2");
  }
  const endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  await withRetry(async () => {
    const signed = signS3Request({
      method: "PUT",
      endpoint,
      bucket,
      key,
      body,
      headers: { "Content-Type": contentType, "Cache-Control": cacheControl },
      accessKeyId,
      secretAccessKey,
    });
    const res = await fetch(signed.url, { method: "PUT", headers: signed.headers, body });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`PUT ${key}: HTTP ${res.status} ${text.slice(0, 200)}`);
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }
  });
}

async function viewerServer(url) {
  if (url) return { url: url.replace(/\/$/, ""), stop: () => {} };
  const port = 5197;
  const child = spawn("pnpm", ["--filter", "@pixelworlds/web", "exec", "vite", "--port", String(port), "--strictPort"], {
    cwd: REPO,
    stdio: "ignore",
    detached: true,
  });
  const base = `http://localhost:${port}`;
  for (let t = 0; t < 120; t++) {
    try {
      if ((await fetch(base)).ok) return { url: base, stop: () => process.kill(-child.pid) };
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  process.kill(-child.pid);
  throw new Error("viewer dev server did not start");
}

async function readIndexedDbTiles(page, prefix) {
  const rows = await page.evaluate(async (p) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("pixelworld-tiles", 1);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const all = (op) =>
      new Promise((res, rej) => {
        const r = op(db.transaction("tiles").objectStore("tiles"));
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    const [keys, recs] = [await all((s) => s.getAllKeys()), await all((s) => s.getAll())];
    const base64 = (buf) => {
      const b = new Uint8Array(buf);
      let s = "";
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      return btoa(s);
    };
    return keys
      .map((key, i) => ({ key, rec: recs[i] }))
      .filter(({ key }) => typeof key === "string" && key.startsWith(p))
      .map(({ key, rec }) => ({
        key,
        left: rec.left,
        top: rec.top,
        width: rec.width,
        height: rec.height,
        depthBase: rec.depthBase,
        pixels: base64(rec.pixels),
      }));
  }, `${prefix}|`);
  return rows.map((t) => ({ ...t, pixels: Buffer.from(t.pixels, "base64") }));
}

async function waitSettled(page) {
  return page.evaluate(async () => {
    const view = window.__pixelworld;
    await view.ready();
    let still = 0;
    for (;;) {
      const s = view.stats();
      const settled = s.tilesPending === 0 && (s.cache === "off" || s.cacheWrites >= s.tilesBaked - s.modelsFailed);
      still = settled ? still + 1 : 0;
      if (still >= 3) return s;
      await new Promise((r) => setTimeout(r, 250));
    }
  });
}

async function readRemoteIndex(origin, world, prefixHash) {
  try {
    const res = await fetch(`${origin}/${TILES_PREFIX}/${world}/${prefixHash}/index.json?t=${Date.now()}`);
    return res.ok ? await res.json() : {};
  } catch {
    return {};
  }
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opt = {
    cmd,
    world: null,
    url: null,
    sizes: "1440x900",
    projections: ["iso"],
    rotations: [0],
    topdown: false,
    force: false,
    dryRun: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--world") opt.world = rest[++i];
    else if (a === "--url") opt.url = rest[++i];
    else if (a === "--sizes") opt.sizes = rest[++i];
    else if (a === "--projections") opt.projections = rest[++i].split(",").filter(Boolean);
    else if (a === "--rotations") opt.rotations = rest[++i].split(",").map(Number);
    else if (a === "--topdown") opt.topdown = true;
    else if (a === "--force") opt.force = true;
    else if (a === "--dry-run") opt.dryRun = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!["start", "publish"].includes(cmd ?? "") || !opt.world) {
    throw new Error(
      "usage: node tools/tiles.mjs <start|publish> --world <id> [--url URL] [--sizes WxH,...] [--projections iso,steep] [--rotations 0,1,2,3] [--topdown] [--force] [--dry-run]",
    );
  }
  return opt;
}

async function main() {
  loadEnvFile(join(REPO, ".env.r2"));
  const opt = parseArgs(process.argv.slice(2));
  const lock = readLock();
  const origin = (process.env.WORLDS_ORIGIN ?? lock.origin ?? DEFAULT_ORIGIN).replace(/\/$/, "");
  const bucket = process.env.R2_BUCKET ?? lock.bucket ?? DEFAULT_BUCKET;
  const accountId = process.env.R2_ACCOUNT_ID ?? lock.accountId ?? DEFAULT_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

  const localManifest = join(REPO, "fixtures", opt.world, "manifest.json");
  if (!existsSync(localManifest) && !lock.worlds?.[opt.world]) {
    throw new Error(`world "${opt.world}" not found in fixtures/ or worlds.lock.json`);
  }

  const server = await viewerServer(opt.url);
  const gpu = process.platform === "darwin" ? ["--use-angle=metal"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
  const browser = await chromium.launch({ args: [...gpu, "--ignore-gpu-blocklist"] });
  const t0 = Date.now();

  try {
    const context = await browser.newContext();

    if (opt.cmd === "start") {
      const sizes = opt.sizes.split(",").map((s) => s.split("x").map(Number));
      const [w0, h0] = sizes[0];
      const page = await context.newPage();
      await page.setViewportSize({ width: w0, height: h0 });
      await page.goto(`${server.url}/?world=/${opt.world}/&traffic=0&fog=0&splats=0&weather=0&paused=1&hud=0&startTiles=0&tiles=0`);
      await page.waitForFunction(() => Boolean(window.__pixelworld), null, { timeout: 300_000, polling: 250 });
      const prefix = await page.evaluate(() => window.__pixelworld.stats().tileKeyPrefix);
      if (!prefix) throw new Error("viewer did not report tileKeyPrefix");
      const prefixHash = tilePrefixHash(prefix);
      const startKey = `${TILES_PREFIX}/${opt.world}/${prefixHash}/start.pxst`;
      const startUrl = `${origin}/${startKey}`;

      if (!opt.force) {
        const head = await fetch(startUrl, { method: "HEAD" }).catch(() => null);
        if (head?.ok) {
          console.log(`${opt.world}@${prefixHash}: start.pxst already on R2 (skipped in ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
          return;
        }
      }

      let stats = await waitSettled(page);
      for (const [w, h] of sizes.slice(1)) {
        const p2 = await context.newPage();
        await p2.setViewportSize({ width: w, height: h });
        await p2.goto(`${server.url}/?world=/${opt.world}/&traffic=0&fog=0&splats=0&weather=0&paused=1&hud=0&startTiles=0&tiles=0`);
        await p2.waitForFunction(() => Boolean(window.__pixelworld), null, { timeout: 300_000, polling: 250 });
        stats = await waitSettled(p2);
      }
      if (stats.modelsFailed) throw new Error(`${stats.modelsFailed} models failed to generate; aborting upload`);

      const tiles = await readIndexedDbTiles(page, prefix);
      if (!tiles.length) throw new Error("no tiles baked into IndexedDB");
      const pack = encodePack(tiles.sort((a, b) => (a.key < b.key ? -1 : 1)));
      const sec = ((Date.now() - t0) / 1000).toFixed(1);

      if (opt.dryRun) {
        console.log(`${opt.world}@${prefixHash}: dry-run ${tiles.length} start tiles (${(pack.length / 2 ** 20).toFixed(2)} MB) in ${sec} s`);
        return;
      }

      await putR2Object({
        accountId,
        bucket,
        accessKeyId,
        secretAccessKey,
        key: startKey,
        body: pack,
        contentType: "application/octet-stream",
        cacheControl: "public, max-age=31536000, immutable",
      });

      const prevIndex = await readRemoteIndex(origin, opt.world, prefixHash);
      const nextIndex = { ...prevIndex, startTiles: "start.pxst" };
      await putR2Object({
        accountId,
        bucket,
        accessKeyId,
        secretAccessKey,
        key: `${TILES_PREFIX}/${opt.world}/${prefixHash}/index.json`,
        body: Buffer.from(JSON.stringify(nextIndex, null, 2) + "\n"),
        contentType: "application/json; charset=utf-8",
        cacheControl: "public, max-age=300",
      });
      console.log(`${opt.world}@${prefixHash}: uploaded start.pxst (${tiles.length} tiles, ${(pack.length / 2 ** 20).toFixed(2)} MB) in ${sec} s`);
      return;
    }

    // `publish`: bake full world tiles for requested projections/rotations and/or TopDownMap.
    let prefix = null;
    let prefixHash = null;
    let page = null;

    for (const proj of opt.projections) {
      page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 800 });
      const projParam = proj === "iso" ? "" : `&projection=${proj}`;
      await page.goto(`${server.url}/?world=/${opt.world}/&traffic=0&fog=0&splats=0&weather=0&paused=1&hud=0&startTiles=0&tiles=0&idle=0&ground=0&zoom=2${projParam}`);
      await page.waitForFunction(() => Boolean(window.__pixelworld), null, { timeout: 300_000, polling: 250 });
      const info = await page.evaluate(() => ({
        prefix: window.__pixelworld.stats().tileKeyPrefix,
        ...window.__pixelworld.worldSize(),
      }));
      prefix = info.prefix;
      prefixHash = tilePrefixHash(prefix);

      const step = Math.max(info.tileSize * 2, 64);
      for (const rot of opt.rotations) {
        await page.evaluate((r) => window.__pixelworld.setRotation(r), rot);
        for (let y = info.tileSize / 2; y < info.cellsY + step / 2; y += step) {
          for (let x = info.tileSize / 2; x < info.cellsX + step / 2; x += step) {
            await page.evaluate(
              ({ cx, cy }) => window.__pixelworld.lookAt(cx, cy),
              { cx: Math.min(info.cellsX - 1, x), cy: Math.min(info.cellsY - 1, y) },
            );
            await waitSettled(page);
          }
        }
      }
    }

    const bakedTopDown = [];
    if (opt.topdown) {
      if (!page) {
        page = await context.newPage();
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto(`${server.url}/?world=/${opt.world}/&traffic=0&fog=0&splats=0&weather=0&paused=1&hud=0&startTiles=0&tiles=0&idle=0&ground=0`);
        await page.waitForFunction(() => Boolean(window.__pixelworld), null, { timeout: 300_000, polling: 250 });
      }
      const info = await page.evaluate(() => ({
        prefix: window.__pixelworld.stats().tileKeyPrefix,
        ...window.__pixelworld.worldSize(),
      }));
      prefix = info.prefix;
      prefixHash = tilePrefixHash(prefix);
      const sz = 64;
      for (let y = 0; y < info.cellsY; y += sz) {
        for (let x = 0; x < info.cellsX; x += sz) {
          await page.evaluate(
            ({ x0, y0, x1, y1 }) => window.__pixelworld.bakeTopDown(x0, y0, x1, y1, { px: 4, tilt: 0, shadows: true, cache: true }),
            { x0: x, y0: y, x1: Math.min(info.cellsX, x + sz), y1: Math.min(info.cellsY, y + sz) },
          );
        }
      }
      bakedTopDown.push("64:4:0:1");
    }

    const tiles = (await readIndexedDbTiles(page, prefix)).filter((t) => tileFileFromKey(t.key) !== null);
    let totalBytes = 0;
    const actualProjections = {};
    const uploads = tiles.map((t) => {
      const body = encodePxbt(t);
      totalBytes += body.length;
      const pr = tileProjectionFromKey(t.key);
      if (pr) actualProjections[pr.proj] = [...new Set([...(actualProjections[pr.proj] ?? []), pr.rot])].sort((a, b) => a - b);
      return { file: tileFileFromKey(t.key), body };
    });
    const sec = ((Date.now() - t0) / 1000).toFixed(1);

    if (opt.dryRun) {
      console.log(`${opt.world}@${prefixHash}: dry-run ${uploads.length} tiles (${(totalBytes / 2 ** 20).toFixed(2)} MB) in ${sec} s`);
      return;
    }

    await mapLimit(uploads, CONCURRENCY, async ({ file, body }) => {
      await putR2Object({
        accountId,
        bucket,
        accessKeyId,
        secretAccessKey,
        key: `${TILES_PREFIX}/${opt.world}/${prefixHash}/${file}`,
        body,
        contentType: "application/octet-stream",
        cacheControl: "public, max-age=31536000, immutable",
      });
    });

    const prevIndex = await readRemoteIndex(origin, opt.world, prefixHash);
    const mergedProjections = { ...(prevIndex.projections ?? {}) };
    for (const [p, rots] of Object.entries(actualProjections)) {
      mergedProjections[p] = [...new Set([...(mergedProjections[p] ?? []), ...rots])].sort((a, b) => a - b);
    }
    const mergedTopDown = [...new Set([...(prevIndex.topDown ?? []), ...bakedTopDown])].sort();
    const nextIndex = {
      ...prevIndex,
      ...(Object.keys(mergedProjections).length ? { projections: mergedProjections } : {}),
      ...(mergedTopDown.length ? { topDown: mergedTopDown } : {}),
    };
    await putR2Object({
      accountId,
      bucket,
      accessKeyId,
      secretAccessKey,
      key: `${TILES_PREFIX}/${opt.world}/${prefixHash}/index.json`,
      body: Buffer.from(JSON.stringify(nextIndex, null, 2) + "\n"),
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, max-age=300",
    });
    console.log(`${opt.world}@${prefixHash}: uploaded ${uploads.length} tiles (${(totalBytes / 2 ** 20).toFixed(2)} MB) + index.json in ${sec} s`);
  } finally {
    await browser.close();
    server.stop();
  }
}

if (process.argv[1] && readFileSync && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
