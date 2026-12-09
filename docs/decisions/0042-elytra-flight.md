# 0042: Elytra flight: a model-predictive landing on a vanilla glide model

Date: 2026-10-30. Status: accepted (Phase 7, wave 11 Track AU; the second half of "Elytra, Nether and End").
Server: BDS 1.26.60.6 (`bds-fly`, udp/19204, strict server-authoritative movement). Details: [../flight.md](../flight.md).

## Context

The owner named elytra flight the most important part: the bot has to land precisely on blocks high
up, such as a creeper farm platform, ideally with little to no damage, use fireworks efficiently, keep
the shulker box of fireworks the owner gives it, and ask for more when low. The bot plays on the owner's Realm with other players, so the flight may only do
what a vanilla client does: yaw, pitch, the jump key, the glide request and a firework in the hand.
Track AT had left the packet questions open (which flag starts a glide, how the boost arrives).

## Decisions

1. **The glide is a mode of the own physics engine, measured to the server's float32.** `stepBody`
   grows a third branch (`state.gliding`, physics.ts `GLIDE`, `glideVelocity`): the vanilla
   fall-flying formula, the firework boost applied inside the step before the drag (measured: this
   order matches the server within 0.001 per boosted tick, the Java order is off by 0.01). Level
   flight runs 220 ticks on the strict server with 0 corrections; the only systematic mismatch is
   the rocket's life (12 to 18 ticks against a nominal 15), which `endBoost` repairs when the
   rocket's `remove_entity` arrives. The glide starts with `start_gliding` sent together with a jump
   press on an airborne tick (the flag alone and `player_action start_glide` are ignored), is
   confirmed by the own `gliding` actor flag, and ends only on ground or water contact: BDS ignores
   a voluntary `stop_gliding` in the air, so the model does too and a landing is always a touchdown.
2. **The landing is planned every tick by simulation, not by a fixed glide path.** The zoom climb
   of a pull-up grows with the square of the speed (from 0.9 blocks a tick a -60 flare climbs 0.4
   blocks, from 1.2 about 7, from 1.6 about 20), so no constant-pitch approach lands softly. The
   `ApproachPlanner` keeps a four-segment profile (an approach pitch for some ticks, a second one to
   the flare point, the flare pitch until the top of the climb, a settling pitch) and re-optimises
   it every tick from the real body with seeded random samples and a hill climb over the glide
   formula (about 180 simulations on a cold start, 60 afterwards, 4 to 12 ms). It flies the first
   tick of the best plan. The cost rewards a touchdown near the centre under 0.3 blocks a tick both
   ways and penalises the slide, the time and anything that misses; blocks of the world model along
   the simulated path count as wall hits (the body's 0.6 box, checked twice a tick). A plan that
   does not land for six ticks within 45 blocks, or a hard one near the platform, means a go-around.
3. **Energy before geometry.** The cruise height comes from the columns under the straight line
   (`flyClearance` above the highest known; unknown columns count as the highest known) and from
   what the glide down to the approach entry needs, with the distance the climb itself covers taken
   off; the climb stops firing when the body's momentum (vy²/0.08) will reach the cruise height and
   the climb pitch adapts to the climb; the last 40 blocks before the approach bleed the speed to
   about 1.05; far too high near the target the body spirals down (a level circle sinks 0.15 blocks
   a tick without going anywhere). The same spiral is the emergency landing's descent (`!fly stop`,
   `!land`, low health, a worn elytra): from a platform flight's cruise it takes 11 to 14 s, from a
   ground flight's about 7.
4. **A predicted landing is confirmed by the server.** The flight ends when the body has stood ten
   ticks without a correction lifting it; a touchdown the local model saw but the server did not (a
   wall's edge, a prediction a block off) is a "bounce" and the brain flies on (the approach again
   near the target, the nearest safe ground otherwise). Without this one early flight ended in the
   model on the platform while the server's body flew on and fell 40 blocks.
5. **The flight owns the body in the air.** A `flight` auto process at priority 101 (above flee)
   wants control from the takeoff to the body standing; flee, defend and the night retreat wait for
   the landing, which the controller itself forces when the health drops under `fleeHealth`, the
   elytra reaches `toolWearLimit` + 20 uses (it breaks in the air at 0) or the owner says stop. The
   ground work (the refill from the fireworks box, the elytra on in place of the chestplate, the
   chestplate back) is the user process `fly` at 40, cancelled and resumed like any command.
6. **The flight kit is sacred, and the owner is asked for more.** The elytra, the firework rockets
   and the fireworks box (any shulker box holding rockets only, or the one named with `!fly box`)
   are never dropped by the keeper, never stashed, never unloaded, never the stash box, and kept by
   `!drop all` and `!drop items` (the reply says so; `!drop flightkit` drops them). With fewer than
   `fireworksMin` rockets in the hotbar the box is placed, emptied into the hotbar up to a stack and
   picked up again (the stash primitive), before a flight and after a landing, never in the air.
   When the box is empty too the owner hears `fireworks low: 9 rockets left and the box is empty;
   give me more (drop them or !bring firework_rocket 64)` once per count; a worn elytra gives
   `elytra worn: 25 uses left; I will not fly until it is mended or replaced` and `!fly` refuses.
7. **`!come` and `!goto` fly over `flyMin` blocks** (default 200) when `autoFly` is on and the kit is
   ready, and walk the last metres after the landing; in the Nether only under a clear ceiling along
   the line (the loaded columns), else they walk.

## Consequences

- Measured on bds-fly (docs/decisions/0042-elytra-flight.md "Measured"): 10 of 10 landings on a 3x3 platform 40 blocks
  up and 150 blocks away stood on the platform, 0 damage in every run, the server's body 0.7 to 1.0
  blocks from the centre (the local model's touchdown 0.05 to 0.3: the server's body slides about
  0.7 blocks further after the glide ends), 3 to 5 rockets and 8 to 22 s per flight; a 300-block
  flight to a 5x5 platform took 2 to 4 rockets; the descending approach from 60 above 1 rocket.
- The precision gate is met by the planner alone; the remaining variance is the slide after the
  touchdown (the server keeps the glide one or two ticks longer than the model) and the rocket's
  random life. Both are measured, not modelled.
- Open: mending by XP (a repair chore), the End (the void: a glide there is never started), riding
  the wind (no weather model), the Nether ceiling check only sees loaded columns, a glide started
  from a ledge without a jump is not used (the takeoff always jumps), the damage of a wall hit is
  avoided by the planner but not by a lateral dodge (a go-around is the only evasion).

## Addendum (Track AU2, 2026-10-30): roofs, the rocket economy, the descent geometry, fly then walk

The first day on the Realm (docs/flight.md, the note at the top): an indoor takeoff flew into the roof
three times and ended by health; a 1490-block flight landed on the spot but spent 17 rockets. The
owner reported that it took off indoors and nearly killed itself flying into the roof, that it was very
wasteful with fireworks, and suggested a spiral to slow the landing where the geometry allows. Measured before modelled (the glide polar and what a
rocket buys, docs/dev/flight.md "Physics"), then four decisions on top of the seven above:

8. **No takeoff under a roof, and the path ahead is checked in the air.** Before the jump the 3 x 3
   columns over the start and the first `flyTakeoffRun` (12) blocks along the heading must be free up
   to the cruise height in the world model, an unknown cell counting as a roof (the opposite of the
   cruise's `skyQuery`: a ceiling the model has not loaded is still a ceiling). A roof refuses `!fly`
   with `fly: no open sky here (roof at y 72, 3 blocks up); walk outside first`; `!goto` / `!come` walk
   towards the goal in legs of `flyRetryBlocks` (32) and try again after each. A blocked run (a tree)
   turns the takeoff heading instead. In the air the brain simulates the next 20 ticks of the glide
   against the model's solid cells every tick and levels off or turns when a solid is ahead; when
   nothing clears, the flight ends on the ground under the roof as `roof` (a stall landing looking
   down from the body for the ground), never by health.
9. **Height is the currency: climb once, glide, top up only when the glide falls short.** The glide
   polar is nearly flat (level 10.1 blocks per block of height on the formula, 8.7 at pitch 20): a
   dive sheds no height, speed decays, but height is kept. A rocket pitched up at −38 buys 31 blocks
   (310 of glide), level 25 blocks of distance, and a rocket levelled off while it burns loses the
   climb (the boost steers the velocity onto the look). So the cruise height is what the glide down to
   the approach entry needs plus a margin (`flyMargin`, 15 from 600 blocks on, less for shorter
   glides, none under 150), capped `flyMaxClimb` (120) above the start, and Track AU's `flyCruise` cap
   is dropped (it made every long flight cruise 25 up and boost level every 100 blocks). The cruise
   fires only when the projected height is under the glide line plus the margin, pitched for the
   height the rocket should buy, and never for a cap. The model takes the Realm's flight from 17
   rockets to 9; bds-fly: 300 blocks 2 (before 1), 600 4 (5), 1200 8 (13). The rockets are quantised,
   so arriving a rocket's worth high is normal and costs time, not rockets.
10. **The descent is chosen by the columns.** Arriving more than 12 above the approach entry, the
    brain comes down to 6 above the glide line first: the largest circle of radius 6 to 24 around the
    target whose columns out to the radius + 4 are lower than the exit height − 3, else a circle
    tangent to the approach line 30 to 80 blocks out (its centre a radius beside the line), else
    S-turns (70 degrees off the bearing, 12 blocks either side). The circle around the target is left
    heading at it and at least 28 blocks out; the tangent circle at its tangent point heading in, so
    the approach comes in along the line, from the open side of a walled platform (a circle centred
    on the line and left wherever the heading pointed in missed 3 of 10 walled landings on bds-fly
    after 4 go-arounds each). The go-around's height follows the same columns (7 above the highest
    within 30 blocks of the target). Track AU's drifting 12-degree spiral from 22 above is gone; the
    planner went around from 12 above in the offline trips, a circle from there costs 40 ticks and no
    rocket.
11. **Fly, then walk.** `!goto` / `!come` land on the goal only when it is landable (its column's top
    is the block under the goal, a plain solid with level neighbours, open sky above); else on the
    landable cell within `flyLandSearch` (48) with the shortest walk (the straight distance plus three
    per block of height, a bounded probe plan when the goal's chunk is loaded), saying `flying 980
    blocks to 23 blocks from <goal>, then walking`; when the goal's ground is unknown at the takeoff
    (too far to be loaded) the flight looks again within 160 blocks and retargets (`fly: landing 23
    blocks from <goal> (no landing spot on it), then walking`). The original goto / come continues on
    foot in the same command. With 8 this is the owner's case: underground to a point 1000 blocks away
    underground = walk out, fly, land near, walk in. `!fly` and `!land` move to the `more` tier:
    `!come` and `!goto` decide to fly on their own.

Consequences: docs/decisions/0042-elytra-flight.md "Measured: roofs, the rocket economy, the descent geometry, fly then walk" (bds-fly): the rocket economy before / after,
the room and the tree, the 10 + 10 descents, the pit and the house. Open: the sky check sees only
loaded cells (a far cruise height above the loaded subchunks refuses a takeoff in the open: the
message says where); the S-turns are the offline fallback only; a landing cell is ranked by a probe
plan only when the goal's chunk is loaded.

## Addendum (Track F16, 2026-11-15): a corridor window under a roof refills from the box

Decision 5 put the refill from the fireworks box on the ground before a takeoff and after a landing; Track F13
(docs/dev/flight.md "A flight from the box alone", no record of its own) made the takeoff count what the refill
gives. Neither reached the corridor's windows under a roof (`flyCave`): a window was proven on its loose rockets only
and never refilled. With nothing loose and a stocked box every proof failed ("the goal is above what the rockets in
the hand can buy") and the trip walked the whole cave (the corridor e2e, 3 of 3 trips, 0 windows flown); with a few
loose rockets the windows flew until the hand was empty, then walked. The open point F13 left ("where the box may be
set down underground") is decided here:

12. **A window refills when its hand is low, on a cell that keeps the box.** A window whose loose rockets are fewer than
    `WINDOW_ROCKETS_SURE` (8, twice the most a cave window has planned or fired: 4) and whose refill can be made where
    the body stands is proven on what the hotbar will hold after the refill (`rocketsForWindow`, F13's rule carried to
    a low hand), and refills before its takeoff when the loose rockets are fewer than its plan fires plus
    `WINDOW_ROCKET_RESERVE` (2: the re-plans in the air). With 8 or more loose nothing is looked at, so such a trip is
    the trip it was. Under a roof the box goes only on a free cell (F13's: empty, the lid free, a full top) whose four
    sides hold the dropped item (a solid or a floor at its height: no ledge), with no water or lava beside it or over
    the lid, no sand or gravel over the lid, and a way for the body to the item (a side cell; a corner through a free
    side cell; two out through a free cell with a floor). With none, or a full inventory, or a hostile within 8
    (`REFILL_MOB_REACH`: the refill stands still about 2 s with the box down, the eat floor's distance), nothing is
    placed and the trip says why once: with nothing loose the window is not proven and the executor walks to its first
    goal and tries again from there, with some loose the window flies on them. A box not carried again ends the trip
    with where it is (F13's line). No setting: the change only acts where the windows could not fly before.

Consequences: docs/dev/flight-routes.md "A window refills its rockets from the box": the before and after on the
corridor e2e (n 10 a case) and offline (n 10 a case). Open: the guard pausing the window during the refill leaves the
refill to break and pick up the box under the guard (F13's rule), not tried with mobs; the Realm has not run it.

## Measured: the window refill

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "A window refills its rockets from the box".
`test/e2e/fly-cave-refill.test.ts`: the corridor world of `fly-corridor` (a 3 x 3 bore 140 long, a bend, 30 more, a
2-high section and a closed chamber), `flyCave on`, `fireworksMin` 32 (the Realm's), the body put 3 blocks inside the
mouth, `!fly` to the chamber (about 175 blocks). A window fires 1 to 4 rockets (the Realm's cave logs: n 8; its proofs
planned 1 to 4, n 11); a corridor trip that starts with a cruise reaches its first window with 30 to 64 loose.

Before (`bds-fly3`, BDS 1.26.60.6, n 3 a case):

| case | before |
|---|---|
| nothing loose, the box of 64 | 3 of 3 arrived by walking, 40.4 to 41.1 s, 0 windows, 12 walks: every proof was planned on 0 rockets and ended `partial (the goal is above what the rockets in the hand can buy)`, the executor walked to each window's first goal (not the `no rockets in the hotbar` F13's open point expected: the proof never let such a window take off) |
| 3 loose (no refill whatever the box holds) | 3 of 3 arrived, 39.2 to 49.9 s, 1 to 2 windows flown on them (each bailed out short), then the rest walked once the hand was empty |
| nothing loose, no full top beside the body | as the first row (40.9 to 41.0 s, walked) |
| nothing loose, every other slot full | as the first row (40.7 to 41.0 s, walked) |

After (the same suite, `bds-fly3` and `bds-fly2`, the final code, n 10 a case):

| case | after |
|---|---|
| nothing loose, the box of 64 | **10 of 10 arrived with windows flown**: 2 to 5 windows a trip (before 0), one refill each (`refill ok: took 64`, the box carried again 10 of 10), 3 to 14 rockets fired, 40.9 to 70.3 s (median 54.8) |
| 3 loose and the box | 10 of 10 arrived, 2 to 4 windows, one refill each (61 or 62 taken, when a proof planned 2 or more), 44.5 to 92.7 s (median 63.0) |
| nothing loose, no full top beside the body | 10 of 10: the refusal line at the start, nothing placed there, the walk to the window's first goal, the refill there 10 of 10, then 1 to 4 windows; 43.1 to 85.5 s (median 58.2) |
| nothing loose, every other slot full | 10 of 10: the full inventory's reason in the refusal line (`the inventory is full: no slot for the rockets that leaves one for the box`), nothing placed, the bore walked as before, 42.1 to 43.1 s |

Over the 40 runs: 0 boxes left behind, the rockets counted 40 of 40 (loose + in the box + fired = before), damage 0 in
39 and 1.5 once (a window's wall touch, the nothing-loose case). The trips are slower than the walk on this bore: every
window of it bails out short of its landing (the cave style's tracker, 1 to 3 of 6 goals reached, before as after: the
3-loose trips before the change bailed out 5 of 5) and the rest is walked, and a proof planned on 64 rockets reaches
its budget more often than one on 3 (partial plans of 5 to 7 rockets where the loose ones gave plans of 1 or 2). That
is the cave flight on a clean bore, not the refill; the refill itself is about 4 s of standing (F13's 5.3 to 6.6 s from
the command to the takeoff).

Offline (`test/unit/skills/fly-cave-refill.test.ts`, n 10 a case; the real executor and kit ops over a fake inventory,
a stub planner needing 1 to 3 rockets a window, the start 3 to 12 blocks inside the mouth; "before" is the trip with
the kit ops that had no `refillCheck` and no `refillFromBox`):

| case | before | after |
|---|---|---|
| nothing loose, the box | 10 of 10 walked, 0 windows, 9 to 10 unproven windows walked | 10 of 10 two windows flown, one refill each, no window flown short of rockets |
| need + 2 loose, the box | 7 of 10 flew both windows on the loose ones, 3 (a need of 3) flew one and walked the rest | 10 of 10 both windows, the first on the loose ones, the second after a refill |
| no cell where it starts | walked, 0 windows | the refusal, the walk to the first goal, the refill there, the windows flown |
| a full inventory | walked | the refusal, nothing placed, walked |
| 64 loose | | no refill, no check, no line; the windows, the walks, the rockets and each takeoff's place the same as before (10 of 10) |

Every run: the box carried again, the rockets counted.

On the Realm with the change deployed: six trips between two places under one roof with the usual kit (33 or more
loose), 30 to 56 s (30 to 53 s before), no refill looked at and no line of it in the log. Expected rarely with the live
kit (the bot carries hundreds loose); every time after a test series that gives the box alone.

## Open points: the window refill

- The Realm has not run the refill: a trip that starts underground with the box alone (every loose rocket dropped) is
  the case.
- A hostile during the refill has not been run with mobs (the test servers are peaceful): the rules are the code's,
  the guard's pre-emption during the refill is F13's (the box broken and picked up under the guard).
- The bore's windows bail out on the corridor e2e with `flyCave on` (before and after alike): the trips that now fly
  are slower than the walk there. Decision 0091 found why (a reference re-timed into the floor, re-plans asked from
  inside a solid, the bend's forecast) and fixed the first two for the windows beside a walk (`TrackerRules.refClear`:
  the bore's first window landed on 7 of 8 burns offline against 2 and 3 of 8 in two runs without); `!fly`'s corridor
  windows do not take the rule; the bend is open.
- A proof on 64 rockets is partial more often than one on a low hand (the search keeps the rocket branches open):
  measured on the bore, not on a real cave.
- A refill that takes fewer than the proof counted (a `take` refused half-way) flies on what it has and the trackers
  bail out when short, as F13's partial refill.

## Measured: the first rocket after the kit moved rockets

The rule (the wire item a slot keeps after the bot's own stack request is the server's) is in
[../dev/flight-kit.md](../dev/flight-kit.md) "The first rocket after the kit moved rockets"; it is a fix of the
inventory model, with no setting.

**On the Realm (2026-11-10 to 2026-11-13)** the first rocket of a flight fired nothing (`the rocket used at tick N fired
nothing (no rocket entity in 5 ticks)`) in 6 of 8 flights that followed the kit's own box refill or rocket swap, in 0 of
68 that followed only a `/give` of rockets and in 0 of 64 with nothing before them (0 of 132). It cost a takeoff that
fell back after 15 or 16 ticks (`ended (landed_off)`, flown again), a learned line lost after 17 ticks with the body
braked to a stand (`ended (roof)`; lost at 1 block along before the second rocket's boost came), and a drawn line that
asked for the rocket again and got out a second late. 2 refills of 8 fired: the log does not show what made the server
send the slot again between those refills and their flights.

**On the test servers** (bds-fly, bds-fly2, bds-fly3, bds-home, BDS 1.26.60.6, 2026-11-13; `fly-first-rocket.test.ts`;
rockets with the NBT, a flight of 70 blocks from a flat start each run; before is the tree without the rule):

| case | before: first rockets that fired nothing | after |
|---|---|---|
| refill: 8 in hotbar slot 0, a box of 64 (`refill ok: took 56`) | **20 of 20** (none with the NBT at the use) | **0 of 20** (20 of 20 with it) |
| swap: a full inventory, 64 in a main slot (`swapped the rockets ...`) | **20 of 20** | **0 of 20** |
| move: 64 from a main slot into a free hotbar slot | 0 of 10 | 0 of 10 |
| control: 64 put in slot 0 by the server, no request | 0 of 10 | 0 of 10 |

The control's rocket uses are the same packets before and after (10 of 10 each: one `click_air` of 64 rockets with the
NBT, no `mob_equipment`). The move's: the one run that selected the slot sent air before and the rockets after.

**Other first uses, the same case.** A shulker box with contents swapped from a main slot into a full hotbar
(`swapSlots`) and then placed: before, 10 of 10 placements `rejected` (the click's held item without the box's `Items`
NBT); after, 10 of 10 placed with the contents kept (`cobblestone 7`). The first block placed after a withdraw and the
first meal after a restock (items with no NBT) were not run.

**On the Realm (2026-11-13, deployed), the refill only.** `fireworksMin` at 64 for the series, so that every flight
followed a refill (11 refills of 3 to 16 rockets), five trips each way between home and a cave: 10 of 10 first rockets
fired, 10 of 10 flights landed, no `fired nothing` and no `unknown slot` line in the series, 50.7 and 63.2 s a run.

## Open points: the first rocket after the kit moved rockets

- The swap (a full inventory, the rockets outside the hotbar) did not come up on the Realm: the test servers only.
- The other rockets written off in a flight (not its first): 71 in the Realm log from 2026-11-06 to 2026-11-09 on older
  builds (some of which had fired with a late entity, decision 0077) and 1 since 2026-11-10, which its entity 6 ticks
  after the use showed had fired; the six first rockets above are every other write-off since then. The test servers'
  flights had none.
- A stack the crafter makes into an empty slot has no wire item until the server sends one; the crafter now writes the
  recipe output's NBT onto the slot (decision 0097), so a crafted rocket is not refused.
- A flight with no rockets at hand and only the box was answered in under a second and walked once the box-alone rule
  was in (docs/dev/flight.md "A flight from the box alone"); an earlier run that waited 90 s waited for lines
  the bot never says.

## Measured

How it works: [../dev/flight.md](../dev/flight.md). On bds-fly (BDS 1.26.60.6, strict movement, fall damage on): a 3x3
platform 40 blocks up and 150 blocks away, flat ground, 64 rockets (the probe `probe-fly.mts` on the FlightController,
then the e2e suite `fly-land`). "local" is the model's touchdown point, "server" the truth position once the body stood
(the server's body slides 0.6 to 0.8 blocks further after the glide ends than the model's: it keeps the glide a tick or
two longer); damage from the truth hurt log.

| # | off (local) | off (server) | on the platform | damage | rockets | go-arounds | s | touchdown vy / h |
|---|---|---|---|---|---|---|---|---|
| 1 | 0.28 | 1.00 | yes | 0 | 3 | 0 | 9.3 | −0.091 / 0.333 |
| 2 | 0.16 | 0.82 | yes | 0 | 5 | 1 | 16.2 | −0.106 / 0.298 |
| 3 | 0.20 | 0.94 | yes | 0 | 3 | 0 | 8.6 | −0.189 / 0.350 |
| 4 | 0.19 | 0.94 | yes | 0 | 5 | 1 | 21.5 | −0.105 / 0.342 |
| 5 | 0.14 | 0.88 | yes | 0 | 3 | 0 | 8.2 | −0.223 / 0.350 |
| 6 | 0.27 | 0.99 | yes | 0 | 2 | 0 | 9.6 | −0.103 / 0.332 |
| 7 | 0.05 | 0.66 | yes | 0 | 4 | 1 | 20.4 | −0.081 / 0.274 |
| 8 | 0.2 | 0.82 | yes | 0 | 5 | 1 | 20 | (e2e run 1) |
| 9 | 0.1 | 0.86 | yes | 0 | 3 | 0 | 9 | |
| 10 | 0.3 | 1.00 | yes | 0 | 3 | 0 | 11 | |
| 11 | 0.3 | 1.05 | yes | 0 | 7 | 2 | 27 | |
| 12 | 0.2 | 0.83 | yes | 0 | 5 | 1 | 21 | |
| 13 | 0.3 | 0.93 | yes | 0 | 5 | 1 | 16 | (e2e run 2) |
| 14 | 0.0 | 0.78 | yes | 0 | 7 | 2 | 23 | |
| 15 | 0.3 | 1.02 | yes | 0 | 6 | 1 | 17 | |
| 16 | 0.2 | 0.90 | yes | 0 | 6 | 1 | 18 | |
| 17 | 0.1 | 0.84 | yes | 0 | 6 | 1 | 17 | |
| 18 | 0.1 | 0.73 | yes | 0 | 5 | 1 | 19 | (e2e run 3) |
| 19 | 0.0 | 0.76 | yes | 0 | 5 | 1 | 21 | |
| 20 | 0.1 | 0.71 | yes | 0 | 5 | 1 | 19 | |
| 21 | 0.1 | 0.78 | yes | 0 | 5 | 1 | 17 | |
| 22 | 0.4 | 1.14 | yes | 0 | 3 | 0 | 9 | |

Over the twenty-two: mean distance from the centre 0.2 (model) / 0.87 (server), max 0.4 / 1.14; every run stood on the
platform; damage 0 in every run; 2 to 7 rockets (median 5); 0 to 2 go-arounds; 8 to 27 s. Before the server-confirmed
landing (decision 4) one run of the first probe predicted a landing the server did not see and the body fell off the
platform: the case the "bounce" handles.

Other flights (the probe; every landing with 0 damage and on the platform):

| Flight | Result |
|---|---|
| 100 blocks to flat ground, takeoff from flat ground | 1 rocket, 0.83 from the aim (server), 12.7 s |
| the 3x3 at 40 up from a start 60 blocks above its level, 100 blocks away (the descending approach) | 1 rocket, 0 go-arounds, 0.93, 0.83, 0.81 and 0.79 (e2e) from the centre, 19 to 21 s (a spiral down first) |
| a 5x5 platform 20 up at 300 blocks | 2, 4, 4 and 4 (e2e) rockets, 0 go-arounds, 0.88, 1.10, 0.97 and 1.85 from the centre, 12 to 15 s |
| a wall 7 high 10 blocks before the 3x3 (before the obstacle check) | landed after 1 go-around but hit the wall first: 3.6 and 9.2 damage (`flyIntoWall`); with the obstacle check in the planner (the world model's cells along the simulated path): 0 damage, 0 to 1 go-arounds; a 12-high wall (e2e): landed after 0 to 1 go-arounds, 0 damage once and a graze of 1.4 once, which led to the 0.4-block berth around obstacles |
| `!fly stop` at 4 s of a flight towards the 3x3 (cruise 55 above the ground) | landed with 0 damage 22 to 23 s later before the spiral descent (the offline simulator with it: 11 to 14 s from 55 up, 6.5 to 7 s from a ground flight's cruise 25 up); the e2e (a ground target 300 blocks out, the stop during the climb at 37 up): landed 12.8 and 13.6 s after the stop, 0 damage |

Rockets per 100 blocks: a 300-block flight to a platform 20 up took 2 to 4 rockets (the climb included), a 150-block
one to 40 up 3 to 5, a 100-block one on the flat 1: about one rocket per 100 blocks of cruise plus one per 18 blocks of
climb (`estimateRockets`). Time: 300 blocks in 12 to 15 s against about 54 s of sprinting (`walkMinutes`: 3.564 ticks a
block).

The e2e, three rounds on bds-fly. `fly-glide` (the 100-block glide from flat ground): landed 0.1, 0.2 and 0.0 from the
aim, 0 damage, 2 to 4 rockets, 1 to 2 go-arounds, 14 to 21 s; the elytra on during the flight and the chestplate back
afterwards. `fly-land`: the 5 platform landings of each round are rows 8 to 22 of the table (15 of 15 on the platform,
0 damage); the descending approach 1 rocket, 0.79 to 0.83 off; the 5x5 at 300 blocks 4 rockets; the 12-high wall
landed after 0 to 1 go-arounds (one graze of 1.4 before the obstacle berth, 0 damage after); `!fly stop` landed 12.7 to
13.6 s after the stop with 0 damage. `fly-kit`: `!drop all` keeps the kit and says so, `!unload` keeps 23 rockets, the
box and the elytra while 112 cobblestone go into the chest, the stash step with a full inventory drops junk and never
places the fireworks box, a flight with 8 rockets in the hotbar takes 56 from the box first (the box keeps 8), the
low-supply line is said once after a landing with no box, `!fly` refuses with an elytra at 25 uses, `!goto` 300 blocks
flies with autoFly on (`flying (300 blocks; walking would be ~1 min)`) and walks with it off.

## Measured: roofs, the rocket economy, the descent geometry, fly then walk

On the Realm before decisions 8 to 11: an indoor `!fly` climbed into the roof three times within two seconds (1.9
damage each, 0.7 and 4.6 before) and ended by the health rule after 73 ticks and 5 rockets; the same 1490-block flight
from outside cruised at y 164 (the highest column 151) and landed on the spot after 1261 ticks with 17 rockets, 1
go-around and 33 corrections (1.14 rockets per 100 blocks; the energy model flies it on 9 to 10, 0.6).

The e2e suites on bds-fly (BDS 1.26.60.6, fall damage on, the truth hurt log; "before" is the code before decisions 8
to 11 measured the same day with `FLY_ECON_BASELINE=1`).

**The rocket economy** (`fly-economy`, flat ground, a ground target):

| Flight | Before | After, the two gated rounds | After: climb / top-up / go-around rockets | Max height | Landing |
|---|---|---|---|---|---|
| 300 blocks | 1 rocket, 16 s | 2, 15 s and 1, 17 s | 1-2 / 0 / 0 | 34 to 39 up | 1.3 to 1.7 off (within the gate's 3), 0 damage |
| 600 | 5, 26 s | 4, 31 s and 4, 32 s | 4 / 0 / 0 | 69 to 74 up | 0.8 to 1.0 off, 0 damage |
| 1200 | 13, 46 s | 8, 54 s and 8, 54 s | 7 / 1 / 0 | 131 to 133 up (the cap 120 + the last rocket's run-out) | 0.7 to 1.0 off, 0 damage |

Rockets per 100 blocks: 300 blocks 0.33 before, 0.33 to 0.67 after (the climb to the glide line is one or two rockets
by the rocket quantum, where the old cruise let the body sink under the approach entry, which a platform cannot take);
600 blocks 0.83 before, 0.67 after; 1200 blocks 1.08 before, 0.67 after. Every flight landed within 1.7 blocks of the
aim with 0 damage. The two earlier rounds, before the glide-speed rules (the circle left only under 1.15, the line
judged only at 1.1 or more): 300 blocks 2, 3 (1 go-around) and 5 (2 go-arounds); 600 blocks 4, 4 and 6 (2 needless
top-ups right after the climb); 1200 blocks 8 in every round. The long ones arrive a rocket's worth high and circle
down (`spiral r24 at 0 out from 24 to 37 above`), which is the 10 s of extra time.

**Takeoff and roofs** (`fly-roof`): a truth-built room (walls, the roof block 4 above the floor, a 2 x 2 doorway
towards the goal) around the start, the goal 300 blocks out on the flat; then, in the open, a 3 x 3 x 8 oak-log "tree"
10 blocks ahead on the climb line:

| Case | What happened |
|---|---|
| `!fly` in the room | `fly: no open sky here (roof at y -56, 4 blocks up); walk outside first` (no flight) |
| `!goto` 300 in the room | `fly: no open sky here (roof at y -56, 4 blocks up); walking towards <goal> and taking off outside`; walked out of the door (to the first open-sky cell outside, 6 blocks from the start; before the review a 32-block `xz` leg) with no flight started, then `flying (268 blocks; walking would be ~1 min)`; landed 0.11 from the aim (1 climb rocket + 3 go-around rockets in run 1, 2 go-arounds), `arrived at <goal>`, 0 damage |
| the tree 10 blocks ahead | the flight starts (the tree is not over the start), `takeoff heading 30` in the log; landed 0.1 from the aim, 3 rockets (2 climb, 1 top-up), 0 go-arounds, 19 s, 0 damage; run 1 of the same test earlier: 5 rockets (2 go-arounds), 0 damage |
| a tunnel under a raised surface (feet 7 below it, a covered stair up) | `fly: no open sky here (roof at y -58, 2 blocks up); walking towards ... and taking off outside`; `leg 1 to the open-sky cell` on the surface 4 blocks ahead (up the stair, not along the tunnel), then `flying (296 blocks; ...)`; landed 0.28 from the aim, 2 climb rockets, 0 go-arounds, `arrived at`, 0 damage (2 runs) |

Both runs of the suite passed (after the review fixes 2 of 2 again, all three cases; the room: 1 rocket, 0.33 off; the
tree: 2 rockets, 1 go-around, 0.17 off; 0 damage in all). The flight already in the air under a roof is covered offline
(the unit test's wide roof 6 above the start: the body never enters the roof's cells and the flight ends on the ground
as `roof`). Since the takeoff sites (decision 0055) `fly-roof` also accepts the site line: the room's door and the
tunnel's stair top are found as takeoff sites (`walking 16 / 23 blocks to take off from ...`).

**The descent geometry** (`fly-descent`: from a pillar 60 above the platform level, 100 blocks away; two rounds of ten
landings each on the 3 x 3 platform 40 up; "off" is the truth position from the centre once the body stood):

| Case | Descent chosen | On the platform | Damage | Off (server) | Rockets | Go-arounds | s |
|---|---|---|---|---|---|---|---|
| in the open, 2 x 10 runs | `spiral r24 at 0 out from 65 above` (the circle around the platform) in 20 of 20 | 20 of 20 | 0 in all | round 1: 0.62 to 1.01 (mean 0.79); round 2: 0.60 to 1.09 (mean 0.95) | 1 each | 0 | 25 each |
| 20-high walls 10 blocks out on three sides, 2 x 10 runs | `spiral r12 at 32 out from 65 above` (the tangent circle on the approach line) in 20 of 20 | 20 of 20 | 0 in all | round 1: 0.64 to 1.01 (mean 0.76); round 2: 0.66 to 0.97 (mean 0.77) | 1 each | 0 | 23 each |

The first version of the walled descent (a circle centred on the line and left wherever the heading pointed in): 7 of
10 on the platform, 3 missed after 4 go-arounds each, 0 damage in all; replaced by the tangent circle. No S-turns were
needed: a circle fitted every case.

**Fly, then walk** (`fly-walk`): `!goto` from 300 blocks away on the flat; the goal's ground is not in the live model at
the command (the reply is the plain `flying (300 blocks; walking would be ~1 min)`), the flight looks again once the
chunks arrive and retargets in flight:

| Goal | In flight | Landing | Then |
|---|---|---|---|
| 3 blocks under the floor (a one-wide trench with a stair) | `fly: landing 1 blocks from <goal> (no landing spot on it), then walking` (the trench's own cell and its neighbours fail the level-neighbours rule) | 1 block beside the trench, 0.13 off the cell, 1 rocket, 0 damage | walked down the stair; `arrived at <goal>`, standing at y −63 |
| inside a 7 x 7 house (walls 3 high, a roof, a doorway) | `fly: landing 4 blocks from <goal> (no landing spot on it), then walking` (the roof's cells walk 12 by the height rule, the ground before the door 4) | on the ground 4 blocks before the door wall, 0 damage, 1 landing | walked in through the door; `arrived at <goal>`, standing inside |

One house run retargeted while the body circled beyond the house: every go-around flew straight away from the cell and
came back over the house (4 go-arounds, landed 34 off, 7 rockets, 0 damage, then walked and arrived); reproduced
offline (the unit trip with the house, retargeted 10 beyond its centre) and fixed by the go-around's open bearing:
offline 1 go-around and on the cell in every seed; on bds-fly 2 of 2 runs of the suite after the fix passed (both
cases, 1 landing, 0 damage). Three earlier runs found the retarget loop gated on the process token, which moves on
while the `flight` process holds control, so it never ran (the flight went for the goal itself and missed after 4
go-arounds, then walked the 30 blocks: the goal still reached, 0 damage, but 5 to 7 rockets). One run before the
ring-search fix landed on the house's roof (its cells filled the inner rings before the ground cells were seen) and the
walk down was unreachable.

**Regression** (`fly-glide`, `fly-land`, `fly-kit`, one round each on the new code): `fly-glide` landed 0.2 from the
aim, 0 damage, 2 rockets (1 climb, 1 go-around), 18 s; the elytra on in flight, the chestplate back. `fly-land`: the
five 3x3/40 landings all on the platform, 0.62 to 0.95 off, 0 damage, 3 to 5 rockets (0 to 1 go-around), 16 to 19 s;
the descending approach 1 rocket, 1.08 off (`spiral r24 at 0 out`); the 5x5 at 300 blocks 4 rockets, 0.79 off; the
12-high wall landed; `!fly stop` during the climb of a 300-block flight landed with 0 damage **18.4 s** after the stop
(the old gate was 15 s, measured 13.6 with the old 25-up cruise; the energy model cruises that flight at 36 up and the
circle sinks 0.15 to 0.2 a tick: the gate is 25 s now, headroom for a stop at the top of the climb). `fly-kit`: all 7
(the kept kit, `!unload`, the stash step, the refill of 56, the low-supply line once, the worn elytra refusal, `!goto`
flying with autoFly on and walking with it off). The second round: `fly-roof` 2 of 2 (the tree: 2 rockets, 13 s),
`fly-descent` 20 of 20 on the platform with 0 damage (open: 0.60 to 1.09 off, mean 0.95; walled: 0.66 to 0.97, mean
0.77; 1 rocket, 0 go-arounds, 23 to 25 s each), `fly-economy` and `fly-walk` as their tables (the runs before the
glide-speed conditions: 300 blocks 5 rockets with 2 go-arounds, 600 blocks 6 with 2 needless top-ups; those two rules
came from them).

## Measured: a flight from the box alone

The rules: [../dev/flight.md](../dev/flight.md) "A flight from the box alone". On bds-fly2 (BDS 1.26.60.6,
`test/e2e/fly-box-only.test.ts`, 2026-11-13): rockets with the NBT (the box filled by `/replaceitem`, as on the Realm),
a goal 70 blocks away on the flat. Times are from the command.

| case | before | after |
|---|---|---|
| the box alone, in the hotbar | n 4: 0.6 to 0.7 s `no clear climb from here (the simulated climb meets a solid on every heading: trees, a wall, none straight up and no route out): walking to a takeoff site for ...`; walked, 13.8 to 14.0 s `walked to ...`; no takeoff | **n 10, 10 of 10 flew**: `flying to ...` at 0.18 to 0.28 s, `refill ok: took 64`, takeoff 5.3 to 6.2 s, landed on the aim (0.0 off) 13.4 to 15.6 s, the box carried again 10 of 10 |
| the box alone, in a main slot | the same, 0.6 s and 13.9 s | 0.25 s, takeoff 6.7 s, landed 15.6 s |
| the box alone, the hotbar full | the same, 0.6 s and 13.9 s | 0.28 s, takeoff 5.8 s, landed 15.4 s |
| the box alone, every slot full | the same, 0.6 s and 13.9 s | 0.21 s: `fly: no rockets at hand and the refill from the fireworks box failed (the inventory is full: no slot for the rockets that leaves one for the box); make room (one free slot besides the box), or give me loose rockets`; nothing placed |
| the box alone, one main slot free | the same, 0.6 s and 13.8 s | 0.28 s, takeoff 5.4 s, landed 15.0 s, the box back |
| the box alone, the elytra worn | the same, 0.6 s and 13.8 s | 0.28 s, takeoff 5.0 s, landed 13.7 s |
| the box alone, a roof 2 over the head | 0.2 s: `no open sky here (roof at y ..., 2 blocks up): walking to a takeoff site ...`; walked out, 29.2 s | 0.28 s: the same walk, 29.2 s (no takeoff here, no site worth it for 70 blocks) |
| the box alone, on a 1 x 1 column top 12 up (no cell for the box) | 0.3 s: `flying to ... 0 rockets (0 in the hotbar), box 64`, at once `fly: no firework rockets at hand` | 0.26 s: `fly: no rockets at hand and the refill from the fireworks box failed (no free cell next to me for the box); stand where the box can be set down beside me ...`; nothing placed |
| 1 loose rocket and the box | 0.3 s `flying to ...`; refill 63, takeoff 5.4 s, landed 13.9 s | 0.25 s, refill 63, takeoff 6.6 s, landed 15.9 s |
| 1 loose, on the column top | 0.2 s `flying to ...`; no refill (no cell), the step off with the one rocket, landed 20.7 s | 0.29 s, the step off with the one rocket, landed 20.2 s 0.2 from the aim, `walked to` 20.8 s |
| no box, nothing loose | 0.2 s: `fly: no firework rockets (give me some, or a shulker box of them)` and the `fireworks low` line | 0.28 s, the refusal as before |
| the box alone, `!goto` 250 blocks | 0.3 s `walking to ...`; 3.8 s `fly: no clear climb from here (...); walking towards ... and taking off outside` (the site search: 10 takeoffs simulated, none clear); walked | n 3: `flying (250 blocks; ...)` at 0.32 to 0.38 s, takeoff 5.4 to 5.6 s, `arrived at` 20.1 to 20.6 s |

The log of every box-alone case on open ground before: `the simulated climb: heading 0: short of the landing (it needs
a rocket) ...` on all 12 headings, `vertical takeoff: no rockets for a straight climb`, `route takeoff: ... refused`,
then the site search with the same 0. An earlier run that saw silence waited for a line starting `landed` or `fly: `
(the refusal has its `fly: ` taken off, the walk ends with `walked to`) and recorded the item and stack packets only (a
walk sends none); no step hung (289 `player_auth_input` in a box-alone run before the change). In a run before the room
rule the full inventory's refill put the 64 rockets into the slot the box had left and the box was left on the ground
(`fly: the fireworks box lies on the ground near ...`, said at 4.2 s): the reason for `refillRoom`. Each box-alone
flight used one rocket. The flights with loose rockets and no refill send the same rocket uses as before
(`fly-first-rocket`'s control case: each first use one `click_air` of 64 rockets with the NBT in slot 0; the one
`mob_equipment` (run 0) selects slot 0 after the case before it left slot 8 selected, with the same item).

Gates, each alone by exit code: `fly-kit` (bds-fly) 7 of 7, `fly-first-rocket` (bds-fly2, `F12_EXPECT_CLEAN=1`) 4 of 4
cases, 12 of 12 first rockets fired, `fly-open` (bds-fly) 3 of 3, `fly-route-land` (bds-fly3) 7 of 7, `home-shulker`
(bds-home) 1 of 1; the unit suite on the test host three clean runs of four (the first lost a worker to the V8
`SIGTRAP` in `nav-r4.test.ts`, a known fault of a loaded host). On the merged tree: the old code 3 of 3 walked and a
`goto` 3 of 3 refused the climb; the new code the 12 cases passed, the box alone 10 of 10 flew (takeoff 5.3 to 6.6 s,
on the aim, the box carried again 10 of 10); the unit suite three clean runs of four (the fourth the same V8 fault, in
`nav-r5.test.ts`).

On the Realm (deployed): every loose rocket dropped (465; `!drop firework_rocket`, and the command sent 0.8 s later so
that the walk left them behind: a bot that stands still picks them up again), then `!fly` to a cave's waypoint from a
home under a roof: the command walked to a takeoff site (decided with 0 loose rockets and the box),
`flight kit: refill ok: took 64 firework_rocket`, the elytra on, the first rocket fired, landed 1.00 from the landing's centre, the trip arrived 50 s after the command
with the box carried. A refill forced round every flight (`fireworksMin` 64, three trips each way, the inventory full):
6 of 6 arrived, 48.3 s a run out and 63.1 s back, six refills of 4 rockets each (the room on the rocket stacks, which is
all a full inventory leaves), 6 of 6 first rockets fired, no box left behind, no damage. The refusals (nothing loose
with a full inventory, no cell for the box) have run on the test servers only.

## Open points

- The stop landing from a platform flight's cruise takes 11 to 14 s, from a ground flight's about 7 s; a long flight's
  cruise is higher (up to `flyMaxClimb`), so a stop early in it comes down from higher (the circle: 100 blocks = 25 to
  33 s).
- The rockets are quantised (a climb rocket 16 to 31 blocks): a flight often arrives a rocket's worth high and spends 5
  to 10 s in the descent circle; a rocket pitched for a smaller gain costs the same rocket.
- The sky check sees only the world model (loaded cells, unknown = roof): on a server with a short view distance a far
  cruise height may be above the loaded subchunks and refuse a takeoff in the open.
- The S-turns are the offline fallback only: no e2e has needed them (a circle farther out fitted every walled case).
- `landingNear` ranked by a probe plan only when the goal's chunk was loaded; for a far goal the straight distance
  (plus 3 per block of height) decided (since replaced by the confirmed-path search, decision 0047).
- A wall right in the straight line is avoided by a go-around, never by a lateral dodge; a go-around costs about 150
  ticks and sometimes a rocket.
- The End: a glide there is never started (the void rule of docs/nether.md); the planner has no "void below" notion
  beyond the ground height of the target.
- Riding the wind, weather: no model; the server's movement has none either.
- The Nether ceiling check only sees loaded columns (and walks when more than an eighth are unknown).
- Mending by XP was left to a separate piece of work (an XP source, `xp_orb` pickups); it is done (decision 0110), and
  an elytra without Mending is renewed at an anvil (decision 0121).

## Open points: a flight from the box alone

- The corridor's windows under a roof (`flyCave` on, off by default) had no refill (`CorridorProcess.prepare` moved
  rockets into the hotbar and put the elytra on, nothing more), and their proof (`commands-corridor.ts proveWindow`)
  was given the loose count; the box alone was expected to end such a window `no rockets in the hotbar (no rockets)`.
  Closed by the corridor-window addendum above: measured, the proof on 0 rockets failed and every window was walked;
  now a low hand refills before the window, on a cell the cave rules allow.
- A crafted item has no wire item with its NBT until the server sends the slot: a rocket the bot crafts and uses at
  once is turned down once (`fly-truth.ts craftRockets` uses one on the ground for that reason). Since decision 0097
  the crafter writes the recipe output's NBT onto the slot.
- A takeoff decided on the box's 64 that then gets fewer from a partial refill (a `take` refused half-way) flies on
  what it has; the takeoff's own simulation uses at most the first few rockets, so this is not expected to matter, and
  it was not seen.
- `!goto` and `!come` with the box alone and no refill possible walk with the reason in the log only, as for any kit
  that is not ready.

## Addendum: Track FR4 (2026-12-09), the trip around a flight

From the Realm's round 9:

- **No automatic eat during a takeoff or a glide.** An eat 13 ticks after `!fly` was asked held the hand through the
  takeoff, and the first takeoff ended after 10 ticks and flew again. Now no automatic eat starts in the air, and from
  a flight's preparation to its takeoff only an urgent one (food 10 or under, or health under 10: the walk's rule), for
  which the takeoff waits (60 ticks at most). The choice: a hungry bot eats after the landing, since the bite and the
  rockets need the same hand and a slot change cuts the bite; an urgent one eats first, since a flight of minutes at
  low food loses health it may need at the landing.
- **`!status` names the trip in the air.** The flight in the air is an auto process; it now names the process it holds
  the body for (`Process.holdsFor`): `flying to <goal>: cruise, N blocks left, N rockets` and who asked, not `in the
  air ... (by itself)`.
- **The elytra that flies is said.** A better elytra put on at the takeoff's checks, after the flight's first line
  named the one worn, is said: `fly: the elytra I wore (263/432) does not cover this trip: flying on another (432/432)`.
- **The walk's time under a minute is in seconds** (`walking would be ~10 s`; it said `~0 min` of 65 blocks).
- **Out under the sky, one takeoff site.** A walk out whose leg ends under open sky with the takeoff still refused asks
  the takeoff-site search once from there and walks to the site in one go; the legs after it start from half
  `flyRetryBlocks` (the Realm: eight 4-block legs in 22 s under a canopy, each with its takeoff sims).
- **Looked at, not changed: the hilltop takeoff that hurt 2 of 3 times** (0.8 and 0.9, one tick after the first rocket,
  heading 120 from a small platform; once none at the same spot and heading). The log's `heading 90: clear only by
  steering 1 tick; heading 120: clear` is not the tell: the heading clear without steering already wins (glide.ts
  `jumpTakeoff`), and 120 was that heading every time. In the climb after it the server held the body 0.65 to 0.85
  higher than the model, in the hurt takeoff and the unhurt one alike. The cause needs the blocks round the spot or a recording
  of that takeoff.
