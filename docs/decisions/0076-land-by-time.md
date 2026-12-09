# 0076: Land by time, not by precision (flight v2, Track L1)

Date: 2026-11-09. Status: accepted. Builds on [0047](0047-flight-landing-v3.md) (Track BF, the walk landing: only a live, dry,
sound cell with a confirmed walk), [0057](0057-flight-manoeuvres.md) (the brake / elevator family), [0074](0074-cave-entry.md)
(the rim, the hold over a covered goal). Details and numbers: [../flight.md](../flight.md) "Landing by time (Track L1)".

## Context

The owner (2026-11-09): "It literally takes me one rocket to go to and from the xp farm and my home. But since the bot is trying
to land super precisely it does a few go arounds even when it's about to land at a very walkable spot. It should try to land as
close as it can but it shouldn't waste a whole 10 s of go-around to save 2 s of walking."

The live bot's log (the Realm, 2026-10-30 to 2026-11-09): 131 flights ended, 91 with no go-around, 34 with exactly the four
`flyGoArounds` allows, each then "no go-around left: the nearest safe ground", 12 to 43 blocks off. All 34 flew to the owner's
underground goal (cave_start, a feet cell about 50 under a hill, the cave's mouth off to the side). The landing search had ranked its
candidates by the straight distance plus three a block of height (the hill over the cave first), its probes ran out on the hill's
cells, and the eighth found a walk of 46 blocks from a cell in a valley under the hill; no approach onto that cell had been simulated,
and every approach from the go-around's height (80 above it, the hill's) ended `brake wall`. Measured from the same log:

- a go-around costs 6.2 s (the median between two go-around decisions, 91 pairs; 6.0 from the last one to the forced landing) and
  1.13 rockets (152 rockets over 135 go-arounds);
- a go-around after a `wall` miss landed 3 times in 16, after `none` 0 in 19, after one that had failed the same way 1 in 91.

## Decisions

1. **Every landing decision is priced in seconds** (`skills/fly/landprice.ts`): a landing costs the walk from its cell (a confirmed
   probe path at `WALK_S_PER_BLOCK`; an unconfirmed one at 1.5 times the estimate plus 15 s of risk) and, switched to in the air,
   the height it still has to lose; a go-around costs `GOAROUND_S` 6.2 s plus `GOAROUND_ROCKETS` 1.13 at 1 s a rocket, and buys
   the chance `goAroundChance` (by the miss's kind, and the miss before) of landing on the target. A missed approach goes round only
   when that chance times the walk saved beats the circuit's cost (`decideGoAround`), and says so in one line (`landing price: ...`).
2. **Safety is not priced.** The landings offered at a miss are the target's `alternatives` (cells the search confirmed: dry, sound,
   hazard-free, a walk probed, the approach simulated) and the nearest safe ground ahead (the forced landing's `emergencyTarget`, the
   same rules as before: dry, no hazard, level); nothing else. An exact landing (`!fly x y z`, no `walkS` on the target) keeps the
   go-arounds as before.
3. **A covered goal ranks its candidates by the walk** (`walkFlood`: a breadth-first flood over the live model's floors from the
   goal's own floor, steps of a block, a block up, three down, no hazard): the cave mouth's open ground before the hill over it. The
   probe still confirms the walk; a cell the flood never reached ranks behind every one it did.
4. **An open cell is offered only when its approach lands** (`approachLands`): the flight's own planners (the flare, and the brake
   under `auto`) from the approach entry along four bearings, the body's side first, at the height the flight will come in (the
   entry, or 3 over the highest floor on that line out to 56: the go-around's height over a hill), landed under CORRIDOR_COST.
   Cells within 3 of one that did not land are not tried. 24 simulations a search; past them a cell is taken unsimulated and the
   line says so.
5. **Up to three alternatives ride on the chosen landing**, each at least 6 blocks from it and from each other, priced, simulated;
   the search spends at most two probes more on them past its stop rule. The brain switches to one in the air (the cruise's descent
   and approach start over for it; the controller's target and the fly process follow).
6. **The hold prices waiting** (`holdWorth`): the hold's look answers from the loaded part of a partly loaded window (`partial`, at
   least half of it live), and lands on that part's confirmed cell unless an unloaded column (the nearest is no closer than its
   straight distance) could save more walk than the next look's wait.

## Consequences

- On the Realm the flights to cave_start should no longer fly four go-arounds: either the cell the search takes has a landing
  approach, or the first miss prices the go-around (a `wall` miss: 0.19 to land) against the nearest safe ground and the
  alternatives, and the second miss of the same kind lands (0.02).
- More CPU in a search: the flood (about 10 000 floors, 70 ms on the test host for the owner's cave) and up to 24 approach
  simulations (about 10 ms each). The hold's look runs on a partly loaded window, at most every LOOK_EVERY.
- `WALK_S_PER_BLOCK` is a constant measured on the replica; the navigator's own path cost would be better (an open point).
- No new setting: the price's constants are the measurement's; a knob ("how many seconds a go-around must save") can come if the
  owner wants one.

## Addendum: Track L2 (2026-11-09), the walk priced by its path, probes that finish

Context: two of L1's open points. Every confirmed walk was priced at `WALK_S_PER_BLOCK` (0.3 s a block), so a walk through the
owner's cave (17 to 19 % slower than that) and a short dry one (up to 32 % faster) were priced alike. And on the owner's cave all 16
probes of every landing search ran out: the 6 000 nodes, not the 400 ms (on the fixture 16 probes took 0.4 to 0.5 s; the replica's whole searches 0.65 to 1.5 s); the first cells
by the walk flood need 41 000 nodes with the navigator's surface preference and 17 600 without. The landing was a fallback priced
as unknown. Measured on the private fixture with `scripts/land-probe-bench.ts` on the test host; numbers in
[../flight.md](../flight.md) "L2".

7. **A confirmed walk is priced by the probe's own plan**: its planned ticks (`landprice.ts probeTicks`: the path's move costs
   without the surface preference and the irreversible drop's extra, which are no time) at 20 a second times `PATH_PACE` 1.07
   (the navigator in a closed loop over eight walks on the fixture: real over planned 1.00 to 1.21). A walk without ticks keeps
   0.3 s a block; an unconfirmed one keeps L1's detour and risk term. The landing search ranks its cells by that price in
   seconds; its stop rule bounds the remaining candidates at the probe's fastest pace (`PATH_MIN_S_PER_BLOCK`). The landing line
   says which price each cell got (`by its path`, `at 0.3 s a block`, `unconfirmed`).
8. **The landing probe plans without the surface preference** (`LAND_PROBE_SURFACE` false, `landprobe.ts`): whether a walk
   exists does not depend on it, its ticks are taken out of the price anyway, and with it the search expands the open ground
   round a cave's mouth first (41 000 nodes against 17 600 for the same walk, within 1 % of its ticks).
9. **A covered goal's first three probes by the walk flood are long** (`LONG_PROBE`: 60 000 nodes, 1 500 ms, about 3x the
   measured need), each cut to the search's time left; the search keeps its 6 s in all and its 16 probes. On the fixture the
   whole search with them took 0.7 s on the test host (0.5 s before) and confirmed the hill cell by the cave's mouth.
10. **The flown rest is not priced.** A corridor plan per candidate costs seconds; left as an open point.

Safety is unchanged (decision 2): the price decides between the same confirmed alternatives and the forced landing's own ground.

## Measured

How it works: [../dev/flight-landing.md](../dev/flight-landing.md) "Landing by time". Before the change, on the Realm 34
of 131 flights (all to one underground goal) flew the four go-arounds `flyGoArounds` allows and then landed on the
nearest safe ground anyway; `!test cavestart` from home took 156 to 161 s a run, about 80 s of it the landing and the
walk in.

**A replica of the owner's cave** (bds-fly2, `FLY_CAVE_PLAIN=1 FLY_CAVE_STYLE=1`, 5 runs each). Trip C from the home
pad (650 blocks) to the cave goal, `!fly <goal>` with `flyCorridor off` (the plain flight, as `!test cavestart` flew
it), `flyCave on` (the rest after the landing through the corridor's windows). Before: the checkout before the landing
code changed (the same replica, `FLY_CAVE_REUSE=1`, the same day).

| | go-arounds | seconds to the goal | flight | flown share | landed (from the goal, height) | damage | water ticks |
|---|---|---|---|---|---|---|---|
| before, 5 runs | 0, 0, 0, 0, 0 | 117.3, 118.9, 118.1, 119.0, 118.4 (median 118.4) | 877 to 911 ticks (44 to 46 s) | 37 % | 13 off, 15 above (the hill over the goal) | 0 | 54 to 57 |
| after, 5 runs | 0, 0, 0, 0, 0 | 73.4, 68.9, 69.7, 55.1, 72.0 (median 69.7) | 43 to 49 s | 64 % | 51 off, 25 above (the hill by the mouth, the walk flood's first) | 0 | 0 to 2 |

The replica does not reproduce the Realm's go-arounds (its probes all run out, so both before and after land on a
fallback cell with a brake landing on the first approach); what changes is the cell. Before, the ranking by the
straight line took the hill top 13 blocks off and 15 over the goal: the corridor from there was one walk leg of 32
blocks through the rock (digging), about 72 s. After, the walk flood (10 143 floors, 61 ms on the test host offline)
ranks the cells by their walk: the first open sky it meets is 38 steps from the goal (a crack in the slope, no landing
cell), the first candidates are on the hill beside the mouth, 90 steps; the corridor from there flies the 88 blocks in
(one or two underground windows, 10 to 29 s). 49 s saved a trip, 41 %. Offline on the fixture (no probe) `findLanding`
takes the same cell in 68 ms.

**The open-ground landings** (bds-fly2, each suite on the same pinned area before and after). An exact landing takes
neither the flood nor the approach check nor the price, so these show the noise.

| suite | before | after |
|---|---|---|
| fly-land, FLY_AREA 62048,62048: distance from the centre (truth) | 0.04, 0.01, 0.07, 0.78, 0.13 (3x3 40 up), 0.07 (descend 60), 0.13 (5x5 at 300), 0.02 (wall); all on the platform, 0 go-arounds, 0 damage | 0.08, 0.04, 0.05, 0.79, 0.02, 0.11, 0.10, 0.61 (the wall: 0.3 of slide more); all on the platform, 0 go-arounds, 0 damage |
| fly-land `!fly stop` case | fails: no end line within 60 s of the stop | fails the same way (an older failure on this area) |
| fly-route, FLY_AREA 63072,63072 | 3 of 3 (the sbend's second run ground in both) | 3 of 3 |
| fly-course, FLY_AREA 63328,66400 | 6 of 8 (rings, slalom) | 8 of 8 |
| fly-walk, FLY_AREA 62048,62048 (walk landings: priced, flood, approach check) | 2 of 2: the pit's landing 5 blocks off (0.23 from its cell, 315 ticks), the house's 3 off (0.61, 273 ticks), 0 go-arounds, both walked in | 2 of 2: the same cells (0.38, 324 ticks; 0.26, 376 ticks), 0 go-arounds, both walked in |

**What the probes need** (the walk by its path; the private fixture, `scripts/land-probe-bench.ts` on the test host).
Before: all 16 probes of every search `limited`, 650 to 1 500 ms in all on the replica; the 6 000 nodes ran out, not
the 400 ms; an unconfirmed cell 73 flood steps out was priced 47.9 s. The flood's first 8 cells (the hill by the
mouth, 25 over the goal) probed with 400 000 nodes:

| | nodes | search ms | path | planned ticks | price (PATH_PACE 1.07) | at the old 0.3 s a block |
|---|---|---|---|---|---|---|
| with the surface preference | 41 067 to 41 826 | 160 to 432 | 113 to 116 blocks | 752 to 772 | 40.2 to 41.3 s | 33.9 to 34.8 s |
| without it | 17 385 to 18 731 | 65 to 104 | 116 to 119 blocks | 745 to 766 | 39.9 to 41.0 s | 34.7 to 35.7 s |

The whole search (16 probes, the flood, the sims):

| long probes (3, the flood's first) | surface preference on | off |
|---|---|---|
| none (6 000 nodes / 400 ms each) | nothing confirmed, 397 ms in probes, 467 ms wall | nothing confirmed, 457 ms, 511 ms |
| 20 000 nodes / 800 ms | nothing confirmed, 649 ms, 705 ms | confirmed (113 blocks, 39.9 s by its path), 593 ms, 691 ms |
| 60 000 nodes / 1 500 ms (the default) | confirmed, 859 ms, 967 ms | confirmed, 630 ms, 719 ms |
| 150 000 nodes / 3 000 ms | confirmed, 872 ms, 962 ms | confirmed, 605 ms, 700 ms |

The pace: eight walks of the navigator in a closed loop (`caveWalker`), real over planned ticks 1.00 to 1.21, median
1.07; the price's error 3 to 12 % by the path against 0 to 32 % at 0.3 s a block. The walks from the hill cells
themselves do not finish in the closed loop: the walker (with the surface preference) walks over the hill to 43 above
the goal and its plans there touch unloaded world (`no progress possible`).

**The Realm's evidence log, repriced** (blocks only; the log has no ticks, so L2's column is the measured range of the
probe's ticks a block, 4.63 on the flat and 6.5 in the cave, at PATH_PACE):

| the walk | L1's price | L2's price |
|---|---|---|
| 2 blocks, 6 blocks (the open goals) | 0.6 s, 1.8 s | 0.5 to 0.7 s, 1.5 to 2.1 s |
| 46 blocks (the valley cell under the hill) | 13.8 s | 11.4 to 16.0 s |
| 54 to 63 blocks (the probes' paths round the hill) | 16.2 to 18.9 s | 13.4 to 21.9 s |
| a fallback 73 flood steps out (the "15-block walk" at 47.9 s) | 47.9 s | 47.9 s when it is still unconfirmed; by its path once a long probe confirms it |

**The replica with the walk by its path** (`FLY_CAVE_PLAIN=1 FLY_CAVE_STYLE=1 FLY_CAVE_REUSE=1`, 5 runs, before and
after on the same replica the same evening, the test host loaded by another bench; the 69.7 s median above was
measured on a quieter host):

| | arrived | seconds to the goal | go-arounds | the landing | the landing search (wall, live) | held | damage |
|---|---|---|---|---|---|---|---|
| before | 4 of 5 | 89.9, 85.7 (the corridor's window: 24 damage, stopped at health 11), 75.2, 64.5, 79.7 (median 79.7) | 0 | 51 off, 25 above: a fallback (`about 56 s of walk`), all 16 probes `limited` | 0.65 to 1.56 s | 52 to 62 ticks | 0, 24, 0.5, 0, 1.9 |
| after | 5 of 5 | 74.5, 70.6, 74.9, 72.9, 97.2 (33 ticks in the cave's water in the corridor) (median 74.5) | 0 | the same hill cell, confirmed: `115 blocks of walk (39.8 s by its path)`, the three long probes found, the rest `limited` | 0.94 to 1.87 s | 60 to 74 ticks | 0 in every run |

The cell is the same (the walk flood's first): it is now confirmed and priced, and the hold's look answers from the
loaded part; the search takes about 0.3 s more at the live wall clock and the hold a few ticks more. The time to the
goal is the corridor's rest from that cell (the flight is 43 to 48 s in every run); the damage before was the
corridor's, not the landing's.

The regressions with the walk by its path (bds-fly2, FLY_AREA 62048,62048; the previous "after" for comparison):

| suite | by the path | before |
|---|---|---|
| fly-walk (walk landings) | 2 of 2: the pit's landing 3 blocks off (0.62 from its cell), the house's 3 off (0.05), 0 go-arounds, both walked in | 2 of 2: the pit's 5 off (0.38), the house's 3 off (0.26) |
| fly-land, distance from the centre (truth) | 0.65, 0.06, 0.73, 0.03, 0.12 (3x3 40 up), 0.07 (descend 60), 0.03 (5x5 at 300), 0.05 (wall); all on the platform, 0 go-arounds, 0 damage | 0.08, 0.04, 0.05, 0.79, 0.02, 0.11, 0.10, 0.61 |
| fly-land `!fly stop` case | fails: no end line within 60 s of the stop | fails the same way |

Exact landings take no price, so fly-land's spread is the noise of the two runs.

## Open points

- **The Realm run.** Expected from `!test cavestart 5 from home`: no run with four go-arounds, most with none, at most
  one; a second miss of the same kind never flown round again; the first candidates by walk (beside the cave's mouth),
  not the hill top over the goal, the valley cell (46 blocks of walk) only when its approach simulated from over the
  hill lands; the 156 to 161 s a run down by the 25 to 30 s of go-arounds and part of the walk in, about 100 to 120 s
  (the flight itself unchanged); with the walk by its path the search about 0.3 s longer, well inside its 6 s, and the
  trip about as L1's 81.5 s a run. The replica does not reproduce the go-arounds, so the brain's decision is covered by
  the unit tests until then.
- **The flown rest is not priced**: a cell 90 steps away beat one 32 blocks away because the rest from there flies;
  one corridor plan from the walk flood's entrance and a flown share on the cells whose walk passes it would price it.
- **The walk from the hill cells** does not finish in the closed loop on the fixture (the walker takes the hill's top
  and its plans touch unloaded world); the probe, without the surface preference, finds the walk the walker does not
  take. For the navigator: the walker's surface preference over a covered goal.
- **The route landing's tracker failure** still goes round as before (no price); route landings are exact.
- **The approach check** simulates from APPROACH_DISTANCE along four bearings; the cruise's real entry (a descent circle
  over the cell from far higher) can still miss where the simulation landed: that is what the priced miss is for.
- **`holdWorth`'s bound** (tasks/process/fly.ts) prices the unloaded part's least walk at 0.3 s a block; the path's
  fastest pace is 0.248, so the hold waits a little less than it could.
- **The forced landing's price** (brain.ts, the nearest safe ground) converts the target's walk back to blocks at 0.3 s
  a block: an approximation with the walk priced by its path.

## Addendum 2: Track F23 (2026-12-07), fly-then-walk only for the walk it saves

**Context.** A landing away from the goal was priced against other landings (its walk after it), never against not
flying. On the Realm a 57-block `!goto home` (`flyMin` 50) chose `flying 47 blocks to 55 blocks from home, then
walking`: the flight about 10 s by `flightSeconds`, the landing's walk 13.3 s by its path, against 17.5 s for the walk
the whole way (76 blocks, measured when the trip walked after the flight came down short). The flight could not save
time even had it landed.

**Decision.**

1. **A flight that lands away from its goal must save time.** `autoFly` asks it once its landing is found
   (`landprice.ts flyThenWalkWorth`, `commands-fly.ts flyThenWalk`): the walk the whole way against the flight
   (`flightSeconds` of the distance to the landing) plus the landing's walk (`walkS`). It flies when the saving is at
   least `FLY_SAVE_MIN_S` (10 s) and the landing's walk is at most `FLY_LAND_SHARE_MAX` (half) of the walk the whole
   way. Why 10 s: a takeoff and a touchdown are about 8 s and the riskiest part of a trip (decision 0168), and a few
   seconds saved is inside the spread of either price; half: a landing whose walk is most of the trip turns any error of
   the flight's price into a loss.
2. **The walk the whole way is priced as cheaply as it can be.** First the straight line at `PATH_MIN_S_PER_BLOCK` (the
   path's fastest pace, a lower bound): it settles every far trip. Only when it does not is the walk probed from the
   body to the goal with the landings' probe budget (6 000 nodes, 400 ms) and priced by its path; a probe that finds no
   walk lets the flight go; a cut probe gives the unconfirmed estimate.
3. **Refused, the trip walks and says why once**: `walking to <goal> (N blocks), not flying: a flight would save no
   time | only N s | little: most of the way would still be walked (it would land N blocks from <goal>)`; the spot is a
   refused takeoff (16 blocks, 5 minutes) so the walk's re-checks do not ask again there; the log has both prices.
   A goal landed on is not asked (`flyMin` is the owner's rule for it), nor `!fly`.
4. **A trip's flight that comes down short is a step of the trip** (decision 0150 addendum "a step that the trip walked
   on"): no away note, not a failed job.

**Evidence.** Unit: `test/unit/skills/fly-then-walk-f23.test.ts` (the Realm's numbers walk; a long trip flies on the
straight line; under 10 s and over half walk; no walk found flies). e2e on a flat test server (`test/e2e/fly-gain.test.ts`,
a goal under a stone roof 22 blocks each way, the start 57 blocks out, `flyMin` 50): before, the trip flew 34 blocks to
land 22 from the goal, 13.5 to 13.7 s to `arrived` (3 runs); after, it walked, 11.3 to 11.4 s (5 runs), and said why on
the first of each set.

**Open.** No Realm run. The flight's price is `flightSeconds` (cruise and a fixed 8 s), not the planner's; the corridor's
flights (underground goals) keep their own price.

## Addendum 3: Track F24 (2026-12-09), the flight's own price and an unknown walk on the walk's side

**Context.** On the Realm (check round 5) four `!goto home` trips of 52 to 70 blocks to a home under a roof. One walked
with the right line. Three flew and were no faster than walking: 39.5 s flown against 30.7 s walked, 31.0 against 29.1,
and one whose jump took off 143 degrees away from its landing (the run towards it was blocked), met a solid ahead after
20 ticks and walked 165 blocks. Each was priced `walking the whole way 38 to 47 s unconfirmed; flying 11 s`. The
landings' probe (6 000 nodes) had been cut on walks the navigator planned in 9 674 to 16 629 nodes. An unconfirmed walk
costs 1.5 times its blocks at 0.3 s plus 15 s, and the 15 s alone clears the 10 s rule. The flights took 17 and 26 s:
each climbed on its first crafted rocket to about 54 over the landing's floor and came down over trees and roofs (287
and 451 braking ticks).

**Decision.**

5. **The uncertainty is on the walk's side.** The walk the whole way gets its own probe budget (30 000 nodes, 1 000
   ms). A probe that confirms nothing (cut, no standable start) leaves the walk at the straight line's lower bound
   (`landprice.ts walkAllOf`), never at the unconfirmed estimate. A landing's own walk keeps the unconfirmed price: there
   the uncertainty also counts against the flight.
6. **The flight is priced with its way down where it comes straight down** (`flightPrice`): a landing with a rim (with
   `flyWayDown` on, `plan.ts landingRim`), flown in over what stands round it and down by the brake. A landing with no
   rim is approached along the ground and costs `flightSeconds` as before. A landing with a rim past the climb's
   handover (62 blocks) gets the climb's top: the cruise, or the takeoff (a vertical takeoff's rise included) plus the
   first rocket's whole rise with the rockets at hand. What the glide does not lose after the climb, down to the
   approach's height over the landing and less the 20 blocks `flightSeconds` already holds (`WAY_DOWN_FREE`, measured
   on a flat test server), is added at 0.15 blocks a tick. A landing within the handover, or a long trip, costs about `flightSeconds`
   as before.
7. **A takeoff that heads away is not taken for a flight that lands away from its goal.** A jump whose first heading is
   more than 90 degrees off the landing's bearing refuses the flight. The trip walks and says `the only clear takeoff
   here heads away from it`.
8. **The walk line names the goal once** and says the walk the landing leaves: `walking to <goal> (N blocks), not
   flying: a flight would save no time (the landing would leave N blocks to walk)`.

**Evidence.** Unit: `test/unit/skills/fly-then-walk-f24.test.ts` (the four trips with their logged numbers: north,
south and east walk, west walks as before, the base prices flew north and south; a 340-block trip flies on the straight
line alone; the words). e2e on a flat test server (`test/e2e/fly-gain.test.ts` `open`, `realm` and `long`): where the
flight is faster (12.4 to 16.1 s against 21.7 to 22.2 s walked) it still flies; a first version that charged the whole
way down for every landing walked there and lost 7 s, which gave the rim rule and `WAY_DOWN_FREE` (20 blocks that
`flightSeconds` already holds). Numbers in docs/dev/flight.md "Fly, then walk: the flight's own price".

**Open.** No Realm run of the new prices. The short flight itself still climbs a whole rocket and brakes down over its
landing; this addendum prices that, it does not shorten it. The takeoff rule asks the jump's heading only.

## Addendum 4: Track FR3 (2026-12-09), a probe's `none` and the way down under Slow Falling

**Context.** The Realm, check round 8. A 67-block `!goto home` flew because the probe of the walk the whole way said
`none` (`saves inf s`) and took 51 s against 30 to 40 s on foot. Short trips home took 50 to 62 s against prices of 14 to
18 s: every one ran under a Slow Falling of 60 s that the check gave the bot 13 to 18 s before the takeoff.

**Decision.**

1. A probe's `none` is no proof of no walk: the probe plans with no breaking, no placing, no long fall and its own
   budget. Its walk is priced at the straight line's lower bound (`walkAllOf` `nowalk`), as a cut probe is.
2. Under Slow Falling the way down from the climb's top is priced at `SLOW_FALL_SINK` (0.03 blocks a tick; the brain on
   `stepBody`: 0.029 to 0.033) for as long as the effect lasts and at `WAY_DOWN_SINK` after it (`flightPrice` `slowS`,
   read from the input loop's effect tracker), whenever that is longer than the price without it. Under the effect a
   landing on the goal is priced against the walk too. `!fly` says the time with it and flies.
3. The descent itself is unchanged: a steeper way down under the effect would be a changed descent, the owner's choice.

**Evidence.** Offline runs of the brain on `stepBody` (70 to 250 blocks): the sink numbers above. With the effect lasting
the measured 42 to 47 s of the flight, the Realm's trips are priced 59 s (79 blocks, flown in 51 s) and 63 s (172 blocks,
flown in 50 to 62 s). Unit `test/unit/skills/fly-fr3.test.ts` and `fly-then-walk-f24.test.ts`; they fail on the base
source. Numbers in docs/dev/flight.md "Under Slow Falling".
