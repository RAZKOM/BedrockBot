# 0127: A benchmark of the common jobs, and what it fixed: near walks bounded, a blocked staircase goes round (Track EF1)

Date: 2026-11-22. Status: accepted. Two rules change for every bot: a walk to something near has a bound, and a
branch-mining staircase blocked at its tip backs up and turns. No new setting. A third change, sprinting through steps
and turns, was measured and dropped. Details and numbers: [../benchmarks.md](../benchmarks.md),
[../pathfinding.md](../pathfinding.md) "A near walk has a bound" and "Sprinting through steps and turns: measured and
dropped", [../mining.md](../mining.md) "A blocked staircase backs up and turns".

## Context

The jobs had been proven one by one, on flat test worlds or small fixtures, and their speed was an impression. Track
EF1 added one e2e suite (`bot/test/e2e/bench-jobs.test.ts`) that runs 17 common jobs five times each on a generated
world (the default generator, seed 7, reset before every run) and writes one JSON row a run: the time, the items, the
time to the first item, where every tick went (walk, plan, act, wait, dig, pickup, chest, job, idle), the failures and
their causes, corrections and stuck recoveries, and a player's pace for the same work. The rows read counters that now
live in the code they count: `Navigator.totals` and `Digger.stats`.

The "before" arm (base 9edb0880) ranked by failure rate and by distance from a player's pace:

1. **`!mine diamond_ore 4` failed 4 runs of 5**: the branch staircase down to y -58 was blocked at its tip on all three
   sides, by gravel over the step (at y 100, 70 and 22) or water beside it (y 52), and the run ended `blocked` 18 to 42
   steps down with no diamond.
2. **`!get oak_log 64` was 2.4 times a player's pace**, with 46 % of its ticks planning: 54 walks to an item or a stand
   cell by a tree timed out. A goal no short way reaches (a sapling on the leaves, a cell behind the trunk) was searched
   for in the whole loaded world until the search touched an unloaded chunk; "no progress" with unknown world in the
   way made the navigator wait and search again every 10 ticks until the walk's own timeout. One spot lost 6 181 of
   8 989 ticks that way; iron mining lost 426 ticks on one spot.
3. **The walks of 200 and 500 blocks were 2.2 to 2.3 times a player's pace.** About half of it is the way (1.2 to 4.4
   times the straight line round the mountain and the lakes, with digging and placing off, as they are by default);
   the rest is the walk's speed: 4.0 to 4.4 blocks a second where a sprint is 5.6. The sprint rule ends a sprint before
   every jump and drop and needs a straight run of 6 nodes to start one.

## Decision

1. **A walk to something near has a bound** (nav/nearway.ts, `GotoOptions.maxWay`, `PathOptions.maxCost`). The walk
   to an item on the ground (the collect: every job's pickups) and to a stand cell by a tree (the feller: its stand
   cells and the foot of a pillar) is worth 3 x the straight line + 16 blocks, at least 24. The planner expands no node
   whose cost from the start is over it, so a goal no such way reaches ends `unreachable` within a few ticks and the
   caller's existing rule for it (the collect skips the item after one retry, the feller tries its next cell) runs at
   once. A walk to anything far has no bound.
2. **A blocked staircase backs up and turns** (mine/branch.ts). A tip blocked straight on, right and left goes back 3
   steps up its own staircase and tries a step to the right, then to the left, of the way the staircase took from
   there, then one step further back, up to 6 back; the first step that passes the dig rules becomes the staircase. At
   most 6 detours a run (`DETOURS`), then a tip blocked all three ways ends the run as before, with the detours in its
   reason. The dig rules are unchanged: no detour digs beside water or lava or under gravel.
3. **The sprint rule stays.** A follower that counted a one-block step in the run a sprint needs, took it at a sprint
   and kept a sprint through a turn of up to 40 degrees was 2 to 12 % faster on BDS's walks and wood runs but drew 0 to
   32 server corrections a run (a median of 5) where the rule above draws 0 to 3, and made one iron-mining spot 19 %
   slower; it was dropped, not shipped off.
4. **The benchmark stays**: the suite, its protocol (docs/benchmarks.md), the counters, and the before / after table.
   A change meant to make a job faster is measured on it before and after, on the same spots.

## Consequences

- `!mine diamond_ore 4`: 1 of 5 runs done -> 5 of 5 (one detour on each of the 4 spots that had been blocked).
- `!get oak_log 64`: the median 252 -> 149 s (915 -> 1 594 logs an hour), the slowest spot 449 -> 139 s, timed-out
  walks 54 -> 2. `!mine iron_ore 16` with stone tools: one spot 103 -> 66 s. Every other job within its spread.
- A pickup or a stand cell no short way reaches is given up at once instead of after a timeout of 15 to 30 s. An item
  that a long way round would reach is left (a player leaves it too).
- A staircase can leave dead ends of up to 3 steps behind it.
- Still open (docs/benchmarks.md): the way on foot round hills and lakes, farming's pace, a breed feed that does not
  take. The way back to the surface after a branch run (about 4 minutes in 2 of 5 runs) is the addendum "the way back
  walks the mine's own way".

## Measured: sprinting through steps and turns

The sprint rule (docs/dev/pathfinding.md "Following a path") ends a sprint before every jump and every drop and starts
one again only on a straight run of 6 walk nodes; a turn of more than 15 degrees ends it. On rolling ground the
benchmark's walks sprinted 15 to 37 % of their walking ticks and averaged 4.0 to 4.4 blocks a second, where a sprint
is 5.6. The follower tried let a one-block step up or down (the way going straight on from it) count in the run,
walked the step down at the sprint's speed, and kept a sprint under way through a turn of up to 40 degrees.

- Closed loop (genworld hilly worlds, 30 gotos within 80 blocks each, the same pairs): 4.42 -> 4.71 and 4.29 -> 4.59
  blocks a second, 0 corrections.
- BDS (the benchmark's generated world, the same spots): 4 to 9 % faster (a walk of 200 blocks 82 -> 79, 72 -> 66 and
  61 -> 55 s), but the server corrected the body 3 to 32 times a walk where it had 0 to 3 (32 against 1 on a walk of
  500 blocks), and one iron-mining spot was 19 % slower (66 -> 78 s, 5 corrections).
- The correction windows (the inputs of the 6 ticks before each) were mostly a sprint while the view turned 14 to 30
  degrees a tick; a walk that turns as fast is corrected too, less often. The body model's turn while moving is not
  close enough for a faster turn; until it is, the sprint rule stays.

## Open points

From the benchmark's runs (docs/benchmarks.md "Results: the common jobs"):

- **The way on foot** is 1.2 to 4.4 times the straight line on the walks of 200 and 500 blocks (down and up the
  mountain, round the lakes), with digging and placing off as they are by default. Two of five walks of 200 blocks and
  one of 500 also spent 6 to 12 s planning after corridor waypoints failed (searches of 130 000 to 195 000 nodes).
- **The way back from a branch mine** (done: the addendum "the way back walks the mine's own way"): after the
  diamonds, the way back to the surface (a `!goto` to where the run began) found no plain way up the tunnels and the
  staircase within the planner's budget and took the long dig search (digs of 338 and 251 blocks through rock): about
  4 minutes of runs of 485 and 500 s.
- **Farming** harvests at 6 to 7 ticks a crop, then plants, then walks 1 block at a time to the drops: 81 crops in
  about 78 s.
- **Breeding**: a cow fed with no effect (`in love false`) is not fed again; 1 pair of 2 in 2 of 10 runs.
- **Unload**: the home chore can start the unload before the command (1 of 10 runs).
- **The flight** is not ranked: its pace is a sprint's over the straight line, which an elytra beats; 51 to 133 s for
  949 to 1273 blocks.

## Addendum: the way back walks the mine's own way (2026-12-02)

The way back to the surface after a branch run (the second open point) was one goto from where the run ended to the
staircase's top. Measured on the benchmark's diamond spots (BENCH_DEBUG logs): the run ends where the miner's walks to
the last ores took it, off the staircase, down falls of 2 or 3, shafts dug straight down and descents whose head room
for the climb back was never dug, often in a cave. As one goto the plain search went where the heuristic pointed (up
a cave towards the goal, not back along the way the body came), its partial plans ended in the cave's dead ends
(`partial, 1 nodes, 0.0 blocks` after 100 000 to 120 000 nodes), the 4 x search was cut too (260 000 to 340 000), and
the long dig search of decision 0072 point 24 dug a new way through the rock. Measured before (`!mine diamond_ore 4`,
5 runs on the benchmark's spots, a fresh world each): the walk back took 83 to 256 s of runs of 192 to 495 s and dug 63
to 340 blocks; its first plans were cut by their budget in 4 of 5 runs and the long dig search ran in 3 (121, 251 and
338 blocks to dig).

1. **A mining job keeps its way** (skills/mine/trail.ts `Trail`): each feet cell the body stood in while the job
   runs, linked in the order stood in (not across a jump of more than 6 blocks).
2. **The way back walks it a leg at a time**: the cheapest way along those cells from the body to the goal, in legs of
   16 cells, each ending on a cell a body can stand in now (a cell of a shaft dug straight down lost its floor and is
   passed over; such a cell costs the way 4 blocks more, so a staircase is climbed along its steps, not along the
   cells at each step's edge the body also stood in); each leg first a walk that digs nothing, bounded as the climb's
   walk is (decision 0072 point 72); a leg no plain walk does (a fall, a shaft) is climbed (the miner's `climbTo`; on
   the branch walk the same walk with its own options and `allowPlace` for that leg only, so a shaft is pillared back
   up its own column; a goal that near takes point 71's short steps). The branch run's walk back (each leg a PvE walk
   of its own, the walk the flight layer wraps) and the miner's climb back up after a run that went down both take it.
3. **Only a long way back**: a goal nearer than 24 blocks, or a way along the cells more than 2 times the straight
   distance, is climbed or walked as before (a mine dug round the body: the climb straight up is quicker than its own
   way back; measured, below).
4. **Anything else is walked as before**: a body or a goal more than 4 blocks off the way, no way along it, a leg that
   fails both ways. A pause ends the miner's as a goto's does; taken up again, the way is found again from the body.
5. **A job's own blocks are not its pillar**: a job whose drops are throwaway blocks (stone and its cobblestone, dirt,
   deepslate) climbs back up by a staircase of any length before it pillars, the pillar only when no staircase gets
   there (`climbTo`'s `pillarLast`). Point 72 of decision 0072 put only a staircase of at most 12 blocks before the
   pillar; a longer one came after it, so `!get cobblestone 64` said done and ended short: the climb after the last
   block pillared with 3 to 5 of them. A staircase adds the blocks it digs and is slower than the pillar. Other jobs
   keep point 72's order. Measured (get-cobble, 5 runs a side): 3 of 5 short (61, 59, 59) -> 2 of 5 (60, 61), the
   median 74.1 -> 81.5 s, the climb where a staircase replaced the pillar 5.4 -> 11.5 s and 6.2 -> 13.1 s (12 and 15
   blocks dug). The 2 still short: the staircase plan (`planTunnel`, greedy, a step at a time) found no step up in
   the hollow the job had dug round the body (`no floor at ...`, `more than 64 steps`), and the pillar is the last
   resort.

The miner's safety rules, the planner's costs and moves, the drop limit, the step-up rule, the near-walk bounds of
decision 0072 points 71 to 74 and the `unreachable ... why` words are unchanged.

Measured after (the same 5 spots, a fresh world each, the same base before and after; docs/benchmarks.md "The fixes,
before and after" point 5): `!mine diamond_ore 4` 320.8 -> 210.0 s median (482, 321, 495, 250, 192 -> 300, 170, 317,
210, 147), the walk back 82 to 256 -> 37 to 74 s, 63 to 340 -> 0 blocks dug in every run, the long dig search 3 -> 0
runs; each way back 74 to 152 cells in 4 to 9 legs, 1 to 3 of them climbed. `!mine iron_ore 16` and `!mine coal_ore
32` within their spread (84.8 -> 82.8 and 51.8 -> 53.8 s); where they took the way (3 runs of 10, 33 to 58 cells) it
was 0.8 to 2.5 s slower than the one goto it replaced. Point 3's bounds come from the miner's e2e on bds-dig
(mine-baritone, 12 ores in a stone block, each run climbing back up a few blocks): with the way taken for any goal the
baritone mode took 133.8 s against v3's 100.0 s (the test allows 10 % more); with the bounds 13 of 13 passed.