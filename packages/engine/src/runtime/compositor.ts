import { INDEX_SILHOUETTE } from "@pixelworlds/style";
import { ISO_PROJECTION, projectionInverse, rotateXY, sumUV, type Projection, type Rotation } from "@pixelworlds/grid";
import {
  Uniforms,
  compileProgram,
  createTexture,
  framebuffer,
  rgba8Texture,
  type BakedImage,
  type GL,
} from "@pixelworlds/bake";
import type { FogField } from "./fog";
import { FogPass, type FogFrame } from "./fogPass";
import { SteamPass, type SteamFrame } from "./steamPass";
import { WeatherPass, type WeatherFrame } from "./weatherPass";
import { GlowPass, type GlowFrame } from "./glowPass";

/** A fog pass to draw over a frame: the layer's id (its field, `setFogField`) and its parameters. */
export interface FogDraw {
  id: string;
  frame: FogFrame;
}

/** A steam layer's pass (D-138), drawn in the layers' order with the fogs'. */
export interface SteamDraw {
  id: string;
  steam: SteamFrame;
}

/** A weather layer's pass (D-245), drawn in the layers' order with the fogs'. */
export interface WeatherDraw {
  id: string;
  weather: WeatherFrame;
}

/**
 * Context passed to a custom post-palette WebGL2 overlay pass (such as a
 * depth-composited Gaussian splat renderer like `pixelsplat`).
 */
export interface OverlayPassContext {
  readonly gl: GL;
  /**
   * Composed RGBA8 index + depth texture (top-down canvas rows): R = palette index (0 = sky), GBA = 24-bit depth whose last two
   * bits are the page: 1 the entities' own palette (read from `entityRow`, D-223), 2 a sprite (D-226).
   */
  readonly frameTex: WebGLTexture;
  /** Resolved RGBA8 color texture from the palette pass or prior overlay (bottom-up canvas rows), decals and underlay included. */
  readonly colorTex: WebGLTexture;
  /** RGBA8 palette lookup texture, 256 wide: the world's rows (the active palette, day or night), then the entities' own. */
  readonly paletteTex: WebGLTexture;
  /** The world's palette row in `paletteTex`. */
  readonly lutRow: number;
  /** The entities' palette row in `paletteTex`, for a pixel whose page includes 1. */
  readonly entityRow: number;
  /** Target framebuffer to render the updated RGBA8 color image into (`null` = display canvas). */
  readonly outputFb: WebGLFramebuffer | null;
  /** Viewport size in canvas pixels. */
  readonly width: number;
  readonly height: number;
  /** Absolute screen (art) pixel coordinates of the view's top-left corner. */
  readonly origin: readonly [number, number];
  /** Canvas pixels per art pixel. */
  readonly zoom: number;
  /** `[minDepth, maxDepth]` used to decode the 24-bit depth in `frameTex.gba`. */
  readonly depthRange: readonly [number, number];
  /** Active view projection (`ISO_PROJECTION`, `STEEP_PROJECTION`, or yawed). */
  readonly projection: Projection;
  /** Whether the night palette is active (it is swapped into `lutRow`, not a row of its own). */
  readonly night: boolean;
}

/** A custom post-palette WebGL2 overlay pass drawn in layer order before DoF, lone buildings, and sprite outlines. */
export interface OverlayDraw {
  id: string;
  draw: (ctx: OverlayPassContext) => void;
}

/** How far back (depth units) `behind` tiles are drawn: beyond a depth's 1/256 quantisation, short of anything standing in front. */
const BEHIND_DEPTH = 0.5;

/**
 * Runtime compositor (architecture §8.2): draws baked tiles and sprites into
 * an index + depth framebuffer at the canvas's own resolution, each art pixel
 * a zoom × zoom block, then maps indices through the palette. Tiles sit on
 * the art-pixel grid; sprites may sit between its lines (to the canvas
 * pixel), so a moving sprite glides over the world instead of stepping a whole
 * art pixel at a time, and the camera's sub-pixel offset is just where the
 * blocks fall. An atmosphere pass (fog) may rewrite the indices in between,
 * reading the depth the tiles also write beside each index; without one the
 * palette pass reads the indices directly. Dithers (fog, the reveal, the
 * silhouette) are worked out per art pixel, so they stay pixel art.
 */

const QUAD_VS = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRectOrigin;   // target px, top-left
uniform vec2 uRectSize;     // art px
uniform float uZoom;        // target px per art px
uniform vec2 uTarget;       // framebuffer size (target px)
void main() {
  vec2 unit = vec2(float(gl_VertexID == 1 || gl_VertexID == 2 || gl_VertexID == 4),
                   float(gl_VertexID == 2 || gl_VertexID == 4 || gl_VertexID == 5));
  vec2 p = uRectOrigin + unit * uRectSize * uZoom;
  gl_Position = vec4(2.0 * p / uTarget - 1.0, 0.0, 1.0);  // row 0 = top of image
}
`;

// Buildings on their own (D-162), blended onto the canvas over the finished frame where they stand in front of it.
const LONE_VS = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRectOrigin;   // target px, top-left
uniform vec2 uRectSize;     // art px
uniform float uZoom;
uniform vec2 uTarget;
void main() {
  vec2 unit = vec2(float(gl_VertexID == 1 || gl_VertexID == 2 || gl_VertexID == 4),
                   float(gl_VertexID == 2 || gl_VertexID == 4 || gl_VertexID == 5));
  vec2 n = 2.0 * (uRectOrigin + unit * uRectSize * uZoom) / uTarget - 1.0;
  gl_Position = vec4(n.x, -n.y, 0.0, 1.0);  // onto the canvas, whose rows run bottom up
}
`;

const LONE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uImage;
uniform highp sampler2D uFrame;    // the frame's index and depth
uniform highp sampler2D uPalette;
uniform vec2 uRectOrigin;
uniform float uZoom;
uniform float uDepthBase;
uniform vec2 uDepthRange;
uniform vec2 uCanvas;
uniform int uLut;
uniform float uAlpha;
out vec4 o;
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);  // the target's rows run top down
  vec4 t = texelFetch(uImage, ivec2(floor((fc - uRectOrigin) / uZoom)), 0);
  if (t.a < 0.5) discard;
  float d = uDepthBase + (floor(t.g * 255.0 + 0.5) * 256.0 + floor(t.b * 255.0 + 0.5)) / 256.0;
  float z = clamp(1.0 - (d - uDepthRange.x) / (uDepthRange.y - uDepthRange.x), 0.0, 1.0);
  float e = floor(z * 16777215.0 + 0.5);
  vec4 m = texelFetch(uFrame, ivec2(fc), 0);
  float em = dot(floor(m.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
  if (e + 4.0 >= em) discard;  // only where it stood in front of what's drawn (past the depth's last two bits)
  o = vec4(texelFetch(uPalette, ivec2(int(t.r * 255.0 + 0.5), uLut), 0).rgb, uAlpha);
}
`;

// A sprite's outline (D-170): a few art pixels round its shape (about 6 target px at any zoom), in its colour, over everything (a unit
// hidden behind a building too).
const OUTLINE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uImage;
uniform vec2 uRectOrigin;   // target px of the rect uWidth art px larger each way than the image
uniform float uZoom;
uniform vec2 uCanvas;
uniform vec4 uColor;
uniform int uWidth;         // art px
out vec4 o;
bool solid(ivec2 p) {
  ivec2 n = textureSize(uImage, 0);
  return p.x >= 0 && p.y >= 0 && p.x < n.x && p.y < n.y && texelFetch(uImage, p, 0).a >= 0.5;
}
void main() {
  vec2 fc = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  ivec2 p = ivec2(floor((fc - uRectOrigin) / uZoom)) - uWidth;
  if (solid(p)) discard;
  float r = float(uWidth * uWidth) + 0.5 * float(uWidth);
  for (int dy = -3; dy <= 3; dy++)
    for (int dx = -3; dx <= 3; dx++)
      if (abs(dx) <= uWidth && abs(dy) <= uWidth && float(dx * dx + dy * dy) <= r && solid(p + ivec2(dx, dy))) {
        o = uColor;
        return;
      }
  discard;
}
`;

/** Taps each way of a depth-of-field blur at most: a wider blur spaces them out. */
const DOF_TAPS = 32;

/** How many sprites can see through what stands in front of them at once (D-154). */
export const MAX_REVEALS = 12;

const QUAD_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uImage;
uniform vec2 uRectOrigin;   // target px
uniform vec2 uRectArt;      // absolute screen (art) px of the image's top-left
uniform float uZoom;
uniform float uDepthBase;
uniform vec2 uDepthRange;
uniform int uMode;          // 0 = normal, 1 = occluded silhouette, 2 = bare tile inside the reveal
uniform float uSilhouette;  // palette index / 255
uniform int uRevealOn;      // tiles in front of a player see-through (normal mode)
uniform int uRevealCount;
uniform vec4 uReveal[${MAX_REVEALS}];       // each reveal's ellipse: centre, radii (absolute art px)
uniform float uRevealS[${MAX_REVEALS}];     // its sprite's u + v
uniform float uRevealDensity[${MAX_REVEALS}];
uniform vec3 uSumUV;        // a surface's u + v from its screen point and depth (D-195)
uniform int uPage;          // kept in the depth's last two bits: 1 the entities' own palette (D-223), 2 a sprite (D-226)
out vec4 o;

const float BAYER[16] = float[16](
   0.0,  8.0,  2.0, 10.0,
  12.0,  4.0, 14.0,  6.0,
   3.0, 11.0,  1.0,  9.0,
  15.0,  7.0, 13.0,  5.0);

void main() {
  // the image's art pixel under this target pixel, and where that art pixel is on the (absolute) screen
  vec2 tf = floor((gl_FragCoord.xy - uRectOrigin) / uZoom);
  ivec2 tp = ivec2(tf);
  vec2 art = uRectArt + tf + 0.5;
  vec4 t = texelFetch(uImage, tp, 0);
  if (t.a < 0.5) discard;
  float local = (floor(t.g * 255.0 + 0.5) * 256.0 + floor(t.b * 255.0 + 0.5)) / 256.0;
  float d = uDepthBase + local;
  float z = clamp(1.0 - (d - uDepthRange.x) / (uDepthRange.y - uDepthRange.x), 0.0, 1.0);
  if (uRevealOn == 1 || uMode == 2) {
    // the surface's u + v from its screen point and depth (2:1: sy / 32 + 0.75 depth)
    float s = dot(uSumUV, vec3(art, d));
    ivec2 ap = ivec2(floor(art));
    float dither = (BAYER[(ap.y & 3) * 4 + (ap.x & 3)] + 0.5) / 16.0;
    bool inside = false;
    for (int i = 0; i < ${MAX_REVEALS}; i++) {
      if (i >= uRevealCount) break;
      float r = length((art - uReveal[i].xy) / uReveal[i].zw);
      if (r >= 1.0) continue;
      inside = true;
      if (uMode != 2 && s > uRevealS[i] + 0.5) {
        // a dithered edge, or at full density a clean cut
        float k = uRevealDensity[i] >= 1.0 ? 1.0 : uRevealDensity[i] * smoothstep(1.0, 0.7, r);
        if (dither < k) discard;
      }
    }
    if (uMode == 2 && !inside) discard;  // a bare tile fills only the reveals, where the tiles let it through
  }
  gl_FragDepth = z;
  if (uMode == 1) {
    if (((tp.x + tp.y) & 1) == 1) discard;  // a checker on the sprite's own art pixels
    o = vec4(uSilhouette, 0.0, 0.0, 0.0);  // depth 0, so the world's palette
  } else {
    // the depth again, 24 bits in the spare channels, for atmosphere passes
    // (cheaper to read back than a depth texture; the palette pass reads R only)
    float e = floor(z * 16777215.0 + 0.5);
    e = e - mod(e, 4.0) + float(uPage);
    o = vec4(t.r, floor(e / 65536.0) / 255.0, mod(floor(e / 256.0), 256.0) / 255.0, mod(e, 256.0) / 255.0);
  }
}
`;

const PALETTE_VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const PALETTE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uIndex;
uniform highp sampler2D uPalette;
uniform vec2 uCanvas;
uniform int uLut;
uniform int uEntityRow;  // the entities' own palette, for a pixel whose depth's last bit is set (D-223)
uniform highp sampler2D uUnder;  // a canvas over the world and under its sprites, premultiplied (D-226)
uniform int uUnderOn;
// A board's cells painted into the world as drawn (D-233): each pixel of the ground, a wall or a roof that stands in a cell (between
// the cell's lowest and highest, so nothing taller round it) tinted as the cell is, and a region's outline where the next pixel is in
// a cell painted otherwise; so what's marked follows the city's forms.
uniform int uDecalOn;
uniform highp sampler2D uDecal;    // per cell: rgb its colour, a its tint (0–127) or 128 + its tint striped
uniform highp sampler2D uDecalH;   // per cell: the lowest and highest a surface of it stands (render units)
uniform ivec2 uDecalSize;
uniform vec4 uGrid;                // the lines between cells, rgba (a 0 for none)
uniform ivec2 uFocus;              // a cell picked out (x < 0 for none): its row's and column's lines the whole way across, it tinted
uniform vec4 uFocusLine;           // their colour, rgba
uniform mat3 uInv;                 // screen point and depth → view (u, v, h)
uniform mat3 uToBoard;             // view (u, v) → board (x, y)
uniform vec2 uOrigin;              // the view's top-left (absolute art px)
uniform float uZoom;
uniform vec2 uDepthRange;
out vec4 o;

// where the world drawn at an art pixel stands: the board's (x, y) and its height; false where nothing of the world is drawn
bool boardAt(vec2 art, out vec3 b) {
  ivec2 q = ivec2(floor((art + 0.5 - uOrigin) * uZoom));
  if (q.x < 0 || q.y < 0 || q.x >= int(uCanvas.x) || q.y >= int(uCanvas.y)) return false;
  vec4 m = texelFetch(uIndex, q, 0);
  if ((int(m.a * 255.0 + 0.5) & 2) != 0) return false;  // a sprite
  float e = dot(floor(m.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
  if (e < 256.0) return false;
  vec3 v = uInv * vec3(art + 0.5, uDepthRange.y - e / 16777215.0 * (uDepthRange.y - uDepthRange.x));
  b = vec3((uToBoard * vec3(v.xy, 1.0)).xy, v.z);
  return true;
}
bool onBoard(ivec2 c) {
  return c.x >= 0 && c.y >= 0 && c.x < uDecalSize.x && c.y < uDecalSize.y;
}
// a surface of the cell: on the board, within the cell's heights
bool ofCell(vec3 b, ivec2 c) {
  if (!onBoard(c)) return false;
  vec2 r = texelFetch(uDecalH, c, 0).rg;
  return b.z >= r.x && b.z <= r.y;
}
float tint(vec4 d) {
  float a = floor(d.a * 255.0 + 0.5);
  return (a >= 128.0 ? a - 128.0 : a) / 127.0;
}

void main() {
  ivec2 q = ivec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);  // the target's rows run top down
  vec4 t = texelFetch(uIndex, q, 0);
  int index = int(t.r * 255.0 + 0.5);
  int page = int(t.a * 255.0 + 0.5) & 3;
  o = texelFetch(uPalette, ivec2(index, (page & 1) == 1 ? uEntityRow : uLut), 0);
  vec3 b;
  vec2 art = floor(uOrigin + (vec2(q) + 0.5) / uZoom);
  if (uDecalOn == 1 && boardAt(art, b)) {
    ivec2 c = ivec2(floor(b.xy));
    bool of = ofCell(b, c);
    vec4 d = of ? texelFetch(uDecal, c, 0) : vec4(0.0);
    if (of) {
      float s = tint(d);
      if (d.a * 255.0 >= 127.5 && fract((b.x + b.y) * 3.0) < 0.5) s *= 0.3;  // striped corner to corner
      o.rgb = mix(o.rgb, d.rgb, s);
      if (c == uFocus) o.rgb = mix(o.rgb, uFocusLine.rgb, uFocusLine.a * 0.3);
    }
    // the grid: where the next art pixel right or down stands in another cell close by (not past a building's edge), both the cells'
    // own surfaces, so a line runs over the street, up a wall and across a roof; then a region's outline: where it stands in a cell
    // painted otherwise, each pixel a cell's or off the board (not a tree or a taller building over a cell), in the stronger's colour
    bool lined = false;
    for (int n = 0; n < 2; n++) {
      vec3 b2;
      if (!boardAt(art + (n == 0 ? vec2(1.0, 0.0) : vec2(0.0, 1.0)), b2) || length(b2.xy - b.xy) > 0.6) continue;
      ivec2 c2 = ivec2(floor(b2.xy));
      if (c2 == c) continue;
      bool of2 = ofCell(b2, c2);
      if (of && of2 && !lined) {
        // the lines along the picked cell's row (between it and a row beside) and its column, in its colour
        bool lane = uFocus.x >= 0 && ((c.y != c2.y && (c.y == uFocus.y || c2.y == uFocus.y)) || (c.x != c2.x && (c.x == uFocus.x || c2.x == uFocus.x)));
        o.rgb = lane ? mix(o.rgb, uFocusLine.rgb, uFocusLine.a) : mix(o.rgb, uGrid.rgb, uGrid.a);
        lined = true;
      }
      if (!(of || of2) || !(of || !onBoard(c)) || !(of2 || !onBoard(c2))) continue;
      vec4 d2 = of2 ? texelFetch(uDecal, c2, 0) : vec4(0.0);
      if (any(notEqual(d, d2)) && max(d.a, d2.a) > 0.0) o.rgb = mix(o.rgb, (tint(d) >= tint(d2) ? d : d2).rgb, 0.9);
    }
  }
  if (uUnderOn == 1 && (page & 2) == 0) {
    vec4 u = texture(uUnder, (vec2(q) + 0.5) / uCanvas);
    o.rgb = u.rgb + o.rgb * (1.0 - u.a);
  }
}
`;

// Depth of field (D-224): the finished colours blurred along uDir, each pixel by how far over the ground the point it shows
// (worked out from its screen point and depth) is from what's in focus: a row across the view (tilt-shift) or an area. A first
// pass puts each pixel's blur in its alpha, so a tap reads one texel. A tap counts only as far as its own blur reaches, so
// what's sharp doesn't spread onto what's blurred beside it.
const DOF_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uColor;   // colours, canvas rows (bottom up); after pass 0, each pixel's blur / uFocus.w in alpha
uniform int uPass;                // 0: each pixel's blur into alpha; 1, 2: blur along uDir (2 onto the canvas)
uniform highp sampler2D uFrame;   // index + depth, rows top down
uniform vec2 uCanvas;
uniform vec2 uDir;                // canvas px per tap
uniform float uStepArt;           // art px per tap
uniform float uZoom;
uniform vec2 uOrigin;             // the view's top-left (absolute art px)
uniform vec2 uDepthRange;
uniform vec3 uRow;                // screen point and depth → distance over the ground along the view's rays
uniform mat3 uInv;                // screen point and depth → view (u, v, h)
uniform int uArea;                // 0: a row in focus (uFocus.x), 1: an area (uBox)
uniform vec4 uBox;                // the area: its middle (u, v) and half sizes
uniform vec4 uFocus;              // the row, the sharp margin, the falloff, the fullest blur (art px)
out vec4 o;

float coc(vec2 fc) {
  vec2 q = vec2(fc.x, uCanvas.y - fc.y);
  vec4 m = texelFetch(uFrame, ivec2(q), 0);
  float e = dot(floor(m.gba * 255.0 + 0.5), vec3(65536.0, 256.0, 1.0));
  if (e < 256.0) return uFocus.w;  // nothing drawn (the clear, a silhouette: alpha only)
  vec3 p = vec3(floor(uOrigin + q / uZoom) + 0.5, uDepthRange.y - e / 16777215.0 * (uDepthRange.y - uDepthRange.x));
  float dist = uArea == 0 ? abs(dot(uRow, p) - uFocus.x) : length(max(abs((uInv * p).xy - uBox.xy) - uBox.zw, 0.0));
  return uFocus.w * smoothstep(uFocus.y, uFocus.y + uFocus.z, dist);
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec4 c = texelFetch(uColor, ivec2(fc), 0);
  if (uPass == 0) {
    o = vec4(c.rgb, coc(fc) / uFocus.w);
    return;
  }
  float reach = uFocus.w / uStepArt;  // taps per unit of alpha
  int n = int(ceil(c.a * reach));
  float sigma = max(float(n), 1.0) * 0.5;
  vec3 sum = c.rgb;
  float wsum = 1.0;
  for (int i = 1; i <= ${DOF_TAPS}; i++) {
    if (i > n) break;
    float g = exp(-0.5 * float(i * i) / (sigma * sigma));
    for (int side = -1; side <= 1; side += 2) {
      vec2 p = fc + float(side * i) * uDir;
      if (p.x < 0.0 || p.y < 0.0 || p.x >= uCanvas.x || p.y >= uCanvas.y) continue;
      vec4 t = texelFetch(uColor, ivec2(p), 0);
      float w = g * clamp(t.a * reach - float(i) + 1.0, 0.0, 1.0);
      sum += w * t.rgb;
      wsum += w;
    }
  }
  o = vec4(sum / wsum, uPass == 2 ? 1.0 : c.a);
}
`;

/** A board's cells painted into the world (D-233, `CellDecal`) for a frame: in render units, its view → board transform worked out. */
export interface DecalFrame {
  cells: Uint8Array;
  /** Per cell, the lowest and highest a surface of it stands (render units). */
  heights: Float32Array;
  w: number;
  h: number;
  /** View (u, v) → board (x, y): an affine mat3, columns. */
  toBoard: readonly number[];
  /** The lines between cells, rgba 0–1; null for none. */
  grid: readonly number[] | null;
  /** A cell picked out: its row's and column's lines, and it tinted, in `line` (rgba 0–1); null for none. */
  focus: { x: number; y: number; line: readonly number[] } | null;
}

/**
 * The view's (u, v) → a board's (x, y), as an affine mat3 in columns (D-233):
 * from a board point → the world's cells (`toWorld`, affine), the render
 * scale and the view's rotation.
 */
export function decalTransform(toWorld: (x: number, y: number) => { x: number; y: number }, renderScale: number, rotation: Rotation): number[] {
  const uv = (x: number, y: number) => {
    const p = toWorld(x, y);
    return rotateXY(p.x * renderScale, p.y * renderScale, rotation);
  };
  const [o, ex, ey] = [uv(0, 0), uv(1, 0), uv(0, 1)];
  const [a, b, c, e] = [ex[0] - o[0], ex[1] - o[1], ey[0] - o[0], ey[1] - o[1]];
  const det = a * e - b * c;
  return [e / det, -b / det, 0, -c / det, a / det, 0, (c * o[1] - e * o[0]) / det, (b * o[0] - a * o[1]) / det, 1];
}

/** Depth of field for a frame (D-224), in render units over the ground. */
export interface DofFrame {
  /** In focus: a row across the view (its distance along the view's rays, as `sumUV` measures it), or an area of view (u, v): [u0, v0, u1, v1]. */
  focus: { row: number } | { area: readonly [number, number, number, number] };
  /** How far past the focus stays sharp, and how much further the blur takes to reach its fullest. */
  range: number;
  falloff: number;
  /** The fullest blur, art px. */
  blur: number;
}

export interface GpuImage {
  image: BakedImage;
  texture: WebGLTexture;
}

export interface SpriteInstance {
  sprite: GpuImage;
  /** Screen position (absolute art px) of the object's origin: fractions place it between art pixels. */
  sx: number;
  sy: number;
  /** Depth of the object's origin. */
  depth: number;
  silhouette: boolean;
  /** The palette index its silhouette is drawn in (default the style's silhouette colour): a side's colour, say. */
  silhouetteIndex?: number;
  /**
   * Show what this sprite stands behind (D-079): within `margin` px of it,
   * world pixels in front of it are dithered away (`density` of them, 0–1;
   * at 1 a clean cut) over the bare tiles (`TileRequest.bare`). The first
   * `MAX_REVEALS` such sprites of a frame count.
   */
  reveal?: Reveal | null;
  /** An outline round it in this colour (0–255 each), drawn over everything (D-170), or none. */
  outline?: readonly [number, number, number] | null;
  /** Its indices are the entities' own palette's (`setEntityPalette`, D-223), not the world's. */
  ownPalette?: boolean;
}

export interface Reveal {
  margin: number;
  density: number;
}

/** The ellipse a revealing sprite clears (absolute screen px), for choosing bare tiles. */
export function revealRect(s: SpriteInstance): { left: number; top: number; right: number; bottom: number } | null {
  if (!s.reveal) return null;
  const img = s.sprite.image;
  const m = s.reveal.margin;
  const left = s.sx + img.left - m;
  const top = s.sy + img.top - m;
  return { left, top, right: left + img.width + 2 * m, bottom: top + img.height + 2 * m };
}

export interface FrameParams {
  left: number; // integer internal-px origin
  top: number;
  fracX: number;
  fracY: number;
  zoom: number;
  depthRange: [number, number];
  /** How the view lays the world out (D-195); the 2:1 view if absent. */
  projection?: Projection;
  /** Depth of field (D-224): blurred away from what's in focus; none if absent. */
  dof?: DofFrame | null;
  /** A board's cells painted into the world (D-233); none if absent. */
  decal?: DecalFrame | null;
  /** Whether the night palette is active, for overlay passes; day if absent. */
  night?: boolean;
  /** The night glow (D-244), added over the colours before any overlay; none if absent. */
  glow?: GlowFrame | null;
}

export class Compositor {
  readonly gl: GL;
  private quadProg: WebGLProgram;
  private palProg: WebGLProgram;
  private quadU: Uniforms;
  private palU: Uniforms;
  private vao: WebGLVertexArrayObject;
  private paletteTex: WebGLTexture | null = null;
  private readonly loneProg: WebGLProgram;
  private readonly loneU: Uniforms;
  private readonly outlineProg: WebGLProgram;
  private readonly outlineU: Uniforms;
  private readonly dofProg: WebGLProgram;
  private readonly dofU: Uniforms;
  /** The last frame drawn, for `drawnAt`. */
  private last: { ox: number; oy: number; zoom: number; depthRange: [number, number] } | null = null;
  private target: {
    w: number;
    h: number;
    color: WebGLTexture;
    depth: WebGLRenderbuffer;
    fb: WebGLFramebuffer;
    /** The fog passes' outputs, two to take turns, made when a frame first has fog. */
    fogColor: (WebGLTexture | null)[];
    fogFb: (WebGLFramebuffer | null)[];
    /** Depth of field's colour targets (the palette pass's output, then the blur across), made when a frame first has it. */
    dofColor: (WebGLTexture | null)[];
    dofFb: (WebGLFramebuffer | null)[];
  } | null = null;
  /** A fog pass per layer that has one (the style's fog, a game's veil: D-125), by its id. */
  private readonly fogPasses = new Map<string, FogPass>();
  private steamPass: SteamPass | null = null;
  private weatherPass: WeatherPass | null = null;
  private glowPass: GlowPass | null = null;
  lut = 0;
  /** A board's cells painted into the world (D-233): their colours and their surfaces' heights. */
  private decalTex: WebGLTexture | null = null;
  private decalHeights: WebGLTexture | null = null;
  /** What's laid over the world and under its sprites (D-226), uploaded each frame drawn; its texture. */
  private underlay: TexImageSource | null = null;
  private underTex: WebGLTexture | null = null;

  /** A canvas (or other image) the canvas's size, drawn over the world and under its sprites each frame from now on (D-226); null for none. */
  setUnderlay(source: TexImageSource | null): void {
    this.underlay = source;
  }

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      depth: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error("WebGL2 is required");
    this.gl = gl;
    this.quadProg = compileProgram(gl, QUAD_VS, QUAD_FS);
    this.palProg = compileProgram(gl, PALETTE_VS, PALETTE_FS);
    this.quadU = new Uniforms(gl, this.quadProg);
    this.palU = new Uniforms(gl, this.palProg);
    this.loneProg = compileProgram(gl, LONE_VS, LONE_FS);
    this.loneU = new Uniforms(gl, this.loneProg);
    this.outlineProg = compileProgram(gl, LONE_VS, OUTLINE_FS);
    this.outlineU = new Uniforms(gl, this.outlineProg);
    this.dofProg = compileProgram(gl, PALETTE_VS, DOF_FS);
    this.dofU = new Uniforms(gl, this.dofProg);
    this.vao = gl.createVertexArray()!;
  }

  setPalette(rgba: Uint8Array, rows = 1): void {
    this.world = { rgba, rows };
    this.buildPalette();
  }

  /** The palette sprites marked `ownPalette` read (256 RGBA entries, D-223), or none: they read the world's. */
  setEntityPalette(rgba: Uint8Array | null): void {
    this.entityRgba = rgba;
    if (this.world) this.buildPalette();
  }

  private world: { rgba: Uint8Array; rows: number } | null = null;
  private entityRgba: Uint8Array | null = null;

  /** The world's rows, then the entities' own (or the world's first again). */
  private buildPalette(): void {
    const gl = this.gl;
    const { rgba, rows } = this.world!;
    const all = new Uint8Array(256 * 4 * (rows + 1));
    all.set(rgba.subarray(0, 256 * 4 * rows));
    all.set((this.entityRgba ?? rgba).subarray(0, 256 * 4), 256 * 4 * rows);
    if (this.paletteTex) gl.deleteTexture(this.paletteTex);
    this.paletteTex = rgba8Texture(gl, 256, rows + 1, all);
  }

  upload(image: BakedImage): GpuImage {
    return { image, texture: rgba8Texture(this.gl, image.width, image.height, image.pixels) };
  }

  release(img: GpuImage): void {
    this.gl.deleteTexture(img.texture);
  }

  private releaseTarget(): void {
    const gl = this.gl;
    const t = this.target;
    if (!t) return;
    gl.deleteFramebuffer(t.fb);
    gl.deleteTexture(t.color);
    gl.deleteRenderbuffer(t.depth);
    for (const fb of t.fogFb) if (fb) gl.deleteFramebuffer(fb);
    for (const c of t.fogColor) if (c) gl.deleteTexture(c);
    for (const fb of t.dofFb) if (fb) gl.deleteFramebuffer(fb);
    for (const c of t.dofColor) if (c) gl.deleteTexture(c);
    this.target = null;
  }

  /**
   * Let go of the compositor's own GPU objects (programs, frame targets,
   * palette, fog pass). The canvas's context stays: another compositor may
   * share it (a view replacing another on the same canvas). Textures handed
   * out by `upload` are the owner's to release.
   */
  dispose(): void {
    const gl = this.gl;
    this.releaseTarget();
    if (this.paletteTex) gl.deleteTexture(this.paletteTex);
    this.paletteTex = null;
    for (const p of this.fogPasses.values()) p.dispose();
    this.fogPasses.clear();
    this.steamPass?.dispose();
    this.steamPass = null;
    this.weatherPass?.dispose();
    this.weatherPass = null;
    this.glowPass?.dispose();
    this.glowPass = null;
    if (this.underTex) gl.deleteTexture(this.underTex);
    for (const tex of [this.decalTex, this.decalHeights]) if (tex) gl.deleteTexture(tex);
    [this.decalTex, this.decalHeights] = [null, null];
    this.underTex = null;
    gl.deleteProgram(this.quadProg);
    gl.deleteProgram(this.palProg);
    gl.deleteProgram(this.loneProg);
    gl.deleteProgram(this.outlineProg);
    gl.deleteProgram(this.dofProg);
    gl.deleteVertexArray(this.vao);
  }

  private ensureTarget(w: number, h: number) {
    const gl = this.gl;
    if (this.target && this.target.w === w && this.target.h === h) return this.target;
    this.releaseTarget();
    const color = rgba8Texture(gl, w, h);
    const fb = framebuffer(gl, color, null);
    const depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    this.target = { w, h, color, depth, fb, fogColor: [null, null], fogFb: [null, null], dofColor: [null, null], dofFb: [null, null] };
    return this.target;
  }

  /** A fog layer's coverage over the world's cells, by the layer's id (default the style's fog); null lets its pass go. */
  setFogField(field: FogField | null, id = "fog"): void {
    let pass = this.fogPasses.get(id);
    if (!field) {
      pass?.dispose();
      this.fogPasses.delete(id);
      return;
    }
    if (!pass) this.fogPasses.set(id, (pass = new FogPass(this.gl)));
    pass.setField(field);
  }

  /**
   * What the last frame drew at a canvas pixel (device px from the top-left): its screen point (absolute art px) and depth,
   * or null where nothing is drawn.
   */
  drawnAt(x: number, y: number): { sx: number; sy: number; depth: number } | null {
    const t = this.target;
    const f = this.last;
    if (!t || !f || x < 0 || y < 0 || x >= t.w || y >= t.h) return null;
    const gl = this.gl;
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.readPixels(Math.floor(x), Math.floor(y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // the target's rows run top down
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const e = px[1]! * 65536 + px[2]! * 256 + px[3]!;
    if (e < 256) return null; // the clear and silhouettes write alpha only
    const [lo, hi] = f.depthRange;
    return { sx: f.ox + (x + 0.5) / f.zoom, sy: f.oy + (y + 0.5) / f.zoom, depth: hi - (e / 16777215) * (hi - lo) };
  }

  /**
   * Draw a frame. With `bare` tiles (those under the revealing sprites, all
   * of them baked), the first `MAX_REVEALS` sprites with `reveal` see through
   * what stands in front of them. `behind` (tiles' ground alone, while they bake) fills only
   * what nothing else covers: drawn a little further back than it stands.
   */
  render(
    frame: FrameParams,
    tiles: GpuImage[],
    sprites: SpriteInstance[],
    fogs: readonly (FogDraw | SteamDraw | WeatherDraw)[] = [],
    bare: GpuImage[] = [],
    behind: GpuImage[] = [],
    lone: readonly { image: GpuImage; alpha: number }[] = [],
    overlays: readonly OverlayDraw[] = [],
  ): void {
    const gl = this.gl;
    // the canvas's own pixels; the view's top-left in absolute art px, and target px per art px
    const w = this.canvas.width;
    const h = this.canvas.height;
    const t = this.ensureTarget(w, h);
    const ox = frame.left + frame.fracX;
    const oy = frame.top + frame.fracY;
    const k = frame.zoom;
    this.last = { ox, oy, zoom: k, depthRange: frame.depthRange };

    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(this.quadProg);
    gl.bindVertexArray(this.vao);
    const u = this.quadU;
    gl.uniform2f(u.loc("uTarget"), w, h);
    gl.uniform1f(u.loc("uZoom"), k);
    gl.uniform2fv(u.loc("uDepthRange"), frame.depthRange);
    gl.uniform1f(u.loc("uSilhouette"), INDEX_SILHOUETTE / 255);
    gl.uniform1i(u.loc("uImage"), 0);
    gl.activeTexture(gl.TEXTURE0);

    const draw = (img: GpuImage, left: number, top: number, depthBase: number, mode: number) => {
      const x = (left - ox) * k;
      const y = (top - oy) * k;
      if (x >= w || y >= h || x + img.image.width * k <= 0 || y + img.image.height * k <= 0) return;
      gl.bindTexture(gl.TEXTURE_2D, img.texture);
      gl.uniform2f(u.loc("uRectOrigin"), x, y);
      gl.uniform2f(u.loc("uRectArt"), left, top);
      gl.uniform2f(u.loc("uRectSize"), img.image.width, img.image.height);
      gl.uniform1f(u.loc("uDepthBase"), depthBase);
      gl.uniform1i(u.loc("uMode"), mode);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    const spriteAt = (s: SpriteInstance) =>
      [
        s.sx + s.sprite.image.left,
        s.sy + s.sprite.image.top,
        s.depth + s.sprite.image.depthBase,
      ] as const;
    const reveals = bare.length ? sprites.filter((s) => s.reveal).slice(0, MAX_REVEALS) : [];
    const box = reveals.length > 0;
    if (box) {
      const ellipses = new Float32Array(4 * MAX_REVEALS);
      const fronts = new Float32Array(MAX_REVEALS);
      const densities = new Float32Array(MAX_REVEALS);
      const uv = sumUV(frame.projection ?? ISO_PROJECTION);
      gl.uniform3fv(u.loc("uSumUV"), uv);
      reveals.forEach((rv, i) => {
        // the ellipse in absolute art px; the sprite's u + v, as the shader works it out
        const b = revealRect(rv)!;
        ellipses.set([(b.left + b.right) / 2, (b.top + b.bottom) / 2, (b.right - b.left) / 2, (b.bottom - b.top) / 2], 4 * i);
        fronts[i] = uv[0] * rv.sx + uv[1] * rv.sy + uv[2] * rv.depth;
        densities[i] = Math.min(1, Math.max(0, rv.reveal!.density));
      });
      gl.uniform4fv(u.loc("uReveal"), ellipses);
      gl.uniform1fv(u.loc("uRevealS"), fronts);
      gl.uniform1fv(u.loc("uRevealDensity"), densities);
      gl.uniform1i(u.loc("uRevealCount"), reveals.length);
    }
    gl.uniform1i(u.loc("uRevealOn"), box ? 1 : 0);
    gl.uniform1i(u.loc("uPage"), 0);
    for (const tile of tiles) draw(tile, tile.image.left, tile.image.top, tile.image.depthBase, 0);
    gl.uniform1i(u.loc("uRevealOn"), 0);
    // the bare tiles fill what the reveal let through: the depth test keeps what's still there
    if (box) for (const tile of bare) draw(tile, tile.image.left, tile.image.top, tile.image.depthBase, 2);
    // a tile's own baked ground is at the same depth as its ground alone: pushed back, the baked one wins
    for (const tile of behind) draw(tile, tile.image.left, tile.image.top, tile.image.depthBase - BEHIND_DEPTH, 0);
    for (const s of sprites) {
      const [l, tp, d] = spriteAt(s);
      gl.uniform1i(u.loc("uPage"), 2 | (s.ownPalette ? 1 : 0));
      draw(s.sprite, l, tp, d, 0);
    }
    gl.uniform1i(u.loc("uPage"), 0);
    // Occluded parts of player sprites: dithered highlight where the depth test fails.
    gl.depthFunc(gl.GREATER);
    gl.depthMask(false);
    for (const s of sprites) {
      if (!s.silhouette) continue;
      const [l, tp, d] = spriteAt(s);
      gl.uniform1f(u.loc("uSilhouette"), (s.silhouetteIndex ?? INDEX_SILHOUETTE) / 255);
      draw(s.sprite, l, tp, d, 1);
    }
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);

    gl.disable(gl.DEPTH_TEST);

    // Atmosphere: fog dithered into the indices, from the depth beside them; each pass after the last, taking turns between two targets.
    let shown = t.color;
    let turn = 0;
    for (const item of fogs) {
      const fog = "frame" in item ? this.fogPasses.get(item.id) : null;
      if (fog !== null && !fog?.hasField) continue;
      if (!t.fogFb[turn]) {
        t.fogColor[turn] = rgba8Texture(gl, w, h);
        t.fogFb[turn] = framebuffer(gl, t.fogColor[turn]!, null);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fogFb[turn]!);
      gl.viewport(0, 0, w, h);
      const projection = frame.projection ?? ISO_PROJECTION;
      if ("steam" in item) (this.steamPass ??= new SteamPass(gl)).draw({ ...item.steam, projection }, shown, [ox, oy], k, frame.depthRange);
      else if ("weather" in item)
        (this.weatherPass ??= new WeatherPass(gl)).draw({ ...item.weather, projection }, shown, [ox, oy], k, frame.depthRange, w, h);
      else fog!.draw({ ...item.frame, projection }, shown, [ox, oy], k, frame.depthRange);
      shown = t.fogColor[turn]!;
      turn = 1 - turn;
    }

    // The night glow's halo, from the indices as the atmosphere left them (D-244): drawn over the colours below.
    const glow = frame.glow && this.paletteTex ? frame.glow : null;
    if (glow) (this.glowPass ??= new GlowPass(gl)).prepare(glow, shown, this.paletteTex!, this.lut, w, h, [ox, oy], k);

    // Palette + integer upscale to the canvas (to a texture first, with depth of field or custom overlays).
    const dof = frame.dof;
    const needColorFb = Boolean(dof) || overlays.length > 0;
    if (needColorFb)
      for (const i of [0, 1])
        if (!t.dofFb[i]) {
          t.dofColor[i] = rgba8Texture(gl, w, h);
          t.dofFb[i] = framebuffer(gl, t.dofColor[i]!, null);
        }
    gl.bindFramebuffer(gl.FRAMEBUFFER, needColorFb ? t.dofFb[0]! : null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.palProg);
    const p = this.palU;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shown);
    gl.uniform1i(p.loc("uIndex"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.uniform1i(p.loc("uPalette"), 1);
    gl.uniform2f(p.loc("uCanvas"), this.canvas.width, this.canvas.height);
    gl.uniform1i(p.loc("uLut"), this.lut);
    gl.uniform1i(p.loc("uEntityRow"), this.world?.rows ?? 1);
    gl.uniform1i(p.loc("uUnderOn"), this.underlay ? 1 : 0);
    const decal = frame.decal;
    gl.uniform1i(p.loc("uDecalOn"), decal ? 1 : 0);
    if (decal) {
      // the cells' colours and heights, a few texels, sent each frame
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, (this.decalTex ??= rgba8Texture(gl, 1, 1)));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, decal.w, decal.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, decal.cells);
      gl.uniform1i(p.loc("uDecal"), 3);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, (this.decalHeights ??= createTexture(gl, 1, 1, gl.RG32F, gl.RG, gl.FLOAT)));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, decal.w, decal.h, 0, gl.RG, gl.FLOAT, decal.heights);
      gl.uniform1i(p.loc("uDecalH"), 4);
      gl.uniform2i(p.loc("uDecalSize"), decal.w, decal.h);
      gl.uniform4fv(p.loc("uGrid"), decal.grid ?? [0, 0, 0, 0]);
      gl.uniform2i(p.loc("uFocus"), decal.focus?.x ?? -1, decal.focus?.y ?? -1);
      gl.uniform4fv(p.loc("uFocusLine"), decal.focus?.line ?? [0, 0, 0, 0]);
      gl.uniformMatrix3fv(p.loc("uInv"), false, projectionInverse(frame.projection ?? ISO_PROJECTION));
      gl.uniformMatrix3fv(p.loc("uToBoard"), false, [...decal.toBoard]);
      gl.uniform2f(p.loc("uOrigin"), ox, oy);
      gl.uniform1f(p.loc("uZoom"), k);
      gl.uniform2fv(p.loc("uDepthRange"), frame.depthRange);
      gl.activeTexture(gl.TEXTURE0);
    }
    if (this.underlay) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, (this.underTex ??= rgba8Texture(gl, 1, 1)));
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.underlay);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.uniform1i(p.loc("uUnder"), 2);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (this.underlay) {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
    }
    if (glow) this.glowPass!.draw(glow, w, h, [ox, oy], k);

    // Custom post-palette WebGL2 overlays (e.g. pixelsplat depth-composited lights & volumetrics).
    let colorSlot = 0;
    if (overlays.length > 0) {
      const projection = frame.projection ?? ISO_PROJECTION;
      for (let i = 0; i < overlays.length; i++) {
        const dstSlot = 1 - colorSlot;
        const outputFb = i === overlays.length - 1 && !dof ? null : t.dofFb[dstSlot]!;
        overlays[i]!.draw({
          gl,
          frameTex: shown,
          colorTex: t.dofColor[colorSlot]!,
          paletteTex: this.paletteTex!,
          lutRow: this.lut,
          entityRow: this.world?.rows ?? 1,
          outputFb,
          width: w,
          height: h,
          origin: [ox, oy],
          zoom: k,
          depthRange: frame.depthRange,
          projection,
          night: frame.night ?? false,
        });
        // Restore compositor baseline state after external WebGL2 pass
        gl.disable(gl.BLEND);
        gl.disable(gl.DEPTH_TEST);
        gl.bindVertexArray(this.vao);
        gl.viewport(0, 0, w, h);
        colorSlot = dstSlot;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, dof ? t.dofFb[colorSlot]! : null);
    }

    // Depth of field: each pixel's blur, then across, then down onto the canvas.
    if (dof) {
      gl.useProgram(this.dofProg);
      const D = this.dofU;
      const projection = frame.projection ?? ISO_PROJECTION;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, shown);
      gl.uniform1i(D.loc("uFrame"), 1);
      gl.uniform1i(D.loc("uColor"), 0);
      gl.uniform2f(D.loc("uCanvas"), w, h);
      gl.uniform1f(D.loc("uZoom"), k);
      gl.uniform2f(D.loc("uOrigin"), ox, oy);
      gl.uniform2fv(D.loc("uDepthRange"), frame.depthRange);
      // sumUV measures along a ray √2 over the ground for each cell across: per cell, as the area's distance is
      gl.uniform3fv(D.loc("uRow"), sumUV(projection).map((n) => n / Math.SQRT2));
      gl.uniformMatrix3fv(D.loc("uInv"), false, projectionInverse(projection));
      const f = dof.focus;
      gl.uniform1i(D.loc("uArea"), "area" in f ? 1 : 0);
      if ("area" in f) {
        const [u0, v0, u1, v1] = f.area;
        gl.uniform4f(D.loc("uBox"), (u0 + u1) / 2, (v0 + v1) / 2, Math.abs(u1 - u0) / 2, Math.abs(v1 - v0) / 2);
      }
      gl.uniform4f(D.loc("uFocus"), "row" in f ? f.row / Math.SQRT2 : 0, dof.range, dof.falloff, dof.blur);
      // a tap a canvas pixel apart, spaced out where the blur would need more than DOF_TAPS
      const step = Math.max(1, Math.ceil((dof.blur * k) / DOF_TAPS));
      gl.uniform1f(D.loc("uStepArt"), step / k);
      gl.activeTexture(gl.TEXTURE0);
      const s0 = colorSlot;
      const s1 = 1 - colorSlot;
      const passes = [
        [0, t.dofFb[s1]!, t.dofColor[s0]!, 0],
        [1, t.dofFb[s0]!, t.dofColor[s1]!, step],
        [2, null, t.dofColor[s0]!, step],
      ] as const;
      for (const [pass, fb, from, dx] of passes) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.bindTexture(gl.TEXTURE_2D, from);
        gl.uniform1i(D.loc("uPass"), pass);
        gl.uniform2f(D.loc("uDir"), pass === 2 ? 0 : dx, pass === 2 ? dx : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.activeTexture(gl.TEXTURE0);

    // Buildings on their own (D-162), far to near, each at its opacity, where it stood in front of what's drawn
    if (lone.length) {
      gl.useProgram(this.loneProg);
      const L = this.loneU;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, shown);
      gl.uniform1i(L.loc("uFrame"), 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
      gl.uniform1i(L.loc("uPalette"), 2);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(L.loc("uImage"), 0);
      gl.uniform2f(L.loc("uTarget"), w, h);
      gl.uniform2f(L.loc("uCanvas"), this.canvas.width, this.canvas.height);
      gl.uniform1f(L.loc("uZoom"), k);
      gl.uniform2fv(L.loc("uDepthRange"), frame.depthRange);
      gl.uniform1i(L.loc("uLut"), this.lut);
      for (const { image: img, alpha } of lone) {
        const x = (img.image.left - ox) * k;
        const y = (img.image.top - oy) * k;
        if (alpha <= 0 || x >= w || y >= h || x + img.image.width * k <= 0 || y + img.image.height * k <= 0) continue;
        gl.bindTexture(gl.TEXTURE_2D, img.texture);
        gl.uniform2f(L.loc("uRectOrigin"), x, y);
        gl.uniform2f(L.loc("uRectSize"), img.image.width, img.image.height);
        gl.uniform1f(L.loc("uDepthBase"), img.image.depthBase);
        gl.uniform1f(L.loc("uAlpha"), alpha);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      gl.disable(gl.BLEND);
      for (const unit of [2, 1, 0]) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
    }

    // Outlines round sprites (D-170), over everything
    const outlined = sprites.filter((s) => s.outline);
    if (outlined.length) {
      gl.useProgram(this.outlineProg);
      const O = this.outlineU;
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(O.loc("uImage"), 0);
      gl.uniform2f(O.loc("uTarget"), w, h);
      gl.uniform2f(O.loc("uCanvas"), this.canvas.width, this.canvas.height);
      gl.uniform1f(O.loc("uZoom"), k);
      const m = Math.min(3, Math.max(1, Math.round(6 / k)));
      gl.uniform1i(O.loc("uWidth"), m);
      for (const s of outlined) {
        const [left, top] = spriteAt(s);
        const img = s.sprite;
        const x = (left - m - ox) * k;
        const y = (top - m - oy) * k;
        if (x >= w || y >= h || x + (img.image.width + 2 * m) * k <= 0 || y + (img.image.height + 2 * m) * k <= 0) continue;
        const [r, g, b] = s.outline!;
        gl.bindTexture(gl.TEXTURE_2D, img.texture);
        gl.uniform2f(O.loc("uRectOrigin"), x, y);
        gl.uniform2f(O.loc("uRectSize"), img.image.width + 2 * m, img.image.height + 2 * m);
        gl.uniform4f(O.loc("uColor"), r / 255, g / 255, b / 255, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }
}
