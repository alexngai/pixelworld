import type { BakedImage } from "@pixelworlds/bake";

/** A baked tile in the cache, gzip: about this much (measured across New York's, San Francisco's and Paris's levels). */
const TILE_BYTES = 230 * 1024;

/**
 * Persistent cache of baked tiles in IndexedDB. Pixels are stored gzip-
 * compressed (indexed color and mostly-empty diamonds compress well). Keys
 * include the package hash, style hash and baker version, so any change to
 * the world, the style or the baker makes old entries unreachable; they are
 * pruned by least-recent use once the cache grows past `maxEntries`.
 */
export class TileCache {
  /** Completed writes (for tests and the HUD). */
  writes = 0;

  private constructor(
    private readonly db: IDBDatabase,
    private readonly maxEntries: number,
  ) {}

  /**
   * The cache in IndexedDB. Without `maxEntries`: as many tiles as fit a
   * quarter of the storage the browser offers this origin (about 230 KB each,
   * gzip), at most 2000 (about 450 MB) and at least 200.
   */
  static async open(name = "pixelworld-tiles", maxEntries?: number): Promise<TileCache | null> {
    if (typeof indexedDB === "undefined") return null;
    try {
      if (maxEntries === undefined) {
        const quota = (await globalThis.navigator?.storage?.estimate?.())?.quota;
        maxEntries = quota ? Math.max(200, Math.min(2000, Math.floor(quota / 4 / TILE_BYTES))) : 600;
      }
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore("tiles");
          store.createIndex("used", "used");
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return new TileCache(db, maxEntries);
    } catch {
      return null;
    }
  }

  async get(key: string): Promise<BakedImage | null> {
    try {
      const rec = await this.request<StoredTile | undefined>("readonly", (s) => s.get(key));
      if (!rec) return null;
      const pixels = new Uint8Array(await gunzip(rec.pixels));
      void this.request("readwrite", (s) => s.put({ ...rec, used: Date.now() }, key)).catch(() => {});
      return { left: rec.left, top: rec.top, width: rec.width, height: rec.height, depthBase: rec.depthBase, pixels };
    } catch {
      return null;
    }
  }

  async put(key: string, image: BakedImage): Promise<void> {
    try {
      const rec: StoredTile = {
        left: image.left,
        top: image.top,
        width: image.width,
        height: image.height,
        depthBase: image.depthBase,
        pixels: await gzip(image.pixels),
        used: Date.now(),
      };
      await this.request("readwrite", (s) => s.put(rec, key));
      this.writes++;
      await this.prune();
    } catch {
      // A full or unavailable cache only costs a re-bake.
    }
  }

  private async prune(): Promise<void> {
    const count = await this.request<number>("readonly", (s) => s.count());
    const excess = count - this.maxEntries;
    if (excess <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction("tiles", "readwrite");
      let left = excess;
      tx.objectStore("tiles").index("used").openCursor().onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor || left-- <= 0) return;
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  private request<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const req = op(this.db.transaction("tiles", mode).objectStore("tiles"));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  }
}

/**
 * A world's start tiles (tools/prebake.mjs): the tiles of its first view,
 * baked ahead, read before baking so a first visit shows them at once. Keyed
 * as the tile cache is (package, style, bake code, plugins), so after a change
 * to any of them its tiles no longer match and are baked as before. The file:
 * "PXST", the header's length (u32, little-endian), the header (JSON: each
 * tile's key, placement and the span of its gzip pixels), then the pixels.
 */
export class StartTiles {
  private constructor(
    private readonly tiles: Map<string, StartTile>,
    private readonly data: Uint8Array,
  ) {}

  /** The pack at `url`, or null without one (a dev server answers a missing file with its index.html). */
  static async load(url: string | URL): Promise<StartTiles | null> {
    try {
      const res = await fetch(url);
      return res.ok ? StartTiles.parse(new Uint8Array(await res.arrayBuffer())) : null;
    } catch {
      return null;
    }
  }

  static parse(file: Uint8Array): StartTiles | null {
    if (file.length < 8 || new TextDecoder().decode(file.subarray(0, 4)) !== "PXST") return null;
    const n = new DataView(file.buffer, file.byteOffset).getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(file.subarray(8, 8 + n))) as { tiles: StartTile[] };
    return new StartTiles(new Map(head.tiles.map((t) => [t.key, t])), file.subarray(8 + n));
  }

  get size(): number {
    return this.tiles.size;
  }

  async get(key: string): Promise<BakedImage | null> {
    const t = this.tiles.get(key);
    if (!t) return null;
    const pixels = new Uint8Array(await gunzip(this.data.slice(t.offset, t.offset + t.length).buffer));
    return { left: t.left, top: t.top, width: t.width, height: t.height, depthBase: t.depthBase, pixels };
  }
}

interface StartTile {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
  depthBase: number;
  /** Its gzip pixels in the data after the header. */
  offset: number;
  length: number;
}

interface StoredTile {
  left: number;
  top: number;
  width: number;
  height: number;
  depthBase: number;
  pixels: ArrayBuffer;
  used: number;
}

async function gzip(data: Uint8Array): Promise<ArrayBuffer> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function gunzip(data: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

/** Small stable string hash (FNV-1a, 32-bit, hex) for cache keys. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Deterministic 16-hex-char hash of a world+style+bake+plugins tile key prefix. */
export function tilePrefixHash(prefix: string): string {
  return hashString(prefix) + hashString(`\0${prefix}`);
}

/**
 * Single baked tile file (`.pxbt`): 24-byte header (`"PXBT"`, left i32, top i32,
 * width u32, height u32, depthBase f32, all little-endian) + gzipped pixels.
 */
export async function encodeBakedTile(image: BakedImage): Promise<Uint8Array> {
  const gz = new Uint8Array(await gzip(image.pixels));
  const out = new Uint8Array(24 + gz.length);
  out.set([0x50, 0x58, 0x42, 0x54], 0); // "PXBT"
  const dv = new DataView(out.buffer);
  dv.setInt32(4, image.left, true);
  dv.setInt32(8, image.top, true);
  dv.setUint32(12, image.width, true);
  dv.setUint32(16, image.height, true);
  dv.setFloat32(20, image.depthBase, true);
  out.set(gz, 24);
  return out;
}

export async function decodeBakedTile(file: Uint8Array): Promise<BakedImage | null> {
  if (file.length < 24 || file[0] !== 0x50 || file[1] !== 0x58 || file[2] !== 0x42 || file[3] !== 0x54) return null;
  const dv = new DataView(file.buffer, file.byteOffset, 24);
  const pixels = new Uint8Array(await gunzip(file.slice(24).buffer));
  return {
    left: dv.getInt32(4, true),
    top: dv.getInt32(8, true),
    width: dv.getUint32(12, true),
    height: dv.getUint32(16, true),
    depthBase: dv.getFloat32(20, true),
    pixels,
  };
}

/** Manifest at `<base>/<world>/<prefixHash>/index.json` listing what is pre-baked on a remote tile CDN. */
export interface RemoteTilesIndex {
  /** Optional start-tiles pack beside index.json (e.g. `"start.pxst"`). */
  startTiles?: string;
  /** Pre-baked rotations per projection (`"iso"`, `"steep"`, …), e.g. `{ iso: [0] }`. */
  projections?: Record<string, number[]>;
  /** Pre-baked TopDownMap specs (`"<tile>:<px>:<tilt>:<shadows>"`), e.g. `["64:4:0:1"]`. */
  topDown?: string[];
}

/** Map a cache key to its `.pxbt` filename under `<world>/<prefixHash>/`, or null if not covered by `index`. */
export function remoteTileFile(key: string, index: RemoteTilesIndex): string | null {
  const parts = key.split("|");
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.startsWith("edits:") || p.startsWith("cells:") || p.startsWith("cut:")) return null;
  }
  const tile = parts[parts.length - 1] ?? "";
  if (tile.startsWith("top:")) {
    if (!index.topDown?.length) return null;
    const m = /^top:(\d+),(\d+),(\d+),(\d+):(\d+):(\d+):([01])$/.exec(tile);
    if (!m) return null;
    const [x0, y0, x1, y1, px, tilt, shadows] = m.slice(1).map(Number) as [number, number, number, number, number, number, number];
    const ok = index.topDown.some((spec) => {
      const [sz, spx, stilt, ssh] = spec.split(":").map(Number) as [number, number, number, number];
      return sz > 0 && spx === px && stilt === tilt && ssh === shadows && x0 % sz === 0 && y0 % sz === 0 && x1 - x0 <= sz && y1 - y0 <= sz;
    });
    return ok ? `${tile.replace(/[:,]/g, "_")}.pxbt` : null;
  }
  // tileKey format: `<rot>:<tx>,<ty>` (iso) or `<rot>:<tx>,<ty>@<projectionKey>` (steep/custom); `:bare`/`:cutaway` don't match.
  const m = /^([0-3]):(-?\d+),(-?\d+)(?:@(.+))?$/.exec(tile);
  if (!m) return null;
  const rot = Number(m[1]);
  const rawProj = m[4];
  const proj = rawProj ?? "iso";
  if (!index.projections?.[proj]?.includes(rot)) return null;
  return `r${rot}_${m[2]}_${m[3]}${rawProj ? `@${hashString(rawProj)}` : ""}.pxbt`;
}

/**
 * Remote pre-baked tile source (e.g. Cloudflare R2 / CDN): reads one small
 * `index.json` per `<world>/<prefixHash>/` so unbaked worlds, rotations, yaws,
 * cutaways and edits skip the network with zero 404s.
 */
export class RemoteTiles {
  private readonly inflight = new Map<string, Promise<BakedImage | null>>();

  private constructor(
    private readonly dir: URL,
    readonly index: RemoteTilesIndex,
    private readonly start: Promise<StartTiles | null>,
    private readonly fetcher: typeof fetch,
  ) {}

  static async load(baseUrl: string | URL, worldId: string, prefixHash: string, fetcher: typeof fetch = fetch): Promise<RemoteTiles | null> {
    try {
      const base = String(baseUrl);
      const root = new URL(base.endsWith("/") ? base : `${base}/`, typeof location === "undefined" ? undefined : location.href);
      const dir = new URL(`${worldId}/${prefixHash}/`, root);
      const res = await fetcher(new URL("index.json", dir));
      if (!res.ok) return null;
      const index = (await res.json()) as RemoteTilesIndex;
      const start = index.startTiles ? StartTiles.load(new URL(index.startTiles, dir)) : Promise.resolve(null);
      return new RemoteTiles(dir, index, start, fetcher);
    } catch {
      return null;
    }
  }

  async get(key: string): Promise<BakedImage | null> {
    const startHit = await (await this.start)?.get(key);
    if (startHit) return startHit;
    const file = remoteTileFile(key, this.index);
    if (!file) return null;
    let p = this.inflight.get(key);
    if (!p) {
      const doFetch = this.fetcher;
      p = (async () => {
        try {
          const res = await doFetch(new URL(file, this.dir));
          return res.ok ? await decodeBakedTile(new Uint8Array(await res.arrayBuffer())) : null;
        } catch {
          return null;
        } finally {
          this.inflight.delete(key);
        }
      })();
      this.inflight.set(key, p);
    }
    return p;
  }
}
