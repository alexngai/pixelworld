import { topDownProjection, type BakedImage } from "@pixelworlds/bake";
import { footprintBounds, generateModel, modelBoxes, resolveAsset, type Box } from "@pixelworlds/generators";
import { ISO_PROJECTION, project, projectionInverse, projectionKey, rotateXY, sumUV, unrotateXY, resolveProjection, sameProjection, yawProjection, type Projection, type ProjectionPreset, type Rotation } from "@pixelworlds/grid";
import {
  BakeService,
  Camera,
  Compositor,
  RemoteTiles,
  StartTiles,
  TileCache,
  MAX_REVEALS,
  objectInSlice,
  requestKey,
  revealRect,
  tileKey,
  tilePrefixHash,
  worldDepthRange,
  type FogField,
  type FogDraw,
  type GlowFrame,
  type OverlayDraw,
  type SteamDraw,
  type WeatherDraw,
  type GpuImage,
  type PreparedTile,
  type SpriteInstance,
  type TileKey,
  type TileRequest,
  type DofFrame,
  type DecalFrame,
  decalTransform,
} from "./runtime";
import { SHADES, buildPalette, paletteIndex, type Palette } from "@pixelworlds/style";
import { gradePalette, type WeatherGrade } from "./weather";
import { ViewCameraImpl } from "./camera";
import { GameClock } from "./clock";
import { Controllers } from "./controller";
import { EditLog, TileEdits } from "./edits";
import { Entities, viewTurn } from "./entities";
import { Layers } from "./layers";
import { checkGenerators, pluginsKey, registerOnMainThread, viewPlugins } from "./plugins";
import { liveOrigin, pitchedProjection, turnedProjection, type LiveTileRef } from "./live";
import type { LiveTiles } from "./liveTiles";
import { BakedTiles, CameraMotion, Prefetches, TileGrid, bakeOrder, shiftView, type PrefetchArea, type TileInView, type ViewRect } from "./tiles";
import type {
  CutawayHost,
  TopDownImage,
  TopDownSprite,
  ControllerHost,
  EntityList,
  FrameEvent,
  FrameInfo,
  LayerContext,
  LiveCamera,
  LayerRegistry,
  PrefetchOptions,
  TileBake,
  TileStore,
  DepthOfField,
  CellDecal,
  ViewCamera,
  ViewQuery,
  ViewState,
  ViewStats,
  ViewTools,
  WorldEdits,
  WorldInfo,
  WorldView,
  WorldViewOptions,
} from "./types";
import {
  bakeInit,
  chunkStats,
  loadHeroes,
  loadWorld,
  objectTiles,
  openTileCache,
  tileCacheKey,
  tileSlice,
  worldInfo,
  worldQuery,
  type LoadedWorld,
  cellEditor,
  tileCells,
} from "./world";

const GPU_BUDGET_BYTES = 192 * 1024 * 1024; // baked tile textures kept on the GPU
/** A quarter turn's length (`WorldView.turn`), ms. */
const TURN_MS = 350;
/** Where a turn's tiles are asked for before it starts: its yaws, as parts of the way. */
const TURN_SAMPLES = [0, 0.25, 0.5, 0.75, 1];
/** A turn whose tiles aren't meshed this soon turns at once (they're meshed ahead for the next one), ms. */
const TURN_WAIT_MS = 250;
/** Object voxel size in render units (objectVoxelScale at render scale 1, D-010). */
const VOXEL = { h: 1 / 16, v: 1 / 8 };

/** Seconds of the camera's motion to bake ahead of, by default (`lookAhead`). */
const LOOK_AHEAD_S = 1.5;
/** Look-ahead horizons, in `lookAhead`s: what the view shows that far on, nearest first (bakeOrder drops repeats). */
const AHEAD_STEPS = [1, 2, 4];
/** Cells around the focus whose tiles are baked while nothing else waits (`idleBake`). */
const IDLE_RADIUS = 96;
/** Slower than this (cells per second) the camera counts as still, for baking while idle. */
const IDLE_SPEED = 0.25;

/** Baked tiles on the GPU, evicted least-recently-drawn beyond a memory budget. */
interface TileEntry {
  img: GpuImage | null;
  bytes: number;
  lastDrawn: number;
  rotation: Rotation;
  tx: number;
  ty: number;
  /** A bare variant (buildings left out), for a reveal. */
  bare?: boolean;
  /** The ground alone, drawn until the whole tile is baked. */
  ground?: boolean;
  /** The tile with its cuts (D-167), drawn in its place while the cutaway shows. */
  cutaway?: boolean;
}

/** Bake workers by default: the cores less one for the page, at most 4 (each keeps its own copy of the world's objects). */
const defaultBakeWorkers = (): number => Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));

/** Screen px around a reveal whose bare tiles are baked ahead of it moving there. */
const REVEAL_AHEAD_PX = 32;

type ScreenBox = { left: number; top: number; right: number; bottom: number };

const withSlash = (u: URL): URL => (u.pathname.endsWith("/") ? u : new URL(u.pathname + "/" + u.search, u));

const overlaps = (img: BakedImage, b: ScreenBox): boolean =>
  img.left < b.right && img.left + img.width > b.left && img.top < b.bottom && img.top + img.height > b.top;

/**
 * A world view (docs/library.md §3.2): streams a world package around the
 * camera, bakes and caches its tiles, and composites them with layers and
 * entities in a frame loop that redraws only when something changed.
 */
export async function createWorldView(opts: WorldViewOptions): Promise<WorldView> {
  const render = opts.render ?? {};
  const baking = opts.baking ?? {};
  const w = await loadWorld({
    worldUrl: opts.worldUrl,
    style: opts.style,
    renderScale: render.scale,
    objects: render.objects,
    chunkBudgetMB: baking.chunkBudgetMB,
  });
  // plugins with generators (D-071): registered here, and in the bake worker before its first bake
  const plugins = viewPlugins(opts.plugins, w.styleJson, w.style.id);
  const mainThread = registerOnMainThread(plugins).then(() => checkGenerators(w.style, w.styleJson, plugins));
  mainThread.catch(() => {}); // awaited below
  const compositor = new Compositor(opts.canvas);
  const cache = await openTileCache(baking.cache);
  // the first view's tiles baked ahead, read before the cache (tools/prebake.mjs)
  const start = !baking.startTiles
    ? Promise.resolve(null)
    : StartTiles.load(baking.startTiles === true ? new URL("start-tiles.bin", withSlash(w.base)) : baking.startTiles);
  const keyed = cache !== null || !!baking.startTiles || !!baking.tiles;
  // another projection (D-195): its tiles kept apart, its hero landmarks resampled from the 2:1 view they are painted for (D-196)
  const projection = resolveProjection(opts.projection);
  const iso = sameProjection(projection, ISO_PROJECTION);
  const heroes = render.heroes === false ? [] : await loadHeroes(w);
  // keyed by the package, style, bake code and the plugins' code, once they are registered here (D-072); and by the
  // projection, which `setProjection` may change (D-205): one key function for each
  const pluginKeys = mainThread.then(async () => (keyed ? await pluginsKey(plugins.descriptors) : []));
  pluginKeys.catch(() => {}); // awaited below
  const keyFns = new Map<string, TileKeyFn>();
  const keyFor = (plugs: string[], p: Projection): TileKeyFn => {
    const id = projectionKey(p);
    let f = keyFns.get(id);
    if (!f) keyFns.set(id, (f = tileCacheKey(w, plugs, undefined, p)));
    return f;
  };
  // Optional remote pre-baked tile source (R2 / CDN): reads one index.json for this world+build prefix.
  const remote: Promise<RemoteTiles | null> = !baking.tiles
    ? Promise.resolve(null)
    : pluginKeys.then((plugs) => {
        const prefix = keyFor(plugs, ISO_PROJECTION)({ rotation: 0, tx: 0, ty: 0 }).split("|").slice(0, -1).join("|");
        return RemoteTiles.load(baking.tiles!, w.manifest.id, tilePrefixHash(prefix));
      });
  remote.catch(() => {});
  // objects taken out at runtime (D-124): each tile's bake leaves out those it reaches, and is kept under them;
  // terrain edited (D-147): each tile's slice holds the edits it reaches, and is kept under those
  const edits = new EditLog(w.objects?.instances.length ?? 0, cellEditor(w));
  const tileEdits = new TileEdits((i) => objectTiles(w, i), tileCells(w));
  const prepare = async (t: TileRequest, p: Projection = ISO_PROJECTION): Promise<PreparedTile> => {
    const removed = tileEdits.removedFor(t.tx, t.ty);
    // buildings cut down (D-159): those cut always (D-168), and the cutaway's own in its variant (D-167); none on the ground alone or the bare variant
    const cut = t.ground || t.bare ? "" : tileEdits.cutFor(t.tx, t.ty, t.rotation, !!t.cutaway);
    if (keyed) {
      // a ground request is answered with the whole tile where that is kept
      const cells = tileEdits.cellsFor(t.tx, t.ty);
      const key = keyFor(await pluginKeys, p)(t.ground ? { rotation: t.rotation, tx: t.tx, ty: t.ty } : t, removed, cells, cut);
      let hit = (await (await start)?.get(key)) ?? (await cache?.get(key));
      if (!hit && baking.tiles) {
        hit = (await (await remote)?.get(key)) ?? null;
        if (hit && cache) void cache.put(key, hit);
      }
      if (hit) return { cached: hit, ...(t.ground ? { whole: true } : {}), removed, ...(cells ? { cells } : {}), ...(cut ? { cut } : {}) };
    }
    const { slice, cells } = await tileSlice(w, t);
    return { slice, removed, ...(cells ? { cells } : {}), ...(cut ? { cut } : {}) };
  };
  const { workerUrl } = baking;
  const workerFactory = workerUrl ? () => new Worker(workerUrl, { type: "module" }) : undefined;
  const service = await BakeService.create({ ...bakeInit(w, heroes, render.scatter !== false), ...(iso ? {} : { projection }) }, prepare, workerFactory, {
    plugins: plugins.refs,
    workers: baking.workers ?? defaultBakeWorkers(),
  });
  service.failures.unloaded = plugins.missing; // named in failures of generators nobody registered (D-072)
  await mainThread.catch((e: unknown) => {
    service.dispose();
    throw e;
  });
  const plugs = await pluginKeys;
  const view = new View(opts, projection, w, compositor, service, cache, (p) => keyFor(plugs, p), edits, tileEdits, remote);
  await view.start(opts);
  return view;
}

/** A tile's cache key (`tileCacheKey`). */
type TileKeyFn = (t: TileRequest, removed?: readonly number[], cells?: string, cut?: string) => string;

class View implements WorldView {
  readonly canvas: HTMLCanvasElement;
  readonly world: WorldInfo;
  readonly camera: ViewCamera;
  readonly query: ViewQuery;
  readonly entities: EntityList;
  readonly layers: LayerRegistry;
  readonly controllers: ControllerHost;
  readonly edits: WorldEdits;
  readonly cutaway: CutawayHost;
  readonly tools: ViewTools;
  private readonly cam: Camera;
  private readonly viewCamera: ViewCameraImpl;
  private readonly entityList: Entities;
  private readonly layerList: Layers;
  private readonly controllerHost: Controllers;
  private readonly rs: number;
  private readonly tiles: TileGrid;
  private readonly gpu = new Map<TileKey, TileEntry>();
  /** The tiles cuts reach drawn as their cutaway variants (D-167). */
  private cutawayOn = true;
  private gpuBytes = 0;
  private depthRange: [number, number];
  /** The cache key of a tile in the projection shown (D-205: `setProjection` changes it). */
  private cacheKey: TileKeyFn;
  private night = false;
  private dof: DepthOfField | null = null;
  private decal: CellDecal | null = null;
  private nightRgba: Uint8Array | null = null;
  private grade: WeatherGrade | null = null;
  private glowingIndices: Set<number> | null = null;
  private fixedSize: { width: number; height: number } | null;
  private ratio = 1;
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize = () => this.fitCanvas();
  private readonly onVisible = () => {
    if (document.visibilityState === "visible") this.dirty = true;
  };

  // the frame loop
  private dirty = true;
  private renderedComplete = false;
  private readonly readyResolvers: (() => void)[] = [];
  private frameNo = 0;
  private lastT = performance.now();
  private frames = 0;
  private fps = 0;
  private fpsT = performance.now();
  private renderMs = 0;
  /** The last frame drawn, again (timeFrames). */
  private redrawLast: (() => void) | null = null;
  /** What's laid under the entities (D-226), drawn as each frame is. */
  private underlay: (() => TexImageSource) | null = null;
  /** The fog field each layer's pass last had (by layer id). */
  private readonly fogFields = new Map<string, FogField>();
  private raf = 0;
  private stopped = false;
  private readonly frameListeners = new Set<(e: FrameEvent) => void>();
  private readonly bakes: TileBake[] | null;
  /** A view this one takes over from once its first frame is complete (`replace`). */
  private replacing: WorldView | null;
  /** Game time: from the first complete frame, paused and scaled (D-073). */
  private readonly clock = new GameClock();
  // baking ahead (D-073): the tiles in and around the view last frame, all those wanted, which are baked
  private near: TileInView[] = [];
  private wanted: TileRequest[] = [];
  private readonly baked: BakedTiles;
  private readonly motion = new CameraMotion();
  private readonly lookAhead: number;
  private readonly groundFirst: boolean;
  private readonly idleBake: boolean;
  /** Tiles asked for while nothing else waited, and those since baked or found kept: kept in the cache, not on the GPU. */
  private readonly idleAsked = new Set<TileKey>();
  private readonly idleDone = new Set<TileKey>();
  private readonly prefetches = new Prefetches();
  /** Where the revealing entities cleared the world last frame (absolute screen px). */
  private revealBoxes: ScreenBox[] = [];
  /** Tile images on the GPU from before an edit that touches them (D-124): drawn until their new bake is ready. */
  private readonly stale = new Set<TileKey>();
  /** The live view (D-243): its tiles' scenes, made when first asked for; how it's drawn (`live`), and a turn under way. */
  private liveTiles: LiveTiles | null = null;
  /** The live renderer's chunk, asked for on first use (`liveTilesNow`). */
  private liveLoad: Promise<void> | null = null;
  private liveCam: LiveCamera | null = null;
  private turning: { from: number; to: number; t0: number | null; asked: number | null; duration: number; done: (() => void)[] } | null = null;
  /** Every visible tile of the camera's rotation drawn, last frame: a turn may end. */
  private bakedComplete = false;
  /** Whether the live frame shows: from when its visible tiles are first all meshed (the baked view until then). */
  private liveReady = false;
  /** The live camera let go of (`live = null`): drawn on until the baked tiles of the camera's rotation are there. */
  private liveHold: LiveCamera | null = null;
  /** Where the live scenes were last asked for ahead of a turn (`warmLive`). */
  private warmAt = "";

  constructor(
    opts: WorldViewOptions,
    projection: Projection,
    private readonly w: LoadedWorld,
    private readonly compositor: Compositor,
    private readonly service: BakeService,
    private readonly cache: TileStore | null,
    private readonly keyFor: (p: Projection) => TileKeyFn,
    editLog: EditLog,
    private readonly tileEdits: TileEdits,
    private readonly remote: Promise<RemoteTiles | null>,
  ) {
    const baking = opts.baking ?? {};
    this.canvas = opts.canvas;
    this.cam = new Camera(1, 1, projection);
    this.cacheKey = keyFor(projection);
    this.world = worldInfo(w);
    this.rs = w.renderScale;
    this.fixedSize = opts.size ?? null;
    this.bakes = baking.recordBakes ? [] : null;
    this.replacing = opts.replace ?? null;
    this.lookAhead = Math.max(0, baking.lookAhead ?? LOOK_AHEAD_S);
    this.groundFirst = baking.groundFirst !== false;
    this.idleBake = baking.idleBake !== false && cache !== null; // only worth it where tiles are kept
    const { manifest, store } = w;
    const invalidate = () => this.invalidate();

    this.query = worldQuery(
      w,
      () => {
        const snap = this.cam.snapped();
        return { rotation: this.cam.rotation, projection: this.cam.projection, ...snap, zoom: this.cam.zoom, pixelRatio: this.ratio };
      },
      editLog,
    );
    this.edits = editLog;
    const getCutaway = () => this.cutawayOn;
    const setCutaway = (on: boolean) => {
      if (on === this.cutawayOn) return;
      this.cutawayOn = on;
      this.invalidate();
    };
    this.cutaway = {
      get enabled() {
        return getCutaway();
      },
      set enabled(on: boolean) {
        setCutaway(on);
      },
      set: (cuts, rotation, cutOpts) => this.cutDown(cuts, rotation, cutOpts),
      setGhosts: (list) => this.setLoneGhosts(list),
      clear: () => {
        this.cutDown(null, undefined, { always: true });
        this.cutDown(null);
        this.setLoneGhosts(null);
        setCutaway(true);
      },
    };
    this.tools = {
      bakeObject: (id) => this.bakeObject(id),
      tileBakes: () => (this.bakes ? this.bakes.slice() : []),
      timeFrames: (n) => this.timeFrames(n),
    };
    editLog.onChange((e) => this.edited(this.tileEdits.apply(e)));
    this.viewCamera = new ViewCameraImpl(this.cam, this.rs, invalidate, {
      ensure: (x, y) => store.ensureRect(Math.floor(x), Math.floor(y), Math.floor(x) + 1, Math.floor(y) + 1),
      heightAt: (x, y) => this.query.heightAt(x, y),
      lonLatToCell: (lon, lat) => this.query.lonLatToCell(lon, lat),
      pixelRatio: () => this.ratio,
    });
    this.camera = this.viewCamera;
    const cam = opts.camera;
    if (cam?.rotation !== undefined) this.cam.rotation = (((Math.round(cam.rotation) % 4) + 4) % 4) as Rotation;
    if (typeof cam?.zoom === "number") this.viewCamera.zoom = cam.zoom;

    this.entityList = new Entities({
      bake: (r, boxes) => this.bakeSprite(r, boxes),
      release: (s) => this.compositor.release(s),
      groupBoxes: (m) => this.groupBoxes(m),
      heightAt: (x, y) => this.query.heightAt(x, y),
      invalidate,
      redraw: () => (this.dirty = true),
      setPalette: (rgba) => {
        this.compositor.setEntityPalette(rgba);
        this.dirty = true;
      },
    }, viewTurn(projection));
    this.entities = this.entityList;
    this.layerList = new Layers((layer) => this.layerContext(layer.id), invalidate);
    this.layers = this.layerList;
    this.controllerHost = new Controllers(this);
    this.controllers = this.controllerHost;

    this.tiles = new TileGrid(
      manifest.cellsX,
      manifest.cellsY,
      w.tileSize,
      this.rs,
      w.floor,
      !!w.objects,
      (x0, y0, x1, y1) => store.heightRangeFor(x0, y0, x1, y1),
      this.cam.projection,
    );
    // tall objects: their tiles count as in view as far up as they reach, and the depth range holds their tops
    if (w.objects) {
      const stretch = manifest.depiction?.heightStretch ?? w.style.objects?.heightStretch ?? 1;
      for (const o of w.objects.instances) {
        // object voxels are 1/16 cell across and 1/8 step tall (D-010)
        const rise = o.hm !== undefined ? (2 * o.hm * stretch) / (o.m ?? manifest.scale.metersPerCell) : 0;
        const abs = o.top ?? (o.z0 !== undefined ? o.z0 + rise : undefined);
        if (rise <= 12 && abs === undefined) continue; // within the default allowance
        const [x0, y0, x1, y1] = o.fp?.length ? footprintBounds(o.fp) : [o.x, o.y, o.x, o.y];
        this.tiles.addObject(x0, y0, x1, y1, rise, abs);
      }
    }
    this.baked = new BakedTiles(this.tiles);
    this.depthRange = this.depthRangeFor(projection);
    this.night = opts.palette === "night" && !!w.style.night;
    this.applyPalette();

    this.service.onTile = (res) => {
      if (this.bakes && res.stats) {
        const { meshMs, bakeMs, vertices } = res.stats;
        this.bakes.push({ rotation: res.rotation, tx: res.tx, ty: res.ty, meshMs, bakeMs, vertices });
      }
      const at = {
        rotation: res.rotation,
        tx: res.tx,
        ty: res.ty,
        ...(res.bare ? { bare: true } : res.ground ? { ground: true } : res.cutaway ? { cutaway: true } : {}),
      };
      const whole = !res.bare && !res.ground && !res.cutaway;
      // the ground came after the whole tile: not needed
      if (res.ground && this.gpu.has(tileKey(res.rotation, res.tx, res.ty))) return void this.service.forget(res.key);
      // made before an edit that touches it (D-124): asked for again, and drawn only where nothing newer is
      // (a tile that failed to prepare or bake made nothing: it isn't asked for again)
      const failed = !res.fromCache && !res.stats;
      const outdated =
        !res.ground &&
        !failed &&
        ((res.removed ?? []).join(",") !== this.tileEdits.removedFor(res.tx, res.ty).join(",") ||
          (res.cells ?? "") !== this.tileEdits.cellsFor(res.tx, res.ty) ||
          (res.cut ?? "") !== (res.bare ? "" : this.tileEdits.cutFor(res.tx, res.ty, res.rotation, !!res.cutaway)));
      if (outdated) this.service.forget(res.key);
      // baked ahead for another projection (D-207): into the cache, never drawn
      if (res.projection) {
        if (res.image && !res.fromCache && !res.modelsFailed) void this.cache?.put(this.keyFor(res.projection)(res, res.removed, res.cells, res.cut), res.image);
        return;
      }
      // kept under the objects it was made without, so it is right for the cache whenever it was made
      const put = (img: typeof res.image) => {
        if (img && !res.fromCache && !res.modelsFailed && !res.ground) void this.cache?.put(this.cacheKey(res, res.removed, res.cells, res.cut), img);
      };
      // baked while idle, for later (another rotation, around the view): into the cache, not onto the GPU
      if (this.idleAsked.delete(res.key) && !(res.rotation === this.cam.rotation && this.near.some((t) => t.tx === res.tx && t.ty === res.ty))) {
        put(res.image);
        if (!outdated) this.idleDone.add(res.key); // done for the bake service until the view wants it (then from the cache)
        return;
      }
      // a tile with missing-model markers isn't kept: a reload bakes it again and reports why (D-072)
      put(res.image);
      if (outdated && this.gpu.has(res.key)) return;
      // a new image in place of one from before an edit: the old one goes now
      const old = this.gpu.get(res.key);
      if (old?.img) this.compositor.release(old.img);
      this.gpuBytes -= old?.bytes ?? 0;
      if (outdated) this.stale.add(res.key);
      else this.stale.delete(res.key);
      if (res.image) {
        const img = this.compositor.upload(res.image);
        const bytes = res.image.width * res.image.height * 4;
        this.gpuBytes += bytes;
        this.gpu.set(res.key, { img, bytes, lastDrawn: this.frameNo, ...at });
      } else {
        this.gpu.set(res.key, { img: null, bytes: 0, lastDrawn: this.frameNo, ...at });
      }
      if (whole) this.baked.set(res.rotation, res.tx, res.ty, !!res.image);
      this.dirty = true;
    };
    this.service.onError = opts.onError ?? ((m) => console.error(m));
  }

  /** Size the canvas, place the camera, attach the controller and layers, then start the loop. */
  async start(opts: WorldViewOptions): Promise<void> {
    if (this.fixedSize) this.resize(this.fixedSize.width, this.fixedSize.height);
    else {
      this.fitCanvas();
      window.addEventListener("resize", this.onWindowResize);
      document.addEventListener("visibilitychange", this.onVisible);
      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(() => this.fitCanvas());
        this.resizeObserver.observe(this.canvas);
      }
    }
    // the world's start, until a controller or the options say otherwise (nothing loaded for it yet)
    const m = this.w.manifest;
    const home = m.start ?? { x: Math.floor(m.cellsX / 2), y: Math.floor(m.cellsY / 2) };
    this.viewCamera.setFocus(home.x + 0.5, home.y + 0.5, 0);
    if (opts.controller) await this.controllerHost.use(opts.controller);
    const c = opts.camera;
    if (c?.x !== undefined || c?.y !== undefined || c?.h !== undefined || !opts.controller) {
      const target = { x: c?.x ?? this.camera.x, y: c?.y ?? this.camera.y };
      await this.camera.lookAt(c?.h !== undefined ? { ...target, h: c.h } : target);
    }
    for (const layer of opts.layers ?? []) await this.layerList.add(layer);
    this.lastT = performance.now();
    this.fpsT = this.lastT;
    this.raf = requestAnimationFrame(this.frame);
  }

  /** The world's depth range in a projection, with room for its tallest objects. */
  private depthRangeFor(p: Projection): [number, number] {
    const m = this.w.manifest;
    return worldDepthRange(m.cellsX * this.rs, m.cellsY * this.rs, this.w.floor * this.rs, Math.max(this.w.heightRange[1], this.tiles.maxTop) * this.rs, undefined, p);
  }

  /**
   * Lay the world out another way from now on (D-205): another projection,
   * such as one turned by a yaw (`yawProjection`). Every tile and sprite
   * bakes again in it (kept in the cache apart from the others'); the
   * camera's focus, rotation and zoom stay. Entities' headings are baked from
   * the new yaw.
   */
  setProjection(p: ProjectionPreset | Projection): void {
    const next = resolveProjection(p);
    if (this.stopped || sameProjection(next, this.cam.projection)) return;
    this.cam.projection = next;
    this.tiles.projection = next;
    this.depthRange = this.depthRangeFor(next);
    this.cacheKey = this.keyFor(next);
    this.service.setProjection(sameProjection(next, ISO_PROJECTION) ? undefined : next);
    // everything drawn in the old one let go (a bake still under way is dropped when it comes back)
    for (const key of [...this.gpu.keys()]) this.drop(key);
    this.stale.clear();
    this.baked.clear();
    this.idleAsked.clear();
    this.idleDone.clear();
    this.near = [];
    this.wanted = [];
    this.revealBoxes = [];
    this.loneEpoch++;
    for (const img of this.loneImages.values()) if (img) this.compositor.release(img);
    this.loneImages.clear();
    this.loneBaking.clear();
    // headings to the nearest of an entity's count from the view's yaw, as the unturned views' are from east
    this.entityList.reproject(viewTurn(next));
    // live scenes are voxelised at the view's yaw
    this.liveTiles?.forget();
    this.warmAt = "";
    this.invalidate();
  }

  // ---------------------------------------------------------------- live (D-243)

  get live(): LiveCamera | null {
    return this.liveCam ? { ...this.liveCam } : null;
  }

  set live(c: LiveCamera | null) {
    if (this.stopped) return;
    const was = this.liveReady ? this.liveCam : null;
    this.endTurn(); // the app takes over
    this.liveCam = c ? { ...c } : null;
    this.liveHold = c ? null : was;
    this.dirty = true;
  }

  turn(delta: 1 | -1, opts: { duration?: number } = {}): Promise<void> {
    const duration = Math.max(0, opts.duration ?? TURN_MS);
    if (this.stopped) return Promise.resolve();
    if (!duration && !this.turning) {
      this.liveCam = null;
      this.viewCamera.rotate(delta);
      return Promise.resolve();
    }
    return new Promise((done) => {
      const t = this.turning;
      if (!t) {
        // from where it's drawn: the camera's rotation, or the live yaw the app left it at
        const from = this.liveCam && this.liveCam.pitch === undefined ? this.liveCam.yaw : 90 * this.cam.rotation;
        this.turning = { from, to: 90 * (Math.round(from / 90) + delta), t0: null, asked: null, duration, done: [done] };
      } else {
        // carrying on from where it is
        if (t.t0 !== null) {
          t.from = this.liveCam?.yaw ?? t.from;
          t.t0 = null;
          t.asked = null;
        }
        t.to += 90 * delta;
        t.duration = duration;
        t.done.push(done);
      }
      this.dirty = true;
    });
  }

  /** The turn under way is over (or let go): the baked tiles show, and those waiting on it hear. */
  private endTurn(): void {
    const t = this.turning;
    if (!t) return;
    this.turning = null;
    this.liveCam = null;
    this.dirty = true;
    for (const f of t.done) f();
  }

  /** The live renderer, null until its chunk (the baker's passes, kept out of a view that never goes live) has loaded. */
  private liveTilesNow(): LiveTiles | null {
    this.liveLoad ??= import("./liveTiles").then(
      ({ LiveTiles }) => {
        if (this.stopped) return;
        this.liveTiles = new LiveTiles(
          this.compositor.gl,
          bakeInit(this.w, [], false).style,
          this.w.tileSize,
          this.rs,
          async (tx, ty) => {
            const { slice } = await tileSlice(this.w, { rotation: 0, tx, ty });
            return this.service.meshLive(tx, ty, slice, this.tileEdits.removedFor(tx, ty));
          },
          () => (this.dirty = true),
        );
        this.dirty = true;
      },
      (e: unknown) => this.service.onError(`live view: ${e instanceof Error ? e.message : String(e)}`),
    );
    return this.liveTiles;
  }

  /** The projection a live yaw draws in (rotation 0), and whether sprites face the nearest quarter turn. */
  private liveProjection(c: LiveCamera): Projection {
    return c.pitch === undefined ? turnedProjection(this.cam.projection, c.yaw) : turnedProjection(pitchedProjection(c.pitch), c.yaw);
  }

  /** The view (art px) a live projection shows, and the tiles in and near it with their heights. */
  private liveRefs(p: Projection): { view: ViewRect; snap: ReturnType<typeof liveOrigin>; refs: LiveTileRef[] } {
    const cam = this.cam;
    const snap = liveOrigin(cam.fx, cam.fy, cam.fh, p, cam.internalWidth, cam.internalHeight);
    // a pixel more each way: the fraction shifts the image up to one
    const view = { left: snap.left, top: snap.top, width: cam.internalWidth + 1, height: cam.internalHeight + 1 };
    const refs = this.tiles.inView(0, view, p).map((t) => {
      const [lo, hi] = this.tiles.range(t.tx, t.ty);
      return { tx: t.tx, ty: t.ty, visible: t.visible, lo, hi };
    });
    return { view, snap, refs };
  }

  /**
   * A turn a frame on: until the scenes along its way are meshed it waits (the baked view stays), then the camera takes
   * its new rotation (whose tiles bake meanwhile) and the live yaw eases there; there, once those tiles are drawn, it ends.
   */
  private stepTurn(now: number): void {
    const t = this.turning;
    if (!t) return;
    if (t.t0 === null) {
      const lt = this.liveTilesNow();
      let missing = lt ? 0 : 1;
      if (lt) for (const k of TURN_SAMPLES) missing += lt.want(this.liveRefs(turnedProjection(this.cam.projection, t.from + (t.to - t.from) * k)).refs);
      t.asked ??= now;
      if (missing && now - t.asked < TURN_WAIT_MS) return;
      this.cam.rotation = (((Math.round(t.to / 90) % 4) + 4) % 4) as Rotation;
      // not meshed yet (the first turn here): at once, as before; they're meshed ahead for the next
      if (missing) return this.endTurn();
      t.t0 = now;
    }
    const k = Math.min(1, (now - t.t0) / t.duration);
    if (k >= 1 && this.liveCam?.yaw === t.to && this.bakedComplete) return this.endTurn();
    const e = k * k * (3 - 2 * k);
    this.liveCam = { yaw: k >= 1 ? t.to : t.from + (t.to - t.from) * e };
    this.dirty = true;
  }

  /**
   * Once the view has turned or been drawn live, its scenes are meshed ahead while nothing else bakes, for the way to each
   * neighbouring quarter turn: the next turn starts at once.
   */
  private warmLive(): void {
    if (!this.liveTiles || this.turning || this.liveCam) return;
    const at = `${this.cam.rotation}:${this.cam.snapped().left},${this.cam.snapped().top}`;
    if (at === this.warmAt) return;
    this.warmAt = at;
    const base = 90 * this.cam.rotation;
    for (const k of [0, 0.5, -0.5, 1, -1]) this.liveTiles.want(this.liveRefs(turnedProjection(this.cam.projection, base + 90 * k)).refs);
  }

  // ---------------------------------------------------------------- state

  get pixelRatio(): number {
    return this.ratio;
  }

  get palette(): "day" | "night" {
    return this.night ? "night" : "day";
  }

  set palette(p: "day" | "night") {
    const night = p === "night" && this.hasNight;
    if (night === this.night) return;
    this.night = night;
    this.applyPalette();
    this.invalidate();
  }

  get depthOfField(): DepthOfField | null {
    return this.dof;
  }

  set depthOfField(d: DepthOfField | null) {
    this.dof = d;
    this.invalidate();
  }

  get cellDecal(): CellDecal | null {
    return this.decal;
  }

  set cellDecal(d: CellDecal | null) {
    this.decal = d;
    this.invalidate();
  }

  /** The cell decal for a frame (D-233): in render units, the view's (u, v) → the board's (x, y) worked out for its rotation. */
  private decalFrame(info: FrameInfo, rotation: Rotation): DecalFrame | null {
    const d = this.decal;
    if (!d) return null;
    const rs = info.renderScale;
    return {
      cells: d.cells,
      heights: d.heights.map((h) => h * rs),
      w: d.w,
      h: d.h,
      toBoard: decalTransform(d.toWorld, rs, rotation),
      grid: d.grid ?? null,
      focus: d.focus ?? null,
    };
  }

  /** This frame's depth of field, in render units in the camera's rotation. */
  private dofFrame(info: FrameInfo, turn: { rotation: Rotation; projection: Projection }): DofFrame | null {
    const d = this.dof;
    if (!d || d.blur === 0) return null;
    const rs = info.renderScale;
    const f = d.focus ?? info.focus;
    let focus: DofFrame["focus"];
    if ("area" in f) {
      const [x0, y0, x1, y1] = f.area;
      focus = { area: [...rotateXY(x0 * rs, y0 * rs, turn.rotation), ...rotateXY(x1 * rs, y1 * rs, turn.rotation)] };
    } else {
      const p = info.project(f.x, f.y, 0);
      const [a, b, c] = sumUV(turn.projection);
      focus = { row: a * p.sx + b * p.sy + c * p.depth };
    }
    return { focus, range: (d.range ?? 3) * rs, falloff: (d.falloff ?? 6) * rs, blur: d.blur ?? 3 };
  }

  drawnAt(screenX: number, screenY: number): { x: number; y: number; h: number } | null {
    const at = this.compositor.drawnAt(screenX * this.ratio, screenY * this.ratio);
    if (!at) return null;
    // screen point and depth → view (u, v, h) → grid, in cells and steps
    const m = projectionInverse(this.cam.projection);
    const [u, v, h] = [0, 1, 2].map((r) => m[r]! * at.sx + m[3 + r]! * at.sy + m[6 + r]! * at.depth) as [number, number, number];
    const [x, y] = unrotateXY(u, v, this.cam.rotation);
    return { x: x / this.rs, y: y / this.rs, h: h / this.rs };
  }

  get hasNight(): boolean {
    return !!this.w.style.night;
  }

  private applyPalette(): void {
    if (this.night) this.nightRgba ??= buildPalette(this.w.style, "night").rgba;
    const rgba = this.night ? this.nightRgba! : this.w.palette.rgba;
    this.compositor.setPalette(this.grade ? gradePalette(rgba, this.grade, this.night ? this.glowing() : undefined) : rgba);
  }

  /** The palette indices of the ramps that glow by night: weather leaves them be. */
  private glowing(): Set<number> {
    if (this.glowingIndices) return this.glowingIndices;
    const out = new Set<number>();
    for (const name of Object.keys(this.w.style.night?.emissive ?? {})) {
      const id = this.w.palette.rampIds.get(name);
      if (id !== undefined) for (let s = 0; s < SHADES; s++) out.add(paletteIndex(id, s));
    }
    return (this.glowingIndices = out);
  }

  /** Light the palette with the weather's grade (D-245), or as it is. */
  private setGrade(grade: WeatherGrade | null): void {
    if (JSON.stringify(grade) === JSON.stringify(this.grade)) return;
    this.grade = grade;
    this.applyPalette();
  }

  invalidate(): void {
    this.dirty = true;
    this.renderedComplete = false;
  }

  ready(): Promise<void> {
    return this.renderedComplete && this.settled()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          this.dirty = true;
          this.readyResolvers.push(resolve);
        });
  }

  /**
   * Nothing in or around the view is left to bake: its tiles and every
   * sprite asked for. Tiles baked ahead (prefetch, look-ahead) don't count.
   */
  private settled(): boolean {
    if (this.service.spritesPending - this.entityList.unwaitedBakes > 0) return false;
    for (const t of this.near) if (!this.has(tileKey(t.rotation, t.tx, t.ty))) return false;
    return true;
  }

  /** Whether a tile's image is on the GPU and up to date (not from before an edit). */
  private has(key: TileKey): boolean {
    return this.gpu.has(key) && !this.stale.has(key);
  }

  /**
   * Objects taken out or put back (D-124), or terrain edited (D-147): the
   * tiles whose bake reaches them bake again. In the rotation shown, each image stays on screen until its
   * new one is ready; in the others, and kept in the cache, they are let go.
   */
  private edited(
    tiles: [number, number][],
    rotations: readonly Rotation[] = [0, 1, 2, 3],
    variants: readonly ("plain" | "bare" | "cutaway")[] = ["plain", "bare", "cutaway"],
  ): void {
    const r = this.cam.rotation;
    this.liveTiles?.forget(tiles);
    for (const [tx, ty] of tiles)
      for (const rot of rotations)
        for (const v of variants) {
          const key = tileKey(rot, tx, ty, v === "bare", false, v === "cutaway");
          this.idleDone.delete(key);
          // (a cutaway no cut reaches any more is let go)
          if (rot === r && this.gpu.has(key) && (v !== "cutaway" || this.tileEdits.hasCuts(tx, ty, rot))) {
            this.stale.add(key);
            this.service.forget(key);
          } else {
            this.drop(key);
            this.service.forget(key);
            // a ground request answered with the whole tile is done too: its ground shows first again
            if (v === "plain") {
              this.service.forget(tileKey(rot, tx, ty, false, true));
              this.baked.set(rot, tx, ty, false);
            }
          }
        }
    this.invalidate();
  }

  // ---------------------------------------------------------------- game time, baking ahead

  get started(): boolean {
    return this.clock.started;
  }

  get time(): number {
    return this.clock.time;
  }

  get paused(): boolean {
    return this.clock.paused;
  }

  set paused(on: boolean) {
    this.clock.paused = on;
  }

  get timeScale(): number {
    return this.clock.timeScale;
  }

  set timeScale(s: number) {
    this.clock.timeScale = s;
  }

  isDrawn(x: number, y: number): boolean {
    return this.baked.at(this.cam.rotation, x, y);
  }

  prefetch(x: number, y: number, radius?: number | PrefetchOptions): Promise<void> {
    const o = typeof radius === "object" ? radius : { radius };
    const projection = o.projection === undefined ? undefined : resolveProjection(o.projection);
    // another projection's tiles are kept in the cache alone: without one, nowhere to keep them
    if (this.stopped || o.signal?.aborted || (projection && !this.cache && !sameProjection(projection, this.cam.projection))) return Promise.resolve();
    const area: PrefetchArea = {
      x,
      y,
      ...(o.radius === undefined ? {} : { radius: Math.max(0, o.radius) }),
      ...(projection ? { projection } : {}),
      ...(o.zoom ? { zoom: Math.max(1, o.zoom) } : {}),
      ...(o.rotations?.length ? { rotations: o.rotations } : {}),
    };
    // the next frame asks for its tiles
    const done = this.prefetches.add(area);
    o.signal?.addEventListener("abort", () => this.prefetches.drop(area), { once: true });
    return done;
  }

  /**
   * A prefetch's tiles in a rotation (or its own rotations): within its radius, or those a view centred there would show. For
   * another projection (D-207), those the view waits on there (`inView`, with the ring around it), tile by tile in each
   * rotation that shows it, so a worker meshes a tile once for all of them, nearest first. Marked with the projection,
   * they're kept in the cache, not drawn.
   */
  private prefetchTiles(r: Rotation, area: PrefetchArea): TileRequest[] {
    const cam = this.cam;
    const p = area.projection ?? cam.projection;
    const off = !sameProjection(p, cam.projection);
    const one = (rot: Rotation): TileRequest[] => {
      if (area.radius !== undefined) return this.tiles.around(rot, area.x, area.y, area.radius);
      const rs = this.rs;
      const h = this.query.heightAt(area.x, area.y) ?? this.camera.h;
      const c = project(area.x * rs, area.y * rs, h * rs, rot, p);
      const zoom = area.zoom ?? cam.zoom;
      const width = Math.ceil(cam.canvasWidth / zoom);
      const height = Math.ceil(cam.canvasHeight / zoom);
      const view = { left: Math.floor(c.sx - width / 2), top: Math.floor(c.sy - height / 2), width, height };
      return off ? this.tiles.inView(rot, view, p) : this.tiles.visibleFrom(rot, view);
    };
    const lists = (area.rotations ?? [r]).map(one);
    if (lists.length === 1 && !off) return lists[0]!;
    const byTile = new Map<string, TileRequest[]>();
    for (let i = 0; lists.some((l) => i < l.length); i++)
      for (const l of lists) {
        const t = l[i];
        if (!t) continue;
        const at = byTile.get(`${t.tx},${t.ty}`) ?? [];
        if (!at.length) byTile.set(`${t.tx},${t.ty}`, at);
        at.push({ rotation: t.rotation, tx: t.tx, ty: t.ty, ...(off ? { projection: p } : {}) });
      }
    return [...byTile.values()].flat();
  }

  /** Whether a wanted tile is baked: on the GPU and up to date, or one for another projection (D-207) done, kept in the cache. */
  private bakedFor(t: TileRequest): boolean {
    return t.projection ? this.service.isDone(requestKey(t)) : this.has(tileKey(t.rotation, t.tx, t.ty, t.bare, t.ground, t.cutaway));
  }

  /** The tiles the view will show `lookAhead` seconds along the camera's motion, if it moves. */
  private aheadTiles(r: Rotation, info: FrameInfo): TileRequest[] {
    if (this.lookAhead <= 0) return [];
    const rs = this.rs;
    const f = info.focus;
    const a = project(f.x * rs, f.y * rs, f.h * rs, r, this.cam.projection);
    // then twice and four times as far, nearest first: the faster it goes, the further ahead
    const out: TileRequest[] = [];
    for (const k of AHEAD_STEPS) {
      const [dx, dy] = this.motion.ahead(this.lookAhead * k);
      if (Math.hypot(dx, dy) < 0.5) break;
      const b = project((f.x + dx) * rs, (f.y + dy) * rs, f.h * rs, r, this.cam.projection);
      out.push(...this.tiles.visibleFrom(r, shiftView(info.view, b.sx - a.sx, b.sy - a.sy)));
    }
    return out;
  }

  resize(width: number, height: number): void {
    // setting a canvas's size clears it, even to the size it has: a view replacing another keeps its frame
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.ratio = this.fixedSize ? 1 : window.devicePixelRatio || 1;
    this.viewCamera.setCanvasSize(width, height);
  }

  /** Follow the canvas's size on the page. */
  private fitCanvas(): void {
    // the page may have dropped the canvas's pixels (a pane hidden and shown, a screenshot's resize): draw again
    this.dirty = true;
    if (this.fixedSize) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round((this.canvas.clientWidth || window.innerWidth) * dpr);
    const h = Math.round((this.canvas.clientHeight || window.innerHeight) * dpr);
    if (w === this.canvas.width && h === this.canvas.height && this.cam.canvasWidth === w && this.cam.canvasHeight === h) return;
    this.resize(w, h);
  }

  // ---------------------------------------------------------------- frames

  private frameInfo(snap: { left: number; top: number }): FrameInfo {
    const cam = this.cam;
    const rs = this.rs;
    const r = cam.rotation;
    return {
      rotation: r,
      focus: { x: cam.fx / rs, y: cam.fy / rs, h: cam.fh / rs },
      zoom: cam.zoom,
      view: { left: snap.left, top: snap.top, width: cam.internalWidth, height: cam.internalHeight },
      night: this.night,
      renderScale: rs,
      projection: cam.projection,
      project: (x, y, h) => project(x * rs, y * rs, h * rs, r, cam.projection),
      isDrawn: (x, y) => this.baked.at(r, x, y),
    };
  }

  /** A live frame (D-243): its info for layers and entities (sprites of the nearest quarter turn), projection, view and tiles. */
  private liveFrame(c: LiveCamera) {
    const p = this.liveProjection(c);
    const { view, snap, refs } = this.liveRefs(p);
    const missing = this.liveTiles!.want(refs);
    const cam = this.cam;
    const rs = this.rs;
    const info: FrameInfo = {
      rotation: (((Math.round(c.yaw / 90) % 4) + 4) % 4) as Rotation,
      focus: { x: cam.fx / rs, y: cam.fy / rs, h: cam.fh / rs },
      zoom: cam.zoom,
      view: { left: snap.left, top: snap.top, width: cam.internalWidth, height: cam.internalHeight },
      night: this.night,
      renderScale: rs,
      // layers keep the sprites they baked for the view's projection
      projection: cam.projection,
      project: (x, y, h) => project(x * rs, y * rs, h * rs, 0, p),
      isDrawn: () => true,
    };
    // lit as a bake in the view's projection turned that far would be
    const yaw = c.pitch === undefined ? (cam.projection.yaw ?? 0) + c.yaw : c.yaw;
    return { info, projection: p, yaw, snap, view, refs, missing };
  }

  private readonly frame = (now: number): void => {
    if (this.stopped) return;
    this.frameNo++;
    // game time: 0 until the first complete frame and while paused (D-073)
    const clock = this.clock.tick(now - this.lastT);
    const dt = clock.dt;
    this.lastT = now;
    this.controllerHost.update(dt, clock);
    this.stepTurn(now);
    const cam = this.cam;
    const r = cam.rotation;
    const snap = cam.snapped();
    // the baked view of the camera's rotation: what's baked for it; and what this frame shows, live (D-243) or that
    const info = this.frameInfo(snap);
    // let go of: drawn on until the baked view is whole, as a turn lands
    if (this.liveHold && this.bakedComplete) {
      this.liveHold = null;
      this.dirty = true;
    }
    const liveCam = this.liveCam ?? this.liveHold;
    const lf = liveCam && this.liveTilesNow() ? this.liveFrame(liveCam) : null;
    // the baked view until the live renderer has loaded and the tiles in view are meshed; then live, tiles panned into
    // filling in as they're meshed
    this.liveReady = !!lf && (this.liveReady || lf.missing === 0);
    const live = this.liveReady ? lf : null;
    const shown = live?.info ?? info;
    // screen passes (fog, depth of field, the decal) follow the frame as it's drawn: live, rotation 0 in its projection
    const passTurn = live ? { rotation: 0 as Rotation, projection: live.projection } : { rotation: r, projection: cam.projection };
    this.entityList.request(shown.rotation);
    const layers = this.layerList.enabled();
    for (const layer of layers) if (layer.update?.(dt, shown, clock)) this.dirty = true;

    // tiles: the visible ones, then ahead of the camera's motion and where asked, then around the view
    const order = this.tiles.inView(r, info.view);
    this.near = order;
    this.motion.update(this.camera.x, this.camera.y, clock.realDt);
    const asked = this.prefetches.size
      ? this.prefetches.wanted(`${r}:${info.view.width}x${info.view.height}:${projectionKey(cam.projection)}`, (area) => this.prefetchTiles(r, area))
      : [];
    // the ground of visible tiles not drawn yet, first: quick, so the view is never blank
    const ground = this.groundFirst
      ? order.filter((t) => t.visible && !this.gpu.has(tileKey(r, t.tx, t.ty))).map((t) => ({ rotation: r, tx: t.tx, ty: t.ty, ground: true }))
      : [];
    // the cutaway variants of the tiles cuts reach (D-167), shown or not: ready when the cutaway is turned on
    const cutaway = order.filter((t) => this.tileEdits.hasCuts(t.tx, t.ty, r)).map((t) => ({ rotation: r, tx: t.tx, ty: t.ty, cutaway: true }));
    // those asked for another projection (D-207) after everything else the view wants, into the cache
    const later = asked.filter((t) => t.projection);
    this.wanted = bakeOrder(order, this.aheadTiles(r, info), later.length ? asked.filter((t) => !t.projection) : asked, [...this.bareWanted(r, order), ...cutaway], ground);
    if (later.length) this.wanted.push(...later);
    // a tile baked while idle and wanted now: asked for again, the cache has it
    if (this.idleDone.size)
      for (const t of this.wanted) {
        const k = tileKey(t.rotation, t.tx, t.ty, false, false, t.cutaway);
        if (!t.bare && !t.projection && this.idleDone.delete(k)) this.service.forget(k);
      }
    // nothing else waiting and the camera still: one tile at a time for later (another rotation, around
    // the view); while it moves, the look-ahead has the tiles that matter
    const still = Math.hypot(this.motion.vx, this.motion.vy) < IDLE_SPEED;
    const busy = !still || this.wanted.some((t) => !this.bakedFor(t));
    if (!busy) this.warmLive();
    const idle = this.idleBake && !busy ? this.nextIdle(r, info) : null;
    if (idle) this.idleAsked.add(tileKey(idle.rotation, idle.tx, idle.ty, false, false, idle.cutaway));
    this.service.want(idle ? [...this.wanted, idle] : this.wanted);
    if (this.prefetches.size) this.prefetches.settle((t) => (t.projection ? this.bakedFor(t) : this.has(tileKey(t.rotation, t.tx, t.ty))));

    const drawTiles: GpuImage[] = [];
    // tiles' ground alone, under everything while they bake (a whole tile leaves holes where its neighbours' buildings stand)
    const grounds: GpuImage[] = [];
    let complete = true;
    let missingTiles = 0;
    for (const t of order) {
      const entry = this.gpu.get(tileKey(r, t.tx, t.ty));
      // its cutaway in its place while that shows (D-167); both kept as drawn, so switching is at once
      const cut = this.tileEdits.hasCuts(t.tx, t.ty, r) ? this.gpu.get(tileKey(r, t.tx, t.ty, false, false, true)) : undefined;
      if (cut) cut.lastDrawn = this.frameNo;
      const shown = this.cutawayOn && cut ? cut : entry;
      if (shown?.img) drawTiles.push(shown.img);
      if (entry) entry.lastDrawn = this.frameNo;
      else if (t.visible) {
        complete = false;
        missingTiles++;
      }
      const ground = this.gpu.get(tileKey(r, t.tx, t.ty, false, true));
      if (ground) {
        ground.lastDrawn = this.frameNo;
        if (ground.img) grounds.push(ground.img);
      }
    }
    // every visible tile whole: the grounds have done their part
    if (complete && grounds.length) {
      for (const [key, e] of [...this.gpu]) if (e.ground) this.drop(key);
      grounds.length = 0;
    }
    this.bakedComplete = complete;
    if (live) {
      // drawn live: the baked tiles wait (kept as drawn), the frame is whole once the scenes in view are here
      drawTiles.length = 0;
      grounds.length = 0;
      complete = live.missing === 0;
      missingTiles = live.missing;
    }

    // ponytail: an underlay redraws the whole frame every frame; draw only when it changed if a still view's frames cost too much
    if (this.underlay) this.dirty = true;
    let drawn = this.dirty;
    if (this.dirty) {
      const sprites: SpriteInstance[] = [];
      for (const layer of layers) {
        const s = layer.sprites?.(shown);
        if (!s) continue;
        for (const d of s.list) sprites.push(d);
        if (!s.complete) complete = false;
      }
      const t0 = performance.now();
      // every layer's pass in the layers' order (the style's fog, a game's veil: D-125);
      // the view supplies rotation, projection, renderScale and night so layers never duplicate or omit them
      const fog: (FogDraw | SteamDraw | WeatherDraw)[] = [];
      let grade: WeatherGrade | null = null;
      const overlays: OverlayDraw[] = [];
      let glow: GlowFrame | null = null;
      for (const layer of layers) {
        const pass = layer.screenPass?.(shown);
        if (!pass) continue;
        if (pass.type === "glow") {
          glow = pass.frame;
          continue;
        }
        if (pass.type === "overlay") {
          overlays.push({ id: layer.id, draw: pass.draw });
          continue;
        }
        if (pass.type === "steam") {
          fog.push({ id: layer.id, steam: { ...pass.frame, projection: passTurn.projection, night: info.night } });
          continue;
        }
        if (pass.type === "weather") {
          grade = pass.grade;
          if (pass.frame) fog.push({ id: layer.id, weather: { ...pass.frame, projection: passTurn.projection, rotation: passTurn.rotation } });
          continue;
        }
        if (pass.field !== this.fogFields.get(layer.id)) {
          this.compositor.setFogField(pass.field, layer.id);
          this.fogFields.set(layer.id, pass.field);
        }
        fog.push({
          id: layer.id,
          frame: { ...pass.frame, rotation: passTurn.rotation, projection: passTurn.projection, renderScale: info.renderScale, night: info.night },
        });
      }
      this.setGrade(grade);
      // a layer taken out of the view: its pass goes with it
      for (const id of [...this.fogFields.keys()])
        if (!this.layerList.get(id)) {
          this.compositor.setFogField(null, id);
          this.fogFields.delete(id);
        }
      const ents = this.entityList.draws(shown.rotation, shown.project, shown.isDrawn);
      if (!ents.complete) complete = false;
      for (const d of ents.list) sprites.push(d);
      // revealing entities: the bare tiles under each (asked for from the next frame); each sees through once all of
      // its own are baked, the others wait, so one moving somewhere new doesn't switch the rest off
      const revealing = ents.list.filter((s) => s.reveal).slice(0, MAX_REVEALS);
      this.revealBoxes = revealing.map((s) => revealRect(s)!);
      const bareSet = new Set<GpuImage>();
      revealing.forEach((s, i) => {
        const under = this.bareTiles(r, order, this.revealBoxes[i]!);
        if (under) for (const b of under) bareSet.add(b);
        else s.reveal = null; // this frame's draw only; the entity keeps its reveal
      });
      const bare = live ? [] : [...bareSet];
      if (this.replacing && !complete) {
        // hold: the view being replaced keeps the canvas until this one has a whole frame
        drawn = false;
      } else {
        if (this.replacing) {
          const old = this.replacing;
          this.replacing = null;
          old.destroy();
        }
        const at = live?.snap ?? snap;
        const frameParams = {
          left: at.left,
          top: at.top,
          fracX: at.fracX,
          fracY: at.fracY,
          zoom: cam.zoom,
          depthRange: live ? this.depthRangeFor(live.projection) : this.depthRange,
          projection: passTurn.projection,
          dof: this.dofFrame(shown, passTurn),
          decal: this.decalFrame(shown, passTurn.rotation),
          night: info.night,
          glow,
        };
        if (live) drawTiles.push(this.liveTiles!.draw(live.refs, { projection: live.projection, yaw: live.yaw, ...live.view }));
        const lone = this.loneList.length && !live ? this.loneFor(r) : [];
        this.redrawLast = () => this.compositor.render(frameParams, drawTiles, sprites, fog, bare, grounds, lone, overlays);
        if (this.underlay) this.compositor.setUnderlay(this.underlay());
        this.redrawLast();
        this.renderMs = performance.now() - t0;
        this.dirty = !complete; // keep redrawing while tiles stream in
        this.renderedComplete = complete;
        // the first complete frame starts game time (from the next frame)
        if (complete) this.clock.start();
        if (complete && this.settled()) this.readyResolvers.splice(0).forEach((f) => f());
      }
    }
    this.evict();

    this.frames++;
    if (now - this.fpsT > 500) {
      this.fps = (this.frames * 1000) / (now - this.fpsT);
      this.frames = 0;
      this.fpsT = now;
    }
    const event: FrameEvent = { ...clock, started: this.clock.started, now, drawn, missingTiles };
    for (const f of this.frameListeners) f(event);
    this.raf = requestAnimationFrame(this.frame);
  };

  /**
   * The next tile to bake while nothing else waits: what the view would show
   * here in each other rotation (so turning it finds them kept), then the
   * tiles around the focus, nearest first.
   */
  private nextIdle(r: Rotation, info: FrameInfo): TileRequest | null {
    const fresh = (t: TileRequest) => {
      const k = tileKey(t.rotation, t.tx, t.ty, false, false, t.cutaway);
      return !this.idleDone.has(k) && !this.gpu.has(k);
    };
    // the tile, then its cutaway where cuts reach it (D-167)
    const next = (q: TileRequest): TileRequest | null => {
      if (fresh(q)) return q;
      const c = { ...q, cutaway: true };
      return this.tileEdits.hasCuts(q.tx, q.ty, q.rotation) && fresh(c) ? c : null;
    };
    const at = { x: info.focus.x, y: info.focus.y };
    for (let k = 1; k < 4; k++)
      for (const q of this.prefetchTiles(((r + k) % 4) as Rotation, at)) {
        const n = next(q);
        if (n) return n;
      }
    for (const q of this.tiles.around(r, at.x, at.y, IDLE_RADIUS)) {
      const n = next(q);
      if (n) return n;
    }
    return null;
  }

  /** Bare variants of the tiles drawn under last frame's reveals, and a little around them (they move). */
  private bareWanted(r: Rotation, order: readonly TileInView[]): TileRequest[] {
    if (!this.revealBoxes.length) return [];
    const g = REVEAL_AHEAD_PX;
    const grown = this.revealBoxes.map((b) => ({ left: b.left - g, top: b.top - g, right: b.right + g, bottom: b.bottom + g }));
    const out: TileRequest[] = [];
    for (const t of order) {
      const img = this.gpu.get(tileKey(r, t.tx, t.ty))?.img;
      if (img && grown.some((b) => overlaps(img.image, b))) out.push({ rotation: r, tx: t.tx, ty: t.ty, bare: true });
    }
    return out;
  }

  /** The bare tiles under a reveal, or null until every one of them is baked. */
  private bareTiles(r: Rotation, order: readonly TileInView[], box: ScreenBox): GpuImage[] | null {
    const out: GpuImage[] = [];
    for (const t of order) {
      const img = this.gpu.get(tileKey(r, t.tx, t.ty))?.img;
      if (!img || !overlaps(img.image, box)) continue;
      const bare = this.gpu.get(tileKey(r, t.tx, t.ty, true));
      if (!bare) return null;
      bare.lastDrawn = this.frameNo;
      if (bare.img) out.push(bare.img);
    }
    return out;
  }

  /** Release a tile image, to be baked again if wanted. */
  private drop(key: TileKey): void {
    const e = this.gpu.get(key);
    if (!e) return;
    if (e.img) this.compositor.release(e.img);
    this.gpuBytes -= e.bytes;
    this.gpu.delete(key);
    this.stale.delete(key);
    this.service.forget(key);
  }

  private evict(): void {
    if (this.gpuBytes <= GPU_BUDGET_BYTES) return;
    const old = [...this.gpu.entries()]
      .filter(([, e]) => e.img && e.lastDrawn < this.frameNo)
      .sort((a, b) => a[1].lastDrawn - b[1].lastDrawn);
    for (const [key, e] of old) {
      if (this.gpuBytes <= GPU_BUDGET_BYTES * 0.8) break;
      this.compositor.release(e.img!);
      this.gpuBytes -= e.bytes;
      this.gpu.delete(key);
      this.stale.delete(key);
      if (!e.bare && !e.ground && !e.cutaway) {
        this.baked.set(e.rotation, e.tx, e.ty, false);
        this.service.forget(tileKey(e.rotation, e.tx, e.ty, false, true));
      }
      this.service.forget(key);
    }
  }

  setUnderlay(draw: (() => TexImageSource) | null): void {
    this.underlay = draw;
    if (!draw) this.compositor.setUnderlay(null);
    this.dirty = true;
  }

  onFrame(listener: (e: FrameEvent) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  // ---------------------------------------------------------------- sprites, layers

  private bakeSprite(rotation: Rotation, boxes: Box[]): Promise<GpuImage | null> {
    return this.service.bakeSprite(rotation, boxes).then((img) => {
      this.dirty = true;
      return img ? this.compositor.upload(img) : null;
    });
  }

  private groupBoxes(m: { group: string; seed: number; size?: { length: number; width: number; height: number }; variant?: number; part?: number }): Box[] {
    const assets = this.w.style.assets;
    if (!assets || !resolveAsset(assets, m.group)) throw new Error(`the style pack has no asset for ${m.group}`);
    const model = generateModel(assets, this.w.palette.rampIds, m.group, {
      seed: m.seed,
      size: m.size,
      part: m.part,
      variant: m.variant,
    });
    return modelBoxes(model, VOXEL);
  }

  private layerContext(_id: string): LayerContext {
    return {
      view: this,
      bakeSprite: (rotation, boxes) => this.bakeSprite(rotation, boxes),
      releaseSprite: (s) => this.compositor.release(s),
      frame: () => this.frameInfo(this.cam.snapped()),
      invalidate: () => this.invalidate(),
    };
  }

  // ---------------------------------------------------------------- tools

  stats(): ViewStats {
    const t = this.service.totals;
    return {
      renderer: this.service.renderer,
      bakeMode: this.service.mode,
      bakeWorkers: this.service.workers,
      tilesBaked: t.tiles,
      groundTiles: t.ground,
      tilesFromCache: t.fromCache,
      tilesPerRotation: this.tiles.count,
      tilesPending: this.wanted.filter((t) => (t.projection ? !this.bakedFor(t) : !this.has(tileKey(t.rotation, t.tx, t.ty, t.bare, t.ground)))).length,
      ...chunkStats(this.w.store),
      gpuTiles: [...this.gpu.values()].filter((e) => e.img).length,
      gpuMB: this.gpuBytes / (1024 * 1024),
      avgMeshMs: t.tiles ? t.meshMs / t.tiles : 0,
      avgBakeMs: t.tiles ? t.bakeMs / t.tiles : 0,
      maxTileMs: t.maxTileMs,
      fps: this.fps,
      renderMs: this.renderMs,
      cache: !this.cache ? "off" : this.cache instanceof TileCache ? "indexeddb" : "custom",
      cacheWrites: this.cache?.writes ?? 0,
      tileKeyPrefix: this.cacheKey({ rotation: 0, tx: 0, ty: 0 }).split("|").slice(0, -1).join("|"),
      modelsFailed: this.service.failures.count,
    };
  }

  private timeFrames(n: number): number {
    const redraw = this.redrawLast;
    if (!redraw) return NaN;
    const gl = this.compositor.gl;
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      redraw();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // waits for the GPU
    }
    return (performance.now() - t0) / n;
  }

  private async bakeObject(id: string): Promise<((BakedImage & { rotation: Rotation }) | null)[]> {
    const { manifest, store } = this.w;
    // the object and its parts (a dam's intake towers)
    const insts = this.w.objects?.instances.filter((o) => o.id === id) ?? [];
    if (!insts.length) throw new Error(`no landmark ${id} in this world`);
    // a slice around it, so it stands on the same terrain heights as in the world
    const pts = insts.flatMap((o) => o.fp ?? [[o.x, o.y] as [number, number]]);
    const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0]))) - 2);
    const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1]))) - 2);
    const x1 = Math.min(manifest.cellsX, Math.ceil(Math.max(...pts.map((p) => p[0]))) + 3);
    const y1 = Math.min(manifest.cellsY, Math.ceil(Math.max(...pts.map((p) => p[1]))) + 3);
    await store.ensureRect(x0, y0, x1, y1);
    const s = store.slice(x0, y0, x1, y1);
    const slice = { x0: s.x0, y0: s.y0, width: s.grid.width, height: s.grid.height, layers: s.grid.layers(), micro: s.grid.micro };
    const out: ((BakedImage & { rotation: Rotation }) | null)[] = [];
    for (const r of [0, 1, 2, 3] as const) {
      const img = await this.service.bakeObjects(r, insts, slice);
      out.push(img ? { rotation: r, ...img } : null);
    }
    return out;
  }

  /** Objects drawn on their own over the frame (D-162), as listed, and their images by object and rotation (null: nothing there). */
  private loneList: readonly { object: number; alpha: number }[] = [];
  private readonly loneImages = new Map<string, GpuImage | null>();
  private readonly loneBaking = new Set<string>();
  /** Counts `setProjection`s: an image baked before one is let go. */
  private loneEpoch = 0;

  private setLoneGhosts(list: readonly { object: number; alpha: number }[] | null): void {
    this.loneList = list ?? [];
    this.dirty = true;
  }

  /** This rotation's images of the listed objects that are baked, as listed; the others asked for. */
  private loneFor(r: Rotation): { image: GpuImage; alpha: number }[] {
    const out: { image: GpuImage; alpha: number }[] = [];
    for (const { object, alpha } of this.loneList) {
      if (alpha <= 0 || this.edits.isRemoved(object)) continue;
      const key = `${object}:${r}`;
      const img = this.loneImages.get(key);
      if (img) out.push({ image: img, alpha });
      else if (img === undefined && !this.loneBaking.has(key)) void this.bakeLone(object, r, key);
    }
    return out;
  }

  /** One object on its own, on its ground (a slice round it, as `bakeObject` takes), in a rotation. */
  private async bakeLone(object: number, r: Rotation, key: string): Promise<void> {
    this.loneBaking.add(key);
    const epoch = this.loneEpoch;
    const o = this.w.objects?.instances[object];
    let img: GpuImage | null = null;
    if (o) {
      const { manifest, store } = this.w;
      const pts = o.fp ?? [[o.x, o.y] as [number, number]];
      const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0]))) - 2);
      const y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1]))) - 2);
      const x1 = Math.min(manifest.cellsX, Math.ceil(Math.max(...pts.map((p) => p[0]))) + 3);
      const y1 = Math.min(manifest.cellsY, Math.ceil(Math.max(...pts.map((p) => p[1]))) + 3);
      await store.ensureRect(x0, y0, x1, y1);
      const s = store.slice(x0, y0, x1, y1);
      const slice = { x0: s.x0, y0: s.y0, width: s.grid.width, height: s.grid.height, layers: s.grid.layers(), micro: s.grid.micro };
      const baked = await this.service.bakeLone(r, [object], slice);
      if (epoch !== this.loneEpoch) return; // baked in the projection before (D-205)
      if (baked && !this.stopped) img = this.compositor.upload(baked);
    }
    if (epoch !== this.loneEpoch) return;
    this.loneBaking.delete(key);
    this.loneImages.set(key, img);
    this.dirty = true;
  }


  private cutDown(cuts: ReadonlyMap<number, number> | null, rotation?: Rotation, opts: { always?: boolean } = {}): void {
    const always = !!opts.always;
    for (const [r, tiles] of this.tileEdits.setCuts(cuts ?? new Map(), rotation === undefined ? [0, 1, 2, 3] : [rotation], always))
      // the cutaway's own change only its variants (D-167); those cut always, the plain tiles too (D-168)
      this.edited(tiles, [r as Rotation], always ? ["plain", "cutaway"] : ["cutaway"]);
  }

  async bakeTopDown(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    opts: { px?: number; tilt?: number; shadows?: boolean; cache?: boolean; sun?: [number, number, number]; angle?: number } = {},
  ): Promise<TopDownImage | null> {
    const { manifest, store } = this.w;
    const px = opts.px ?? 8;
    // a rectangle turned about its middle (D-205): what it covers in the world, the cells its corners reach
    const angle = opts.angle ?? 0;
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const corners = [x0, x1].flatMap((x) => [y0, y1].map((y) => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos] as const));
    const owned = angle
      ? {
          x0: Math.floor(Math.min(...corners.map((p) => p[0]))),
          y0: Math.floor(Math.min(...corners.map((p) => p[1]))),
          x1: Math.ceil(Math.max(...corners.map((p) => p[0]))),
          y1: Math.ceil(Math.max(...corners.map((p) => p[1]))),
        }
      : { x0: Math.floor(x0), y0: Math.floor(y0), x1: Math.ceil(x1), y1: Math.ceil(y1) };
    // a margin of context: what casts shadows in, scatter the same as the tiles', and with a tilt, the tall buildings south of it that lean in
    // ponytail: towers taken as at most 150 steps above the ground; a taller one south of a tilted bake leans in cut off
    const m = 4 + Math.ceil(((opts.tilt ?? 0) * 150) / px);
    const sx0 = Math.max(0, owned.x0 - m);
    const sy0 = Math.max(0, owned.y0 - m);
    const sx1 = Math.min(manifest.cellsX, owned.x1 + m);
    const sy1 = Math.min(manifest.cellsY, owned.y1 + m);
    // the objects taken out that this slice holds (an edit elsewhere doesn't change its image)
    const instances = this.w.objects?.instances;
    const removed = this.edits.removed().filter((i) => {
      const o = instances?.[i];
      return o ? objectInSlice(o, sx0, sy0, sx1, sy1) : false;
    });
    const tilt = opts.tilt ?? 0;
    const shadows = opts.shadows ?? true;
    // Check L1 IndexedDB and L2 remote tile source before downloading terrain chunks.
    const cells = store.editsIn(sx0, sy0, sx1, sy1);
    const key = opts.cache ? [this.cacheKey({ rotation: 0, tx: 0, ty: 0 }).split("|").slice(0, -1).join("|"), `top:${owned.x0},${owned.y0},${owned.x1},${owned.y1}:${px}:${tilt}:${shadows ? 1 : 0}${opts.sun ? `:${opts.sun.join("/")}` : ""}${angle ? `:${x0},${y0},${x1},${y1}@${angle}` : ""}`, ...(removed.length ? [`edits:${removed.join(",")}`] : []), ...(cells ? [`cells:${cells}`] : [])].join("|") : null;
    const at = angle ? { x: x0, y: y0, angle } : { x: owned.x0, y: owned.y0 };
    if (key) {
      let kept = (await this.cache?.get(key)) ?? null;
      if (!kept) {
        kept = (await (await this.remote)?.get(key)) ?? null;
        if (kept && this.cache) void this.cache.put(key, kept);
      }
      if (kept) return { width: kept.width, height: kept.height, rgba: paletteImage(kept, this.w.palette), image: kept, px, ...at };
    }
    await store.ensureRect(sx0, sy0, sx1, sy1);
    const s = store.slice(sx0, sy0, sx1, sy1);
    const slice = { x0: s.x0, y0: s.y0, width: s.grid.width, height: s.grid.height, layers: s.grid.layers(), micro: s.grid.micro };
    const rs = this.rs;
    // in render units: px per render cell, and per render step; turned back by the angle, so the rectangle lies along the image
    const projection = yawProjection(topDownProjection(px / rs, tilt / rs), -angle);
    // the whole slice drawn (an object anchored in the margin reaches into the rectangle too), then cut to the rectangle
    const whole = await this.service.bakeArea({
      owned: { x0: sx0, y0: sy0, x1: sx1, y1: sy1 },
      slice,
      ...(removed.length ? { removed: [...removed] } : {}),
      projection,
      shadows,
      ...(opts.sun ? { sun: opts.sun } : {}),
    });
    if (!whole) return null;
    // screen x = px·x and y = px·y on the ground (h = 0): the rectangle's pixels of the image; turned, from where its middle lands
    const mid = project(cx * rs, cy * rs, 0, 0, projection);
    const left = angle ? Math.round(mid.sx + (x0 - cx) * px) : Math.round(owned.x0 * px);
    const top = angle ? Math.round(mid.sy + (y0 - cy) * px) : Math.round(owned.y0 * px);
    const width = angle ? Math.round((x1 - x0) * px) : Math.round(owned.x1 * px) - left;
    const height = angle ? Math.round((y1 - y0) * px) : Math.round(owned.y1 * px) - top;
    const pixels = new Uint8Array(width * height * 4);
    for (let j = 0; j < height; j++) {
      const sj = top + j - whole.top;
      if (sj < 0 || sj >= whole.height) continue;
      const i0 = Math.max(0, whole.left - left);
      const i1 = Math.min(width, whole.left + whole.width - left);
      if (i1 > i0) pixels.set(whole.pixels.subarray((sj * whole.width + left + i0 - whole.left) * 4, (sj * whole.width + left + i1 - whole.left) * 4), (j * width + i0) * 4);
    }
    const image = { left, top, width, height, depthBase: whole.depthBase, pixels };
    if (key && this.cache) void this.cache.put(key, image);
    return { width, height, rgba: paletteImage(image, this.w.palette), image, px, ...at };
  }

  async bakeSpriteTopDown(boxes: Box[], opts: { px?: number; sun?: [number, number, number]; palette?: Uint8Array } = {}): Promise<TopDownSprite | null> {
    const px = opts.px ?? 8;
    const img = await this.service.bakeSprite(0, boxes, { projection: topDownProjection(px), ...(opts.sun ? { sun: opts.sun } : {}) });
    return img ? { width: img.width, height: img.height, rgba: paletteImage(img, this.spritePalette(opts.palette)), left: img.left, top: img.top } : null;
  }

  async bakeSpriteImage(boxes: Box[], opts: { projection?: ProjectionPreset | Projection; rotation?: Rotation; palette?: Uint8Array } = {}): Promise<TopDownSprite | null> {
    const img = await this.service.bakeSprite(opts.rotation ?? 0, boxes, opts.projection === undefined ? {} : { projection: resolveProjection(opts.projection) });
    return img ? { width: img.width, height: img.height, rgba: paletteImage(img, this.spritePalette(opts.palette)), left: img.left, top: img.top } : null;
  }

  /** The world's palette, or its colours replaced (the entities' own, D-223). */
  private spritePalette(rgba?: Uint8Array): Palette {
    return rgba ? { ...this.w.palette, rgba } : this.w.palette;
  }

  serialize(): ViewState {
    const c = this.camera;
    const state: ViewState = {
      camera: { x: c.x, y: c.y, h: c.h, rotation: c.rotation, zoom: c.zoom },
      layers: this.layerList.serialize(),
      projection: this.cam.projection,
    };
    const controller = this.controllerHost.current;
    if (controller?.serialize) state.controller = { id: controller.id, state: controller.serialize() };
    return state;
  }

  restore(state: ViewState): void {
    const c = state.camera;
    if (state.projection) this.setProjection(state.projection);
    this.camera.rotation = c.rotation;
    this.camera.zoom = c.zoom;
    this.camera.setFocus(c.x, c.y, c.h);
    this.layerList.restore(state.layers);
    // the controller's state after the camera's: a controller that follows something puts the camera on it
    const controller = this.controllerHost.current;
    if (state.controller && controller?.restore && controller.id === state.controller.id) controller.restore(state.controller.state);
    this.invalidate();
  }

  destroy(): void {
    if (this.stopped) return;
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    // a view still waiting to take over from another leaves it as it is: its owner keeps it
    this.replacing = null;
    window.removeEventListener("resize", this.onWindowResize);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.resizeObserver?.disconnect();
    void this.controllerHost.use(null);
    this.layerList.dispose();
    this.service.dispose();
    this.endTurn();
    this.liveTiles?.dispose();
    this.liveTiles = null;
    for (const e of this.gpu.values()) if (e.img) this.compositor.release(e.img);
    this.gpu.clear();
    for (const img of this.loneImages.values()) if (img) this.compositor.release(img);
    this.loneImages.clear();
    this.gpuBytes = 0;
    this.entityList.dispose();
    this.compositor.dispose();
    this.readyResolvers.splice(0);
    this.frameListeners.clear();
    this.baked.clear();
    this.prefetches.clear();
  }
}

/** A baked image in a palette's colours (RGBA); empty pixels stay transparent. */
export function paletteImage(image: BakedImage, palette: Palette): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(image.width * image.height * 4);
  const src = image.pixels;
  for (let i = 0; i < out.length; i += 4) {
    if (src[i + 3] === 0) continue;
    const p = src[i]! * 4;
    out[i] = palette.rgba[p]!;
    out[i + 1] = palette.rgba[p + 1]!;
    out[i + 2] = palette.rgba[p + 2]!;
    out[i + 3] = 255;
  }
  return out;
}
