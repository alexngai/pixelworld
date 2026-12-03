import { FIGHTERS, type Loadout } from "@pixelworlds/tactics";
import type { FightOutcome } from "./fight";
import type { Profile } from "./runs";

/**
 * Pilots (D-211): a roster kept with the profile, a pilot to a rig. A pilot ranks up on blocks its rig stands through (a clean
 * hold most), each rank a perk; a rig that goes down takes its pilot with it, for good, and the rig fights on without one.
 * The roster is filled back to three with recruits as runs begin.
 */

export type PerkId = "plated" | "hitter" | "steady";
export const PERKS: Record<PerkId, { name: string; about: string }> = {
  plated: { name: "Plated", about: "+1 hit point" },
  hitter: { name: "Hard hitter", about: "+1 damage with the first weapon" },
  steady: { name: "Steady hand", about: "+1 damage with the second weapon" },
};

export interface Pilot {
  id: string;
  name: string;
  /** Experience: 2 a block held, 1 one held with losses, its rig standing. */
  xp: number;
  /** The perks it gains as it ranks up, in order (its first at rank 2, its second at rank 3). */
  path: [PerkId, PerkId];
}

/** Rank from experience: a recruit 1, then 2 at 3, 3 at 7. */
export const RANKS = [0, 3, 7];
export const rankOf = (p: Pilot): number => RANKS.filter((x) => p.xp >= x).length;
export const perksOf = (p: Pilot): PerkId[] => p.path.slice(0, rankOf(p) - 1);
export const stars = (p: Pilot): string => "★".repeat(rankOf(p));

const NAMES = [
  "Ana Duarte", "Kofi Mensah", "Mei Tanaka", "Ravi Iyer", "Lena Brandt", "Tomás Rivera", "Aiko Mori", "Sam Okoro", "Nadia Haddad", "Jun Park",
  "Elif Kaya", "Marco Bianchi", "Zara Ali", "Owen Price", "Priya Nair", "Diego Soto", "Hana Kim", "Luc Moreau", "Ayo Bello", "Sofia Rossi",
  "Kai Lee", "Maya Cohen", "Ivan Petrov", "Rosa Lima", "Theo Wright", "Yara Saleh", "Noah Berg", "Lin Chen", "Amara Diallo", "Felix Wong",
];
const PATHS: [PerkId, PerkId][] = [
  ["plated", "hitter"],
  ["hitter", "steady"],
  ["steady", "plated"],
  ["plated", "steady"],
  ["hitter", "plated"],
];

/** A recruit: a name not on the roster, a perk path, by the seed. */
export function recruit(p: Profile, seed: number, name?: string, xp = 0): Pilot {
  const taken = new Set((p.pilots ?? []).map((x) => x.name));
  const free = NAMES.filter((n) => !taken.has(n));
  const pick = name ?? free[seed % Math.max(1, free.length)] ?? `Pilot ${seed % 1000}`;
  return { id: `${pick}-${seed}`, name: pick, xp, path: PATHS[seed % PATHS.length]! };
}

/** The roster filled back to three, and the veterans earned (`recruitsEarned`) joined once, ranked. */
export function fillRoster(p: Profile, seed: number, veterans: readonly string[]): void {
  p.pilots ??= [];
  p.joined ??= [];
  for (const v of veterans)
    if (!p.joined.includes(v)) {
      p.joined.push(v);
      p.pilots.push(recruit(p, seed++, v, RANKS[1]!));
    }
  while (p.pilots.length < 3) p.pilots.push(recruit(p, seed++));
}

/** A pilot in a rig's seat for a run: who, and the perks it has now (kept with the run, as the run's loadouts read them). */
export interface Seat {
  id: string;
  name: string;
  perks: PerkId[];
}
export const seatOf = (p: Pilot): Seat => ({ id: p.id, name: p.name, perks: perksOf(p) });

/** The pilots for a run's rigs: the highest ranked first, as many as there are rigs. */
export const crewFor = (p: Profile, rigs: number): Seat[] => [...(p.pilots ?? [])].sort((a, b) => b.xp - a.xp).slice(0, rigs).map(seatOf);

/** A rig's loadout with its pilot's perks: plating, more damage. */
export function piloted(l: Loadout, perks: readonly PerkId[]): Loadout {
  if (!perks.length) return l;
  const arms = l.arms.map((w, i) => {
    const more = (perks.includes("hitter") && i === 0 ? 1 : 0) + (perks.includes("steady") && i === (l.arms.length > 2 ? 1 : 0) && w.kind !== "evacuate" ? 1 : 0);
    return more && w.damage > 0 ? { ...w, damage: w.damage + more } : w;
  });
  return { ...l, arms, ...(perks.includes("plated") ? { hp: (l.hp ?? FIGHTERS[l.kind].hp) + 1 } : {}) };
}

/** After a block: the pilots whose rigs went down lost, the rest ranked up by it. Said, for the result screen. */
export function afterBlock(p: Profile, crew: readonly (Seat | null)[], o: FightOutcome): { lost: { pilot: Pilot; rig: number }[]; promoted: { pilot: Pilot; perk: PerkId }[] } {
  const lost: { pilot: Pilot; rig: number }[] = [];
  const promoted: { pilot: Pilot; perk: PerkId }[] = [];
  const gain = o.grade === "held" ? 2 : o.grade === "losses" ? 1 : 0;
  crew.forEach((seat, i) => {
    const pilot = seat ? p.pilots?.find((x) => x.id === seat.id) : undefined;
    if (!pilot) return;
    if (o.rigsLost.includes(i)) {
      lost.push({ pilot, rig: i });
      p.pilots = p.pilots!.filter((x) => x !== pilot);
      p.fallen = [...(p.fallen ?? []), pilot.name];
      return;
    }
    const before = rankOf(pilot);
    pilot.xp += gain;
    if (rankOf(pilot) > before) promoted.push({ pilot, perk: pilot.path[rankOf(pilot) - 2]! });
  });
  return { lost, promoted };
}

/** A block's pilots, said: who was lost, who ranked up. */
export const pilotLines = (r: ReturnType<typeof afterBlock>, rigName: (rig: number) => string): string =>
  [
    ...r.lost.map((x) => `<p class="lost-pilot">${x.pilot.name} was lost with the ${rigName(x.rig)}, for good. The rig fights on without a pilot.</p>`),
    ...r.promoted.map(({ pilot, perk }) => `<p class="unlock">${pilot.name} ranks up ${stars(pilot)}: ${PERKS[perk].name} (${PERKS[perk].about}).</p>`),
  ].join("");
