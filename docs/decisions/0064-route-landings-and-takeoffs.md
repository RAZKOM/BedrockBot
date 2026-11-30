# 0064: Route landings and takeoffs (the planner in the flight)

Date: 2026-11-05. Status: accepted (flight v2, Track F3; builds on [0057](0057-flight-manoeuvres.md) (the manoeuvre
library and the brake landing, Track F1), [0058](0058-flight-planner.md) (the route planner, Track F2) and
[0056](0056-flight-envelope.md) (the envelope, Track F0)). Server: BDS 1.26.60.6 (`bds-fly3`, udp/19212, FLAT, strict
movement). Details and numbers: [../flight.md](../flight.md) "Route landings and takeoffs (Track F3)".

## Context

Track F1 lands where the flare cannot (a pillar top, a shaft floor, a cell under a roof 3 above) with the brake /
elevator family, and Track F2 plans and flies routes through tunnels, but nothing in the flight calls the planner:
`flyRoute` was the e2e's entry, the landing families still refuse every cell with less than 3 blocks of room
(`PRECISE_HEADROOM`), and the takeoff chain ends with the walk-out legs. The owner's headline case is exactly such a
cell: a 3 x 3 platform with another 3 x 3 directly over it, 2 blocks of air between them (the gliding box is 0.6
high; Track F0 measured that a 2-high bore flown in at pitch -10 keeps the glide and at pitch 0 the box sinks onto
the floor, which on a cell is the touchdown). Two more things were open: the route search missed the floor of a
1 x 1 shaft 10 deep within 60 000 nodes although the edge chain exists, and the live route driver duplicated the
controller's rocket plumbing.

Track F0's envelope arrived during the track and changed the takeoff model: the glide takes from the 2nd airborne
input of a jump (not once the body falls), a rocket works only from the input after the glide's first, the burn is
9 to 21 ticks and two rockets are the union of their lifetimes, and no jump glides under a 2-high ceiling.

## Decisions

1. **The planner decides what is landable; the families keep what they have** (`landing.ts preciseGoal`). An
   exact goal (`!fly <x y z>`) that is no plain floor is tried as before (the brake from above or along a
   corridor); when that fails, or the room over it is only 2 (`ROUTE_HEADROOM`), `route/landing.ts
   planLandingRoute` searches a plan from an entry state onto the cell's floor cells, bearing by bearing (the body's
   side first, under a roof the corridors' bearings), each at the greedy weight then the plain A*
   (`ROUTE_WEIGHTS` 2 then 1), in the worker. The first complete plan makes the cell a precision target carrying
   `route` (the bearing, the entry, the goals, the margin, the plan's effort) and the bearing as a Track BF
   corridor. Nothing is simulated twice: the plan found before the takeoff is the proof, the tracker re-plans from
   the real state in flight.
2. **The entry is where the cruise puts the body** (`ROUTE_ENTRY_OUT` 40, `ROUTE_ENTRY_UP` 9 over the top or the
   rim, 1.0 a tick heading in): the glide line's own arrival, so the plan found offline is the plan the tracker
   starts near. The brain hands over within `ROUTE_HANDOVER` (44) on the bearing's side (`route` phase) and the
   RouteTracker flies the rest with Track F1's edges (`library: 'landing'`), the search in the worker
   (`RoutePlannerClient`); a rocket burning at the hand-over is seeded into the tracker's burn range. No plan for
   40 ticks or no touchdown in 400: a go-around, which hands over again. The flight ends as any other once the body
   stands (`outcome`: on the floor's cells counts for a precision target with cells).
3. **The search gets three things it lacked** (`route/types.ts`, `search.ts`, `primitives.ts`):
   - a landing goal with **cells** (the floor's: a touchdown in any of them lands; the settle aims at the centre
     one);
   - a **`via` hint** for the heuristic: over the rim for a shaft (the way down at the hover's sink), beside the
     mouth of a low room at the slot's height (the creep in): the heuristic no longer flies straight at a floor it
     cannot reach straight, which is why the 1 x 1 shaft was never found;
   - a **heuristic weight** (`f = g + weight x h`, default 1): the greedy search finds a landing's long edges
     (an approach of 40 ticks, the settles) in a few hundred nodes where the plain A* drowns in the open air over
     the cell; the pocket in a cliff face wants the plain one (the dive before the turn in).

   The margin follows the passage's narrower side (`specMargin`: a 1-wide shaft 0.1, a 2-high slot 0.12, a 3-high
   room 0.2, the open 0.4); a shaft had been getting the open-air 0.4 and could not be entered at all.
4. **The route takeoff is the last step of the takeoff chain** (`route/takeoff.ts`, `commands-fly.ts
   takeoffFor`): after the ledge, the jump on every heading and the vertical takeoff are refused, the air around the
   start is flooded for the nearest cells under open sky and a plan from standing (the jump, the glide from the 2nd
   airborne input, a rocket from the glide's second input) to a waypoint box 2 to 6 over such a cell is searched; the
   brain flies it with the tracker as its takeoff phase and the climb goes on from the exit. Under a 2-high ceiling
   the planner refuses at once (the jump never glides: F0), so the owner's inner platform is left by the ledge
   takeoff (a small platform) as before.
5. **Track F0 in the route code**: the burn range 9..21 (`BURN`), `GLIDE_DELAY` 1 (one input of plain physics after
   the jump), the driver and the harness request the glide from the first airborne tick (the loop holds it one
   input), the tracker re-issues a rocket the body could not use yet on its first gliding tick, and the brain's
   route takeoff fires from the second gliding tick.
6. **One rocket hand** (`fly/rocket.ts RocketHand`): the controller and the live driver share the item use, the
   cooldown and the rocket entity's life, with F0's rules: the own rockets are a set (the boost ends with the last
   removal, never while a newer use waits for its entity), a use with no entity within 5 ticks fired nothing and its
   boost is taken back, the loop's own refusal of a glide request is no glide end.
7. **One setting**, `flyRoute auto|off`: `off` keeps the Track F1 search and chain (no route landing, no route
   takeoff). The planner runs only for a precision goal the brake refuses and for a takeoff everything else refuses,
   so a plain flight never pays for it.

## Consequences

- **Offline (stepBody).** From the planned entry (40 out, 9 up) the planner finds every case in 76 to 1 118 nodes
  (the stacks 2 and 3 high, the holes 2 deep, the 1 x 1 shaft 10 deep, the room at ground level, the pocket in the
  cliff face) and the tracker lands each with 0 hits in 3 of 3 seeds, error 0.00. Whole trips of the brain land on
  the goal cell of the 2-high stack through the hand-over (149 ticks on the tracker: the cruise hands over 26 high
  and slow, the tracker comes down); the 3-high stack and the room are Track F1's brake corridor landings (the
  planner is not asked). The route takeoff flies out of the 3-high stack, a hole and a low room on the model (1
  rocket, 7 to 11 ticks) and refuses the 2-high slot. The numbers are in flight.md.
- **On bds-fly3** (`fly-route-land.test.ts`, every case twice plus the takeoff out): the owner's inner platform
  under 2 of air is landed by the route twice, 0.05 and 0.41 from the centre, 0 damage, 1 rocket, 1 correction (63
  and 77 ticks on the tracker), and left by the ledge takeoff; the 3-high stack, the holes, the shaft, the room and
  the pocket are landed by Track F1's brake or flare, 0.02 to 0.11 off, 0 damage, and left by the ledge or the
  vertical takeoff. The route takeoff out of the room flew out in 9 ticks but its rocket went one input early and
  the climb's path check ended the flight `roof` on the ground outside (0 damage): the rocket now goes from the
  third gliding tick and the climb's path checks wait for 6 of height after a route takeoff (run 2 in flight.md).
- **The search's cost** in flight: the tracker's first request in the worker, 40 000 nodes / 600 ms; the plan before
  the takeoff up to 6 bearings x 2 weights x 800 ms when nothing fits (a cell that is not landable is then said so
  after a few seconds; a landable one is found on the first bearing in tens of milliseconds).
- **Not done**: a `!goto` onto such a cell (the walk-landing search keeps its 4 of headroom); the cruise's descent
  before a corridor target still arrives high and circles; the tracker in a 1-wide bore; a route into a staircase
  from its flat section (F2's benchmark, not re-flown here); the wall-damage rule of F0 is not a cost in the
  search; the continuous boost (the union of lifetimes) is known but no manoeuvre uses it.

## Measured

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "Route landings and takeoffs".

### Offline (stepBody; `fly-route-landing.test.ts`, the scratch sweeps)

The plans from the entry (40 out, 9 up, 1.0 a tick, the preferred bearing), with weight 2 and the hint, and the
tracker flying them on stepBody from that entry (3 seeds each, the search in-thread 600 ms / 40 000 nodes):

| Case | Margin | Plan | Nodes / ms | Flown (3 seeds) | Ticks | Max error |
|---|---|---|---|---|---|---|
| the stacked platforms, 2 of air | 0.12 | approach+10/8 hover glide+35 hover settle | 210 / 5 | ok, 0 hits | 66 | 0.00 |
| the stacked platforms, 3 of air | 0.2 | approach+10/8 hover glide+35 settle+20 | 108 / 3 | ok, 0 hits | 64 | 0.00 |
| a 1 x 1 hole 2 deep | 0.1 | approach+10/4 settle+20 | 76 / 1 | ok, 0 hits | 78 | 0.00 |
| a 2 x 1 hole 2 deep | 0.1 | approach+10/4 settle glide-20 | 86 / 1 | ok, 0 hits | 83 | 0.00 |
| the 1 x 1 shaft 10 deep | 0.1 | approach+10/4 settle+20 settle | 87 / 1 | ok, 0 hits | 117 | 0.00 |
| a cell under a roof 3 above at ground level (a room open on one side) | 0.2 | glideTurn45L glideTurn90R settle (in from 90, the 3rd bearing) | 1 118 / 13 | ok, 0 hits | 69 | 0.00 |
| a 3 x 3 x 3 pocket in a cliff face 30 high, 10 up | 0.2 | glideTurn45L approach+10/4 settle (in from 135, the 4th bearing) | 610 / 8 | ok, 0 hits | 71 | 0.00 |

The weight, the hint and the entry (the same cases from 24 out and 6 up, the first sweep): with weight 1 and no hint
the shaft and the 2-high stack were not found in 40 000 nodes a bearing; with the hint alone the shaft was still missed
at weight 1; with weight 2 and the hint every case but the pocket was found in 92 to 1 632 nodes, the pocket only at
weight 1 (hence `ROUTE_WEIGHTS` 2 then 1); from the lower entry the tracker stalled in the 2-deep holes on the rim (it
entered the 1-wide bore 0.2 off its centre); from the 40 / 9 entry everything flies.

Whole trips of the brain from 300 blocks south onto the goal `findLanding` gives (seeds 5 and 11):

| Case | Landing found | Flown | Off | Touchdown vy / h | Ticks | Rockets | Go-arounds | Route ticks (plans / re-plans, max error) |
|---|---|---|---|---|---|---|---|---|
| the stacked platforms, 2 of air | a route landing in from 180 | ok, on the goal cell, 0 hits | 1.13 | -0.16 / 0.26 | 543 | 5 | 0 | 149 (8 / 7, 0.05) |
| the stacked platforms, 3 of air | the brake, in from 0 under the roof (the route is not asked) | ok, 0 hits | 0.01 | -0.14 / 0.00 | 492 | 4 | 0 | 0 |
| the room at ground level | the brake, in from 165 (3 under the roof) | ok, 0 hits | 0.02 / 0.05 | -0.18 / 0.03, -0.11 / 0.33 | 505 / 723 | 4 / 5 | 2 / 4 | 0 |

So the planner was only asked for the 2-high slot (and for a hole, a shaft or a pocket when the brake's simulation
fails, which it does not on the model); the room at ground level was landed by the brake's corridor after 2 to 4
go-arounds. The hand-over state was the weak point: the cruise arrived a rocket's worth high and the descent circles of
a corridor target left the body 25.7 over the cell at 0.64 a tick at 44 out, so the tracker's first plans were partial
for a few ticks (149 ticks on the tracker against 66 from the planned entry). Fixed by `routeSink` (decision 0067, F4a
decision 5).

The route takeoffs on stepBody (the route found, then flown by the tracker from standing, 3 seeds):

| Case | Exits | Plan | Flown | Ticks | Rockets |
|---|---|---|---|---|---|
| out of the 3-high stack | 2 696 | takeoffR-20 to the cell beside the platform | ok, 0 hits | 7 | 1 |
| out of a 1 x 1 hole 2 deep | 5 167 | takeoff glide+0 rocket-60 | ok, 0 hits | 11 | 1 |
| from under a roof 3 above (the room) | 5 060 | takeoffR-20 out of the open side | ok, 0 hits | 7 | 1 |
| the inner platform of the 2-high stack | 2 705 | none (the jump never glides: F0) | | | |
| the floor of the 1 x 1 shaft | 4 956 | none (the jump's box has no margin in the bore; the vertical takeoff is the way out) | | | |

### On the server (`fly-route-land.test.ts`, `bds-fly3`, BDS 1.26.60.6)

Run 1: from the start on the flat (feet -60), `!fly x y z` onto each truth-built cell twice (150 to 270 blocks out),
then `!fly` back to a cell near the start from inside it (the takeoff out). "How" is what landed (the finish line);
"off" the truth feet from the cell centre once stood; "route" the ticks on the route tracker; the damage from the hurt
log (fall damage on).

| Landing | How | On the cell | Off | Damage | Rockets | Corr. | Ticks | Route | Touchdown vy / h | Go-arounds |
|---|---|---|---|---|---|---|---|---|---|---|
| **stack2 #1** (the inner platform under 2 of air) | **route** | yes | 0.05 | 0 | 1 | 1 | 181 | 63 | -0.162 / 0.130 | 0 |
| **stack2 #2** | **route** | yes | 0.41 | 0 | 1 | 1 | 194 | 77 | -0.194 / 0.120 | 0 |
| stack2 out (the takeoff from the inner platform) | ledge takeoff, flare | yes | 0.07 | 0 | 2 | 1 | 327 | | -0.167 / 0.350 | 0 |
| stack3 #1 (3 of air) | flare (the corridor landing, in from 0) | yes | 0.11 | 0 | 2 | 1 | 353 | | -0.109 / 0.319 | 0 |
| stack3 #2 | flare | yes | 0.11 | 0 | 3 | 2 | 372 | | -0.095 / 0.343 | 0 |
| stack3 out | ledge takeoff, flare | yes | 0.08 | 0 | 1 | 3 | 395 | | -0.115 / 0.345 | 0 |
| hole1 #1 (1 x 1, 2 deep) | brake | yes | 0.02 | 0 | 1 | 1 | 301 | | -0.151 / 0.008 | 0 |
| hole1 #2 | brake | yes | 0.02 | 0 | 1 | 1 | 301 | | -0.151 / 0.008 | 0 |
| hole1 out | vertical takeoff (6 up), flare | yes | 0.07 | 0 | 1 | 2 | 306 | | -0.105 / 0.347 | 0 |
| hole2 #1 (2 x 1, 2 deep) | brake | yes | 0.02 | 0 | 1 | 2 | 320 | | -0.177 / 0.007 | 0 |
| hole2 #2 | brake | yes | 0.02 | 0 | 2 | 2 | 268 | | -0.191 / 0.011 | 0 |
| hole2 out | vertical takeoff (6 up), flare | yes | 0.05 | 0 | 1 | 3 | 280 | | -0.103 / 0.339 | 0 |
| shaft1 #1 (1 x 1, 10 deep) | brake | yes | 0.02 | 0 | 1 | 1 | 263 | | -0.174 / 0.010 | 0 |
| shaft1 #2 | brake | yes | 0.04 | 0 | 1 | 2 | 330 | | -0.207 / 0.008 | 0 |
| shaft1 out | vertical takeoff (10 up), flare | yes | 0.12 | 0 | 1 | 1 | 222 | | -0.112 / 0.328 | 0 |
| room3 #1 (under a roof 3 above at ground level) | brake (the corridor) | yes | 0.02 | 0 | 2 | 3 | 401 | | -0.206 / 0.136 | 0 |
| room3 #2 | brake | yes | 0.09 | 0 | 2 | 2 | 546 | | -0.169 / 0.016 | 1 |
| room3 out, run 1 | **route takeoff** (out through the open side in 9 ticks, 1 rocket), then `roof` | NO (on the ground 15 out, 0 damage) | | 0 | 1 | 0 | 17 | | | |
| pocket #1 (3 x 3 x 3 in a cliff face, 10 up) | brake | yes | 0.03 | 0 | 2 | 3 | 352 | | -0.316 / 1.001 | 0 |
| pocket #2 | brake | yes | 0.02 | 0 | 2 | 4 | 341 | | -0.158 / 0.013 | 0 |

- The inner platform lands by the route, twice, with 0 damage: the brain hands over at 44 out, the tracker brings the
  body down beside the stack and in sideways under the upper platform, the glide ends on the inner floor. 1 rocket (the
  climb), 1 correction, the touchdown 0.12 to 0.13 a tick sideways and 0.16 to 0.19 down. The second run stood 0.41
  from the centre (the slide after a sideways entry is longer than the brake's).
- The stack's takeoff is the ledge takeoff (`a roof 2 up: 16 ledges on 9 cells, heading -180: clear, gliding 9.2 under
  the edge`), as the envelope predicts: 0 damage.
- Everything else is the brake family's (`preciseGoal` asks it first and it lands), 0.02 to 0.09 off, 0 damage; the
  holes and the shaft are left by the vertical takeoff (6 and 10 up), the room's 3-high ceiling by the route takeoff.
  The pocket's first landing touched down at 1.0 a tick sideways (the brake's K took it only 2 ticks before the
  pocket's back wall) and still stood 0.03 off with 0 damage.
- The one failure (room3 out, run 1): the route takeoff fired its rocket on the loop's second gliding tick, which on the
  server is the input that starts the glide (no rocket entity), so the body left the room 2 up at glide speed with no
  boost; the climb's path-ahead check, from 2 up at pitch 0, "hit" the ground within 20 ticks on every candidate and
  ended the flight `roof` on the ground 15 blocks out. Fixed by `ROUTE_FIRE_GLIDE_TICKS` (the third gliding tick) and
  `ROUTE_OUT_ABOVE` (no path-ahead check until 6 over the start).

The room case after the two fixes (runs 2 and 3 of `FLY_F3_ONLY=room3`, both passed; run 3's rows):

| Landing | How | On the cell | Off | Damage | Rockets | Corr. | Ticks | Touchdown vy / h | Go-arounds |
|---|---|---|---|---|---|---|---|---|---|
| room3 #1 | flare (the corridor) | yes | 0.05 | 0 | 2 | 4 | 649 | -0.106 / 0.324 | 1 |
| room3 #2 | flare | yes | 0.03 | 0 | 2 | 3 | 413 | -0.246 / 0.350 | 0 |
| **room3 out** | **route takeoff** (`5060 exits under open sky; X Y Z (4 cells away): 5 ticks, 1 rockets, 2 nodes, 1 ms (takeoffR-20)`; out through the exit after 10 ticks, 1 rocket, max error 0.57), then the climb to y -20.5, a dive descent, the flare | yes | 0.06 | 0 | 1 | 2 | 277 | -0.107 / 0.322 | 0 |

The ledge takeoff has no edge on the room's floor and the vertical takeoff's column is open only 2 up: the route
planner finds the way out through the open side in a millisecond and the flight flies it, lands 247 blocks away and
takes 0 damage. The room's own landings are the brake's corridor landings (the brake in run 1, the flare in run 3, 0 to
1 go-arounds).

## Open points: the flight guide's list

- Closed by decision 0067 ("The hand-over"): the hand-over state. The cruise arrived a rocket's worth high and circled
  first; a route target now sinks onto the glide line along the corridor (no circle). Left: from about 400 blocks out
  the hand-over is still 13.7 to 15 over the cell (the climb's height, the S-turns' 0.25 a block not enough over the
  last APPROACH_DISTANCE + 60), above the tracker's band of 5 to 13; every such trip still landed.
- `!goto` / `!come` onto such a cell keep the walk-landing search (4 of headroom, level neighbours): only an exact `!fly
  <x y z>` is handed to the route planner. A route landing is never a walk landing. What it would need: the autoFly
  hooks of `pve.walk` / `pve.come` call `planFlight` / `takeOver` with `exact` false, so `findLanding` never runs
  `preciseGoal` for the goal itself. For a block goal whose floor has 2 or 3 of room (`ROUTE_HEADROOM` up to
  `flyHeadroom`) and no walking path in (the probe's `none`, the stack's inner platform), the hook would pass `exact`
  (half 0.5) with the `route` deps it already builds, so the goal itself is a precision goal and the route planner
  lands on it (no walk after); `stillLandable(..., route: true)` for the re-check on the way; the player's own cell for
  `!come` the same. An e2e: `!goto` onto the inner platform of `truth:course build stack`.
- Closed by decision 0067 ("Route first or brake first"): the route planner was asked only after the brake's simulation
  failed. Covered goals now ask the route first and take it when it comes in from the body's side (`ROUTE_FIRST =
  'covered'`, `ROUTE_FIRST_OFF`), open-sky ones the brake first; the 2-deep holes and the shaft stay the brake's, the
  route plan for them is the fallback. Left: a route from the goal's far side flies round to its corridor at up to 24
  rockets (the room from the north-west by the route: 6.9 a trip against the brake's 1.4), so it is only the fallback
  there; a cruise that lines up on the corridor earlier would make it a choice.
- The search's cost when a cell is not landable: up to 6 bearings x 2 weights x 800 ms in the worker before
  `findLanding` says so (a landable one is found on its first bearing in tens of milliseconds).
- No route into a staircase from its flat section (the route planner's benchmark takes off there with the envelope's
  model; not re-flown on the server) and no route out of a 1 x 1 shaft (the vertical takeoff is the way out; the jump's
  box has no margin in the bore).
- The envelope's wall-damage rule (`wallImpactDamage`) and fall-distance rule are not costs in the route search (the
  margin keeps the box off the walls instead). The union of the lifetimes is used from a burn's earliest end on
  (`inBurnTail`); full stacking (`stackRockets`) stays off.
- Closed by decision 0067 ("The F0 model in the route code": the plans rode the burn's nominal end; the tunnel is 0
  damage twice on bds-fly2, max error 0.00): with the envelope's takeoff model in the planner (`GLIDE_DELAY` 1, the glide
  asked from the first airborne tick) `fly-route`'s 3 x 3 tunnel on bds-fly touched a wall once in each of two runs (1.9
  and 1.7 of `flyIntoWall`, 3 local hits, the second run ended `ground` after 3 of 4 goals; the first plan
  `takeoff glide+35 x3 glide+0 rocket90L-20 ...`, max error 0.98, 2 of 5 plans partial), where the planner's own run 6 had 0
  damage; the staircase was clean (0 hits, 0 damage, 0 corrections, twice, 38 ticks, 1 rocket). The server's glide came
  on the same input as the model's (the trace: `11 air vy 0.33, 12 air 0.25, 13 G 0.22` against the server's `15 a
  0.42, 17 a 0.33, 18 G 0.22`), so the takeoff matched; what drifted a block before the snap turn into the curve was not
  analysed (the e2e's trace ends at 40 ticks), and `fly-route`'s tunnel gate (0 damage) was red until the fix.
- `fly-terrain`'s `site` case flies out from under its 91 x 86 roof 3 up by the route takeoff instead of walking 28
  blocks to a site (the route takeoff comes before the site search in the chain; it arrived with 0 damage); the case
  accepts either way out.
