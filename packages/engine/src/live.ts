/**
 * Live view, a prototype (`@pixelworlds/engine/live`): the world drawn every frame at any yaw, pitch and scale with the
 * bake's own passes (shadow map, G-buffer, composite), nothing baked or read back. It answers what a free camera would cost:
 *
 *   const live = new LiveView(gl, view.tools.liveSource(), palette);
 *   await live.build(352, 96, 416, 160);         // mesh a rectangle of cells once (one scene, sun fixed in the world)
 *   live.frame({ x: 384, y: 128, yaw: 20, pitch: 40 });
 *   live.bench({ x: 384, y: 128, yaw: 20, pitch: 40 });
 *
 * Not done here: streaming and level of detail (one scene, meshed whole), true perspective (the bake's shaders take a
 * linear projection), patterns and dithers anchored to the world (the G-buffer's are anchored to screen pixels, so they
 * crawl as the camera turns), hero paint, sprites, fog and the compositor's own passes.
 */
import { EDGE_NEIGHBOR, ISO_PROJECTION, STEP_WORLD, SUN_DIR, yawProjection, type Projection } from "@pixelworlds/grid";
import { compileProgram, forEachScenePoint, lightBasis, packFaces, type BakeScene, type LiveShadow, type LiveTarget } from "@pixelworlds/bake";
import { BakeHost } from "./runtime/bakeHost";
import type { LiveSource } from "./types";

export interface LiveCamera {
  /** The cell in the middle of the view, and its height in steps (default 0). */
  x: number;
  y: number;
  h?: number;
  /** Degrees about the vertical from the 2:1 view's rotation 0. */
  yaw?: number;
  /** Degrees down from level (the 2:1 view's is 30; 90 is from above). */
  pitch?: number;
  /** Screen px per 2:1 px (1: as baked; 0.5 shows twice as far, two cells a pixel's width). */
  scale?: number;
}

export interface LiveStats {
  cells: number;
  meshMs: number;
  triangles: number;
  vertices: number;
  /** Vertex attributes, instances and texel textures (field textures not counted). */
  meshMB: number;
  uploadMs: number;
  shadowMs: number;
  shadowSize: [number, number];
  /** With `pack`: rectangles stored a record each (bake/faces.ts), what packing took, and the meshes' bytes before. */
  packed?: { faces: number; restTriangles: number; packMs: number; meshMBBefore: number };
  /** The scene's meshes before packing: vertices by kind. */
  parts: Record<string, number>;
}

const PAL_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uOut;
uniform sampler2D uPal;
out vec4 o;
void main() {
  ivec2 size = textureSize(uOut, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 c = texelFetch(uOut, ivec2(p.x, size.y - 1 - p.y), 0);
  int i = c.a > 0.5 ? int(c.r * 255.0 + 0.5) : 0;
  o = vec4(texelFetch(uPal, ivec2(i, 0), 0).rgb, 1.0);
}
`;
const FULL_VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** The 2:1 view's projection pitched to `pitch` degrees and scaled; depth in the 2:1 view's units (outlines keep their threshold). */
export function liveProjection(pitch = 30, yaw = 0, scale = 1): Projection {
  const p = (pitch * Math.PI) / 180;
  const c30 = Math.cos(Math.PI / 6);
  const base: Projection = {
    x: [ISO_PROJECTION.x[0] * scale, ISO_PROJECTION.x[1] * scale, 0],
    y: [16 * Math.sin(p) * scale, 16 * Math.sin(p) * scale, (-16 * Math.cos(p) * scale) / Math.sqrt(3)],
    d: [Math.cos(p) / c30, Math.cos(p) / c30, Math.sin(p) / c30 / Math.sqrt(3)],
  };
  return yawProjection(base, yaw);
}

export class LiveView {
  readonly host: BakeHost;
  scene: BakeScene | null = null;
  stats: LiveStats | null = null;
  private shadow: LiveShadow | null = null;
  private target: LiveTarget | null = null;
  private box: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  private readonly pal: WebGLTexture;
  private readonly palProg: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly rs: number;

  constructor(
    readonly gl: WebGL2RenderingContext,
    private readonly source: LiveSource,
    palette: Uint8Array | readonly number[],
  ) {
    this.host = new BakeHost(gl, () => {});
    this.host.handle(source.init);
    this.rs = source.init.renderScale ?? 1;
    this.palProg = compileProgram(gl, FULL_VS, PAL_FS);
    this.vao = gl.createVertexArray()!;
    const rgba = new Uint8Array(256 * 4);
    rgba.set(Array.from(palette).slice(0, 256 * 4));
    this.pal = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.pal);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Mesh cells [x0, x1) × [y0, y1) as one scene (anything before is let go), upload it and draw its shadow map. */
  async build(x0: number, y0: number, x1: number, y1: number, opts: { pack?: boolean } = {}): Promise<LiveStats> {
    const baker = this.host.baker;
    if (this.scene) baker.releaseScene(this.scene);
    const slice = await this.source.slice(x0, y0, x1, y1);
    let t0 = performance.now();
    const scene = this.host.buildScene(this.source.init, slice, { x0, y0, x1, y1 }, [], 0);
    const meshMs = performance.now() - t0;
    this.scene = scene;
    // the scene's box, in render units and steps: its depth range in any projection
    const b: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    forEachScenePoint(scene, (x, y, h) => {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (h < b[2]) b[2] = h;
      if (x > b[3]) b[3] = x;
      if (y > b[4]) b[4] = y;
      if (h > b[5]) b[5] = h;
    });
    this.box = b;
    const parts: Record<string, number> = {};
    scene.meshes.forEach((m, i) => (parts[m.primitive === "lines" ? "lines" : m.faceUv ? "objects" : `mesh${i}`] = m.vertexCount));
    parts.batchVertices = scene.batches.reduce((n, b) => n + b.mesh.vertexCount, 0);
    parts.batchInstances = scene.batches.reduce((n, b) => n + b.offsets.length / 3, 0);
    parts.fieldMicroCells = (scene.fields ?? []).reduce((n, f) => n + f.width * f.height * f.k * f.k, 0);
    let packed: LiveStats["packed"];
    if (opts.pack) {
      const before = sceneSize(scene).meshMB;
      t0 = performance.now();
      const meshes: typeof scene.meshes = [];
      const faces: NonNullable<BakeScene["faces"]> = [];
      for (const m of scene.meshes) {
        if (m.primitive === "lines") {
          meshes.push(m);
          continue;
        }
        const p = packFaces(m);
        if (p.faces) faces.push(p.faces);
        if (p.rest) meshes.push(p.rest);
      }
      scene.meshes = meshes;
      scene.faces = faces;
      packed = {
        faces: faces.reduce((n, f) => n + f.count, 0),
        restTriangles: meshes.reduce((n, m) => n + (m.primitive === "lines" ? 0 : m.vertexCount / 3), 0),
        packMs: performance.now() - t0,
        meshMBBefore: before,
      };
    }
    const gl = this.gl;
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    // upload: a frame's worth of draws with nothing kept
    t0 = performance.now();
    for (const m of scene.meshes) baker.upload(m);
    for (const bt of scene.batches) baker.uploadBatch(bt);
    for (const f of scene.fields ?? []) baker.uploadField(f);
    for (const fs of scene.faces ?? []) baker.uploadFaces(fs);
    sync();
    const uploadMs = performance.now() - t0;
    t0 = performance.now();
    this.drawShadow();
    sync();
    const shadowMs = performance.now() - t0;
    this.stats = { cells: (x1 - x0) * (y1 - y0), meshMs, ...sceneSize(scene), uploadMs, shadowMs, shadowSize: this.shadow!.size, parts, ...(packed ? { packed } : {}) };
    return this.stats;
  }

  /** The shadow map again (a sun that moves, or one that turns with the camera, pays this a frame); `texel` in cells. */
  drawShadow(sun: readonly [number, number, number] = SUN_DIR, texel = 0.03): void {
    const scene = this.scene!;
    const basis = lightBasis(sun);
    const rs = this.rs;
    // the light's bounds from the scene's box (8 corners), not every vertex: a sun that moves can't afford a pass over them
    const [bx0, by0, bh0, bx1, by1, bh1] = this.box;
    const lb = { rect: [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number], depth: [Infinity, -Infinity] as [number, number] };
    for (const x of [bx0, bx1]) for (const y of [by0, by1]) for (const h of [bh0, bh1]) {
      const p = [x, y, h * STEP_WORLD];
      const [lx, ly, t] = [basis.right, basis.up, basis.sun].map((a) => a[0] * p[0]! + a[1] * p[1]! + a[2] * p[2]!) as [number, number, number];
      lb.rect = [Math.min(lb.rect[0], lx), Math.min(lb.rect[1], ly), Math.max(lb.rect[2], lx), Math.max(lb.rect[3], ly)];
      lb.depth = [Math.min(lb.depth[0], t), Math.max(lb.depth[1], t)];
    }
    const pad = 0.5 * rs;
    lb.rect = [lb.rect[0] - pad, lb.rect[1] - pad, lb.rect[2] + pad, lb.rect[3] + pad];
    lb.depth = [lb.depth[0] - 0.5, lb.depth[1] + 0.5];
    this.shadow = this.host.baker.liveShadow(scene, basis, lb, texel * rs, this.shadow);
  }

  /** Draw a frame into the canvas (its size: the art pixels shown). `mark` is called after each pass. */
  frame(cam: LiveCamera, mark?: (pass: string) => void): void {
    const gl = this.gl;
    const scene = this.scene;
    if (!scene) throw new Error("build first");
    const proj = liveProjection(cam.pitch ?? 30, cam.yaw ?? 0, cam.scale ?? 1);
    const W = gl.drawingBufferWidth;
    const H = gl.drawingBufferHeight;
    const rs = this.rs;
    const q = [cam.x * rs, cam.y * rs, cam.h ?? 0];
    const dot = (r: readonly number[], v: readonly number[]) => r[0]! * v[0]! + r[1]! * v[1]! + r[2]! * v[2]!;
    const origin: [number, number] = [Math.round(dot(proj.x, q) - W / 2), Math.round(dot(proj.y, q) - H / 2)];
    const [bx0, by0, bh0, bx1, by1, bh1] = this.box;
    let dmin = Infinity;
    let dmax = -Infinity;
    for (const x of [bx0, bx1]) for (const y of [by0, by1]) for (const h of [bh0, bh1]) {
      const d = dot(proj.d, [x, y, h]);
      dmin = Math.min(dmin, d);
      dmax = Math.max(dmax, d);
    }
    // walls facing the camera: the way to it over the ground, across the screen's axes the way depth grows
    const [px, py, pd] = [proj.x, proj.y, proj.d];
    let toward = [px[1] * py[2] - px[2] * py[1], px[2] * py[0] - px[0] * py[2], px[0] * py[1] - px[1] * py[0]];
    if (dot(toward, pd) < 0) toward = toward.map((v) => -v);
    const front = EDGE_NEIGHBOR.flatMap(([ex, ey], e) => (ex * toward[0]! + ey * toward[1]! > 1e-6 ? [e] : []));
    this.target = this.host.baker.liveFrame(
      scene,
      { projection: proj, origin, width: W, height: H, depthRange: [dmin - 1, dmax + 1], front },
      this.shadow,
      this.target,
      mark,
    );
    // index → colour, to the canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.palProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.target.out);
    gl.uniform1i(gl.getUniformLocation(this.palProg, "uOut"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.pal);
    gl.uniform1i(gl.getUniformLocation(this.palProg, "uPal"), 1);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    mark?.("palette");
  }

  /**
   * Draw `frames` frames, waiting for the GPU after each pass (a 1-pixel read): median and worst milliseconds a frame, and
   * the median of each pass. `shadow`: draw the shadow map every frame too (a sun that turns with the camera), at that
   * texel size in cells (true: the bake's, 0.03).
   */
  bench(cam: LiveCamera, frames = 30, shadow: boolean | number = false): { median: number; max: number; passes: Record<string, number> } {
    const gl = this.gl;
    const px = new Uint8Array(4);
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const totals: number[] = [];
    const passes: Record<string, number[]> = {};
    for (let i = 0; i < frames + 3; i++) {
      // turn a little each frame, as a camera being dragged round would
      const c = { ...cam, yaw: (cam.yaw ?? 0) + i * 0.7 };
      sync();
      const t0 = performance.now();
      let t = t0;
      const mark = (pass: string) => {
        sync();
        const now = performance.now();
        if (i >= 3) (passes[pass] ??= []).push(now - t);
        t = now;
      };
      if (shadow) {
        this.drawShadow(SUN_DIR, shadow === true ? 0.03 : shadow);
        mark("shadow");
      }
      this.frame(c, mark);
      if (i >= 3) totals.push(performance.now() - t0);
    }
    const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;
    return {
      median: +med(totals).toFixed(2),
      max: +Math.max(...totals).toFixed(2),
      passes: Object.fromEntries(Object.entries(passes).map(([k, v]) => [k, +med(v).toFixed(2)])),
    };
  }
}

/** Triangles a frame draws (at most: terrain walls facing away aren't), vertices stored, and the bytes of their buffers. */
function sceneSize(scene: BakeScene): { triangles: number; vertices: number; meshMB: number } {
  let triangles = 0;
  let vertices = 0;
  let bytes = 0;
  const meshBytes = (m: BakeScene["meshes"][number]) =>
    [m.position, m.normal, m.material, m.cell, m.road, m.geology, m.faceUv, m.faceRef, m.texels].reduce((n, a) => n + (a?.byteLength ?? 0), 0);
  for (const m of scene.meshes) {
    vertices += m.vertexCount;
    triangles += m.primitive === "lines" ? 0 : m.vertexCount / 3;
    bytes += meshBytes(m);
  }
  for (const b of scene.batches) {
    const n = b.offsets.length / 3;
    vertices += b.mesh.vertexCount;
    triangles += (b.mesh.vertexCount / 3) * n;
    bytes += meshBytes(b.mesh) + b.offsets.byteLength + b.cells.byteLength;
  }
  for (const fs of scene.faces ?? []) {
    triangles += 2 * fs.count;
    bytes += fs.data.byteLength + (fs.texels?.byteLength ?? 0);
  }
  for (const f of scene.fields ?? []) {
    const tops = f.width * f.height * f.k * f.k;
    // tops: two triangles a micro-cell; walls: two a wall (both of the two edges facing the camera, at most)
    triangles += 2 * tops + 2 * f.walls.reduce((n, w) => n + w.length, 0) / 2;
  }
  return { triangles: Math.round(triangles), vertices, meshMB: +(bytes / 2 ** 20).toFixed(1) };
}
