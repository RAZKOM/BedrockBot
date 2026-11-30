# 0071: Tight cave flight (flight v2, Track F6)

Date: 2026-11-07. Status: accepted, shipped OFF (`flyCave off`, as [0069](0069-cave-flight.md) left it). Builds on
[0069](0069-cave-flight.md) (the cave style: proofs before takeoff, the bail-out, the rules), [0068](0068-real-cave-benchmark.md)
(the owner's cave as a fixture and a replica), [0067](0067-long-range-flight.md) (the corridor executor, the windows) and
[0058](0058-flight-planner.md) (the planner, the tracker). Details and numbers: [../flight.md](../flight.md) "Tight cave
flight (Track F6)".

## Context

Track F5b made cave flight safe and left it mostly walking: on the owner's cave 39 blocks of 186 were flown, route A
flew 2 of 22 legs, the shortcut was never proven, and on the generator set 80 % of the flown windows were clean against
a bar of 95 %, with a worst hit of 10.7. The owner asked whether the bot flies the cave or only finds its way through it,
and wants it to fly. Measured first on the owner's cave (the fixture, `scripts/cave-real-bench.ts`):

- The proofs failed for want of search, not of plans. A 75-block window with 7 goals has a complete, burn-robust plan,
  but one search through all its goals needed about 100 000 expansions (30 s on this PC) to find it, against the 80 000
  nodes (2 000 to 4 500 expansions) of the proof's budget: the lattice holds every speed and heading of every half-block
  cell the body may be in, and a landing right after a fast passage sends the search back through all of them.
- The hits of a proven plan came from the burn. The plan is robust to the burn's extremes (the branches at 9 and 21
  ticks); a 12-tick burn carries the body between them, where the plan's controls run into a wall the nominal path
  misses, and the tracker had no way to know (tight-107: 12 of damage, 3 ticks after the burn's end was read).
- A standing body next to a wall takes off through the margin (a proven plan with clearance 0.09 took 5.2 on the way
  out), and the planner flew through the cave's pools because water was air to it (3 of 6 windows of one trip ended in
  the water floors).
- The M4 the live bot runs on expands the same searches 1.2 to 1.3 times faster than this PC (`scripts/route-speed-bench.ts`,
  the same requests on both machines: 244 against 277 to 329 ms, 999 against 1 204 to 1 355 ms), so this PC's millisecond
  budgets are the conservative ones for it; the bench keeps them.

## Decisions

1. **The search runs in pieces** (`route/search.ts planPieces`, `RouteRequest.pieces`; the style's `pieces` 3). The
   goals are searched a few at a time, each piece from the state the piece before ends in, the plans joined into one
   (the controls in order, the states re-flown from the start). A piece that comes back partial is searched once more
   together with the piece before it, from the state before them (room to come in slower), then the joined plan is the
   partial plan. The 75-block window above completes in 300 to 1 200 ms in pieces of 3 against 30 s in one search; the
   straight-line heuristic in pieces completed every window of the corridor's first half. The pieces are each robust to
   the burn by construction (a burn still running at a boundary is branched from the boundary); the first piece's
   takeoff edges keep the standing start's rule.
2. **A geodesic distance field for the heuristic was built and measured off** (`route/field.ts`, `RouteRequest.geodesic`,
   the style's `geodesic` false). A breadth-first distance through the cells the body fits in, one field per goal,
   chained. It was first pulled into one-cell cracks of the cave's walls (the field over every air cell), then, over the
   cells the body fits in, it still completed fewer proofs than the straight line with the search in pieces (the 96-block
   window: 2 764 expansions against 886; the whole stretch 14 of 22 goals against 18) and its plan touched the wall of a
   clean 3 x 3 bore at burn 9 where the straight line's did not. It stays in the code, off, with its guard tests.
3. **The tracker re-times the plan to the burn it reads, when that is safe** (`tracker.ts retime`, `rules.retime`). A
   burn read off the body as ended early or running on re-flies the plan's controls with that burn (`primitives.ts
   replayBurns`) and, when the re-flown reference sweeps clear, the body is tracked against it (error 0.00 in the guard
   test where the nominal reference drifts away). When it hits a wall ahead, the reference stays nominal and the plan
   counts as blocked at that tick (`burnHazard`). Adopting the re-timed reference without the check made the set worse
   (2 fatal trips: the body followed a reference into a wall).
4. **A plan on a collision course within the commit horizon bails out at once** (`tracker.ts`, with `completeOnly`):
   the worker's answer comes 12 ticks later and the horizon's perturbations cannot steer round a wall in a 3-wide
   passage, so a complete plan whose reference hits a solid (within PLAN_CLEAR_MIN, not the margin: a re-timed reference
   that grazes the floor before its settle must not stop the body) `commitTicks` (12) or fewer ticks ahead brakes now.
   A re-plan asked because the plan's tail hits for an end of the burn (`burnUnsafe`) wants a complete answer (a partial
   one bails), as a blocked plan does; F4a's held candidates for that case (a yaw up to 90 off the heading) are not
   flown under the cave rules (they took a body tracking at 0.00 off its plan by 1.3 in one tick), and the burn's ends
   are judged on half the margin there. `bailError` is 1.0 (F5b's 1.5): on the set with the proofs completing, 1.5 gave
   79 % clean legs and 2 fatal trips, 1.0 gave 84 % and none at the same flown fraction. The burn read's off-by-one is
   fixed: the last nominal tick no longer reads as "burns on past the plan" (two spurious re-plans a nominal burn
   before), and a rocket the driver held (`TrackerChain.fireHeld`) no longer burns in the belief.
5. **A proof must keep clear of the walls at the takeoff** (`executor.ts proveClearMin`, the style's 0.15): a complete
   plan whose least clearance is under it is no proof; the executor walks to the window's first goal and asks again
   from there (a body standing against a wall does not take off there).
6. **The bore margin in a 3-high passage, the extra only where there is room** (`style.ts caveMargin`, `marginExtraFrom`
   4): F5b's extra 0.1 on every window cost the tight proofs (the shortcut window: 496 expansions at 0.3, 27 000 at 0.4;
   tight-107 walked at 0.4 everywhere and flew at 0.3). A wider landing zone (`landReach` 4) was measured and refused: in
   a 3-wide bore the zone is the whole floor and the plan lands beside the wall (7 scrapes at burn 21 in a clean bore).
7. **Water is an obstacle to the flight, and no floor** (`corridor/cave.ts`, `commands-fly.ts` route grid and ports,
   `stretches.ts standable(..., floor)`): the planner's grid has water as solid (a glide ends in it: no plan through or
   into a pool, the margin kept over its surface), the windows' standing cells (`standable`, `mouthCell`, `landingGoal`,
   `standableNear`) take a separate `floor` query for what the body stands on, so a cell over a pool is no landing and a
   body in a pool no takeoff (ADR 0068's rule). The shortcut's branch waypoint stands in a pool: the proof from it finds
   no edge at all until the body walks to a dry cell.
8. **The shortcut proof proves the plan first** (`cave/proof.ts`): each window's plan from standing (in pieces, at the
   proof budget) is the first plan of the proof flights, which fly it over the burn's nominal, shortest and longest. Before,
   the proof flights planned in the air with 2-second plans 40 ticks late and never landed.
9. **The e2e flies the brief's two trips** (`fly-cave.test.ts` flyC, flyS): cave_start to cave_end on the layer's
   corridor FLY_CAVE_RUNS (5) times, and the shortcut as a waypoint route (cave_5, cave_shortcut, cave_end) 3 times
   after the model's proof of it.

## Consequences

The numbers are in ../dev/flight-caves.md "The search in pieces" (the owner's cave over 8 burns, the generator set, the
e2e tables). In short: the owner's cave corridor flies 44 to 50 % of its length (F5b: 18 %) with 95 % of its windows
clean and a worst hit of 2.8 over 8 burns; route A as hints 28 to 46 % (F5b: 19 %); the generator set, with the proofs
now completing in the tight caves, is 84 % clean with no fatal trip and a worst hit of 11.1 against the bar of 95 % and
under 4; the shortcut is still not proven (its branch stands in a pool, and from a dry cell the climb to cave_shortcut
has no complete plan with a landing within the budget). The bars not met are the tracker's in 3-wide passages and the
landing after a climb; the proofs are no longer what limits the flying. `flyCave` stays off.

On the replica (bds-fly2) neither new run arrived: the layer's corridor there enters through the open top over the
cave, the cruise lands on the surface by it and no window is laid from the surface (the executor walks to a cell 20
blocks down and the walk fails); the shortcut's branch stands in a pool. The open-air suites (fly-route, fly-corridor,
fly-land, fly-course on three pinned areas against main) are not worse.

## Not done

- The replica's entry: a corridor whose underground stretch starts on the surface over a y opening (the cruise's landing
  cell) lays no window; the executor should land inside (the shaft floor under the opening, as `changeCell` names it for
  a shaft) or let the cruise come down into the opening. The owner's cave on the Realm is entered at cave_start inside.
- The proof of the whole stretch at once (the funnel of the brief): the pieces prove windows of up to 96 blocks; a
  22-goal stretch of 204 blocks reached 18 of 22 goals in 20 s.
- A brake that may be flown while the burn may still run (`brake180.applies` needs `boost.max` 0: no brake for 21 ticks
  after any rocket), which is what a landing a few blocks after a climb needs; the rocket brake and the hover under boost
  are unmeasured on the server.
- Trip C's cruise landing ("no walking path from any landing cell"): not touched.
- The coarse layer's fly switch costs: not changed (the owner's cave is one fly leg of 186 already; the generator caves
  the layer walks outright, 101, 102, 104, 105 and 106, are walked for its corridor, not for the proofs).
- GPU work: none (the benches run in minutes on worker threads).

## Measured

How it works: [../dev/flight-caves.md](../dev/flight-caves.md) "The search in pieces", "The tracker under the burn",
"The windows".

**First, on the owner's cave** (`scripts/cave-real-bench.ts`, the development PC):

- The corridor's first window (75 blocks, 7 goals through two chunk-border faces and a 16-block climb) has a complete,
  burn-robust plan: one search found it after 105 699 expansions in 33.7 s. The proof's 80 000 nodes are 2 000 to 4 500
  expansions (an expansion pushes 17 to 45 children), so the proof came back partial at 5 of 7 goals and the window was cut
  to 20 to 35 blocks or walked.
- The heuristic was not the bottleneck: the straight line and the geodesic field reached the same 5 to 6 of 7 goals at
  80 000 nodes; in pieces the straight line completed the window in 886 expansions (293 ms) against the field's 2 764
  (720 ms), and the whole 204-block stretch in pieces reached 18 of 22 goals with the straight line against 14 with the
  field. The field over every air cell ran through the one-cell cracks of the walls (3 of 7).
- Margin: the shortcut window (5 x 3) completed in 496 expansions at the bore margin 0.3 and needed 27 587 at 0.4; in pieces
  the 96-block window completed at both.
- The planner's speed (`scripts/route-speed-bench.ts`, four generated-cave requests, the nodes budget binding): 277 to 329
  ms on the PC against 244 to 274 ms on the deploy host, 1 204 to 1 355 against 999 to 1 027 ms.

**The search in pieces**, the 75-block window, 7 goals, landing last (80 000 nodes / 8 s):

| search | result | expanded / nodes | ms |
|---|---|---|---|
| one search, straight line | partial 6 / 7 | 7 157 / 80 017 | 1 716 |
| pieces of 3, straight line | complete | 886 / 10 679 | 293 |
| pieces of 2, straight line | partial 6 / 7 (the last piece) | 3 533 / 80 376 | 1 363 |
| pieces of 3, the field | complete | 2 764 / 31 148 | 720 |
| pieces of 3, straight line, margin 0.3 | complete | 1 088 / 12 742 | 339 |
| one search, 1 000 000 nodes | partial 5 / 7 | 65 102 / 1 000 000 | 24 428 |

**The bore margin**: at 0.4 everywhere the set flew 74 blocks a trip with 70 % of its legs clean; at the rule
(`marginExtraFrom` 4) 61 to 96 with 90 to 93 %.

**The owner's cave** (`scripts/cave-real-bench.ts --burns all`: the burns 9, 12, 15, 18, 21 and three random; the live
budget, and "nodes-bound" with `--ms 100000`). The corridor is one fly leg of 186; "water" counts windows whose bail-out
sank onto a pool (0 damage).

| run | arrived | legs clean | damage a trip | worst hit | bail-outs | water | flown / walked blocks a trip | flown share |
|---|---|---|---|---|---|---|---|---|
| **cave_start to cave_end, the corridor**, live budget | 8 / 8 | 18 / 19 (95 %) | 0.35 | 2.8 | 15 | 5 | 111 / 143 | 44 % |
| the same, nodes-bound (`bailError` 1.5) | 8 / 8 | 20 / 21 (95 %) | 0.28 | 2.3 | 19 | 9 | 141 / 141 | 50 % |
| the same, nodes-bound, **the style** (`bailError` 1.0) | 8 / 8 | 19 / 19 (100 %) | 0 | 0 | 18 | 6 | 116 / 148 | 44 % |
| decision 0069's run (3 burns) | 3 / 3 | 3 / 4 | 0.99 | 3.0 | 3 | 0 | 39 / 172 | 18 % |
| **route A as hints**, live budget | 8 / 8 | 10 / 10 | 0 | 0 | 10 | 3 | 41 / 104 | 28 % |
| the same, nodes-bound (`bailError` 1.5) | 8 / 8 | 15 / 17 (88 %) | 0.63 | 2.5 | 17 | 7 | 81 / 97 | 46 % |
| the same, nodes-bound, **the style** | 8 / 8 | 21 / 22 (95 %) | 0.49 | 3.9 | 22 | 12 | 84 / 99 | 46 % |
| decision 0069's run | 3 / 3 | 6 / 6 | 0 | 0 | 3 | 1 | 34 / 147 | 19 % |
| **route B** (the shortcut as hints) | 8 / 8 | walked: no window proven | 0 | 0 | 0 | 0 | 0 / 43 | 0 % |
| **the shortcut proof** | not proven: the plan from cave_5 has no edge (the branch waypoint stands in a pool); from a dry cell the climb to cave_shortcut with a landing comes back partial (2 of 5 goals at 80 000 nodes) | | | | | | | |

On the corridor, 0 wall-damage events in 95 % of runs and no hit over 3 are met over the 8 burns (one hit of 2.3 to 2.8 in
one run of eight, none in the style's own run); route A had one hit of 3.9 in eight runs; 70 % of the underground blocks
flown is not met (44 to 50 %). Nearly every window ends in a bail-out rather than on its landing cell. (These flown shares
counted windows flown back and forth to a re-crossed portal plane; decision 0073's progress rule made them honest.)

**The cave set** (`scripts/cave-gen-bench.ts --mode corridor --burns all`, 96 trips a row). `f5b` is this code with the
pieces, the re-timing, the margin rule and the landing zone off (water as an obstacle and the held rocket apply to both);
the "live budget" rows ran on a loaded machine (the ms cap binds: three runs of the same code gave 87, 92 and 93 % clean),
the "nodes-bound" rows with the ms cap lifted.

| variant | arrived | fatal | legs clean | damage a trip | worst hit | bail-outs | flown / walked a trip |
|---|---|---|---|---|---|---|---|
| decision 0069's run | 96 | 0 | 114 / 143 (80 %) | 1.26 | 10.7 | 95 | 51 / 126 |
| on, live budget (three runs) | 96 | 0 | 87 to 93 % | 0.56 to 0.72 | 5.8 to 12.6 | 119 to 167 | 61 to 68 / 107 to 113 |
| f5b, live budget | 96 | 1 | 115 / 127 (91 %) | 0.63 | 10.1 | 88 | 47 / 129 |
| on with `bailError` 1.5, nodes-bound | 96 | **2** | 176 / 223 (79 %) | 2.70 | 12.8 | 176 | 122 / 83 |
| **on, `bailError` 1.0 (the style), nodes-bound** | 96 | 0 | 207 / 245 (84 %) | 1.39 | 11.1 | 213 | 120 / 86 |
| f5b, nodes-bound | 96 | 0 | 140 / 167 (84 %) | 1.14 | 10.3 | 116 | 71 / 116 |

Per cave, `on`, nodes-bound, `bailError` 1.5 then 1.0 (tight-101, tight-104 and medium-102 are walked by the layer's
corridor itself):

| cave | legs clean (1.5) | worst hit (1.5) | flown / walked (1.5) | legs clean (1.0) | worst hit (1.0) | flown / walked (1.0) |
|---|---|---|---|---|---|---|
| wide-103 | 18 / 22 (82 %) | 7.5 | 131 / 97 | | | |
| medium-105 | 14 / 21 (67 %), **1 fatal** | 11.2 | 169 / 102 | 17 / 22 (77 %) | 11.1 | 172 / 118 |
| wide-106 | 24 / 27 (89 %) | 8.8 | 188 / 27 | | | |
| tight-107 | 20 / 31 (65 %), **1 fatal** | 12.8 | 238 / 43 | 21 / 24 (88 %) | 8.6 | 182 / 34 |
| medium-108 | 25 / 31 (81 %) | 5.9 | 179 / 35 | | | |
| wide-109 | 23 / 25 (92 %) | 5.1 | 136 / 21 | | | |
| wide-112 | 26 / 34 (76 %) | 9.6 | 215 / 34 | 42 / 51 (82 %) | 8.1 | 295 / 54 |

The proofs now complete in the tight caves (tight-107 flies 182 to 238 of its 281 blocks where decision 0069 walked it),
and that is where the hits are: 79 to 84 % clean against the bar of 95 %. The tracker in a 3-wide, 3-high passage still
loses a proven plan under a burn the plan did not assume faster than the bail-out stops it. Adopting the re-timed
reference unchecked gave 2 fatal trips on tight-107; tight-107 at burn 12 with the wall 5 ticks ahead and the re-plan asked
took 12.1 of damage before the bail-out within the commit horizon. On the owner's cave the body tracked a proven plan at
0.00 for 36 ticks before an open-air held candidate took it 1.3 off in one tick and the window bailed out 2 blocks off.

**On the server** (bds-fly2 and bds-fly3, BDS 1.26.60.6; the replica, `FLY_CAVE_STYLE=1`):

| run | result | what happened |
|---|---|---|
| flyC, cave_start to cave_end on the layer's corridor (2 + 2 + 5 runs) | **0 arrived**: timeout at 180 s, 38 off, 0 damage | The layer's corridor on the replica starts with a cruise to the opening over the cave (the open top of a covered chunk, a y portal at y 94): the cruise lands on the surface by it (0.02 from its cell) and the underground stretch, laid from the surface, yields no window; the executor walks to the stretch's end 20 blocks down and the walk fails (`unreachable`, 350 ticks in water), the corridor is planned again (fly 85) and the same happens. Offline the layer over the fixture starts the fly leg inside the cave and the same code flies 44 to 50 % of it. The first run failed faster (5 re-plans in 2 s): the y face at the change had no standable cell with water as an obstacle (hence `changeCell`'s fallback). |
| flyS, the shortcut as a waypoint route (2 + 3 runs) | **0 arrived**: no corridor worked after 5 re-plans, 0 damage | The model's proof refuses it first (the branch waypoint stands in a pool). The trip's first fly leg (29) lays no window from the pool, the walk to the stretch's end (15 up) is `unreachable`, the provider's stuck rule walks the first segment, the same. |

The regressions:

| suite | server | result |
|---|---|---|
| fly-route | bds-fly3 | 3 of 3 green (the tunnel 2 x done 4 / 4, 0 damage; the stair 2 x done, 0 damage; the S-bend as before) |
| fly-corridor | bds-fly3 | 5 of 5 green |
| fly-land | bds-fly2 | 5 of 5 green |
| fly-course, FLY_AREA 71520,69472 | bds-fly2 | 7 of 8 (rings: 3 / 5 and 1 / 5, 0 damage); main on the same area: 7 of 8 (the slalom) |
| fly-course, FLY_AREA 66400,70496 | bds-fly2 | 7 of 8 (rings); main: 7 of 8 (rings) |
| fly-course, FLY_AREA 63328,66400 | bds-fly2 | 8 of 8 |

The open-air drivers carry no cave rules; the burn read's off-by-one fix does touch them (fewer spurious re-plans a nominal
burn) and the course is not worse for it on the three areas.

## Open points

- The flown fraction of the owner's cave is under the 70 % bar (40 to 50 % over 8 burns; decision 0069: 21 %). What is left
  is walked for three reasons: a proof partial at the landing after a climb (the window cut back to its last reached goal,
  often under 24 blocks), a proof refused for clearance (the body stands against a wall), and the bail-outs: nearly every
  window still ends in a bail-out, and the next window starts from wherever the body came down, pools included.
- The shortcut is not proven: its branch waypoint stands in a pool (no takeoff from water), and from a dry cell the climb to
  cave_shortcut has no complete plan with a landing in the budget (the brake needs the burn surely over, 21 ticks after any
  rocket, and the window is 27 blocks). A brake that may be flown while the burn may still run (measured on the server
  first) is what this needs.
- The cave set's clean share is 87 to 93 % at the live budget against the bar of 95 %, the worst hit 5.8 to 12.6 between
  runs of the same code: the ms budgets make the runs load-dependent, so the tables carry the nodes-bound run too. The hits
  left are tight-107's and medium-108's: a body a block off a proven plan in a 3-wide passage, under a burn the plan did not
  assume, before the re-plan comes back.
- The pieces prove windows, not the stretch: a 22-goal stretch of 204 blocks reached 18 of 22 goals in 20 s.
- The replica's entry: the cruise lands on the surface by the opening and no window is laid from the surface (decision
  0074 took this up).
- Trip C (the cruise landing "no walking path from any landing cell") is untouched; the coarse layer's fly switch costs too.
- The bench's budgets are wall-clock: `--ms 100000` gives the nodes-bound numbers; the deploy host is 1.2 to 1.3 times
  faster than the PC on the same searches, so the live budgets are met with room.
