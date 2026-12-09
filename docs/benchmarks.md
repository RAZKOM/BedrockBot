# Benchmarks: the common jobs on generated ground

One e2e suite runs the jobs the bot spends its days on, the same way every time, and writes one JSON row a run: how
long it took, what it got, where the time went, what failed and why. It answers "is the bot good at its work, and where
is it slow" with numbers instead of impressions, and it is how a change that should make a job faster is proven.
The rule changes that came out of it are decision [0127](decisions/0127-benchmark-fixes.md).

- `bot/test/e2e/bench-jobs.test.ts`: the jobs, the protocol (its header), one row a run.
- `bot/test/e2e/bench-truth.ts`: the bot wired like the command line, the server set-up, the time sampler.
- `bot/test/e2e/bench-survey.test.ts`: the survey that chose the spots (run once on a fresh world).
- The counters the rows read live in the code they count: `Navigator.totals` (skills/nav/navigator.ts: gotos, failed
  gotos by reason, ticks walking / planning / acting / waiting, distance, plans and their ms, stuck, corrections) and
  `Digger.stats` (skills/dig/digger.ts: digs, done, failed by reason, ticks, the break table's ticks).

## The protocol

**The world.** A generated world, not a flat one: the jobs must meet real ground (hills, forests, caves, water). The
test servers are set up flat in their compose files, so the benchmark replaces the world's `level.dat` with one for
the default generator and seed 7 and deletes the world's `db`: the server generates the same terrain from the seed
every time. **Before every run** the world is reset that way (stop the container, delete `db`, put the `level.dat`
back, start, wait for the truth pack): every run meets the same untouched ground, whatever ran before it. The server is
made peaceful, the clock frozen at noon, the weather clear, mob spawning off, fall damage on, drops on.

**The bot.** A fresh bot each run, wired like the command line (`--task afk`): settings in memory, the planner worker,
the world cache in a new empty folder (it has seen nothing of this world), the coarse layer. It is teleported to the
run's spot, given the job's kit with the truth pack, the job's set-up is built (a field, a pen, chests), and the job's
command is typed as the console would.

**The end.** The run ends when the job's user process has been gone for 3 s (the home chore: every process), or at the
job's cap (then `!stop`; the row says `capped`). Its time is from the command to the last moment the job was busy.

**The spots.** Five spots on land under the sky with oak within 48 and coal and iron within 32 (the survey: 52 to 999
oak logs, 63 to 149 iron and 337 to 748 coal ore within those radii); two are on a mountain (feet 119 and 110), three
on rolling ground by a lake. Run i of every job is at spot i, so a job's five runs see five kinds of ground and the
same five in every arm. The walks and flights have their own pairs (from, to): 200 and 500 blocks on foot (down and up
the mountain, over the forest, round the lakes), about 1000 by elytra (949 to 1273, over forest, ocean and mountain).

| Job | Command | Kit | Set-up | Cap |
|---|---|---|---|---|
| mine-coal-stone, mine-coal-live | `!mine coal_ore 32` | stone tools / netherite tools and armour | none | 300 s |
| mine-iron-stone, mine-iron-live | `!mine iron_ore 16` | stone / netherite | none | 420 s |
| mine-diamond-live | `!mine diamond_ore 4` | netherite (a stone pickaxe cannot harvest it) | none | 600 s |
| wood | `!get log 64` (any log kind counts; `!get oak_log 64` until Track RF11, when a kind named came to count that kind only) | stone | none | 600 s |
| get-cobble, get-dirt | `!get cobblestone 64`, `!get dirt 64` | stone | none | 420 s |
| farm | `!farm` | stone | a 9 x 9 field of ripe wheat round a water cell | 400 s |
| get-wheat | `!get wheat` | stone | the same field | 400 s |
| breed | `!breed cow 2` | stone, 16 wheat | a 7 x 7 fence pen, 4 adult cows (summoned grown up) | 120 s |
| unload | `!unload` | a full inventory of mined loot (34 stacks) | 4 chests round home | 180 s |
| home-chore | none (the chore, `autoUnload` on) | the same | the same | 180 s |
| bring | `!bring iron_ingot 192 home` | stone | 3 chests 13 to 14 off home (192 iron, torches), scanned first | 180 s |
| goto-200, goto-500 | `!goto x y z` (`autoFly` off) | stone | none | 300 s, 420 s |
| fly-1000 | `!fly x y z` | netherite, elytra, 192 rockets | none (bds-fly3) | 300 s |

## What a run measures

Each row (one JSON line):

- **Result**: the end line, the time, `capped`, the items gained of the job's kind (inventory counts; `breed`: the
  calves), the target, items an hour, the time to the first item, deaths, damage taken.
- **Where the time went**, every tick of the run in one bucket: `dig` (the Digger busy), `walk` / `plan` / `act` /
  `wait` (the navigator's phase: following a path or retreating; waiting for a plan or for the "why" searches; a door,
  a dig or a place of the path; holding still), `pickup` (a collect), `chest` (a container open), `job` (the job's
  process busy with none of these: planting, feeding, choosing), `idle`. The shares are of the ticks until the job
  went quiet.
- **The navigator**: gotos, failed gotos by reason, distance walked, plans and their ms, stuck, corrections,
  unloaded-world waits. **The Digger**: digs, done, failed by reason, ticks, the break table's ticks. **The miner**: its
  own stats when the job mined.
- **The pace**: what a good player needs for the same work, and the run's time over it (`slow`). The estimate is the
  break table's time for the blocks the run dug (the Digger's expected ticks / 20) plus the distance the run walked at
  a sprint (5.6 blocks a second); for a walk or a flight the straight line at 5.6. It is a floor, not a goal: a player
  walks round hills too, and a sprint is not always possible; a `slow` of 1.5 is near a player, 3 is clearly behind.
  For the farm the table's break time of ripe wheat is 0, so the floor is the walk alone; a player harvesting and
  replanting by hand does about 3 crops a second.
- **The cause** of a failed or short run: died, capped, inventory full, no tool, unreachable, timeout, stuck, short
  (fewer items than the target), not arrived.

The run's log (info and, with `BENCH_DEBUG=1`, debug lines) goes into `BENCH_LOG`, one file a run.

## How to run

The servers: any test BDS whose world can be replaced (the benchmark's own were bds-world for the ground jobs and
bds-fly3 for the flight). Keep the original world: copy `worlds/<name>` and `server.properties` aside first, and put
them back after (the reset deletes the world's `db`). The flat world's `level.dat` must be swapped for a default
generator's with seed 7: take the `level.dat` of any world BDS generated with `level-type=DEFAULT` and set its
`RandomSeed` to 7 (`Generator` is 1; the file is little-endian NBT after an 8-byte header of version and length, which
prismarine-nbt reads and writes). Keep that file outside the world folder: the reset copies it back before each run.

```sh
# one job, one run at a time (the world reset before each run outside the suite)
BDS_E2E=1 BENCH_JOB=wood BENCH_N=1 BENCH_FROM=0 BENCH_ARM=before \
  BENCH_OUT=rows.jsonl BENCH_LOG=logs BENCH_DEBUG=1 \
  pnpm --filter bot exec vitest run --project e2e test/e2e/bench-jobs.test.ts
BENCH_JOB=list ...        # prints the job ids
BENCH_BDS_PORT=19212 BENCH_BDS_CONTAINER=bds-fly3 BENCH_JOB=fly-1000 ...   # the flight
BENCH_SET=k=v,k=v ...     # settings for every run (an arm's switches)
BENCH_BUDGET=840 ...      # a run starts only when its cap fits (keeps one invocation under 15 minutes)
```

`BENCH_BDS_HOST`, `BENCH_BDS_PORT` (19142) and `BENCH_BDS_CONTAINER` (bds-world) pick the server; `BENCH_VERBOSE=1`
prints the bot's lines. A full arm is 17 jobs x 5 runs, about three and a half hours with a reset before each run.

## Reading the rows

Two corrections of the first rows of the "before" arm are made when they are read (the summary script does it, and
the harness counts the right thing since): `breed`'s yield is the calves (the first rows counted items carried, 0);
the first `wood` row counted oak logs only, while `!get oak_log` counts every log kind (its end line says how many).

The unload job's yield is not counted as items: its end line says how many stacks went into how many chests. In 1
of 10 runs the home chore began the unload before the command did (`unload started (was home-chore)`): the command
moved 22 stacks, the chore 11, in the same time.

## Results: the common jobs (BDS 1.26.60.6)

Two arms (2026-11-22) on the same five spots, every run on a freshly reset world: **before** (the base before the fixes of decision 0127, with
the counters added and nothing else) and **after** (the tree with those fixes at their defaults: the near walk's
bound and the staircase's detours on). A third arm, **sprint**, ran a follower that sprinted through steps and turns
(dropped, below) on the jobs that walk most. Columns: runs done of runs (a run is done when it got its target and
ended by itself); the time from the command until the job went quiet; items each run; items an hour; `slow`, the
run's time over a player's pace (the break table plus a sprint over the distance walked; for a walk or a flight the
straight line at a sprint); the same with the 5 ticks a player waits between two blocks too (the game's break delay,
which every dig pays, the bot's and a player's); the walk's speed (blocks a second while a path is followed); the
causes of the runs not done. `n/a`: a job whose work is chest moves or feeding, where the pace is its walk alone.

| Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | Slow with the break delay | Walk speed (b/s) | Failed by cause |
|---|---|---|---|---|---|---|---|---|---|---|
| mine-coal-stone | before | 5 of 5 | 81.4 | 76, 94, 85, 81, 76 | 32, 33, 32, 33, 32 | 1 459 | 1.40 | 1.13 | 3.70 | - |
| mine-coal-stone | after | 5 of 5 | 82 | 76, 96, 82, 84, 74 | 32, 33, 32, 33, 32 | 1 411 | 1.38 | 1.12 | 3.64 | - |
| mine-coal-live | before | 5 of 5 | 57.1 | 50, 64, 58, 57, 52 | 32, 33, 32, 33, 33 | 2 081 | 1.66 | 1.19 | 3.69 | - |
| mine-coal-live | after | 5 of 5 | 58.3 | 50, 68, 58, 59, 52 | 32, 33, 33, 34, 34 | 2 071 | 1.68 | 1.21 | 3.60 | - |
| mine-iron-stone | before | 5 of 5 | 122.8 | 103, 123, 70, 162, 155 | 16, 16, 16, 16, 16 | 469 | 1.60 | 1.34 | 4.43 | - |
| mine-iron-stone | after | 5 of 5 | 116.1 | 66, 116, 67, 160, 154 | 16, 16, 16, 16, 16 | 496 | 1.53 | 1.27 | 4.34 | - |
| mine-iron-live | before | 5 of 5 | 97.5 | 59, 98, 54, 130, 106 | 17, 16, 16, 16, 16 | 591 | 1.73 | 1.37 | 4.37 | - |
| mine-iron-live | after | 5 of 5 | 99.3 | 56, 99, 57, 131, 107 | 16, 16, 16, 16, 16 | 580 | 1.80 | 1.37 | 4.26 | - |
| mine-diamond-live | before | 1 of 5 | 86.5 | 39, 46, 87, 93, 196 | 0, 0, 0, 0, 4 | 0 | 1.63 | 1.08 | 4.28 | short 4 |
| mine-diamond-live | after | 5 of 5 | 251 | 485, 248, 500, 251, 196 | 4, 4, 4, 4, 4 | 57 | 1.73 | 1.12 | 3.73 | - |
| wood | before | 5 of 5 | 251.7 | 449, 252, 300, 234, 144 | 68, 64, 65, 65, 64 | 915 | 2.79 | 2.37 | 3.53 | - |
| wood | after | 5 of 5 | 148.8 | 139, 149, 170, 149, 105 | 68, 66, 64, 64, 64 | 1 594 | 1.68 | 1.37 | 3.49 | - |
| get-cobble | before | 5 of 5 | 80.5 | 81, 83, 77, 80, 81 | 65, 66, 64, 65, 64 | 2 878 | 1.56 | 1.10 | 3.35 | - |
| get-cobble | after | 5 of 5 | 80.2 | 83, 87, 78, 80, 79 | 65, 65, 64, 65, 64 | 2 918 | 1.57 | 1.11 | 3.40 | - |
| get-dirt | before | 5 of 5 | 44.1 | 44, 44, 44, 49, 48 | 74, 67, 72, 76, 71 | 5 607 | 2.22 | 1.19 | 3.14 | - |
| get-dirt | after | 5 of 5 | 44.6 | 45, 43, 42, 50, 48 | 74, 68, 72, 76, 73 | 5 706 | 2.20 | 1.18 | 3.04 | - |
| farm | before | 5 of 5 | 78.9 | 74, 79, 79, 76, 79 | 81, 81, 81, 81, 81 | 3 696 | 5.99 | 2.34 | 2.90 | - |
| farm | after | 5 of 5 | 79.3 | 79, 78, 83, 78, 83 | 81, 81, 81, 81, 81 | 3 677 | 5.67 | 2.35 | 2.92 | - |
| get-wheat | before | 5 of 5 | 77.6 | 76, 79, 78, 78, 78 | 81, 81, 81, 81, 81 | 3 758 | 5.78 | 2.33 | 2.92 | - |
| get-wheat | after | 5 of 5 | 77.3 | 80, 75, 80, 76, 77 | 81, 81, 81, 81, 81 | 3 772 | 5.34 | 2.30 | 2.95 | - |
| breed | before | 4 of 5 | 7.1 | 10, 8, 7, 6, 5 | 2, 2, 2, 2, 1 | 935 | n/a | n/a | 2.78 | short 1 |
| breed | after | 4 of 5 | 5.1 | 5, 5, 5, 7, 5 | 1, 2, 2, 2, 2 | 1 412 | n/a | n/a | 2.73 | short 1 |
| unload | before | 5 of 5 | 6.9 | 6, 6, 7, 7, 7 | 0, 0, 0, 0, 0 | 0 | n/a | n/a | 2.96 | - |
| unload | after | 5 of 5 | 6.9 | 6, 6, 7, 7, 7 | 0, 0, 0, 0, 0 | 0 | n/a | n/a | 2.99 | - |
| home-chore | before | 5 of 5 | 8.3 | 9, 8, 6, 8, 6 | 0, 0, 0, 0, 0 | 0 | n/a | n/a | 3.02 | - |
| home-chore | after | 5 of 5 | 8.7 | 9, 9, 8, 6, 9 | 0, 0, 0, 0, 0 | 0 | n/a | n/a | 3.12 | - |
| bring | before | 5 of 5 | 9.4 | 9, 9, 10, 9, 9 | 192, 192, 192, 192, 192 | 73 532 | 1.50 | 1.49 | 4.44 | - |
| bring | after | 5 of 5 | 9.4 | 10, 9, 9, 9, 9 | 192, 192, 192, 192, 192 | 73 532 | 1.50 | 1.49 | 4.44 | - |
| goto-200 | before | 5 of 5 | 83 | 83, 68, 61, 113, 216 | 0, 0, 0, 0, 0 | 0 | 2.32 | 2.32 | 4.16 | - |
| goto-200 | after | 5 of 5 | 82.1 | 82, 72, 61, 113, 216 | 0, 0, 0, 0, 0 | 0 | 2.30 | 2.30 | 4.16 | - |
| goto-500 | before | 5 of 5 | 207.6 | 290, 154, 143, 215, 208 | 0, 0, 0, 0, 0 | 0 | 2.16 | 2.16 | 4.26 | - |
| goto-500 | after | 5 of 5 | 191 | 290, 151, 142, 202, 191 | 0, 0, 0, 0, 0 | 0 | 1.99 | 1.99 | 4.33 | - |
| fly-1000 | before | 5 of 5 | 61.3 | 61, 55, 97, 126, 51 | 0, 0, 0, 0, 0 | 0 | 0.33 | 0.33 | 3.59 | - |
| fly-1000 | after | 5 of 5 | 62.3 | 62, 57, 75, 133, 55 | 0, 0, 0, 0, 0 | 0 | 0.33 | 0.33 | 3.70 | - |

### The ranking and the causes (before)

By failure rate:

1. **`!mine diamond_ore 4`: 4 of 5 runs got nothing.** The branch staircase down to y -58 was blocked at its tip on all
   three sides (straight, right, left): gravel over the step at y 100, 70 and 22 (`gravity_above`), water beside it at
   y 52 (`next_to_liquid`). The run ended `blocked` 18 to 42 steps down and the miner said `none_left`. The one run that
   was done met nothing on the way.
2. `!breed cow 2` fed one pair of two in 1 of 5 runs (decision 0127 "Open points"): the set-up had summoned a calf
   among the four cows (point 8 below).

By distance from a player's pace (with the break delay; the jobs the pace does not describe left out):

| Job | slow | Where the time went |
|---|---|---|
| wood | 2.37 | 46 % of the ticks planning; 54 walks to an item or a stand cell by a tree timed out |
| goto-200, goto-500 | 2.32, 2.16 | the way 1.2 to 4.4 times the straight line; walking at 4.2 blocks a second, a sprint's 5.6 |
| farm, get-wheat | 2.34, 2.33 | harvesting at 6 to 7 ticks a crop, planting, short pickups (the pace counts no planting) |
| mine-iron-stone, mine-iron-live | 1.34, 1.37 | 10 % planning on one spot (3 pickup walks timed out) |
| mine-coal, get-cobble, get-dirt | 1.10 to 1.21 | near a player: the digs, at the break table's time |

The causes named, in that order (the first two fixed, the third tried and dropped):

1. **A staircase blocked at its tip ended the run** (docs/dev/mining.md "A blocked staircase backs up and turns").
2. **A walk to something near searched the whole loaded world** (docs/dev/pathfinding.md "A near walk has a bound"). A
   goal no short way reaches (a sapling on the leaves, a cell behind the trunk's last log, an item on a ledge) was
   searched for until the search touched an unloaded chunk (130 000 to 200 000 nodes, 0.7 to 1.3 s); with unknown
   world in the way the navigator waited and searched again every 10 ticks, up to the walk's own timeout (the
   collect's 300 ticks, the feller's 600). One wood spot lost 6 181 of its 8 989 ticks that way, three others 1 792 to
   3 139; one iron spot lost 426.
3. **The walk's speed on rolling ground** (docs/pathfinding.md "Sprinting through steps and turns: measured and
   dropped"). A sprint ends before every jump and drop and starts again only on a straight run of 6 walk nodes; a turn
   of more than 15 degrees ends it. The walks sprinted 15 to 37 % of their walking ticks.

### The fixes, before and after

1. **A blocked staircase backs up and turns** (mine/branch.ts). `!mine diamond_ore 4` with the netherite kit: before,
   1 of 5 runs done (0 diamonds on the other 4 spots); after, 5 of 5, 4 diamonds each. On each of the 4 spots that had
   been blocked the staircase took one detour (`back 3 step(s) ... turning off there (detour 1)`); the spot done before
   took the same 195.8 s. The first diamond came 98 to 216 s after the command; the runs took 196 to 500 s, up to about
   4 minutes of it the way back to the surface (decision 0127 "Open points").
2. **A walk to something near has a bound** (nav/nearway.ts). `!get oak_log 64`: the median 252 -> 149 s, 915 -> 1 594
   logs an hour (+74 %), the slowest spot 449 -> 139 s; walks that timed out 54 -> 2, the share of ticks planning 46 ->
   5 %; instead 86 walks ended `unreachable` within a few ticks and the job went on to the next item or cell. `!mine
   iron_ore 16` with stone tools: the spot that lost 426 ticks 103 -> 66 s, the others within a second or two (the
   median 123 -> 116 s). Every other job is within its run-to-run spread (the table).

3. **The farm at a player's pace** (skills/farm/farmer.ts, dig/digger.ts `breakMany`; docs/dev/farming.md "Harvest
   and planting several a tick", "Drops picked up on one walk"). Two arms (2026-12-02) on the same five spots, every
   run on a freshly reset world: **before** (the tree before the change) and **after**.

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | Slow with the break delay | Walk speed (b/s) |
   |---|---|---|---|---|---|---|---|---|---|
   | farm | before | 5 of 5 | 78.2 | 74, 71, 78, 78, 79 | 81, 81, 81, 81, 81 | 3 729 | 5.76 | 2.28 | 2.92 |
   | farm | after | 5 of 5 | 30 | 30, 30, 30, 31, 31 | 81, 81, 81, 81, 81 | 9 720 | 1.88 | 0.84 | 3.59 |
   | get-wheat | before | 5 of 5 | 75.1 | 75, 78, 70, 78, 75 | 81, 81, 80, 81, 81 | 3 883 | 6.17 | 2.31 | 2.85 |
   | get-wheat | after | 5 of 5 | 30.7 | 29, 33, 35, 30, 31 | 81, 81, 81, 81, 81 | 9 498 | 1.85 | 0.84 | 3.59 |

   Where the ticks went (the job's state, the mean ticks of a run), farm before -> after: harvest 500 -> 16, planting
   381 -> 44, picking up the drops 546 -> 457, the other walks 90 -> 83; by bucket the Digger's share 33 -> 3 % and the
   walking 33 -> 83 %. Each harvest of a stand is one batch (74 and 6 crops in 10 and 2 ticks), each planting one or
   two batches; the drops of the first stand (94 to 202) are picked up on 4 rows of 9 to 11 blocks (once 2 rows and 12
   cells for the 34 drops they left), 49 to 63 blocks in all, and 15 to 23 walks a run where there were 36 to 54. The pickup walk now dominates: 88 to 101 blocks walked against 58 to 83 before (the
   rows also cross ground the walks to each drop never needed), at 3.6 blocks a second where a player sprints. slow
   with the break delay is under 1 because the pace counts the game's 5-tick break delay for every crop and an instant
   block in a batch does not pay it (docs/digging.md "Instant blocks several a tick"). The bot's rules held on every
   run: 80 harvested and 80 planted, no farmland trampled, no unripe crop broken.

4. **Wood at a player's pace** (skills/tree/feller.ts `footSpots`, skills/collect/collect.ts `missed`; docs/dev/wood.md
   "Beside the foot", "Collect"). Two arms (2026-12-03) on the same five spots, every run on a freshly reset world:
   **before** (the tree before the change) and **after**.

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | Slow with the break delay | Walk speed (b/s) |
   |---|---|---|---|---|---|---|---|---|---|
   | wood | before | 5 of 5 | 145.9 | 189, 144, 131, 146, 156 | 65, 66, 64, 64, 64 | 1 579 | 1.77 | 1.44 | 3.57 |
   | wood | after | 5 of 5 | 113.5 | 133, 114, 161, 103, 106 | 66, 65, 64, 65, 68 | 2 062 | 1.53 | 1.23 | 3.54 |

   Where the time went before (the run's log, summed over the 5 runs, 766 s): picking up 340 s (44 %: the collect
   after each of 58 trees 235 s, about 4 s a tree, and 28 sweeps of drops near 105 s), the log digs 240 s at the break
   table's time (a stone axe: 15 ticks a log), the aim and the game's 5-tick break delay 73 s (4 ticks a log), the
   walks to the trees 85 s and to another stand cell 27 s. A player stands beside the trunk and breaks it bottom up,
   so every drop falls down the emptied column and is picked up as it lands; the bot felled from any cell in reach (up
   to 4.75 blocks off) and then walked to each drop at the foot (165 of the 323 logs came in that walk). It also
   searched twice for each drop no short way reached (88 such answers, `unreachable` again every time, 1.4 to 1.5 s
   more an item) and again in every later sweep: saplings and logs lying on leaves.

   The fixes: the walk to a cell beside the foot before the first log (decision 0006 addendum point 6), and an item no
   way reaches given up at the first answer and not searched again while it lies there (point 7). After, summed over
   the 5 runs (617 s): picking up 171 s (the collect after each of 59 trees 133 s, 2.2 s a tree; 11 sweeps 38 s), the
   digs 243 s and the aim and delay 78 s as before, the walks to the trees with the step beside the foot 124 s and no
   other stand cell. Gotos 270 -> 163, of them `unreachable` 101 -> 24 and `blacklisted` 26 -> 0; planning 4.0 -> 1.2 s;
   the collect after a tree a median 51 -> 22 ticks, and 18 of the 59 needed no walk at all (the top log's drop lands
   in the body's box after the fell ends); logs gained in it 165 of 323 -> 123 of 328 (a 4-log oak's leaves ring its
   trunk at head height, so it is felled from outside them as before, and its drops are walked to). 4 spots of 5
   were faster (189 -> 133, 144 -> 114, 146 -> 103, 156 -> 106 s); the third took 131 -> 161 s because the run went
   another way among small oaks (13 trees, 286 blocks walked against 167): which tree is nearest depends on where the
   body ends, and the distance walked varied 78 to 286 blocks over the after runs. 0 deaths, 0 damage, 0 corrections in
   both arms. Saplings picked up 34 -> 23 and sticks 16 -> 11 (they are still picked up: the runs are shorter, so fewer
   leaves decayed, and one lying on leaves waits there until they do).

   The other candidates, measured and left: logs out of one stand's reach (the re-path walks were 27 s of 766 and 1
   pillar in 5 runs; from the foot the trees of these spots are in reach, 4 to 14 logs); the tree order (nearest by
   the straight line; the walks to the trees were 11 % of the time); leaf digs (18 in 5 runs in both arms: before all
   in the walks that may dig to a drop, after 7 under log drops on the leaves at the end of a fell and 11 in such
   walks, which went 8 -> 5); the break time and the break delay (the axe's time is the table's, and a player waits
   the delay too: "Tried and dropped").

   The collect is the miner's too, so one after arm each of two mining jobs, against the after rows of the table
   above (2026-11-22, an older tree):

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | Slow with the break delay | Walk speed (b/s) |
   |---|---|---|---|---|---|---|---|---|---|
   | get-cobble | after | 1 of 5 | 74.4 | 83, 79, 69, 74, 74 | 68, 61, 59, 60, 61 | 2 949 | 1.56 | 1.11 | 3.66 |
   | mine-coal-live | after | 5 of 5 | 57 | 45, 61, 57, 52, 57 | 32, 32, 32, 33, 34 | 2 147 | 1.71 | 1.29 | 3.95 |

   Their times are within the spread of the older rows (80.2 and 58.3 s), and no collect of the ten runs met an item
   no way reaches. get-cobble's four short runs are the miner's walk back up to the start (`mine: back up to ...`):
   after `mine stone: 64/64 done` it pillared with 3 to 5 of the cobblestone it had mined (point 5).

5. **The way back walks the mine's own way** (skills/mine/trail.ts; decision 0127 addendum "the way back walks the
   mine's own way"; docs/dev/mining.md "The way back walks the mine's own way"). Two arms (2026-12-03) on the same five
   spots, every run on a freshly reset world: **before** (the tree before the change) and **after**. The walk back:
   from `branch: back to the surface at ...` or `mine: back up to ...` until the walk ends; `-`: the run ended at its
   start's height and walked nothing back.

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | The walk back (s) | Blocks it dug |
   |---|---|---|---|---|---|---|---|---|---|
   | mine-diamond-live | before | 5 of 5 | 320.8 | 482, 321, 495, 250, 192 | 4, 4, 4, 4, 4 | 45 | 1.71 | 256, 158, 255, 86, 83 | 340, 125, 276, 76, 63 |
   | mine-diamond-live | after | 5 of 5 | 210.0 | 300, 170, 317, 210, 147 | 4, 4, 4, 4, 4 | 69 | 1.66 | 72, 53, 74, 43, 37 | 0, 0, 0, 0, 0 |
   | mine-iron-live | before | 5 of 5 | 84.8 | 55, 95, 57, 137, 85 | 16, 16, 16, 16, 16 | 679 | 1.78 | 16, -, -, 20, 26 | 0, -, -, 0, 0 |
   | mine-iron-live | after | 5 of 5 | 82.8 | 57, 100, 54, 120, 83 | 16, 16, 16, 16, 16 | 696 | 1.75 | 18, -, -, 20, 28 | 0, -, -, 0, 0 |
   | mine-coal-live | before | 5 of 5 | 51.8 | 51, 59, 53, 52, 52 | 32, 32, 32, 32, 33 | 2 224 | 1.71 | 11, 12, 8, 10, 10 | 12, 0, 0, 0, 0 |
   | mine-coal-live | after | 5 of 5 | 53.8 | 51, 59, 55, 49, 54 | 32, 32, 32, 32, 33 | 2 208 | 1.67 | 11, 13, 9, 10, 10 | 12, 0, 0, 0, 0 |

   Before, the diamond run's way back was one goto from where the run ended (off the staircase, down falls and shafts
   it had dug, often in a cave) to the staircase's top: its first plans were cut by their budget in 4 of 5 runs, the
   plain search went up the cave towards the goal into dead ends, and the long dig search ran in 3 (121, 251 and 338
   blocks to dig). After, every run walked back along the cells it had stood in: 74 to 152 cells in 4 to 9 legs, 1 to
   3 of them climbed (a shaft it had dug down, a fall), 0 blocks dug, no long dig search; the median run 110 s
   shorter. The iron and coal runs are within their spread; 3 of their 10 ways back were long enough to take the
   mine's way (33 to 58 cells, 0.8 to 2.5 s slower than the one goto before), the others were refused it (the start
   11 to 16 blocks off, or a way of 143 blocks for 45 straight) and walked as before.

   The climb back up after `!get cobblestone 64` (point 4) is the same walk back: the miner's climb put a staircase of
   at most 12 blocks before the pillar and a longer one after it, so it pillared with the job's own blocks. A job whose
   drops are throwaway blocks now digs a staircase of any length first (decision 0127 addendum point 5). The before arm
   ran the trail's tree without that change:

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | The walk back (s) | Blocks it dug | Blocks it placed |
   |---|---|---|---|---|---|---|---|---|---|---|
   | get-cobble | before | 2 of 5 | 74.1 | 74, 80, 71, 72, 82 | 64, 61, 59, 59, 66 | 2 962 | 1.57 | 9, 6, 5, 6, 10 | 10, 0, 0, 0, 11 | 0, 4, 5, 5, 0 |
   | get-cobble | after | 3 of 5 | 81.5 | 87, 79, 82, 85, 76 | 69, 60, 68, 66, 61 | 2 858 | 1.58 | 14, 6, 12, 13, 4 | 16, 0, 12, 15, 0 | 0, 5, 0, 0, 3 |

   Where a staircase was planned the pillar is gone (the third and fourth spots: 12 and 15 blocks dug, 6 to 7 s more
   than the pillar). The two runs still short met a hollow the job had dug round the body, where the staircase plan
   (greedy, a step at a time) found no step up (`no floor at ...`, `more than 64 steps`): the pillar, the last resort,
   still spent 5 and 3 of the job's blocks. Point 6 replaces this order.

6. **A kind whose drops a pillar places ends with its count** (skills/mine/miner.ts `climbReserve`, `topUp`,
   `minedCount`; skills/index.ts `BotSkills.pillarLast`; decision 0127 addendum "a kind whose drops a pillar places
   ends with its count"; docs/dev/mining.md "A kind whose drops a pillar places"). Two arms (2026-12-04) on the same
   five spots, every run on a freshly reset world: **before** (the tree of point 5 and the falling-block fix,
   c194a739) and **after**. The climb back up: from `mine: back up to ...` until the job's end; the blocks the bot
   placed on it, by kind.

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | The climb (s) | Blocks it dug | Blocks it placed |
   |---|---|---|---|---|---|---|---|---|---|---|
   | get-cobble | before | 4 of 5 | 80.7 | 69, 85, 82, 80, 81 | 60, 66, 67, 65, 66 | 2 931 | 1.58 | 4.8, 10.7, 10.8, 9.6, 10.1 | 0, 14, 13, 12, 11 | 4 cobblestone, 0, 0, 0, 0 |
   | get-cobble | after | 5 of 5 | 78.9 | 79, 80, 74, 74, 80 | 65, 65, 64, 64, 64 | 2 966 | 1.58 | 4.8, 5.7, 4.6, 5.6, 5.5 | 0, 0, 0, 0, 0 | 3, 4, 4, 4, 3 dirt |
   | mine-coal-live | after | 5 of 5 | 53.4 | 49, 61, 58, 53, 53 | 32, 32, 33, 32, 33 | 2 157 | 1.73 | - | - | - |
   | mine-iron-live | after | 5 of 5 | 75.3 | 59, 95, 51, 119, 75 | 16, 16, 16, 16, 16 | 765 | 1.75 | - | - | - |

   Before, 4 runs climbed by a staircase (11 to 14 blocks dug, 9.6 to 10.8 s) and the first found none (`no floor at
   ...`) and pillared with 4 of the job's cobblestone while it carried a dirt block: `64/64 done` with 60. After, every
   climb was a pillar of the dirt the job had picked up on its way (3 to 4 blocks, 4.6 to 5.7 s) and the end line says
   the inventory's count (`65/64 done`, `64/64 done`). The job carried other throwaway blocks in every run (11 to 21:
   the dirt and the stone kinds it walked over), so no run had to mine its climb's blocks first and none needed a rest
   after the climb. A first version that asked for the climb's blocks where the count was met ran 3 runs (73, 81 and
   74 s; 64, 65, 64 cobblestone, the same dirt pillars); its estimate there said 3 blocks where the climb placed 4.
   The ore jobs keep their climb (decision 0072 point 72's order) and count the blocks they broke: one after arm each,
   against point 5's after rows (53.8 and 82.8 s), within their spread.

   Where nothing else is carried the e2e measures it (test/e2e/mine-tunnel.test.ts `stone`, bds-dig: `!mine stone 6`
   from a cell in bedrock down a column of calcite to a pocket of stone, 16 cobblestone carried for the shaft's way
   back, then the same with 16 dirt too): before, `6/6 done` both times with 4 cobblestone fewer than at the start
   (the pillar placed 10 and 11 of them; the dirt was not placed); after, `7/6 done` both times with 7 more: with
   nothing else carried it mined 11 more first (17 in all, 26.3 s against 16.7 s) and pillared with 11 of them; with
   the dirt it mined none more and pillared with 11 dirt (18.6 s against 18.8 s).
7. **Where the ore jobs' time goes, and the climb out of a pit** (skills/mine/miner.ts `returnUp`, skills/mine/tunnel.ts
   `climbTo`'s `pillarFirst`; decision 0127 addendum "where the ore jobs' time goes"; docs/dev/mining.md "Direct
   tunnels (`tunnel.ts`)"). Three arms (2026-12-04) on the same five spots, every run on a freshly reset world:
   **before** (the tree of point 6 with counters of why the follower sprinted or not, nothing else), **after** (this
   change) and **dig** (the after tree with a dug block priced at the planner's default 12 for the miner's walks to
   its ores instead of the `digPenalty` setting's 60; measured, not taken, below).

   | Job | Arm | Done | Time (median, s) | Each run (s) | Items each run | Items / h (median) | Slow (median) | Slow with the break delay |
   |---|---|---|---|---|---|---|---|---|
   | mine-iron-live | before | 5 of 5 | 75.2 | 58, 102, 56, 117, 75 | 17, 16, 16, 16, 16 | 766 | 1.78 | 1.40 |
   | mine-iron-live | after | 5 of 5 | 73.9 | 61, 98, 53, 123, 74 | 17, 16, 16, 16, 16 | 779 | 1.78 | 1.42 |
   | mine-iron-live | dig | 5 of 5 | 73.8 | 53, 86, 56, 78, 74 | 16, 16, 16, 16, 16 | 780 | 1.78 | 1.35 |
   | mine-coal-live | before | 5 of 5 | 54.4 | 49, 58, 56, 50, 54 | 32, 32, 32, 32, 34 | 2 250 | 1.70 | 1.26 |
   | mine-coal-live | after | 5 of 5 | 52.8 | 45, 59, 56, 51, 53 | 32, 32, 33, 32, 33 | 2 250 | 1.69 | 1.25 |
   | mine-coal-live | dig | 5 of 5 | 52.7 | 47, 47, 57, 53, 53 | 32, 34, 32, 32, 33 | 2 254 | 1.70 | 1.25 |
   | get-cobble | after | 5 of 5 | 76.6 | 77, 78, 73, 76, 78 | 65, 65, 64, 64, 64 | 3 040 | 1.56 | 1.11 |
   | mine-diamond-live | after | 5 of 5 | 209.2 | 303, 170, 316, 209, 153 | 4, 4, 4, 4, 4 | 69 | 1.66 | 1.16 |

   Where the time went (before, shares of each run): iron walked 42 to 60 %, dug 20 to 30 %, placed and other actions
   6 to 20 %, planned 1 to 7 %, picked up 3 to 9 %; coal dug 46 to 66 % and walked 25 to 37 %. With the 5 ticks a
   player also waits between two blocks the jobs are 1.26 (coal) and 1.40 (iron) times a player's pace, not 1.7. The
   options, each against these runs:

   - *The order of the ores*: rejected. The way in the order the job took them equals the shortest order over the same
     ores (every order tried) in 10 of 10 runs (coal spot 4: 18 blocks against 17).
   - *Walking against tunnelling*: the largest cost, not changed here. On iron spots 1 to 3 the job pillared 3 to 8
     blocks up out of the shaft it had dug, walked across and dug 4 to 11 blocks down to the next ore at about the same
     depth, 9 to 19 s a leg, where a tunnel along the ore's depth was shorter: the planner priced each dug block at the
     `digPenalty` setting (60, about a 13-block walk) where it costs about 12 ticks. The dig arm priced it at 12 for the
     miner's walks to its ores only: iron 409 -> 347 s over the five runs (spots 0, 1 and 3: 61 -> 53, 98 -> 86, 123 ->
     78 s; spot 3's way 316 -> 130 blocks, its plan waits 12 -> 1.6 s), coal 264 -> 257 s, the medians the same, 0
     corrections, all done. Not taken: where an owner raises `digPenalty` (500 on a world that should keep its
     ground) a fixed price would override it for every mining walk.
   - *More sprinting*: rejected. The walks sprinted 4 to 9 % of the ticks a path was followed. Why not, by tick: the
     walk run ahead too short (a drop, a jump or the path's end within 6 nodes) 40 to 52 %, forward released near a
     stop 13 to 22 %, in the air 13 to 15 %, a move that is not a walk (a dig down, a pillar, a climb) 8 to 15 %, a turn
     over 15 degrees 4 to 5 %. Sprinting through steps and turns was measured and dropped ("Tried and dropped": the
     server's corrections), and a pit's legs are a few blocks between drops.
   - *Scans and planning*: rejected. 8 to 45 scans a run took 51 to 262 ms in all. The plan waits (0.7 to 8 s, most
     on iron spots 1 and 3) are searches from the bottom of a shaft, where no partial plan reaches 5 blocks from the
     start; they go with the walking against tunnelling above (1.6 s on spot 3 in the dig arm).
   - *Pickups*: rejected. 2 to 8 s a run (3 to 9 %): the item's pickup delay and the steps to it.
   - *The climb out of a pit*: taken. An ore job's climb back up dug a staircase of up to 12 blocks before it pillared
     (decision 0072 point 72's order, kept so that a pillar would not spend blocks a job had mined for, which GC1's
     climb reserve now covers for the jobs that mine them). On coal spot 0 the staircase was 12 digs and 7.5 s for 5
     blocks up, then a walk of 2 s; after, one walk with a pillar of 4 cobblestone the job had picked up: the way back
     9.7 -> 7.2 s, the run 49.0 -> 45.4 s. The other 9 runs
     had pillared or walked the mine's way back already and are unchanged within their spread; get-cobble keeps 5 of
     5 with 64 or more (76.6 s against point 6's 78.9 s); mine-diamond-live 209.2 s (point 5's 210.0 s), its way back
     43 to 72 s with 0 blocks dug.

   Not changed: the coal job's way back takes 7 to 13 s of every run (13 to 25 %), the climb and then a walk of 26 to
   35 blocks back to where the run began (10 to 15 blocks off); ending at open sky where the climb comes up would save
   the walk but changes where a mining job ends.

8. **The breed job's pen holds four adults** (the `breed` entry of test/e2e/bench-jobs.test.ts; skills/food/breed.ts
   `shortWhy`, `breedDetails`; decision 0127 addendum "the breed job's short runs had a calf in the pen";
   docs/dev/food.md "Breeding"). The short runs above had a calf among the four cows: the plain summon makes a calf
   about 1 time in 20, and with three adults the job can feed one pair only. The set-up now summons the cows grown up
   and counts the calves at the start and the wheat used. Two arms (2026-12-04) on the same five spots, every run on a
   freshly reset world, 10 runs each: **before** (the base's end line, on the new set-up) and **after** (the end line
   with the food used and, when a pair is short, why). Feeding: from the command until the bot left the pen.

   | Job | Arm | Done | Time (median, s) | Each run (s) | Calves each run | Wheat used each run | Calves at the start | Feeding (s) |
   |---|---|---|---|---|---|---|---|---|
   | breed | before | 10 of 10 | 5.1 | 6.9, 5.8, 5.6, 4.3, 6.8, 5.0, 5.1, 5.0, 5.0, 5.0 | 2 | 4 | 0 | 1.4 to 2.9 (median 2.0) |
   | breed | after | 10 of 10 | 6.4 | 6.8, 6.9, 6.8, 5.0, 6.8, 5.0, 8.5, 5.0, 6.1, 5.6 | 2 | 4 | 0 | 1.4 to 3.1 (median 2.1) |

   The feeding took the same time in both arms; the rest of a run is the wait for the calves, which comes when the two
   parents have walked together (2.7 to 4.5 s before, 2.7 to 5.3 s after), and the after arm's higher median is that
   wait: the change adds no wait and no packet, and the breed e2e's runs of the same pen give a median of 6.7 s before
   (20 runs) and 6.8 s after (10 runs). Every one of the 80 feeds made its pair's calf (43 logged `in love false`: the flag a packet behind the
   count). After, the end line is `breed: fed 2/2 cow pairs, 2 babies so far, 4 wheat used`; with a calf among the
   four (the breed e2e, the plain summon) `breed: fed 1/2 cow pairs, 1 baby so far, 2 wheat used; only 3 cows were
   ready within 16 blocks (not ready: 1 baby)`.

### Tried and dropped

- **Sprinting through steps and turns** (the third cause; a setting `sprintMore`, off, while it was measured): a
  one-block step up or down the way goes straight on from counted in the run a sprint needs and was taken at a sprint,
  and a sprint under way was kept through a turn of up to 40 degrees. In the closed loop 4.42 -> 4.71 and 4.29 -> 4.59
  blocks a second on two hilly worlds (30 gotos each), 0 corrections. In the sprint arm on BDS, against the after arm
  on the same spots: goto-200 82 -> 79, 72 -> 66 and 61 -> 55 s; goto-500 290 -> 280 s; wood 139 -> 136 and 149 -> 132
  s; mine-iron-stone 66 -> 78 s (worse) and 116 -> 117 s. The server corrected the body 0 to 32 times a run (a median of 5) where the
  after arm had 0 to 3 (goto-500: 32 against 1; mine-iron-stone: 5 and 11 against 0). The inputs before each correction
  were mostly a sprint while the view turned 14 to 30 degrees a tick. Dropped: it made a job slower and every walk less
  certain; the arm stopped after 1 to 3 runs of each of those four jobs. The step part alone gained 2.3 and 3.5 % in the closed loop, and
  starting a sprint on a run of 3 or 1 nodes instead of 6 another 0.1 to 0.7 %: neither worth a rule.
- **The break delay**: a stone block takes 17 ticks a dig cycle against the break table's 12, the 5 ticks being the
  survival delay between two breaks (250 ms, `BREAK_COOLDOWN_TICKS`). Not a cause: a player waits it too, and the
  table above shows the pace with it.

### Long walks on the ground corridor

Two arms (2026-12-02) of goto-200 and goto-500 on the same pairs, each run on a freshly reset world with a fresh world
cache (`BENCH_DEBUG=1`): **before** (the base) and **after** (the walk's corridor searched on the ground first,
decision 0066 "Addendum: a walk's corridor on the ground"). The time was about 97 % walking at 4.0 to 4.5 blocks a
second, so the gain had to come from the way: the volume graph's corridor put waypoints on cliff faces the fine planner
could not reach, and after 3 such failures a goto walked on towards its raw goal with no corridor.

| Job | Arm | Each run (s) | Sum (s) | Way / straight line | Walk speed (b/s) | Waypoints failed | Planning (s, all runs) | Corrections |
|---|---|---|---|---|---|---|---|---|
| goto-200 | before | 82, 72, 61, 113, 215 | 542 | 1.60, 1.50, 1.24, 2.31, 4.35 | 4.03 to 4.23 | 3, 0, 0, 0, 3 | 16.7 | 0, 0, 0, 0, 5 |
| goto-200 | after | 79, 64, 54, 83, 235 | 514 | 1.57, 1.27, 1.16, 1.81, 4.80 | 4.04 to 4.40 | 0, 0, 0, 0, 3 | 8.0 | 0, 0, 1, 0, 0 |
| goto-500 | before | 291, 154, 142, 226, 230 | 1 043 | 2.40, 1.33, 1.20, 1.77, 1.76 | 4.13 to 4.43 | 3, 1, 1, 3, 0 | 80.3 | 1, 0, 0, 0, 1 |
| goto-500 | after | 206, 134, 130, 176, 181 | 827 | 1.71, 1.20, 1.15, 1.38, 1.48 | 4.05 to 4.54 | 0, 0, 0, 0, 0 | 1.2 | 0, 0, 0, 0, 0 |

goto-500 21 % faster in all (the slowest pair 291 -> 206 s), goto-200 15 % on its first four pairs. The fifth goto-200
pair ends on a summit the ground cells show no way up: every ground search from 130 blocks off ends 16 blocks short of
it (`none`, or `partial` at its limits after the wider search), so that walk takes the volume corridor as before and
was no faster (215 -> 236 s, and 235 s again with the wider search). The walk speed and the sprint share (14 to 35 %
of the walk ticks) did not change; nothing in the follower or the fine planner did.

Offline, in the reach-sim closed loop (the real planner and follower) over an extract of the same world (the cache
of a survey walk, 720 x 1 040 blocks) and the same 10 pairs, off (`groundCorridors` false) against on: from an
unknown world 1 404 -> 1 243 s, every pair faster, waypoints failed 12 -> 1; with the world known 1 459 -> 1 219 s.
On a generated mountain world (18 pairs of 200 to 311 blocks, known) 1 618 -> 1 443 s. The ground prices matter: with
the volume graph's cheap climbs (0.5 a step up, 0.3 a block of drop) in place of the fine planner's the corridor went
over ridges the windows then climbed (the mountain world 1 482 s).

## The test host

The test host of docs/dev/runbook.md "Tests on the Mac", measured 2026-11-08/09: Apple M4, 10 cores (4 performance,
6 efficiency), 16 GB; Docker Desktop's VM 10 CPUs, 7.65 GB; the dev machine's numbers from its logs of the same days.

| BDS under emulation (the image's arm64 variant runs the x86-64 server with box64) | test host |
|---|---|
| ticks per second, idle (`bds tps`, 31 s) | 19.98 / 20.00 / 20.01 (bds-fly / fly2 / fly3) |
| ticks per second while two e2e suites ran | 19.98 / 20.00 / 19.98 |
| CPU (`docker stats`, share of one core), idle / during a suite | about 9 % each / 5 to 18 % |
| memory | 1.7 to 2.1 GB each (three of them take 6 of the VM's 7.65 GB) |
| first start (BDS download included), then the truth pack and a restart | 20.7 s, 12 s |
| the fly-cave replica build (9.8 M cells, 54 447 boxes) | 47.2 s, of it 31.2 s (312 ticks) building; dev machine 27.3 s (10.7 s, 201 ticks) |

| Suite (exit code 0 on the test host) | test host | dev machine (its logs) |
|---|---|---|
| `pnpm -r test` (bot: 205 files, 2 337 tests; 4 workers) | 66.1 s (90.0 s the first time) | 82 to 84 s (198 files, its default workers) |
| `pnpm lint` | 21 s | |
| nav-water (17 tests) | 274.4 s | 289.6 s |
| nav-reach (4) | 108.7 s | 122.3 s |
| fly-route (3) | 134.8 s | 144.1 s |
| fly-land (5) | 193.6 s | 187 to 223 s |
| fly-corridor (5) | 369.0 s | 403.2 s |
| fly-cave trip C, `FLY_CAVE_STYLE=1`, 1 run (the replica built first; arrived, 125 s, 9 rockets) | 471.5 s | (no like run) |

The six e2e suites ran as three queues at once against two slots: 16 minutes for all of them, the third queue's
run waiting 131 to 312 s for a slot each time. A sync without changes takes 0.5 to 0.9 s; a fresh copy's
`pnpm install` 7.9 s plus about 20 s for raknet-native.

**The live bot meanwhile** (`node scripts/mac/live.mjs report`: its tick from `GET /metrics` every 5 s against 20 a
second, its CPU from `ps`, its log's `max tick` and the nudge lines; the 20 Hz driver skips the ticks of a stall
over 250 ms, so the shortfall is time lost to stalls), with the launch agent's old `Background` policy:

| Window (UTC) | ticks a second | worst 5 s | its CPU, mean / max | load, mean / max |
|---|---|---|---|---|
| earlier that day, before any of this (from the nudges, 204 gaps of 240 s) | 19.79 (lowest 19.28) | | | |
| test host idle, containers up (03:10 to 03:16) | 19.82 | 13 ticks | 27 % / 41 % | 2.4 / 3.7 |
| the unit suite (03:04 to 03:06) | 19.83 | 12 | 7 % / 29 % | 3.8 / 4.7 |
| the six e2e suites, two at a time (03:16 to 03:32) | 19.57 | 64 | 23 % / 147 % | 3.0 / 7.8 |
| after (03:32 to 03:40) | 19.73 | 12 | 27 % / 40 % | 2.6 / 3.1 |
| BDS's first start with Spotlight indexing the test folder under its old name (02:57 to 03:04) | 19.18 | 66 | 17 % / 55 % | 10.9 / 15.6 |

In the e2e window the only stalls (27 to 64 ticks per 5 s, 03:29:10 to 03:29:40, the load at 7.8) were a deploy of the
live bot (deploy/update.sh runs its lint and unit suite on the host, with no cap) and its restart at 03:30:09; outside
those 40 s the window matches the idle one. The live bot's walks in the window logged `max tick` 6.8 ms at most (90
walks; 76.7 ms the day before, p99 of all its walks 38.5 ms). A `!test` series started at 03:30:27 lowered the run
then going (fly-land) to nice 20, and the next run waited until the series ended.

## Break times

The digger's break-time table (docs/digging.md "Break-time table") against BDS. e2e `bot/test/e2e/dig.test.ts` on
bds-dig, BDS 1.26.51.1 (itzg image 2026.10.2, RakNet, offline, flat world, survival,
`server-authoritative-block-breaking` on), bedrock-protocol 3.60.1 / minecraft-data 3.117.0. `ticks` = bot ticks from
the input that carried `start_break` to the tick the `update_block` (air) arrived; `ms` = wall clock for the same span.
Each row is one dig at feet level, 1.5 blocks away.

| block | item | table | ticks | ms |
|---|---|---|---|---|
| grass_block | hand | 18 | 18 | 920 |
| dirt | hand | 15 | 15 | 751 |
| oak_log | hand | 60 | 60 | 3005 |
| grass_block | wooden_axe | 18 | 18 | 919 |
| dirt | wooden_axe | 15 | 15 | 751 |
| oak_log | wooden_axe | 30 | 29 | 1487 |
| grass_block | stone_axe | 18 | 18 | 903 |
| dirt | stone_axe | 15 | 15 | 750 |
| oak_log | stone_axe | 15 | 14 | 735 |
| grass_block | iron_axe | 18 | 18 | 887 |
| dirt | iron_axe | 15 | 15 | 752 |
| oak_log | iron_axe | 10 | 10 | 491 |
| grass_block | diamond_axe | 18 | 18 | 908 |
| dirt | diamond_axe | 15 | 15 | 752 |
| oak_log | diamond_axe | 8 | 8 | 404 |
| oak_log | stone_axe in slot 3, `tool: 'best'` | 15 | 15 | 738 |
| oak_log | wooden_pickaxe (wrong tool) | 60 | 60 | 3011 |
| dirt | `best` with only axe/pickaxe/stick: stick | 15 | 15 | 736 |
| oak_log | stone_axe, back to back #1 / #2 | 15 | 14 / 15 | 736 / 749 |

The blocks whose block data changed with minecraft-data 3.119.0 (BDS 1.26.65.1, the same e2e), all at the table within
-1 / +2 ticks: obsidian and crying obsidian with a diamond pickaxe 132 (hardness 35; the 1.26.30 data's 50 would be
188), white wool slab by hand 24 (0.8), white concrete slab with a wooden pickaxe 26 (1.8), poplar log with a stone axe
14, stone with a wooden pickaxe 23, iron ore with a stone pickaxe 23.
