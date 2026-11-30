# 0085: A landing lies under the sky and has a way down to it (flight v2, Track F14)

Date: 2026-11-14. Status: accepted, `flyWayDown` default off; on on the Realm since 2026-11-14 (decision 10). Builds on
[0047](0047-flight-landing-v3.md) (the landing search: a live, dry, sound cell with a confirmed walk),
[0057](0057-flight-manoeuvres.md) (the brake / elevator landing, a floor under a rim), [0076](0076-land-by-time.md)
(the walk flood, the approach simulated before a cell is offered, the priced miss) and
[0084](0084-landing-over-what-stands-round-it.md) (a landing flown in over what stands round it and straight down).
Details and numbers: [../flight.md](../flight.md) "The way down to the landing (Track F14)".

## Context

On the Realm (2026-11-14) a sweep flew to every saved waypoint. 13 of about 40 flights ended `landed_off` by the
priced `land now`, far from the landing the search had chosen: ten to goals deep in a cave under a mountain, where
the flight came down on the mountain's top 65 to 70 blocks over the chosen landing and the walk from there took 85 to
180 s, and three short flights over open ground, 11 to 36 blocks from a landing that was a few seconds from the goal.
The price rule did what its measured chances say. The question was why no approach was planned to those landings.

The ten were flown again offline (the brain on the physics over the world cache's extract of the place, the search
run with the navigator's own probe) and gave the Realm's lines back, word for word. What the extract shows:

- **The chosen landing was under the mountain.** Nine of the ten landings were floors of caverns: 21 or 22 blocks
  of room over the floor, then 38 to 74 blocks of ground. The tenth was a cell under a roof 4 over it whose
  "corridor to the open" ended under such a column. No flight comes down onto any of them.
- **`open` meant 20 blocks of room.** A floor whose first solid block is more than 20 over it has been a landing
  under the open sky since the first landing search (the rule was written for trees and eaves). The walk flood's
  "open sky" and an overhang corridor's end used the same 20.
- **The simulations that knew better ran out.** A cell is offered only when the flight's own planner lands on it in
  simulation, and it refused every one of these floors (`no approach (wall 200)`: the plan meets the roof). But a
  refused cell costs eight simulations, the search has 24, and past them "a cell is taken without one": the fourth
  floor by the walk was the landing in 8 of the ten flights (`N approaches not simulated: budget`), and so was the
  landing of one of the three short ones. The ninth took such a floor as its last resort ("dry ground"), the tenth
  the cell under the low roof.
- **The real way in is farther than the search looks.** Where those caves' walks first come out under the sky is 36
  to 100 blocks from the goals in the plane (50 to 143 steps of the walk flood): outside the 48-block window for eight
  of ten.

In the air nothing could have saved it: 60 to 120 over a floor 45 blocks away the flare's and the brake's simulations
find nothing (`none`), the elevator over the floor's centre meets the roof (`wall`, 0.0 from the centre), and a
go-around comes back at the same height over the mountain.

Two more things turned up on the way. With the search alone corrected, 113 of 120 offline flights stood on the new
landings (at the caves' mouths) and four were hurt (6 to 30): where no descent circle fits round a landing with trees
or a slope beside it, the flight flies S-turns and then the brake's dive from 60 to 80 over it, and that dive's plan
passes a column inside the landing's own near zone at 1.4 to 1.6 a tick. And the three open-ground flights are that
same family of approach: a circle beside the approach line left low and slow, then a plan along the ground into what
stands between (`flare wall`), then the nearest safe ground.

## Decisions

1. **Open sky is the sky** (`landing.ts ColumnView.sky`, `solidOver`). A floor is `open` only with nothing solid over
   it to the top of its column. A floor with any roof is an overhang cell: landable along a corridor from the side,
   and that corridor ends under a column that is open to the top as well, or it is no landing. A goal that is itself
   under a high roof is a covered goal. The look up a column ends at its highest section that is not air
   (`world/chunks.ts topY`): without that bound it is 300 block reads a column.
2. **A covered goal's landing is looked for where its walk comes out** (`walkFloodFar`, `FLOOD_FAR`). The walk flood
   goes on to 128 blocks each way and stops 24 steps past the first floor under the sky; the landing cells it meets
   there are candidates however far from the goal they are. A candidate the flood did not reach ranks behind every
   one it did. The flood is cut into slices so that the event loop runs between them.
3. **No cell is offered without a simulated way down** (`APPROACH_SIMS_SKY` 48). Past the budget a cell is skipped,
   not taken; the line says `not simulated (budget)`.
4. **A landing with something standing round it has a rim from the start** (`plan.ts landingRim`, `OVER`;
   `brain.ts lookRim`). Where a column within 14 blocks of a landing stands more than 2 over its floor, the highest
   of them is the landing's rim as soon as those columns are known: the glide line, the descent circle and a go-around
   are flown over it, the brake comes in over it to the landing's centre and the elevator sinks onto the floor. This is
   0084's landing without waiting for a descent circle to meet a roof: 0084 gives the rim only when a circle fits low
   round the landing, and where none fits (trees or a slope 13 or more over the floor within 10 blocks) the flight fell
   back to the approach along the ground from wherever it was. A rim over 48 is none (the elevator would sink longer
   than anything flown: the deepest is 46), and neither is a roof over the landing's own centre.
5. **The search simulates that same way** (`overLands`). For a cell with a rim the simulation is the brake from a
   circle of radius 10 at the height that circle is left at; for open ground it is the approach along four bearings as
   before. The cell's price gets the seconds straight down (0.25 a block of rim), so that a cell with a short way down
   beats one a few blocks nearer under a slope, and a cell is not probed when its walk and its way down together
   cannot beat the best so far.
6. **The circle round such a landing is the one that was simulated, left where the way in begins** (`OVER.circle`,
   `wayIn`). Radius 10 at the widest, left 3 + 2.5 + 0.26 a block of radius over the rim (0084's numbers for the way
   from a circle to its centre). The circle's own low end is 6 over the rim: from a circle of 24 that met the rim's
   plane 14 blocks before the centre, and every such flight went round once. And any circle round the landing, with a
   rim or without, is flown at pitch 25 (no faster than 1.2 a tick) while it is more than 12 over the height it is
   left at: a flight that held over a goal under a mountain arrives 60 to 100 over the landing, and every column under
   the circle is lower than where it ends.
7. **A missed approach with no rim gets one** (`lookRim` with the miss's reach, `OVER.far`). Best plan `wall` or
   `none`: the columns out to that wall (and 4 more, 44 at the most) are looked at; where they give a rim, a body
   high enough comes in over it at once, else the go-around is flown, and its chance in the price is that of a
   go-around flown back in over a rim (`GOAROUND_P_OVER` 0.9: 14 of 14 offline, before decision 6; with it no first
   approach has missed since), not the 0.19 measured on go-arounds that came back along the ground.
8. **A landing given up says why** (`whyNoWay`, `FlightEnd.why`, whatever the setting): `the landing lies under a roof
   22 over its floor, the ground over it reaches 68 over that floor: no flight comes down onto it`, or what stands
   round it is too high to sink down from.
9. **One setting, `flyWayDown`, default off.** It changes which landing a flight is given and how most landings among
   trees and on slopes are flown; it has flown offline and on the test server, not on real terrain. Off: the search
   and every flight are what they were, tick for tick.

## Rejected

- **Losing the height in a valley beside the flank, then an approach from below the top** (the first idea, from the
  log alone). There was no flank to come down: the landings were inside the mountain. For
  a landing that does lie on a slope the circle round it over its rim does the same job with what is already flown,
  and needs no free valley.
- **A lower hold.** The hold is over the goal, and the goal is under the mountain: it cannot be lower. With a landing
  at the cave's mouth the hold's height is lost on the way there and in the circle.
- **New chances for the go-around alone.** The go-around came back to a landing under a roof: no chance is the right
  one. The chance was changed only for the approach that is new.
- **A bigger simulation budget alone.** It would have refused the fourth cavern floor too, and then the fifth: the
  floors are no landings, and the search should not be asking about them.
- **Raising the rim's limit past 48.** A landing at the foot of a cliff higher than that is flown as before (an
  approach along the ground on the side that is open). An elevator of 60 has flown offline only.

## Consequences

- Offline on the extract (ten goals, four headings, the look for a landing 10 or 30 ticks into the hold or 100 blocks
  out, two seeds: 24 flights a goal, crafted rockets). Before: 24 of 240 on their landing (one goal's, whose landing
  lay under the sky); the other 216 on the mountain or beside it, 45 to 120 s of planned walk from the goal, after
  118 go-arounds and 300 priced misses, 21 of them hurt (0.1 to 5.3). After: 240 of 240 stand on the landing the
  search chose, within 2 of its centre, with no damage, no hit and no go-around, 7 to 25 s after the landing was given
  (17.6 s on average), with 0 to 1 rocket. The landings are the caves' mouths: 27 to 55 s of planned walk from the
  goals.
- A flight to a goal deep in a cave now ends farther from it in a straight line than before (at the mouth, not over
  the goal), and nearer by the walk.
- A landing among trees, beside a house or on a slope is flown by the brake and the elevator from the start whenever
  the flight looks at it from the cruise: slower by the elevator's seconds than a flare that lands, and it does not
  depend on a plan along the ground finding its way between what stands there. On the built wood: 12 of 12 against 8
  of 12, and 377 ticks a flight against 555.
- The search's own work is less (on made-up worlds with a probe that answers at once, on the test host under the live
  bot's CPU policy: 131 ms against 316 for a goal under a mountain, 347 against 993 for a goal in a wood on flat
  ground): the far flood stops at the mouth where the old one fills its window. With the navigator's probes on the
  real place it takes longer: a median of 0.79 s against 0.48 on the same machine (0.35 to 1.2 s against 0.24 to 1.1),
  because the walks from a mouth are 76 to 167 blocks and all 16 probes run where the old search stopped at 6 to 16.
- The brain reads the columns within 14 blocks of a landing once (615 column tops): one tick of 42 ms on the test host
  as the live bot runs, where a column top is a scan of 260 cells (18 ms at its usual priority).
- On the test server (a stepped hill 62 high with a cavern in its heart and a tunnel out to its foot, `!goto` from 250
  blocks): before, the search took a floor of the cavern in 10 trips of 10, every flight missed it, 8 then stood on
  an alternative at the tunnel's mouth and 2 ended off it, 49.8 s a trip; after, 10 of 10 stand on the search's first
  landing with no miss, 39.4 s a trip. An exact landing two blocks from the hill's foot (a rim of 24): 10 of 10.
- The column tops are the model's, as in 0084.

## Addendum: on the Realm (2026-11-14)

10. **The setting is on on the Realm and stays off by default.** 25 trips with it on, at night, no death: the 15
    flights to goals under the mountain all stood on the landing the search chose (a cave's mouth, a rim 8 to 36
    over its floor), 0.00 to 0.01 from its centre; nine of the ten goals took 83 to 126 s a trip against 114 to 247 s;
    the flights home and the waypoints by the cave's mouth landed as before or by the rim. Off by default because it
    has flown in one place, and for three things seen there: the search takes 0.6 to 3.0 s a look where it took 0.2 to
    0.85 s (three looks of about forty 4.7 to 6.4 s), which the hold absorbs; a landing beside something more than 48
    over its floor is still flown as before (one of the three short flights ended off its landing again, and says
    why); and the elevator is where a mob reaches the body: two flights were hit 2 and 4 blocks over the floor (0.9
    and 1.8), pushed off the centre, went round at the rim go-around's chance and landed, which is that chance's
    first count (2 of 2). A look at hostile mobs in the landing is the next track. One trip took 355 s because its
    walk from the mouth, taken up again after three fights, left the way the search had probed (860 blocks walked
    for a path of 112; three repeats 101 to 154 s): the walker's fault, not the landing's.

## Measured

How it works: [../dev/flight-landing.md](../dev/flight-landing.md) "The way down to the landing".

**The Realm's log first** (a sweep to every saved waypoint, about 40 flights, `!test goto <waypoint> from home 1`, the
live kit). All were safe, but 13 ended `landed_off` by the priced `land now`: ten to goals deep in a cave under a
mountain (down on the mountain's top 65 to 70 blocks over the chosen landing, walks of 85 to 180 s from there), three
short flights over open ground near the home, 11 to 36 blocks from a landing 0 to 2 s from its goal.

| | flights | the first miss | then |
|---|---|---|---|
| goals deep in the cave | 4 | `no landing plan (best: flare none, cost 60)` at 29 to 45 blocks out, 94 to 115 above (one: `brake none`, 106 above, on a landing "under the roof, in from 240") | `P 0.05`, `saves 5.9 to 6.8 s <= 7.3 s: landing now` |
| goals deep in the cave | 6 | `best: brake wall, cost 200, 0.0 from the centre` (or `flare wall`) at 44 to 45 out, 53 to 100 above | `P 0.19`, `saves 16 to 26 s > 7.3 s: going round`; the same again 63 to 109 above, `P 0.02` (0.03 after a `none`), `saves 1.6 to 3.4 s: landing now` |
| short flights over open ground (118, 155, 175 blocks) | 3 | `best: flare wall, cost 209 to 211`, 8 to 36 from the centre, at 30 to 45 out, 10 to 26 above, two of them at 0.41 and 0.45 a tick | `P 0.19`, `saves 3.9 to 6.9 s: landing now`, 11 to 36 blocks from the landing |

Nine of the ten say `descent S-turns from 82 to 118 above`. Eight of their searches say `N approaches not simulated:
budget` (2 to 13) after three cells `no approach (wall 200)` to `(wall 209)`; one says `none confirmed: dry ground at
...`, one `... under a roof (ceiling 4 over the floor), in from 240`. The searches took 204 to 854 ms. The three short
ones say `descent spiral r6` to `r18 at 31 to 46 out` (a circle beside the approach line); two of their searches turned
two or three nearer cells down the same way and one took its landing unsimulated.

**The same flights offline** (`scripts/land-flank-probe.ts`: the brain on stepBody over the world cache's extract of
the place; the body starts in the cruise 170 blocks before the goal, 13 over the highest column on its way; the target
holds over the goal; 10 ticks into the hold the landing search runs from where the body is, with the navigator's own
probe at the live budgets' nodes; crafted burns, the brain told nothing; the PC). From the Realm's heading the lines
come back word for word: `[cell]:path 52 17.0 s long, no approach (wall 208)` three times, then the cell `63 blocks of
walk (20.2 s by its path), 19 cells` with `7 approaches not simulated: budget`; `holding over ... circle r24 at y 178`;
`landing price: land now on the nearest safe ground 13 blocks from the target (142.9 s of walk + 9.7 s down) against a
go-around (... P 0.05 to land 20.2 s of walk from the goal): saves 6.6 s <= 7.3 s: landing now`; `no landing plan for
17 ticks (best: flare none, cost 60, 0.1 from the centre) at 45 blocks out, 123 above`; the body stands 12.8 from the
landing's centre, 68 over its floor. Nine of the ten goals end so offline (`none` four, `wall` and a go-around five);
the tenth's search takes a cell under the sky and lands on it.

What the extract says of the landings the search chose:

| the landing the search chose, for | its cells | over them |
|---|---|---|
| 8 goals | 1 to 19 | a roof 21 or 22 over the floor, the ground over that up to 41 to 74 over the floor |
| 1 goal | 4, "under a roof (ceiling 4 over the floor), in from 240" | the ground up to 38 over the floor; its corridor's "open" end is a column with 20 of room and a roof |
| 1 goal | 3 | the open sky |

The three short flights built on the flat ground (`scripts/land-rise-probe.ts`, the case `wood`, below): 12 of 36 end
as on the Realm (`best: flare wall, cost 209 to 210, 9 to 19 from the centre` at 45 out, 4 to 13 above;
`P 0.19 ... going round`, then `P 0.02 ... landing now`), 21 to 35 blocks from the landing. With only the search corrected (the
sky, the far flood, no cell unsimulated) and the flight as it was, 113 of 120 offline flights stood on their landing
(the caves' mouths) and four were hurt, 6 to 30; 68 of the 120 were flown by S-turns and the brake's dive.

**Offline, before and after** (`scripts/land-flank-probe.ts`, the PC). Ten goals deep in the cave, each from the home's
heading and three more 90 degrees apart, the look for a landing 10 or 30 ticks into the hold or 100 blocks before the
goal (before any hold), two seeds: 24 flights a goal, crafted burns drawn from the kit's range, the brain told nothing.
`walk`: the navigator's own probe from where the body stood to the goal with a large budget (600 000 nodes), in
seconds at its pace; the Realm's walks from the mountain's top took 85 to 180 s where the probe says 45 to 120.
`before`: the search and the flight as on the base commit (the setting off); the landing's priced walk is the search's
own (by the probe's path). Damage is what the server would count; a hit is a wall or a ceiling met in the air.

| goal | n a side | before: the landing | its priced walk | on it | the others stood: from its centre, over its floor | the walk from there | flights with damage, hits | go-arounds, priced misses | after: the landing | its rim | its priced walk | on it within 2 | damage, hits, go-arounds | from the retarget to standing | rockets in that |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cave_8 | 24 | 19 cells, a roof 21 over them, the ground up to 74 | 20.2 s | 0 | 12 to 62; 68 to 84 | 70 to 105 s | 6 (0.3 to 1.8), 20 | 7, 23 | 9 cells under the sky | 25 | 50.4 s | 24 | 0, 0, 0 | 252 to 457 ticks (17.2 s on average) | 0 to 1 |
| cave_9 | 24 | 17 cells, a roof 21 over them, the ground up to 74 | 24.3 s | 0 | 4 to 53; 68 to 86 | 75 to 101 s | 1 (1.9), 18 | 10, 29 | 9 cells under the sky | 25 | 54.8 s | 24 | 0, 0, 0 | 222 to 394 ticks (16.3 s on average) | 0 |
| cave_10 | 24 | 4 cells, a roof 21 over them, the ground up to 74 | 31.1 s | 0 | 12 to 48; 68 to 86 | 84 to 110 s | 1 (0.8), 33 | 24, 46 | 12 cells under the sky | 36 | 43.6 s | 24 | 0, 0, 0 | 400 to 495 ticks (22.5 s on average) | 0 |
| cave_11 | 24 | 3 cells under the sky | 43.7 s | 24 | -; - | - | 0, 0 | 0, 0 | 28 cells under the sky | 17 | 33.9 s | 24 | 0, 0, 0 | 306 to 503 ticks (20.5 s on average) | 0 |
| cave_14 | 24 | 4 cells, a roof 4 over them, the ground up to 38 | 75.3 s | 0 | 1 to 18; 38 to 48 | 54 to 62 s | 0, 0 | 0, 24 | 28 cells under the sky | 17 | 27.8 s | 24 | 0, 0, 0 | 330 to 455 ticks (19.7 s on average) | 0 |
| cave_15 | 24 | 8 cells, a roof 21 over them, the ground up to 41 | 4.2 s | 0 | 0 to 84; -9 to 50 | 55 to 120 s (1 with no walk found) | 4 (0.1 to 4.8), 49 | 9, 27 | 9 cells under the sky | 24 | 38.3 s | 24 | 0, 0, 0 | 301 to 447 ticks (18.6 s on average) | 0 |
| cave_16 | 24 | 1 cell, a roof 21 over them, the ground up to 47 | 10.8 s | 0 | 12 to 72; 43 to 84 | 50 to 70 s | 3 (0.4 to 4.5), 7 | 15, 36 | 9 cells under the sky | 25 | 37.3 s | 24 | 0, 0, 0 | 186 to 371 ticks (14.4 s on average) | 0 to 1 |
| cave_17 | 24 | 6 cells, a roof 22 over them, the ground up to 69 | 3.0 s | 0 | 1 to 61; 59 to 80 | 45 to 76 s | 2 (3.1 to 5.3), 22 | 21, 41 | 9 cells under the sky | 25 | 26.9 s | 24 | 0, 0, 0 | 148 to 389 ticks (13.3 s on average) | 0 |
| cave_18 | 24 | 4 cells, a roof 21 over them, the ground up to 74 | 4.9 s | 0 | 12 to 84; 64 to 85 | 52 to 90 s | 0, 9 | 23, 44 | 9 cells under the sky | 25 | 36.6 s | 24 | 0, 0, 0 | 266 to 397 ticks (16.5 s on average) | 0 |
| cave_19 | 24 | 19 cells, a roof 21 over them, the ground up to 74 | 14.0 s | 0 | 12 to 48; 68 to 85 | 64 to 94 s | 4 (0.7 to 1.1), 18 | 9, 30 | 9 cells under the sky | 25 | 43.9 s | 24 | 0, 0, 0 | 269 to 395 ticks (16.6 s on average) | 0 |
| all ten | 240 | | 3.0 to 75.3 s | 24 | 0 to 84; -9 to 86 | 45 to 120 s (1 with no walk found) | 21 (0.1 to 5.3), 176 | 118, 300 | | 17 to 36 | 26.9 to 54.8 s | 240 | 0, 0, 0 | 148 to 503 ticks (17.6 s on average) | 0 to 1 (0.05 on average) |

Touchdowns: before 0.00 to 0.47 a tick down and up to 1.04 along, after 0.15 to 0.30 down and 0.01 along. From the
retarget to standing the flights before took 5 to 30 s (15.7 on average) and ended off their landing; after, 7 to 25 s
(17.6). After, every flight says `way down: what stands within 14 blocks of the landing reaches N over its floor` and
`descent circle r10 left N + 8 over the landing's floor`, and stands 0.0 from the landing's centre by the brake. With
plain rockets, and with crafted ones and the brain told their burn (`--kit plain`, `--model kit`; four headings, the
look 10 ticks into the hold or 100 blocks out: 80 flights each, the setting on): 80 of 80 and 80 of 80 on the landing
within 2 of its centre, no damage, no hit, no go-around, 155 to 494 ticks from the retarget (16.9 and 16.1 s on
average).

**The open-ground landings** (`scripts/land-rise-probe.ts`, made-up geometry, four sides, flights of 118, 155 and 175
blocks that arrive 65 to 75 over the landing, three seeds: 36 a case a side):

| case | `flyWayDown` | n | on the landing | the others | go-arounds, priced misses | rims given | hits | ticks a flight |
|---|---|---|---|---|---|---|---|---|
| `wood`: a clearing, trunks 14 high within 9 blocks and 10 beyond, a block 10 high 31 to 42 out on the way in | off | 36 | 24 | 21 to 35 from the centre, on the ground (`landed_off` by the priced `land now`) | 12, 24 | | 0 | 519 to 606 (555) |
| | on | 36 | 36 | | 0, 0 | 36 | 0 | 328 to 420 (377) |
| `tower`: the goal itself, a tower 26 high 8 blocks from its centre | off | 36 | 36 | | 0, 0 | | 0 | 425 to 515 (479) |
| | on | 36 | 36 | | 0, 0 | 36 | 0 | 326 to 428 (383) |
| `ridge`: a ridge 9 high across the way in, 34 to 38 out | off | 36 | 36 | | 0, 0 | | 0 | 171 to 557 (401) |
| | on | 36 | 36 | | 0, 0 | 0 | 0 | 171 to 453 (333) |
| `bank`: a bank 9 high across the way in, 24 to 26 out | off | 36 | 36 | | 0, 0 | | 0 | 178 to 482 (354) |
| | on | 36 | 36 | | 0, 0 | 0 | 0 | 178 to 405 (305) |

Where something stands within 14 blocks the landing gets its rim and is flown by the brake and the elevator, a third
sooner than the circle beside the approach line and the flare (the wood: 377 ticks against 555). Where nothing does
(`ridge`, `bank`) the landing is flown as it was, sooner by the circle's steep part; the missed approach's own rim is
covered by its unit test only. Decision 0084's place
(`scripts/land-site-probe.ts --headings compass --kit crafted --n 1`, 48 flights): with the setting off the same lines
as on the base commit (48 of 48 on the landing); with
`--way-down` 48 of 48 on the landing's floor at its centre, no damage, no hit, 346 to 655 ticks a flight (413 on
average; 488 with it off: the circle's steep part).

**On the server** (`test/e2e/fly-flank.test.ts`, bds-fly3, BDS 1.26.60.6). A stepped hill built with the truth pack on
the flat world: 62 high, 63 x 63 at its foot, a step of 2 up for every block in. In its heart at ground level the
goal's room, a doorway, a cavern 8 x 7 with its roof 22 over the floor, and a tunnel 3 wide and 2 high out to the
hill's east foot, 32 blocks from the goal. `goal`: `!goto` the goal from the flat ground 250 blocks east (the search
with its probes and simulations), the flight, then the walk in. `mouth`: `!fly` from a pillar 70 high 150 blocks east
to a cell two blocks before the tunnel's mouth (an exact landing), the hill 24 over it within 14 blocks. Plain rockets.

| trip | `flyWayDown` | n | `flight: landed`, on the landing it had at its end | the others | landing | go-arounds, priced misses | damage | rockets | ticks a flight | the whole trip | |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `goal` | off | 10 | 8, 0.18 to 0.41 from its centre | 2 `landed_off`, 4.3 to 46.0 from it, 0 to 8 over the ground | flare | 0, 10 | 0 | 5 | 630 to 981 | 41.9 to 58.8 s (49.8 on average) | the walk arrived 10 of 10 |
| `goal` | on | 10 | 10, 0.01 to 0.02 from its centre |  | brake | 0, 0 | 0 | 4 to 5 | 540 to 611 | 37.7 to 41.3 s (39.4 on average) | the walk arrived 10 of 10 |
| `mouth` | on | 10 | 10, 0.00 to 0.03 from its centre |  | brake | 0, 0 | 0 | 1 to 2 | 434 to 459 | 24.4 to 25.5 s (24.8 on average) | rim 24 |

With the setting off (the searches took `317` to `612` ms) nine trips' searches answered from the loaded part of their
window, 2 452 of 4 848 columns: the first cell a floor of the cavern, 4 cells and 0.5 s of walk from the goal, with the
tunnel's mouth as an alternative (the cavern's floor passed its simulation: the hill's columns not loaded yet are air
to it). Each of those flights missed that floor (`landing price: land now on <the mouth> (7.7 s of walk) against a
go-around (... P 0.19 to land 0.5 s of walk from the goal): saves 1.4 s <= 7.3 s: landing now`) and flew on to the
mouth by the flare: 8 stood on it, one ended on the hill's steps 4 blocks from it and 8 up (`the glide ended in the
approach (flare, its last plan: wall) ...`). The tenth trip's search saw more of the window, turned three floors of the
cavern down and took the fourth unsimulated (`3 approaches not simulated: budget`), as on the Realm, and came down on
the nearest safe ground 46 blocks from it. With it on the search (`111` to `210` ms) says `walk flood 1419 floors (open
sky 31 steps from the goal at ..., 50 cells there beyond the window)`, prices the cell at the mouth `path 31 7.7 s
long, in over what stands round it (7.0 s down)` and one 13 blocks farther out with nothing round it `path 44 11.0 s
long`, and takes the second: the same cell in every trip; every flight stood on it at the first approach and the walk
arrived, 10 s a trip sooner. The `mouth` flights say
`way down: what stands within 14 blocks of the landing reaches 24 over its floor`, `descent circle r10 left 32 over the landing's floor`, and come down by the brake and 24 blocks of
elevator.

**The cost** (`scripts/land-search-bench.ts`: made-up worlds, a probe that answers at once, the search's own work; 20
searches a side; the test host under the live bot's CPU policy,
`node scripts/mac-run.mjs --name f14 --as-live -- ...`, the test host at its usual priority, and the PC):

| | `flyWayDown` | the test host as the live bot runs | the test host | the PC |
|---|---|---|---|---|
| the search, a goal under a mountain (a cavern beside it, the mouth 91 steps out) | off | 316.0 ms (251.4 to 378.3) | 97.8 ms (96.4 to 118.5) | 83.1 ms (79.6 to 103.3) |
| | on | 131.0 ms (106.3 to 158.3) | 44.0 ms (40.0 to 54.3) | 37.0 ms (35.6 to 46.7) |
| the search, a goal in a wood on flat ground (4 517 candidates) | off | 993.1 ms (873.1 to 1239.2) | 387.0 ms (382.2 to 404.5) | 499.8 ms (360.5 to 565.0) |
| | on | 346.8 ms (327.7 to 501.2) | 148.9 ms (147.3 to 154.5) | 205.5 ms (141.7 to 220.1) |
| the rim's look (615 column tops, each a scan of 260 cells here) | on | 42.2 ms | 17.5 ms | 18.4 ms |
| a tick of a flight onto a clearing in a wood, on average over the flight | off | 3.1 ms (2.7 to 3.7) | 0.9 ms (0.9 to 1.0) | 1.2 ms (0.9 to 1.3) |
| | on | 1.8 ms (1.6 to 2.0) | 0.6 ms (0.6 to 0.7) | 0.8 ms (0.6 to 1.0) |

On the real place, with the navigator's own probes (`land-flank-probe.ts`, the PC, 240 searches a side, the probes'
wall-clock budgets five times the live ones): 236 to 1129 ms before (a median of 484) and 346 to 1155 after (790); the
walks from a mouth are 76 to 167 blocks and all 16 probes run (three of them long), where the old search's cells were 7
to 102 blocks from the goal and it stopped at 6 to 16. The private fixture is not on the test host, so this was not
timed there. A tick of the flights over the place (`--time`, 16 flights a side, the PC): 0.53 ms on average and 29.3 at
the longest with the setting on, 3.70 and 84.1 with it off (the flights before spend their approach searching for a
plan that does not exist).

**Tick for tick.** The base commit's `bot/src`, `bot/scripts` and `bot/test` beside the new tree's, the same probes on
both with the setting off, the outputs compared with the milliseconds taken out. 12 cases: 60 open-air flights of the
open-air burn probe with plain rockets and 72 with crafted ones, untold and told (a hash of every tick's position each);
the route landings (the stacked platforms and the hole at 25 pairs of burns each, whole flights onto the stack, the
room and the cliff 300 out at three burns); decision 0084's place round the compass, crafted with a hold and plain
without (72 flights); the open-ground landings of `land-rise-probe.ts` (48 flights); a drawn exit of the cave at three
burns with its fuzz; and the 80 flights of `land-flank-probe.ts` over the cave with their landing searches. Eleven are
the same to the character. The twelfth differs in the one thing not behind the setting: a `land now` line and the
end's line now finish with `the landing lies under a roof ...`; with those words taken out of both sides its 728 lines
are the same.

**The gates** (the final tree, by exit code; the setting off unless said):

| suite | result |
|---|---|
| `pnpm lint` (the PC) | exit 0 |
| the unit suite, `pnpm -r test`, on the test host (`node scripts/mac-run.mjs --name f14 -- pnpm -r test`) | four runs: exit 0, exit 0, exit 1, exit 0. Three passed whole (2899 passed, 1 skipped; 208.08, 204.03 and 206.01 s). The third lost a test worker to a V8 check (`Check failed: end > addr`, SIGTRAP) while it ran `nav-r7.test.ts`, the walking code's; no test failed in it (2 837 passed, that file's not run) |
| fly-route-land (bds-fly3) | exit 0 (7 of 7) |
| fly-route (bds-fly3) | exit 0 (3 of 3) |
| fly-walk (bds-fly2) | exit 0 (2 of 2) |
| fly-land (bds-fly2) | exit 1 (4 of 5); failed: `!fly stop in the air (a ground target 300 blocks out): lands within 25 s with 0 damage` |
| fly-open (bds-fly2) | exit 0 (3 of 3) |
| fly-overhang (bds-fly2) | exit 0 (5 of 5) |
| fly-descent (bds-fly2) | exit 0 (2 of 2) |
| fly-flank (bds-fly3: 10 trips off, 10 and 10 on) | off: exit 0 (measured, nothing asserted); on: exit 0 (the table above) |
| fly-walk, `FLY_WAY_DOWN=1` (bds-fly2) | exit 0 (2 of 2) |
| fly-land, `FLY_WAY_DOWN=1` (bds-fly2) | exit 1 (4 of 5); failed: `!fly stop in the air (a ground target 300 blocks out): lands within 25 s with 0 damage` |
| fly-descent, `FLY_WAY_DOWN=1` (bds-fly2) | exit 1 (1 of 2); failed: `10 landings with 20-high walls 10 blocks out on three sides: no circle around the platform` |
| fly-overhang, `FLY_WAY_DOWN=1` (bds-fly2) | exit 0 (5 of 5) |
| fly-yard, `FLY_WAY_DOWN=1` (bds-fly2) | exit 0 (3 of 3) |

fly-land's red is `!fly stop in the air`, with the setting either way: the test was right; the stop superseded the
trip, whose end line was then not said (fixed later: docs/dev/flight-kit.md "A flight never outlasts its elytra",
"`!fly stop` says the landing"). With the setting on, fly-descent's `walled` case fails its assertion on the descent's
shape (`no circle around the platform`): walls 20 high 10 blocks out are the platform's rim now, so the flight circles
round it over them (`spiral r10 at 0 out from 65 above`) and all 10 landings stand 0.00 to 0.02 from the platform's
centre with no damage, by the brake, in 332 to 347 ticks. The assertion describes the descent with the setting off.

## Measured: on the Realm

`!set flyWayDown on`, then `!test goto <waypoint> from home 1` for the ten deep goals of the sweep, the three short
flights and four waypoints whose flights had landed on their site, `home from cave_start 3`, and a repeat of two of the
deep goals (3 and 2 runs): 25 trips, at night, no death.

- **The deep goals: 15 of 15 flights stood on the landing the search chose, 0.00 to 0.01 from its centre.** Every
  search said `walk flood ... (open sky 50 to 106 steps from the goal ..., 64 cells there beyond the window)` and took
  a cell at a cave's mouth `in over what stands round it`, with a rim 8 to 36 over the floor; the flight said
  `way down: ...` 9 to 100 blocks out, circled (`descent spiral r10 at 0 out`) where it arrived high, and came down by the
  brake and the elevator (34 to 151 ticks braked, touchdown vy -0.17 to -0.30). No landing on the mountain's top, no
  priced `land now`.
- **The trips.** Nine of the ten took 83 to 126 s where the sweep's took 114 to 247 s (17 to 129 s less). The tenth
  took 355 s once: its flight landed as the others, and the walk from the mouth was interrupted three times by the mob
  guard and walked about 860 blocks where the search's probe had found a path of 112; three repeats took 101, 110 and
  154 s (184 s in the sweep), the longest again with interruptions and a walk of 225 blocks after them.
- **Two go-arounds, both after a mob's hit in the elevator.** A zombie's swing (0.9) and a phantom's (1.8) met the body
  4 and 2 blocks over the floor and pushed it 0.8 and 1.0 off the centre; the brake's plan then met the rim (`brake
  wall, cost 202`), the price said `P 0.90 ... going round`, and both flights landed on the centre 14 to 16 s later:
  `GOAROUND_P_OVER`'s first count on real terrain, 2 of 2.
- **The three short flights.** One landed on its site (0.17 from the centre, 33 s the trip, 37 s before). One took an
  alternative 2.9 s of walk from the goal by the price after a `brake short`, and landed on it. The third ended off its
  landing again, 19 blocks from it: something within 14 blocks of that landing stands 67 over its floor, over the 48 a
  way straight down may be, so it is flown as before; the `land now` line says so.
- **Flights that landed before** land as before or by the rim: a learned entry 48 s (48 s before), three waypoints by
  the cave's mouth 73 to 89 s (77 to 91 s), the flights home 3 of 3 on the centre over a rim of 12, 59 s a run.
- **The search takes longer there than the bench said**: 0.6 to 3.0 s a look, and three looks of about forty took 4.7
  to 6.4 s (0.2 to 0.85 s before). It runs while the body holds over the goal (holds of 40 to 102 ticks), so it costs
  the trip a second or two, and a look that uses its whole budget five.
- **Damage**: none in 20 of the 25 trips, 1.8 at the most; in a flight only the two hits above and 0.9 at the
  touchdown of the flight that ended off its landing.

## Open points

- **Real terrain is one place**: the Realm's cave and home; `flyWayDown` is off by default and on there.
- **A walk taken up again after a fight** does not keep to the way it had (the 355 s trip): the walker's, not the
  landing's.
- **A mouth the hold cannot see.** The far flood reads the live model; a mouth whose columns have not loaded is not
  found, and the search answers from what it has. On the Realm the model reached 150 blocks from the body and the mouths
  are within 100 of the goals; a longer cave has a farther mouth.
- **The walk from the mouth is priced by the probe's path**, and the walker's surface preference may take another way
  (decision 0076's open point). The flown rest through the cave (`flyCave`) is still not priced.
- **A landing that is come to low** (a short flight between trees) gets its rim as well and comes down by the
  elevator, where a flare along the ground may have landed sooner. Not measured against that flare.
- **A landing at the foot of a cliff over 48** has no rim and is flown as before; a descent circle on the side the
  search's simulation landed from is not built.
- **`GOAROUND_P_OVER` has two flights behind it on the final tree** (the Realm, both after a mob's hit in the elevator,
  both landed); no first approach has missed for any other reason (0 go-arounds in 240 offline flights).
- **An exact `!fly <x y z>` to a goal under a roof** asks the route planner first, and on the test server's hill that
  took the search's whole 6 s (7.3 s on the base tree, 6.5 to 8.1 s on the new one): no probe ran and the landing was
  the last resort's. `!goto` and `!test goto` do not ask it (the `goal` case's searches took 0.2 to 0.7 s). Seen, not
  changed.
- **`candidatesNear` still scans the whole window** for a covered goal whose landing the flood finds outside it.
- **Hostile mobs at the touchdown** (a creeper: 7.4 damage 4 ticks after a touchdown that had braked over it for 85
  ticks) are decision 0086's.
