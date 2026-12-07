/**
 * Per-face storage, for the live view (Baker.liveFrame): a mesh's axis-aligned rectangles (what greedy voxel meshing emits, as two triangles
 * a, b, c, a, c, e of six vertices × 80 bytes) as one 44-byte record each, drawn as instanced four-corner strips whose
 * vertex shader makes the corners back from it. What isn't such a rectangle stays a triangle mesh.
 *
 * A record (FACE_BYTES):
 *   0  a: corner (i, j)          float32 × 3
 *  12  c: corner (i + w, j + h)  float32 × 3      b and e take one coordinate each from c: no arithmetic, exact
 *  24  w, h: texels across       uint16 × 2       0 for a face of one colour
 *  28  code                      uint8 × 4        d | (normal +) << 2 | u << 3; face kind; ambient occlusion × 255; 1: no faceRef
 *  32  material                  uint16 (+ 2 spare)
 *  36  owning cell               uint16 × 2
 *  40  texel offset              uint32
 */
import { TEXEL_ROW, type CellRect, type InstancedBatch, type MeshData } from "@pixelworlds/generators";
import { ATTRIBS, GBUFFER_VS, SHADOW_VS } from "./shaders";

export const FACE_BYTES = 44;

/** A mesh's rectangles, a record each (above), and the texels they draw from. */
export interface FaceSet {
  count: number;
  data: ArrayBuffer;
  texels?: Uint8Array;
}

const QUAD_ATTRIBS = /* glsl */ `
layout(location = 0) in vec3 qA;
layout(location = 1) in vec3 qC;
layout(location = 2) in uvec2 qWH;
layout(location = 3) in uvec4 qCode;
layout(location = 4) in uint qMat;
layout(location = 5) in uvec2 qCell;
layout(location = 6) in uint qTexel;
vec3 aPos; vec3 aNormal; vec3 aMat; vec2 aCell; vec2 aRoad; float aGeol; vec3 aInstOffset; vec2 aInstCell; vec2 aFaceUv; vec4 aFaceRef;
// the face's corner gl_VertexID of the strip b, a, c, e (triangles b a c and a c e: split along a–c, as the mesh's are):
// what a triangle mesh's vertex there would hold
void quadVertex() {
  int k = gl_VertexID;
  bool cu = k == 0 || k == 2;
  bool cv = k >= 2;
  int d = int(qCode.x & 3u);
  int u = int((qCode.x >> 3) & 3u);
  int v = 3 - d - u;
  aPos = qA;
  if (cu) aPos[u] = qC[u];
  if (cv) aPos[v] = qC[v];
  aNormal = vec3(0.0);
  aNormal[d] = (qCode.x & 4u) != 0u ? 1.0 : -1.0;
  aMat = vec3(float(qMat), float(qCode.y), float(qCode.z) / 255.0);
  aCell = vec2(qCell);
  aRoad = vec2(0.0);
  aGeol = 0.0;
  aInstOffset = vec3(0.0);
  aInstCell = vec2(0.0);
  aFaceUv = vec2(cu ? float(qWH.x) : 0.0, cv ? float(qWH.y) : 0.0);
  aFaceRef = qCode.w == 1u ? vec4(0.0, 0.0, 0.0, 1.0)
    : qWH.x > 0u ? vec4(float(qTexel / ${TEXEL_ROW}u), float(qTexel % ${TEXEL_ROW}u), float(qWH.x), float(qWH.y)) : vec4(0.0);
}
`;

const quadded = (vs: string) => {
  if (!vs.includes(ATTRIBS) || vs.split("void main() {").length !== 2) throw new Error("faces: a vertex shader changed shape");
  return `${vs.replace(ATTRIBS, QUAD_ATTRIBS).replace("void main() {", "void meshMain() {")}\nvoid main() { quadVertex(); meshMain(); }\n`;
};
/** The G-buffer and shadow vertex shaders for faces: the mesh ones, fed from a record. */
export const QUAD_GBUFFER_VS = quadded(GBUFFER_VS);
export const QUAD_SHADOW_VS = quadded(SHADOW_VS);

/**
 * A mesh's rectangles as records, and what's left as a triangle mesh (null: nothing). A rectangle is six vertices a, b,
 * c, a, c, e sharing everything but position and place on the face, flat on an axis with sides along the other two,
 * road and geology 0, and whole numbers where a record keeps them; anything else is a triangle (three vertices) kept.
 */
export function packFaces(mesh: MeshData): { faces: FaceSet | null; rest: MeshData | null } {
  const { position: P, normal: N, material: M, cell: C, road: R, geology: G, faceUv: UV, faceRef: F } = mesh;
  const n = mesh.vertexCount;
  const out = new ArrayBuffer(Math.floor(n / 6) * FACE_BYTES);
  const f32 = new Float32Array(out);
  const u16 = new Uint16Array(out);
  const u8 = new Uint8Array(out);
  const u32 = new Uint32Array(out);
  const keep: number[] = []; // first vertices of triangles kept
  let count = 0;
  const same = (arr: Float32Array | undefined, size: number, i: number, j: number) => {
    if (!arr) return true;
    for (let s = 0; s < size; s++) if (arr[i * size + s] !== arr[j * size + s]) return false;
    return true;
  };
  const whole = (x: number, max: number) => Number.isInteger(x) && x >= 0 && x <= max;
  const quad = (i: number): boolean => {
    if (i + 6 > n) return false;
    // a, b, c, a, c, e
    if (!same(P, 3, i, i + 3) || !same(P, 3, i + 2, i + 4)) return false;
    for (let k = 1; k < 6; k++)
      if (!same(N, 3, i, i + k) || !same(M, 3, i, i + k) || !same(C, 2, i, i + k) || !same(R, 2, i, i + k) || !same(G, 1, i, i + k) || !same(F, 4, i, i + k)) return false;
    if (R[i * 2] !== 0 || R[i * 2 + 1] !== 0 || G[i] !== 0) return false;
    // flat on axis d, normal ±1 along it
    let d = -1;
    for (let s = 0; s < 3; s++) {
      const v = N[i * 3 + s]!;
      if (v === 1 || v === -1) {
        if (d >= 0) return false;
        d = s;
      } else if (v !== 0) return false;
    }
    if (d < 0) return false;
    const a = i, b = i + 1, c = i + 2, e = i + 5;
    const p = (v: number, s: number) => P[v * 3 + s]!;
    // b differs from a along u only, e along v only, and c is (b's u, e's v)
    let u = -1;
    for (let s = 0; s < 3; s++) if (p(b, s) !== p(a, s)) u = u < 0 ? s : 9;
    if (u < 0 || u > 2 || u === d) return false;
    const v = 3 - d - u;
    if (p(e, d) !== p(a, d) || p(e, u) !== p(a, u) || p(e, v) === p(a, v)) return false;
    if (p(c, d) !== p(a, d) || p(c, u) !== p(b, u) || p(c, v) !== p(e, v)) return false;
    // its place on the face: (0, 0), (w, 0), (w, h), (0, h)
    let w = 0, h = 0;
    if (UV) {
      w = UV[b * 2]!;
      h = UV[e * 2 + 1]!;
      const uv = (vv: number) => [UV[vv * 2]!, UV[vv * 2 + 1]!];
      const want = [[0, 0], [w, 0], [w, h], [0, 0], [w, h], [0, h]];
      for (let k = 0; k < 6; k++) {
        const [x, y] = uv(i + k);
        if (x !== want[k]![0] || y !== want[k]![1]) return false;
      }
      if (!whole(w, 65535) || !whole(h, 65535)) return false;
    }
    let texel = 0;
    if (F) {
      const [f0, f1, fw, fh] = [F[a * 4]!, F[a * 4 + 1]!, F[a * 4 + 2]!, F[a * 4 + 3]!];
      if (fw || fh) {
        if (fw !== w || fh !== h || !whole(f0, 2 ** 20) || !whole(f1, TEXEL_ROW - 1)) return false;
        texel = f0 * TEXEL_ROW + f1;
      } else if (f0 || f1 || w || h) return false;
    }
    const [mat, kind, ao] = [M[a * 3]!, M[a * 3 + 1]!, M[a * 3 + 2]!];
    if (!whole(mat, 65535) || !whole(kind, 255) || !whole(ao * 255, 255)) return false;
    const [cx, cy] = [C[a * 2]!, C[a * 2 + 1]!];
    if (!whole(cx, 65535) || !whole(cy, 65535)) return false;
    const r = count * FACE_BYTES;
    f32.set([p(a, 0), p(a, 1), p(a, 2), p(c, 0), p(c, 1), p(c, 2)], r / 4);
    u16[(r + 24) / 2] = w;
    u16[(r + 26) / 2] = h;
    u8.set([d | ((N[a * 3 + d]! > 0 ? 1 : 0) << 2) | (u << 3), kind, ao * 255, F ? 0 : 1], r + 28);
    u16[(r + 32) / 2] = mat;
    u16[(r + 36) / 2] = cx;
    u16[(r + 38) / 2] = cy;
    u32[(r + 40) / 4] = texel;
    count++;
    return true;
  };
  for (let i = 0; i < n; ) {
    if (quad(i)) i += 6;
    else {
      keep.push(i);
      i += 3;
    }
  }
  const faces = count ? { count, data: out.slice(0, count * FACE_BYTES), ...(mesh.texels ? { texels: mesh.texels } : {}) } : null;
  return { faces, rest: keep.length ? subMesh(mesh, keep, 3) : null };
}

/**
 * The primitives (triangles, or a "lines" mesh's segments) of a mesh whose owning cell lies in `owned`, as a mesh (null:
 * none): what a bake that owns those cells draws of it. A primitive's cell is its last vertex's, as the G-buffer's flat
 * `vCell` takes it.
 */
export function ownedPart(mesh: MeshData, owned: CellRect): MeshData | null {
  const n = mesh.primitive === "lines" ? 2 : 3;
  const C = mesh.cell;
  const keep: number[] = [];
  for (let i = 0; i + n <= mesh.vertexCount; i += n) {
    const x = C[(i + n - 1) * 2]!;
    const y = C[(i + n - 1) * 2 + 1]!;
    if (x >= owned.x0 && y >= owned.y0 && x < owned.x1 && y < owned.y1) keep.push(i);
  }
  return keep.length === mesh.vertexCount / n ? mesh : keep.length ? subMesh(mesh, keep, n) : null;
}

/** An instanced batch's instances whose owning cell lies in `owned` (null: none); the mesh they share is kept as it is. */
export function ownedInstances(batch: InstancedBatch, owned: CellRect): InstancedBatch | null {
  const keep: number[] = [];
  for (let i = 0; i < batch.cells.length / 2; i++) {
    const x = batch.cells[i * 2]!;
    const y = batch.cells[i * 2 + 1]!;
    if (x >= owned.x0 && y >= owned.y0 && x < owned.x1 && y < owned.y1) keep.push(i);
  }
  if (keep.length === batch.cells.length / 2) return batch;
  if (!keep.length) return null;
  const offsets = new Float32Array(keep.length * 3);
  const cells = new Float32Array(keep.length * 2);
  keep.forEach((k, j) => {
    offsets.set(batch.offsets.subarray(k * 3, k * 3 + 3), j * 3);
    cells.set(batch.cells.subarray(k * 2, k * 2 + 2), j * 2);
  });
  return { mesh: batch.mesh, offsets, cells };
}

/** The primitives of `n` vertices starting at `keep`, as a mesh of their own (texels shared). */
function subMesh(mesh: MeshData, keep: readonly number[], n: number): MeshData {
  const pick = (arr: Float32Array, size: number) => {
    const o = new Float32Array(keep.length * n * size);
    keep.forEach((v, t) => o.set(arr.subarray(v * size, (v + n) * size), t * n * size));
    return o;
  };
  return {
    vertexCount: keep.length * n,
    position: pick(mesh.position, 3),
    normal: pick(mesh.normal, 3),
    material: pick(mesh.material, 3),
    cell: pick(mesh.cell, 2),
    road: pick(mesh.road, 2),
    geology: pick(mesh.geology, 1),
    ...(mesh.primitive ? { primitive: mesh.primitive } : {}),
    ...(mesh.faceUv && mesh.faceRef ? { faceUv: pick(mesh.faceUv, 2), faceRef: pick(mesh.faceRef, 4), ...(mesh.texels ? { texels: mesh.texels } : {}) } : {}),
  };
}
