import { joinRoom } from "@pixelworlds/multiplayer";
import { frontAct, newFront, toWire, type Action, type Armed, type Combat, type FighterKind, type Front, type FrontMessage, type Grade } from "@pixelworlds/tactics";
import { sitesOf, type Block } from "./sites";

/**
 * The city's front as a page plays it (D-179): its own when playing alone, or
 * a co-op room's, which the server keeps (coopServer.ts) and sends after
 * every change. The same calls either way: the page sends the front's
 * messages and hears when it changed.
 */

/** A squad defending the city: who plays it, and which squad. */
export interface Crew {
  name: string;
  squad: string;
}

/**
 * A page to a co-op room: who it is and which city, first; then the front's
 * messages, but a fight reported as its start and moves (`fought`, both as
 * `toWire` carries them), which the room replays (D-186).
 */
export type CoopIn = ({ k: "hello"; world: string } & Crew) | Exclude<FrontMessage, { k: "report" }> | { k: "fought"; threat: number; start: unknown; turns: unknown; razed: number[] } | JointIn;

/** A rig as a page's run has it: its kind and the weapons in its slots. */
export interface JointRig {
  kind: FighterKind;
  slots: (Armed | null)[];
}

/**
 * A joint finale's messages (D-187), page to room: the lead's fight (its
 * start), the second squad's rigs; a rig asked for (the baton: one acts at a
 * time), its action, the baton handed back, the turn ended.
 */
export type JointIn =
  | { k: "j-start"; threat: number; start: unknown }
  | { k: "j-squad"; threat: number; rigs: JointRig[] }
  | { k: "j-take"; threat: number; unit: number }
  | { k: "j-act"; threat: number; action: Action }
  | { k: "j-cancel"; threat: number }
  | { k: "j-end"; threat: number };

/** Room to page: the fight both squads fight (its start, and whose rigs are whose), who has the baton, an action taken, the invaders' turn. */
export type JointOut =
  | { k: "j-begin"; threat: number; start: unknown; units: Record<string, number[]> }
  | { k: "j-baton"; threat: number; by: string | null }
  | { k: "j-act"; threat: number; by: string; action: Action }
  | { k: "j-turn"; threat: number };

/** Rounds a block's fight lasts: the page's fights and the room's replays (D-186). */
export const FIGHT_ROUNDS = 3;

/** What a fought block reports: its outcome, and the moves that led there. */
export interface Fought {
  held: boolean;
  lost: number;
  grade: Grade;
  razed: number[];
  turns: Action[][];
}
/**
 * A co-op room to a page: the city's boards, once, as the room has them (its
 * front's sites are places in this list, so the page takes the room's, not
 * its own, which a newer survey may have changed); the front after every
 * change, with who's defending it and how long the squads still choosing
 * have left (ms, D-182); or why a message wasn't taken.
 */
export type CoopOut = { k: "pool"; pool: Block[] } | { k: "front"; front: Front; crews: Record<string, Crew>; choose: number | null } | { k: "no"; why: string } | JointOut;

/** The rooms' WebSocket path on the game's server. */
export const COOP_PATH = "/hold";

export interface Campaign {
  /** This page's id among the crews. */
  readonly me: string;
  /** The room's code, or null alone. */
  readonly room: string | null;
  /** The city's boards the front's sites are places in. */
  readonly pool: readonly Block[];
  readonly front: Front;
  readonly crews: Readonly<Record<string, Crew>>;
  send(m: Exclude<FrontMessage, { k: "report" }>): void;
  /**
   * A block fought: reported as it went alone; in a room, as its start and moves, which the room replays (D-186). A fight
   * that couldn't be picked up after a reload (D-208, alone) has no start.
   */
  fought(threat: number, start: Combat | null, o: Fought): void;
  /** Called after every change; returns its undoing. */
  listen(f: () => void): () => void;
  /** A joint finale's message to the room, and the room's to this page (D-187); alone, there are none. */
  joint(m: JointIn): void;
  onJoint(f: (m: JointOut) => void): () => void;
  /** Why the room's connection was lost, or null. */
  readonly lost: string | null;
  /** When the squads still choosing sit the wave out (this page's clock, ms), or null (D-182). */
  readonly chooseBy: number | null;
}

class Listeners {
  private readonly set = new Set<() => void>();
  listen(f: () => void): () => void {
    this.set.add(f);
    return () => this.set.delete(f);
  }
  tell(): void {
    for (const f of this.set) f();
  }
}

/** The front played alone: kept on this page. */
export function soloCampaign(pool: readonly Block[], crew: Crew, seed: number, saved?: Front, trust?: number): Campaign {
  const me = "me";
  const ls = new Listeners();
  const sites = sitesOf(pool);
  // a run resumed after a reload (D-188) goes on from its front as it was
  const front = saved ?? newFront(sites, { seed, ...(trust ? { trust } : {}) });
  const apply = (m: FrontMessage) => {
    const why = frontAct(front, sites, [me], me, m);
    if (why) console.warn(`the front: ${why}`);
    ls.tell();
  };
  return {
    me,
    room: null,
    pool,
    front,
    crews: { [me]: crew },
    lost: null,
    chooseBy: null,
    send: apply,
    fought: (threat, _start, o) => apply({ k: "report", threat, held: o.held, lost: o.lost, razed: o.razed, grade: o.grade }),
    listen: (f) => ls.listen(f),
    joint: () => {},
    onJoint: () => () => {},
  };
}

/** A co-op room's front: resolves once the room has sent it. */
export async function coopCampaign(room: string, hello: { world: string } & Crew): Promise<Campaign> {
  const r = await joinRoom(new URL(COOP_PATH, location.href), room);
  const ls = new Listeners();
  const joints = new Set<(m: JointOut) => void>();
  const c = { me: r.id, room, pool: [] as Block[], front: null as unknown as Front, crews: {} as Record<string, Crew>, lost: null as string | null, chooseBy: null as number | null };
  const campaign: Campaign = {
    get me() {
      return c.me;
    },
    room,
    get pool() {
      return c.pool;
    },
    get front() {
      return c.front;
    },
    get crews() {
      return c.crews;
    },
    get lost() {
      return c.lost;
    },
    get chooseBy() {
      return c.chooseBy;
    },
    send: (m) => r.send(m satisfies CoopIn),
    fought: (threat, start, o) => r.send({ k: "fought", threat, start: toWire(start), turns: o.turns, razed: o.razed } satisfies CoopIn),
    listen: (f) => ls.listen(f),
    joint: (m) => r.send(m satisfies CoopIn),
    onJoint: (f) => {
      joints.add(f);
      return () => joints.delete(f);
    },
  };
  return new Promise((resolve, reject) => {
    r.onMessage = (_from, data) => {
      const m = data as CoopOut;
      if (m.k === "no") return console.warn(`the room: ${m.why}`);
      if (m.k === "pool") return void (c.pool = m.pool);
      if (m.k.startsWith("j-")) {
        for (const f of joints) f(m as JointOut);
        return;
      }
      if (m.k !== "front") return;
      c.front = m.front;
      c.crews = m.crews;
      c.chooseBy = m.choose === null ? null : Date.now() + m.choose;
      resolve(campaign);
      ls.tell();
    };
    r.onClose = (why) => {
      c.lost = why ?? "the connection to the room was lost";
      reject(new Error(c.lost));
      ls.tell();
    };
    r.send({ k: "hello", ...hello } satisfies CoopIn);
  });
}

/** A room code: 4 letters and digits, none that look alike (as the server's own). */
export function roomCode(): string {
  const letters = "ACDEFHJKMNPQRTUVWXY3479";
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => letters[b % letters.length]).join("");
}
