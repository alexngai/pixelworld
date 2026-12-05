import type { Arena } from "@pixelworlds/tactics";
import { describe, expect, it } from "vitest";
import { ROOF_N, roofCells } from "../src/glass";

/** What of its roof each cell holds (D-228): the board's grid on a roof only where the roof runs on, its edge where it ends. */
describe("roofCells", () => {
  const n = ROOF_N;
  // two cells of one building; the left all roof, the right only its left half
  const arena = (roofs: [number, number]) => ({ w: 2, h: 1, struct: Int16Array.from([0, 0]), roof: Float32Array.from(roofs), metersPerStep: 1, structures: [{ object: -1 }] }) as unknown as Arena;
  const on = new Uint8Array(2 * n * n).map((_, i) => (i % (2 * n) < n + n / 2 ? 1 : 0));
  const segs = (s: number[]) => Array.from({ length: s.length / 4 }, (_, i) => s.slice(i * 4, i * 4 + 4).join(",")).sort();

  it("edges each roof where it ends and seams cells where it runs on at one height", () => {
    const cells = roofCells(arena([10, 10]), on, () => true);
    const [left, right] = [cells.get(0)!, cells.get(1)!];
    expect(segs(left.rims)).toEqual(["0,0,0,1", "0,0,1,0", "0,1,1,1"]);
    expect(segs(left.seams)).toEqual(["1,0,1,1"]);
    expect(segs(right.rims)).toEqual(["1,0,1.5,0", "1,1,1.5,1", "1.5,0,1.5,1"]);
    expect(right.seams).toEqual([]);
    // the right cell's outline closes on the seam it shares
    expect(segs(right.outline)).toContain("1,0,1,1");
    expect(right.runs).toHaveLength(4 * n);
    expect(right.runs.slice(0, 4)).toEqual([1, 1.5, 0, 1 / n]);
  });

  it("edges both where the roof steps, and leaves a fallen building out", () => {
    const cells = roofCells(arena([10, 12]), on, () => true);
    expect(segs(cells.get(0)!.rims)).toContain("1,0,1,1");
    expect(cells.get(0)!.seams).toEqual([]);
    expect(roofCells(arena([10, 10]), on, () => false).size).toBe(0);
  });
});
