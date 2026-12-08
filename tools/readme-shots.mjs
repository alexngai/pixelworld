// The README's screenshots (docs/images/readme/), taken from the viewer.
//   pnpm dev                                   # the viewer, on :5173
//   node tools/readme-shots.mjs [name ...]     # all of them, or those named
// VIEWER=http://localhost:5283 points it at another port; OUT=<dir> writes elsewhere.
// The README shows each at half its width in the file: a pixel to a pixel on a
// high-DPI screen. The hero is taken at twice the size (scale 2), sharp on any screen.
// Each is saved with a palette of its own colours (a view has a few hundred at most;
// lossless), through Pillow under uv when uv is on the PATH.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// w × h: the view in CSS pixels (default 800 × 450); zoom: the viewer's zoom at that size
export const SHOTS = [
  { name: "hero-golden-gate-fog", world: "sf-fly", at: "-122.4783,37.8150", zoom: 1, fog: true, scale: 2 },
  // San Francisco
  { name: "sf-chinatown", world: "sf-walk", at: "-122.4065,37.7955", zoom: 2, rot: 1 },
  { name: "sf-painted-ladies", world: "sf-walk", at: "-122.4322,37.7766", zoom: 4, rot: 3 },
  { name: "sf-lombard", world: "sf-walk", at: "-122.4187,37.8021", zoom: 3 },
  { name: "sf-hills", world: "sf", at: "-122.4300,37.7800", zoom: 1 },
  { name: "sf-golden-gate", world: "sf-fly", at: "-122.4783,37.8150", zoom: 1, rot: 1 },
  { name: "sf-downtown-night", world: "sf-fly", at: "-122.4100,37.7900", zoom: 1, night: true },
  // New York
  { name: "nyc-central-park", world: "nyc-walk", at: "-73.9740,40.7660", zoom: 2 },
  { name: "nyc-battery", world: "nyc-walk", at: "-74.0160,40.7035", zoom: 1 },
  { name: "nyc-village", world: "nyc-walk", at: "-74.0010,40.7340", zoom: 2 },
  { name: "nyc-brownstones", world: "nyc-walk", at: "-74.0040,40.7350", zoom: 3 },
  { name: "nyc-bridges", world: "nyc", at: "-73.9950,40.7060", zoom: 1, rot: 3 },
  { name: "nyc-midtown-night", world: "nyc", at: "-73.9840,40.7550", zoom: 1, night: true },
  // Kyoto
  { name: "kyoto-yasaka", world: "kyoto-walk", at: "135.7790,34.9986", zoom: 2 },
  { name: "kyoto-yasaka-shrine", world: "kyoto-walk", at: "135.7785,35.0037", zoom: 3 },
  { name: "kyoto-shoseien", world: "kyoto-walk", at: "135.7625,34.9915", zoom: 2 },
  { name: "kyoto-kamo", world: "kyoto-walk", at: "135.7712,35.0050", zoom: 2 },
  { name: "kyoto-nanzenji", world: "kyoto", at: "135.7935,35.0110", zoom: 2 },
  { name: "kyoto-gion-night", world: "kyoto-walk", at: "135.7750,35.0030", zoom: 2, night: true },
  // Hong Kong
  { name: "hk-waterfront", world: "hongkong", at: "114.1560,22.2850", zoom: 1, rot: 1 },
  { name: "hk-wanchai", world: "hongkong", at: "114.1730,22.2790", zoom: 1, rot: 2 },
  { name: "hk-central-night", world: "hongkong", at: "114.1620,22.2800", zoom: 1, night: true },
  { name: "hk-peak", world: "hongkong-island", at: "114.1480,22.2720", zoom: 1, rot: 2 },
  { name: "hk-aberdeen", world: "hongkong-island", at: "114.1560,22.2465", zoom: 2 },
  { name: "hk-man-mo", world: "hongkong-island", at: "114.15015,22.28385", zoom: 3, rot: 2 },
  // Paris, Tokyo, the Southwest
  { name: "paris-eiffel", world: "paris-walk", at: "2.2933,48.8596", zoom: 1, h: 700 },
  { name: "paris-cite", world: "paris-walk", at: "2.3480,48.8535", zoom: 1, h: 700 },
  { name: "paris-opera", world: "paris-walk", at: "2.3317,48.8715", zoom: 2 },
  { name: "tokyo-shinjuku", world: "tokyo-walk", at: "139.6930,35.6880", zoom: 1 },
  { name: "sw-grand-canyon", world: "southwest-fly", at: "-112.1130,36.0560", zoom: 1 },
  { name: "sw-hoover-dam", world: "southwest", at: "-114.7377,36.0160", zoom: 1 },
  // the national parks, and the multiplayer demos' places (pixelworld.site, D-142)
  { name: "park-yosemite", world: "yosemite", at: "-119.6000,37.7350", zoom: 1 },
  { name: "park-zion", world: "zion-walk", at: "-112.9572,37.2506", zoom: 1 },
  { name: "park-arches", world: "arches-walk", at: "-109.5640,38.7010", zoom: 2 },
  { name: "park-glacier", world: "glacier-fly", at: "-113.7300,48.7500", zoom: 1, rot: 1 },
  { name: "park-yellowstone", world: "yellowstone-walk", at: "-110.8382,44.5251", zoom: 2 },
  { name: "demo-strip", world: "southwest", at: "-115.1728,36.1147", zoom: 2 },
  { name: "demo-presidio", world: "sf", at: "-122.4660,37.8000", zoom: 1 },
  // one place in four rotations
  ...[0, 1, 2, 3].map((rot) => ({ name: `rot-${rot}`, world: "kyoto-walk", at: "135.7790,34.9986", zoom: 2, rot })),
  // one place at each scale level
  { name: "level-fly", world: "sf-fly", at: "-122.4100,37.7980", zoom: 1 },
  { name: "level-drive", world: "sf", at: "-122.4100,37.7980", zoom: 1 },
  { name: "level-walk", world: "sf-walk", at: "-122.4100,37.7980", zoom: 1 },
];

// a palette of the image's own colours, when it has 256 or fewer
const PALETTE = `
import sys
from PIL import Image
for f in sys.argv[1:]:
    im = Image.open(f).convert("RGB")
    cs = im.getcolors(256)
    if cs is None:
        continue
    index = {bytes(c): i for i, (_, c) in enumerate(cs)}
    rgb = im.tobytes()
    p = Image.frombytes("P", im.size, bytes(index[rgb[i : i + 3]] for i in range(0, len(rgb), 3)))
    p.putpalette([v for _, c in cs for v in c])
    p.save(f, optimize=True)
`;

const base = process.env.VIEWER ?? "http://localhost:5173";
const out = process.env.OUT ?? fileURLToPath(new URL("../docs/images/readme/", import.meta.url));
const only = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const files = [];
const browser = await chromium.launch();
for (const s of SHOTS.filter((s) => !only.length || only.includes(s.name))) {
  const scale = Number(process.env.SCALE ?? s.scale ?? 1);
  const W = (s.w ?? 800) * scale, H = (s.h ?? 450) * scale;
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const q = new URLSearchParams({
    world: `/${s.world}/`, at: s.at, zoom: String(s.zoom * scale), rot: String(s.rot ?? 0),
    w: String(W), h: String(H), hud: "0", marker: "0", cache: "0",
    traffic: s.traffic ? "1" : "0", fog: s.fog ? "1" : "0", splats: "0",
  });
  if (s.night) q.set("palette", "night");
  const t = Date.now();
  await page.goto(`${base}/?${q}`);
  await page.waitForFunction(() => window.__pixelworld !== undefined, null, { timeout: 600_000 });
  await page.evaluate(() => window.__pixelworld.ready());
  await page.waitForTimeout(s.traffic ? 6000 : 500);
  const file = `${out}/${s.name}.png`;
  await page.locator("#view").screenshot({ path: file });
  files.push(file);
  console.log(`${s.name} ${((Date.now() - t) / 1000).toFixed(0)} s`);
  await page.close();
}
await browser.close();

try {
  execFileSync("uv", ["run", "--no-project", "--quiet", "--with", "pillow", "python", "-c", PALETTE, ...files], { stdio: "inherit" });
} catch {
  console.warn("uv or Pillow unavailable: the PNGs keep their full colour (larger files)");
}
