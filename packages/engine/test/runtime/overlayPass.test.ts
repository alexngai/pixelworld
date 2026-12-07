import { describe, expect, it } from "vitest";
import { ISO_PROJECTION } from "@pixelworlds/grid";
import { Compositor, type OverlayPassContext } from "../../src/runtime/compositor";

function fakeGL() {
  let nextId = 1;
  const tag = (kind: string) => ({ __kind: kind, id: nextId++ });
  const calls: { fn: string; args: unknown[] }[] = [];
  const state = {
    blend: false,
    depthTest: false,
    vao: null as unknown,
    fb: null as unknown,
    viewport: [0, 0, 0, 0] as number[],
  };

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    RENDERBUFFER: 0x8d41,
    DEPTH_COMPONENT24: 0x81a6,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_ATTACHMENT: 0x8d00,
    NONE: 0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    DEPTH_TEST: 0x0b71,
    BLEND: 0x0be2,
    LESS: 0x0201,
    GREATER: 0x0204,
    TRIANGLES: 0x0004,
    UNPACK_ALIGNMENT: 0x0cf5,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,

    createShader: () => tag("shader"),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    deleteShader: () => {},
    createProgram: () => tag("program"),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
    deleteProgram: () => {},
    getUniformLocation: (_p: unknown, name: string) => ({ name }),
    createVertexArray: () => tag("vao"),
    deleteVertexArray: () => {},
    bindVertexArray: (v: unknown) => {
      state.vao = v;
      calls.push({ fn: "bindVertexArray", args: [v] });
    },
    createTexture: () => tag("tex"),
    deleteTexture: () => {},
    activeTexture: () => {},
    bindTexture: () => {},
    pixelStorei: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    texParameteri: () => {},
    createRenderbuffer: () => tag("rb"),
    deleteRenderbuffer: () => {},
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    createFramebuffer: () => tag("fb"),
    deleteFramebuffer: () => {},
    bindFramebuffer: (_target: number, fb: unknown) => {
      state.fb = fb;
      calls.push({ fn: "bindFramebuffer", args: [fb] });
    },
    framebufferTexture2D: () => {},
    framebufferRenderbuffer: () => {},
    drawBuffers: () => {},
    readBuffer: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    viewport: (x: number, y: number, w: number, h: number) => {
      state.viewport = [x, y, w, h];
      calls.push({ fn: "viewport", args: [x, y, w, h] });
    },
    clearColor: () => {},
    clearDepth: () => {},
    clear: () => {},
    enable: (cap: number) => {
      if (cap === 0x0be2) state.blend = true;
      if (cap === 0x0b71) state.depthTest = true;
    },
    disable: (cap: number) => {
      if (cap === 0x0be2) state.blend = false;
      if (cap === 0x0b71) state.depthTest = false;
    },
    depthFunc: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    useProgram: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform1fv: () => {},
    uniform2f: () => {},
    uniform2fv: () => {},
    uniform3fv: () => {},
    uniform4f: () => {},
    uniform4fv: () => {},
    uniformMatrix3fv: () => {},
    drawArrays: () => {},
  };

  const canvas = {
    width: 320,
    height: 180,
    getContext: () => gl,
  } as unknown as HTMLCanvasElement;

  return { canvas, gl, state, calls };
}

const baseFrame = {
  left: -10,
  top: 20,
  fracX: 0.25,
  fracY: 0.5,
  zoom: 2,
  depthRange: [-5, 45] as [number, number],
  projection: ISO_PROJECTION,
};

describe("Compositor overlay screen passes", () => {
  it("invokes custom post-palette overlays in order with ping-pong FBO routing and restores GL state", () => {
    const { canvas, state } = fakeGL();
    const comp = new Compositor(canvas);
    comp.setPalette(new Uint8Array(256 * 2 * 4), 2);
    comp.lut = 1;

    const seen: OverlayPassContext[] = [];
    // night comes from the view (it swaps the night palette into the world's row), not from the row
    comp.render({ ...baseFrame, night: true }, [], [], [], [], [], [], [
      {
        id: "splat-1",
        draw(ctx) {
          seen.push(ctx);
          // Deliberately mutate GL state to verify compositor restores it
          ctx.gl.enable(ctx.gl.BLEND);
          ctx.gl.enable(ctx.gl.DEPTH_TEST);
          ctx.gl.bindVertexArray(null);
          ctx.gl.viewport(0, 0, 16, 16);
        },
      },
      {
        id: "splat-2",
        draw(ctx) {
          seen.push(ctx);
        },
      },
    ]);

    expect(seen).toHaveLength(2);
    expect(seen[0]!.width).toBe(320);
    expect(seen[0]!.height).toBe(180);
    expect(seen[0]!.origin).toEqual([-9.75, 20.5]);
    expect(seen[0]!.zoom).toBe(2);
    expect(seen[0]!.depthRange).toEqual([-5, 45]);
    expect(seen[0]!.lutRow).toBe(1);
    expect(seen[0]!.entityRow).toBe(2); // after the world's two rows
    expect(seen[0]!.night).toBe(true);
    // First overlay writes into offscreen ping-pong FBO, second writes directly to display canvas (null)
    expect(seen[0]!.outputFb).not.toBeNull();
    expect(seen[1]!.outputFb).toBeNull();
    // Ping-pong: second overlay reads a distinct colorTex from first overlay
    expect(seen[1]!.colorTex).not.toBe(seen[0]!.colorTex);
    // Compositor restored baseline GL state after external overlay draws
    expect(state.blend).toBe(false);
    expect(state.depthTest).toBe(false);
    expect(state.vao).not.toBeNull();
    expect(state.viewport).toEqual([0, 0, 320, 180]);

    comp.dispose();
  });

  it("routes the last overlay into an offscreen FBO when depth of field is active", () => {
    const { canvas, state } = fakeGL();
    const comp = new Compositor(canvas);
    comp.setPalette(new Uint8Array(256 * 4));

    let captured: OverlayPassContext | undefined;
    comp.render(
      {
        ...baseFrame,
        dof: { focus: { row: 10 }, range: 4, falloff: 8, blur: 4 },
      },
      [],
      [],
      [],
      [],
      [],
      [],
      [
        {
          id: "splat-before-dof",
          draw(ctx) {
            captured = ctx;
          },
        },
      ],
    );

    // Must write into offscreen FBO so DoF can blur the overlay result before presenting to null
    expect(captured!.outputFb).not.toBeNull();
    expect(state.fb).toBeNull();
    // one world row: the entities' palette is row 1; no night in the frame is day
    expect(captured!.lutRow).toBe(0);
    expect(captured!.entityRow).toBe(1);
    expect(captured!.night).toBe(false);

    comp.dispose();
  });
});
