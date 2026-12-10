# pixelworld as a library (proposal, for discussion)

**Status:** a draft for the M4 pass, its first steps built: the engine is out of the app (§7, as built), generators come from a public registry that plugins add to (§8), and the npm package `pixelworld` is published, with the city packs (§3.5, [npm.md](npm.md)). pixelworld is fully open source. This document proposes how it becomes a set of published packages that other projects can use:
- as a **world and asset generator**: real places in, pixel-art worlds, tiles, sprites and models out;
- as an **engine** to build games and other interaction modes on.

M4's gameplay (the car, the plane, building mode) would be built on that public API, as its first users.

## 1. Who would use it

| User | Wants | Uses |
|---|---|---|
| **World makers** | a pixel-art map of their city or region | a region spec and the pipeline CLI; a style pack; publish the package |
| **Game developers (web)** | a world to play in: driving, flying, exploring, city building, a map viewer | the engine: a world view in their page, their own controls, entities and rules |
| **Game developers (other engines)** | tiles, sprites and models for Godot, Unity, Phaser and the like | an export CLI: tile atlases, sprite sheets, voxel models, the world's data as JSON |
| **Artists and modders** | their own look, buildings and landmarks | style packs, generators, landmark depictions, paint-overs |
| **Data contributors** | their city's open data in the map | source adapters and facts sources (like DataSF's assessor roll) |

## 2. What exists today

- **TypeScript packages:** `grid`, `world-format`, `style`, `generators`, `bake`, `runtime`, `engine` and `sim` are already separate. They are private, export TypeScript source, and have no build step; the npm package `pixelworld` bundles them (§3.5, [npm.md](npm.md)).
- **The web app:** until the engine extraction (§7), `apps/web/src/main.ts` (about 940 lines) held the engine's assembly and the reference app's behaviour together:
  - world loading and level switching
  - the tile cache
  - the rover and its keys
  - the HUD and the layer panel
  - traffic and fog setup
  - the frame loop
  - the debug API

  It is now a client of `@pixelworlds/engine` (about 430 lines: URL parameters, HUD, layer panel, levels, debug API).
- **The pipeline (Python):** one package with a CLI (`pixelworld build|routes|heroes|serve|plugins`) and a Python API (`pixelworld_pipeline.build(spec)`). Region specs select sources by name.
  - **Sources:** every external data source has a role (terrain, land cover, features, facts, canopy, heights, importance) and is chosen by name in the spec (`sources:`). Installed packages add sources through the `pixelworld.sources` entry points ([plugins.md](plugins.md)).
  - **City sources:** DataSF, PLUTO, APUR, PLATEAU and the IGN and GSI terrain sources are built in (D-110); they were city packs before.
  - **Still built in:** the stages. Overture, the canopy map, lidar and Wikidata are sources like the rest, which a spec can swap (D-110).
- **Generator plugins (TypeScript):** the generator registry is public, and plugins add generators to it, in the bake worker and on the main thread (§8, [plugins.md](plugins.md) §9). San Francisco's facades, towers and Chinatown are the city pack's browser half, the package `@pixelworlds/city-sf` in `packages/city-sf`.
- **Contracts:** the world format is specified in prose (docs/world-format.md) with codecs on both sides; style packs are JSON checked against a JSON Schema (`packages/style/schema/`, D-075).
- **Licences:** MIT OR Apache-2.0 for the code, CC BY 4.0 for the style packs, ODbL for the world packages (§6, D2).

## 3. Target shape

### 3.1 Packages

| Package | Contents | Today |
|---|---|---|
| `@pixelworlds/format` | the world package spec (manifest, chunks, objects, routes, optional layers); codecs; JSON Schemas; version policy | `world-format` |
| `@pixelworlds/grid` | projections (2:1 and the higher 4:3, D-195), rotations, cells, heights | `grid` |
| `@pixelworlds/style` | the style pack schema, loader, palettes, night and atmosphere | `style` |
| `@pixelworlds/generators` | the voxel model API, the generator registry and plugin API, built-in generators (terrain, trees, buildings, landmarks, vehicles) | `generators` |
| `@pixelworlds/bake` | the WebGL2 tile and sprite baker (worker) | `bake` |
| `@pixelworlds/engine` | world view: streaming, camera, compositor, layers, entities, controllers, queries | `engine` (built, §7) over `runtime` |
| `@pixelworlds/traffic` | ambient traffic as a layer plugin (deterministic sim) | `sim`, with its layer (`trafficLayer`, §7) |
| `@pixelworlds/multiplayer` | optional: rooms on a WebSocket server, relayed (D-112) or run by the server at a fixed tick (D-113, D-114), a room client, prediction, other players smoothed into entities, serving a built game; demos in `src/demos/`; never imported by the engine (D-111) | `packages/multiplayer` (private until released) |
| `@pixelworlds/style-desert-southwest`, `@pixelworlds/style-bay-area` | style packs as data packages | `worlds/_styles/*` |
| `pixelworld-pipeline` (PyPI) | the pipeline: CLI and a Python API, stages, every built-in source (the city facts and terrain sources too), plugins | `pipeline/` |
| `@pixelworlds/city-sf` (npm) | San Francisco's city pack, browser half: its generators (facades, towers, Chinatown) as a plugin | `packages/city-sf` (§8) |
| `@pixelworlds/viewer` (app) | the reference viewer: rover, HUD, layer panel, level switching | `apps/web` |
| `@pixelworlds/editor` (app) | the warp editor | `apps/editor` |

D3 settled this as one npm package, `pixelworld`, with an entry point per browser package (`pixelworld/engine`, `pixelworld/traffic`, …), built (§3.5); style packs and city packs are separate packages.

### 3.2 The engine API, sketched

As built (§7); the names in the first sketch that changed are noted.

```ts
import { createWorldView } from "@pixelworlds/engine";
import { trafficLayer } from "@pixelworlds/sim";          // @pixelworlds/traffic once packaged
import bayArea from "@pixelworlds/style-bay-area";

const view = await createWorldView({
  canvas,
  worldUrl: "https://example.org/worlds/sf/",   // a world package (sketched as `world`)
  style: bayArea,
  layers: [trafficLayer({ density: 1 })],
});

await view.camera.lookAt({ lon: -122.4194, lat: 37.7749 });
view.camera.rotation = 1;                       // sketched as view.setRotation(1)
view.layers.enable("traffic", false);           // or view.layers.get("traffic")?.setEnabled(false)

// a game adds its own entities and controllers
const car = view.entities.add({ model: { group: "vehicle.car", seed: 7, size }, x: 120.5, y: 88.2 });
await view.controllers.use(myCarController(car)); // owns input; moves the car and the camera

// queries for gameplay
view.query.heightAt(x, y);         // drawn ground height
view.query.roadAt(x, y);           // class, width, connections, lanes
view.query.pick(screenX, screenY); // the ground and cell under the pointer
```

The engine owns streaming, baking, compositing and the frame loop. It owns no input, rules or UI.

### 3.3 Extension points

| Extension | Interface | Registered by | Examples today |
|---|---|---|---|
| **Source adapters** (pipeline) | **built for rasters:** a `RasterSource` of role `terrain` or `landcover` lists the GeoTIFFs for a box (or fills a grid itself); the pipeline reprojects, resamples and caches | Python entry points (`pixelworld.sources`), selected by `sources.dem.kind` and `sources.landcover.kind` ([plugins.md](plugins.md)) | built in: 3DEP (terrain), WorldCover (land cover). Overture, canopy, lidar and transit aren't adapters yet |
| **Facts sources** (pipeline) | **built:** `factory(region, options)`, then facts per building by projected point: year, storeys, units, use, class code, neighbourhood, roof | entry points (`pixelworld.sources`), selected by `sources.facts` | `datasf`, `pluto`, `apur`, `plateau`, built in |
| **3D city models** (pipeline) | footprints, heights and roof shapes from CityJSON or CityGML | entry points | none yet (M5's tier-1 regions) |
| **Stage hooks** (pipeline) | code run at named points of a build | entry points (`pixelworld.stages`), reserved | none yet |
| **Generators** | **built:** `(ctx) => VoxelModel` for a semantic group | `registerGenerators(record, { source })`, or a plugin (`definePlugin`) loaded with `createWorldView({ plugins })` in the bake worker and on the main thread ([plugins.md](plugins.md) §9); a style pack maps groups to them and names the plugins it needs | built in: buildings, landmarks, trees, vehicles; San Francisco's facades, towers and Chinatown in the city pack `@pixelworlds/city-sf` |
| **Style packs** | palette ramps, surfaces, materials, assets, night, atmosphere | JSON files checked against a JSON Schema (D-075), named by world manifests; `extends` for variants. Not yet published as data packages | desert-southwest, bay-area |
| **Package layers** | an optional file in the world package, written by its own pipeline command | format registry; pipeline command | `routes` (traffic) |
| **Runtime layers** | `update(dt)`, `sprites(view)`, an optional screen pass, enable/disable, `serialize()` | `view.layers.add(...)` | traffic, fog |
| **Entities** | a model (generator, seed, size) or boxes, baked per heading, depth-tested | `view.entities` | the rover, vehicles |
| **Controllers** (interaction modes) | input → entity and camera movement, using queries | `view.controllers.use(...)` | the rover (today); car, plane, builder (M4) |
| **Edits** | a delta layer over chunks and objects; affected tiles re-baked | `view.edits` | none yet (M4 building mode) |

### 3.4 The asset generation tool

A headless export, so the content works outside our engine:
- `pixelworld export tiles <world> --zoom 1,2,3 --rotations 0-3`: tile atlases with an index (positions and depth), and the palette as a LUT.
- `pixelworld export sprites --style bay-area --group vehicle.car --seeds 1-24 --headings 16`: sprite sheets.
- `pixelworld export models --group building.rowhouse.victorian --seeds 1-50 --format vox|gltf`: voxel models for other engines.
- `pixelworld export data <world>`: roads, routes, objects and heights as JSON or GeoJSON, for engines that build their own scenes.

Baking needs WebGL2. Headless export runs the same baker in headless Chromium, as `tools/hero-bake.mjs` already does for heroes, so the output is pixel-identical to the browser's.

### 3.5 Publishing

- **npm, as built:** one package, `pixelworld` (D3), in `packages/pixelworld`. How to use it: [npm.md](npm.md).
  - **Entry points:** `pixelworld/engine`, `/traffic` (`@pixelworlds/sim`), `/format` (`@pixelworlds/world-format`), `/grid`, `/style`, `/generators` and `/splats` (`@pixelworlds/engine/splats`, the weather's clouds, rain shafts, fog banks and dust walls drawn with pixelsplat, D-245). Each has ESM, declarations and source maps. `pixelworld/bake.worker.js` is exported for copying the worker, and `pixelworld/style-pack.v1.schema.json` for editors (D-075).
  - **Workspace and tarball:** the package's `src/` re-exports the private workspace packages, which stay TypeScript sources without a build. In the workspace its `exports` point at `src/`, so the dev flow is unchanged; `publishConfig.exports` points the packed manifest at `dist/` (pnpm applies it, so publishing is with pnpm).
  - **The build (tsup over esbuild):** one ESM build of all six entry points with code splitting, so entry points share their common code and module state (one generator registry); the private packages bundled in, so the package has no dependencies but pixelsplat, an optional peer of `pixelworld/splats` alone (left external, loaded on first use); their declarations bundled per entry point, with shared declaration chunks. Not minified: consumers' bundlers minify. tsup was chosen over Vite's library mode (which rewrites `new URL(…)` into an expression bundlers can't follow) and over `tsc` (no bundling, and the private packages would have to be published).
  - **The bake worker:** a second build, one self-contained file, `dist/bake.worker.js`, in the same directory as the engine's chunk. The engine creates it with a literal `new Worker(new URL("./bake.worker.js", import.meta.url), { type: "module" })`: the build rewrites only the source's `./bake.worker.ts`, and checks the literal survived. Its syntax and names are minified, not its whitespace: esbuild drops comments with whitespace, and a dynamic `import(url)` (plugins) needs `/* webpackIgnore: true */`, or webpack turns it into a context module of `dist/` (tried: a warning, an extra chunk, and a failing import); the build fails on a dynamic import without it. Vite (dev and build), webpack 5 and plain ESM resolve it without configuration. Browsers start workers only from the page's origin, so for a CDN or other setups `createWorldView({ workerUrl })` loads it from elsewhere (a copy, or a `blob:` URL that imports it).
  - **Side effects:** only the worker's (`"sideEffects"`), so subpaths tree-shake.
  - **Sizes** (`pnpm package:size`, size-limit; gzipped, as a consumer bundles it): `createWorldView` 75 KB, with traffic 84 KB, all six entry points 96 KB (D3 estimated 89 KB; it grew with D-072, D-073 and D-075); `parseManifest` and `decodeChunk` 3 KB; `project` from `pixelworld/grid` 0.2 KB. The worker, as a bundler minifies it, is 129 KB, 46 KB gzipped (D3: 145 KB); as shipped, 196 KB, 61 KB gzipped. The tarball is about 600 KB, 2.2 MB unpacked, most of it source maps.
  - **Checks:** `pnpm package:check` (the tarball's files, manifest, exports, the worker literal, licences and size budgets), `pnpm package:size` (size-limit budgets) and `pnpm package:consumers` (Vite dev and build, webpack 5, plain ESM and a CDN, each from the tarball in headless Chromium, checking the worker baked). CI runs all three on every push.
  - **Versions:** changesets, for `pixelworld` only (the private packages aren't versioned). Releases are made by hand with `pnpm publish` ([npm.md §9](npm.md#9-releases)); CI holds no tokens.
- **PyPI:** one distribution, `pixelworld-pipeline`, the city packs' sources included (D-110); extras for heavy sources (`[lidar]`, `[cityjson]`) may come. It builds with `uv build` and is released by hand ([npm.md §9](npm.md#9-releases)); extras and a release job are later work.
- **The world format:** versioned on its own. The manifest carries the format version; readers accept older minor versions; conformance tests run both codecs over the same files.
- **Prebuilt worlds:** the San Francisco and Southwest packages as data releases (ODbL), with their attribution manifests.
- **Docs:**
  - an API reference (TypeDoc, pdoc). Built for the npm package: `pnpm docs:api` writes TypeDoc's reference of the six entry points to `docs/api/` (git-ignored);
  - guides: "Build your city", "Write a generator", "Make a style pack", "Embed in a game", "Export for Godot";
  - runnable examples: a minimal viewer, a driving demo, a sandbox builder, a static map export.

### 3.6 Licences (fully open source)

| What | Proposed licence | Why |
|---|---|---|
| Code (TypeScript, Python) | Apache-2.0 (or MIT) | permissive; Apache adds a patent grant |
| Style packs, palettes, paint-overs | CC-BY-4.0 (or CC0) | art assets; attribution |
| World packages | ODbL 1.0 | they are derived databases of OSM and Overture (data-sources.md §6); other inputs are compatible (public domain, CC-BY, PDDL) |
| Images rendered from worlds | "produced works" under the ODbL: attribution only | renders, screenshots and exported tiles credit the sources |

## 4. The refactors this needs

1. **Engine out of the app (done, §7):** split `apps/web/main.ts` into `createWorldView` (engine) and the viewer app (rover, HUD, keys, panel, URL parameters). The `__pixelworld` debug API stays in the app, built on the engine's public API.
2. **Layer interface (done):** traffic and fog become plugins implementing it. The layer panel lists whatever layers a view has.
3. **Controller interface (done):** the rover becomes the first controller. Queries (`heightAt`, `roadAt`, `pick`) become public.
4. **Entities (done for the rover):** today's sprite paths (the rover, vehicles) unify into one entity API that bakes models per heading. Traffic still bakes its own vehicle sprites, in one rotation for all four (§7).
5. **Generator registry (done, §8):** made public (`registerGenerators`, `listGenerators`, plugins). San Francisco's facades, towers and Chinatown moved to the city pack's plugin package, `@pixelworlds/city-sf`.
6. **Style schema:** a JSON Schema for style packs, and validation with useful errors. Packs become data packages.
   - **Done (D-075):** the schema (versioned, exported for editors), validation with paths and "did you mean", generator names checked when a view starts, `extends`.
   - **Not yet:** packs as data packages.
7. **Pipeline plugins:** source and facts adapters behind entry points. DataSF moves out as a plugin. A Python API (`pixelworld.build(spec)`) sits beside the CLI.
   - **Done:** the registry, facts sources, terrain and land-cover sources, DataSF as a city pack (merged back into the pipeline in D-110), and `pixelworld_pipeline.build(spec)` ([plugins.md](plugins.md)).
   - **Not yet:** Overture, canopy, lidar and transit as adapters; 3D city models; stage hooks.
8. **Builds and releases:** package builds, `exports`, changesets, and CI release jobs for npm and PyPI.
   - **Done for npm (§3.5):** the `pixelworld` package and the city packs, their builds, `exports`, changesets, a CI job that builds, packs and checks them on every push, and a release workflow that publishes them through npm trusted publishing (D-105).
   - **Not yet:** the style packs as packages, PyPI extras and a PyPI job.
9. **Export CLI:** generalized from the hero bake tool.
10. **Docs and examples:** the guides above, and an examples workspace that uses only the published packages.

## 5. M4, reframed

M4's features are built as controllers and plugins on the public API, which proves it:
- **The car controller:** on the road network and slopes, with collisions against occupied cells and traffic. It joins the traffic simulation's routes at junctions.
- **The plane controller:** on the flying level, with a drop shadow and terrain collision. Take-off and landing move between levels.
- **Occlusion silhouettes** for any entity a controller follows.
- **Building mode:** a controller plus the edits delta layer, with local re-bake.
- **Water palette cycling.**

**Built (M4, step 2):** the car and plane controllers, take-off and landing without a reload, and occlusion silhouettes, in the example game `apps/game` (§7.10, D-070). Joining traffic's routes at junctions is left: the car drives free on the drawn roads.

**New exit criteria:**
- **An example game outside this repo's apps,** using only published packages, runs the Vegas → Hoover Dam → Grand Canyon drive and a canyon flight at 60 fps on desktop.
- **The export CLI** produces a tile atlas and a vehicle sprite sheet that load in a minimal Godot or Phaser example.

## 6. Decisions

- **D1, the primary consumer, decided: the engine first.** M4 is an example client of the engine: a game with flying and driving, built only on the public API. The export CLI follows.
- **D2, licences, decided:**
  - **Code:** MIT OR Apache-2.0, as Rust and Bevy do. Users pick either. Contributors grant both, including Apache's patent licence, which ends for anyone who sues over patents in the work.
  - **Style packs and art:** CC-BY-4.0.
  - **World packages:** ODbL 1.0.
- **D3, packaging, decided:**
  - **npm:** one package, `pixelworld`, with subpath exports (`pixelworld/engine`, `pixelworld/format`, `pixelworld/generators`, `pixelworld/traffic`, …). Everything browser-side builds to about 260 KB of JavaScript (89 KB gzipped), with both style packs and every generator, plus a 145 KB bake worker.
  - **Content:** city packs and style packs ship as separate packages anyone can publish.
  - **npm names:** the package is the unscoped `pixelworld`. The `@pixelworlds` organization holds the city packs published from this repository (`@pixelworlds/city-sf`) and scopes the workspace's private packages (`@pixelworlds/engine`, `@pixelworlds/sim` and the rest), which are never published under those names. `@pixelworld` was taken.
  - **PyPI:** `pixelworld-pipeline`, matching its import name `pixelworld_pipeline`; `pixelworlds` is an unrelated project.
  - **Before 1.0:** check the project name against the game *Pixel Worlds* for trademarks.
- **D4, region-specific code, decided: plugins.** San Francisco's facades, towers, Chinatown and DataSF become the first city pack, the template for others. Built: DataSF (D-068) and the generators (D-071).
- **D5, the renderer, decided: our compositor; WebGPU later.** Other engines are served by the export path.
  - **A Rust renderer:** not now.
    - **Where tile time goes:** in the software benchmark, most of a walking-level tile's bake time is CPU mesh building in JavaScript (voxel models, greedy meshing, building assembly), not GPU work. A Rust renderer wouldn't speed that up; Rust compiled to WebAssembly for those CPU paths would.
    - **Order:**
      1. Measure on real GPUs (`pnpm bench`).
      2. Spread meshing over more workers.
      3. If it still dominates, move meshing and generators into a Rust crate compiled to WebAssembly behind the same TypeScript API.
    - **A native Rust renderer** (wgpu, Bevy or Godot plugins) can come later, reading the same world format.
- **D6, prebuilt worlds, decided: wait until the world format is declared stable (1.0).**

## 7. As built: the engine (M4, step 1)

The engine is out of the app (refactors 1–4 of §4). `apps/web` is now a client of it, and `examples/minimal-viewer` (about 45 lines of app code) uses nothing else. Frames are pixel-identical to before: the e2e goldens are unchanged, and the benchmark's driving case bakes the same 17 tiles from the same chunks into the same tile memory, in the same time within its noise.

### 7.1 Packages

- **`@pixelworlds/engine`** (`packages/engine`, one index, `src/index.ts`): `createWorldView`, `roverController`, `fogLayer`, `steamLayer`, `glowLayer`, `weatherLayer`, `listenTo`, `Minimap` and the types. It is built on `@pixelworlds/runtime` (chunk store, bake service and worker, tile cache, compositor, camera, fog fields), which stays internal: nothing in the engine's public types needs a runtime import.
- **`@pixelworlds/sim`**: the traffic simulation and its layer, `trafficLayer`. It imports the engine's types only, so the engine knows nothing of traffic. It becomes `pixelworld/traffic` when packaged.
- **`apps/web`**: the reference viewer.
- **`examples/minimal-viewer`**: `pnpm example:minimal` (port 5180).

### 7.2 The view

```ts
createWorldView(opts: WorldViewOptions): Promise<WorldView>

interface WorldViewOptions {
  canvas: HTMLCanvasElement;
  worldUrl: string;                                   // a world package
  style: object | ((id: string) => object | Promise<object>); // a pack, or a resolver for the id the manifest names
  size?: { width: number; height: number };           // device px; default: follow the canvas on the page
  renderScale?: number;                               // default the package's
  cache?: boolean | TileStore;                        // IndexedDB by default
  startTiles?: boolean | string | URL;               // the first view baked ahead (tools/prebake.mjs): true for start-tiles.bin in the package; default none
  tiles?: string | URL;                              // optional remote pre-baked tile CDN base URL (`<world>/<prefixHash>/index.json` + `start.pxst` / `*.pxbt`, D-210)
  objects?: boolean; scatter?: boolean; heroes?: boolean;
  chunkBudgetMB?: number;                             // decoded terrain kept at most, least recently used let go (D-120); default unlimited
  palette?: "day" | "night";
  projection?: Projection;                            // ISO_PROJECTION (2:1, default) or STEEP_PROJECTION (4:3, a higher camera, D-195), or one turned by a yaw (D-205); setProjection changes it
  camera?: { x?: number; y?: number; h?: number; rotation?: number; zoom?: number | "auto" };
  layers?: Layer[];
  controller?: Controller;
  recordBakes?: boolean;                              // tile timings for the bench
  onError?: (message: string) => void;
  bakeWorkers?: number;                               // default the cores less one, at most 4
  workerUrl?: string | URL;                           // the bake worker from elsewhere (§3.5); default beside the engine
  plugins?: PluginDescriptor[] | ((names: string[]) => PluginDescriptor[]); // generator plugins (§8)
  replace?: WorldView;                                // take over from a view on the same canvas (M4, §7.9)
  lookAhead?: number;                                 // seconds of camera motion to bake ahead of (1.5; 0 off)
}

interface WorldView {
  canvas; world: WorldInfo; camera: ViewCamera; query: WorldQuery;
  entities: EntityList; layers: LayerRegistry; controllers: ControllerHost; pixelRatio: number;
  palette: "day" | "night"; hasNight: boolean;
  depthOfField: { focus?: { x, y } | { area: [x0, y0, x1, y1] }; range?; falloff?; blur? } | null; // a row (tilt-shift) or an area in focus, the rest blurred (D-224)
  cellDecal: { toWorld(x, y); w; h; cells: Uint8Array; heights: Float32Array; grid?: [r, g, b, a] } | null; // a board's cells and grid painted into the world (D-233)
  drawnAt(x, y): { x, y, h } | null;                               // the place of what the last frame drew under a canvas point (CSS px)
  ready(): Promise<void>; invalidate(): void; resize(width, height): void;
  started: boolean; time: number; paused: boolean; timeScale: number; // game time (D-073)
  isDrawn(x, y): boolean; prefetch(x, y, radius? | { radius?, projection?, zoom?, rotations?, signal? }): Promise<void>; // baking ahead (D-073), for another projection too (D-207)
  stats(): ViewStats; tileBakes(): TileBake[]; timeFrames(n): number;
  bakeObject(id): Promise<((BakedImage & { rotation }) | null)[]>; // the hero tool's bake
  bakeTopDown(x0, y0, x1, y1, { px?, tilt?, shadows?, angle? }?): Promise<TopDownImage | null>; // a rectangle from above, north up (D-155), or turned `angle`° about its middle and drawn along it (D-205): RGBA in the day palette, and the baked indices
  setProjection(p: Projection | "iso" | "steep"): void;            // lay the world out another way from now on: another yaw (D-205)
  live: { yaw: number; pitch?: number } | null;                    // drawn live at any yaw (and pitch), not from baked tiles (D-243)
  turn(±1, { duration? }?): Promise<void>;                         // a quarter turn, drawn live on the way (D-243)
  onFrame(listener: (e: FrameEvent) => void): () => void;          // FrameEvent: the FrameClock, now, drawn
  serialize(): ViewState; restore(state: ViewState): void;         // camera, every layer's state, the controller's
  destroy(): void;
}

interface FrameClock { dt; realDt; time; started; paused }  // what controllers, layers and onFrame get

interface ViewCamera {
  x; y; h;                       // focus, cells and steps
  rotation: Rotation; zoom: number; autoZoom: boolean; internalWidth; internalHeight;
  readonly projection: Projection; // how the view lays the world out (D-195)
  setFocus(x, y, h): void;
  lookAt({ x, y, h? } | { lon, lat, h? }): Promise<boolean>;
  pan(dx, dy): void; rotate(±1): void; screenDirToGrid(dx, dy): [number, number];
  project(x, y, h?): { x, y, onScreen } | null;  // world → canvas CSS px, the inverse of query.pick (D-073)
}
```

- **Start-up:** load the package, style and bake worker; size the canvas; put the camera on the world's start; attach the controller (the rover puts the camera on itself); apply `camera` (a missing coordinate keeps where the controller put it); initialize the layers in order; then start the loop. No frame is drawn before the view is set up, so no tile is baked in the wrong place.
- **The loop** is the app's, unchanged: controller update, entity sprite requests, layer updates, tiles wanted, and a redraw only when something changed. It runs from the start, before `ready()`. `ready()` resolves once a frame is drawn with every visible tile and sprite and nothing in or around the view is left to bake (tiles baked ahead aren't waited for).
- **Game time (D-073):** the `dt` controllers, layers and `onFrame` listeners get is game seconds: the wall-clock time since the last frame (at most 0.1 s) × `timeScale`, and 0 until the view's first complete frame (`started`) and while it is `paused`. Their updates still run every frame, so a controller can keep the camera on something, and the `FrameClock` they get as well carries `realDt` (wall-clock), `time` (game seconds since the start), `started` and `paused`. A game that moves things by `dt` can't run ahead of the first frame, nor during a pause, and traffic, fog and entities stop with it; a game that also waits for its whole first view awaits `ready()`.
- **Projections (D-195):** `projection` lays the view's world out; the default is `ISO_PROJECTION` (2:1 tiles, 30° down). `STEEP_PROJECTION` is a higher camera: 4:3 tiles, about 49° down, heights still 8 px a step, so a facade's window rows stay whole.
  - **Custom projections:** a `Projection` is three rows, `x`, `y` and `d` (screen x, screen y and depth), each over the rotated (u, v) and h. Its depth must grow toward the camera along every view ray. Its x and y numbers should be whole, or its tiles may show pinholes; `yawProjection`'s aren't, so it marks its projection (`yaw`) and the bake puts that one's points on a sixteenth of a pixel (D-205).
  - **Turned by a yaw (D-205):** `yawProjection(base, deg)` turns a projection about the vertical by any angle: the world is turned `deg` degrees (x toward y) before `base` lays it out, so a city whose streets run at an angle can be drawn along the screen's diagonals. Manhattan's grid runs 29° off the world's: `yawProjection(STEEP_PROJECTION, -29)` draws it as diamonds. It composes with the quarter turns, and its rows are rounded to 1/1024, so one angle always gives the same projection and the same cached tiles. The art pays for it: roofs and facades at an angle to the voxels come out jagged.
  - **Set at the start, or changed:** `createWorldView({ projection })` sets it, and `view.setProjection(p)` changes it: every tile and sprite bakes again in the new one, the camera's focus, quarter turn and zoom stay, and entities' headings are baked from the new yaw. `serialize` records it and `restore` sets it again. Read it from `camera.projection`; layers get it as `FrameInfo.projection`, and one that keeps sprites of its own bakes them again when it changes.
  - **What follows it:** the tiles, sprites, picking, the depth range, the see-through around a player, fog, steam and the minimap's outline of the view, in all four rotations. Its tiles are cached apart from the 2:1 view's.
  - **Painted-over hero landmarks** (D-053) are painted for the 2:1 view, and another projection resamples them (D-196). Each pixel of a tile gives its point in the world, and where the hero's 2:1 bake shows that same point, its paint there is taken. A surface the 2:1 view never saw stays unpainted, and a one-pixel detail on a surface the other view stretches may come out two pixels thick.
  - **Baked ahead for another projection (D-207):** `prefetch(x, y, { projection, zoom?, rotations?, signal? })` bakes, for later, the tiles a view centred there in that projection waits on (`ready`): those it would show at `zoom` (default the camera's) and the ring around them, in each of `rotations` (default the camera's), or with `radius` those within it. They go to the tile cache only, never onto the GPU or the screen, after everything the view itself wants (its visible tiles, look-ahead and other prefetches), before baking while idle, nearest first, each tile in every rotation asked before the next. A later `setProjection` to it finds them in the cache. The bake workers keep the meshes of tiles baked ahead apart from the view's (a few a worker, the first of a yaw), so the nearest stay meshed, and a tile there that bakes again once the view has turned (a cut, D-168) isn't meshed again. Aborting `signal` lets the request go (a tile under way still finishes and is kept); where tiles aren't kept (`cache: false`) it resolves at once, and once the view is in that projection it is an ordinary prefetch. A game that turns its view for a fight bakes the fight's view ahead while it's made, and aborts it when the fight starts:

    ```ts
    const ahead = new AbortController();
    void view.prefetch(mid.x, mid.y, { projection: yawProjection(STEEP_PROJECTION, -29), zoom: 3, rotations: [0, 1, 2, 3], signal: ahead.signal });
    // … later, the fight begins
    ahead.abort();
    view.setProjection(yawProjection(STEEP_PROJECTION, -29));
    ```
  - **What stays 2:1:** start tiles (`tools/prebake.mjs`) don't match another projection, so its first view bakes (unless baked ahead, as above); and the minimap still draws its map as a 2:1 diamond, unturned by a yaw.
  - **Cost:** the 4:3 view's tiles cover half again as many pixels for the same ground, so they bake longer and hold more GPU memory.
  - **The grid's own functions** take a projection as their last argument, 2:1 when it is left out: `project`, `projectView`, `unprojectAtHeight` and `unprojectView`. `projectionInverse` and `groundInverse` invert a projection (column-major, for shaders), `sumUV` gives how near the camera a point is over the ground from its screen position and depth (u + v unturned), and `tileAspect` gives a tile's height over its width. `cameraRay(p, r)` is the way to the camera along a view ray in grid space (a world cell across each way unturned, (1, 1); turned with a yaw) and the steps it rises over that, `rayRise(p)` those steps (2 in the 2:1 view, 3 in the higher one, at any yaw), and `projectionYaw(p)` how far a projection is turned. App code that calls them for a view should pass `camera.projection`.
- **Live turns (D-243):** `view.turn(±1, { duration? })` turns the view a quarter turn smoothly: the tiles in view are meshed once by the bake workers, drawn live through the turn (350 ms by default, eased), and the view settles on its new rotation's baked tiles as soon as they're there, then resolves. The landing doesn't jump: the live frame at 90° × r is the baked rotation r to within a few edge pixels. A turn asked for during one carries on from it; `duration: 0`, or a turn whose tiles aren't meshed within a quarter second (the first turn, or one after a long jump), turns at once, as `camera.rotate`. The rover turns so with Q/E given `roverController({ turn: ms })` (0, the default, at once; the web app's 350, `?turn=`).
  - **Free view:** `view.live = { yaw, pitch? }` draws live at any yaw (degrees from `camera.rotation` 0's, as `yawProjection` turns) and, with `pitch`, any angle down (30 is the 2:1 view's); null (the default) is the baked tiles of `camera.rotation` again. Set, the baked view stays until the tiles in view are meshed, then it's live (tiles panned into fill in as they're meshed); null again, the live frame stays until the baked tiles are there, so a camera brought back to `yaw` 90 × `camera.rotation` with no pitch lands without a jump (the web viewer's free camera, C, eases there). The app decides when, and pays for it: ~1–4 ms a frame on an M4 Pro (more tiles at lower zoom), and ~6 MB a meshed tile, at most 384 MB, the least recently drawn let go.
  - **What layers and entities see:** while live, `FrameInfo.rotation` is the nearest quarter turn (sprites keep their baked headings for it), `FrameInfo.projection` the view's own (so nothing bakes again), and `FrameInfo.project` places things where the live view draws them. Fog, steam, depth of field and the cell decal follow the live view.
  - **Not live yet:** painted-over hero landmarks (their geometry is drawn, not their paint), the cutaway around a player, and sprites at another pitch. Screen-anchored patterns (dithers) crawl while it turns. A live frame deeper than 256 steps from front to back clamps its depth.
- **Depth of field (D-224):** `view.depthOfField = { focus, range?, falloff?, blur? }` keeps what's in focus sharp and blurs the rest by how far it is over the ground: within `range` cells sharp (3), then over `falloff` more (6) to `blur` art pixels (3). `focus` is `{ x, y }`, the row across the view through a place: everything as far from the camera (tilt-shift); without it, the row through the camera's focus, which follows the camera. Or `{ area: [x0, y0, x1, y1] }`, an area of cells with all that stands on it (one point for a round focus). Null turns it off. `view.drawnAt(x, y)` finds what was clicked, roofs and units included, so a click can focus on it:

  ```ts
  canvas.addEventListener("click", (e) => {
    const at = view.drawnAt(e.offsetX, e.offsetY);
    if (at) view.depthOfField = { focus: { x: at.x, y: at.y } };
  });
  view.depthOfField = { focus: { area: [10, 20, 18, 28] }, range: 1 }; // cells 10–18 × 20–28 and what stands on them
  ```
- **Cells painted into the world (D-233):** `view.cellDecal = { toWorld, w, h, cells, heights, grid? }` tints a board's cells on whatever stands in them: the street, a wall, a roof. `toWorld(x, y)` is a board point's world place (`toWorld(board, { x, y })` from `pixelworld/boards`, turned boards included); `cells` holds 4 bytes a cell (row by row): its colour, then how strongly it tints, 0–127, or 128 more for stripes corner to corner (0 leaves it bare); `heights` 2 a cell, the lowest and highest a surface of it may stand (steps), so a taller building or a tree over the cell isn't painted. Cells painted otherwise get an outline where they meet, in the stronger's colour. `grid: [r, g, b, a]` (0–1) adds the lines between all cells, painted the same way, over the street, up walls and across roofs. Set it again when the cells change (it redraws the view); null turns it off.
- **World → canvas:** `camera.project(x, y, h?)` is where a place is drawn, in CSS pixels from the canvas's top-left (`(render px − the view's origin) × zoom / pixelRatio`), with `onScreen`; without a height, on the ground (null where it isn't loaded). `pick(project(…))` is the place again: HUD labels, off-screen arrows, click targets.
- **Baking ahead (D-073):** each frame wants the visible tiles nearest first, then the tiles a view `lookAhead` seconds along the camera's motion would show (its velocity, eased over a quarter second; faster than 30 cells/s is a jump, not motion), then `prefetch` requests, then the ring around the view. `prefetch(x, y, radius?)` bakes the tiles within a radius (cells), or those a view centred there would show, and resolves once they are baked in the current rotation (or when the view is destroyed). `isDrawn(x, y)` says whether the ground under a place is baked, `stats().tilesPending` how many wanted tiles aren't.
- **Nothing over the void:** a sprite isn't drawn where the ground under it isn't baked yet: entities skip themselves, and layers get `frame.isDrawn(x, y)` (traffic skips such vehicles, still baking their sprites). A sprite whose bake failed is left out instead of holding up `ready()`.
- **Redraws:** a change through the public API (camera, entities, layers, palette) redraws and makes `ready()` wait. Setting the focus to where it already is doesn't, so a controller that follows something every frame leaves the loop idle.
- **Tile cache (D-072):** baked tiles are kept in IndexedDB (`cache`, on by default, in the dev servers too), keyed by the package, the style pack, the bake code's identity and the plugins. The identity (`BAKE_CODE`) is a hash of the code that bakes: the baker and its shaders, the built-in generators and the bake pipeline, set by the npm build and, in the apps, by `tools/bake-code.mjs`'s Vite plugin. A plugin counts by its name, `version` and code (its generators' source and its module's). An edit to any of that bakes afresh after a reload; an edit elsewhere (camera, compositor, app) keeps the cache. A build without the identity keeps no tiles.
- **Failures (D-072):** a model whose generator is missing, throws or returns no model is drawn as a small checkered marker in the pack's `marker` ramp, and the rest of its tile bakes. `onError` gets one message per generator and cause, naming the group, place, seed and footprint and, for a missing generator, the plugin it comes with; `stats().modelsFailed` counts the models. A tile with markers isn't kept in the cache. Loading errors (manifest, chunks, objects, routes, geo grid, heroes) are `WorldFetchError`s that name the URL and what was expected there: "not a world package: /foo/manifest.json returned an HTML page (expected a world manifest); check worldUrl (…)".

### 7.3 Layers

```ts
interface Layer {
  id; label; enabled; setEnabled(on): void;
  sublayers?: { id; label }[]; isSublayerEnabled?(id); setSublayerEnabled?(id, on);
  init(ctx: LayerContext): boolean | Promise<boolean>;      // false: nothing in this world, left out
  update?(dt, frame: FrameInfo, clock: FrameClock): boolean; // every frame while enabled, dt game time; true: redraw
  sprites?(frame): { list: SpriteDraw[]; complete: boolean };
  screenPass?(frame): ScreenPass | null;                     // a fog pass: the style's fog, a veil (D-125)
  serialize?(): unknown; restore?(state): void; dispose?(): void; // dispose: the layer leaves its view
}
interface LayerContext { view; bakeSprite(rotation, boxes): Promise<Sprite | null>; releaseSprite(s); frame(): FrameInfo; invalidate(): void }
interface FrameInfo { rotation; projection; focus: { x, y, h }; zoom; view: { left, top, width, height }; night; renderScale; project(x, y, h); isDrawn(x, y) }
view.layers: list(), get(id), add(layer), remove(id), enable(id, on?, sublayer?)
```

- **Order:** layers' sprites are drawn in the order the layers were added, then the entities'. Each layer's screen pass runs in turn, in the layers' order, each on what the last made (D-125).
- **One view at a time (D-073):** a layer may move to another view, as at a level switch. Adding it to a view takes it out of the view it is in (calling its `dispose`) before `init` with the new view's context, so the old view stops drawing it and destroying the old view later leaves it alone. `dispose` drops what belongs to the view (its sprites; bakes still in flight, which resolve null once that view is destroyed); `init` starts that state afresh. Traffic's layer keeps its switches and, until `init`, its simulation (`serialize` after leaving a view works); `init` starts a new simulation on the new world's routes (or the `routes` it was built with), and `restore` puts a saved one back.
- **`fogLayer({ enabled, time, paused, followProjection })`** (engine): the style's atmosphere (D-063); left out where the style has no fog over the world and level. `set({ time })` puts its clock where a game's is (a server's, D-125). With `followProjection`, the fog thins as the view's camera looks more steeply down (D-195): a line of sight crosses less of a flat layer, so the 4:3 view sees it two thirds as thick. By default it is as thick in every projection.
- **`steamLayer({ enabled, time, paused })`** (engine): plumes over the placed objects the style's `atmosphere.steam` names (D-138), rising on the layer's clock; left out where the style has no steam or the world no such objects. `set({ time, paused })` as the fog's. A plume's width, rise and foot follow the view's projection (D-195).
- **`glowLayer({ enabled, strength, radius, weather })`** (engine): by night the colours the style lights (`night.emissive`: lit windows, neon, signs) bleed light onto what's round them (D-244): their colours blurred `radius` art px (default 3) and added over the frame in four dithered steps, `strength` times as bright (default 1.5). Its pass runs after the palette and before any overlay, whatever the layers' order, so pixelsplat's clouds cover it. Given the weather, the wetter the ground the further and brighter it spreads, running down the screen as lamps do on a wet street (D-245). Left out where the style lights nothing; nothing by day. `emissiveMask(world)` gives the palette indices it glows.
- **`weatherLayer({ enabled, weather, time, paused, seed })`** (engine): weather (D-245), all in the palette: a grade of it (gloom, haze toward a tint) as night's is, rain streaks, snowflakes, blown dust, snow lying and damp patches on what faces up, and lightning (a bolt to where it strikes, a flash). `weather` holds one (`WEATHERS` in `@pixelworlds/style`, or one of the style's `atmosphere.weather.custom`), or `"climate"` (the default): the style's climate, a spell of each of its weathers in turn picked by weight from the clock and `seed`, so views with the same clock agree (`DEFAULT_CLIMATE` where the style names none). `set({ weather, over, paused, time })` turns to another over `over` seconds (lying snow and wet ground three times as slowly). Its clouds are one field from the clock (`clouds`, a `CloudSky`; `cloudField(sky, u, v)` at a place, render units): rain and snow fall under them, they shade the ground by day, lightning strikes from the thickest near the focus. It draws no clouds itself: `clouds`, `cloudColours(night)` (the palette's, lit as the weather lights it: the clouds' tops and undersides, the dust's, and by night the city's light on them), `state` (the conditions now: cover, towers, gloom, haze, tint, rain, snow, dust, wind, lightning, wet, snowCover), `strike` and `flash` are there for whoever does (`splatLayer` in `pixelworld/splats`: the clouds, rain shafts under them, fog banks in mist, dust walls in a dust storm). Glowing ramps keep their light by night; entities in their own palette take none of it.
- **`veilLayer({ ramp, shade?, levels?, id?, below? })`** (engine, D-125): a veil over cells a game sets, `set(rect, values)` (0–255 a cell, row by row; beyond the rectangle as at its edge), dithered into the frame as the fog is, pixel by pixel from where each stands, toward the ramp's shade: a fog of war, an area picked out. With `below` (steps), it veils only what lies below that height, fading in over a step (D-198): the street under a rooftop board, its roofs clear.
- **`trafficLayer({ seed, density, enabled, paused, time, sublayers, routes })`** (sim): D-060; left out without routes. Sublayers road, rail and ferry. Its state is the simulation's JSON with its switches.

### 7.4 Entities

```ts
view.entities.add({
  model: { boxes: Box[]; key?: string } | { group: string; seed: number; size?; variant?; part? },
  x, y, h?,                 // cells, steps (default the ground)
  heading?, headings?,      // radians; baked headings (16), counted from the view's yaw (D-205)
  lift?, silhouette?, visible?,
  reveal?: { margin?, density? },  // see through what stands in front of it (D-079)
  wait?,                    // ready() waits for its sprite (default true; D-111)
}): Entity                  // x, y, h, heading, visible, silhouette, reveal, moveTo(x, y, h?), remove()
```

- **Reveal** (D-079): for a player among tall buildings. Within `margin` render px of the entity's sprite (default 24), the world's pixels in front of it are dithered away (`density`, 0–1, default 0.75) over a second bake of the tiles around it with their buildings and landmarks left out (they still cast their shadows). The first visible entity with `reveal` counts; a view with none bakes nothing extra. The example game turns it on for its car and plane; the viewer doesn't.

- **Baking:** lazily, per view rotation and heading, shared by every entity with the same model. Heading 0 bakes the model as given, so the rover's sprite is the same as before. In a view turned by a yaw (D-205), headings are rounded to the nearest of an entity's own count from the yaw (less whole steps of that count: `headingOffset(viewTurn(p), n)`), not from east, so one facing along the turned streets faces along the screen's diagonals; one with a single heading is drawn as given. Traffic counts its headings the same way, and bakes its vehicles again when the projection changes.
- **Hidden entities** are baked too, so showing one is instant, but they don't hold up `ready()`. Nor does an entity whose ground isn't baked yet: it isn't drawn until its tile is (§7.2).
- **Entities that don't wait** (`wait: false`, D-111): other players, effects, anything that comes, goes or turns all the time. Their bakes never hold up `ready()` or a view replacing another (§7.9); each shows once its first sprite is baked, then keeps its last pose while the next one bakes, as every entity does.
- **Group models** are style assets drawn by their generator at the object voxel scale. Vehicle generators need `size`.
- **Traffic keeps its own sprites:** it bakes each heading once, in rotation 0, for all four rotations (D-060). Entities bake per rotation, which keeps the rover pixel-identical. Folding traffic into entities, with the rotation-0 trick as an option, is left for later.

### 7.5 Controllers

```ts
interface Controller {
  id; attach(view: ControllerView): void | Promise<void>; detach?();
  update?(dt, clock: FrameClock);                           // every frame from the start; dt game time (§7.2)
  serialize?(): unknown; restore?(state): void;             // kept in view.serialize() under its id (D-073)
  keyDown?(e): boolean; keyUp?(e); pointerDown?(e); pointerMove?(e); pointerUp?(); blur?();
}
interface ControllerView { canvas; world; camera; entities; query; pixelRatio }   // a test can fake it
view.controllers.use(controller | null)                     // one at a time
listenTo(controller, { keys?: EventTarget; pointer?: EventTarget }): () => void
roverController({ start?: { x?, y? } | { lon, lat }, follow?, visible?, listen?, turn? }): RoverController   // turn: Q/E's turn in ms, drawn live (D-243); 0, the default, at once
```

- **Input:** the app forwards events (the viewer does, since it keeps T, L, V, G, I, H and Esc), or the controller listens on targets it is given (`listen`, as the example does).
- **One view at a time (D-073):** a controller may move to another view with its state, as the player's does at a level switch. Using it in a view detaches it from the view it is in first, so the old view neither updates it nor detaches it again when it is destroyed.
- **Saved state:** `view.serialize()` keeps the controller's `serialize()` under its id (`ViewState.controller`), and `restore` hands it back to a controller with the same id, after the camera.
- **The rover controller:** the rover entity, `follow`, `noclip`, `place(x, y)`, and `serialize`/`restore` (its place and switches). Its keys are as before: arrows drive, WASD and drags pan, Q/E rotate, 1–6 zoom, F follows, N is no-clip.

### 7.6 Queries

```ts
view.query.heightAt(x, y)             // the drawn ground (steps), as the rover rides it
view.query.surfaceAt(x, y)            // { id, name, waterLevel }
view.query.roadAt(x, y)               // { classId, class, width, connections, lanes, oneWay, divided }
view.query.pick(screenX, screenY)     // { x, y, h, cellX, cellY } under a canvas point (CSS px)
view.query.pickObject(screenX, screenY)   // the placed object drawn there (an objectsAt hit), or null (D-124)
view.drawnAt(screenX, screenY)            // { x, y, h } of what the last frame drew there: a roof, a wall, a unit or the ground (D-224)
view.query.lonLatToCell(lon, lat); view.query.cellToLonLat(x, y)   // through the geo grid (D-048)
view.query.elevationAt(x, y, h?); view.query.metersPerCellAt(x, y); view.query.ensure(x0, y0, x1, y1)
view.query.isLoaded(x0, y0, x1, y1)   // whether the terrain under a rectangle is loaded now (D-120)
view.query.coarseHeightAt(x, y)       // { lo, hi } of its block of 8 × 8 cells, loaded or not (openWorld, D-123), or null
view.query.objectsAt(x, y)            // placed objects standing there: { index, group, id, x, y, bounds, footprint, base, top }[]
view.query.landmarks()                // registry landmarks, one per id: { id, group, x, y, parts }[]

const { world, query, edits, stats } = await openWorld({ worldUrl, style, base?, renderScale?, objects?, chunkBudgetMB?, dropLayers?, fetch? })   // the same, without a view (D-111)
stats()                               // { chunksLoaded, chunksTotal, chunksMB, chunksEvicted } (D-120)

view.edits.remove([hit.index])        // take placed objects out (D-124): { op, objects } or null; restore(objects?), apply(op)
view.edits.cells([{ x, y, surface?, water?, height? }])   // edit terrain cells (D-147): { op: "cells", cells } or null
view.query.object(index)              // a placed object's data (footprint, real height, storeys, year…), or null
view.edits.list()                     // the ops that changed something, to send and replay; removed(), isRemoved(i), version, onChange(f)
```

- **Null where nothing is loaded:** `ensure` loads the terrain under a rectangle; `isLoaded` says whether it is, so a game server's step can wait for its ground (D-120).
- **A memory budget (`chunkBudgetMB`, D-120):** decoded terrain is about 0.5 MB a 64-cell chunk with micro-terrain (the southwest whole is 112 MB), and nothing is let go by default. With a budget, the chunks least recently read, ensured or checked go once it is passed, to load again when something `ensure`s them; never one an `ensure` is loading or has just loaded, until after the reads that follow its await. Size it over what is in use at once (a view's ring of tiles, the areas around a server's players), or chunks load over and over: `stats().chunksEvicted` (and the view's) counts them.
- **Less to hold on a server (D-123):** `dropLayers: DRAW_ONLY_LAYERS` leaves out the layers only drawing reads (road, path and rail pieces, geology, rails): a chunk with micro-terrain is about 0.22 MB instead of 0.5. Where the package has its objects by chunk (`pixelworld object-chunks`), `openWorld` loads each chunk's with its terrain and lets them go together, and the landmarks whole: nyc's 282,000 objects took 169 MB of heap loaded whole, against 25 MB around midtown by chunk. A view reads the whole objects file, which its bake needs. `fetch` replaces `fetch` for the package's files: a server reads them from disk (`fileFetch` in `@pixelworlds/multiplayer/server`). Where it has coarse heights (`pixelworld coarse-heights`), `query.coarseHeightAt(x, y)` gives each 8 × 8 cells' lowest ground and highest top, loaded or not: a server steps a plane clear above them over ground still loading instead of holding it.
- **Without a view (`openWorld`, D-111):** the same queries over the same package and style, with no canvas, GPU or page: for a game server, a bot or a worker that must agree with the players' views on heights and occupancy. `world` is a view's `WorldInfo`; `pick` throws. In Node, `worldUrl` is absolute (or relative to `base`) and served over HTTP, since Node's `fetch` can't read `file:` URLs, and `style` is the pack's JSON or a resolver.
- **Road width:** the way's real width (D-050), else the style's for its class, as drawn.
- **`pick`** follows the view ray down through the loaded ground and water and refines the hit by bisection. It works before anything is drawn and reads nothing back from the GPU. It goes through objects to the ground behind them.
- **`pickObject`** (D-124) follows the same ray down from the highest object top to that ground, and answers the first placed object whose footprint (a landmark's plan, a tree's cell) and estimated height it passes through (`objectsAt` at each eighth of a step); an object without a `top` (a tree, a prop) is taken to reach 3 steps over its base at render scale 1. A roof drawn above its estimate (a spire) or a pitched roof's eaves can miss; the tiles keep no object ids to read back.
- **Edits (`view.edits`, `openWorld(…).edits`, D-124):** placed objects taken out at runtime and put back, named by `ObjectHit.index` (the object's place in the objects file, stable for a package). `objectsAt`, `pickObject` and `landmarks` stop answering for a removed object at once. A view bakes again the tiles whose bake builds it (its anchor in their slice of cells and context margin, or its big footprint reaching into it: where its pixels, shadow and ambient occlusion fall), in the rotation shown first, each old image drawn until its new one is ready (`ready()` waits for them); in the other rotations they are let go, to bake when turned to. An edited tile is cached under the removed objects its bake leaves out, never the plain key, so putting them back finds the old tiles again. `list()` is the ops that changed something, each with only the objects it changed: `apply` them to another world to replay them; an op naming objects the world hasn't is ignored. Objects loaded by chunk (an `openWorld` on a package with `objectChunks`, D-123) can't be named yet: a chunk's file doesn't say an object's place in the whole, so their hits have `index` −1 and edits leave them.
- **Occupancy (`objectsAt`, M4):** the objects the style draws, indexed in 8-cell buckets on first use. A footprint occupies its polygon (edges included). A registry landmark drawn from its anchor (City Hall, Coit Tower, the Strat) occupies where its model stands, in plan: the voxel columns of the model the bake generates for it (seed, height, quarter turns), worked out the first time a query comes within 16 cells (D-073); City Hall's wings now block, 5.6 × 7.9 cells, where its anchor's cell did. Where the model can't be generated on the page, and for any other object without a footprint (a tree, a prop), it is the anchor's cell. `base` is where it is built (its lowest footprint corner, or its own base); `top` is estimated as the bake draws it: a crest where it has one (dams, bridge decks), else `base + 2 · hm · stretch / m` (its real height at the object voxel scale, D-010, and the level's height stretch, D-047), or null where the world gives no height (trees, props, city blocks). Empty with `objects: false`. The game blocks its car on buildings and landmarks other than bridges, and crashes its plane into a tower's top.
- **Landmarks (`landmarks`, M4):** one entry per registry id at the middle of its parts' anchors, named by its largest part's group. Names are for people and stay in the registry (D-051); the game names them for its HUD.
- **Terrain edits (`edits.cells`, D-147):** a cell's surface (by the world's surface names), water level (or null to drain it) and height (the ground levelled there, its neighbours sloping to meet it); a later edit of a cell keeps the fields it doesn't name, and an edit outside the world, of a surface it hasn't or not a number is left out. They are kept in the chunk store and stamped into each chunk as it loads, so `heightAt`, `surfaceAt`, the bake's slices and a server's `openWorld` agree, and a chunk the budget let go comes back edited; object bases follow the ground. A view bakes again the tiles whose slice (cells and context margin) an edit reaches, a height's neighbours too, as for objects; each tile is cached under the edits its slice holds, in the order stamped. A world without `micro.shores` draws water where the surface is `water`, not where a level stands, so set both there. Roads can't be edited yet, nor tile height ranges widened by a raised cell.
- **The fog as a number (`fogSampler(world, query)`, D-125):** the style's fog at a point, a height and a time (`at(x, y, h, seconds, night?)`, 0–1), as the fog layer draws it then (its areas, ceiling, drift and patches), or null where the style has none; on a server through `openWorld`, for a game in which fog hides things.

### 7.6.1 Cells for games (D-125)

```ts
const cells = readCells(query, { x0, y0, w, h }, { wall?, trees?, defaultHeight?, onObject? })  // once, the terrain and objects loaded
cells.flags[i] & CELL_WATER | CELL_WALL | CELL_ROAD | CELL_TREES; cells.height[i]; cells.top[i]; cells.surface[i]; cells.roadClass[i]
findPath(cells, from, to, { cost?, minCost?, maxClimb? })   // A*, eight ways, straightened; the nearest reachable cell for a goal out of reach
lineClear(cells, a, b, opts); canStep(cells, ax, ay, bx, by, opts); walkable(cells, cx, cy, opts); nearestWalkable(…)
lineOfSight(cells, eye, point)        // nothing on the cells between (`top`) above the line; heights absolute (steps)
viewshed(cells, eye, radius, out, { targetHeight?, reach? })   // each cell seen: its distance to the nearest eye, into `out`
setRemoved(cells, isRemoved, objects?); followEdits(cells, view.edits, query?)   // cells open and tops drop as objects go; read again under terrain edits
```

- **What it is:** a rectangle of a level read once from its queries, as plain arrays (index `(cy − y0) · w + cx − x0`), for what a game works out over cells many times a tick: paths, places, sight. A server keeps a copy per room and applies its own match's edits (`setRemoved`) without the world they share; a page follows its view's (`followEdits`).
- **Walls and tops:** an object walls the cells it stands on unless it is trees or a prop (`wall`, `trees` to choose otherwise); each cell keeps its objects (`objects`) and its highest top (an object's, or its base and `defaultHeight` where the world gives none, 3 steps), which lines of sight pass over. One reads out of and into the cells the eye and the point stand on, so woods hide what is behind them but not their edge.
- **Paths:** `cost(i)` is the game's (its roads, woods and own buildings; Infinity where nothing may stand), `minCost` the least it gives (A*'s guess), `maxClimb` the steepest step between neighbours.
- **Terrain edits (D-147):** given the queries, `followEdits` reads again the cells an edit changed (an object taken out stays on its cell's list, so putting it back finds it).
- **Not yet:** shadow casting for many eyes (a ray a cell is O(r³) an eye).

### 7.6.2 Boards at any resolution (D-148)

```ts
const boards = new Boards(view)       // or an openWorld; keeps every board to the world's edits
const b = await boards.add({ x0, y0, w: 16, h: 16, cell: 0.5, samples?, angle? })   // board cells of half a world cell; turned angle° about its middle (D-205)
b.flags, b.height, b.top, b.surface, b.roadClass, b.objects   // Cells, in board coordinates: findPath(b, …), lineOfSight(b, …), viewshed(b, …)
b.water[i]; b.object[i]; b.cover[i]; b.origin; b.cell; b.angle; b.metersPerCell
toBoard(b, x, y); toWorld(b, p); boardCellAt(b, x, y); boardRect(b, i); boardCellsUnder(b, area); boardBounds(b); turnOnBoard(b, x, y, back?)
boards.onChange((board, cells) => …); boards.at(x, y)
cutBoard(query, world, spec)          // one board, not kept to edits
dominantAngle(query, [x0, y0, x1, y1]) // { deg, coherence }: the angle the buildings there keep to (D-205)
```

- **Sampling:** each board cell is sampled `samples`² times (two a world cell by default, 1–8): its mean ground, the most common surface and road class, water and walls where they cover most of it, trees where any stand, and the object that stands tallest on most of its points (`object`, `cover`). At one sample a world cell it is `readCells`'s grid.
- **Several on one map:** `Boards` samples again the cells of every board an op reaches (objects taken out or put back, terrain edited), whichever game made it; `add` loads the ground round a board as far as a building standing on it may reach, so its tops are known.
- **Turned to the streets (D-205):** `angle` turns a board about its middle (degrees, x toward y: clockwise on a north-up map), so its cells lie along streets that run at an angle. `toWorld`, `toBoard`, `boardCellAt` and the sampling follow the turn; `origin` and `boardRect` stay in the board's frame before the turn (`turnOnBoard` puts a point of it in the world), and `boardBounds` is the box round its corners. With no angle, every answer is as before. `dominantAngle` finds the angle: over the footprints of the buildings in a rectangle, θ = arg(Σ L·e^{4iφ}) / 4 for edges of length L at angle φ, so a quarter turn counts the same as none; `coherence` (0–1) is how well they keep to it. Draw a turned board's view with `yawProjection(base, -angle)` and it lies along the screen's diagonals; `bakeTopDown(…, { angle })` draws its map along it.

### 7.7 What moved where

| From | To |
|---|---|
| `apps/web/src/main.ts`: loading the package, style, palette, heroes and the bake worker's init; the tile cache key | `packages/engine/src/world.ts` |
| the tiles in view and their height estimates | `engine/src/tiles.ts` |
| the GPU tile budget, the frame loop, `ready()`, stats, frame timing, the hero bake | `engine/src/view.ts` |
| the camera in cells | `engine/src/camera.ts`, over the runtime's camera |
| the rover, its keys and drags | `engine/src/rover.ts` |
| `apps/web/src/fog.ts` | `engine/src/fog.ts` |
| `apps/web/src/traffic.ts` | `packages/sim/src/layer.ts` |
| URL parameters, HUD, layer panel, sources, help, levels, `__pixelworld` | still `apps/web/src/main.ts` |

### 7.8 Not yet

- **Edits** (`view.edits`) and the export CLI (§3.4). Packaging is built (§3.5): the workspace packages stay private TypeScript sources, and `pixelworld` bundles them for npm.
- **Screen passes:** fog's is the one kind, which the veil (D-125) uses too; they chain, one a layer. A general pass (a layer's own shader) comes when a layer needs one.
- **Traffic sprites** aren't entities yet (§7.4).
- **Level switching** still reloads the viewer's page; the game switches in place (§7.9). The viewer could do the same with `replace`.

### 7.9 Replacing a view on one canvas (M4)

Each scale level is its own world package (D-046), so moving between levels means a new view. A view built with `replace: oldView` on the same canvas takes over without a flash:

```ts
const next = await createWorldView({ canvas, worldUrl: flyingLevel, style, controller: plane, replace: view });
await next.ready();   // the old view kept the canvas until here, and is now destroyed
```

- **While it loads and bakes,** the old view keeps drawing (and its controller keeps running). The new view runs its loop (controller, layers, tile and sprite requests) but draws nothing, and its game time doesn't start (`dt` is 0) until it takes over.
- **Reusing layers and controllers:** a layer or controller passed to the new view moves to it when the new view is created (§7.3, §7.5): the old view stops drawing that layer and updating that controller (whose detach usually takes its entities with it), and destroying the old view leaves them alone. Sprite bakes the old view had in flight resolve null when it is destroyed, so nothing waits on them (D-073). For a switch where the old level stays whole until the new one shows, give the new view its own instances and carry their state over (`serialize`/`restore`), as the game does.
- **On its first complete frame** (every visible tile and sprite baked), it destroys the old view and draws, in the same animation frame. `ready()` resolves after that frame.
- **The canvas:** both views share its WebGL2 context; each compositor binds what it uses on every frame. A view resizes its canvas only when the size changes (assigning a canvas's size clears it, even to the size it has), so the new view's start-up doesn't blank the old view's frame.
- **`destroy()`** is idempotent; destroying a view still waiting to take over leaves the old view drawing (its owner keeps it, say after a failed load). It now also lets go of entity sprites and the compositor's own GPU objects (programs, frame targets, palette, fog pass), so swapping levels many times doesn't leak them. Traffic's layer releases its vehicle sprites when it leaves a view (`dispose`).
- **Cost:** two views' tiles are on the GPU for a moment (each within its own 192 MB budget), and two bake workers run while the new level bakes.

### 7.10 The example game (`apps/game`, M4)

`@pixelworlds/game` is M4's example client (D-070): a car on the driving levels, a plane on the flying levels, and take-off and landing between them, built only on `@pixelworlds/engine`, `@pixelworlds/sim` and the style packs (no runtime or engine internals). `pnpm --filter @pixelworlds/game dev` (port 5252).

- **Controllers:** `CarController` and `PlaneController` implement `Controller`: they own their entities (the style's `vehicle.car.player`, and `vehicle.plane` with its shadow, `part` 1), step pure physics (`car.ts`, `plane.ts`) against the world as the queries read it, and drive the camera. A script steps them with a fixed dt through `step(dt, input)` while `paused`.
- **What it reads:** `heightAt`, `surfaceAt` and `roadAt` for speeds and slopes; `objectsAt` for buildings and towers; traffic's `vehiclesNear` for collisions; the routes (`loadRoutes`, `RouteNetwork`) for the roads' graded surfaces and bridge decks, the autopilot's road plans and the minimap (§7.11); `lonLatToCell`/`cellToLonLat` to carry a place and a heading between levels; `landmarks()` for place names.
- **Engine additions it needed:** `query.objectsAt` and `query.landmarks` (§7.6), `createWorldView({ replace })` (§7.9), and traffic's `vehiclesNear`. Everything else was already public.
- **Game time and labels (D-073):** P pauses the view's game time (`view.paused`): the vehicle, traffic and fog hold still together, and a level change keeps it. The HUD names the landmarks in view over them, placed with `camera.project` where `isDrawn`.
- **Also in `@pixelworlds/sim`:** `TrafficLayer.vehiclesNear(x, y, radius)` returns the shown vehicles' cars near a place with their size in plan (`modelSize`), for collisions; a switched-off layer or hidden sublayer has none.

### 7.11 The minimap (D-146)

The whole world drawn small, on a canvas the app places, with the player over it. The example game's is north up with a heading arrow; the viewer's is `iso`: the world as the view projects it (heights left out), a diamond in a 2:1 box that turns with the view, with the ground on screen outlined and a compass needle pointing north.

```ts
const map = new Minimap(canvas, { iso: true });           // 200×100 px iso, 180 px wide north up
map.setWorld(view.world, await loadRoutes(view.world.url, view.world.manifest), view.query.landmarks());
view.onFrame(() => map.draw(rover.x, rover.y, { view }));  // iso: turns to the view's rotation, outlines the ground on screen
canvas.onclick = (e) => {
  const [x, y] = map.toCell(e.offsetX, e.offsetY);       // the cell clicked
};
```

- **Roads:** anything shaped like a `RouteNetwork` (`MinimapRoads`): `"road"` routes, the main classes in their own colours; null for none. The engine doesn't import `pixelworld/traffic`, so the app passes them (traffic's `sim.net`, or `loadRoutes`).
- **`draw(x, y, { heading?, colour?, view? })`:** an arrow along `heading` (radians in the grid, 0 east), else a dot. Each rotation's roads are drawn once and kept. Nothing is drawn while the canvas has the class `hidden`.
- **`viewOnGround(view)`:** the four corners of the ground on screen, in cells, at the focus height.
- **No input or DOM of its own** (the engine owns no UI): the app places the canvas, styles it and handles clicks (`toCell`).

## 8. As built: generator plugins (M4)

Refactor 5 of §4 and the browser half of D4: generators are found by name in a public registry, and a city's own generators come from a plugin. San Francisco's renders pixel for pixel as before, from the city pack. The details, and how to write and ship one, are in [plugins.md](plugins.md) §9 (D-071); the pack is packaged for npm as D-074 describes.

### 8.1 The registry

`@pixelworlds/generators`: `registerGenerators(record, { source, replace })`, `registerGenerator`, `hasGenerator`, `getGenerator`, `listGenerators` and `unregisterGenerators`. It starts with the built-ins (`builtins.ts`: everything every region uses) and holds what plugins add, one registry per realm (the main thread, each bake worker). A style asking for a generator that isn't registered fails that model's bake with a `MissingGeneratorError` naming the generator, the group and, for this repository's plugins, the plugin to load. A view checks every asset's generator once its plugins are registered, and doesn't start while one is missing, unless a plugin the style names wasn't loaded (D-075).

### 8.2 Plugins

```ts
// the plugin's worker module (packages/city-sf/src/worker.ts)
export default definePlugin({ name: "@pixelworlds/city-sf", register: (api) => api.registerGenerators(sfGenerators()) });

// a page
import { cityPlugin } from "@pixelworlds/city-sf";          // { name, url, version }: the worker module's URL
const view = await createWorldView({ canvas, worldUrl: "/sf/", style: bayArea, plugins: [cityPlugin] });
```

- **The bake worker** gets `loadPlugins` (names and module URLs) before `init`, imports each, registers it, and answers `pluginsLoaded`; messages meanwhile wait. `definePlugin` announces the plugin to the realm, so it is found even when a bundler drops the module's exports (Vite does for worker bundles) or bundles its own copy of the generators package.
- **The main thread** registers each plugin too (entity models, the inline baker), from the descriptor's `plugin` or by importing its URL. Without a view: `register()` from the pack, or `registerPlugin(plugin)`.
- **Style packs** name the plugins they need: `"plugins": ["@pixelworlds/city-sf"]` in the bay-area pack. `plugins` may be a function given those names, as the viewer passes; a named plugin that isn't loaded is a warning.
- **Packaged (D-074):** `@pixelworlds/city-sf` builds and packs like `pixelworld`: `dist/index.js` with types and `pixelworld` as a peer, the descriptor on `new URL("./worker.js", import.meta.url)`, and a self-contained `dist/worker.js`. The workspace keeps source exports. CI checks the tarball and draws San Francisco with both tarballs in Vite, webpack 5 and plain ESM. The viewer's city packs are listed in `apps/web/src/plugins.ts` ([plugins.md §9.7](plugins.md#97-the-viewers-city-packs)).
- **The tile cache key** includes the plugins: name, `version` and code (D-072); without plugins it has no plugin part.

### 8.3 What moved where

| From (`packages/generators`) | To |
|---|---|
| the generator table in `assets.ts` (`GENERATORS`, `LANDMARK_GENERATORS`, `damProfile`) | `builtins.ts`, read by the registry (`registry.ts`) on first use |
| `facades.ts` (`rowhouse`, its stucco rows, `block`), `towers.ts` (`decoTower`, `sfTower`), `chinatown.ts` (`gate`, `lanterns`), and their tests | `packages/city-sf` (`@pixelworlds/city-sf`) |

- **Stayed in core:** terrain, trees, rocks, city blocks, the generic building, dams, signs, the landmark kit's generic landmarks (bridges, halls, towers, the windmill, the lighthouse…), the rail props (`cableCar`, `streetcar`: generic vehicles the pipeline stands along any tram line, as the traffic models are) and the vehicle models.
- **The Southwest** names only built-in generators (a test checks), so its worlds need no plugin.
- **Bundles:** the city pack's worker module is 28 KB on its own (its generators and the voxel model class); the viewer's main bundle no longer carries San Francisco's generators, and the bake worker's carries only the built-ins.
