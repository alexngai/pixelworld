# The live front: a city under attack, solo first

The goal: Skyline Tactics should feel like a live front, with squads online
holding a city against invaders that keep coming. This plan designs the
single-player loop first, so that multiplayer later only puts people in seats
the solo game already has.

Status: designed, and the front simulated to tune it (`tools/front-sim.mjs`,
[below](#what-the-simulation-found)). Step 1, the front's rules, is built
(D-234); the game doesn't turn crews on until the overworld and the pay are.

## Decisions so far

- **The city moves only between battles.** A fight stays a closed puzzle:
  nothing from the front changes its board while it's fought. Fights are made
  and checked as holdable before they begin (D-185), and a change mid-fight
  would break that check.
- **No travel.** The squad has no place on the map, and choosing a block costs
  no distance. The game's three decisions are building your crew, choosing
  where to engage, and the battles.
- **The city takes one turn per battle.** One wave of the front (D-179) is one
  of your fights.
- **Allied crews.** Computer-run squads hold other districts beside yours.
  They make the map move while you fight, and they call for help. Later, a
  person who joins takes a crew's seat.
- **Teams fixed from the start.** A squad's rig kinds don't change. You build
  your crew by customizing its rigs with what the blocks pay, and each block
  pays a different prize, sized by its risk.

## The loop

1. **Choose where to engage.** The map shows the wave's blocks: those still
   open, and the crews on theirs, some calling for help. Each block shows its
   risk, its prize and its stakes. You take an open block, or answer a call.
2. **Battle.** It's the fight as it is now, made harder by the risk.
3. **The city's turn, played back on the map.** Crews' blocks resolve, a call
   you didn't answer falls, pressed districts get worse, overruns spread, and
   new invaders land. The front already writes this as news lines (`news`);
   the overworld plays them over the map.
4. **Build your crew** at the depot with what the block paid.

An operation is 4 waves, with a boss at the last, as now. The city is held if
it still has trust after the last wave.

## Crews

- A crew is one more squad in the front (`players`), so it takes up threats,
  landings and trust like a co-op squad does. `newFront`, `frontAct` and the
  rest of the rules run it unchanged.
- **How many:** one crew for every four districts, rounded down: 2 in New York
  and San Francisco, 1 elsewhere. Every city has at least 5 districts (below).
- **Its block:** at the start of each wave, before you choose, each crew takes
  the most pressed open block.
- **Its fight:** a roll by its district's pressure. Threatened: held 75%, held
  with losses 20%, lost 5%. Under attack: 55%, 20%, 25%. A roll that comes up
  lost is a call for help, shown on the map.
- **A rescue:** you answer a call by fighting that block instead of an open
  one. The block is one step riskier than its district alone. Your result
  counts for it, and the crew comes out whole.
- **A call nobody answers:** the block is lost and costs trust, as a block
  lost does now, and the crew sits the next wave out.

## Blocks: risk, prize, stakes

- **Risk** goes from 1 to 4: the district's pressure (1 threatened, 2 under
  attack), plus 1 for a rescue, plus 1 in the last wave (the boss). It also
  sets how hard the block's fight is made.
- **Prize:** each block draws one kind when it opens: prestige (★, the
  depot's money, `reputation` in the code), cores, salvage (a named weapon,
  free) or training (experience for one pilot). Its size goes by risk: worth
  5, 7.5, 10 or 15 ★. A block held clean pays all of it, one held with losses
  half, and a lost one nothing. The prize replaces today's pay by grade
  (`reward` in `apps/tactics/src/runs.ts`).
- **Stakes:** what happens if nobody takes it: trust lost (a call), or a
  district pressed one step nearer to overrun.
- **A block lost** costs trust and leaves its district as pressed as it was;
  one held with losses eases it to threatened (D-235). Before, any fight not
  held left it threatened, so losing a block under attack eased its district,
  and a fight lost did the city more good than none.

## What the simulation found

`tools/front-sim.mjs` plays operations on the real front rules, with the crews
as squads, and replaces every fight with a roll. Your squad holds a block
clean 40%, 60% or 80% of the time at risk 1 (10 points less for each step of
risk; of the rest, two thirds held with losses). It plays by one of five
policies:

- **city:** answer a call first, otherwise take the most pressed block.
- **greedy:** take the most prize it can expect.
- **chase:** take salvage wherever it's offered, otherwise play as city.
- **safe:** take the least risk, and never answer a call.
- **random:** take any option.

Tuned settings, 1,000 operations each, cities held (city policy), with a
block lost keeping its district's pressure (D-235):

| Cities | Crews | Trust | 40% squad | 60% | 80% | Calls an operation |
|---|---|---|---|---|---|---|
| Today, alone (any city of 5 or more districts) | 0 | 7 | 46% | 72% | 91% | |
| New York, San Francisco (9–10 districts) | 2 | 11 | 66% | 80% | 89% | 1.3 |
| Paris, Tokyo, Hong Kong, Kyoto (5 districts) | 1 | 8 | 62% | 78% | 92% | 0.8 |

What it showed:

- **Trust: 7, plus as much for each crew as there are crews (8 with one, 11
  with two).** Crews bring trust because they bring landings and threats.
  With +2 a crew (D-179's co-op rule), a city of 5 districts and one crew
  was held 81–97% of the time, too easy; with +1 a crew, New York with two
  crews was held 49–82%, too hard.
- **At least 5 districts in every city.** Kyoto, Hong Kong and Tokyo have 21
  to 25 boards, which `districtsOf` makes into 3 districts (12 boards each,
  never fewer than 3). With 3 districts and crews, the squad had about one
  block to choose from each wave, and every city was held, crews or not
  (today, alone, Kyoto is held 70%, 89% and 98% against 50%, 77% and 94% in
  the bigger cities, before D-235). With 5 (about 4 boards each), they play like Paris, and
  no city ran out of boards.
- **Answering calls is the main lever.** The safe policy, which never answers,
  holds about 24 points fewer cities than the city policy (56% against 80%
  for a 60% squad in New York).
- **Sizing prizes by risk alone gives no choice.** The most pressed block is
  also the riskiest, and so pays the most: the greedy policy played like the
  city policy, within 2 points of it in cities held and in prizes. The real
  trade-off comes from the kind: chasing salvage nearly doubled it (8.9 ★
  against 5.0 for a 60% squad in New York) for 6 points fewer cities held,
  and answered fewer calls (0.8 of 1.2 an operation, against 1.2 of 1.3). That's the tension the design wants,
  and nothing more is needed for it yet.
- **The pay stays about as it is.** About 19 ★ worth an operation for a 60%
  squad. Today's pay by grade comes to about 21 ★ for the same squad (worked
  out by hand from `reward`: 5 ★ and a core for a block held clean).
- **A crew lost for good never happens.** When it took two unanswered calls
  (the simulation's first version),
  0.0 to 0.1 crews were lost an operation, even for a squad that never
  answers. So a call that isn't answered puts its crew out for one wave, and
  that's all.
- **4 waves, not 6.** At 6 waves, New York was held 11% to 45% of the time
  with the same trust.
- **Crews flatten skill.** A weak squad holds more cities with crews (66%
  against 46%), and a strong one slightly fewer (89% against 91%): the crews'
  rolls weigh on every operation. That suits Standard; Mastery could give
  crews worse odds.

## What changes in the code

1. **The front** (`packages/tactics/src/front.ts`), built (D-234):
   - `districtsOf` makes at least 5 districts.
   - Each threat gets its risk and its prize when it opens.
   - Crews are named squads among the players. A crew turn, kept in the
     front so a room can run it too, claims and rolls their blocks and marks
     the calls.
   - A `rescue` message has the squad take a called block over, while its
     crew sits the wave out.
   - The trust a crew brings.
2. **Pay** (`apps/tactics/src/runs.ts`): a block pays its prize by grade, in
   place of `reward`. Salvage goes into the store, and training goes to a
   pilot.
3. **The overworld** (`apps/tactics/src/overworld.ts`): crews on the map, each
   block's risk, prize and stakes, calls marked, and the city's turn played
   back after a fight.
4. **The fight's making** (`apps/tactics/src/main.ts`): a block made harder by
   its risk rather than only by its wave.
5. **Later, multiplayer:** a person who joins a room takes a crew's seat.

## Still open

- **Few choices:** about 2.3 options a wave (open blocks and calls). Crews
  take the most pressed blocks first, so the squad gets what's left, and the
  calls. A third open block a wave would widen the choice; it wasn't
  simulated, and it would cost trust.
- **Prizes per kind:** what a salvage prize worth 15 ★ is (a better weapon,
  or one with its upgrades already powered?), and what training worth 10 ★
  is in experience.
- **Pressures and difficulty:** how the crews' odds and trust move with
  Steady, Mastery and the pressures (D-211).

## Running it

The simulation plays the front's own crews (`newFront` with `crews`).

    node tools/front-sim.mjs                                     # New York: 4 waves, 2 crews, trust 11
    node tools/front-sim.mjs --city paris-walk --runs 1000
    node tools/front-sim.mjs --city kyoto-walk --crews 0         # alone, as the game is today

Other options: `--runs`, `--waves`, `--trust` (before the crews' trust),
`--crew 0.75,0.55` (the crews' held odds, threatened and under attack),
`--per-crew` (districts a crew) and `--per` (boards a district).
