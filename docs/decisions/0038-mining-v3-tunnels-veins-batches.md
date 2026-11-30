# 0038: Mining v3: direct tunnels and shafts, veins as groups, produce on the floor, several kinds in one trip

Date: 2026-10-30. Status: accepted (Phase 7, wave 10 Track AQ; extends [0016](0016-farming-and-mining.md),
[0021](0021-farm-mine-processes-ore-memory-forests.md), [0030](0030-explore-and-branch-mining.md)).
Servers: BDS 1.26.60.6 (`bds-dig` flat, `bds-explore` seed 7). Details and numbers: [../mining.md](../mining.md)
"Mining v3", [../get.md](../get.md) "Several ores in one trip".

## Context

The owner on the Realm (2026-10-30) asked why the bot struggled so much to mine through to ores instead
of mining straight to them, breaking the group, picking it up and moving on to the next nearest group;
asked that wood dropped on the floor during a wood job be picked up; noted that it can certainly dig
straight down (avoiding lava, drops onto lava and hazards such as dripstone); and asked for `!get ores`,
or several ores batched into one trip, instead of separate `!get iron`, `!get coal` that may retrace a
lot of steps. The logs: an approach was a walk with dig-through,
which digs sideways through 1 or 2 blocks and never down, so an ore 2 blocks under the floor or 6 into
rock was "unreachable" after 3 plans of 100 000 nodes (1.4 s each); a vein was mined one block at a time
with a re-scan between; drops in holes were left. The dig rules of 2026-10-30 (`protectRadius`, built
blocks never dug, `digPenalty` on walks) protect the owner's base and stay.

## Decisions

1. **A cheap walk probe decides walk or tunnel.** Before every approach: a bounded plan without digging
   (home logistics' probe: 4 000 nodes, 300 ms, sliced with yields). Found and at most 3 x the straight
   line + 8 blocks: walk (the approach as before, dig-through allowed). Otherwise, or with no path: the
   direct tunnel. No more "unreachable after 3 full plans": the verdict costs one probe and one tunnel plan.
2. **The tunnel is planned whole on the world model before the first dig** (`skills/mine/tunnel.ts`):
   greedy steps straight at the ore (flat, 1 up, 1 down as a diagonal staircase; a 2 x 2 spiral when
   there is more height than ground to cover; never back the way it came), every cell under the
   navigator's break rules (`nav.breakRules()` + `breakBlocker` without the under-feet rule), a cell the
   way back stands on is never dug, every new feet cell needs a solid dry floor. The first blocked cell
   ends the plan and the ore is skipped with the reason (`tunnel blocked: protected at x y z`), with
   nothing dug. Each cell is checked again on the live world right before its dig. The plan's blocks count
   against `mineTunnelLen`. A blocked straight line because of a liquid next to it falls back to the
   dig-through walk (same rules, it may go around); a protected block does not (the owner's base).
3. **Shafts (owner, 2026-10-30)**: the plan may dig straight down (1 x 1, standing on the block it digs)
   under extra rules checked before each block: the block below known and solid, no liquid in it or its 4
   side neighbours 1 to 2 below, no pointed dripstone in the 3 x 3 below within 3, no gravity block over
   the shaft's top, never within 2 blocks of the world's floor. The staircase is preferred unless the
   shaft digs at least 8 blocks fewer. The way back must exist before the descent: throwaway blocks for a
   pillar (depth + 4) or a staircase up from the bottom (planned too). A shaft that is the short way and
   finds a hazard under the ore skips the ore with that reason instead of a long staircase down beside
   the hazard. Horizontal tunnels into walls are the default.
4. **One step primitive.** `clearStep` (dig a step's cells, rules re-checked) digs the direct tunnels and
   branch mining's staircase and tunnels (`BranchRun.doStep`); `stairStep` / `flatStep` moved to
   tunnel.ts (branch.ts re-exports them).
5. **Veins are groups** (`skills/mine/vein.ts`): after the first block, the flood fill of the same kind
   through face and edge neighbours (deepslate twins and lit redstone are one kind, at most 64) is mined
   from where the bot stands (reach 4.6, line-of-sight digs under the rules, a step into the mined cells
   when needed, no re-plan between blocks), while the kind's quota is open; then one collect over the
   group and a walk to each hole whose drop is still there. `!status`: `vein 3/5`.
6. **Produce on the floor** (`skills/collect/sweep.ts`): before choosing its next target a work job picks
   up its own kind within 8 blocks (mine: ore drops; gather wood: logs, saplings, sticks, apples; food:
   food items, leather, feathers, wool), so the owner's dropped wood is taken before a tree. One entity
   scan when nothing is near (no collect call, no grace wait; the miner used to pay 10 ticks per target).
   Wired for mine, gather wood and the food hunt; farm and build are not this track's files.
7. **Several kinds in one trip.** `!mine iron_ore 8 coal_ore 16 diamond_ore 4`, `!get iron 8 coal 16`,
   `!get ores 32` (every ore kind, one quota for all): one MineTask with quotas; the candidates are the
   kinds still below their quota, nearest first across kinds from wherever the bot stands; a kind drops
   out when its quota is met; the job ends when every quota is met or nothing is left. Status
   `mine: iron 5/8, coal 16/16, diamond 0/4`, end line `mine iron+coal+diamond: ... done`. The NL steps
   `mine` and `get` take `more: [...]` (one example each). Single-kind commands are unchanged.
8. **A run that tunnelled down comes back up at its end** (done or nothing left): the walk (the
   staircases are climbable), a pillar with throwaway blocks, or a staircase dug up.
9. **Setting `mineDirect`** (boolean, default on): off = the approach of wave 9 (dig-through walk only).

## Consequences

- Ores under floors, inside hills and deep under the bot are reached; unreachable ones cost
  milliseconds; the e2e numbers are in mining.md.
- The tunnel is straight by design: it does not route around a protected block (the owner wants the
  stop) and goes around a liquid only through the old dig-through walk.
- A shaft without throwaway blocks needs a staircase back, which is dug only at the end of the run.
- Open: farm and build do not sweep their produce yet; the vein flood fill trusts the world model (BDS
  sends every block, so it is exact on BDS; a Realm behaves the same).

## Measured

BDS 1.26.60.6: e2e `mine-tunnel`, `mine-vein` (bds-dig, flat, truth-built shapes) and `mine-rock` (bds-explore, seed
7). "Before" is the code before this decision (`MINE_BEFORE=1`: the same cases, no assertions); "after" two runs where
both are given.

| Case | Before | After |
|---|---|---|
| ore 4 under the floor, 4 across | not reached: unreachable after 0.5 s | staircase of 12 blocks, mined at 10.6 / 10.6 s, back on the floor 2.7 s later (job 15.7 / 15.7 s) |
| ore 8 into a wall at head height, iron pickaxe | mined at 9.3 s (7 blocks dug through + 3 sight digs, a walk around the wall's side; job 25.3 s) | straight tunnel 14 blocks in 11.3 / 11.3 s = 74 / 74 blocks per minute, mined at 12.2 / 12.2 s (job 14.5 / 14.5 s) |
| the same, netherite pickaxe | mined at 8.1 s (job 24.1 s) | 14 blocks in 9.1 / 9.3 s = 92 / 90 blocks per minute, mined at 9.7 / 9.9 s (job 12.1 / 12.3 s) |
| ore 6 up inside a hill, 4 in | not reached: unreachable after 7.45 s (1 failed goto) | staircase up of 11 blocks, mined at 10.8 / 11.0 s, no block placed |
| ore 10 straight down (stone tower) | not reached: unreachable after 0.5 s | shaft 9 blocks in 7.4 / 7.5 s = 73 / 72 blocks per minute down, mined at 8.3 / 8.4 s; pillar back up 10 blocks in 6.1 / 6.1 s = 98 blocks per minute (cobblestone carried); the staircase back without throwaway blocks is unit-tested only |
| the same, lava 2 under the ore | (unreachable after 0.5 s) | skipped in 0.00 / 0.01 s: `tunnel blocked: liquid_below at x -60 z`, nothing dug |
| the same, dripstone cave under the ore | (unreachable after 0.5 s) | skipped in 0.00 s: `tunnel blocked: dripstone_below at x -61 z` |
| stone bricks in the tunnel's line | the dig-through walk went around the brick (mined) | skipped in 0.02 s: `tunnel blocked: protected at ...`, nothing opened, brick and ore intact |
| water over / lava under the line, 2 ores | both mined (43.5 s), no liquid next to an opened cell | straight line blocked (`next_to_liquid`), the walk mined one, a 6-block tunnel round the other side the second (28.9 / 29.0 s), no liquid next to any opened cell (truth:find) |
| unreachable verdict (ore walled in by stone bricks under the floor) | 0.49 s (one bounded probe + one full plan in-thread; the flat test world is small) | 0.00 s (probe 1 ms + tunnel plan); a live log before: 10 minutes for 6 ores (3 failed gotos of 3 plans each) |
| 7-block diamond vein in a wall, plain iron pickaxe | 17.8 s from the first to the last block, a re-scan between blocks, 6 of 7 diamonds picked up (job 32.5 s) | one group (`vein 7/7`), 9.0 / 9.1 s first to last, 7 of 7 diamonds (truth), job 12.0 / 12.0 s |
| 4 logs spawned 5 blocks away, `gather 4`, no tree | failed after 5 s (`no trees within 16 blocks`), 0 logs | done in 1.2 / 1.1 s, 4 logs (truth) |
| 4 iron + 6 coal + 2 diamond within 20 blocks | three single jobs: 154.3 blocks walked, 76.0 s | three single jobs (new code) 152.0 / 156.3 blocks walked in 63.1 / 64.4 s; one job `!mine iron_ore 4 coal_ore 6 diamond_ore 2`: 112.3 / 105.9 blocks in 57.2 / 53.1 s (28 % / 32 % less walking), nearest first across kinds (`iron diamond coal iron iron diamond coal coal iron coal coal coal`), 4 raw iron, 6 coal, 2 diamonds (truth) |
| bds-explore: `!mine iron_ore 4` from a cave, iron 5 to 10 into the rock | (not run) | `4/4 done` in 89.7 / 23.7 s (run 1: a staircase of 9, a shaft of 17, a pillar of 13 back up; run 2: a staircase of 14 to a vein of 4, walked back up), 4 raw iron, no liquid next to the 33 / 21 opened cells; two earlier runs (44.8 and 52.4 s) left one drop in a hole without head room: fixed by digging the rock over the hole and the end-of-run hole walk |

The walk probe costs 1 to 21 ms on the flat world (3 probes in 53 ms in the cave). The direct tunnel's pace (73 to 74
blocks per minute with iron, 90 with netherite on stone) includes the walk into each new cell; the Digger's break time
alone is 8 / 5 ticks per stone block.

## Open points

- The tunnel is straight by design: a protected block in its line skips the ore even when a detour through other rock
  exists (the owner wants the stop); a liquid in its line falls back to the dig-through walk. A shaft without throwaway
  blocks digs its staircase back only at the end of the run.
- The floor sweep is wired for mine, gather wood and the food hunt; farm and build clear do not sweep their produce
  yet.
- A natural cave can hold built blocks (mineshaft planks): they are never dug, so a vein member behind one costs 3
  failed sight digs before it is skipped.
- Closed by this decision: a seen ore deep below the bot in a cave the navigator could not dig down to cost 3 failed
  gotos of 3 plans per target (about 10 minutes for 6 ores, seen in the branch-mining e2e, decision 0030); the walk
  probe and the direct tunnel / shaft reach it, or skip it at once with the reason.
