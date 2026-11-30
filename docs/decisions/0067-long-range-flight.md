# 0067: Long-range flight (flight v2, Track F4)

Date: 2026-11-06. Status: accepted (flight v2, Track F4; builds on [0066](0066-coarse-layer.md) (the coarse layer,
Track CB), [0064](0064-route-landings-and-takeoffs.md) (route landings and takeoffs, Track F3), [0058](0058-flight-planner.md)
(the route planner, Track F2) and [0055](0055-terrain-safe-cruise.md) (the server holding the body at chunk edges)). Server: BDS 1.26.60.6
(`bds-fly3`, udp/19212, FLAT, strict movement). Details and numbers: [../flight.md](../flight.md) "Corridor flight
(Track F4b)".

## F4b: corridor flight

### Context

The owner's case: the bot at 0 100 0, the goal at 1000 0 1000, reachable only through a cave entrance part of the
way along. The cruise (FlyProcess, the takeoff chain, the landing families) flies to a point and lands there; the
route planner (Track F2) flies a bore from a state it plans from, within one snapshot of at most 256 blocks a side
and a budget that gives partial plans past about 100 blocks; the walk navigator walks, and since Track CB it
follows the coarse layer's corridors on foot. Nothing put them together: the flight landed over the goal and the
walk could not find the entrance. The coarse layer answers "which way, in which mode" over everything the bot has
seen, as legs of walk / mine / fly through volumes and portals; the flight has to price its mode on that graph and
follow its fly legs.

### Decisions

1. **Flight prices itself on the coarse graph** (`skills/fly/corridor/cost.ts`, `FlightCost implements
   CoarseCost`, registered once with `setCost('fly', ...)`). Every price is in ticks, calibrated on
   [../flight-envelope.md](../flight-envelope.md) and the measured flights: open sky at the cruise's 1.5 blocks a
   tick plus its top-up rockets (0.67 per 100 blocks); a bore of 3 x 3 or more at 1 block a tick with a rocket
   every 30 blocks (narrower x 1.5, one wide x 2.5); powered flight needs 3 high, a 2-high opening or volume is a
   glide in or a landing only (at most 6 blocks); a y portal down is the brake over it and the hover's sink
   (0.149 a tick), up it is the vertical takeoff; a rocket is the route planner's `ROCKET_COST`; unknown space is
   high but finite (8 a block underground, 2.5 between y 64 and 192, the cruise's price x 1.15 above). Water, a dig
   portal (`dug`) and a portal the flight failed at are Infinity (the layer's marks are per mode and decay, so the
   walk may still take that opening). A takeoff from standing (`switchCost`) is 60 + a rocket + the landing 100,
   refused in a volume under 3 high or unknown. `ticksPerBlock` 0.667 (the cruise's speed alone) for the
   search's heuristic.
2. **A fly leg is cut into stretches where the flight changes how it flies** (`stretches.ts splitLeg`): sky
   volumes are the cruise's, everything else (caves, surface volumes under a roof, unknown sections under y 192)
   the route planner's. At a change the stretch before lands where the next one starts from standing: just inside
   a mouth (2 blocks in, `MOUTH_IN`), on a shaft's floor, or just inside an exit. Waypoints are matched to portals
   by their centres (the layer lists the entry and the exit among the portals, not among the waypoints).
3. **The sky stretch is the cruise to an exact cell**: the `!fly <x y z>` chain (the takeoff chain, `planFlight`
   with the exact goal, FlyProcess, the landing families and the route landing of Track F3). A landing within 64
   blocks of the cell walks the rest (`SKY_WALK_MAX`; the navigator finds the way, along a roof and down its hole or
   round through a mouth): the 1 x 1 shaft took 1 to 4 go-arounds on the e2e and two runs ran out of them 31 and 35
   blocks off, and a cruise from standing that close does not fly (a takeoff, a flare and down on the spot in 14
   ticks; the cruise is made for `flyMin` 200 and up). A cruise that came down whole farther off (`landed_off`) is
   flown once more (`SKY_RETRIES` 1); after that, a crash or a failed walk, the change failed.
4. **An underground stretch is flown from standing a window at a time** (`nextWindow`, `drive.ts`): the portals
   ahead as waypoint boxes, a box every 24 blocks along a clear straight, bend points where the line between two
   anchors leaves the bore (a BFS through air pulled tight and recentred), the landing last. A window is cut at the
   first portal whose chunk is not loaded (it lands on the last loaded portal's floor; the next window starts
   there once the chunks arrive: the server holds a body at the edge of its loaded chunks, ADR 0055), at 320 blocks, and before the last bend when the tail after it is under
   40 blocks (`UNDER_TAIL_MIN`; that tail is walked). A window under 24 blocks is walked. Each window is a chain of
   route trackers (`TrackerChain`: 5 goals each, overlapping by 1, the next planned in shadow 2 goals ahead, the
   last with Track F1's landing library), because one tracker over a whole bore gets partial plans past about 100
   blocks and the tracker has no way to extend its goals. A window runs as its own `fly` process
   (`tasks/process/corridor.ts UnderFlyProcess`, FLIGHT_PRIORITY while in the air).
5. **Walk where flight does not fit**: walk and mine legs go to the navigator's own walk; an underground fly leg
   whose sampled unknown share is over 25 % (`UNKNOWN_FLY_MAX`) is walked, never flown.
6. **Failures go back to the layer**: a failed change, a window that fails three times or a failed walk leg marks
   its portal `failed` for its mode and plans again from where the body stands (at most 4 re-plans); a change
   flown through is marked `ok`. The plan asks for modes walk + fly, starting on foot, ending standing, with 4 s of
   search (`CORRIDOR_PLAN_MS`): flight is cheap in all the sky, so a covered goal makes the search exhaust the sky
   round it before it takes the way in (7 700 volumes, 2.2 s, over cold real chunks on the e2e; the layer's default
   500 ms gave a partial corridor ending in the sky over the goal).
7. **The entry is `!fly`, kept small**: an `!fly <x y z>` farther than 96 blocks whose goal is covered (no open sky
   over it) follows a corridor when the task has a provider (a registered stub, else `skills.nav.coarseLayer`)
   and the new setting `flyCorridor` is `auto` (`off` keeps the plain cruise). `!fly stop` ends the trip after its
   step. walkOut / openSkyLeg are unchanged.

### Consequences

- The flight reaches goals that are only reachable through an opening: the cruise to the opening, the bore flown,
  the rest walked. Measured on bds-fly3 with stub corridors and with the coarse layer's own: with the roof hole
  closed the layer finds the mouth partway along by itself (the fly leg comes down onto the open ground of the
  mouth's chunk and the window flies in through the mouth), with it open the layer takes the hole (found on all 5
  areas). Every case of the two e2e runs on the final code arrived with 0 damage. Two earlier stub `shaft` runs did
  not: the cruise ran out of go-arounds 31 and 35 blocks off and the stub had no other way in. The layer's own
  corridors arrived in all 10 runs, one through a re-plan (docs/dev/flight-routes.md "Corridor flight").
- The real layer's `surface` volumes (open air under a chunk's highest block) are flown as underground: the cruise
  lands where the sky meets them and the route planner flies on from standing.
- A fly leg costs a landing and a takeoff at every sky / underground change; a window ends on a floor. The
  underground part is slower than one continuous flight would be, and safe in its pieces.
- The chestplate goes back on at the end of a trip only; between windows the elytra stays on.
- The route tracker's missing extend / replan-with-new-goals call is worked round by the chain (Track F4a's
  file; a proposal, not a change).

## Hotfix 2026-11-06: underground stretches walked, trips end on low health or a death

The first Realm trip into a real cave died there (`death.attack.flyIntoWall`). The underground windows flew on
partial plans at the live planner budget: "corridor ahead is blocked" at clearance 0, a window handed over with no
plan yet, local-to-server errors up to 5.4 blocks, hits of 6.5 and 2.8. A golden carrot started mid-glide and took the
hotbar, so a rocket fired nothing. The trip carried on at 6 and at 3 health, and after the respawn it tried again.
The e2e bores are clean 3 x 3 tubes; real caves are not.

1. `UNDER_FLY = false` (executor.ts): underground stretches are walked. The cruise to the mouth or the shaft is
   still flown. The windows stay in the code (`underFly: true`) for a cave benchmark first.
2. The trip watches the health every tick and stops on a death or under `CORRIDOR_HEALTH_MIN` 12
   (commands-corridor.ts).
3. No meal, armour or keeper pass while gliding (the survival kit's `inactive` gate, tasks/registry.ts).

## F4a: the obstacle course and the route fixes

Status: accepted (flight v2, Track F4a; builds on [0064](0064-route-landings-and-takeoffs.md), [0058](0058-flight-planner.md),
[0057](0057-flight-manoeuvres.md) (the manoeuvres and the brake, Track F1) and [0056](0056-flight-envelope.md) (the envelope,
Track F0)). Server: BDS 1.26.60.6 (`bds-fly2`, udp/19210, FLAT, strict movement, fall damage on). Details and numbers:
[../flight.md](../flight.md) "Obstacle course (Track F4a)".

### Context

Each flight track measured itself on its own cases: F2's tunnels, F1's brake cases, F3's route landings. Nothing
flew them all in one place on one score, so a change that helped one could break another unnoticed: F0's
corrected takeoff model left F2's `fly-route` 3 x 3 tunnel scraping a wall at 1.7 to 1.9 blocks a tick. Three of
F3's open points were about how a route landing is flown, not whether it is found: the cruise handed over to the
tracker a rocket's height too high after a circle, the route was asked only after F1's brake simulation failed,
and the room at ground level ended `roof` once under load.

### Decisions

1. **The course is data, shared by the server build and the offline bench.** `packs/truth/src/course-layout.ts`
   is a pure module (arithmetic and types only): a layout is the ops that clear the course's volume (air from
   the ground up, dirt and grass under it, so a rebuild is the same world over anything left before) and build
   the stations, and the legs to fly (a start, the goals: boxes to pass or a landing spec, the planner's margin,
   chained or not). `truth:course` build, clear and list (`course.ts`) only execute the ops, in `fillBlocks`
   calls of at most 32 768 blocks inside a `runJob`, holding a ticking area over each piece. The bot's
   `route/courses.ts` imports the same module (as `bridge/commands.ts` imports the pack's protocol) and makes the
   bench's worlds and legs from it (`layoutWorld`, `layoutCourses`, `obstacleCourse`); F2's bore geometry moved
   into the shared module rather than being written twice.
2. **The stations and the full course.** Rings at 7, 12, 6, 14 and 8; a slalom of five gates 3 off the line; the
   3 x 3 S-tunnel; the 45-degree staircase 3 high from standing; a landing on a ledge under a roof 4 over it; the
   owner's stacked platforms (3 x 3 at y+20 and y+23, the inner one landed through the 2-high slot); a 1 x 1 shaft
   10 deep. The full course chains a start pad, the stair, the rings, the slalom, the tunnel, the ledge and a
   finish pad (each leg goes on from the body and the rockets the last one ended with); the stack and the shaft
   are flown from their hand-over entries. The rings, the slalom and the tunnel flown alone start standing on a
   1 x 1 pillar (11 or 9 up in front of them): the server cannot start a body in the air at a speed (a
   teleported body falls, and its glide did not always take), and a body standing still is where the plan was
   made when the worker answers. The stations the full course flies on to have no pillar in the way (a leg whose
   predecessor failed starts gliding there). The landings start gliding at the hand-over's entry at 1.0 a tick,
   the state the brain hands over in: from a pillar there the takeoff 30 up into the stack's slot is another
   problem (3 of 8 offline), and on the server the bare driver starts them from a fall, so their e2e rows are
   measured, not gated (the brain's route landings are `fly-route-land`'s).
3. **The score** (`bench.ts flyLegs`, `scoreOf`): done, clean, ticks, rockets, wall damage, hits, re-plans and
   the least goals passed, over `COURSE_BURNS` (9, 12, 15, 18 and 21 for every rocket of a run, three random
   draws). Offline a hit is flown through (`continueOnHit`) and costs F0's `wallImpactDamage`; on the server the
   damage is the hurt log's and the corrections and re-plans the driver's report.
4. **The route model follows F0 (fix a).** No rocket on the glide's first input after a jump (`glideFresh`). The
   tracker flies each candidate on the burn's earliest and latest end as well as its nominal while the end is
   unknown, adds held candidates with wider turns when the plan's tail hits for one of them and asks once a burn
   for a plan from there; the search branches a burn already running from its start; a burn past the plan's
   nominal asks for a re-plan; a rocket the driver held (`fireHeld`) leaves the belief as it was. None of that
   made the e2e's tunnel safe: no plan robust over 9..21 exists there (20 s and 400 000 nodes did not find one),
   and the plain plan's snap turns rode on the burn's last nominal ticks. Two rules did: **a rocket may be used
   once the burn may be over** (`inBurnTail`: past the burn's earliest end, 9 ticks, in the search and the
   tracker), which F0's union of two lifetimes makes safe, so the plan boosts where it turns instead of hoping
   the old burn still runs or has ended; and **a rocket on a control the tracker skipped** (the body a tick
   ahead of the reference) is fired late instead of lost. The rule from the burn's nominal end was flown first:
   12 of 13 clean offline, but on bds-fly2 both runs drew 19- and 20-tick burns, the belief's nominal moved on
   past the plan's and the plan's corner rocket was held for it (2.2 and 6.5 of damage); from the earliest end
   13 of 13 offline with a max error of 0.00, and 0 damage twice on the server. Full stacking (`stackRockets`,
   any time) made the tunnel clean as well but cost the rings and the S-tunnel their clean runs (more speed in
   the gates), so it stays off. `BURN.nominal` stays 15 (F0's mean 15.7; 10 flew worse). **The first plan of a
   gliding body is asked ahead** (`TrackerOptions.lead`, `flyRoute` with the worker: the ticks of `maxMs` and
   2): it starts where the hold takes the body by the time the worker answers, and the hold flies until then;
   an air start at 0.3 a tick fell off every first plan before.
5. **The hand-over comes down onto the glide line first (fix b).** A route target's cruise no longer circles once
   lined up on the corridor: from APPROACH_DISTANCE + 60 in, the sink still needed to reach the glide line's
   height at the hand-over decides: the level glide up to 0.15 a block, a steeper glide up to 0.2, S-turns
   along the corridor line up to about 0.25 (`routeSink`). A lap of a circle sinks 19 to 31, too coarse for the
   tracker's band (5 to 13 over the cell).
6. **Covered goals ask the route first, from the body's side (fix c).** `landing.ts ROUTE_FIRST = 'covered'`:
   under a roof the route planner before F1's brake when the route comes in within `ROUTE_FIRST_OFF` (30
   degrees) of the body's side, else the brake first and the route after it; under open sky the brake first.
7. **The corridor's entry and the tangent circle (fix d).** Near the entry the cruise follows the corridor line
   (`corridorAim`) instead of aiming at the entry point, which a body arriving more than 60 degrees off passed
   and turned back to; a descent circle tangent to the approach line is left within 7 of its tangent point at
   1.15 a tick or less (bled at pitch -5); `steerClear` climbs out on a rocket before it ends a flight `roof`.
8. **No powered flight without a safe plan** (`tracker.ts PLAN_CLEAR_MIN`, after the Realm cave death the corridor
   hotfix answers). The tracker fires a rocket only on a plan it is tracking whose least clearance is 0.05 or
   more; a plan made with the request's margin clears by more than that, one under it was asked for from a body
   already within the margin of a solid. With no plan (the first not back yet, the lead's hold, a blocked partial
   plan run out, `failed`) no rocket goes, and a held or late rocket is dropped rather than kept for the next
   plan. With no plan the level hold flies only while it sweeps clear for HORIZON ticks, else the evade rule
   steers, unpowered. The tracker does not end the flight on this itself: the drivers keep their own ends (the
   brain's go-around or landing on `failed`, `flyStretch`'s `failed` and tick cap).

### Consequences

- One command builds any course on a server with the truth pack, one bench call scores it offline, and the e2e
  `fly-course.test.ts` flies the same legs with the bare route driver.
- Plans spend a rocket on a running burn where they need the boost: the stations cost up to 0.8 of a rocket
  more each and are clean in every offline run.
- The brain's route phases fire only with no boost left on the loop (their gate), so a rocket the tracker asks
  for on a running burn is held there (`fireHeld`) until the loop's own count runs out.
- Track F4b's corridor windows fly the same `RouteTracker`, so they get the rocket rules too, the refusal on a
  grazing plan and the clear hold included (a window that takes over with no plan steers clear unpowered); the
  lead is off unless a driver sets it (only `flyRoute` does).
- `!goto` / `!come` still never land on a 2-high cell (F3's open point; `commands-fly.ts` is another track's).
- The full course's chain (the weave leg), a hand-over from farther than about 400 blocks (13.7 to 15 over the
  cell) and a covered goal approached from the side are the benchmark's open rows (docs/flight.md).

## Measured: the obstacle course

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "The obstacle course" and "The route planner".

### Offline, before and after (`COURSE_BURNS`, the planner in-thread 600 ms / 40 000 nodes)

"Before" is the tree at the start of F4a (F3, with F0's corrected takeoff model) on these courses with the rings, the
slalom and the tunnel started gliding at 0.3 a tick; "after" the final code on the same starts, and on the courses as
they are now (those three started from their pillars). Done / clean of 8, then the means:

| Course | Before | After | After, from the pillars |
|---|---|---|---|
| rings | 8 / 7, 85 ticks, 4.4 rockets, damage 1.2, 8.3 re-plans | 8 / 8, 93 ticks, 5.0 rockets, damage 0, 12.9 re-plans | 8 / 8, 98 ticks, 4.6 rockets, damage 0 |
| slalom | 7 / 6, 86 ticks, 2.6 rockets, damage 2.2, 12.0 hits | 8 / 8, 82 ticks, 3.1 rockets, damage 0, 9.5 re-plans | 8 / 8, 70 ticks, 3.5 rockets, damage 0 |
| tunnel | 7 / 5, 49 ticks, 1.8 rockets, damage 1.2 | 8 / 8, 51 ticks, 2.6 rockets, damage 0 | 8 / 8, 40 ticks, 2.1 rockets, damage 0 |
| stair | 8 / 8, 34 ticks, 1.4 rockets, damage 0 | 8 / 8, 23 ticks, 2.0 rockets, damage 0 | (the same) |
| overhang | 8 / 8, 71 ticks, 0 rockets | 8 / 8, 71 ticks, 0 rockets | (the same) |
| stack | 8 / 8, 66 ticks, 0 rockets | 8 / 8, 66 ticks, 0 rockets | (the same) |
| shaft | 8 / 8, 117 ticks, 0 rockets | 8 / 8, 117 ticks, 0 rockets | (the same) |
| full: climb (pad, stair, rings) | 4 / 3, 105 ticks, 4.6 rockets, damage 0, 20.6 re-plans | 8 / 7, 123 ticks, 5.6 rockets, damage 0, 11.6 re-plans | (the same: no pillars in the full course) |
| full: weave (slalom, tunnel) | 4 / 1, 141 ticks, 3.4 rockets, damage 6.5 | 3 / 2, 97 ticks, 2.4 rockets, damage 1.4, 28.5 re-plans | |
| full: ledge (the overhang) | 8 / 7, 101 ticks, 1.0 rockets, damage 0.2, 10.4 re-plans | 6 / 5, 249 ticks, 0.6 rockets, damage 0.2, 148.6 re-plans (alone from its start: 8 / 8, 127 to 309 ticks) | |
| full: finish (onto the pad) | 6 / 6, 92 ticks, 2.0 rockets | 7 / 7, 76 ticks, 1.4 rockets | |
| full: stack, shaft (from their entries) | 8 / 8 each | 8 / 8 each | |
| **full chain** (every leg done) | **0 / 8**, 622 ticks, 11.0 rockets, damage 6.8 | **0 / 8**, 728 ticks, 10.0 rockets, damage 1.6 | |

Every station is clean in every run. The rings, the slalom and the tunnel spend up to a rocket more (a plan boosts
where it turns; the tracker flies each candidate on the burn's earliest and latest end and turns earlier when the
plan's tail hits for one of them). The staircase is 11 ticks faster on a second rocket out of its top. The landings do
not change. In the full course the climb is done every time (4 of 8 before) and the damage is a quarter; the chain is
never done in one go (the weave). From the pillars the passages are as clean and up to 12 ticks faster (the takeoff's
rocket); from a pillar at the hand-over's entry the stack lands 3 of 8.

### The tunnel and the rocket rule (decision 4)

F3 left `fly-route`'s 3 x 3 tunnel scraping a wall at 1.7 to 1.9 a tick with F0's takeoff model; offline over F0's
range the plans assumed every rocket burns the nominal and the tracker re-planned only on an early end, so a burn 6
short swung wide in the arc and one 4 long hit the ceiling. `BURN.nominal` 10 instead of 15 flew worse: 75 of 96
clean, the staircase 2 of 8 with damage 13.2. The e2e's tunnel (straight 10, arc r8 90, straight 8, corner -90,
straight 10, from standing), offline over every burn 9..21 (seed 1; in-thread 600 ms, 40 000 nodes) and on `bds-fly2`
(two runs):

| Rule for a rocket while a burn may run | Offline clean of 13 | bds-fly2 `flyIntoWall` |
|---|---|---|
| none (F3; the changes of decision 4 without the last three) | 16 of 26 over seeds 1 and 2, up to 7.5 of damage | 5.3, 0.9 |
| from the burn's nominal end | 11 | |
| from the nominal end, and the skipped rocket fired late | 12, 0 damage (burn 19 touches at 1.45) | 2.2, 6.5 |
| any time (full stacking, `stackRockets`) | 26 of 26 over seeds 1 and 2 | 0, 0 |
| **from the earliest end** (the final rule) | **13, 0 damage, max error 0.00** | **0, 0** (0 local hits, max error 0.00) |

No plan robust over 9..21 exists for the tunnel under the first three rules (20 s and 400 000 nodes did not find one):
the plain plan's snap turns ride on the burn's nominal end, a burn one tick short (14) left the turn into the arc
unpowered and one long (19) arrived at the corner too fast for an unpowered 90. With the rule at the nominal end the
server's two runs both drew burns of 19 to 20 ticks: the plan's rocket at the corner was held for the belief's nominal
and the boost ran out a tick before the snap turn. With the earliest end the first plan is 38 ticks with 2 rockets,
found in 398 expanded (1 090 before), and flies every burn the same (1 re-plan, none partial). Full stacking cost the
stations: the rings 7 of 8 done and 5 clean, the S-tunnel 2.6 of damage. A lead of 14 (in-thread, the answer at once)
costs the stations 0 to 7 ticks and no clean run.

### The hand-over (decision 5)

The stack at 16 distances (150 to 600 blocks, a 30 step, the brain on stepBody, the search in-thread 60 s so the plans
do not depend on the machine's load):

| | Before (F3) | After |
|---|---|---|
| landed | 16 / 16 | 16 / 16 |
| ticks (all trips) | 8 822 | 7 162 (-19 %) |
| rockets | 84 | 78 |
| ticks on the tracker | 2 128 | 1 940 |
| circle decisions | 73 | 0 |
| hand-over height over the cell | 7.1 to 26.3 (mean 18.4), at 0.60 to 1.63 a tick | 9.7 to 16.7 (mean 13.0), at 0.81 to 1.39 |
| hand-over in the band (5 to 13) | 5 / 16 | 7 / 16 |

("After" is the final code: the sink, the corridor line near the entry and the route rules.) From about 400 blocks the
hand-over is 13.7 to 15 over the cell: the climb's height there is more than the S-turns' 0.25 a block takes off over
the last APPROACH_DISTANCE + 60. Every such trip landed, at 1 tick to 2 of the tracker's plans more.

### Route first or brake first (decision 6)

F3's cases (300 blocks south, `findLanding` then the whole trip on stepBody, seeds 5, 11 and 17, the search in-thread
60 s), the route asked first or after the brake:

| Case | Brake first | Route first |
|---|---|---|
| stack2 (2 of air) | the route (the brake cannot), 359 ticks, 3 rockets | the same |
| stack3 (3 of air, covered) | the brake's corridor, 498 ticks, 4 rockets, 0.01 off | the route, 469 ticks, 5 rockets, 0.59 off |
| hole1, hole2 (open sky) | the brake, 292 ticks, 2 rockets, 0.01 off | the route, 399 ticks, 2 rockets, 0.10 off |
| shaft1 (open sky) | the brake, 388 ticks, 2 rockets, 0.01 off | the route, 382 ticks, 2 rockets, 0.04 off |
| room3 (covered, ground level) | the brake's corridor, 488 ticks, 3 rockets, 1.7 go-arounds | the route, 374 ticks, 2 rockets, 0 go-arounds |
| pocket (covered, a cliff face) | the brake's corridor, 321 ticks, 2 rockets | the route, 319 ticks, 2 rockets |
| all 21 trips | 21 on target, 377 ticks, 2.6 rockets, 0.24 go-arounds | 21 on target, 386 ticks, 2.6 rockets, 0 go-arounds |
| **the rule (covered, from the body's side)** | **21 on target, 360 ticks, 2.4 rockets, 0 go-arounds** (stack2, room3 and the pocket by the route; stack3, the holes and the shaft by the brake) | |

From the far side the route does not pay: the room asked from the north-west (16 trips; the room is open to the north)
lands 15 of 16 on the cell by the route, 479 ticks and 6.9 rockets (up to 24), and 16 of 16 by the brake's corridor, 274
ticks and 1.4 rockets; the 3-high stack's route comes in from its far side too (469 ticks, 5 rockets, 0.59 off, against
the brake's 495, 4 and 0.01).

### The room at ground level (decision 7)

F3's `room3` ended `roof` once under load. Offline (the room 200 east and 150 south, F0's random burns, a lag model of
0 and 0.15 of a tick, 8 seeds each) the brake's corridor landed 1 of 16 on the cell (the tangent circle never met its
leave). After the circle's leave and `steerClear`'s climb: 16 of 16 on the cell, but up to 19 rockets by the route and
3 to 8 by the brake (the U-turn back to the entry point). With `corridorAim`, the final code: 16 of 16 on the cell, 274
ticks, 1.4 rockets, 0.12 go-arounds (by the brake's corridor: the body comes from the north-west, the room's route from
the north, `ROUTE_FIRST_OFF`).

### No powered flight without a safe plan (decision 8)

Offline the rule costs nothing measurable: over the bench (the seven stations and the full course, 8 runs each, 104
leg flights) it refused 1 rocket (in a chained weave), the stations fly the same to within 2 ticks, the full course's
rows are within a run of the table above, and the e2e's tunnel over every burn 9..21 is 13 of 13 clean. The in-thread
search answers before the next tick from the body's own state, so its plans keep the margin; the server's late plans
for a state the body has left are the ones that graze.

### On the server (`bds-fly2`, BDS 1.26.60.6, the final code)

`fly-course.test.ts` (2 runs a station, 1 of the full course; `flyRoute` with the worker, 600 ms and 40 000 nodes,
`lead` 14; the damage is the server's hurt log):

| Leg | Run 1 | Run 2 | Before `PLAN_CLEAR_MIN` (runs 1 and 2) |
|---|---|---|---|
| rings (from the pillar) | done, 195 ticks, 9 rockets, 9.1 of `flyIntoWall` | done, 285 ticks, 10 rockets, 17.8 | on the ground after 2 of 5 rings (20.4); done, 300 ticks, 11 rockets, 9.1 |
| slalom (from the pillar) | **done**, 139 ticks, 3 rockets, 0 | **done**, 145 ticks, 4 rockets, 0 | **done**, 112 ticks, 0; on the ground after 3 of 5 gates (9.4) |
| tunnel (from the pillar) | done, 58 ticks, 3 rockets, 10.5 | **done**, 50 ticks, 2 rockets, 0 | **done**, 52 ticks, 0; done, 58 ticks, 0.9 |
| stair | **done**, 25 ticks, 2 rockets, 0 | **done**, 26 ticks, 2 rockets, 0 | **done** twice, 26 ticks, 0 |
| overhang (put at the entry, falling) | on the ground short of the ledge, 0 | on the ground short of the ledge, 10.0 | **done**, 79 ticks, 0; on the ground (1.3) |
| stack (the same) | done, 815 ticks, 14 rockets, 9.2 | **done**, 302 ticks, 3 rockets, 0 | **done**, 214 ticks, 0; done, 401 ticks, 5.6 |
| shaft (the same) | on the ground, 0 | on the ground, 2 (a fall) | on the ground twice (0, 1.4) |
| full (1 run) | climb: done, 405 ticks, 13 rockets, 11.3; weave (its own start): stopped before gate 1, 0; ledge: on the ground, 0; finish: **done**, 51 ticks, 0; stack: done, 498 ticks, 20.1; shaft: on the ground, 0 | | climb: on the ground after 5 of 8; weave: 1 of 11 (0.8); ledge: a fall (11); finish: short of the pad; stack: done (9.5); shaft: on the ground (1.9) |

Gated, exit 0 both times. The rule refused 1 rocket in the run (the weave's first plan, partial at clearance 0.00);
the runs differ from each other by more than the rule does (the rings, the tunnel and the overhang swap between clean
and scraped from one run to the next on the same code). The server is well short of the bench: the worker answers 9 to
13 ticks after the ask and its first plans are partial (the 600 ms run out 2 goals in), so every re-plan in flight is
for a state the body has left ("off the reference by" 1 to 17); the rings re-plan 21 to 33 times and scrape. An earlier
run (before the rule) had the rings done once (3.5 of damage) and on the ground once at 0, the slalom done twice (0 and
4.6), the tunnel done twice (1.6 and 0). With the stations started in the air (a teleport, the glide asked) the rings
and the slalom fell from their start in 3 of 4 runs: the reason for the pillars.

`fly-route.test.ts` (2 runs a case):

| Case | Before (F3, the takeoff model) | Rule at the nominal end | Final |
|---|---|---|---|
| tunnel (3 x 3, from standing) | 1.9 and 1.7 of `flyIntoWall` (F3 on bds-fly), 5.3 and 0.9 here | 2.2 and 6.5 | **done twice, 0 damage**, 0 local hits, max error 0.00, 43 and 45 ticks, 2 rockets, 2 plans (1 re-plan, none partial); with `PLAN_CLEAR_MIN` the same: 44 and 42 ticks, 2 rockets, 2 and 3 plans, none partial |
| stair (3 high, from standing) | done twice, 0 damage, 38 ticks, 1 rocket | done twice, 0 damage, 37 ticks, 1 rocket | done twice, 0 damage, 26 and 27 ticks, 2 rockets (with `PLAN_CLEAR_MIN`: 26 and 25) |
| sbend (2 x 2, gliding in from 8 out; not gated) | | on the ground twice | done once (3.3 of damage, 2 local hits); once on the ground after 26 ticks (a fall, 6); with `PLAN_CLEAR_MIN` on the ground twice (3 and 0; no rocket refused: the air start) |

`fly-route-land.test.ts` (room3 and stack2, `FLY_F3_ONLY`):

| Case | Before (F3) | An earlier F4a run | Final code (2 runs of the file) |
|---|---|---|---|
| stack2 (2 of air) | the route, on the cell | the route twice, 0.13 and 0.37 off | the route twice, 0.01 and 0.51 off, 0 damage, 0 go-arounds; the takeoff out (flare) 0.03 off |
| room3 (covered, ground level) | ended `roof` once under load | the brake 0.79 off and the flare 0.77 off, a go-around each | the brake 0.57, 0.57 and 0.65 off, 0 damage, 0 go-arounds; **once the flare touched down 4.4 short of the room** (`landed_off` after a descent spiral at 51 out, 0 damage): red, the file's rerun green; the takeoff out 0.05 off |

The one miss is the flare's path after a descent circle (the brain chose the flare there); the brake's corridor landed
the room every time it was chosen.

## Open points: the obstacle course

- The full course's chain is never done in one go: the weave leg (the slalom and the tunnel chained) is 3 of 8 offline.
- A takeoff from a pillar at the hand-over's entry 30 up into the stack's 2-high slot lands 3 of 8.
- The air start (the S-bend gliding in) ends on the ground on the server.
- The flare after a descent circle touched down short of the room once (4.4 blocks).
- The server is short of the bench: late, partial first plans from the worker; the rings scrape.

## Measured: corridor flight

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "Corridor flight".

### Offline (stepBody; `fly-corridor.test.ts`)

The corridor world flown on stepBody (the burn drawn 9 to 21 ticks, its end told 3 ticks late, node budgets only):

| case | result |
|---|---|
| one tracker over a straight bore of 48 / 64 / 80 / 96 blocks | done |
| one tracker over 128 / 158 blocks | hit (partial plans) |
| the chain, the bend and a landing 28 after it, minimal library, 2 000 ms | 2 to 3 of 3 seeds |
| the same, the last tracker with the landing library, 2 000 ms | 6 of 6 |
| the same at 1 500 ms / 600 ms (the live budget) | 6 of 10 / 4 of 10 (the misses on the outer wall after the bend) |
| 3 goals per tracker, or a new tracker at 3 / 4 goals left | worse |
| the bore from inside the mouth with the tail rule (lands before the bend), seeds 1 to 3 | done 9 of 9 goals, 144 / 144 / 153 ticks, 2 rockets, 0 hits, 2 trackers, 10 to 11 plans |
| a bend with 70 blocks after it, seeds 1 to 3 | done 8 of 8, 130 / 124 / 124 ticks, 2 / 1 / 1 rockets, 0 hits, 2 trackers |

The executor over stub corridors (stub flights that stand on their cell): sky, mouth, bore, walk, walk; the shaft drop;
the mouth failed and the re-plan through the shaft; a shaft cruise that ran out of go-arounds 35 off walked the rest,
one 100 off flown again (and the shaft failed after a second); the unknown bore walked; a window failed 3 times marks
its first portal. Over the coarse layer's own corridor on the same world (`terrainSource`): with the hole the corridor
takes it (fly 320 then walk 18, cost 793 against 1 539 walking, 3 047 volumes, 137 ms), without it the fly leg comes
down onto the open ground of the mouth's chunk and goes in through the mouth (fly 319, walk 18, cost 871, 3 602
volumes, 191 ms); the executor flies the cruise there, one window to the last straight portal and walks the rest.

### e2e (`fly-corridor.test.ts`, `bds-fly3`, BDS 1.26.60.6)

The final code, two runs (E: area cell 34, F: area cell 67; every case green in both; values E / F):

| run | arrived | s | rockets | damage | corrections | route re-plans | corridor re-plans | cruises / windows / walks | legs |
|---|---|---|---|---|---|---|---|---|---|
| mouth #1 (stub) | yes / yes | 76 / 38.7 | 9 / 4 | 0 / 0 | 11 / 6 | 5 / 18 | 0 / 0 | 1 / 1 / 3 | fly 307, walk 20 |
| mouth #2 (stub) | yes / yes | 76 / 39.7 | 9 / 4 | 0 / 0 | 9 / 4 | 4 / 11 | 0 / 0 | 1 / 1 / 3, 1 / 1 / 2 | fly 307, walk 20 |
| shaft (stub) | yes / yes | 60.3 / 42.6 | 6 / 4 | 0 / 0 | 7 / 3 | 8 / 7 | 0 / 0 | 1 / 1 / 2 | fly 308, walk 20 |
| blocked (stub: the mouth filled, the shaft second) | yes / yes | 41.9 / 41.7 | 5 / 3 | 0 / 0 | 5 / 4 | 8 / 8 | 1 / 1 | 1 / 2 / 2, 1 / 1 / 2 | fly 307, fly 308, walk 20 |
| layer (the layer's corridor, the hole closed) | yes / yes | 40.8 / 38.7 | 3 / 4 | 0 / 0 | 3 / 5 | 9 / 11 | 0 / 0 | 1 / 1 / 3 | fly 319, walk 18 |
| layershaft (the layer's corridor, the hole open) | yes / yes | 52.3 / 66.9 | 5 / 8 | 0 / 0 | 4 / 7 | 10 / 8 | 0 / 0 | 1 / 1 / 2 | fly 320, walk 18 |

The layer's plans (fly + walk, 4 s, `CORRIDOR_PLAN_MS`), on five areas (B to F):

| world | found | legs | cost | volumes | ms | the way in | walk only |
|---|---|---|---|---|---|---|---|
| the hole closed | yes, 5 of 5 | fly 319, walk 18 | 871 | 7 725 to 8 792 | 2 219 to 3 384 | the mouth chunk's open top (a 16 x 12 y opening onto the ground by the mouth), then x portals along the bore | cost 1 539, 156 volumes, 1 to 115 ms |
| the hole open | yes, 5 of 5 | fly 320, walk 18 | 793 | 7 211 to 8 185 | 1 941 to 3 063 | the 1 x 1 hole (y portal 4 over the floor) | the same |

Earlier runs on other areas: A (cell 11, the stub runs only), B (cell 138, the layer runs only), C (cell 92, before the
sky stretch's second try), D (cell 168, a second cruise from where the first came down, in place of `SKY_WALK_MAX` 64):

| run | arrived | s | rockets | damage | corrections | route re-plans | corridor re-plans | cruises / windows / walks |
|---|---|---|---|---|---|---|---|---|
| mouth #1 (stub), A / C / D | yes | 40.6 / 42.9 / 39.7 | 4 / 4 / 5 | 0 | 7 / 7 / 6 | 8 / 3 / 21 | 0 | 1 / 1 / 3, 1 / 1 / 2, 1 / 1 / 2 |
| mouth #2 (stub), A / C / D | yes | 40.7 / 59.3 / 48.7 | 3 / 7 / 4 | 0 | 6 / 9 / 3 | 1 / 11 / 30 | 0 | 1 / 1 / 2 |
| shaft (stub), A / C / D | yes / no / no | 53.1 / 64.8 / 43.2 | 7 / 6 / 8 | 4.1 (flyIntoWall) / 0 / 0 | 0 / 8 / 9 | 8 / 0 / 0 | 0 / 1 / 1 | 1 / 1 / 2, 1 / 0 / 0, 2 / 0 / 0 |
| blocked (stub), A / C / D | yes | 47.2 / 47.9 / 47.6 | 5 / 6 / 5 | 0 | 5 / 6 / 6 | 7 / 10 / 10 | 1 | 1 / 1 / 2 |
| layer, B / C / D | yes | 38.7 / 42.2 / 38.8 | 3 / 2 / 4 | 0 | 6 / 3 / 4 | 15 / 3 / 13 | 0 | 1 / 1 / 3, 1 / 1 / 3, 1 / 2 / 2 |
| layershaft, B / C / D | yes | 42.7 / 50.8 / 116 | 3 / 3 / 9 | 0 / 2 (fall) / 0.3 (flyIntoWall) | 5 / 5 / 15 | 7 / 7 / 4 | 0 / 0 / 3 | 1 / 1 / 2, 1 / 1 / 3, 4 / 4 / 4 |

- mouth: the cruise to the cell 2 inside the mouth lands 0.02 to 0.29 from it in 8 cruises of 10 (0 to 1 go-around)
  and ran out of its 4 go-arounds 7 and 21 blocks off in E (walked in: E's 9 rockets and 76 s). The window from there
  (119 to 120 blocks, 8 goals, cut before the bend) ended `done` 8 of 8 in 3 runs of 10 (D, F, F) and touched down 5 to
  25 blocks short of its landing otherwise (6 or 7 of 8 goals); the rest is flown again or walked. 0 damage in every
  run.
- shaft: of the 15 cruises to the bore floor under the 1 x 1 hole (shaft, blocked and layershaft runs), 11 land on it
  (0.00 to 0.03 off where logged, the brake, 1 to 3 go-arounds), 1 on the roof beside the hole (walked in: 2 of fall
  damage), 3 ran out of their 4 go-arounds 31 to 35 blocks off (on the roof, on the ground beside the bore). C ended
  there (the stub has no other corridor, the shaft marked failed). D flew the cruise again from there and it does not
  fly that close: the takeoff, a flare and down on the spot in 14 ticks, 0 rockets, 4 times; D's layershaft then
  marked the shaft failed, re-planned through the mouth, walked into it and arrived after 3 re-plans in 116 s. Hence
  `SKY_WALK_MAX` 64. The window from the shaft (60 to 62 blocks, 4 goals) ends `done` in every run but one (1 of 4,
  flown again); A's shaft took 4.1 of wall damage in the approach to the hole.
- blocked: no standable cell inside the filled mouth: the mouth is marked failed and the re-plan goes in through the
  shaft in every run; 0 damage.
- layer: the cruise lands on the open ground by the mouth 0.09 to 0.32 from the cell (the flare, 1 rocket, 0
  go-arounds) in all 5 runs; the window (132 blocks, 10 goals, 3 trackers) through the mouth ended `done` 10 of 10 in E
  and F and `ground` 8 of 10 in B, C and D (B at the window's end with corrections up to 8.2, C and D 24 and 32 short,
  the rest walked or flown again). 0 damage.

## Open points: corridor flight

- The route tracker has no way to add goals or re-plan to new ones (`route/tracker.ts`): the chain of trackers works
  round it, planning in shadow; an `extend(goals)` on the tracker would let one tracker fly a whole stretch.
- A tracker planned with a reduced start margin re-plans "the corridor ahead is blocked" over and over (up to 30 route
  re-plans in one window, mostly partial plans).
- A bend at cruise speed with a short landing after it is unreliable at the live 600 ms budget (6 of 10 at 1 500 ms
  offline): the tail rule walks tails under 40 blocks.
- The windows touch down short of their landing (mouth: 5 to 25 blocks, 6 or 7 of 8 goals); the executor flies again
  or walks the rest, so the trips arrive, but a window that lands where it was meant to would save the walk.
- The cruise into the 1 x 1 hole costs 1 to 3 go-arounds and ran out of its 4 in 3 of 15 cruises (31 to 35 off), the
  cruise to the cell inside the mouth in 2 of 10 (7 and 21 off); A's shaft took 4.1 of wall damage (the landing
  families'; the corridor only asks for the cell and walks from up to 64 off).
- A cruise from standing 30 to 51 blocks from its goal does not fly: the takeoff, a flare and down on the spot in 14
  ticks with no rocket (FlyProcess / the brain, 4 times in run D). The corridor walks instead; a short hop in the open
  would need the brain to climb first.
- A window planned from the open ground by the mouth after a re-plan (D's layershaft) found no start twice (41 partial
  plans in 6 ms, 0 goals) before the next re-plan's window from inside the mouth flew.
- Each sky stretch swaps to the chestplate after its FlyProcess and back to the elytra for the underground windows.
- `surface` volumes are flown as underground, so a corridor through low open ground under tall trees is windows, not a
  cruise.
- Only an exact `!fly <x y z>` to a covered goal more than 96 away takes the corridor; `!goto` / `!come` keep their own
  fly-then-walk.

## Open points: the course from the flight guide's list

- The full course's chain is never done in one go (0 of 8 offline, 0 of 1 on bds-fly2): the weave leg (the slalom's
  gates straight into the S-tunnel) fails in most runs, after which the legs start from their own starts. The slalom
  and the tunnel are clean apart; chained, the body comes out of the last gate too fast and off the line for the
  tunnel's entrance, and the partial plans (the nodes budget runs out 0 to 2 goals in) re-plan 30 to 50 times a leg;
  the ledge flown on from the tunnel's exit lands 6 of 8 at up to 150 re-plans (alone, from its own start, 8 of 8 at
  about 10). A heuristic that looks past the next goal, or a tracker that is handed the next goals as the last are
  passed (`extend(goals)`, which the corridors ask for too), is the next step.
- The bench has no planning latency (the in-thread search answers before the next tick); the worker answers 9 to 13
  ticks late. `lead` covers the first plan of a gliding body only: a re-plan in flight still answers for a state some
  ticks old and the tracker meets the body where it is (`locate`).
- The e2e's landing stations start from a fall at the hand-over's entry (the bare driver cannot make the brain's 1.0 a
  tick there), so their server rows are measured, not gated; offline they start in the hand-over's state. From a
  pillar at the entry (a takeoff 30 up into the stack's slot) the stack lands 3 of 8 and the shaft 5 of 8 offline (282
  and 139 re-plans): a route from standing to a precise landing that far out is not solved.
- The brain's route phases fire only with the loop's boost count at 0, so a rocket the tracker asks for on a running
  burn waits there (`fireHeld`); `flyRoute` and the bench fire it (the union). Letting the brain's hand fire on a
  running burn (RocketHand supports the union) would make the brain's route landings fly the plans as made.
- `PLAN_CLEAR_MIN`: the tracker refuses powered flight without a safe plan but does not end it; it glides on
  unpowered, holding clear. A driver that can land or brake (the brain's route phases, the corridor's `flyStretch`)
  could end its phase after some ticks with no safe plan; the tracker would need to say so (`TrackerOutput`). The rule
  is not measured in a real cave: the e2e bores are clean, and offline it refused 1 rocket in 104 leg flights.
- The route landings' `room3` on bds-fly2 missed once in 6 runs: the flare (not the brake's corridor) touched down 4.4
  short of the room after a descent spiral at 51 out (`landed_off`, 0 damage). The brake's corridor landed it every
  time it was chosen.
