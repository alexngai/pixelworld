// pixelworld.site, built into one directory for GitHub Pages (D-142):
//
//   _site/              the site's pages (this app)
//   _site/view/         the viewer (apps/web)
//   _site/play/         the example game (apps/game)
//
// World packages live on Cloudflare R2 (worlds.pixelworld.site), pinned by
// worlds.lock.json. Start tiles (tools/prebake.mjs) are copied into
// _site/<world>/start-tiles.bin by CI (or locally if present in fixtures/).
//
//   pnpm site:build [--out <dir>]
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const i = process.argv.indexOf("--out");
const out = `${i > 0 ? resolve(process.argv[i + 1]) : `${repo}_site`}/`;

rmSync(out, { recursive: true, force: true });
await build({ root: fileURLToPath(new URL(".", import.meta.url)), logLevel: "warn", build: { outDir: out, emptyOutDir: true } });
for (const [app, base] of [["web", "/view/"], ["game", "/play/"]])
  await build({ root: `${repo}apps/${app}`, base, publicDir: false, logLevel: "warn", build: { outDir: `${out}${base.slice(1)}`, emptyOutDir: true } });

// Copy any locally pre-baked start-tiles.bin beside the site (CI adds its own in site.yml).
let startPacks = 0;
if (existsSync(`${repo}fixtures`)) {
  for (const d of readdirSync(`${repo}fixtures`, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith("exp-") || d.name.startsWith("_")) continue;
    const pack = `${repo}fixtures/${d.name}/start-tiles.bin`;
    if (!existsSync(pack)) continue;
    mkdirSync(`${out}${d.name}`, { recursive: true });
    cpSync(pack, `${out}${d.name}/start-tiles.bin`);
    startPacks++;
  }
}
console.log(`site: ${out} (the pages, /view/, /play/, ${startPacks} local start-tile packs; worlds from R2)`);
