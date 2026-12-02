import lock from "../../../worlds.lock.json";

/** One pre-built world package pinned in `worlds.lock.json` and hosted on R2. */
export interface LockedWorld {
  hash: string;
  files: number;
  bytes: number;
}

export interface WorldsLock {
  origin: string;
  bucket: string;
  accountId: string;
  worlds: Record<string, LockedWorld>;
}

export const WORLDS_LOCK: WorldsLock = lock;

const stripSlash = (url: string) => url.replace(/\/+$/, "");

/**
 * Extract the logical world ID (e.g. `"sf-walk"`) from a root-relative path
 * (`"/sf-walk/"`), bare ID (`"sf-walk"`), or locked R2 URL
 * (`"https://worlds.pixelworld.site/sf-walk/<hash>/"`). Returns null otherwise.
 */
export function worldIdFromUrl(worldUrl: string, origin = WORLDS_LOCK.origin): string | null {
  const trimmed = worldUrl.trim();
  const rel = /^\/?([a-z0-9][a-z0-9_-]*)\/?$/i.exec(trimmed);
  if (rel) return rel[1]!;
  const base = stripSlash(origin);
  if (trimmed.startsWith(`${base}/`)) {
    const seg = trimmed.slice(base.length + 1).split("/")[0];
    if (seg && seg in WORLDS_LOCK.worlds) return seg;
  }
  return null;
}

/**
 * Whether locked world URLs resolve to R2 instead of local `/fixtures/`.
 * True in production Vite builds (and when `VITE_WORLDS_ORIGIN` is set to a URL);
 * false in dev servers and when `VITE_WORLDS_ORIGIN=local`.
 */
export function useRemoteWorlds(): boolean {
  const env = (import.meta as { env?: { PROD?: boolean; VITE_WORLDS_ORIGIN?: string } }).env;
  if (env?.VITE_WORLDS_ORIGIN === "local") return false;
  if (env?.VITE_WORLDS_ORIGIN) return true;
  return Boolean(env?.PROD);
}

/**
 * Resolve a world package URL (such as `"/sf-walk/"`):
 * - In production builds (or with `remote: true`), maps locked world IDs to
 *   `https://worlds.pixelworld.site/<id>/<hash>/`.
 * - In dev, or for explicit `http(s)://` URLs and unlocked local worlds
 *   (like `/_try/`), returns `worldUrl` unchanged.
 */
export function resolveWorldUrl(worldUrl: string, opts?: { remote?: boolean; origin?: string }): string {
  const remote = opts?.remote ?? useRemoteWorlds();
  if (!remote) return worldUrl;
  if (/^https?:\/\//i.test(worldUrl)) return worldUrl;
  const id = worldIdFromUrl(worldUrl);
  const entry = id ? WORLDS_LOCK.worlds[id] : undefined;
  if (!id || !entry) return worldUrl;
  const envOrigin = (import.meta as { env?: { VITE_WORLDS_ORIGIN?: string } }).env?.VITE_WORLDS_ORIGIN;
  const origin = stripSlash(opts?.origin ?? (envOrigin && envOrigin !== "local" ? envOrigin : WORLDS_LOCK.origin));
  return `${origin}/${id}/${entry.hash}/`;
}

/**
 * Remote pre-baked tile source base URL (`https://worlds.pixelworld.site/_tiles/`).
 * Returns undefined in dev servers so local edits bake fresh unless `VITE_WORLDS_ORIGIN` is set.
 */
export function resolveTileSource(opts?: { remote?: boolean; origin?: string }): string | undefined {
  const remote = opts?.remote ?? useRemoteWorlds();
  if (!remote) return undefined;
  const envOrigin = (import.meta as { env?: { VITE_WORLDS_ORIGIN?: string } }).env?.VITE_WORLDS_ORIGIN;
  const origin = stripSlash(opts?.origin ?? (envOrigin && envOrigin !== "local" ? envOrigin : WORLDS_LOCK.origin));
  return `${origin}/_tiles/`;
}

/**
 * Start-tiles option for `createWorldView`. In production when `baking.tiles`
 * points at R2, `RemoteTiles` loads `start.pxst` via `index.json` with zero
 * 404s, so explicit `startTiles` is disabled for locked remote worlds.
 */
export function resolveStartTiles(worldUrl: string, enabled: boolean, opts?: { remote?: boolean }): boolean | string {
  if (!enabled) return false;
  const remote = opts?.remote ?? useRemoteWorlds();
  if (!remote) return true;
  const id = worldIdFromUrl(worldUrl);
  return id && id in WORLDS_LOCK.worlds ? false : true;
}
