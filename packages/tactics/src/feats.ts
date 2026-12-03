import { FIGHTERS, INVADERS, teamOf, type Combat, type CombatEvent } from "./combat";

/**
 * What a fight's turns did that achievements count (D-211): invaders drowned, crushed under a toppling building, dropped off a
 * height, struck by their own; fires put out, landings blocked, bosses brought down.
 */
export interface Feats {
  drowned: number;
  crushed: number;
  fell: number;
  turned: number;
  doused: number;
  blocked: number;
  bossesDown: number;
}

export const noFeats = (): Feats => ({ drowned: 0, crushed: 0, fell: 0, turned: 0, doused: 0, blocked: 0, bossesDown: 0 });

export const addFeats = (a: Feats, b: Feats): Feats => {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof Feats)[]) out[k] += b[k];
  return out;
};

/**
 * A log's feats added to `f`, the state after it in `c`: `byInvaders` when it is an invader's strike (an invader it hurts is one
 * struck by its own).
 */
export function tallyFeats(f: Feats, c: Combat, log: readonly CombatEvent[], byInvaders: boolean): Feats {
  const invader = (u: number) => teamOf(c, u) === INVADERS;
  let crushing = false;
  for (const e of log) {
    if (e.t === "crush") crushing = true;
    else if (e.t === "down" && invader(e.unit)) {
      if (e.drowned) f.drowned++;
      if (crushing) f.crushed++;
      if (FIGHTERS[c.roster[e.unit]!].boss) f.bossesDown++;
    } else if (e.t === "fall" && invader(e.unit)) f.fell++;
    else if (e.t === "damage" && byInvaders && invader(e.unit)) f.turned++;
    else if (e.t === "douse") f.doused++;
    else if (e.t === "blocked") f.blocked++;
    if (e.t !== "crush" && e.t !== "damage" && e.t !== "down") crushing = false;
  }
  return f;
}
