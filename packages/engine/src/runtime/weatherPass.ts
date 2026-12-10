import { ISO_PROJECTION, groundInverse, projectionInverse, unrotateXY, type Projection, type Rotation } from "@pixelworlds/grid";
import { Uniforms, compileProgram, createTexture, type GL } from "@pixelworlds/bake";

/**
 * The weather pass (D-245), an atmosphere pass like the fog's and the steam's: it changes the frame's palette indices, so
 * what it draws stays in the palette and swaps to night with it.
 *
 * - **The ground:** where something drawn faces up (its surface's slope worked out from the depths beside it), lying snow
 *   in patches, or damp patches a shade darker; walls keep their own. Patches are a few pixels across whatever the
 *   world's scale, fixed to the ground as the view pans.
 * - **What falls:** rain as streaks a shade lighter than what they cross, snow as flakes, dust blown along: each in three
 *   layers, nearer ones bigger and faster, in a frame moving with them, so they keep their place as the view pans. Rain
 *   and snow fall under the clouds, less clear of them.
 * - **The clouds' shadows:** the ground a shade darker where a cloud is between it and the sun (up the screen, to the
 *   left), the clouds being the weather's field (`cloudField`, worked out the same here).
 * - **A lightning bolt:** a jagged line from the cloud base down to where it strikes, and its branches.
 */

/** The most points a bolt and its branches have (`WeatherFrame.bolt`). */
export const MAX_BOLT_POINTS = 24;

const VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uIndex;   // frame: R index, G B A depth (24 bits; the last two the page)
uniform sampler2D uRemap;   // 256 × 4, R8: per index its snowed, damp, streaked and shadowed index (0: leave it)
uniform vec2 uOrigin;       // absolute screen (art) px of the target's top-left
uniform float uZoom;        // target px per art px
uniform vec2 uCanvas;
uniform vec2 uDepthRange;
uniform mat3 uInv;          // screen point and depth → view (u, v, h), render units
uniform float uTime;        // seconds
uniform vec3 uFall;         // rain, snow, dust: 0–1
uniform vec2 uWind;         // art px a second the wind carries what falls, across the screen and down it
uniform vec2 uGround;       // snow lying, wet: 0–1
uniform ivec3 uInk;         // the flakes', the dust's and the bolt's indices
uniform vec2 uBolt[${MAX_BOLT_POINTS}];  // the bolt's points (absolute art px); a point with x < -1e8 starts a branch
uniform int uBoltN;
uniform mat2 uCloudAxes;    // view (u, v) → the cloud field's place (feature sizes), with uCloudFrom
uniform vec2 uCloudFrom;
uniform vec3 uCloud;        // the field's value at a cloud's edge, how far it has changed, the share of what falls clear of them
uniform vec2 uShadowAt;     // view (u, v) from a point on the ground to the cloud shading it; (0, 0): no shadows
out vec4 o;

const float BAYER[16] = float[16](
   0.0,  8.0,  2.0, 10.0,
  12.0,  4.0, 14.0,  6.0,
   3.0, 11.0,  1.0,  9.0,
  15.0,  7.0, 13.0,  5.0);

// a number in [0, 1) for a lattice cell and a channel (pcg3d)
float hash(ivec2 c, int k) {
  uvec3 v = uvec3(ivec3(c, k)) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return float(v.x) / 4294967296.0;
}

float noise(vec2 p, int k) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i, k), hash(i + ivec2(1, 0), k), f.x), mix(hash(i + ivec2(0, 1), k), hash(i + ivec2(1, 1), k), f.x), f.y);
}

// the cloud field (the weather's cloudField, bit for bit but for float rounding): its lattice hash and noise
float cloudHash(ivec2 c, int k) {
  uint h = uint(c.x) * 374761393u ^ uint(c.y) * 668265263u ^ uint(k + 1) * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  return float(h ^ (h >> 16u)) / 4294967296.0;
}

float cloudNoise(vec2 p, int k) {
  ivec2 i = ivec2(floor(p));
  vec2 f = p - floor(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cloudHash(i, k), cloudHash(i + ivec2(1, 0), k), f.x), mix(cloudHash(i + ivec2(0, 1), k), cloudHash(i + ivec2(1, 1), k), f.x), f.y);
}

// the field over a view point (u, v): cloud where it's over uCloud.x
float cloudAt(vec2 at) {
  vec2 p = uCloudAxes * at + uCloudFrom;
  float e = uCloud.y;
  vec2 q = p + 1.2 * vec2(cloudNoise(vec2(0.6 * p.x + e, 0.6 * p.y), 40), cloudNoise(vec2(0.6 * p.x + 7.3, 0.6 * p.y - e), 41)) - 0.6;
  return 0.55 * cloudNoise(q, 42) + 0.3 * cloudNoise(2.1 * q + vec2(3.1, 1.7), 43) + 0.15 * cloudNoise(4.3 * q + vec2(9.2, 5.5), 44);
}

// the view point (u, v, h) drawn at an art pixel: false where nothing of the world is
bool pointAt(vec2 a, out vec3 v) {
  ivec2 q = ivec2(floor((a + 0.5 - uOrigin) * uZoom));
  if (q.x < 0 || q.y < 0 || q.x >= int(uCanvas.x) || q.y >= int(uCanvas.y)) return false;
  vec4 m = texelFetch(uIndex, q, 0);
  float e = dot(floor(m.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
  if (m.r == 0.0) return false;
  v = uInv * vec3(a + 0.5, uDepthRange.y - e / 16777215.0 * (uDepthRange.y - uDepthRange.x));
  return true;
}

// how much the surface at an art pixel faces up (1 flat, 0 a wall) and where it is (view u, v): from the points beside
// it, each way the nearer (so an edge reads its own surface, not what's behind)
bool surfaceAt(vec2 a, out float up, out vec2 at) {
  vec3 p, l, r, t, b;
  if (!pointAt(a, p)) return false;
  bool hl = pointAt(a - vec2(1.0, 0.0), l), hr = pointAt(a + vec2(1.0, 0.0), r);
  bool ht = pointAt(a - vec2(0.0, 1.0), t), hb = pointAt(a + vec2(0.0, 1.0), b);
  if (!(hl || hr) || !(ht || hb)) return false;
  vec3 dx = !hl || (hr && length(r - p) < length(p - l)) ? r - p : p - l;
  vec3 dy = !ht || (hb && length(b - p) < length(p - t)) ? b - p : p - t;
  vec3 n = cross(dx, dy);
  up = abs(n.z) / max(length(n), 1e-6);
  at = p.xy;
  return true;
}

// whether a streak of what falls (or blows) covers an art pixel: in a frame moving with it at vel (art px a second),
// sheared so each streak keeps to a column of its own along vel; at most one streak a cell, len px, in density of them
bool streak(vec2 a, vec2 vel, vec2 cell, float len, float density, int k) {
  bool side = abs(vel.x) > abs(vel.y);
  vec2 s = side ? a.yx : a;
  vec2 w = side ? vel.yx : vel;
  float along = s.y - uTime * w.y;
  float across = s.x - (w.x / w.y) * s.y;  // the time cancels: a streak moves along its column
  ivec2 id = ivec2(floor(across / cell.x), floor(along / cell.y));
  if (hash(id, k) >= density) return false;
  float ox = floor(hash(id, k + 1) * (cell.x - 1.0));
  float oy = floor(hash(id, k + 2) * (cell.y - len));
  float fx = floor(across) - float(id.x) * cell.x;
  float fy = floor(along) - float(id.y) * cell.y - oy;
  return fx == ox && fy >= 0.0 && fy < len;
}

float segment(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return length(p - a - ab * t);
}

int remap(int index, int row) {
  return int(texelFetch(uRemap, ivec2(index, row), 0).r * 255.0 + 0.5);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 src = texelFetch(uIndex, p, 0);
  o = src;
  ivec4 c = ivec4(src * 255.0 + 0.5);
  vec2 a = floor(uOrigin + (vec2(p) + 0.5) / uZoom);
  int index = c.r;
  ivec2 ap = ivec2(a);
  float th = (BAYER[(ap.y & 3) * 4 + (ap.x & 3)] + 0.5) / 16.0;
  // the world's own pixels (not the void, nor an entity in its own palette, D-223)
  bool world = index != 0 && (c.a & 1) == 0;

  // the ground: snow lying in patches on what faces up, more of it the more it lies; else damp patches on what's flat
  float up;
  vec2 at;
  if (world && (uGround.x > 0.0 || uGround.y > 0.0) && surfaceAt(a, up, at)) {
    bool snowed = false;
    if (uGround.x > 0.0) {
      float lie = 0.65 * noise(at / 9.0, 7) + 0.35 * noise(at / 2.5, 8);
      if (lie + 0.1 * th < uGround.x * 1.3 * smoothstep(0.2, 0.55, up)) {
        int s = remap(index, 0);
        if (s > 0) { index = s; snowed = true; }
      }
    }
    if (!snowed && uGround.y > 0.0 && up > 0.92 && noise(at / 2.5, 9) + 0.06 * th > 1.0 - 0.3 * uGround.y) {
      int s = remap(index, 1);
      if (s > 0) index = s;
    }
  }

  // the clouds over what's here: their shadow (a shade darker, crisp, as they are), and how much falls on it (more
  // toward a cloud's middle)
  vec3 pt;
  float falls = 1.0;
  if (world && pointAt(a, pt)) {
    if (uShadowAt != vec2(0.0) && cloudAt(pt.xy + uShadowAt) > uCloud.x) {
      int s = remap(index, 3);
      if (s > 0) index = s;
    }
    if (uFall.x > 0.0 || uFall.y > 0.0) falls = mix(uCloud.z, 1.0, smoothstep(uCloud.x - 0.03, uCloud.x + 0.08, cloudAt(pt.xy)));
  }

  // what falls: three layers each, nearer ones longer, bigger and faster
  if (world) {
    for (int l = 0; l < 3; l++) {
      float f = float(l);
      if (uFall.x > 0.0) {
        vec2 vel = vec2(uWind.x, 150.0 + 55.0 * f + uWind.y);
        if (streak(a, vel, vec2(5.0 + 2.0 * f, 24.0 + 8.0 * f), 3.0 + 2.0 * f, falls * uFall.x * (0.55 - 0.12 * f), 10 + 3 * l)) {
          int s = remap(c.r, 2);
          if (s > 0) index = s;
        }
      }
      if (uFall.y > 0.0) {
        // flakes drift down slowly, swaying together in the gusts
        vec2 b = a + vec2(1.5 * sin(uTime * 1.1 + a.y * 0.07 + f), 0.0);
        vec2 vel = vec2(0.5 * uWind.x, 14.0 + 7.0 * f + 0.3 * uWind.y);
        if (streak(b, vel, vec2(9.0 + 3.0 * f), 1.0, falls * uFall.y * (0.5 - 0.1 * f), 20 + 3 * l)) index = uInk.x;
      }
      if (uFall.z > 0.0) {
        // dust blown along the ground, fast, in short dashes
        vec2 vel = vec2(uWind.x + (uWind.x < 0.0 ? -60.0 : 60.0) * (1.0 + 0.4 * f), 6.0 + 4.0 * f);
        if (streak(a, vel, vec2(30.0 + 8.0 * f, 5.0 + f), 3.0 + 2.0 * f, uFall.z * (0.5 - 0.1 * f), 30 + 3 * l)) index = uInk.y;
      }
    }
  }

  // the bolt: its segments, a pixel and a half wide, over everything, nearer than anything (so what's drawn by its
  // depth later, the clouds, stays behind it)
  vec2 s = a + 0.5;
  for (int i = 1; i < ${MAX_BOLT_POINTS}; i++) {
    if (i >= uBoltN) break;
    vec2 p0 = uBolt[i - 1];
    vec2 p1 = uBolt[i];
    if (p0.x < -1e8 || p1.x < -1e8) continue;
    if (segment(s, p0, p1) < 0.75) {
      o = vec4(float(uInk.z) / 255.0, 0.0, 0.0, 0.0);
      return;
    }
  }

  if (index != c.r) o = vec4(float(index) / 255.0, src.gba);
}
`;

/** What the weather pass needs each frame. */
export interface WeatherFrame {
  /** Seconds of the weather's clock. */
  time: number;
  /** Rain, snow and dust falling or blowing, 0–1 each. */
  rain: number;
  snow: number;
  dust: number;
  /** Art px a second the wind carries what falls: across the screen and down it. */
  wind: readonly [number, number];
  /** Snow lying and how wet the ground is, 0–1. */
  snowCover: number;
  wet: number;
  /** Per palette index (256 each, R8): its snowed, damp and streaked index, 0 to leave it. */
  remap: Uint8Array;
  /** The flakes', the dust's and the bolt's palette indices. */
  ink: readonly [number, number, number];
  /** A bolt's points (absolute art px, x < -1e8 starting a branch), or none. */
  bolt: Float32Array | null;
  /**
   * The clouds (the weather's `CloudSky`; render units, the world's): the field's feature size, how far the wind has
   * carried it, its value at a cloud's edge and how far it has changed (its clock × its pace); the share of what falls
   * clear of them; and their base, to cast shadows from (0: none).
   */
  clouds: { size: number; drift: readonly [number, number]; threshold: number; change: number; clear: number; shadow: number };
  /** How the view lays the world out (D-195); the 2:1 view if absent. */
  projection?: Projection;
  /** The view's quarter turn, its (u, v) the world's turned so far; 0 if absent. */
  rotation?: Rotation;
}

export class WeatherPass {
  private prog: WebGLProgram;
  private u: Uniforms;
  private remapTex: WebGLTexture | null = null;
  private remap: Uint8Array | null = null;

  constructor(private readonly gl: GL) {
    this.prog = compileProgram(gl, VS, FS);
    this.u = new Uniforms(gl, this.prog);
  }

  dispose(): void {
    if (this.remapTex) this.gl.deleteTexture(this.remapTex);
    this.gl.deleteProgram(this.prog);
    this.remapTex = null;
    this.remap = null;
  }

  /** Draw into the bound framebuffer: the frame's indices with the weather. */
  draw(w: WeatherFrame, frame: WebGLTexture, origin: [number, number], zoom: number, depthRange: [number, number], width: number, height: number): void {
    const gl = this.gl;
    const u = this.u;
    gl.useProgram(this.prog);
    if (this.remap !== w.remap) {
      if (this.remapTex) gl.deleteTexture(this.remapTex);
      this.remapTex = createTexture(gl, 256, 4, gl.R8, gl.RED, gl.UNSIGNED_BYTE, w.remap);
      this.remap = w.remap;
    }
    const P = w.projection ?? ISO_PROJECTION;
    const c = w.clouds;
    // the field's place from the view's (u, v): turned back to the world's, less the drift, in feature sizes
    const [ax, ay] = unrotateXY(1, 0, w.rotation ?? 0);
    const [bx, by] = unrotateXY(0, 1, w.rotation ?? 0);
    gl.uniformMatrix2fv(u.loc("uCloudAxes"), false, [ax / c.size, ay / c.size, bx / c.size, by / c.size]);
    gl.uniform2f(u.loc("uCloudFrom"), -c.drift[0] / c.size, -c.drift[1] / c.size);
    gl.uniform3f(u.loc("uCloud"), c.threshold, c.change, c.clear);
    // a cloud shades the ground below and to the right of it on the screen, away from a sun at the top left: from a
    // point, the way back to the cloud, in the view's (u, v)
    const [ga, gb, gc, gd] = groundInverse(P);
    const [sx, sy] = [-0.5 * c.shadow * Math.abs(P.y[2]), -0.2 * c.shadow * Math.abs(P.y[2])];
    gl.uniform2f(u.loc("uShadowAt"), ga * sx + gc * sy, gb * sx + gd * sy);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, frame);
    gl.uniform1i(u.loc("uIndex"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.remapTex);
    gl.uniform1i(u.loc("uRemap"), 1);
    gl.uniform2f(u.loc("uOrigin"), origin[0], origin[1]);
    gl.uniform1f(u.loc("uZoom"), zoom);
    gl.uniform2f(u.loc("uCanvas"), width, height);
    gl.uniform2fv(u.loc("uDepthRange"), depthRange);
    gl.uniformMatrix3fv(u.loc("uInv"), false, projectionInverse(w.projection ?? ISO_PROJECTION));
    gl.uniform1f(u.loc("uTime"), w.time);
    gl.uniform3f(u.loc("uFall"), w.rain, w.snow, w.dust);
    gl.uniform2f(u.loc("uWind"), w.wind[0], w.wind[1]);
    gl.uniform2f(u.loc("uGround"), w.snowCover, w.wet);
    gl.uniform3i(u.loc("uInk"), w.ink[0], w.ink[1], w.ink[2]);
    const n = w.bolt ? Math.min(MAX_BOLT_POINTS, w.bolt.length / 2) : 0;
    if (n) gl.uniform2fv(u.loc("uBolt"), w.bolt!.subarray(0, n * 2));
    gl.uniform1i(u.loc("uBoltN"), n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
  }
}
