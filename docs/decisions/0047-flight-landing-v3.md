# 0047: Flight landing v3: land only where a walk is confirmed, never in water, under overhangs

Date: 2026-10-30. Status: accepted (Phase 7, wave 11 Track BF; builds on [0042](0042-elytra-flight.md)).
Server: BDS 1.26.60.6 (`bds-fly`, udp/19204, strict movement). Details: [../flight.md](../flight.md) "Landing v3".

## Context

Two Realm failures on 2026-10-30 with the owner's mob farm (a 9 x 7 platform 70 up, under a spawning
box that overhangs it, a room with a ladder and an open trapdoor under the platform; the waypoint
`gunpowder` is in the room):

- 18:52Z `!fly gunpowder` aimed at the waypoint itself (in the box's shadow), flew 4 go-arounds,
  then the emergency landing picked the nearest "ground" ahead: the sea floor at -73 48 2156, under
  water. Every goto after that failed with `no standable node` (the planner swims on the surface only)
  and the bot sat on the bottom for minutes (alive by Protection IV, Respiration and eating); pve
  logged the drowning damage as `probably <some mob>`.
- 00:04Z `!goto gunpowder`: the landing cell came from the world cache (the spawn box's roof);
  once the chunks loaded `landingNear` returned the same roof cell (its probe plan failed, but the
  roof still won the walk estimate) and the flight silently kept it. The goto from the roof:
  `no path (exhaustive search, 1832 nodes)`.

The owner added: a landing that is only a stop on the way to a walk was still flown as a precision
landing ("loop after loop" of go-arounds for being off-centre), and asked to try sneak at the
touchdown.

## Decisions

1. **A landing near a goal is chosen only with a confirmed walk** (skills/fly/landing.ts
   `findLanding`). Candidates are dry, sound cells (open sky, or under a roof with a corridor) in
   rings around the goal; they are tried by estimated walk (path blocks lower bound) with a bounded
   probe plan each (reach.ts `probePath`, 6000 nodes, 400 ms, at most `flyLandProbes`, 6 s in all);
   the first found path whose cost the remaining lower bounds cannot beat wins. Cells come from the
   live world model only: a column the cache alone knows is never landed on; under 85 % of the
   columns around the goal loaded the answer is `unknown`, and the flight **holds** (circles high,
   rockets as needed) until it is loaded (`flyHoldS`, then the nearest dry ground). The choice is
   re-checked every 40 ticks until 6 blocks out (not only until 15 out). With nothing confirmed the
   flight lands on the nearest dry ground, says so, and still tries the walk. One log line per search
   names every probe and its result.
2. **Dry ground only.** Water, lava, bubble columns, kelp and seagrass within 3 blocks over a column's
   top make it unlandable for every landing path: the walk landing, `groundAt` (the emergency
   landing and the descent picks), the hazard list (cactus, magma, fire, powder snow, dripstone,
   lily pads, scaffolding).
3. **Overhangs are landed under along a simulated corridor.** A cell with at least `flyHeadroom` (4)
   free over the feet is landable when a corridor of free cells leads from it to open sky within
   `flyOverhangDepth` (10) blocks and then 40 blocks out along a gently rising line; the approach
   along it is simulated with the ApproachPlanner on stepBody before the cell is offered. The brain
   then flies to the corridor's entry (64 out), comes in along its bearing (tangent descent circles on
   that line only, the go-around out and back along it, the go-around height ignoring the roof's own
   columns).
4. **A walk landing accepts any safe cell of the plateau** (the `cells` of the target, scored by the
   walk cost): the planner's touchdown cost for such a target weighs being off-centre at 0.3 per
   block, the slide out of the set at 30 per block; a go-around only when the touchdown is unsafe.
   `!fly <x y z>` keeps the exact landing when the goal itself is landable. Every go-around logs its
   reason (`flight: go-around 2: no landing plan for 16 ticks (best: short, cost 82, ...)`).
5. **`!fly` flies, then walks** like `!goto` (block goals, waypoints, home, a player).
6. **Underwater recovery is a swim straight up.** A goto that fails with the head under water swims
   up (the jump key; 0.135 blocks a tick) and plans once more (BotSkills.goto); an auto process above
   flee (`surface`) swims up and walks to the nearest dry ground when the head stays under water for
   3 s (or the server's air drops under 100 of 300). Damage with the head under water and the air out
   is logged as drowning, not as a mob.
7. **Sneak through the touchdown** (`flySneakLand`, on): from 2.5 blocks over the landing cell in the
   approach / land phase until the slide after the flight has stopped; released then (the walk sets its own keys). An exact `!fly` landing that slid more than 0.8 off the goal block walks back onto it.

## Consequences

- A farm-like goal (a room under a platform) is landed near and walked to; a goal under a roof wider
  than the corridor depth lands outside it on the ground; the sea floor is never a landing.
- The hold costs time when the goal is far beyond the view distance (circling until the chunks come),
  capped by `flyHoldS`.
- The farm's hatch: with Track BG (merged) the planner goes down through a trapdoor over a ladder, so the
  probe from the platform finds the room; the e2e replica has a closed trapdoor over the ladder.
- A walk landing's cell must be level (three of four neighbours at its exact height): a single cell
  between steps is a slot, not a landing (bds-fly: 4 go-arounds onto the first step of a trench).
- astar.ts / grid.ts are unchanged.

## Measured

How it works: [../dev/flight-landing.md](../dev/flight-landing.md). On bds-fly (BDS 1.26.60.6).

**Landing v3** (`fly-overhang`): `!goto` from 300 blocks away; the goal's ground is never loaded at the command, so
every flight holds briefly (1 to 22 ticks) until the search confirms a cell:

| Case | Search | Landing | Then |
|---|---|---|---|
| farm replica (platform 70 up under the overhanging box, room with ladder; goal in the room) | 1010 candidates (481 under a roof), 1 probe, 1 approach sim, 68 to 114 ms: the platform cell 3 from the hole, corridor in from 240 | on the platform under the box; run 1 (before the descent-window fix): 11 rockets, 2 go-arounds (the circle forced out 10 under its exit height, then a slide into the ladder hole); run 2 after it: **8 rockets, 0 go-arounds**, 0.44 off, 0 damage | walked down the ladder; `arrived at` the room goal |
| goal under a 41 x 41 roof 5 high | 5748 candidates, 2 probes (the roof top: none; the ground 20 out: path) | on the ground 20 blocks from the goal, 3 rockets, 0 go-arounds, 0 damage | walked in; `arrived at` |
| goal in the middle of a 31 x 31 pond | 16 probes all `limited` (6000 nodes do not swim 15 blocks): the fallback, said in chat | on dry ground at the shore, 1 rocket, 0 go-arounds, 0 damage | the walk failed (`goto: unreachable`: a swim of 15 blocks to a mid-pond cell; the navigator's business) |
| on the floor of a 10-deep pond, `!goto` 9 blocks onto the shore | 3 × `no standable node`, then `swam up 8.8 blocks in 55 ticks` | (no flight) | `arrived at` |
| idle on the same floor | `surface: head under water ... for 201 ticks, air 98: swimming up`; surfaced after 55 ticks | (no flight) | standing on the shore 16 s after the teleport |

Run 3 (with the trapdoor moves of decision 0048, the replica with a closed trapdoor over the ladder): all 5 cases
passed; the farm 7 rockets, 1 go-around (the reason above), walked through the hatch into the room. Run 4 (the final
code: the level rule, sneak until stopped, the walk-back): `fly-overhang` and `fly-walk` 7 of 7; the farm 6 rockets, 0
go-arounds; the roof 3 rockets, 1 go-around (`best: over, cost 132, 4.4 from the centre at 44 blocks out, 17 above`: it
arrived high); pond 1, pit 1, house 2 rockets, 0 go-arounds.

**Go-arounds and rockets per landing, before and after** (the base before this decision against it, the same suites on
bds-fly: the `fly-overhang` farm / roof / water cases and `fly-walk`; each landing is one flight):

| Case | Before | After |
|---|---|---|
| farm | 7 rockets, 0 go-arounds, but landed **on the box's roof** (y 34): `goto: unreachable` | 8 / 7 / 11 rockets, 0 / 1 / 2 go-arounds (the 2 before the descent-window fix), on the platform, walked into the room |
| big roof | 2 rockets, 0 go-arounds, landed **on the roof** (y −54): `goto: unreachable` | 3 / 2 / 2 rockets, 0 go-arounds, on the ground, walked in |
| pond | 2 rockets, 1 go-around, dry ground | 1 / 1 / 1 rocket, 0 go-arounds, dry ground (said in chat) |
| fly-walk pit | 2 rockets, 1 go-around | 5 rockets, 4 go-arounds (a 1-cell target on the trench's first step: the level rule came from it), then 2 rockets, 0 go-arounds |
| fly-walk house | 4 rockets, 2 go-arounds | 3 rockets, 1 go-around; then 1 rocket, 0 go-arounds |

Per landing over the walk suites (farm, roof, pond, pit, house), the last round: before 3.4 rockets and 0.8 go-arounds
(2 of 5 goals not reached), after 2.6 rockets and 0.2 go-arounds (all reached but the mid-pond goal). **Level cells**: a
walk landing's candidate needs three of its four neighbours at exactly its height (`ColumnView.level`); the first step
of the 1-wide trench (neighbours at −60 and −62) was offered as a 1-cell target and cost 4 go-arounds.

**The slide after the settle** (`fly-land`, `fly-roof`, `fly-economy` as regressions): `fly-roof` and `fly-economy`
passed. `fly-land` failed twice before the fix: the server's slide goes on after the controller's 10-tick settle, 0.6
to 1.0 blocks (the base the same: truth 0.62 to 1.06 off after landings reported 0.0 to 0.3 off), and two short
straight-in flights that touched down 0.5 and 0.8 past the centre of the 3x3 slid to its edge: the body stopped at
exactly 0.27 over the edge in both, the **sneak edge rule holding it** (the server applies it to the post-landing
slide; without sneak that body falls 40 blocks), but outside the test's footprint. Fixes: sneak stays on after the
flight until the horizontal speed is under 0.003 (at most 40 ticks), then is released; an exact `!fly` landing that
ended more than 0.8 from the goal block's centre walks back onto it. After: `fly-land` 5 of 5 (the 3x3 offs 0.03 to
0.76, 0 damage; the 5x5 at 300 blocks 0.72; the wall 0.11).

**Sneak at the touchdown** (`fly-overhang` sneak case):

- **Sneak held while gliding** (40 ticks forced on mid-cruise): the server kept the glide (`isGliding` every sample, vy
  −0.15 steady), 0 corrections: on BDS 1.26.60 strict movement sneak neither ends nor changes a glide, and the model
  (gliding branch first, no sneak effect) agrees.
- **Landings on a 3 x 3 pillar 30 up**, 2 with and 2 without sneak through the touchdown: all on the pillar, 0 damage;
  the slide from the predicted touchdown to the settled position 0.73 / 0.75 without, 0.74 / 0.76 with sneak; 2 to 5
  corrections either way. The slide of a flared touchdown (h about 0.35) is under a block and stops on its own, so the
  edge rule was never reached on the pillar; `fly-land` (above) did reach it: the server does apply the sneak edge rule
  to the slide after a glide (the body held 0.27 over a 3x3's edge, no correction). The model applies the edge back-off
  from the first tick after the contact (the glide has ended then). Sneak stays on by default (`flySneakLand`): it
  costs nothing measurable and is the vanilla way to stop at an edge; it is released once the slide has stopped (the
  walk sets its own keys; keeping it on into the walk near an edge is not done).

With the long falls of decision 0049 merged, `fly-overhang`'s roof case landed on the roof once, taking 3 fall damage:
the landing probe had confirmed a walk from the roof with a planned 6-block long fall. Landing probes now plan without
long falls (`probePath(..., { noLongFalls: true })`); after that the case passed again.

## Open points

- The replica's hatch is a closed trapdoor lying on the platform over the ladder (the planner opens it and closes it
  behind; `FLY_BF_TRAPDOOR=0` gives a bare hole). A farm with the hatch in the floor layer and the ladder ending under
  it is planned down only (decision 0048), which is the direction the landing's probe needs.
- The farm's corridor approach sometimes enters low and slow after the descent circle (1 of the 3 complete farm runs:
  `go-around 1: no landing plan for 18 ticks (best: short, ...) at 45 blocks out, -2 above, 0.60 blocks a tick`). The
  overhang corridors arrive 3 to 10 under the floor at 45 blocks out and the farm 10 under, at 0.6 to 0.8 a tick: no
  landing family lands from there without a rocket (decision 0057).
- A mid-pond goal is not reached by the walk after the landing (a 15-block swim: `limited` probes, `goto:
  unreachable`).
- A Realm flight that ended `roof` at a cruise of y 294 to 305 with 99 steered ticks was not analysed.
