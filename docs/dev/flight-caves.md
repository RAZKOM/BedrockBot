# Flight in caves: how it works

Powered flight under a roof: the cave style that flies a corridor's underground stretches in short windows proven before
each takeoff, the tracker that keeps the body on a plan in a tight passage, the entry into a cave from above, the takeoff
from inside a cave (first out, then to the goal), the guard against a flight from water, and the real-cave benchmark the
rest is measured on. What a player types and sees: [../flight.md](../flight.md); the other developer files:
[flight.md](flight.md). The cave story goes on in [flight-cave-learning.md](flight-cave-learning.md) (recorded exits and
entries) and [flight-lines.md](flight-lines.md) (lines drawn through a cave, the way in and the hop under one roof).
Decisions: [0068](../decisions/0068-real-cave-benchmark.md) (the benchmark, no flight from water),
[0069](../decisions/0069-cave-flight.md) (the cave style), [0071](../decisions/0071-tight-cave-flight.md) (tight caves),
[0073](../decisions/0073-tight-passages.md) (the tube controller), [0074](../decisions/0074-cave-entry.md) (the entry from
above), [0077](../decisions/0077-cave-exit.md) (the cave exit). Their "Measured" and "Open points" parts hold the numbers.

## The switches

- `flyCave off|on`, default **off**: the only way powered flight underground is turned on. With it off, a corridor trip's
  underground stretches and the waypoint routes walk (`UNDER_FLY` false in the executor, the hotfix of decision 0067);
  with it on they fly in the cave style. The style's executor options and tracker rules reach a trip through
  `commands-corridor.ts TripStyle`. Anything that can kill the bot ships off until it has passed realistic terrain; the
  coordinator turned it on live once the owner had set keepInventory (decision 0074).
- `flyCaveExit` (default off): with `flyCave` on, a takeoff under a roof that no exit's climb clears flies out along a way
  through the cave to the open sky, when its simulation at every burn clears. It first asked for the searched ways out
  ("Cave exit" below); the bot now asks for a line drawn from the flood instead ([flight-lines.md](flight-lines.md)).
  `route/takeoff.ts` keeps the searched ways (`far`); nothing in the bot asks for them.
- Switches for measurement, per task and default off: `setCorridorUnderFly(task, on)` (`tasks/registry.ts`) lets a test
  fly the underground stretches of its corridor trips; `FlyControl.corridor(goal, label)` runs a corridor trip to a cell
  at any distance (`!fly` takes the corridor only past 96 blocks, and the cave's legs are short).

## Cave flight

A cave is not an open-air flight made smaller. The style is "commit only to the cleared horizon, at the takeoff":

```
flyCave on, !fly <x y z> (covered, > 96) or !fly route cave
  -> the corridor (the coarse layer's, or the waypoints as via anchors)
  -> each underground window PROVEN before its takeoff: a complete, burn-robust plan from standing (2 s in the worker),
     the search in pieces of 3 goals; the plan must clear the walls by proveClearMin (0.15)
       partial -> the window cut back to what the plan reached (3 times at most), nothing reached -> walk to the first goal
  -> flown on the proven plan by the tube controller (the body matched to the plan by position); a re-plan in flight
     from the reference 12 ticks ahead; a partial answer never replaces a complete plan
  -> a collision forecast within the commit horizon, no plan for 6 ticks, 2 short partial plans in a row, or the body
     off the plan for 3 ticks: the BAIL-OUT (the 180 brake at the clearest pitch, the sink onto a dry floor within 3)
     -> the executor flies on or walks
  -> water is an obstacle to the planner and no floor to the windows (no plan through a pool, no landing on one, no
     takeoff from one)
```

### What the style rests on

Measured on the cave set, in this order (decision 0069):

1. **Rockets refused by rule make it worse**: a plan's rocket is its turn. Refused (a speed cap, or none on a short
   partial plan), the body leaves the plan it is tracking by 1.4 to 1.7 in 5 ticks and hits the wall it was turning from.
   Both rules stay in the code, off: `fireSpeedMax`, `refuseUncommitted`.
2. **A bench must deliver plans late.** With the worker's latency (a tick per 50 ms of search) a re-plan asked from the
   body's state comes back for a state 12 ticks old, 15 blocks behind a body that has meanwhile left its old plan, and the
   tracker turned round to chase it: errors of 20 to 35 blocks, then the wall. Hence `replanLead`: the re-plan is asked
   from the plan's reference 12 ticks ahead and the old plan is flown until its start tick.
3. **Prove the window before the takeoff.** The plan from standing at 2 s / 80 000 nodes (the body stands; the live
   600 ms / 40 000 nodes is the in-flight budget) is the commit: complete and burn-robust, or no takeoff.
4. **Stop when unsure.** The bail-out replaces the hold / evade flight a Realm window died in. The driver sees the ground
   and the executor flies again or walks. Most of what used to be a hit is a bail-out.
5. **The corridor check uses the plan's own clearance**, with the cave rules on (`tracker.ts corridorClear`). A plan from
   a standing start or from a body within the margin of a solid keeps less than the margin on its first edges by
   construction (`startMarginFor`), so the full-margin sweep found it "blocked" every 4 ticks, and near a landing cell it
   found the floor the search excludes. Under the rules it is swept with min(margin, the plan's clearance - 0.02), the
   takeoff tick skipped, the landing's floor excluded as in the search. On every driver it cost the obstacle course its
   rings and tunnel on bds-fly2, so the open-air drivers keep the obstacle course's check.

### The windows

- **The proof** (`executor.ts prove` / `proveWindow`, `drive.ts firstPlan`, `proofOf`, `windowRequest`): every window is
  planned from standing through all its goals in the route worker at the style's budget. A complete plan that is robust
  to the burn flies the window as the first tracker's first plan (the whole window's goals in one tracker). A partial plan
  cuts the window back to the goals it reached (`Window.goalS`; at most `PROVE_CUTS` 3 times); a complete plan that is not
  robust cuts it back two goals; a plan that reaches nothing walks to the window's first goal and looks again from there
  (the next goal when it stands at the first, the stretch's end after two such walks). Never a takeoff on a partial plan.
- **A proof keeps clear** (`proveClearMin` 0.15, `WindowProof.clearance`): a complete plan with less clearance is no proof
  (a plan of clearance 0.09 from a body standing within the margin of a wall took 5.2 on the way out); the executor walks
  to the window's first goal and asks again from there.
- **Sizes**: windows are 96 blocks at most (`windowBlocks`), and the tail after a bend under 24 is walked (`tailMin`). A fly
  leg under `UNDER_FLY_MIN` 24 is walked by construction. A stretch whose steps bring the body no 2 blocks nearer its end
  `STALL_STEPS` (4) times in a row is walked out (one bench run flew 297 windows between two floors before this guard).
- **The bore margin** (`style.ts caveMargin`, `marginExtraFrom` 4): the style's extra 0.1 is added only where the bore is 4
  high or more. At 0.4 everywhere the tight proofs failed (the shortcut window: 496 expansions at 0.3, 27 587 at 0.4).
- **The landing zone stays `LANDING_REACH` 2** (`landReach`): at 4, in a 3-wide bore the zone is the whole floor and the
  plan lands beside the wall (7 scrapes at burn 21 in a clean 3 x 3 bore; the unit test caught it).
- **Water** is an obstacle to the planner's grid and to the windows' `solid` (no plan through or into a pool, the margin
  kept over its surface), and no floor: `standable`, `mouthCell`, `changeCell`, `landingGoal` and `standableNear` take a
  separate `floor` query (the real solids; `WindowOptions.floor`, `CorridorPorts.floor`), so no cell over a pool is a
  landing and a body in a pool has no takeoff ("No flight from water"). The live wiring (`commands-fly.ts`) treats water
  and lava so; the fixture's `caveWorld` and the generated caves' trip worlds too. `changeCell` falls back to the floors
  through water when a y face has no standable cell with water as an obstacle, and a cut window lands at a y face's or a
  step box's nearest standable cell.
- **A real cave is a sloping bore across section borders** (`corridor/cost.ts wideFace`). The coarse layer's volumes are
  16-high sections; a worm cave crosses their borders through wide y faces, which the flight cost priced as shafts (60
  ticks and a sink each) at the section's least headroom (a nook of 1: Infinity). A y face 3 or more across both ways
  between two cave volumes is a bore: cost 0 to cross, travel at the bore's full headroom. Without it no cave of the set
  had a fly corridor.
- **A portal behind the body's progress along the stretch counts as passed** (`stretches.ts progressAlong`,
  `PROGRESS_FAR`): a corridor that crosses a z face and comes back to that z about 40 blocks on otherwise lays every
  window from the landing there back to the face, and it lands where it took off.

### The search in pieces

`RouteRequest.pieces` n (`search.ts planPieces`; the style's `pieces` 3): the goals are searched n at a time, each piece
from the state the piece before ends in (its last state replayed with the burn branches on, `primitives.ts replay(...,
branches)`, so its edges are swept for the bodies the earlier rockets may have left behind or ahead; a burn still running
at the boundary is branched from there as a running burn is), the plans joined (`joinPlans`: the controls in order, the
states re-flown from the start, the edges' offsets moved, the least clearance, every piece robust). A partial piece is
searched once more together with the piece before it from the state before them (room to come in slower: a landing right
after a fast passage is the usual failure); still partial, the joined plan is the partial plan, its `reached` what its
states pass. Each piece's nodes budget is the request's, the ms budget the request's whole; the time of a dropped piece is
charged to the next. `planWhole` is the one search; `fieldView` and the field are built once per request.

The proofs failed for want of search, not of plans: one search through a 75-block window of 7 goals needs about 100 000
expansions where the proof's 80 000 nodes are 2 000 to 4 500 expansions (an expansion pushes 17 to 45 children). In pieces
of 3 the same window completes in 886 expansions. The pieces prove windows, not a whole stretch.

**The geodesic field** (`route/field.ts`: `buildField`, `fieldDistance`, `fieldBox`; `RouteRequest.geodesic`; the style's
`geodesic` false; `RouteGrid.bounds` gives a snapshot's box): a breadth-first distance through the cells the body fits in,
one field per goal, chained. Measured off: in pieces it completed fewer proofs than the straight line, and over every air
cell it ran through the one-cell cracks of the walls.

### The burns between the extremes

`types.ts MID_BURNS` 12 and 18 (`RouteState.mids`, `midLefts`): a rocket starts four branches (9, 12, 18, 21) next to the
nominal body, each boosted for its own burn and swept with the same controls; an edge is taken only when all clear. A rocket
used in a burn's tail extends each branch's burn to the later end (the union). The pieces carry the mids across their seams
and a re-plan's start drops them with the extremes. Only the cave style can ask for them (`CaveStyle.midBurns`,
`RouteRequest.midBurns`); open-air flight plans without them (with them a clean 3 x 3 bore in the corridor unit test landed
short on one seed). **Off by default**: at the live 2 s budget a proof with them runs 20 to 40 times slower and almost
never completes (decision 0074's addendum). The benches' `nomids` variant is the planner without them.

### Speed by clearance

`types.ts SPEED_RULE` / `speedCap`, applied per tick in `primitives.ts edgeOf`: a tick flown with the swept box within
`clear` of a solid (beyond the margin) may not be faster than `slow` at clearance 0, rising to `fast` at `clear`; a faster
tick refuses the edge. `SPEED_RULE_DEFAULT` is clear 0 (off); `SPEED_RULE_MEASURED` is clear 0.6, slow 0.8, fast 1.6 (the
`slow06` variant). It ships off: the sweep's clearance counts floors and ceilings as walls, and in a 3-high bore a body
just off the floor at the takeoff, or coming down onto its cell, is within 0.6 of a solid at glide speed, so the rule
refused fly-route's tunnels and the shortcut proof through a straight 3 x 3 bore. It needs a wall-only clearance (the
horizontal distance to a solid beside the box).

### Waypoint routes and the shortcut

`!fly via <wp> <wp> ...` flies the named waypoints in order; `!fly route <prefix> [noshortcut]` orders `<prefix>_start`,
`<prefix>_1 .. _N`, `<prefix>_end` (`cave/route.ts orderedRoute`). Waypoints are hints; the corridor is the plan. Both
hand the executor a `WaypointProvider`: one fly leg whose waypoints are via anchors of the windows (a 3 x 3 x 3 box each,
the bend points between them; `stretches.ts nextWindow`, `viaGoal`, `firstAhead`, `standableNear`), a portal at every
change between open sky and cover (the cruise lands 2 blocks inside it, as at a mouth), the rest the executor's: with
`flyCave on` the proof and the windows, with it off the walk; a sky leg is the cruise either way. A re-plan asked from
within 4 blocks of the last one walks its first segment.

A `<prefix>_shortcut` is taken only when `cave/proof.ts proveShortcut` has flown the stretch from its nearest numbered
waypoint through it on the model over the burn's nominal, shortest and longest, every window landing (or stopping and
sinking within 8 blocks of its landing) with no hit and the bore's margin kept in the air (`shortcutRoute`). Each window's
plan from standing (in pieces, at the proof budget) is the first plan of the proof flights; flights that planned in the air
with 2-second plans 40 ticks late never landed. The proof runs in a worker over a snapshot of the route grid
(`proveShortcutInWorker`) and the reply says which way was taken; `noshortcut` skips it. A plan alone is no proof: the
search from standing to a landing 31 on in a clean 3 x 3 bore came back partial at 4 s while the chain flies it.
Offline, a straight 3 x 3 bore of 31 from standing is proven; a 2-high bore is refused (no jump glides under its ceiling).

## Tracking in a cave

The route tracker (`route/tracker.ts`) flies every window. The cave style turns on `TrackerRules` that the open-air
drivers do not carry (all off by default).

### The bail-out

The 180 brake at the pitch of -30 / -15 / 0 / 15 that sweeps clear longest, then the hover's sink; no more plans are
asked for; the driver sees the ground and the executor flies again from there or walks. It is triggered by:

- `bailAfter` 6: six gliding ticks without a plan being tracked (the hold, the evade rule);
- `partialStop`: two partial plans in a row shorter than the commit horizon (`commitTicks` 12) for a body with speed;
- `completeOnly`: a complete plan is never replaced by a partial one (the plan was proven; the horizon's re-optimisation
  absorbs the drift); when its corridor ahead is blocked and the answer is partial, the bail-out instead of the partial
  plan (`blockedBail`, a switch; off in the style as shipped, since under the tube the body's own forecast guards the walls:
  90 % against 88 % of legs clean, 34 against 30 windows landed, 155 against 164 bail-outs, the same worst hit);
- `bailError` 1.0 (1.5 at first): a body that far off its reference stops instead of chasing a plan it has left. Under the
  tube it needs `LOST_TICKS` 3 ticks over: a re-timing moves the reference, not the body, and the horizon converges in a
  few ticks;
- a collision in the forecast within the commit horizon ("The tube controller").

**The sink onto a dry floor** (`sinkTarget`, `TrackerOptions.floor`, `ChainOptions.floor`, `StretchDeps.floor`): the
column under the body when its first solid is a floor, else the nearest column within `SINK_REACH` 3 whose first solid is a
floor no more than 6 down, with air at the body's height and all the way down; the creep is the settle's. The corridor
wiring (`commands-corridor.ts`) and the bench pass the floor query (the real solids; water is solid to the grid only).
A live stretch whose glide ends in water ends (`drive.ts`).

### The tracker under the burn

- **Re-timed reference** (`rules.retime`; `retime`, `burnHazard`, `firedAt`). The burn read off the body (`readBoost`: a
  plain step while the belief boosted, a boosted one while it did not) re-flies the plan's controls with that burn
  (`primitives.ts replayBurns`: the k-th rocket the burn given, the rest nominal; a burn running at the plan's start as its
  ticks left). The burns read are kept per rocket (`burnsRead`), and a re-timing re-flies the plan with every burn read so
  far. Under the tube the re-timed reference is adopted also where the re-flown controls hit (the hazard asks for a
  complete plan once); without the tube it is adopted only when the re-flown path sweeps clear, and otherwise the reference
  stays nominal and the plan counts as blocked at that tick (`burnHazard`). Adopting it unchecked without the tube's
  forecast put a body into a wall 3 ticks on (2 fatal trips on tight-107).
- **The burn read's off-by-one** (`nomBefore`): the step `readBoost` judges was flown with `nomBefore` ticks of the nominal
  left and was boosted iff that was over 0. Judged on the belief after its own tick, the last nominal tick read as "burns
  on past the plan" and the next as "ended early": two spurious re-plans a nominal burn.
- **A held rocket leaves the belief** (`TrackerChain.fireHeld`, the bench and `flyStretch`): a rocket the tracker asked for
  that the driver did not use would make the belief burn a rocket the body never had.
- **A rocket goes when the tracker asks** (`drive.ts`, the bench), a burn still running or not, as the open-air route
  driver (`route/live.ts`) always did (the corridor driver and the bench fired only with `boostTicks` 0 before, so every
  rocket planned in a burn's tail was held and the window bailed out "off the plan"): the tracker's belief applies the plans' rule (none before the burn's earliest end;
  the search fires a rocket in a burn's tail from 9 ticks after the one before) and the loop extends the boost to the later
  end (the union of the two lifetimes). The bench ends the belief's burn with the last rocket's removal, as the loop does.
- **Blocked within the commit horizon: the bail-out now** (`firstBlocked`). The worker's answer comes 12 ticks later and the
  horizon's ±16 degrees cannot steer round a wall in a 3-wide passage. A re-plan asked because the plan's tail hits for an
  end of the burn (`burnUnsafe`, `needComplete`) wants a complete answer too (a partial one bails), as a blocked plan does.
- **No held candidates, half the margin on the burn ends, in a cave.** The open-air tracker's `optimise` abandons the plan's
  control for a held candidate (a yaw up to 90 off the heading) when the plan's tail hits at the margin for an end of the
  burn; in a cave that took a body tracking a proven plan at 0.00 off it by 1.3 in one tick. The cave rules keep the plan's
  own best control, judge the ends on half the margin (the plan keeps the margin at the burn's extremes by construction) and
  ask for the complete re-plan.

### The tube controller

`TrackerRules.tube` (`rules.tube`), on in the style; `rules.blockedBail` off beside it. The tracker's eyes are on the body, not the timetable:

```
  -> the body matched to the plan BY POSITION (up to 8 states ahead of the time index, never behind): a burn longer or
     shorter than the plan's nominal moves the body along the path, not off it
  -> the horizon tracks the nearest point of the reference path; the candidates hold a yaw or pitch offset over the horizon
  -> the body's own forecast on the control chosen decides the bail-out: a collision within the commit horizon brakes NOW;
     wider held offsets are tried first when the plan's own control collides
  -> near the landing cell, slow: the brake landing's law from the real state (hold the height, creep nose up, flip over it)
```

- **The match by position** (`locate`: up to `LOCATE_AHEAD` 8 states ahead of the time index, never behind the last match)
  and **the tracking cost to the path** (the nearest reference point within `TRACK_SLACK` 3 ticks of the matched one, not
  the point at the same tick). The error left is the height a longer burn gained: in the guard test a body on a 21-tick burn
  against a plan on 15 is 0.8 off at worst with the tube and 1.6 without. A match that could go back a tick made a body
  sinking beside a descending path match earlier and earlier states.
- **The held offsets**: every yaw / pitch perturbation is tried once on the first tick and once held over the whole horizon.
  **The wide offsets** (`WIDE_YAWS`: 25 to 70 degrees of yaw, 20 of pitch, held) are tried only when the plan's own best
  control collides within the horizon: the last resort before the brake.
- **The forecast bail-out** (`forecastHit`): the control chosen is re-flown at `PLAN_CLEAR_MIN` over the horizon with the
  plan's controls after it, the forecast ending with the plan (the last control repeated sank it through the landing's floor
  and bailed every window out 8 ticks before its cell); a collision within the commit horizon brakes now, at any speed (a
  slow touch may be a pool). Every candidate hitting the margin asks for a plan once per plan.
- **The burn may end now** (`END_FORECAST` 5): while the burn may end (min 0, the nominal running), if no candidate, the
  wide ones included, keeps clear of a WALL for that many ticks without the boost, fly the one that does, else the brake
  begins now. A plan's brake flown under the boost (the boost reverses the body in a tick) and a turn at 1.55 a tick met the
  wall when the burn's last tick was plain. The floor is not a wall: the plan's dive in a clean 3-high bore sinks to it in 3
  ticks without the boost and a nose-up candidate pulls out of it (a riser under a dive counts as a wall).
- **A plan asked from ahead is dropped when it starts over `NEXT_PLAN_FAR` 1.5 from the body** (`farFrom`) when it is
  adopted late, the reference having moved since; 4.5 and 11 blocks "off the plan" in the open were such adoptions.
- **The landing flown closed loop** (`settleControl`, `settleCell`): within `SETTLE_LOOP_NEAR` 4 of the cell, slower than
  `SETTLE_LOOP_SPEED` 0.5, above its top, no burn running: the station keeping at pitch -30 while faster than 0.35 (the
  height held), the look at the cell nose up (pitch -15: 0.4 a tick for 0.07 of sink) while farther than 0.6, the flip over
  it. The plan's last edges are the brake landing's law recorded open loop, and replayed they left bodies hovering down 0.5
  to 1.6 beside their cell.
- `TrackerOutput.debug` carries the tracker's view of every tick (the reference matched, the plan's control, the burn
  believed) for the benches' trace.

A plan's robustness to the burn is a statement about room, not a guarantee: the branches cross the pieces, but the burns
between the branches hit the margin open loop (the controls are a timetable; a body the burn carried farther takes a bend
late). The tracker is what keeps the body off the walls. The hits that remain are a plan's brake or turn at 1.4 to 1.6 a
tick in a 3 to 4 wide passage that relies on the boost's last ticks; only a planner that prices speed by clearance removes
them.

## Cave entry

A flight to a covered goal far off comes down into the cave from above (decision 0074):

```
!fly <covered goal> far off
  -> the corridor search (4 s); partial -> a second search from its end (2.5 s): joined into one corridor when found
  -> the sky stretch's cruise to the change cell; down a y opening the executor names the opening's plane as the RIM:
       the landing search treats the dry floor under it as a pit floor (the brake over the rim, the elevator down),
       the hold circles over the rim while the floor's chunk is not loaded, never a touchdown on the surface beside it
  -> the underground windows as above
```

### The second corridor search

The layer's search prices the sky at 0.8 ticks a block and its heuristic is the straight line at the flight's slope
(weighted 1.5); the way underground costs 160 ticks through a mouth, 60 and a sink through an opening and 1.7 a block
inside. For a covered goal every sky node within a few hundred blocks is cheaper than the way in, and the sweep pays for
every chunk it touches, so the first corridor is partial by construction. From its end the way in is found in 30 to 50 ms.
So a partial corridor's last leg is searched again from where the search stopped to the goal before anything flies
(`executor.ts CORRIDOR_JOIN_MS` 2 500, in the mode of that leg: no takeoff charged). When it is found the two are joined
(`joinCorridors`: a fly leg and a fly leg become one leg, the waypoints and portals in order, the totals summed; different
modes are appended; `CorridorReport.joins`). The cruise then aims at the real change into the cave (the mouth cell, the
floor under the opening) instead of the partial end. A partial second search leaves the first as it was (the trip
re-plans from its end).

### The rim

`preciseGoal` scans the rim round a shaft floor `OPEN_SKY` (20) up and only where the walls touch the cell; the dry floor
under a wide, deep opening has floor cells, not walls, round it and sky above, so it read as a plain open cell or a
precision cell under open sky whose simulated approach met the pit's wall. Now, down a y opening whose plane lies 2 or more
over the landing cell, the executor tells the cruise the opening's plane (`SkyHint`), and the landing search takes it
(`LandingOptions.rim`, never the plain goal): the cell is a pit floor that deep, the brake landing is simulated in over the
rim along four bearings (`APPROACH_HEIGHT` above it, the brake over the cell, the elevator down; `brakeMaxTicks` adds the
sink past 20 down to the simulation's horizon). The held target carries the rim too (`LandingHint`), so the hold circles
over the rim and every look from the air is asked with it. The hint goes through `corridorSky`, `planFlight`,
`landingFor` and `watchLanding` (`commands-fly.ts`, `commands-corridor.ts`, `tasks/process/fly.ts`). A route-planner
window from the rim to the floor was rejected: a 46-block sink is 300 ticks of plan, and the brake's law is closed loop.
The rim covers y openings only: a walk leg's start is still a plain walk-landing.

## Cave exit

A takeoff from under a roof is two phases: first out, then to the goal. Until the body has open sky over it, the goal's
bearing steers nothing: not the exit chosen, not the plan, not the climb's heading (decision 0077). A trip from
underground to underground stays underground and is the corridor's.

```
the takeoff chain (commands-fly.ts takeoffFor): ledge -> jump (simulated) -> vertical (simulated) -> route takeoff -> refused
the route takeoff (route/takeoff.ts planTakeoffRoute, commands-fly.ts routeTakeoffFor), two phases:
 1 OUT (the goal's bearing steers nothing)
   the exits (a cell with 16 of air over it, the nearest by the flood; those tried lie 8 apart)
     each: the plan from standing to the exit  ->  the PROOF (glide.ts routeTakeoff)
       the whole takeoff simulated: the tracker out to the exit, then the brain's climb, 300 ticks past the plan,
       at burns of 15, 9, 21, 12 and 18 ticks: out through the exit, no solid met, dry, still flying
     proven: kept, the one that is under open sky soonest wins     refused: one line saying what the climb met
   none proven, flyCave and flyCaveExit on: a way out under the roof, with the same proof
     (recorded exits first: flight-cave-learning.md; lines drawn from the flood: flight-lines.md)
   the flight (brain.ts): the tracker flies the plan; after the last goal the climb keeps the line the body left it on
 2 TO THE GOAL: once the body has open sky over it (the sky check's 3 x 3 up to the cruise height) the heading turns
   to the goal 4 degrees a tick while the glide of the next 20 ticks on the new heading meets no solid (climbYaw);
   on the goal's heading the flight is the ordinary one
```

### The proof of a route takeoff

The jump and the vertical takeoff were always simulated before they were chosen; the route takeoff proved the way to a
cell and nothing after it, and a cave's hall has cells with `EXIT_OPEN_SKY` 16 of air over them. Now (`glide.ts
routeTakeoff`, from `commands-fly.ts routeTakeoffFor`): `simulateFlight` with the flight's own options
(`routeTakeoffOptions`, the same object the flight then gets), the route's tracker flying on stepBody and the brain's climb
after it, `TAKEOFF_SIM_TICKS` 300 past the plan's ticks. The route's planner may be the worker: the simulation waits for
each answer (`wait`), and a search already asked is not asked again (the way out is the same at every burn until its first
rocket ends). A takeoff clears when the tracker came out through its last goal, no solid was met, the body stayed dry and
is still flying or landed on the target: first at the nominal burn, then with every rocket burning 9, 21, 12 and 18 ticks
(`PROOF_BURNS`). A head bump on the way out (a ceiling touched while rising, no wall met; `SimResult.bumps`) is not a hit:
the room, hole and stack of the route takeoffs take off under their roofs so, and the server takes no health for it. The
simulation's world is the flight's view: the live model, and the cache's solids where the live model has nothing (with
the live model alone the simulated climb flew into a hill only the cache knew and was refused as "terrain not loaded").
A plan without the proof is refused with what its climb met, and the takeoff chain goes on as after any refusal (a takeoff
site, the walk out). The whole decision is bounded by `TAKEOFF_BUDGET_MS` 6 000 of starting new work; a candidate costs
up to 5 simulations (about 0.1 s each).

### Two phases in the climb

`brain.ts climbYaw`, for a proven route takeoff (`BrainOptions.routeTakeoff.curve`). After the last goal the climb keeps
the line the body leaves it on (`routeExitYaw`). Each tick it asks the sky check's 3 x 3 over the body up to the cruise
height; from the tick that passes (`routeSkyAt`, "open sky over the body") the held heading turns `CURVE_STEP` 4 degrees a
tick towards the target whenever the glide of the next 20 ticks on the new heading meets no solid, and stays otherwise; on
the target's heading the hold is over (`routeHeadingAt`; `FlightStats.routeTakeoffEnd` records the takeoff's end). This is
the line the owner's recorded exits fly. A heading held until a sky check towards the goal passed and then released was
built first: at a burn of 11 ticks the body left the mouth 40 degrees off the held heading, the release turned 15 degrees
a tick through headings that met the shore's hill, and the flight ended `roof` outside the cave.

### The exits tried

`exitsToTry`: the nearest, then exits `EXIT_APART` 8 from every one chosen, then (fewer than three such) the nearest other
columns; an exit within 8 of one whose climb was refused is skipped. Of the proven ones the takeoff that is under open
sky soonest wins (`TakeoffRoute.out`, `score`); the time to the goal breaks a tie. An exit beside one that had no plan is
still tried (a hole's second cell may plan where its first does not).

### The searched ways out

`waysOut`, `wayGoals`, `WayOut` (`route/takeoff.ts`; the `WAY_*` and `OPEN_*` numbers). No longer asked for by the bot:
`flyCaveExit` now asks for a drawn line ([flight-lines.md](flight-lines.md)), because these searched ways' own proof
refused them in the owner's cave every time. The rules, as `far` still has them: a flood from the start through the air
that stays under the roof; a cell with no solid over it up to the cruise height is a way out and is not flooded past, so
the flood is the cave's size. Past the first three steps a cell needs a block of room each side and two of height. A way's
plan goes through a 3 x 3 x 3 waypoint every `WAY_STEP` 24 cells of the flood's way, the exit's box, and the way's open
point (`WayOut.open`: 12 blocks out along the heading, of twelve, with the longest run of open sky from the exit),
searched in pieces of one goal (`WAY_PIECES` 1; in one search the same plan was not found in 4 s). The plain tracker flies
it, not the cave rules (with the cave rules 2 of 7 came out in a passage 14 wide; plain, 7 of 7). A way out that loses its
plan lands (`underRoof`); it never goes on as a climb nobody planned.

### The first rocket and the rocket's entity

- `controller.ts ROCKET_GLIDE_WAIT`: `canFire` is false until the loop's GlideEvent says the server glides the body, in
  every takeoff the flight controller flies (the route driver and the corridor's driver already waited). After 6 predicted
  gliding ticks without the flag the rocket goes as before. One line a flight: "the first rocket at tick N, G gliding ticks
  in: the server's glide confirmed at tick C".
- `rocket.ts`: a rocket entity is ours when it appears within 6 of the body now or of where the body used the rocket (the
  server spawns it at its own body; its `add_entity` is read a round trip later). One that comes within `ROCKET_LATE` 20
  ticks for a use already written off is logged ("that rocket did fire, the write-off was wrong") and counted
  (`RocketHand.late`), and one taken for somebody else's says how far it was from both.

### The second plan at a takeoff's start

Every route takeoff logs "the corridor ahead is blocked" a few ticks after its first plan and searches the same plan
again. Two causes: the tracker's burn hazard is an index, -1 for none, and the body matches index -1 while it still stands
on the plan's start, so `burnHazard >= i` is `-1 >= -1` on the first tick after a plan comes back from the worker (an
in-thread planner answers within the tick that asks, which hid it from every unit test); and a plan from standing beside a
wall keeps less than the margin on its first edges (`startMarginFor`) and is checked against the full margin. The second
search finds the same plan. Left as it is: `route/tracker.ts` is unchanged, because both corrections of the comparison
(`burnHazard >= 0 && burnHazard >= i`, for every driver and then only for the route takeoff) cost fly-course its rings.

### What the log shows on a takeoff from under a roof

- `fly: route takeoff: N exits under open sky; <cell> (36 cells away): 21 ticks, 1 rockets, ...; the climb after it: roof:
  down at ...: refused -> no route takeoff (1 simulated, ...)` for a hall's exit, then the takeoff-site search or the walk
  out, and a takeoff outside whose line is a jump's or vertical's `clear`, or a route takeoff's `the climb after it: clear
  at burns of 15, 9, 21, 12, 18 ticks (through the exit at tick ..., open sky at tick ..., the heading from ... at the exit
  to the target's by tick ...)`.
- No `flight: nothing clears the solid ahead in the climb` within a second of `route takeoff: out through the exit`, and no
  `flight: ended (roof)` 11 to 18 blocks under the start: one flight that leaves the ground and arrives.
- `route: the corridor ahead is blocked` follows `route: start` once (the second plan above).
- `flight: the first rocket at tick N, G gliding ticks in: the server's glide confirmed at tick C` once a flight.
- `that rocket did fire, the write-off was wrong` after a "fired nothing" line is evidence that the matching still loses
  rockets, and says how late their entities come.
- With a way out: `the way out at <cell> (about 89 cells under the roof, 5 goals): about 57 ticks, 4 rockets; the climb
  after it: clear at burns of ...`, then `flight: route takeoff: out through the exit after 54 to 76 ticks`, `open sky over
  the body`, `the climb's heading reached the target's`; or its proof's refusal and the walk out.

## No flight from water

The local model glides a body whose feet are less than 0.4 under the surface (air physics, `LIQUID.waterInset`); the
server ends a glide in water. A route takeoff flown from a body standing in a cave's water fired 20 rockets into a glide
that never came and ended `no_glide`. So (`skills/fly/takeoff-water.ts`, decision 0068):

- every takeoff family (the run, the ledge, the vertical, the route takeoff) asks `takeoffWet` first (`commands-fly.ts
  takeoffFor`): water anywhere from the feet to the head (no inset), or the input loop's own water flag for the body's own
  cell, refuses with "fly: I am in water: swim up and stand on dry ground first";
- the flight controller does not start a flight from water (`flyTo` ends `in_water` at once, no rocket);
- the controller stops firing once `UNANSWERED_ROCKETS` (2) rockets have gone without the server ever confirming the glide;
  the takeoff ends `no_glide` on its own timeout.

The cave windows follow the same rule through their `floor` query ("The windows").

## Real-cave benchmark

The corridor flight's first real cave (the owner's, on the Realm) went wrong where the made-up bores never did. It is a
benchmark offline and on a test server. **The cave is private: nothing in the repository names it or gives a coordinate
of it.** Its data lives in `bot/fixtures-private/cave/` (git-ignored; `CAVE_FIXTURE_DIR` points elsewhere), and every test
and script that reads it skips without it.

### The fixture

`world/cache/export.ts` writes a box of a world cache as one file: the 2-bit classes packed and deflated, the chunks the
cache never saw listed, the highest solid block of every column of a wider rectangle (`--tops`). It is generic (any cache,
box, dimension), opens the cache read-only and writes to stdout, so it runs on the deploy host over ssh from stdin and
writes nothing there (the command is in the file's header; the host needs the same commit). The bot's waypoint file goes
next to it as `waypoints.json` (the extract is `extract.json`). Never commit either.

`corridor/cave.ts caveWorld` reads the extract once for every consumer: the route planner's grid, stepBody's block query,
the coarse layer's chunk source (the chunks wholly inside the box) and the walk navigator's terrain. An unknown chunk is
solid; outside the box is solid sideways and below and open sky above; avoid is solid (lava, fire, cactus... build as
stone); water is water (a source block's height) to the walk, an obstacle to the planner's grid and `solid`, with `floor`
the real solids. **The cache rounds a partial block up to a full cube**: a slab or a stair step reads as a whole block, so
two of the owner's steps read 2 and 3 high (cave_start to cave_1, cave_8 to cave_9) and the walk cannot take them.

**Re-export before flying recorded paths**: a recording is flown through the cave as it was when it was made, and a fixture
exported before that is another cave (two takes proved in a fixture three days older than they were were refused on the
Realm). `scripts/cave-learned-entry-probe.ts` and the cave e2e print the fixture's export time against the newest recording
first, `WARNING: STALE FIXTURE` when a recording is newer (`learn/fresh.ts`).

### The routes

`ROUTE_A`, `ROUTE_B`, `TRIP_C` (`corridor/cave.ts`); consecutive waypoints are the legs, each waypoint moved to the nearest
standable feet cell:

| route | stops | |
|---|---|---|
| A | cave_start, cave_1 .. cave_21, cave_end | the whole path, 22 legs of 6 to 43 blocks; cave_2 is under open sky, cave_4 to cave_7 have water floors |
| B | cave_4, cave_5, cave_shortcut, cave_end | the shortcut, flight only (the coarse layer's walk from cave_5 to cave_shortcut is 160 blocks, the fly 16; no walk at any step height up to 4) |
| C | home, cave_2, cave_start | the trip in from home: the cruise to the entrance by cave_2 and in (home is outside the box) |

### The replica on a test server

`truth:cave` (`packs/truth/src/cave.ts`) rebuilds the box: stone over it, then the air and the water as greedy boxes
(`cave-layout.ts`), sent from the test in messages of at most 1 800 characters (6 at a time) and built under ticking areas
(course.ts `build`). The cells come with the messages, never from the pack. The replica keeps the real heights and is moved
in x and z by a multiple of 16 (`FLY_CAVE_AT`, default -96000,-96000), so its cells sit on the same chunk grid. Home gets a
5 x 5 pad at its real height. Before the runs a fly-over of the box's surface (12 teleports) and of the ground from home
to the box fills a fresh world cache, and the coarse layer runs over it on the navigator; the fly-over's stops lie on the
line home, 96 apart, so `tripOut` looks at the ground 64 beside it first.

**The surroundings** (`fly-cave.test.ts buildSurroundings`, `cave.ts replicaCoarse`, `replicaTerraces`, `REPLICA_SHELL`,
`REPLICA_HOME_CHUNKS`): outside the box the test server is a flat world 160 blocks below the box's surface, and the box's
edge sliced the cave open (a corridor went in through the cut face, where the fixture and the Realm have rock). So a stone
shell one block thick goes round the box's sides from the flat ground to the box's top, and the real terrain's heights
round it from the extract's column tops (a chunk at a time, its lowest known top; none round home, whose tops are roofs),
sent as fills from a grid of teleport stops 128 blocks apart (a fill wants its chunks loaded). The same world for the layer
offline: `scripts/cave-entry-probe.ts --source replica`. The fixture (solid outside the box), the replica and the Realm then
agree on where the cave can be entered.

### The cave set

`route/caves.ts caveSet` (with `wormCave`: the GENERALISATION set of 12). A worm carver in the style of the game's own: a
smoothed random walk from a mouth in a rock face, the radius swelling and shrinking along the way (1.5 to 4), bends, dips
and climbs, vertical drops of 7 at `DROP_PITCH` -65, pillars left standing in the rooms, water in the dips; every seed
fixed. Each cave is a known world for stepBody, the fills for the truth pack, a TerrainSource for the coarse layer, and
floor cells every 20 blocks as stand-in waypoints.

| cave | kind | blocks | waypoints | narrowest (high x wide) |
|---|---|---|---|---|
| tight-101 | r 1.6, 1 drop | 140 | 8 | 2 x 3 |
| medium-102 | r 2.7, 1 drop, 4 pillars | 160 | 9 | 3 x 4 |
| wide-103 | r 2.9, 2 drops, 4 pillars | 180 | 10 | 4 x 4 |
| tight-104 | r 2.2, 1 drop | 200 | 11 | 3 x 4 |
| medium-105 | r 2.1, 1 drop, 3 pillars, water | 140 | 8 | 3 x 4 |
| wide-106 | r 2.8, 2 drops, 3 pillars | 160 | 9 | 4 x 5 |
| tight-107 | r 2.2, 1 drop | 180 | 10 | 3 x 4 |
| medium-108 | r 2.4, 1 drop, 5 pillars, water | 200 | 11 | 3 x 4 |
| wide-109 | r 3.9, 2 drops, 4 pillars, water | 140 | 8 | 5 x 7 |
| tight-110 | r 1.6, 1 drop | 160 | 9 | 2 x 3 |
| medium-111 | r 3.0, 1 drop, 4 pillars | 180 | 10 | 4 x 4 |
| wide-112 | r 3.4, 2 drops, 5 pillars | 200 | 11 | 5 x 5 |

### The benches

- **`corridor/cave-bench.ts`, `scripts/cave-bench.ts`** (the fixture): the live code on stepBody. Modes: `executor` (the
  corridor executor with `underFly` on: the coarse layer over the extract, the stretches and windows, the TrackerChain, the
  walks through the walk navigator in a closed loop, `test/unit/skills/fly-cave-walk.ts`), `leg` (each leg as one window
  from standing), `route` (the whole route as one window) and `walk` (the walk-only baseline). Every flight over every burn
  9 to 21 (its end told 3 ticks late, the rocket only with no boost left), two planner budgets (live 600 ms / 40 000 nodes,
  generous 3 000 ms / 200 000); wall touches are flown through and scored with the envelope's wall damage, water ends the
  glide. Scored per leg: done, hits, damage, rockets, ticks, the least clearance, partial plans. It forks worker processes
  and prints markdown tables. `node scripts/cave-bench.ts --mode leg --route B --burns 9,15,21 --budget live --jobs 16` is
  a quick look at one route (a minute or two); no options is the whole board (1 377 jobs, 36 minutes on 20 workers);
  `--legs 1` or `--legs "cave_5 -> cave_shortcut"` one leg; `--latency 11` the worker's 9 to 13-tick answer; `--json file`
  the raw runs.
- **`cave/bench.ts`, `scripts/cave-gen-bench.ts`** (the cave set) and **`scripts/cave-real-bench.ts`** (the fixture through
  the same path): `flyWindow` (a window on stepBody over the worker's snapshot, plans with the worker's latency,
  `latencyTicks`: one tick per 50 ms of search, or a fixed latency for reproducible traces), `flyTrip` over any provider,
  `flyCaveCorridor` (the layer's corridor, no waypoints: the layer over the cave's terrain, FlightCost registered),
  `flyCaveWaypoints` (`--mode waypoints`), `scoreCaves`. The burn is drawn per rocket; `--burns all` is 9, 12, 15, 18, 21
  and three random draws (seeds 1 to 3). Hits are flown through and scored as the envelope's wall damage; fatal is 20 of
  damage in one trip (no healing between windows). The cruises and walks are stubs (the body stands on its cell at once):
  walked blocks are reported, not timed. Scored: arrived, legs (windows) flown and clean, `landed` (windows that ended on
  their landing cell), the damage bands per trip (0, (0, 1], (1, 3], (3, 6], (6, 10], (10, 20], over 20), the worst single
  hit, fatal trips, bail-outs, `water` (bail-outs that sank onto a pool), rockets, ticks, blocks flown and walked, the
  tracker's worst tick (ms), and a trace of the tracker's view of every tick. The budgets are wall-clock: a run on a loaded
  machine proves less and flies less; `--ms 100000` lifts the ms cap so the nodes budgets bind ("nodes-bound", as on a
  quiet deploy host). Runs of the same code still differ by the worker's latency. Variants: `on` (the style), `partialok`
  (without `completeOnly`), `rules0` (no proof, no rules, 320-block windows), `off` (everything underground walked); `f5b`,
  `nopieces`, `pieces2`, `geo`, `noretime`, `margin3`, `reach2`, `err10`, `prove6s`; `notube`, `bbail`, `nobbail`, `err15`,
  `err20`; `nomids`, `nospeed`, `slow06`, `slow04`. `cave-real-bench.ts` runs the corridor, route A (`--mode
  corridor,routeA`), its legs, route B, trip C and the shortcut proof.
- **`scripts/cave-entry-probe.ts`**: the corridor into the owner's cave (the fixture or `--source replica`), the second
  search, the legs' shapes; no coordinate printed.
- **`scripts/cave-exit-probe.ts`**: the takeoff decision and the takeoff flown at every burn on the fixture (`--unproven`:
  the takeoff without its proof; `--cruise 133`). On the deploy host: `node scripts/mac-run.mjs -- node
  bot/scripts/cave-exit-probe.ts --cruise 133`.
- **`scripts/route-speed-bench.ts`**: the planner's speed on a machine (four generated-cave requests, the nodes budget
  binding). The deploy host (an M4) is 1.2 to 1.3 times faster than the development PC, so a millisecond budget met on the
  PC is met there; at its 25 to 30 nodes a millisecond in a wide cave the 600 ms are 15 000 to 18 000 nodes, in a tight one
  the 40 000 nodes bind first (about 350 ms).

### Measuring a change on the cave

1. The fixture: copy `extract.json` and `waypoints.json` into `bot/fixtures-private/cave/`, or export a fresh one with the
   command in `export.ts`'s header (and again before flying recorded paths).
2. Offline: the benches above; `fly-cave.test.ts` (unit) is the smoke test.
3. On the server: `BDS_E2E=1 FLY_BDS_PORT=19210 FLY_BDS_CONTAINER=bds-fly2 FLY_CAVE_REPORT=<file> pnpm --filter bot
   test:e2e test/e2e/fly-cave.test.ts` (the build is about 33 s; `FLY_CAVE_REUSE=1` skips it; `FLY_CAVE_ONLY=flyB`,
   `FLY_CAVE_LEGS=1` pick runs; `FLY_CAVE_STYLE=1` turns the cave style on for the flown runs; `FLY_CAVE_RUNS` (5) the runs
   of flyC; `FLY_CAVE_EXIT=1` the way out for `tripOut`). Vitest drops the console table of a passing run, so read the
   report file. Keep the report file out of the repository: it holds the replica's coordinates.

### Walking and swimming in the cave

Seen on this cave, the navigator's problems (decision 0068's open points):

- A walk that starts with the body in water: "no standable node" from the start cell; the walk refuses at once.
- A goal in water is not standable: a `block` goal at a waypoint in water is refused (the bench and the e2e use a `near`
  goal of 1.5).
- `unreachable` at once on 6 to 7 legs of route A that the owner walks, two of them a partial block read as a full one (2
  and 3 high), the others through water floors and up out of pools (cave_3 -> cave_4, cave_5 -> cave_6, cave_6 -> cave_7).
- The corridor executor's walk legs fail the same way, and the executor re-plans the same corridor five times in under a
  second (the failed walk marks nothing the layer avoids next time).
- The walks that do go through water spend most of their ticks in it (117 to 172 of about 200).
- Where the server and the offline walk disagree, the difference is the server's water and stand-in blocks against the
  extract's cubes.

## Files

| File | What |
|---|---|
| `bot/src/skills/fly/cave/style.ts` | `CAVE_STYLE` (the windows, the proof's budget, the tracker rules), `caveExecutorOptions`, `caveStretchOptions`; `windowBlocks` 96, `tailMin` 24, `riskCost` 2, `marginExtra` 0.1, `proveMs` 2000, `proveNodes` 80 000, `pieces` 3, `geodesic` false, `landReach` 2, `marginExtraFrom` 4 (`caveMargin`), `proveClearMin` 0.15, `midBurns` false; rules `commitTicks` 12, `bailAfter` 6, `partialStop`, `completeOnly`, `replanLead` 12, `bailError` 1.0, `retime`, `tube` on, `blockedBail` off |
| `bot/src/skills/fly/cave/bench.ts` | the offline bench (above); the trip worlds carry `floor`; a held rocket is told to the chain |
| `bot/src/skills/fly/cave/route.ts` | `WaypointProvider`, `orderedRoute`, `shortcutRoute` |
| `bot/src/skills/fly/cave/proof.ts` | `proveShortcut`, `proveShortcutInWorker` |
| `bot/src/skills/fly/route/caves.ts` | `wormCave`, `caveSet` |
| `bot/src/skills/fly/route/tracker.ts` | `TrackerRules` (`bailAfter`, `partialStop`, `completeOnly`, `replanLead`, `bailError`, `commitTicks`, `retime`, `tube`, `blockedBail`; `refuseUncommitted`, `fireSpeedMax` off), the bail-out, `corridorClear`, `firstBlocked`, `needComplete`, `nomBefore`; `LOCATE_AHEAD`, `TRACK_SLACK`, `WIDE_YAWS`, `forecastHit`, `END_FORECAST`, `LOST_TICKS`, `burnsRead`, `NEXT_PLAN_FAR`, `farFrom`, `settleControl`, `settleCell`, `SETTLE_LOOP_NEAR`, `SETTLE_LOOP_SPEED`, `TrackerOptions.floor`, `sinkTarget`, `SINK_REACH`, `TrackerOutput.debug` |
| `bot/src/skills/fly/route/search.ts` | `planPieces` (`RouteRequest.pieces`), `planWhole`, `joinPlans`, `fieldView`; the mids carried across the pieces |
| `bot/src/skills/fly/route/primitives.ts` | `replayBurns`, `replay(..., branches)`, the mids stepped and swept, `edgeOf` (the speed rule) |
| `bot/src/skills/fly/route/types.ts` | `MID_BURNS`, `RouteState.mids`, `midLefts`, `SPEED_RULE`, `speedCap`, `SPEED_RULE_DEFAULT`, `SPEED_RULE_MEASURED` |
| `bot/src/skills/fly/route/field.ts` | the geodesic field (off) |
| `bot/src/skills/fly/route/grid.ts`, `worker.ts` | `RouteGrid.bounds` |
| `bot/src/skills/fly/route/takeoff.ts` | `planTakeoffRoute` (`prove`, `far`, `budgetMs`), `exitsToTry`, `EXIT_APART`, `EXIT_OPEN_SKY`, `TAKEOFF_BUDGET_MS`, `waysOut`, `wayGoals`, `WayOut`, `WAY_STEP`, `WAY_PIECES`, `TakeoffRoute.proven`, `out`, `score`, `pieces`, `TakeoffProof` |
| `bot/src/skills/fly/corridor/executor.ts` | `prove`, `proveWindow`, `PROVE_CUTS`, `windowBlocks`, `tailMin`, `UNDER_FLY_MIN`, `STALL_STEPS`, `proveClearMin`, `landReach`, `CorridorPorts.floor`, `WindowProof.clearance`, `CORRIDOR_JOIN_MS`, `joinCorridors`, `SkyHint`, `CorridorReport.joins` |
| `bot/src/skills/fly/corridor/drive.ts` | `firstPlan`, `windowRequest` (the risk, the pieces, the field flag), `proofOf`, `rules`, `TrackerChain.fireHeld`, the rocket when the tracker asks, `ChainOptions.floor`, `StretchDeps.floor`, the stretch that ends in water |
| `bot/src/skills/fly/corridor/stretches.ts` | via anchors (`viaGoal`, `firstAhead`, `standableNear`, `Window.goalS`, `nextWindow`); `standable`, `mouthCell`, `changeCell`, `landingGoal` with `floor`; `WindowOptions.floor`, `.landReach`; `LANDING_REACH`; `progressAlong`, `PROGRESS_FAR` |
| `bot/src/skills/fly/corridor/cost.ts` | `riskCost`, `wideFace` |
| `bot/src/skills/fly/corridor/cave.ts` | `caveWorld`, `ROUTE_A`, `ROUTE_B`, `TRIP_C`, `replicaCoarse`, `replicaTerraces`, `REPLICA_SHELL`, `REPLICA_HOME_CHUNKS` |
| `bot/src/skills/fly/corridor/cave-bench.ts` | the fixture's bench |
| `bot/src/world/cache/export.ts` | the cache extract |
| `bot/src/skills/fly/takeoff-water.ts` | `takeoffWet` |
| `bot/src/skills/fly/landing.ts`, `brake.ts` | `LandingOptions.rim`, `preciseGoal`, `brakeMaxTicks` |
| `bot/src/skills/fly/glide.ts` | `routeTakeoff`, `routeTakeoffOptions`, `PROOF_BURNS`, `TAKEOFF_SIM_TICKS`; `simulateFlight` with `burn` and `wait`, `SimResult.bumps` |
| `bot/src/skills/fly/brain.ts` | `climbYaw`, `CURVE_STEP`, `BrainOptions.routeTakeoff.curve`, `pieces`, `underRoof`; `FlightStats.routeTakeoffEnd`, `routeExitYaw`, `routeSkyAt`, `routeHeadingAt` |
| `bot/src/skills/fly/controller.ts` | `ROCKET_GLIDE_WAIT`, `UNANSWERED_ROCKETS`, `in_water` |
| `bot/src/skills/fly/rocket.ts` | `ROCKET_LATE`, `RocketHand.late` |
| `bot/src/chat/commands-fly.ts`, `bot/src/chat/commands-corridor.ts`, `bot/src/tasks/process/fly.ts` | `!fly via <wp> ...`, `!fly route <prefix> [noshortcut]`, `TripStyle`, `takeoffFor`, `routeTakeoffFor`, `FlyControl.corridor`; the live route grid and the corridor ports with water as an obstacle and a `floor` query; `corridorSky`, `planFlight`, `landingFor`, `LandingHint`, the held target's `rim`, `watchLanding` |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyCave`, `flyCaveExit` |
| `bot/src/tasks/registry.ts` | `setCorridorUnderFly` |
| `packs/truth/src/cave.ts`, `cave-layout.ts` | `truth:cave` |
| `bot/scripts/cave-bench.ts` | the fixture's bench from the command line |
| `bot/scripts/cave-gen-bench.ts`, `bot/scripts/cave-real-bench.ts` | the cave set (modes, style variants, burns, workers) and the owner's cave through the same path |
| `bot/scripts/cave-entry-probe.ts` | the corridor into the owner's cave, the second search |
| `bot/scripts/cave-exit-probe.ts` | the takeoff decision on the fixture |
| `bot/scripts/route-speed-bench.ts` | the planner's speed on a machine (the deploy host's calibration) |

## Tests

| Test | What |
|---|---|
| `bot/test/unit/skills/fly-cave-style.test.ts` | the worm-cave generator and the set of 12, the via anchors, the tracker's cave rules (`fireSpeedMax` and `refuseUncommitted` kept off, `bailAfter`, `partialStop`), the style's options, the waypoint route |
| `bot/test/unit/skills/fly-cave-tight.test.ts` | the search in pieces, the geodesic field (off), the re-timed reference, the style's numbers (`landReach` 2, the extra margin only where the bore is high) |
| `bot/test/unit/skills/fly-cave-tube.test.ts` | the tube controller (a 21-tick burn against a plan on 15), the forecast bail-out, the dry sink, the burn branches across the pieces, the style's numbers (the tube on, `blockedBail` off) |
| `bot/test/unit/skills/fly-cave-entry.test.ts` | the second search and the join, the rim landing, the mids, the speed rule |
| `bot/test/unit/skills/fly-cave-exit.test.ts` | the takeoff's proof, the two phases of the climb, the exits tried, the ways out, on synthetic worlds |
| `bot/test/unit/skills/fly-takeoff-water.test.ts` | no flight from water; 19 rockets with `UNANSWERED_ROCKETS` lifted (the Realm's bug) |
| `bot/test/unit/skills/fly-cave.test.ts` | the fixture's smoke test (skips without the fixture); `fly-cave-walk.ts` the walk in a closed loop |
| `bot/test/e2e/fly-cave.test.ts` (bds-fly2) | the replica: tripC (`!fly` home to cave_start), walkA, flyA, flyB, flyC (cave_start to cave_end on the layer's corridor), flyS (the shortcut as a waypoint route), tripOut (`!goto` from cave_start to the home pad) |
