# Map survey: finding good boards across a city

Hold the Block fights on 8 × 8 boards cut from a real city. Until now each city
had a few hand-picked sites, and the game nudged a board round each one to find
the clearest (D-169). The map survey finds boards algorithmically: it scans a
whole city, scores every board position for how well it plays, how well it
reads and how much it looks like *that* city, splits the city into character
zones, and elects the best boards of each zone into a large pool of sites.

Status: phase 1, the survey tool, is built (D-174): `node tools/survey-sites.mjs`
writes a pool per city (see [Running it](#running-it) and
[First results](#first-results)). Simulation, rooftop maps and the game drawing
from the pool come after (see [Build order](#build-order)).

## What a good board is

- **Interesting:** cells with things to interact with: water to push invaders
  into, lawns and woods that burn, tall buildings that topple onto others, roofs
  close enough to leap between, high ground, chokepoints.
- **Readable:** little of the board hidden behind its own buildings from the
  side the fight starts on, and terraced: low in front, tall at the back. Little
  of the city in front of it has to be cut away to see it.
- **Iconic:** visually rich (many kinds of building and prop, varied roofs and
  colours), with the city's own character (its signature building types and
  props), and a landmark in view where there is one.

## What the data gives us

Per walking-level city (all at 10 m a world cell):

| City | Objects | Landmarks | Signature types and props |
|---|---|---|---|
| New York | 157k | 10 (One WTC, Woolworth, Brooklyn and Manhattan bridges, Empire State, Chrysler, Flatiron, Grand Central…) | brownstone, tenement, tower; 33k buildings before 1930 |
| Hong Kong | 24k | 4 (ICC, the Clock Tower, the Cultural Centre, the Peninsula) | tong lau, composite; neon signs, market stalls |
| Kyoto | 63k | 9 (Kiyomizu-dera, Yasaka Pagoda, Chion-in Sanmon, Kyoto Tower…) | machiya, temple, midrise; poles and wires; gabled roofs |
| Paris | 52k | 9 (Eiffel Tower, Notre-Dame, Arc de Triomphe, Palais Garnier…) | Haussmann, faubourg, HBM |
| San Francisco | 82k | 7 (Bay Bridge, Transamerica, Salesforce Tower, Coit Tower, Ferry Building…) | rowhouse; cypress and eucalyptus |
| Tokyo | 46k | 4 (Metropolitan Government Building, Docomo Yoyogi, Shibuya 109, Meiji Jingu torii) | kodate, zakkyo, mansion; poles and wires |

Each object has its group (typology), footprint, real height, year built, roof
shape and facade colour where the data has them. The ground has water, surface
(lawn, forest, scrub, sand…), road classes and elevation. The tactics package
already builds the fight's arena from a board (structures with hit points and
people, roofs, water, burnable cells).

## Pipeline

An offline Node tool (`tools/survey-sites.mjs`, loading the TypeScript through
Vite) runs per city and writes a reviewed JSON pool of sites. The game still
nudges each board within half its width at runtime (D-169).

1. **Raster.** The city read once at world-cell resolution: ground height, the
   building standing on each cell and its top, water, surface, trees. Objects
   are bucketed by where they stand, with their typology, height, year, roof
   and colour.
2. **Candidates.** The 8 × 8 board slid over the whole city on a 4-cell step,
   at both cell sizes (one and two world cells a board cell): about 90,000
   positions for New York. Each is turned to its buildings' angle, as its
   fight will be (see [Turned boards](#turned-boards)).
3. **Coarse pass** on every position, from the raster: an approximate arena
   (each board cell's majority building, roof, water, burnable ground), the hard
   gates, then every score below except front clearance.
4. **Fine pass** on each zone's best few: the real board and arena (as the game
   builds them), the hidden share from every cell's corners too and the exact
   front clearance, rescored.
5. **Proof pass** (phase 2): a puzzle generated on each finalist; boards where
   none comes are dropped.
6. **Election** per character zone, then naming (below).

### Gates

A position is dropped if it fails any of:

- at least 16 world cells from the world's edge (the view looks on past the
  board, and the world stops there);
- 5 to 14 buildings on the board;
- 30 to 70 % of its cells open ground (not a building, not water);
- at most 25 % water;
- its open ground one connected region (at least 85 % of it).

How much of it is hidden is not a gate but a score and a penalty that grow
with it (D-229).

### Scores

Each term is 0 to 1; the score is their weighted sum. The weights are a first
guess, to be fitted to ratings (see [Validation](#validation)).

**Readability (35 %)**

| Term | Weight | Measure |
|---|---|---|
| Hidden | 0.45 | The share of the board its own buildings hide from its clearest side, by degree (`occlusion`, D-229): 1 with none hidden, falling evenly to 0 at 30 %. The clearest side is the side the fight starts on. |
| Terraced | 0.30 | On that side, how far roof height rises from front to back: the rank correlation of each cell's stand height with its depth along the view, from −1 (tall in front) to 1. |
| Front clearance | 0.25 | How much of the city in front has to be cut away to see the board (D-168): the world cells, outside the board, whose buildings stand above the view rays from its cells, as a share of the board's area. None is 1; a board's worth is 0. A board opening onto a park, water or an avenue scores well, and its cut looks natural. Coarse pass: estimated from the raster; fine pass: exact. |

**How hidden, by degree** (D-229). A cell is hidden by the share of its view
rays that a building of the board's, not its own, stands above: rays from its
middle (and in the fine pass its four corners), at a unit's feet, waist,
shoulders and head (0.1 to 1.6 steps up), each marched toward the camera over
the raster's walls, rising as the fight's view does (three steps a world cell
across each way). A house before a cell that hides a unit's feet hides a
quarter or a half of it; a tower that hides all of the unit, the whole. The
board's share is the sum over its cells (on a rooftop, its roofs) over 64.
Buildings outside the board don't count: the fight cuts them to the ground
(D-168). Measured against the fight's own geometry (every ray over the objects'
real footprints and heights) on the 432 boards of the pool before: within 0.45 cells
for half of them, 1.6 for nine in ten.

**Hidden penalty.** Taken off the weighted sum, not one of the terms: a share
of the board hidden from the clearest side costs `0.5 × (share / 30 %)²`. It
starts with the first ray hidden and grows with the square, with no ceiling,
so each cell hidden costs more than the one before: 3 cells cost 0.012, 6
cells 0.049, 10 cells 0.14, 13 cells (20 %) 0.23, 19 cells 0.5. With the
Hidden term, a board a fifth hidden loses a third of a point and one 30 %
hidden two thirds: a soft wall where the gate stood. Its size is
`penalty.hidden` in `weights.json` (0.25 until D-229); the fit leaves it as it
is and takes it off the same way (D-177).

**Interactables (35 %)**

| Term | Weight | Measure |
|---|---|---|
| Water | 0.15 | Some water to push into (2 to 12 cells is 1), none or a lake 0. |
| Fire | 0.15 | Burnable cells (lawn, grass, scrub, woods, trees): 3 to 16 is 1. |
| Topples | 0.20 | Buildings tall enough to topple (two board cells or more) with another building or open ground in their fall: 2 or more is 1. |
| Leaps | 0.15 | Roof pairs a street apart within 6 m of each other: 3 or more is 1. |
| Height bands | 0.20 | How many of the four bands (to 6 m, to 15 m, to 40 m, taller) the buildings span: 1 band 0, 4 bands 1. |
| Chokepoints | 0.15 | Open cells whose loss would split the open ground, or with two open neighbours in a line: 3 or more is 1. |

**Character (30 %)**

| Term | Weight | Measure |
|---|---|---|
| Landmark | 0.30 | A registry landmark in the backdrop (behind the board as the clearest side sees it, within about 600 m and 25°) is 1; next to the board 0.8; on it 0.6 (it can be damaged); beyond 1 km, 0. |
| Signature | 0.30 | How much of the board is the city's own: each building and prop group weighted by how few of the six cities have it (inverse document frequency), averaged over the board's objects. Brownstones score in New York, machiya in Kyoto, neon in Hong Kong. |
| Richness | 0.25 | The variety of what stands there: the entropy of the object groups round the board, with roof shapes and facade colours, normalized per city. |
| Age and contrast | 0.15 | The share of buildings from before 1930, and a tall building among low ones (the tallest roof against the median). |

## Character zones

The pool should cover the whole city, one or more boards per recognisable kind
of place, not ten boards in its densest district. The city is tiled at 16 world
cells (160 m); each tile gets a vector: its share of each building group, its
water and park share, and whether it is nearly empty. A tile's few buildings
are noisy, so each is seen with its neighbours (its own vector counted twice,
its eight neighbours' once). Tiles grow into zones by similarity: from the tile
with the most buildings, neighbours join while their vector is close to the
zone's (cosine similarity 0.75), up to 16 tiles (about 640 m square). Zones of
a tile or two then join the neighbouring zone most like them, up to 20 tiles.
Without the smoothing, New York grew 1,011 zones, 694 of them single tiles;
with it, 192 zones of about 15 tiles.

**Fallback to a grid:** where the data can't tell places apart (fewer than
three building groups with a real share of the city, or a clustering that
comes out as one zone or as mostly single tiles), zones are a plain grid of
4 × 4 tiles.

## Election and naming

- In each zone, its best positions go to the fine pass; the best that still
  passes the gates is elected, and one more for every eight tiles of zone.
- No two elected boards closer than one and a half board widths.
- The pool is every zone's elected boards that score above a floor: hundreds of
  sites for New York, not ten.
- Each site keeps the side it scores best from, its score and each term, so the
  game and the gallery can show why it was picked.
- **Names:** the nearest landmark within about 300 m ("by the Flatiron
  Building"), else a hand-kept list of neighbourhood centres per city (the old
  hand-picked sites seed it), else the zone's typology ("brownstone blocks").

## Rooftop maps and chasms

Where a board splits into towers and the street, the survey also tries it as a
rooftop map (D-180): the roofs above a floor height are the playable cells, and
every cell below is a **chasm**.

**The rules** (`packages/tactics/src/combat.ts`). A rooftop arena
(`rooftop(arena, floor)`) keeps the structures whose roofs are all at the floor
or above; the rest are gone, and every cell is flagged `A_CHASM` (no water, nothing
to burn). A chasm is a cell flagged so where no structure stands:

- walkers can't enter it; flyers cross it;
- one pushed into it, lifted into it by the crane, or standing on a tower
  brought down falls in and is lost, as drowning is (a `fall`, then `down`);
- every walker leaps a gap one cell wide between roofs within 6 m of each
  other (on the ground only the wrecker, the pumper and the crawler do), else
  the crane and the brute would be stuck on their towers;
- an invader due to arrive on a roof that has fallen doesn't come;
- puzzles place the squad and invaders on the roofs.

**The floor** (`rooftopFloor`): the towers stand 15 m or more above the street,
three or more of them, their roofs 30 to 70 % of the board; of the floors that
do, the one with the widest gap below it. The survey looks for it on every
position, scores the rooftop arena beside the flat one and keeps the better.
On a rooftop the roofs are the open ground for the gates (three to fourteen
buildings, roofs joined by leaps as one region), only the roofs count as
hidden, and the water term is 1 (the chasm is everywhere to push into); the
fine pass finds the floor again on the real roofs. A rooftop site carries its
`floor` (steps) into the pool, `boards.json` and the game; it is named
"rooftops by" its landmark, "of" or "near" its place, or "tower rooftops".
Its fight is tried and simulated as its own (`play.json` keys it with `^floor`).

**Drawn and picked** (D-183). A rooftop board is a plane at its floor: the
glass's grid, marks, arrows and labels sit on each cell's `planeAt` (where one
stands, but a chasm at the floor), the camera frames the board there, and the
gallery's board outline does the same. Units stand where they stand; one that
falls in drops to the street below the plane. The pointer's pick sees only the
ground, through buildings, so a cell is found up the view ray from it: the first
cell whose drawn top it meets from the camera's side (a roof, the floor over a
chasm, else the ground). On the Chrysler rooftop board every cell's middle
picks itself or the taller roof in front of it (53 and 11 of 64; before, every
chasm cell and every roof picked another); on a flat board 58 of 64 pick
themselves where 52 did.

## Turned boards

A fight is played on its board turned to its buildings' angle, in a view
turned to match (D-205), so the survey scores each board that way too:

- **The angle** of every candidate, by the game's rule: `dominantAngle` over
  its square before the turn, to the whole degree; 0 where the buildings keep
  to no angle (coherence under 0.5) or to the grid (under 10°). The pool keeps
  it (`angle`), and `tools/survey-boards.mjs` takes it from there into
  `boards.json` (working it out itself only for a pool written before), so the
  game turns each board as it was scored.
- **The board** cut turned about its middle (`BoardSpec.angle`): the coarse
  pass reads the raster under its turned cells, the fine pass cuts the real
  board turned. Rooftop floors are found on the turned board.
- **Each side** is a diagonal of the board's frame (`toward`), its camera's ray
  that diagonal turned in the world: `cameraRay` of the view turned by −angle.
  The hidden cells and the clearest side, the cut in front, the landmark
  behind and the terracing (along the board's diagonal) all follow it, and the
  objects that count for character are those round the board in its frame.
  The hidden share's rays rise as the game's view does, three steps a cell
  across each way (D-229); the cut in front's two, as the survey always had it
  (the 2:1 view's).
- **Unturned boards score exactly as before:** with every angle held at 0 the
  survey's output is the same as before, every site, sample and term.
- **Fights tried turned:** `tools/survey-play.mjs` cuts each board at its
  pool's angle, and `play.json` keys a turned board with `@angle`, so a fight
  tried on it unturned isn't taken for its own.

Working out every candidate's angle costs most of the survey's time now: all
six cities take about two and a half minutes where they took 13 s.

First run turned (D-205): the survey 153 s, then 425 fights tried in 221 s
(the boards new to the pools, and every turned one, tried again at its
angle; 330 made a fight).

| City | Pool | In, out | Turned | Boards drawn from | Pool's mean score |
|---|---|---|---|---|---|
| New York | 192 → 187 | 121, 126 | 143 | 164 → 154 | 0.579 → 0.566 |
| San Francisco | 105 → 110 | 26, 21 | 22 | 80 → 80 | 0.589 → 0.589 |
| Paris | 68 → 64 | 41, 45 | 40 | 56 → 53 | 0.553 → 0.543 |
| Kyoto | 27 → 26 | 4, 5 | 2 | 25 → 24 | 0.608 → 0.601 |
| Tokyo | 26 → 28 | 18, 16 | 19 | 20 → 23 | 0.600 → 0.589 |
| Hong Kong | 21 → 25 | 13, 9 | 9 | 15 → 16 | 0.606 → 0.591 |

Boards kept and unturned score as they did. Boards kept and turned score a
little lower (New York's 26 by 0.074 on the mean, the most 0.34), mostly for
cells hidden: unturned, Manhattan's view looked about 16° off its avenues;
turned, it looks across the blocks at 45°. Of New York's 64 rated boards, 20
left the pool and none came in: 11 rated good fail a gate once turned (four
hide over 30 %, two have too few buildings, four have their open ground split,
one too much of it), and 9 rated fine lost the election. The angles
`tools/survey-boards.mjs` would work out itself agree with the survey's on
every site and sample.

## Simulation

Each board a fight is made on is played to its last round by four bots
(`apps/tactics/src/sim.ts`, D-181), so the measures aren't one strategy's
habits:

- **optimal**: the solver's line, the puzzle's turn for each round that holds
  the fight;
- **greedy**: each rig's best action alone (`greedyTurn`);
- **environmental**: the same, with the damage the city does to the invaders
  counted double;
- **random**: any action.

Measures per board, from the fights' event logs:

| Term | Weight | Measure |
|---|---|---|
| Variety | 0.3 | Kinds of the city's events in any bot's fight (drown, fall, bump, topple, crush, fire, an invader struck by its own side, douse): five or more is 1. Lifting an invader and blocking an arrival are the squad's, not counted. |
| Depth | 0.3 | How far greedy falls short of the optimal line (outcome scores, 500 apart is 1); 0 where greedy holds the fight too (too easy). |
| Room | 0.2 | Perfect first turns after which the fight can still be held: one is a pure puzzle (0.5), two to eight 1, falling to 0 at 64. |
| Environment | 0.2 | The share of the invaders' damage the city did in the optimal and environmental fights: a damage point straight after a rig's strike is the weapon's, any other (a bump, a fall, a crush, fire, water, their own side) the city's. |

The simulation's score is their weighted sum; a board's score in
`boards.json` is three quarters the survey's and a quarter the simulation's.
It runs with the fights tried (`tools/survey-play.mjs`), each board's measures
kept in `play.json` beside its outcome, and the gallery shows them.

First run, 496 boards with a fight (of 610, 298 s in ten processes): the
optimal line held every one and no other bot held any (the puzzles are made so
that greedy play loses). Simulation scores run from 0.47 to 0.79 (tenth to
ninetieth percentile); depth is high nearly everywhere (mean 0.91), so variety
(0.44) and the city's share of the damage (0.22) tell boards apart. Kinds
seen: bump on 355 boards, an invader struck by its own side 289, topple 167,
fall 140, fire 74, drown 29, crush 28. Reranked, each city's top ten kept
four (San Francisco) to nine (Hong Kong, Kyoto) of its boards.

## Validation

- **References:** the old hand-picked sites are known to be good; they should
  score in the top tenth of their zones.
- **Gallery:** a dev page shows each city's pool and calibration samples from
  above and from their starting side, with each term. Rating them (good, fine,
  bad) gives labels to fit the weights to, and checks that the ranking agrees.
  See [The gallery](#the-gallery).

## Output

`apps/tactics/survey/<world>.json`, one per city:

```json
{
  "world": "nyc-walk",
  "zoning": "character",
  "zones": 212,
  "sites": [
    {
      "x0": 39, "y0": 945, "cell": 2,
      "angle": 0,
      "toward": [-1, -1],
      "zone": 17,
      "name": "by the Woolworth Building",
      "score": 0.71,
      "terms": { "hidden": 0.9, "terraced": 0.62, "clearance": 0.8, "water": 0, "fire": 1, "...": 0 }
    }
  ]
}
```

## Running it

```
node tools/survey-sites.mjs                # every walking-level city, the whole pipeline
node tools/survey-sites.mjs nyc-walk       # one
node tools/survey-sites.mjs --step 8       # a coarser scan
node tools/survey-sites.mjs --no-play      # without trying fights on new boards
```

The worlds are read from `fixtures/`; the survey (`apps/tactics/src/survey.ts`)
and the packages it uses are loaded through Vite. It prints each city's top
sites, with their parts, and where the old hand-picked sites rank among every
position that passes the gates. Then it runs the rest of the pipeline (D-178):

1. **Election with the ratings.** A position rated good in the gallery that
   passes the gates is elected whatever its zone's quota, the floor or its
   neighbours; one rated bad never is.
2. **Fights tried** (`tools/survey-play.mjs`): a puzzle made on every site and
   sample as the game makes one (the first squad, three rounds, one invader
   then two arriving (D-208), six seconds and, when that comes to nothing,
   fifteen more on another seed, as the game retries),
   in ten processes. The outcome is kept by board in
   `apps/tactics/survey/play.json`, so only boards not tried before are tried
   (`--again` tries them all).
3. **The boards the game draws from** (`tools/survey-boards.mjs`):
   `apps/tactics/survey/boards.json`, each city's sites (name, zone, position,
   score) less those rated bad and those no fight came of, with the samples
   rated good; a site rated good scores 0.05 more. Run alone after rating, it
   applies new ratings without surveying again.

The whole loop: rate in the gallery, `node tools/survey-fit.mjs --write` when
the fit holds up held out, `node tools/survey-sites.mjs`.

## Drawing an operation's boards

An operation is the city's front (D-179, `packages/tactics/src/front.ts`):
the city's boards grouped into districts, and each wave's threats opened on
boards in the districts under most pressure. A district's board is drawn with
chance `e^((score − best) / 0.05)`, so one scoring 0.05 below the best left is
drawn a third as often; never one fought or given up on; the last wave's is
its district's best, a finale. When no fight can be made on a board (a new
seed, another squad), another in its district takes its place. The first
block's puzzle is looked for twelve seconds, the rest six (as the survey tried
them): the first is made on a cold worker, a few times slower than once warm,
and boards known to make fights came to nothing in six.

First run of the fights tried (275 s in ten processes, plus Tokyo's 30 s): a
fight came of 505 of the 610 sites and samples. Of the elected sites the game
draws from, the ones without a fight left out:

| City | Elected | No fight | Boards drawn from |
|---|---|---|---|
| New York | 202 | 34 | 168 |
| San Francisco | 103 | 17 | 86 |
| Paris | 66 | 11 | 55 |
| Kyoto | 25 | 2 | 23 |
| Tokyo | 24 | 5 | 19 |
| Hong Kong | 20 | 7 | 13 |

Re-run with escalating arrivals (D-208): 611 boards in 318 s, then the 159
without a fight tried again with the game's retry (241 s, 148 made one). The
boards drawn from: New York 154 → 185, San Francisco 80 → 108, Paris 53 → 62,
Hong Kong 16 → 25, Tokyo 23 → 28, Kyoto 24 → 24; two boards or fewer a city
left out for no fight. Nearly every board left out before had run out of its
six seconds, not of positions.

Seven of the 42 New York sites rated good make no fight. `?city=0&board=x0,y0,cell` plays one board: the gallery's
"play this board" link. The old search round each hand-picked place (D-169)
is gone; the places remain to name the boards by.

## First results

All six cities in about 11 s:

| City | Positions | Pass the gates | Zones | Sites | Old sites' rank |
|---|---|---|---|---|---|
| New York | 80,810 | 11,069 | 192 | 195 | SoHo top 1 %, the Financial District 18 %, Midtown 35 % |
| San Francisco | 39,458 | 8,125 | 101 | 113 | North Beach 4 %, Russian Hill 3 % |
| Paris | 20,166 | 2,360 | 55 | 65 | Le Marais 10 % |
| Tokyo | 10,248 | 1,464 | 29 | 20 | Harajuku 4 % |
| Kyoto | 9,622 | 1,129 | 28 | 24 | Pontochō top, Shijō-Kawaramachi 8 %, Gion 41 % |
| Hong Kong | 9,496 | 1,128 | 29 | 22 | Tsim Sha Tsui 1 %, Yau Ma Tei 12 %, Mong Kok 55 % |

The old sites mostly land in their city's top tenth; the exceptions (Midtown,
Mong Kok, Gion) are dense and tall, where much is hidden. Looked at in the city
view, New York's top site is a waterfront park with buildings rising behind it
(low in front, tall at the back); a brownstone square with towers behind
scores well on character. Generic towers and commercial blocks still win
overall where they read and play well: the character weights are the first
thing the gallery's ratings should tune.

## The gallery

```
pnpm --filter @pixelworlds/tactics-game exec vite --config gallery.config.ts
```

then <http://localhost:5301/survey.html> (the launch config `tactics-survey`
does the same). The game's own server keeps port 5300.

- **Cards:** the city's pool (best first), its calibration samples (about 40
  positions that pass the gates, spread evenly over the range of scores, not
  elected), or everything unrated. Each card is the board from above with a
  margin round it: the board outlined, and a marker at the corner the starting
  side's camera looks from.
- **The chosen one** in the city view from its starting side, turned to the
  board's angle as its fight's view is (the angle shown on the card and beside
  the position), the buildings in front cut away as the game cuts them (each
  site lists them: `cutObjects`), the board's grid on it; its score, each part
  and term with its weight, and the facts behind them. A turned board's card
  is drawn along it. Click the view to pan (WASD) and turn it (Q, E).
- **Rating:** `1` good, `2` fine, `3` bad (then on to the next); tags for why
  (great view, landmark, character, interesting terrain, good puzzle space,
  boring, too dense, too open, occluded, ugly cut, edge of data) and a note.
  `J`/`K` or the arrows step through, `N` jumps to the next unrated.
- **Kept** in `apps/tactics/survey/ratings.json`, by world and position, with
  the score and terms at the time of rating, so the weights can be fitted to
  them even after the survey changes.

## Fitting the weights

```
node tools/survey-fit.mjs            # how well the weights now and the fitted agree with the ratings
node tools/survey-fit.mjs --write    # and write the fitted ones
node tools/survey-sites.mjs          # then score the cities again
```

The weights live in `apps/tactics/survey/weights.json` (each set summing to
one), read by the survey. The fit looks for the weights that order every pair of
sites rated differently as rated (good above fine above bad): a pairwise
logistic loss over the terms, the weights kept non-negative and summing to one,
and pulled toward the weights now (`--pull`, default 0.3), so a few ratings
move them a little and many move them more. It reports the share of pairs the
weights now and the fitted ones order as rated, on all of them and held out
(fitted on four fifths of the sites, judged on the fifth left out), the weights
side by side, and for each tag given three times or more the terms that set its
sites apart (what "boring" sites lack, say: a hint for a missing term).

Checked on 277 synthetic ratings from a rater who cares most for character
(60 %), then readability (30 %) and topples (10 %): character rose from 0.30 to
0.47, interactables fell from 0.35 to 0.21 with topples taking most of theirs,
and the pairs held out ordered as rated went from 92 % to 98 %.

## Build order

1. **Survey tool:** raster, candidates, gates, scores, character zones,
   election, the JSON pool; a summary to read. *(done, D-174)*
2. **Gallery:** the dev page to review and rate the pool. *(done, D-175)*
3. **Fit the weights** to the ratings. *(the tool is done, D-176; it waits on
   more ratings: 64 of New York's, none bad, fit no better held out)*. The
   hidden penalty added by hand. *(D-177)*
4. **Simulation:** the bots and interaction measures, reranking the boards.
   *(done, D-181)*
5. **Rooftop maps:** chasm cells in the rules, the rooftop variant in the survey.
   *(done, D-180; the game builds a rooftop board's arena with `rooftop` in
   its fight making)*
6. **The game draws from the pool**, with the runs and loadouts. *(done,
   D-178: the pipeline above, and the draw)*
