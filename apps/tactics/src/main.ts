import { cityPlugin as hongKong } from "@pixelworlds/city-hongkong";
import { cityPlugin as kyoto } from "@pixelworlds/city-kyoto";
import { cityPlugin as newYork } from "@pixelworlds/city-nyc";
import { cityPlugin as paris } from "@pixelworlds/city-paris";
import { cityPlugin as sanFrancisco } from "@pixelworlds/city-sf";
import { cityPlugin as tokyo } from "@pixelworlds/city-tokyo";
import { STEEP_PROJECTION, cameraController, createWorldView, yawProjection, type WorldView } from "@pixelworlds/engine";
import { Boards, boardBounds, dominantAngle, toWorld, type Board, type BoardSpec } from "@pixelworlds/engine/boards";
import { FIGHTERS, FRONT, FightRun, OVERRUN, SQUAD, noFeats, type Grade, SQUADS, arenaFromBoard, atStake, fallen, objectiveMet, objectiveText, trustCost, cloneCombat, teamOf, toWire, fromWire, type Combat, type FighterKind, type Loadout, type Puzzle, type Squad, type Threat } from "@pixelworlds/tactics";
import { Brain } from "./brain";
import { loadRoutes } from "@pixelworlds/sim";
import { Ahead } from "./ahead";
import { CityMap } from "./cityMap";
import { FIGHT_ROUNDS, coopCampaign, roomCode, soloCampaign, type JointOut } from "./coop";
import { Fight, type FightOutcome, type FightSave } from "./fight";
import "./game.css";
import { chooseThreat, drawFront } from "./overworld";
import { ACHIEVEMENTS, PAINTS, achievementList, announce, campaignLongOpen, earn, noTally, pressuresOpen, recruitsEarned, tallyBlock, weaponOpen, type Moment } from "./achievements";
import { loadCampaign, offerButton, offers, saveCampaign, stepOf, type CampaignState } from "./campaign";
import { afterBlock, crewFor, fillRoster, pilotLines, rankOf, seatOf, stars } from "./pilots";
import { isPressure, pressed, pressureCap, pressureOf, type Pressed } from "./pressures";
import { DIFFICULTIES, GRADE_WORDS, depot, gradeTitle, isDifficulty, isUnlocked, type Difficulty, playedGrade, type PlayedOutcome, type SavedFight, loadProfile, loadRun, loadouts, newRun, pickSquad, reward, saveProfile, saveRun, poolKey, type Run, type SavedRun } from "./runs";
import { CITIES, type Block, type City } from "./sites";
import { resolveTileSource, resolveWorldUrl } from "../../site/src/worlds";

/**
 * The tactics game (D-153): pick a city, then defend it against invaders one
 * block at a time, on boards cut from the real streets: the city's front
 * (D-179) over its surveyed boards (D-178), alone or with other squads in a
 * co-op room. Puzzles are made and checked in a worker; buildings a fight
 * brings down stay down for the rest of the operation, for every squad.
 * `?city=0` (an index into CITIES) skips the title and plays alone;
 * `&room=CODE` joins a co-op room; `&board=x0,y0,cell` plays that one board
 * (the survey gallery's link). The console has `__tactics`.
 */

const PACKS = [sanFrancisco, newYork, paris, kyoto, tokyo, hongKong];
const STYLES: Record<string, () => Promise<{ default: object }>> = {
  "new-york": () => import("../../../worlds/_styles/new-york/style.json"),
  kyoto: () => import("../../../worlds/_styles/kyoto/style.json"),
  "bay-area": () => import("../../../worlds/_styles/bay-area/style.json"),
  paris: () => import("../../../worlds/_styles/paris/style.json"),
  tokyo: () => import("../../../worlds/_styles/tokyo/style.json"),
  hongkong: () => import("../../../worlds/_styles/hongkong/style.json"),
};
const ROUNDS = FIGHT_ROUNDS;
/** A player's first fight's rounds: a short one to learn in. */
const FIRST_ROUNDS = 2;
/** Invaders arriving at the end of rounds 1 and 2: more as the fight goes on (D-208). */
const ARRIVALS = [1, 2];
const SIZE = 8;
/**
 * How long a block's puzzle is looked for (ms). The first block's longer: its
 * worker is cold, a few times slower than once warm, and boards a fight is
 * made on in the survey (tools/survey-play.mjs, six seconds) came to nothing.
 */
const MAKE_MS = 6000;
const FIRST_MAKE_MS = 12000;
/** A second look for a block the squad is waiting on, when the first found no fight (ms). */
const RETRY_MAKE_MS = 15000;
/** The surveyed boards by world (tools/survey-boards.mjs). */
const POOLS = import("../survey/boards.json").then((m) => m.default as unknown as Record<string, Block[]>);
const middle = (b: Block) => ({ x: b.x0 + (SIZE * b.cell) / 2, y: b.y0 + (SIZE * b.cell) / 2 });
/**
 * A board turned to its streets (D-205): its buildings' angle where they keep to one this well (`dominantAngle`'s coherence),
 * and it's at least this far (degrees) from the world's grid; to the whole degree, so the boards of a district share their tiles.
 */
const COHERENT = 0.5;
/** Below this the buildings are nearly square to the board anyway, and turning would only roughen the ground and kerbs (D-205). */
const LEAST_TURN = 10;

/**
 * A block's board: turned to the angle its buildings keep to (D-205), the ground under it loaded. A surveyed block's angle is the
 * pool's, so every page in a room turns it alike, whatever each has razed; one linked by hand has it worked out here.
 */
async function boardSpec(view: WorldView, b: Block): Promise<BoardSpec> {
  const spec = { x0: b.x0, y0: b.y0, w: SIZE, h: SIZE, cell: b.cell };
  const area = [b.x0, b.y0, b.x0 + SIZE * b.cell, b.y0 + SIZE * b.cell] as const;
  await view.query.ensure(area[0] - 2, area[1] - 2, area[2] + 2, area[3] + 2);
  if (b.angle !== undefined) return b.angle ? { ...spec, angle: b.angle } : spec;
  const turn = dominantAngle(view.query, area);
  const angle = Math.round(turn.deg);
  return turn.coherence >= COHERENT && Math.abs(turn.deg) >= LEAST_TURN && angle ? { ...spec, angle } : spec;
}

/** Turned fights' views being baked ahead (D-207), by board: let go when the fight starts or its board is taken off. */
const bakingAhead = new WeakMap<Board, AbortController>();

/**
 * The fight's view at its board's angle, turned so the board lies along the screen's diagonals; the city's (no board) as it was.
 * Its view baked ahead is let go: the view bakes what it shows first.
 */
const turnTo = (view: WorldView, board: Board | null) => {
  if (board) bakingAhead.get(board)?.abort();
  view.setProjection(board?.angle ? yawProjection(STEEP_PROJECTION, -board.angle) : "steep");
};

/** A board made for a fight that isn't fought: taken off, its view no longer baked ahead. */
const dropBoard = (boards: Boards, board: Board) => {
  bakingAhead.get(board)?.abort();
  boards.remove(board);
};

/**
 * A turned board's fight view baked ahead while its fight is made (D-207): into the tile cache, so the turn at the fight's start
 * finds its tiles there. Around the board's middle, at about the zoom `Fight.frameBoard` picks (its corners in the space the
 * panels leave), in every quarter turn: the fight picks its side as it starts.
 */
function bakeAhead(view: WorldView, board: Board): void {
  if (!board.angle) return;
  const p = yawProjection(STEEP_PROJECTION, -board.angle);
  const rs = view.world.renderScale;
  const corners = [0, board.w].flatMap((i) => [0, board.h].map((j) => toWorld(board, { x: i, y: j })));
  const span = (row: readonly number[]) => {
    const s = corners.map((q) => (row[0]! * q.x + row[1]! * q.y + row[2]! * (view.query.heightAt(q.x, q.y) ?? 0)) * rs);
    return Math.max(...s) - Math.min(...s);
  };
  // ponytail: the panels' space as Fight.freeSpace measured it at 1280×800 (78% × 75% of the canvas); a layout far from that bakes a ring too many or too few
  const dpr = window.devicePixelRatio || 1;
  const [w, h, fw, fh] = [span(p.x), span(p.y), view.canvas.clientWidth * 0.78 * dpr, view.canvas.clientHeight * 0.75 * dpr];
  let zoom = 1;
  for (let n = 6; n > 1 && zoom === 1; n--) if (w * n <= 1.1 * fw && h * n <= fh) zoom = n;
  const stop = new AbortController();
  bakingAhead.set(board, stop);
  const mid = toWorld(board, { x: board.w / 2, y: board.h / 2 });
  void view.prefetch(mid.x, mid.y, { projection: p, zoom, rotations: [0, 1, 2, 3], signal: stop.signal });
}

const ui = document.getElementById("ui")!;
const labels = document.getElementById("labels")!;
const params = new URLSearchParams(location.search);

/** A screen over everything: its HTML, and a promise of the button clicked (its `data-go`). */
function screen(html: string, cls = ""): Promise<string> {
  const el = document.createElement("div");
  el.className = `screen ${cls}`;
  el.innerHTML = `<div class="box">${html}</div>`;
  ui.append(el);
  return new Promise((done) =>
    el.addEventListener("click", (e) => {
      const go = (e.target as HTMLElement).closest<HTMLElement>("[data-go]")?.dataset.go;
      if (go === undefined) return;
      el.remove();
      done(go);
    }),
  );
}

function note(html: string): { set(html: string): void; close(): void } {
  const el = document.createElement("div");
  el.className = "screen note";
  el.innerHTML = `<div class="box">${html}</div>`;
  ui.append(el);
  return { set: (h) => void (el.querySelector(".box")!.innerHTML = h), close: () => el.remove() };
}

/** The title, and the city chosen; or the run kept from before a reload (D-188), continued. */
async function title(pools: Record<string, Block[]>, kept: SavedRun | null, skipTitle = false): Promise<{ city: City; resume: SavedRun | null } | { tour: "new" | "continue" }> {
  const keptCity = kept && CITIES.find((c) => c.world === kept.world);
  // a campaign between cities (D-211), to go on with
  const tour = !kept ? loadCampaign() : null;
  let showTitle = !skipTitle;
  for (;;) {
    if (showTitle) {
      const go0 = await screen(
        `<h1>Skyline Tactics</h1>
         <p>Invaders are landing in the cities. Your squad of three rigs holds one block at a time while the front spreads through the city's districts; between blocks, the depot arms it with what the blocks held have earned. Defend a city alone, or with other squads.</p>
         <p>Every invader shows where it will strike before you move. Push them, drown them, drop them off roofs, bring towers down on them: whatever keeps the people in the buildings alive.</p>
         <button data-go="start">Start</button>${keptCity ? `<button data-go="continue">Continue in ${keptCity.name}: wave ${kept!.front?.wave ?? 1} of ${kept!.front?.waves ?? 4}</button>` : ""}<button data-go="campaign">Campaign</button>${tour ? `<button data-go="tour">Continue the campaign: ${stepOf(tour)}</button>` : ""}<button data-go="achievements">Achievements</button>`,
        "title",
      );
      if (go0 === "campaign") return { tour: "new" };
      if (go0 === "tour" && tour) return { tour: "continue" };
      if (go0 === "continue" && keptCity) return { city: keptCity, resume: kept };
      // the achievements (D-211): each earned or not, and what it unlocks
      if (go0 === "achievements") {
        const p = loadProfile();
        const got = Object.keys(p.achievements ?? {}).length;
        await screen(`<h2>Achievements</h2><p class="dim">${got} of ${ACHIEVEMENTS.length} earned. Each unlocks what it names.</p>${achievementList(p)}<button data-go="back">Back</button>`, "wide");
        continue;
      }
    }
    const go = await screen(
      `<h2>Choose a city</h2>
       <div class="cities">${CITIES.map((c, i) => `<button data-go="${i}"><b>${c.name}</b><span>${pools[c.world]?.length ?? 0} surveyed blocks to defend</span></button>`).join("")}</div>
       <p><button data-go="back">Back</button></p>`,
    );
    if (go === "back") {
      showTitle = true;
      continue;
    }
    return { city: CITIES[Number(go)]!, resume: null };
  }
}

async function openCity(city: City): Promise<WorldView> {
  const canvas = document.getElementById("view") as HTMLCanvasElement;
  const view = await createWorldView({
    canvas,
    worldUrl: resolveWorldUrl(`/${city.world}/`),
    style: async (id) => (await STYLES[id]!()).default,
    plugins: PACKS,
    // the higher camera (D-195): 4:3 tiles, more of the board between the buildings
    projection: "steep",
    // cap worker contexts so reloads and multi-tab play never exhaust browser WebGL2 limits
    baking: { workers: 2, tiles: resolveTileSource() },
    // a free camera: WASD and drags pan, Q/E rotate, 1–6 zoom
    controller: cameraController({ listen: { keys: window, pointer: canvas } }),
  });
  window.addEventListener("pagehide", () => view.destroy(), { once: true });
  view.camera.zoom = 3;
  return view;
}

/**
 * Wave-scaled invader pools and target puzzle depth: Wave 1 teaches the core trio; Wave 2+ brings in Mortar artillery; Wave 3–4
 * scale up. Waves 3–4 also take fights a player taking each rig's best move alone loses more in (a share of the people at stake;
 * over a fifth loses the block), so mistakes cost more late in a run; measured on the surveyed boards, it moves those waves and
 * not the first two, where it only made fights slower to make.
 */
/** A city's own invader (in its pool from the second wave) and its boss (leading its last wave's blocks), D-211. */
const THEMES: Record<string, { invader: FighterKind; boss: FighterKind }> = {
  "nyc-walk": { invader: "burrower", boss: "titan" },
  "sf-walk": { invader: "sniper", boss: "fogbank" },
  "paris-walk": { invader: "shover", boss: "gargoyle" },
  "kyoto-walk": { invader: "ember", boss: "oni" },
  "hongkong-walk": { invader: "leaper", boss: "typhoon" },
  "tokyo-walk": { invader: "swarmer", boss: "kaiju" },
};
type Theme = (typeof THEMES)[string];

function waveSpec(
  wave: number,
  p: Pressed = pressed(DIFFICULTIES.standard, []),
  theme?: Theme,
): { invaderPool: readonly FighterKind[]; invaders?: number | FighterKind[]; target: number; greedyLoss?: readonly [number, number] } {
  const base = waveBase(wave, p);
  if (!theme) return base;
  // the city's own from the second wave; its boss at the head of the last wave's blocks (the third's too, under Warlord)
  const invaderPool = wave >= 2 ? [...base.invaderPool, theme.invader] : base.invaderPool;
  if (wave < FRONT.waves && !(wave === FRONT.waves - 1 && p.bossWave3)) return { ...base, invaderPool };
  const pick = () => invaderPool[Math.floor(Math.random() * invaderPool.length)]!;
  return { ...base, invaderPool, invaders: [theme.boss, ...Array.from({ length: 2 + p.invaders }, pick)] };
}

function waveBase(wave: number, p: Pressed): { invaderPool: readonly FighterKind[]; invaders?: number; target: number; greedyLoss?: readonly [number, number] } {
  const ramp = p.level.ramp[wave];
  const loss = ramp ? { greedyLoss: ramp } : {};
  // pressures (D-211): an invader more (on the generator's 2–3, three), mortars from the first wave
  const more = (n?: number) => (p.invaders ? { invaders: (n ?? 3) + p.invaders } : n ? { invaders: n } : {});
  if (wave <= 1) return { invaderPool: p.earlyMortars ? ["crawler", "brute", "flyer", "mortar"] : ["crawler", "brute", "flyer"], target: 11, ...more(), ...loss };
  if (wave === 2) return { invaderPool: ["crawler", "brute", "flyer", "mortar"], target: 12, ...more(), ...loss };
  if (wave === 3) return { invaderPool: ["crawler", "brute", "flyer", "mortar"], target: 13, ...more(3), ...loss };
  return { invaderPool: ["brute", "flyer", "mortar", "crawler"], target: 14, ...more(3), ...loss };
}

/**
 * Wait for visible tiles and unit sprites to bake so turned boards don't pop in under the HUD: as long as they take on a slow
 * GPU (the fight's board otherwise stands flat, its buildings popping in after), up to a point.
 */
const waitDrawn = (view: WorldView, ms = 6000): Promise<void> =>
  Promise.race([view.ready().catch(() => {}), new Promise<void>((r) => setTimeout(r, ms))]);

/**
 * A fight on a surveyed board (D-178): the board added and a puzzle made on
 * it; null when none comes of it. It needs no camera there, so the next block
 * is made while this one is fought.
 */
async function fightOn(
  view: WorldView,
  boards: Boards,
  brain: Brain,
  block: Block,
  squad: Loadout[],
  seed: number,
  timeMs: number,
  progress: (tried: number) => void,
  wave = 1,
  rounds = ROUNDS,
  p: Pressed = pressed(DIFFICULTIES.standard, []),
  theme?: Theme,
): Promise<{ board: Board; puzzle: Puzzle } | null> {
  const mpc = view.world.manifest.scale.metersPerCell;
  const board = await boards.add(await boardSpec(view, block));
  bakeAhead(view, board);
  const arena = arenaFromBoard(board, view.query, view.world.manifest.surfaces, { metersPerCell: mpc });
  // a player's first fight (shorter) is gentler too: two invaders, no flyers (their fires downed rigs unwarned), a lower target
  const w = rounds < ROUNDS ? { ...waveSpec(wave, p), invaderPool: ["crawler", "brute"] as FighterKind[], invaders: 2, target: 9 } : waveSpec(wave, p, theme);
  // a shorter fight (the first a player fights) has one arrival, after its first round
  const puzzle = await brain.generate(arena, { seed, timeMs, attempts: 400, rounds, arrivals: rounds < ROUNDS ? [1] : ARRIVALS.map((n) => n + p.arrivals), squad, objectives: 2, ...w }, progress);
  if (puzzle) return { board, puzzle };
  dropBoard(boards, board);
  return null;
}

interface Played {
  site: Block;
  outcome: PlayedOutcome | null;
  /** Its district (D-190): boards share names ("Rowhouse blocks"), districts don't. */
  where?: string;
}

/** A block as the end of a run names it: its board's name, and its district where that tells it apart. */
const placeOf = (p: Played) => (!p.where || p.site.name.includes(p.where) ? p.site.name : p.where.startsWith(p.site.name) ? p.where : `${p.site.name} (${p.where})`);

/** A puzzle fought with the squad's weapons as they are now (the depot may have changed them since it was made). */
/** The bonus objectives on a result screen (D-199): each met or missed, paid unless the block is lost (D-208). */
function bonusLine(o: FightOutcome): string {
  if (!o.bonuses.length) return "";
  const items = o.bonuses.map((b) => `<span class="${b.met ? "good" : "bad"}">${b.met ? "✓" : "✗"} ${b.text}</span>`).join(" · ");
  const met = o.bonuses.filter((b) => b.met).length;
  return `<p class="bonuses">Bonus: ${items}${met && o.grade === "lost" ? " (not paid: the block was lost)" : ""}</p>`;
}

/** A result screen's style by its grade: a block held with losses neither won nor lost. */
const gradeClass = (o: FightOutcome): string => (o.grade === "held" ? "won" : o.grade === "lost" ? "lost" : "");

/** A result screen's line: who was lost, invaders down, rounds held. */
const resultLine = (o: FightOutcome): string =>
  `${o.lost <= 0.5 ? "nobody lost" : `${Math.round(o.lost)} of ${Math.round(o.atStake)} people lost`}${o.rigsDown ? ` · ${o.rigsDown === 1 ? "a rig" : `${o.rigsDown} rigs`} down` : ""} · ${o.invadersDown} invader${o.invadersDown === 1 ? "" : "s"} down · ${o.roundsHeld} of ${o.rounds} round${o.rounds === 1 ? "" : "s"} without loss`;

/** A block's losses after its grade: the people lost, or, held with losses and nobody lost, the rig that went down. */
const lostWords = (g: Grade, lost: number): string => (lost > 0.5 ? `, ${Math.round(lost)} people lost` : g === "held" ? "" : ", nobody lost but a rig went down");

/** What a block pays, said (D-208: a lost block, nothing). */
const payLine = (pay: { reputation: number; cores: number }): string =>
  pay.reputation || pay.cores ? `It pays <b>★ ${pay.reputation}</b> reputation${pay.cores ? ` and <b>◆ ${pay.cores}</b> core` : ""}.` : "It pays nothing: the block was lost.";

/** The depot's note after a block: its grade and its pay. */
const depotLine = (o: FightOutcome): string => {
  const pay = reward(o);
  return `${gradeTitle(o)}: ${pay.reputation || pay.cores ? `★ ${pay.reputation} reputation${pay.cores ? `, ◆ ${pay.cores} core` : ""}` : "nothing paid"}. Back to the city next.`;
};

/**
 * A fight a reload left (D-208): its puzzle, and its turns so far replayed by the rules, with the result when they end it
 * (a reload as its last turn played out); null when they don't replay.
 */
function pickUp(k: SavedFight, minor: number): { puzzle: Fightable; resume: { run: FightRun; resets: number; hints: number }; done: FightOutcome | null } | null {
  try {
    const puzzle = fromWire<Fightable>(k.puzzle);
    const start = puzzle.combat;
    const run = new FightRun(start, puzzle.fight?.rounds ?? ROUNDS, minor);
    for (const [i, turn] of k.turns.entries()) {
      if (!turn.every((a) => run.act(a))) return null;
      const r = run.endTurn();
      if (r && i < k.turns.length - 1) return null;
      if (!r) continue;
      const c = run.c;
      const done: FightOutcome = {
        ...r,
        bonuses: (puzzle.objectives ?? []).map((ob) => ({ text: objectiveText(ob, start), met: objectiveMet(ob, start, c) })),
        atStake: atStake(start),
        invadersDown: c.roster.filter((_, u) => teamOf(c, u) !== SQUAD && c.hp[u]! <= 0).length,
        rigsLost: c.roster.flatMap((_, u) => (teamOf(c, u) === SQUAD && start.hp[u]! > 0 && c.hp[u]! <= 0 ? [u] : [])),
        feats: noFeats(),
        routed: !c.roster.some((_, u) => teamOf(c, u) !== SQUAD && c.hp[u]! > 0),
        boss: start.roster.some((k) => FIGHTERS[k].boss),
        razed: fallen(start, c).flatMap((s) => (c.arena.structures[s]!.object >= 0 ? [c.arena.structures[s]!.object] : [])),
        turns: k.turns,
      };
      return { puzzle, resume: { run, resets: k.resets, hints: k.hints }, done };
    }
    return { puzzle, resume: { run, resets: k.resets, hints: k.hints }, done: null };
  } catch {
    return null;
  }
}

/** What a fight is played from: its start, its solution's line and its objectives. */
type Fightable = Pick<Puzzle, "combat" | "fight" | "objectives">;

function armedNow<P extends Fightable>(p: P, run: Run): P {
  const c = cloneCombat(p.combat);
  const arms = loadouts(run);
  let i = 0;
  for (let u = 0; u < c.roster.length; u++)
    if (teamOf(c, u) === SQUAD && arms[i]) {
      // its weapons and hit points as the squad has them now: the depot's, and its pilot's (D-211)
      c.hp[u] = arms[i]!.hp ?? FIGHTERS[c.roster[u]!].hp;
      c.arms[u] = arms[i++]!.arms;
    }
  return { ...p, combat: c };
}

/**
 * An operation (D-179): the city's front, alone or in a co-op room; each wave
 * the squad takes a block on the overworld, fights it, is paid, and visits
 * the depot. One board given (the gallery's link) is fought on its own.
 */
async function operation(
  city: City,
  squad: Squad,
  cityPool: readonly Block[],
  opts: { board?: Block; room?: string; name?: string; resume?: SavedRun; difficulty?: Difficulty; campaign?: CampaignState },
): Promise<void> {
  const tour = opts.campaign ?? null;
  const profile = loadProfile();
  const resume = opts.resume;
  if (!resume) profile.runs++;
  saveProfile(profile);
  // a run resumed after a reload (D-188): its rigs and wallet as they were
  // the run's difficulty (a co-op room's front is the room's: Standard)
  const difficulty: Difficulty = opts.room ? "standard" : (resume?.difficulty ?? tour?.difficulty ?? opts.difficulty ?? "standard");
  // its pressures (D-211): on Mastery, once open, as chosen (within the cap), or as a run kept had them
  const chosen = (profile.pressures ?? []).filter(isPressure);
  const pressures = resume
    ? (resume.pressures ?? [])
    : tour
      ? tour.pressures
      : difficulty === "mastery" && pressuresOpen(profile) && pressureOf(chosen) <= pressureCap(profile.pressureHeld ?? 0)
        ? chosen
        : [];
  const pressure = pressureOf(pressures);
  const pr = campaignRamp(pressed(DIFFICULTIES[difficulty], pressures), tour?.held.length ?? 0);
  const level = pr.level;
  const run: Run = resume
    ? { squad, difficulty, pressures, crew: resume.crew ?? [], tally: resume.tally ?? noTally(), rigs: resume.rigs, reputation: resume.reputation, cores: resume.cores, store: resume.store }
    : tour?.carry
      ? { squad, difficulty, pressures, ...tour.carry }
      : newRun(squad, difficulty, pressures);
  // its pilots (D-211): a city's run seats the roster's best, filled back to three, the veterans earned joining it (a campaign's
  // next city goes on with the crew it had)
  if (!resume && !opts.board && !tour?.carry) {
    fillRoster(profile, (Math.random() * 2 ** 30) >>> 0, recruitsEarned(profile));
    run.crew = crewFor(profile, run.rigs.length);
    saveProfile(profile);
  }
  const pilotNames = () =>
    run.crew.map((s) => {
      const pilot = s && profile.pilots?.find((p) => p.id === s.id);
      return pilot ? `${pilot.name} ${stars(pilot)}` : null;
    });
  /** Achievements a moment reaches (D-211), kept with the profile; said on the screen that follows. */
  const achieved = (m: Moment): string => {
    const got = earn(profile, m);
    if (got.length) saveProfile(profile);
    return announce(got);
  };
  // a board's link may name its seed (D-203): the same fight again, where the search finds it in time
  let seed = Number(params.get("seed")) >>> 0 || (Math.random() * 2 ** 31) >>> 0;
  const crew = { name: opts.name ?? "You", squad: squad.name };
  const campaign = opts.board ? null : opts.room ? await coopCampaign(opts.room, { world: city.world, ...crew }) : soloCampaign(cityPool, crew, seed, resume?.front, level.trust);
  // the boards the front's sites are places in: a room's own (a newer survey may have changed this page's)
  const pool = campaign?.pool ?? cityPool;
  const view = await openCity(city);
  const boards = new Boards(view);
  const brain = new Brain();
  const played: Played[] = resume?.played ?? [];
  // the fight under way, kept with the run so a reload picks it up (D-208, alone); the one a reload left, to pick up
  let underway: SavedFight | null = null;
  let left: SavedFight | null = campaign && !campaign.room ? (resume?.fight ?? null) : null;
  // the run kept as it goes (D-188), so a reload picks it up again
  const persist = () => {
    if (!campaign) return;
    // the operation over (a block's report can end it, before its result shows): nothing to pick up again
    if (campaign.front.over) return saveRun(null);
    const kept = underway ?? left;
    saveRun({
      world: city.world,
      pool: poolKey(cityPool),
      room: campaign.room,
      squad: squad.id,
      difficulty,
      tally: run.tally,
      pressures: run.pressures,
      crew: run.crew,
      ...(tour ? { campaign: true } : {}),
      name: crew.name,
      rigs: run.rigs,
      reputation: run.reputation,
      cores: run.cores,
      store: run.store,
      played: played.map((p) => ({ site: p.site, outcome: p.outcome && { held: p.outcome.held, lost: p.outcome.lost, grade: playedGrade(p.outcome) }, ...(p.where ? { where: p.where } : {}) })),
      ...(campaign.room ? {} : { front: campaign.front, ...(kept ? { fight: kept } : {}) }),
    });
  };
  campaign?.listen(persist);
  persist();
  let fight: Fight | null = null;
  let board: Board | null = null;
  let choosing = false;
  // the city from above (D-158): the front on it (D-179), and the board being fought
  const cityMap = new CityMap(ui, view, opts.board ? [{ name: opts.board.name, ...middle(opts.board) }] : [], () => {
    if (!board) return null;
    const [x0, y0, x1, y1] = boardBounds(board);
    const b = board;
    // a board turned to its streets (D-205): its outline turned on the map, north up
    return { x0, y0, x1, y1, corners: [[0, 0], [b.w, 0], [b.w, b.h], [0, b.h]].map(([x, y]) => toWorld(b, { x: x!, y: y! })) };
  });
  // the city's roads under its map, drawn at once while the tiles from above bake
  void loadRoutes(view.world.url, view.world.manifest).then((r) => cityMap.setRoads(r), () => {});
  view.edits.onChange((e) => {
    // the tiles under what was edited bake again: objects' footprints, terrain cells
    const pts = e.op === "cells" ? e.cells.map((c) => [c.x, c.y] as const) : e.objects.flatMap((i) => {
      const o = view.query.object(i);
      return o ? (o.fp ?? [[o.x, o.y] as const]) : [];
    });
    if (!pts.length) return;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    cityMap.forget(Math.min(...xs) - 4, Math.min(...ys) - 4, Math.max(...xs) + 4, Math.max(...ys) + 4);
  });
  if (campaign) {
    cityMap.decorate = (g, at, k) => drawFront(g, at, k, campaign, pool);
    // what the other squads' fights brought down comes down here too
    const sync = () => {
      const gone = campaign.front.razed.filter((o) => !view.edits.isRemoved(o));
      if (gone.length) view.edits.remove(gone);
      cityMap.redraw();
    };
    campaign.listen(sync);
    sync();
  }
  // the choosing clock where the overworld isn't open (D-188): at the depot, or reading a fight's result
  if (campaign) {
    const clock = document.createElement("div");
    clock.className = "choose-clock";
    clock.hidden = true;
    ui.append(clock);
    setInterval(() => {
      const f = campaign.front;
      // this squad has its block this wave (or sits it out): no clock for it
      const settled = f.passed.includes(campaign.me) || f.threats.some((t) => t.by === campaign.me || t.with === campaign.me);
      const left = campaign.chooseBy ? Math.max(0, Math.ceil((campaign.chooseBy - Date.now()) / 1000)) : 0;
      clock.hidden = choosing || settled || !left || !!f.over;
      if (!clock.hidden) clock.textContent = `Another squad has taken its block: ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} to choose yours, or your squad sits this wave out.`;
    }, 500);
  }
  Object.assign(window, { __tactics: { view, boards, brain, fight: () => fight, board: () => board, played, cityMap, campaign } });

  // the pointer and keys go to the fight on
  const canvas = view.canvas;
  let pointer: { x: number; y: number; h: number; object?: number } | null = null;
  let down: { x: number; y: number } | null = null;
  // what's under the pointer, picked where it is now: a tap has no move before it
  const pick = (e: PointerEvent) => {
    const object = view.query.pickObject(e.offsetX, e.offsetY);
    const ground = view.query.pick(e.offsetX, e.offsetY);
    pointer = ground ? { x: ground.x, y: ground.y, h: ground.h, ...(object && object.index >= 0 ? { object: object.index } : {}) } : null;
    if (pointer) fight?.pointer(pointer.x, pointer.y, pointer.object, pointer.h);
    return pointer;
  };
  canvas.addEventListener("pointermove", pick);
  canvas.addEventListener("pointerleave", () => fight?.leave());
  canvas.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener("pointerup", (e) => {
    const clicked = !!down && e.button === 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8;
    const p = clicked ? pick(e) : null;
    // a touch screen's tap: a strike is tapped twice, the first showing it (D-190)
    if (p && e.pointerType === "touch") fight?.tap(p.x, p.y, p.object, p.h);
    else if (p) fight?.click(p.x, p.y, p.object, p.h);
    else if (clicked) fight?.click(-1e9, -1e9); // the sky: off the board (D-241)
    down = null;
  });
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    fight?.back();
  });
  window.addEventListener("keydown", (e) => {
    if (choosing || (e.target as HTMLElement).tagName === "INPUT") return;
    const k = e.key === "Enter" ? "enter" : e.key === "Tab" ? "tab" : e.key === "Escape" ? "escape" : e.key.toLowerCase();
    if (k === "c" || (k === "escape" && cityMap.open)) {
      cityMap.toggle();
      if (k === "escape") cityMap.close();
      return e.preventDefault();
    }
    if (fight?.key(k)) e.preventDefault();
    // the camera turned (the free camera's Q and E): the map and the cutaway follow at once
    if (k === "q" || k === "e") queueMicrotask(() => fight?.relayout());
  });

  // fights are made on a worker of their own (the fight's outlook and hints keep theirs); the first on a cold worker, given longer
  const maker = new Brain();
  let cold = true;
  const make = (site: Block, progress: (tried: number) => void, longer = false) => {
    const timeMs = longer ? RETRY_MAKE_MS : cold ? FIRST_MAKE_MS : MAKE_MS;
    cold = false;
    // a player's first fight (nothing held yet, the first wave, alone) is a short one: two rounds to learn the rules in
    const first = !!campaign && !campaign.room && campaign.front.wave === 1 && profile.blocksHeld === 0 && profile.operationsHeld === 0;
    // a board's link may name its wave (`&wave=4`: its boss), else the second's
    return fightOn(view, boards, maker, site, loadouts(run), seed++, timeMs, progress, campaign?.front.wave ?? (Number(params.get("wave")) || 2), first ? FIRST_ROUNDS : ROUNDS, pr, THEMES[city.world]);
  };
  // the wave's open blocks made ahead while the squad isn't fighting (D-185): looking over the city, or at the depot
  let fighting = false;
  const ahead = campaign
    ? new Ahead<{ board: Board; puzzle: Puzzle }>(
        (i, progress) =>
          make(pool[i]!, progress).then((f) => {
            // no fight on a block made ahead: its invaders turn to another of the district's before the squad picks it (a fight going on handles its own)
            const t = !f && !fighting ? campaign.front.threats.find((x) => x.site === i && !x.result && !x.by) : undefined;
            if (t) campaign.send({ k: "swap", threat: t.id, site: i });
            return f;
          }),
        (f) => dropBoard(boards, f.board),
      )
    : null;
  const lookAhead = () => {
    if (!campaign || !ahead || fighting || campaign.front.over) return;
    ahead.want(campaign.front.threats.filter((t) => !t.result && (!t.by || t.by === campaign.me) && t.id !== left?.threat).map((t) => t.site));
  };
  campaign?.listen(lookAhead);
  lookAhead();
  /** What a block's fight holds, once made ahead (D-185): the people at stake, the invaders there, and how many more land. */
  const scout = (site: number): string => {
    const f = ahead?.peek(site);
    if (f === undefined) return "scouting…";
    if (!f) return "";
    const c = f.puzzle.combat;
    const kinds = new Map<FighterKind, number>();
    c.roster.forEach((k, u) => teamOf(c, u) !== SQUAD && kinds.set(k, (kinds.get(k) ?? 0) + 1));
    const people = atStake(c);
    const landing = c.schedule.reduce((n, r) => n + r.length, 0);
    return [
      `${people >= 1000 ? `${(people / 1000).toFixed(1)}k` : people} people`,
      [...kinds].map(([k, n]) => `${FIGHTERS[k].boss ? "♛ " : ""}${FIGHTERS[k].name}${n > 1 ? ` ×${n}` : ""}`).join(", "),
      landing ? `▼${landing} more` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  /**
   * The depot after a block; the fights made ahead meanwhile made again when it changed the squad's weapons: a fight is made
   * hard for the squad it's made with (`generatePuzzle` turns down those its greedy turn holds), and re-armed it'd be easier.
   */
  const toDepot = async (title: string, paid: string) => {
    const was = JSON.stringify(run.rigs);
    await depot(ui, run, title, paid, seed++, "Back to the city", (id) => weaponOpen(profile, id), pr.markup);
    persist();
    if (JSON.stringify(run.rigs) === was) return;
    ahead?.clear();
    lookAhead();
  };

  /**
   * A block fought once, its result standing (D-208): paid for and `report`ed before its result shows, so a reload there
   * doesn't fight it again. Null when no fight could be made on it, even looking longer.
   */
  const play = async (
    site: Block,
    making: (progress: (tried: number) => void) => Promise<{ board: Board; puzzle: Fightable } | null>,
    opt: {
      where?: string;
      report?: (o: FightOutcome, start: Combat) => void;
      /** The front's threat, alone: the fight kept with the run as it goes (D-208). */
      threat?: number;
      /** A fight a reload left, picked up again: its puzzle is as it was armed. */
      resume?: { run: FightRun; resets: number; hints: number };
    } = {},
  ): Promise<FightOutcome | null> => {
    const { where, report } = opt;
    const n = note(`<h2>${site.name}</h2><p>Scouting the block…</p>`);
    const progress = (tried: number) => n.set(`<h2>${site.name}</h2><p>Working out the invaders' landing… ${tried} positions tried</p>`);
    const [first] = await Promise.all([making(progress), view.camera.lookAt(middle(site))]);
    const found = first ?? (await make(site, progress, true));
    if (!found) {
      n.close();
      return null;
    }
    board = found.board;
    turnTo(view, board);
    const puzzle = opt.resume ? found.puzzle : armedNow(found.puzzle, run);
    // alone, the fight kept with the run as it goes, so a reload picks it up (D-208)
    const threat = opt.threat;
    const keep = threat !== undefined && campaign !== null && !campaign.room;
    const save = (s: FightSave) => {
      underway = { threat: threat!, puzzle: toWire({ combat: puzzle.combat, fight: puzzle.fight, objectives: puzzle.objectives }), atStake: atStake(puzzle.combat), ...s };
      // a fight a reload left is this one now
      left = null;
      persist();
    };
    fight = new Fight({
      view,
      board,
      puzzle,
      brain,
      ui,
      labels,
      title: `${city.name} · ${site.name}`,
      rounds: puzzle.fight?.rounds ?? ROUNDS,
      resets: level.resets,
      hints: level.hints,
      minorLost: level.minorLost,
      ...(profile.paint && profile.paint !== "works" ? { paint: PAINTS[profile.paint].role } : {}),
      pilots: pilotNames(),
      ...(opt.resume ? { resume: opt.resume } : {}),
      ...(keep ? { save } : {}),
    });
    if (keep) save({ turns: opt.resume?.run.turns.slice(0, -1) ?? [], resets: opt.resume?.resets ?? level.resets, hints: opt.resume?.hints ?? level.hints });
    n.set(`<h2>${site.name}</h2><p>Preparing the block…</p>`);
    await waitDrawn(view);
    n.close();
    const o = await fight.done;
    underway = null;
    fight.dispose();
    fight = null;
    await settle(site, o, puzzle.combat, where, report);
    boards.remove(board);
    board = null;
    turnTo(view, null);
    return o;
  };

  /** A block's result: paid for, `report`ed and kept before it shows (D-208), so a reload there doesn't fight it again. */
  const settle = async (site: Block, o: FightOutcome, start: Combat, where?: string, report?: (o: FightOutcome, start: Combat) => void, note = ""): Promise<void> => {
    const pay = reward(o);
    played.push({ site, outcome: o, ...(where ? { where } : {}) });
    run.reputation += pay.reputation;
    run.cores += pay.cores;
    run.tally = tallyBlock(run.tally, o);
    if (o.grade === "held") profile.blocksHeld++;
    saveProfile(profile);
    // the pilots (D-211): lost with their rigs, for good; the rest ranked up, their perks in the run's loadouts from now
    const crewed = afterBlock(profile, run.crew, o);
    for (const { rig } of crewed.lost) run.crew[rig] = null;
    for (const { pilot } of crewed.promoted) run.crew = run.crew.map((s) => (s?.id === pilot.id ? seatOf(pilot) : s));
    saveProfile(profile);
    const pilotsSaid = pilotLines(crewed, (rig) => FIGHTERS[run.rigs[rig]!.kind].name);
    const got =
      achieved({ at: "block", outcome: o, run: run.tally, difficulty, pressure }) +
      crewed.promoted.map(({ pilot }) => achieved({ at: "pilot", rank: rankOf(pilot) })).join("");
    report?.(o, start);
    persist();
    const trust = campaign ? trustCost(o.grade) : 0;
    await screen(
      `<h2>${gradeTitle(o)}</h2>${note}
       <p>${site.name}: ${resultLine(o)}${o.razed.length ? ` · ${o.razed.length} building${o.razed.length === 1 ? "" : "s"} down` : ""}</p>
       ${bonusLine(o)}
       <p class="wallet">${payLine(pay)}${trust ? ` It costs the city <b>${trust}</b> trust.` : ""}</p>
       ${pilotsSaid}${got}
       <button data-go="next">${campaign ? "Back to the city" : "End the operation"}</button>`,
      gradeClass(o),
    );
  };

  /**
   * A joint finale (D-187): the lead's page makes the fight and sends its
   * start, the second squad's page sends its rigs; the room sets both squads
   * on the board and sends the fight to both. Null when it doesn't begin (the
   * other squad gone, or the block changed): back to the city.
   */
  const playJoint = async (t: Threat): Promise<FightOutcome | null> => {
    const c = campaign!;
    const site = pool[t.site]!;
    const lead = t.by === c.me;
    const partner = c.crews[(lead ? t.with : t.by)!]?.name ?? "the other squad";
    const n = note(`<h2>${site.name}: the finale</h2><p>${lead ? "Working out the invaders' landing…" : `Waiting for ${partner}'s squad to scout the block…`}</p>`);
    const begun = new Promise<Extract<JointOut, { k: "j-begin" }> | null>((done) => {
      const end = (m: Extract<JointOut, { k: "j-begin" }> | null) => {
        offJ();
        offF();
        done(m);
      };
      const offJ = c.onJoint((m) => {
        if (m.k === "j-begin" && m.threat === t.id) end(m);
      });
      // the other squad gone, or the block changed, before it begins
      const offF = c.listen(() => {
        const x = c.front.threats.find((y) => y.id === t.id);
        if (!x || !x.with || x.site !== t.site || x.result) end(null);
      });
    });
    let found: { board: Board; puzzle: Puzzle } | null = null;
    if (lead) {
      ahead!.onProgress = (s, tried) => s === t.site && n.set(`<h2>${site.name}: the finale</h2><p>Working out the invaders' landing… ${tried} positions tried</p>`);
      found = await ahead!.take(t.site);
      if (!found) {
        n.close();
        c.send({ k: "swap", threat: t.id, site: t.site });
        return null;
      }
      c.joint({ k: "j-start", threat: t.id, start: toWire(armedNow(found.puzzle, run).combat) });
    } else {
      ahead!.clear();
      c.joint({ k: "j-squad", threat: t.id, rigs: run.rigs.map((r) => ({ kind: r.kind, slots: r.slots })) });
    }
    const [b] = await Promise.all([begun, view.camera.lookAt(middle(site))]);
    if (!b) {
      n.close();
      if (found) dropBoard(boards, found.board);
      return null;
    }
    board = found?.board ?? (await boards.add(await boardSpec(view, site)));
    turnTo(view, board);
    fight = new Fight({
      view,
      board,
      puzzle: { combat: fromWire<Combat>(b.start) },
      brain,
      ui,
      labels,
      title: `${city.name} · ${site.name} · with ${partner}`,
      rounds: ROUNDS,
      resets: 0,
      hints: level.hints,
      joint: {
        mine: new Set(b.units[c.me] ?? []),
        partner,
        take: (unit) => c.joint({ k: "j-take", threat: t.id, unit }),
        act: (action) => c.joint({ k: "j-act", threat: t.id, action }),
        cancel: () => c.joint({ k: "j-cancel", threat: t.id }),
        end: () => c.joint({ k: "j-end", threat: t.id }),
      },
    });
    n.set(`<h2>${site.name}: the finale</h2><p>Preparing the block…</p>`);
    await waitDrawn(view);
    n.close();
    const off = c.onJoint((m) => {
      if (m.threat !== t.id || !fight) return;
      if (m.k === "j-baton") fight.jointBaton(m.by === null ? null : m.by === c.me);
      else if (m.k === "j-act" && m.by !== c.me) fight.jointAct(m.action);
      else if (m.k === "j-turn") fight.jointTurn();
    });
    const o = await fight.done;
    off();
    fight.dispose();
    fight = null;
    boards.remove(board);
    board = null;
    turnTo(view, null);
    const pay = reward(o);
    played.push({ site, outcome: o, where: c.front.districts[t.district]?.name ?? "" });
    run.reputation += pay.reputation;
    run.cores += pay.cores;
    if (o.grade === "held") profile.blocksHeld++;
    saveProfile(profile);
    persist();
    const trust = trustCost(o.grade);
    await screen(
      `<h2>${gradeTitle(o, "Finale", "Squads")}</h2>
       <p>${site.name}, with ${partner}: ${resultLine(o)}</p>
       ${bonusLine(o)}
       <p class="wallet">${payLine(pay)}${trust ? ` It costs the city <b>${trust}</b> trust.` : ""}</p>
       <button data-go="next">Back to the city</button>`,
      gradeClass(o),
    );
    return o;
  };

  if (!campaign) {
    // the link names the seed, so a reload or a link shared makes this fight again
    const q = new URLSearchParams(location.search);
    q.set("seed", String(seed));
    history.replaceState(null, "", `?${q}`);
    const o = await play(opts.board!, (progress) => make(opts.board!, progress));
    if (!o) {
      await screen(`<h2>${opts.board!.name}</h2><p>No fight could be made on this block.</p><button data-go="next">Move on</button>`);
      played.push({ site: opts.board!, outcome: null });
    }
  } else {
    // the front: a block taken on the overworld each wave, fought, reported, then the depot
    for (;;) {
      choosing = true;
      const id = await chooseThreat(ui, cityMap, campaign, pool, difficulty === "standard" ? city.name : `${city.name} · ${level.name}${pressure ? ` · pressure ${pressure}` : ""}`, scout);
      choosing = false;
      cityMap.close();
      if (id === null) break;
      const t = campaign.front.threats.find((x) => x.id === id)!;
      const site = pool[t.site]!;
      // the finale with nobody to join it: fought alone; with a second squad, together (D-187)
      if (t.joint && !t.with) campaign.send({ k: "alone", threat: id });
      if (t.joint && t.with) {
        fighting = true;
        const o = await playJoint(t);
        fighting = false;
        lookAhead();
        if (!o) continue;
        if (campaign.front.over) break;
        await toDepot(site.name, depotLine(o));
        continue;
      }
      const where = campaign.front.districts[t.district]?.name;
      // a fight a reload left (D-208): picked up again where its last turn left it, or, when it can't be, lost
      // (kept with the run till the fight takes it over, so a reload before then leaves it as it was)
      const kept = left?.threat === id ? left : null;
      if (!kept) left = null;
      const back = kept && pickUp(kept, level.minorLost);
      if (kept && !back) {
        left = null;
        const lost = Number.isFinite(kept.atStake) ? kept.atStake : 0;
        campaign.fought(id, null, { held: false, lost, grade: "lost", razed: [], turns: [] });
        played.push({ site, outcome: { held: false, lost, grade: "lost" }, ...(where ? { where } : {}) });
        persist();
        await screen(
          `<h2>Block lost</h2><p>The fight at ${site.name} couldn't be picked up after the reload: it counts as lost. It costs the city <b>${trustCost("lost")}</b> trust.</p><button data-go="next">Back to the city</button>`,
          "lost",
        );
        if (campaign.front.over) break;
        continue;
      }
      if (back?.done) {
        // its last turn kept as the reload came: the fight's over, its result as the rules have it
        left = null;
        await settle(site, back.done, back.puzzle.combat, where, (o, start) => campaign.fought(id, start, o), "<p>The fight was over when the page reloaded.</p>");
        if (campaign.front.over) break;
        await toDepot(site.name, depotLine(back.done));
        continue;
      }
      fighting = true;
      const o = await play(
        site,
        back
          ? async () => ({ board: await boards.add(await boardSpec(view, site)), puzzle: back.puzzle })
          : (progress) => {
              ahead!.onProgress = (s, tried) => s === t.site && progress(tried);
              return ahead!.take(t.site);
            },
        { where, report: (o, start) => campaign.fought(id, start, o), threat: id, ...(back ? { resume: back.resume } : {}) },
      );
      fighting = false;
      // the next wave's blocks made ahead (its threats may have opened with this one's report, while the squad fought)
      lookAhead();
      if (!o) {
        // the invaders turn to another block of the district, the squad's this wave
        campaign.send({ k: "swap", threat: id, site: pool.indexOf(site) });
        // (alone the front is changed at once; in a room, once the room says so)
        const next = campaign.front.threats.find((x) => x.id === id);
        const to = next && pool[next.site] !== site ? pool[next.site]! : null;
        await screen(
          `<h2>${site.name}</h2><p>The invaders left before the squad got there${to ? `: they've turned to ${to.name}, nearby.` : "."}</p><button data-go="next">${to ? "Follow them" : "Back to the city"}</button>`,
        );
        continue;
      }
      if (campaign.front.over) break;
      await toDepot(site.name, depotLine(o));
    }
  }

  // the run's end: fights made ahead let go (and their views baked ahead, D-207); a city held counts, and squads may unlock;
  // the kept run is done with
  ahead?.clear();
  saveRun(null);
  const f = campaign?.front;
  if (f?.over === "held") profile.operationsHeld++;
  saveProfile(profile);
  const got = f ? achieved({ at: "run", held: f.over === "held", run: run.tally, difficulty, pressure }) : "";
  // a city held under more pressure than before raises the cap (D-211)
  const raised = f?.over === "held" && pressure > (profile.pressureHeld ?? 0);
  if (raised) {
    profile.pressureHeld = pressure;
    saveProfile(profile);
  }
  const lost = played.reduce((n, p) => n + (p.outcome?.lost ?? 0), 0);
  const overrun = f ? f.districts.filter((_, j) => f.pressure[j] === OVERRUN) : [];
  await screen(
    `<h2>${city.name}: ${!f ? (played[0]?.outcome ? `block ${GRADE_WORDS[playedGrade(played[0].outcome)]}` : "block fought") : f.over === "held" ? "the city held" : f.over === "lost" ? "the city lost" : "the room is gone"}</h2>
     ${f ? `<p>${f.wave} of ${f.waves} waves · trust ${f.trust} left · ${overrun.length ? `overrun: ${overrun.map((d) => d.name).join(", ")}` : "no district overrun"}</p>` : ""}
     ${f?.news.length ? `<ul class="news">${f.news.map((n) => `<li>${n}</li>`).join("")}</ul>` : ""}
     <h3>Your squad's blocks</h3>
     <ul class="summary">${played.map((p) => `<li>${placeOf(p)}: ${!p.outcome ? "no fight" : `${GRADE_WORDS[playedGrade(p.outcome)]}${lostWords(playedGrade(p.outcome), p.outcome.lost)}`}</li>`).join("")}</ul>
     <p>${Math.round(lost)} people lost in your fights. The ${squad.name} ends the run with ★ ${run.reputation} and ◆ ${run.cores} unspent.</p>
     ${got}
     ${raised ? `<p class="unlock">Held under pressure ${pressure}: runs may now take up to <b>${pressureCap(pressure)}</b>.</p>` : ""}
     ${tour ? await tourEnd(tour, city, f?.over === "held", run, profile) : `<button data-go="cities">Another city</button>`}`,
  ).then((go) => {
    // a campaign's next city, chosen: the page again on it, the campaign kept with the squad as it is
    if (tour && CITIES[Number(go)]) location.search = `?city=${go}&campaign=1`;
  });
  if (!tour || !(f?.over === "held" && tour.held.length < tour.length)) location.search = "";
}

/**
 * A campaign's city over (D-211): held, the squad goes on and the next two cities are offered (the last held, the campaign is won);
 * lost, the campaign ends. Kept, or let go; what the result screen says and offers, as its buttons.
 */
async function tourEnd(tour: CampaignState, city: City, held: boolean, run: Run, profile: ReturnType<typeof loadProfile>): Promise<string> {
  if (!held) {
    saveCampaign(null);
    return `<p class="lost-pilot">The campaign ends here: ${tour.held.length} of ${tour.length} cities held.</p><button data-go="title">Back to the title</button>`;
  }
  tour.held.push(city.world);
  tour.carry = { rigs: run.rigs, reputation: run.reputation, cores: run.cores, store: run.store, crew: run.crew, tally: run.tally };
  if (tour.held.length >= tour.length) {
    saveCampaign(null);
    const got = announce(earn(profile, { at: "campaign", held: tour.held.length, of: tour.length }));
    saveProfile(profile);
    return `<p class="unlock">Campaign won: ${tour.length} cities held.</p>${got}<button data-go="title">Back to the title</button>`;
  }
  saveCampaign(tour);
  return `<h3>On to the next city (${stepOf(tour)})</h3><div class="cities">${offers(tour)
    .map((c) => offerButton(c, THEMES[c.world], (k) => FIGHTERS[k].name))
    .join("")}</div>`;
}

/** A campaign's later cities a step harder (D-211): the late waves' ramp up a little for each city held. */
function campaignRamp(p: Pressed, held: number): Pressed {
  if (!held) return p;
  const ramp = Object.fromEntries([2, 3, 4].map((w) => [w, [(p.level.ramp[w]?.[0] ?? 0) + 0.03 * held, 1] as const]));
  return { ...p, level: { ...p.level, ramp } };
}

/** Playing with other squads: a name, and a room opened (its code) or the one in the link joined. */
function together(room: string | null, back = false): Promise<{ room: string; name: string } | "back" | null> {
  const KEY = "pixelworld.tactics.name";
  let name = "";
  try {
    name = localStorage.getItem(KEY) ?? "";
  } catch {
    // no storage: the name is asked each time
  }
  const el = document.createElement("div");
  el.className = "screen";
  el.innerHTML = `<div class="box">
    <h2>${room ? `Join room ${room}` : "Defend a city together"}</h2>
    <p>${room ? "Squads in this room are defending the city together: each takes its own block each wave." : "Open a room and send its link to the other squads: each takes its own block each wave, and the city's front is everyone's."}</p>
    <p><label>Your name <input name="crew" maxlength="20" value="${name.replace(/"/g, "")}" placeholder="Your name"></label></p>
    <button data-go="go">${room ? "Join" : "Open a room"}</button>
    ${room ? "" : `<button data-go="alone">Play alone instead</button>`}
    ${back ? `<button data-go="back">Back</button>` : ""}
  </div>`;
  ui.append(el);
  return new Promise((done) =>
    el.addEventListener("click", (e) => {
      const go = (e.target as HTMLElement).closest<HTMLElement>("[data-go]")?.dataset.go;
      if (!go) return;
      if (go === "back") {
        el.remove();
        return done("back");
      }
      const typed = el.querySelector<HTMLInputElement>("input")!.value.trim() || "A squad";
      try {
        localStorage.setItem(KEY, typed);
      } catch {
        // as above
      }
      el.remove();
      done(go === "alone" ? null : { room: room ?? roomCode(), name: typed });
    }),
  );
}

async function main() {
  const pools = await POOLS;
  // a run kept from before a reload (D-188), if its city's pool is the one it was kept with
  const saved = loadRun();
  const kept = saved && pools[saved.world] && poolKey(pools[saved.world]!) === saved.pool ? saved : null;
  const i = params.get("city");
  const linked = params.get("room");
  const sq = params.get("squad");
  const profile = loadProfile();
  const at = params.get("board")?.split(",").map(Number);
  const linkedDifficulty = params.get("difficulty");

  // deep-linked city (`?city=`) skips title/city/mode; interactive flow allows stepping Back between City -> Mode -> Squad
  const hasCity = i !== null && !!CITIES[Number(i)];
  let city: City;
  let resume: SavedRun | null = null;
  let coop: { room: string; name: string } | null;
  let squad: Squad;
  let board: Block | undefined;

  // a campaign's city (D-211): its squad the campaign's, a run of it a reload left picked up again
  const tour = params.get("campaign") ? loadCampaign() : null;
  if (hasCity) {
    city = CITIES[Number(i)]!;
    resume = kept && ((linked && kept.room === linked) || (tour && kept.campaign)) && kept.world === city.world ? kept : null;
    const pool = pools[city.world] ?? [];
    const given = at && pool.find((b) => b.x0 === at[0] && b.y0 === at[1] && b.cell === at[2]);
    board = at ? given || { name: "The surveyed board", zone: -1, x0: at[0]!, y0: at[1]!, cell: at[2] ?? 2, score: 0 } : undefined;
    const joined = board ? null : resume ? (resume.room ? { room: resume.room, name: resume.name } : null) : linked ? await together(linked) : null;
    coop = joined === "back" ? null : joined;
    squad = resume
      ? (SQUADS.find((s) => s.id === resume!.squad) ?? SQUADS[0]!)
      : tour
        ? (SQUADS.find((s) => s.id === tour.squad) ?? SQUADS[0]!)
        : sq !== null && SQUADS[Number(sq)] && isUnlocked(profile, SQUADS[Number(sq)]!)
        ? SQUADS[Number(sq)]!
        : sq !== null
          ? SQUADS[0]!
          : (await pickSquad(ui, profile, false, !coop))!;
  } else {
    let skipTitle = false;
    setup: for (;;) {
      const start = await title(pools, kept && !kept.room ? kept : null, skipTitle);
      skipTitle = true;
      // a campaign (D-211): begun (its squad and difficulty chosen, its length if five are open), or gone on with; its next city
      // chosen, the page again on it
      if ("tour" in start) {
        let t = start.tour === "continue" ? loadCampaign() : null;
        if (!t) {
          const picked = await pickSquad(ui, profile, true, true);
          if (!picked) continue setup;
          const long = campaignLongOpen(profile) && (await screen(`<h2>Campaign</h2><p>How many cities?</p><button data-go="3">Three</button><button data-go="5">Five</button>`)) === "5";
          const d = profile.difficulty ?? "standard";
          const chosenP = (profile.pressures ?? []).filter(isPressure);
          t = {
            seed: (Math.random() * 2 ** 31) >>> 0,
            length: long ? 5 : 3,
            held: [],
            squad: picked.id,
            difficulty: d,
            pressures: d === "mastery" && pressuresOpen(profile) && pressureOf(chosenP) <= pressureCap(profile.pressureHeld ?? 0) ? chosenP : [],
            carry: null,
          };
        }
        const go = await screen(
          `<h2>Campaign · ${stepOf(t)}</h2><p>Choose where the squad goes${t.held.length ? " next" : " first"}: each city has its own invader, and its boss at the last wave. The squad goes on from city to city as it is; a city lost ends the campaign.</p>
           <div class="cities">${offers(t)
             .map((c) => offerButton(c, THEMES[c.world], (k) => FIGHTERS[k].name))
             .join("")}</div><p><button data-go="back">Back</button></p>`,
        );
        if (go === "back") continue setup;
        saveCampaign(t);
        location.search = `?city=${go}&campaign=1`;
        return;
      }
      city = start.city;
      resume = start.resume?.world === city.world ? start.resume : null;
      const pool = pools[city.world] ?? [];
      const given = at && pool.find((b) => b.x0 === at[0] && b.y0 === at[1] && b.cell === at[2]);
      board = at ? given || { name: "The surveyed board", zone: -1, x0: at[0]!, y0: at[1]!, cell: at[2] ?? 2, score: 0 } : undefined;
      if (resume) {
        coop = resume.room ? { room: resume.room, name: resume.name } : null;
        squad = SQUADS.find((s) => s.id === resume!.squad) ?? SQUADS[0]!;
        break;
      }
      for (;;) {
        if (board) coop = null;
        else if (linked) {
          const joined = await together(linked, true);
          if (joined === "back") continue setup;
          coop = joined;
        } else {
          const mode = await screen(
            `<h2>${city.name}</h2>
             <p>Defend the city alone, or with other squads, each fighting its own blocks while the city's front is everyone's.</p>
             <button data-go="alone">Alone</button><button data-go="together">With other squads</button><button data-go="back">Back</button>`,
          );
          if (mode === "back") continue setup;
          if (mode === "together") {
            const joined = await together(null, true);
            if (joined === "back") continue;
            coop = joined;
          } else coop = null;
        }
        const picked =
          sq !== null && SQUADS[Number(sq)] && isUnlocked(profile, SQUADS[Number(sq)]!)
            ? SQUADS[Number(sq)]!
            : sq !== null
              ? SQUADS[0]!
              : await pickSquad(ui, profile, true, !coop);
        if (!picked) {
          if (board) continue setup;
          continue;
        }
        squad = picked;
        break setup;
      }
    }
  }
  const pool = pools[city.world] ?? [];
  if (coop) history.replaceState(null, "", `?${new URLSearchParams({ city: String(CITIES.indexOf(city)), room: coop.room })}`);
  const difficulty = isDifficulty(linkedDifficulty) ? linkedDifficulty : (profile.difficulty ?? "standard");
  // a kept run of a campaign's city goes on with its campaign
  const campaign = tour ?? (resume?.campaign ? loadCampaign() : null);
  await operation(city, squad, pool, { board, difficulty, ...(coop || {}), ...(resume ? { resume } : {}), ...(campaign ? { campaign } : {}) });
}

main().catch((e: unknown) => {
  console.error(e);
  note(`<h2>Something went wrong</h2><p>${String(e)}</p>`);
});
