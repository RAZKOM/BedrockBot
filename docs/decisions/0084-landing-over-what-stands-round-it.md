# 0084: A flight comes down on the landing it chose (flight v2, Track F11)

Date: 2026-11-13. Status: accepted, `flyLandOver` default on. Builds on [0042](0042-elytra-flight.md) (the addendum:
the descent geometry, a circle chosen by the columns round the target), [0047](0047-flight-landing-v3.md) (the landing
search: a live, dry, sound cell with a confirmed walk), [0057](0057-flight-manoeuvres.md) (the brake / elevator
landing, a shaft's rim), [0074](0074-cave-entry.md) (a rim the caller knows: the brake over a wide opening and the
elevator down), [0076](0076-land-by-time.md) (the nearest safe ground as a priced landing). Details and numbers:
[../flight.md](../flight.md) "The flight comes down where it planned to (Track F11)".

## Context

On the Realm (2026-11-13) ten flights home of ten ended `landed_off`, 8 to 12 blocks from the centre of the landing
the search had chosen, standing 2 to 9 blocks over its floor on the roofs, a slab and a trapdoor round it. The walk
from there cost up to 1.3 HP and once could not start. Nothing in the log said why.

The landing was a good one: an open floor of 63 cells with a confirmed walk. The flight arrived 62 to 72 blocks over
it (the goal's ground loads late and the flight holds high until the search has answered), and came down in the
descent circle round it. Three things in that circle add up to the ten flights:

- **The circle's fit asks about the wrong height.** `spiralFit` takes the largest circle whose columns are lower than
  the height the circle begins at, less 3: 13 over the landing's floor. Anything whose top is up to 12 over the floor
  under the circle counts as free.
- **The circle is flown to 6 over the floor.** It is left heading at the target at least 28 blocks out, or 10 under its
  exit height whatever the heading. A circle round the target itself has a radius of 24 at most, so the first rule can
  never be met: it is always flown to the second, which is 6 over the floor.
- **Between 6 and 13 over the floor nothing looks under the body.** The path check looks ahead along the look; a body
  that sinks in a level circle meets what is under it from above. On the server a glide ends the tick the body
  touches a block's top, the brain takes "standing after a glide" for the end of the flight, and a flight that ends
  off its target with no reason of its own is `landed_off`. No rule had fired, so no line was written.

A circle of radius 10 was all that fitted there (one thing just outside it is higher than where the circle begins);
roofs 5 to 12 over the landing's floor stand under it.

The same flights offline (the brain on the physics over the world cache's extract of the place, from the Realm's
heading): 0 of 12 on the landing, 9.0 to 10.1 from its centre, 5 to 8 over its floor; round the compass 9 of 48.

The landing search does not look at the descent at all: it simulates the approach from 56 blocks out at the approach
entry's height along four bearings, which is how a flight that arrives low comes in. It was right about that approach.

## Decisions

1. **A descent circle is never flown lower than 3 over the highest column under it** (`plan.ts spiralTops`,
   `spiralFloor`, `SPIRAL_CLEAR.over`; "under it": within the berth of 4 either side of the radius). The fit is left as
   it is: it chooses the radius by where the circle begins; the floor says where it ends. 3 and not 1: the body is 0.6
   high and sinks up to 0.2 a tick, the column tops come from cells, and a fence or a wall stands half a block over its
   cell. A circle beside the approach line (the tangent circles) gets this floor and nothing else.
2. **A circle round the target is left higher still, by the way in**: 2.5 for the quarter turn from the circle's
   heading to the centre's and 0.26 for every block of radius (a glide at 0.65 a tick sinks 0.17), and over the highest
   column inside the circle as well as under it. So the body is still over everything it has to cross when it arrives
   over the landing's own cells.
3. **Left at that floor, the landing is flown as a floor under a rim** (`brain.ts leftOver`): the target gets `rim`,
   the feet height of the highest column under or inside the circle, and the landing family is the brake / elevator's
   alone, as it is for a shaft's floor (0057) and a pit's (0074): in over what stands round the landing, the brake over
   the centre, straight down. A go-around is flown over the rim. This and not a new manoeuvre: the elevator is the
   landing this code already flies where a floor lies under its surroundings, it needs no room round the landing, and
   its touchdown is the softest the bot has (0.15 to 0.34 a tick down, standing still).
4. **Under that rim only over the landing's own cells** (`LandingTarget.rimWithin`, `rimReach`, `RIM_OVER` 1.5): a plan
   of the brake that sinks under the rim plus 1.5 farther from the centre than the nearest column that is not a cell of
   the landing (less the body's half width) is a wall to the planner, whatever the cell model says of the way. Without
   it the planner takes the steepest way in the cells allow (a plan's cost is its time) and passes roofs and fence
   lines at its berth of 0.4; a fence's top is 0.5 over its cell. A shaft and a pit keep the cell model alone: their
   walls are the cells.
5. **Nothing changes where nothing stands under the circle**: columns up to 2 over the landing's floor under a circle
   round it (open ground, a fence on it) leave the circle and the landing as they were, tick for tick (the flare from
   6 over the floor was measured there), and so does a wall inside the circle that is not under it. A flight that
   arrives low and comes straight in is not touched either: its approach is the one the search simulated.
6. **The nearest safe ground is ground** (`ground.ts`, `commands-fly.ts groundAt`): not a block a body does not stand
   on as on a floor (`standsOn`: collision boxes that reach over the cell, as a fence's, a wall's and a gate's do, or a
   top face under half a block wide), and not a perch (`perched`): a top with a dry floor more than a safe fall under
   it within 8 blocks that no walk leads down to (a flood over the column tops, a block up or up to 3 down a step).
   A stepped roof has "level neighbours" as a field has; a hillside walks down; a platform over the sea has no floor
   in reach and stays ground. The takeoff sites ask without these rules (a ledge is a good place to fly from). The
   landing search's cells get the first rule (`Floor.post`): a floor on a fence is a way for the walk and no cell.
7. **A flight that ends off its landing says so in words**: `FlightEnd.why`, on the `flight: ended (landed_off)` line:
   the phase the glide ended in, what the body stands on against the model's top of that column, how far from the
   landing and how high over its floor, and what the phase needed.
8. **One setting, `flyLandOver`, default on.** On by default because the change keeps the descent the flight uses (the
   circle, then a landing family the cost already picks where the flare cannot land), touches down slower than the
   flare does, and takes the body out of the one place it was being hurt; off, the circle and the nearest safe ground
   are what they were. With `flyLandStyle flare` it is off as well (what the circle is left for is the brake's landing).

## Rejected

- **A smaller or offset circle.** The radius is already the largest that fits; a smaller one is under the same roofs,
  and a circle offset to open ground only moves the question to the way from there to the landing.
- **Fitting the circle against the height it ends at.** At 6 over the floor nearly nothing fits round a landing between
  buildings or trees; the flight would fall back to the circle beside the approach line and the flare from 30 to 80
  blocks out along a line that crosses the same roofs low.
- **A landing score that knows the descent.** The descent depends on the height the flight happens to arrive at, which
  the search does not know, and the landing here was the right one. With the elevator every open floor the search
  confirms can be come down on from above.
- **Straight down from the cruise height with no circle.** The elevator would do it (0.34 a tick at pitch 30, faster
  than the circle's 0.18), but 60 blocks of elevator have flown nowhere but offline; the circle is the measured way
  down and is kept for the height that is free.

## Consequences

- Offline on the extract of the place (the Realm's heading and seven more, arriving 60 over the landing and higher,
  crafted and plain burns, told and untold: 180 flights): every flight stands on the landing's floor at its centre
  with no damage and no hit, by the brake, with no go-around; before, 0 of 12 from the Realm's heading and 9 or 10 of
  48 round the compass. The flights are not longer (424 ticks against 416 from the Realm's heading, 488 against 492
  round the compass). On 24 other open cells of the place as the landing: 23 of 24, against 18.
- On the test server, a yard between roofs and real fence lines: 10 flights of 10 to a goal under a roof beside it
  stand on the landing the search chose, 0.00 to 0.02 from its centre, with no damage, and walk in; with the descent
  as it was, 0 of 10 (see the page).
- Flights with nothing over 2 under their circle, and every flight that does not circle, are the same tick for tick
  (14 offline cases, the base commit's tree beside this one).
- A landing with roofs or trees round it is flown by the brake and the elevator, not the flare, whenever the flight
  arrives high. On hills that is most landings: the ground uphill of a landing is "what stands round it" too. The
  elevator's last blocks take 3 to 6 s where the flare's take 1 to 2.
- The elevator comes down on the landing's centre, which for a walk landing is the cell the search chose: the one with
  the shortest walk, often at the landing's edge nearest the goal. On the test server it stood one block from a wall 6
  high and landed 0.02 from the centre.
- The column tops are the model's. A block the live model does not have under the circle (a chunk that loaded wrong, a
  build since the cache was written where only the cache is known) is still flown into; the end's line now says
  that the body stands over or under the model's top.
- On the Realm (2026-11-13): the landing at home 5 of 5 at its centre by the brake with no damage, 63.4 s a run
  against 62.5 s before; with the setting off 1 of 3. No other landing has been watched there.

## Measured

How it works: [../dev/flight-landing.md](../dev/flight-landing.md) "Coming down on the chosen landing".

**The Realm's log first** (ten `!test goto home` flights, the live kit, crafted rockets). The goal is under a roof.
Every flight's search chose the same landing, an open floor of 63 cells with a walk of 13 s to the goal, and every
flight was retargeted to it from a hold over the goal (20 to 43 ticks of holding). Every flight says
`descent spiral r10 at 0 out from N above` with N 62 to 72, and ended:

| | |
|---|---|
| from the landing's centre | 8.0 to 11.7 blocks (ten of ten outside its cells) |
| over the landing's floor | 2.0 to 9.0: a whole number four times (a block's top), a half five times (a fence's top or a slab's), 0.18 over a whole once (a thin block's) |
| touchdown | 0.13 to 0.29 a tick down, 0.05 to 0.65 a tick along |
| the flight's lines | no go-around, no `landing price`, no `land now`, no `roof`: `flight: ended (landed_off)` and nothing else |

**Offline, before** (`scripts/land-site-probe.ts --old`: the brain on stepBody over the world cache's extract of the
place; the body starts in the cruise 170 blocks before the goal, the target holds over the goal and becomes the
landing 20 or 40 ticks into the hold; crafted burns, the brain told nothing; the PC). The landing the search's own
code builds from the extract has the Realm's 63 cells. From the Realm's heading, arriving 60 to 74 over the landing:

| n | on the landing's floor | from its centre | over its floor | touchdown down / along | how it ended |
|---|---|---|---|---|---|
| 12 | 0 | 9.0 to 10.1 | 5.0 to 8.0 | 0.18 to 0.29 / 0.13 to 0.67 | every one `spiral r10 at 0 out`; 8 in the circle, 4 in the approach just out of it; 4 with damage (up to 2.8, a wall met in the last ticks) |

The same circle, radius, distances, heights and touchdown as on the Realm. Two ends: in the circle, on a roof 7 to 9
over the floor; or just out of it (6 over the floor, 10 out), where the flare and the brake have no plan (`wall`) and
the body settles on what is under it within about a second (in the flight traced, 20 ticks, the priced `land now`
said on the way).

**Offline, before and after** (the brain on stepBody over the extract, the body taken up in the cruise 170 blocks out,
60 to 74 over the landing, higher where a hill on that heading asks for it: up to 142; the landing as the search
builds it, 63 cells). `the Realm's heading`: 12 flights (three heights, the landing known 20 or 40 ticks into the
hold, two seeds). `round the compass`: that heading and seven more 45 degrees apart, 6 flights each. Each rocket's
burn is drawn from the kit's range; `told`: the brain plans with the kit's range (`flyKitBurn`). Damage is what the
server would count (a wall met in the glide, the fall counted while gliding); a hit is a wall or a ceiling met in the
air.

| approaches | n | before: on the landing's floor (within 2 of its centre) | before: the others stood | before: flights with damage, hits | after: on the floor within 2 | after: touchdown down / along | after: damage, hits | ticks a flight, before / after |
|---|---|---|---|---|---|---|---|---|
| the Realm's heading, crafted | 12 | 0 | 9.0 to 10.1 from the centre, 5 to 8 over the floor | 4 (up to 2.8), 32 | 12 | 0.18 to 0.30 / 0.01 | 0, 0 | 416 / 424 |
| round the compass, crafted | 48 | 9 (8) | 2.1 to 11.5, 1 to 9 over | 12 (up to 3.0), 83 | 48 | 0.15 to 0.30 / 0.00 to 0.02 | 0, 0 | 492 / 488 |
| round the compass, plain | 48 | 9 (8) | 7.3 to 11.5, 2 to 9 over | 12 (up to 2.8), 80 | 48 | 0.15 to 0.30 / 0.00 to 0.01 | 0, 0 | 480 / 476 |
| round the compass, crafted, told | 48 | 10 (9) | 7.3 to 11.5, 2 to 9 over | 11 (up to 2.9), 69 | 48 | 0.15 to 0.30 / 0.00 to 0.01 | 0, 0 | 457 / 452 |
| round the compass, crafted, the landing known from the start (no hold) | 24 | 4 (4) | 7.5 to 11.1, 2 to 9 over | 6 (up to 2.7), 64 | 24 | 0.15 to 0.30 / 0.01 | 0, 0 | 451 / 446 |
| 24 other open cells of the place as the landing (every k-th of the search's candidates, the cells round each), the Realm's heading | 24 | 18 (16) | | 2 (up to 2.4), 12 | 23 | 0.09 to 0.30 / 0.00 to 0.35 | 0, 0 | 484 / 446 |

After, every flight onto the Realm's landing stands 0.0 from its centre (the elevator keeps station over it), by the
brake in all 180, with no go-around and no rocket more; the elevator's last blocks take the ticks the circle's last
laps took. The one flight of the last row not on its landing is the same flight before and after: no circle fits
round that cell, the circle beside the approach line is left, neither family has a plan from there, and the priced
`land now` puts the body on flat ground 15 blocks from the cell at its own height, with its line (a cell the search
would not have offered: its approach simulation is not run by the probe's `--sites`). Of the 23 others, 22 are flown
by the brake over what stands round them and one by the flare (nothing over 2 under its circle). On the slopes of the
place 22 of those 23 are the brake's.

A forced landing (`!land`) on the unit test's yard, a flight on its way to a target far beyond told to land 30 blocks
before, 15 before, over and 15 past the yard: before, the first comes down in the circle on a roof 8 over the ground;
after, all four stand on the ground the forced landing chose, no hit, in 485 to 555 ticks (before: 471 to 555).

**The cost** (`node scripts/mac-run.mjs --name f11 --as-live -- ... node scripts/land-site-probe.ts --headings compass
--n 1 --quiet --time` on the test host under the live bot's CPU policy, the fixture copied there with `mac-run.mjs
private`; 48 flights a run, three runs a side; the brain's step and the body's):

| | a tick on average | the longest tick of a run |
|---|---|---|
| before (`--old`) | 0.057 to 0.058 ms | 16.9 to 26.9 ms |
| after | 0.287 to 0.288 ms | 27.6 to 34.5 ms |

The average is the brake's planner, which now runs for the last 60 to 90 ticks of every landing where the flights
before ended on a roof within a few ticks of the approach; the longest tick is a planner's first (the flare's before,
the brake's with a sink of 20 blocks to simulate after).

**On the server** (bds-fly, BDS 1.26.60.6, `test/e2e/fly-yard.test.ts`). A yard built with the truth pack on the flat
world: 14 x 14 of ground, closed all round by a house with a stepped roof 7 to 10 high, a block 6 high with a part 12
high, real oak fences along the two other sides and in the corners, a small building 5 to 7 high inside it and a tower
25 high on the house (so the circle round a landing by the block fits at radius 10). The goal is the end of a passage
inside the block, 16 blocks of walk from its mouth in the yard: under a roof, so the landing is a walk landing of the
yard's cells by that mouth (10 or 14 cells, its centre one block from the block's wall). Every flight starts on a
pillar 70 over the yard, 150 blocks east of it, with `!fly`, and arrives 70 to 75 over its landing. `near` is an exact
landing (half 1) three blocks from the block, where a circle of 8 fits; `mid` one in the middle of the yard, where none
fits (the tower is 9 blocks away) and the flight takes the circle beside the approach line.

| flights | rockets | n | `flight: landed`, on the yard's floor | from the landing's centre | touchdown down / along | damage | landing | ticks | the walk in |
|---|---|---|---|---|---|---|---|---|---|
| `goal`, before (`FLY_YARD_OLD=1`: the circle and the ground rules as they were) | plain | 10 | 1 | 1.4; the other 9: 8.0 to 14.4, seven of them 2 to 4 over the floor | 0.12 to 0.27 / 0.00 to 0.44 | 1 (a fall) in one flight | flare 9, brake 1 (a forced landing's) | 531 to 573 | 1 of 10 |
| `goal`, the circle as it was, the ground rules on | plain | 10 | 2 (one of them after a go-around) | the other 8: 8.4 to 14.3, at the floor's height outside the yard | | 0 | 8 by the priced `land now` on the nearest safe ground | 529 to 730 | 2 of 10 |
| `goal` | plain | 20 | 20 | 0.00 to 0.02 | 0.16 to 0.29 / 0.01 | 0 | brake, 58 to 85 ticks of it | 505 to 575 | 20 of 20 |
| `goal` | crafted | 5 | 5 | 0.01 to 0.02 | 0.18 to 0.28 / 0.01 to 0.02 | 0 | brake, 61 to 99 | 515 to 586 | 5 of 5 |
| `near` | plain | 20 | 20 | 0.00 to 0.03 | 0.19 to 0.29 / 0.01 to 0.02 | 0 | brake, 56 to 82 | 456 to 504 | |
| `mid` (the path before the change) | plain | 20 | 20 | 0.00 to 0.03 | 0.17 to 0.27 / 0.01 to 0.02 | 0 | brake (the flare's plans pass over: one rescue each), 46 to 77 | 523 to 568 | |

The plain rows are two runs of 10 a case: bds-fly, and bds-fly3 on the final tree. The `before` row flew on bds-fly3,
the crafted one and the row under `before` on bds-fly (in that run `FLY_YARD_OLD=1` still switched the circle alone;
it now switches the setting off as well). Before, as on the Realm: every flight
`descent spiral r10 at 0 out from 70 to 75 above`, nine of ten `landed_off`; one glide ended in the circle and five in the approach just out of it, against
the block's wall 2 to 4 over the ground (`the glide ended in the approach (flare, its last plan: wall) ...`; three of
those five had first taken the priced landing on an alternative across the yard, which the body, 5 over the floor
outside the block, did not reach); three took the priced landing on the nearest safe ground (two on the ground outside
the yard, one against the wall on the way). After, every `goal` and `near` flight says `descent spiral r10 at 0 out`
(`r8` for `near`) and `descent circle r10 left 20 over the landing's floor: what stands under it reaches 12 over that
floor: in over that ...` (`r8 left 19` or `20`), 1 to 3 corrections a flight, a slide of 0.01 to 0.03 after the
touchdown. The row with the ground rules on is what `groundAt` alone changes: the priced landing takes the nearest
safe ground, no longer the roof beside the yard but the flat ground outside it. Seen there and not this decision's: the
landing search answered `no landing cell near it; landing on dry ground` for the goal in the passage in 6 flights of 10
(the dry ground it named was the cell at the passage's mouth, and the walk from it arrived every time); in the other 4
it confirmed that cell with its walk.

**Tick for tick.** The base commit's `bot/src`, `bot/scripts` and `bot/test` beside the new tree's, the same probes on
both, the outputs compared with the milliseconds taken out: 14 cases, every one the same: the route landings (the
stacked platforms to the hand-over at 169 pairs of burns; whole flights onto the stack, the hole, the room and the
cliff 300 out); 180 open-air flights of the open-air burn probe with plain rockets, 36 with crafted ones untold and 36
told, a hash of every tick's position each; and on the private cave fixture the learned exit and its proof, the learned
entry's arrivals, the drawn exit at every burn, the drawn entry's arrivals, and a hop at every burn. The unit suite's
three whole trips (open ground from a pillar, a platform in the air, a wall 6 behind the cell) fly the same ticks with
the switch either way.

**The gates** (the final tree, by exit code; plain rockets):

| suite | result |
|---|---|
| `pnpm lint` (the PC) | exit 0 |
| the unit suite, `pnpm -r test`, on the test host (`node scripts/mac-run.mjs --name f11 -- pnpm -r test`) | three in a row, exit 0, 0, 0 (2 581 passed, 1 skipped, 161 to 261 s). Nine runs before them, while the host ran other benches: exit 0 six times and exit 1 three times, each at the walking code's timing tests (`astar.test.ts`'s wall-clock test with `nav-water.test.ts` once, `nav-worker.test.ts` twice); no flight or panel test failed |
| fly-route-land (bds-fly3), three runs | exit 0 three times (7 of 7 each) |
| fly-route (bds-fly3), two runs | exit 0 twice (3 of 3 each) |
| fly-walk (bds-fly2), four runs | exit 0 four times (2 of 2 each) |
| fly-land | exit 1 on bds-fly and twice on bds-fly2, 4 of 5 each: the 8 landings on their platforms (0.02 to 0.73 off, 0 damage); `!fly stop in the air` waits 60 s for a reply that is not said (red on main too: the base tree on bds-fly2, the same case, the same message) |
| fly-open (flat 400, flat 650, a hill, 3 flights each) | bds-fly: exit 0; bds-fly2: exit 0 |
| fly-descent (the circle round a platform in the open, the circle beside the approach line between walls; 10 landings each) | bds-fly: exit 0; bds-fly2: exit 0 |
| fly-overhang (bds-fly2) | exit 0 (5 of 5) |
| fly-maneuver (the brake's landings; bds-fly2) | exit 0 (7 of 7) |
| fly-yard (bds-fly: 30 flights plain, 5 crafted; bds-fly3: 30 plain) | exit 0 three times (the table above) |

**On the Realm** (`!test goto home from cave_start`, the live kit, the deployed build, `flyLandOver` off for three
runs and on for five):

| `flyLandOver` | arrived | a run | on the landing | from its centre | touchdown down / along | damage |
|---|---|---|---|---|---|---|
| off | 3 of 3 | 64, 69, 89 s | 1 of 3 (by the flare, a slide of 0.98) | 0.44; 10.1 and 15.6 | 0.17 to 0.43 / 0.14 to 0.63 | 0 in the landings |
| on | 5 of 5 | 64, 63, 64, 66, 62 s (63.4) | 5 of 5 (by the brake, 46 to 52 ticks) | 0.01 each | 0.23 to 0.30 / 0.012 to 0.015 | 0 |

With it on every flight wrote `descent circle r10 left 20 over the landing's floor: what stands under it reaches 12
over that floor`, then the retarget to the same landing, and stood about 4.3 s later: 797 to 892 ticks a flight (790
to 860 on the morning's series), 4 rockets each, no go-around, no `landing price`; the walk in started from the
landing's floor five times of five (no `no standable node`, no damage). With it off the two flights that ended off the
landing say why (`the glide ended in the approach (flare, its last plan: wall) ...`); one had taken the priced `land
now` to an alternative first. Not the landing's: the 89 s run's first rocket fired nothing and the takeoff began again;
one takeoff began while a chore's walk still moved the body, ended after 3 ticks and was flown again. `flyLandOver` is
on on the Realm.

## Open points

- **On the Realm one landing only**, the one at home, 5 of 5. Other places come to from high over roofs, trees or a
  slope are flown this way too and have not been watched there; their log shows `landing brake` and the
  `descent circle ... left` line. A go-around in the landing, a `landing price` line, damage in the flight or a landing that takes more
  than 10 s from the circle's end are worth reporting with the lines.
- **The landing's centre is the search's cell**, often at the edge of its floor nearest the goal (on the server one
  block from a wall 6 high); `rimWithin` keeps the elevator over the landing's cells. A centre in the middle of the
  cells would leave more room; not done.
- **Hills.** Ground more than 2 over a landing's floor under its circle is "what stands under it" too, so most landings
  on a slope come to from high are the brake's (offline on the place's slopes 22 of 23). The test servers' worlds are
  flat.
- **A flight that arrives low** (within 12 of the approach entry's height) comes straight in as before; its plans are
  checked against the cell model alone (a fence is half a block over its cell). Not flown here.
- **The S-turns** (no circle fits anywhere) still have only the path check under them; they end 66 blocks out at the
  exit height.
- **The column tops are the model's.** The 3 covers a fence's half block and a slab; a block the live model does not
  have is flown into as before, and the end's line says the body stands over or under the model's top.
- **The perch rule looks 8 blocks**: a top in the middle of a roof 20 wide is still ground to a forced landing.
- **The offline place has no shapes**: the extract's four classes make a fence a cube. The server test's fences are
  real ones.
- **`flyLandStyle flare`** has none of it.
