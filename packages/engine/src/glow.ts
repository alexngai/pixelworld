import { SHADES, paletteIndex } from "@pixelworlds/style";
import type { GlowFrame } from "./runtime";
import type { FrameInfo, Layer, LayerContext, ScreenPass, WorldInfo } from "./types";

/**
 * The night glow (D-244), an atmosphere layer: by night the colours the style
 * lights (its `night.emissive` ramps: lit windows, neon, signs) bleed light
 * onto what's round them, drawn by the compositor's glow pass.
 */

export interface GlowLayerOptions {
  /** Start switched on (default true). */
  enabled?: boolean;
  /** How bright the halo is (default 1.5: past the colour itself where it's thickest, so it dithers out further). */
  strength?: number;
  /** How far it spreads, in art px (default 3). */
  radius?: number;
}

/** The world's palette indices that glow by night: every shade of the style's emissive ramps but the outline; null if none. */
export function emissiveMask(world: Pick<WorldInfo, "style" | "palette">): Uint8Array | null {
  const mask = new Uint8Array(256);
  for (const name of Object.keys(world.style.night?.emissive ?? {})) {
    const ramp = world.palette.rampIds.get(name);
    if (ramp !== undefined) for (let s = 1; s < SHADES; s++) mask[paletteIndex(ramp, s)] = 1;
  }
  return mask.some(Boolean) ? mask : null;
}

export class GlowLayer implements Layer {
  readonly id = "glow";
  readonly label = "Night glow";
  private on: boolean;
  private ctx: LayerContext | null = null;
  private frame: GlowFrame | null = null;

  constructor(private readonly opts: GlowLayerOptions = {}) {
    this.on = opts.enabled ?? true;
  }

  get enabled(): boolean {
    return this.on;
  }

  setEnabled(on: boolean): void {
    this.on = on;
    this.ctx?.invalidate();
  }

  init(ctx: LayerContext): boolean {
    const mask = emissiveMask(ctx.view.world);
    if (!mask) return false;
    this.frame = { mask, strength: this.opts.strength ?? 1.5, radius: this.opts.radius ?? 3 };
    this.ctx = ctx;
    return true;
  }

  screenPass(frame: FrameInfo): Extract<ScreenPass, { type: "glow" }> | null {
    return this.on && frame.night && this.frame ? { type: "glow", frame: this.frame } : null;
  }

  serialize(): { enabled: boolean } {
    return { enabled: this.on };
  }

  restore(state: unknown): void {
    const s = state as { enabled?: boolean };
    if (s.enabled !== undefined) this.on = s.enabled;
    this.ctx?.invalidate();
  }

  dispose(): void {
    this.ctx = null;
  }
}

/** The night glow of the style's lit colours (D-244). */
export function glowLayer(opts: GlowLayerOptions = {}): GlowLayer {
  return new GlowLayer(opts);
}
