/**
 * @pixelworlds/engine: a pixel-art world view to build games and other
 * interaction modes on (docs/library.md). One entry point:
 *
 *   const view = await createWorldView({ canvas, worldUrl, style, layers, controller });
 *
 * The view streams a world package, bakes and caches its tiles, and draws
 * them with runtime layers (fog here; traffic in @pixelworlds/sim) and
 * entities in a lazy frame loop. It owns no input handling or UI: a
 * controller turns input into entity and camera movement, using queries.
 * A `Minimap` draws the world small on a canvas the app places (D-146).
 *
 * Without a view, `openWorld({ worldUrl, style })` gives the same queries
 * (D-111): for a game server or a bot that must agree with the views.
 */
export { createWorldView, paletteImage } from "./view";
export { tilePrefixHash } from "./runtime";
// how a view lays the world out (D-195): the 2:1 view, and a higher camera
export { ISO_PROJECTION, STEEP_PROJECTION, cameraRay, rayRise, resolveProjection, yawProjection } from "@pixelworlds/grid";
export { openWorld } from "./world";
export { DRAW_ONLY_LAYERS, type DroppableLayer } from "@pixelworlds/world-format";
export { cameraController, CameraController, type CameraControllerOptions } from "./cameraController";
export { roverController, RoverController, type RoverOptions, type RoverState } from "./rover";
export { fogLayer, FogLayer, fogSampler, type FogLayerOptions, type FogSampler } from "./fog";
export { steamLayer, SteamLayer, steamPlumes, type Plume, type SteamLayerOptions } from "./steam";
export { glowLayer, GlowLayer, emissiveMask, type GlowLayerOptions } from "./glow";
export {
  weatherLayer,
  WeatherLayer,
  weatherConditions,
  weatherGrade,
  gradeColour,
  gradePalette,
  climateAt,
  flashAt,
  cloudField,
  cloudSky,
  cloudWind,
  DEFAULT_CLIMATE,
  type CloudSky,
  type Strike,
  type WeatherGrade,
  type WeatherLayerOptions,
  type WeatherState,
} from "./weather";
export { listenTo } from "./controller";
export { headingIndex, headingOffset, turnBoxes, viewTurn, DEFAULT_HEADINGS } from "./entities";
export { AUTO_ZOOM_PX } from "./camera";
export { veilLayer, VeilLayer, type VeilLayerOptions } from "./veil";
export type * from "./types";
