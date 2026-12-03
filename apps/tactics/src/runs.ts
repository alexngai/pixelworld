import { BONUS_REPUTATION, FIGHTERS, MINOR_LOST, SQUADS, WEAPONS, WEAPON_IDS, armed, loadoutOf, type Armed, type FighterKind, type Loadout, type Squad, type WeaponId } from "@pixelworlds/tactics";
import type { Action, Front, Grade } from "@pixelworlds/tactics";
import { PAINTS, difficultyOpen, isPaint, noTally, paintsOpen, pressuresOpen, squadOpen, unlockedBy, type PaintId, type RunTally } from "./achievements";
import { PERKS, perksOf, piloted, stars, type Pilot, type Seat } from "./pilots";
import { PRESSURES, isPressure, pressureCap, pressureOf } from "./pressures";
import { weaponShort, weaponWhat } from "./fight";
import type { Block } from "./sites";

/**
 * Runs and what they unlock (D-172), after Into the Breach: an operation (a
 * city's blocks) is a run, played with a preset squad. Each block held earns
 * reputation, a perfect one a core too; between blocks a depot sells weapons
 * for a rig's empty slot and cores, and a core powers one of a weapon's
 * upgrades. What every run has done is kept in the browser, and unlocks
 * squads.
 */

export interface Profile {
  /** Blocks held over every run, cities held to their last wave (D-179), runs begun. */
  blocksHeld: number;
  operationsHeld: number;
  runs: number;
  /** The difficulty last chosen, chosen again by default. */
  difficulty?: Difficulty;
  /** Achievements earned (D-211), by id: when. */
  achievements?: Record<string, number>;
  /** The rigs' paint last chosen. */
  paint?: PaintId;
  /** The pressures last chosen (D-211), and the most a city was held under. */
  pressures?: string[];
  pressureHeld?: number;
  /** The pilots (D-211): the roster, the veterans that have joined it, the names of those lost. */
  pilots?: Pilot[];
  joined?: string[];
  fallen?: string[];
}

/**
 * How hard a run is: three settings a step apart, the middle the game as tuned. Steady forgives more (more trust, a few more lost
 * still held, a second reset and hint); Mastery forgives nothing (every loss costs trust, no hints, the late waves harsher), so
 * holding the city takes blocks held clean.
 */
export type Difficulty = "steady" | "standard" | "mastery";
export interface DifficultySpec {
  name: string;
  about: string;
  /** The city's trust at the start. */
  trust: number;
  /** The share of the people at stake a block may lose and still be held (`gradeOf`). */
  minorLost: number;
  resets: number;
  hints: number;
  /** By wave: the share of the people at stake a fight's greedy player is to lose (`generatePuzzle`'s `greedyLoss`). */
  ramp: Partial<Record<number, readonly [number, number]>>;
}
export const DIFFICULTIES: Record<Difficulty, DifficultySpec> = {
  steady: { name: "Steady", about: "More trust, two resets and two hints a block, a few lost forgiven.", trust: 8, minorLost: 0.04, resets: 2, hints: 2, ramp: {} },
  standard: { name: "Standard", about: "The city as tuned: a reset and a hint a block, the last waves harder.", trust: 7, minorLost: MINOR_LOST, resets: 1, hints: 1, ramp: { 3: [0.08, 1], 4: [0.12, 1] } },
  mastery: { name: "Mastery", about: "Less trust, no hints, every loss costs trust, the last waves harsher: hold blocks clean.", trust: 6, minorLost: 0, resets: 1, hints: 0, ramp: { 3: [0.1, 1], 4: [0.15, 1] } },
};
export const DIFFICULTY_IDS = Object.keys(DIFFICULTIES) as Difficulty[];
export const isDifficulty = (x: unknown): x is Difficulty => typeof x === "string" && x in DIFFICULTIES;

const KEY = "pixelworld.tactics.profile";
const FRESH: Profile = { blocksHeld: 0, operationsHeld: 0, runs: 0 };

export function loadProfile(): Profile {
  try {
    return { ...FRESH, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Profile>) };
  } catch {
    return { ...FRESH };
  }
}

export function saveProfile(p: Profile): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // private browsing, storage full: the run's unlocks just aren't kept
  }
}

/** A squad open to the profile (D-211): from the start, or once the achievement that unlocks it is earned. */
export const isUnlocked = (p: Profile, s: Squad) => squadOpen(p, s.id);

/** What unlocks a squad, said: the achievement. */
const unlockText = (s: Squad) => {
  const a = unlockedBy((r) => "squad" in r && r.squad === s.id);
  return a ? `Earn “${a.name}” to unlock: ${a.about[0]!.toLowerCase()}${a.about.slice(1)}` : "";
};

export interface RunRig {
  kind: FighterKind;
  slots: [Armed | null, Armed | null];
}

export interface Run {
  squad: Squad;
  difficulty: Difficulty;
  /** What its blocks have done so far, for achievements (D-211). */
  tally: RunTally;
  /** The pressures it's played under (D-211), on Mastery. */
  pressures: string[];
  /** Each rig's pilot (D-211), or none: one lost, or none to be had. */
  crew: (Seat | null)[];
  rigs: RunRig[];
  reputation: number;
  cores: number;
  /** Weapons bought and not in a slot. */
  store: Armed[];
}

/** A core's price in a depot (reputation). */
export const CORE_COST = 3;

export function newRun(squad: Squad, difficulty: Difficulty = "standard", pressures: string[] = []): Run {
  const arm = (id: WeaponId | null): Armed | null => (id ? { id, ups: [] } : null);
  return { squad, difficulty, pressures, crew: [], tally: noTally(), rigs: squad.rigs.map((r) => ({ kind: r.kind, slots: [arm(r.slots[0]), arm(r.slots[1])] })), reputation: 1, cores: 1, store: [] };
}

/** The squad as the rules take it, a weapon's powered upgrades marked on its name (◆ each). */
export function loadouts(run: Run): Loadout[] {
  return run.rigs.map((r, n) => {
    const l = loadoutOf(r.kind, r.slots);
    const marks = r.slots.flatMap((s) => (s ? [s.ups.length] : []));
    // and its pilot's perks (D-211)
    return piloted({ kind: l.kind, arms: l.arms.map((w, i) => (marks[i] ? { ...w, name: `${w.name} ${"◆".repeat(marks[i]!)}` } : w)) }, run.crew?.[n]?.perks ?? []);
  });
}

/**
 * What a block pays by its grade (D-208): nothing when lost; held with losses, a point of reputation a round held
 * without loss (at least 1) and its bonus objectives met; held, two more and a core for every round held.
 */
export function reward(o: { grade: Grade; roundsHeld: number; rounds: number; bonuses?: readonly { met: boolean }[] }): { reputation: number; cores: number } {
  if (o.grade === "lost") return { reputation: 0, cores: 0 };
  const bonuses = (o.bonuses ?? []).filter((b) => b.met).length;
  const held = o.grade === "held";
  return { reputation: Math.max(1, o.roundsHeld) + (held ? 2 : 0) + BONUS_REPUTATION * bonuses, cores: held && o.roundsHeld === o.rounds ? 1 : 0 };
}

/** A block's result as a kept run keeps it; one kept before grades (D-208) has none. */
export interface PlayedOutcome {
  held: boolean;
  lost: number;
  grade?: Grade;
}

/** A kept result's grade: one kept before grades, held or held with losses (as the front takes it). */
export const playedGrade = (o: PlayedOutcome): Grade => o.grade ?? (o.held ? "held" : "losses");

/** A grade in words. */
export const GRADE_WORDS: Record<Grade, string> = { held: "held", losses: "held with losses", lost: "lost" };

/** A fight's result as a title (D-208). */
export const gradeTitle = (o: { grade: Grade; squadDown: boolean }, what = "Block", squads = "Squad"): string =>
  o.grade === "held" ? `${what} held` : o.grade === "losses" ? `${what} held with losses` : o.squadDown ? `${squads} down` : `${what} lost`;

/** Pick a squad among those unlocked; the locked ones shown with what unlocks them. Resolves null if Back is clicked. */
export function pickSquad(ui: HTMLElement, profile: Profile, back = false, solo = true): Promise<Squad | null> {
  if (profile.difficulty && !difficultyOpen(profile, profile.difficulty)) profile.difficulty = "standard";
  const lockedWhy = (d: Difficulty) => {
    const a = unlockedBy((r) => "difficulty" in r && r.difficulty === d);
    return a ? `Earn “${a.name}” to unlock: ${a.about[0]!.toLowerCase()}${a.about.slice(1)}` : "";
  };
  const paints = paintsOpen(profile);
  const el = document.createElement("div");
  el.className = "screen";
  const rig = (r: Squad["rigs"][number]) =>
    `<div class="rig"><b>${FIGHTERS[r.kind].name}</b>${r.slots
      .flatMap((id) => (id ? [WEAPONS[id].weapon] : []))
      .map((w) => `<span title="${w.name}: ${weaponWhat(w)}">${w.name} <small>${weaponShort(w)}</small></span>`)
      .join("")}</div>`;
  el.innerHTML = `<div class="box wide">
    <h2>Choose a squad</h2>
    <div class="squads">${SQUADS.map((s, i) => {
      const open = isUnlocked(profile, s);
      return `<button class="squad-card" data-squad="${i}" ${open ? "" : "disabled"}>
        <b>${s.name}</b><span>${s.about}</span>
        <div class="rigs">${s.rigs.map(rig).join("")}</div>
        ${open ? "" : `<em>${unlockText(s)}</em>`}
      </button>`;
    }).join("")}</div>
    ${
      solo
        ? `<div class="difficulty">${DIFFICULTY_IDS.map((id) => {
            const open = difficultyOpen(profile, id);
            return `<button data-difficulty="${id}" class="${(profile.difficulty ?? "standard") === id ? "on" : ""}" ${open ? "" : "disabled"} title="${DIFFICULTIES[id].about}"><b>${DIFFICULTIES[id].name}</b><small>${open ? DIFFICULTIES[id].about : lockedWhy(id)}</small></button>`;
          }).join("")}</div>`
        : ""
    }
    ${solo && pressuresOpen(profile) ? `<div class="pressures"></div>` : ""}
    ${
      profile.pilots?.length
        ? `<p class="roster">Pilots: ${[...profile.pilots]
            .sort((a, b) => b.xp - a.xp)
            .map((p) => `<span title="${perksOf(p).map((k) => `${PERKS[k].name}: ${PERKS[k].about}`).join("; ") || "a recruit"}">${p.name} ${stars(p)}</span>`)
            .join(" · ")}${profile.fallen?.length ? ` <span class="dim">· lost: ${profile.fallen.length}</span>` : ""}</p>`
        : `<p class="roster dim">Pilots join your rigs when the run begins; one whose rig goes down is lost for good.</p>`
    }
    ${paints.length > 1 ? `<div class="paints">Paint: ${paints.map((id) => `<button data-paint="${id}" class="${(profile.paint ?? "works") === id ? "on" : ""}">${PAINTS[id].name}</button>`).join("")}</div>` : ""}
    <div class="squad-foot">
      <div>
        <p class="dim">■ damage · ↦ reach (cells, line, or charge) · lift ⤴ hoist · hover any weapon for full details</p>
        <p class="dim">Blocks held: ${profile.blocksHeld} · operations held: ${profile.operationsHeld} · runs: ${profile.runs}</p>
      </div>
      ${back ? `<button data-back>Back</button>` : ""}
    </div>
  </div>`;
  ui.append(el);
  // the pressures (D-211): on Mastery only, each toggled while the run's sum stays within the cap
  const drawPressures = () => {
    const box = el.querySelector<HTMLElement>(".pressures");
    if (!box) return;
    const cap = pressureCap(profile.pressureHeld ?? 0);
    const on = profile.difficulty === "mastery";
    const chosen = (profile.pressures ?? []).filter(isPressure);
    const sum = pressureOf(chosen);
    box.innerHTML = `<p class="dim">Pressure on Mastery: <b>${on ? sum : 0}</b> of ${cap} (holding a city under more raises it)</p>${PRESSURES.map((p) => {
      const has = chosen.includes(p.id);
      const fits = has || sum + p.points <= cap;
      return `<button data-pressure="${p.id}" class="${on && has ? "on" : ""}" ${on && fits ? "" : "disabled"} title="${p.about}"><b>${p.name}</b> <small>+${p.points} · ${p.about}</small></button>`;
    }).join("")}`;
  };
  drawPressures();
  return new Promise((done) =>
    el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const paint = t.closest<HTMLElement>("[data-paint]")?.dataset.paint;
      if (isPaint(paint)) {
        profile.paint = paint;
        saveProfile(profile);
        for (const b of el.querySelectorAll<HTMLElement>("[data-paint]")) b.classList.toggle("on", b.dataset.paint === paint);
        return;
      }
      const d = t.closest<HTMLElement>("[data-difficulty]")?.dataset.difficulty;
      if (isDifficulty(d) && difficultyOpen(profile, d)) {
        profile.difficulty = d;
        saveProfile(profile);
        for (const b of el.querySelectorAll<HTMLElement>("[data-difficulty]")) b.classList.toggle("on", b.dataset.difficulty === d);
        return drawPressures();
      }
      const pr = t.closest<HTMLButtonElement>("[data-pressure]");
      if (pr && !pr.disabled) {
        const id = pr.dataset.pressure!;
        const now = profile.pressures ?? [];
        profile.pressures = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
        saveProfile(profile);
        return drawPressures();
      }
      if (t.closest("[data-back]")) {
        el.remove();
        return done(null);
      }
      const b = t.closest<HTMLButtonElement>("[data-squad]");
      if (!b || b.disabled) return;
      el.remove();
      done(SQUADS[Number(b.dataset.squad)]!);
    }),
  );
}

/**
 * The depot between blocks: what the last block paid, weapons for sale (three
 * the squad hasn't got), a core; the rigs' slots, where a weapon held (from
 * the store or a slot) goes, swapping with what's there; and each weapon's
 * upgrades, a core each. Resolves when the squad moves on.
 */
export function depot(ui: HTMLElement, run: Run, title: string, paid: string, seed: number, go = "On to the next block", weaponOpen: (id: WeaponId) => boolean = () => true, markup = 0): Promise<void> {
  const owned = new Set([...run.rigs.flatMap((r) => r.slots.flatMap((s) => (s ? [s.id] : []))), ...run.store.map((s) => s.id)]);
  let r = seed >>> 0 || 1;
  const rand = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  // only the weapons the profile has opened (D-211)
  const offers = WEAPON_IDS.filter((id) => !owned.has(id) && weaponOpen(id))
    .map((id) => ({ id, k: rand() }))
    .sort((p, q) => p.k - q.k)
    .slice(0, 3)
    .map((x) => x.id);
  // the weapon in hand: a slot's (rig, slot) or the store's (−1, index)
  let held: [number, number] | null = null;
  const el = document.createElement("div");
  el.className = "screen depot";
  const card = (a: Armed, where: string, extra = "") => {
    const def = WEAPONS[a.id];
    const w = armed(a);
    const ups = def.upgrades
      .map((u, i) =>
        a.ups.includes(i)
          ? `<button class="up on" data-unup="${where}:${i}" title="Remove core (refunds ◆ 1)">◆ ${u.name}</button>`
          : `<button class="up" data-up="${where}:${i}" ${run.cores > 0 ? "" : "disabled"} title="Power with a core">◇ ${u.name}</button>`,
      )
      .join("");
    return `<div class="weapon-card${extra}" data-hold="${where}" title="${def.about}"><b>${def.weapon.name}</b><small>${weaponShort(w)}</small><div class="ups">${ups}</div></div>`;
  };
  const draw = () => {
    el.innerHTML = `<div class="box wide">
      <h2>${title}: the depot</h2>
      <p>${paid}</p>
      <p class="wallet">Reputation <b>★ ${run.reputation}</b> · cores <b>◆ ${run.cores}</b></p>
      <div class="hangar">${run.rigs
        .map(
          (rig, ri) => `<div class="rig"><b>${FIGHTERS[rig.kind].name}</b>${rig.slots
            .map((s, si) => {
              const at = `${ri}.${si}`;
              const sel = held && held[0] === ri && held[1] === si ? " held" : "";
              return s ? card(s, at, sel) : `<div class="weapon-card empty${held ? " target" : ""}" data-hold="${at}">empty slot</div>`;
            })
            .join("")}</div>`,
        )
        .join("")}</div>
      <h3>In store</h3>
      <div class="store${held && held[0] >= 0 ? " target" : ""}" data-hold="-1.${run.store.length}">${run.store.length ? run.store.map((s, i) => card(s, `-1.${i}`, held && held[0] === -1 && held[1] === i ? " held" : "")).join("") : `<span class="dim">Nothing: weapons bought wait here till they go in a slot.</span>`}</div>
      <h3>For sale</h3>
      <div class="sale">${offers
        .map((id) => {
          const def = WEAPONS[id];
          return `<div class="weapon-card" title="${def.about}"><b>${def.weapon.name}</b><small>${weaponShort(def.weapon)}</small><button data-buy="${id}" ${run.reputation >= def.cost + markup ? "" : "disabled"}>Buy ★ ${def.cost + markup}</button></div>`;
        })
        .join("")}<div class="weapon-card"><b>Core</b><small>powers an upgrade</small><button data-core ${run.reputation >= CORE_COST + markup ? "" : "disabled"}>Buy ★ ${CORE_COST + markup}</button></div></div>
      <p class="dim">Click a weapon to take it, then a slot to put it in (or the store). Click a ◆ upgrade to take its core back. Every rig can evacuate besides.</p>
      <button data-go>${go}</button>
    </div>`;
  };
  const slotAt = (where: string): { get(): Armed | null; set(a: Armed | null): void } => {
    const [a, b] = where.split(".").map(Number) as [number, number];
    if (a < 0) return { get: () => run.store[b] ?? null, set: (x) => (x ? (run.store[b] = x) : run.store.splice(b, 1)) };
    const rig = run.rigs[a]!;
    return { get: () => rig.slots[b]!, set: (x) => (rig.slots[b] = x) };
  };
  draw();
  ui.append(el);
  return new Promise((done) =>
    el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const buy = t.closest<HTMLElement>("[data-buy]")?.dataset.buy as WeaponId | undefined;
      const up = t.closest<HTMLElement>("[data-up]")?.dataset.up;
      const unup = t.closest<HTMLElement>("[data-unup]")?.dataset.unup;
      const hold = t.closest<HTMLElement>("[data-hold]")?.dataset.hold;
      if (t.closest("[data-go]")) {
        el.remove();
        return done();
      }
      if (buy) {
        run.reputation -= WEAPONS[buy].cost + markup;
        run.store.push({ id: buy, ups: [] });
        offers.splice(offers.indexOf(buy), 1);
      } else if (t.closest("[data-core]")) {
        run.reputation -= CORE_COST + markup;
        run.cores++;
      } else if (up) {
        const [where, i] = [up.slice(0, up.lastIndexOf(":")), Number(up.slice(up.lastIndexOf(":") + 1))];
        const a = slotAt(where).get();
        if (a && run.cores > 0 && !a.ups.includes(i)) {
          a.ups.push(i);
          run.cores--;
        }
      } else if (unup) {
        const [where, i] = [unup.slice(0, unup.lastIndexOf(":")), Number(unup.slice(unup.lastIndexOf(":") + 1))];
        const a = slotAt(where).get();
        const at = a ? a.ups.indexOf(i) : -1;
        if (a && at >= 0) {
          a.ups.splice(at, 1);
          run.cores++;
        }
      } else if (hold) {
        if (!held) {
          if (slotAt(hold).get()) held = hold.split(".").map(Number) as [number, number];
        } else {
          const from = slotAt(held.join("."));
          const to = slotAt(hold);
          const [a, b] = [from.get(), to.get()];
          if (held[0] >= 0 && hold.startsWith("-1")) {
            // a slot's weapon back to the store
            if (a) run.store.push(a);
            from.set(null);
          } else if (held[0] < 0 && hold.startsWith("-1")) {
            // store to store: nothing
          } else if (held[0] < 0) {
            // from the store into a slot, what was there back to the store
            const i = held[1];
            to.set(a);
            run.store.splice(i, 1);
            if (b) run.store.push(b);
          } else {
            // slot to slot: swapped
            to.set(a);
            from.set(b);
          }
          held = null;
        }
      } else return;
      draw();
    }),
  );
}

/**
 * A run kept across reloads (D-188): its city and room (null alone), the
 * squad, its rigs and wallet, the blocks fought, and alone the city's front
 * (a room keeps its own). One at a time: a new run overwrites it, and the end
 * of a run clears it.
 */
export interface SavedRun {
  world: string;
  /**
   * The city's pool when it was saved (`poolKey`): a front's sites are places in it, so another pool can't resume it,
   * even one as long (a survey re-run that only reorders it).
   */
  pool: string;
  room: string | null;
  squad: string;
  /** Its difficulty (none: a run kept before there were any, Standard). */
  difficulty?: Difficulty;
  tally?: RunTally;
  pressures?: string[];
  crew?: (Seat | null)[];
  /** A city of a campaign (D-211): its end goes on to the campaign's next. */
  campaign?: boolean;
  name: string;
  rigs: RunRig[];
  reputation: number;
  cores: number;
  store: Armed[];
  played: { site: Block; outcome: PlayedOutcome | null; where?: string }[];
  front?: Front;
  /** A fight under way (D-208, alone): picked up again after a reload, or counted as lost when it can't be. */
  fight?: SavedFight;
}

/** A fight under way, as a kept run keeps it (D-208). */
export interface SavedFight {
  threat: number;
  /** Its puzzle (start, solution line, objectives), as `toWire` writes it. */
  puzzle: unknown;
  /** The people at stake: what it costs when it can't be picked up. */
  atStake: number;
  turns: Action[][];
  resets: number;
  hints: number;
}

const SAVE = "pixelworld.tactics.run";

/** A pool's fingerprint for a kept run: each board's place, floor and angle, in order. */
export const poolKey = (pool: readonly Block[]): string => {
  let h = 2166136261;
  for (const b of pool) for (const ch of `${b.x0},${b.y0},${b.cell},${b.floor ?? ""},${b.angle ?? ""};`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return `${pool.length}:${(h >>> 0).toString(36)}`;
};

export function saveRun(s: SavedRun | null): void {
  try {
    if (s) localStorage.setItem(SAVE, JSON.stringify(s));
    else localStorage.removeItem(SAVE);
  } catch {
    // no storage: the run isn't kept
  }
}

export function loadRun(): SavedRun | null {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE) ?? "null") as SavedRun | null;
    return s && typeof s.world === "string" && Array.isArray(s.rigs) && Array.isArray(s.played) ? s : null;
  } catch {
    return null;
  }
}

