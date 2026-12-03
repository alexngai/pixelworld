import type { FighterKind } from "@pixelworlds/tactics";
import type { RunTally } from "./achievements";
import type { Seat } from "./pilots";
import type { Difficulty, RunRig } from "./runs";
import { CITIES, type City } from "./sites";
import type { Armed } from "@pixelworlds/tactics";

/**
 * A campaign (D-211): a run through a few of the cities, drawn by its seed, the next chosen at each step from two not yet
 * fought, each said with its own invader and its boss. The squad goes on from city to city as it is (its weapons, its wallet,
 * its pilots); each city's trust is its own, and a city lost ends it. Kept between cities in the browser, apart from the run a
 * city keeps as it goes.
 */
export interface CampaignState {
  seed: number;
  /** Cities to hold: three, or five once "World tour" is earned and they're asked for. */
  length: number;
  /** The cities held so far (worlds), in order. */
  held: string[];
  squad: string;
  difficulty: Difficulty;
  pressures: string[];
  /** The squad as the last city left it, to go on with; none before the first. */
  carry: { rigs: RunRig[]; reputation: number; cores: number; store: Armed[]; crew: (Seat | null)[]; tally: RunTally } | null;
}

const KEY = "pixelworld.tactics.campaign";

export function loadCampaign(): CampaignState | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as CampaignState | null;
    return s && Array.isArray(s.held) && typeof s.length === "number" ? s : null;
  } catch {
    return null;
  }
}

export function saveCampaign(s: CampaignState | null): void {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    // no storage: the campaign isn't kept past this city
  }
}

/** The two cities offered for the campaign's next step: not yet held, drawn by its seed and the step. */
export function offers(s: CampaignState): City[] {
  let r = (s.seed + s.held.length * 7919) >>> 0 || 1;
  const rand = () => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 4294967296);
  const left = CITIES.filter((c) => !s.held.includes(c.world))
    .map((c) => ({ c, k: rand() }))
    .sort((p, q) => p.k - q.k)
    .map(({ c }) => c);
  return left.slice(0, 2);
}

/** A campaign's step, said: "city 2 of 3". */
export const stepOf = (s: CampaignState): string => `city ${Math.min(s.length, s.held.length + 1)} of ${s.length}`;

/** A city offered, as a button: its name, its own invader and its boss. */
export const offerButton = (c: City, theme: { invader: FighterKind; boss: FighterKind } | undefined, names: (k: FighterKind) => string): string =>
  `<button data-go="${CITIES.indexOf(c)}"><b>${c.name}</b><span>${theme ? `${names(theme.invader)}s, and ♛ ${names(theme.boss)} at the last wave` : ""}</span></button>`;
