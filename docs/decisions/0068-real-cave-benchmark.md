# 0068: The real-cave benchmark and no flight from water (flight v2, Track F5a)

Date: 2026-11-06. Status: accepted (flight v2, Track F5a; builds on [0067](0067-long-range-flight.md) (corridor
flight, Track F4b), [0066](0066-coarse-layer.md) (the coarse layer) and the world cache, [../world-cache.md](../world-cache.md)).
Details and numbers: [../flight.md](../flight.md) "Real-cave benchmark (Track F5a)".

## Context

The corridor flight of Track F4b was measured on made-up worlds: a straight 3 x 3 bore, one bend, a chamber. Its
first real cave (the owner's, on the Realm, 2026-11-06) went wrong in ways none of them showed: the underground
legs are short (6 to 43 blocks between the owner's waypoints), bend every few blocks, have water floors, and part of
the way (a shortcut) can only be flown. And one takeoff was planned and flown from a body standing in the cave's
water: the local model glided where the server would not, the climb fired 20 rockets into a glide the server never
confirmed and the flight ended `no_glide`.

A made-up world cannot stand in for that cave, and a server test cannot be run on the Realm. The bot's world cache
holds what the bot saw there. The cave is private: its coordinates and names must never be in the repository (it is
public).

## Decisions

1. **A real place comes from the world cache as a private fixture.** `world/cache/export.ts` writes a box of a cache
   as one compact file (the 2-bit classes packed and deflated, the chunks the cache never saw listed, optionally the
   highest solid block of every column of a wider rectangle). It is generic (any cache, any box, any dimension) and
   read-only (the cache opened `readOnly`, the file to stdout), so it runs on the deploy host through ssh from stdin
   without writing anything there. The file and the bot's waypoint file go to `bot/fixtures-private/cave/`
   (git-ignored; `CAVE_FIXTURE_DIR` points elsewhere). Everything that reads them skips without them. Nothing
   committed names the place or a coordinate of it.
2. **One reading of the extract for every consumer** (`corridor/cave.ts caveWorld`): the route planner's grid, the
   step model's block query, the coarse layer's chunk source and the walk navigator's terrain are the same cells.
   An unknown chunk is solid, outside the box is solid sideways and below and open sky above, an avoid cell is
   solid, water is water (a source block's height). The cache rounds a partial block (a slab, stairs, a path) up to a
   full cube, so a step of half a block reads as a whole one; that is the fixture's limit, not the code's.
3. **The offline bench flies the live code** (`corridor/cave-bench.ts`, `scripts/cave-bench.ts`): the corridor
   executor with `underFly` on (the coarse layer over the extract, the stretches and windows, the TrackerChain on
   stepBody, the walks through the navigator in a closed loop), each leg as one window, the whole route as one
   window, and the walk-only baseline. Every flight runs over every burn of F0's range (9 to 21 ticks, the end told 3
   ticks late) and two planner budgets: the live 600 ms / 40 000 nodes and a generous 3 000 ms / 200 000. Scored per
   leg: done, hits, damage (F0's wall damage), rockets, ticks, the least clearance, partial plans. The script forks
   worker processes and prints markdown tables, so F5b measures a change on the cave in one command.
4. **The cave is rebuilt on a test server** (`truth:cave`, `packs/truth/src/cave.ts`): stone over the box, then
   the air and the water as greedy boxes (`cave-layout.ts`), sent from the test in parts of at most 1 800 characters
   and built under ticking areas (course.ts `build`). The cells come with the messages, never from the pack. The
   replica keeps the real heights and moves in x and z by a multiple of 16, so its cells sit on the same chunk grid.
   `fly-cave.test.ts` (bds-fly2) builds it, flies the trip in from home with today's behaviour, walks route A and
   flies routes A and B with `underFly` on; measured, gated only on every run completing.
5. **No flight from water.** Every takeoff family asks `takeoffWet` first (`skills/fly/takeoff-water.ts`, from
   `commands-fly.ts takeoffFor`): a body with water anywhere from its feet to its head (no inset), or the input
   loop's own water flag, is refused with "swim up and stand on dry ground first". The flight controller refuses to
   start a flight from water (`in_water`), and stops firing once `UNANSWERED_ROCKETS` (2) rockets have gone without
   the server ever confirming the glide (the takeoff then ends `no_glide` on its own timeout).
6. **Measurement switches stay per task and default off.** `setCorridorUnderFly(task, on)` (registry.ts) lets a test
   fly the underground stretches of its corridor trips; the executor's `UNDER_FLY` default is unchanged.
   `FlyControl.corridor(goal, label)` runs a corridor trip to a cell at any distance (the cave's legs are short; `!fly`
   takes the corridor only past 96 blocks).

## Consequences

- A flight change can be measured on the cave that broke it, offline in minutes and on a server in about an hour,
  without the Realm and without the cave leaving the owner's machine.
- The fixture is only as good as the cache: partial blocks are cubes, the cells of a chunk are as the bot last saw
  them, and a chunk the bot never saw is stone. The replica's ground outside the box is the flat world's.
- The water guard refuses takeoffs the old code tried; the walk out and the takeoff-site search take over. Getting
  out of the water is the walk navigator's job, and it has problems there (flight.md lists them for its owner).

## Measured

How the benches and the replica work: [../dev/flight-caves.md](../dev/flight-caves.md) "Real-cave benchmark".

**The fixture.** A box of 288 x 150 x 227 cells, none in an unknown chunk (air 4.33 M, solid 5.38 M, water 94 k, avoid
5 k), 334 kB, exported in 0.46 s.

**Offline** (`scripts/cave-bench.ts`, the final code): 1 377 jobs on 20 worker processes, 36 minutes. Every flight over
the 13 burns 9 to 21, two budgets (live 600 ms / 40 000 nodes, generous 3 000 ms / 200 000).

`leg`, route A (done of 13 burns, live / generous; the mean rockets, damage and partial plans at the live budget):

| leg | done | clean | rockets | damage | partial | other ends (live) |
|---|---|---|---|---|---|---|
| cave_start -> cave_1 | 2 / 3 | 1 / 2 | 13.4 | 9.5 | 68 | ground 11 |
| cave_1 -> cave_2 | 6 / 10 | 4 / 8 | 8.5 | 3.7 | 32 | ground 4, water 3 |
| cave_2 -> cave_3 | 13 / 11 | 13 / 11 | 6.7 | 0 | 24 | - |
| cave_3 -> cave_4, cave_4 -> cave_5, cave_5 -> cave_6 | 0 / 0 | 0 / 0 | 1 to 1.5 | 0 to 0.4 | 3 to 5 | water 13 (the glide ends in the water floor) |
| cave_6 -> cave_7, cave_7 -> cave_8 | 0 / 0 | 0 / 0 | 0 | 0 | 4 to 5 | timeout 13 (standing in water: no glide; refused live now) |
| cave_8 -> cave_9 | 2 / 2 | 1 / 1 | 7.6 | 114.3 | 52 | ground 10, water 1 |
| cave_9 -> cave_10 | 0 / 0 | 0 / 0 | 0 | 0 | 41 | failed 13 (no start found) |
| cave_10 -> cave_11 | 4 / 8 | 1 / 7 | 19.8 | 5.7 | 72 | ground 7, water 2 |
| cave_11 -> cave_12 | 12 / 13 | 12 / 12 | 2.2 | 0 | 5 | ground 1 |
| cave_12 -> cave_13 | 8 / 10 | 5 / 10 | 6.9 | 26.8 | 26 | ground 5 |
| cave_13 -> cave_14 | 10 / 11 | 7 / 7 | 11.1 | 7.4 | 28 | ground 3 |
| cave_14 -> cave_15 | 3 / 4 | 3 / 3 | 7.6 | 2.0 | 23 | water 7, ground 3 |
| cave_15 -> cave_16 | 5 / 6 | 5 / 6 | 5.8 | 0.6 | 21 | water 6, ground 2 |
| cave_16 -> cave_17 | 5 / 9 | 3 / 7 | 9.9 | 5.4 | 39 | ground 8 |
| cave_17 -> cave_18 | 9 / 11 | 9 / 10 | 8.6 | 8.3 | 29 | ground 4 |
| cave_18 -> cave_19 | 8 / 12 | 5 / 12 | 10.5 | 20.3 | 37 | ground 5 |
| cave_19 -> cave_20 | 2 / 3 | 1 / 3 | 22.6 | 3.5 | 90 | ground 11 |
| cave_20 -> cave_21 | 6 / 9 | 4 / 7 | 10.1 | 1.6 | 34 | ground 7 |
| cave_21 -> cave_end | 13 / 11 | 12 / 11 | 6.8 | 0.4 | 13 | - |

- `leg`, route B: cave_4 -> cave_5 0 / 0 (water 13); cave_5 -> cave_shortcut 0 / 0, hits in 13 of 13, 18.4 rockets,
  110.6 damage (live; 60.0 generous), 129 partial plans; cave_shortcut -> cave_end 10 / 11 done but none clean (3.5
  damage).
- `route` (the whole route as one window): A 0 of 13 at both budgets (water after about 110 ticks), B 0 of 13 (water 13,
  8.4 / 14.2 damage).
- `executor` (arrived of 13 burns, the same at both budgets but where noted): route A cave_start -> cave_1 5 / 6 (the fly
  45 window lands short, the walks after it fail at the 2-high step), cave_1 -> cave_2 13 / 13 (one window, 14.8 rockets,
  2.1 damage live, 0.6 generous), cave_2 -> cave_3 0 / 1, cave_3 -> cave_4 0, cave_4 -> cave_5 13 (walked), cave_5 ->
  cave_6 0, cave_6 -> cave_7 0, cave_7 -> cave_8 0, cave_8 -> cave_9 10 / 12 (walk fails, a fly 36 window, walk), cave_9 ->
  cave_14 13 each (walked), cave_14 -> cave_15 0, cave_15 -> cave_end 13 each (walked). Route B: cave_4 -> cave_5 13
  (walked); cave_5 -> cave_shortcut 0 and cave_shortcut -> cave_end 0: the corridor is walk legs only and the walks fail,
  so the executor never tries the flight `leg` mode shows is possible. Every failed leg is fast: five re-plans of the same
  corridor, each walk refused at once.
- `walk` (the navigator alone): route A walks 15 of 22 legs (not cave_start -> cave_1, cave_3 -> cave_4, cave_5 -> cave_6,
  cave_6 -> cave_7, cave_7 -> cave_8, cave_8 -> cave_9, cave_14 -> cave_15), route B 1 of 3.

**On the server** (`fly-cave.test.ts`, bds-fly2). `truth:cave` builds the box from 54 447 boxes of air and water in 299
messages (535 k characters): the boxes 1.1 s, sent 15.7 s, built 15.9 s (2 pieces under ticking areas, 270 ticks), 33 s in
all for 9.8 M cells (26 s the second time: built 10.0 s, 196 ticks). Two runs, every run completed both times (636 / 595 s;
a / b where they differ; trip C from a third run and the second):

| run | arrived | notes |
|---|---|---|
| tripC: `!fly` home -> cave_start | no (71 / 99 off) | the corridor plan partial (the layer's 4 000 ms search limit: one fly leg of 997 blocks ending 33 from the goal), the cruise to its end, "no landing spot near it with a walking path", landed on dry ground by the entrance, 31.7 s, 0 damage; the walk in not tried. Without the fly-over of the ground between home and the box the layer's legs ran 64 to 94 % through unknown space and were walked: 5 re-plans, 0 rockets |
| walkA: route A walked | 16 of 22 legs | not cave_start -> cave_1, cave_3 -> cave_4, cave_5 -> cave_6, cave_6 -> cave_7, cave_8 -> cave_9, cave_10 -> cave_11 (all `unreachable` at once but cave_6 -> cave_7); 10 to 172 ticks in water on 7 legs; 10 fall damage on cave_14 -> cave_15 |
| flyA: route A, `underFly` on | 15 / 14 of 22 legs | flown: cave_start -> cave_1 (22.8 s, 1 rocket, 0 damage / 4.1 s, 2 rockets, 3.7 damage; one window), cave_1 -> cave_2 (5.4 / 22.1 s, 1 / 2 rockets, 0 damage), cave_8 -> cave_9 (walk refused, a fly 36 window landing 3 of 4 goals, walk: 0.4 damage / the window hit the walls for 9.2 and the trip stopped on health 10.8 under 12); the other arrivals walked; failed: cave_2 -> cave_3 (fly 18 refused five times), cave_3 -> cave_6 and cave_6 -> cave_7 (walks refused), cave_10 -> cave_11 (walk then fly 22 refused) |
| flyB: route B, `underFly` on | 0 of 3 legs | every corridor walk legs only (cave_5 -> cave_shortcut: walk + fly 16 to 39, the walk part refused; then no corridor) |

Where the server and the offline walk disagree (cave_7 -> cave_8 and cave_14 -> cave_15 walk on the server only, cave_10
-> cave_11 offline only), the difference is the server's water and stand-in blocks against the extract's cubes; the legs
that fail on both fail the same way (`unreachable` before a step).

**No flight from water**: `fly-takeoff-water.test.ts` fires 19 rockets with `UNANSWERED_ROCKETS` lifted (the Realm's bug:
20 rockets into a glide that never came).

## Open points

- The executor walks short fly legs (under `UNDER_FLY_MIN` 24) and the walks fail: on route B it never flies the shortcut
  that `leg` mode flies (cave_shortcut -> cave_end done 10 of 13 as a window). A failed walk should leave the fly leg to
  the flight.
- `leg` mode's misses are mostly touchdowns short of the landing (`ground`) and glides into water floors (`water`);
  cave_5 -> cave_shortcut hits the wall in every run (110 damage at the live budget).
- The extract rounds partial blocks to full cubes and builds avoid cells (lava, fire, cactus...) as stone.
- The sky stretch is not benched offline (the executor's `flySky` port stands the body on its cell); trip C's cruise flies
  over the flat world, not the real terrain between home and the cave (the replica's surroundings came later, decision
  0074).
- `fly-corridor.test.ts`'s `flyChain` duplicates `flyCaveWindow`; the TrackerChain's stats do not sum `refused`; drive.ts /
  flyStretch has no water check of its own (stepBody ends the glide, the bench scores it `water`).
- The walk navigator in the cave (its owner's): a walk that starts in water finds "no standable node"; a goal in water is
  not standable; `unreachable` at once on 6 to 7 legs of route A; the executor re-plans the same corridor five times in
  under a second after a failed walk; walks through water spend 117 to 172 of about 200 ticks in it
  ([../dev/flight-caves.md](../dev/flight-caves.md) "Walking and swimming in the cave").
