#!/usr/bin/env node
/**
 * Sync and publish pre-built world packages (`fixtures/<world>/`) against
 * Cloudflare R2 (`worlds.pixelworld.site`), pinned by `worlds.lock.json`.
 *
 * Each published world lives at an immutable, content-addressed prefix:
 *
 *   https://worlds.pixelworld.site/<world>/<hash>/
 *     _index.json         list of every file, its size and sha256 (uploaded last)
 *     manifest.json
 *     chunks/...
 *     ...
 *
 * Commands:
 *   node tools/fixtures.mjs sync [world...] [--force]
 *       Download locked worlds from public R2 HTTPS into fixtures/<world>/.
 *       No credentials required; skips worlds already at the locked hash.
 *
 *   node tools/fixtures.mjs publish [world...] [--force] [--dry-run]
 *       Hash local fixtures/<world>/ directories, upload any new/changed worlds
 *       to R2 via the S3-compatible API, and update worlds.lock.json.
 *       Requires R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (plus optional
 *       R2_ACCOUNT_ID / R2_BUCKET).
 *
 *   node tools/fixtures.mjs check [world...]
 *       Exit non-zero if any locked world is missing or differs locally.
 *
 *   node tools/fixtures.mjs lock [world...]
 *       Compute hashes from local fixtures/ and write worlds.lock.json without uploading.
 */
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = fileURLToPath(new URL("..", import.meta.url));
export const FIXTURES_DIR = join(REPO, "fixtures");
export const LOCK_FILE = join(REPO, "worlds.lock.json");
export const DEFAULT_ORIGIN = "https://worlds.pixelworld.site";
export const DEFAULT_BUCKET = "pixelworld-worlds";
export const DEFAULT_ACCOUNT_ID = "4cb0812539e28fe692cd7ef93cac1eeb";

const SYNC_MARKER = ".synced-hash";
const INDEX_FILE = "_index.json";
const IGNORED_FILES = new Set(["start-tiles.bin", SYNC_MARKER, INDEX_FILE, ".DS_Store"]);
const CONCURRENCY = 20;

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const toPosix = (p) => p.split(sep).join("/");

/** MIME type for world package files. Never sets Content-Encoding on .gz: the engine gunzips .gz itself. */
export function contentTypeFor(relPath) {
  if (relPath.endsWith(".json")) return "application/json; charset=utf-8";
  if (relPath.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

/** Recursively list relative file paths under `dir`, excluding local/build-only artifacts. */
export function listWorldFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_FILES.has(entry.name) || entry.name.startsWith("._")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listWorldFiles(full, base));
    else if (entry.isFile()) out.push(toPosix(relative(base, full)));
  }
  return out.sort();
}

/** Build the deterministic file index and 16-hex-char content hash for a world directory. */
export function indexWorld(worldDir, worldName) {
  const paths = listWorldFiles(worldDir);
  if (!paths.includes("manifest.json")) throw new Error(`${worldDir}: missing manifest.json`);
  let totalBytes = 0;
  const files = paths.map((rel) => {
    const bytes = readFileSync(join(worldDir, rel));
    totalBytes += bytes.length;
    return { path: rel, sha256: sha256Hex(bytes), bytes: bytes.length };
  });
  const digest = createHash("sha256");
  for (const f of files) digest.update(`${f.path}\0${f.sha256}\0${f.bytes}\n`);
  const hash = digest.digest("hex").slice(0, 16);
  return { world: worldName, hash, bytes: totalBytes, files };
}

/** Read `worlds.lock.json` if it exists, else an empty lock structure. */
export function readLock(lockPath = LOCK_FILE) {
  if (!existsSync(lockPath)) {
    return { origin: DEFAULT_ORIGIN, bucket: DEFAULT_BUCKET, accountId: DEFAULT_ACCOUNT_ID, worlds: {} };
  }
  return JSON.parse(readFileSync(lockPath, "utf8"));
}

/** Write `worlds.lock.json` with deterministic key ordering. */
export function writeLock(lock, lockPath = LOCK_FILE) {
  const sorted = Object.fromEntries(Object.keys(lock.worlds).sort().map((k) => [k, lock.worlds[k]]));
  const out = {
    origin: lock.origin ?? DEFAULT_ORIGIN,
    bucket: lock.bucket ?? DEFAULT_BUCKET,
    accountId: lock.accountId ?? DEFAULT_ACCOUNT_ID,
    worlds: sorted,
  };
  writeFileSync(lockPath, JSON.stringify(out, null, 2) + "\n");
}

/** Encode an S3 object path segment-by-segment (preserving `/`). */
function encodeS3Path(key) {
  return key
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

/**
 * Sign an R2 S3-compatible request with AWS Signature Version 4 (zero dependencies).
 * Returns `{ url, headers }` ready for `fetch(url, { method, headers, body })`.
 */
export function signS3Request({
  method,
  endpoint,
  bucket,
  key,
  body = Buffer.alloc(0),
  headers = {},
  accessKeyId,
  secretAccessKey,
  region = "auto",
  now = new Date(),
}) {
  const host = new URL(endpoint).host;
  const canonicalUri = `/${encodeS3Path(bucket)}/${encodeS3Path(key)}`;
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v).trim();
  lower["host"] = host;
  lower["x-amz-content-sha256"] = payloadHash;
  lower["x-amz-date"] = amzDate;

  const signedKeys = Object.keys(lower).sort();
  const canonicalHeaders = signedKeys.map((k) => `${k}:${lower[k]}\n`).join("");
  const signedHeaders = signedKeys.join(";");
  const canonicalRequest = [method.toUpperCase(), canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const outHeaders = { ...headers };
  outHeaders["x-amz-content-sha256"] = payloadHash;
  outHeaders["x-amz-date"] = amzDate;
  outHeaders["Authorization"] = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `${endpoint.replace(/\/$/, "")}${canonicalUri}`,
    headers: outHeaders,
  };
}

/** Run `fn` over `items` with at most `limit` in flight. */
async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

/** Retry a network operation on transient HTTP 429/5xx or connection errors. */
async function withRetry(fn, attempts = 5) {
  let lastErr;
  for (let n = 0; n < attempts; n++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (err?.retryable === false || n === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 250 * 2 ** n));
    }
  }
  throw lastErr;
}

function httpError(msg, status) {
  const err = new Error(msg);
  err.status = status;
  err.retryable = status === 429 || status >= 500;
  return err;
}

/** Check whether a world directory already matches `expectedHash` (via marker or full hash). */
function isWorldSynced(worldDir, worldName, expectedHash) {
  const marker = join(worldDir, SYNC_MARKER);
  if (existsSync(marker) && existsSync(join(worldDir, "manifest.json"))) {
    if (readFileSync(marker, "utf8").trim() === expectedHash) return true;
  }
  if (existsSync(join(worldDir, "manifest.json"))) {
    const actual = indexWorld(worldDir, worldName);
    if (actual.hash === expectedHash) {
      writeFileSync(marker, `${expectedHash}\n`);
      return true;
    }
  }
  return false;
}

/** Sync one locked world from public R2 HTTPS into `fixturesDir/<world>/`. */
export async function syncWorld(worldName, entry, { origin, fixturesDir = FIXTURES_DIR, force = false, fetcher = fetch }) {
  const targetDir = join(fixturesDir, worldName);
  if (!force && isWorldSynced(targetDir, worldName, entry.hash)) {
    return { world: worldName, status: "cached", files: entry.files, bytes: entry.bytes };
  }

  const base = `${origin.replace(/\/$/, "")}/${worldName}/${entry.hash}`;
  const index = await withRetry(async () => {
    const res = await fetcher(`${base}/${INDEX_FILE}`);
    if (!res.ok) throw httpError(`GET ${base}/${INDEX_FILE}: HTTP ${res.status}`, res.status);
    return res.json();
  });
  if (index.hash !== entry.hash) {
    throw new Error(`${worldName}: index hash ${index.hash} does not match lockfile ${entry.hash}`);
  }

  const stageDir = join(fixturesDir, `.${worldName}.syncing`);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  // Preserve an existing local start-tiles.bin if one is present.
  const localStartTiles = join(targetDir, "start-tiles.bin");
  const savedStartTiles = existsSync(localStartTiles) ? readFileSync(localStartTiles) : null;

  try {
    await mapLimit(index.files, CONCURRENCY, async (f) => {
      const bytes = await withRetry(async () => {
        const res = await fetcher(`${base}/${f.path}`);
        if (!res.ok) throw httpError(`GET ${base}/${f.path}: HTTP ${res.status}`, res.status);
        const buf = Buffer.from(await res.arrayBuffer());
        const got = sha256Hex(buf);
        if (got !== f.sha256) throw new Error(`${worldName}/${f.path}: sha256 mismatch (got ${got}, expected ${f.sha256})`);
        return buf;
      });
      const dest = join(stageDir, f.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
    });
    if (savedStartTiles) writeFileSync(join(stageDir, "start-tiles.bin"), savedStartTiles);
    writeFileSync(join(stageDir, SYNC_MARKER), `${entry.hash}\n`);
    rmSync(targetDir, { recursive: true, force: true });
    renameSync(stageDir, targetDir);
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
  return { world: worldName, status: "downloaded", files: index.files.length, bytes: index.bytes };
}

/** List local world directories under `fixturesDir` (excluding scratch `_try`/`_variants` and hidden dirs). */
export function listLocalWorlds(fixturesDir = FIXTURES_DIR) {
  if (!existsSync(fixturesDir)) return [];
  return readdirSync(fixturesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith(".") && existsSync(join(fixturesDir, d.name, "manifest.json")))
    .map((d) => d.name)
    .sort();
}

/** Upload one local world directory to R2 under `<world>/<hash>/` (with `_index.json` written last). */
export async function publishWorld(
  worldName,
  {
    fixturesDir = FIXTURES_DIR,
    origin = DEFAULT_ORIGIN,
    bucket = DEFAULT_BUCKET,
    accountId = DEFAULT_ACCOUNT_ID,
    accessKeyId,
    secretAccessKey,
    force = false,
    dryRun = false,
    fetcher = fetch,
  },
) {
  const worldDir = join(fixturesDir, worldName);
  const index = indexWorld(worldDir, worldName);
  const indexUrl = `${origin.replace(/\/$/, "")}/${worldName}/${index.hash}/${INDEX_FILE}`;

  if (!force) {
    try {
      const head = await fetcher(indexUrl, { method: "HEAD" });
      if (head.ok) {
        writeFileSync(join(worldDir, SYNC_MARKER), `${index.hash}\n`);
        return { world: worldName, status: "exists", hash: index.hash, files: index.files.length, bytes: index.bytes };
      }
    } catch {
      // Domain may still be propagating or unreachable; fall through to upload.
    }
  }

  if (dryRun) {
    return { world: worldName, status: "dry-run", hash: index.hash, files: index.files.length, bytes: index.bytes };
  }

  if (!accessKeyId || !secretAccessKey) {
    throw new Error("R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required to publish fixtures to R2");
  }
  const endpoint = `https://${accountId}.r2.cloudflarestorage.com`;

  const uploadObject = async (key, body, contentType) => {
    await withRetry(async () => {
      const signed = signS3Request({
        method: "PUT",
        endpoint,
        bucket,
        key,
        body,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=31536000, immutable",
        },
        accessKeyId,
        secretAccessKey,
      });
      const res = await fetcher(signed.url, { method: "PUT", headers: signed.headers, body });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw httpError(`PUT ${key}: HTTP ${res.status} ${text.slice(0, 200)}`, res.status);
      }
    });
  };

  await mapLimit(index.files, CONCURRENCY, async (f) => {
    const body = readFileSync(join(worldDir, f.path));
    await uploadObject(`${worldName}/${index.hash}/${f.path}`, body, contentTypeFor(f.path));
  });

  // Upload _index.json last so its presence guarantees the entire package is complete.
  const indexBody = Buffer.from(JSON.stringify(index) + "\n");
  await uploadObject(`${worldName}/${index.hash}/${INDEX_FILE}`, indexBody, "application/json; charset=utf-8");

  writeFileSync(join(worldDir, SYNC_MARKER), `${index.hash}\n`);
  return { world: worldName, status: "uploaded", hash: index.hash, files: index.files.length, bytes: index.bytes };
}

function parseCli(argv) {
  const [cmd, ...rest] = argv;
  const opts = { force: false, dryRun: false, worlds: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--force") opts.force = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--only") opts.worlds.push(...rest[++i].split(",").filter(Boolean));
    else if (a.startsWith("-")) throw new Error(`unknown flag: ${a}`);
    else opts.worlds.push(a);
  }
  return { cmd, ...opts };
}

export function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || process.env[m[1]] !== undefined) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    process.env[m[1]] = val;
  }
}

async function main() {
  loadEnvFile(join(REPO, ".env.r2"));
  const { cmd, force, dryRun, worlds } = parseCli(process.argv.slice(2));
  const lock = readLock();

  if (cmd === "sync") {
    const names = worlds.length ? worlds : Object.keys(lock.worlds).sort();
    mkdirSync(FIXTURES_DIR, { recursive: true });
    let downloaded = 0;
    let cached = 0;
    let totalBytes = 0;
    const t0 = Date.now();
    for (const name of names) {
      const entry = lock.worlds[name];
      if (!entry) throw new Error(`world "${name}" is not in worlds.lock.json`);
      const res = await syncWorld(name, entry, { origin: process.env.WORLDS_ORIGIN ?? lock.origin, force });
      if (res.status === "downloaded") {
        downloaded++;
        totalBytes += res.bytes;
        console.log(`  ↓ ${name} (${res.files} files, ${(res.bytes / 2 ** 20).toFixed(2)} MB)`);
      } else {
        cached++;
      }
    }
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`fixtures:sync: ${downloaded} downloaded (${(totalBytes / 2 ** 20).toFixed(1)} MB), ${cached} up to date (${sec} s)`);
    return;
  }

  if (cmd === "publish") {
    const names = worlds.length ? worlds : listLocalWorlds();
    if (!names.length) throw new Error("no world packages found under fixtures/");
    const accountId = process.env.R2_ACCOUNT_ID ?? lock.accountId ?? DEFAULT_ACCOUNT_ID;
    const bucket = process.env.R2_BUCKET ?? lock.bucket ?? DEFAULT_BUCKET;
    const origin = process.env.WORLDS_ORIGIN ?? lock.origin ?? DEFAULT_ORIGIN;
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
    const t0 = Date.now();
    let uploaded = 0;
    let skipped = 0;
    for (const name of names) {
      const res = await publishWorld(name, { origin, bucket, accountId, accessKeyId, secretAccessKey, force, dryRun });
      lock.worlds[name] = { hash: res.hash, files: res.files, bytes: res.bytes };
      if (res.status === "uploaded") {
        uploaded++;
        console.log(`  ↑ ${name}@${res.hash} (${res.files} files, ${(res.bytes / 2 ** 20).toFixed(2)} MB)`);
      } else if (res.status === "exists") {
        skipped++;
        console.log(`  = ${name}@${res.hash} (already on R2)`);
      } else {
        console.log(`  ~ ${name}@${res.hash} (dry-run: ${res.files} files, ${(res.bytes / 2 ** 20).toFixed(2)} MB)`);
      }
    }
    if (!dryRun) {
      lock.origin = origin;
      lock.bucket = bucket;
      lock.accountId = accountId;
      writeLock(lock);
    }
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`fixtures:publish: ${uploaded} uploaded, ${skipped} unchanged (${sec} s)`);
    return;
  }

  if (cmd === "check") {
    const names = worlds.length ? worlds : Object.keys(lock.worlds).sort();
    let bad = 0;
    for (const name of names) {
      const entry = lock.worlds[name];
      if (!entry) throw new Error(`world "${name}" is not in worlds.lock.json`);
      const dir = join(FIXTURES_DIR, name);
      if (!existsSync(join(dir, "manifest.json"))) {
        console.error(`  ✗ ${name}: missing locally (run pnpm fixtures:sync)`);
        bad++;
        continue;
      }
      const actual = indexWorld(dir, name);
      if (actual.hash !== entry.hash) {
        console.error(`  ✗ ${name}: local hash ${actual.hash} != locked ${entry.hash}`);
        bad++;
      }
    }
    if (bad) process.exit(1);
    console.log(`fixtures:check: ${names.length} worlds match worlds.lock.json`);
    return;
  }

  if (cmd === "lock") {
    const names = worlds.length ? worlds : listLocalWorlds();
    if (!names.length) throw new Error("no world packages found under fixtures/");
    for (const name of names) {
      const idx = indexWorld(join(FIXTURES_DIR, name), name);
      lock.worlds[name] = { hash: idx.hash, files: idx.files.length, bytes: idx.bytes };
    }
    writeLock(lock);
    console.log(`fixtures:lock: wrote ${names.length} worlds to worlds.lock.json`);
    return;
  }

  console.error("usage: node tools/fixtures.mjs <sync|publish|check|lock> [world...] [--only a,b] [--force] [--dry-run]");
  process.exit(2);
}

if (process.argv[1] && statSync(process.argv[1]).ino === statSync(fileURLToPath(import.meta.url)).ino) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
