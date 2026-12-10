import { readFileSync } from "node:fs";
import { SHADES, buildPalette, paletteIndex, type StylePack } from "@pixelworlds/style";
import { describe, expect, it } from "vitest";
import { emissiveMask, glowLayer } from "../src/glow";
import type { FrameInfo, LayerContext } from "../src/types";
import type { WeatherLayer } from "../src/weather";

/** The night glow (D-244): the style's emissive ramps, every shade but the outline, by night. */
describe("glowLayer", () => {
  const style = JSON.parse(readFileSync(new URL("../../../worlds/_styles/bay-area/style.json", import.meta.url), "utf8")) as StylePack;
  const palette = buildPalette(style);
  let redraws = 0;
  const ctx = { view: { world: { palette, style } }, invalidate: () => redraws++ } as unknown as LayerContext;

  it("glows the emissive ramps' shades but their outline, and nothing else", () => {
    const names = Object.keys(style.night!.emissive);
    expect(names.length).toBeGreaterThan(0);
    const mask = emissiveMask({ palette, style })!;
    const glowing = new Set<number>();
    for (const name of names) {
      const ramp = palette.rampIds.get(name)!;
      expect(mask[paletteIndex(ramp, 0)]).toBe(0);
      for (let s = 1; s < SHADES; s++) glowing.add(paletteIndex(ramp, s));
    }
    for (let i = 0; i < 256; i++) expect(mask[i], `index ${i}`).toBe(glowing.has(i) ? 1 : 0);
    expect(emissiveMask({ palette, style: { ...style, night: undefined } })).toBeNull();
  });

  it("passes the glow by night only, while on; a style with nothing lit leaves the layer out", () => {
    const glow = glowLayer({ radius: 4 });
    expect(glow.init(ctx)).toBe(true);
    expect(glow.screenPass({ night: false } as FrameInfo)).toBeNull();
    expect(glow.screenPass({ night: true } as FrameInfo)).toMatchObject({ type: "glow", frame: { strength: 1.5, radius: 4 } });
    glow.setEnabled(false);
    expect(redraws).toBe(1);
    expect(glow.screenPass({ night: true } as FrameInfo)).toBeNull();
    glow.restore({ enabled: true });
    expect(glow.serialize()).toEqual({ enabled: true });
    const dark = { view: { world: { palette, style: { ...style, night: undefined } } }, invalidate: () => {} } as unknown as LayerContext;
    expect(glowLayer().init(dark)).toBe(false);
  });

  it("spreads further and runs down the screen as the weather wets the ground (D-245)", () => {
    const weather = { enabled: true, state: { wet: 0 } } as unknown as WeatherLayer;
    const glow = glowLayer({ radius: 4, weather });
    glow.init(ctx);
    const dry = glow.screenPass({ night: true } as FrameInfo)!.frame;
    expect(dry.streak ?? 0).toBe(0);
    (weather.state as { wet: number }).wet = 1;
    const wet = glow.screenPass({ night: true } as FrameInfo)!.frame;
    expect(wet.radius).toBeGreaterThan(dry.radius);
    expect(wet.strength).toBeGreaterThan(dry.strength);
    expect(wet.streak).toBeGreaterThan(wet.radius);
    (weather as { enabled: boolean }).enabled = false;
    expect(glow.screenPass({ night: true } as FrameInfo)!.frame).toBe(dry);
  });
});
