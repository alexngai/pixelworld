import { MeshBuilder, TEXEL_ROW, VoxelModel, meshVoxels, type MeshData } from "@pixelworlds/generators";
import { describe, expect, it } from "vitest";
import { FACE_BYTES, packFaces, type FaceSet } from "../src/faces";

/** The six vertices (a, b, c, a, c, e) each record stands for, as the quad shader reads them (faces.ts), a string each. */
function expand(fs: FaceSet, withRef: boolean): string[] {
  const f32 = new Float32Array(fs.data);
  const u16 = new Uint16Array(fs.data);
  const u8 = new Uint8Array(fs.data);
  const u32 = new Uint32Array(fs.data);
  const out: string[] = [];
  for (let r = 0; r < fs.count; r++) {
    const o = r * FACE_BYTES;
    const a = [...f32.subarray(o / 4, o / 4 + 3)];
    const c = [...f32.subarray(o / 4 + 3, o / 4 + 6)];
    const [w, h] = [u16[(o + 24) / 2]!, u16[(o + 26) / 2]!];
    const [code, kind, ao, noRef] = [...u8.subarray(o + 28, o + 32)] as [number, number, number, number];
    const d = code & 3;
    const u = (code >> 3) & 3;
    const v = 3 - d - u;
    const n = [0, 0, 0];
    n[d] = code & 4 ? 1 : -1;
    const texel = u32[(o + 40) / 4]!;
    for (let k = 0; k < 6; k++) {
      const cu = k === 1 || k === 2 || k === 4;
      const cv = k === 2 || k === 4 || k === 5;
      const p = [...a];
      if (cu) p[u] = c[u]!;
      if (cv) p[v] = c[v]!;
      const ref = noRef ? null : w ? [Math.floor(texel / TEXEL_ROW), texel % TEXEL_ROW, w, h] : [0, 0, 0, 0];
      const uv = noRef ? null : [cu ? w : 0, cv ? h : 0];
      out.push(JSON.stringify([p, n, [u16[(o + 32) / 2], kind, ao / 255], [u16[(o + 36) / 2], u16[(o + 38) / 2]], [0, 0], 0, ...(withRef ? [uv, ref] : [])]));
    }
  }
  return out;
}

function vertices(m: MeshData): string[] {
  const out: string[] = [];
  const s = (a: Float32Array, size: number, i: number) => [...a.subarray(i * size, (i + 1) * size)];
  for (let i = 0; i < m.vertexCount; i++)
    out.push(JSON.stringify([s(m.position, 3, i), s(m.normal, 3, i), s(m.material, 3, i), s(m.cell, 2, i), s(m.road, 2, i), m.geology[i], ...(m.faceUv ? [s(m.faceUv, 2, i), s(m.faceRef!, 4, i)] : [])]));
  return out;
}

function building(texels: boolean): MeshData {
  // a block with a facade of two colours (texels when the builder keeps them) and a step on top
  const m = new VoxelModel(6, 4, 8, [0, 3, 9]);
  m.fill(0, 0, 0, 6, 4, 8, 1);
  for (let z = 1; z < 7; z += 2) for (let x = 1; x < 5; x += 2) m.set(x, 0, z, 2);
  m.fill(0, 0, 7, 3, 4, 8, 0);
  const mb = meshVoxels(m, { h: 1 / 16, v: 1 / 8 }, [352.37, 96.5, 12.25], [352, 96], new MeshBuilder({ texels }));
  // and a triangle of its own, which isn't a rectangle
  for (const p of [[0, 0, 0], [1, 0, 0], [0, 1, 0.5]] as const) mb.vertex(p, [0, 0, 1], 105, 4, 0.75, 352, 96);
  return mb.build();
}

describe("packFaces", () => {
  for (const texels of [false, true])
    it(`stores a voxel mesh's rectangles a record each and makes them back exactly (texels: ${texels})`, () => {
      const mesh = building(texels);
      const { faces, rest } = packFaces(mesh);
      expect(faces!.count).toBeGreaterThan(8);
      expect(rest!.vertexCount).toBe(3); // the lone triangle
      const back = [...expand(faces!, texels), ...vertices(rest!)].sort();
      expect(back).toEqual(vertices(mesh).sort());
      // a rectangle: 44 bytes rather than six vertices' 480 (texels) or 336
      expect(faces!.data.byteLength).toBe(faces!.count * FACE_BYTES);
    });
});
