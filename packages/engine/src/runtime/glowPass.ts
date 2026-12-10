import { Uniforms, compileProgram, createTexture, framebuffer, rgba8Texture, type GL } from "@pixelworlds/bake";

/**
 * The night glow (D-244): the colours the style lights by night (its emissive ramps: lit windows, neon, signs) bleed
 * light onto what's round them. The frame's glowing pixels, at half the art resolution (each texel the mean of the
 * 2 × 2 art pixels it covers), are blurred and added over the drawn colours, in four dithered steps per art pixel so
 * the halo stays pixel art. On wet ground it runs further down (`GlowFrame.streak`), as lights do on a wet street.
 * Whatever draws over the colours after (overlays such as pixelsplat's clouds) covers it.
 */

const VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// a texel per 2 × 2 art pixels from uArt (absolute art px) on: the mean glowing colour of the four, black for the rest
const EXTRACT_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uIndex;    // frame: R index, G B A depth (last 2 bits: page), top-down rows
uniform sampler2D uPalette;
uniform sampler2D uMask;     // 256 × 1: the world's indices that glow
uniform int uLut;
uniform vec2 uCanvas;
uniform vec2 uOrigin;        // absolute art px of the canvas's top-left
uniform float uZoom;         // canvas px per art px
uniform vec2 uArt;           // absolute art px of the glow's first texel
out vec4 o;

vec3 glowAt(vec2 a) {
  ivec2 q = ivec2(floor((a + 0.5 - uOrigin) * uZoom));
  if (q.x < 0 || q.y < 0 || float(q.x) >= uCanvas.x || float(q.y) >= uCanvas.y) return vec3(0.0);
  vec4 f = texelFetch(uIndex, q, 0);
  int index = int(f.r * 255.0 + 0.5);
  // nothing drawn, or an entity in its own palette (D-223): no glow
  if (index == 0 || (int(f.a * 255.0 + 0.5) & 1) == 1 || texelFetch(uMask, ivec2(index, 0), 0).r == 0.0) return vec3(0.0);
  return texelFetch(uPalette, ivec2(index, uLut), 0).rgb;
}

void main() {
  vec2 a = uArt + 2.0 * floor(gl_FragCoord.xy);
  o = vec4(0.25 * (glowAt(a) + glowAt(a + vec2(1.0, 0.0)) + glowAt(a + vec2(0.0, 1.0)) + glowAt(a + vec2(1.0, 1.0))), 1.0);
}
`;

// one direction of a separable Gaussian, uSigma texels, at most 16 a side; uDown more from the texels before (above,
// down the screen: the rows run top down), so the light runs further down
const BLUR_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;
uniform vec2 uDir;
uniform float uSigma;
uniform float uDown;
out vec4 o;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 hi = textureSize(uSrc, 0) - ivec2(1);
  float taps = min(ceil((uSigma + uDown) * 2.5), 16.0);
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = -16; i <= 16; i++) {
    float fi = float(i);
    if (abs(fi) > taps) continue;
    float s = i < 0 ? uSigma + uDown : uSigma;
    float w = exp(-0.5 * fi * fi / (s * s));
    sum += texelFetch(uSrc, clamp(p + ivec2(uDir * fi), ivec2(0), hi), 0).rgb * w;
    wsum += w;
  }
  o = vec4(sum / wsum, 1.0);
}
`;

// added over the colours (blended one to one): an art pixel's glow, its hue at one of four dithered strengths
const ADD_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uGlow;     // linear: read between texels
uniform vec2 uCanvas;
uniform vec2 uOrigin;
uniform float uZoom;
uniform vec2 uArt;
uniform vec2 uSize;          // the glow's texels
uniform float uStrength;
out vec4 o;

const float BAYER[16] = float[16](
   0.0,  8.0,  2.0, 10.0,
  12.0,  4.0, 14.0,  6.0,
   3.0, 11.0,  1.0,  9.0,
  15.0,  7.0, 13.0,  5.0);

void main() {
  vec2 q = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);  // the target's rows run top down
  ivec2 ap = ivec2(floor(uOrigin + q / uZoom));
  vec3 add = texture(uGlow, (vec2(ap) + 0.5 - uArt) / 2.0 / uSize).rgb * uStrength;
  float amt = max(add.r, max(add.g, add.b));
  float th = (BAYER[(ap.y & 3) * 4 + (ap.x & 3)] + 0.5) / 16.0;
  float a = floor(min(amt, 1.0) * 4.0 + th) / 4.0;
  if (amt < 0.004 || a <= 0.0) discard;
  o = vec4(add / amt * a, 0.0);
}
`;

/** What the glow pass needs each frame. */
export interface GlowFrame {
  /** 256 entries, the world's palette indices: non-zero where the colour glows. */
  mask: Uint8Array;
  /** How bright the halo is (1: as bright as the colour itself where it's thickest). */
  strength: number;
  /** How far it spreads, in art px (its Gaussian's deviation). */
  radius: number;
  /** How much further it runs down the screen, in art px (wet ground; 0 or none: as far as it spreads). */
  streak?: number;
}

export class GlowPass {
  private readonly extract: WebGLProgram;
  private readonly blur: WebGLProgram;
  private readonly add: WebGLProgram;
  private readonly eu: Uniforms;
  private readonly bu: Uniforms;
  private readonly au: Uniforms;
  private maskTex: WebGLTexture | null = null;
  private mask: Uint8Array | null = null;
  private tex: WebGLTexture[] = [];
  private fb: WebGLFramebuffer[] = [];
  private size: [number, number] = [0, 0];
  /** Where the frame being drawn's glow starts, in absolute art px. */
  private art: [number, number] = [0, 0];

  constructor(private readonly gl: GL) {
    this.extract = compileProgram(gl, VS, EXTRACT_FS);
    this.blur = compileProgram(gl, VS, BLUR_FS);
    this.add = compileProgram(gl, VS, ADD_FS);
    this.eu = new Uniforms(gl, this.extract);
    this.bu = new Uniforms(gl, this.blur);
    this.au = new Uniforms(gl, this.add);
  }

  dispose(): void {
    const gl = this.gl;
    this.release();
    if (this.maskTex) gl.deleteTexture(this.maskTex);
    this.maskTex = null;
    this.mask = null;
    for (const p of [this.extract, this.blur, this.add]) gl.deleteProgram(p);
  }

  private release(): void {
    for (const f of this.fb) this.gl.deleteFramebuffer(f);
    for (const t of this.tex) this.gl.deleteTexture(t);
    this.fb = [];
    this.tex = [];
  }

  /**
   * The frame's glowing pixels, blurred, into the pass's own targets (it binds them: bind the next target after).
   * `frame` is the frame's index texture, `w` × `h` canvas px, `origin` its top-left in absolute art px.
   */
  prepare(glow: GlowFrame, frame: WebGLTexture, palette: WebGLTexture, lut: number, w: number, h: number, origin: [number, number], zoom: number): void {
    const gl = this.gl;
    // the art pixels the canvas shows, two to a texel from an even one, so a texel holds the same four as the view pans
    this.art = [2 * Math.floor(origin[0] / 2), 2 * Math.floor(origin[1] / 2)];
    const gw = Math.ceil((origin[0] + w / zoom - this.art[0]) / 2);
    const gh = Math.ceil((origin[1] + h / zoom - this.art[1]) / 2);
    if (gw !== this.size[0] || gh !== this.size[1]) {
      this.release();
      for (let i = 0; i < 2; i++) {
        const t = rgba8Texture(gl, gw, gh);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        this.tex.push(t);
        this.fb.push(framebuffer(gl, t, null));
      }
      this.size = [gw, gh];
    }
    if (this.mask !== glow.mask) {
      if (this.maskTex) gl.deleteTexture(this.maskTex);
      this.maskTex = createTexture(gl, 256, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, glow.mask);
      this.mask = glow.mask;
    }
    gl.viewport(0, 0, gw, gh);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb[0]!);
    gl.useProgram(this.extract);
    const e = this.eu;
    [frame, palette, this.maskTex].forEach((tex, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    });
    gl.uniform1i(e.loc("uIndex"), 0);
    gl.uniform1i(e.loc("uPalette"), 1);
    gl.uniform1i(e.loc("uMask"), 2);
    gl.uniform1i(e.loc("uLut"), lut);
    gl.uniform2f(e.loc("uCanvas"), w, h);
    gl.uniform2f(e.loc("uOrigin"), origin[0], origin[1]);
    gl.uniform1f(e.loc("uZoom"), zoom);
    gl.uniform2f(e.loc("uArt"), this.art[0], this.art[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // across into the second, down back into the first
    gl.useProgram(this.blur);
    gl.uniform1i(this.bu.loc("uSrc"), 0);
    gl.uniform1f(this.bu.loc("uSigma"), Math.max(0.5, glow.radius / 2));
    gl.activeTexture(gl.TEXTURE0);
    for (const [src, dst, dir] of [
      [0, 1, [1, 0]],
      [1, 0, [0, 1]],
    ] as const) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb[dst]!);
      gl.bindTexture(gl.TEXTURE_2D, this.tex[src]!);
      gl.uniform2f(this.bu.loc("uDir"), dir[0], dir[1]);
      gl.uniform1f(this.bu.loc("uDown"), dir[1] * ((glow.streak ?? 0) / 2));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /** Add the prepared glow over the bound target (`w` × `h`, bottom-up rows), as `prepare` laid it out. */
  draw(glow: GlowFrame, w: number, h: number, origin: [number, number], zoom: number): void {
    const gl = this.gl;
    gl.useProgram(this.add);
    const a = this.au;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[0]!);
    gl.uniform1i(a.loc("uGlow"), 0);
    gl.uniform2f(a.loc("uCanvas"), w, h);
    gl.uniform2f(a.loc("uOrigin"), origin[0], origin[1]);
    gl.uniform1f(a.loc("uZoom"), zoom);
    gl.uniform2f(a.loc("uArt"), this.art[0], this.art[1]);
    gl.uniform2f(a.loc("uSize"), this.size[0], this.size[1]);
    gl.uniform1f(a.loc("uStrength"), glow.strength);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }
}
