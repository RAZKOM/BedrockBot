# Flight routes: how they are planned

The route planner and its tracker: how the bot flies a known tunnel, lands where the flare and the brake cannot
(a 2-high slot, a hole, a 1 x 1 shaft), takes off where no other takeoff can, flies an obstacle course, follows a
coarse corridor into a cave on a long `!fly`, refills a window's rockets from the box under a roof, and flies windows
beside a walk. The player's side is [../flight.md](../flight.md); the other developer files are listed in
[flight.md](flight.md). Decisions: [0058](../decisions/0058-flight-planner.md) (the planner),
[0064](../decisions/0064-route-landings-and-takeoffs.md) (route landings and takeoffs),
[0067](../decisions/0067-long-range-flight.md) (the obstacle course and corridor flight),
[0042](../decisions/0042-elytra-flight.md) (the refill, decision 12), [0091](../decisions/0091-windows-beside-the-walk.md)
(windows beside the walk); the cave style the windows fly with is [0069](../decisions/0069-cave-flight.md), the walk's
way [0088](../decisions/0088-a-walk-keeps-to-its-way.md). The measured numbers are in those decisions under
"Measured".

Test servers: `bds-fly3` (udp/19212, FLAT, peaceful, fall damage on, the truth pack; not in `scripts/bds.mjs`; the fly
e2e helpers read `FLY_BDS_PORT=19212 FLY_BDS_CONTAINER=bds-fly3`), `bds-fly2` (udp/19210) and `bds-fly`, BDS 1.26.60.6,
strict movement.

## The route planner

A search over the body's state in the voxel grid with the glide formula as its edges, a tracker that flies the plan
tick by tick, and a benchmark that says what it can and cannot do. `flyRoute` is the e2e's entry; the flight calls it
through the route landing and takeoff ("Route landings and takeoffs" below), the corridor's windows and the windows
beside a walk.

### The problem (`route/types.ts`)

| Piece | What |
|---|---|
| state | feet position, velocity, the look yaw, the boost ticks left as a **range** (`min`, `max`, and the `nom` the plan is simulated with; `BURN` 9 to 21, nominal 15; the end is known about 3 ticks late), gliding or standing, rockets in the hand, goals passed |
| controls a tick | yaw, pitch, a rocket; for a takeoff the jump key and the glide request |
| the body | the 0.6 x 0.6 x 0.6 gliding box over the feet (physics.ts GLIDE.height), with a margin round it (`margin`: 0.3 in a 3 x 3 bore, 0.2 in a 2 x 2, 0.12 in a 1-wide one, plan.ts's 0.4 in the open) |
| the grid | the world model's solid cells; **an unknown cell is solid** (the takeoff sky check's rule; the cruise's `skyQuery` does the opposite on purpose) |
| goals | in order: a **waypoint** (pass through a box: the feet inside it at a tick's end or midpoint), a **landing** (touch the cell's top inside it at under 0.3 blocks a tick, vertical and horizontal); a **takeoff** is a start state that stands |
| cost | ticks + 20 per rocket (`ROCKET_COST`) + the risk: per tick, 1 minus the box's clearance over 1 block (`RISK_COST` 0.5 a tick at the wall) |

### The swept box (`route/grid.ts`)

A tick moves the box up to 2.5 blocks, more than a cell, and `moveBody` moves it along **y, then x, then z**. `sweep`
samples the box every quarter block along those three legs (the corners included) against the solid cells of the
move's hull: a hit when a cell is within the margin of any sample, else the least distance (the risk). Two things the
straight line misses: a body climbing a 45-degree stair rises into the step's ceiling before it goes forward (the
staircase was hit with the tracker 0.00 off its plan until the order was copied), and a fast diagonal move in a
2-wide diagonal bore collides on the axis path although the line is clear (why random 2 x 2 tunnels are at the edge of
what the body can do at all). Sweeping the hull of the two end boxes failed every curved bore on the hull's corners.

### The search (`route/search.ts`, `route/primitives.ts`)

Hybrid A*: the state is continuous, the closed set lives on a lattice (half-block cells, 15-degree heading buckets,
speed buckets of 0.25, sink buckets of 0.2, a boost bucket, the rockets, the goals passed). An expansion flies every
primitive of the library from the node's exact state for 3 ticks (`EDGE_TICKS`: the look lags the velocity by about 2
ticks under a rocket) on `glideVelocity`, sweeping every tick; an edge that hits is dropped, the rest become children
with the cost above. The heuristic: the chained distance through the remaining goals over the boosted speed (1.7),
plus the rockets the climb beyond the body's **energy height** needs (vy² / 0.08 of momentum plus 11 h² of zoom climb;
45 blocks a rocket; infinite when the hand cannot buy it, so an unreachable goal is refused at once), and for a
landing the ticks to bleed the speed (6 a block a tick) and to come down at 0.2 a tick. It is a weighted A* (a steep
dive beats 1.7 a tick; the bleed is an estimate): fast, not optimal. `RouteRequest.weight` scales the heuristic
(f = g + weight x h, default 1). Budgets in nodes and ms; when they run out the best partial plan comes back (most
goals passed, then nearest the next), with `why`.

The primitives are a **`Maneuver`** (types.ts): a name and family, `applies(state)`, `control(start, now, tick)` (yaw,
pitch, fire), `ticks(start)` and an optional `done`. `edgeOf` simulates one and takes the swept boxes, the ticks, the
rockets and the clearance from the simulation. The minimal library: steady glides at -20 to 35, coordinated turns (the
look held 25 / 50 / 90 degrees off the velocity, level or 15 down), rockets straight at -60 to 20 (-45 is the
staircase's), powered snaps (a rocket with the look snapped 45 / 90 off the heading), the boost held along the
velocity, the 180 brake (until under 0.2 a tick), the hover flip, the settle onto a landing cell (the hover held until
contact within 4 blocks of the cell) and the jump takeoff (jump + glide, then a pitch, a rocket on the input after the
glide's first or none; under a 2-high ceiling the jump is clipped as moveBody clips it). The library for a state is 30
to 45 edges. A named library (`RouteRequest.library: 'landing'`, `search.ts libraryNamed`) adds the manoeuvres of
[0057](../decisions/0057-flight-manoeuvres.md) and the brake landing's approaches and settles (`routeLibrary`), built
by name so a request crosses to the worker.

**A manoeuvre plugs in through the `Maneuver` interface alone**: a pure control law over `(start, now, tick)`
returning `{ yaw, pitch, fire }` in absolute Bedrock degrees, `applies` (speed range, a rocket needed or burning, a
standing body), `ticks` (at most 40) and optionally `done`. No side effects, no own collision check, no own estimate of
the outcome: the planner sweeps what the law does. A manoeuvre that needs the goal (a brake aimed at a cell) is built
per request (`libraryFor(families, ticks, takeoffYaws, goals)`), as `settle` is. The families (`glide`, `turn`,
`rocket`, `brake`, `hover`, `takeoff`, `maneuver`) only serve the benchmark's ablations.

### Robust to the burn (`route/robust.ts`, the burn branches)

From every rocket the search carries two shadow bodies, the burn at its shortest and its longest (`BURN` 9 and 21),
stepped with the same controls and swept like the nominal: an edge is only taken when all three clear, until the
shadows have converged back onto the nominal (within 0.3 after the burn). A burn already running at the start state is
branched the same way (`early` / `late` from the root). A plan found that way is robust to the burn by construction;
when none exists the search runs once more without the branches (the rest of the budget, also for a plan without
rockets while a burn runs) and the plan says `robust: false`. A finished plan is re-flown open loop with every burn end
of every rocket, the others nominal, plus all-shortest and all-longest (`checkRobust`), and reports whether every
branch clears and still passes the goals, and the least clearance. The open-loop check is the conservative statement:
the tracker flies closed loop and corrects most of the drift (the staircase's plan is "robust NO" open loop and is
flown without a hit).

`flyBranch` sweeps a takeoff's jump tick without the floor it leaves, as the search does (every branch of a standing
start hit its own floor on the first tick before); it takes `from` (ticks swept at margin 0, uncounted) and `until`
(the goals to pass). Only the benches call it.

### Rockets while a burn may run

- **A rocket may go once the burn may be over** (`primitives.ts inBurnTail`: past the burn's earliest end, 9 ticks;
  the search and the tracker). If the burn still runs, the boost is the union of the two lifetimes
  ([0056](../decisions/0056-flight-envelope.md)), so the burn after the rocket is a fresh one whatever the old one
  does. A plan puts a rocket where it needs the boost's authority (a powered snap into a corner) instead of riding the
  last ticks of a burn whose end it cannot know, and the tracker does not hold the plan's rocket when the body's burn
  runs on past the plan's. Rockets fired any time (full stacking, `stackRockets`) stays off: it costs the rings and the
  S-tunnel their clean runs (more speed in the gates).
- `BURN.nominal` stays 15 (the envelope's mean 15.7): 10 was flown over the same set and was worse.
- `stepState`: the glide's first input after a jump takes no rocket (`RouteState.glideFresh`: a rocket works from the
  input after it), so the model's first boosted tick is the server's; `takeoff` fires on the input after the glide's
  first. `GLIDE_DELAY` 1: one input of plain physics after the jump.

### The tracker (`route/tracker.ts`)

Every tick the real body (the loop's state; stepBody's in the benchmark) is matched to the plan's reference state
nearest in time (the plan's start counts), and the next control is **re-optimised around the plan's**: the plan's
control and yaw perturbations of ±4 / 8 / 16 and pitch of ±6 / 12 are each flown 8 ticks on the formula followed by
the plan's controls, scored by the weighted distance to the reference path and a hit penalty, and the best first tick
is flown (the landing planner's style). `optimise` flies each candidate on the belief's nominal for the tracking cost
and on the burn's earliest and latest end (`[min, min(max, HORIZON + 1)]`) for the hits; when every candidate followed
by the plan hits for one of those ends, held candidates with wider turns (`HOLD_YAWS` to 90, `HOLD_PITCHES` -20 to 35)
compete, and once a burn the tracker asks for a plan from there ("the plan's tail hits for an end of the burn").

The burn is **read off the body**: the velocity the last control produced is either the boosted or the plain glide
step of the last one (the gain is 0.5 towards 1.5 along the look), so an early end is known a tick after it, not
three, and a burn past the nominal is seen as it goes on.

A new plan is asked for from the real state (the boost range as believed, the goals left) when:

- the body is a block off the reference (`REPLAN_ERROR`);
- the corridor of the next 20 plan ticks is blocked in the grid (`noteWorldChange`: newly loaded chunks, a changed
  block; checked every 4 ticks anyway);
- a correction moved the body (`noteCorrection`);
- the burn ended before the plan assumed, or burns on past it ("the rocket burns on past the plan"; the belief's
  nominal moves to the middle of what may be left);
- the plan runs out.

The old plan is flown meanwhile (a worker may answer later). When the planner finds no edge from the body's state (it
drifted inside the margin) the first edges of the next plan keep half the body's real clearance (`startMarginFor`) and
an **evade** rule flies the control clear of a hit the longest with no margin while the planner is asked again; 40
ticks without any plan fail. A passed goal does not end the plan (its goals are its own list); a landing goal is passed
when the body stands on the cell. The tracker cannot add goals or re-plan to new ones (the corridor's chain of trackers
works round it).

Rockets the tracker handles:

- a rocket the body could not use yet on its first gliding tick is re-issued (`fireLater`);
- a rocket the driver held (the server's gliding flag not yet there, the hand busy, the brain's own boost count still
  running) calls `tracker.fireHeld()` (`flyRoute`, the brain's `route` and `routeTakeoff`), which gives the tracker
  back the burn it had before and fires on the next tick it can;
- a rocket on a control the tracker skipped (the body matched a state past the next control: it runs a tick ahead of
  the reference) is fired late instead of lost.

**The first plan of a gliding body is asked ahead** (`TrackerOptions.lead`; `flyRoute` with the worker: the ticks of
`maxMs` and 2 more): the plan starts at the state the hold reaches when the answer comes, and the hold flies until
then. The worker answers 9 to 13 ticks after the ask; without the lead a start in the air at 0.3 a tick fell off every
first plan. Offline (in-thread, the answer at once) a lead of 14 costs the stations 0 to 7 ticks and no clean run. Only
`flyRoute` sets the lead.

### No powered flight without a safe plan (`tracker.ts PLAN_CLEAR_MIN`)

The tracker fires a rocket only on a plan it is tracking whose least clearance is `PLAN_CLEAR_MIN` (0.05) or more. A
plan made with the request's margin always clears by more than it (0.1 to 0.3); one under it was asked for from a body
already within the margin of a solid (its first edges keep half the body's real clearance, `startMarginFor`). With no
plan (the first one not back yet, the lead's hold, a partial plan run out into a blocked corridor, or `failed`) no
rocket goes either, and the rockets the driver held or the plan asked for before the glide took are dropped, not kept
for later: the next safe plan fires its own. Each refused rocket is counted (`stats.refused`) and noted once a plan.
With no plan the hold flies level along the heading only while that glide sweeps clear for HORIZON ticks; else the
evade rule steers (the most clearance over the horizon, unpowered), so a window handed over with no plan does not fly
straight on. The glide bleeds its speed meanwhile. The tracker does not end the flight on this itself; the drivers keep
their own ends (the brain's route phases go around or land on `failed` or their tick cap, `flyStretch` ends on `failed`
or its tick cap). The rule came from a corridor window in a Realm cave that flew on partial plans at the 600 ms budget
("the corridor ahead is blocked", clearance 0.00, a window handed over with no plan) and hit walls for 6.5 and 2.8
(decision 0067, the hotfix).

### Off the main thread (`route/worker.ts`)

The 0023 pattern: the same file as a `worker_threads` Worker (`workerData.bedrockbotRoute`), one search at a time;
`RoutePlannerClient.plannerOver(grid)` is a tracker planner that snapshots the box around the start and the goals
(padded 24, at most 256 a side; one byte a cell, 1 = solid or unknown; outside = solid) on the main thread and resolves
the plan from the worker. The unit test checks 500 random cells of the snapshot against the grid and that the worker's
plan is the in-thread plan control for control. The in-thread search answers synchronously (the benchmark, short
budgets). An in-thread search stalls the input loop: 300 ms of search blocked 6 ticks of input, so every live driver
plans in the worker; the tracker's reference is matched anywhere up to the expected index when a plan arrives late.

### The live driver (`route/live.ts`, `rocket.ts`)

`flyRoute(deps, { goals, margin, ... })` binds the tracker to the InputLoop for one route: the loop's state is the
body, the control becomes the command (yaw, pitch, the jump key for a takeoff, the glide requested from the first
airborne tick and kept; the loop holds it one input and asks on the 2nd, which the server takes), a rocket is used as
the controller does it (the firework's item-use transaction, `loop.boost()`, the rocket entity's `remove_entity`
ending it with `loop.endBoost()` and the tracker's `rocketEnded`) and only once the loop's `GlideEvent` has confirmed
the glide (`heldFires` in the report; the tracker reads a missing boost off the velocity a tick later, `burns read`);
the loop's corrections go to the tracker; the search runs in the worker (`planner`) or in-thread. The report: the end
(`done`, `ground`, `failed`, `timeout`), ticks, rockets, the local model's hits, corrections and the largest, the least
clearance, the goals reached, the tracker's stats.

`rocket.ts RocketHand` (the controller and the route drivers share it): the own rockets are a set and the boost ends
with the last removal, never while a newer use waits for its entity; a use with no entity within 5 ticks fired nothing
and its boost is taken back (`loop.endBoost(ticks since the use)`); the loop's own refusal of a glide request is no
glide end. The stubs `shortBoost` and `stackedBoost` stay refused with the envelope's measurement in their notes (a
slot switch does not cut the boost; the boost is the union of the lifetimes).

What the server does that the driver rests on (measured on `bds-fly3` with `truth:glidelog` against the local trace):

- **A rocket used before the server's gliding flag does nothing**: the driver holds a use until `GlideEvent`.
- **The local model is stale right after a build**: a plan made on cells the model had not received went through
  stone ("the corridor ahead is blocked" at once); the e2e waits until every fill of the course answers as built in
  the loop's block query.
- **A gliding body teleported into a 2-high bore lands**: BDS ends the glide on the teleport, and a glide requested
  1.6 blocks up never started before the ground; the S-bend is entered from the open air 10 blocks up, 14 before the
  entrance.
- **`flyIntoWall`** at 1.3 to 1.7 blocks a tick through a step's corner costs 4 to 8 damage a touch; a wall touch at
  low speed cost none. The threshold is the envelope's ([0056](../decisions/0056-flight-envelope.md)).
- An early series saw the glide start only on a falling tick, 7 ticks after a jump; that was a teleport artefact. The
  envelope measured a standing jump's glide from the 2nd airborne input, hence `GLIDE_DELAY` 1.

### Tests of the route planner

- `test/unit/skills/fly-route.test.ts`: the search, the sweep, the worker against the in-thread plan, the tracker over
  the worker's planner, and the benchmark below (prints its table, asserts the 20 courses the planner does).
- `test/e2e/fly-route.test.ts` (`bds-fly3`): three courses of the benchmark built with the truth pack in the private
  area, the bot put in the bore with an elytra on and 16 rockets in the hand, each flown twice; the server's damage from
  the hurt log, the truth position against the exit. Gate: the tunnel done at the exit with 0 damage in both runs; the
  staircase done at the top (its damage recorded, not gated); the S-bend recorded. Numbers: decision 0058 "Measured".

## Benchmark: the standard courses (`route/courses.ts`, `route/bench.ts`)

The courses are fully known worlds over the flat ground plus the fill boxes that build them with `truth:fill` (the
hull in stone slabs under 32 768 blocks, the bore in run-length air boxes), so the offline and the server runs fly the
same cells. A tunnel is a centreline of segments (straights, arcs of a radius and angle, sharp corners, slopes) carved
as the bore's cross-section every quarter block (an odd width through cell centres, an even one along cell
boundaries; the band's every cell at any heading); the waypoints are the bore's cross-section at each segment's end and
the exit. The bore geometry (`centreline`, `carve`, `bore`) lives in the truth pack's shared course module ("The
obstacle course" below). The harness flies the course on stepBody with the tracker, the burn of every rocket drawn at
random (seeded) and its end told 3 ticks late, the planner in-thread with 40 000 nodes / 2 s. Metrics: success (every
goal passed by the real body), hits (a collision while gliding; the speed at the first), the least clearance of the
real body from any solid, ticks, rockets, the plans (re-plans, partial ones, ms), the tracker's largest error from its
reference, the first plan's robustness over the burn branches (open loop). The unit test
(`fly-route.test.ts`, "route benchmark") prints the table.

The standard set, seed 3, burns drawn in 12..18 (`stair*` from standing; the rest entering at 1.2 blocks a tick with 8
rockets; the fields at 1.3 with 4):

| Course | Result | Clearance | Ticks | Rockets | First plan | Robust (open loop) |
|---|---|---|---|---|---|---|
| straight 3x3, 40 long | ok, 0 hits | 0.38 | 37 | 1 | 2210 expanded, 391 ms | yes (0.45) |
| straight 2x2 | ok, 0 hits | 0.53 | 37 | 1 | 435, 75 ms | yes (0.55) |
| straight 1x2 (1 wide, 2 high; margin 0.12) | ok, 0 hits | 0.19 | 25 | 0 | 37, 7 ms | (no rocket) |
| curve r16, 90°, 3x3 | ok, 0 hits | 0.31 | 30 | 1 | 2058, 446 ms | NO (0.00; flown 1.11 off at most, re-planned) |
| curve r8, 3x3 | ok, 0 hits | 0.35 | 19 | 1 | 339, 56 ms | yes (0.35) |
| curve r4, 3x3 | ok, 0 hits | 0.62 | 15 | 1 | 132, 22 ms | yes (0.62) |
| curve r8, 2x2 | ok, 0 hits | 0.27 | 27 | 1 | 165, 26 ms | yes (0.27) |
| corner 90°, 3x3 | ok, 0 hits | 0.37 | 14 | 1 | 75, 12 ms | yes (0.37) |
| corner 90°, 2x2 | ok, 0 hits | 0.29 | 26 | 1 | 36, 5 ms | yes (0.29) |
| S-bend 2x2 (r6, 60° each way) | ok, 0 hits | 0.26 | 19 | 1 | 56, 10 ms, partial first | yes (0.26) |
| climb 3x3 (6 up over 20) | ok, 0 hits | 0.34 | 31 | 1 | 129, 23 ms | yes (0.34) |
| drop 3x3 (8 down over 20) | ok, 0 hits | 0.31 | 30 | 1 | 814, 96 ms | yes (0.31) |
| **staircase 45°, 3 high, from standing** (margin 0.15) | ok, 0 hits | 0.16 | 44 | 1 | 479, 82 ms | NO (0.00; flown 0.00 off) |
| staircase 45°, 2 high, from standing | **hit** at 1.48 a tick after goal 1 | 0 | 8 | 1 | 2, partial | NO |
| 1-high slot, 6 long (margin 0.12) | ok, 0 hits | 0.13 | 4 | 0 | 1, 0 ms | |
| 1-high slot, 12 long | ok, 0 hits | 0.12 | 8 | 0 | 3, 1 ms | |
| random 3x3 a (4 segments, seed 11) | ok, 0 hits | 0.30 | 47 | 2 | 3877, 937 ms | yes (0.30) |
| random 3x3 b (seed 12) | ok, 0 hits | 0.38 | 47 | 1 | 6912, 2002 ms (the budget), partial first | yes (0.40) |
| random 2x2 a (curves only, seed 21) | **hit** at 1.30 a tick after goal 3 of 5 | 0 | 21 | 1 | 51, partial | |
| random 2x2 b (seed 22) | ok, 0 hits | 0.21 | 33 | 1 | 50, 11 ms, partial first | yes (0.21) |
| field 1 (18 pillars and slabs in 60 x 24 x 60) | ok, 0 hits | 0.80 | 51 | 1 | 1177, 505 ms, partial first | yes |
| field 2 | ok, 0 hits | 1.00 | 42 | 2 | 1459, 484 ms, partial first | yes |
| field 3 | ok, 0 hits | 0.95 | 44 | 1 | 1743, 590 ms, partial first | yes |

What the envelope predicts and the set shows:

- A 90-degree turn needs a rocket in every bore (the glide turn's radius of 6 to 15 at a sink of 0.15 a tick does not
  fit a 3-high bore for 12 to 20 ticks); the planner finds the powered snap (radius 1.4 to 3.7) and the boost held level
  through every curve down to radius 4.
- The 3-high staircase is flown as a 45-degree climb under boost at pitch -45, about ±0.4 of slack (the margin is 0.15
  there); the 2-high one is not (2.2 blocks needed; the jump is clipped to 0.2 by the ceiling and every edge from there
  is inside the margin).
- A 1-high slot is threaded level (the box is 0.6 high, the sink 0.15 a tick: 0.4 of slack lasts under 3 ticks without
  a boost, and a boost at pitch 0 pulls the sink to 0).
- The fields' first plans are partial by the 2 s budget and the flights still arrive: the tracker re-plans from the
  partial plan's end.
- The random 2 x 2 tunnels are at the edge: their diagonal parts allow only slow flight (the per-axis sweep), and a slow
  glide sinks out of a 2-high bore.
- With the world loading 12 blocks ahead of the body (`view: 12`: unknown is solid beyond, "chunks" every 4 blocks) the
  courses are flown with re-plans on the loaded cells (the unit test's straight 3 x 3: ok, 0 hits, re-plans > 0). From a
  stalled start (the body put into the bore at rest, as the e2e does it): curve r8 3x3, S-bend 2x2 and corner 3x3 ok
  with 0 hits.

The planning cost: an expansion is 30 to 45 edges of 3 swept ticks, about 0.1 to 0.15 ms; a tunnel's first plan 5 to
500 ms, a long random 3 x 3 up to the 2 s budget (40 000 nodes); the tracker's tick (35 candidates over 8 ticks) under
a millisecond. The worker takes the search off the tick (the live drivers ask 600 ms / 40 000 nodes).

## Route landings and takeoffs

A cell the flare and the brake refuse (the brake needs 3 of room over a precision goal) is handed to the route
planner, which decides whether an entry path exists and, in flight, flies it; and a takeoff nothing else can make is
searched the same way. The case it was built for: the inner platform of two 3 x 3 platforms stacked with 2 blocks of
air between them. The gliding box is 0.6 high, the body comes in sideways at the slot's height and brakes over the
floor; the envelope measured that a 2-high bore flown in at pitch -10 keeps the glide and at pitch 0 the box sinks onto
the floor, which on a cell is the touchdown (and that no jump glides under such a ceiling: the way out is the ledge
takeoff). One setting, `flyRoute auto|off` (default `auto`): `off` keeps the flare and brake landings and the older
takeoff chain only. Decision [0064](../decisions/0064-route-landings-and-takeoffs.md).

### What is landable (`landing.ts preciseGoal`, `route/landing.ts`)

An exact goal (`!fly <x y z>`) that is no plain floor is tried by the brake family: dry and safe, the brake simulated
from above along four bearings or along a corridor. When that fails, or the room over the floor is only 2
(`ROUTE_HEADROOM`), `planLandingRoute` runs with `flyRoute auto` (under a roof it may run first: "Route first or brake
first" below):

- **The spec**: the floor's cells (the same height, connected, within 1.5; a 3 x 3 platform's nine), the top, a shaft's
  rim, the ceiling.
- **The entry** (`routeEntry`): `ROUTE_ENTRY_OUT` (40) blocks out along a bearing, `ROUTE_ENTRY_UP` (9) over the top or
  the rim, 1.0 a tick heading in: where the cruise's glide line puts the body before an approach (APPROACH_HEIGHT over
  the entry top at the approach distance, sinking 0.1 a block, bled to about 1.05). A plan from there is the plan the
  tracker starts near.
- **The bearings**: the body's side first (`LandingOptions.from`), under a roof the corridors' (`corridorsOf` with the
  room the roof leaves), else every 45 degrees; at most `ROUTE_TRIES` (6).
- **The weights**: each bearing at `ROUTE_WEIGHTS` 2 then 1 (`RouteRequest.weight`). The greedy search finds the long
  landing edges (a 40-tick approach, the settles) in a few hundred nodes where the plain A* drowns in the open air over
  the cell; the plain A* is kept for what the greedy one misses (the pocket in a cliff face: the dive before the turn
  in).
- **The margin** (`specMargin`): the passage's narrower side: a 1-wide shaft 0.1, a 2-high slot 0.12, a 3-high room or
  a 3-wide pocket 0.2, the open 0.4 (a shaft that got the open-air margin could not be entered at all).
- **The goal** (`landingGoalFor`): the cell nearest the floor's centre, the other `cells` (a touchdown in any lands;
  `landsOn`, the tracker's goal check), and the heuristic's **`via`** hint: over the centre at the rim + 1 for a shaft
  (the way down at the hover's sink, 0.149 a tick), beside the room's mouth at the slot's height for a cell under a low
  roof (the creep in at 0.4). Without it the heuristic flies straight at a floor it cannot reach straight: the 1 x 1
  shaft 10 deep was not found within 60 000 nodes; with it and the weight it is found in 87 nodes.
- **The library**: `RouteRequest.library: 'landing'` (the planner's glides, turns and rockets with the manoeuvres and
  the brake landing's approaches and settles onto every landing goal).
- **The answer**: the first complete plan. The target becomes a precision goal (`precise`, its `cells`, its `rim`) with
  `route` (`RouteHandoff`: the bearing, the entry, the goals, the margin, the weight, the plan's ticks, rockets, edges
  and effort) and the bearing as a landing corridor (`bearing`, `ceiling`), so the cruise comes in along it. The log
  line: `landing for X: the goal itself (0 93 0, a cell under a roof 2 above, a route landing in from 180 (65 ticks, 0
  rockets; 210 nodes in 5 ms: approach+10/8 hover glide+35 hover settle; tried 1 bearing))`. `stillLandable` asks
  `ROUTE_HEADROOM` of such a cell.

The search runs in the planner worker (`RoutePlannerClient`; `commands-fly.ts` owns one per task over a grid of the
live model in which an unknown cell is solid). A landable cell costs tens of milliseconds; a cell that is not costs up
to 6 bearings x 2 weights x 800 ms before the search says so. The route lands a multi-cell floor up to 0.7 off the
asked cell's centre (any of the floor's cells is on target).

### Route first or brake first (`landing.ts ROUTE_FIRST`)

`ROUTE_FIRST = 'covered'` with `ROUTE_FIRST_OFF = 30`: a precision goal under a ceiling within OPEN_SKY asks the route
first and takes it when its bearing is within 30 degrees of the body's side (`o.from`); otherwise, and under open sky,
the brake first and the route after it (`LandingDeps.route.first` overrides either way). Why: under open sky the brake
is faster (by 18 %) and more exact (0.01 off the cell's centre); under a roof the route flies 11 % fewer ticks for the
same rockets and never goes around (the brake's corridor entry is its weak part) when it comes in from the side the
body arrives from, and from the far side it does not (decision 0067 "Measured: the obstacle course").

### The route landing in flight (`brain.ts route`)

The cruise flies as to any corridor target (the corridor entry 64 out along the bearing, the glide line, the descent
geometry). Two things differ for a target with a `route`: no approach of the landing families is ever started, and
within `ROUTE_HANDOVER` (44) on the bearing's side (within 60 degrees of it from the cell) the brain hands over to a
`RouteTracker` (phase `route`) with the planner's edges and the goals of the plan, the search in the worker (40 000
nodes, 600 ms), a rocket still burning seeded into the tracker's burn range. The tracker plans from the real state (the
entry is where it should be, not where it must be), re-plans as the body drifts, and the brain passes its controls
through, counting its rocket as the landing's. The brain's route phases fire only with no boost left on the loop (a
rocket the tracker asks for on a running burn is held, `fireHeld`). The flight ends as any other when the body stands;
a touchdown in any of the floor's cells is on target. No plan for 40 ticks, or no touchdown in `ROUTE_MAX_TICKS`
(400): a go-around, whose way back in hands over again; none left: the nearest safe ground. On the way in a target
under the glide line gets a small top-up at any flying speed (the tracker dives off a surplus more easily than it
climbs out of a deficit), none within 48.

The log: `route landing: handing over to the route tracker 44 out, 9.2 over the cell at 1.02 a tick (planned in from
180: ...)`, the tracker's `route: start: plan 65 ticks ...` lines, and the finish line's `landing route (149 ticks on
the route tracker, 7 plans, 6 re-plans, max error 0.31)`.

### The hand-over height (`brain.ts routeSink`)

The tracker lands from 5 to 13 over the cell at 0.65 to 1.3 a tick from 44 out (measured from the planned entry), from
17 and more not always. A route target therefore never circles (`spiralDue` is off for it): lined up on the corridor
(within 36 of it along the bearing, 30 degrees off at most), from APPROACH_DISTANCE + 60 in (farther when the surplus
needs it), `routeSink` compares the sink still needed a block to reach the glide line's height at the hand-over:

- up to 0.15 (`ROUTE_LEVEL_SINK`, the level glide's): the cruise as before;
- up to 0.2 (`ROUTE_SINK_MAX`): a steeper straight glide, the pitch from the glide's steady sink table
  (`pitchForSink`);
- beyond: S-turns along the corridor line, swung off the bearing by the angle whose longer path sinks what is needed
  at 0.158 a tick (at most 50 degrees: about 0.25 a block, `ROUTE_STURN_MAX`), the side flipped at the corridor's
  width.

A circle of one lap sinks 19 to 31 at the speeds it holds (radius 18 to 24; smaller ones bleed the speed to 0.4 to 0.7
a tick), too coarse for the band; a hand-over farther out (60 or 80) with a higher entry did not land better. Without
this the descent circle of a corridor target left the body 15 to 26 over the cell at 0.64 a tick at 44 out (a spiral
of radius 24 at 51 out, from 22 to 34 over the cell, left 6 over the glide line with its window a lap deep).

### The corridor's entry and the tangent circle (`brain.ts descend`, `corridorAim`, `steerClear`)

- The generic descent circle is left within 7 of its tangent point (`TANGENT_NEAR`) at 1.15 a tick or less; a circle
  tangent to the approach line bleeds its speed at pitch -5 to 1.1 (`CIRCLE_SPEED`) for the leave. Before, the pursuit
  passed the tangent point 5 to 6 off while the leave asked 4, at pitch 8 the speed stayed over 1.15, the circle went
  down to its forced exit 6 over the ground, slowed in the turn, and `pathAhead` saw the ground on every candidate and
  ended the flight `roof`.
- `steerClear` climbs out on a rocket (outside the landing phase) before it ends a flight `roof`.
- Near the entry (within `ENTRY_NEAR` 12 of it, or on the corridor line from 36 to CORRIDOR_OUT out within
  `ENTRY_BAND` 16 of it) the cruise aims along the corridor line `ENTRY_LEAD` 24 ahead of the body instead of at the
  point (`corridorAim`): a body that passed the entry point more than 60 degrees off its line turned back to it the
  long way at 15 degrees a tick, a U-turn that bled the speed (up to 19 rockets a trip by the route).

### The route takeoff (`route/takeoff.ts`, `commands-fly.ts takeoffFor`)

The last step of the takeoff chain, after the ledge, the jump on every heading and the vertical takeoff: the air
around the start is flooded (6-connected through the air cells, up to 6 000 cells within 32 blocks) for the cells under
`EXIT_OPEN_SKY` (16) of known air at or above the feet (`exitsFrom`, the nearest by the flood first), and from standing
a plan to a waypoint box 2 to 6 over such a cell is searched (`planTakeoffRoute`: the takeoff primitives, the margin
0.15, weight 2, at most 3 exits). A plan to an exit is taken only with a proof of the climb after it, and the climb
keeps the exit's line until the sky is open (the cave exit, [0077](../decisions/0077-cave-exit.md)).

The brain flies it with the tracker as its takeoff phase (`routeTakeoff`): the jump, the glide requested from the first
airborne tick (the loop holds it one input and asks on the 2nd, which the server takes), the first rocket from the
third gliding tick (`ROUTE_FIRE_GLIDE_TICKS`: on the second, the input that starts the glide on the server, the rocket
made no entity and the body left 2 up at glide speed with no boost), then the climb along the heading towards the
target once the exit is passed (or after `ROUTE_TAKEOFF_MAX_TICKS`, 200, or with no plan: the climb's path-ahead check
does what it can). No path-ahead check runs until the body is 6 over the start after a route takeoff
(`ROUTE_OUT_ABOVE`, the window the jump takeoff has by being slow): from 2 up at pitch 0 it "hit" the ground within 20
ticks on every candidate and ended the flight `roof`.

Under a 2-high ceiling the planner refuses at once (`stepState`: a jump clipped to `LOW_CEILING_RISE` never glides), so
the inner platform of the stack is left by the ledge takeoff (a small platform). The floor of a 1 x 1 shaft has no
route takeoff either (the jump's box has no margin in the bore; the vertical takeoff is the way out). The log: `fly:
route takeoff: 2696 exits under open sky; 2 93 0 (2 cells away): 5 ticks, 1 rockets, 2 nodes, 1 ms (takeoffR-20)` and
the finish line's `route takeoff (7 ticks)`.

### Tests of route landings and takeoffs

`test/unit/skills/fly-route-landing.test.ts` (the plans from the entry, the tracker flying them on stepBody, the whole
trips of the brain, the route takeoffs) and `test/e2e/fly-route-land.test.ts` (`bds-fly3`: `!fly x y z` onto
truth-built cells, the stacks with 2 and 3 of air, holes 1 x 1 and 2 x 1 two deep, a 1 x 1 shaft 10 deep, a room under
a roof 3 above, a 3 x 3 x 3 pocket in a cliff face, each twice from 150 to 270 blocks out, then `!fly` back out;
`FLY_F3_ONLY` picks cases). Numbers: decision 0064 "Measured".

## The obstacle course

The permanent flight benchmark: one set of courses, built the same on the server and offline, flown on one score, so a
change to the route code, the tracker or the brain's hand-over is measured on everything at once. Decision 0067, part
F4a.

### The courses (`packs/truth/src/course-layout.ts`, `course.ts`; `route/courses.ts`)

A layout is pure data (`courseLayout(name, origin)`): the ops (boxes of air, stone, dirt, grass or gold) that first
clear the course's volume (air from the ground's feet height up, dirt with grass on top under it, so a rebuild over
anything left is the same world) and then build the stations, and the legs to fly: a start (in the air at a speed and
heading, or standing), the goals (boxes to pass, or a landing: the cells, the top, a rim, a ceiling), the planner's
margin, chained or not. The module has no runtime imports, so the pack and the bot share it: `truth:course build <name>
x y z` executes the ops (`fillBlocks` calls of at most 32 768 blocks in a `runJob`, a ticking area held over each piece
while it fills, so nobody stands there) and answers the bounds, the op and block counts and the legs; `truth:course
clear` gives the flat ground back; `truth:course list` the names. The bot's `route/courses.ts` builds the bench's world
from the same ops (`layoutWorld`) and the `Course` legs from the same legs (`layoutCourses`, `obstacleCourse(name)`);
the benchmark's bore geometry (`centreline`, `carve`, `bore`) is in the shared module, so the tunnel and the staircase
are the benchmark's cells.

| Station | What | Start | Margin |
|---|---|---|---|
| `rings` | five 3 x 3 openings in 1-thick walls, 18 apart, at 7, 12, 6, 14 and 8 over the ground | standing on a 1 x 1 pillar 11 up (`START_UP`), 8 rockets | 0.3 |
| `slalom` | five 3-wide gates 14 apart, alternating 3 left and right of the line | the same | 0.3 |
| `tunnel` | the 3 x 3 S-tunnel (straights and arcs) 8 up, entered from the air | on a pillar 9 up | 0.3 |
| `stair` | the 45-degree staircase 3 high (the benchmark's), out of its top | standing at its foot (a gold block) | 0.15 |
| `overhang` | a landing on a 5 x 5 ledge 8 up against a cliff, under a roof 4 over it | gliding at the route hand-over's entry (40 out, 9 over the floor, 1.0 a tick) | 0.3 |
| `stack` | the stacked platforms: 3 x 3 at y+20 and y+23, the inner one landed through the 2-high slot | the hand-over's entry | 0.12 |
| `shaft` | a landing on the floor of a 1 x 1 shaft 10 deep | the hand-over's entry | 0.1 |
| `full` | climb (a start pad, the stair, the rings), weave (the slalom, the tunnel), ledge (the overhang), finish (from the ledge onto a finish pad), each going on from the last; then stack and shaft from their entries | the stations flown on to have no pillar in the way: a leg whose predecessor failed starts gliding there (0.3 a tick, the ledge 1.0) | |

The passage stations start standing on a pillar: the server cannot start a body in the air at a speed (with the
stations started by a teleport and the glide asked, the rings and the slalom fell from their start in 3 of 4 runs), and
a body standing still is where the plan was made when the worker answers. The landings start at the hand-over's entry,
the state the brain hands over in (from a pillar there the stack lands 3 of 8: a takeoff 30 up into a 2-high slot is
another problem).

### The score (`route/bench.ts`, `fly-course.test.ts`)

Offline `flyLegs` flies a course's legs in order on stepBody with the tracker (a chained leg starts from the body and
the rockets the last one ended with, when that one was done), over `COURSE_BURNS`: every rocket of a run burning 9, 12,
15, 18 or 21 ticks (the envelope's range and its middle), and three runs drawn at random in 9..21. A hit is flown
through (`continueOnHit`: the server's glide survives a scrape) and costs the envelope's wall damage
(`wallImpactDamage`, 10 x the speed lost - 3, the speed against the same step in empty space). Per course: done (every
goal passed), clean (done with no hit), ticks, rockets, damage, hits, re-plans and the least goals passed, as means
over the 8 runs (`scoreOf`, `scoreLine`). The offline runs use the planner in-thread, 600 ms / 40 000 nodes.

On the server (`test/e2e/fly-course.test.ts`, `bds-fly2`) the truth pack builds each course in the private area and
`flyRoute` (the tracker on the real body, the search in the worker, 600 ms and 40 000 nodes, `lead` 14) flies its
legs, 2 runs a station and 1 of the full course; the damage is the hurt log's, the corrections and re-plans the
driver's report. Gate: every course builds, every leg is flown, and each passage station passes all its goals in one
of its runs. The landings' rows are measured, not gated (the bare driver starts them from a fall; the brain's route
landings are `fly-route-land`'s). Numbers: decision 0067 "Measured: the obstacle course".

## Corridor flight

A long `!fly` to a goal reachable only through a cave entrance part of the way along (the bot at 0 100 0, the goal at
1000 0 1000): the coarse layer ([coarse.md](../coarse.md), decision [0066](../decisions/0066-coarse-layer.md)) plans a
corridor of legs over everything the bot has seen; the flight prices its mode on that graph and follows the fly legs:
the cruise to the entrance, the bore flown where it is 3 high, the rest walked. Decision 0067, part F4b.

```
!fly 1000 0 1000        far (> 96), covered (no open sky over the goal), a provider, flyCorridor auto
  -> plan (walk + fly, start walking, end standing)   corridor: fly 307, walk 20
  -> fly leg: sky stretch  -> the cruise to the cell 2 inside the mouth (or a shaft's floor, or the open
                              ground where the sky meets a covered volume)
              under stretch -> windows from standing (route trackers), the chunks waited for between them,
                              a short window or the tail after a bend walked
  -> walk leg: the navigator
  a failure marks its portal failed for its mode and plans again (at most 4); a change flown through is marked ok
```

Underground stretches fly only with `flyCave on` (default off; the windows in the cave style,
[0069](../decisions/0069-cave-flight.md)); otherwise they are walked (decision 0067, the hotfix: `UNDER_FLY`).

### The cost (`corridor/cost.ts`, `FlightCost`)

Every price is in ticks (walking is 4 a block in the layer), calibrated on [flight-envelope.md](../flight-envelope.md)
and the route measurements. Registered once per layer (`setCost('fly', ...)`, `registry.ts`).

| | price |
|---|---|
| open sky | 1 / 1.5 a block (the cruise) + 0.67 rockets per 100 blocks x `ROCKET_COST` 20 |
| a bore 3 x 3 or more | 1 a block + a rocket per 30 blocks; 2 wide x 1.5, 1 wide x 2.5 |
| 2 high | a glide in or a landing only: at most `GLIDE_IN_MAX` 6 blocks, else Infinity; under 2 Infinity |
| into a cave from the sky (x / z) | `MOUTH_ENTRY_TICKS` 160 (the brake landing just inside, the takeoff there) |
| out of a cave into the sky | 30 + a rocket |
| down a y portal (a shaft, a hole, the open top of a covered volume) | 60 + the drop at the hover's 0.149 a tick |
| up a y portal | the vertical takeoff: 0.8 a tick, a rocket per 31 |
| a climb sky to sky | a rocket per 31 blocks of the sky's floor rising |
| unknown space | 8 a block under y 64, 2.5 between 64 and 192, the sky's price x 1.15 above (high, never Infinity); + 60 at an unknown portal |
| water, a dig portal (`dug`), a portal the flight failed at | Infinity (the marks are per mode and decay: the walk may still take it) |
| a portal flown through before (`ok`) | x 0.9 |
| into flight (`switchCost`) | 0 from fly; a takeoff 60 + a rocket + the landing 100 (`LANDING_TICKS`); Infinity in water, in an unknown volume underground or one under 3 high |
| `ticksPerBlock` (the search's heuristic) | 0.667 (the cruise's speed alone) |

The landing price at a fly-to-walk change belongs to the walk cost's `switchCost` (the layer's 20); FlightCost prices
the landing in its own takeoff switch.

### Stretches and windows (`corridor/stretches.ts`)

`splitLeg` classifies each segment between two waypoints by the layer's volume at the body's height along it
(`flightSpace`: sky volumes are the cruise's; caves, surface volumes and unknown sections under y 192 the route
planner's). A change of class is a portal where the stretch before lands so the next starts from standing
(`changeCell`): into a mouth 2 blocks inside (`MOUTH_IN`), down a y portal on the floor under its centre (a shaft's
floor; with the layer's own corridors also the open ground of a covered chunk, where its sky meets the band under the
chunk's highest block), out of a bore just inside the exit. Waypoints are matched to their portals by the centre (the
layer lists the entry and the exit among the portals, not among the waypoints). `surface` volumes (open air under the
chunk's highest block) are flown as underground (the route planner from standing), so a corridor through low open
ground under tall trees is windows, not a cruise.

An underground stretch is flown a window at a time from where the body stands (`nextWindow`):

- the portals ahead as waypoint boxes (`portalGoal`: the opening, a cell more each way along its axis), a box every
  `WINDOW_STEP` 24 along a clear straight, and bend points where the straight line between two anchors leaves the bore
  (`bendPoints`: a 6-connected BFS through air at the body's height, at most 40 000 cells, pulled tight and recentred
  in the bore) so the route heuristic never aims through rock;
- cut at the first portal whose chunk is not loaded (the window lands on the last loaded portal's floor; the next waits
  up to 15 s for the chunks: the server holds a body at the edge of its loaded chunks, decision 0055) and at
  `WINDOW_BLOCKS` 320;
- the tail rule: when less than `UNDER_TAIL_MIN` 40 blocks follow the last bend, the window lands at least 6 before the
  bend and the tail is walked (flying out of a bend at cruise speed and landing within a few blocks of it failed 4 in
  10 offline at the live budget);
- a window shorter than 24 blocks (`UNDER_FLY_MIN`) is walked; a window that ends short of its landing is flown again
  from there (at most 2 more times), then the stretch fails.

A window is a chain of route trackers (`drive.ts TrackerChain`): 5 goals each (`CHAIN_WINDOW`), overlapping by 1, the
next one created when the active one has 2 goals left and ticked in shadow (it holds, fires nothing) until it has a
plan, then it takes over with the rocket still burning seeded into it; the last tracker plans with the landing library.
One tracker over a whole bore gets partial plans past about 100 blocks (the 256-block snapshot, the 600 ms budget) and
hits the wall, and the tracker cannot extend its goals. `flyStretch` runs the chain on the InputLoop like
`route/live.ts` (`RocketHand` scope `corridor`, the glide from the 2nd airborne input, chunk arrivals as world changes,
held corrections counted with the chunk-edge note). Each window is its own process (`tasks/process/corridor.ts
UnderFlyProcess`, `fly`, user; FLIGHT_PRIORITY while the body is in the air): the rockets to the hotbar, the elytra on,
the window, the ground; the refill from the box when the hand is low ("A window refills its rockets from the box"
below).

### The executor (`corridor/executor.ts`) and the entry

`CorridorExecutor.run(goal)` plans (modes walk + fly, `startMode` walk, `goalStanding`, `CORRIDOR_PLAN_MS` 4000:
flight is cheap in all the sky, so a covered goal makes the search exhaust the sky round it first: 3 600 volumes
offline, 7 700 and 2.2 s over the e2e's cold real chunks, where the default 500 ms gave a partial corridor ending in
the sky over the goal) and follows the legs:

- walk / mine legs: the navigator's own walk (not the fly-wrapped one);
- fly legs: the stretches; an underground fly leg whose unknown share (sampled every 4 blocks in its underground
  stretches) is over `UNKNOWN_FLY_MAX` 0.25 is walked instead (`walk (unknown)`);
- a sky stretch that lands within 64 blocks of its cell (`SKY_WALK_MAX`) walks the rest (along the roof and down the
  hole, round through the mouth): a cruise from standing that close does not fly (the takeoff, a flare and down on the
  spot in 14 ticks, no rocket); one that came down whole farther off (`landed_off`: its go-arounds ran out) is flown
  once more (`SKY_RETRIES` 1) before the change fails;
- a cruise the elytra does not cover (the sky stretch asks the elytra's cover before its takeoff, and a `FlyProcess`
  refused by the elytra's ask is the same: `refused: 'elytra'`) is walked to its cell (`walk (elytra)` in the legs);
  a walk that gets nowhere fails the leg with the same way's key, so the plan from there that draws the same leg ends
  the trip instead of asking the elytra again (Track FR7; before, the Realm's 1 265-block cruise was refused on all
  five plans);
- a failure (no floor known at a change, a cruise that ends far off, a window failed 3 times, a walk that fails) marks
  its portal `failed` for the mode and plans again from where the body stands (`MAX_REPLANS` 4);
- a partial corridor is followed to its end and planned again from there;
- the trip watches the health every tick and stops on a death or under `CORRIDOR_HEALTH_MIN` 12.

`!fly <x y z>` hands over when `corridorWanted`: `flyCorridor` not `off`, a provider (the task's registered one, else
`skills.nav.coarseLayer`), the goal more than `CORRIDOR_MIN` 96 away and covered (`skyTop` at or over the goal; unknown
counts as covered). The reply is `flying to <goal> along a corridor (...)`, the end `arrived at <goal> along a corridor
(fly 307, walk 20); 4 rockets, 1 cruise, 1 underground, 3 walks, 0 re-plans, 40.6 s` or `fly: the corridor to <goal>
failed: <why>`. `!fly stop` ends the trip after the step in progress. The cell query of the executor is the live model,
else the world cache (`world.cache.blockAt`), so the cell inside a mouth at the edge of the loaded chunks is known; the
windows are still cut by the live chunks. Each sky stretch swaps to the chestplate after its FlyProcess and back to
the elytra for the underground windows; the chestplate goes back on at the end of the trip; between windows the elytra
stays on. Only an exact `!fly <x y z>` to a covered goal more than 96 away takes the corridor; `!goto` / `!come` keep
their own fly-then-walk (and the windows beside the walk below).

### Tests of corridor flight

- `test/unit/skills/fly-corridor.test.ts`: the corridor world (`fly-corridor-world.ts`: the start on the flat ground, a
  3 x 3 mouth 150 blocks out, a 140-block 3 x 3 bore, a bend to +z, 30 more blocks, a 2-high section 12 long, a 9 x 9 x 5
  chamber closed but for it, the goal about 290 from the start, optionally a 1 x 1 hole through the bore's roof 60 in);
  the chain on stepBody (the burn drawn 9 to 21 ticks, its end told 3 ticks late, node budgets only so the numbers are
  the same everywhere); the executor over stub corridors (sky, mouth, bore, walk; the shaft drop; a failed mouth
  re-planned through the shaft; a short or far cruise; the unknown bore walked; a window failed 3 times) and over the
  coarse layer's own corridor (`terrainSource`).
- `test/e2e/fly-corridor.test.ts` (`bds-fly3`): the corridor world built with `truth:fill` in the run's private area,
  seen first by a scripted fly-over (teleports along the corridor after the build, every chunk dropped and loaded
  again) into a fresh world cache on the bot's world model, the coarse layer over that cache attached to the navigator
  as `index.ts` does. Cases: `mouth` (x 2), `shaft` and `blocked` follow stub corridors (`setCorridorProvider`);
  `layer` (the roof hole closed) and `layershaft` (open) follow the coarse layer's own corridor (no stub registered:
  `!fly` takes `skills.nav.coarseLayer`), each after a plan with modes fly + walk that checks the layer found the way
  in by itself.

Numbers: decision 0067 "Measured: corridor flight"; open points there.

## A window refills its rockets from the box

A corridor window under a roof (`flyCave`) whose hand is low refills from the fireworks box before its takeoff. An
open-air flight refills to a stack before its takeoff when the hotbar holds fewer than `fireworksMin` (default 16), so
a corridor trip that starts with a cruise reaches its first window with plenty loose; a window fires 1 to 4 (cave logs
n 8; proofs planned 1 to 4, n 11). The case is a trip that starts under the roof with few or no loose rockets: after a
death (the kit given back, or a box alone), after loose rockets were dropped or stashed, after a refused open-air
refill (a full inventory leaves the loose ones as they were), or a long underground trip of many windows with no cruise
between. No setting: the change acts only where a window had too few rockets to fly before; a trip with 8 or more loose
rockets at every window is decided and flown as before. Decision 0042, decision 12; the refill on the ground and the
flight from the box alone are in the kit's file ([flight.md](flight.md)).

### When and where it refills (`fly/kit.ts`, `fly/kitops.ts`, `tasks/process/corridor.ts`, `chat/commands-corridor.ts`)

- **When the refill is looked at.** A window whose loose rockets (the hotbar's, else the inventory's) are fewer than
  `WINDOW_ROCKETS_SURE` (8) and whose fireworks box holds rockets. With 8 or more nothing is looked at: the proof gets
  the loose count and the window flies as before. 8 is twice the most a cave window has planned or fired with loose
  rockets (4); a window that would need more than its hand is bailed out by its own tracker, never flown dry.
- **What the proof counts.** When the refill can be made where the body stands, the proof is planned on what the
  hotbar will hold after it (`rocketsForWindow`: up to a stack from the box), the takeoff's rule (`rocketsForFlight`)
  carried over to a hand that is low rather than empty. A window is decided on the rockets it will have. (With nothing
  loose and no refill every proof ended `partial (the goal is above what the rockets in the hand can buy)` and the trip
  walked.)
- **When it refills.** After the proof, when the loose rockets are fewer than the plan fires plus
  `WINDOW_ROCKET_RESERVE` (2: the trackers plan again in the air and may fire more than the proof). A hand of 3 with a
  plan of 1 flies on its 3.
- **Where the box goes under a roof** (`caveBoxSpots`, `unsafeBoxCell`). A free cell beside the body as in the open
  (empty, the lid free, a full top under it), and also: every side of the cell holds the dropped item (a solid, or a
  floor at the cell's height: an open side over a drop is a ledge the item can slide off when the box is broken); no
  water or lava beside it or over the lid (flowing water carries the item off, lava burns it); no sand, gravel or other
  falling block over the lid (a cave's ceiling holds them unsupported, and one falls into the cell once the box is
  gone); and a way for the body to the item: a side cell is next to the feet, a corner cell needs a free side cell, a
  cell two out a free cell with a floor between. The open-air refill keeps its own cells.
- **No cell, no room, a hostile.** Checked before anything is placed (`refillCheck({ under: true })`, the full
  inventory's refusal unchanged, and no hostile within `REFILL_MOB_REACH` 8). The trip says why once a trip for each
  reason: `fly: no rockets at hand and the refill from the fireworks box cannot be made here (no free cell next to me
  for the box); walking on underground and trying again further on`, or with some loose `fly: 3 rockets at hand and the
  refill ... cannot be made here (...); flying the windows on them and trying again further on`. With nothing loose the
  window is not proven and the executor walks to its first goal and asks again from there (a cell 16 blocks on is
  usually fine); with some loose the window is proven on them.
- **A box not carried again** ends the trip with the kit's line (`fly: the fireworks box lies on the ground near X Y Z
  ...`) and the trip's end line: no window flies away from the kit. A stop while the box is down answers once it is
  broken and picked up.
- **Hostile mobs.** The refill stands still about 2 s with the box down and a window open. It is not started with a
  hostile within 8 (feet to feet; the distance the eat floor keeps from every mob before a bite, docs/pve.md "The
  floors"): the window ends `no refill with a zombie 5.0 blocks away` and the trip proves it again from where it stands,
  counting only the loose rockets while the hostile is near (none loose: it walks on). Meanwhile the reflex
  (`mobReflex`) strikes whatever comes within 3.9 every tick, as under every task. The guard (priority 60, a fight; 85
  defend; 100 flee) pre-empts the window (a user process, 40): the refill then takes nothing more, closes the box, breaks
  it and picks it up; the window resumes after the fight without refilling again.
- **A refill that takes fewer than the proof counted** (a `take` refused half-way) flies on what it has and the
  trackers bail out when short.

The refill itself is about 4 s of standing.

### Tests of the refill

`test/unit/skills/fly-cave-refill.test.ts`: `rocketsForWindow` and `windowRefillWanted` (8 or more loose: the loose
count and no refill whatever the plan); the cave cells (a ledge, water and lava beside, water over the lid, gravel and
concrete powder over the lid, a corner cell behind two walls and a cell two out without a way, the no-free-cell reason,
the first unsafe cell's reason); `refillCheck({ under: true })` refusing a ridge the open-air check allows, and a full
inventory's reason; `UnderFlyProcess` with no refill asked making the same calls as before, refilling with the box
placed and picked up, starting no refill with a hostile in reach, ending on a box not picked up; an offline trip series
(the real executor, `runCorridorTrip`, the real `FlightKitOps` over a fake inventory and the world's blocks, a stub
planner that needs 1 to 3 rockets a window and a stub flight that fires them, the start 3 to 12 blocks inside the
mouth); the lines under 256 bytes; a source guard that the window's proof is given `rocketsForWindow`.
`test/e2e/fly-cave-refill.test.ts` (`bds-fly3`, `bds-fly2`): the corridor world, `flyCave on`, `fireworksMin` 32, the
body put 3 blocks inside the mouth, `!fly` to the chamber (about 175 blocks). Numbers: decision 0042 "Measured: the
window refill".

## Windows beside the walk

The setting `flyCaveWindows` (default off; it needs `flyCave on` and the route planner) lets the walk from a landing
along the landing probe's way (the walk after a landing takes the probe's way, [0088](../decisions/0088-a-walk-keeps-to-its-way.md))
fly the stretches under a roof where a window proven beside the walk is faster than walking them. With the setting off
nothing changes: the walk is handed the way and walks it. The tracker's rule the windows fly with
(`TrackerRules.refClear`) is new and only these windows take it. Decision [0091](../decisions/0091-windows-beside-the-walk.md).

### Why a cave walk had no windows

A `!goto` from the open to a goal deep in a cave flies to the cave's mouth (the landing search's long probe), lands,
and walks the rest along the probe's way. Nothing after the landing asked for a window:

- **The corridor executor serves `!fly` only.** Its windows under a roof are flown on a `!fly` trip along a coarse
  corridor; a `!goto`'s walk never reaches them.
- **The walk's re-check asks for a hop alone.** A walk is watched only while the goal is more than 48 blocks away in a
  straight line (with the hop on), and only when the walk starts more than 72 away (48 and a `flyRecheckBlocks` of 24).
  On a recorded Realm cave (`cave-under-probe.ts --along`, the hop asked every 25 blocks of the way): from the first 56
  blocks `no way under the roof`; two goals have a whole hop 82 and 107 blocks in (201 to 248 blocks of line, about 1.6
  s of proof), where the goal is 24 to 43 blocks off in a straight line and the re-check no longer asks; the rest `too
  short to fly (under 65 it is walked)`.
- **The passage** (`way-profile.ts`): 4 or 5 nodes under open sky at the mouth, then a passage 2 or 3 high over the
  feet (24 to 33 nodes of the way), then a tall passage 5 or more high and wide (22 to 86 nodes), with 30 to 50 blocks of
  drop from the landing to the goal.
- The corridor flight on that rest (`cave-rest-bench.ts`, the executor with the cave style from each landing cell, the
  burn 15, n 1 a goal): 2 to 18 proofs a trip, 2 to 11 of them unproven at the 2 s budget, one window flown a trip on
  four goals (49 to 90 blocks; two landed, two bailed out), 3 to 13 walks between them, 1.8 to 15.8 s of proofs
  standing. Stop and go: no faster than the walk.

### Each kind of stretch

| stretch | `!fly` (the corridor's windows) | `!goto` without the setting | `!goto` with `flyCaveWindows` |
|---|---|---|---|
| a 3 x 3 bore (the corridor world, the hook cave) | flown; the first window bails out short on 5 or 6 of 8 burns, the window into the bend on 8 of 8 | never asked | flown, landing before a bend |
| a bend (90 degrees and more) | as above | never asked | a window lands before it and the next starts beyond it (`wayTurns`) |
| a way along a passage's side row (the probe's, on the server) | n/a | never asked | taken off, aimed and landed in the passage's middle (`wayMiddle`): from the side row every proof hit |
| a passage 2 or 3 high over the feet | no takeoff | never asked | no takeoff: every proof from a node 2 high came back `every primitive from every reached state hits` in under 20 ms; no window starts where the head room is under 3 (`WAY_HEAD_MIN`) |
| a tall wide passage (5 or more) | proofs partial at the 2 s budget, or flown and bailed out | never asked | proven windows come within 0.20 to 0.28 of the walls at the takeoff (0.41 to 0.65 after it) and land under a burn: not taken (`wayProven`), walked ("Windows in a passage one burn long") |
| a chamber behind a low section | walked (the low section) | walked | walked: a window ends before a node with less head room than 3 |
| a slope down (30 to 50 blocks of drop) | as the tall passage | never asked | as the tall passage |
| a shaft down from the sky (the corridor world's roof hole) | flown down (corridor flight) | the flight's own landing | unchanged |

### The tracker's rule for these windows (`TrackerRules.refClear`)

A straight bore of clean ground bails its windows out for the tracker's reasons, not the planner's (`bore-bench.ts`,
the corridor e2e's trip offline, 8 burns):

- **A reference re-timed into the floor.** A plan is searched robust to the burn's two ends (the cave style sweeps no
  burn between: 20 to 40 times slower). The tracker re-times its reference to the burn it reads off the body; for a burn
  between the ends that reference runs into the bore's floor or roof. The body, clear of it, is then more than
  `bailError` (1.0) off it for 3 ticks and bails out `1.1 blocks off the plan`, on clean ground.
- **A re-plan from a reference inside a solid.** A plan asked from ahead (`replanLead` 12) starts on that reference:
  its search has no edge at all (`1 expanded of 1`), every re-plan of the window comes back so.
- **The bend.** The window into the bend flies at 1.5 to 1.6 a tick; the body's forecast on its best control collides
  8 ticks ahead and the brake begins (every burn). Its controller steers towards the reference, which for a burn between
  lies in the wall. Not changed by the rule.

The rule:

- a reference that lies within `PLAN_CLEAR_MIN` (0.05) of a solid is no sign of a body lost: the `off the plan`
  bail-out does not count those ticks;
- a re-plan asked from ahead whose reference there lies within 0.05 of a solid is asked from the body's own forecast
  there (the plan's controls flown from the body's state for the lead, each step clear of solids); when that forecast
  meets a solid too, the request is as before.

`!fly`'s corridor windows and the cave style do not take it: over the generator's twelve caves it landed as many
windows and one wide cave took more damage with it (decision 0091, decision 8). Its cost: one box test a tick and a
forecast of at most 12 steps a re-plan from ahead (the worst tick of a trip 5.4 to 9.4 ms with it, 5.5 to 24.8 ms
without, over 96 trips a side).

### How a window beside the walk is laid, proven and flown (`fly/cave/waywin.ts`, `chat/commands-fly.ts wayWalk`, `chat/commands-corridor.ts flyWayWindow`)

- **When.** `flyCaveWindows` on, `flyCave on`, the route planner on, and the walk handed a whole way (it starts on the
  cell a flight landed on with a probe's path to the same goal). A walk with no way handed is what it was.
- **The scout.** Every 250 ms (`WAY_TICK_MS`) while the walk has the body (no fight, no flee, no flight), the kit
  ready and a rocket at hand, it takes the first node of the way at least 2.5 s of walk ahead of the body
  (`WAY_LEAD_S`: the proof's 2 s and the stop) and at least 6 blocks past the last start tried (`WAY_RETRY_BLOCKS`),
  and lays a window from it along the way (`wayWindow`): the way pulled tight into via points, the cave style's
  corridor window (at most 96 blocks), its landing on a standable node of the way. A window that could not pay even
  flown at 22 blocks a second (`WAY_FLY_FAST`) is not proven (`wayWorthProving`). At most 24 proofs a walk
  (`WAY_PROOFS_MAX`) and 2 windows that bail out (`WAY_BAILS_MAX`).
- **Where a window runs.** No window starts on a node with less than 3 of head room over the feet (`WAY_HEAD_MIN`), and
  its stretch ends before the first such node. It ends before its way winds back past its start (`wayWindsBack`: the
  corridor window takes the via point nearest the body by the plane as the first still ahead, and on a way that comes
  back past its start a wall away a window from the way in took its first goal in the way back, across 8 blocks of
  stone, every proof of it hitting). It ends before the way turns more than 60 degrees off its first heading
  (`wayTurns`, `WAY_TURN_MAX`): a window lands before a bend and the next one starts beyond it. 60 is for the crafted
  rockets the Realm flies on; the plain kit loses about 10 s of the corridor world's 51 by it.
- **The middle of the passage.** The walk's own path keeps to no middle: on the test server the probe's way through a
  3 x 3 bore ran along its side row, where the body standing in its cell is 0.2 from the wall, inside the margin of 0.3,
  and every proof from it came back `every primitive from every reached state hits` at its 13th node. The takeoff,
  every via point and the stretch's end are taken in the middle of the passage by their nodes (`wayMiddle`: of the
  node's cell and its 8 neighbours that are dry floor with 3 of head room, the one whose nearest wall at the body's
  height is farthest, the nearest the node on a tie; a corner one only past an open side); the walk steps across to the
  takeoff cell when it stops.
- **The margin** is the passage's (`boreMargin` of the least head room and the least width across the way, measured
  across it: a 3 x 3 bore is 3 wide, not the 5 it is along a diagonal).
- **The proof** runs in the route worker while the body walks (`WAY_PROVE_MS`, the cave style's budget, 2 s and 80 000
  nodes; the rockets at hand and their burn, as the hop plans). It is taken only when it is complete, robust to the
  burn, keeps the window's margin all the way (`wayProven`; the corridor's proofs ask 0.15), and its landing stage
  begins with every burn out (`wayLandsUnpowered`: a bail-out cannot stop a burning rocket). The landing's rule is
  judged before the margin, and the clearance after the takeoff is named where it differs ("Windows in a passage one
  burn long"). A budget of 5 s took no more windows offline: the lead grows with it and the starts it passes by are
  the windows that paid.
- **The gate** (`wayGate`). The walk's price is the probe's ticks of that stretch at `PATH_PACE` (the landing search's
  price; the closed-loop walk measured 1.18 to 1.25 times the probe's seconds, so the gate is a little against the
  window; `wayPrice`). The window's cost is the plan's ticks, `WAY_OVER_S` (2 s: the stop, the elytra on, the
  touchdown's settle, the chestplate, the walk's new start), a proof from where the body stopped when it stopped more
  than 0.3 off the start, and with `flyLandMobs` what the hostiles round the landing cost (landmobs.ts `cellPrice`).
  Taken when it saves at least 4 s and 35 % of the walk's price (`WAY_SAVE_MIN_S`, `WAY_SAVE_SHARE`), with 2 rockets
  left after the plan's (`WAY_ROCKET_RESERVE`; no refill under a roof here). A window that bails out stands where it
  stopped and the walk goes on from there: it loses its own seconds at most; the margins keep the expected saving over
  zero for bail-outs up to about 3 in 10.
- **The stop and the takeoff.** The body on the start node (within `WAY_ARM_NEAR` 0.8 by the plane, standing, dry, no
  ladder: the walk's safe stop), the walk is stopped; the body stands still and steps across to the takeoff cell when
  it is not the node's own; a body more than 0.3 off the takeoff has the window proven again from where it stands (and
  the gate asked again with that proof's seconds). No window with a hostile within 8 of the body (`WAY_MOB_REACH`), or
  with `flyLandMobs` a creeper within 12 of the landing (`wayMobs`). The window is flown as a corridor window
  (`UnderFlyProcess`, the proven plan to the first tracker, the cave style's rules with `refClear`); a body moved more
  than 0.5 off the proof's start before the takeoff (`WAY_PLAN_OFF`; a fight in between) plans from where it stands.
  The chestplate goes back on; the walk goes on along the same way from the node the body stands on (the rejoin of
  decision 0088).
- **Safety.** No takeoff where the cave style says none (the takeoff edges of the cave library, the window's own
  margin); a window in the air is above the guard and the flee and lands; the guard has a hostile otherwise (the scout
  does nothing while it has the body). A death or the health under 12 ends the window as it ends a corridor trip and
  no window is armed after it. `!stop` ends the walk.
- **The log.** `fly: the window from X Y Z (B blocks along the way, N blocks to X Y Z, T ticks, R rockets, clearance
  C): the walk 14.2 s, the window 4.2 s (...): saves 10.0 s` or, not taken, `fly: the window from X Y Z (...): partial,
  4 of 5 goals (the ms budget ran out 4 of 5 goals in) (5312 expanded in 2002 ms); walked` (or `not robust to the
  burn`, `clearance 0.21, under the window's margin 0.30`, `but a rocket still burns where its landing begins`); then
  `fly: the walk to G stopped at X Y Z for a window under the roof to X Y Z (...)` and `fly: window 1 of the walk to G
  landed at X Y Z, 1 rockets; 1 of 1 landed` (or `ended (ground, bailed out) at ...`).

No planning is added before a takeoff from the open (the scout runs after the landing). A proof runs in the route
worker while the body walks, at most 24 a walk.

### Benches and tests

- `scripts/way-window-bench.ts`: the walk from each landing cell along the probe's way, the scout proving windows ahead
  of the body at the live budget (each proof's wall-clock counted as walk), a window taken flown on the physics engine
  (`cave/bench.ts flyWindow`: the chain of trackers, the worker's latency, each rocket's burn drawn), the walk priced at
  the closed-loop pace (1.22 times the probe's seconds), 64 rockets at hand; "before" is the walk alone. A case's runs
  draw their own burns for every flight; the proof from a start is made once a case and shared by its runs, and each
  run flies a copy of it (the tracker re-times the plan it flies in place, `p.states`). A proof that runs out of its ms
  budget is the machine's of that moment, and the shared proof replays it for every seed: a case near the budget is run
  twice. Options: `--clear corridor|takeoff|burns`, `--burn-margin`, `--late`. The made-up caves: the corridor world
  (its way the centre line) and the hook cave of the e2e (`fly-cave-way-world.ts`: a 2-high passage in, a 3 x 3 bore, a
  bend, 14 blocks across, a bend back, a 3 x 3 bore to a chamber; the way its centre line, or its inner side rows as
  the server's probe walked it). Timings that matter are taken on the test host under the live bot's CPU policy
  (`mac-run.mjs --as-live`, one bench worker).
- `scripts/bore-bench.ts` (the corridor e2e's bore, 8 burns), `cave-rest-bench.ts`, `way-profile.ts`,
  `cave-gen-bench.ts --style on,refclear` (the generator's twelve caves), `scripts/way-burn-probe.ts` (below).
- `test/unit/skills/fly-cave-way.test.ts`: the window from a way (on the way, at least `UNDER_FLY_MIN`, the bore's
  margin), the head-room cut (no start in the 2-high section, a window before it lands before it), the width across the
  way, the wind-back cut on the hook cave (`wayWindsBack`), the middle (`wayMiddle`: a side-row way's takeoff, via boxes
  and end on the middle row), the bend (`wayTurns`: no corridor window goes round its bend), `wayAt`, `wayPrice` (a deep
  drop's preference no time), `wayProven` (partial, not robust, under the margin, a narrow window's own margin, a burn
  left at the landing: `wayLandsUnpowered`; its order and words, which proofs fly unchanged over every combination),
  `wayGate` (the minimum, the share, the reserve, the landing's hostiles), `wayWorthProving`, `wayMobs` (a hostile by
  the body, a creeper by the landing with and without the look, a melee mob's price), `wayStretchOptions` (the cave
  style's rules with `refClear`, the kit), the setting off by default and the one place the scout is entered, the scout
  (the lead, the retry, the bail-outs, the proofs, a short way), the tracker's rule (a body 1.4 off a reference inside a
  floor bails out without it and flies on with it; a reference in clear air still bails out with it),
  `RoutePlan.flightClearance`, `flyBranch`, the bench's `burnsHold`, the search's unpowered landing, the rockets cap,
  `minBlocks` / `passMin`, and the guard that the bot sets none of the bench switches.
- `test/e2e/fly-cave-way.test.ts` (`bds-fly`): the hook cave built in a private area, seen by a scripted fly-over
  first; `!goto` to the chamber's centre from the flat ground 230 blocks off, the live flight settings (`flyCave on`,
  the drawn entry and the hop, `flyLandMobs`, `flyWayDown`, `flyLandOver`); plain or crafted rockets
  (`FLY_ROCKETS=crafted`), the setting off and on.

Numbers: decision 0091 "Measured".

## Windows in a passage one burn long

A tall passage whose stretch between two low (2-high) ends is about as long as one crafted rocket carries the body
gets no window: the burn's spread of 12 ticks is a quarter of a window, and no plan made before the burn holds every
burn. The case is a recorded Realm cave (the fixture of five goals, ways of 76 to 166 blocks from the landing at the
mouth); the rules hold for any passage of that shape. Decision 0091, decisions 10 to 18.

### The shape of the way in

The probe's ways from the landing to the five goals share their first 80 or so blocks (head room counted over the
feet): 13 to 18 blocks of 3 or more from the landing; a low passage of about 20 blocks with 2 and 3 by turns; 27 blocks
of 3 or more, dropping 13 (split by a 2-high node on two of the ways); a 2-high node; 11 blocks of 3 or more; another
2-high node on most ways; then the tall passage, 5 or more over the feet (the shortest way ends before it). The scout
lays windows only in the tall passage, from 67 to 100 blocks along the way: 25 to 44 blocks each, with 2 or 3 goals (a
via point or two and the landing).

### Why its windows are refused

- Every proof that completes (25 to 38 blocks, either kit) fires its one rocket in the takeoff and enters its landing's
  stage (past its last via point) with that rocket still burning: `wayLandsUnpowered` refuses it. The rest (25 to 44
  blocks: three goals, or two over the longest) run out of their budget 0 to 2 goals in.
- **The clearance a refusal names is the takeoff's.** The search sweeps a standing start's takeoff edge on the bare box
  (`search.ts startMarginFor`: the body stands where it stands), and a body standing in its cell is 0.2 from a wall
  beside it at its feet or head height and 0.28 from one at a corner: on a cave's uneven floor that is nearly every
  cell, the passage's middle too. After the takeoff the same proofs keep 0.41 to 0.65 (the search's margin there is
  0.4).

So `wayProven` judges the landing's rule before the margin and names the clearance after the takeoff where it differs:
`clearance 0.20 at the takeoff, 0.47 after it, but a rocket still burns where its landing begins`. Which proofs fly is
unchanged (guard test: every combination of clearance, clearance after the takeoff and a burn at the landing).
`RoutePlan.flightClearance` (`route/search.ts`, the edges after a standing start's first, joined over the pieces) is
for the log; nothing decides on it, and it is a running minimum over the edges a plan already has.

The margin stays the whole plan's, the takeoff included: judging it after the takeoff (`--clear takeoff`) left the
fixture unchanged and was mixed on the made-up caves for crafted rockets (decision 0091, decision 11).

### Why the windows that are proven do not land

- **The burns between.** The search proves a plan robust to the burn's two ends. The tracker re-times its reference to
  the burn it reads, and at a burn between the ends the re-timed reference runs into the wall at the next turn (`the
  plan's controls under a burn of 23 ticks hit at tick 34 of 45: the reference re-timed, a plan asked`; under 20, at
  tick 24); the re-plans from there come back partial (about 2 400 expanded in 0.6 s) or with no route, and the body
  bails out (`the body's forecast on its best control collides 5 ticks ahead`, `4.5 blocks off the plan`).
- **The end that may come any tick.** At the nominal burn the tracker's check of a burn that may end this tick (the
  no-boost forecast, then a wide yaw clear either way) swings the body off a plan that would have held. It stays: on
  the made-up caves switching it off changed nothing, and trusting the plan through it lost landings between the burns
  and gained a wall hit (decision 0091, decision 17).
- **The plan's landing under the burn.** Traced at the nominal crafted burn (25, a 29.9-block window, its plan
  `takeoffR-45 glide+35 rocket45L-20 ... brake180-20`), the body is on the plan (0.00 off) for 25 ticks, where the
  plan's landing turns the body round under the burning rocket (a brake on the boost). The end check flies another
  control there, the body is 0.48 off the plan a tick later and 1.4 off at tick 34, and the window bails out unhurt
  about 3.5 blocks short of its landing. A re-plan from a reference 12 ticks ahead comes back as a 6-tick brake that the
  body is not on.

### What one rocket carries

The physics engine's body from a standing takeoff (the jump, the rocket at pitch -20 on the third tick, then level, no
walls; `stepState`) runs at about 1.67 blocks a tick for as long as the rocket burns, and the 180 brake after the burn
takes 11 ticks and 6.4 blocks more.

| rocket | burn (ticks) | blocks to the burn's end | to a stop |
|---|---|---|---|
| crafted | 19 / 25 / 31 | 30.0 / 40.0 / 50.0 | 36.4 / 46.4 / 56.4 |
| plain | 9 / 15 / 21 | 13.3 / 23.3 / 33.3 | 19.7 / 29.7 / 39.7 |

A window whose landing begins with every crafted burn out needs about 50 blocks of straight line before its landing's
stage and 57 to its stop. The fixture's tall passage runs 44 to 53 blocks of way between its 2-high ends, and the
windows laid in it are 25 to 44 blocks (cut at a turn over `WAY_TURN_MAX` and at the low ends). The hook cave's
windows are 52 to 70 blocks and land with every burn out. What would fly such a passage: about 50 blocks of straight
line before the landing (a passage of 57 blocks or more), or a plan that holds every burn between the ends at the live
budget.

### Why the low passage stays walked (`WAY_HEAD_MIN` 3)

The most a window could save on each run of nodes with 3 or more of head room, flown at `WAY_FLY_FAST` (22 blocks a
second) with `WAY_OVER_S`, against the walk's price (`probe-low`, an upper bound with no turn, wind-back or proof rule;
the fixture's five ways):

| run (3 or more of head room) | blocks of way | at most saved | the gate asks | why no window |
|---|---|---|---|---|
| from the landing to the first 2-high node | 13 to 18 | 2.8 to 4.3 s | 4.0 s | its line under `UNDER_FLY_MIN` (24) |
| inside the low passage | 10 to 13 | 0.8 to 1.6 s | 4.0 s | under the gate |
| the stretch dropping 13 (three goals; split by a 2-high node on two) | 27 | 6.1 s | 4.0 s | its line is 20 blocks, under 24 (`nextWindow` from its first node) |
| the tall passage | 44 to 53 | 9.1 to 11.1 s | 4.6 to 5.4 s | laid; refused (above) |
| after the tall passage (one goal) | 31 | 6.5 s | 4.0 s | its line 21.6 to 22.9 blocks from its nodes with 3 of head room |

With the 2-high nodes in, the whole way could save 21 to 45 s, but every proof from a 2-high node hits at once (a
standing start's jump and first rocket need 3 over the feet) and no window through one has been proven. A takeoff in
the tall passage back towards the mouth or out of it meets a 2-high node at either end of the passage: not worth
proving. Bends are not what holds it: with the bend rule at 180 degrees (`turnMax`) the scout lays the same windows (17
starts on one way either way, the same proofs on all five).

## Windows that do not start under a full burn

Four ways for a window not to start under a full burn were measured on the fixture's passage at every burn, closed
loop, and on the made-up caves: a glide window with no rocket, a rocket fired later so that the burn is out before the
landing, a tracker that trusts the plan at the end of the burn, and a proof cache. None lands reliably, so nothing
changed in what the bot flies (`flyCaveWindows` and its default are as they were; the walk along such a passage is the
faster and the safe way). What exists is bench switches (decision 0091, decisions 15 to 18; numbers under "Measured:
windows that do not start under a full burn").

- **A glide window** (no rocket in the hand: `windowRequest` and the chain's `rockets` 0): a standing body on a level
  floor has no height to trade for distance (the jump gives about 1.2), so proofs refuse at once with `the goal is
  above what the rockets in the hand can buy` or end in `no route: ... every primitive from every reached state hits`.
  A glide down a dropping stretch would need a window under 24 blocks.
- **A rocket fired later** (`RouteRequest.landUnpowered`): the search refuses every edge that fires a rocket once the
  landing's stage has begun (past the last via point) or enters that stage with a burn that may still run
  (`route/primitives.ts edgeOf`; the same test `wayLandsUnpowered` makes on a plan); the windows' trackers re-plan with
  the same rule. The fixture's via point lies 14 to 16 ticks of flight from the takeoff, under the shortest crafted
  burn, and nothing reaches it from a standing start on the level without a rocket: fired at the takeoff the rocket
  burns past it, and later there is no flight to fire it from.
- **The plan trusted at the end of the burn** (a scratch switch that flies a complete plan on through every re-plan the
  burn and the margin would ask for and keeps the plan's control where the end check would fly another; not kept: it
  switches a safety check off). A plan proven at its burns is not flown onto its landing even at those burns, and
  between them the trusted plan's brake comes at the wrong time and meets the wall. From the plan's state 2 ticks after
  each crafted burn's end (the notice's lag) an unpowered plan to the landing or to any standable node within 30 nodes
  ahead (300 ms each) exists for only a few burns.
- **A proof cache.** Live, the scout proves each window once and the chain's first tracker flies it once (`drive.ts
  firstPlan`): no proof is handed out twice, so a cache has nothing to copy. A cache would spare the worker's time (up
  to 1.4 s a proof, 3 or 4 a walk), not the walk's (the scout proves while the body walks). A cache that hands out a
  proof must hand out a copy: the tracker re-times the plan it flies in place (`p.states`).

### The bench switches (nothing in the bot sets them)

- `RouteRequest.landUnpowered` (route/types.ts, the search's edges; `TrackerOptions`, `ChainOptions`, `StretchOptions`,
  `windowRequest` and `cave/bench.ts` pass it on). Off, it costs the search one comparison an edge tick.
- `ChainOptions.rockets` and `windowRequest`'s `rockets`: the rockets a window's plans may count on at most (0: a glide
  window).
- `WayWindowOptions.minBlocks` (the shortest window laid, default `UNDER_FLY_MIN`) and `passMin` (the head room a
  window's stretch runs on through, default `WAY_HEAD_MIN`).
- midBurns (the search sweeps burns between the two ends too) and `cave/bench.ts burnsHold` (`way-window-bench.ts
  --clear burns`: the plan's controls at each burn of the range up to the landing's stage, the takeoff counted only for
  a hit): measures, not rules.
- `scripts/way-burn-probe.ts` (`--variants live,glide,late`, `--min`, `--every`, `--fly-all`, `--rule takeoff`): every
  window the scout could lay along each of the fixture's ways (from every second or third node with `WAY_HEAD_MIN` of
  head room, at least `--min` blocks, each start and end once), proven at the live budget (2 s, 80 000 nodes) as the
  variant asks, and each proof that passes the variant's rule (or, with `--fly-all`, every complete robust one) flown by
  the windows' trackers on the physics engine (`cave/bench.ts flyWindow`, `refClear` on) at every burn of the kit's
  range: 13 flights a window. `way-window-bench.ts --late`.

A guard test holds that the walk, the corridor's windows and the cave style set none of them.
