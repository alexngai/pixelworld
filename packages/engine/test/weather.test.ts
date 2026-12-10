import { readFileSync } from "node:fs";
import { INDEX_SILHOUETTE, SHADES, WEATHERS, buildPalette, paletteIndex, type StylePack, type WeatherStyle } from "@pixelworlds/style";
import { describe, expect, it } from "vitest";
import {
  boltPoints,
  climateAt,
  climateWeather,
  cloudField,
  cloudSky,
  cloudWind,
  flashAt,
  gradePalette,
  mixWeather,
  weatherConditions,
  weatherGrade,
  weatherInks,
  weatherLayer,
} from "../src/weather";
import type { FrameInfo, LayerContext } from "../src/types";

const pack = (id: string) => JSON.parse(readFileSync(new URL(`../../../worlds/_styles/${id}/style.json`, import.meta.url), "utf8")) as StylePack;

/** Weather (D-245): conditions, the climate's spells, the palette's grade, what falls and lies, lightning. */
describe("weather", () => {
  const climate: WeatherStyle = {
    spellSeconds: 100,
    changeSeconds: 10,
    weathers: { fair: 1, fog: 1 },
    custom: { fog: { like: "mist", haze: 0.9, tint: "#808080" } },
  };

  it("names every pack's weathers and a climate's own, which start from one of them", () => {
    expect(weatherConditions("rain").rain).toBe(WEATHERS.rain.rain);
    expect(weatherConditions("nonsense")).toEqual(weatherConditions("fair"));
    const fog = weatherConditions("fog", climate);
    expect(fog).toMatchObject({ haze: 0.9, tint: [128, 128, 128], cover: WEATHERS.mist.cover });
  });

  it("turns from one weather to another; the ground slower, the wind the short way round", () => {
    const a = { ...weatherConditions("clear"), wind: { toward: 350, speed: 2 } };
    const b = { ...weatherConditions("snow"), wind: { toward: 10, speed: 4 } };
    const mid = mixWeather(a, b, 0.5, 0.1);
    expect(mid.snow).toBeCloseTo(b.snow / 2);
    expect(mid.snowCover).toBeCloseTo(0.1 * b.snowCover);
    expect(mid.wind.toward).toBeCloseTo(0);
    expect(mid.wind.speed).toBeCloseTo(3);
  });

  it("picks a climate's spells by weight from the clock alone, and turns between them without a jump", () => {
    const seen = new Set<string>();
    for (let n = 0; n < 200; n++) seen.add(climateWeather(climate, n, 3));
    expect([...seen].sort()).toEqual(["fair", "fog"]);
    expect(climateAt(climate, 1234.5, 3)).toEqual(climateAt(climate, 1234.5, 3));
    for (let n = 1; n < 20; n++) {
      const before = climateAt(climate, n * 100 - 1e-6, 3).state;
      const after = climateAt(climate, n * 100, 3).state;
      expect(after.haze).toBeCloseTo(before.haze, 5);
      expect(after.wet).toBeCloseTo(before.wet, 5);
    }
  });

  it("grades the palette: nothing for clear weather, half by night, the silhouette and what glows kept", () => {
    expect(weatherGrade(weatherConditions("clear"), false)).toBeNull();
    const rain = weatherConditions("rain");
    const day = weatherGrade(rain, false)!;
    const night = weatherGrade(rain, true)!;
    expect(day.multiply[0]).toBeLessThan(night.multiply[0]);
    expect(weatherGrade(weatherConditions("clear"), true, 1)!.add[0]).toBeGreaterThan(0);
    const style = pack("bay-area");
    const { rgba } = buildPalette(style);
    const kept = paletteIndex(1, 3);
    const out = gradePalette(rgba, day, new Set([kept]));
    for (const i of [kept, INDEX_SILHOUETTE]) expect([...out.subarray(i * 4, i * 4 + 4)]).toEqual([...rgba.subarray(i * 4, i * 4 + 4)]);
    const i = paletteIndex(2, 4);
    expect(out[i * 4]! + out[i * 4 + 1]! + out[i * 4 + 2]!).toBeLessThan(rgba[i * 4]! + rgba[i * 4 + 1]! + rgba[i * 4 + 2]!);
  });

  it("snows in the pack's snow ramp, a shade lighter; water takes none; glowing ramps take nothing", () => {
    const style = pack("sierra");
    const palette = buildPalette(style);
    const { remap, ink } = weatherInks(style, palette);
    const snow = palette.rampIds.get("snow")!;
    const water = palette.rampIds.get("water")!;
    const ground = [...palette.rampIds].find(([n, id]) => id !== snow && id !== water && !style.night?.emissive[n])![1];
    expect(remap[paletteIndex(ground, 2)]).toBe(paletteIndex(snow, 3));
    expect(remap[256 + paletteIndex(ground, 2)]).toBe(paletteIndex(ground, 1));
    expect(remap[512 + paletteIndex(ground, 2)]).toBe(paletteIndex(ground, 3));
    expect(remap[paletteIndex(ground, 0)]).toBe(0); // the outline is kept
    expect(remap[paletteIndex(water, 3)]).toBe(0);
    // a cloud's shadow darkens everything a shade, water too
    expect(remap[768 + paletteIndex(ground, 2)]).toBe(paletteIndex(ground, 1));
    expect(remap[768 + paletteIndex(water, 3)]).toBe(paletteIndex(water, 2));
    expect(ink[0]).toBe(paletteIndex(snow, SHADES - 1));
    for (const name of Object.keys(style.night?.emissive ?? {})) {
      const id = palette.rampIds.get(name)!;
      for (let s = 0; s < SHADES; s++) for (const row of [0, 1, 2, 3]) expect(remap[row * 256 + paletteIndex(id, s)]).toBe(0);
    }
  });

  it("strikes as two pulses and a fade; a bolt runs from its top to where it strikes, with branches", () => {
    expect(flashAt(-0.1)).toBe(0);
    expect(flashAt(0.03)).toBe(1);
    expect(flashAt(0.1)).toBeLessThan(flashAt(0.15));
    expect(flashAt(0.8)).toBe(0);
    const bolt = boltPoints([100, 0], [120, 200], 5);
    expect(bolt.length).toBeLessThanOrEqual(48);
    expect([bolt[0], bolt[1]]).toEqual([100, 0]);
    expect([bolt[22], bolt[23]]).toEqual([120, 200]);
    expect([...bolt].filter((v) => v < -1e8).length).toBe(2);
  });

  it("holds a weather or turns to it; lightning comes from the clock; the clock and choice are saved", async () => {
    const style = pack("bay-area");
    let redraws = 0;
    const ctx = {
      view: { world: { palette: buildPalette(style), style }, query: { heightAt: () => 0, coarseHeightAt: () => null } },
      invalidate: () => redraws++,
    } as unknown as LayerContext;
    const layer = weatherLayer({ weather: "clear" });
    expect(await layer.init(ctx)).toBe(true);
    expect(layer.weathers).toContain("marine-layer");
    layer.set({ weather: "rain", over: 10 });
    layer.update(5);
    expect(layer.state.rain).toBeGreaterThan(0);
    expect(layer.state.rain).toBeLessThan(WEATHERS.rain.rain);
    layer.update(30);
    expect(layer.state.rain).toBe(WEATHERS.rain.rain);
    expect(redraws).toBeGreaterThan(0);

    const frame = {
      night: false,
      renderScale: 1,
      focus: { x: 0, y: 0, h: 0 },
      view: { left: -200, top: -200, width: 400, height: 400 },
      project: (x: number, y: number, h: number) => ({ sx: 16 * (x - y), sy: 8 * (x + y) - 4 * h, depth: 0 }),
      isDrawn: () => true,
    } as unknown as FrameInfo;
    const pass = layer.screenPass(frame)!;
    expect(pass.type).toBe("weather");
    expect(pass.frame).toMatchObject({ rain: WEATHERS.rain.rain, wet: 1 });
    expect(pass.grade).not.toBeNull();

    // a storm strikes at the same times in every view
    const strikes = (seed: number) => {
      const l = weatherLayer({ weather: "storm", seed });
      void l.init(ctx);
      const at: number[] = [];
      for (let t = 0; t < 120; t += 0.05) {
        l.update(0.05);
        l.screenPass(frame);
        if (l.strike && l.strike.age < 0.05) at.push(Math.round(l.time * 100));
      }
      return at;
    };
    expect(strikes(1).length).toBeGreaterThan(4);
    expect(strikes(1)).toEqual(strikes(1));
    expect(strikes(1)).not.toEqual(strikes(2));

    expect(layer.serialize()).toMatchObject({ weather: "rain", enabled: true });
    layer.restore({ weather: "snow", time: 3 });
    expect(layer.state.snow).toBe(WEATHERS.snow.snow);
    expect(layer.time).toBe(3);
  });

  it("grows one cloud field: the same for every view, carried by the wind", () => {
    const sky = cloudSky(weatherConditions("storm"), [3, 4], 50);
    expect(sky.cover).toBeLessThanOrEqual(0.35);
    const values = Array.from({ length: 900 }, (_, i) => cloudField(sky, (i % 30) * 7.3, Math.floor(i / 30) * 5.1).value);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThan(1);
    const cloudy = values.filter((v) => v > sky.threshold).length / values.length;
    expect(cloudy).toBeGreaterThan(0.1);
    expect(cloudy).toBeLessThan(0.6);
    expect(cloudField(sky, 30, 40)).toEqual(cloudField({ ...sky }, 30, 40));
    // carried: the same cloud, as far on as the drift
    expect(cloudField({ ...sky, drift: [13, 2] }, 40, 38).value).toBeCloseTo(cloudField(sky, 30, 40).value, 9);
  });

  it("drifts its clouds from the clock: a held weather's wind × it, the climate's spells' summed without a jump, a new choice carrying on", async () => {
    const style = pack("bay-area");
    const ctx = (s: StylePack) =>
      ({ view: { world: { palette: buildPalette(s), style: s }, query: { heightAt: () => 0, coarseHeightAt: () => null } }, invalidate: () => {} }) as unknown as LayerContext;
    const held = weatherLayer({ weather: "rain", time: 100 });
    await held.init(ctx(style));
    const [wx, wy] = cloudWind(weatherConditions("rain"));
    expect(held.drift[0]).toBeCloseTo(100 * wx);
    expect(held.drift[1]).toBeCloseTo(100 * wy);
    const before = held.drift;
    held.set({ weather: "storm", over: 6 });
    expect(held.drift[0]).toBeCloseTo(before[0], 9);
    held.update(10);
    const [sx] = cloudWind(weatherConditions("storm"));
    expect(held.drift[0]).toBeCloseTo(before[0] + 10 * sx, 6);

    const withClimate = { ...style, atmosphere: { ...style.atmosphere, weather: climate } } as StylePack;
    const at = async (time: number) => {
      const l = weatherLayer({ time, seed: 3 });
      await l.init(ctx(withClimate));
      return l.drift;
    };
    // over a spell's turn and from one spell to the next, no jump
    for (const t of [100, 105, 300, 1000, 1007]) {
      const [a, b] = [await at(t - 1e-4), await at(t + 1e-4)];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-3);
    }
    // a view stepped there agrees with one set there
    const stepped = weatherLayer({ seed: 3 });
    await stepped.init(ctx(withClimate));
    for (let i = 0; i < 2500; i++) stepped.update(0.2);
    const set = await at(stepped.time);
    expect(stepped.drift[0]).toBeCloseTo(set[0], 6);
    expect(stepped.drift[1]).toBeCloseTo(set[1], 6);

    // colours from the palette's whitest ramp: darker undersides in a storm, the night palette's by night
    const fair = weatherLayer({ weather: "fair" });
    await fair.init(ctx(style));
    const sum = (c: readonly number[]) => c[0]! + c[1]! + c[2]!;
    expect(sum(held.cloudColours(false).shade)).toBeLessThan(sum(fair.cloudColours(false).shade));
    expect(fair.cloudColours(true).lit).not.toEqual(fair.cloudColours(false).lit);
    // the dust's as its grains are drawn; by night the city's light, from the style's first glowing ramp
    const dust = weatherLayer({ weather: "dust" });
    await dust.init(ctx(style));
    const { dust: grains } = dust.cloudColours(false);
    expect(grains[0]).toBeGreaterThan(grains[2]); // tan
    expect(fair.cloudColours(false).glow).toBeNull();
    const night = buildPalette(style, "night").rgba;
    const i = paletteIndex(buildPalette(style).rampIds.get(Object.keys(style.night!.emissive)[0]!)!, SHADES - 2) * 4;
    expect(fair.cloudColours(true).glow).toEqual([night[i], night[i + 1], night[i + 2]]);
    const dark = weatherLayer({ weather: "fair" });
    await dark.init(ctx({ ...style, night: { ...style.night!, emissive: {} } }));
    expect(dark.cloudColours(true).glow).toBeNull();
  });
});
