# 0074: Cave entry from above (flight v2, Track F8)

Date: 2026-11-08. Status: accepted, shipped OFF in the code (`flyCave off`, as [0069](0069-cave-flight.md), [0071](0071-tight-cave-flight.md)
and [0073](0073-tight-passages.md) left it; the coordinator turned it on live the same evening once the owner had set keepInventory).
Builds on [0073](0073-tight-passages.md) (the tube controller, the burns read per rocket), [0071](0071-tight-cave-flight.md) (the search in
pieces), [0069](0069-cave-flight.md) (the cave style, the proofs), [0068](0068-real-cave-benchmark.md) (the owner's cave as a fixture and a
replica), [0067](0067-long-range-flight.md) (the corridor executor, the coarse corridor's budget) and [0057](0057-flight-manoeuvres.md) (the
brake / elevator landing, the rim). Details and numbers: [../flight.md](../flight.md) "Cave entry (Track F8)".

## Context

The owner's `!fly cave_start` from home failed again on 2026-11-08 ("it's like not flying into the cave no matter what"). The Realm's
log: the coarse corridor was partial at the 4 000 ms search limit, 32 blocks short of the goal; the cruise flew to the partial end
over the cave, held over a ground "not loaded yet", found no landing it could confirm and came down 29 blocks off on the surface;
the second corridor from there was found in 2 s and, `flyCave` being off, walked, and the walk failed. On the replica no flyC run
had arrived (Track R1: 0 of 9). Measured first:

- The partial corridor is structural. The layer's heuristic is the straight line at the flight's slope; the way underground costs
  160 ticks through a mouth or 60 and a sink through an opening, then 1.7 a block. For a covered goal every sky node within a few
  hundred blocks is cheaper than the way in, and the sweep pays for every chunk it touches (1 548 chunks and 2 778 border portals in
  4 s on the replica's world, 3 of the 4 s in the graph build; 8 878 chunks in 20 s, still short). From the partial end the way in
  is found in 30 to 50 ms.
- The landing search could not see a pit. `preciseGoal` knows a shaft only where its walls touch the cell and scans the rim 20 up;
  the dry floor under a wide, deep opening (46 under the rim, 11 across) read as a plain open cell or a precision cell under open
  sky, whose approach along the glide line meets the pit's wall.
- The replica was a mesa on a flat world 160 blocks below its surface: the box's edge slices the cave open and the layer's
  corridor into cave_start went in (and flyC's went out) through that cut face, where the fixture and the Realm have rock.
- Track F7's open point: a plan robust at the burn's extremes (9 and 21) hit the margin open loop for the burns in between.

## Decisions

1. **A partial corridor is searched again from its end before anything flies** (`executor.ts CORRIDOR_JOIN_MS` 2 500, `joinCorridors`).
   The second search starts in the last leg's mode (no takeoff charged); when it is found the two corridors are joined (two fly legs
   become one, the waypoints and portals in order, the totals summed), so the cruise aims at the real change into the cave. A partial
   second search leaves the first as it was. Rejected: a bigger first budget (20 s still ends short on this PC, and the time is the
   graph's, not the search's); a goal-aware heuristic in the layer's search (Track CB's file; proposed in the report).
2. **The executor names the rim over a cell under a y opening** (`SkyHint.rim`: the opening's plane when it lies 2 or more over the
   cell), and the landing search takes it (`LandingOptions.rim`): the plain goal is skipped, the cell is a pit floor that deep, the
   brake landing is simulated in over the rim along four bearings and the elevator sinks down inside (`brakeMaxTicks` grows the
   simulation's horizon with the depth). The hint rides on the held target (`LandingHint`), so the hold circles over the rim and
   every look from the air is asked with it. Rejected: a route-planner window from the rim down to the floor (a 46-block sink is 300
   ticks of plan; the brake's law is closed loop and needs no plan).
3. **The replica's surroundings are the Realm's** (`fly-cave.test.ts buildSurroundings`, `cave.ts replicaCoarse`, `replicaTerraces`): a
   stone shell round the box's sides and the real terrain's heights round it from the extract's column tops, a chunk at a time, sent
   as fills from teleport stops; the same world for the layer offline (`scripts/cave-entry-probe.ts --source replica`). The fixture
   (solid outside the box), the replica and the Realm now agree on where the cave can be entered.
4. **The planner sweeps the burns between the extremes** (`types.ts MID_BURNS` 12 and 18, `RouteState.mids`): a rocket starts four branches
   next to the nominal body, each boosted for its own burn; an edge is taken only when all clear; a rocket in a burn's tail extends
   each branch's burn (the union); the pieces carry them across their seams and a re-plan's start drops them with the extremes. The
   benches' `nomids` variant measures the planner without them (the tables in flight.md). They are the cave style's only
   (`CaveStyle.midBurns`, `RouteRequest.midBurns`): the open-air drivers plan as before, since with them a clean 3 x 3 bore in the
   corridor unit test landed short on one seed.
5. **Speed by clearance in the planner is in the code, measured, and OFF** (`types.ts SPEED_RULE`, applied per tick in
   `primitives.ts edgeOf`): a tick flown with the swept box within `clear` of a solid beyond the margin may not be faster than
   `slow` at clearance 0, rising to `fast` at `clear`; a faster tick refuses the edge (Track F7's open point in its own words).
   Measured at 0.6 / 0.8 / 1.6 on the two generator caves that still hit with the mids it took the 8.3 to 0 and doubled the
   landed windows for the same flown distance, and cost the owner's cave nothing; but the sweep's clearance counts floors and
   ceilings as walls, so in a 3-high bore it refused the takeoff and the landing approach (fly-route's tunnels and the shortcut
   proof through a 3 x 3 bore in the unit tests). It ships off until the sweep gives a wall-only clearance.
6. **`flyCave` stays default off in the code.** The live setting is the coordinator's.

## Consequences

The numbers are in ../dev/flight-caves.md "Cave entry". In short: on the replica, trip C (home to cave_start, 660 blocks) arrived
5 of 5, four times down through the roof opening onto the floor under it by the brake and the elevator (0.01 to 0.02 from the
cell, 0 damage) and once by the layer's walk way (landed off, walked in, 2.7 of damage); before this track every run came down
on the surface beside the cave. flyC (cave_start to cave_end) still arrives 0 of 10: the replica's layer takes the corridor out
through the roof and back in (the cruise lands inside the second opening every time), and the walk through the pools after it
fails (Track R2's), with the first window's proof running out of its 2 s. The generator set with the mids: 96 of 96 arrived,
0 fatal, 96 % of legs clean (the bar is 95), 42 % of windows landing on their cell (13 % before), 0.18 of damage a trip (1.08),
one hit of 8.3 left (the bar is 4), 86 blocks a trip flown against 121; the speed rule, measured on the two caves that
still hit, takes the 8.3 to 0 for the same flown distance but refuses 3-high bores, so it ships off. The owner's cave: the corridor at 0 damage over 8 burns
(a hit of 5.0 before) at a flown share of 50 % (64 %); route A's hit of 4.3 to 4.4 stays. The regressions (fly-route 3 of 3,
fly-corridor 5 of 5, fly-land 5 of 5) are green; fly-course is in the tables.

## Not done

- flyC on the replica: the walk through the pools after the landed window (Track R2); why the replica's layer prefers the roof
  where the fixture's layer stays underground (the fly-over's cache against the extract); a climb's proof within 2 s.
- The speed rule on: it needs a wall-only clearance from the sweep (floors and ceilings are not what the rule is for); then the
  whole generator set with it on. Wide-106's 8.3 is what it is for.
- Route A's hit of 4.3 to 4.4 (the same window, with or without the mids and the speed rule) and wide-109's 2.9: the next trace.
- The flown share of the owner's cave (50 %): the proofs after a landed window (F6's chunk-border climb) and the executor's walk
  target (R2's), as F7 found; the mids make it lower, not higher.
- A goal-aware heuristic in the layer's search (the way underground priced into h for a covered goal) would make the first
  corridor complete instead of partial-then-joined; the search is Track CB's file.
- Server corrections of 1.2 to 1.3 (F7's open point): not measured here; the replica's trips showed 5 to 8 corrections a cruise
  and one window bailing 1.4 off after a correction of 0.34.
- The shortcut: untouched.


**Addendum (2026-11-09): the mid burns are OFF by default.** F8's tables were measured node-bound (`--ms 100000`). At the live
wall-clock budget a window's proof with the mids runs 20 to 40 times slower (the 140-block bore's first window: 64 to 138
expansions a second against 1 600 to 2 800 without, on this PC; complete in 26 to 47 ms without, partial at 2 s with). On the
Realm the proofs reached 1 000 to 1 300 expansions in 2 s and every window was walked. `CaveStyle.midBurns` stays as an option;
the cave style flies as F7 shipped it until the mids are made cheap enough for the live budget.

## Measured

How it works: [../dev/flight-caves.md](../dev/flight-caves.md) "Cave entry", "The burns between the extremes", "Speed by
clearance".

**First** (the Realm's log, the fixture, `scripts/cave-entry-probe.ts`): on the replica's world the search from a surface
start 660 blocks from cave_start built 1 548 chunks and 2 778 border portals (3.0 of its 4.0 s) for 9 300 expansions and
ended on the surface by the entrance, 33 blocks from the goal; with 20 s it built 8 878 chunks and still ended 12 blocks
short. From that end the way in is found in 30 to 50 ms (300 to 800 expansions). Underground the corridors are found at once
(cave_start to cave_end: one stretch of 186 in 0.3 to 0.5 s). The Realm's trip: 4 000 ms, 32 blocks short, the cruise landed
29 blocks off; the second plan after the landing found in 2 s. The dry floor under the owner's opening lies 46 under the rim,
the pit 11 across. On the old replica the layer's corridor into cave_start went in through the box's cut face, 33 blocks from
the goal.

**The rim, offline** (the model, an 11 x 11 pit 46 deep, two seeds): the whole trip comes down inside the pit onto the cell by
the brake, no hit, no go-around, touchdown under 0.36 a tick. **The surroundings, offline** (`--source replica`): the corridor
from the surface start is partial at 4 s as before, the second search finds the way in through the real mouth in 30 ms, and
the joined corridor is one fly leg (sky 872, the mouth, under 39) and a walk of 10.

**The cave set with the mids** (`scripts/cave-gen-bench.ts --mode corridor --burns all --ms 100000`; the layer's corridor, 8
burns a cave, nodes-bound, 4 workers on the PC; `main` is the planner before the mids, `mids` the style with them; tight-101
and medium-102 are walked by the layer in both, tight-110 by the proofs in the mids run):

| planner | arrived | fatal | legs clean | landed | damage a trip | worst hit | trips at 0 | bail-outs | flown / walked a trip | run |
|---|---|---|---|---|---|---|---|---|---|---|
| main (the extremes 9 and 21 swept) | 96 / 96 | 0 | 232 / 254 (91 %) | 33 / 254 (13 %) | 1.08 | 10.4 | 75 / 96 | 218 | 121 / 66 | 1 785 s |
| **mids** (9, 12, 18 and 21 swept) | 96 / 96 | 0 | 146 / 152 (**96 %**) | 64 / 152 (**42 %**) | **0.18** | **8.3** | 91 / 96 | 104 | 86 / 86 | 3 776 s |

Per cave, `mids` (8 burns each):

| cave | legs clean | landed | damage a trip | worst hit | trips at 0 | flown / walked | main's legs clean, worst hit |
|---|---|---|---|---|---|---|---|
| wide-103 | 11 / 11 | 4 / 11 | 0 | 0 | 8 / 8 | 40 / 132 | 17 / 19, 2.9 |
| tight-104 | 11 / 12 | 3 / 12 | 0.06 | 0.5 | 7 / 8 | 113 / 93 | 21 / 22, 1.7 |
| medium-105 | 10 / 10 | 2 / 10 | 0 | 0 | 8 / 8 | 89 / 68 | 17 / 19, 3.7 |
| wide-106 | 15 / 16 | 5 / 16 | 1.04 | **8.3** | 7 / 8 | 143 / 18 | 26 / 29, 8.5 |
| tight-107 | 18 / 18 | 10 / 18 | 0 | 0 | 8 / 8 | 90 / 84 | 27 / 29, 9.3 |
| medium-108 | 20 / 20 | 14 / 20 | 0 | 0 | 8 / 8 | 145 / 60 | 44 / 45, 3.9 |
| wide-109 | 16 / 20 | 3 / 20 | 1.07 | 2.9 | 5 / 8 | 101 / 48 | 24 / 27, 5.3 |
| tight-110 | walked (no window proven) | | 0 | 0 | 8 / 8 | 0 / 151 | 8 / 8, 0 |
| medium-111 | 20 / 20 | 12 / 20 | 0 | 0 | 8 / 8 | 119 / 71 | 25 / 27, 10.4 |
| wide-112 | 25 / 25 | 11 / 25 | 0 | 0 | 8 / 8 | 195 / 29 | 23 / 29, 9.7 |

The hits of 9 to 10 in tight-107, medium-111 and wide-112 are gone, three times as many windows land on their cell and the
damage a trip is a sixth; the price is flown distance (86 blocks a trip against 121): a window whose plan needs a rocket near a
wall has no proof and is walked (tight-110 entirely, wide-103 for two thirds). One hit of 8.3 remains (wide-106 at a random
burn; main took 7.2 and 8.5 there at other burns) and wide-109 takes 2.9 twice.

**The speed rule**, `slow06` (clear 0.6, slow 0.8, fast 1.6), on the two caves that still hit with the mids, 8 burns each,
nodes-bound:

| cave | planner | legs clean | landed | damage a trip | worst hit | trips at 0 | flown / walked |
|---|---|---|---|---|---|---|---|
| wide-106 | mids | 15 / 16 (94 %) | 5 / 16 (31 %) | 1.04 | **8.3** | 7 / 8 | 143 / 18 |
| wide-106 | mids + slow06 | **18 / 18** | **11 / 18 (61 %)** | **0** | **0** | 8 / 8 | 128 / 23 |
| wide-109 | mids | 16 / 20 (80 %) | 3 / 20 (15 %) | 1.07 | 2.9 | 5 / 8 | 101 / 48 |
| wide-109 | mids + slow06 | 21 / 25 (84 %) | 8 / 25 (32 %) | 1.33 | 2.9 | 6 / 8 | 113 / 36 |

The rule takes the 8.3 away and doubles the landed windows for the same flown distance (121 against 122 blocks a trip over
the two). On the owner's cave it costs nothing: the corridor 8 / 8 clean at 0 damage, 88 flown / 96 walked (the mids alone
87 / 86), route A the same 19 / 21 clean with its 4.4. The whole set with the rule on is not run (the mids run alone took 63
minutes on 4 workers).

**The owner's cave** (`scripts/cave-real-bench.ts --mode corridor,routeA --burns all --ms 100000`, nodes-bound, 8 burns a row,
4 workers; `nomids` the planner without the burns in between):

| run | arrived | legs clean | landed | damage a trip | worst hit | trips at 0 | bail-outs | water | flown / walked | flown share |
|---|---|---|---|---|---|---|---|---|---|---|
| **corridor, mids** | 8 / 8 | 8 / 8 | 4 / 8 (50 %) | **0** | **0** | 8 / 8 | 5 | 0 | 87 / 86 | 50 % |
| corridor, nomids (decision 0073's shipped row, the same numbers: the nodes-bound run is deterministic) | 8 / 8 | 18 / 19 (95 %) | 4 / 19 (21 %) | 0.62 | 5.0 | 7 / 8 | 16 | 7 | 142 / 81 | 64 % |
| **route A, mids** | 8 / 8 | 19 / 21 (90 %) | 2 / 21 (10 %) | 0.93 | 4.4 | 6 / 8 | 19 | 2 | 99 / 89 | 53 % |
| route A, nomids | 8 / 8 | 17 / 19 (89 %) | 0 / 19 | 0.91 | 4.3 | 6 / 8 | 18 | 4 | 95 / 120 | 44 % |

The corridor flies clean with the mids (no hit, half its windows landing on their cell, no bail-out into a pool) at a flown
share of 50 % against 64 % without them. Route A's hit of 4.3 to 4.4 (two burns of eight, the same window) is not a
burn-branch matter (decision 0073 saw 3.0 there). The 70 % flown share and the no-hit-over-3 bars are not met.

**On the server** (bds-fly2, BDS 1.26.60.6; `fly-cave.test.ts`, `FLY_CAVE_STYLE=1 FLY_CAVE_RUNS=5`; the replica with its
surroundings: 864 terrace chunks and the shell in 1 597 fills from 23 teleport stops, 373 s; the box itself 30 s). Trip C
(`!fly` from the home pad, 660 blocks, to cave_start), five runs while a 4-worker bench loaded the PC:

| run | arrived | off | s | rockets | damage | corrections | the corridor | the way in |
|---|---|---|---|---|---|---|---|---|
| 0 | yes | 0.1 | 125 | 7 | 2.7 | 8 | partial (fly 871, walk 20), the second search found walk 40 in 1 ms: joined fly 871 + walk 60 | the cruise to the walk's start held ("only 2 851 of 4 848 columns loaded"), none confirmed, `landed_off` 28 blocks off; the re-plan walked 87 in (54 ticks in water) |
| 1 | yes | 0.1 | 122 | 7 | 0 | 5 | partial (fly 885), the second search found fly 10 in 0 ms: joined fly 895 | the opening, 15 under the rim: "a pit floor 15 deep (2 cells), the brake landing simulated in from 0"; landed 0.02 from the centre, touchdown 0.20 a tick; the last blocks walked |
| 2 | yes | 0.1 | 122 | 7 | 0 | 7 | the same | the opening: landed 0.01 off, touchdown 0.25 a tick |
| 3 | yes | 0.1 | 100 | 7 | 0 | 5 | partial (fly 875), the second search found fly 13 + walk 10: joined | the opening: landed 0.01 off, touchdown 0.19 a tick; walk 10 |
| 4 | yes | 0.2 | 139 | 8 | 0 | 6 | found at once (fly 894) | the opening, 5 under the rim: held over it until its chunk loaded (5 ticks), landed 0.01 off; then one window of 54 flown (proofs partial at 2 s under the load, cut back), bailed out 1.4 off after a correction, 0 hits, the rest walked (140 ticks in water) |

Four of five came down through the roof opening onto the floor under it within 0.02 of the cell and without a scratch; before
this decision every run landed on the surface beside the cave. The one that took the layer's walk way in landed off because the
landing cell's columns were not loaded when the cruise had to choose.

flyC (cave_start to cave_end on the layer's corridor), five runs with the machine loaded (180 s cap) and five alone (300 s cap):
**0 of 10** arrived, 0 damage, 0 windows flown. The replica's layer plans the corridor out through the cave's roof opening
(`leg 1 (fly 184): under 52 -> y 16x15, sky 49 -> y 16x13, under 84`), where the fixture and the offline replica source plan
one underground stretch of 186. The first window's proof (up to the opening, 10 goals) runs out of its 2 s (6 000 to 6 900
expansions, 1 of 3 goals in the first piece) and the body walks to the window's first goal, where every takeoff primitive hits
("the open list emptied", 8 expansions: a pool or a low spot); the cruise out and down the second opening lands 0.01 from its
cell every time ("13 under the rim"), and the last 84 blocks, the cave's pools, are walked and fail `unreachable` until the
re-plans run out (8 walks a run).

The regressions (bds-fly3 for fly-route and fly-corridor, bds-fly2 for the rest):

| suite | result |
|---|---|
| fly-route | 3 of 3 green |
| fly-corridor | 5 of 5 green |
| fly-land | 5 of 5 green |
| fly-course, FLY_AREA 71520,69472 | 7 of 8 (the slalom); main on the same area: 8 of 8 (decision 0073's run of main there: 7 of 8, the slalom) |
| fly-course, FLY_AREA 66400,70496 | 7 of 8 (the rings); main: 7 of 8 (the rings) |
| fly-course, FLY_AREA 63328,66400 | 7 of 8 (the slalom); main: 8 of 8 |

The course runs shared the CPU with the offline benches; main's reference runs on bds-fly3 failed at the build (that server's
truth pack has no `course` command) and ran on bds-fly2. The open-air drivers share with the cave style only the planner's
branches and the speed rule, which only refuse edges.

## Open points

- flyC does not arrive on the replica (0 of 10): the replica's layer plans the corridor out through the roof opening and back
  in through a second one where the fixture's layer stays underground; the two sources differ only in what the fly-over's
  world cache recorded, and why the layer prefers the sky there is not understood. The walk through the pools that follows
  fails `unreachable`, and the first window's proof (a climb to the opening, 10 goals) wants more than 2 s.
- The hits left: 8.3 once on wide-106 and 2.9 twice on wide-109 with the mids; route A's 4.3 to 4.4 with or without them (the
  same window every time: not a burn-branch matter and not a speed one; its trace is the next look).
- The flown share: the mids walk what they cannot prove; a slow way through the windows whose plans fired a rocket next to a
  wall (the creep, a glide turn) is what the planner lacks.
- The first corridor is partial by construction for a covered goal; the second search fixes the trip, not the search.
- A walk leg's start as the cruise's landing: trip C's run 0 landed off because the cell's columns were not loaded when the
  cruise had to choose; the rim hint covers y openings only.
- Server corrections: not measured beyond the replica's 5 to 8 a cruise.
