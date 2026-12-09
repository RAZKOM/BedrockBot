# 0083: The open-air flight plans with the burn of the rockets at hand (flight v2, Track F10)

Date: 2026-11-12. Status: accepted, behind `flyKitBurn` (default off; on since Track FR5, see the addendum). Builds on
[0082](0082-drawn-entries-and-hops.md) (the addendum, decision 13: the burn is the burn of the rockets at hand, for the
lines under a roof), [0081](0081-drawn-lines.md) (a burning rocket capped at a height whatever its burn: `capPitch`),
[0064](0064-route-landings-and-takeoffs.md) and [0058](0058-flight-planner.md) (the route planner, its burn branches
and its tracker), [0055](0055-terrain-safe-cruise.md) (the terrain floor), [0042](0042-elytra-flight.md) (the addendum:
the cruise's rocket economy). Details and numbers:
[../flight.md](../flight.md) "The open-air flight on the burn of the rockets at hand (Track F10)".

## Context

A rocket a player crafts burns 19 to 31 ticks; the rocket the script API gives the test kit burns 9 to 21, and every
number of the flight in the open was measured with that one. After 0082 the lines under a roof took the kit's burn. The
climb, the cruise, the route planner with its tracker, and the proofs of a takeoff without a line still planned with 9
to 21, on the Realm with rockets that burn ten ticks longer.

What that did was measured before anything was changed. On the Realm the same trip topped 22 to 67 blocks over the
cruise height its plan named, by a different amount each run, and the runs that topped highest took 5 to 8 s longer
(the height has to be flown off before the landing). Three things add up to it, and only the first is the guess the
track began with:

- **The climb's last rocket is flown at the climb pitch for as long as it burns.** The climb hands over when the
  body's rise will carry it to within 3 of its goal, the rocket still burning; every tick of burn after that is a
  block of height. Ten ticks more of burn are ten blocks more.
- **A top-up's pitch is read off a table for 15 ticks of burn.** Asked for 8 blocks over the terrain floor, a crafted
  rocket gave 16 to 18 (the Realm, 7 top-ups); asked for a whole rocket's 31, it gives 36 to 48.
- **A top-up buys a whole rocket's worth whenever the glide ahead is longer than that height can be glided off**,
  whatever the body is short of. A body a few blocks over its glide line with 400 blocks and more to go is bought 31 (a crafted
  rocket: up to 48) and arrives that much over its landing's entry. This is the largest part of the Realm's highest
  flights, and it is not the burn's doing: it costs the plain rocket 20 blocks too.

The terrain floor is not part of it, though the log reads so: the climb goes for the cruise height or the floor the
terrain ahead asks for, whichever is higher, and over hills the floor is up to 20 over the cruise height by design
(a column 200 blocks ahead is cleared by a glide from that much higher).

What is unsafe and not only slow is where a plan or a proof was flown at 9 to 21 through a narrow place: a route
landing and a searched route takeoff, a corridor's windows underground. Their plans branch at 9 and 21 ticks, their
tracker believes a burn over after 21 and stops reading it off the body, and the rocket burns on for up to ten ticks
more. In the open the per-tick path check has the burn right already (the input loop counts the kit's burn since
0082), so a climb or a go-around near terrain is steered clear as before.

## Decisions

1. **One setting, `flyKitBurn`, default off, turns the kit's range on for everything in the open.** Off, or with
   plain rockets in the hotbar, nothing is told to anything and every flight is tick for tick what it was (13 offline
   cases with a hash of every tick's position, the base commit's tree beside this one). The lines under a roof keep
   the kit's burn whatever the setting says (0082). The owner's rule: what changes how the bot flies ships off until it
   has flown on the real terrain.
2. **A burning rocket is flown to the height it was fired for and no higher, however long it burns**
   (`brain.ts`, `KIT_CAP_OVER`; 0081's `capPitch`, for every flight). The look is the one whose rise, were the burn to
   end this tick, coasts to that height: steep while the height is far, flatter as it comes, never down. The rest of a
   long burn is speed, which the cruise turns into height when it is over 1.7 a tick. This and not a pitch tuned to
   the nominal burn: the burn is 19 to 31 and nobody knows which; a tuned pitch leaves 12 ticks of spread, the cap none.
3. **The height a rocket is fired for is what the flight can use**: the climb's goal; what the terrain will ask over
   the glide a whole rocket's height covers (420 blocks for a crafted one, not the floor's 200); what the glide to the
   target needs with its margin and 8 (`KIT_USE_OVER`, the number the economy's last top-up has always aimed for).
   The highest of them, for the climb's last rocket and for every top-up. A whole rocket's worth is bought only by a
   body that far under what it can use. Without the terrain's part a ridge 300 blocks long cost three top-ups of 8
   where the old model's over-long rocket had carried the body across: the setting must not cost rockets.
4. **A top-up's pitch is the one whose shortest burn buys the height asked** (`burn.ts gainPitch`, `rocketGain`: the
   glide formula flown, which at 15 ticks gives the table the cruise has used since 0042's addendum). A longer burn is capped by 2.
5. **The route planner's state carries the kit** (`RouteState.kit`). Every place a burn begins reads it from the
   state: the step, the burn branches (the kit's shortest and longest, and three ticks in from each where the mids are
   swept), the robust check, the replay. So a request's start is enough: it crosses to the worker with the request and
   every state of the plan has it. The tracker makes its states with it and believes the kit's range after its own
   rocket. This and not a field of the request or a module's variable: a state is copied wherever a burn is flown, the
   request is not, and the search runs in another thread.
6. **A proof flies the kit's burns.** A takeoff's simulation flies the nominal burn the brain is told (the jump, the
   ledge, the vertical takeoff, the takeoff sites, a glide down with rockets); a searched way out is planned on the
   kit's range and proven at its nominal, its two ends and three ticks in from each, as the plain rocket's is at 15,
   9, 21, 12, 18. A corridor's windows and the cave shortcut's proof plan and fly the kit's range.
7. **The path check before a rocket flies the kit's nominal burn** (20 ticks ahead, all of them boosted for a crafted
   rocket where five were a glide).
8. **The log says it**: `planned for rockets that burn 19 to 31 (flight duration 1) ticks` on the flight's first line
   when the setting is on and the kit is not plain; and every landing's line has the flight's first top and what the
   climb went for (`max y N (the climb to N, for N)`), setting or not.

## Consequences

- Offline (the brain on the physics, crafted burns drawn by a seeded generator, 30 flights a case, 19 cases): told the
  kit's burn the flights' tops lie in a band half as wide (14.9 blocks against 29.8 on average) and 17 blocks lower
  at its upper end, on the same rockets (3.61 a flight against 3.62) and 6 ticks fewer a flight.
- On the test server with rockets the bot crafted (18 flights a side, 400 and 650 blocks over flat ground and over a
  hill): every flight tops within 12 of its cruise height (0 to 29 over with the setting off), a top-up the terrain
  asks for gains 9 to 14 (17 to 18), on 40 rockets against 38 and 562 ticks a flight against 575; no flight is as slow
  as the off side's three highest.
- A short flight to a cell the brake lands (150 blocks to a hole) is slower told, 311 ticks against 241 offline: untold,
  a long first burn topped high enough for the dive descent, and told every flight circles down. The descent's choice
  between a dive and a circle by the height the body happens to arrive at is the landing's and was not changed.
- A flight whose target moves up in the air (a line into a cave is found while the flight is under way and starts
  higher than the goal's cell) is topped up for it with what the glide can use; untold, the climb's overshoot sometimes
  covered it. Offline that is 0.35 of a rocket more a flight for 30 ticks fewer.
- The corridor's prices (`corridor/cost.ts`) still count a rocket as 31 blocks of height: a crafted one buys 42, so a
  flown leg is priced a little dear. Not changed: it decides walk against fly at the coarse level and errs to the safe
  side.
- The kit is read when the flight takes off. Rockets of another kind taken from a box in flight are flown on the first
  kit's numbers (the input loop still counts each rocket's own burn).
- Flight durations 2 and 3: see the page.
- Not on the Realm yet. The setting is off there until the coordinator has flown it.

## Measured

How it works: [../dev/flight.md](../dev/flight.md) "The open-air flight on the burn of the rockets at hand".

**The Realm's log first** (the live kit; 8 trips into a cave and 3 out of it; heights against the cruise height each
flight's first line names):

| | n | |
|---|---|---|
| the flights' tops over the cruise height, the trips in | 8 | 22, 32, 39, 41, 48, 61, 65, 67 |
| the same, the trips out | 3 | 33, 34, 36 |
| what the terrain floor asked over the cruise height (`terrain ahead: ... needs y N`) | 19 | 11 to 19 |
| a top-up the terrain asked for with the body on its floor (the rule buys the shortfall and 8) | 6 | gained 16, 16, 18, 18, 18, 18, one rocket each |
| the three highest flights | 3 | twice `gained 63` and `64 blocks ..., 2 rockets`, once no terrain line at all |

The same trip topped 22 to 67 blocks over its cruise height, by a different amount each run, and the runs that topped
highest took 5 to 8 s longer. Asked for the terrain's 8 to 14, a top-up gave 16 to 18 on the Realm and 17 to 18 on the
test server (5 of 5 flights over the hill below; plain rockets 11 to 13). Reproduced offline (`scripts/open-burn-probe.ts`:
the brain on the physics, each rocket's burn drawn from 19 to 31 by a seeded generator, a burn's end seen two ticks late
as the input loop sees it): 650 blocks over flat ground, 30 flights, the tops 1 to 34 over the cruise height (plain
rockets: 1 to 21); with the target moved up in the air, 24 to 61. On the test server with rockets crafted by the bot: 0
to 29 over on flat ground, 15 to 27 over a hill.

**Offline** (`scripts/open-burn-probe.ts`, crafted burns, 30 flights a case, the PC). The flight's top over its cruise
height, the rockets and the ticks a flight (means), the brain untold (`flyKitBurn` off) and told. `ridge`: 47 high from
180 to 480 out; `hill`: 47 high from 300 to 360 out; `step`: the goal's side 30 higher from 400 out on; `far`: flat,
and the climb may go only 40 over its start (the cruise is under the glide's line and is topped up on the way: the tops
are the top-ups').

| case | blocks | untold: top over the cruise | rockets | ticks | told: top over the cruise | rockets | ticks |
|---|---|---|---|---|---|---|---|
| flat | 400 | -1 to 31 | 1.60 | 389 | -4 to 13 | 1.60 | 388 |
| flat | 650 | 1 to 34 | 2.50 | 553 | -2 to 14 | 2.50 | 549 |
| flat | 1000 | 2 to 33 | 3.60 | 792 | -3 to 16 | 3.60 | 778 |
| flat | 1500 | 34 to 67 | 5.20 | 1128 | 30 to 46 | 5.20 | 1119 |
| ridge | 650 | 15 to 34 | 3.40 | 555 | 21 to 32 | 3.20 | 567 |
| hill | 400 | 29 to 46 | 3.00 | 798 | 28 to 40 | 3.00 | 790 |
| hill | 650 | 12 to 34 | 3.00 | 532 | 11 to 21 | 3.00 | 525 |
| step | 400 | -3 to 29 | 2.30 | 397 | -3 to 12 | 2.30 | 394 |
| step | 650 | -1 to 28 | 3.20 | 562 | -3 to 13 | 3.20 | 556 |
| step | 1000 | 15 to 47 | 4.40 | 797 | 11 to 29 | 4.40 | 789 |
| step | 1500 | 60 to 91 | 6.00 | 1131 | 58 to 71 | 6.00 | 1122 |
| far | 400 | 8 to 39 | 1.60 | 389 | 4 to 13 | 1.60 | 398 |
| far | 650 | 37 to 70 | 2.50 | 553 | 34 to 48 | 2.50 | 550 |
| far | 1000 | 69 to 100 | 3.60 | 792 | 64 to 79 | 3.60 | 778 |
| far | 1500 | 114 to 147 | 5.20 | 1128 | 110 to 126 | 5.20 | 1119 |

(The ridge and the hill at 1000 and 1500 fly as the flat ground does: the cruise height is over them. 19 cases with
those.) Over the 19 cases, 570 flights a side, every one landed and none met anything: the band of the tops is 14.9
blocks wide told against 29.8 untold, its upper end 17.3 lower; 3.61 rockets a flight against 3.62; 748 ticks against
754. Over the ridge at 650 the told flights are 12 ticks slower: one top-up there carries the whole ridge, the body
arrives over the goal as high as untold, and the difference is the descent.

With a target that moves up in the air (`--retarget 42`: 120 ticks in, the target becomes a point 42 over the ground 60
blocks before the goal, as a line into a cave takes a flight over; the flight is measured to its approach):

| case | untold: top over the cruise | rockets | ticks | told: top over the cruise | rockets | ticks |
|---|---|---|---|---|---|---|
| flat 650 | 24 to 61 | 3.10 | 445 | 32 to 39 | 3.50 | 425 |
| ridge 650 | 17 to 65 | 3.70 | 434 | 24 to 33 | 3.20 | 440 |

Told, the top-up for the new target is what the glide to it can use and the flights top within 9 of each other; untold
a whole rocket goes on top. On flat ground told costs 0.4 of a rocket more a flight: untold, the climb's overshoot
sometimes covered the new target and no top-up was needed. Plain rockets, nothing told, the same cases for reference:
flat 650 tops 1 to 21 over the cruise height on 3.6 rockets in 555 ticks. Flight durations 2 and 3 with the burns
`burn.ts` extrapolates (8 cases, 240 flights a side): the band 35 wide untold and 12 told, the same rockets, 645 ticks
against 665.

**A short flight to a cell the brake lands** (`scripts/route-land-probe.ts --case hole1`, 150 blocks to a 1 x 1 hole,
169 pairs of crafted burns) is the case that is slower told: 311 ticks against 241. Untold, a first rocket of 24 ticks
or more tops high enough for the dive descent (104 of 169 flights dive and take 172 to 202 ticks; the rest circle and
take 312 to 339); told, the top is 3 lower, no flight dives and every one circles (290 to 321).

**On the server** (bds-fly, BDS 1.26.60.6, `test/e2e/fly-open.test.ts`, 2026-11-13). `FLY_ROCKETS=crafted`: the
rockets crafted by the bot (flight duration 1). `FLY_KIT_BURN=1`: `flyKitBurn` on. One bot flies `!fly` to a ground
cell, 6 runs a case (3 for plain rockets with the setting on), the same area for every series. Heights over the start.
The cruise height planned is 48.2 for 400 blocks and 76.0 for 650; the hill (47 high across the way from 250 to 330
out) is not known at the takeoff: its chunks come in flight and the terrain floor asks then. Every flight of every
series landed within 1 of its cell with no damage.

| case | rockets, `flyKitBurn` | n | the flight's top over the cruise height | rockets a flight (climb / cruise) | ticks: least to most (mean) | a terrain top-up gained |
|---|---|---|---|---|---|---|
| 400 flat | plain, off | 6 | 2.6 to 11.1 | 2.00 (2.00 / 0) | 407 to 499 (463) | |
| 400 flat | plain, on | 3 | 7.9 to 9.5 | 2.00 (2.00 / 0) | 485 to 490 (487) | |
| 400 flat | crafted, off | 6 | 1.2 to 28.8 | 1.17 (1.00 / 0.17) | 387 to 627 (461) | |
| 400 flat | **crafted, on** | 6 | -1.3 to 11.5 | 1.33 (1.17 / 0.17) | 444 to 506 (463) | |
| 650 flat | plain, off | 6 | 1.9 to 17.8 | 3.33 (3.17 / 0.17) | 572 to 761 (671) | |
| 650 flat | plain, on | 3 | 1.6 to 17.3 | 3.67 (3.00 / 0.67) | 646 to 759 (720) | |
| 650 flat | crafted, off | 6 | 0.3 to 26.0 | 2.17 (2.00 / 0.17) | 563 to 823 (664) | |
| 650 flat | **crafted, on** | 6 | 2.4 to 10.6 | 2.00 (2.00 / 0) | 646 to 714 (673) | |
| 650, the hill | plain, off | 6 | 9.0 to 21.4 | 4.17 (3.00 / 1.17) | 556 to 816 (641) | 11, 12, 12, 13 |
| 650, the hill | plain, on | 3 | 10.6 to 21.1 | 4.00 (3.00 / 1.00) | 564 to 782 (642) | 14 |
| 650, the hill | crafted, off | 6 | 14.8 to 27.2 | 3.00 (2.00 / 1.00) | 545 to 830 (601) | 17, 18, 18, 18, 18 |
| 650, the hill | **crafted, on** | 6 | 6.5 to 10.0 | 3.33 (2.00 / 1.33) | 539 to 564 (551) | 9, 9, 10, 10, 11, 14 |

With crafted rockets, 18 flights a side:

- **The top**: with the setting on every flight tops within 12 of its cruise height (-1.3 to 11.5); off, 0.3 to 28.8,
  and each case has a flight 26 to 29 over. The first top against what the climb went for (the landing line's `the
  climb to N, for N`): -1.6 to 11.5 on, 0.3 to 28.8 off.
- **Rockets**: 40 on against 38 off. Two of the six flights over the hill took a second top-up: their first one (for the
  glide line) went before the hill's chunks had come, and the hill then asked for its own. Where the terrain is known at
  the takeoff, as it is on the Realm from the world cache, the first top-up counts it in.
- **Time**: 562 ticks a flight on against 575 off (the means of the three cases: 463, 673, 551 against 461, 664, 601).
  The slowest flight is 714 ticks on and 830 off: off, the flights that top 26 to 29 over take 627, 823 and 830 ticks
  (a circle from 52 to 55 over the goal). On flat ground 650 blocks out none of the six flights on found a dive (two of
  six off and two of six with plain rockets did, and took 563 to 607 ticks): the six circle from 29 to 37 over the goal
  in 646 to 714. Which descent is flown decides a trip's time by 5 to 10 s and is the landing's choice.
- **A terrain top-up** gains 9 to 14 on where it gained 17 to 18 off (the Realm's 16 to 18).

**The route planner on the server with crafted rockets** (one series a side; `fly-route.test.ts` on bds-fly3: the 3 x 3
tunnel, the 2 x 2 S-bend and the staircase twice each; `fly-route-land.test.ts` on bds-fly2: 7 cells with 2 landings
each and the takeoffs out):

| | `flyKitBurn` off | on |
|---|---|---|
| the tunnel | 2 of 2 through in 42 and 43 ticks; the first plan 38 ticks, 406 expanded in 120 ms | 2 of 2 through in 49 and 50 ticks; the first plan 43 ticks, 706 expanded in 212 ms |
| the staircase | 2 of 2 in 25 and 26 ticks on 2 rockets | 2 of 2 in 24 ticks on 1 rocket |
| the S-bend | 0 of 2 through: down in the bore after 68 and 166 ticks, the second with 2 local hits and 2.0 damage (`flyIntoWall`) | 0 of 2 through: down in the bore after 111 and 124 ticks, 25 and 6 touches of the bore in the local model, no damage |
| the route landings and the takeoffs out | 20 of 20 on their cells, no damage | 20 of 20 on their cells, no damage |

With plain rockets the S-bend is flown whole once in two (the gate's run below: 57 ticks, and down after 84). Told, the
tunnel's plan is longer and its search costs more (the branches run ten ticks longer); the staircase needs one rocket.
In the hole 2 deep the landings take 322 and 326 ticks on where they take 194 and 207 off (the dive that is not found).

**The regressions.** Tick for tick with plain rockets: the base commit's `bot/src` and `bot/scripts` beside the new
tree's, the same probes run on both, the outputs compared with the milliseconds taken out; 13 cases, every one the same:
the route landings (the stacked platforms to the hand-over at 169 pairs of burns; whole flights onto the stack, the
hole, the room and the cliff 300 out); 180 open-air flights of the probe with plain rockets and 36 with crafted ones
untold, a hash of every tick's position each; and on a private cave fixture the learned exit and its proof, the learned
entry's cases, the drawn exit from the cave's start at every burn, the drawn exits from the deep cave at radius 400, the
drawn entry's arrivals, and a hop at every burn.

The gates (the final tree, by exit code; the PC, plain rockets, the setting off):

| suite | result |
|---|---|
| `pnpm lint` (the PC) | exit 0 |
| the unit suite, `pnpm -r test`, on the test host (`node scripts/mac-run.mjs --name f10 -- pnpm -r test`) | three in a row on the final tree, exit 0, 0, 0 (2 549 passed, 1 skipped, 125 to 126 s). One run before them ended exit 1 with no test failed: a vitest worker died with SIGTRAP inside the walking code's `nav-worker.test.ts` |
| the unit suite on the PC | exit 1 in four runs of four, each at the walking code's wall-clock test (`astar.test.ts`: 1000 paths, p99 under 50 ms; 62 to 75 ms inside the whole suite on this PC, 14 ms alone), twice with one more walking test beside it. The base commit's tree fails the same test there in two runs of three. The suite's 30 flight files pass there alone (342 tests) |
| fly-route-land (bds-fly3), six runs in a row, nothing else running | exit 0 six times (7 of 7 each) |
| fly-route-land, a first series of six beside two other servers' suites and the offline probes | exit 1, 0, 0, 0, 0, 0: run 1 failed at the pocket's second landing (a flare that went around once and came down 2.4 from the cell, 1 damage). The pocket flown 24 times more on this tree and 24 times on the base commit's, at the same time on two servers: 24 of 24 on the cell on each |
| fly-route (bds-fly3) | exit 0 (3 of 3; the tunnel and the staircase 2 of 2 through, the S-bend once in two) |
| fly-walk (bds-fly2) | 4 runs, exit 0 four times |
| fly-cave trip C with the recordings (`FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1`, 3 runs) | exit 0: 3 of 3 along the recorded entry in 45.5 to 46.2 s, no damage |
| the round trip (`FLY_CAVE_ONLY=round`, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1 FLY_CAVE_EXIT=1`, 3 runs) | exit 0: in 3 of 3 (46.1 to 46.9 s); out 3 of 3, twice along the recorded line (63.3 and 65.7 s) and once by a vertical takeoff 12 blocks from where it stood (118.3 s); no damage |
| tripOut along the drawn line (`FLY_CAVE_EXIT=1`, no recordings, 3 runs) | exit 0: 3 of 3 in 59.3 to 61.6 s, no damage |

The cave trips flew the replica that stands on bds-fly2 with a fixture exported the day before (`FLY_CAVE_REUSE=1`).

**The cost of the kit's range to the search** (the test host, the live bot's CPU policy, the live budgets): the route
search with the kit's range in its start state against the plain one (`scripts/route-plan-probe.ts`: the first plan of
each of the 23 standard courses at 800 ms and 40 000 nodes): 10 of 23 complete either way, the same ten; 620 to 2 780
expansions a second with the plain range and 740 to 2 860 with the kit's; where the plans differ the kit's use a
rocket fewer (the climb, the staircase). A searched takeoff's decision, its plan and its proof's five simulations
(`scripts/route-takeoff-probe.ts --ms 800 --nodes 40000`, one run each): 153, 309 and 316 ms told nothing and 250, 382
and 416 ms told the kit's burn, for the slab under a cliff, the room and the hole. A route landing's plan
(`scripts/route-land-probe.ts`): the stack 210 nodes in 26 ms and 32 ms, the room 2 237 nodes in 107 ms and 136 ms.

**On the Realm** (the live kit, five runs a side): `!test cavestart 5 from home` and `!test goto home from cave_start 5`
with `flyKitBurn off`, then both again with it on, one after the other the same night. With it on every flight's first
line ended `; planned for rockets that burn 19 to 31 (flight duration 1) ticks`.

| trip | setting | arrived | seconds | the first top over what the climb went for | `max y` apart | rockets | ticks |
|---|---|---|---|---|---|---|---|
| home to the cave | off | 5 of 5 | 48, 45, 45, 49, 44 | 21.6, 15.9, 12.6, 55.8, 12.1 | 40.9 | 4 each (20) | 519 to 620 |
| home to the cave | on | 5 of 5 | 47, 46, 50, 46, 46 | 7.8, 11.8, 10.8, 23.6, 24.9 | 13.9 | 3, 4, 3, 4, 3 (17) | 524 to 604 |
| the cave to home | off | 5 of 5 | 64, 61, 65, 62, 61 | 14.9, 7.9, 6.5, 9.8, 11.7 | 5.1 | 4 each | 790 to 860 |
| the cave to home | on | 4 of 5 (the fifth: the walk after the landing, below) | 59, 61, 62, 63 | 14.0, 13.1, 11.6, 12.5, 11.6 | 4.0 | 4 each | 827 to 845 |

No damage in a flight on either side, no go-around, no `roof`.

- **Into the cave the tops are closer together and three rockets fewer are used in five flights; the trip takes the
  same time** (46.9 s a run against 46.3 s). The one very high flight of the off side (55.8 over, 620 ticks, 49 s) has
  no like on the on side, but two of its five flights still topped 24 and 25 over what the climb went for, not the 12
  the test server gave: their terrain top-ups say `gained 35` and `gained 37 blocks`. The slowest run of the on side
  (50 s, 604 ticks) is one of its lowest: the time of this trip is not the top's alone.
- **Out of the cave nothing changes** that five runs can show: the same tops, rockets and ticks. A terrain top-up gained
  12 to 17 on and 14 to 18 off.
- So on the real terrain the setting saves some rockets and some height and no time. It stays off: the short flight to
  a precise cell is slower with it, and a corridor's windows have not flown with it.
- **The first flight after the restart** (off side, run 1): `the rocket used at tick 9 fired nothing (no rocket entity
  in 5 ticks): its boost taken back`, the flight came down where it began after 16 ticks and flew again at once (the
  run arrived in 48 s). The rockets had just been taken from a box (the dud first rocket, decision 0042 "Measured: the
  first rocket after the kit moved rockets").
- **The landing at home** (both sides, not this decision's): every flight home ended `landed_off` 8 to 12 blocks from
  the goal, five of ten on the top of a fence or a like block (the feet at a half height). The walk from there is a drop
  of up to 1.3 HP, and once the goto found `no standable node` on the fence's top and answered unreachable
  (docs/dev/pathfinding.md "A fall closed for a moment", its Realm runs). The landing's choice of that spot (decision 0084, `flyLandOver`) and a goto's
  start from a fence's top were both open then.

## Open points

- **On the Realm the gain is small** (closer tops and fewer rockets into the cave, no time, nothing out of it; five runs
  a side). The setting is off there and by default.
- **A short flight to a cell the brake lands is slower told** (no dive is found from the lower top). The descent
  chooses between a dive and a circle by the height the body happens to arrive at, and a flight that arrives between
  "low enough to go straight in" and "high enough to dive" circles: on the server every flat flight of 650 blocks
  arrives there, told or not.
- **A flight to a goal with a way in is planned to the goal's cell**, and learns of the line's higher start in the air:
  one top-up a trip that a cruise height planned for the line's start would make part of the climb.
- **The economy's whole-rocket rule over-buys for the plain rocket too** (20 blocks when the body is near its line with
  a long glide ahead). Left as it is for plain rockets: the rule is tick for tick.
- **The band's upper end is the cruise's own**: a capped burn leaves the body fast, and over 1.7 a tick the cruise turns
  the speed into height (up to 6 blocks).
- **Flight durations 2 and 3** are an extrapolation.
- **The kit is read at the takeoff.** Rockets of another kind taken from a box in flight are planned as the first kind.
- **`corridor/cost.ts`** still prices a rocket as 31 blocks of height.
- **A corridor's windows with crafted rockets were not flown** with the setting on or off (the cave replica's windows
  need `flyCave` and the corridor; the trips there fly the lines): the kit reaches their trackers and proofs by the same
  state field the tunnels above flew with.

## Addendum: Track FR5 (2026-12-09), on by default

The rockets the bot makes are crafted (flight duration 1, the only recipe the server has), so with the setting off every
flight in the open planned a burn of 9 to 21 ticks for a rocket that burns 19 to 31. The brief of Track FR5 decided
that the flight reads the rockets it carries and plans on their burn by default: `flyKitBurn` is on by default
(`config/settings.ts`). Nothing else changed: plain rockets in the hotbar tell nothing, so a flight on them is tick
for tick what it was, and the lines under a roof read the kit's burn as before (0082).

**The setting stays**, as an off switch: the short flight to a cell the brake lands ("Open points") was slower told,
and a flight that needs the old plan can be compared with `!set flyKitBurn off`. A settings file that holds `false`
from an earlier `!set` keeps the setting off; `!set flyKitBurn default` takes the new default. The e2e suites fly with
it on; `FLY_KIT_BURN=0` turns it off for every flight suite (`fly-truth.ts`).

**Measured** on the test server (flat, crafted rockets, one trip a distance, `fly-long.test.ts` `measure`): the top
over the cruise height, the time to the goal, the rockets and the elytra's uses.

| Trip | Off (base source) | Off (this source) | On |
| --- | --- | --- | --- |
| 250 blocks | | 14.5 over, 16 s, 1 rocket, 11 uses | |
| 500 blocks | 20.6 over, 37 s, 2, 32 | 26.9 over, 39 s, 2, 34 | 14.0 over, 34 s, 2, 29 |
| 1 000 blocks | 6.2 over, 49 s, 3, 45 | 3.4 over, 48 s, 3, 46 | 11.5 over, 51 s, 3, 44 |
| 3 000 blocks | 176 over, 112 s, 9, 107 | 171 over, 110 s, 9, 107 | 170 over, 117 s, 9, 116 |

The 500-block trip, whose climb is one rocket, gains what the decision was for: the top 14 over its cruise height
against 21 and 27, 3 to 5 s and 3 to 5 uses less. At 1 000 blocks and more the trip's own top-ups and its long climb
(the 3 000-block trip climbs far over its cruise height for the glide on purpose, both sides alike) set the numbers:
the rockets are the same. The 3 000-block trip on took 7 s and 9 uses more: it came down by a spiral where both off
trips dived (2 269 ticks against 2 148), the descent's choice by the height the body arrives at ("Open points"), one
trip a side. Every trip landed on its goal.
