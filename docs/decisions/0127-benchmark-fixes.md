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

The "before" arm (base 9f011111) ranked by failure rate and by distance from a player's pace:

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
- **Breeding** (done: the addendum "the breed job's short runs had a calf in the pen"): 1 pair of 2 in 2 of 10 runs;
  read at first as a cow fed with no effect (`in love false`), measured as a calf among the four cows.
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
   resort. Replaced by the addendum "a kind whose drops a pillar places ends with its count" below.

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
## Addendum: a kind whose drops a pillar places ends with its count (2026-12-04)

Point 5 of the addendum above still left `!get cobblestone 64` short at times: the staircase plan is greedy, and in a
hollow the job had dug round the body it found no step up, so the pillar, the last resort, placed the job's own
cobblestone. Measured before (the same five spots, a fresh world each, docs/benchmarks.md "The fixes, before and after"
point 6): 60, 66, 67, 65, 66 cobblestone, 1 run of 5 short, the median 80.7 s; 4 runs climbed by a staircase (11 to 14
blocks dug, 9.6 to 10.8 s), 1 found no step (`no floor at ...`) and pillared with 4 of its cobblestone in 4.8 s while it
carried a dirt block. The four ways the brief named, each weighed:

- *a searching staircase planner*: rejected. Where the staircase was found it took 9.6 to 10.8 s against the pillar's
  4.8 s (point 5: 11.5 to 13.1 s against 5.4 to 6.2 s); a planner that always finds one buys the slower climb, and
  with the blocks mined first (below) the pillar keeps the count anyway.
- *the pillar with other throwaway blocks first*, *the climb's cost asked for up front* and *a top-up after the climb*:
  taken, together:

1. **The climb's blocks first** (skills/mine/miner.ts `climbReserve`). A kind whose drops include a throwaway block
   (`jobOwnBlocks`: stone and its cobblestone, dirt, cobbled deepslate, netherrack ...), right before its climb back
   up, asks the probe for the plan to the top with placing and counts its placements (the height when it finds none);
   that and one more, beyond the other throwaway blocks carried and its own carried over the count, is mined first
   from where the body is, measured again where that ends, at most 3 rounds a climb. Measured where the climb starts,
   not where the count was met: a first version asked at the count, before the drops were picked up and before the
   blocks it mined for the climb moved the body (on BDS its plan said 3 and the climb placed 4).
2. **The job's own blocks are placed last** (skills/index.ts `BotSkills.pillarLast`, `pillarOrder`): while such a job
   runs, any walk's pillar places the other throwaway kinds carried first, the job's own only when none is. A running
   build's blocks (`BotSkills.buildPlaces`, chat/commands-build.ts: its plan's materials, a map art's dirt among them)
   come after the job's own, and only when nothing else is carried: a fetch round's `!get cobblestone` never climbs
   out on the art's dirt. The placer takes a held item first when it is listed, so each tier leaves the later ones out
   rather than ranking them; the last tier is every kind, so a walk can always climb.
3. **The pillar before the staircase** (skills/mine/tunnel.ts `climbTo`'s `pillarFirst`, replacing point 5's
   `pillarLast`): such a job pillars right after the plain walk; a staircase of any length only when the pillar does
   not get there. Other jobs keep point 72's order.
4. **The count is the inventory's** (`MineQuota.held`, `minedCount`): such a kind counts the items of its own kinds
   gained while the job ran (what a pause, a stash step or another job moved left out), not the blocks it broke; the
   end line, the job's result, its status and the count a resumed job goes on from say it.
5. **A rest from where it ends** (`topUp`, `TOP_UP_ROUNDS` 2): short after the climb, the rest is mined from there,
   each round with its own reserve and climb; still short, the job ends `failed` (`partly done: got N of M stone: the
   climbs back up placed P of them and mining more here did not make up for it: run it again for the rest`, or `some of
   their drops were never picked up`). Never `done` with fewer than asked.

Ore jobs count the blocks they broke, ask no reserve and keep point 72's climb order; the miner's safety rules, the
planner's costs and moves, the trail walk back and the held and repair bounds of decision 0072 are unchanged.

Measured (docs/benchmarks.md "The fixes, before and after" point 6; bds-world, the seed-7 world reset before every run,
the same five spots): `!get cobblestone 64` 4 of 5 -> 5 of 5 runs with 64 or more carried (60, 66, 67, 65, 66 -> 65,
65, 64, 64, 64), the median 80.7 -> 78.9 s, the climb back up 4.8 to 10.8 -> 4.6 to 5.7 s with 0 blocks dug, every
climb a pillar of 3 or 4 dirt the job had picked up; no run mined its climb's blocks first or a rest (11 to 21 other
throwaway blocks carried at the climb). With nothing else to place (test/e2e/mine-tunnel.test.ts `stone`: a shaft in
bedrock up from a pocket of stone, `!mine stone 6`): `6/6 done` with 4 fewer cobblestone than at the start -> `7/6
done` with 7 more, 11 mined first for the pillar (26.3 s against 16.7 s); with 16 dirt carried too, the pillar of
dirt, 18.6 s against 18.8 s. Coal and iron (one after arm each): 53.4 and 75.3 s, within point 5's spread.

## Addendum: where the ore jobs' time goes (2026-12-04)

The bench's ore jobs (`!mine iron_ore 16`, `!mine coal_ore 32`) ran at 1.7 to 1.8 times a player's pace. Measured on
the same five spots, a fresh world each, with counters of why the path follower sprinted or not (docs/benchmarks.md
"The fixes, before and after" point 7): with the 5 ticks between two blocks that a player also waits, the jobs are
1.26 (coal) and 1.40 (iron) times a player's pace. Iron walked 42 to 60 % of its time and dug 20 to 30 %; coal dug 46
to 66 % and walked 25 to 37 %. The options weighed, each against those runs:

- *the order of the ores*: rejected. The order taken equals the shortest order over the same ores in 10 of 10 runs.
- *more sprinting*: rejected. The walks sprinted 4 to 9 % of their path ticks; 40 to 52 % did not because the walk run
  ahead ended within 6 nodes at a drop, a jump or the path's end, 13 to 22 % were stops, 13 to 15 % in the air. The
  rule that would change it is the follower's, measured and dropped above (server corrections).
- *scans, planning and pickups*: rejected. Scans 51 to 262 ms a run; plan waits of 0.7 to 8 s come from searches out
  of a shaft's bottom (below); pickups 3 to 9 %, the item's own delay.
- *the climb out of a pit*: taken (below).
- *walking against tunnelling*: measured, not taken (below).

1. **The miner's climbs pillar first** (skills/mine/miner.ts `returnUp` passes `pillarFirst` to
   skills/mine/tunnel.ts `climbTo` for every job, not only a kind whose drops a pillar places). An ore job's climb
   back up dug a staircase of up to 12 blocks before it pillared (point 72's order), so that a pillar would not spend
   blocks a job had mined for; the climb reserve of the addendum above covers the jobs that mine them, and an ore
   job's pillar places the throwaway blocks its walks picked up. A staircase step is two digs and a walk, a pillar
   block about 12 ticks: a coal climb of 5 blocks took 7.5 s by a 12-dig staircase, the way back 9.7 -> 7.2 s by a
   pillar of 4. A staircase still comes when the pillar does not get there (no throwaway blocks carried, no way up a
   column). `!quarry` keeps point 72's order.
2. **A running build's blocks last for an ore job too** (skills/mine/miner.ts `ownGo`). With the pillar first an
   ore job's climb pillars far more often, and in a build's fetch round it must not place the build's blocks. The
   miner sets `BotSkills.pillarLast` while any job runs, not only one with own kinds (an ore job has none, so nothing
   is last for being its own), and `pillarOrder` then places the build's blocks (a map art's dirt) only when no
   other throwaway kind is carried: an ore job's climb with the build's dirt held and cobblestone carried places the
   cobblestone (before, the held dirt). The climb's pillar is a goto with placing, so it places through the
   navigator's place action, which applies that order.

Measured, not taken:

3. **Walking against tunnelling.** The miner's walk to its ores (a composite goal, digging and placing allowed) prices
   a dug block at the `digPenalty` setting (60, about a 13-block walk; the planner's own default is 12). On iron, legs
   of 9 to 19 s pillared 3 to 8 blocks out of a shaft the job had dug, walked across and dug 4 to 11 blocks down to
   the next ore at about the same depth, where a tunnel along that depth was shorter. Priced at 12 for those walks
   only (a goto option, the lower of the setting and 12): iron 409 -> 347 s over the five runs (spots 0, 1 and 3: 61
   -> 53, 98 -> 86, 123 -> 78 s), coal 264 -> 257 s, the medians unchanged, 0 corrections, every run done. Not taken:
   a fixed price overrides the owner's `digPenalty` for every mining walk (500 on a world whose ground should be
   kept).
4. **The way back to where the run began.** The coal job's way back takes 7 to 13 s of every run (13 to 25 %): the
   climb, then a walk of 26 to 35 blocks to the run's start, 10 to 15 blocks off. Ending at open sky where the climb
   comes up would save the walk; kept, since it changes where a mining job ends.

The miner's digging and safety rules, the count rules of the addendum above, the trail walk back, the held and repair
bounds of decision 0072, the planner's costs and moves, the follower and the end lines are unchanged.

## Addendum: the breed job's short runs had a calf in the pen (2026-12-04)

The open point on breeding read the bot's log line `fed cow #N (3 ticks; in love false)` as a feed with no effect, and
the cow as never fed again. Measured on bds-food (test/e2e/food-breed.test.ts, `BREED_REPEAT`: the benchmark's pen, a
7 x 7 fence ring with no gate, 4 cows summoned at its inner corners the way the benchmark summoned them, the bot in the
middle with 16 wheat; the truth pack's `herd` with each cow's baby flag before and after, the server's `inlove` flags
and the wheat in the inventory every tick), on the code before the change:

- **The short runs had a calf in the pen.** The truth pack's plain summon (the Script API's `spawnEntity`) runs the
  cow's spawn event, which makes a calf 1 time in 20. With three adults the job can feed one pair: it fed it, found
  one ready cow left and ended `breed: fed 1/2 cow pairs, 1 baby so far` 4.6 s after the command, as the benchmark's
  two short runs did (4.6 s each). `!breed cow 2`: 19 of 20 runs fed 2 pairs (2 calves and 4 wheat each, 4.6 to 9.0 s);
  the twentieth had 3 adults and a calf (the truth and the bot's baby tracker agree) and fed 1. With the calf placed on
  purpose (3 adults and 1 calf): 3 of 3 the same line. `!breed cow 1`: 10 of 10, 3 of them with a calf in the pen. Over
  the 30 runs 4 had a calf (4 of 120 cows).
- **`in love false` is the order of two packets.** The server sends the new wheat count (`inventory_slot`) and the love
  flag (`set_entity_data`) within one tick of each other, and a feed counts at whichever the bot reads first. In 104
  feeds every cow got the flag: 62 times 14 to 46 ms before the count dropped, 42 times 0 to 32 ms after (41 of those
  logged `in love false`; each went into love and its pair made its calf). No feed lost a pair, so the feed rule stays.

What changed:

1. **The benchmark's pen holds four adults** (test/e2e/bench-jobs.test.ts, the `breed` entry): the cows are summoned
   grown up (`summon cow x y z 0 0 minecraft:ageable_grow_up`, as food-breed's adults), and the row counts the calves
   at the start (`calves0`) and the wheat used (`wheatUsed`).
2. **The end line says what happened** (skills/food/breed.ts `shortWhy`, `breedDetails`; chat/commands-food.ts
   `breedReply`; docs/dev/food.md "Breeding"): the food used, and when fewer pairs than asked were fed, why:
   `breed: fed 1/2 cow pairs, 1 baby so far, 2 wheat used; only 3 cows were ready within 16 blocks (not ready: 1
   baby)`. The reasons: fewer than two a pair ready at the start (with what the others there were: babies, fed in the
   last 5 minutes, already in love), a mob that did not take the food, one that walked off or could not be reached, the
   rest on the other side of a fence, the food running out. Any kind, and the chore's pen (`in the pen`).

Measured after, on the same pen (bds-food): `!breed cow 2` with the plain summon, 10 runs: 9 fed 2 pairs (`breed: fed
2/2 cow pairs, 2 babies so far, 4 wheat used`, 4.4 to 9.9 s) and the tenth, with a calf among the four, said why
(`breed: fed 1/2 cow pairs, 1 baby so far, 2 wheat used; only 3 cows were ready within 16 blocks (not ready: 1
baby)`, 4.6 s); with the calf placed on purpose, 3 of 3 that line (4.5 to 5.5 s); `!breed sheep 2` with four adult
sheep, 10 of 10 `fed 2/2 sheep pairs, 2 babies so far, 4 wheat used` (6.4 to 8.4 s). Every one of the 84 feeds got
the love flag.

The benchmark's breed job on the new set-up (the seed-7 world reset before every run, the same five spots, 10 runs an
arm): before (the base's end line) and after, both 10 of 10 with no calf at the start, 2 calves and 4 wheat each run;
the median 5.1 and 6.4 s (4.3 to 6.9 and 5.0 to 8.5 s), the feeding the same (until the bot left the pen, median 2.0
and 2.1 s) and the rest the wait for the calves (docs/benchmarks.md "The fixes, before and after" point 8). The 80
feeds all made their pair's calf; 43 logged `in love false`.

## Addendum: the bound measures the walk, not its prices (2026-12-12)

Track DR2. The near walk's bound (`maxCost`) counted a node's whole cost from the start, and two preference prices are
part of it on any walk: the sky price (`underground`, 6 ticks a node under a roof) and the avoidance price of the
hostiles near the way (up to 80 a source; a mob under a floor within its height window counts). On the Realm a walk of
6 blocks into a roofed room, with mobs in a cave under its platform, spent its bound of 34 blocks on them and planned
`none` after 1 179 nodes; the short dig search, which has no cost bound, then found the same way with no dig. The
builder's bounded walk from outside a two-storey house to its way up planned `none` after 1 078 nodes and fell back to
an unbounded walk that a guard's pre-emption cut. The bound is about how far the body walks, as Track FM1 found for the
farmland price: both prices are now summed along the way apart (`Nodes.pp`) and taken off the cost in the bound's test.
They still choose the way inside the bound. On the B39 storeys house, the walk from the north to its ladder: its cost
with the sky price 192 ticks against a bound of 192 (found at the bound's very edge), the walk alone 96, half the bound,
which is what the bound now measures; the unit test
(`nav-nearway.test.ts`) puts a roofed corridor of 21 blocks round a wall whose goal is 4 off: over the bound with its
sky price before, found now, and found past a hostile under its floor.
