import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { bakeCode } from "../../tools/bake-code.mjs";

/**
 * The three demos on one server (D-143), as play.pixelworld.site runs them:
 * `pnpm --filter @pixelworlds/demos build` builds their pages
 * (dist/client: /dogfight/, /race/ and /rts/, a page linking them at /;
 * Skyline Tactics, apps/tactics, is built into /tactics/ by its own config, D-184)
 * and one server for all their rooms and lobbies (dist/server/serve.js, one
 * file, everything bundled), which `pnpm --filter @pixelworlds/demos start`
 * runs. World packages are served directly from Cloudflare R2 at the hashes
 * pinned in `worlds.lock.json`, shared by the built pages and server.
 */

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/** This build (D-143): in the pages (`import.meta.env.PLAY_BUILD`, sent when they join a room) and in version.txt beside them, which the server reads. */
const BUILD = Date.now().toString(36);

const versionFile: Plugin = {
  name: "demos-version",
  apply: (_, env) => env.command === "build" && !env.isSsrBuild,
  writeBundle(out) {
    writeFileSync(`${out.dir}/version.txt`, BUILD);
  },
};

export default defineConfig(({ isSsrBuild }) => ({
  root: here("src"),
  publicDir: false,
  worker: { format: "es" },
  plugins: [bakeCode(), versionFile], // the bake code's identity keys the tile cache (D-072)
  define: isSsrBuild ? undefined : { "import.meta.env.PLAY_BUILD": JSON.stringify(BUILD) },
  ssr: isSsrBuild ? { noExternal: true, target: "node" as const } : undefined,
  build: {
    outDir: isSsrBuild ? here("dist/server") : here("dist/client"),
    emptyOutDir: true,
    rollupOptions: isSsrBuild
      ? undefined
      : { input: { index: here("src/index.html"), dogfight: here("src/dogfight/index.html"), race: here("src/race/index.html"), rts: here("src/rts/index.html") } },
  },
}));
