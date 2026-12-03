import type { DifficultySpec } from "./runs";

/**
 * Pressures (D-211): restrictions laid on Mastery, each worth points, their sum the run's pressure. Earned by holding a city on
 * Mastery ("Mastery"); a run may take as much pressure as two more than the most it has held a city under, so the ladder climbs
 * a step or two at a time.
 */
export interface Pressure {
  id: string;
  name: string;
  about: string;
  points: number;
}

export const PRESSURES: readonly Pressure[] = [
  { id: "thin", name: "Thin trust", about: "The city starts with a trust less.", points: 1 },
  { id: "noreset", name: "No take-backs", about: "No resets.", points: 1 },
  { id: "artillery", name: "Early artillery", about: "Mortars from the first wave.", points: 1 },
  { id: "lean", name: "Lean depot", about: "Weapons and cores cost ★1 more.", points: 1 },
  { id: "crowded", name: "Crowded", about: "An invader more in every block.", points: 2 },
  { id: "reinforced", name: "Reinforced", about: "A landing more after every round.", points: 2 },
  { id: "relentless", name: "Relentless", about: "From the second wave, fights a careless turn costs more in.", points: 2 },
  { id: "warlord", name: "Warlord", about: "A boss leads the third wave's blocks too.", points: 2 },
];
export const isPressure = (x: unknown): x is string => typeof x === "string" && PRESSURES.some((p) => p.id === x);

/** A set of pressures' sum. */
export const pressureOf = (ids: readonly string[]): number => PRESSURES.filter((p) => ids.includes(p.id)).reduce((n, p) => n + p.points, 0);

/** The most pressure a run may take: two more than the most a city was held under. */
export const pressureCap = (held: number): number => held + 2;

/** What a run's pressures do to the game: its difficulty's numbers changed, and the fights and depot it makes. */
export interface Pressed {
  level: DifficultySpec;
  /** Invaders more in every block, landings more after every round. */
  invaders: number;
  arrivals: number;
  /** Mortars in the first wave's pool. */
  earlyMortars: boolean;
  /** The depot's prices, up by this. */
  markup: number;
  /** A boss leads the third wave's blocks too (the fourth's always). */
  bossWave3: boolean;
}

export function pressed(level: DifficultySpec, ids: readonly string[]): Pressed {
  const on = (id: string) => ids.includes(id);
  const ramp = on("relentless")
    ? Object.fromEntries([2, 3, 4].map((w) => [w, [(level.ramp[w]?.[0] ?? 0.04) + 0.04, 1] as const]))
    : level.ramp;
  return {
    level: { ...level, trust: level.trust - (on("thin") ? 1 : 0), resets: on("noreset") ? 0 : level.resets, ramp },
    invaders: on("crowded") ? 1 : 0,
    arrivals: on("reinforced") ? 1 : 0,
    earlyMortars: on("artillery"),
    markup: on("lean") ? 1 : 0,
    bossWave3: on("warlord"),
  };
}
