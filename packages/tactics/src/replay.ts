import { INVADERS, SQUAD, canLand, cloneCombat, endRound, moveUnit, movesOf, outcome, planInvaders, resolveInvaders, strike, strikesOf, teamOf, type Combat } from "./combat";
import type { Action } from "./solver";

/**
 * A fight replayed (D-186): its start and each turn's rig actions as the page
 * took them (a move, then a strike or none), run through the rules with the
 * invaders' turns between, as the fight on the page runs them. A co-op room
 * takes a squad's fight as it replays, not as the page says it went.
 */

export interface Replayed {
  /** Nobody lost and no rig down, the squad standing at the end. */
  held: boolean;
  /** People lost. */
  lost: number;
  roundsHeld: number;
  /** Rounds fought. */
  rounds: number;
  squadDown: boolean;
  /** The squad's rigs down at the end. */
  rigsDown: number;
  grade: Grade;
}

/** How a fight is judged (D-208): held (`held`), held with losses (the squad standing, a few lost), or lost. */
export type Grade = "held" | "losses" | "lost";
export const GRADES: readonly Grade[] = ["held", "losses", "lost"];
/** The most of the people at stake a block held with losses loses: a fifth. */
export const FEW_LOST = 0.2;
/**
 * The most a block held loses (every rig standing): a fiftieth of the people at stake. A near-perfect fight cost a trust as a
 * sloppy one did, and players good enough to hold the city ended it on a trust or two; it now costs none, and pays less (its
 * rounds with a loss aren't held, so no core).
 */
export const MINOR_LOST = 0.02;

/** A fight's grade (D-208), from its result and the people in the board's buildings when it began. */
export const gradeOf = (r: { held: boolean; squadDown: boolean; lost: number; rigsDown: number }, atStake: number, minor = MINOR_LOST): Grade =>
  r.held || (!r.squadDown && r.rigsDown === 0 && r.lost <= minor * atStake) ? "held" : !r.squadDown && r.lost <= FEW_LOST * atStake ? "losses" : "lost";

/** The structures a fight has brought down since `start` (their indices). */
export const fallen = (start: Combat, c: Combat): number[] => c.arena.structures.flatMap((_, i) => (start.structHp[i]! > 0 && c.structHp[i]! <= 0 ? [i] : []));

/** The people in a fight's buildings when it began. */
export const atStake = (start: Combat): number => start.arena.structures.reduce((n, s) => n + s.people, 0);

/**
 * A fight run action by action (D-186, D-187): a rig's action taken only if
 * the rules allow it then, and the invaders' turn and the round's end run as
 * the fight on the page runs them. A replay drives one through a recorded
 * fight; a joint fight's room drives one as the squads act.
 */
export class FightRun {
  readonly c: Combat;
  roundsHeld = 0;
  /** Rigs that have acted this turn. */
  readonly acted = new Set<number>();
  /** Rigs that have moved this turn, their strike still to come (D-242): they act again without moving. */
  readonly moved = new Set<number>();
  /** Each turn's actions taken so far. */
  readonly turns: Action[][] = [[]];
  /** The fight's result, once it's over. */
  result: Replayed | null = null;
  /** The fight as this turn began: a round is held when nobody is lost from it, the squad's own blows counted too. */
  private turnStart: Combat;

  constructor(
    readonly start: Combat,
    readonly rounds: number,
    /** The share of the people at stake a block may lose and still be held (`gradeOf`, a run's difficulty). */
    readonly minor = MINOR_LOST,
  ) {
    this.c = cloneCombat(start);
    this.turnStart = cloneCombat(start);
  }

  /**
   * A rig's action (a move, then a strike or none), if the rules allow it now: false, and nothing changed, when not. One that
   * `wait`s is a move alone (D-242): the rig's next action strikes, or holds, from where it left it.
   */
  act(a: Action): boolean {
    const c = this.c;
    const u = a.unit;
    if (this.result || !Number.isInteger(u) || u < 0 || u >= c.roster.length || teamOf(c, u) !== SQUAD || c.hp[u]! <= 0 || this.acted.has(u)) return false;
    const from = c.pos[u]!;
    if (a.dest !== from && (this.moved.has(u) || !movesOf(c, u).includes(a.dest))) return false;
    const s = a.strike;
    if (s && a.wait) return false;
    if (s) {
      // the strike checked from where the move leaves it, on a copy, so a refused one changes nothing
      const d = cloneCombat(c);
      if (a.dest !== from) moveUnit(d, u, a.dest);
      if (!strikesOf(d, u).some((x) => x.weapon === s.weapon && x.dir === s.dir && x.range === s.range && (x.to ?? -1) === (s.to ?? -1))) return false;
    }
    if (a.dest !== from) moveUnit(c, u, a.dest);
    if (s) strike(c, u, s);
    (a.wait ? this.moved : this.acted).add(u);
    this.turns[this.turns.length - 1]!.push(a);
    return true;
  }

  /** The invaders' turn and the round's end: the result when the fight is over, else null (the invaders move and aim again). */
  endTurn(): Replayed | null {
    const c = this.c;
    if (this.result) return this.result;
    resolveInvaders(c);
    endRound(c);
    if (outcome(this.turnStart, c).perfect) this.roundsHeld++;
    // an arrival still to come only where it can land, as the page (`Fight.routed`) and the solver count it
    const invaders = c.roster.some((_, u) => teamOf(c, u) === INVADERS && c.hp[u]! > 0) || c.schedule.slice(c.round).some((r) => r.some((x) => canLand(c, x.at)));
    const squad = c.roster.some((_, u) => teamOf(c, u) === SQUAD && c.hp[u]! > 0);
    if (!invaders || !squad || c.round >= this.rounds) {
      const o = outcome(this.start, c);
      const r = { held: squad && o.lost <= 0.5 && o.rigsDown === 0, lost: o.lost, roundsHeld: this.roundsHeld, rounds: c.round, squadDown: !squad, rigsDown: o.rigsDown };
      return (this.result = { ...r, grade: gradeOf(r, atStake(this.start), this.minor) });
    }
    planInvaders(c);
    this.turnStart = cloneCombat(c);
    this.acted.clear();
    this.moved.clear();
    this.turns.push([]);
    return null;
  }
}

/**
 * The fight from `start` with these turns, to the end (`rounds` rounds, or
 * every invader or every rig down): null when an action isn't one the rules
 * allow then, or the turns end before the fight does.
 */
export function replayFight(start: Combat, turns: readonly (readonly Action[])[], rounds: number): Replayed | null {
  const run = new FightRun(start, rounds);
  for (const turn of turns) {
    for (const a of turn) if (!run.act(a)) return null;
    const r = run.endTurn();
    if (r) return r;
  }
  return null;
}

const TYPED = { Uint8Array, Int8Array, Int16Array, Float32Array } as const;

/** A value as JSON can carry it: its typed arrays (a combat's) tagged plain arrays. */
export function toWire(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_, x: unknown) => (ArrayBuffer.isView(x) ? { $t: x.constructor.name, v: Array.from(x as Uint8Array) } : x)));
}

/** `toWire` undone: tagged arrays typed again (only the kinds a combat has). */
export function fromWire<T>(v: unknown): T {
  return JSON.parse(JSON.stringify(v), (_, x: unknown) => {
    const o = x as { $t?: string; v?: unknown } | null;
    if (!o || typeof o !== "object" || typeof o.$t !== "string" || !Array.isArray(o.v)) return x;
    const T = TYPED[o.$t as keyof typeof TYPED];
    return T ? new T(o.v as number[]) : x;
  }) as T;
}
