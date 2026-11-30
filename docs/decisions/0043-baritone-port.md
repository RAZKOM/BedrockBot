# 0043: Port Baritone's planner rules under LGPL-3.0 (wave 11, Tracks BA, BB, BC, BE, BD)

Date: 2026-10-30. Status: accepted (BA, BB, BC, BE, BD merged). Supersedes decision 0005's
"no code copied" line. Details and numbers: [../pathfinding.md](../pathfinding.md) (BA, BB, BC, BE) and
[../mining.md](../mining.md) (BD). Licence and file list: [../../THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).

## Context

Mining and pathfinding had grown three planners joined by hand-tuned thresholds: the walk probe, the
"3x straight line + 8" detour rule, and a separate straight tunnel / shaft planner, plus a sight-dig
fallback. Partial paths were pure greedy (one best node scored `h + trap`) and often ended against a wall.
The owner's Realm sessions showed the cost: a bot stuck in a 1x1 hole over a chest, a mine job walking
1500 blocks home, ore left unreached. Baritone (cabaletta/baritone, LGPL-3.0) solves the same problems
with one planner whose moves dig, several partial-path bests and an executor that notices when the body
leaves the path. The owner asked for a port, to fix the pathfinding and mining issues.

## Decision

1. **Port behaviour, under LGPL, in separate files.** Baritone `1.21.11` at commit
   `23723891da460ef15797b02fe5b385b0c5b163cc` is cloned read-only at `.work/baritone` (git-ignored).
   Translated code lives only under `bot/src/skills/nav/baritone/` and `bot/src/skills/mine/baritone/`,
   each file with Baritone's LGPL header adapted as `Ported from Baritone (<upstream path>@23723891),
   LGPL-3.0`, the licence text next to it, and a row in THIRD_PARTY_NOTICES.md. Our files import these
   modules and never paste translated code. Java plumbing (`IBlockState`, `BlockStateInterface`,
   `CalculationContext`) is mapped onto our `TerrainClass`, `NavGrid` and `PathCosts`; Baritone's
   movement numbers are not taken where ours are measured on BDS (`nav/costs.ts`, the input loop).
2. **What was ported.**
   - BA, `bestSoFar.ts` (AbstractNodeCostSearch, AStarPathFinder): seven partial-path bests scored
     `h + g / k`, k = 1.5, 2, 2.5, 3, 4, 5, 10, plus our `trap` term; the first best more than
     `MIN_DIST_PATH` 5 from the start is the partial path; the failing budget x4.
   - BB, `helper.ts` (MovementHelper, Ternary, ToolSet): one rule set for stand / walk-through /
     break / break cost shared by the planner, the worker, the follower, the Digger and the miner.
   - BE, `executor.ts` (PathExecutor): off the path by more than 3 blocks re-plans at once, by more than
     2 for over 20 ticks re-plans; the body standing in a later node skips ahead; an action running past
     its cost + 100 ticks fails (`overrun`).
   - BC, `moves.ts` (MovementTraverse, Ascend, Descend, Downward, Pillar `cost` functions): the moves
     that dig, with Baritone's break sets and refusals over our ticks; execution stays ours.
   - BD, `mine/baritone/mineProcess.ts` (MineProcess: `coalesce`, `internalMiningGoal`, `prune`,
     `plausibleToBreak`, `isNextToAir`, the dropped-items scan, `blacklistClosestOnFailure`, the settings as
     constants) and `nav/baritone/goals.ts` (GoalTwoBlocks / GoalThreeBlocks done tests): every known ore
     becomes one composite goal and the normal planner, whose moves dig, picks the cheapest reachable one.
     Setting `mineMode` (`baritone`, the default since BD's gate; `v3` the old probe / tunnel planner).
     Ours instead of Baritone's: the rescan every 40 ticks re-plans only when the heading member is gone
     (Baritone 5 ticks); candidates sorted by octile + height (walk-cost estimate) not straight line;
     `mineSeenOnly` for `allowOnlyExposedOres`; branch mining (`branchMore`) round after round for
     `exploreForBlocks` ("mine until n": `!get iron 1000` is one job); `markUnreachable` is broader than
     Baritone's in-process blacklist (session-wide and Track R's navigator blacklist); the harvest rule
     (an ore no carried tool harvests is no candidate, a walk-dug ore counts only with a harvesting tool);
     `legitMine` not ported. Composite gotos pass `allowPlace` (the pillar back up replaces v3's
     staircase) but never place inside `protectRadius`.
3. **The owner's rules win where Baritone is less careful**, by name: `digPenalty` (60 ticks per dug
   block), `protectRadius` 48 around home, built blocks never dug, the break rules (nothing beside water or
   lava, no gravity block above, never the block under the feet, unknown blocks refused), the shaft rules
   of `mine/tunnel.ts` (known solid floor, no liquid in or 1 to 2 below the column, no dripstone within 3
   below, no gravity above, a guaranteed way back up). `allowGravityAbove` exists but is off: BDS does not
   send a block update for a landed falling block, so the model would miss it.
4. **Ours kept or added.** Diagonals stay ours (Baritone breaks nothing there either); no bridge
   traverse, `dynamicFallCost`, bucket clutch, corner edging or `jumpPenalty`; the dig-down move only
   towards a goal below the node (goal-below gate, which also stops an `xz` goal from digging down);
   the sneak-through move for 1.5-high gaps is ours (a Java body does not fit there either).
5. **Every move, cost and rule is mirrored in the planner worker** (`nav/worker.ts`, `worker-grid.ts`)
   and the worker unit test proves main thread and worker agree on status, cost, expansions, length and
   break sets.

## Consequences

- Mining is one `goto(composite of ore goals, { allowBreak })` (Track BD; mine-baritone e2e: 12 ores in
  85.9 s against v3's 114.4 s with `mineSeenOnly` off, 3 in 26.8 s against 33.5 s with it on). The v3
  probe, detour ratio, `SHAFT_SAVES` and tunnel planner (`planTunnel` / `chooseTunnel` / `runTunnel`,
  `mineDirect`) stay until a cleanup track deletes them; the step helpers branch mining and `returnUp`
  use stay.
- The pillar is refused inside `protectRadius` for every goto, so a natural pit 2+ deep inside the base
  is no longer pillared out of (nothing is dug there either).
- Dig-heavy searches cost 10 to 20 times more per expansion than walks: they need the planner worker's
  2 s budget, not the 40 ms in-thread plan.
- Any later change to a ported file keeps its header and its THIRD_PARTY_NOTICES row; a newer Baritone
  commit is a deliberate re-port, not an automatic update.
- 2026-10-30, Track BI ([0049](0049-long-falls-and-clutch.md)): long falls and the water bucket clutch
  came back as ours, not as a port of `dynamicFallCost` / `MovementFall`: the Bedrock fall damage, the
  waterloggable blocks and the click timing were measured on BDS and differ from Java. No Baritone code
  was added; the ported files and THIRD_PARTY_NOTICES.md are unchanged.

## Measured: MineProcess

BDS 1.26.60.6, e2e `mine-baritone` (bds-bari, flat, truth-built, planner worker attached): one 17 x 17 x 15 stone block
with 14 iron ores at depths 2 to 9 (one straight under the start under 3 blocks of stone, one beside a 2-cell lava
pocket, one under gravel, a 5-ore vein 6 to 7 deep, 3 in the walls / floor / ceiling of a closed cave 7 to 8 deep,
singles 2, 6 and 8 deep), `!mine iron_ore 20`-shaped jobs (none_left once the block is mined out), 3 runs per mode and
setting, the suite run twice (6 runs per cell in all). "Skipped" counts the lava and gravel ores (plus the previous
row's lava ore, still in the world model).

| `mineSeenOnly` | Mode | Ores mined (each run) | Time (mean of 6) | s per ore | Failed gotos | Unreachable | Digs (cells) | Placed | Lava / gravel ore |
|---|---|---|---|---|---|---|---|---|---|
| off | v3 | 12 x 6 | 114.4 s (108.9 to 116.7) | 9.5 | 0 to 1 | 0 to 2 | 71 to 82 | 0 | skipped (`next_to_liquid`, `gravity_above`), intact |
| off | baritone | 12 x 6 | 85.9 s (85.4 to 87.0) | 7.2 | 0 | 0 | 45 | 16 (pillars back up from the deep members) | skipped, intact |
| on | v3 | 3 x 6 (the cave) | 33.5 s (31.6 to 36.5) | 11.2 | 0 | 0 | 14 | 5 | not candidates, intact |
| on | baritone | 3 x 6 | 26.8 s (24.3 to 28.8) | 8.9 | 0 | 0 | 8 to 9 | 6 | not candidates, intact |

Mode baritone: 8 composites of 52 members in all per run with `mineSeenOnly` off (3 of 6 with it on), 25 rescans on
the way, 0 to 2 re-plans, 6 ores taken by the walk's own digs (2 with it on). The first smoke run counted 1 of 3 cave
ores (3 raw iron picked up): the path to one cave ore dug the other two; fixed by `dugOnTheWay`. No rockets, no liquid
touched. After the review fixes (no place move inside `protectRadius`, the harvest rule, the drop failure) a third run
gave the same picture: `mineSeenOnly` off v3 109.9 s / baritone 85.9 s for 12 ores, on v3 34.6 s / baritone 27.4 s for
3; `mine-tunnel` in mode baritone 10 / 10 with the same times.

The regression suites in both modes (`MINE_MODE=v3` / `baritone`; bds-dig for the first four, bds-explore for the last
two):

| Suite | v3 | baritone |
|---|---|---|
| `mine-tunnel` (10 cases) | 10 / 10 | 10 / 10 (after two fixes, below); ore 4 under the floor 14.4 s, 8 into a wall 14.5 s (iron) / 13.0 s (netherite), 6 up in a hill 13.3 s (staircase, nothing placed), 10 straight down 15.6 s (pillar back up 10 placed), lava / dripstone under the ore skipped in 0.0 s with the reason, stone bricks in the line: dug round them (v3: skipped by design), water / lava by the line: both ores mined in 21.4 s, no liquid next to an opened cell; the brick-walled ore's unreachable verdict 8.2 s (v3 0.0 s: one failed composite plan in the worker instead of the probe) |
| `mine-vein` (3) | 3 / 3; vein 7/7 first to last 9.1 s; one job 61.8 s / 115.4 blocks walked | 3 / 3; vein 7 mined, first to last 9.0 s; one job 53.4 s / 104.5 blocks |
| `mine-memory` (1) | pass | pass: 4 remembered ores mined 29.0 s after `!mine`, the first composite's nearest member 47 blocks away, control ores untouched |
| `mine-cave` (4) | 4 / 4 | 4 / 4; the two floating ores unreachable after 9.5 / 9.6 s, 0 failures (after the fix below) |
| `mine-rock` (1) | 4/4 in 10.6 s | 4/4 in 19.2 s (a 64-member composite; another start in the generated world) |
| `explore-mine` (1) | pass | pass |

Fixes the gate found: (1) without the planner worker attached (the e2e helpers' default) the in-thread plan budget cut
the dig-heavy composite searches short (hill, shaft: "unreachable" after 2.7 s); the suites attach the worker in mode
baritone, as the live bot does (`plannerThreads` 1). (2) A goto that walked and then found no path (two ores floating
over the bot) counted 3 failures per ore; a last plan with status `none` now counts as Baritone's `calcFailed` and
blacklists the closest member at once. `gaunt-mine` was not run in the gate (its container was another track's).

## Open points: MineProcess

- `gaunt-mine` (bds-gaunt) and the `!get` e2e suites were not run in mode baritone; the pause-during-a-sweep rule is
  unit-tested in mode baritone.
- The unreachable verdict in mode baritone is one failed composite plan in the worker (8.2 s for a brick-walled ore on
  the flat test world against v3's 0.0 s probe), and the e2e helpers plan in-thread unless a suite attaches the worker:
  a dig-heavy composite there runs out of budget.
- Mode baritone forces `allowPlace` for its gotos and pillars back up from deep members with the cobblestone its digs
  picked up (16 blocks placed on the test block): the pillar replaces v3's staircase back up. Never inside
  `protectRadius` (no place move there); outside it the owner's `allowPlace off` does not stop a mining job from
  pillaring.
- Baritone's `legitMine` strip mining and `GoalRunAway` explore are not ported (branch mining covers them); the rescan
  is 40 ticks, not 5 (measured cost, docs/dev/mining.md "Rule table: Baritone and ours").

## Measured: the moves that dig

bds-bari (BDS 1.26.60.6, 2026-10-30; `test/e2e/nav-digmoves.test.ts`, truth-built courses, the planner worker attached
as on the Realm; "before" is the same search with only dig-through, the move set before the port, in the test process;
"plan" is the navigator's worker plan). No navigator tick over 5 ms; corrections per run are in the last column (0
everywhere except the cave's drop timing and the sneak exit before its fix). Rules: docs/dev/pathfinding.md "The moves
that dig".

| Course | Before (dig-through only) | After | Executed (runs 3, 4, 5) |
|---|---|---|---|
| tunnel: 12-long, 3-high dirt hill under a stone brick roof, corridor closed | found, 57 expanded, 8 ms, cost 800, 24 digs (the dig-through move: unchanged) | the same plan (238 expanded in the worker, 11 to 12 ms) | ok in 590 to 592 ticks, 24 digs, 0 corrections, max tick 1.2 to 3.9 ms |
| cave: start on a 12-high dirt mound, the goal in a 3 x 5 x 3 cave inside it at the ground, a lava pocket under the grass in front of the cave; cobblestone in the hotbar | no path (partial / no progress after 1.5 s and 260 000 to 300 000 expansions) | found, 15 nodes, 2 581 expanded, 29 to 46 ms in the worker: 11 dig-downs in a 1 x 1 shaft beside the cave (the shaft rules refuse the columns 1 to 2 blocks over the lava), then a step into the cave | ok in 291 to 367 ticks, 11 digs, min feet -60, lava untouched (6 of 6), health 20, max tick 0.9 to 1.3 ms; corrections: 0 in 4 of 5 runs, in the other one vertical correction of 0.739 per shaft block (the server breaks the block on its own timer and its body falls about 4 ticks before the client's `update_block` arrives; the body is idle, each re-plan found the same shaft, 367 ticks) |
| cliff: a stone brick step under a dirt lintel over the approach and the step | none (18 expanded) | found, 10 nodes, 22 expanded, 0.3 to 0.4 ms, cost 98: one jump with 2 head-room breaks | ok in 93 to 94 ticks, 2 digs (the lintel's 4 blocks otherwise intact), 0 corrections, max tick 0.3 to 1.0 ms |
| rock: a goal 8 blocks inside a 17 x 21 x 4 stone block, iron pickaxe | found, 10 600 expanded, 70 to 83 ms, cost 457: a straight 18-dig tunnel | found, 13 nodes, 11 200 expanded, 86 to 98 ms, cost 411: 3 ascends with breaks up the face, a plain jump onto the top, 4 descends with breaks down to the goal: 15 digs | ok in 288 to 289 ticks, 15 digs, 0 corrections, max tick 0.4 to 1.0 ms |
| gravel: a 2-high dirt barrier with gravel on top closing a corridor | none (30 expanded; `gravity_above`) | none by default; with `allowGravityAbove`: found, 18 nodes, 40 expanded, 0.3 ms, cost 130: an ascend onto the barrier digging the dirt and the gravel cell itself (cheaper than digging under the stack) | refused: unreachable in 2 ticks, 0 digs, the 3 gravel intact; allowed: ok in 149 to 150 ticks, 2 digs, 0 corrections |
| gravel, 2-high stack (tried once, not kept as a course) | | found: the dirt under the stack dug, the stack paid (`includeFalling`) | the two gravel fell and the lower one landed in the barrier (truth found it), but the world model never saw it (BDS sends no block update for a falling block that lands), so every re-plan walked into a block it believed was air: timeout after 2 504 ticks, 590 blocks, 0 digs beyond the first 2. The owner's rule (refused) stays the default; "Open points: pathfinding" |
| sneak: a corridor with top slabs at head height over 7 cells (a 1.5-high gap) | (dig-through only, sneak on) found: the same 8 sneak nodes (no dig move is involved) | found, 17 nodes, 43 expanded, 0.3 to 0.6 ms, cost 152: 8 walks, 8 sneak moves | ok in 164 ticks, 118 sneak ticks, 16.0 blocks for 15.5 straight, 0 digs, the 21 slabs intact; run 4: 1 correction of 0.14 at the exit (sneak released while the trailing edge was still under the last slab: the follower now holds sneak until the footprint is clear); the smallest gap a sneaking body passes on BDS is the top slab's 1.5 (the 1.49 box) |
| in-thread fallback (the unit sim, 48 x 48 flat world, a goal inside a dirt block) | | the dig-heavy search needs 4 400 expansions, 27 to 38 ms: more than the 40 ms main-plan slice holds in one go; the worker's 2 s budget is the production path | |

## Measured: off-path checks

Before: `offPath: false` (the navigator without the executor's checks); after: the ported checks (2026-10-30). Closed
loops are the unit sim (`nav-offpath.test.ts`; `InputLoop.nudge` moves the body without an event, as a push the model
does not explain would).

| Test | Before | After |
|---|---|---|
| sim, a 30+-block lane, the body shoved 3.2 blocks sideways (no event) | walks on parallel to the path (the follower's aim runs ahead), 157 ticks, 0 re-plans | `off_path` re-plan 2 ticks after the shove, 158 ticks |
| sim, shoved 1.5 / 2.5 (back to 1 after 15 ticks) | no re-plan | no re-plan |
| sim, held 2.5 off for 40 ticks | no re-plan | `off_path` after the 20-tick grace |
| sim, zigzag corridor, pushed forward onto path node 25 (no event) | walks back towards the node it aimed at, `timeout` re-plan, 175 ticks | skip-ahead, 0 re-plans, 113 ticks |
| sim, zigzag, a teleport onto node 25 | `correction` re-plan, 115 ticks | snap (the leg restarts there), 0 re-plans, 115 ticks |
| sim, closed corridor, 2-cell dirt wall, each dig 100 ticks, overrun budget forced to 0.5 x cost | both cells dug | `overrun` when the first dig finishes, the second cell not dug again |
| sim, a dig that never finishes | the 1200-tick timeout (2 cells), the job left running | the same timeout, no overrun (pending), the Digger's job cancelled |
| sim, a knock (`set_entity_motion`) along the lane | `correction` re-plan, 150 ticks | lands on the leg: no re-plan, 150 ticks |
| sim, a knock sideways / during a parkour run-up / into a pool | re-plan at tick 31 / 16 / 31 | re-plan at tick 31 / 16 / 31 (sideways: then `off_path` once landed off that plan) |
| sim, 20 goals on the hilly world | 0 re-plans, 4999 ticks | 0 re-plans, 0 off-path, 11 skip-aheads, 4912 ticks |
| bds-move `nav-offpath`, truth tp 3 sideways off a 30-block lane (2 runs) | ok in 125 / 125 ticks, 1 `correction` re-plan | ok in 126 / 126 ticks, 1 `correction` re-plan (the tp is a teleport event; the body stands in no node of the leg) |
| bds-move `nav-offpath`, zigzag, truth tp forward onto path node 25 (2 runs) | ok in 104 / 104 ticks, 1 `correction` re-plan | ok in 106 / 104 ticks, 0 re-plans, 1 snap |
| bds-move regressions, once each: nav-knockback, nav-wall, nav-long, nav-hill, nav-stairs, nav-swim, nav-ladder, nav-parkour | (as documented) | all green; no `off_path` / `overrun` plan; plans as before (wall: start + block; sealed goal unreachable after 96 ticks, 3 failures; long: 1 plan, 390 ticks; hill: 1 plan per leg; stairs, house, swim, ladder, parkour ticks identical to the documented ones) |

On BDS every displacement of the body arrives as an event (a correction, `set_entity_motion`, a teleport), so the
per-tick off-path re-plan is a safety net there; what BDS shows is the snap: one re-plan fewer, the same ticks (an
in-thread re-plan of a 40-node path costs about a tick).

## Measured: heuristic weight

Baritone `costHeuristic`, measured only, nothing shipped
(`NAV_HEURISTIC_BENCH=1 pnpm exec vitest run --project unit test/unit/skills/nav-heuristic`). Baritone's 3.563 is ticks per block (GoalXZ: octile distance x costHeuristic, just
under its sprint cost 3.564); ours is octile x `costs.walk` (3.564 sprinting), so Baritone's default is our weight 1.0.
Our heuristic x 1.0 / 1.5 / 3.563 on 20 dig-heavy queries (a 9 x 9 x 6 stone block round a 1 x 2 pocket on the hilly
world, the start 10, 10 out, `allowBreak`, `digPenalty` 60; 4 to 8 digs per path):

| Weight | Nodes expanded (sum) | Plan time (sum) | Path cost vs weight 1 (mean) |
|---|---|---|---|
| 1.0 (ours, = Baritone 3.563 ticks per block) | 992 513 (100 %) | 10.0 s | 1.000 |
| 1.5 | 957 333 (96.5 %) | 9.4 s | 1.001 |
| 3.563 | 753 837 (76.0 %) | 6.9 s | 1.003 |

24 % fewer nodes at 3.563 x, short of the 40 % bar: not added as an option. A dug block costs its break time + 60 ticks
against 3.56 for a walked one, so a heuristic over walking distance hardly steers a dig-heavy search (about 50 000
nodes for a goal 14 blocks away) whatever its weight.

## Measured: partial-path selection

Before: the lowest `h + trap` as the partial end; after: Baritone's coefficient bests with `no_progress` and the 4 x
node extension while failing (2026-10-30). Closed loops are the unit sim (`nav-partial.test.ts`).

| Test | Before | After |
|---|---|---|
| bds-move, `nav-partial` (U wall 20 wide, 3 high, arms 10 long, open away from the start; goal 30 out; `path.maxNodes` 100), worker and in-thread | unreachable after 92 / 96 ticks, 10.8 blocks: the first plan ends at the wall's base, then 4 plans of 1 node (3 re-plans, 3 failures) | ok in 184 / 185 ticks, 38.7 blocks: partial (12 nodes), plan-ahead partial (17 nodes, 106 expanded), plan-ahead found; 0 re-plans, 0 stuck, 0 failures, 0 corrections |
| sim, the same U, goal 30 out / in its pocket / a cup (open towards the start), 100 / 200 / 200 nodes | unreachable (3 "no progress" failures) in each | ok in each, 0 failures |
| sim, a U 3 blocks ahead, 100 nodes | partial path to (2, 0) against the wall, then unreachable | first plan ends round the corner (8, 10); ok |
| sim, a 12-long dead-end corridor from the start, goal 30 out, 16 / 32 / 50 / 64 nodes | unreachable / unreachable / ok 147 ticks / ok 147 ticks | ok 159 ticks in each (the 50 / 64-node plans end at the corridor's far end, then get out) |
| navigator behaviour (not measured, by construction) | a node-limited plan that got only 1 to 4 blocks out was walked; a start-only interim was not walked | a `no_progress` result with `unknown` and not `limited` takes the wait-for-chunks branch; a start-only worker interim is ignored (the body stands until the final answer); a `maxMs`-cut search that only got within 5 blocks counts as a failure |
| unit, 1000 random paths, 128 x 128 hilly world (back to back, same machine) | p50 1.89, p95 8.13, p99 11.5, max 15.4 ms | p50 1.92, p95 8.15, p99 11.4, max 13.1 ms (identical expansions: 1828 mean) |

## Open points: pathfinding

- The follower's aim runs away on open straight runs: pure pursuit moves the aim up to 6 nodes further every tick
  while the straight line stays clear, so it ratchets to the end of the run. A body shoved sideways less than 2 blocks
  walks parallel to the path and converges only at the next turn or the leg's end (2 to 3 blocks: the off-path grace
  re-plans). The fix (cap the aim distance by the lateral offset) is for later.
- No bridging (placing a block to cross a gap); pillar-up needs a full-block floor (the PlaceSkill clicks the top of
  the block below the feet, which a slab floor in the feet cell has not; Baritone refuses pillaring from a bottom slab
  too). Dig-down, head-room breaks for a jump and descending by digging are moves; descending by digging more than one
  block at a time (Baritone's `dynamicFallCost`) and breaking the corner cells of a diagonal are not.
- The goal-below gate: digging down into open ground is planned only towards a goal below the node, so a same-level
  goal behind a built (undiggable) wall is unreachable by digging under the wall: a staircase under it would need the
  first dig into the open floor, which the gate refuses for a goal at the same height. Dig-through and the ascend /
  descend into rock stay available at every height.
- `allowGravityAbove` (Baritone's gravity rule) is planned and executed completely (the stack is paid, a refilled cell
  is dug again, a dug cell that is a block again in the model sends the follower back to digging), but BDS sends no
  block update when a falling block lands: measured on bds-bari with a 2-high gravel stack, the landed gravel was in
  the world (truth) and invisible to the model, and the goto looped on corrections against it. The option stays off
  (the owner's rule) until the world model learns landed falling blocks (the falling-block entity's removal, or a chunk
  re-read).
- The dig-down drop is server-timed: BDS breaks the block when its own break timer ends and the server body falls at
  once, while the local body stands until the `update_block` arrives (about 4 ticks on bds-bari under load): a
  vertical correction of 0.74 per shaft block in 1 of 5 runs of the cave course, 0 in the others. Harmless (the body is
  idle in the shaft, the re-plan is the same shaft) but each one re-plans; predicting the break locally (the Digger's
  expected tick) would remove it.
- Dig-heavy searches cost about 10 to 20 us per expansion (each node asks the rule set for up to 4 directions x 3
  cells, cached per search) against about 1 us for a walk, and A* expands every node cheaper than the dig route (the
  open ground around it): a goal inside rock 8 blocks away takes 4 000 to 45 000 expansions (30 to 850 ms) on the test
  worlds. The planner worker's 2 s budget holds them; the in-thread fallback's 40 ms main plan does not (its partial
  path walks towards the rock and the plan-ahead takes over).
- Soul sand, honey, slime and ice are only penalised by the planner; the physics models ice / slime friction but not
  the soul sand / honey speed factor. Measured on bds-bari (nav-rules): a 3-long soul sand floor is walked (85 ticks
  for the corridor against 74 on grass) with 2 corrections of 0.63 to 0.71 blocks, the server behind the local body
  (the input loop walks soul sand at full speed). Honey stays a floor (Baritone refuses it; ours is penalised x5 and
  not modelled by the physics either). A body standing on a block that is no floor to the planner (magma without the
  sneak setting, a hazard) has no start node (`locateNode` finds none; the goto ends with no standable node): so for
  magma and the other hazards, and the reason honey was kept a floor.
