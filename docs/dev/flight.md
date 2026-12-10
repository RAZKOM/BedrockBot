# Elytra flight: how it works

`!fly <x y z> | <waypoint> | <player> | home`, `!fly stop`, `!land`, and the automatic flight of `!come` / `!goto` over
`flyMin` blocks: the bot puts on its elytra, takes off from flat ground under open sky with a firework rocket, climbs
once to the height the glide to the target needs, glides in (a rocket only when the glide would fall short) and lands
on the target block with a flare or a brake (the design target: the 3x3 platform of a creeper farm 40 blocks up,
within a block of its centre, no damage), then puts the chestplate back on. `!come` / `!goto` land on a landable cell
near the goal and walk the rest; under a roof they walk to open sky first. The flight model only does what a vanilla
client can do (yaw, pitch, the jump key, the glide request, a rocket in the hand); the server stays authoritative.
This page covers the packets, the physics, the controller, the takeoffs, the cruise, the descent, the manoeuvres, the
walks around a flight, the settings and the processes. The user guide is [../flight.md](../flight.md). Decisions:
[0042](../decisions/0042-elytra-flight.md) (the flight, the roofs, the rocket economy, the descent geometry),
[0054](../decisions/0054-glide-down-and-ledge-takeoff.md) (glide down, ledge takeoff),
[0055](../decisions/0055-terrain-safe-cruise.md) (terrain-safe cruise, dive descent, takeoff sites),
[0056](../decisions/0056-flight-envelope.md) (the flight envelope), [0057](../decisions/0057-flight-manoeuvres.md)
(manoeuvres, the brake landing), [0083](../decisions/0083-open-air-kit-burn.md) (the burn of the rockets at hand),
[0087](../decisions/0087-takeoff-from-a-floor-the-walk-reaches.md) (a floor the walk reaches),
[0088](../decisions/0088-a-walk-keeps-to-its-way.md) (the walk after a landing). Test container: `bds-fly` (udp/19204,
FLAT, peaceful, fall damage ON; `node scripts/bds.mjs --profile fly up|pack`); `bds-fly2` and `bds-fly3` are the same
kind.

## The flight guides

- [flight.md](flight.md) (this page): packets, physics, the controller, takeoff, descent, cruise, manoeuvres, settings,
  the processes.
- [flight-kit.md](flight-kit.md): rockets, the elytra on hand, renewing and wear, the kit.
- [flight-routes.md](flight-routes.md): the route planner, route landings and takeoffs, obstacles, flights beside a
  walk.
- [flight-landing.md](flight-landing.md): landings, landing by time, the way down, mobs at the landing.
- [flight-caves.md](flight-caves.md): flight in caves, tight passages, entry and exit.
- [flight-cave-learning.md](flight-cave-learning.md): learned exits and entries.
- [flight-lines.md](flight-lines.md): drawn lines, the hop from a walk, learned paths.
- [../flight-envelope.md](../flight-envelope.md): what the server allows, measured.

## Files

| Path | What |
|---|---|
| `bot/src/skills/input/physics.ts` | `GLIDE`, `glideVelocity` (the vanilla fall-flying formula, float32), `stepGliding`, the `gliding` branch of `stepBody` |
| `bot/src/skills/input/flags.ts`, `inputLoop.ts`, `types.ts` | `start_gliding` with a jump press (`GLIDE_START_FLAGS`), `stop_gliding`; `cmd.glide`, `boostStart`; the own `gliding` actor flag (`GlideEvent`), `boost()` / `endBoost()`, `canGlide` |
| `bot/src/skills/fly/plan.ts` | the geometry (`cruiseHeight`, `columnsAlong`, the yaw law), the approach profile and its simulation, `touchdownCost`, the `ApproachPlanner`, `approachHopeless`; the energy model (`GLIDE_RATIO`, `glideLine`, `glideMargin`, `rocketPitchFor`), `takeoffSky`, `pathAhead`, `spiralFit`, `circleYaw`; `glideRollout` and `ProfilePlanner` |
| `bot/src/skills/fly/brain.ts` | `FlightBrain`: the per-tick state machine (takeoff, climb, cruise, approach, go-around, land); `steerClear` (the path ahead), the cruise's rocket rule, `descend` / `chooseDescent` (the circle, S-turns), `goaroundHeight`, the `roof` end; `route`, `routeTakeoff` |
| `bot/src/skills/fly/controller.ts` | `FlightController`: the brain on the InputLoop, the rocket use, the rocket entity, the server-confirmed landing, `skyQuery`; the report's rockets by phase and descents |
| `bot/src/skills/fly/kit.ts`, `kitops.ts` | the flight kit (`readKit`, `kitReady`, the lines, `SupplyWatch`, `rocketsForFlight`) and its ground work (the elytra swap, rockets to the hotbar, the refill from the box, `refillRoom`, `refillCheck`); [flight-kit.md](flight-kit.md) |
| `bot/src/tasks/process/fly.ts` | `FlyProcess` (user, 40) and `FlightProcess` (auto, 101: control in the air); the sky check before the jump; `adopt` / `handOver` (a new trip in the air) |
| `bot/src/chat/commands-fly.ts` | `!fly`, `!land`, the autoFly hooks on `pve.walk` / `pve.come` / `pve.returnHome`, the status line, `flyControlOf`; `walkOut` (the legs to open sky), `skyHere`, `takeoffFor` (the takeoff chain), `takeoffSite`, `glideFallback`, `floorFallback`, `noTakeoffNote`, `landingHere`, `landingFor`, `takeOver`; `landingNear` / `retargetNear` until the confirmed-path search replaced them |
| `bot/src/tasks/mobility.ts` | `canGlide` for the loop (the elytra in the chest slot) |
| `bot/src/skills/survival/{keeper,armour}.ts`, `container/stash.ts`, `home/{unloader,logistics}.ts`, `chat/commands-survival.ts` | the kit rules (never dropped, stashed, unloaded; `!drop all` keeps it; the armour pass leaves a worn elytra alone; `ArmourController.wear`) |
| `bot/src/config/settings.ts` | the flight settings ("Settings" below) |
| `bot/src/nl/{plan,prompt,executor}.ts` | the `fly` step ("fly to me", "fly home", "land") |
| `bot/src/health/panel/*` | the `flight` line of the statuses (`gliding, 23 rockets`) |
| `packs/truth/src/fly.ts` | `truth:glide`, `glidelog`, `equip`, `boxdrop` |
| `packs/truth/src/course.ts`, `course-layout.ts` | `truth:course` build, clear and list (the obstacle courses); the layouts as pure data, shared with `route/courses.ts` ([flight-routes.md](flight-routes.md)) |
| `bot/src/skills/fly/landing.ts` | `findLanding` (the confirmed-path search), `floorsOf`, the wet / hazard rules, `corridorsOf` / `corridorLands` (overhangs), `stillLandable`, `preciseGoal`, `ROUTE_HEADROOM`; `walkFlood`, `approachLands`, the alternatives ([flight-landing.md](flight-landing.md)) |
| `bot/src/skills/fly/landprice.ts` | the landing's price in seconds (`decideGoAround`, `holdWorth`, the go-around's measured cost; [flight-landing.md](flight-landing.md)) |
| `bot/src/skills/survival/surface.ts`, `bot/src/tasks/process/surface.ts` | `headInWater`, `swimUp`; the `surface` process and `shoreNear` |
| `bot/src/skills/fly/glide.ts` | `findLedges`, `smallPlatform`, `simulateFlight` (the whole flight on the live model), `planGlideDown`, `ledgeTakeoff`, `jumpTakeoff`, `verticalTakeoff`, `glideKitReady` |
| `bot/src/skills/fly/prone.ts` | `headCells`, `recoverProne` (the crawl pose after a glide) |
| `bot/src/skills/fly/terrain.ts` | `terrainFloor` (the floor ahead, unknown is not air), `assumedTop`, `strictObstacle`, `highCruiseWanted`, `TerrainMemo` |
| `bot/src/skills/fly/dive.ts` | `planDive` / `simulateDive` (the dive descent, simulated whole before it is flown) |
| `bot/src/skills/fly/sites.ts` | `siteCandidates`, `preferSite`, `RecheckState` (the takeoff-site search and the walk re-check) |
| `bot/src/skills/fly/floors.ts` | `ledgeFloors`, `edgeCell`, `searchFloors` (a takeoff from a floor the walk reaches) |
| `bot/src/skills/fly/maneuvers.ts` | the manoeuvre library (`Maneuver`, `runManeuver`, `runChain`, the swept cells), the turn geometry (`turnRate`, `turnOffsetFor`, `turnRadius`), the station keeping (`keepYaw`), the stubs |
| `bot/src/skills/fly/brake.ts` | the brake / elevator landing family (`BRAKE_FAMILY`, `simulateBrake`, `brakeControl`, `BrakePlanner`); its K and the whole landing as library manoeuvres (`settleOnto`, `brakeApproach`) |
| `bot/src/skills/fly/maneuvers-route.ts` | the library as route-planner edges (`asRoute`, `settleRoute`, `approachRoute`, `routeLibrary`) |
| `bot/src/skills/fly/burn.ts` | the burn of the rockets at hand ("The open-air flight on the burn of the rockets at hand" below) |
| `bot/src/skills/fly/rocket.ts` | `RocketHand`, the rocket plumbing the controller and the route driver share (the item use, the cooldown, the own rockets as a set, the take-back of a use no rocket answered) |
| `bot/src/skills/fly/route/types.ts` | the route problem (`RouteState` with the boost range, `RouteControl`, `RouteGoal`, the `Maneuver` plug, `RouteEdge`, `RoutePlan`, the costs; [flight-routes.md](flight-routes.md)) |
| `bot/src/skills/fly/route/grid.ts`, `primitives.ts`, `search.ts`, `robust.ts` | the grid and the swept box (`sweep`), the manoeuvre library and `edgeOf` (the burn branches, `replay`), the hybrid A* (`planRoute`, `heuristic`, `energyHeight`), the burn check (`checkRobust`) |
| `bot/src/skills/fly/route/tracker.ts`, `worker.ts`, `live.ts` | the per-tick tracker (`RouteTracker`), the search in a worker thread (`RoutePlannerClient`, `snapshotFor`), the tracker on the InputLoop (`flyRoute`) |
| `bot/src/skills/fly/route/courses.ts`, `bench.ts` | the course generator (`tunnel`, `field`, `standardCourses`, the fills for the truth pack), the obstacle courses offline (`obstacleCourse`, `flyLegs`, `scoreOf`) and the offline harness (`flyCourse`, `benchLine`) |
| `bot/src/skills/fly/route/landing.ts`, `route/takeoff.ts` | the route landing (`planLandingRoute`: the entry, the bearings, the `via` hint, the margin of the passage, `RouteHandoff`) and the route takeoff (`exitsFrom`, `planTakeoffRoute`) |
| `bot/src/skills/fly/brain.ts` (`route`, `routeTakeoff`), `landing.ts` (`preciseGoal` with the route, `ROUTE_HEADROOM`), `chat/commands-fly.ts` (`routeTakeoffFor`, the worker client), `tasks/process/fly.ts` | the hand-over to the RouteTracker within ROUTE_HANDOVER, the route takeoff as the takeoff phase, the planner in the worker, `flyRoute` |
| `bot/src/skills/fly/corridor/coarse-port.ts` | the coarse layer's contract re-exported (`skills/coarse/types.ts`), `CorridorProvider` (what the executor uses of a layer), `StubCorridorProvider` and the builders (`volumeOf`, `portalOf`, `legOf`, `corridorOf`; [flight-caves.md](flight-caves.md)) |
| `bot/src/skills/fly/corridor/cost.ts` | `FlightCost` (the fly mode's `CoarseCost`), `flightSpace`, `tunnelTicks`, `skyTicks` and the calibration constants |
| `bot/src/skills/fly/corridor/stretches.ts` | `splitLeg` (a fly leg into sky / underground stretches), `changeCell` (where a stretch lands for the next), `nextWindow` (an underground window: portal boxes, steps, bend points, the tail rule, the chunk cut), `bendPoints` |
| `bot/src/skills/fly/corridor/drive.ts` | `TrackerChain` (route trackers over a long window, planned in shadow and handed over) and `flyStretch` (the chain on the InputLoop, the rockets through `RocketHand`) |
| `bot/src/skills/fly/corridor/executor.ts`, `registry.ts` | `CorridorExecutor` (plan, follow the legs, marks, re-plans; `UNKNOWN_FLY_MAX`), the task's provider and `corridorWanted` |
| `bot/src/tasks/process/corridor.ts`, `bot/src/chat/commands-corridor.ts`, `chat/commands-fly.ts` | `UnderFlyProcess` (one underground window as a `fly` process), `runCorridorTrip` (the executor's ports), the hand-over in `!fly` |
| `bot/src/skills/fly/cave/*`, `learn/*` | the caves and the learned and drawn lines: [flight-caves.md](flight-caves.md), [flight-cave-learning.md](flight-cave-learning.md), [flight-lines.md](flight-lines.md) |
| `docker/compose.fly.yml` | `bds-fly` |

The test files are under "Tests" at the end of this page.

## Packets

Measured on bds-fly, BDS 1.26.60.6.

| What | Packet | Measured |
|---|---|---|
| start the glide | `player_auth_input.input_data` with `start_gliding` **and a jump press** (`jump_down`, `jumping`, `want_up`, `jump_current_raw`, `jump_pressed_raw`, `start_jumping`) on an airborne tick with an elytra in the chest slot | the flag alone is ignored, `player_action start_glide` (15) too; with the jump press the server confirms on the next tick |
| the confirmation | `set_entity_data` of the own player, `flags.gliding = true` (the loop's `GlideEvent`); the truth pack's `player.isGliding` | the request at tick N is confirmed at N + 1 |
| end of the glide | the server's `flags.gliding = false` on ground or water contact; the client sends `stop_gliding` on that tick | a voluntary `stop_gliding` in the air is **ignored** (the glide goes on; 19 corrections of up to 2 blocks when the model stopped and the server did not): the model only ends a glide on contact |
| a rocket | `inventory_transaction` `item_use` / `click_air` of the `firework_rocket` in the selected hotbar slot (eat.ts `useItemTransaction`), `mob_equipment` first when another slot is selected | `add_entity` `minecraft:fireworks_rocket` 1 to 3 ticks later at the body; `remove_entity` 12 to 18 ticks after the use; the inventory packets take one rocket (a full `inventory_content` of the player's windows); the `held_item` must be the stack as the server holds it, its NBT included: one without the rockets' `Fireworks` NBT is refused with the same `inventory_content` and no entity (the dud first rocket: docs/dev/flight-kit.md "The first rocket after the kit moved rockets") |
| the boost | no `set_entity_motion`: the server applies the boost in its own movement step; the client predicts it (`cmd.boostStart`) | with the boost inside the step before the drag the prediction is within 0.001 per boosted tick; the rocket's random life is the one mismatch (one correction of 0.05 to 0.35 per rocket, repaired by `endBoost` on `remove_entity`) |
| the elytra on | `item_stack_request` `swap` (with a chestplate on) or `place` into the `armor` container slot 1 under the inventory screen (armour.ts) | `inventory_slot` of window 120 confirms; the loop's `canGlide` reads that slot |
| corrections | `correct_player_move_prediction` (strict server, threshold 0.001) | level flight 220 ticks: 0; pitch 20 / -20: 29 / 34 corrections all under 0.0001 (the strict server's noise); a 40-degree turn in one tick: 6 of at most 0.004; a whole flight with 3 rockets: 10 to 20, 3 to 5 over 0.05 |
| the box | `truth:boxdrop` places an undyed shulker box, fills it a tick later and breaks it with `setblock ... destroy`: the item carries its contents as NBT `Items` | the bot picks it up by walking over it; `isFireworksBox` reads the NBT |

## Physics

`glideVelocity` per tick, with the look vector `l` (unit, pitch +90 = down), `h` the horizontal speed, all float32
(`GLIDE` in physics.ts; the vanilla values in brackets where they differ):

```
vy += 0.08 · (−1 + cos²(pitch) · 0.75)                         lift: less gravity when level
if vy < 0:  d = 0.1 · (−vy) · cos²;  v += (lx / cos, 1, lz / cos) · d   a dive trades height for speed
if pitch < 0:  d = h · (−sin) · 0.04;  v += (−lx / cos · d, 3.2 · d, −lz / cos · d)   the pull-up
v.xz += (l.xz / cos · h − v.xz) · 0.1                           the heading follows the look
boost (while the rocket lives):  v += l · 0.1 + (l · 1.5 − v) · 0.5
v *= (0.99, 0.98, 0.99);  the body is 0.6 high
```

Measured against the server (per-tick server samples through `truth:glidelog`, the model stepped from the server's
state): every tick of a steady glide or a steady boost within 0.002; the boosted ticks only match with the boost
applied **before** the drag (the Java order is off by 0.01 per tick); the rocket (flight duration 1) boosts 9 to 21
ticks (the envelope's n 175, mean 15.7; `GLIDE.boostTicks` 15 plans, the input loop boosts until the rocket's
removal), pulling the speed towards 1.7 blocks a tick along the look. The manoeuvres beyond the steady glide: "The
flight envelope" below.

| Quantity | Measured | From the formula |
|---|---|---|
| level flight (pitch 0) | sinks 0.15 to 0.17 blocks a tick at 1.3 to 1.5 blocks a tick (sink ratio 0.12) | 0.149 / 1.34 after 60 ticks |
| a dive at pitch 30 for 40 ticks | | −11.8 blocks over 54, the speed 1.2 → 1.53 |
| a pull-up (flare) from 1.2 blocks a tick | | pitch −60: +7.2 blocks over 21.5 blocks, the speed left 0.29; pitch −75: +5.4 over 19, 0.32 |
| the same from 0.9 blocks a tick | | pitch −60: +0.4 blocks over 11.8, 0.42 left; from 1.6: +20 blocks |
| the settle (pitch −15 at 0.4 blocks a tick) | | sinks 0.05 blocks a tick, 7.5 blocks of ground in 20 ticks |
| the zero-damage descent rate | the stall "parachute" and the level spiral both sink 0.15 to 0.2 blocks a tick | |
| one rocket in a climb at pitch −38 | +1.06 blocks a tick of climb at 1.29 forward while it burns; the momentum after it carries vy² / 0.08 more blocks (14 from 1.06) | |
| the stall | under about 0.55 blocks a tick the dive term no longer feeds the glide | |

The climb pitch adapts to the climb (−20 under 15 blocks, −30 under 30, else −38), the rockets stop when the momentum
will reach the cruise height, and the last 40 blocks before the approach are flown at pitch −6 to bleed the speed to
about 1.05 (the flare's climb grows with the square of the speed).

### The glide polar and what a rocket buys

Measured on `glideVelocity` (the formula the server matches within 0.002 a tick), the steady glide by pitch and one
rocket fired from a steady level glide (1.48 blocks a tick), its pitch held while it burns (15 ticks), then level until
the climb's momentum is spent:

| Pitch held | Steady speed | Sink a tick | Glide ratio | | One rocket at this pitch | Up while burning | Up in all (momentum) | Glide back to the start height |
|---|---|---|---|---|---|---|---|---|
| −6 | 0.66 | 0.082 | 8.0 | | 0 (level) | −0.3 | −0.3 | 25 blocks (the speed, 1.67, decays) |
| −3 | 0.91 | 0.101 | 9.0 | | −10 | 4.0 | 5.7 | 108 |
| **0** | **1.51** | **0.150** | **10.1** | | −20 | 8.3 | 14.4 | 188 |
| 5 | 1.54 | 0.154 | 10.0 | | −30 | 12.1 | 23.9 | 265 |
| 10 | 1.63 | 0.168 | 9.7 | | **−38** | **14.8** | **31.2** | **321** |
| 20 | 1.98 | 0.227 | 8.7 | | −45 | 16.9 | 37.1 | 364 (the speed left 0.77) |
| 30 | 2.48 | 0.339 | 7.3 | | −55 | 19.3 | 44.1 | 408 (0.60: the stall is 0.55) |

A back-to-back climb at −38 gains 15.7 blocks a rocket while burning (12.9 at −30, 17.9 at −45) and the last rocket's
momentum (16) on top, over about 1.4 blocks of ground per block climbed. So the polar is nearly flat (a dive sheds no
height worth the name: pitch 20 glides at 8.7 against 10 level), **height is the currency** (one rocket pitched up buys
31 blocks of height, 310 blocks of glide; the same rocket level buys 25 blocks), and a rocket **levelled off while it
burns loses the climb** (the boost steers the velocity onto the look: vy halves every tick). The cruise's use of this
(`GLIDE_RATIO`, the glide line, the margin, the top-ups): docs/dev/flight-kit.md "Rocket economy".

## The controller

Phases of `FlightBrain` (one tick in, the controls out; `FlightController` applies them to the loop):

| Phase | What |
|---|---|
| takeoff | on the ground: jump; falling: the glide request (`start_gliding` with the jump press goes out); the server's `gliding` flag confirms; 120 ticks without a confirmed glide end the flight (`no_glide`); the heading is the sky check's ("Takeoff and roofs"), held until 12 above the start |
| climb | rockets back to back at the climb pitch until the body's momentum reaches the cruise height (`cruiseHeight`: what the glide down to the approach entry needs plus the margin, with the climb's own run taken off, capped `flyMaxClimb` above the start and at `CRUISE_CEILING` (300: the build limit 320 less `CRUISE_TOP_ROOM` 20, the room the climb's momentum overshoots by: 6 to 27 measured; Track FR7, a cruise planned at 302.8 climbed to 319.8) unless the start is higher, never under `flyClearance` above the highest known column under the straight line nor under the entry); every tick the path ahead is checked (`steerClear`) |
| cruise | level towards the target along the glide line (docs/dev/flight-kit.md "Rocket economy"): a rocket only when the projected height (the momentum included) is more than 3 under the line plus the margin, pitched up for the height it should buy; the speed bleed before the approach; more than 12 above the approach entry within 116 blocks: the descent geometry ("Descent geometry") down to 6 above |
| approach | within 56 blocks (earlier when high): the `ApproachPlanner` every tick |
| go-around | no landing plan for 6 ticks within 45 blocks, or a hard one near (cost over 35 within 14 blocks, over 70 within 30): a climbing turn away along a bearing whose last 24 blocks into the target have no column above its top, the nearest of 0 / 45 / 90 / 135 / 180 degrees off the bearing away, so it comes back from the open side; one rocket when under the go-around height (the entry + 6, or 7 above the highest column within 30 blocks of the target); out to 68 blocks and low enough, back in, a new approach; at most `flyGoArounds` (4), then the nearest safe ground |
| land | the emergency: `!fly stop`, `!land`, `!stop`, health under `fleeHealth`, the elytra at its worn limit (docs/dev/flight-kit.md "A flight never outlasts its elytra"), a roof or wall ahead that nothing clears (`roof`); the nearest safe column ahead looking down from the body (a plain top, no lava / water / cactus / magma / fire, level neighbours, 10 to 60 blocks), a circle down when far above it, then the same landing |
| done | the body stands: 10 ticks without the server lifting it again (a "bounce": the brain flies on) |

The go-around's open bearing came from a trip retargeted to a cell before a house wall while the body circled beyond
the house: every go-around flew straight away from the cell and came back over the house (4 go-arounds on bds-fly);
with the bearing, 1 go-around and on the cell offline in every seed.

### The flare landing profile

A landing is a model-predictive choice of a four-segment profile, re-optimised every tick from the body's real state
(position, velocity, boost) and flown with the same pitch law the simulation uses:

- **A1** a pitch for some ticks (bleeds speed or loses height), **A2** a pitch until the flare point `flareAt` blocks
  before the centre, **B** the flare (−20 to −85) until the top of the climb (vy back to 0) or the speed under 0.35,
  at most 40 ticks, **C** the settle (−30 to 30) until contact.
- The simulation (glide formula, the approach yaw law: turn towards the target 15 degrees a tick, frozen within 1.5
  blocks) ends with `landed` (the feet cross the platform's top inside its footprint), `wall` (the side from below, or
  a solid cell of the world model in the body's 0.6 box, checked at the end and the midpoint of each tick), `short`
  (the ground), `over` (past the target above it) or `none`.
- The cost: `off · 2 + max(0, −vy − 0.3) · 40 + max(0, h − 0.3) · 40 + slide beyond the room · 30 + (ticks − 60) ·
  0.04`; the misses 80 (short) / 120 + height (over) / 200 + speed (wall).
- The search: the current profile, 120 random profiles across the ranges while no soft plan exists (30 once one
  does), 40 around the current one, a hill climb of up to 3 rounds; seeded, so a flight replays. About 180
  simulations on a cold start (10 to 12 ms), 60 to 90 afterwards (4 ms).
- The outcome (`FlightReport`): the landing position, the distance from the aim, rockets, go-arounds, ticks,
  corrections, the touchdown speeds (the last airborne tick's velocity).
- The obstacle check: the planner's path is checked against the world model's cells along the simulated path with a
  0.4-block berth (`hitsObstacle`); a wall 7 high before the platform hit the body (3.6 and 9.2 of `flyIntoWall`)
  before the check, and a graze of 1.4 against a 12-high wall led to the berth.
- The touchdown is server-confirmed (decision 4 of 0042): a landing the model predicts but the server does not see is
  a "bounce" and the brain flies on (one early run fell off the platform before this rule).

Why this shape: the pull-up's climb grows with the square of the speed (above), so a soft touchdown needs the speed
bled to about 0.9 before the flare and the flare started below the platform top; a constant-pitch approach cannot do
both, and the real platform edge punishes every block of error (a touchdown at 1.3 blocks a tick slides 1.5 blocks).
The server's body slides 0.6 to 0.8 blocks further after the glide ends than the model's (it keeps the glide a tick or
two longer). The landing search, the hold, the overhangs, the sneak at the touchdown and the landings by price are in
[flight-landing.md](flight-landing.md); the brake / elevator family is under "Manoeuvres" below.

## Takeoff and roofs

The sky check (`takeoffSky`, plan.ts) runs before the jump, in `!fly` (the reply) and in the `FlyProcess` (autoFly):
the 3 x 3 columns around the start and the columns of the first `flyTakeoffRun` (12) blocks along the heading must be
free from the head's cell up to the cruise height in the world model, and **an unknown cell counts as a roof here**
(the cruise's `skyQuery` treats unloaded cells as air; a ceiling the model has not loaded is still a ceiling). A roof
over the start refuses: `fly: no open sky here (roof at y 72, 3 blocks up); walk outside first`. A blocked run along
the target's bearing (a tree, a wall) tries the other headings 30 degrees apart, the nearest first, and the first free
one becomes the takeoff heading (the log's `takeoff heading 30`): the takeoff and the climb hold it until the body is
12 above the start (`TAKEOFF_HOLD`), then turn to the target.

The takeoff check is a **climb cone**, not a wall of columns: the start's own column is checked from the head up, its
eight neighbours from two above the head (a trunk beside the bot is no roof), and the run's columns only above the
cone (the feet's height less 2 for the first 3 blocks, then rising 0.6 per block: a bump on the ground 10 out passes, a
tree does not). Before every rocket the **boosted** path at the rocket's pitch is simulated for 20 ticks (`fire`): a
roof 8 to 19 above, invisible to the unboosted check, holds the rocket.

In the air the brain checks the path ahead every tick of the climb, the cruise, the descent and the go-around
(`steerClear`, `pathAhead`): the glide of the next 20 ticks with the commanded yaw and pitch, on the formula, against
the world model's solid cells (the planner's `hitsObstacle` box with its 0.4 berth, at every tick's end and midpoint).
A hit tries, in this order, levelling off, pitch 10, a turn of 30 / 60 / 90 degrees to either side (the side nearer
the target first), a dive of 25, and flies the first that clears (`steered` ticks in the report). Nothing clears (a
roof, walls all round): in the climb and the cruise the flight ends on the ground under it as `roof` (`landNow('roof')`:
the emergency landing looking **down from the body** for the ground, with the roof's cells as the planner's walls,
pitch 15 while a rocket still burns) instead of by health; in a go-around or a descent near the target the check only
steers and never lands (low structures there are the planner's business: a house wall 4 blocks behind a landing cell
ended a flight early on bds-fly before this rule). A slow body (under 0.7 blocks a tick, near the stall) is not
steered: every path of a stalled body sinks, the speed recovery comes first. A `roof` landing's ground is looked for
**before** the solid nothing cleared (the straight glide's first hit, less a berth), on the heading, then 45 / 90 /
135 degrees either side and behind (over a void the nearest known ground may lie back the way the body came), and the
`land` phase keeps steering clear on the way down; with no known ground on any heading the fallback is 10 blocks ahead
at the target's height.

Offline (the unit test's trips on `stepBody`): a tree 3 x 3 x 8 ten blocks ahead on the climb line is cleared both with
the sky check's 30-degree heading and straight at it (2 to 3 steered ticks), 0 hits; a wide roof 6 above the start that
the sky check did not see ends the flight on the ground under it as `roof` with the body never in the roof's cells.

### Walking out from under a roof

`!goto` / `!come` under a roof (indoors, underground, under trees) say `fly: no open sky here (roof at y 72, 3 blocks
up); walking towards <goal> and taking off outside` and walk towards the goal in legs of up to `flyRetryBlocks` (32)
blocks, each to the nearest known **open-sky cell** on the way (`openSkyLeg`: a cell 4 to 32 blocks ahead, up to 4
beside the line, standing on its column's top under open sky and not under the feet; from a tunnel that is the
surface, so the walk comes up, not along; an `xz` leg along the line only when none is known), trying the takeoff
again after each leg (`walkOut`, commands-fly.ts); a leg that cannot be walked, or a goal the flight is no longer
worth, falls back to the plain walk. With the landing near the goal and the walk after it this gives the owner's case:
underground to a point 1000 blocks away underground = walk up, fly, land near, walk in (the e2e: a tunnel 6 under the
surface with a stair). The walk-out legs are the last part of the takeoff chain (below): the takeoff sites come first.

### Walk-out legs probed

walkOut probes each open-sky leg from the bot before walking it (`probePath`, 6000 nodes, 400 ms). It tries at most 6
candidates (`LEG_PROBES`), nearest first. If none is found it takes a plain `xz` leg. The leg line names the failed
probes (`no path to 12 176 -40:exhausted, ...`), so a box top is never chosen again (the first version's first leg
went to an "open-sky cell" on top of a mob farm's spawning box, which no walk reaches).

### The nearest open sky by walking

Before the line's candidates, each leg first asks for the nearest open sky **by path** (`probeOpenSky`,
skills/home/reach.ts: the `surface` goal, 40 000 nodes / 1500 ms, sliced, no digging, no long falls). An exit 4 or
more path blocks away is the leg (`fly: leg 1 to the nearest open sky by walking x y z (n blocks)`); a nearer one means
the bot already stands under the sky, and the line's candidates follow as before. The case: at the foot of a diagonal
mineshaft whose top is near home, the line's cell was over the bot's head, so the walk climbed the shaft, walked back
out over its old spot and tried to fly home from there. Now the leg ends at the shaft's top; the next takeoff check
finds home within `flyMin` and walks. Unit test: `test/unit/skills/open-sky-exit.test.ts`.

### Out under the sky: one site, then longer legs

Track FR4. A leg that ends under open sky where the takeoff is still refused (trees round a clearing, a slope in the
climb) asks the takeoff-site search once from there (`walkOut`: `tripFly` with `site` for the first such leg; a site
is walked to and flown from through `runAuto`, as a trip's first decision does), so the walk goes to one chosen site.
The legs after it scan from half `flyRetryBlocks` on first, then the nearer cells (sites.ts `legScan`; under a roof the
nearest first, as before). The case: from under a canopy the first leg reached the sky 33 blocks out, then eight legs
of 4 blocks in 22 s, each a full set of takeoff sims, before the ninth took off. Unit test: `fly-fr4.test.ts` "W10";
the moves are not measured on a world (no e2e of the canopy).

### Bounded legs and a cause that walking out does not change

Track FR6. The walk out's log line says the spacing its legs really use (sites.ts `legSpacingSaid`: `a takeoff try at
an open-sky cell 4 to 32 blocks on, the nearest first under a roof, from 16 on under open sky`; it said `every 32
blocks` while the legs were 5 to 20). Each leg is bounded: a leg to an open-sky cell walks at most
`WALK_OUT_WAY` (3) times `flyRetryBlocks` of path, at least `WALK_OUT_WAY_MIN` (24) blocks; a leg with no open-sky cell
known ahead goes to a point on the line at about the body's height within `WALK_OUT_NEAR_R` (6), not to any height
there (a plain `xz` leg from a hilltop walked 307 blocks down into a cave at y 14). Only the way out of a cave
(`exit`, the nearest open sky by walking) is as long as it is. A leg that ends unwalked (no way, its bound) is not
planned again: the trip walks the rest, watched, and the leg's walk says no end line of its own (tasks/job-alerts.ts:
a step its trip went on after, `onward`, notifies nobody; it left `job goto failed` and `goto: failed: no way there was
found` in chat).

A takeoff refused for a cause a few blocks on does not change, the climb into terrain not loaded yet or too few rockets
for the climb ("The jump takeoff simulated"), is said once with its cause and walked once towards the goal, the
takeoff asked again on the way every `flyRecheckBlocks` and not near a refused one (`walkOnce`, `watchWalk`), instead
of a walk out in legs with 2 to 4 s of simulations each (14 legs in 88 s on 2 rockets).

### Foliage

The emergency / `roof` landing ground (`groundAt`) never takes a column whose top is leaves, azalea or vines. It takes
the next column down the line with open ground instead (a `roof` landing on the Realm came down in a tree canopy and
left the bot in the crawl pose: "Prone after a glide" below).

## The takeoff chain

`takeoffFor` (commands-fly.ts) tries the takeoffs in this order, each simulated before it is taken:

1. the ledge, when it applies ("Ledge takeoff" below);
2. the jump along the sky check's heading, then the jump on the other 11 headings ("The jump takeoff simulated");
3. straight up ("Vertical takeoff");
4. the route takeoff (`flyRoute auto`: out of a hole, a room, from under a slab; [flight-routes.md](flight-routes.md));
5. a takeoff site to walk to ("Takeoff sites");
6. the walk-out legs ("Walking out from under a roof");
7. when that walk and the glide down find no way: a floor the walk reaches ("Takeoff from a floor the walk reaches").

The cave exits (learned, drawn, the hop) sit in front of the walk for a takeoff under a roof when their settings are
on: [flight-cave-learning.md](flight-cave-learning.md), [flight-lines.md](flight-lines.md).

### No takeoff that a knock kills

Before any of the chain (decision [0168](../decisions/0168-no-takeoff-a-knock-kills.md), skills/fly/health.ts): the
floor is `max(fleeHealth, 6)` (`takeoffHealthFloor`; 6 is chat/vitals.ts `HEALTH_CRITICAL`). The automatic flight
(commands-fly.ts `autoFlyFrom`) refuses under it like any other refusal, so the trip walks, says why once (`walking to
... not flying: health 3.0 is under 8: no takeoff (...)`) and its walk re-checks (`flyRecheckBlocks`) fly once the
health is back. A `FlyProcess` (`!fly`, and a flight a trip started) ends in `prepare` with `fly: health ...` before
the kit is touched, and the trip's `afterFlight` walks on that reason. A flee flight (`flee`) is not checked. An unknown
health (the world model's `healthKnown` false: between a respawn and the server's word) refuses nothing.

Why `fleeHealth`: the brain lands at once under it (brain.ts `landNow('health')`), but not in the takeoff phase, so a
takeoff under it is a takeoff and a forced landing together: the ledge step, a wall and the landing's fall are each a
knock. On a live server a fetch round took off at 0.78 health, took 0.4 at once and died flying into a wall. The
corridor's 12 (`CORRIDOR_HEALTH_MIN`) is the bar for a long corridor flight, not for every takeoff.

### Ledge takeoff (step off an edge)

`findLedges` looks at the platform the bot stands on: the cells at the same feet height it can walk to, up to 10
blocks out. It checks 8 headings. An edge cell counts when:

- the next cell along the heading drops 12 or more (`LEDGE_MIN_DROP`), and so do the first 4 cells along the fall;
- the fall corridor is free for 10 blocks (`LEDGE_CORRIDOR`), from the feet to 2 above and one cell to each side: no
  wall and no overhang in the way.

Edges are ranked by the angle to the target (15 degrees counts as one block) plus the walk to the edge.

The FlyProcess walks to the edge cell with an ordinary goto and checks that the bot stands on it. Then the brain's
`ledgeTakeoff`:

1. turns to the heading;
2. **sneaks** forward to the edge (the edge back-off stops it on the rim);
3. **releases** the sneak after 2 still ticks (or after 60), so the walk carries it off;
4. requests the glide as the fall begins (`vy < 0`);
5. dives at pitch 20 (`LEDGE_DIVE`) until 0.7 blocks a tick (`LEDGE_SPEED`);
6. goes on to the climb (with rockets) or the cruise.

The finish log line says `ledge takeoff (gliding X under the edge)`.

The step-off is flight input, not a navigator move, so the long-fall rule's `dropCheck` never refuses it. The water
bucket clutch never arms while a flight runs (`FallGuard.intended` is wired to `controller.active`).

The dive from a standstill, measured on glideVelocity:

- reaching 0.9 blocks a tick costs about 12.5 blocks of drop at any pitch up to 20;
- pitch 20 to 0.7 blocks a tick costs 8.7 blocks of drop over 17 blocks out;
- steeper is worse (pitch 40: 17.7 blocks).

Hence the 12-block minimum drop.

The ledge takeoff is used:

- always, for a glide down ("Glide down" below);
- for a flight (`!fly`, autoFly, the far glide down) when `flyLedgeTakeoff` is on and either the sky check refuses the
  jump takeoff (a roof, an overhang, no free run) **or** the start is a small platform. A small platform is one whose
  standable area at the feet's height has 12 cells or fewer, or nothing farther than 3 blocks from the start.
  `ledgeTakeoff` simulates up to 4 ledges for 300 ticks (until the approach) and takes the first that is still flying,
  dry and without a collision.

A wide plateau with an open sky still jumps, even when a cliff edge is nearer the target. Example: on a farm platform
under its spawning box, the bot steps off the +x edge, glides out from under the box and climbs. The unit test flies
800 ticks with no hit and ends above the box.

### The jump takeoff simulated

`jumpTakeoff` simulates the first 300 ticks (the takeoff and the climb) on candidate headings: the sky's first, then
30, 60, ... 180 degrees to each side (canopies: the sky check alone let trees through). It prefers a heading whose
climb needs **no steering** at all. A heading that clears only by steering around a solid is the fallback (
`heading 0: clear only by steering 14 ticks`).

When every heading meets a solid (and no vertical or route takeoff clears), the reply is `fly: no clear climb from here
(the simulated climb meets a solid on every heading: trees, a wall, none straight up and no route out); walk outside
first`, and goto / come walk out as before.

A climb into terrain the live model has not loaded (cache-only or unknown columns) is no solid met (Track FR6): each
refused heading is counted by its cause (glide.ts `climbCause`: a hit in the loaded world or water is `solid`, a hit
only in unloaded terrain `unloaded`, a glide down short for want of a rocket `rockets`), and the refusal takes the
commoner of `unloaded` and `rockets` when it is at least as common as `solid` (`takeoffCause`). Before refusing for
`unloaded` the takeoff waits for the chunks round the body (`liveRound`, at most `LIVE_WAIT_MS`) and simulates the
headings once more when some were missing. The lines: `fly: no takeoff from here: the climb would go into terrain not
loaded yet (11 of 12 headings)` and `fly: no takeoff from here: too few rockets for the climb (2 at hand: it comes down
short on 3 of 3 headings)`, with no `walk outside first` (walking out does not change either: "Bounded legs and a cause
that walking out does not change"). On the Realm 11 of 12 headings on 2 rockets said `the climbing turn enters terrain
not loaded` and the reply blamed a solid on every heading.

### Vertical takeoff (straight up)

Another technique in the takeoff chain, not a replacement. It is tried when the jump is refused on every heading, and
when the sky check refuses for the 3 x 3 around the start or the run along the heading (a roof right over the head
closes the column too and refuses at once).

- **The column** (glide.ts `verticalTakeoff`): the cells over the head must be open, an unknown cell counts as blocked,
  up to the hand-over height plus `VERTICAL_SPARE` (3).
- **The hand-over height**: the lowest from `VERTICAL_MIN` (6) up, 2 at a time, at most `VERTICAL_MAX` (48) and the
  cruise height, from which the usual sky check (`takeoffSky`: its 3 x 3, its run along a heading) passes. The whole
  climb from the ground is then simulated, as for the jump (no hit, dry, it reaches the approach); at most 3
  simulations.
- **The flight** (brain.ts `verticalTakeoff`): jump, request the glide on the first falling tick looking straight up
  (pitch -90), a rocket whenever none burns and the coast straight up (`verticalCoast`: vy² / 0.2, gravity takes the
  whole 0.08 a tick with no lift) would not reach the height; the hand-over only once the body is over it (pitched over
  earlier, the climb turns into what it rose out of), then the usual climb along the chosen heading, held until
  `TAKEOFF_HOLD` (12) above the hand-over. Logged as
  `vertical takeoff: 22.4 up (aiming for 22), 1 rocket; the climb turns to heading 0`. A rocket before the server's gliding flag does nothing (measured with the route planner), so
  the climb's rockets wait for the glide.
- **Offline** (fly-vertical.test.ts, stepBody): a 3 x 3 clearing and a 1 x 1 shaft in a 20-high forest where every
  jump heading hits: hand-over 22 up with 1 rocket, no drift (under 0.3 blocks), no hit, lands 300 blocks away.
- **Measured on BDS** ([../flight-envelope.md](../flight-envelope.md) section 6): the server starts the glide with the
  look straight up and a rocket climbs 31 to 40 blocks in 41 ticks with no drift, every tick as the model has it. The
  request on the first falling tick after the jump is taken (section 8). `!set flyVerticalTakeoff off` takes it out of
  the chain.

### Takeoff sites

When the takeoff here is refused (a roof, a canopy, a valley), `commands-fly.ts takeoffSite` searches for a site to
walk to:

1. **Candidates** (`sites.ts siteCandidates`). Every second cell within `flySiteSearch` (48) in any direction that
   stands on its column's top under 20 blocks of open sky, within 12 blocks of the feet height. Cells on a thin roof or
   a canopy (air 2 and 3 under the top block) are left out. They are ranked by `1.3 × distance` of walking (0.178 s a
   block) plus `flightSeconds` from there.
2. **Takeoff.** The takeoff is simulated from each candidate (up to 12): a ledge when the platform is small, else the
   jump on every heading 30 degrees apart. The simulation carries the terrain columns: the brain keeps the floor, and
   a climbing turn into cache-only terrain or under an unknown column's assumed top counts as a hit.
3. **Walk.** The walk is probed (6000 nodes, 400 ms, no long falls; up to 6, 3 s in all) to the ones that clear. A
   cell within 6 blocks of one without a path is skipped.
4. **Choice.** The first candidate with `walk × 0.178 + flightSeconds(from there) < walk-all / flyPreferRatio` wins.
   The owner hears `walking 27 blocks to take off from X Y Z, then flying (420 blocks; walking would be ~1 min)`. On
   arrival the takeoff is checked again: refused, the owner is told and the walk goes on, watched.
5. **No site:** the walk-out legs, unchanged, as the fallback (the log: `0 open-sky cells within 48`). When that walk
   and the glide down find no way, the floors the walk reaches with a ledge (next part).

The route takeoff comes before the site search in the chain, so a takeoff from under a wide low roof may fly out by
the route takeoff instead of walking to a site.

### Takeoff from a floor the walk reaches

Decision [0087](../decisions/0087-takeoff-from-a-floor-the-walk-reaches.md). A room in a building in the air is often
left by a ladder and a hatch onto its roof, and the roof has edges over deep air. The walk planner climbs the ladder
and opens the hatch; the flight did not look there. The ledge takeoff looks only at the floor the body stands on, the
route takeoff's flood is the air a body flies through (it climbs no ladder), and the open-sky sites are column tops
under the open sky within 12 levels. With all three refused the trip walked out towards the goal, which no walk
reaches from a building in the air, and the reply was the walk's failure.

**The order.** It is the trip's last try, after everything that flies or walks: the takeoff here is refused, the
open-sky sites give nothing, the walk-out legs end with no way on (`unreachable`, no progress, no path), and the glide
down finds nothing either (where the log says `the walk to X ended unreachable ...: looking for a glide down`). Only
then does `commands-fly.ts floorFallback` run `floors.ts searchFloors`, from where the body stands then (the walk out
may have moved it). Why last: a trip that flies otherwise, the walk out that finds open sky on its way included, must
fly the same way. Run before the walk out (the first version), the search took a roof under the open sky that the walk
out also finds, and that trip took off 1.7 s later by a step off the edge in place of the jump, cruised higher and
came down by the spiral more often (arrivals at a median of 45.8 s against 21.0 s). Last, it costs the failed walk out,
about 1 s in the made-up building (the walk's planner proves the room closed in a few ticks).

**Once a place:** a search that led to a floor from which the trip did not arrive is not asked again within 16 blocks
for 5 minutes (`FLOOR_ONCE_R`, `FLOOR_ONCE_MS`), so a trip cannot go round between a floor and a failing walk; the
reply then says a floor was tried from here. A trip that arrived leaves no mark: the next trip from the same room takes
the floor again (a first version marked every place, and nine of ten trips from the room in a row answered
`one was tried from here`).

1. **The scan** (`ledgeFloors`). The standable cells within 24 blocks (`FLOOR_RADIUS`), from 16 levels under the feet
   to 32 over them, each column read once from the top down. An **edge cell** (`edgeCell`) has a side or a corner (both
   sides open for a corner) onto a cell with the feet, the head and the floor level open and 12 or more blocks of drop
   under it: `findLedges`' own test, so a floor that passes is one the ledge takeoff can use. The cells are joined into
   floors (one height, side by side); the start's own floor is left out (its ledges were just tried). Each floor is
   stood for by its edge cell nearest the feet; the 48 nearest floors are kept.
2. **The walk.** One planner probe to all the floors at once (an `any` goal of their cells; no digging, no placing, no
   long falls; 20 000 nodes, 1 s): the floor the walk reaches most cheaply comes first, whatever the walk climbs. Its
   walk must pass the site rule (`preferSite`, `flyPreferRatio`). Within 24 blocks the flight from any floor differs by
   at most 48 blocks of a trip worth flying, so the walk's cost ranks them.
3. **The takeoff there** is simulated with the flight's own chain (`takeoffFor`: a ledge when the sky check refuses or
   the floor is small, else the jump on every heading, else straight up), the rockets the flight will have, without the
   route takeoff (its plans and proofs would not fit the budget; on arrival the whole chain is asked again).
4. **The next floor.** Refused, that floor is dropped from the goal and the probe runs again: at most 4 probes, 4
   takeoffs, 3 s in all (`FLOOR_PROBES`, `FLOOR_SIMS`, `FLOOR_BUDGET_MS`), the scan yielding every 256 columns.
5. **The site.** The first that clears is walked to by the takeoff sites' own path (`walking 13 blocks to take off from
   X Y Z, then flying ...`); the takeoff is decided again on arrival (refused there: said, and the walk goes on,
   watched).
6. **None.** The walk's failure stands, and the reply's note says all of it, the takeoffs first (
   `commands-fly.ts noTakeoffNote`, within the 256 characters of a reply): `goto: unreachable (no takeoff here (a roof 3 up) or from any
   floor the walk reaches (none of 2 with an edge within 24, all it reaches is 12 cells); the walk: world: no walk,
   swim or dig gets there)`. The floors' words are one of: no floor within 24 has an edge with 12 blocks of fall; the
   walk reaches none of them (with the size of all it reaches when the probe searched it all); or how many were
   reached and why the first one's takeoff failed. The log line has the whole search.

Not done: the route takeoff's flood does not climb what the walk climbs. It is the air a flying body passes through;
the walk and then a takeoff is what the floor search composes, and one probe and one takeoff found the building's
roof. The search alone costs 2 to 29 ms (`scripts/floor-search-bench.ts`); the measured trips are in decision 0087
"Measured".

How to see it on any world: `!goto` a far goal from a room whose only way out is a ladder, a stair or a door onto a
floor with a drop of 12 or more under an edge; the log's `the floors the walk reaches from ...` line has the whole
search, and `walking N blocks to the takeoff site ... (a floor the walk reaches: ...)` the choice.

## Terrain-safe cruise

Decision [0055](../decisions/0055-terrain-safe-cruise.md). Long flights out of a home among mountains kept ending
`roof` / `landed_off` / `lost` 250 to 340 blocks out: the cruise economy let the body sink along the glide line into a
ridge the cache knew, and the model counted unknown cells as air. At chunk edges the server held the body while the
model ran on.

- **The floor** (`terrain.ts terrainFloor`). The columns under the next 200 blocks of the heading are scanned every 2
  blocks, every 4 ticks. Each is live (the model; subchunks not received above a solid take the cache's top when
  higher, and with no cache top the column is unknown: `liveColumn`, Track FR8), cache, or unknown. The floor is seeded from a ring 16 blocks out, not the column under the body.
  - A known column needs `top + 1 + flyClearance + s / 10` at the body, `s` blocks before it.
  - An unknown column is assumed to stand at `knownMax + 24 + 0.25 × (blocks past the last known column)`, capped at
    320.
  - The scan stops 40 blocks before the target, where the approach takes over.
- **Unknown is not air.** The climb levels off at the higher of the cruise height and the floor. The cruise fires a
  rocket whenever the projected height is under the floor (at any speed from 0.8 b/t), never bleeds speed while under
  it, and pitches up at the climb pitch when the floor rises steeply. `cruiseHeight` adds 24 when any column on the
  line is unknown; the start's own platform (columns under the feet within 6 blocks) gets the clearance but not the
  unknown slack (before, a flight from a 3x3 platform 200 up climbed 50 blocks before its glide down).
- **The climb's hand-over.** The climb hands over to the cruise once it is within 6 blocks of its top with no rocket
  burning (before, it could hang 1 block under the cruise height all the way to the target, so no dive was ever looked
  for).
- **Detour.** When the floor rises faster than a rocket climb can follow (`(at − 6) / 1.25`), a heading 30 to 90
  degrees off is held for 40 ticks. `steerClear` stays the last resort. There is no lateral dodge round a single tower.
- **Log lines.** `flight: terrain ahead: <src> top y T at D blocks (need y N, short S): pulling up` when the floor
  starts lifting the cruise, and `flight: terrain cleared: ... gained N blocks (y a -> b), k rockets` when it is
  passed.
- **Crash notes.** `flight: held by the server at x y z: the cell ahead x y z is <live block | unknown (chunk cx cz not
  loaded; cache: ...)>; at a chunk edge: the server had not loaded the next chunk`, at most one every 40 ticks. A glide
  ended by contact mid-route gets the same note. The finish line counts `avoidances`, `dives` and `held`.

### High cruise

`flyHighCruise always` flies the cruise at y 328 (build limit + 8) or higher. The Realm accepted flight over 320 (a
flight reached y 389 with 4 corrections). `auto` takes it only for trips of 1500 blocks or more with unknown columns on
the line whose glide needs y 288 or more anyway. The cost, offline (rockets):

| trip | economy + floor | high cruise |
|---|---|---|
| 300 from y 70 | 1 | 13 |
| 1200 flat | 7 | 24 |
| 2300 flat | 14 | 27 |
| 2300 from y 70 (1673 / 1759 ticks) | 6 | 19 |

## The open-air flight on the burn of the rockets at hand

Decision [0083](../decisions/0083-open-air-kit-burn.md). Crafted rockets (flight duration 1) burn 19 to 31 ticks where
the test kit's plain rockets burn 9 to 21 and every number of the open-air stack was measured with those. The lines
under a roof already fly the kit's burn ([flight-lines.md](flight-lines.md)); the flight in the open (the climb, the
cruise, the route planner and its tracker, the proofs of a takeoff without a line) planned with 9 to 21. One setting,
`flyKitBurn`, makes the open-air stack plan with the burn of the rockets in the hotbar; it is on by default since Track
FR5 (the flight reads the rockets it carries; the owner sets nothing: "On by default" below). With plain rockets, or
with the setting off, every flight is tick for tick what it was before decision 0083.

| File | What |
|---|---|
| `bot/src/skills/fly/burn.ts` | `rocketGain` (the height a rocket buys at a pitch for a burn, flown on the glide formula), `gainPitch`, `wholeGain`, `searchProofBurns`, `kitBurnOf`, `openBurnOf` (what the open-air flight is told) |
| `bot/src/skills/fly/brain.ts` | `BrainOptions.burn`: a burning rocket capped at the height it was fired for (`KIT_CAP_OVER`, `KIT_USE_OVER`, `terrainNeedWithin`), the top-up's height and pitch, the path check's burn, the trackers' kit; `FlightStats.climbTop` / `climbGoal` |
| `bot/src/skills/fly/route/types.ts`, `primitives.ts`, `robust.ts`, `search.ts`, `tracker.ts` | `RouteState.kit`: the range a rocket begins with, the branches' burns (`midBurnsOf`), the robust check's range, the replay's nominal, the heuristic's height a rocket; `TrackerOptions.kit` |
| `bot/src/skills/fly/route/landing.ts`, `takeoff.ts`, `live.ts`, `landing.ts`, `corridor/drive.ts`, `cave/proof.ts`, `cave/bench.ts` | the kit handed to every start state: a route landing's plan, a searched way out, the live driver, a corridor's windows and their proofs, the cave shortcut's proof |
| `bot/src/skills/fly/glide.ts` | a simulation flies the nominal burn the brain is told; a searched takeoff's proof flies the kit's five burns |
| `bot/src/chat/commands-fly.ts`, `commands-corridor.ts`, `bot/src/tasks/process/fly.ts` | `openBurn`: the kit with `flyKitBurn` on; one set of options for every takeoff's simulation (`simOptions`); the flight's first line |
| `bot/src/skills/fly/controller.ts` | the landing's line: `max y N (the climb to N, for N)` |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyKitBurn` (default on since Track FR5) |
| `bot/scripts/open-burn-probe.ts` | whole open-air flights offline with each rocket's burn drawn from a kit's range, the brain told or not |
| `bot/scripts/route-takeoff-probe.ts`, `route-plan-probe.ts`, `route-land-probe.ts` (`--told`) | the searched takeoffs, the route search's cost and the route landings with a kit's burn |

### Why a longer burn tops higher

The climb goes for the cruise height or for what the terrain floor asks, whichever is higher, and a column 200 blocks
ahead asks for its top, the clearance and 20 (the glide on the way): the first 11 to 19 blocks over the cruise height
a flight's first line names are that rule, not an overshoot. The rest is three things:

1. **The climb's last rocket is flown at the climb pitch for as long as it burns.** The climb hands over to the cruise
   when the body's rise will carry it to within 3 of its goal, the rocket still burning, and the cruise holds the
   climb pitch to the burn's end (`the whole burn goes into height`). A boosted body at the climb pitch rises 1.06 a
   tick: ten ticks more of burn are ten blocks more, and twelve lie between the shortest burn and the longest.
2. **A top-up's pitch is read off a table for 15 ticks of burn** (`plan.ts rocketPitchFor`: 6 at -10, 14 at -20, 24 at
   -30, 31 at -38). The same pitches flown on the glide formula for other burns (`burn.ts rocketGain`; at 15 ticks it
   gives that table):

   | burn (ticks) | -10 | -20 | -30 | -38 |
   |---|---|---|---|---|
   | 9 | 4 | 11 | 19 | 25 |
   | 15 | 6 | 14 | 24 | 31 |
   | 19 | 7 | 17 | 27 | 35 |
   | 25 | 9 | 20 | 33 | 42 |
   | 31 | 11 | 24 | 38 | 48 |

   Asked for a whole rocket's 31, a crafted rocket gives 35 to 48. Asked for the terrain's 8 to 14, it gave 16 to 18.
3. **A top-up buys a whole rocket's worth whenever the glide ahead is longer than that height can be glided off** (310
   blocks), whatever the body is short of. The glide line is the height from which a glide reaches the landing's
   entry, and a glide keeps its height over that line: a body that is a few blocks over it and under its margin, with
   400 blocks and more to go, is bought 31 and arrives that much over the entry, where the descent takes it off again
   (a dive when one proves clear, else a circle). A crafted rocket makes it 35 to 48. A trip into a cave hits this: the
   line into the cave is found while the flight is under way and starts some 40 blocks over the goal's cell, the flight
   is retargeted to it some 5 s after the takeoff, the body is then under the new line's margin, and the top-up is a
   whole rocket at the climb pitch. It is not the burn's doing (it costs the plain rocket 20 blocks too).

Not the cause: the route tracker (it flies the last 44 blocks of a route landing and a route takeoff's first ticks, not
the climb), the cruise height's margin, the rockets' timing in the climb.

### What a longer burn carries past its proof

Every proof and clearance test of the open-air stack that assumes 9 to 21, and whether a crafted rocket can carry the
body past what was proven. "The loop's count": the input loop's boost, which runs to the rocket's own longest burn and
is what the brain is shown as the ticks of burn left.

| what | what it assumes | past its proof with a crafted rocket? |
|---|---|---|
| the path ahead, every tick (`steerClear`) | the body as the loop has it and the burn the loop expects still to come | no: the loop's count is the kit's |
| the path ahead before a rocket goes (`brain.ts fire`: the climb's rockets, a top-up, a go-around, the climb away from a line given up) | 20 ticks, the first 15 boosted | by five ticks of boost at the far end of the 20 (about a block of height at the climb pitch); the per-tick check sees the rest. With the setting: the kit's nominal |
| a go-around's and the hold's rocket | nothing: the pitch goes level when the body is at its height | no |
| the climb out of a pit (`climbUp`) | the burn the loop expects, and the drawn line's free line past the rim | no |
| the jump, the ledge and the vertical takeoff's simulation (`glide.ts`), the takeoff sites, a glide down with rockets | one flight at 15 ticks a rocket | yes in principle: the simulated climb is not the flown one (fewer, longer burns, each topping 10 higher). The flown climb is still steered by the per-tick check, and the sky check has the column open to the cruise height. With the setting: flown at the kit's nominal |
| a searched route takeoff (out of a hole, a room, from under a slab) | planned with branches at 9 and 21, proven at 15, 9, 21, 12, 18 | not in the cells measured: the way out is 6 to 10 ticks, shorter than any burn, and the climb after it is the per-tick check's (3 cells, 13 burns each: 39 of 39 out with no hit, told or not). A way out longer than 19 ticks would be flown on a burn the plan thinks over |
| a route landing | planned with branches at 9 and 21; the tracker believes a burn over after 21 ticks and stops reading it off the body | not in the cells measured: the landing fires no rocket while the tracker flies (4 cells, 364 flights offline: the same told or not; 7 cells on the server, 20 landings a side on their cells with no damage). A landing that does fire one (after a go-around, a top-up at the hand-over) is tracked on a body the tracker has ten ticks wrong |
| a rocket burning when the tracker takes the body | the loop's count, six ticks more at the most | no |
| a corridor's windows underground, the cave style, the shortcut's proof | planned with branches at 9 and 21 (the mids 12 and 18), proven at 15, 9, 21 | **yes**: a window is 20 to 60 ticks of powered flight under a roof with turns, the body ten ticks of burn from where the plan has it. With the setting: the kit's range. (Trips under a roof fly the lines; a window flies where a corridor's cave stretch is taken with `flyCave`) |
| a recorded or drawn line, a hop, an entry | the kit's burn | no |
| the cruise's rocket estimate, the corridor's prices (`corridor/cost.ts`) | 31 blocks of height a rocket | no: a crafted rocket buys more; the price errs to the dear side |

### The rules with flyKitBurn on

With `flyKitBurn` on and rockets that are not the plain ones:

- **A burning rocket is flown to the height it was fired for and no higher, however long it burns** (`brain.ts`,
  `KIT_CAP_OVER`; the drawn line's `capPitch`, which did this near a route landing, for every flight). The look is the
  one whose rise, were the burn to end this tick, coasts to that height: the climb pitch while the height is far,
  flatter as it comes, never down. The rest of a long burn is speed; over 1.7 a tick the cruise turns speed into
  height as it always did (up to 6 blocks: the upper end of the band of tops is the cruise's own). A rocket the path
  check fires to climb out over a solid ahead is flown as it was fired.
- **The height is what the flight can use**: the cruise height; what the terrain will ask over the glide a whole
  rocket's height covers (`terrainNeedWithin`: 420 blocks for a crafted rocket, where the floor looks 200); what the
  glide to the target needs with its margin and 8 (`KIT_USE_OVER`: the height the economy's last top-up has always
  aimed for). The highest of the three, for the climb's last rocket and for every top-up. A whole rocket's worth
  (`wholeGain`: 42 for a crafted one) is bought by a body that far under what it can use, and by the high cruise.
- **A top-up's pitch is the one whose shortest burn buys the height** (`gainPitch(gain, kit.min)`); a longer burn is
  capped.
- **The path check before a rocket** flies the kit's nominal burn.
- **The route planner** (`RouteState.kit`): a rocket's range is the kit's wherever a burn begins (the step, the
  branches at the kit's two ends, the mids three ticks in from each, the robust check, the replay), so the plan's every
  state carries it and it crosses to the worker with the request. The tracker's states and its belief after its own
  rocket are the kit's. The start states that get it: a route landing's plan, a searched way out, the tracker of a
  landing and of a takeoff, a corridor's windows and their proofs, the shortcut's proof.
- **The proofs**: a takeoff's simulation flies the nominal burn the brain is told (25 for a crafted rocket); a searched
  way out is proven at 25, 19, 31, 22, 28.
- **The log**: the flight's first line ends `; planned for rockets that burn 19 to 31 (flight duration 1) ticks`.
  Every landing's line, setting or not, has the flight's first top and what the climb went for: `max y N (the climb to
  N, for N)`.
- **The kit is read at the takeoff.** Rockets of another kind taken from a box in flight are planned as the first
  kind.

Why the terrain's part: without it a top-up bought the floor's 8, good for 80 blocks of glide, and over a ridge 300
blocks long it was bought three times (4.0 rockets a flight against 3.4 untold, n 30), where the old model's rocket
had burnt ten ticks over its plan and carried the body across. With it the ridge costs 3.2 rockets against 3.4.

### Flight durations 2 and 3

Not measured. `burn.ts` takes ten ticks more a step (29 to 41, 39 to 51), an extrapolation. The server lists 16 recipes
for a rocket and every one has one gunpowder (one for each colour of an optional star); a rocket with two or three is
made by the game's own firework recipe, which is not among the recipes `crafting_data` lists, and the bot's crafter
asks for listed recipes only. The script API cannot set a flight duration either (that is why the test kit's rockets
have none). Measuring them needs that recipe in the crafter, or a crafter block driven by the truth pack.

### How to check it on a world

A series of trips with crafted rockets as the bot is (on); `!set flyKitBurn off` and the same series again to compare,
then `!set flyKitBurn default`.

- Every flight's first line ends `; planned for rockets that burn 19 to 31 (flight duration 1) ticks`. Without those
  words the setting is off (a `!set` kept in the settings file: `!set flyKitBurn default` takes the default) or the
  hotbar's rockets carry no flight duration.
- Each landing's line has `max y N (the climb to N, for N)`: the first top should be within 12 of what the climb went
  for. After `flight: retargeted` there is one top-up; the flight's `max y` should be the same within 10 from run to
  run.
- `terrain cleared: ... gained N blocks, 1 rockets` with N near 10 for a body that was on its floor (16 to 18 off).
- Anything of `flight: ended`, a `roof`, damage, or more rockets a trip than with the setting off is a fault.

Only the flights in the open change: the lines under a roof (the way out, the way in, the hops) fly the same either
way. The measured series (offline, the test server, the Realm) are in decision 0083 "Measured"; the setting stays off:
the gain on real terrain was small, a short flight to a precise cell is slower with it, and a corridor's windows have
not flown with it.

## Descent geometry

Arriving more than 12 above the approach entry within 116 blocks of the target (a descending approach, a
terrain-forced cruise, the rockets' quantum), the brain comes down to 6 above the glide line before the approach,
choosing by the world model's columns (`chooseDescent`, `spiralFit`):

1. **A circle around the target**: the largest radius 6 to 24 whose columns out to the radius + 4 (the body strays
   from the circle) are all lower than the exit height − 3; flown by pure pursuit on the circle (`circleYaw`: the aim
   10 blocks ahead along it, 15 degrees of yaw a tick, the turn direction nearer the body's heading), pitch 8 (0 over
   1.4 blocks a tick, 20 near the stall): a level circle sinks 0.15 to 0.2 a tick without going anywhere. The circle is
   left heading at the target (within 45 degrees), at least 28 blocks out and **with the speed bled under 1.15** (a
   short circle left at 1.3 to 1.5 handed the planner too much energy: go-arounds on 300-block flights), or 10 under
   the exit height whatever the heading.
2. **A circle farther out, tangent to the approach line** 30, 45, 60 or 80 blocks before the target, when none fits
   around it (walls near the platform): its centre a radius beside the line (the largest of 24, 18, 12, 8, 6 whose
   columns are free, either side), turned so that the tangent at the line points at the target; it is left at the
   tangent point (within 4 blocks, heading in within 35 degrees) at the glide line's height there + 6, so the approach
   comes in along the line, i.e. from the open side. (A first version centred the circle on the line and left it
   wherever the heading pointed at the target: 7 of 10 walled landings on bds-fly, 3 missed after 4 go-arounds; the
   tangent exit gives 0 go-arounds offline.)
3. **S-turns** when no circle fits anywhere: the heading swung 70 degrees off the bearing, the side flipped 12 blocks
   either side of the line (a zig-zag at 70 degrees makes 3 to 4 blocks of path per block of progress; half circles
   would make only 1.6), straightened out 66 blocks before the target for the planner. The emergency landing (`land`)
   uses the circles only: no S-turns over unknown ground. No e2e has needed them yet (a circle fitted every walled
   case).

With `flyLandOver` (on) a circle is never flown lower than 3 over the highest column under it, and a circle round the
target that has something more than 2 over the target's floor under it is left higher still and the landing flown in
over that (docs/dev/flight-landing.md "Coming down on the chosen landing"). The fit above asks only about the height a circle
begins at; a circle round the target is in fact always flown to "10 under the exit height" (it is never 28 blocks out),
which is 6 over the target's floor.

The go-around's height follows the same columns (`goaroundHeight`: 7 above the highest column within 30 blocks of the
target, else the entry + 6), so the climbing turn away from a walled platform is flown over the walls. Offline (3
seeds each): the 3x3 at 40 up in the open from a start 60 above its level, 100 blocks away: `spiral r24 at 0 out`, 1
rocket, 0 go-arounds, 0.1 to 0.25 from the centre; with 20-high walls 10 blocks out on three sides: `spiral r12 at 32
out` (the tangent circle), 1 rocket, 0 go-arounds, 0.07 to 0.38 from the centre, 0 hits (without the go-around height
the turn away of an earlier version hit the wall).

The rockets are quantised (a climb rocket 16 to 31 blocks), so a flight often arrives a rocket's worth high and spends
5 to 10 s in the descent circle; a rocket pitched for a smaller gain costs the same rocket, so the time is the cheaper
price.

## Dive descent

`flyDescent auto` (the default) tries a dive every 5 ticks of the cruise once the descent is due; `dive` dives
whenever the profile is clear, `spiral` always circles.

- **The profile.** The dive pitch is 55 to 85 degrees and the pull -15, -30 or -45. The pull height is solved in two
  rounds, then the brain bleeds at -6 to the hand-over.
- **The hand-over to the approach:** 48 to 72 blocks out, 3 below to 5 above the approach entry, at 1.05 b/t or slower,
  the sink under 0.35.
- **The check.** The best four profiles are simulated against `strictObstacle`. The pull-out must stay 6 blocks over
  known or assumed terrain past 48 blocks out.
- **Abort.** When the window is still ahead, the brain waits (and does not start a circle while more than 76 blocks
  out). It pulls out and goes back to the cruise in two cases: the path ahead meets a solid before the pull height, or
  the re-simulation every 10 ticks fails. A dive is not tried again on that flight.
- **Not used:** corridor and overhang landings keep their approach, and so does a target with known columns more than 3
  over it within 20 blocks (walls, trees: the circle or S-turns fit there; on a walled platform 1 dive in 10 went round
  4 times and touched a wall).

Dive against circle offline, ticks to touchdown, 0 hits, 0 go-arounds:

| start | dive | circle |
|---|---|---|
| 100 above, 250 out, 3x3 | 213 | 801 |
| 200 above, 350 out | 292 | 1431 |
| 300 above, 450 out | 372 | 2056 |
| flat 100 above | 251 | 808 |
| flat 300 above | 417 | 2063 |
| 60 above, 100 out | 149 | 471 |

Which descent is flown decides a trip's time by 5 to 10 s: a flight that arrives between "low enough to go straight
in" and "high enough to dive" circles.

## Manoeuvres

Decision [0057](../decisions/0057-flight-manoeuvres.md). The flare lands on a 3 x 3 platform or open ground. It touches
down at 0.27 to 0.35 blocks a tick, and the server slides the body 0.6 to 0.8 further. It cannot land on a block-wide
cell. The manoeuvres add three things:

- a library of manoeuvres, each a pure control law that a planner can roll out on the model and check against the
  world;
- a second landing family built from them, the **brake / elevator landing**: stop over the cell, keep station, sink
  straight down;
- the **precision goals** it makes landable: a 1 x 1 pillar top, a shaft floor, a cell under a roof 3 above, a cell
  before a wall.

### One rollout, one profile search

`plan.ts glideRollout(body, yaw, pitch, ticks, law, check)` is the one formula-level tick loop of the planners. Each
tick the law gives the look (`{ yaw, pitch, fire?, done? }`). A rocket gives `GLIDE.boostTicks` of boost from that tick
on, like stepBody's `boostStart`. `glideVelocity` then moves the body, and the checker sees the tick's move (
`{ t, pos, next, vel, yaw, pitch, boosting }`). A value from the checker ends the rollout. These run on it:

- `pathAhead`;
- the flare profiles (`simulateProfile` with `touchdownCheck`);
- the dive (`simulateDive`);
- the brake landing;
- every manoeuvre.

A deterministic fingerprint of eight whole trips, three dive plans, the path ahead and one profile is the same before
and after the refactor that made it one loop.

`ProfilePlanner<P, S>` is the profile search: random samples across the ranges and around the plan, a hill climb, the
phase kept. It runs a `ProfileFamily`:

- the parameters, their ranges and steps;
- the free set per phase;
- the samples per tick;
- the simulation and the control law.

`FLARE_FAMILY` is the flare profile, and `ApproachPlanner` is that family on the search. `BRAKE_FAMILY` is in brake.ts.

### The manoeuvre library

`fly/maneuvers.ts`. A `Maneuver<P>` has:

- `entry(state, p)`: why it cannot start, or nothing;
- `law(state, p)`: a fresh closure that gives the look each tick and `done` at its exit;
- `maxTicks(p)`;
- a `status`: `measured` (flown on bds-fly), `model` (the formula only) or `stub`.

`runManeuver(m, p, state, { obstacle, berth, target, rockets, maxTicks })` rolls it out on `glideRollout`. It returns a
run with:

- `end`: `done`, `landed`, `hit`, `missed`, `timeout` or `refused`;
- `out`, the state handed over;
- `ticks` and `rockets`;
- `swept`, the cells the 0.6-high box overlapped at every tick's end and midpoint, as a set of `cellKey`;
- `touchdown`, `minY`, `maxY` and `moved`.

`runChain` flies manoeuvres one after the other. This is the edge interface for the route planner: state in, then state
out with the swept cells, the ticks and the rockets.

The physics the laws use (the glide formula, "Physics" above):

- **The heading follows the look by a tenth a tick** (`v.xz += (l̂·h − v.xz)·0.1`). Looking straight back takes a fifth
  of the speed a tick. Looking 96.4 degrees off turns the velocity fastest: 6.38 degrees a tick, for a radius of about
  9 times the speed in blocks, at about 10 % of the speed lost a tick. The rate at offset θ is
  `atan2(0.1 sin θ, 0.9 + 0.1 cos θ)` (`turnRate`, inverted by `turnOffsetFor`).
- **The dive term pushes along the look** by a tenth of the sink, 0.015 a tick at the hover's 0.149. Near a standstill
  the look is a thruster. A look flipped by 180 degrees every tick cancels out: the hover sinks 0.149 a tick at pitch 0
  (0.166 at ±10, 0.222 to 0.225 at ±20, 0.339 at 30) and stays put.
- **The pull term (pitch up) lifts along any heading.** At pitch −30, looking back, it pushes the body forward and up
  by `0.04 h sin 30`. This holds the height through a brake.
- **The station-keeping law** (`keepYaw`, gains `KEEP`):
  - The wanted velocity is `kp·error`, capped at `vmax`, and the look points along `wanted − kd·velocity`.
  - Within `band` of the point and nearly still (`still`), the look flips every tick.
  - With kp 0.15, kd 1, vmax 0.3 and band 0.04 it settles from 3 blocks off in about 33 ticks, overshoots by about
    0.15, then stays within 0.05.
  - While fast the same law is the brake: the look points straight back.

| Manoeuvre | Status | Law | Use |
|---|---|---|---|
| `brake180` | model | the look back along the velocity, the pitch holding the entry height (`holdPitch`: −30 on it, −40 under, towards 0 over) | stop in 3.5 to 5.5 blocks |
| `partialBrake` | model | the look held 100 to 170 degrees off the entry heading to one side | a brake that also moves the stop point sideways (from 140) |
| `hover` | model | station keeping over a point | wait, sink 0.149 a tick in place |
| `creep` | model | station keeping onto a new point, at most `vmax` a tick | the last blocks onto a cell |
| `elevator` | model | station keeping while sinking to a height | down a shaft, onto a pillar, under a roof |
| `snapTurn` | model | the look snapped to a heading under a rocket | a 90-degree turn in 4 ticks |
| `glideTurn` | model | the look offset for a radius at the speed now | a turn without a rocket |
| `zoomClimb` | model | pitch up along the heading until the top of the climb | hop an obstacle without a rocket |
| `flare` | measured | the flare landing's segment B | the flare landing's pull-up |
| `spiral` | measured | the descent circle | lose height in place |
| `dive` | measured | the dive, pull, bleed | lose height fast |
| `verticalClimb` | model | pitch −90 on rockets until the coast reaches the top | the vertical takeoff's climb (once the glide has taken: a rocket before the server's gliding flag does nothing) |
| `settleOnto` (brake.ts) | measured | the brake landing's K: station keeping over the cell centre, braking at pitchK while fast, sinking at pitchE | onto a cell from up to 16 out (every e2e brake landing flew it) |
| `brakeApproach` (brake.ts) | measured | the brake landing with fixed parameters: A2 towards the cell at pitchA until brakeAt, then K | the whole landing as one law, for the route planner |
| `shortBoost`, `stackedBoost`, `wallKiss`, `rocketBrake` | stub | refuse every entry | see "The stubs" below |

### Characterisation

The model; stepBody in the flat world gives the same end state. From the state in column 2 (a level glide has vy −0.1,
still has vy −0.15). The last column is the distance between the stepBody flight's end and the model's. The two are one
formula: stepBody adds only the collisions.

| Manoeuvre | From | Ticks | Moved | Height | Speed after | Heading after | Rockets | stepBody vs model |
|---|---|---|---|---|---|---|---|---|
| brake180 (hold) | 1.05 level | 8 | 3.5 | −0.24 | 0.18 (vy −0.05) | 0 | 0 | 0.000 (8 ticks) |
| brake180 pitch 0 | 1.05 level | 7 | 3.0 | −0.83 | 0.16 (vy −0.13) | 0 | 0 | 0.000 (7 ticks) |
| brake180 pitch −20 | 1.05 level | 8 | 3.4 | −0.40 | 0.16 (vy −0.06) | 0 | 0 | 0.000 (8 ticks) |
| brake180 pitch −40 | 1.05 level | 8 | 3.6 | −0.17 | 0.19 (vy −0.05) | 0 | 0 | 0.000 (8 ticks) |
| brake180 (hold) | 1.48 level | 10 | 5.5 | +0.30 | 0.17 (vy 0.00) | 0 | 0 | 0.000 (10 ticks) |
| brake180 pitch 0 | 1.48 level | 8 | 4.5 | −0.96 | 0.18 (vy −0.13) | 0 | 0 | 0.000 (8 ticks) |
| brake180 pitch −20 | 1.48 level | 9 | 5.1 | −0.09 | 0.20 (vy −0.03) | 0 | 0 | 0.000 (9 ticks) |
| brake180 pitch −40 | 1.48 level | 10 | 5.6 | +0.62 | 0.19 (vy 0.02) | 0 | 0 | 0.000 (10 ticks) |
| partialBrake 120 | 1.48 level | 40 | 12.1 | −1.34 | 0.29 (vy −0.15) | 117 | 0 | 0.000 (40 ticks) |
| partialBrake 140 | 1.48 level | 14 | 7.0 | +0.50 | 0.20 (vy −0.03) | 68 | 0 | 0.000 (14 ticks) |
| partialBrake 160 | 1.48 level | 11 | 5.8 | +0.34 | 0.18 (vy −0.01) | 34 | 0 | 0.000 (11 ticks) |
| partialBrake 170 | 1.48 level | 10 | 5.5 | +0.31 | 0.18 (vy −0.00) | 16 | 0 | 0.000 (10 ticks) |
| hover 60 ticks pitch 0 | still | 60 | 0.0 | −8.97 | 0.01 (vy −0.15) | – | 0 | 0.000 (60 ticks) |
| hover 60 ticks pitch 20 | still | 60 | 0.0 | −12.95 | 0.01 (vy −0.23) | – | 0 | 0.000 (60 ticks) |
| hover 60 ticks pitch 30 | still | 60 | 0.0 | −18.53 | 0.01 (vy −0.34) | – | 0 | 0.000 (60 ticks) |
| creep 1 sideways | still | 19 | 0.9 | −2.84 | 0.02 (vy −0.15) | −90 | 0 | 0.000 (19 ticks) |
| creep 3 sideways | still | 32 | 2.9 | −4.79 | 0.01 (vy −0.15) | −90 | 0 | 0.000 (32 ticks) |
| creep 6 sideways | still | 45 | 5.9 | −6.73 | 0.02 (vy −0.15) | −90 | 0 | 0.000 (45 ticks) |
| elevator 10 down pitch 0 | still | 67 | 0.0 | −10.02 | 0.01 (vy −0.15) | – | 0 | 0.000 (67 ticks) |
| elevator 10 down pitch 20 | still | 47 | 0.0 | −10.01 | 0.01 (vy −0.23) | – | 0 | 0.000 (47 ticks) |
| elevator 10 down pitch 30 | still | 35 | 0.0 | −10.10 | 0.01 (vy −0.33) | – | 0 | 0.000 (35 ticks) |
| snapTurn to −45 | 1.48 level | 3 | 4.6 | −0.11 | 1.61 (vy −0.02) | −42 | 1 | 0.000 (3 ticks) |
| snapTurn to −90 | 1.48 level | 4 | 5.4 | −0.13 | 1.58 (vy −0.02) | −88 | 1 | 0.000 (4 ticks) |
| snapTurn to −135 | 1.48 level | 3 | 3.0 | −0.11 | 1.38 (vy −0.02) | −131 | 1 | 0.000 (3 ticks) |
| glideTurn 90, radius 15 | 1.48 level | 20 | 18.7 | −2.65 | 0.87 (vy −0.15) | −90 | 0 | 0.000 (20 ticks) |
| glideTurn 90, radius 20 | 1.48 level | 24 | 25.0 | −3.24 | 0.99 (vy −0.15) | −89 | 0 | 0.000 (24 ticks) |
| glideTurn 90, radius 40 | 1.48 level | 43 | 50.9 | −6.06 | 1.22 (vy −0.15) | −89 | 0 | 0.000 (43 ticks) |
| zoomClimb −30 | 1.0 level | 38 | 23.5 | +4.65 | 0.35 (vy 0.04) | 0 | 0 | 0.000 (38 ticks) |
| zoomClimb −45 | 1.0 level | 30 | 18.3 | +4.13 | 0.35 (vy 0.05) | 0 | 0 | 0.000 (30 ticks) |
| zoomClimb −60 | 1.0 level | 26 | 15.7 | +2.66 | 0.34 (vy −0.02) | 0 | 0 | 0.000 (26 ticks) |
| zoomClimb −30 | 1.48 level | 52 | 40.2 | +22.33 | 0.34 (vy 0.28) | 0 | 0 | 0.000 (52 ticks) |
| zoomClimb −45 | 1.48 level | 41 | 31.4 | +21.12 | 0.34 (vy 0.38) | 0 | 0 | 0.000 (41 ticks) |
| zoomClimb −60 | 1.48 level | 35 | 26.8 | +18.00 | 0.34 (vy 0.36) | 0 | 0 | 0.000 (35 ticks) |
| flare −60 | 1.05 level | 27 | 16.8 | +3.81 | 0.34 (vy 0.02) | 0 | 0 | 0.000 (27 ticks) |
| spiral r12, 20 down | 1.0 | 102 | 24.4 | −20.09 | 0.70 (vy −0.16) | 5 | 0 | 0.000 (102 ticks) |
| dive 75 / pull −30 from 250 up | 1.2 | 126 | 154.2 | −124.95 | 1.05 (vy −0.03) | 0 | 0 | 0.000 (126 ticks) |
| verticalClimb 30 | still, pitch −90 | 23 | 0.0 | +30.54 | 0.00 (vy 0.74) | – | 1 | 0.000 (23 ticks) |

Notes on the table:

- The glide turn's radius comes out about 0.9 times the radius asked: the dive term turns the velocity too, and the
  speed decays in the turn.
- The radius asked must be at least about 9 times the speed; under that the turn runs at the rate cap.
- partialBrake at 100 to 120 degrees off is a turn, not a brake: the speed stays over 0.2 for its 40 ticks.
- These are the formula's numbers. On bds-fly2 the brake, the station keeping and the elevator flew the e2e landings
  with 1 to 7 corrections a flight (decision 0057 "Measured").

### The brake / elevator landing

`fly/brake.ts`.

| Segment | Law | Parameters (range, step) |
|---|---|---|
| A1 | the approach yaw law, `pitchA1` for `ticksA1` ticks | pitchA1 −30 to 45 (5), ticksA1 0 to 40 (4) |
| A2 | the approach yaw law, `pitchA2` until `brakeAt` from the cell centre | pitchA2 −30 to 45 (5), brakeAt 2 to 16 (1) |
| K | `keepYaw` over the cell centre: the brake at `pitchK` while faster than 0.35 a tick (`BRAKE_FAST`), then the hover / creep / elevator at `pitchE` until the feet touch the cell | pitchK −45 to 0 (5), pitchE 0 to 30 (10) |

How the brake family plans and is costed:

- **The simulation.** `simulateBrake` runs the profile on `glideRollout`, up to 400 ticks, with `touchdownCheck` minus
  the overshoot test (the brake comes back to the cell). In K the body is short as soon as it is under the cell's top
  beside it; in A, at 2 under the top, which no brake climbs back from.
- **The cost.** `touchdownCost` has one change for a precision cell (`precise`, or a target a block wide): the server's
  slide counts in proportion to the speed (`SERVER_SLIDE · h / 0.33`). A flared touchdown on a 1 x 1 top costs about 6
  more than a nearly still one.
- **The samples.** A runs 60 wide samples (20 once a soft plan exists), 24 near ones and 2 hill-climb rounds. In K only
  `pitchK` and `pitchE` are free: 12 (4), 6 and 2.
- **The CPU.** Offline it runs about 33 simulations a tick, about 0.5 ms a tick on average and 11 ms at most.

The brain (`landStyle`, the setting `flyLandStyle`) chooses the family:

- `flare` and `brake` plan only their own family.
- `auto` (the default) plans the flare. It plans the brake as well in two cases:
  - on a precision cell;
  - while the flare is missing: `BRAKE_RESCUE` (3) ticks without a landing plan, or a plan over `BRAKE_RESCUE_COST`
    (35) within 30 blocks.
- The brake is flown when its cost plus `BRAKE_BIAS` (4) is under the flare's. Changing the family being flown takes
  `BRAKE_SWITCH` (2) more.
- The family is committed once the flare's pull-up (B) or the brake's K begins, but only to a plan that lands. A flare
  pulling up into an overshoot may still become a brake.
- The plan not flown is reset when it would have committed itself.
- The go-around decision uses the better of the two (the fewer missing ticks).
- On a plain platform the brake is never planned unless the flare misses. `auto` then flies exactly the flare of
  before: the same ticks, rockets and touchdown on four whole trips (a unit test).

The brain flies the brake's yaw (`ApproachChoice.yaw`), since the family has its own yaw law. The stats and the
`flight: landed` log line carry the family (`landing brake (53 ticks braked / station-kept)`), and the line also counts
the brakes that took over from a missing flare (`brakeRescues`). Elsewhere than under a low roof the brake touches down
under 0.02 a tick offline; under a roof 3 above it comes in along the corridor and touches down at up to 0.30 a tick
(it has 3 of room to sink).

### Precision goals

`landing.ts preciseGoal`. An exact goal (`!fly <x y z>`) that is no plain floor (the landing search's `sound` fails, or
the roof is lower than `flyHeadroom`) becomes the target itself. It must pass these checks:

- dry and no hazard;
- `PRECISE_HEADROOM` (3) or more of room. A gliding body entering a 2-high bore lands (BDS ends the glide there,
  measured on bds-fly3), so 3 is the least room the brake can fly in;
- a brake simulation (`BrakePlanner`, the world's solids as walls) lands on it: from the approach entry along four
  bearings or, under a roof, along a corridor (`corridorsOf` with the room the roof leaves, `corridorLands` with the
  brake).

The target carries:

- `precise: true`;
- its floor's `cells` (the same height, connected, within 1.5: the four cells of a 2 x 2 shaft);
- for a shaft, its `rim`: the lowest top of the columns around those cells, when each is a wall from the floor up and 2
  or more high.

`entryTop(target)` (the rim when it is higher than the top) is what the approach entry, the glide line, the cruise
height, the go-around height, the open bearing and the dive are flown over. Only K comes down inside.

Two more uses of the brake in the landing search:

- `stillLandable` re-checks a precision cell for dryness and room only, since `sound` is not asked of it.
- The walk-landing search, with the style `auto` or `brake`, also counts the overhang cells that only the brake's
  corridor simulation lands on, and marks them precise.

`flyLandStyle flare` keeps the walk-landing search unchanged. The cells the brake refuses (a slot 2 high, a hole, a 1 x
1 shaft, a pocket) are the route planner's: [flight-routes.md](flight-routes.md).

### Go-arounds shortened (stop and re-aim)

The case is the fly-walk house: the target is retargeted to the cell before the door wall while the body circles beyond
the house. It arrives 16 above the cell at 29 blocks out, at 0.8 a tick.

- The flare's plans pass over the cell (`over`, cost 128), and after 6 ticks it goes around.
- In `auto` the brake takes over at the third missing tick. It glides in, brakes and sinks the 16 blocks onto the cell
  (offline: 0 go-arounds and 2 rockets against the flare's 1 go-around and 3 rockets; decision 0057 "Measured").

The other go-arounds of the offline suite cannot be rescued. The overhang corridors arrive 3 to 10 under the floor at 45
blocks out, and the farm 10 under, both at 0.6 to 0.8 a tick. No family lands from there without a rocket.

### The stubs

| Stub | The idea | What the envelope must measure |
|---|---|---|
| `shortBoost` | cut a rocket's burn short by a hotbar slot switch | does BDS end the boost when the rocket leaves the hand (in Java the boost belongs to the rocket entity and survives the switch)? |
| `stackedBoost` | a second rocket before the first one's burn ends | do two boosts add up, or does the second only extend the first? |
| `wallKiss` | touch a wall under the impact-damage threshold as a brake | the threshold speed on BDS (`kinetic` damage). bds-fly3 gave 4 to 8 damage a touch at 1.3 to 1.7 a tick and 0 for a slow touch; the threshold between them is still open |
| `rocketBrake` | a rocket fired looking back: stops in 2 to 3 ticks, then reverses | useful only with the short boost |

They refuse every entry (`not available: not measured on the server yet (Track F0)`), so a planner can list them
without flying them. The envelope has since measured the first two questions: a slot switch does not cut a boost, and a
second rocket extends the boost and pushes no harder ("The flight envelope" below).

### The planner's edges

`fly/maneuvers-route.ts`. The route planner takes a manoeuvre as an edge through its own interface (route/types.ts
`Maneuver`):

- `applies(s)`: whether the edge may start from this state;
- `control(start, now, i)`: the look and the rocket of tick i;
- `ticks(start)`: at most 40;
- `done(start, now, i)`: the exit, met after tick i.

The planner flies the law itself on its tick-exact `stepState` and sweeps the box through its grid, so an edge has no
world check or outcome estimate of its own. maneuvers-route.ts mirrors that interface structurally (a scratch
type-check against route/types.ts passes) and holds these:

- **`asRoute(m, p, o)`** wraps a library manoeuvre:
  - `p` is the parameters, or a function of the start state that gives them (a turn by an offset from the heading);
  - `applies` asks for a glide that has taken (no `glideIn`), `quiet` (no rocket that may burn: boost max 0), `rocket`
    (one in the hand), a further condition, and the manoeuvre's `entry`;
  - the law keeps its memory per start (a zoom remembers it has risen). `done` evaluates the law for the next tick and
    hands that look to the `control` that follows, so the law sees each tick once. A call with i = 0 starts it afresh,
    and two edges from the same start fly the same controls (a unit test).
- **`settleRoute(goal, pitchE)`** is brake.ts `settleOnto`, the brake landing's K as a manoeuvre. It brakes over the
  cell centre, creeps onto it and sinks at pitchE. It applies within 16 of the cell, over its top, and the planner
  chains it edge after edge until the touchdown.
- **`approachRoute(goal, pitchA, brakeAt)`** is brake.ts `brakeApproach`: the whole brake landing with fixed parameters
  (A2 at pitchA, then K), from up to 48 out.
- **`routeLibrary(goals)`** is the edge set:
  - for each landing goal, the settle at pitch 0 and 20 and five approaches: pitch −10 (holds the height over a rim), 0
    and 10, each braking 4 or 8 out;
  - the brake180 (holding the height, and at pitch 0) and the 4-tick hover. These replace the route planner's minimal
    `brake180`, `hover` and `settle`;
  - with `extras` (the default): the partial brakes 140 and 160, the powered snaps 45 and 90 (a rocket), the glide
    turns 45 and 90 at radius 20, and the zooms −30 and −45, each to both sides.

  Every edge's family is `maneuver`.

With these edges `planRoute` lands a flat cell, a 1 x 1 pillar top or a 3 x 3 platform from 24 out on 110 nodes where
its own library needed 8 000 to 10 000, and 0.01 off where its own was 0.29 (decision 0057 "Measured"). On the 1 x 1
shaft 10 deep the route code's own `edgeOf` lands the chain `approach-10/4`, settle, settle, but `planRoute` finds it
with neither library within 60 000 nodes: the search, not the edges, is what misses there. On the 2 x 2 shaft a settle
at the goal cell's centre is 0.5 from two walls, so a margin of 0.2 touches them; it needs a landing goal of several
cells or a smaller margin in a shaft.

## Fly, then walk

`!goto` / `!come` over `flyMin` blocks land near the goal and walk the rest inside the same command (also after a miss
or a `roof` landing). The landing search that does this today (the confirmed walking path, the hold while the goal's
ground is not loaded, overhangs, water) is docs/dev/flight-landing.md "Choosing a landing near a goal" ([flight-landing.md](flight-landing.md)); it
replaced the first rule below, `landingNear` / `retargetNear`, which is kept here because the replies and the
retarget loop come from it.

The first rule: a goal is landable when its column's top is the block under the goal (within a block), a plain solid
(no lava / water / cactus / magma / fire) with level neighbours (within a block either way: neither a 1-wide column nor
the bottom of a hole) and no loaded solid within 20 above (`landable`, commands-fly.ts). Otherwise the landing target
is the landable cell within `flyLandSearch` (48) blocks with the shortest walk to the goal (`landingNear`: rings
around the goal, every cell out to 8, every other beyond; the walk is the straight distance plus three times the
height difference, refined by a bounded probe plan (reach.ts `probePath`, 4000 nodes, 300 ms) for the nearest six when
the goal's chunk is loaded; for a far goal the straight distance decides). The reply says `flying 980 blocks to 23
blocks from <goal>, then walking` (the status line `..., then walking 23 blocks`). When the goal's ground is not in the
live model at the command (too far to be loaded; the world cache alone is provisional, it may predate a structure) the
goal itself is flown to and the flight looks again every 10 ticks from 160 blocks out (`retargetNear`, fly.ts): once
the chunks arrive the landable cell is chosen and the flight retargeted (`fly: landing 23 blocks from <goal> (no
landing spot on it), then walking`), also during the approach while still 15 blocks out (the planner re-plans from the
new target; a go-around turns outbound again along the open bearing, so the new approach comes in from the open side).
Loaded ground with nothing landable within `flyLandSearch` ends the search (the goal stays the target). The retarget
loop is not gated on the process token: the `flight` process holds control in the air and the `fly` process is paused
meanwhile (a loop gated on the token never ran: the flight went for the goal itself and missed after 4 go-arounds).
The rings search the inner rings first; a house's roof cells filled them before the ground cells were seen and the
walk down from the roof was unreachable, which the height rule (3 per block) now prices.

### The goal's cell

Decision 0097 addendum (Track FR2). A goal read from a body's feet (home, a player, the flee's home) is the cell the
body stands in: `feetCellOf` (commands-fly.ts) floors x, y and z, y with 0.001 added for a float read just under a
block's top. A body on a partial block stands inside that block's cell: 0.75 over the floor on an enchanting table,
0.5 on a slab, 0.9375 on a path. `Math.round` made the goal the cell over it (y 57.75 became 58): a cell no walk
reaches, so the walk in after the landing ended `unreachable` 4.7 blocks from home. `!goto home` reads the waypoint's
own cell and was right. Tests: `bot/test/unit/skills/fly-fr2.test.ts`, `bot/test/e2e/fly-home-partial.test.ts` (homes
on a table and on a slab under a roof, `!fly home` from 150 blocks).

The corridor (decision 0069 addendum, Track FR2) ends a trip whose walk leg just failed for want of a way
(`unreachable`, `no path`, `no progress`: `NO_WAY_RE`) when the next plan from that same cell starts with the same leg
(`wayKey`: the cell, the mode and the leg's standable end); it planned and walked the same 4 blocks four more times in
0.3 s. Each walk leg is a goto process of its own: a failed one waits for the trip's answer before its end is told
(`GotoProcess` `onward`, decision 0150): a step with no note when the trip went on, the trip's one note when it gave up
there. One trip leaves one note, not one a leg.

A walk line names its goal in one pair of brackets: a label that ends in its own coordinates takes the distance inside
them (`walking to home (183 57 -85, 70 blocks), not flying: ...`, `labelWith`); it said `home (183 57 -85) (70
blocks)`.

The corridor stands a body where the walk does (decision 0069 addendum, Track FR3). Its cell view (`ports.solid`) calls
any block with a collision box solid, so a partial block's cell (a slab, a carpet, an enchanting table) was no standable
cell, and the end of a walk leg on it was lifted to the cell over it (`legEnd`, `standableNear`): with the goal's cell
right, the last leg walked to the cell over the table and ended `unreachable` 4.4 blocks from home, 4 trips of 4. A cell
now counts as standable when the cell view says so or when the navigator's own rule does (`CorridorPorts.stand`, wired
to `NavGrid.stand`: a partial block in the cell is its floor, the feet inside it): `legEnd`, a flown leg's end, the
cells a sky stretch flies to and the nearest standable cell (`standableNear` takes the same rule) all ask it. A full
floor is the same cell either way. Tests: `bot/test/unit/skills/fly-fr3.test.ts` (the executor's last leg onto a 0.75
block, with and without the rule), `bot/test/e2e/fly-home-partial.test.ts` with `FR2_CORRIDOR=1` (a world cache and the
coarse layer, `flyCave` on: the trip in is the corridor's).

## Glide down (a walk with no way on)

Decision [0054](../decisions/0054-glide-down-and-ledge-takeoff.md). From a mob farm's platform high over the goal,
under the spawning box that overhangs it, the sky check refused the jump takeoff and the walk ended `no path
(exhaustive search)`; a flight that ended `roof` came down in a tree canopy and left the bot in the crawl pose. The
glide down, the ledge takeoff ("Ledge takeoff" above), the jump takeoff's simulation and the prone recovery are the
answer.

`!goto`, `!come`, waypoint walks and the process walks (`pve.walk` / `pve.come`) that end `unreachable`,
`no progress possible` or `no path` look for a glide down (`glideFallback` in chat/commands-fly.ts) when:

- `glideDown` is on, the bot is in the Overworld and not in the air, and it is not fleeing, guarding, fighting a fire,
  surfacing or holding a combat target;
- the goal is `glideDownMinDrop` (10) or more below the feet and `glideDownMinDistance` (16) or more away. This also
  applies under `flyMin`, where autoFly never asked;
- the elytra is ready (`glideKitReady`: an elytra under the wear limit, the chestplate swap). Rockets are optional.

The log line carries the walk's end and the planner's own reason (`GotoReport.why`, e.g. `no path (exhaustive search,
1832 nodes)`). The landing comes from findLanding: a dry cell with a confirmed walking path to the goal. A `fallback`
landing, or none at all, refuses the glide.

For a landing within 500 blocks (`GLIDE_SIM_RANGE`), `planGlideDown` (skills/fly/glide.ts) finds the platform's ledges
toward it (`findLedges`) and simulates the **whole flight** from each one. The simulation runs the brain on stepBody
over the live world model: unknown cells count as air, the rockets are as carried, and `cruiseY` is the landing's top
so the brain never climbs. The first ledge whose simulation lands on the landing's cells, dry and with no collision,
wins. A farther (or unloaded) goal with rockets is flown with the simulated takeoff ("The takeoff chain"). The check
simulates the brain in `auto` style whatever `flyLandStyle` says.

When no plan works, the owner hears `fly: no glide down to <goal>: <why>` and the walk's failure stands. The why is one
of `no simulated glide lands there (...)`, `beyond a glide without rockets` or `no landing near it with a walking path`.
When a plan is accepted the owner hears
`gliding down to <goal> (62 blocks, 40 down; the walk found no way; stepping off at x y z; ...)`; then comes the flight, then the walk for the rest in the same command. A goal above the bot never
glides. A glide down is tried only when the walk finds no way: when long falls make a hurting drop walkable, the walk
takes the drop (8 HP for 12 blocks) even with an elytra on.

### Prone after a glide

A glide that ends under less than 1.8 blocks of headroom (a canopy, a slab roof, a 1-high gap) leaves the body in the
crawl pose. BDS sets the `crawling` (or `swimming`) actor flag and a `boundingbox_height` of 0.6; a bot teleported into a
1-high gap gets the same pose (the e2e uses this). The InputLoop tracks the pose from the bot's own entity data:
`state.prone` is set when the bot is out of water and not gliding, and the log says `pose: prone (crawling true, ...)`
(the log line also says `prone` while gliding, since BDS gives the gliding body a 0.6 box; `state.prone` ignores it).

The planner plans a standing body and has no start node there. Two places recover:

- **`BotSkills.goto`**, after the swim-up retry. An `unreachable` goto while prone runs `recoverProne`
  (skills/fly/prone.ts):
  1. It breaks the cells a standing box would take over the prone one, leaves first. Each break must pass the
     navigator's break rules (protected blocks, containers, the base's protect radius).
  2. It waits up to 40 ticks for the server to stand the body up.
  3. It plans once more.
  4. If the bot is still boxed in (a gap under a roof all round), it plans once more with `allowBreak` for that walk.
     The log says `goto: standing but no way out of the gap; digging out`.

  The log line reads `goto: prone at x y z (no standable node); standing again after breaking oak_leaves ...`.
- **`FlyProcess.after()`**. If the bot is prone after the landing it runs the same recovery. When that fails the owner
  hears `fly: I landed somewhere I cannot stand up (...); help me out`.

There is no crawl move: a prone body that may not break what is over it stays where it is.

## Walks around a flight

### A landing where the body stands is not flown

Decision [0087](../decisions/0087-takeoff-from-a-floor-the-walk-reaches.md) decision 10. A trip that has landed near
its goal (at a cave's mouth, say) walks the rest; its re-check on the walk fires once the body is out from under a
roof, and the landing search can then find the cell the body has just landed on. The flight took off, found no landing
plan 1 block out (the brake has no room), went round and came down on the same cell (2 trips of 12 on the Realm).

`autoFly` asks every landing it would fly to (`commands-fly.ts landingHere`): within 8 blocks of the body by the plane
(`LAND_HERE_H`) and less than 12 levels above or below its feet (`LAND_HERE_DY`), the landing is where the body stands
and no flight is started, on the first decision as on the re-check. The spot is remembered as a refused takeoff (16
blocks, 5 minutes), so the re-check does not plan again there; the log says `fly: no flight to <goal>: its landing ...
is 1.4 blocks from the body by the plane and 0 by height (within 8 and 12): walking`. Why these numbers: 8 blocks walk
in about 1.4 s at the sprint against 15 to 22 s and 2 rockets for the flight; 12 levels is `LEDGE_MIN_DROP`, the least
drop the ledge takeoff and the glide down take and a fall no walk takes without hurt, so a glide down a cliff a few
blocks out by the plane stays a flight. Not done: the landing's own walk to the goal is not compared with the body's
(one more probe on every trip); a landing 9 or more blocks off that is no nearer the goal than the body is still flown.
The next section prices a landing away from the goal against that walk.

### Fly, then walk: only for the walk it saves

Decision [0076](../decisions/0076-land-by-time.md), addendum 2. A goal under a roof, in a house or under a cliff has its
landing on the nearest open ground with a walk to it, which may be most of the trip from where the body stands. A 57-block
`!goto home` (`flyMin` 50) flew 47 blocks to land 55 blocks of walk from home: about 10 s of flight and 13 s of walk
after it, against 17.5 s of walking the whole way. The trip lost time even before its flight failed.

`autoFly` (`commands-fly.ts flyThenWalk`, `landprice.ts flyThenWalkWorth`) asks every flight whose landing is not the
goal, after the landing is found:

| Price | How |
|---|---|
| the flight | `landprice.ts flightPrice`: `flightSeconds` of the distance to the landing (the cruise at 1.35 blocks a tick, 8 s for the takeoff and the touchdown) and the way down from the climb's top (next section) |
| the walk after it | the landing's own `walkS` (its probe's path, "Landing by time") |
| the walk the whole way | first the straight line at `PATH_MIN_S_PER_BLOCK`, a lower bound; when that does not settle it, a probe of the walk from the body to the goal (`WALK_ALL_PROBE_NODES` 30 000 nodes, `WALK_ALL_PROBE_MS` 1 000 ms), priced by its path; a probe that confirmed nothing (cut, no start) or found no walk within its own rules: the straight line's lower bound again (`walkAllOf`, `cut` and `nowalk`) |

The flight goes when it saves at least `FLY_SAVE_MIN_S` (10 s) and the walk after its landing is at most
`FLY_LAND_SHARE_MAX` (half) of the walk the whole way. Both rules only get easier as the whole walk gets longer, so a far
trip is proven by the straight line alone and only a short one costs the probe. Refused, the spot counts as a refused
takeoff (16 blocks, 5 minutes) and the trip walks, saying once `walking to <goal> (57 blocks), not flying: a flight would
save no time (the landing would leave 22 blocks to walk)` (`flyThenWalkWhy`: the goal is named once, by the trip; the
22 is the walk from the landing, not its straight distance); the log has both prices (`walking the whole way 13.9 s by
its path; flying 9.0 s, then walking 5.5 s: saves -0.6 s ...: walking`). A goal that is landed on (no walk after it) is not asked,
except under Slow Falling (next section): `flyMin` is the owner's rule for those. `!fly` is not asked either: the owner
asked for the flight.

A probe that found no walk is no proof that there is none (Track FR3). The probe plans with no breaking, no placing, no
long fall and no sprint, within its own budget, so `none` says only that its rules found no way; the walker, with its
full rules, may. The Realm: a 67-block `!goto home` flew because the probe said no walk (`saves inf s`), and took 51 s
against 30 to 40 s on foot. Such a walk is priced at the straight line's lower bound (`nowalk`: `at least, by the
straight line (the probe found no walk within its own rules)`), like a cut probe.

Measured on a flat test server (`test/e2e/fly-gain.test.ts`): a goal under a stone roof 22 blocks each way, the start 57
blocks out. The base source flew 34 blocks to land 22 blocks from the goal and walked: 13.5 to 13.7 s (3 runs). Now it
walks: 11.3 to 11.4 s (5 runs; `walking the whole way 13.9 s by its path; flying 9.0 s, then walking 5.5 s`).

### Fly, then walk: the flight's own price

Decision [0076](../decisions/0076-land-by-time.md), addendum 3. On real ground the first prices were wrong on both sides.
Three of four 52- to 70-block trips to a goal under a roof flew and were no faster than walking (39.5 s flown against
30.7 s walked, 31.0 against 29.1, and one that came down at once). The walk the whole way had been priced 38 to 47 s
"unconfirmed": the landings' probe (6 000 nodes) was cut on walks the navigator planned in 9 674 to 16 629 nodes, and an
unconfirmed walk is priced at 1.5 times its blocks plus 15 s, so the 15 s alone cleared the 10 s rule. The flight had
been priced 11 s and took 17 and 26 s. Three rules now:

- **An unknown walk does not make a flight look good.** The probe of the walk the whole way has its own budget, 30 000
  nodes and 1 000 ms (sliced on the main thread like every probe). A probe that confirms nothing leaves the walk at its
  lower bound, the straight line at the path's fastest pace. The landing search keeps its unconfirmed price for a
  landing's own walk: there the uncertainty also falls on the flight's side.
- **The flight pays for its way down where it comes straight down** (`flightPrice`). Only a landing with a rim is
  asked: with `flyWayDown` on, something within 14 blocks of it stands more than the spiral's clearance over its floor
  (`plan.ts landingRim`, the brain's own rule), and the flight comes in over that and down by the brake over the
  landing's centre. A landing with no rim is approached along the ground, gliding down on the way in, and costs
  `flightSeconds` as before. A landing with a rim farther than `CLIMB_HANDOVER` (the approach distance and 6, 62
  blocks) gets the climb: the first rocket is fired whole at the climb pitch (`brain.ts climb`). The top is the
  cruise, or the takeoff (after a vertical takeoff's rise) plus that rocket's rise (`burn.ts wholeGain` of the rockets at
  hand: 31 plain, 42 crafted), whichever is higher. The glide loses `GLIDE_RATIO` blocks of height a block after the
  climb's run (`CLIMB_RUN` a block of height). What is left above the approach's height over the landing, less the
  `WAY_DOWN_FREE` (20) blocks `flightSeconds` already holds, comes down at `WAY_DOWN_SINK` (0.15 a tick) on top of
  `flightSeconds`. A landing within the handover gets no climb (the approach
  takes over at once) and costs `flightSeconds` alone. A long trip glides the height away and costs about the same as
  before.
- **A takeoff that heads away is not taken for it.** A jump takeoff whose run towards the landing is blocked turns to the
  first clear heading, up to 180 degrees round (`plan.ts takeoffSky`). More than `TAKEOFF_TURN_MAX` (90) degrees off the
  landing's bearing, the trip walks (`takeoffTurn`) and says `the only clear takeoff here heads away from it`. A ledge,
  a vertical or a route takeoff is not asked: it turns once it is clear of what stands round it.

The Realm's numbers through the new prices (`test/unit/skills/fly-then-walk-f24.test.ts`):

| Trip | Walk the whole way | Flight | Decision |
|---|---|---|---|
| north, 70 straight, landing 81 out, a vertical takeoff 6 up | 17.3 s at least (the probe cut) | 17.7 s (6.7 s of it the way down) and 12.1 s of walk | walk (flown 39.5 s, walked 30.7 s) |
| south, 70 straight, landing 71 out | 17.3 s at least | 16.4 s and 13.3 s | walk (flown 31.0 s, walked 29.1 s) |
| east, 52 straight, the jump heading 143 degrees off | (not probed) | - | walk |
| west, 68 straight | 17.7 s by its path | about 10 s and 12.1 s | walk, as before |

The way down's price against the flights flown: 17.7 s for 26.4 s (528 ticks, 451 of them braking) and 16.4 s for 17.0 s
(341 ticks, 287 braking). Both climbed to about y 118 on one crafted rocket over a floor at 64 (cruises of 89 and 82),
and both landings had a rim (10 and 12 over the floor: the log's `what stands within 14 blocks of the landing reaches`).
The walk's lower bound alone already decides both (17.3 s against 23 s and more of flight and walk): the way down's
price is for trips where the walk is longer.

`WAY_DOWN_FREE` comes from the flat test server (`test/e2e/fly-gain.test.ts`, crafted rockets, 3 runs a row; a goal
under a stone roof 12 blocks each way, the start 80 blocks out, a wall 5 high across the straight line, so the walk goes
round its end: 21.7 to 22.2 s; the landing about 70 blocks out and 9 to 12 blocks of walk from the goal):

| Case | Base source (d3b30fb0) | The price without the rim rule or `WAY_DOWN_FREE` | Now |
|---|---|---|---|
| `open`: roof 3 over the floor, `flyWayDown` off | flew, 13.0 to 14.3 s | walked, 22.3 s (priced 20.2 s of flight: 7 s lost) | flew, 12.4 to 14.5 s (walk alone 22.1 to 22.2 s) |
| `realm`: roof 10 over the floor, `flyWayDown` on | - | - | flew, 13.2 to 16.1 s (walk alone 21.7 to 22.1 s); in over a rim 11 over the floor, 25 to 35 over it at the top, 91 to 144 ticks braking |

A flight with a rim on flat ground comes in at 15 to 25 blocks over the approach's height and lands inside
`flightSeconds` (152 to 208 ticks for 70 blocks against 11 s): those first 20 blocks are not charged again. In the
`realm` case the decision did not see the rim yet (some columns round the landing not known from 80 blocks out: priced
without the way down, as the brain flies until it knows them); with the rim, the price would have been 14.4 s and the
trip would still fly (the unit case of it).

#### Under Slow Falling

Track FR3. Slow Falling makes the glide's gravity 0.01 instead of 0.08 (`physics.ts EFFECTS.slowFallGravity`), and
no pitch the descent and the brake fly makes up for it: from the top of the climb to the touchdown the body sinks about
`SLOW_FALL_SINK` (0.03 blocks a tick; offline on the brain and `stepBody`, 70 to 250 blocks, the top 22 to 55 over the
floor: 0.029 to 0.033, against 0.16 to 0.27 without it). A flight of 80 to 180 blocks that climbs 60 to 80 over its
landing then takes most of a minute, landing or no rim. The Realm, check round 8: every short trip home was flown under a
Slow Falling of 60 s that the check gave the bot (for its drops after a teleport) 13 to 18 s before the takeoff, and took
50 to 62 s against a price of 14 to 18 s; the model held the server's height to the touchdown (no correction on the way
down), so the slow way down was the effect's, not a fault of the descent.

`flightPrice` takes the seconds the effect still lasts (`FlightShape.slowS`, from the input loop's effect tracker:
`EffectTracker.ticksLeft`; `Infinity` for an effect with no end known): `SLOW_FALL_TOP_S` (2.5 s) to the climb's top,
then the height from the top to the landing's floor at `SLOW_FALL_SINK` while the effect lasts and at `WAY_DOWN_SINK`
after it (`slowFallSeconds`), when that is longer than the price without it. Under the effect a landing on the goal is
asked too (with no walk after it), and a refusal says `a flight would save no time (under Slow Falling its way down is
slow)`. `!fly` still flies and its line says the time with the effect (`flying to home (172 blocks, about 58 s under Slow
Falling; ...)`). Through the price, round 8's trips: `!goto home` from 79 blocks (the top at y 125 over a floor at 57,
45 s of the effect left) is priced 59 s and 13 s of walk after it, flown in 51 s; it walks now (30 to 40 s on foot). `!fly home` from 172
is said about 63 s, flown in 50 to 62 s. A faster way down under the effect (a steeper dive to lose the height) would
change the descent: not done, the owner's choice; without the effect nothing changes.

A trip's flight that ends where the trip walks on (`landed_off`, `roof`, `no_landing`, `no_glide`, a closed sky, the
health; `tasks/process/fly.ts walksOnAfter`) is one step of the trip (`flyResult`: failed, `step`, `onward`). Its job
event says `...; the trip walked on`, makes no away note and is not counted as a failed job; the trip's own end (the
walk's) is the one that notifies. A worn elytra still ends with its own line, and a corridor's flights and the elytra
flee are not trips of this kind.

### The walk after a landing takes the probe's way

Decision [0088](../decisions/0088-a-walk-keeps-to-its-way.md); the navigator's side is in docs/pathfinding.md "A walk
keeps to its way". The landing search prices each candidate landing by the probe of its walk to the goal
(docs/dev/flight-landing.md "The walk priced by its path"). That probe has found the whole walk, and the trip
used to throw it away and plan the walk again.

How the way is handed over:

- Every path a probe finds is kept with its goal and the time it was found (`commands-fly.ts landingFor`, the probe's
  `onPath`; the newest `FOUND_WAYS_KEPT` 32).
- When the trip's walk to the goal starts (the `pve.walk` wrapper's `plain`) from where one of those paths starts, it is
  handed to the goto as `GotoOptions.way`. That needs the same goal, a path found within the last 10 minutes
  (`FOUND_WAY_MS` 600000), and its first node within 1 block by the plane and 0.6 by height of the feet.
- The log says `walk: from the landing cell along the landing probe's way (N nodes, B blocks)`, then the navigator's
  `goto: walking the handed way from node 0 of n`.
- The navigator walks the way and keeps it unless its own search finds a way clearly shorter (20 % and 8 blocks). After
  a fight it goes on along it. A walk from anywhere else plans as before.

Why: with hostiles round the way, the walk's own first search ran out of its budget. Its partial plans then went down
side passages and came back (in a cave, offline, two zombies on the way: 2.3 times the probe's blocks on two goals and
36 turns back in 20 walks). With the way handed: 1.007 to 1.018 of the probe's blocks, and no turn back. How long the
walk takes on the five goals, against the walk's own plan: the same, or 0.5 to 5.3 s longer, with nothing in the way;
44 to 48 s shorter in the walks where hostiles sent it down a side passage (one goal in every run, another in 2 of 10).
Decision 0088 "Measured" has the tables.

### Flight re-check on long walks

A `!goto` / `!come` that walks (the kit not ready, too few rockets, no site worth it) is watched once a second
(`sites.ts RecheckState`). It looks for a takeoff again in three cases:

- every `flyRecheckBlocks` (24) blocks walked;
- when the kit becomes ready (rockets picked up);
- when the body comes out from under a roof.

Limits:

- **Cheap gates first:** autoFly on, the walk process in control (not flee, guard or a fight), no combat target, the
  goal still over `flyMin`.
- **Rate:** at most one takeoff + landing search per 20 s, and none within 16 blocks of a refused takeoff for 5 min.
- The re-check covers `!goto` and `!come`, not `follow`. The takeoff-site search runs only when the takeoff here is
  refused, not for every walk over `flyMin`. The walk-out legs (the fallback) still stop and start every
  `flyRetryBlocks`.

A chance found: the walk is stopped at a safe spot (standing, dry, |vy| ≤ 0.1, not a ladder, vine or scaffolding; up to
3 s more of walking to find one). The takeoff is checked again from there and the flight goes. The log says
`fly: the walk to X stopped at x y z for a flight (the flight kit is ready)`.

## A new trip in the air

A `!goto`, `!come` or `!fly` sent while a flight is in the air takes that flight over instead of landing first
(`takeOver`, commands-fly.ts; `FlyProcess.adopt` / `handOver`, tasks/process/fly.ts):

- the landing for the new goal is found as for any flight (`findLanding`: the goal when it is landable, else a confirmed
  cell near it, held high while its ground is not loaded), and the flight is retargeted to it there
  (`FlightController.retarget`); the cruise height is raised when the new trip needs more (never lowered; the cruise's
  rockets cover the distance). The bot says `flying on to <goal> (N blocks)`.
- the trip that started the flight ends `replaced` without a landing, and its walk after the landing never runs.
  Before this, the old flight landed where it was going and its walk then replaced the new one, so the bot ended up
  where it was first sent.
- the new trip does the ground work after the landing (chestplate, refill) and the walk for the rest.
- the brain refuses a retarget once the approach is within 15 blocks of the touchdown, or while it lands: the flight
  then lands where it was going (`fly: too close to the landing to turn now; landing first, then going to <goal>`) and
  the trip starts again from the ground, flying again when it is worth it.
- `!fly` in the air skips the kit check (a glide with no rockets left can still turn), `!fly stop`, `!land` and `!stop`
  land as before.

## The trips home fly too

The trips home the bot makes on its own walked the whole way while `!goto` and `!come` flew. `pve.returnHome` is
wrapped like `pve.walk` (commands-fly.ts): the dawn return, the respawn return, the walk home after a guard fight, a
food job or branch mining go through the same decision (`autoFly`: over `flyMin`, the kit ready, open sky, a landing
near home), and fly as the **home return**: the FlyProcess is named `home`, kind `auto`, `PRIORITY.home` (20), so
`!stop`, a death and a new command drop it exactly as they drop the walk home (in the air the flight lands; with the
mid-air takeover a new command takes the flight over instead). After the landing the rest is the plain walk home.
`ifIdle` returns keep their rule (`busy` while a command runs, checked again after the landing search). Under a roof,
without the kit or for a short trip it walks as before.

Still walking: the night shelter and the bed (the night process, priority 80, holds control: a flight there would need
its own path inside it), and the walks inside a job (the cook step, herd marks, the breeding pen, remembered forests,
the stash chest, `!bring`): a flight there would have to run inside the job's own process rather than as a process of
its own.

## A flight from the box alone

`!fly` with no loose rockets and the fireworks box carried used to walk the whole way instead of flying, with a line
that blamed the terrain (`no clear climb from here ...`): the command decided the takeoff before the refill that would
have given it rockets. The takeoff, the vertical takeoff, the route takeoff, the site search, the hop and the exit
piece were all given `rocketsHotbar || rockets` of the kit as it was before the flight: 0, and the refill is the
FlyProcess's first step (`prepare`), after the command has chosen how to take off. `!goto` and `!come` over `flyMin`
decided the same way. No setting: the fix changes what the command decides on the ground and what it says, nothing in
the air. The kit itself (the box, the refill from it, the supply lines) is in [flight-kit.md](flight-kit.md).

The rules (`fly/kit.ts rocketsForFlight`, `commands-fly.ts`, `tasks/process/fly.ts`, `fly/kitops.ts`):

- The rockets a takeoff, a hop, an exit piece, a site search or a route is simulated with are the loose ones when there
  are any, else what the refill before the takeoff gives: up to a stack from the fireworks box, else from the other
  carried boxes. With loose rockets nothing changes: a flight is decided on no more rockets than it will have, which
  only makes the check stricter, and the flights with loose rockets send the same packets as before. The glide down
  keeps the loose count (it refills nothing).
- With nothing loose the refill runs whatever `fireworksMin` says (the flight was decided on the box's rockets).
- The refill takes only the rockets that leave a slot for the box to come back into (`refillRoom`: the room on the
  rocket stacks and a stack for each free slot other than the box's own), and none when nothing fits. With every other
  slot full the rockets went into the slot the box had left and the box stayed on the ground.
- With nothing loose and a refill that cannot be made where the body stands (`refillCheck`: no box, an empty box, no
  free cell with a solid floor beside the body, no slot as above), `!fly` answers with the reason at once instead of
  `flying to ...`; `!goto` and `!come` walk, as for a kit that is not ready, with the reason in the log only.
- A refill that leaves the hotbar without a rocket ends the flight with one line that names the refill's reason and
  what the owner can do: `fly: no rockets at hand and the refill from the fireworks box failed (no free cell next to me
  for the box); stand where the box can be set down beside me (a free cell with a solid floor), or give me loose
  rockets`; for a full inventory `...; make room (one free slot besides the box), or give me loose rockets`.
- A box the refill did not carry again ends the flight, rockets or not, with where it is: `fly: the fireworks box is
  still standing at X Y Z (break: ...); break it and give it back to me, or !fly again next to it`, or `fly: the
  fireworks box lies on the ground near X Y Z (...); walk me over it (!goto X Y Z) or give it back to me`. The same line
  is said after a landing's refill.
- A pre-emption after the box went down does not return before the break: the box is not opened, and is broken and
  picked up as after any other refill.
- A takeoff decided on the box's 64 that then gets fewer from a partial refill (a `take` refused half-way) flies on
  what it has; the takeoff's own simulation uses at most the first few rockets.

Every kit step waits a bounded number of ticks: the place, the open (40), each take (`Containers.move`, 3 s), the close
(20), the break, the pickup (100 at 4 blocks, then 100 at 6), the elytra (`StackRequests.send`, 40; the screen 20), the
rocket moves (3 s each). None waits on a packet with no end; a lost connection stops the ticks, which is the
reconnect's business, not the kit's. A rocket the bot has just crafted has no wire item with its NBT until the server
sends the slot, so its first use is turned down once (`fly-truth.ts craftRockets` uses one on the ground for that
reason); the crafter now writes the recipe output's NBT onto the slot (docs/dev/flight-kit.md "Rockets on hand"). The corridor's
windows under a roof refill from the box too (decision 0042, the corridor-window addendum).

## Settings

Every flight setting (`bot/src/config/settings.ts`, the flight group of `!help`). The kit's own settings
(`fireworksKeep`, `autoRockets`, `elytraSpare`, `autoElytra`, `autoRepair`) are in [flight-kit.md](flight-kit.md).

**Automatic flight and the trip**

| Key | Default | What |
|---|---|---|
| `autoFly` | on | `!come` / `!goto` (and the trips home) fly instead of walking over `flyMin` blocks when the kit is ready (elytra, rockets or the fireworks box) (`flying (420 blocks; walking would be ~1 min)`); the Nether only under a clear ceiling along the line (the ceiling check sees only loaded columns and walks when more than an eighth are unknown) |
| `flyMin` | 200 | the distance from which they fly (min 20, max 5000) |
| `fireworksMin` | 16 | the refill from the box before a flight and after a landing, and the low-supply line; never a flight threshold: an automatic flight goes when its rockets cover the way (docs/dev/flight-kit.md "Rockets by need") |
| `flyRecheckBlocks` | 24 | a walk that did not fly looks for a takeoff again every this many blocks (and when the kit becomes ready, and out from under a roof) |
| `flyPreferRatio` | 1.5 | walk to a takeoff site and fly when the whole walk would take this many times longer |

**Takeoff**

| Key | Default | What |
|---|---|---|
| `flyTakeoffRun` | 12 | the sky over the start and over this many blocks along the takeoff heading must be free up to the cruise height (an unknown cell counts as a roof), else `!fly` refuses and goto / come walk to open sky first |
| `flyRetryBlocks` | 32 | goto / come that walk because the sky is closed try the takeoff again every this many blocks |
| `flyLedgeTakeoff` | on | step off a platform edge to take off when the jump takeoff is refused (a roof, an overhang, no run) or the start is a small platform; the ledge is simulated first |
| `flyVerticalTakeoff` | on | go straight up the open column over the bot when the jump takeoff is refused on every heading (trees, walls, a shaft), then climb from above; simulated first ("Vertical takeoff") |
| `flySiteSearch` | 48 | the radius of the takeoff-site search when the takeoff here is refused (0 = off: the walk-out legs) |
| `glideDown` | on | a goto / come that ends with no way on to a goal far below glides down with the elytra when a simulated glide from a ledge lands near it (rockets optional), then walks |
| `glideDownMinDrop` | 10 | the goal at least this far below the feet |
| `glideDownMinDistance` | 16 | the goal at least this far away horizontally |

**Cruise and descent**

| Key | Default | What |
|---|---|---|
| `flyClearance` | 12 | the cruise clears every known column under the straight line by this |
| `flyCruise` | 25 | no longer used (the cruise height is what the glide down needs, capped by `flyMaxClimb`; the old cap of 25 above the ends made every long flight cruise low and boost level every 100 blocks); kept so older settings files load |
| `flyMaxClimb` | 120 | the climb never goes higher than this above the start; a longer glide is topped up on the way (31 blocks of height, 310 of glide, a rocket) |
| `flyMargin` | 15 | the cruise fires only when the glide ahead would reach the approach entry with less than this to spare (less for short glides: `distance / 30 − 5`, none under 150 blocks) |
| `flyHighCruise` | auto | `always` cruises at y 328 or higher (over everything), `off` never, `auto` only for trips of 1500+ blocks over unknown terrain whose glide needs nearly that height anyway |
| `flyDescent` | auto | `dive` / `auto` dive steeply to the approach when the simulated profile is clear (else the circle; auto from 24 over the approach, dive from 16), `spiral` always circles |
| `flyKitBurn` | on (Track FR5) | the flight in the open (the climb, the cruise's top-ups, the route planner's landings and takeoffs, a corridor's windows, every takeoff's proof) plans with the burn of the rockets in the hotbar (a crafted rocket: 19 to 31 ticks) instead of the plain rocket's 9 to 21: a burning rocket is flown to the height it was fired for and no higher, a top-up buys what the flight can use, the plans branch at the kit's burns. With plain rockets it changes nothing. Off: every flight plans on the plain burn, as before decision 0083 ("The open-air flight on the burn of the rockets at hand") |

**Landing**

| Key | Default | What |
|---|---|---|
| `flyGoArounds` | 4 | approaches flown again after a miss (one rocket each), then the nearest safe ground |
| `flyLandSearch` | 48 | goto / come land on the nearest landable cell within this many blocks of the goal and walk the rest (the radius of the confirmed-path search) |
| `flyLandProbes` | 16 | probe plans (6000 nodes, 400 ms each, 6 s in all) tried from landing cells before the dry-ground fallback |
| `flyHoldS` | 30 | seconds of holding over a goal whose ground is not loaded (or not confirmed) before landing on the nearest dry ground |
| `flyHeadroom` | 4 | the least free height over the feet of a landing cell under a roof (min 3) |
| `flyOverhangDepth` | 10 | the deepest landing under a roof (0 = never under a roof) |
| `flySneakLand` | on | sneak through the touchdown and the settle (the slide stops at edges) |
| `flyLandStyle` | auto | `flare` lands with the flare only, `brake` with the brake / elevator landing only, `auto` flies the flare and takes the brake for a precision goal (a pillar top, a shaft floor, a cell under a low roof) or when the flare's plans keep missing ("Manoeuvres") |
| `flyLandOver` | on | a descent circle is flown no lower than 3 over the highest column under it; a landing whose circle has roofs, trees or higher ground under it is then flown in over them by the brake and straight down by the elevator; the nearest safe ground of a forced or a priced landing is never a fence, a wall or a pane, nor a roof or a wall's top with a floor beside it. `off`: the circle down to 6 over the landing whatever stands there and the ground rules as before (docs/dev/flight-landing.md "Coming down on the chosen landing") |
| `flyWayDown` | off | a landing lies under the open sky (a floor under a roof is no landing however high the roof: a cavern's floor with 21 blocks of room was one) and has a simulated way down; a goal under a roof is searched out to where its walk comes out under the sky, however far; a landing with something standing within 14 blocks of it (more than 2 and at most 48 over its floor) is flown in over that by the brake and straight down by the elevator from the start, and a missed approach whose plan met a wall gets the same before it goes round. `off`: the search and every flight as before. On the Realm it is on: 15 of 15 flights to goals under a mountain on their landing (docs/dev/flight-landing.md "The way down to the landing") |
| `flyLandMobs` | off | the landing looks at hostile mobs: no landing cell within 12 blocks of a creeper, cells near other hostiles cost seconds (a zombie on the cell 6 s, an archer within 8 4 s), the chosen cell is asked again every 10 ticks of the flight, a creeper that is or will be within its blast range (7) of the touchdown moves the landing and the body goes round to it, and the reflex strikes what is in reach while the body sinks in the elevator. With nothing hostile known near the landing every flight is what it is with it off (docs/dev/flight-landing.md "Hostile mobs at the landing") |

**Routes and caves**

| Key | Default | What |
|---|---|---|
| `flyRoute` | auto | the route planner lands an exact goal the brake refuses (a slot 2 high, a hole, a 1 x 1 shaft, a pocket) and takes off where the ledge, the jump and the vertical takeoff are all refused; `off` keeps the flare / brake search and the takeoff chain without it (docs/dev/flight-routes.md "Route landings and takeoffs") |
| `flyCorridor` | auto | an `!fly <x y z>` farther than 96 blocks to a covered goal (a cave, a chamber: no open sky over it) follows the coarse layer's corridor when there is one: the cruise to a mouth or a shaft, the bores flown where they are 3 high, the rest walked (docs/dev/flight-routes.md "Corridor flight"); `off` flies the cruise only |
| `flyCave` | off | powered flight underground (a corridor's cave stretches, `!fly via` / `!fly route`) in the cave style: every window proven before its takeoff, a stop and a sink when the plan runs out; `off` walks underground. It killed the bot once: `on` only after it has passed the cave benchmark (docs/dev/flight-caves.md "Cave flight") |
| `flyCaveExit` | off | with `flyCave` on, a takeoff from under a roof with no recording that proves clear flies out along a line drawn from the cave's own air to the open sky (the flood under the roof, the line a body can fly, the whole takeoff simulated at every burn before it is taken) instead of walking out (docs/dev/flight-lines.md "The drawn way out") |
| `flyLearned` | off | with `flyCave` on, a takeoff from under a roof flies out along a path recorded with `!learn` that left the ground within 4 blocks of where the bot stands and comes out under open sky, when the whole takeoff simulated at five burns clears; no such path, or none that clears: the takeoff as without it (docs/dev/flight-cave-learning.md "Flying out along a learned line") |
| `flyLearnedEntry` | off | with `flyCave` on, a flight to a goal under a roof ends along a path recorded with `!learn` that came in from open sky and stood again by the goal, when its simulation from every state the hand-over allows clears (docs/dev/flight-cave-learning.md "Flying in along a learned line") |
| `flyCaveEntry` | off | with `flyCave` on, a flight to a goal under a roof with no recorded path ends along a line drawn through the cave from open sky down to the goal, when its simulation from every state the hand-over allows clears |
| `flyCaveHop` | off | with `flyCave` on, a trip between two places under one roof is flown along a line drawn through the cave without leaving it, when its simulation at every burn stands by the goal |
| `flyCaveWindows` | off | with `flyCave on` and the route planner, a walk from a landing along the landing probe's way proves windows under the roof a few seconds ahead of the body while it walks and flies one where its proof keeps the passage's margin all the way and lands with its burn out, and its flight saves at least 4 s and 35 % of the walk; a window takes off and lands in the passage's middle, ends before a bend of more than 60 degrees and before head room under 3; the walk then goes on along its way. `off`: the walk as before (docs/dev/flight-routes.md "Windows beside the walk") |

## Processes

`flight` (auto, priority 101) wants control from the takeoff until the body stands: flee (100), defend, the night
retreat and every command wait for the landing. `fly` (user, 40) does the ground work and is cancelled and resumed like
any command; `!stop` stops it and the whole trip (the flight still lands, then the chestplate goes back on: tasks/process/fly.ts
`chestBack`, unless a newer flight wears the elytra; decision 0012 "a stop stops the whole trip"), `!fly stop` the
same; `!land` lands and lets the trip finish. `!come` and `!goto` wrap `pve.come` / `pve.walk`: a flight to the target block (half 1 for a
block, 2 for a player or home) or to the nearest landable cell near it, then the walk for the rest; under a roof the
walk comes first ("Takeoff and roofs"). The trips home are the FlyProcess named `home` ("The trips home fly too").

A stop landing (`!fly stop`, `!land`) from a platform flight's cruise takes 11 to 14 s (the physics: a zero-damage
descent sinks at most 0.2 blocks a tick); from a ground flight's cruise about 7 s. The cruise of a long flight is
higher (what the glide needs, up to `flyMaxClimb`), so a stop early in such a flight comes down from higher: the circle
sinks 0.15 to 0.2 a tick (100 blocks = 25 to 33 s). Measured times: decision 0042 "Measured".

## The flight envelope

What the server does for the manoeuvres, measured tick by tick against the model:
[../flight-envelope.md](../flight-envelope.md) (decision [0056](../decisions/0056-flight-envelope.md)). In short:

- Yaw snaps of any size, the 180 brake (stops in 8 to 10 ticks over 5 blocks), the hover (the look flipped every tick:
  within 0.02 of the spot, sinking 0.15), walls, ceilings, a 1 x 1 hole and the start at pitch -90 / +90 all match the
  model with no correction. The vertical takeoff is measured: a rocket straight up climbs 31 to 40 blocks in 41 ticks,
  no drift.
- A rocket boosts 9 to 21 ticks; the input loop boosts until its removal (at most 22) and `state.boostTicks` is the
  expected ticks left. A second rocket extends the boost and pushes no harder. A slot switch does not cut it; offhand
  rockets do nothing.
- Wall damage is 10 x the horizontal speed lost minus 3 (`wallImpactDamage`); the fall distance while gliding restarts
  on every tick with the sink under 0.5 (`glideFallStep`), so a level touchdown is free.
- A glide request on the first airborne tick of a jump is refused (from the second it is taken, also from a standing
  jump while it rises); the loop holds such a request one input, and takes a request the server never confirmed back
  after 10 inputs and asks again. A rocket works from the input after the glide's first (the loop boosts nothing
  before). Under a 2-high ceiling no jump glides (2 airborne inputs).
- Slime, powder snow, cobweb, honey, scaffolding, ladders and vines are not in the glide model (a ladder or vine ends
  the glide and catches the body with no damage).
- Sneak held while gliding neither ends nor changes a glide on BDS 1.26.60 strict movement (the model, gliding branch
  first, agrees), and the server applies the sneak edge rule to the slide after a glide (decision 0047 "Measured").

The harness (`bot/test/e2e/fly-envelope-harness.ts`) flies a scripted per-tick control on bds-fly and compares each
tick with the model: the place to measure a new manoeuvre before a planner relies on it.

## Limits

- The End: a glide there is never started (the void rule of docs/nether.md); the planner has no "void below" notion
  beyond the ground height of the target.
- Riding the wind, weather: no model; the server's movement has none either.
- A wall right in the straight line is avoided by a go-around, never by a lateral dodge; a go-around costs about 150
  ticks and sometimes a rocket.
- The sky check sees only the world model (loaded cells, unknown = roof): on a server with a short view distance a far
  cruise height may be above the loaded subchunks and refuse a takeoff in the open; `flyTakeoffRun` and the message
  say where.
- A column that stays unknown until the body reaches it (a server that never sends the chunk) is assumed only 24
  blocks over the highest known top; a taller mountain there is met by `steerClear` and logged as a held / contact
  note.
- The elytra is mended by the mending chore or renewed at an anvil ([flight-kit.md](flight-kit.md)); a worn one is
  refused before the flight.

The open points of each part are in its decision: 0042 (the flight, the economy, the box alone), 0047 (the landing
search), 0054 (glide down, prone), 0055 (terrain, dive, sites), 0057 (manoeuvres), 0058 (the route planner), 0064
(route landings and takeoffs), 0067 (the obstacle course), 0083 (the burn of the rockets at hand).

## Tests

| Test | What |
|---|---|
| `bot/test/unit/skills/fly.test.ts` | the geometry, the planner, whole trips on `stepBody` (the economy, the tree, the roof, the walled platform), the kit rules, the supply lines |
| `bot/test/e2e/fly-truth.ts`, `fly-glide.test.ts`, `fly-land.test.ts`, `fly-kit.test.ts` | the e2e suites on bds-fly: the 100-block glide, the platform landings, the kit (`fly-truth.ts` `FLY_KIT_BURN=0` turns `flyKitBurn` off for every flight suite) |
| `bot/test/e2e/fly-envelope*.ts`, `bot/test/unit/skills/flight-envelope.test.ts` | the flight-envelope harness and its cases, the model changes it led to ([../flight-envelope.md](../flight-envelope.md)) |
| `bot/test/e2e/fly-economy.test.ts`, `fly-roof.test.ts`, `fly-descent.test.ts`, `fly-walk.test.ts` | the rocket economy of 300 / 600 / 1200-block flights (`FLY_ECON_BASELINE=1` measures the code before the economy), the room and the tree, the 10 + 10 descents, fly then walk (the pit, the house) |
| `bot/test/unit/skills/fly-landing.test.ts`, `surface.test.ts`; `bot/test/e2e/fly-overhang.test.ts` | the farm replica on the model, the big roof, the sea, the hold; the swim up and drowning; the e2e farm / roof / water / seabed / sneak cases (`FLY_BF_TRAPDOOR=0` gives a bare hole over the ladder) |
| `bot/test/unit/skills/fly-glide.test.ts`; `bot/test/e2e/fly-glide-down.test.ts` | the ledges, the glide down from a pillar / a cliff, the glide that cannot reach, the farm overhang takeoff, the canopy, the prone cells; the e2e pillar / ledge / noreach / farm / prone cases |
| `bot/test/unit/skills/fly-vertical.test.ts` | the vertical takeoff in a forest clearing and a shaft |
| `bot/test/unit/skills/open-sky-exit.test.ts` | the nearest open sky by walking |
| `bot/test/unit/skills/fly-terrain.test.ts`, `fly-trip.ts`; `bot/test/e2e/fly-terrain.test.ts` | the floor, the ridges / tower / unknown / cache-only trips, the dive against the circle, the site ranking and the re-check; the e2e wall / tower / ridge / dive / site / nosite / recheck cases |
| `bot/test/unit/skills/fly-floors.test.ts`, `floor-building.ts`; `bot/test/e2e/fly-floors.test.ts`; `bot/scripts/floor-search-bench.ts` | the floor the walk reaches: the made-up building offline, on the server and in the bench |
| `bot/test/unit/skills/fly-maneuvers.test.ts`, `fly-maneuvers-route.test.ts`, `fly-brake.test.ts`, `fly-worlds.ts`; `bot/test/e2e/fly-maneuver.test.ts` | every manoeuvre on stepBody against the model; the route edges flown as the route planner flies them; the brake family, the precision goals, the pillar / shaft / roof / wall / farm trips, the go-around shortening, the flare regression; the e2e pillar / roof3 / roof4 / shaft2 / shaft1 / wall / farm cases |
| `bot/test/unit/skills/fly-kit-burn.test.ts` | the setting is off by default and in the flight group; what the open-air flight is told (nothing with the setting off, nothing with plain rockets, the hotbar's range with crafted or mixed ones); what a rocket buys by its burn (the 15-tick table, the kit's, the pitch for a gain); the kit in a state (a rocket's range, the branches' burns, the robust check's range, with none 9 to 21); the tracker's states and belief; whole flights with crafted burns on flat ground (told: the top within 16 of the cruise height in 8 of 8 and on no more rockets; untold over 25 in at least one); a hill across the way (no more rockets told); a target moved up in flight (told, the tops within 10 of each other); a takeoff's simulation flies the burn it is told and a searched way out is proven at 25, 19, 31, 22, 28 |
| `bot/test/e2e/fly-open.test.ts` | the open-air flight on the server with plain and crafted rockets (`FLY_ROCKETS=crafted`: rockets crafted by the bot; `FLY_KIT_BURN=0`: the setting off); `fly-route.test.ts` takes `FLY_ROCKETS=crafted` too |
| `bot/test/unit/skills/fly-box-only.test.ts`; `bot/test/e2e/fly-box-only.test.ts` | `rocketsForFlight` for loose, boxed and other-box kits; the jump takeoff on the flat falling short with 0 rockets and clearing with the box's 64; a source guard that no takeoff, hop, exit piece or site search in `commands-fly.ts` is given the loose count; the refill's end lines; `refillRoom` and `refillCheck` (a full inventory and a 1 x 1 column top refused before anything is placed, one free slot enough); the refill picking the box up after a pre-emption, a failed break and a missed pickup said as such; `FlyProcess.prepare` ending with the refill's line, refusing to leave a box behind, and refilling with nothing loose at `fireworksMin` 0; the e2e's twelve box cases |

| `bot/test/unit/skills/fly-course.test.ts`; `bot/test/e2e/fly-course.test.ts` | the obstacle courses offline and on the server |
| `bot/test/unit/skills/fly-route.test.ts`; `bot/test/e2e/fly-route.test.ts` | the sweep, the primitives against stepBody, the search, the tracker, the worker, the benchmark set; the e2e tunnels on bds-fly3 |
| `bot/test/unit/skills/fly-route-landing.test.ts`; `bot/test/e2e/fly-route-land.test.ts` | the goals with cells, the hint and the weight, the plans and the tracker flights on every case, findLanding with the route, whole trips with the hand-over, the takeoffs; the e2e stacks / holes / shaft / room / pocket on bds-fly3 |
| `bot/test/unit/skills/fly-corridor.test.ts`, `fly-corridor-world.ts`; `bot/test/e2e/fly-corridor.test.ts` | the costs, the stretches and windows, the chain flown on stepBody, the executor over stub corridors and over the coarse layer's own; the e2e mouth / shaft / blocked / layer / layershaft cases on bds-fly3 |

The cave and line tests are listed in their guides.
