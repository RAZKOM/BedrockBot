# 0073: Tracking in tight passages (flight v2, Track F7)

Date: 2026-11-07. Status: accepted, shipped OFF (`flyCave off`, as [0069](0069-cave-flight.md) and [0071](0071-tight-cave-flight.md)
left it). Builds on [0071](0071-tight-cave-flight.md) (the search in pieces, the re-timed reference, the bail-out within the
commit horizon), [0069](0069-cave-flight.md) (the cave style, the proofs, the bail-out) and [0058](0058-flight-planner.md)
(the planner, the tracker). Details and numbers: [../flight.md](../flight.md) "Tight passages (Track F7)".

## Context

Track F6 left the cave style flying 44 to 50 % of the owner's cave with 0 to 0.35 of damage a trip, and the generator set 84 to
93 % clean with a worst hit of 11 to 13 and one fatal trip in the nodes-bound run: in 3 to 4 wide passages the tracker lost a
proven plan under a burn other than the plan's nominal faster than the bail-out stopped it, and nearly every window ended in a
bail-out rather than on its landing cell. Measured first, window by window, with the tracker's own view of every tick (the
bench's trace: the reference matched, the plan's control, the burn believed):

- **The windows were not lost to the walls but to the reference.** A burn read as ended early re-flew the plan with that burn
  (F6's `retime`); where the re-flown controls hit, the reference stayed nominal, boosted on away from the unboosted body, and
  the error bail (1.0) stopped a body that was tracking at 0.00 three ticks before, in the open (5 of 5 bail-outs of one
  tight-107 trip). Where it was adopted, the next re-timing gave the rockets read earlier their nominal back and the reference
  jumped 1.5 off the body.
- **The plans' rockets were never fired when they were planned.** The search fires a rocket in a burn's tail (F4a: from 9 ticks
  after the one before) and plans a fresh boost from it; the corridor driver and the bench held every rocket until the running
  burn's end. The plan's reference boosted on, the body did not, and the window bailed out "off the plan".
- **"Robust by construction" was not robust.** The proofs' plans re-flown open loop hit at the burn's own extremes (tight-107's
  first window: 9 and 21 both hit about 20 ticks after the first rocket), because the search in pieces started every piece from
  a plain replay of the one before, without the burn branches; and even in one search the burns between the branches hit the
  margin (the controls are a timetable: a body the burn carried farther takes a bend late).
- **The bail-out was decided on the reference, not the body**, and it dropped the body wherever it stopped: on the owner's cave
  13 of 25 bail-outs sank into pools, and a body in a pool has no takeoff.
- **The landing was replayed, not flown.** The plan's last edges are the brake landing's station-keeping law recorded open loop;
  the real body, a little off, hovered down 0.5 to 1.6 beside its cell and bailed out or sank into the pool next to it.

## Decisions

1. **The tube controller** (`tracker.ts`, `TrackerRules.tube`, on in the style). The body is matched to the plan by POSITION
   (up to LOCATE_AHEAD 8 states ahead of the time index, never behind the last match), the horizon's tracking cost is the
   distance to the nearest reference point round the tick (the path, not the timetable), the candidates hold a yaw or pitch
   offset over the whole horizon besides the first tick, and when the plan's own control collides within the horizon, wider
   offsets (25 to 70 degrees, held) are tried before the brake.
2. **The body's own forecast decides the bail-out.** Every tick the control chosen is re-flown at PLAN_CLEAR_MIN (a collision,
   not the margin) over the horizon with the plan's controls after it; a collision within the commit horizon, at any speed,
   brakes now (a brake 3 ticks before a wall halves the hit; a slow touch may be a pool). The reference's own collision course
   (F6) no longer bails under the tube; the re-timed reference is adopted also where the plan's controls hit (the hazard asks
   for a complete plan once), and every candidate hitting the margin asks for a plan once per plan.
3. **The burns read are remembered per rocket** (`burnsRead`): a re-timing re-flies the plan with every burn read so far.
4. **A plan asked from ahead is dropped when it starts over NEXT_PLAN_FAR (1.5) from the body** when it is due or comes back
   late: the reference moved since (a re-timing), and adopting it put the body 4.5 off at once.
5. **The landing is flown closed loop** (`settleControl`): a slow body (under 0.5) within 4 of its landing cell and above its
   top flies the brake landing's law from its real state: the station keeping at pitch -30 while faster than 0.35 (the height
   held), the look at the cell nose up (pitch -15: 0.4 a tick for 0.07 of sink) while farther than 0.6 from it, the station
   keeping's flip over it.
6. **The bail-out's sink creeps onto a dry floor** (`TrackerOptions.floor`, `sinkTarget`): the first solid under the body's
   column when it is a floor, else the nearest column within SINK_REACH (3) whose first solid is a floor with air at the body's
   height and down to it and no more than 6 below; the creep is the settle's. The corridor wiring and the bench pass the floor
   query (the real solids; water is solid to the grid only).
7. **A rocket goes when the tracker asks for one** (`drive.ts`, the bench), a burn still running or not, as the open-air route
   driver fires: the tracker's belief applies the plans' rule (none before the burn's earliest end) and the loop extends the
   boost to the later end (F0: the union of the two lifetimes). The bench ends the belief's burn with the last rocket's removal,
   as the loop does.
8. **The pieces carry the burn branches** (`search.ts planPieces`, `primitives.ts replay(..., branches)`): a piece starts from
   the piece before re-flown with the branches on, so its edges are swept for the bodies the earlier rockets may have left
   behind or ahead. The in-between burns still hit the margin open loop (the controls are a timetable); the tracker is what
   keeps the body off the walls, and the plans' robustness is a statement about room, not a guarantee.
9. **`blockedBail`** (`TrackerRules`): F5b's bail-out on a blocked complete plan whose re-plan is partial is a rule with a
   switch, measured both ways (flight.md's tables say which the style keeps).
10. **The burn may end now** (`END_FORECAST` 3): while the burn may end, if no candidate (the wide ones included) keeps clear of a
    WALL for 3 ticks without the boost, the brake begins now. A plan's brake or turn flown under the boost met the wall when the
    burn's last tick was plain, 7 to 11 of damage one tick after a clear forecast. The floor is not a wall (the plan's dive in a
    clean bore sinks to it without the boost and a nose-up candidate pulls out of it).
11. **`bailError` needs LOST_TICKS 3 ticks over** under the tube: a re-timing moves the reference, not the body, and the horizon
    converges in a few ticks.
12. **A portal behind the body's progress along the stretch counts as passed** (`stretches.ts progressAlong`, `PROGRESS_FAR`; Track
    R1's file, one rule added and flagged to R1): the owner's corridor crosses a z face and comes back to that z 37 blocks on, and
    every window laid from the landing there flew back to the face and landed where it took off (windows 2 to 6 of a trip).
13. **The bench counts what the brief asks**: windows that landed on their cell (`landed`), the tracker's worst tick (ms), and a
    trace with the tracker's view of every tick (`TrackerOutput.debug`), with a fixed latency for reproducible runs.

## Consequences

The numbers are in ../dev/flight-caves.md "The tube controller". In short: on the owner's cave the corridor flies with 0 damage in 7 of
8 runs of every row (one hit of 4.2 to 5.0 in one burn when it hits, the same spot) and route A with one hit of 3.0 in one burn,
never fatal; the windows land on their cells 20 to 30 % of the time (13 % before, nearly all bail-outs) and the flown share is 50
to 59 % honest blocks (F6's 44 to 50 % counted windows flown back and forth); the generator set is 92 % clean with 0 fatal trips
(85 %, 1 fatal before), a worst hit of 9.7 (12.8) and 73 % of the flown caves' blocks flown (59 % of the set's); the tracker's tick
costs 5 to 18 ms at worst on this PC. On bds-fly2 route A arrives 22 of 22 three times with 0, 0 and 1.0 of damage, its two flown
windows bailing out before their cells after corrections of 1.2 to 1.3. The 95 % and under-4 bars of the set and the 70 % flown
share of the owner's cave are not met; what caps each is named in the open points, and `flyCave` stays off.

## Not done

- A planner that prices speed by clearance (or refuses rocket edges in tight sections): the hits left are a brake or a turn at
  full speed next to a wall whose margin a burn's last tick eats; the tracker can halve them, not remove them.
- The executor's cut-back and walk target when a proof is partial after a landed window (Track R1): the owner's cave's second
  half is walked for it.
- A bench with the server's corrections; the dry sink's choice read off the server.
- The planner's robustness as a guarantee: the branches now cross the pieces, but the in-between burns hit the margin open loop
  by construction (a timetable of controls); the tracker is what keeps the body off the walls.

## Measured

How it works: [../dev/flight-caves.md](../dev/flight-caves.md) "The tube controller", "The bail-out".

**First, the bench's trace of every tick** (fixed worker latency of 12 ticks; the owner's cave corridor at burns 9 / 15 / 21
and tight-107, medium-105 and medium-108 at 12 / 15 / 21):

- In a tight-107 trip all 5 windows bailed out 1.0 to 1.3 off the plan in the open: the error grew 0.05, 0.50, 1.21 in three
  ticks before the brake. Where a re-timing was adopted, the next gave the rockets read before their nominal back and the
  reference jumped 1.5 off a body tracking at 0.00.
- The held rockets: tight-107 at burn 15 had 6 ticks of "the plan's tail hits for an end of the burn", one held rocket a
  tick. The open-air route driver (`route/live.ts`) never had the condition.
- The proofs' plans re-flown open loop (`robust.ts flyBranch`): tight-107's first window, the first rocket at 9 and at 21,
  both hit about 20 ticks on; medium-108's single rocket at 10 to 20 hit at 15 to 40 ticks; one search of the same window: 9
  and 21 clear, 10 to 16 hit the margin at ticks 16 to 20.
- The landing replayed: on the owner's cave windows reached their last goal and stopped short, 0.5 to 1.6 off, then bailed
  out or sank into the pool next to the landing cell; 13 of 25 bail-outs sank into pools.
- The pieces of the tube on the traced trips: a match that could go back a tick made a body sinking beside a descending path
  match earlier and earlier states; the forecast with the last control repeated bailed every window out 8 ticks before its
  cell; the second window of the owner's corridor sank into a pool at 0.2 a tick (hence a brake at any speed); the straight
  bore of the shortcut proof lands at 21 where decision 0069 stopped 6 short; the burn-may-end cases took 7 to 11 of damage
  one tick after a clear forecast (medium-105 at the random burns of seed 8, wide-106 at 18); a first version without the
  wall / floor distinction bailed every bore flight out of its dive; 4.5 and 11 blocks "off the plan" were plans from ahead
  adopted late; route A at 18 went 0.43 then 1.15 off after a re-timing, bailed, sank 9 blocks into a pit and walked the rest
  (hence `LOST_TICKS`); the owner's corridor at 15 landed 4 of 6 windows on their cells with the settle (0 of 5 before); every
  window laid from the landing by the re-crossed z face flew 79 blocks back to it and landed where it took off (windows 2 to
  6 of a trip, the same cell both times).

**The cave set** (`scripts/cave-gen-bench.ts --mode corridor --burns all --ms 100000`; the layer's corridor, 8 burns a
cave, nodes-bound; runs of the same code still differ by the worker's latency). "the flown 9" are the caves the layer's
corridor flies (tight-101, medium-102 and tight-104 are walked by the layer, 24 trips at 0 damage in every row). The rows
are stages of the code; the last is the style as shipped.

| code | caves | arrived | fatal | legs clean | landed | damage a trip | worst hit | trips at 0 | bail-outs | flown / walked a trip |
|---|---|---|---|---|---|---|---|---|---|---|
| **decision 0071's code** | 12 | 96 / 96 | **1** | 202 / 237 (85 %) | 35 / 237 (15 %) | 1.38 | 12.8 | 66 / 96 | 201 | 120 / 86 (58 %) |
| the tube (position match, held offsets, forecast bail, re-timed reference adopted) | 12 | 96 / 96 | 0 | 207 / 232 (89 %) | 45 / 232 (19 %) | 0.74 | 9.7 | 74 / 96 | 196 | 126 / 93 |
| + the burns read per rocket, the settle, the dry sink, the wide offsets, `blockedBail` as a switch | 12 | 96 / 96 | 0 | 204 / 228 (89 %) | 36 / 228 (16 %) | 0.82 | 11.2 | 78 / 96 | 192 | 133 / 91 (59 %) |
| + a plan from ahead dropped only when adopted late, the stretch's progress rule, `bailError` over 3 ticks, the burn-may-end check | the flown 9 | 72 / 72 | 0 | 167 / 189 (88 %) | 30 / 189 (16 %) | 0.94 | 10.7 | 54 / 72 | 164 | 145 / 51 (74 %) |
| the same, `blockedBail` off | the flown 9 | 72 / 72 | 0 | 168 / 187 (90 %) | 34 / 187 (18 %) | 0.94 | 10.7 | 57 / 72 | 155 | 147 / 49 (75 %) |
| **the style as shipped** (+ the burn-may-end check over 5 ticks, a riser under a dive a wall, `blockedBail` off) | the flown 9 | 72 / 72 | 0 | 194 / 212 (92 %) | 36 / 212 (17 %) | 0.91 | 9.7 | 55 / 72 | 181 | 140 / 53 (73 %) |

Over the whole set the shipped style is 96 of 96 arrived, 0 fatal, 92 % of legs clean, 79 of 96 trips at 0 damage, 59 % of
the set's blocks flown. Per cave (8 burns each):

| cave | legs clean | landed | damage a trip | worst hit | trips at 0 | bail-outs | flown / walked |
|---|---|---|---|---|---|---|---|
| wide-103 | 9 / 11 (82 %) | 1 / 11 | 0.41 | 2.9 | 6 / 8 | 10 | 103 / 80 |
| medium-105 | 17 / 19 (89 %) | 1 / 19 | 0.51 | 3.7 | 6 / 8 | 18 | 104 / 51 |
| wide-106 | 25 / 26 (96 %) | 7 / 26 | 0.16 | 1.3 | 7 / 8 | 24 | 155 / 37 |
| tight-107 | 28 / 30 (93 %) | 5 / 30 | 1.33 | 9.3 | 6 / 8 | 26 | 188 / 46 |
| medium-108 | 42 / 43 (98 %) | 7 / 43 | 0.76 | 3.9 | 7 / 8 | 36 | 196 / 39 |
| wide-109 | 21 / 24 (88 %) | 3 / 24 | 1.33 | 5.3 | 5 / 8 | 21 | 114 / 30 |
| tight-110 | 8 / 8 | 3 / 8 | 0 | 0 | 8 / 8 | 5 | 49 / 106 |
| medium-111 | 22 / 23 (96 %) | 5 / 23 | 0.06 | 0.5 | 7 / 8 | 18 | 140 / 62 |
| wide-112 | 22 / 28 (79 %) | 4 / 28 | 3.64 | 9.7 | 3 / 8 | 23 | 208 / 30 |
| tight-101, medium-102, tight-104 | walked by the layer | | 0 | 0 | 24 / 24 | 0 | 0 / 129 to 177 |

Decision 0071's per-cave worst hits on the same caves were 7.5 to 12.8 with two fatal trips at `bailError` 1.5 and 8.1 to
11.1 at 1.0; tight-107 and tight-110 are at 93 and 100 % clean. The worst tracker tick over the 96 trips: 9.9 ms on the PC.
The hits left, traced to their tick (medium-111 10.7, tight-107 8.5 and 11.6, medium-105 11.2, wide-106 6.9), are one
mechanism: a plan's brake or turn at 1.4 to 1.6 a tick in a 3 to 4 wide passage that relies on the boost's last ticks, with
the burn ending 1 to 3 ticks before the plan's nominal; the body meets the wall one tick after a clear forecast. The
burn-may-end check took tight-107's trip of seed 7 from 20.1 (a death) to 11.7 and then to 0. The bars of 95 % clean legs
and a worst hit under 4 are not met; 0 fatal, 100 % arrived and the flown share (74 to 78 % of the flown caves' blocks, 58 %
of the set's) are.

**The owner's cave** (`scripts/cave-real-bench.ts --mode corridor,routeA --burns all`, 8 burns a row; nodes-bound and at
the live budget, 600 ms in flight, 2 s standing; two runs of the same code where there are two):

| run | arrived | legs clean | landed | damage a trip | worst hit | trips at 0 | bail-outs | water | flown / walked | flown share | worst tracker tick |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **corridor, decision 0071's code**, nodes-bound | 8 / 8 | 30 / 30 | 4 / 30 (13 %) | 0 | 0 | 8 / 8 | 25 | 13 | 179 / 140 | 56 % (windows flown back and forth included) | - |
| corridor, the tube, nodes-bound, run 1 | 8 / 8 | 13 / 13 | 3 / 13 (23 %) | 0 | 0 | 8 / 8 | 11 | 2 | 112 / 90 | 55 % | 4.8 ms |
| corridor, the tube, nodes-bound, run 2 | 8 / 8 | 15 / 16 (94 %) | 3 / 16 (19 %) | 0.53 | 4.2 | 7 / 8 | 13 | 5 | 120 / 89 | 57 % | 6.7 ms |
| corridor, the tube, `blockedBail` off, nodes-bound | 8 / 8 | 14 / 14 | 3 / 14 (21 %) | 0 | 0 | 8 / 8 | 12 | 3 | 121 / 84 | 59 % | 7.0 ms |
| corridor, the tube, `bailError` 1.5, nodes-bound | 8 / 8 | 11 / 11 | 2 / 11 (18 %) | 0 | 0 | 8 / 8 | 10 | 3 | 110 / 82 | 57 % | 6.2 ms |
| corridor, **the style as shipped**, nodes-bound | 8 / 8 | 18 / 19 (95 %) | 4 / 19 (21 %) | 0.62 | 5.0 | 7 / 8 | 16 | 7 | 142 / 81 | 64 % | 7.8 ms |
| corridor, the tube, **live budget**, run 1 | 8 / 8 | 10 / 10 | 3 / 10 (30 %) | 0 | 0 | 8 / 8 | 8 | 3 | 97 / 96 | 50 % | 4.7 ms |
| corridor, the tube, live budget, run 2 | 8 / 8 | 12 / 12 | 3 / 12 (25 %) | 0 | 0 | 8 / 8 | 10 | 4 | 102 / 95 | 52 % | 9.6 ms |
| corridor, **the style as shipped**, live budget | 8 / 8 | 13 / 13 | 4 / 13 (31 %) | 0 | 0 | 8 / 8 | 10 | 2 | 107 / 97 | 52 % | 7.6 ms |
| **route A, decision 0071's code**, nodes-bound | 8 / 8 | 21 / 22 (95 %) | 0 / 22 | 0.49 | 3.9 | 7 / 8 | 22 | 12 | 84 / 99 | 46 % | - |
| route A, the tube, nodes-bound, run 1 | 8 / 8 | 13 / 14 (93 %) | 0 / 14 | 0.38 | 3.0 | 7 / 8 | 14 | 1 | 69 / 102 | 40 % | 8.5 ms |
| route A, the tube, nodes-bound, run 2 | 8 / 8 | 13 / 14 (93 %) | 0 / 14 | 0.38 | 3.0 | 7 / 8 | 13 | 2 | 75 / 100 | 43 % | 11.3 ms |
| route A, the tube, `blockedBail` off | 8 / 8 | 13 / 14 (93 %) | 0 / 14 | 0.38 | 3.0 | 7 / 8 | 14 | 1 | 69 / 102 | 40 % | 8.7 ms |
| route A, the tube, `bailError` 1.5 | 8 / 8 | 16 / 17 (94 %) | 0 / 17 | 0.38 | 3.0 | 7 / 8 | 16 | 3 | 71 / 107 | 40 % | 5.8 ms |
| route A, **the style as shipped**, nodes-bound | 8 / 8 | 13 / 14 (93 %) | 0 / 14 | 0.38 | 3.0 | 7 / 8 | 13 | 2 | 75 / 99 | 43 % | 9.0 ms |
| route A, the tube, live budget | 8 / 8 | 12 / 13 (92 %) | 1 / 13 (8 %) | 0.38 | 3.0 | 7 / 8 | 12 | 0 | 64 / 103 | 38 % | 11.1 ms |
| route A, **the style as shipped**, live budget | 8 / 8 | 12 / 13 (92 %) | 0 / 13 | 0.38 | 3.0 | 7 / 8 | 12 | 1 | 66 / 102 | 39 % | 7.3 ms |

The damage bars hold on the owner's cave: the corridor is at 0 damage in 7 of 8 runs of each row (one hit of 4.2 to 5.0 in
one run of six: the second window's turn at 1.4 a tick under a 12-tick burn, the wall 2 ticks after the burn's end was read;
the same spot every time), route A has one hit of 3.0 in one burn of eight in every row (the same window), never fatal. The
flown share does not reach 70 % and the tracker no longer caps it: after the first window lands on its cell (the cut landing
of the first 91 blocks), the next window's proof is partial (6 of 7 goals, the landing after the 16-block climb through the
chunk-border faces), the cut back gives no shorter window and the executor's unproven rule walks to the stretch's end (82
blocks); route A's first window (42 blocks, the landing its only goal) bails out at 1.0 to 1.2 off, sinks 9 blocks into the
pit under it and the executor walks the rest of the stretch (108 blocks). Decision 0071's 44 to 50 % was flown back and
forth (500 blocks flown for a 186 cave); with the progress rule the share is what the proofs allow: 50 to 59 % on the
corridor, 38 to 43 % on route A. Landed windows: 3 of 10 to 16 on the corridor (0 of 30 to 4 of 30 before), none on route A.
`blockedBail` off and `bailError` 1.5 change nothing measurable here; the cave set's table decided `blockedBail` off.

**On the server** (bds-fly2, BDS 1.26.60.6): `fly-cave.test.ts` flyA (route A leg by leg as corridor trips,
`FLY_CAVE_STYLE=1`), three runs, the benches running on the PC meanwhile:

| run | arrived | damage | windows flown | rockets | ticks in water | time | how the windows ended |
|---|---|---|---|---|---|---|---|
| 1 | 22 / 22 | 0 | 2 (legs 0 and 1) | 4 | 1 317 | 380 s | 1.3 off the plan after a correction of 1.26 (the brake, the sink); the forecast's bail at 0.37 a tick 6 ticks before a collision |
| 2 | 22 / 22 | 0 | 2 | 4 | 2 025 | 330 s | a blocked plan with a partial re-plan (`blockedBail` still on in this run), the sink into the pool and 900 ticks in it before the tick cap; 2.2 off after a correction of 1.21 |
| 3 | 22 / 22 | 1.0 | 2 | 3 | 1 299 | 274 s | 1.3 off the plan; the forecast's bail 1 tick before a collision at 0.75 a tick (2 local hits, 1.0 of damage) |

Route A on the replica is mostly the layer's walk legs: the corridor planner chooses `walk` for legs 3 to 21 (the pools and
the climb), so only the first two legs lay windows (45 and 35 blocks), and both bail out before their cell in every run: the
body left its plan by 1.3 to 2.2 after a server correction of 1.2 to 1.3, or the forecast stopped it 6 ticks early at 0.37 a
tick. Nothing hit hard (1.0 in one of 66 legs), nothing died. Run 2's live stretch had no end for a glide that ended in
water (`drive.ts` ends it now).

The regressions (the two load-sensitive suites again with no bench running; the first runs were under four to six bench
workers):

| suite | server | result |
|---|---|---|
| fly-route | bds-fly3 | 3 of 3 green |
| fly-land | bds-fly2 | 5 of 5 green |
| fly-corridor | bds-fly3 | 5 of 5 green quiet; under load 3 of 5 (the coarse layer's 4 s corridor search bound: "search limit hit (4000 ms)") |
| fly-course, FLY_AREA 71520,69472 | bds-fly2 | 7 of 8 (rings, the ms budget bound under load); main: 7 of 8 (the slalom) |
| fly-course, FLY_AREA 66400,70496 | bds-fly2 | 7 of 8 (rings); main: 7 of 8 (rings) |
| fly-course, FLY_AREA 63328,66400 | bds-fly2 | 8 of 8 green quiet; under load 7 of 8 (rings: every plan partial, "the ms budget ran out"); main: 8 of 8 |

The open-air drivers carry no cave rules; what they share is `replay`'s optional branches (default off) and the search's
pieces (the cave style's only).

## Open points

- The hits left are the plans', at full speed next to a wall: a brake or a turn at 1.4 to 1.6 a tick in a 3 to 4 wide passage
  that relies on the boost's last ticks, with the burn ending 1 to 3 ticks early. The tracker flies the candidate safe with
  and without the boost and brakes when there is none, which halves the hit or removes it on the traced trips; the margin is
  the planner's to make (price speed by clearance, or refuse rocket edges in tight sections, so that a burn's last tick is
  worth half a block, not two). Decision 0074's mid burns took this up.
- The flown share of the owner's cave is capped by the proofs and the executor (`executor.ts` cut-back and walk target), not
  the tracker.
- Server corrections of 1.2 to 1.3 blocks put the body 1.3 to 2.2 off its plan on bds-fly2 (none in the bench): the
  `bailError` rule stops the body there. A bench with the Realm's corrections (decision 0069 measured 0.7 to 0.8 in normal
  flight) would say whether the three-tick rule should be longer or the correction folded into the reference.
- Landed windows are 15 to 50 % per cave on the set and 20 to 30 % on the owner's corridor: most windows still end in a
  bail-out, now mostly the forecast's rather than the error's.
- The progress rule in `stretches.ts` closes the bench's trip-level loop (windows laid back to a re-crossed portal plane);
  the file's owner may prefer another form of it.
- GPU work: none; the benches run in minutes on worker threads and the tracker's tick costs 5 to 18 ms at worst on the PC.
