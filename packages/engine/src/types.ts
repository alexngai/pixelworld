import type { BakedImage } from "@pixelworlds/bake";
import type { Box, ObjectInstance, PluginDescriptor } from "@pixelworlds/generators";
import type { Projection, ProjectionPreset, Rotation } from "@pixelworlds/grid";
import type { FogField, FogFrame, GlowFrame, GpuImage, OverlayPassContext, SpriteInstance, SteamFrame, WeatherFrame } from "./runtime";
import type { WeatherGrade } from "./weather";
import type { Palette, StylePack } from "@pixelworlds/style";
import type { DroppableLayer, WorldFetch, WorldManifest } from "@pixelworlds/world-format";

/**
 * The engine's public types (docs/library.md §3.2–3.3). Units, unless said
 * otherwise: positions in world cells (x east, y south), heights in height
 * steps, screen positions in internal (render) pixels before the zoom.
 */

export type { Box, ObjectInstance, OverlayPassContext, PluginDescriptor, Projection, ProjectionPreset, Rotation, BakedImage, StylePack, Palette, WorldManifest };

/** A rectangle of world cells (`VeilLayer.set`, `readCells`). */
export interface CellRect {
  /** The top-left cell (the world's), and the size in cells. */
  x0: number;
  y0: number;
  w: number;
  h: number;
}

/** A baked sprite on the GPU (from `LayerContext.bakeSprite`); opaque to layers. */
export type Sprite = GpuImage;

/** A sprite drawn this frame: its origin's screen position (render px, whole pixels) and depth. */
export type SpriteDraw = SpriteInstance;

// ---------------------------------------------------------------- the view

/** Where a style pack comes from: the pack itself (JSON), or a resolver given the id the world names (and the ids it `extends`). */
export type StyleSource = object | ((id: string) => object | Promise<object>);

/** Somewhere to keep baked tiles between visits (the default is IndexedDB). */
export interface TileStore {
  get(key: string): Promise<BakedImage | null>;
  put(key: string, image: BakedImage): Promise<void>;
  /** Completed writes, for stats. */
  readonly writes?: number;
}

export interface CameraOptions {
  /** Focus in cells (default the world's start); `h` in steps (default the surface there). */
  x?: number;
  y?: number;
  h?: number;
  /** View rotation, 0–3 quarter turns (default 0). */
  rotation?: number;
  /** Integer upscale of the baked pixels; default "auto": about one internal pixel per 640 canvas pixels. */
  zoom?: number | "auto";
}

/**
 * A world without a view (`openWorld`, D-111): for a game server, a bot or a
 * worker that must agree with the players' views on heights and occupancy.
 */
export interface OpenWorldOptions {
  /** Base URL of a world package; outside a browser, absolute or with `base` (Node's fetch can't read `file:` URLs). */
  worldUrl: string;
  /** What a relative `worldUrl` is relative to (default the page's location). */
  base?: string | URL;
  /** The style pack (JSON), or a resolver for the id in the world's manifest: it says which objects stand (as a view draws them) and road widths. */
  style: StyleSource;
  /** Render units per cell; default the world's (`manifest.render.scale`), as a view's. */
  renderScale?: number;
  /** Load the placed objects, for `objectsAt` and `landmarks` (default true). */
  objects?: boolean;
  /**
   * Megabytes of decoded terrain chunks to keep (D-120; default unlimited):
   * past it, the least recently used go, to load again when something
   * `ensure`s them. About 0.5 MB a 64-cell chunk with micro-terrain.
   */
  chunkBudgetMB?: number;
  /**
   * Terrain layers to leave out (D-123), of those only drawing reads
   * (`DRAW_ONLY_LAYERS`: the road, path and rail pieces, geology, rails):
   * they read as empty. All of them make a chunk with micro-terrain about
   * 0.22 MB instead of 0.5.
   */
  dropLayers?: readonly DroppableLayer[];
  /** How the package's files are fetched (D-123; default `fetch`): a server reads them from disk (`fileFetch` in `@pixelworlds/multiplayer/server`). */
  fetch?: WorldFetch;
}

/** `openWorld`'s result: the same `world` and headless `query` a view has (without screen picking). */
export interface OpenedWorld {
  readonly world: WorldInfo;
  readonly query: WorldQuery;
  /** Placed objects taken out and put back (D-124), and terrain edited (D-147): the queries agree at once; there is nothing to bake. */
  readonly edits: WorldEdits;
  /** The terrain it holds now: chunks loaded, of the world's, their megabytes, and how many the budget let go. */
  stats(): WorldStats;
}

/** A runtime edit to a world: placed objects taken out of it or put back (D-124), or terrain cells edited (D-147). */
export type WorldEdit = ObjectsEdit | CellsEdit;

export interface ObjectsEdit {
  op: "remove" | "restore";
  /** The objects, by `ObjectHit.index`. */
  objects: number[];
}

export interface CellsEdit {
  op: "cells";
  cells: CellEdit[];
}

/** A change to one terrain cell (D-147). Fields left out stay as they are; a later edit of the cell overrides an earlier one's fields. */
export interface CellEdit {
  /** The cell (whole cells, inside the world). */
  x: number;
  y: number;
  /** A surface the world has, by name (its manifest's `surfaces`): scorched ground as `rock`, say. */
  surface?: string;
  /**
   * Water standing at this level (steps), or null to drain it. A world with
   * `micro.shores` draws it as a plane at that level; others draw water where
   * a cell's surface is `water`, so set that too.
   */
  water?: number | null;
  /** Level the ground at this height (steps); the neighbours slope or step to meet it, and objects on it stand on it. */
  height?: number;
}

/**
 * A world's runtime edits (D-124): its placed objects (buildings, trees,
 * landmarks) taken out and put back, and its terrain cells' surface, water
 * and height (D-147), as a log of ops a game can send and replay. The
 * queries (`objectsAt`, `pickObject`, `landmarks`, `heightAt`, `surfaceAt`)
 * answer with them at once; a view bakes again the tiles an op reaches, the
 * one it shows first, each kept on screen until its new image is ready.
 */
export interface WorldEdits {
  /** Edit terrain cells (D-147): the op, with the edits that applied (cells inside the world, surfaces it has, numbers), or null when none did. */
  cells(cells: Iterable<CellEdit>): WorldEdit | null;
  /** Take objects out (`ObjectHit.index`): the op, with those that were standing, or null when none was. */
  remove(objects: Iterable<number>): WorldEdit | null;
  /** Put removed objects back (every one, by default): the op, or null when none was removed. */
  restore(objects?: Iterable<number>): WorldEdit | null;
  /** Apply an op (from another page's `list`, or a server's): as `remove`, `restore` or `cells` does; what isn't in the world is left out. */
  apply(edit: WorldEdit): WorldEdit | null;
  isRemoved(object: number): boolean;
  /** The objects removed now. */
  removed(): number[];
  /** Every op that changed something, in order: `apply` each to another world to replay them. */
  list(): WorldEdit[];
  /** How many ops changed something (`list().length`). */
  readonly version: number;
  /** Called after each op that changed something. */
  onChange(listener: (edit: WorldEdit) => void): () => void;
}

/** `OpenedWorld.stats` (D-120). */
export interface WorldStats {
  chunksLoaded: number;
  chunksTotal: number;
  chunksMB: number;
  chunksEvicted: number;
}

/** Advanced rendering toggles for `createWorldView`. */
export interface RenderOptions {
  /** Render units per cell; default the world's (`manifest.render.scale`). */
  scale?: number;
  /** Draw the world's placed objects (default true). */
  objects?: boolean;
  /** Decorative scatter where the level asks for it (default true). */
  scatter?: boolean;
  /** Stamp painted-over hero landmarks into tiles (default true). */
  heroes?: boolean;
}

/** Tile baking, caching, and worker pool tuning for `createWorldView`. */
export interface BakingOptions {
  /** Keep baked tiles: true for IndexedDB (default), false for none, or your own store. */
  cache?: boolean | TileStore;
  /**
   * The world's start tiles (tools/prebake.mjs), read before baking so a
   * first visit shows its first view at once: true for `start-tiles.bin` in
   * the world package, or the file's URL. None by default: a world without
   * the file would log its 404.
   */
  startTiles?: boolean | string | URL;
  /**
   * Optional remote pre-baked tile CDN base URL (hosting `<world>/<prefixHash>/index.json`
   * + `start.pxst` and/or `*.pxbt` tiles). Checked after IndexedDB and before WebGL2 baking;
   * misses, edits, cutaways and unbaked rotations fall back to local baking automatically.
   */
  tiles?: string | URL;
  /**
   * Megabytes of decoded terrain chunks to keep (D-120; default unlimited):
   * past it, the least recently used go, to load again when something
   * `ensure`s them. About 0.5 MB a 64-cell chunk with micro-terrain.
   */
  chunkBudgetMB?: number;
  /**
   * Bake ahead of the camera's motion (seconds, default 1.5; 0 for none):
   * while the camera moves, the tiles a view this far along its path would
   * show are baked right after the visible ones (`WorldView.prefetch` asks
   * for a place explicitly).
   */
  lookAhead?: number;
  /**
   * Bake the ground of visible tiles first (default true): quick, so the view
   * shows the ground at once and buildings appear as their tiles finish.
   */
  groundFirst?: boolean;
  /**
   * While nothing else waits, bake one tile at a time for later: the visible
   * tiles in the other rotations, then those around the view (default true,
   * where tiles are kept: they go to the cache, not the GPU).
   */
  idleBake?: boolean;
  /**
   * Bake workers: each bakes a tile at a time, so the view fills that many
   * times faster where tiles take long. Default: the CPU's cores less one, at
   * most 4 (each holds its own copy of the world's objects).
   */
  workers?: number;
  /**
   * Where to load the bake worker from, for setups that can't serve it beside
   * the engine: a module worker script, such as a copy of the package's
   * `bake.worker.js` on your own origin (or a `blob:` URL). Default: the
   * worker shipped with the engine, `new URL("./bake.worker.js", import.meta.url)`,
   * which Vite, webpack 5 and plain ESM resolve themselves (docs/npm.md).
   */
  workerUrl?: string | URL;
  /** Keep every tile bake's timings (`WorldView.tools.tileBakes()`), for benchmarks. */
  recordBakes?: boolean;
}

export interface WorldViewOptions {
  /** The canvas to draw into (WebGL2). */
  canvas: HTMLCanvasElement;
  /** Base URL of a world package (a directory with `manifest.json`). */
  worldUrl: string;
  /** The style pack (JSON), or a resolver for the id in the world's manifest. */
  style: StyleSource;
  /**
   * The canvas's drawing size in device pixels. Default: follow its size on
   * the page (CSS pixels × devicePixelRatio).
   */
  size?: { width: number; height: number };
  /** Start with the night palette where the style has one (default "day"). */
  palette?: "day" | "night";
  /**
   * How the view lays the world out (D-195): `"iso"` (2:1, default), `"steep"`
   * (4:3 higher camera), or an explicit `Projection`, such as one turned by a
   * yaw (`yawProjection`, D-205); `WorldView.setProjection` changes it. Its
   * tiles are kept apart from other projections'. Painted-over hero
   * landmarks are resampled from their 2:1 paint (D-196).
   */
  projection?: ProjectionPreset | Projection;
  camera?: CameraOptions;
  /** Runtime layers, initialized in order; a layer with nothing to show in this world is left out. */
  layers?: Layer[];
  /** The interaction mode; attached before the first frame. */
  controller?: Controller;
  /**
   * A view on the same canvas to take over from (another level, another
   * world), without a flash: it keeps drawing while this view loads and
   * bakes, and this view draws nothing until its first frame is complete
   * (every visible tile and sprite baked). It then destroys the old view and
   * draws in its place, in the same animation frame.
   */
  replace?: WorldView;
  /** Bake errors (default: console.error). */
  onError?: (message: string) => void;
  /**
   * Plugins with generators the world's style uses (D-071), such as the city
   * pack `@pixelworlds/city-sf`'s `cityPlugin`. When given an array, the view
   * automatically loads only those the world's style pack names in `plugins`.
   * Or pass a function `(names) => PluginDescriptor[]` for custom resolution.
   */
  plugins?: PluginDescriptor[] | ((names: string[]) => PluginDescriptor[]);
  /** Advanced rendering toggles (`scale`, `objects`, `scatter`, `heroes`). */
  render?: RenderOptions;
  /** Tile baking, caching, and worker pool options. */
  baking?: BakingOptions;
}

/** What the view knows about its world (read-only). */
export interface WorldInfo {
  readonly url: string;
  readonly manifest: WorldManifest;
  /** The style pack in use, validated (object surfaces merged in where objects are drawn). */
  readonly style: StylePack;
  /** The day palette (ramp ids by name, 256 RGBA entries). */
  readonly palette: Palette;
  readonly renderScale: number;
  readonly cellsX: number;
  readonly cellsY: number;
  /** Lowest and highest corner heights (steps). */
  readonly heightRange: [number, number];
  /** The lowest drawn height (steps): the world-edge skirts, a little under the lowest corner. */
  readonly floor: number;
  /** Whether the world has a geo grid (lon/lat queries answer). */
  readonly hasGeo: boolean;
  /** Placed objects drawn (0 without objects). */
  readonly objectCount: number;
  /** The scale level's name (D-046); the package's levels are in `manifest.levels`. */
  readonly level: string | null;
}

/** The camera: a focus point in cells, a rotation and an integer zoom. */
export interface ViewCamera {
  /** Focus point (cells, steps). */
  readonly x: number;
  readonly y: number;
  readonly h: number;
  /** Quarter turns, 0–3. */
  rotation: Rotation;
  /** How the view lays the world out (D-195): the 2:1 view unless `WorldViewOptions.projection` or `WorldView.setProjection` set another. */
  readonly projection: Projection;
  /** Integer upscale; setting it fixes the zoom (no longer "auto"). */
  zoom: number;
  readonly autoZoom: boolean;
  /** The internal (pre-zoom) view size in pixels. */
  readonly internalWidth: number;
  readonly internalHeight: number;
  /** Move the focus (cells, steps), without loading anything. */
  setFocus(x: number, y: number, h: number): void;
  /**
   * Centre on a place: a cell, or a lon/lat (worlds with a geo grid). Loads
   * the terrain there; the height defaults to the surface. False when the
   * place is outside the world.
   */
  lookAt(target: { x: number; y: number; h?: number } | { lon: number; lat: number; h?: number }): Promise<boolean>;
  /** Pan by internal pixels, keeping the focus height. */
  pan(dx: number, dy: number): void;
  rotate(delta: 1 | -1): void;
  /** The unit grid direction of a screen direction in `rotation` (default the camera's current). */
  screenDirToGrid(dx: number, dy: number, rotation?: Rotation): [number, number];
  /**
   * Where a place (cells, steps) is drawn on the canvas, in CSS pixels from
   * its top-left: the inverse of `query.pick`, for HUD labels and markers.
   * Without a height, the ground there; null where it isn't loaded.
   */
  project(x: number, y: number, h: number): CanvasPoint;
  project(x: number, y: number): CanvasPoint | null;
}

/** A place on the canvas (`ViewCamera.project`). */
export interface CanvasPoint {
  /** CSS pixels from the canvas's top-left, as `query.pick` takes them. */
  x: number;
  y: number;
  /** Whether it is on the canvas. */
  onScreen: boolean;
}

export interface ViewStats {
  renderer: string;
  bakeMode: "worker" | "inline";
  /** Bakers running (workers, or the one in-thread fallback). */
  bakeWorkers: number;
  tilesBaked: number;
  /** Ground-only bakes, shown while their whole tiles bake (not in `tilesBaked`). */
  groundTiles: number;
  tilesFromCache: number;
  tilesPerRotation: number;
  /** Tiles wanted (in and around the view, and baked ahead) that aren't baked yet. */
  tilesPending: number;
  chunksLoaded: number;
  chunksTotal: number;
  /** Megabytes of the chunks loaded, and how many `chunkBudgetMB` let go (D-120). */
  chunksMB: number;
  chunksEvicted: number;
  gpuTiles: number;
  gpuMB: number;
  avgMeshMs: number;
  avgBakeMs: number;
  maxTileMs: number;
  fps: number;
  /** Main-thread time of the last drawn frame: screen passes and compositor submission. */
  renderMs: number;
  cache: "indexeddb" | "custom" | "off";
  cacheWrites: number;
  /** Build-specific cache key prefix (`world|packageHash|styleHash|bake|...`), for prebake tools. */
  tileKeyPrefix?: string;
  /**
   * Models that failed to generate in this view's bakes, drawn as
   * missing-model markers (D-072): each place once, a repeated object's
   * variant once. Each generator and cause is reported once through `onError`.
   */
  modelsFailed: number;
}

/** What `WorldView.prefetch` bakes, beyond a place (D-207). */
export interface PrefetchOptions {
  /** The tiles within this many cells of the place; none: those a view centred there would show. */
  radius?: number;
  /**
   * For a view in this projection, such as one turned by a yaw that a later
   * `setProjection` turns to: its tiles are baked into the tile cache only,
   * never drawn or held on the GPU, after everything the view itself wants
   * (its look-ahead, other prefetches), and `setProjection` to it finds them
   * there. Without a radius, those a view centred there waits on (`ready`):
   * the tiles it would show and the ring around them. Where tiles aren't
   * kept (no cache) it resolves at once. The view's own projection, or once
   * the view turns to it: as without.
   */
  projection?: ProjectionPreset | Projection;
  /** For a view at this zoom, without a radius (default the camera's): a lower zoom shows more tiles. */
  zoom?: number;
  /** In these quarter turns (default the camera's, as it turns); each tile in all of them before the next tile. */
  rotations?: readonly Rotation[];
  /** Cancels the request: its tiles not baked yet aren't, and its promise resolves (one under way still finishes and is kept). */
  signal?: AbortSignal;
}

/** One tile bake's timings (`recordBakes`). */
export interface TileBake {
  rotation: number;
  tx: number;
  ty: number;
  /** Preparing the tile's geometry (micro-terrain fields, object meshes) in the bake worker. */
  meshMs: number;
  /** Drawing it on the GPU, waiting for the pixels (shadow map, AO, colour, depth). */
  bakeMs: number;
  vertices: number;
}

/**
 * The view's game clock in a frame: what controllers, layers and `onFrame`
 * listeners get. Game time starts at the view's first complete frame and
 * stops while it is paused.
 */
export interface FrameClock {
  /**
   * Game seconds this frame: the wall-clock time since the last frame (at
   * most 0.1 s) × `timeScale`; 0 before the view has started and while it is
   * paused. Controllers and layers move things by this.
   */
  dt: number;
  /** Wall-clock seconds since the last frame (at most 0.1 s), paused or not: camera easing, UI. */
  realDt: number;
  /** Game seconds since the view started (the sum of `dt`). */
  time: number;
  /** Whether the view has drawn its first complete frame. */
  started: boolean;
  paused: boolean;
}

/** Called after every animation frame, with the frame's clock. */
export interface FrameEvent extends FrameClock {
  now: number;
  /** Whether the frame was drawn (the loop redraws only when something changed). */
  drawn: boolean;
  /** Visible tiles not baked whole yet (their ground shows, or nothing). */
  missingTiles: number;
}

/** A view's state for determinism: the camera, every layer's own state and the controller's. */
export interface ViewState {
  camera: { x: number; y: number; h: number; rotation: Rotation; zoom: number };
  layers: Record<string, unknown>;
  /** How the view laid the world out (D-205): `restore` sets it again (`setProjection`) where it differs. */
  projection?: Projection;
  /** The controller's state (`Controller.serialize`), restored into a controller with the same id. */
  controller?: { id: string; state: unknown };
}

/** Visual cutaway overrides for placed buildings (D-159, D-162, D-167, D-168). */
export interface CutawayHost {
  /**
   * Whether toggleable cuts show (default true). Off, the city stands whole
   * (except cuts set with `{ always: true }`); cutaway tiles stay cached so
   * toggling is instant.
   */
  enabled: boolean;
  /**
   * Draw placed objects cut down to a height (world steps), leaving out what
   * is above and darkening interior far walls. Only drawing changes (queries
   * still answer with the whole building). Replaces previous cuts for one
   * rotation or all four; null for none. With `{ always: true }`, maintains
   * a second set cut in plain tiles as well.
   */
  set(cuts: ReadonlyMap<number, number> | null, rotation?: Rotation, opts?: { always?: boolean }): void;
  /**
   * Placed objects drawn faintly on their own over the finished frame, each at
   * its opacity (0–1), far to near as listed, where it stands in front of
   * what's drawn. Null for none.
   */
  setGhosts(list: readonly { object: number; alpha: number }[] | null): void;
  /** Clear all toggleable cuts, `always` cuts, and lone ghosts, and re-enable cutaways. */
  clear(): void;
}

/**
 * A board's cells painted into the world as drawn (D-233): each pixel of the
 * ground, a wall or a roof standing in a cell (between the cell's lowest and
 * highest, so not a taller building over it) is tinted in the cell's colour;
 * where the next pixel stands in a cell painted otherwise, that is a region's
 * outline, in its colour, over curbs, walls and roofs: what's marked follows
 * the city's forms. Units (sprites) are drawn over it, untinted.
 */
export interface CellDecal {
  /** A point of the board (cells, continuous) → the world's cells; affine (a board turned, scaled and moved). */
  toWorld(x: number, y: number): { x: number; y: number };
  w: number;
  h: number;
  /** Per cell RGBA, row-major: rgb its colour; a its tint 0–127, or 128 + its tint striped corner to corner. */
  cells: Uint8Array;
  /** Per cell the lowest and the highest a surface of it stands (steps): its ground, and the roof of what of it stands on it. */
  heights: Float32Array;
  /** The lines between cells, painted over the ground, walls and roofs as they're drawn: rgb and opacity, 0–1. None by default. */
  grid?: readonly [r: number, g: number, b: number, a: number];
  /** A cell picked out (the one pointed at): the lines along its row and its column drawn the whole way across in `line`, and the cell tinted with it. None by default. */
  focus?: { x: number; y: number; line: readonly [r: number, g: number, b: number, a: number] };
}

/**
 * Depth of field (D-224): what's kept sharp, everything else blurred by how far over the ground the point it shows is from
 * that, up to `blur` art pixels: tilt-shift's miniature look, or a part of the map picked out.
 */
export interface DepthOfField {
  /**
   * In focus: the row across the view through a place (cells), everything as far from the camera as it is (tilt-shift); or
   * an area of the ground, `[x0, y0, x1, y1]` (cells), with all that stands on it (a single point for a round focus). Default
   * the row through the camera's focus, which follows the camera.
   */
  focus?: { x: number; y: number } | { area: readonly [x0: number, y0: number, x1: number, y1: number] };
  /** How far past the focus stays sharp (cells over the ground; default 3). */
  range?: number;
  /** How much further the blur takes to reach its fullest (cells; default 6). */
  falloff?: number;
  /** The fullest blur (art px; default 3). */
  blur?: number;
}

/** Tooling and benchmark helpers on a view (not needed for normal gameplay). */
export interface ViewTools {
  /** Bake a placed object (and its parts, by id) alone on its terrain in all four rotations: the hero tool (D-053). */
  bakeObject(id: string): Promise<((BakedImage & { rotation: Rotation }) | null)[]>;
  /** Every tile bake so far with its timings (only with `baking.recordBakes`). */
  tileBakes(): TileBake[];
  /** Redraw the last frame n times, waiting for the GPU each time: mean milliseconds per frame. */
  timeFrames(n: number): number;
}

/** How the view is drawn live (`WorldView.live`, D-243). */
export interface LiveCamera {
  /** Degrees about the vertical from the view's rotation 0 (rotation r is 90 r), the way `rotation` counts. */
  yaw: number;
  /**
   * Degrees down from level, in place of the view's own projection: the 2:1 view tilted (it is 30; 90 looks straight
   * down). Absent: the view's projection, turned.
   */
  pitch?: number;
}

export interface WorldView extends ControllerView {
  readonly layers: LayerRegistry;
  /** Placed objects taken out and put back at runtime (D-124): the queries agree at once, the tiles they touch bake again. */
  readonly edits: WorldEdits;
  /** Building cutaway and ghost overrides (D-159, D-162, D-167, D-168). */
  readonly cutaway: CutawayHost;
  /** Offline hero baking and frame/tile benchmark hooks. */
  readonly tools: ViewTools;
  readonly controllers: ControllerHost;
  /** "day" or "night" (where the style has a night palette). */
  palette: "day" | "night";
  /** Depth of field (D-224): sharp in focus, blurred away from it; null (the default) for none. */
  depthOfField: DepthOfField | null;
  /** A board's cells painted into the world (D-233); null (the default) for none. */
  cellDecal: CellDecal | null;
  /**
   * The place (cells, steps) of what the last frame drew under a canvas point (CSS px): a roof, a wall, a unit, the
   * ground, or null where nothing is. Unlike `query.pick`, it finds what stands in front of the ground.
   */
  drawnAt(screenX: number, screenY: number): { x: number; y: number; h: number } | null;
  readonly hasNight: boolean;
  /**
   * Resolves once a frame is drawn with every visible tile and sprite and
   * nothing in or around the view is left to bake (tiles baked ahead, by
   * `prefetch` or the look-ahead, aren't waited for).
   */
  ready(): Promise<void>;
  /**
   * Whether the first complete frame is drawn (every visible tile and
   * sprite). The loop runs from the start, but game time (`FrameClock.dt`)
   * only from then: a controller or layer moving things by `dt` holds still
   * while the view loads, and with `replace`, until the view takes over.
   */
  readonly started: boolean;
  /** Game seconds since the view started. */
  readonly time: number;
  /** Hold game time: controllers, layers and `onFrame` get `dt` 0 (the view still draws and bakes). */
  paused: boolean;
  /** Game seconds per wall-clock second (default 1; 0 holds time as `paused` does). */
  timeScale: number;
  /** Whether the ground at a place (cells) is baked in the current rotation, so frames draw it. */
  isDrawn(x: number, y: number): boolean;
  /**
   * Bake the tiles at a place ahead of need, after the visible ones: where a
   * fast player is heading, the next stop. Without a radius, the tiles a
   * view centred there would show; with one, the tiles within that many
   * cells. Resolves once they are baked in the current rotation (or when
   * the view is destroyed). With options, for a view at another zoom, in
   * other rotations, or in another projection (baked for later, kept in the
   * tile cache: `PrefetchOptions.projection`, D-207); cancelled by a signal.
   */
  prefetch(x: number, y: number, radius?: number | PrefetchOptions): Promise<void>;
  /** Something changed that the engine can't see: redraw, and make `ready()` wait for it. */
  invalidate(): void;
  /** Set the drawing size (device pixels); with `size` omitted the view follows the canvas instead. */
  resize(width: number, height: number): void;
  stats(): ViewStats;
  /**
   * A rectangle of the world drawn from above, north up (D-155): its terrain,
   * roads and placed objects (but those the edits removed), shaded and
   * outlined as the tiles are, once and not kept. `px` screen px per world
   * cell (default 8); `tilt` px of a south wall per step (default 0:
   * straight down; a little shows the walls); shadows on by default. The
   * rectangle is widened to whole cells: the image's pixel (i, j) shows cell
   * (x + i / px, y + j / px) of `TopDownImage`. `cache` keeps it with the
   * view's tiles (D-158). With `angle` (degrees, x toward y), the rectangle
   * is turned that much about its middle, as a board cut at an angle is
   * (D-205), and the image lies along it, not north up: its pixel (i, j) is
   * the rectangle's point (x0 + i / px, y0 + j / px) turned so. Null where
   * nothing is there.
   */
  bakeTopDown(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    opts?: { px?: number; tilt?: number; shadows?: boolean; cache?: boolean; sun?: [number, number, number]; angle?: number },
  ): Promise<TopDownImage | null>;
  /**
   * An entity model's boxes (render units, as `EntitySpec.model` takes them)
   * drawn from above, north up (D-164): `px` px a render unit, lit by `sun`
   * (default the world's). The image's pixel (i, j) is at (left + i, top + j)
   * px from the model's origin; turn it in 2D for a heading. In `palette`'s
   * colours (256 RGBA entries, the entities' own: D-223) or the world's.
   */
  bakeSpriteTopDown(boxes: Box[], opts?: { px?: number; sun?: [number, number, number]; palette?: Uint8Array }): Promise<TopDownSprite | null>;
  /**
   * An entity model's boxes drawn as a view draws them, at the world's pixel size: in `projection` (default the view's), turned
   * `rotation` quarter turns (default none). A unit's picture for a game's panels; the image is as `bakeSpriteTopDown`'s,
   * in `palette`'s colours (256 RGBA entries, the entities' own: D-223) or the world's.
   */
  bakeSpriteImage(boxes: Box[], opts?: { projection?: ProjectionPreset | Projection; rotation?: Rotation; palette?: Uint8Array }): Promise<TopDownSprite | null>;
  /**
   * Lay a canvas over the world and under its entities (D-226): a game's marks on the ground, under the units standing on them.
   * `draw` is called as each frame is drawn, the camera where it is for the frame, and returns a canvas the view's canvas's size
   * (device pixels), its colours over the world's where no entity is drawn. The view draws every frame while it's set; null takes it away.
   */
  setUnderlay(draw: (() => TexImageSource) | null): void;
  /** Called after every animation frame (from the start, before `ready()`); `dt` is game time. */
  onFrame(listener: (e: FrameEvent) => void): () => void;
  /**
   * Lay the world out another way from now on (D-205): a preset or any
   * `Projection`, such as `yawProjection(STEEP_PROJECTION, -29)` for a city
   * whose streets run at 29°. Every tile and sprite bakes again in it (the
   * cache keeps each projection's tiles apart); the camera's focus, quarter
   * turn and zoom stay. A layer that keeps sprites of its own bakes them
   * again when `FrameInfo.projection` changes.
   */
  setProjection(projection: ProjectionPreset | Projection): void;
  /**
   * The world drawn live (D-243), not from baked tiles: every frame, the tiles in view meshed (by the bake workers, once)
   * and drawn on the GPU as their bakes would draw them, at any yaw. Entities and layers' sprites are drawn as baked for
   * the nearest quarter turn (`FrameInfo.rotation`), placed where the live view puts them (`FrameInfo.project`). The app
   * decides when: set it to turn the view freely, null (the default) for the baked tiles of `camera.rotation`. Set, the
   * baked view stays until the tiles in view are meshed; null again, the live frame stays until the baked tiles are
   * there, so a live camera brought back to `yaw` 90 × `camera.rotation` (no `pitch`) lands without a jump. `turn` sets
   * it while it turns.
   */
  live: LiveCamera | null;
  /**
   * Turn the view a quarter turn (`delta` ±1), drawn live (`live`) on the way: once the tiles along the way are meshed
   * it turns over `duration` ms (default 350; 0 turns at once, as `camera.rotate`) and shows the baked tiles of its new
   * rotation as soon as they're there, resolving then. A turn asked for while one is under way carries on from it.
   */
  turn(delta: 1 | -1, opts?: { duration?: number }): Promise<void>;
  /** The camera, every layer's state and the controller's (where it has `serialize`). */
  serialize(): ViewState;
  restore(state: ViewState): void;
  /** Stop the frame loop and let go of the GPU and the bake worker. */
  destroy(): void;
}

// ---------------------------------------------------------------- queries

export interface SurfaceInfo {
  /** Surface class id and name (manifest `surfaces`). */
  id: number;
  name: string;
  /** Water surface height (steps), or null where the cell is dry. */
  waterLevel: number | null;
}

export interface RoadInfo {
  /** Road class id and name (manifest `roadClasses`). */
  classId: number;
  class: string | null;
  /** Drawn width in cells: the way's real width (D-050), else the style's for its class. */
  width: number;
  /** Neighbours the road connects to, as grid steps (dx, dy) in −1..1. */
  connections: [number, number][];
  /** Lanes (M3.5): count (0 = not counted), one-way, divided carriageway. */
  lanes: number;
  oneWay: boolean;
  divided: boolean;
}

export interface PickResult {
  /** The point on the drawn ground (cells, steps). */
  x: number;
  y: number;
  h: number;
  /** The cell. */
  cellX: number;
  cellY: number;
}

/** Headless gameplay queries over the loaded world. Positions are cells; a query where nothing is loaded answers null. */
export interface WorldQuery {
  /** Height of the drawn ground (steps): micro-terrain or cell corners, as the mesh draws it. */
  heightAt(x: number, y: number): number | null;
  surfaceAt(x: number, y: number): SurfaceInfo | null;
  /** The road through a cell, or null for none. */
  roadAt(x: number, y: number): RoadInfo | null;
  /**
   * A placed object's data (footprint, real height, storeys, year, facade…)
   * by its index (`ObjectHit.index`), removed or not (`edits.isRemoved` says
   * which); null where there is none, or the objects come by chunk (D-123).
   */
  object(index: number): Readonly<ObjectInstance> | null;
  /** Cell position of a lon/lat (worlds with a geo grid; null outside). */
  lonLatToCell(lon: number, lat: number): [number, number] | null;
  cellToLonLat(x: number, y: number): [number, number] | null;
  /** Real elevation in metres at a drawn height (default the ground), undoing the vertical caricature. */
  elevationAt(x: number, y: number, h?: number): number | null;
  /** Real metres per cell around a place (warped worlds vary). */
  metersPerCellAt(x: number, y: number): number;
  /** Load the terrain under a rectangle of cells, so queries answer there. */
  ensure(x0: number, y0: number, x1: number, y1: number): Promise<void>;
  /** Whether the terrain under a rectangle of cells is loaded now (D-120): a game server's step can wait until it is. */
  isLoaded(x0: number, y0: number, x1: number, y1: number): boolean;
  /**
   * The coarse heights around a place, loaded or not (D-123, `openWorld` on a
   * package with them): its block's lowest ground and highest drawn top
   * (steps). A server can step a player clear above `hi` over ground it hasn't
   * loaded. Null without them, or outside.
   */
  coarseHeightAt(x: number, y: number): { lo: number; hi: number } | null;
  /**
   * Placed objects standing at a point (occupancy): those whose footprint
   * contains it; landmarks drawn from an anchor (City Hall, a tower) where
   * their model stands, in plan; and other footprint-less objects (trees,
   * props) in their anchor's cell. Empty without objects (`render.objects: false`)
   * or outside the world. `drawn` (D-227): each building's and landmark's top
   * where its model is drawn at the point (its roof there, not a spire or a
   * ridge it reaches elsewhere), each model generated the first time it's
   * asked for: slower, for what's read once (a board) rather than every frame.
   */
  objectsAt(x: number, y: number, opts?: { drawn?: boolean }): ObjectHit[];
  /** The world's registry landmarks (objects with an id), one per id. */
  landmarks(): LandmarkInfo[];
}

/** Screen-aware queries on a `WorldView`: extends `WorldQuery` with canvas picking. */
export interface ViewQuery extends WorldQuery {
  /** The ground under a canvas point (CSS pixels from the canvas's top-left). */
  pick(screenX: number, screenY: number): PickResult | null;
  /**
   * The placed object drawn under a canvas point, or null where the view ray
   * meets the ground first (D-124): the first whose footprint (a landmark's
   * plan, a tree's cell) and estimated height the ray passes through, from
   * above. An object without an estimated top (trees, props) is taken to
   * reach 3 steps over its base at render scale 1. Removed objects aren't
   * there.
   */
  pickObject(screenX: number, screenY: number): ObjectHit | null;
}

/** A placed object at a point (`WorldQuery.objectsAt`). */
export interface ObjectHit {
  /** The object: its place in the world's objects file, stable for a package (what `WorldEdits` names). */
  index: number;
  /** Semantic group (`building.tower`, `landmark.bridge.arch`, `tree.conifer`). */
  group: string;
  /** Landmark registry id, or null. */
  id: string | null;
  /** The anchor (cells). */
  x: number;
  y: number;
  /** Bounds in cells [x0, y0, x1, y1]: the footprint's, a landmark model's plan, or the anchor's cell. */
  bounds: [number, number, number, number];
  /** Whether it has a footprint (else it occupies its model's plan, for a landmark, or its anchor's cell). */
  footprint: boolean;
  /** Where it is built (steps), or null where the terrain isn't loaded. */
  base: number | null;
  /**
   * Its drawn top (steps), estimated: a crest where it has one, else its real
   * height at the object voxel scale and the level's stretch; asked for
   * `drawn`, its model's top at the point (D-227). Null where the world
   * doesn't say (trees, props, city blocks).
   */
  top: number | null;
}

/** A registry landmark in the world (`WorldQuery.landmarks`). */
export interface LandmarkInfo {
  /** Registry id (`hoover-dam`); names are for people and live in the registry. */
  id: string;
  /** The group of its largest part. */
  group: string;
  /** The middle of its parts' anchors (cells). */
  x: number;
  y: number;
  /** Placed parts (a bridge's spans, a dam's intake towers). */
  parts: number;
}

// ---------------------------------------------------------------- entities

/**
 * An entity's model, baked per heading. Boxes are in render units (cells at
 * render scale 1; z in steps), facing +x and standing on z = 0. A group
 * names a style asset (`vehicle.car`) drawn by its generator with a seed,
 * at the object voxel scale (D-010); `size` is in voxels.
 */
export type EntityModel =
  | {
      boxes: Box[];
      key?: string;
      /** Other poses by name (D-223), each the whole model again: a frame of an idle, a wind-up, a blow (`Entity.pose`). */
      poses?: Readonly<Record<string, Box[]>>;
      /** Its ramps are the entities' own palette's (`EntityList.setPalette`, D-223), not the world's. */
      ownPalette?: boolean;
    }
  | {
      group: string;
      seed: number;
      size?: { length: number; width: number; height: number };
      variant?: number;
      part?: number;
    };

export interface EntitySpec {
  model: EntityModel;
  x: number;
  y: number;
  /** Height (steps); default the ground there. */
  h?: number;
  /** Facing (radians; x east, y south). */
  heading?: number;
  /** Headings baked around the circle (default 16). */
  headings?: number;
  /** The nose up and the right side down (radians; a plane's pitch and bank), baked to the nearest 10°. */
  pitch?: number;
  roll?: number;
  /** Raise the sprite this many steps above `h`. */
  lift?: number;
  /** Its pose (`EntityModel.poses`, D-223); default none, the model's own boxes. */
  pose?: string | null;
  /** Draw a dithered silhouette where the world hides it (default false). */
  silhouette?: boolean;
  /**
   * The ramp the silhouette is drawn in, by its id (`world.palette.rampIds`),
   * at its lightest shade: a side's or a player's colour, so units behind a
   * building or in woods can still be told apart. Default the style's
   * silhouette colour.
   */
  silhouetteRamp?: number;
  /**
   * An outline round its sprite in this colour (0–255 each), a few pixels wide,
   * drawn over everything, a building in front of it too (D-170): a game's
   * way of saying a unit is chosen, threatened or aimed at. Default none.
   */
  outline?: readonly [number, number, number] | null;
  /**
   * See through what stands in front of it (D-079), for a player among tall
   * buildings: within `margin` render px of its sprite (default 24),
   * buildings and landmarks in front of it are dithered away (`density` of
   * their pixels, 0–1, default 0.75; at 1 a clean cut, D-154) to the ground
   * behind. The tiles around it are baked a second time without their
   * buildings for this. The first twelve visible entities with `reveal`
   * count, each clearing its own ellipse. Default off.
   */
  reveal?: { margin?: number; density?: number };
  visible?: boolean;
  /**
   * Whether the view's `ready()`, and a view replacing another, wait for its
   * sprite (default true). False for what comes, goes and turns all the time,
   * such as other players and effects (D-111): their pose bakes then never
   * hold the view up, and each shows once its first sprite is baked.
   */
  wait?: boolean;
}

/** A model from above (`WorldView.bakeSpriteTopDown`, D-164): RGBA, and where its top-left pixel is from the model's origin. */
export interface TopDownSprite {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
  left: number;
  top: number;
}

/** A rectangle of the world from above (`WorldView.bakeTopDown`, D-155). */
export interface TopDownImage {
  width: number;
  height: number;
  /** RGBA in the world's day palette; empty pixels transparent. */
  rgba: Uint8ClampedArray<ArrayBuffer>;
  /** The baked image itself: palette indices (R) and local depth, for another palette. */
  image: BakedImage;
  /** Screen px per world cell, and the world cell at the image's top-left corner (before an `angle` turns it). */
  px: number;
  x: number;
  y: number;
  /** The turn asked for (degrees, `bakeTopDown`'s `angle`), if any. */
  angle?: number;
}

/** An entity's `reveal`, with its defaults. */
export interface EntityReveal {
  margin: number;
  density: number;
}

export interface Entity {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly h: number;
  heading: number;
  /** The nose up and the right side down (radians), baked to the nearest 10°. */
  pitch: number;
  roll: number;
  /**
   * Its pose by name (`EntityModel.poses`, D-223), or null for the model's
   * own boxes; a name the model hasn't is the model's own. Each pose bakes
   * when first shown, the last sprite staying up meanwhile, and is let go
   * like a pitch or roll when not drawn for a while.
   */
  pose: string | null;
  visible: boolean;
  silhouette: boolean;
  /** Its outline's colour (`EntitySpec.outline`), or null for none. */
  outline: readonly [number, number, number] | null;
  /** Seeing through what stands in front of it (`EntitySpec.reveal`, with its defaults), or null. */
  reveal: EntityReveal | null;
  /** Move (cells, steps); the height defaults to the ground there, or stays where it isn't loaded. */
  moveTo(x: number, y: number, h?: number): void;
  remove(): void;
}

export interface EntityList {
  add(spec: EntitySpec): Entity;
  remove(entity: Entity): void;
  list(): readonly Entity[];
  /**
   * The palette models marked `ownPalette` are drawn in (256 RGBA entries laid
   * out as the world's, `paletteIndex`; D-223): colours of their own, beside the
   * city's. They take no fog or steam. Null: the world's.
   */
  setPalette(rgba: Uint8Array | null): void;
}

// ---------------------------------------------------------------- layers

/** The frame as layers see it. */
export interface FrameInfo {
  /** The camera's quarter turn; while live (`WorldView.live`), the nearest to its yaw: sprites are baked for it. */
  rotation: Rotation;
  /** Camera focus (cells, steps). */
  focus: { x: number; y: number; h: number };
  zoom: number;
  /** The view in render px: whole-pixel top-left and the internal size. */
  view: { left: number; top: number; width: number; height: number };
  night: boolean;
  renderScale: number;
  /** How the view lays the world out (D-195). */
  projection: Projection;
  /** Screen position (render px) and depth of a point (cells, steps) as the frame draws it (live, at its yaw). */
  project(x: number, y: number, h: number): { sx: number; sy: number; depth: number };
  /**
   * Whether the ground at a place (cells) is baked in this rotation. A layer
   * leaves out what stands where it isn't, so nothing floats over the void
   * of a tile still baking (traffic and entities do).
   */
  isDrawn(x: number, y: number): boolean;
}

/** Per-pass parameters for a fog/veil pass; the view supplies `rotation`, `projection`, `renderScale`, and `night`. */
export type FogPassFrame = Omit<FogFrame, "rotation" | "projection" | "renderScale" | "night">;

/** Per-pass parameters for a steam pass; the view supplies `projection` and `night`. */
export type SteamPassFrame = Omit<SteamFrame, "projection" | "night">;

/** Per-pass parameters for a weather pass; the view supplies `projection` and `rotation`. */
export type WeatherPassFrame = Omit<WeatherFrame, "projection" | "rotation">;

/** Callback invoked by the compositor for a custom post-palette WebGL2 overlay pass. */
export type OverlayPassDraw = (ctx: OverlayPassContext) => void;

/**
 * A pass over the drawn frame: fog/veil (D-063, D-125), steam (D-138), the night glow (D-244), weather (D-245: what
 * falls and lies, if anything, and the grade the view lights its palette with), or a custom post-palette WebGL2 overlay.
 */
export type ScreenPass =
  | { type: "fog"; field: FogField; frame: FogPassFrame }
  | { type: "steam"; frame: SteamPassFrame }
  | { type: "weather"; frame: WeatherPassFrame | null; grade: WeatherGrade | null }
  | { type: "glow"; frame: GlowFrame }
  | { type: "overlay"; draw: OverlayPassDraw };

/** What a layer gets when it joins a view. */
export interface LayerContext {
  readonly view: WorldView;
  /** Bake boxes (render units) into a sprite, queued with the tile bakes; null if the bake failed. */
  bakeSprite(rotation: Rotation, boxes: Box[]): Promise<Sprite | null>;
  releaseSprite(sprite: Sprite): void;
  /** The frame as the camera stands now. */
  frame(): FrameInfo;
  /** Something the layer draws changed: redraw, and make `ready()` wait for it. */
  invalidate(): void;
}

/** A part of a layer that switches on and off on its own (traffic's road, rail, ferry). */
export interface Sublayer {
  readonly id: string;
  readonly label: string;
}

/**
 * A runtime layer (docs/library.md §3.3): something drawn over the baked
 * world without being baked into it, such as traffic or fog.
 *
 * A layer is in one view at a time, and may move to another (a level
 * switch): adding it to a view takes it out of the view it was in, calling
 * its `dispose`, then calls `init` with the new view's context. `dispose`
 * drops what belongs to the view (sprites, bakes in flight, which then
 * resolve null); `init` starts that state afresh.
 */
export interface Layer {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  readonly sublayers?: readonly Sublayer[];
  isSublayerEnabled?(id: string): boolean;
  setSublayerEnabled?(id: string, on: boolean): void;
  /** Join a view. False when the layer has nothing in this world; it is then left out. */
  init(ctx: LayerContext): boolean | Promise<boolean>;
  /**
   * Advance by a frame's game time (seconds: 0 before the view has started
   * and while it is paused), while enabled; true when the frame needs
   * redrawing. Called every frame, from the start.
   */
  update?(dt: number, frame: FrameInfo, clock: FrameClock): boolean;
  /** Depth-tested sprites for a frame being drawn; `complete` is false while some are still baking. */
  sprites?(frame: FrameInfo): { list: SpriteDraw[]; complete: boolean };
  /** A pass over the frame being drawn, or null for none. */
  screenPass?(frame: FrameInfo): ScreenPass | null;
  /** The layer's whole state as plain JSON, and back (determinism). */
  serialize?(): unknown;
  restore?(state: unknown): void;
  /** The layer leaves its view (removed, the view destroyed, or added to another view). */
  dispose?(): void;
}

export interface LayerRegistry {
  list(): readonly Layer[];
  get(id: string): Layer | undefined;
  /** Initialize and add a layer; false (and not added) when it has nothing in this world. */
  add(layer: Layer): Promise<boolean>;
  remove(id: string): void;
  /** Switch a layer (or one of its sublayers) on or off. */
  enable(id: string, on?: boolean, sublayer?: string): void;
}

// ---------------------------------------------------------------- controllers

export interface KeyInput {
  key: string;
  preventDefault?(): void;
}

export interface PointerInput {
  clientX: number;
  clientY: number;
  pointerId?: number;
}

/** The part of the view a controller works with (tests can fake it). */
export interface ControllerView {
  readonly canvas: HTMLCanvasElement;
  readonly world: WorldInfo;
  readonly camera: ViewCamera;
  readonly entities: EntityList;
  readonly query: ViewQuery;
  /** Device pixels per CSS pixel of the canvas, as the view sized it. */
  readonly pixelRatio: number;
  /** A smooth quarter turn (`WorldView.turn`), where the view has one. */
  turn?(delta: 1 | -1, opts?: { duration?: number }): Promise<void>;
}

/**
 * An interaction mode (docs/library.md §3.3): input in, entity and camera
 * movement out. The app forwards key and pointer events to it, or the
 * controller listens on an element it is given (`listenTo`).
 *
 * A controller is attached to one view at a time; using it in another view
 * (a level switch keeping the player's controller) detaches it from the
 * first, then attaches it to the new one.
 */
export interface Controller {
  readonly id: string;
  attach(view: ControllerView): void | Promise<void>;
  detach?(): void;
  /**
   * Each frame, before layers update, from the start: `dt` is game seconds,
   * 0 until the view's first complete frame and while it is paused (the
   * clock has the wall-clock time too).
   */
  update?(dt: number, clock: FrameClock): void;
  /** The controller's state as plain JSON, and back: kept in `view.serialize()` under its id. */
  serialize?(): unknown;
  restore?(state: unknown): void;
  /** True when the key was the controller's. */
  keyDown?(e: KeyInput): boolean;
  keyUp?(e: KeyInput): void;
  pointerDown?(e: PointerInput): void;
  pointerMove?(e: PointerInput): void;
  pointerUp?(e: PointerInput): void;
  /** The window lost focus: let go of held keys. */
  blur?(): void;
}

export interface ControllerHost {
  readonly current: Controller | null;
  /** Detach the current controller and attach this one (null: none). */
  use(controller: Controller | null): Promise<void>;
}
