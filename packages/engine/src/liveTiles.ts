/** The live view's renderer (D-236, `live.ts`): loaded by the view on first use, so the baker stays in the bake worker until then. */
import { EDGE_NEIGHBOR, STEP_WORLD, SUN_DIR, unprojectView, type Projection } from "@pixelworlds/grid";
import { Baker, lightBasis, type BakeScene, type LivePart, type LiveShadow, type LiveTarget, type StyleParams } from "@pixelworlds/bake";
import type { LiveTileRef } from "./live";
import type { GpuImage } from "./runtime/compositor";

/** Live scenes kept on the GPU (bytes): past it, the least recently drawn go. */
const LIVE_BUDGET_BYTES = 384 * 2 ** 20;

interface Kept {
  scene: BakeScene | null;
  bytes: number;
  used: number;
}

/** The sun of a view turned `yaw` degrees from rotation 0, in the world (as a bake in a yawed projection lights it). */
function sunAt(yaw: number): [number, number, number] {
  const q = ((yaw % 360) + 360) % 360;
  const [c, s] = q === 0 ? [1, 0] : q === 90 ? [0, 1] : q === 180 ? [-1, 0] : q === 270 ? [0, -1] : [Math.cos((q * Math.PI) / 180), Math.sin((q * Math.PI) / 180)];
  return [SUN_DIR[0] * c + SUN_DIR[1] * s, -SUN_DIR[0] * s + SUN_DIR[1] * c, SUN_DIR[2]];
}

export class LiveTiles {
  private readonly baker: Baker;
  private readonly kept = new Map<string, Kept>();
  private readonly meshing = new Set<string>();
  private bytes = 0;
  private frameNo = 0;
  /** Bumped when every scene is let go: those meshing then are let go when they come. */
  private epoch = 0;
  private target: LiveTarget | null = null;
  private shadow: LiveShadow | null = null;
  private shadowKey = "";
  private image: GpuImage | null = null;

  constructor(
    gl: WebGL2RenderingContext,
    style: StyleParams,
    private readonly tileSize: number,
    private readonly renderScale: number,
    /** A tile's scene, meshed by a bake worker (`BakeService.meshLive`). */
    private readonly mesh: (tx: number, ty: number) => Promise<BakeScene | null>,
    /** A scene came. */
    private readonly onMeshed: () => void,
  ) {
    this.baker = new Baker(gl);
    this.baker.setStyle(style);
  }

  /** Ask for tiles' scenes (nearest first); how many of the visible ones aren't here yet. */
  want(tiles: readonly LiveTileRef[]): number {
    let missing = 0;
    for (const t of tiles) {
      const k = `${t.tx},${t.ty}`;
      const kept = this.kept.get(k);
      if (kept) {
        kept.used = this.frameNo;
        continue;
      }
      if (t.visible) missing++;
      if (this.meshing.has(k)) continue;
      this.meshing.add(k);
      const epoch = this.epoch;
      void this.mesh(t.tx, t.ty).then((scene) => {
        if (epoch !== this.epoch) {
          if (scene) this.baker.releaseScene(scene);
          return;
        }
        this.meshing.delete(k);
        const bytes = scene ? sceneBytes(scene) : 0;
        this.kept.set(k, { scene, bytes, used: this.frameNo });
        this.bytes += bytes;
        this.evict();
        this.onMeshed();
      });
    }
    return missing;
  }

  /** Let tiles' scenes go (edited: meshed again when next asked for); all of them if none are given. */
  forget(tiles?: readonly (readonly [number, number])[]): void {
    this.shadowKey = "";
    if (!tiles) {
      for (const k of this.kept.values()) if (k.scene) this.baker.releaseScene(k.scene);
      this.kept.clear();
      this.meshing.clear();
      this.bytes = 0;
      this.epoch++;
      return;
    }
    for (const [tx, ty] of tiles) {
      const k = `${tx},${ty}`;
      const kept = this.kept.get(k);
      if (!kept) continue;
      if (kept.scene) this.baker.releaseScene(kept.scene);
      this.bytes -= kept.bytes;
      this.kept.delete(k);
    }
  }

  /**
   * Draw a frame of the tiles here of `tiles` (the visible ones; all of them cast shadows) at `projection` (rotation 0),
   * `width` × `height` art px from (`left`, `top`), lit as a view turned `yaw` degrees from rotation 0 is. The image is
   * the compositor's to draw as a tile's until the next frame draws over it.
   */
  draw(tiles: readonly LiveTileRef[], f: { projection: Projection; yaw: number; left: number; top: number; width: number; height: number }): GpuImage {
    this.frameNo++;
    const rs = this.renderScale;
    const ts = this.tileSize;
    const here = tiles.flatMap((t) => {
      const k = this.kept.get(`${t.tx},${t.ty}`);
      if (!k) return [];
      k.used = this.frameNo;
      return k.scene ? [{ t, scene: k.scene }] : [];
    });
    const all: (LivePart & { visible: boolean })[] = here.map(({ t, scene }) => ({ scene, owned: { x0: t.tx * ts, y0: t.ty * ts, x1: (t.tx + 1) * ts, y1: (t.ty + 1) * ts }, visible: t.visible }));
    const proj = f.projection;
    // walls facing the camera: the way to it over the ground, across the screen's axes the way depth grows
    const [px, py, pd] = [proj.x, proj.y, proj.d];
    let toward = [px[1] * py[2] - px[2] * py[1], px[2] * py[0] - px[0] * py[2], px[0] * py[1] - px[1] * py[0]];
    if (toward[0]! * pd[0] + toward[1]! * pd[1] + toward[2]! * pd[2] < 0) toward = toward.map((v) => -v);
    const front = EDGE_NEIGHBOR.flatMap(([ex, ey], e) => (ex * toward[0]! + ey * toward[1]! > 1e-6 ? [e] : []));

    // the shadow map: again when the sun turns or the tiles casting change
    const key = `${f.yaw}|${here.map((p) => `${p.t.tx},${p.t.ty}`).join(";")}`;
    if (key !== this.shadowKey && here.length) {
      this.shadowKey = key;
      const basis = lightBasis(sunAt(f.yaw));
      // the light's bounds from the tiles' boxes, not every vertex: a sun that turns can't afford a pass over them
      const lb = { rect: [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number], depth: [Infinity, -Infinity] as [number, number] };
      for (const { t } of here)
        for (const x of [t.tx * ts * rs, (t.tx + 1) * ts * rs])
          for (const y of [t.ty * ts * rs, (t.ty + 1) * ts * rs])
            for (const h of [t.lo, t.hi]) {
              const p = [x, y, h * STEP_WORLD];
              const [lx, ly, d] = [basis.right, basis.up, basis.sun].map((a) => a[0] * p[0]! + a[1] * p[1]! + a[2] * p[2]!) as [number, number, number];
              lb.rect = [Math.min(lb.rect[0], lx), Math.min(lb.rect[1], ly), Math.max(lb.rect[2], lx), Math.max(lb.rect[3], ly)];
              lb.depth = [Math.min(lb.depth[0], d), Math.max(lb.depth[1], d)];
            }
      const pad = 0.5 * rs;
      lb.rect = [lb.rect[0] - pad, lb.rect[1] - pad, lb.rect[2] + pad, lb.rect[3] + pad];
      lb.depth = [lb.depth[0] - 0.5, lb.depth[1] + 0.5];
      this.shadow = this.baker.liveShadow(all, basis, lb, 0.03 * rs, front, this.shadow);
    }
    // the depths on screen: its corners at the lowest and highest ground in view
    // ponytail: a view more than 256 deep (far out, steep hills) clamps the far part's depth; split it in bands if that shows
    const lo = Math.min(...tiles.map((t) => t.lo));
    const hi = Math.max(...tiles.map((t) => t.hi));
    let dmin = Infinity;
    let dmax = -Infinity;
    for (const sx of [f.left, f.left + f.width])
      for (const sy of [f.top, f.top + f.height])
        for (const h of [lo, hi]) {
          const [u, v] = unprojectView(sx, sy, h, proj);
          const d = proj.d[0] * u + proj.d[1] * v + proj.d[2] * h;
          dmin = Math.min(dmin, d);
          dmax = Math.max(dmax, d);
        }
    const depthRange: [number, number] = [dmin - 1, dmax + 1];
    this.target = this.baker.liveFrame(all.filter((p) => p.visible), { projection: proj, origin: [f.left, f.top], width: f.width, height: f.height, depthRange, front }, this.shadow, this.target);
    const image = { left: f.left, top: f.top, width: f.width, height: f.height, depthBase: Math.floor(depthRange[0]), pixels: NO_PIXELS };
    this.image = { texture: this.target.out, image };
    return this.image;
  }

  dispose(): void {
    this.forget();
    if (this.target) this.baker.freeLive(this.target);
    if (this.shadow) this.baker.freeLive(this.shadow);
    this.target = null;
    this.shadow = null;
    this.image = null;
  }

  /** Past the budget: the least recently drawn scenes go (not this frame's). */
  private evict(): void {
    if (this.bytes <= LIVE_BUDGET_BYTES) return;
    const old = [...this.kept.entries()].filter(([, k]) => k.used < this.frameNo).sort((a, b) => a[1].used - b[1].used);
    for (const [key, k] of old) {
      if (this.bytes <= LIVE_BUDGET_BYTES * 0.8) break;
      if (k.scene) this.baker.releaseScene(k.scene);
      this.bytes -= k.bytes;
      this.kept.delete(key);
    }
  }
}

const NO_PIXELS = new Uint8Array(0);

/** The bytes a scene's buffers take on the GPU (fields' textures roughly: their arrays). */
function sceneBytes(scene: BakeScene): number {
  let n = 0;
  const arrays = (o: object) => {
    for (const v of Object.values(o)) if (ArrayBuffer.isView(v)) n += v.byteLength;
  };
  for (const m of scene.meshes) arrays(m);
  for (const b of scene.batches) {
    arrays(b.mesh);
    arrays(b);
  }
  for (const f of scene.faces ?? []) n += f.data.byteLength + (f.texels?.byteLength ?? 0);
  for (const f of scene.fields ?? []) arrays(f);
  return n;
}
