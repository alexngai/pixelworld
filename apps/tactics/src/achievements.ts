import { addFeats, noFeats, type Feats, type Role, type WeaponId } from "@pixelworlds/tactics";
import type { FightOutcome } from "./fight";
import type { Difficulty, Profile } from "./runs";

/**
 * Achievements (D-211): things done in a block or a run, each unlocking a reward tied to it: a squad, a weapon the depot can
 * offer, a paint for the rigs, a harder difficulty or the pressures on it, a veteran pilot, a longer campaign. Kept with the
 * profile, so a reward once earned stays.
 */

/** A paint for the squad's rigs: their bodies drawn in another of the city's colours. */
export const PAINTS = {
  works: { name: "Works yellow", role: "yellow" },
  crimson: { name: "Crimson", role: "red" },
  chrome: { name: "Chrome", role: "steel" },
  ivory: { name: "Ivory", role: "white" },
  neon: { name: "Neon", role: "glow" },
} as const satisfies Record<string, { name: string; role: Role }>;
export type PaintId = keyof typeof PAINTS;
export const isPaint = (x: unknown): x is PaintId => typeof x === "string" && x in PAINTS;

export type Reward =
  | { squad: string; name: string }
  | { weapon: WeaponId; name: string }
  | { paint: PaintId }
  | { difficulty: Difficulty }
  | { pressures: true }
  | { recruit: string }
  | { campaign: "long" };

/** What a run has done so far: its blocks' feats added up, the rigs it lost, its blocks fought. */
export interface RunTally {
  feats: Feats;
  rigsLost: number;
  blocks: number;
}
export const noTally = (): RunTally => ({ feats: noFeats(), rigsLost: 0, blocks: 0 });
export const tallyBlock = (t: RunTally, o: FightOutcome): RunTally => ({ feats: addFeats(t.feats, o.feats), rigsLost: t.rigsLost + o.rigsLost.length, blocks: t.blocks + 1 });

/** What an achievement is judged on: a block's result (with the run's so far), a run's end, a pilot's rank, a campaign's end. */
export type Moment =
  | { at: "block"; outcome: FightOutcome; run: RunTally; difficulty: Difficulty; pressure: number }
  | { at: "run"; held: boolean; run: RunTally; difficulty: Difficulty; pressure: number }
  | { at: "pilot"; rank: number }
  | { at: "campaign"; held: number; of: number };

export interface Achievement {
  id: string;
  name: string;
  /** What it takes, said. */
  about: string;
  reward: Reward;
  reached: (m: Moment) => boolean;
}

const block = (f: (m: Extract<Moment, { at: "block" }>) => boolean) => (m: Moment) => m.at === "block" && f(m);
const run = (f: (m: Extract<Moment, { at: "run" }>) => boolean) => (m: Moment) => m.at === "run" && f(m);
const HARDER: Record<Difficulty, number> = { steady: 0, standard: 1, mastery: 2 };

export const ACHIEVEMENTS: readonly Achievement[] = [
  { id: "drink", name: "Into the drink", about: "Drown two invaders in one block.", reward: { weapon: "foam", name: "foam cannon" }, reached: block((m) => m.outcome.feats.drowned >= 2) },
  { id: "turncoats", name: "Turncoats", about: "Have the invaders strike their own three times in one block.", reward: { weapon: "wreckingBall", name: "wrecking ball" }, reached: block((m) => m.outcome.feats.turned >= 3) },
  { id: "drop", name: "A long way down", about: "Knock an invader off a roof.", reward: { weapon: "pileDriver", name: "pile driver" }, reached: block((m) => m.outcome.feats.fell >= 1) },
  { id: "sweep", name: "Clean sweep", about: "Hold a block with every invader down.", reward: { weapon: "flare", name: "flare" }, reached: block((m) => m.outcome.grade === "held" && m.outcome.routed) },
  { id: "firefighter", name: "Firefighter", about: "Put out three fires in one run.", reward: { squad: "brigade", name: "Fire Brigade" }, reached: block((m) => m.run.feats.doused >= 3) },
  { id: "timber", name: "Timber!", about: "Bring a toppling building down on an invader.", reward: { squad: "heavy", name: "Heavy Works" }, reached: block((m) => m.outcome.feats.crushed >= 1) },
  { id: "gatekeeper", name: "Gatekeeper", about: "Block two landings in one block.", reward: { weapon: "slingshot", name: "slingshot" }, reached: block((m) => m.outcome.feats.blocked >= 2) },
  { id: "lights", name: "Lights out", about: "Bring down five invaders in one block.", reward: { paint: "crimson" }, reached: block((m) => m.outcome.invadersDown >= 5) },
  { id: "giant", name: "Giant killer", about: "Bring down a boss.", reward: { weapon: "harpoon", name: "harpoon" }, reached: block((m) => m.outcome.feats.bossesDown >= 1) },
  { id: "stand", name: "Last stand", about: "Hold a block a boss leads.", reward: { weapon: "fireAxe", name: "fire axe" }, reached: block((m) => m.outcome.boss && m.outcome.grade === "held") },
  { id: "untouchable", name: "Untouchable", about: "Hold a city without a rig going down.", reward: { paint: "chrome" }, reached: run((m) => m.held && m.run.rigsLost === 0) },
  { id: "line", name: "Hold the line", about: "Hold a city on Standard or harder.", reward: { difficulty: "mastery" }, reached: run((m) => m.held && HARDER[m.difficulty] >= 1) },
  { id: "mastery", name: "Mastery", about: "Hold a city on Mastery.", reward: { pressures: true }, reached: run((m) => m.held && m.difficulty === "mastery") },
  { id: "pressure", name: "Under pressure", about: "Hold a city at pressure 3 or more.", reward: { paint: "neon" }, reached: run((m) => m.held && m.pressure >= 3) },
  { id: "veteran", name: "Old hand", about: "Bring a pilot to the top rank.", reward: { recruit: "Ines Okafor" }, reached: (m) => m.at === "pilot" && m.rank >= 3 },
  { id: "tour", name: "World tour", about: "Hold every city of a campaign.", reward: { campaign: "long" }, reached: (m) => m.at === "campaign" && m.held === m.of && m.of > 0 },
  { id: "ivory", name: "Spotless", about: "Hold four blocks clean in one run.", reward: { paint: "ivory" }, reached: run((m) => m.run.blocks >= 4 && m.run.rigsLost === 0 && m.held) },
];

export const earned = (p: Profile, id: string): boolean => !!p.achievements?.[id];

/** The achievements a moment reaches that the profile hasn't: kept with it (the caller saves it), and returned to announce. */
export function earn(p: Profile, m: Moment): Achievement[] {
  const got = ACHIEVEMENTS.filter((a) => !earned(p, a.id) && a.reached(m));
  if (got.length) p.achievements = { ...p.achievements, ...Object.fromEntries(got.map((a) => [a.id, Date.now()])) };
  return got;
}

const rewarding = (pred: (r: Reward) => boolean) => ACHIEVEMENTS.filter((a) => pred(a.reward));
const open = (p: Profile, pred: (r: Reward) => boolean) => {
  const by = rewarding(pred);
  return !by.length || by.some((a) => earned(p, a.id));
};

/** Whether a squad, a weapon, a difficulty, the pressures are open to the profile: open from the start unless an achievement unlocks it. */
export const squadOpen = (p: Profile, id: string) => open(p, (r) => "squad" in r && r.squad === id);
export const weaponOpen = (p: Profile, id: WeaponId) => open(p, (r) => "weapon" in r && r.weapon === id);
export const difficultyOpen = (p: Profile, d: Difficulty) => open(p, (r) => "difficulty" in r && r.difficulty === d);
export const pressuresOpen = (p: Profile) => open(p, (r) => "pressures" in r);
export const campaignLongOpen = (p: Profile) => open(p, (r) => "campaign" in r);
/** The paints open: Works yellow, and those earned. */
export const paintsOpen = (p: Profile): PaintId[] => (Object.keys(PAINTS) as PaintId[]).filter((id) => id === "works" || open(p, (r) => "paint" in r && r.paint === id));
/** The veteran pilots earned (`recruit`), to join the roster once. */
export const recruitsEarned = (p: Profile): string[] => ACHIEVEMENTS.flatMap((a) => ("recruit" in a.reward && earned(p, a.id) ? [a.reward.recruit] : []));
/** The achievement that unlocks a squad, a weapon, a difficulty. */
export const unlockedBy = (pred: (r: Reward) => boolean): Achievement | undefined => rewarding(pred)[0];

/** A reward, said: "unlocks the Fire Brigade", "adds the foam cannon to the depot". */
export function rewardText(r: Reward): string {
  if ("squad" in r) return `unlocks the ${r.name}`;
  if ("weapon" in r) return `adds the ${r.name} to the depot`;
  if ("paint" in r) return `unlocks the ${PAINTS[r.paint].name} paint`;
  if ("difficulty" in r) return `unlocks ${r.difficulty[0]!.toUpperCase()}${r.difficulty.slice(1)}`;
  if ("pressures" in r) return "unlocks the pressures";
  if ("recruit" in r) return `${r.recruit}, a veteran pilot, joins your roster`;
  return "unlocks five-city campaigns";
}

/** Achievements earned, announced on a result screen. */
export const announce = (got: readonly Achievement[]): string =>
  got.map((a) => `<p class="unlock">Achievement: <b>${a.name}</b> · ${rewardText(a.reward)}.</p>`).join("");

/** Every achievement, earned or not, with its reward: the achievements screen's list. */
export const achievementList = (p: Profile): string =>
  `<ul class="achievements">${ACHIEVEMENTS.map(
    (a) => `<li class="${earned(p, a.id) ? "got" : ""}"><b>${earned(p, a.id) ? "✓" : "○"} ${a.name}</b><span>${a.about}</span><small>${rewardText(a.reward)}</small></li>`,
  ).join("")}</ul>`;
