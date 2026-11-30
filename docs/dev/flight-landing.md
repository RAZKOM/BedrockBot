# Flight landings: how it works

How a flight chooses where to come down near its goal, checks that choice on the way, prices a missed approach
against a go-around, finds the way down onto a landing with roofs, trees or a mountain round it, looks at hostile
mobs at the landing, and what happens at the touchdown and after a landing in water. The user guide is
[../flight.md](../flight.md); the other developer files are listed in [flight.md](flight.md). The decisions:
[0047](../decisions/0047-flight-landing-v3.md) (a landing with a confirmed walk, dry ground, overhangs, the
underwater recovery, the sneak), [0076](../decisions/0076-land-by-time.md) (land by time),
[0084](../decisions/0084-landing-over-what-stands-round-it.md) (the descent over what stands round a landing),
[0085](../decisions/0085-way-down-to-the-landing.md) (a landing under the sky with a way down) and
[0086](../decisions/0086-landing-looks-at-mobs.md) (hostile mobs at the landing). Their Measured and Open points
parts hold the numbers of the test servers and the Realm.

## Choosing a landing near a goal

A landing near a goal is one the bot can walk from (decision 0047). `findLanding` (skills/fly/landing.ts) does the
search; `landingFor` in commands-fly.ts calls it for `!fly`, `!goto` and `!come`.

### Candidates and probes

The columns around the goal (`flyLandSearch`, 48) are read from the live world model only (`floorsOf`: every floor of
a column between 36 under and 72 over the goal, its headroom, wet and hazard flags). A column the world cache alone
knows is never landed on. A candidate is a **sound** floor:

- dry: no water, lava, bubble column, kelp or seagrass within 3 over it;
- no hazard block: lava, cactus, magma, fire, portal, berry bush, powder snow, wither rose, dripstone, lily pad,
  scaffolding;
- all four neighbours with a floor within a block; a walk landing's cell must be level (three of four neighbours at
  its exact height), so a single cell between steps is a slot, not a landing.

Open cells have 20 free over the feet (`OPEN_SKY`; with `flyWayDown` on, open means the open sky: "Open sky is the
sky" below); **roof** cells at least `flyHeadroom` (4) and a corridor ("Landing under an overhang").

Candidates are tried by the lower bound of the walk: the straight distance, 3 per block of height, a roof cell's
penalty 4 + 2 per block under (since landing by time: the walk flood's steps and the price in seconds, below). Each
gets a probe plan (reach.ts `probePath`, 6000 nodes, 400 ms, no breaking or placing, to within 1.5 of the goal; at
most `flyLandProbes` (16) and 6 s in all, the tick yields between them). A probe that fails marks the cell's whole
plateau dead (one probe per roof, not one per cell). The search stops when the best found path is within max(2,
10 %) of every remaining lower bound.

### The answers of the search

| Answer | When | The flight |
|---|---|---|
| `goal` | the goal's own cell is a sound open floor | exact for `!fly <x y z>` (half 1), else the plateau around it as a walk landing |
| `cell` | a probe found a path from the cell | the cell's plateau (up to 240 cells) as a walk landing, `fly: landing 5 blocks from X (under the overhang), then walking` |
| `unknown` | under 85 % of the columns around the goal are loaded (or the goal's own column) | **hold**: circle high over the goal (the go-around height, a rocket when 6 under), search again every 40 ticks |
| `fallback` | loaded, but no probe found a path | the nearest dry ground (ranked: limited / no start < not probed < none; else the nearest `dryGround`), `fly: no landing spot near X with a walking path (...); landing on dry ground at x y z, then trying to walk` |

One log line per search names every probe and its result, for example `fly: landing for x y z: 1010 candidates (481
under a roof), 1 probes, 1 approach sims, 114 ms: <cell>/roof b240:path 5 -> <cell> under a roof (ceiling 22), in
from 240, 5 blocks of walk, 9 cells`.

### Re-checks in flight and the hold

In flight (`watchLanding`, tasks/process/fly.ts) the chosen cell is checked every 40 ticks until 6 blocks out
(`stillLandable`: still a dry floor with the headroom); a cell that fails is searched again (`fly: the landing cell
... is no longer landable (N blocks out): looking again`). A hold searches every 40 ticks from 160 blocks out and lands
on the nearest dry ground after `flyHoldS` (30 s) of holding (`fly: no landing near X after 30 s (...)`). Since
landing by time the hold's look answers from a partly loaded window ("Ranking the candidates by walk").

### Dry ground everywhere

The same wet rule is in `groundAt` (the emergency landing, `!land`, the descent picks) and the walk landing: a column
with liquid within 3 over its top is never ground. The sea floor is never a landing.

### Landing under an overhang

`corridorsOf`, `corridorLands`. From a roof cell, every 15 degrees: the cells of the feet .. feet + 3 on the line and
feet + 1 .. + 2 a block to each side must be free until a column open to the sky (no solid feet + 4 .. + 20) within
`flyOverhangDepth` (10) + 1 blocks, then 40 blocks out along a line rising 0.2 a block (unknown cells beyond 24 count
as free); the corridors are ranked by the depth under the roof, 45 degrees apart. With `flyWayDown` on a corridor ends
only under a column that is open to the top.

The first two candidates' best corridor is flown on the model (the ApproachPlanner on stepBody from 56 out / 12 up
and 40 out / 7 up at 1.05 blocks a tick): the cell is offered only when the simulated approach lands with a cost
under 30. The target carries the corridor's `bearing` and the roof height (`ceiling`): the brain flies to the
corridor's entry (64 out along the bearing) before it turns in, the descent circles are the ones tangent to the
corridor's line, the go-around flies out and back along it, and its height ignores the roof's own columns. Simulated
(fly-landing.test.ts, a replica of a mob farm: a 9 x 7 platform 70 up under a box that overhangs it): 3 of 3 seeds on
the platform, 0 go-arounds, 7 rockets.

### Walk landings

A landing that is only a stop on the way (`walk: true`, the cells of the plateau) scores the touchdown by
`touchdownCost`'s walk branch: 0.3 per block off the centre (a precision landing pays far more), the vertical speed
over 0.35 at 40, the horizontal over 0.5 at 25, the slide out of the cells (the predicted slide plus 0.8 for the
server) at 30 per block. The planner's go-around rule (`approachHopeless`) is unchanged, so a go-around comes only
when no touchdown of the profile lands on a safe cell. `!fly <x y z>` keeps the exact landing when the goal is
landable. Every go-around logs its reason: `flight: go-around 1: no landing plan for 16 ticks (best: short, cost 82,
1.0 from the centre) at 45 blocks out, -9 above, 0.83 blocks a tick, a walk landing of 9 cells`.

### `!fly` flies, then walks

`!fly <x y z> | <waypoint> | home | <player>` uses the same search, says the walk up front when known
(`flying to X (300 blocks, about 20 s, then walking 5 blocks; ...)`), and after the landing walks to the block (or
comes to the player) unless it landed on the goal itself: `walked to X`, or `fly: landed, but the walk to X failed (...)`.

## Landing by time

A walk landing is decided by its time: the walk it leaves against what a go-around costs and is likely to buy
(decision 0076). An exact landing (`!fly x y z`: no walk price on the target) keeps the go-arounds as before
(`flyGoArounds`, 4); so does a route landing.

```
the landing search (landing.ts findLanding), a goal that is no landing itself
  covered goal (a roof over its floor, or a rim): the candidates by the walk flood from the goal's floor (walkFlood)
  each candidate: the probe's walk; an open cell also its approach simulated from where the flight comes in (approachLands)
  -> the cell, its walk priced in seconds (walkS), and up to 3 alternatives (6 apart, each priced and simulated)
the approach (brain.ts), a missed approach (approachHopeless) to a walk landing:
  P (goAroundChance: the miss's kind, the miss before) x (the cheapest landing now - the target's walk)  >  a go-around's cost ?
     yes: the go-around (as before)
     no:  an alternative (the cruise and the approach start over for it), or the nearest safe ground (landNow)
  one line each: "landing price: land now on ... against a go-around (...): saves N s <= 7.3 s: landing now"
the hold (tasks/process/fly.ts watchLanding): a partly loaded window answers from its loaded part (`partial`);
  its cell is taken unless an unloaded column could still save more walk than the next look's wait (holdWorth)
```

| File | What |
|---|---|
| `bot/src/skills/fly/landprice.ts` | the price: `GOAROUND_S`, `GOAROUND_ROCKETS`, `ROCKET_S`, `GOAROUND_COST_S`, `WALK_S_PER_BLOCK`, `UNKNOWN_DETOUR`, `UNKNOWN_RISK_S`, `SINK_S_PER_BLOCK`, `GOAROUND_P`, `goAroundChance`, `walkSeconds`, `decideGoAround`, `holdWorth`; the walk by its path: `TICKS_PER_S`, `PATH_PACE`, `PATH_MIN_S_PER_BLOCK`, `WalkEstimate.ticks`, `WalkPrice`, `walkPriceOf`, `probeTicks` |
| `bot/src/skills/fly/landprobe.ts` | `landingProbe` (the probe with its ticks and a budget findLanding may raise), `landingProbeNav` |
| `bot/src/skills/fly/landing.ts` | `walkFlood`, `entryHeight`, `approachLands`, `approachBearings`, `APPROACH_SIMS`, `ALTERNATIVES`, `ALT_PROBES`, `ALT_APART`, `NO_APPROACH_NEAR`, `PARTIAL_MIN_SHARE`; `LandingOptions.partial`, `Unloaded`; `ProbeOutcome.ticks`, `ProbeBudget`, `LandingDeps.probe(from, budget)`, `LandingOptions.longProbe`, `LONG_PROBE`, `LONG_PROBE_MIN_MS`; `findLanding` with the flood, the approach check, the alternatives, the ranking in seconds, the long probes, `walkS` on the targets and the price notes |
| `bot/src/skills/fly/plan.ts` | `LandingTarget.walkS`, `walkKnown`, `alternatives`, `name`; `LandingTarget.walkBy` (which price a walk got) |
| `bot/src/skills/fly/brain.ts` | the priced miss in `approach` (`landingOffers`, `switchTarget`, `lastMiss`), `FlightStats.landingPrices` |
| `bot/src/skills/fly/controller.ts` | the controller's target follows the brain's switch; the report's `landingPrices` and the end line's `(N priced)` |
| `bot/src/tasks/process/fly.ts`, `bot/src/chat/commands-fly.ts` | `LandingHint.partial`, the hold's priced look in `watchLanding` (and it stops when the brain took an alternative); `landingFor` passes `partial` and probes with `landingProbe`; `LAND_PROBE_SURFACE` |
| `bot/scripts/land-probe-bench.ts` | the probes' bench on a private fixture of a real cave |

### The price of a go-around

The constants of `landprice.ts` and what they rest on:

| constant | value | source |
|---|---|---|
| `GOAROUND_S` | 6.2 s | the Realm's log over ten days: the median between two go-around decisions (91 pairs, mean 6.9, 2.8 to 13.5); 6.0 from the last one to the forced landing (31 flights) |
| `GOAROUND_ROCKETS` | 1.13 | the same flights: 152 go-around rockets over 135 go-arounds |
| `ROCKET_S` | 1 s | a judgement: rockets are plenty, time is what the owner asked about |
| `GOAROUND_COST_S` | 7.3 s | the sum |
| `GOAROUND_P` | landed / short / over 0.8, wall 0.19, none 0.05 | the Realm's first go-arounds: `wall` landed after 3 of 16, `none` 0 of 19 (5 % as a floor), `over` 1 of 1; an energy miss is what a go-around fixes (the e2e's go-arounds on bds-fly2 each landed next time) |
| `GOAROUND_P_REPEAT` | 0.02 | a go-around after one that failed the same way: 1 of 91 landed |
| `GOAROUND_P_OTHER` | x 0.5 | after one that failed another way: 0 of 19 |
| `GOAROUND_P_OVER` | 0.9 | a go-around flown over a landing's rim ("The go-around chance over a rim") |
| `WALK_S_PER_BLOCK` | 0.3 s | a walk without planned ticks: between the steady sprint (0.178, `sites.ts WALK_S_PER_BLOCK`) and the walk in a real cave (the navigator in a closed loop on the fixture, `caveWalker`: 81 steps of the flood in 741 ticks, 0.46 a step, partly swimming); a walk that digs (32 blocks in about 72 s on the replica) is no walking pace and is what the unknown walk's risk term stands for |
| `UNKNOWN_DETOUR`, `UNKNOWN_RISK_S` | 1.5, 15 s | an unconfirmed walk: the estimate (the flood's steps, else the straight distance plus 3 a block of height) times 1.5 plus 15 s for the risk it does not walk (hill-top landings over a cave) |
| `SINK_S_PER_BLOCK` | 0.29 s | the descent circle sinks 0.15 to 0.2 a tick (docs/dev/flight.md "Descent geometry"): the height over SPIRAL_ABOVE above an alternative's entry |
| `TICKS_PER_S`, `PATH_PACE` | 20, 1.07 | a walk confirmed by a probe: its planned ticks / 20 x 1.07 ("The walk priced by its path") |
| `PATH_MIN_S_PER_BLOCK` | 0.248 s | the probe's fastest pace: the stop rule's bound |

### Deciding at a missed approach

`decideGoAround`: with P the chance the next approach lands, go round when P x (the cheapest offer's walk and height -
the target's walk) > 7.3 s, else take that offer. Examples: 2 s of walk saved at P 0.8 is 1.6 s, no go-around. A `wall`
miss with the nearest safe ground 60 s of unknown walk away and the target's 14 s: 0.19 x 46 = 8.7 s, one go-around; a
second `wall` miss: 0.02 x 46 = 0.9 s, landing now. The offers are only the target's alternatives (confirmed,
simulated) and the forced landing's own `emergencyTarget` (dry, no hazard, level), so nothing less safe than before is
ever taken; the forced landing merely comes earlier. The forced landing's price (brain.ts, the nearest safe ground)
converts the target's walk back to blocks at 0.3 s a block, an approximation now that walks are priced by their path.

### Ranking the candidates by walk

- **The walk flood** (`walkFlood`, a covered goal only: its floor has a roof under OPEN_SKY over it, or a rim): breadth
  first over the ColumnView's floors (a solid with two free cells over it) from the goal's floor, a step to a
  4-neighbour at the same height, a block up (with 3 of room to jump), down by up to 3 (the column free that high),
  never a hazard floor; at most 20 000 floors within the candidate radius plus 8. The candidates go by the flood's
  steps (one the flood never reached: its estimate plus 64, behind all; with `flyWayDown` on, behind every one it
  reached), the stop rule's lower bound is the steps over the square root of 2 (a path cuts the corners). The line says
  where the flood first met open sky (the walk's entrance) and how far it is. On a real cave fixture the flood met
  10 143 floors in 61 ms on the test host.
- **The approach check** (`approachLands`): a probed open cell is landable only when the flight's planner lands on its
  cells (under CORRIDOR_COST) from APPROACH_DISTANCE out along the bearing from the body, a quarter round either way or
  the far side, at the height the flight comes in there: the approach entry, or 3 over the highest floor on that line
  (the go-around's height over a hill). The flare, and under `flyLandStyle auto` the brake too (a brake-only cell is
  planned `precise`). A cell that fails is logged `path N, no approach (kind cost)`, and the open cells within 3 of it
  (the same hollow) are not tried. At most 24 simulations a search (about 10 ms each); past them a cell is taken
  without one and the line says so (with `flyWayDown` on it is skipped instead).
- **The alternatives**: the cheapest landable cells beside the chosen one, 6 or more apart (from it and from each
  other), each with its own cells, walk price and approach; past the stop rule at most 2 more probes look for them
  (open cells only).
- **The fallback** (nothing confirmed) prefers, among the probes that ran out, the cell nearest by the flood, never one
  within 3 of a cell whose approach did not land while another is known; its walk is the flood's steps, priced as
  unknown.
- **The partial window** (`partial`, the hold's look only): with at least half of the window live, a confirmed cell on
  the loaded part is returned with `unloaded` (the live share and the least straight distance from the goal to an
  unloaded column). `holdWorth` prices the unloaded part's least walk at 0.3 s a block (not the path's 0.248), so the
  hold waits a little less than it could.

### The walk priced by its path

```
the probe (landprobe.ts landingProbe, over reach.ts probePath)
  -> found: the path's blocks and its planned ticks (landprice.ts probeTicks: the move costs without the surface preference
     of 6 ticks a node under a roof and the 30 of a drop deeper than a jump); planned without the surface preference
     (LAND_PROBE_SURFACE false: whether a walk exists does not depend on it)
the price (walkSeconds): confirmed with ticks: ticks / 20 x PATH_PACE (1.07); confirmed without: blocks x 0.3; unconfirmed: as above
the search (findLanding): the cells ranked by that price in seconds (the roof penalty at 0.3 a block); the stop rule's bound
  at the probe's fastest pace (PATH_MIN_S_PER_BLOCK 0.248 s a block); a covered goal's first LONG_PROBE.count (3) probes by
  the walk flood get 60 000 nodes / 1 500 ms, cut to the search's time left (6 s in all, as before)
the line: each probe `path 113 40.2 s` (`pace` / ` long` when so), the cell `113 blocks of walk (40.2 s by its path)`,
  `at 0.3 s a block` or, a fallback, `unconfirmed: N blocks x 1.5 + 15 s`
```

What the numbers rest on (`scripts/land-probe-bench.ts` on a private fixture of a real cave, decision 0076 "Measured"):

- **The probe's budget.** The first cells by the walk flood (on a hill by the cave's mouth, 25 over the goal, paths of
  113 to 119 blocks, every one a walk) need 41 067 to 41 826 nodes with the surface preference and 17 385 to 18 731
  without it; the default 6 000 nodes confirm none. 60 000 nodes for the first three is 3x the need; the whole search
  stays under a second offline. The other 13 probes still run out where the cells lie within 6 blocks of each other.
- **The pace** (`PATH_PACE`): the navigator in a closed loop on the fixture (`caveWalker`), eight walks of 11 to 129
  blocks between the cave's waypoints, one with 208 ticks of swimming: real over planned ticks 1.00, 1.00, 1.02, 1.03,
  1.10, 1.11, 1.13, 1.21, median 1.07. The price's error on those walks: 3 to 12 % (6 % on average) by the path, 0 to
  32 % (14 %) at 0.3 s a block (that pace priced the cave's walks 17 to 19 % short and the short dry ones up to 32 %
  long). The probe's ticks a block: 4.63 on the flat, 6.5 in a cave.
- **Not priced: the flown rest.** After a landing for a covered goal with `flyCave on` the rest is flown through the
  corridor's windows, not walked (on the replica 88 blocks in 10 to 29 s against about 40 s on foot). Pricing it would
  need the corridor's plan (the coarse layer's search and its windows' proofs) for every candidate, seconds each
  against the probe's 0.1 s; the cheaper way is one corridor plan from the walk flood's entrance and a flown share on
  the cells whose walk passes it.

### Log lines of a priced landing

- A missed approach that is priced: `landing price: land now on ... against a go-around (7.3 s with 1.13 rockets, P
  0.19 to land N s of walk from the goal): saves M s <= 7.3 s: landing now`, then `land now: ...`; a second miss of the
  same kind is never flown round again. The target's walk is named in seconds by its path.
- The landing line of a covered goal: `walk flood N floors (open sky 38 steps from the goal at ...)` and
  `M approach sims`; a cell whose approach does not land: `path 46, no approach (wall ...)`, and the next cell by walk is taken.
- The long probes say ` long`; a confirmed cell `-> <cell>, N blocks of walk (M s by its path)`, where an unconfirmed
  one said `none confirmed: dry ground at ... (about N s of walk)`; the probes after the long ones may still say
  `limited`.

## Coming down on the chosen landing

A flight that arrives high over a landing with roofs, fences or trees round it comes down onto the landing's floor,
not onto what stands round it (decision 0084). One setting, `flyLandOver` (default on). Where nothing stands under the
descent circle every flight is tick for tick what it was without it.

| File | What |
|---|---|
| `bot/src/skills/fly/plan.ts` | `spiralTops` (what stands under a descent circle and inside it), `spiralFloor` and `SPIRAL_CLEAR` (the height a circle is left at the latest), `discTop`; `LandingTarget.rimWithin`, `rimReach`, `RIM_OVER` and the rule in `touchdownCheck` (under the rim only over the landing's own cells); `LAND_SWITCH` (the probes' way to fly the descent as it was) |
| `bot/src/skills/fly/brain.ts` | `descend`: the circle's floor; `leftOver`: the landing flown as a floor under a rim; `whyOff`: the line of a flight that ends off its landing (`FlightEnd.why`); `BrainOptions.landOver` |
| `bot/src/skills/fly/ground.ts` | `standsOn` (a block's top as a place to stand, by its collision boxes), `perched` (a top no walk leads down from) |
| `bot/src/skills/fly/landing.ts` | `Floor.post`: a floor on a fence, a wall, a pane or a post is no landing cell (`CellBlock.boxes`) |
| `bot/src/chat/commands-fly.ts` | `groundAt`: the two rules of ground.ts for a place to come down on (the takeoff sites ask without them) |
| `bot/src/skills/fly/controller.ts`, `bot/src/tasks/process/fly.ts` | the end's line carries the why; `retargeted to ... (the same landing, flown in over what stands round it)`; the setting to the brain |
| `bot/src/skills/fly/glide.ts` | `simulateFlight`'s `airborne`: a flight taken up in the air (the probe) |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyLandOver` (default on) |
| `bot/scripts/land-site-probe.ts` | whole arrivals offline over a real place (the world cache's extract of it), from the cruise onto the landing the search chose; `--old` flies the descent as it was; `--way-down` with `flyWayDown` on |
| `bot/test/e2e/fly-yard.test.ts` | a yard between roofs and fence lines on the test server, come to from high over it (`FLY_YARD_OLD=1` switches the setting off) |

### Why flights stood on the roofs round it

On the Realm ten flights home of ten ended `landed_off` 8 to 12 blocks from the chosen landing's centre, 2 to 9 over
its floor on the roofs round it, with no line saying why (decision 0084). The code that put them there:

- `chooseDescent` takes a circle round the target when `spiralFit` finds one: the largest radius 6 to 24 whose columns
  out to the radius + 4 are lower than `below`, the height the circle begins at less 3. That is the exit height (the
  approach entry + 6, so 16 over the landing's floor) less 3: every column whose top is up to 12 over the floor counted
  as free, so roofs 5 to 12 over the floor stood under the circle.
- `descend` leaves a circle (a) heading at the target within 45 degrees and at least 28 blocks out, or (b) 10 under its
  exit height whatever the heading. On a circle round the target itself the body is its radius out, at most 24, and
  its heading is along the circle: (a) can never be met, so every such circle was flown to (b), 6 over the landing's
  floor.
- Between 13 and 6 over the floor nothing looked under the body: `steerClear` looks 20 ticks ahead along the look (a
  slow body, under 0.7 a tick, is not steered at all, and the circle is flown at 0.65).
- The server ends a glide the tick the body touches a block's top. The brain's first rule each tick is "standing after
  a glide: the flight is over"; the outcome of a flight that stands off its target with no reason set is `landed_off`,
  and no line was written. (`landNow('landed_off')`, the priced landing and "no go-around left", both write a line
  first.)
- `skyTop` (commands-fly.ts) is the highest block of a column that has a collision box, whatever its shape; the feet
  height the flight takes from it is that block's y + 1. A fence or a wall stands 0.5 over that, a lower slab 0.5 under
  it, a trapdoor 0.8 under it. The world cache's extract has four classes: a fence is a solid cell.
- The landing search (`landing.ts approachLands`) simulates the approach from 56 blocks out at the approach entry's height along
  four bearings; it does not ask how a flight that arrives high comes down.
- The final leg from the circle in to the centre was never planned from over the roofs: the approach began where the
  circle was left, 10 out and 6 over the floor, and there the flare's plans and the brake's were both `wall`.

### The floor of a descent circle

`spiralTops`, `spiralFloor`. When a circle is chosen the highest column under it is looked up (`ring`: the columns
within the berth of 4 either side of the radius) and the highest under or inside it (`top`). A circle is left at the
latest 3 over `ring` (`SPIRAL_CLEAR.over`), whatever the heading. 3: the body is 0.6 high and sinks up to 0.2 a tick,
and the tops are the model's (a fence stands 0.5 over its cell). The circle's tops are read once when the circle is
chosen, from the column lookups its fit has just made.

**Round the target, the way in more.** A circle round the target is left 3 + 2.5 + 0.26 x the radius over the higher
of `ring` and `top`: 2.5 for the quarter turn in, 0.26 a block for the glide in (0.17 a tick at 0.65 a tick). At radius
10 that is 8.1 over the highest column, at 24 it is 11.7. Only when `ring` is more than 2 over the landing's floor
(`SPIRAL_CLEAR.rim`); else (open ground, or a fence on it) the circle and the landing are flown as they were.
`spiralFit` itself is unchanged. The S-turns (no circle fits anywhere) still have only the path check under them; they
end 66 blocks out at the exit height.

### In over what stands round the landing

`leftOver`. The target gets `rim`, the feet height of the highest column under or inside the circle, and with it the
rules a shaft's floor and a pit's have (`entryTop`, docs/dev/flight.md "Manoeuvres" and the cave
entry): the landing family is the brake / elevator's alone, a go-around's height and way back in are measured from the
rim. The brake comes in over what stands round the landing, stops over its centre and goes straight down. One line:
`flight: descent circle r10 left 20 over the landing's floor: what stands under it reaches 12 over that floor: in over
that (the brake over the landing's centre), then straight down onto the floor`, and the controller's
`flight: retargeted to ... (the same landing, flown in over what stands round it)`. Such a flight ends
`flight: landed at ..., 0.0x from the centre` at the landing's own height, `touchdown vy` between -0.15 and -0.34 and
`h` under 0.05, with `landing brake (N ticks braked / station-kept)`, N about 60 to 90 (46 to 52 on the Realm).

A forced landing is the same code (the circle over the emergency target, `leftOver` for it).

The landing's centre is the search's cell: the one with the shortest walk, often at the edge of its floor nearest the
goal. The elevator comes down there; a centre in the middle of the cells would leave more room (not done). A flight
that arrives low (within 12 of the approach entry's height) comes straight in as before, by the approach the search
simulated, its plans checked against the cell model alone. `flyLandStyle flare` has none of this.

### Under the rim only over the landing's own cells

`rimWithin`, `rimReach`, `RIM_OVER`. The brake's planner takes the cheapest plan the cell model allows, and time is
its cost: left to itself it comes in on a slant that passes roofs and fences at its berth of 0.4. A plan that is under
the rim + 1.5 farther from the centre than the landing's own cells reach (the distance to the nearest column that is no
cell of it, less 0.3; 0.8 at least; an exact landing: its half width less 0.3) is a wall to it. So the body crosses
everything 1.5 over the highest of it and sinks only over its own floor.

### The nearest safe ground

`ground.ts`; `groundAt` in commands-fly.ts: the forced landings, the priced "land now", the search's last resort. Two
rules (with `flyLandOver` on):

- **What stands on it is a floor** (`standsOn`): the top block's collision boxes end no higher than its cell and their
  top face is at least half a block wide both ways (not a fence, a wall, a gate, a pane, bars, a post; a cube, a slab,
  stairs and a trapdoor are floors).
- **No perch** (`perched`): where a dry floor lies more than 3 under the top within 8 blocks, a flood over the column
  tops (a block up or up to 3 down a step, 12 blocks each way) must reach a column within 3 of that floor. A roof, a
  wall's top and a pillar are perches; a hillside and terraces of 3 are not; a platform over the sea is not (no floor
  in reach). The rule looks 8 blocks: a top in the middle of a roof 20 wide has no lower floor in reach and is still
  ground to a forced landing.

The takeoff sites ask for ground without the two rules (a ledge is a good place to fly from). The landing search's
cells get the first rule (`Floor.post`: a floor on a fence is a way for the walk and no cell), whatever the setting
says.

### The end says why

`whyOff`. A `landed_off` that no rule called for ends its line with where and why, for example `; the glide ended in
the descent circle (r10 round the landing, flown down to 6 over the floor) 0.5 over the model's top of its column (a
fence, a wall or a slab on it, or a block the model does not have), 10.2 from the landing's centre, 5.5 over its floor:
the model's highest column under the circle is 12 over the floor and the circle needed this one 3 or more under the
body`. In the approach it names the family and its last plan (`the glide ended in the approach (flare, its last plan:
wall) ...`). `0.5 over the model's top` or `under the model's top` means a block the column tops do not describe (a
fence, a slab, an eave): the column tops are the model's, and a block the live model does not have is flown into as
before.

### The setting `flyLandOver`

Default on. Off: the circle, the landing and the nearest safe ground as before (the circle down to 6 over the landing
whatever stands there). `flyLandStyle flare` turns the circle's part off too. Ground more than 2 over a landing's floor
under its circle (a slope) is "what stands under it" as well, so most landings on a slope that are come to from high are
the brake's. The cost: the brake's planner runs for the last 60 to 90 ticks of every such landing, about 0.29 ms a
tick on average on the test host (0.06 before) and 35 ms at the longest (a planner's first tick), against a game tick
of 50 ms.

## The way down to the landing

A landing lies under the open sky, or at the end of a corridor from the side, and has a simulated way down to it; a
covered goal's landing is looked for where its walk comes out under the sky (decision 0085). One setting, `flyWayDown`
(default off). With it off every flight is tick for tick what it was, except the line of a landing given up.

```
the landing search (landing.ts findLanding), with flyWayDown on
  open sky is the sky         a floor is `open` only with nothing over it to the top of its column (ColumnView.sky);
                              a floor under a roof, however high, is an overhang cell: a corridor from the side that
                              ends under the sky, or no landing
  a covered goal              the walk flood goes on to where the walk comes out under the sky (walkFloodFar: 128
                              blocks each way, 24 steps past the first open floor); the landing cells there are
                              candidates however far from the goal
  every cell simulated        something stands round it (plan.ts landingRim): in over that and straight down
                              (overLands), priced with the seconds straight down; open ground: the approach along
                              four bearings; a cell the simulations did not reach is skipped, never taken
the flight (brain.ts), with flyWayDown on
  the rim from the start      within 136 blocks, once the columns within 14 of the landing are known: the highest
                              that stands more than 2 over its floor is the landing's rim (lookRim): the glide line,
                              the circle and a go-around over it, the brake in over it, the elevator down
  the circle                  round a landing with a rim: radius 10 at the widest, left where the way in begins
                              (wayIn: the rim + 3 + 2.5 + 0.26 a block of radius); any circle round the landing:
                              flown down steeply while more than 12 over the height it is left at
  a missed approach           best plan `wall` or `none`, no rim yet: the columns out to that wall are the rim; in
                              at once when high enough, else the go-around, priced at its own chance (0.9)
whatever the setting
  a landing given up          `land now: ...; the landing lies under a roof 22 over its floor, the ground over it
                              reaches 68 over that floor: no flight comes down onto it`
```

| File | What |
|---|---|
| `bot/src/skills/fly/landing.ts` | `ColumnView.sky` and `solidOver` (a ceiling to the top of the column), `corridorsOf`'s end under the sky, `walkFloodFar` and `FLOOD_FAR` (the flood out to the mouth, in slices), `overLands` (the way in over a rim, simulated), `viewTops`, `APPROACH_SIMS_SKY`, `ELEVATOR_S_PER_BLOCK`; `LandingOptions.sky`, `LandingDeps.skyTop` and `maxY`; in `findLanding`: the far candidates, the rank of a cell the flood did not reach, the simulation by the rim, no cell unsimulated, the price with the way down |
| `bot/src/skills/fly/plan.ts` | `landingRim` and `OVER` (reach 14, over 2, at most 48, the miss's reach 44, the circle 10), `wayIn` |
| `bot/src/skills/fly/brain.ts` | `lookRim` (the rim from the start, and at a missed approach), the circle of a landing with a given rim in `chooseDescent` and its steep part in `descend` (`RIM_CIRCLE`), `whyNoWay` and `FlightEnd.why` for a landing given up; `BrainOptions.wayDown`, `FlightStats.rims` |
| `bot/src/skills/fly/landprice.ts` | `GOAROUND_P_OVER`, `GoAroundQuestion.chance` |
| `bot/src/world/chunks.ts` | `ChunkStore.topY`: the highest y of a column that may hold a block (where the look for a roof ends) |
| `bot/src/chat/commands-fly.ts`, `bot/src/tasks/process/fly.ts` | the setting to the search (`sky`, the flight's column tops, `maxY`) and to the brain; the landing's cell is still re-checked after the brain gave it a rim |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyWayDown` (default off) |
| `bot/scripts/land-flank-probe.ts` | whole arrivals offline over a real place: the search run with the navigator's own probe from where the body is, the flight from the cruise through the hold onto the search's landing; `--down` with the setting on |
| `bot/scripts/land-rise-probe.ts` | the open-ground landings built on the flat ground (a wood, a ridge, a bank, a tower), flown whole with the setting off and on |
| `bot/scripts/land-search-bench.ts` | what the search, the rim's look and a flight's ticks cost, on made-up worlds, for any machine |
| `bot/test/e2e/fly-flank.test.ts` | a goal under a stepped hill with a cavern beside it, on the test server; `FLY_WAY_DOWN=1` (`fly-truth.ts`) flies any flight suite with the setting on |

### Why flights to cave goals came down on the mountain

On the Realm flights to goals deep in a cave under a mountain came down on the mountain's top 65 to 70 blocks over the
chosen landing, by the priced `land now`, and walked 85 to 180 s (decision 0085). The landings the search had chosen
were floors of caverns: 1 to 19 cells under a roof 21 or 22 over the floor with the ground over that up to 41 to 74
over it, or under a roof 4 over the floor with the ground up to 38. No flight comes down onto them. The code:

- `ColumnView.kindOf` calls a floor `open` when its first solid block is more than `OPEN_SKY` (20) over it, so a cavern
  with a roof 21 over its floor was "open sky". The walk flood's entrance (`open sky 39 steps from the goal`) and the
  end of an overhang's corridor (`corridorsOf`) used the same 20.
- `approachLands` simulates the flight's own planners from 56 blocks out along four bearings, and from over the
  mountain every plan met the roof or the rock: `no approach (wall 200)`. 200 is the planner's cost of a `wall`
  touchdown at no speed (`plan.ts touchdownCost`: 200 + 30 a block a tick + 2 a block under the floor): the brake's
  elevator, stopped over the landing's centre, sinks into the roof. 208 and 209 are the flare's, still moving.
- A cell that fails costs eight simulations (four bearings, the flare and the brake); `APPROACH_SIMS` is 24, so after
  three cells a cell was taken without one (`N approaches not simulated: budget`). The last resort (`none confirmed:
  dry ground at ...`) took its cell from the same `open` cells.
- The brain's part followed from the place. The hold is flown 7 over the highest column within 30 blocks of the goal:
  over the mountain. Retargeted, no descent circle fits, so the descent is S-turns, and S-turns end at once within 66
  blocks of the landing: the approach began 60 to 120 over a floor 45 blocks away. The flare's simulation runs 240
  ticks and the brake's 400: neither comes down that far (`none`). A go-around climbs to 7 over the highest column
  within 30 blocks and comes back there. `GOAROUND_P`'s 0.19 and 0.05 were measured on such flights.
- The real way in is farther than the search looked: where the walk from each of the ten goals first comes out under
  the sky is 50 to 143 steps, 36 to 100 blocks from the goal in the plane, 2 under to 50 over it; 2 of ten inside the
  candidate window of 48.

Short flights over open ground ended the same way for another reason: no circle fitted round the landing (that takes
something 13 or more over its floor within 10 blocks), the circle beside the approach line was left 10 to 26 over the
floor, and its plans along the ground met what stands between (`flare wall`). With only the search corrected and the
flight as before, the brake's dive from 60 to 80 over a landing with trees or a slope beside it passed a column inside
the landing's own near zone (where the planner's berth is 0.1) at 1.35 to 1.55 a tick and hurt 4 flights of 120: hence
the rim.

### Open sky is the sky

`ColumnView.sky`, `solidOver`. A floor's ceiling is looked for beyond the search's window, to the top of its column,
and a floor with any ceiling is an overhang cell or nothing. The goal itself counts as a landing only under the sky; a
goal under a high roof is a covered goal, and its landing is looked for by the walk. A corridor in under a roof ends
under a column that is open to the top. The look up a column ends at the highest y that may hold a block
(`world/chunks.ts topY`: the top of the column's highest section that is not air): the live model answers "air" for
every cell over a loaded column, so the look would be up to 250 reads for every column of the window with an open
floor (on the bench's flat world the search took 650 ms with the look unbounded, 190 with the bound).

### A covered goal's landing is where its walk comes out

`walkFloodFar`, `FLOOD_FAR`. The flood from the goal goes on to 128 blocks each way and 60 000 floors, in slices of
2 500 with the event loop let in between, and stops 24 steps past the first floor under the sky. The landing cells it
meets outside the window (sound, level, under the sky; 64 at the most) are candidates, ranked by their steps like the
window's own. A candidate the flood did not reach ranks behind every one it did (its walk is longer than any the flood
saw, if it walks at all); before, such a cell ranked by its straight distance plus 64, which put a mountain's top
before a mouth 110 steps out. The line says `walk flood N floors (open sky 31 steps from the goal at ..., 50 cells
there beyond the window)`.

The far flood reads the live model: a mouth whose columns have not loaded when the landing is looked for is not found,
and the search answers from what it has (a cell on the mountain, or nothing yet and the hold goes on to `flyHoldS`).
`candidatesNear` still scans the whole window for a covered goal whose landing the flood finds outside it.

### Every cell simulated by the way it is flown

`overLands`, `APPROACH_SIMS_SKY` 48. A cell with a rim (below): the brake's planner from a circle of radius 10 round it,
at the height that circle is left at, from up to four sides, the cell under its rim. Open ground: the approach along
four bearings, as before. A cell the budget did not reach is skipped and the line says `not simulated (budget)`. The
price of a cell with a rim gets 0.25 s for every block of it (`ELEVATOR_S_PER_BLOCK`; the elevator sinks 0.15 to 0.3 a
tick), so a cell 10 blocks farther out with half the rim wins, and a cell whose walk and way down together cannot beat
the best so far is not probed. A priced cell reads `path 31 7.7 s long, in over what stands round it (7.0 s down)`.

### The rim of a landing

`plan.ts landingRim`, `OVER`. The highest column within 14 blocks of a landing's centre, when it stands more than 2
over the floor (2: open ground and a fence on it are flown as they were, the rule of "The floor of a descent circle")
and no more than 48 (the deepest elevator flown is 46, a pit's; 48 blocks are 8 to 16 s). 14: a circle of radius 10
and its berth of 4. A top over the landing's own centre is a roof, not a rim. A column that is not known: not yet. A
landing at the foot of a cliff over 48 has no rim and is flown as before, by an approach along the ground from where
the body is; a descent circle placed on the side the search's simulation landed from is not built.

### The rim given from the start

`brain.ts lookRim`. From 136 blocks out, every 4 ticks until the columns are known, for a landing that is no
corridor's, no route's and no entry's and has no rim of its own. From then on the landing is flown as a floor under a
rim ("In over what stands round the landing"): the glide line, the circle and a go-around over the rim, the brake in
over it and the elevator down, under the rim only over the landing's own cells. One line:
`flight: way down: what stands within 14 blocks of the landing reaches 25 over its floor: in over that (the brake over the landing's centre), then straight down onto the floor; 77 over the floor now, 122 out`,
and the controller's `retargeted to ... (the same landing, flown in over what stands round it)`. Without it the rim
came only after a circle that fitted low round the landing had been left over a roof; where none fitted, the approach was flown along the ground from wherever the body
was. A landing that is come to low (a short flight between trees) gets its rim as well: it climbs over what stands
round it (a top-up, or a go-around when the approach has begun) and comes down by the elevator, where a flare along the
ground may have landed sooner (not measured against that flare). The brain reads the columns within 14 blocks once (615
column tops): 42 ms on the test host as the live bot runs.

### The circle of a landing with a rim

`OVER.circle`, `wayIn`. Radius 10 at the widest (the circle the search simulated the way in from), and left no lower
than the rim + 3 + 2.5 + 0.26 a block of radius (8.1 over the rim at radius 10). The circle's own low end, 6 over the
rim, is too low for the way in from a wide circle: left there at radius 24 the brake's plan met the rim's plane 14
blocks before the centre and every flight went round once (12 of 12 to one goal, offline).

### Steep descent on a circle round the landing

`RIM_CIRCLE`, with or without a rim. More than 12 over the height the circle is left at the latest the look is 25
down, level again over 1.2 a tick (the look's fall is 0.275 a tick against 0.16 at pitch 8); the last 12 blocks as
every circle, so that it is left at the circle's own speed. After a hold over a goal under a mountain the landing is
60 to 100 below, and the circle at its own pitch takes 20 to 30 s for that. Every column under the circle is lower
than where it ends (the fit's rule), so the body is over all of them the whole steep part. Not the circles beside the
approach line: they are left at a point, heading in.

### A missed approach with no rim

`lookRim` with the miss's reach. Best plan `wall` or `none`: the columns out to that wall and 4 more, 14 at the least
and 44 at the most, are read for a rim. With one, a body at least 1 over what the brake needs on its way in (the rim,
1.5, and 0.12 a block still to fly) comes in at once (through the circle when it is more than 12 over the entry); else
the go-around is flown, over the rim, and its chance in the price is `GOAROUND_P_OVER`.

### The go-around chance over a rim

`GOAROUND_P_OVER` 0.9. `GOAROUND_P` was measured on go-arounds that came back along the ground into what the first
approach had met. Offline, with the circle still left at its own low end, 14 flights missed over a given rim, were
priced `P 0.90 ... going round` and went round: 14 of 14 landed on the landing they went round for. On the Realm 2 of
2 (both after a mob's hit in the elevator) landed after the go-around.

### A landing given up says why

`whyNoWay`, whatever the setting. After `land now: the nearest safe ground ...` and `no go-around left ...`, and on the
`flight: ended (landed_off)` line: `the landing lies under a roof 22 over its floor, the ground over it reaches 68 over
that floor: no flight comes down onto it (a landing needs the open sky over it, or a way in from the side)`, or `what
stands within 14 blocks of the landing reaches 60 over its floor: the way straight down onto it would be that long (48
at the most)`.

### The setting `flyWayDown`

Default off. Off: the search and every flight as before, and the last part's line. On: everything in this part. The
search does less on made-up worlds (the far flood stops 24 steps past the mouth where the old flood filled its window,
and a cell with a rim costs one to four simulations where a refused cell cost eight) and more on a real cave (the walks
from a mouth are 76 to 167 blocks and all 16 probes run); on the Realm a look took 0.6 to 3.0 s, absorbed by the hold.
An exact `!fly <x y z>` to a goal under a roof asks the route planner first (docs/flight.md "Obstacle course (Track
F4a)"), which can take the search's whole 6 s so that no probe runs and the landing is the last resort's; `!goto` and
`!test goto` do not ask it.

## Hostile mobs at the landing

A flight's last seconds are the ones in which the body cannot defend itself: the brake and the elevator hold it nearly
still over one cell for 2 to 8 s, the mob guard is paused under the flight, and a body that sinks a fifth of a block a
tick cannot step aside. With `flyLandMobs` on the landing search, the trip and the brain look at the hostiles, and the
reflex strikes while the body comes down (decision 0086). With it off, and with it on where nothing hostile is known
near the landing, every flight is tick for tick what it was.

```
what the flight knows (the world's entity tracker and the mob tracker: nothing is paused under a flight)
  which                       every entity the server sends: its type, where its feet are as of its last move, a
                              creeper's lit fuse (`ignited`), whether it targets the bot (`target_eid`), its death
  how far out                 the server sends entities of the chunks it simulates round the body: hostiles at a
                              landing were first known 61.7 to 79.3 blocks out (level), mostly 62 to 64: four chunks
  how fresh                   a mob that stands sends nothing and is where it was; one that walks is moved a few
                              times a second; one out of range is removed
the landing search (landing.ts findLanding), with flyLandMobs on and a hostile known within 48 + flyLandSearch
  a creeper within 12         of a cell (feet to feet, in 3D): no landing. Its blast range is 7; it walks 5 blocks
                              in the 2.5 s the shortest elevator takes
  a creeper within 16         it follows a player it sees that far: the cell costs 10 s, running out at 24
  a melee mob                 on the cell: 6 s, running out 10 blocks off; an archer or a witch within 8: 4 s,
                              running out at 16; on another level (8 blocks over or under): nothing; flying mobs:
                              nothing (they are tied to no cell); the sum is capped at 20 s
  the order                   a priced cell is looked at as late as a cell that many seconds of walk farther out
  the goal itself             gives way to the cells round it when it is refused or costs 5 s or more
the flight on its way (tasks/process/fly.ts watchLanding)
  every 10 ticks              the chosen cell is asked again: a creeper within 12 of it, or (twice a flight at the
                              most) hostiles that cost 5 s or more: the landing is searched again and the flight
                              retargeted (possible until the approach is 15 blocks from the cell)
the last seconds (brain.ts mobLook: every tick of the approach, the brake and the elevator)
  a creeper within 7          of where the feet will come down, now or by the touchdown at the pace it has closed
                              over the last 5 ticks: the landing is moved to ground clear of every creeper known (an
                              alternative of the search 20 blocks from them, else the nearest safe ground 20, else
                              12 from them, within 40) and the body goes round to it on a rocket; twice a flight at
                              the most
  under 1.5 over the floor    it lands (a rocket from there is flown into the ground); the guard has the creeper
  a forced landing            (`!land`, the elytra's wear): its ground is chosen 12 from every creeper, and moved
                              while the glide still reaches clear ground; no rocket is spent on it
  other hostiles              move no landing: they are struck
the hand (tasks/pve.ts, skills/combat/reflex.ts)
  the reflex under a flight   strikes while the body is within 8 blocks over its landing and no faster than 0.35 a
                              tick (the brake's station keeping, the elevator), and through the 10 ticks the flight
                              holds the body after the touchdown; from 5.5 (eye to box) instead of 3.9; with a blade
                              in the hotbar the blade is in the hand for those seconds
```

| File | What |
|---|---|
| `bot/src/skills/fly/landmobs.ts` | the rules, pure: `landMobsNear` (the hostiles near a place from the entity tracker and the mob tracker), `cellPrice` / `cellRefusal` (a cell against them), `touchdownThreat` (the creeper that will be in its blast range at the touchdown), `clearGround` / `clearOfCreepers`, `LAND_MOBS` (the numbers) |
| `bot/src/skills/fly/landing.ts` | `LandingDeps.mobs`: a refused cell is no candidate, a priced one ranks later and looks later; the goal's own cell gives way |
| `bot/src/skills/fly/brain.ts` | `BrainOptions.landMobs`, `mobLook` (the look in the approach and the elevator), `clearLanding`, the forced landing's ground clear of creepers (`emergencyTarget`); `FlightStats.mobRounds`, `mobNotes` |
| `bot/src/skills/fly/controller.ts` | `touchingDown` (`STRIKE_ABOVE` 8, `STRIKE_SPEED` 0.35, the settle); the report's `mobRounds` and the `landed` line |
| `bot/src/tasks/process/fly.ts` | `FlyDeps.mobs`; the chosen cell asked every 10 ticks (`MOB_LOOK_EVERY`), the brain given the look |
| `bot/src/tasks/pve.ts`, `bot/src/skills/combat/reflex.ts` | `PveController.flightStrike` and `FLIGHT_STRIKE_REACH` (5.5): the reflex under a flight; `ReflexDeps.reach` |
| `bot/src/chat/commands-fly.ts` | the hostiles to the search, the trip and the brain; the blade into the hand while the body comes down |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyLandMobs` (default off) |
| `bot/test/unit/skills/fly-mobs-sim.ts` | scripted hostiles that follow the server's measured rules (what they are is in its header); `M3_BENCH=1` prints the offline table, `M3_TIMING=1` the look's cost |
| `bot/test/e2e/gaunt-landmobs.test.ts` | the landings with mobs on a mob test server (`FLY_LAND_MOBS=1` flies the flight suites with the setting on) |

### What the trip and the brain say

- The search's line ends with what was known (`hostiles known round it: 2 creepers (nearest 62), 2 melee, 2
  shooting`) and names what a cell cost (`hostiles 1.7 s (a creeper 23 off)`, `320 cells refused for a creeper`).
- The trip's late look: `fly: the landing cell ... has a creeper 0 off (60 blocks out, cruise): looking again`, or
  `hostiles that cost 6 s (1 melee)`.
- The brain's round: `flight: landing look: a creeper 4.0 from the touchdown, the body 12.0 over the floor: the landing
  moved to ... (16 blocks on, clear of every creeper known), going round to it (round 1)`; too low: `landing look: ...:
  too low to go round, landing (the guard has it at the touchdown)`; no rocket left: the landing as planned, with a
  line. The `flight: landed` line counts the rounds.

The cost: every tick of the approach the hostiles near the landing are read and the creepers among them checked (64.3
microseconds with 200 entities tracked, 202.2 with 800, on the test host under the live bot's CPU policy); with no
hostile near it ends there. A cell's price is 3.78 microseconds; a search with hostiles probes cells where it would
take the goal at once (157 to 165 ms on the test server).

### Why these rules

- **Away from a creeper, not at it.** A glide cannot hover: the elevator sinks 0.149 a tick at the least, so a body
  cannot wait a few blocks up for a creeper to leave. A strike does not keep a creeper off (a fist from 3.9: 2 strikes,
  lit, 4.1 damage, docs/dev/pve.md "Server rules"), and a body within 3 blocks lights the fuse; a fuse burns 31 ticks from
  where it lights (docs/dev/pve.md "Creepers"). What is left is distance. On the ground a creeper is the guard's (25 duels
  of 25 without damage, docs/pve.md); what must not happen is a body in its blast range while the flight holds it. The
  flight holds the body for 10 ticks after the touchdown (`SETTLE_TICKS`: the server may still lift it), and the
  guard has it only after that.
- **12 for the search, 7 for the brain.** The search decides 5 to 20 s before the touchdown and the creeper walks (0.1
  a tick): its refusal has the blast range and the walk of the shortest elevator in it, and the cells a creeper will
  walk to (within the 16 it follows) cost 10 s, about what the go-around it would cause costs. The brain looks every
  tick and knows the time left: it uses the blast range itself, counted at the touchdown.
- **The late look is the one that counts.** A flight of more than 64 blocks is planned before any mob at its landing is
  known. The chosen cell is therefore asked again every 10 ticks, from the moment the server sends the mobs: 61.7 to
  79.3 blocks out, 2 to 3 s of cruise before the body is over the landing and 8 s or more before it is down.
- **A zombie is moved away from, and struck from 5.5 with the blade.** A zombie reaches up: its swing lands on a body
  whose feet are 2 to 3 blocks over its own, and a hit in the elevator pushes the body off the centre under the rim, so
  the brake has no plan left and the flight goes round. A strike from above is taken by the server (a hurt shows) but
  does not push the mob aside: the knockback goes along the line from the body to the mob, which over a mob points
  down. With the reflex's ground reach of 3.9 and the rocket in the hand a zombie under the elevator was struck once, 6
  ticks before its swing, and hit all the same. Hence the landing is moved beside it (the search's price and the
  re-look), and where it comes all the same the strikes begin at 5.5 with the blade, where a falling hit is a critical
  one. 5.5 was chosen from the server's measured limit (6.2) and one zombie's swing.
- **The reflex only in the elevator.** A strike knocks a mob along the line from the body. For a body that flies in at
  half a block a tick (a flare) that is its own path: offline a zombie on the cell hit 10 flare landings of 10 with
  strikes in the air and 7 of 10 without. So the reflex strikes under a flight only where the body is nearly still,
  and from the touchdown tick on (not 10 ticks later).
- **Nothing where there is nothing.** Every rule starts from the list of hostiles known near the landing. An empty list
  changes no search (the hook is not given to it), no control of the brain (the look returns before it keeps anything)
  and no strike; with the setting off the brain has no `landMobs` and the reflex's hook answers no.

What it does not cover: a landing that is no cell (the end of a learned or drawn entry under a roof, a hop's touchdown,
a route landing flown by the route tracker) is not looked at by the brain, whose look is in the approach of the landing
families; the search's refusal covers a route landing's cell, an entry's touchdown has no look at all. Shooters move no
landing and are not struck from the air: a flight whose goal is in an archer's range ends in that range whatever cell
it takes. A creeper that comes round a corner inside the last 1.5 blocks of the elevator is the guard's, after the 10
ticks of the settle; the reflex strikes it in those ticks, which does not stop a fuse.

## Underwater recovery

The planner swims on the surface only (grid.ts `swim` wants two free cells over the water), so a body on the sea floor
has no start node (decision 0047).

- **BotSkills.goto**: a goto that ends `unreachable` with the head in water (`headInWater`: the eye cell, feet + 1.62)
  swims straight up (skills/survival/surface.ts `swimUp`: the jump key only, until the head has been out for 3 ticks, at
  most 400 ticks; the model rises about 0.135 blocks a tick, 15 blocks in about 110 ticks) and plans once more:
  `goto: no path under water at x y z; swam up 14.6 blocks in 112 ticks`.
- **The `surface` process** (tasks/process/surface.ts, auto, priority 101 like the fire escape) wants control when the
  head has been under water for 3 s (with the server's `air` value: as soon as it is under 100 of 300), swims up and
  walks to the nearest dry standable cell within 24 blocks (`shoreNear`).
- **Drowning**: MobTracker keeps the own `air` (set_entity_data key `air`); a health drop with the head under water is
  drowning when the air is at 20 or below (without an air value: unless a mob swung at the bot with the hit), and pve
  logs `pve: took 2.0 damage (drowning: head under water, air 0), health 14` instead of a mob guess (not counted as a
  hit for the duel and flee rules).

## Sneak at the touchdown

`flySneakLand` (on): the controller holds the sneak key from 2.5 blocks over the landing cell (approach or land phase)
through the settle, and releases it once the slide after the flight has stopped (speed under 0.003, at most 40 ticks);
the walk sets its own keys. An exact `!fly` landing that slid more than 0.8 off the goal block walks back onto it. The
model: stepBody's edge back-off applies to a sneaking body that is on the ground and not rising (sneaking along deep
edges, docs/movement.md, decision 0032); a gliding body takes the gliding branch first (no back-off), so the clipping starts on the first tick after the contact
(the glide has ended), which is the post-landing slide. The measurements on bds-fly are in docs/flight.md "Measurements
(Track BF)".

## Tests

| Test | What it covers |
|---|---|
| `bot/test/unit/skills/fly-landing.test.ts` | the landing search, the overhang corridor, a replica of a farm platform under an overhang |
| `bot/test/unit/skills/fly-land-time.test.ts` | the price, the decision, the flood, a pit, a hazard, the partial window, the brain's switch; the price by the path, the shorter walk by time, the long probes and the total time |
| `bot/test/unit/skills/fly-land-clear.test.ts` (synthetic worlds) | the tops under a circle and inside it; the floor of a circle (nothing over 2 under it: none; roofs under it: 3 over them and the way in; a wall inside it but not under it: none; a circle beside the approach line: 3 over what stands under it; `spiralFit` unchanged); the reach of a landing's own cells and the wall a plan meets under the rim beyond it; whole trips onto a yard between roofs from 70 over it (on the centre, no hit, no go-around, the brake, the line said); the same trips with the descent as it was end on the roofs and say where and why; the setting on by default and listed, off or with `flyLandStyle flare` the circle flown as it was; three untouched flights the same tick for tick with the switch either way; what a body stands on (a cube, a slab, stairs and a trapdoor; not a fence, a wall, a pane); a floor on a fence is no landing cell; a perch (a roof, a wall's top, a cliff's edge; not a hillside, terraces of 3, a cliff's top 12 back from its edge, a platform over the sea, unknown columns) |
| `bot/test/unit/skills/fly-way-down.test.ts` (synthetic worlds), `chunks.test.ts` | a floor with 21 of room under a mountain is `open` without the rule and an overhang cell with it, a floor under the sky open either way; what stands over the window is a ceiling and the look ends at the column's top; a corridor that ends under a high roof is none; the far flood finds the mouth 91 steps out and its cells, the plain flood is what it was; the search without the rule takes a cavern floor when its simulations run out and with it a simulated cell at the mouth; the way in from a circle; the rim (open ground, a fence, a wall in and out of reach, a wider reach, a cliff, a roof, unknown columns); the way in over a rim lands in a clearing and not under a lid, and the budget ends it; the search offers such a cell with its seconds down; whole trips onto a clearing between trunks 16 high (the rim before the descent, radius 10, left 24 over the floor, the brake, on the centre, no hit); the same trip without the setting has no rim; a circle round a landing on open ground from 80 over it is flown steeply first, lands the same and sooner; three untouched flights the same with it on; a missed approach's wall gives the rim once; a landing keeps the marks of its given rim when its circle is left; a landing under a roof ends on the nearest safe ground with the line that says so, setting on or off; the go-around's own chance in the price; the setting off by default and listed; `topY` |
| `bot/test/unit/skills/fly-land-mobs.test.ts` | what counts as a hostile for a landing and the list from the two trackers (the dead, the far and a player left out); a cell's refusal and price (a creeper inside 12 in 3D, the price out to 24, melee and shooters by distance, another level, the cap; nothing hostile: no price); the touchdown look (a creeper inside 7, one that will be there at the pace it closes, one that targets the bot and has not been seen walking yet; ground clear of the creepers on the nearest ring, on the side away from a second one); the search (a creeper on the goal moves the landing 12 or more from it, an exact goal too, and the line says so; a zombie on the goal moves it beside it; a skeleton 10 off does not); the brain (with nothing hostile known, and with a zombie, a skeleton and a phantom at the landing, the flight is what it is without the look, tick for tick, on open ground and the yard: ticks, rockets, end, place, notes and counters; a creeper on the landing moves it and the body goes round, no touchdown inside 7; a creeper 12 off that stands changes nothing; no rocket left: the landing as planned, with a line); whole trips with scripted hostiles, the look off and on |
| `bot/test/unit/skills/flee-fly.test.ts` | the reflex under a flight: only while the flight says the body is coming down, from 5.5 |
| `bot/test/e2e/fly-walk.test.ts` | walk landings (a pit, a house): priced, the flood, the approach check, walked in |
| `bot/test/e2e/fly-cave.test.ts` | `FLY_CAVE_PLAIN=1`: a trip to a cave goal with `flyCorridor off`, its go-arounds, flight time and landing |
| `bot/test/e2e/fly-yard.test.ts` | a yard between roofs and fences, come to from 70 over it: on the landing's centre by the brake |
| `bot/test/e2e/fly-flank.test.ts` | a goal under a stepped hill with a cavern and a tunnel: the landing at the tunnel's mouth |
| `bot/test/e2e/fly-overhang.test.ts` | landings under an overhang, the sneak at the touchdown |
| `bot/test/e2e/gaunt-landmobs.test.ts` | landings into a yard with creepers, a zombie, a skeleton, a phantom; asserts that no flight with the look on touches down inside a creeper's blast range |
