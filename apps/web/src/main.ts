import {
  ISO_PROJECTION,
  STEEP_PROJECTION,
  createWorldView,
  yawProjection,
  fogLayer,
  roverController,
  steamLayer,
  glowLayer,
  weatherLayer,
  type RoverOptions,
  type TileBake,
  type DepthOfField,
} from "@pixelworlds/engine";
import { Minimap } from "@pixelworlds/engine/maps";
import { splatLayer } from "@pixelworlds/engine/splats";
import { loadRoutes, TRAFFIC_SUBLAYERS, trafficLayer, type DrawnVehicle, type TrafficSublayer } from "@pixelworlds/sim";
import { stylePack } from "./styles";
import { verticalExaggeration, type WorldManifest } from "@pixelworlds/world-format";
import { inspectOnAltClick, inspector, type Inspection } from "./inspect";
import { viewerPlugins } from "./plugins";
import { resolveStartTiles, resolveTileSource, resolveWorldUrl, worldIdFromUrl } from "../../site/src/worlds";

/**
 * The reference viewer (`@pixelworlds/viewer`), a client of the engine: the
 * URL parameters, the HUD, the layer panel, the sources screen and help,
 * level switching, and the `__pixelworld` debug API the e2e tests, the bench
 * page and the hero tool drive. The world view, its layers and the rover
 * controller come from `@pixelworlds/engine` and `@pixelworlds/sim`.
 */

// Every style pack in the repo, by id (styles.ts); a world names its pack in the manifest (`style`).

/** Test/debug hooks (used by the Playwright suite in e2e/). */
interface PixelworldDebug {
  ready: () => Promise<void>;
  stats: () => Record<string, unknown>;
  pan: (dx: number, dy: number) => void;
  setRover: (x: number, y: number) => void;
  /** Lon/lat under the rover (worlds with a geo grid), else null. */
  lonLat: () => [number, number] | null;
  /** Reload at the same place in another scale level (the next one if no name). */
  switchLevel: (name?: string) => void;
  /** Bake a landmark alone in all four rotations (the offline hero tool, D-053). */
  bakeHero: (
    id: string,
  ) => Promise<({ rotation: number; left: number; top: number; width: number; height: number; depthBase: number; pixels: number[] } | null)[]>;
  /** The day palette, RGBA per index. */
  palette: () => number[];
  /** Ambient traffic (D-060): what is drawn now, null without routes. */
  traffic: () => {
    enabled: boolean;
    paused: boolean;
    ticks: number;
    time: number;
    counts: Record<string, number>;
    layers: TrafficSublayer[];
    vehicles: DrawnVehicle[];
  } | null;
  /** Run the traffic simulation forward by whole ticks (seconds of play). */
  trafficStep: (seconds: number) => void;
  setTraffic: (opts: { enabled?: boolean; paused?: boolean; layers?: TrafficSublayer[] }) => void;
  /** Centre the camera on a cell at a height (steps; default the surface there). */
  lookAt: (x: number, y: number, h?: number) => Promise<void>;
  /** Fog (an atmosphere layer): its state, null where the world has none. */
  fog: () => { enabled: boolean; paused: boolean; time: number; drawn: boolean } | null;
  /** Switch fog, pause its drift or set its clock (seconds of play). */
  setFog: (opts: { enabled?: boolean; paused?: boolean; time?: number }) => void;
  /** Draw the current frame n times, waiting for the GPU each time: mean milliseconds per frame. */
  timeFrames: (n: number) => number;
  /** Set the zoom (integer upscale of the baked tiles), as the 1–6 keys do. */
  setZoom: (zoom: number) => void;
  /** Every tile baked so far, with its timings: only with bench=1 (apps/web/bench.html), else empty. */
  tileBakes: () => TileBake[];
  /** What is under a canvas point (CSS px): ramp and shade, ground, placed object, generator, landmark (Alt+click logs it). */
  inspect: (x: number, y: number) => Inspection;
  /** World grid dimensions and tile edge (cells), for tile prebake tools. */
  worldSize: () => { cellsX: number; cellsY: number; tileSize: number };
  /** Set camera quarter-turn rotation (0–3). */
  setRotation: (rot: number) => void;
  /** A smooth quarter turn, drawn live on the way (`view.turn`, D-243): resolves once the new rotation's tiles show. */
  turn: (delta: 1 | -1, duration?: number) => Promise<void>;
  /** Draw the view live at a yaw (degrees from rotation 0) and pitch, or null for the baked tiles (`view.live`). */
  setLive: (live: { yaw: number; pitch?: number } | null) => void;
  /** How the view is drawn live now (`view.live`), null when baked. */
  live: () => { yaw: number; pitch?: number } | null;
  /** Bake a top-down rectangle into the tile cache (tools/tiles.mjs --topdown). */
  bakeTopDown: (x0: number, y0: number, x1: number, y1: number, opts?: { px?: number; tilt?: number; shadows?: boolean; cache?: boolean }) => Promise<boolean>;
  /** Depth of field (D-224), null for none. */
  setDepthOfField: (d: DepthOfField | null) => void;
  /** What the last frame drew under a canvas point (CSS px): its place (`view.drawnAt`). */
  drawnAt: (x: number, y: number) => { x: number; y: number; h: number } | null;
}
declare global {
  interface Window {
    __pixelworld?: PixelworldDebug;
  }
}

const params = new URLSearchParams(location.search);
const num = (key: string, fallback: number) => {
  const v = params.get(key);
  return v === null || v === "" || Number.isNaN(Number(v)) ? fallback : Number(v);
};
/** A number parameter, or undefined when it is absent or not a number. */
const maybeNum = (key: string) => {
  const v = num(key, NaN);
  return Number.isNaN(v) ? undefined : v;
};

/** The key that toggles each layer (the help line and the layer panel name it). */
const LAYER_KEYS: Record<string, string> = { traffic: "V", fog: "G", splats: "P" };

/** The worlds the selector offers, as the site's Worlds page lists them: each place and its packages. */
const WORLDS: [place: string, worlds: [id: string, label: string][]][] = [
  ["San Francisco", [["sf-fly", "Fly"], ["sf", "Drive"], ["sf-walk", "Walk"]]],
  ["New York", [["nyc", "Drive"], ["nyc-walk", "Walk"]]],
  ["Kyoto", [["kyoto-fly", "Fly"], ["kyoto", "Drive"], ["kyoto-walk", "Walk"]]],
  ["Hong Kong", [["hongkong", "Drive"], ["hongkong-walk", "Walk Kowloon"], ["hongkong-island", "Walk the Island"]]],
  ["Paris", [["paris-walk", "Walk"]]],
  ["Tokyo", [["tokyo-walk", "Walk"]]],
  ["US Southwest", [["southwest-fly", "Fly"], ["southwest", "Drive"], ["southwest-walk", "Walk the Strip"]]],
  ["Yosemite", [["yosemite", "Drive"], ["yosemite-valley", "Walk"]]],
  ["Zion Canyon", [["zion-walk", "Walk"]]],
  ["Arches", [["arches-walk", "Walk"]]],
  ["Glacier", [["glacier-fly", "Fly"], ["glacier-walk", "Walk"]]],
  ["Yellowstone", [["yellowstone-walk", "Walk"]]],
];

/** The HUD's depth-of-field line. */
function dofLabel(d: DepthOfField | null): string {
  if (!d) return "off (Y: depth of field)";
  const f = d.focus;
  const what = !f ? "the camera's row" : "area" in f ? `area ${f.area.map(Math.round).join(",")}` : `the row through ${Math.round(f.x)},${Math.round(f.y)}`;
  return `on ${what} (Y off · shift+click a row · shift+drag an area)`;
}

function renderSources(manifest: WorldManifest, el: HTMLElement): void {
  el.replaceChildren();
  const h = document.createElement("h2");
  h.textContent = `Data sources · ${manifest.name}`;
  el.append(h);
  const list = document.createElement("ul");
  for (const a of manifest.attribution) {
    const li = document.createElement("li");
    const name = document.createElement(a.url ? "a" : "span");
    name.textContent = a.name;
    if (a.url && name instanceof HTMLAnchorElement) {
      name.href = a.url;
      name.target = "_blank";
      name.rel = "noopener";
    }
    const lic = document.createElement("span");
    lic.className = "license";
    lic.textContent = ` — ${a.license}`;
    li.append(name, lic);
    list.append(li);
  }
  el.append(list);
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent =
    "World data derived from OpenStreetMap is available under the ODbL. " +
    `Package ${manifest.packageHash?.slice(0, 12) ?? "(unhashed)"} · press I or Esc to close.`;
  el.append(note);
}

async function main() {
  const canvas = document.getElementById("view") as HTMLCanvasElement;
  const hud = document.getElementById("hud")!;
  const help = document.getElementById("help")!;
  const attribution = document.getElementById("attribution")!;
  const sources = document.getElementById("sources")!;
  const layersEl = document.getElementById("layers")!;
  const worldsEl = document.getElementById("worlds") as HTMLSelectElement;
  const weatherEl = document.getElementById("weather") as HTMLSelectElement;
  const mapEl = document.getElementById("minimap") as HTMLCanvasElement;
  const showHud = params.get("hud") !== "0";
  if (!showHud) for (const el of [hud, help, attribution, worldsEl, weatherEl]) el.classList.add("hidden");

  // w and h: a fixed canvas (tests, the bench), one canvas pixel per CSS pixel
  let size: { width: number; height: number } | undefined;
  if (params.has("w") && params.has("h")) {
    size = { width: num("w", 640), height: num("h", 360) };
    canvas.classList.add("fixed");
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
  }

  // The rover: from the URL (rover=x,y), a place arriving from another scale level
  // (at=lon,lat; outside this level the rover starts at the world's start), or the start.
  const roverParam = params.get("rover");
  const atParam = params.get("at");
  let start: RoverOptions["start"];
  let at: [number, number] | null = null;
  if (roverParam) {
    const [x, y] = roverParam.split(",").map(Number);
    start = { x, y };
  } else if (atParam) {
    const [lon, lat] = atParam.split(",").map(Number);
    at = [lon!, lat!];
    start = { lon: lon!, lat: lat! };
  }
  // fx/fy: the camera looks there instead of following the rover
  const follow = !(params.has("fx") || params.has("fy"));
  // marker=0: clean screenshots; turn=0: Q and E turn at once, not live (D-243)
  const rover = roverController({ start, follow, visible: params.get("marker") !== "0", turn: num("turn", 350) });

  // Ambient traffic (D-060): on where the package has routes, unless traffic=0;
  // trafficTime, trafficPause, trafficSeed and trafficDensity fix a scene for tests.
  const only = params.get("trafficLayers"); // the sublayers shown, e.g. road,rail (default all)
  const traffic =
    params.get("traffic") === "0"
      ? null
      : trafficLayer({
          seed: num("trafficSeed", 1),
          density: num("trafficDensity", 1),
          paused: params.get("trafficPause") === "1",
          time: num("trafficTime", 0),
          sublayers: only === null ? undefined : (only.split(",").filter((l) => (TRAFFIC_SUBLAYERS as string[]).includes(l)) as TrafficSublayer[]),
        });
  // Fog (an atmosphere layer): where the style has fog over this world and level; fog=0 starts it off
  // fogFollow=1: thinner fog from the higher camera (D-195)
  const fog = fogLayer({ enabled: params.get("fog") !== "0", time: num("fogTime", 0), paused: params.get("fogPause") === "1", followProjection: params.get("fogFollow") === "1" });
  // Steam (D-138): plumes over the objects the style says steam; steam=0 starts it off
  const steam = steamLayer({ enabled: params.get("steam") !== "0", time: num("steamTime", 0), paused: params.get("steamPause") === "1" });
  // Weather (D-245): the style's climate, a spell of each of its weathers in turn; weather=<name> holds one (rain, snow,
  // storm…), weather=0 starts it off; weatherTime=<s> sets its clock, weatherPause=1 holds it
  const weatherParam = params.get("weather") ?? "climate";
  const weather = weatherLayer({
    enabled: weatherParam !== "0",
    weather: weatherParam === "0" ? "climate" : weatherParam,
    time: num("weatherTime", 0),
    paused: params.get("weatherPause") === "1",
  });
  // the night glow (D-244): the style's lit colours bleed onto what's round them, further on wet ground; glow=0 starts it off
  const glow = glowLayer({ enabled: params.get("glow") !== "0", weather });
  // Gaussian splats (pixelsplat, docs/pixelsplat.md): the weather's clouds, rain shafts, fog banks and dust walls; splats=0
  // starts them off
  const splats = splatLayer({ enabled: params.get("splats") !== "0", weather });

  const rawWorld = params.get("world") ?? "/southwest/";
  const worldUrl = resolveWorldUrl(rawWorld);
  const worldBase = new URL(rawWorld, location.href);
  const view = await createWorldView({
    canvas,
    worldUrl,
    // ?style=<id> draws the world with another pack, merged with its parents first
    style: params.has("style") ? await stylePack(params.get("style")!) : stylePack,
    size,
    // projection=steep: the higher camera (D-195), 4:3 tiles; yaw=<deg>: turned by that much more than its quarter turn (D-205)
    ...(params.has("yaw")
      ? { projection: yawProjection(params.get("projection") === "steep" ? STEEP_PROJECTION : ISO_PROJECTION, num("yaw", 0)) }
      : params.get("projection") === "steep"
        ? { projection: "steep" as const }
        : {}),
    palette: params.get("palette") === "night" ? "night" : "day",
    camera: {
      rotation: num("rot", 0) & 3,
      zoom: params.has("zoom") ? num("zoom", 3) : "auto",
      x: maybeNum("fx"),
      y: maybeNum("fy"),
    },
    layers: [...(traffic ? [traffic] : []), weather, fog, steam, glow, splats],
    controller: rover,
    // the city packs the world's style pack names, from the viewer's list (src/plugins.ts);
    // plugins=0 loads none, to see a style's models fail as markers (e2e, D-072)
    plugins: (names) => (params.get("plugins") === "0" ? [] : viewerPlugins(names)),
    render: {
      objects: params.get("objects") !== "0",
      scatter: params.get("scatter") !== "0",
      heroes: params.get("paint") !== "0",
    },
    baking: {
      cache: params.get("cache") !== "0",
      groundFirst: params.get("ground") !== "0", // ground=0: no ground-only bake before a tile's own
      idleBake: params.get("idle") !== "0",
      startTiles: resolveStartTiles(rawWorld, params.get("startTiles") !== "0"), // local start-tiles.bin in dev; R2 uses tiles/index.json
      tiles: params.get("tiles") === "0" ? undefined : resolveTileSource(),
      chunkBudgetMB: maybeNum("chunkBudget"), // decoded terrain kept at most (MB, D-120)
      // bench=1 (the benchmark page, apps/web/bench.html): every baked tile's timings, for its report
      recordBakes: params.get("bench") === "1",
    },
    onError: (m) => {
      console.error(m);
      hud.textContent = `bake error: ${m}`;
    },
  });
  const manifest = view.world.manifest;
  const trafficOn = traffic && view.layers.get(traffic.id) ? traffic : null;
  const fogOn = view.layers.get(fog.id) ? fog : null;
  const arrival =
    at && view.world.hasGeo && !view.query.lonLatToCell(at[0], at[1]) ? " · that place is outside this level, so starting here" : "";

  // attribution, and the sources screen (I)
  const sourcesButton = document.createElement("button");
  sourcesButton.textContent = "Sources (I)";
  sourcesButton.onclick = () => sources.classList.toggle("hidden");
  const short = document.createElement("span");
  short.textContent = manifest.attribution.map((a) => a.name.split(" (")[0]).join(" · ") + " ";
  attribution.replaceChildren(short, sourcesButton);
  renderSources(manifest, sources);

  // the layer panel (top right): every layer of the view and its sublayers
  const boxes = new Map<string, HTMLInputElement>();
  const syncLayers = () => {
    for (const layer of view.layers.list()) {
      boxes.get(layer.id)!.checked = layer.enabled;
      for (const s of layer.sublayers ?? []) {
        const box = boxes.get(`${layer.id}/${s.id}`)!;
        box.checked = layer.isSublayerEnabled?.(s.id) ?? true;
        box.disabled = !layer.enabled;
      }
    }
  };
  const toggle = (key: string, label: string, sub: boolean, onChange: (on: boolean) => void) => {
    const row = document.createElement("label");
    if (sub) row.className = "sub";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.onchange = () => {
      onChange(box.checked);
      syncLayers();
    };
    row.append(box, ` ${label}`);
    layersEl.append(row);
    boxes.set(key, box);
  };
  for (const layer of view.layers.list()) {
    const k = LAYER_KEYS[layer.id];
    toggle(layer.id, k ? `${layer.label} (${k})` : layer.label, false, (on) => view.layers.enable(layer.id, on));
    for (const s of layer.sublayers ?? [])
      toggle(`${layer.id}/${s.id}`, s.label, true, (on) => view.layers.enable(layer.id, on, s.id));
  }
  const hasLayers = view.layers.list().length > 0;
  if (hasLayers) {
    syncLayers();
    if (showHud) layersEl.classList.remove("hidden");
  }

  // the minimap (M, D-146): the world as the view sees it from above, the ground on
  // screen, the rover and north; roads from traffic's routes, else the package's
  const map = new Minimap(mapEl, { iso: true });
  const { cellsX, cellsY } = view.world;
  const landmarks = view.query.landmarks();
  map.setWorld(view.world, trafficOn?.sim.net ?? null, landmarks);
  let routesAsked = !!trafficOn;
  function drawMap() {
    if (mapEl.classList.contains("hidden")) return;
    if (!routesAsked) {
      routesAsked = true; // once shown: the package's routes, without traffic's
      void loadRoutes(view.world.url, manifest)
        .then((routes) => {
          if (!routes) return;
          map.setWorld(view.world, routes, landmarks);
          drawMap();
        })
        .catch((e: unknown) => console.warn("minimap routes:", e));
    }
    map.draw(rover.rover.x, rover.rover.y, { view });
  }
  if (showHud) mapEl.classList.remove("hidden");
  view.onFrame(drawMap);
  // a click on the map takes the rover there
  mapEl.addEventListener("click", (e) => {
    const [x, y] = map.toCell(e.offsetX, e.offsetY);
    if (x < 0 || y < 0 || x >= cellsX || y >= cellsY) return;
    void view.camera.lookAt({ x, y }).then((ok) => {
      if (!ok) return;
      rover.place(x, y);
      rover.follow = true;
    });
  });

  // the world selector (top right): another reloads the viewer there, at its start
  const here = worldIdFromUrl(rawWorld);
  if (!WORLDS.some(([, ws]) => ws.some(([id]) => id === here))) worldsEl.append(new Option(manifest.name, "", true, true));
  for (const [place, worlds] of WORLDS) {
    const group = document.createElement("optgroup");
    group.label = place;
    for (const [id, label] of worlds) group.append(new Option(`${place} · ${label}`, id, id === here, id === here));
    worldsEl.append(group);
  }
  worldsEl.onchange = () => {
    if (!worldsEl.value) return;
    const next = new URLSearchParams(location.search);
    next.set("world", `/${worldsEl.value}/`);
    for (const key of ["rover", "fx", "fy", "at"]) next.delete(key);
    location.search = next.toString();
  };

  // the weather selector, under the world's: the climate, a weather to hold, or none; kept in the URL
  const chosen = weather.enabled ? weather.weather : "0";
  for (const [w, label] of [["climate", "climate"], ...weather.weathers.map((w) => [w, w]), ["0", "off"]] as const)
    weatherEl.append(new Option(`Weather · ${label}`, w, w === chosen, w === chosen));
  weatherEl.onchange = () => {
    const w = weatherEl.value;
    view.layers.enable(weather.id, w !== "0");
    if (w !== "0") weather.set({ weather: w, over: 6 });
    const next = new URL(location.href);
    if (w === "climate") next.searchParams.delete("weather");
    else next.searchParams.set("weather", w);
    history.replaceState(null, "", next);
  };

  const levels = manifest.levels ?? [];
  function switchLevel(name?: string) {
    if (levels.length < 2) return;
    const here = levels.findIndex((l) => l.name === manifest.level);
    const target = name ? levels.find((l) => l.name === name) : levels[(here + 1) % levels.length];
    if (!target || target.name === manifest.level) return;
    const next = new URLSearchParams(location.search);
    next.set("world", new URL(`../${target.world}/`, worldBase).pathname);
    for (const key of ["rover", "fx", "fy", "at"]) next.delete(key);
    const ll = view.query.cellToLonLat(rover.rover.x, rover.rover.y);
    if (ll) next.set("at", `${ll[0].toFixed(6)},${ll[1].toFixed(6)}`);
    location.search = next.toString();
  }

  // depth of field (D-224): Y switches it; shift+click focuses on the row through what's drawn there, shift+drag on the
  // ground under the box dragged (the cells round what's drawn at its corners)
  let dofFrom: { x: number; y: number; px: number; py: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    const at = e.shiftKey ? view.drawnAt(e.offsetX, e.offsetY) : null;
    dofFrom = at && { x: at.x, y: at.y, px: e.offsetX, py: e.offsetY };
  });
  canvas.addEventListener("pointerup", (e) => {
    const from = dofFrom;
    dofFrom = null;
    if (!from) return;
    const corners = Math.hypot(e.offsetX - from.px, e.offsetY - from.py) > 8
      ? [from, view.drawnAt(e.offsetX, e.offsetY), view.drawnAt(from.px, e.offsetY), view.drawnAt(e.offsetX, from.py)].filter((c) => c !== null)
      : [from];
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const focus = corners.length > 1
      ? { area: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const }
      : { x: from.x, y: from.y };
    view.depthOfField = { ...view.depthOfField, focus };
  });

  // ---- C: the free camera (D-243), the world drawn live at any yaw, and in the 2:1 view any pitch ----
  // held Q/E spin it and R/Z tilt it; C again eases it back to the nearest quarter turn, whose baked tiles then show
  const tilts = (["x", "y", "d"] as const).every((k) => view.camera.projection[k].every((v, i) => v === ISO_PROJECTION[k][i]));
  const free = { on: false, settling: false, yaw: 0, pitch: 30, held: new Set<string>() };
  const FREE_KEYS = new Set(["q", "e", "r", "z"]);
  const toggleFree = () => {
    if (free.on) free.settling = !free.settling;
    else {
      Object.assign(free, { on: true, settling: false, yaw: 90 * view.camera.rotation, pitch: 30 });
      view.live = { yaw: free.yaw }; // the baked view until the tiles in view are meshed, then the same, live
    }
  };
  const approach = (v: number, to: number, step: number) => (Math.abs(to - v) <= step ? to : v + Math.sign(to - v) * step);
  view.onFrame(({ realDt }) => {
    if (!free.on) return;
    const { yaw, pitch } = free;
    if (free.settling) {
      free.yaw = approach(free.yaw, 90 * Math.round(free.yaw / 90), 180 * realDt);
      free.pitch = approach(free.pitch, 30, 60 * realDt);
    } else {
      const held = (a: string, b: string) => (free.held.has(b) ? 1 : 0) - (free.held.has(a) ? 1 : 0);
      free.yaw += 90 * held("q", "e") * realDt;
      if (tilts) free.pitch = Math.min(60, Math.max(15, free.pitch + 30 * held("z", "r") * realDt));
    }
    if (free.yaw === yaw && free.pitch === pitch) {
      // landed on a quarter turn: its baked tiles take over once they're there
      if (free.settling) {
        free.on = false;
        view.live = null;
      }
      return;
    }
    // the camera's quarter turn follows the yaw: WASD pans the way the view faces, and its baked tiles are there to land on
    const r = (((Math.round(free.yaw / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    if (r !== view.camera.rotation) view.camera.rotation = r;
    view.live = free.pitch === 30 ? { yaw: free.yaw } : { yaw: free.yaw, pitch: free.pitch };
  });

  // ---- input: the viewer's keys here, the rest to the rover controller ----
  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (e.target === worldsEl || e.target === weatherEl) {
      if (e.key.length !== 1 || k === " ") return; // the selector's own keys (arrows, Enter, Tab)
      e.preventDefault(); // a letter is the viewer's, not a jump to another world
      (e.target as HTMLSelectElement).blur();
    }
    if (free.on && FREE_KEYS.has(k)) return void free.held.add(k); // the free camera's, not the rover's turns
    if (k === "c") toggleFree();
    else if (k === "t" && view.hasNight) view.palette = view.palette === "night" ? "day" : "night";
    else if (k === "h") {
      [hud, help, worldsEl, weatherEl, ...(hasLayers ? [layersEl] : [])].forEach((el) => el.classList.toggle("hidden"));
      mapEl.classList.toggle("hidden", hud.classList.contains("hidden")); // the map with the rest, even if M hid it
      drawMap();
    } else if (k === "m") {
      mapEl.classList.toggle("hidden");
      drawMap();
    } else if (k === "i") sources.classList.toggle("hidden");
    else if (k === "l") switchLevel();
    else if (k === "y") view.depthOfField = view.depthOfField ? null : {};
    else if (k === "escape") sources.classList.add("hidden");
    else {
      const layer = view.layers.list().find((l) => LAYER_KEYS[l.id]?.toLowerCase() === k);
      if (layer) {
        view.layers.enable(layer.id, !layer.enabled);
        syncLayers();
      }
    }
    rover.keyDown(e);
  });
  window.addEventListener("keyup", (e) => {
    free.held.delete(e.key.toLowerCase());
    rover.keyUp(e);
  });
  window.addEventListener("blur", () => {
    free.held.clear();
    rover.blur();
  });
  canvas.addEventListener("pointerdown", (e) => {
    if (!e.shiftKey) rover.pointerDown(e); // shift+drag picks depth of field's area
  });
  canvas.addEventListener("pointermove", (e) => rover.pointerMove(e));
  canvas.addEventListener("pointerup", () => rover.pointerUp());

  function stats() {
    const s = view.stats();
    const r = rover.rover;
    return {
      renderer: s.renderer,
      bakeMode: s.bakeMode,
      tilesBaked: s.tilesBaked,
      tilesFromCache: s.tilesFromCache,
      tilesPending: s.tilesPending, // tools/prebake.mjs waits for 0
      tilesPerRotation: s.tilesPerRotation,
      chunksLoaded: s.chunksLoaded,
      chunksTotal: s.chunksTotal,
      chunksMB: s.chunksMB,
      chunksEvicted: s.chunksEvicted,
      gpuTiles: s.gpuTiles,
      gpuMB: s.gpuMB,
      avgMeshMs: s.avgMeshMs,
      avgBakeMs: s.avgBakeMs,
      maxTileMs: s.maxTileMs,
      fps: s.fps,
      rotation: view.camera.rotation,
      rover: { x: r.x, y: r.y, h: r.h },
      cache: s.cache,
      metersPerCell: view.query.metersPerCellAt(r.x, r.y),
      level: manifest.level ?? null,
      renderScale: view.world.renderScale,
      objects: view.world.objectCount,
      palette: view.palette,
      cacheWrites: s.cacheWrites,
      tileKeyPrefix: s.tileKeyPrefix,
      modelsFailed: s.modelsFailed,
      // CPU time of the last drawn frame: compositor submission and screen passes (traffic's are below)
      renderMs: s.renderMs,
      traffic: trafficOn
        ? {
            enabled: trafficOn.enabled,
            vehicles: trafficOn.sim.vehicles.length,
            sprites: trafficOn.drawn.length,
            simMs: trafficOn.simMs,
            drawMs: trafficOn.drawMs,
            baked: trafficOn.spriteCount,
          }
        : null,
      fog: fogOn ? { enabled: fogOn.enabled, drawn: fogOn.drawn, time: fogOn.time } : null,
    };
  }

  const RS = view.world.renderScale;
  const { metersPerStep } = manifest.scale;
  const style = view.world.style;
  function updateHud() {
    const s = stats();
    const r = rover.rover;
    // real elevation: undo the vertical caricature of warped worlds
    const meters = Math.round(view.query.elevationAt(r.x, r.y, r.h) ?? 0);
    const local = manifest.warp ? ` · here ${Math.round(view.query.metersPerCellAt(r.x, r.y))} m/cell (warped)` : "";
    const ve = verticalExaggeration(manifest.scale).toFixed(2);
    const ll = view.query.cellToLonLat(r.x, r.y);
    const where = ll ? ` · ${ll[1].toFixed(4)}°, ${ll[0].toFixed(4)}°` : "";
    hud.textContent = [
      `${manifest.name} · ${manifest.scale.metersPerCell} m/cell${RS !== 1 ? ` drawn at ×${RS}` : ""}${local} · vertical ×${ve} (${metersPerStep.toFixed(1)} m/step)`,
      `      ${s.objects} objects · ${s.palette} palette${style.night ? " (T toggles)" : ""}`,
      ...(levels.length > 1
        ? [`level ${levels.map((l) => (l.name === manifest.level ? `[${l.label ?? l.name}]` : (l.label ?? l.name))).join(" · ")} (L switches)${arrival}`]
        : []),
      `view  rot ${view.camera.rotation}${free.on ? ` · free camera ${Math.round(free.yaw)}°, ${Math.round(free.pitch)}° down (C settles)` : ""} · zoom ${view.camera.zoom}× · ${view.camera.internalWidth}×${view.camera.internalHeight} internal`,
      `rover cell ${Math.floor(r.x)},${Math.floor(r.y)}${where} · ${r.h.toFixed(1)} steps (${meters} m)${rover.noclip ? " · no-clip" : ""}${rover.follow ? " · follow" : ""}`,
      `world ${s.chunksLoaded}/${s.chunksTotal} chunks · ${s.gpuTiles} tiles on GPU (${s.gpuMB.toFixed(0)} MB)`,
      `bake  ${s.tilesBaked} baked + ${s.tilesFromCache} cached · mesh ${s.avgMeshMs.toFixed(0)} ms + bake ${s.avgBakeMs.toFixed(0)} ms avg · max ${s.maxTileMs.toFixed(0)} ms${s.modelsFailed ? ` · ${s.modelsFailed} models failed (markers; see the console)` : ""}`,
      `      ${s.bakeMode} · ${s.renderer}`,
      ...(s.traffic
        ? [
            `traffic ${s.traffic.enabled ? `${s.traffic.vehicles} vehicles` : "off"} (V toggles) · sim ${s.traffic.simMs.toFixed(1)} ms · draw ${(s.traffic.drawMs + s.renderMs).toFixed(1)} ms`,
          ]
        : []),
      ...(s.fog
        ? [`fog   ${s.fog.enabled ? (s.fog.drawn ? "on" : "on, none in view") : "off"} (G toggles) · frame ${s.renderMs.toFixed(1)} ms`]
        : []),
      `focus ${dofLabel(view.depthOfField)}`,
      `fps   ${s.fps.toFixed(0)}`,
    ].join("\n");
  }
  let hudT = performance.now();
  view.onFrame(({ now }) => {
    if (now - hudT <= 500) return;
    hudT = now;
    updateHud();
  });

  const inspect = inspector(view);
  inspectOnAltClick(canvas, inspect);
  window.__pixelworld = {
    ready: () => view.ready(),
    stats,
    pan: (dx, dy) => {
      rover.follow = false;
      view.camera.pan(dx, dy);
    },
    setRover: (x, y) => {
      rover.place(x, y);
      view.invalidate();
    },
    lonLat: () => view.query.cellToLonLat(rover.rover.x, rover.rover.y),
    switchLevel,
    bakeHero: async (id) =>
      (await view.tools.bakeObject(id)).map((img) => (img ? { ...img, pixels: Array.from(img.pixels) } : null)),
    palette: () => Array.from(view.world.palette.rgba),
    traffic: () =>
      trafficOn
        ? {
            enabled: trafficOn.enabled,
            paused: trafficOn.paused,
            ticks: trafficOn.sim.ticks,
            time: trafficOn.sim.time,
            counts: trafficOn.sim.counts(),
            layers: [...trafficOn.shown],
            vehicles: trafficOn.drawn,
          }
        : null,
    trafficStep: (seconds) => trafficOn?.step(seconds),
    setTraffic: ({ enabled, paused, layers }) => {
      if (!trafficOn) return;
      if (enabled !== undefined) view.layers.enable(trafficOn.id, enabled);
      if (paused !== undefined) trafficOn.setPaused(paused);
      if (layers) trafficOn.setSublayers(layers);
      syncLayers();
      view.invalidate();
    },
    lookAt: async (x, y, h) => {
      rover.follow = false;
      await view.camera.lookAt(h === undefined ? { x, y } : { x, y, h });
    },
    fog: () => (fogOn ? { enabled: fogOn.enabled, paused: fogOn.paused, time: fogOn.time, drawn: fogOn.drawn } : null),
    setFog: ({ enabled, paused, time }) => {
      if (!fogOn) return;
      if (enabled !== undefined) view.layers.enable(fogOn.id, enabled);
      fogOn.set({ paused, time });
      syncLayers();
      view.invalidate();
    },
    timeFrames: (n) => view.tools.timeFrames(n),
    setZoom: (zoom) => {
      view.camera.zoom = zoom;
      view.invalidate();
    },
    tileBakes: () => view.tools.tileBakes(),
    inspect,
    worldSize: () => ({ cellsX: manifest.cellsX, cellsY: manifest.cellsY, tileSize: manifest.render?.tileSize ?? 32 }),
    setRotation: (r) => {
      view.camera.rotation = (r & 3) as 0 | 1 | 2 | 3;
      view.invalidate();
    },
    turn: (d, duration) => view.turn(d, duration === undefined ? {} : { duration }),
    setLive: (live) => {
      view.live = live;
    },
    live: () => view.live,
    bakeTopDown: async (x0, y0, x1, y1, opts) => Boolean(await view.bakeTopDown(x0, y0, x1, y1, opts)),
    setDepthOfField: (d) => {
      view.depthOfField = d;
    },
    drawnAt: (x, y) => view.drawnAt(x, y),
  };
}

main().catch((e: unknown) => {
  console.error(e);
  const hud = document.getElementById("hud");
  if (hud) hud.textContent = `error: ${String(e)}`;
  hud?.classList.add("error"); // wrapped: a style pack's problems run to several long lines
});
