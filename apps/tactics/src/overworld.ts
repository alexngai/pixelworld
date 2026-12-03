import { FRONT, OVERRUN, PRESSURE, choosing, resultGrade, type Front } from "@pixelworlds/tactics";
import type { CityMap } from "./cityMap";
import type { Campaign } from "./coop";
import { GRADE_WORDS } from "./runs";
import type { Block } from "./sites";

/**
 * The overworld between fights (D-179): the city from above with the front
 * on it (each district's boards tinted by its pressure, its name, the wave's
 * threats numbered) and a panel beside it: the wave, the city's trust, what
 * the last wave's end did, the threats with who's on each, and the squads
 * defending the city.
 */

/** Calm, threatened, under attack, overrun. */
const TINT = ["#8fb996", "#ffd166", "#ff9f43", "#ff5a4e"];
const GOLD = "#ffd166";
const SIZE = 8;
/** How far round each of its boards a district is drawn (world cells). */
const REACH = 26;
let LAYER: HTMLCanvasElement | null = null;
const middle = (b: Block) => [b.x0 + (SIZE * b.cell) / 2, b.y0 + (SIZE * b.cell) / 2] as const;

/** The front over the city map (`CityMap.decorate`). */
export function drawFront(g: CanvasRenderingContext2D, at: (x: number, y: number) => [number, number], k: number, c: Campaign, pool: readonly Block[]): void {
  const f = c.front;
  if (!f) return;
  // each district an area around its boards, tinted by its pressure: drawn whole on a layer, then laid over at once, so overlaps don't darken
  const layer = (LAYER ??= document.createElement("canvas"));
  [layer.width, layer.height] = [g.canvas.width, g.canvas.height];
  const lg = layer.getContext("2d")!;
  lg.setTransform(g.getTransform());
  for (let p = 0; p <= OVERRUN; p++) {
    lg.clearRect(0, 0, layer.width, layer.height);
    lg.fillStyle = TINT[p]!;
    lg.beginPath();
    f.districts.forEach((d, j) => {
      if (f.pressure[j] !== p) return;
      for (const i of d.sites) {
        const [x, y] = at(...middle(pool[i]!));
        lg.moveTo(x + REACH * k, y);
        lg.arc(x, y, REACH * k, 0, 2 * Math.PI);
      }
    });
    lg.fill();
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = [0.14, 0.3, 0.38, 0.5][p]!;
    g.drawImage(layer, 0, 0);
    g.restore();
  }
  g.globalAlpha = 1;
  g.textAlign = "center";
  g.textBaseline = "middle";
  // keep district pills clear of threat pins, the top-left caption, and each other
  const dpr = window.devicePixelRatio || 1;
  const W = g.canvas.width / dpr;
  const H = g.canvas.height / dpr;
  type Box = [number, number, number, number];
  const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const taken: Box[] = [[0, 0, 360, 36]];
  for (const t of f.threats) {
    const [px, py] = at(...middle(pool[t.site]!));
    const r = t.joint ? 17 : 14;
    taken.push([px - r, py - r, px + r, py + r]);
  }
  const order = f.districts.map((_, j) => j).sort((a, b) => f.pressure[b]! - f.pressure[a]!);
  g.font = "bold 11px ui-monospace, Menlo, monospace";
  for (const j of order) {
    const d = f.districts[j]!;
    const p = f.pressure[j]!;
    const [x, y] = at(d.x, d.y);
    const text = `${d.name} · ${PRESSURE[p]}`;
    const w = g.measureText(text).width + 10;
    const h = 16;
    const tries: readonly [number, number][] = [
      [0, -14],
      [0, 18],
      [0, -34],
      [0, 36],
      [w / 2 + 18, 0],
      [-w / 2 - 18, 0],
      [0, -52],
      [0, 54],
    ];
    let best: Box = [x - w / 2, y - 22, x + w / 2, y - 22 + h];
    let bestCost = Infinity;
    for (const [dx, dy] of tries) {
      const cx = Math.max(4 + w / 2, Math.min(W - 4 - w / 2, x + dx));
      const cy = Math.max(4 + h / 2, Math.min(H - 4 - h / 2, y + dy));
      const box: Box = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
      const cost = taken.reduce((s, b) => s + overlap(box, b), 0) + (Math.abs(cx - (x + dx)) + Math.abs(cy - (y + dy))) * 2;
      if (cost < bestCost) [best, bestCost] = [box, cost];
      if (cost === 0) break;
    }
    taken.push([best[0] - 2, best[1] - 2, best[2] + 2, best[3] + 2]);
    g.fillStyle = "rgba(14,13,22,0.82)";
    g.fillRect(best[0], best[1], w, h);
    g.fillStyle = p ? TINT[p]! : "#a99f86";
    g.fillText(text, (best[0] + best[2]) / 2, (best[1] + best[3]) / 2);
  }
  f.threats.forEach((t, n) => {
    const [x, y] = at(...middle(pool[t.site]!));
    g.beginPath();
    g.arc(x, y, 11, 0, 2 * Math.PI);
    g.fillStyle = t.result ? "#3a3650" : TINT[f.pressure[t.district]!]!;
    g.fill();
    const ours = t.by === c.me || t.with === c.me;
    g.lineWidth = ours ? 3 : 1.5;
    g.strokeStyle = ours ? GOLD : "#0e0d16";
    g.stroke();
    if (t.joint) {
      // the finale (D-187): a second ring, for the second squad
      g.beginPath();
      g.arc(x, y, 15, 0, 2 * Math.PI);
      g.lineWidth = 2;
      g.strokeStyle = t.with ? (ours ? GOLD : "#e8dcbc") : "rgba(232,220,188,0.5)";
      g.stroke();
    }
    g.fillStyle = t.result ? "#e8dcbc" : "#0e0d16";
    g.font = "bold 12px ui-monospace, Menlo, monospace";
    g.fillText(t.result ? { held: "✓", losses: "~", lost: "✗" }[resultGrade(t.result)] : String(n + 1), x, y + 1);
    const who = t.by && t.by !== c.me ? c.crews[t.by]?.name : null;
    if (who) {
      g.textAlign = "left";
      g.fillStyle = "#e8dcbc";
      g.fillText(who, x + 15, y + 1);
      g.textAlign = "center";
    }
  });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What leaving a block's district alone this wave does to it: pressed harder, or overrun, which costs trust and spreads. */
const leftAlone = (p: number): string =>
  p + 1 >= OVERRUN
    ? `<small class="left bad">Left alone: overrun, trust −${FRONT.overrunCost}, and it spreads</small>`
    : `<small class="left">Left alone: ${PRESSURE[p + 1]}</small>`;

function panel(f: Front, c: Campaign, pool: readonly Block[], city: string): string {
  const mine = f.threats.find((t) => t.by === c.me || t.with === c.me);
  const crewOf = (id: string) => c.crews[id] ?? { name: "A squad that left", squad: "" };
  const ids = Object.keys(c.crews);
  const sat = f.passed.includes(c.me);
  // who the wave waits on: squads fighting, and squads still choosing (D-182)
  const awaited = [
    ...f.threats.flatMap((t) => (t.by && t.by !== c.me && !t.result ? [`${crewOf(t.by).name} (fighting)`] : [])),
    ...choosing(f, ids).flatMap((id) => (id !== c.me ? [`${crewOf(id).name} (choosing)`] : [])),
  ];
  const who = (id: string) => (id === c.me ? "your squad" : `${crewOf(id).name}'s ${crewOf(id).squad}`);
  const status = (t: Front["threats"][number]) =>
    t.result
      ? `<em class="${resultGrade(t.result) === "held" ? "good" : "bad"}">${resultGrade(t.result) === "held" ? "held" : `${GRADE_WORDS[resultGrade(t.result)]}: ${Math.round(t.result.lost)} lost`}${t.by && t.by !== c.me ? ` by ${crewOf(t.by).name}` : ""}</em>`
      : t.by
        ? // a finale (D-187): its lead, and the squad joining it or a place for one
          `<em>${who(t.by)}${t.with ? ` and ${who(t.with)}` : t.joint ? ", a place for another" : ""}</em>${t.joint && !t.with && t.by !== c.me && !mine && !sat ? ` <button data-claim="${t.id}">Join</button>` : ""}`
        : mine || sat
          ? ""
          : `<button data-claim="${t.id}">Defend</button>`;
  const link = c.room ? `${location.origin}${location.pathname}?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(location.search)), room: c.room })}` : "";
  return `
    <h2>${city} · wave ${f.wave} of ${f.waves}</h2>
    <p class="trust" title="The city's trust: 1 lost for a block held with losses, 2 for a block lost or a district overrun; at none, the operation is lost">Trust <b>${"●".repeat(f.trust)}</b> ${f.trust}</p>
    ${f.news.length ? `<ul class="news">${f.news.map((n) => `<li>${n}</li>`).join("")}</ul>` : `<p class="dim">Invaders are landing at the city's edge. Each wave, every squad takes one block to hold; the districts nobody defends are pressed harder, and one overrun spreads.</p>`}
    <h3>${c.lost ? "The room is gone" : mine?.result || sat ? `${sat ? "Your squad sits this wave out. " : ""}Waiting for ${awaited.join(", ") || "the other squads"}` : mine?.joint && !mine.with ? "Waiting for a second squad to join the finale" : mine ? "Your squad is on its way" : "Choose a block to defend"}</h3>
    ${c.room && !c.lost && !mine && !sat ? `<p class="choose">${c.chooseBy ? `<b data-left></b> to choose, or your squad sits this wave out. ` : ""}<button data-pass>Sit this wave out</button></p>` : ""}
    ${c.lost ? `<p>${c.lost}</p><button data-leave>Back to the title</button>` : ""}
    <ol class="threats">${f.threats
      .map((t, n) => {
        const siteName = pool[t.site]!.name;
        const distName = f.districts[t.district]!.name;
        const dist = siteName === distName ? "" : `${distName} · `;
        return `<li data-at="${t.site}" class="${t.by === c.me || t.with === c.me ? "mine" : ""}${t.joint ? " joint" : ""}">
          <span class="pin" style="background:${t.result ? "#3a3650" : TINT[f.pressure[t.district]!]}">${n + 1}</span>
          <div><b>${siteName}</b><small>${t.joint ? "The finale, for two squads · " : ""}${dist}${PRESSURE[f.pressure[t.district]!]}</small>${t.result || t.by ? "" : `<small class="scout" data-scout="${t.site}"></small>${leftAlone(f.pressure[t.district]!)}`}</div>
          ${status(t)}
        </li>`;
      })
      .join("")}</ol>
    ${
      c.room
        ? `<h3>${plural(ids.length, "squad")} defending</h3>
           <ul class="crews">${ids.map((id) => `<li>${id === c.me ? "<b>You</b>" : crewOf(id).name} · ${crewOf(id).squad}</li>`).join("")}</ul>
           <p class="dim">Room <b>${c.room}</b>. Another squad joins with this link: <input readonly value="${link}" onclick="this.select()"></p>`
        : ""
    }`;
}

/**
 * The overworld until this page's squad has a block to fight: the map opened
 * over the city, the panel beside it; resolves with the threat taken once the
 * front says it's this squad's, or null when the operation is over.
 */
export function chooseThreat(ui: HTMLElement, map: CityMap, c: Campaign, pool: readonly Block[], city: string, scout?: (site: number) => string): Promise<number | null> {
  const el = document.createElement("div");
  el.className = "front-panel";
  ui.append(el);
  // the whole city in view, in the part of the map the panel leaves: beside it on a wide screen, above it on a narrow one
  const ms = pool.map(middle);
  const [x0, x1] = [Math.min(...ms.map((m) => m[0])) - REACH, Math.max(...ms.map((m) => m[0])) + REACH];
  const [y0, y1] = [Math.min(...ms.map((m) => m[1])) - REACH, Math.max(...ms.map((m) => m[1])) + REACH];
  map.show((x0 + x1) / 2, (y0 + y1) / 2, undefined, false);
  const m = map.el.getBoundingClientRect();
  const p = el.getBoundingClientRect();
  const beside = p.left > m.left + m.width / 2;
  const top = 34;
  const w = Math.max(120, beside ? p.left - m.left - 16 : m.width);
  const h = Math.max(120, beside ? m.height - top : p.top - m.top - top - 16);
  const k = Math.min(4, w / (x1 - x0), h / (y1 - y0));
  // the city's middle at the middle of that part (with the caption clear at the top)
  map.show((x0 + x1) / 2 + (m.width - w) / 2 / k, (y0 + y1) / 2 + (m.height - h - 2 * top) / 2 / k, k, false);
  return new Promise((done) => {
    let finished = false;
    const finish = (v: number | null) => {
      if (finished) return;
      finished = true;
      off();
      clearInterval(tick);
      el.remove();
      done(v);
    };
    const render = () => {
      const f = c.front;
      const mine = f.threats.find((t) => (t.by === c.me || t.with === c.me) && !t.result);
      if (f.over) return finish(null);
      // a finale waits for a second squad while any squad could still join it (D-187)
      if (mine && (!mine.joint || mine.with || !choosing(f, Object.keys(c.crews)).length)) return finish(mine.id);
      el.innerHTML = panel(f, c, pool, city);
      scouted();
      map.redraw();
    };
    const off = c.listen(render);
    // the choosing clock, counted down in place (D-182)
    // each open block's scouting (its fight, once made ahead), filled in as the fights are made
    const scouted = () => {
      for (const s of el.querySelectorAll<HTMLElement>("[data-scout]")) {
        const v = scout?.(Number(s.dataset.scout)) ?? "";
        if (s.dataset.v !== v) s.innerHTML = s.dataset.v = v;
      }
    };
    const tick = setInterval(() => {
      scouted();
      const left = el.querySelector<HTMLElement>("[data-left]");
      if (!left || !c.chooseBy) return;
      const s = Math.max(0, Math.ceil((c.chooseBy - Date.now()) / 1000));
      left.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    }, 250);
    el.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      const claim = t.closest<HTMLElement>("[data-claim]")?.dataset.claim;
      if (claim) return c.send({ k: "claim", threat: Number(claim) });
      if (t.closest("[data-pass]")) return c.send({ k: "pass" });
      if (t.closest("[data-leave]")) return void (location.search = "");
      const at = t.closest<HTMLElement>("[data-at]")?.dataset.at;
      if (at) map.show(...middle(pool[Number(at)]!), undefined, false);
    });
    render();
  });
}
