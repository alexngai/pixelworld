import { ISO_PROJECTION, TerrainGrid, sameProjection } from "@pixelworlds/grid";
import { Baker, ownedInstances, ownedPart, packFaces, type BakeScene, type Projection } from "@pixelworlds/bake";
import { applyHeroPaint, applyHeroPaintReprojected } from "./heroPaint";
import {
  buildBoxesMesh,
  buildObjects,
  occupiedCells,
  scatterInstances,
  buildTerrainField,
  buildTerrainMesh,
  objectVoxelScale,
  scaleMesh,
  type MeshData,
  type ModelFailure,
  type ObjectInstance,
} from "@pixelworlds/generators";
import { objectInSlice, type BakeAreaMessage, type BakeLoneMessage, type BakeTileMessage, type FromWorker, type InitMessage, type MeshLiveMessage, type TerrainSlice, type ToWorker, type WorldObjects } from "./protocol";

/**
 * The scene a lane of at most `size` scenes ("yaw|tx,ty", oldest first) lets go to take a tile's new one, if it's full: its
 * oldest. A lane of tiles baked ahead (`ahead`, D-207) full of the new one's yaw lets its newest go instead, so it keeps the
 * first of a yaw, nearest the place (they're baked nearest first), and what bakes again there once the view turns to it (a
 * cut, D-168) isn't meshed again; its last place takes each tile as it comes, for that tile's other rotations. The bake
 * service mirrors it (`BakeService.keepMeshes`).
 */
export function sceneOut(lane: readonly string[], key: string, size: number, ahead: boolean): string | undefined {
  if (lane.length < size) return undefined;
  const yaw = key.slice(0, key.indexOf("|") + 1);
  return ahead && lane.every((k) => k.startsWith(yaw)) ? lane[lane.length - 1] : lane[0];
}

/**
 * Executes bake requests against a WebGL2 context. Used inside the bake
 * worker, or directly on the main thread when workers can't create WebGL2.
 */
export class BakeHost {
  private readonly baker: Baker;
  private init: InitMessage | null = null;
  /**
   * Tile scenes kept, oldest first, by the yaw they're voxelised at and the tile ("yaw|tx,ty"), each up to the share: the view's
   * own tiles', and apart from them those of tiles baked ahead in a projection of their own (D-207), so neither pushes the other's out.
   */
  private readonly scenes = { view: new Map<string, BakeScene>(), ahead: new Map<string, BakeScene>() };
  /** Models that failed to generate in a cached scene (D-072). */
  private readonly sceneFailures = new WeakMap<BakeScene, ModelFailure[]>();
  /** A cached scene's placed-objects mesh, left out of its bare variant. */
  private readonly sceneObjects = new WeakMap<BakeScene, MeshData[]>();
  /** The removed objects a cached scene was meshed without (`BakeTileMessage.removed`, joined). */
  private readonly sceneEdits = new WeakMap<BakeScene, string>();
  private static readonly MESH_CACHE = 6;

  constructor(
    gl: WebGL2RenderingContext,
    private readonly post: (msg: FromWorker, transfer?: Transferable[]) => void,
  ) {
    this.baker = new Baker(gl);
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "unknown";
    this.post({ type: "ready", renderer });
  }

  handle(msg: ToWorker): void {
    try {
      switch (msg.type) {
        case "init":
          this.init = msg;
          this.baker.setStyle(msg.style);
          for (const lane of Object.values(this.scenes)) {
            for (const m of lane.values()) this.baker.releaseScene(m);
            lane.clear();
          }
          break;
        case "projection":
          // the scenes kept stay: they're kept by yaw, and age out as new ones come
          if (this.init) this.init = { ...this.init, projection: msg.projection };
          break;
        case "bakeTile":
          this.bakeTile(msg);
          break;
        case "bakeObjects": {
          const t0 = performance.now();
          const { slice } = msg;
          const grid = new TerrainGrid(slice.width, slice.height, { ...slice.layers, micro: slice.micro ?? null });
          const objects = this.init?.objects;
          if (!objects) throw new Error("bakeObjects needs a world with objects");
          const voxel = objectVoxelScale(this.init?.renderScale ?? 1);
          const yaw = this.yaw();
          const built = buildObjects(msg.instances, {
            catalog: objects.catalog,
            rampIds: new Map(objects.rampIds),
            ...(objects.rampColors ? { rampColors: objects.rampColors } : {}),
            voxel,
            voxelMeters: voxel.h * objects.metersPerCell,
            heightStretch: objects.heightStretch,
            variants: objects.variants,
            heightAt: (x, y) => grid.surfaceHeightAt(x - slice.x0, y - slice.y0),
            texels: true,
            ...(yaw ? { yaw } : {}),
          });
          const scene = { meshes: [built.merged, built.lines], batches: built.batches };
          const meshMs = performance.now() - t0;
          const res = this.baker.bake(scene, msg.rotation, "all", { shadows: true, ...this.projection() });
          this.baker.releaseScene(scene);
          this.reply(msg.id, res, meshMs, built.merged.vertexCount, built.failures);
          break;
        }
        case "bakeArea":
          this.bakeArea(msg);
          break;
        case "bakeLone":
          this.bakeLone(msg);
          break;
        case "meshLive":
          this.meshLive(msg);
          break;
        case "bakeSprite": {
          const t0 = performance.now();
          const mesh = buildBoxesMesh(msg.boxes);
          const meshMs = performance.now() - t0;
          const res = this.baker.bake(mesh, msg.rotation, "all", { shadows: true, ...(msg.projection ? { projection: msg.projection } : this.projection()), ...(msg.sun ? { sun: msg.sun } : {}) });
          this.baker.releaseScene(mesh);
          this.reply(msg.id, res, meshMs, mesh.vertexCount);
          break;
        }
      }
    } catch (e) {
      const where = msg.type === "bakeTile" ? `bake of tile ${msg.tx},${msg.ty} (rotation ${msg.rotation}) failed: ` : `${msg.type} failed: `;
      this.post({ type: "error", id: "id" in msg ? msg.id : undefined, message: where + String(e) });
    }
  }

  private bakeTile(msg: BakeTileMessage): void {
    const init = this.init;
    if (!init) throw new Error("bake host not initialised");
    const s = init.tileSize;
    const owned = { x0: msg.tx * s, y0: msg.ty * s, x1: (msg.tx + 1) * s, y1: (msg.ty + 1) * s };
    const { slice } = msg;
    // its own projection (a tile baked ahead for another, D-207), or the view's; its scene kept by the yaw it's voxelised at
    const projection = msg.projection ?? init.projection;
    const yaw = projection?.yaw ?? 0;
    const key = `${yaw}|${msg.tx},${msg.ty}`;
    const t0 = performance.now();
    // the ground alone is quick: no objects, and nothing kept (the whole tile's scene has them)
    const held = msg.ground ? undefined : Object.values(this.scenes).find((lane) => lane.has(key));
    let scene = held?.get(key);
    const edits = `${msg.removed?.join(",") ?? ""}|${msg.cells ?? ""}`;
    if (scene && this.sceneEdits.get(scene) !== edits) {
      // objects taken out or put back, or the terrain edited, since it was meshed (D-124, D-147): meshed again
      this.baker.releaseScene(scene);
      held!.delete(key);
      scene = undefined;
    }
    if (!scene) {
      scene = this.buildScene(init, slice, owned, msg.ground ? null : (msg.removed ?? []), yaw);
      if (!msg.ground) {
        const lane = msg.projection ? this.scenes.ahead : this.scenes.view;
        const out = sceneOut([...lane.keys()], key, init.meshScenes ?? BakeHost.MESH_CACHE, !!msg.projection);
        if (out !== undefined) {
          this.baker.releaseScene(lane.get(out)!);
          lane.delete(out);
        }
        lane.set(key, scene);
        this.sceneEdits.set(scene, edits);
      }
    }
    const meshMs = performance.now() - t0;
    // ponytail: a bare variant whose scene left the cache meshes the tile again; bake both together if that shows
    const objects = msg.bare ? this.sceneObjects.get(scene) : undefined;
    const cut = msg.cut && !msg.bare && !msg.ground ? this.cutMask(init, msg.cut) : null;
    const res = this.baker.bake(scene, msg.rotation, owned, { shadows: true, ...(projection ? { projection } : {}), ...(objects ? { hide: new Set(objects) } : {}), ...(cut ? { cut } : {}) });
    // painted-over hero landmarks go on after every bake, so they survive re-bakes (not on bare tiles: no landmarks there);
    // in another projection, resampled from the 2:1 view they are painted for (D-196)
    if (res?.image && init.heroes?.length && !msg.bare && !msg.ground) {
      if (projection && !sameProjection(projection, ISO_PROJECTION)) applyHeroPaintReprojected(res.image, msg.rotation, init.heroes, projection);
      else applyHeroPaint(res.image, msg.rotation, init.heroes);
    }
    const vertices =
      scene.meshes.reduce((n, m) => n + m.vertexCount, 0) +
      scene.batches.reduce((n, b) => n + (b.mesh.vertexCount * b.offsets.length) / 3, 0) +
      (scene.fields ?? []).reduce((n, f) => n + f.width * f.height * f.k * f.k * 18, 0);
    // every bake of the tile (each rotation) reports its failed models: such a tile isn't kept in the persistent cache
    if (msg.ground) this.baker.releaseScene(scene);
    this.reply(msg.id, res, meshMs, vertices, this.sceneFailures.get(scene));
  }

  /**
   * The heights (render steps) objects are cut at (D-159), by the cell that
   * owns them (their anchor's), over the anchors' bounds: a big building
   * anchored outside the slice reaches into it too.
   */
  private cutMask(init: InitMessage, cut: string): { x0: number; y0: number; w: number; h: number; heights: Float32Array } | null {
    const instances = init.objects?.instances;
    if (!instances) return null;
    const s = init.renderScale ?? 1;
    const list: [number, number, number][] = [];
    for (const part of cut.split(",")) {
      const [i, h] = part.split(":").map(Number) as [number, number];
      const o = instances[i];
      if (o) list.push([Math.floor(o.x), Math.floor(o.y), h * s]);
    }
    if (!list.length) return null;
    const x0 = Math.min(...list.map((l) => l[0]));
    const y0 = Math.min(...list.map((l) => l[1]));
    const w = Math.max(...list.map((l) => l[0])) - x0 + 1;
    const h = Math.max(...list.map((l) => l[1])) - y0 + 1;
    const heights = new Float32Array(w * h);
    for (const [x, y, c] of list) {
      // several objects of a cell: the lowest cut
      const k = (y - y0) * w + (x - x0);
      heights[k] = heights[k] ? Math.min(heights[k]!, c) : Math.max(1e-3, c);
    }
    return { x0, y0, w, h, heights };
  }

  /** A tile's scene for the live view (`MeshLiveMessage`): what its bake owns of it, packed, sent back. */
  private meshLive(msg: MeshLiveMessage): void {
    const init = this.init;
    if (!init) throw new Error("bake host not initialised");
    const t0 = performance.now();
    const s = init.tileSize;
    const owned = { x0: msg.tx * s, y0: msg.ty * s, x1: (msg.tx + 1) * s, y1: (msg.ty + 1) * s };
    const built = this.buildScene(init, msg.slice, owned, msg.removed ?? []);
    // the field (micro-terrain) is the slice's whole: the live frame draws only its owned cells of it
    const faces: NonNullable<BakeScene["faces"]> = [];
    const scene: BakeScene = { meshes: [], batches: [], faces, fields: built.fields ?? [] };
    for (const m of built.meshes) {
      const own = ownedPart(m, owned);
      if (!own) continue;
      if (own.primitive === "lines") {
        scene.meshes.push(own);
        continue;
      }
      const packed = packFaces(own);
      if (packed.faces) faces.push(packed.faces);
      if (packed.rest) scene.meshes.push(packed.rest);
    }
    for (const b of built.batches) {
      const own = ownedInstances(b, owned);
      if (own) scene.batches.push(own);
    }
    const failures = this.sceneFailures.get(built);
    // the records are new: sent, not copied (the rest is copied: a batch's mesh may be a model's, kept here)
    this.post({ type: "meshed", id: msg.id, scene, meshMs: performance.now() - t0, ...(failures?.length ? { failures } : {}) }, faces.map((f) => f.data));
  }

  /** A slice's scene, in render units: its terrain, and its placed objects but those removed (none: no objects). */
  private buildScene(
    init: InitMessage,
    slice: TerrainSlice,
    owned: { x0: number; y0: number; x1: number; y1: number },
    removed: readonly number[] | null,
    yaw = this.yaw(),
  ): BakeScene {
    const grid = new TerrainGrid(slice.width, slice.height, { ...slice.layers, micro: slice.micro ?? null });
    const world = { width: init.worldWidth, height: init.worldHeight };
    let scene: BakeScene;
    if (grid.micro) {
      // micro-terrain: the GPU builds the geometry from height textures
      const field = buildTerrainField(grid, { offset: [slice.x0, slice.y0], world, floor: init.floor, shores: init.shores });
      scene = { meshes: [], batches: [], fields: [field] };
    } else {
      const terrain = buildTerrainMesh(grid, { x0: 0, y0: 0, x1: slice.width, y1: slice.height }, { floor: init.floor, offset: [slice.x0, slice.y0], world });
      scene = { meshes: [terrain], batches: [] };
    }
    if (init.objects && removed) {
      const objects = this.objectsFor(init.objects, slice, grid, init.renderScale ?? 1, owned, new Set(removed), yaw);
      scene.meshes.push(objects.merged, objects.lines);
      scene.batches.push(...objects.batches);
      this.sceneObjects.set(scene, [objects.merged, objects.lines]);
      if (objects.failures.length) this.sceneFailures.set(scene, objects.failures);
    }
    const s = init.renderScale ?? 1;
    if (s !== 1) {
      for (const m of scene.meshes) scaleMesh(m, s);
      for (const b of scene.batches) {
        scaleMesh(b.mesh, s);
        for (let i = 0; i < b.offsets.length; i++) b.offsets[i]! *= s;
      }
    }
    return scene;
  }

  /** Objects on their own (D-162): built as a tile builds them, in render units, baked with nothing else and let go. */
  private bakeLone(msg: BakeLoneMessage): void {
    const init = this.init;
    if (!init?.objects) throw new Error("bakeLone needs a world with objects");
    const t0 = performance.now();
    const { slice } = msg;
    const grid = new TerrainGrid(slice.width, slice.height, { ...slice.layers, micro: slice.micro ?? null });
    const objects = init.objects;
    const rs = init.renderScale ?? 1;
    const voxel = objectVoxelScale(rs);
    const yaw = this.yaw();
    const built = buildObjects(
      msg.objects.flatMap((i) => objects.instances[i] ?? []),
      {
        catalog: objects.catalog,
        rampIds: new Map(objects.rampIds),
            ...(objects.rampColors ? { rampColors: objects.rampColors } : {}),
        voxel,
        voxelMeters: voxel.h * objects.metersPerCell,
        heightStretch: objects.heightStretch,
        variants: objects.variants,
        heightAt: (x, y) => grid.surfaceHeightAt(x - slice.x0, y - slice.y0),
        texels: true,
        ...(yaw ? { yaw } : {}),
      },
    );
    const scene: BakeScene = { meshes: [built.merged, built.lines], batches: built.batches };
    if (rs !== 1) {
      for (const m of scene.meshes) scaleMesh(m, rs);
      for (const b of scene.batches) {
        scaleMesh(b.mesh, rs);
        for (let i = 0; i < b.offsets.length; i++) b.offsets[i]! *= rs;
      }
    }
    const meshMs = performance.now() - t0;
    const res = this.baker.bake(scene, msg.rotation, "all", { shadows: true, ...this.projection() });
    this.baker.releaseScene(scene);
    this.reply(msg.id, res, meshMs, built.merged.vertexCount, built.failures);
  }

  /** The view's projection (D-195) as bake options: none for the 2:1 view. */
  private projection(): { projection?: Projection } {
    const p = this.init?.projection;
    return p ? { projection: p } : {};
  }

  /** The current view's yaw in degrees (0 when unturned, D-205 Phase 2). */
  private yaw(): number {
    return this.init?.projection?.yaw ?? 0;
  }

  /** A rectangle in another projection (D-155): meshed, baked once in rotation 0 and let go. */
  private bakeArea(msg: BakeAreaMessage): void {
    const init = this.init;
    if (!init) throw new Error("bake host not initialised");
    const t0 = performance.now();
    const scene = this.buildScene(init, msg.slice, msg.owned, msg.removed ?? [], msg.projection.yaw ?? 0);
    const meshMs = performance.now() - t0;
    const res = this.baker.bake(scene, 0, msg.owned, { shadows: msg.shadows, projection: msg.projection, ...(msg.sun ? { sun: msg.sun } : {}) });
    this.baker.releaseScene(scene);
    this.reply(msg.id, res, meshMs, scene.meshes.reduce((n, m) => n + m.vertexCount, 0), this.sceneFailures.get(scene));
  }

  /**
   * Objects whose base point lies in the slice (or whose big footprint reaches
   * into it), but those removed (D-124), built in world units, plus the
   * decorative scatter (M3) of the tile's cells and a two-cell ring around them
   * (enough for anything that leans into the tile). A removed object's cells
   * still keep the scatter off, so the scatter is the same in every tile.
   */
  private objectsFor(
    objects: WorldObjects,
    slice: TerrainSlice,
    grid: TerrainGrid,
    renderScale: number,
    owned: { x0: number; y0: number; x1: number; y1: number },
    removed: ReadonlySet<number>,
    yaw = 0,
  ) {
    const sx1 = slice.x0 + slice.width;
    const sy1 = slice.y0 + slice.height;
    const placed: ObjectInstance[] = [];
    const standing: ObjectInstance[] = [];
    objects.instances.forEach((o, i) => {
      if (!objectInSlice(o, slice.x0, slice.y0, sx1, sy1)) return;
      placed.push(o);
      if (!removed.has(i)) standing.push(o);
    });
    let instances = standing;
    if (objects.scatter && objects.scatter.density > 0) {
      const origin: [number, number] = [slice.x0, slice.y0];
      const occupied = occupiedCells(placed, origin, slice.width, slice.height);
      const ring = 2;
      const rect = {
        x0: owned.x0 - ring - slice.x0,
        y0: owned.y0 - ring - slice.y0,
        x1: owned.x1 + ring - slice.x0,
        y1: owned.y1 + ring - slice.y0,
      };
      instances = standing.concat(scatterInstances(grid, origin, rect, objects.scatter, occupied));
    }
    const voxel = objectVoxelScale(renderScale);
    return buildObjects(instances, {
      catalog: objects.catalog,
      rampIds: new Map(objects.rampIds),
            ...(objects.rampColors ? { rampColors: objects.rampColors } : {}),
      voxel,
      voxelMeters: voxel.h * objects.metersPerCell,
      heightStretch: objects.heightStretch,
      variants: objects.variants,
      heightAt: (x, y) => grid.surfaceHeightAt(x - slice.x0, y - slice.y0), // clamps to the slice
      texels: true, // a facade of windows is one face, its colours texels (about a tenth of the vertices)
      ...(yaw ? { yaw } : {}),
    });
  }

  private reply(id: number, res: ReturnType<Baker["bake"]>, meshMs: number, vertices: number, failures: ModelFailure[] = []): void {
    const stats = {
      meshMs,
      bakeMs: res?.timings.totalMs ?? 0,
      vertices,
      shadowMapSize: res?.timings.shadowMapSize ?? ([0, 0] as [number, number]),
    };
    const failed = failures.length ? { failures } : {};
    if (!res) {
      this.post({ type: "baked", id, image: null, stats, ...failed });
      return;
    }
    this.post({ type: "baked", id, image: res.image, stats, ...failed }, [res.image.pixels.buffer]);
  }
}
