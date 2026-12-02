import { describe, expect, it } from "vitest";
import { offers, stepOf, type CampaignState } from "../src/campaign";
import { CITIES } from "../src/sites";

const tour = (held: string[], seed = 7): CampaignState => ({ seed, length: 3, held, squad: "demolition", difficulty: "standard", pressures: [], carry: null });

describe("a campaign (D-211)", () => {
  it("offers two cities not yet held, the same for the same seed and step", () => {
    const first = offers(tour([]));
    expect(first).toHaveLength(2);
    expect(first[0]).not.toBe(first[1]);
    expect(offers(tour([]))).toEqual(first);
    const next = offers(tour([first[0]!.world]));
    expect(next.map((c) => c.world)).not.toContain(first[0]!.world);
    // different seeds draw differently, somewhere among a few
    const draws = new Set([1, 2, 3, 4, 5, 6].map((s) => offers(tour([], s)).map((c) => c.world).join()));
    expect(draws.size).toBeGreaterThan(1);
  });

  it("says its step, and runs out of cities to offer only past them all", () => {
    expect(stepOf(tour(["a"]))).toBe("city 2 of 3");
    expect(offers(tour(CITIES.slice(0, -1).map((c) => c.world)))).toHaveLength(1);
  });
});
