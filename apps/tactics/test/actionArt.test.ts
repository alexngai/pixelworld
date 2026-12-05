import type { Weapon } from "@pixelworlds/tactics";
import { describe, expect, it } from "vitest";
import { holdArt, weaponArt } from "../src/actionArt";

/** Each action as a pixel diagram of what it does (D-232). */
describe("the actions' pictures", () => {
  const w = (o: Partial<Weapon>): Weapon => ({ name: "x", kind: "melee", damage: 1, push: false, ...o });
  const pixels = (svg: string) => svg.match(/<rect /g)?.length ?? 0;

  it("draws each kind of action differently", () => {
    const kinds: Weapon["kind"][] = ["melee", "shot", "lob", "hoist", "evacuate", "charge"];
    const arts = kinds.map((kind) => weaponArt(w({ kind }), ""));
    expect(new Set(arts).size).toBe(kinds.length);
    for (const a of [...arts, holdArt()]) expect(pixels(a)).toBeGreaterThan(5);
  });

  it("shows a push, a fire and a dousing", () => {
    const plain = weaponArt(w({}), "");
    expect(weaponArt(w({ push: true }), "")).not.toBe(plain);
    expect(weaponArt(w({ ignites: true }), "")).toContain("#ff8c3a");
    expect(weaponArt(w({ douses: true }), "")).toContain("#5fb4ff");
  });

  it("names it on hover, safely", () => {
    expect(weaponArt(w({ name: "ram" }), 'pushes <"it">')).toContain("<title>ram: pushes it</title>");
  });
});
