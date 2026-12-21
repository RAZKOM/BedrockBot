# Mining: how it works

This guide covers `!mine` (`bot/src/skills/mine`) in both planner modes, the ore memory, direct tunnels and shafts,
veins, branch mining when no ore is known, and `!quarry` / `!tunnel`. What to type and what the bot says is in the
user guide, [../mining.md](../mining.md). The decisions it rests on: [0016](../decisions/0016-farming-and-mining.md)
(the exposure rule), [0021](../decisions/0021-farm-mine-processes-ore-memory-forests.md) (the process, ore memory,
unreachable ores), [0030](../decisions/0030-explore-and-branch-mining.md) (branch mining),
[0038](../decisions/0038-mining-v3-tunnels-veins-batches.md) (mining v3),
[0043](../decisions/0043-baritone-port.md) (mining v4, the Baritone port),
[0053](../decisions/0053-quarry-and-tunnel.md) (quarry and tunnel),
[0127](../decisions/0127-benchmark-fixes.md) (the blocked staircase) and
[0111](../decisions/0111-way-home-and-morning.md) (the way out of a mine). Digging itself is in
[../digging.md](../digging.md), the navigator's dig-through moves and break safety rules in
[../pathfinding.md](../pathfinding.md). The measurements are in those decisions.

## The API

```ts
import { createMiner } from './skills/farm/index.ts';
const { mine, memory } = createMiner({ skills, world, loop, source: conn, hotbar, containers }, { tunnelLen: () => 32 });
const end = await mine.start({ block: 'coal', count: 8 });   // 'done' | 'none_left' | 'low_health' | 'no_pickaxe' | 'stopped' | 'failed'
mine.stats;        // mined, minedAt, targeted, unsafe, blacklisted, tunnelled, digTicks, collected, scans ...
mine.stop();       // cancels the running goto / dig at once
```

`!mine <block> [n]` takes n 1..100 000 (`MAX_MINE`, default 1). The bound is only a sanity bound: a full inventory is
a trip home (it was 9 216 while the inventory and its boxes had to hold everything). `!mine` stops a running `!farm`
and the other way round: they exclude each other.

## Files

| File | What |
|---|---|
| `bot/src/skills/mine/seen.ts` | `OreMemory` (the seen set, `known` blocks, `recall` / `scanMarks` / persistence through the world cache), `isOpen` / `openFaces` / `isExposed` (the exposure rule), `lineOfSight` / `firstHit` (voxel walk) |
| `bot/src/skills/mine/miner.ts` | `MineTask` (the loop, `pause` / `resume`, probe ranking, unreachable skip), `resolveTargets` (`coal` -> coal_ore + deepslate_coal_ore), `needsPickaxe`, `hasPickaxe`, `eyeGoal`, `noProgress`; the mode `baritone` blocks: `mineComposite`, `gotoComposite`, `pruneNow`, `dugOnTheWay`, `nothingKnown` |
| `bot/src/skills/mine/wire.ts` | `createMinerFor(parts, { tunnelLen, seenOnly })`: MineTask with the bounded probe plan, the navigator's failure blacklist (decision 0013), the navigator's `plan` and `breakBlocker` (what the chat commands use); `setAfterOre`; `minerTunnelWorld` / `throwawayCount` / `feetFloorOf` |
| `bot/src/skills/farm/index.ts` | `createMiner(parts, { tunnelLen })`: the plain wiring (no probe, no blacklist) |
| `bot/src/tasks/process/mine.ts` | `MineProcess` |
| `bot/src/chat/commands-farm.ts` | `!mine` (with `!farm`), `registerFarmCommands` (called from tasks/registry.ts), the passive ore scan |
| `bot/src/skills/mine/tunnel.ts` | `planTunnel` (the direct tunnel / shaft plan on the world model), `shaftRule`, `shaftHazard` (the hazard half of `shaftRule`, shared with mode `baritone`), `chooseTunnel`, `clearStep` (the step primitive, also branch mining's), `runTunnel`, `stairStep` / `flatStep` / `shaftStep`, `climbTo`; `tunnelCell` (the cell view from the shared rule set, nav/baritone/helper.ts) |
| `bot/src/skills/mine/trail.ts` | `Trail` (the feet cells a mining job stood in, linked in order; `way`), `legs`, `walkTrail` / `trailGoto` (the walk back a leg at a time: "The way back walks the mine's own way") |
| `bot/src/skills/mine/vein.ts` | `veinFrom` (18-connected flood fill of one ore kind), `oreKind`, `veinCentre` / `veinRadius` |
| `bot/src/skills/collect/sweep.ts` | `sweepItems` (the floor sweep: one entity scan when nothing is near), `isWoodDrop`, `isFoodDrop` |
| `miner.ts` `jobDropNames` / `isJobDrop` | what a job's sweeps and hole walks pick up: the ore drops (`isMineDrop`) plus the job's own block kinds and what they drop (`BLOCK_DROPS`: stone to cobblestone, gravel to gravel and flint, grass to dirt ...). Ore drops alone left every sand item of `!get sand 256` on the floor |
| `bot/src/skills/mine/baritone/mineProcess.ts` | ported from Baritone `MineProcess.java` (LGPL-3.0, `./LICENSE` points at nav/baritone/LICENSE): `coalesce`, `internalMiningGoal`, `prune`, `plausibleToBreak`, `isNextToAir`, `droppedItems`, `compositeOf` / `goalComposite`, the mine settings as constants |
| `bot/src/skills/nav/goals.ts` | the goals `twoBlocks` / `threeBlocks` (Baritone `GoalTwoBlocks` / `MineProcess.GoalThreeBlocks`; `any` is `GoalComposite`), mirrored in `nav/worker.ts`, keyed by the ore block in `nav/blacklist.ts` |
| `bot/src/skills/mine/branch.ts` | branch mining (`branchMore`, the miner's hook when no target is known; `BranchRun`, the Y table `BRANCH_Y`, `placeTorch`, `carriesPickaxe`), wired per bot by `attachBranch` in chat/commands-explore.ts |
| `bot/src/skills/mine/quarry.ts` | `!quarry` / `!tunnel` (boxes, slices, the staircase, the argument forms, `QuarryJob` over the builder's clear), wired by chat/commands-quarry.ts, run by tasks/process/quarry.ts |
| `bot/src/tasks/process/stashStep.ts` | the stash step, shared by `MineProcess` and `QuarryProcess` |

## The job as a process

`!mine` adds a `MineProcess` (user priority 40) to the afk task's ProcessManager. Guard, flee, night or a newer
command take control from it with `MineTask.pause()`: the running goto or dig is cancelled at once and an interrupted
dig is not counted as a failure. It resumes with a fresh scan. A pause during a drop sweep or the end-of-job pickup
goes back to the loop's wait, never out of `run()` (once the job was lost silently that way and the guard walked the
bot home). `!pause` / `!resume` hold and release it, `!stop` and `!mine stop` end it, `!status` lists it (`mine
coal_ore 3/8 (dig, 1 skipped), eta 40 s`). It ends by itself (n mined, none left, low health, no pickaxe) and is
dropped at a death. The afk task's Hotbar and Containers are shared (no second Containers); `mineTunnelLen` and
`mineSeenOnly` come from the runtime settings.

A full inventory (fewer than 2 free slots, also at the start) pauses the task for the stash step (the stash chest, a
carried shulker box, junk dropped; `!get coal 4` is the front door for mining, docs/dev/get.md "Stash") and resumes it.
Still full, it walks home, unloads there and walks back, then goes on (docs/home.md "A full inventory is a trip
home"). With no home set, no home chest with room or home more than `TRIP_MAX_BLOCKS` (1 000) away the job ends
partly done with why:
`mine coal_ore: failed after 2/4 (inventory full and no home chest has room: put a chest at home, or !home set)`.
A mine at its count never stashes or trips (the stash job's `done`): it ends done where it stands.

The end line and the job's note are one result (`mineEnd`, tasks/process/mine.ts): `mineShort` says why it ended
short with what to do, `mineExtras` adds the skips and the explore rounds, and when branch mining was not started
(`branchSkipOf`: the ore is mined at another height, the bot is inside the base) that reason and its advice are in
both (`bring me up into the mountains, then run it again`), not only in the log. The chat's line is
`mine <ore>: <state word>: <why>` (commands-farm.ts `mineEndLine`); a quota of several kinds keeps its own line.
An ore within reach whose approach plan leads nowhere (buried under the floor) is not skipped as unreachable: its line
of sight is dug instead (one line in `mineOne`).

## Which ores are targets

| `mineSeenOnly` | Targets of `!mine <block> n` |
|---|---|
| off (default) | every matching block the bot knows: the seen ones, the buried ones of the loaded chunks (the scan finds them anyway) and the world cache's marks of unloaded columns (approached through cached terrain, checked once loaded), nearest first, ranked by the probe plan; the bot tunnels to a buried one (navigator dig-through moves, then up to 3 line-of-sight digs) |
| on | only blocks with a seen face (the rule below) |

The safety rules are the same either way: never next to water or lava (`next_to_liquid`), never under sand or gravel,
never the block under the feet, the tunnel cap `mineTunnelLen`. The setting only chooses the candidate set; seen ore
is recorded and persisted either way. "Legit" mining is an option, not the rule (owner decision, decision 0021).

### The exposure rule

BDS sends every block of a loaded chunk to the client, buried ores included (no anti-xray). With `mineSeenOnly` on
the bot keeps a rule of its own:

- A block is **seen** when at least one of its 6 neighbours is loaded and **open**: no collision box and not a liquid
  (air, cave air, torches, plants, crops ...). A player could look at that face.
- A block whose 6 neighbours are all solid, liquid or unloaded is **buried**. Scans count buried blocks
  (`stats.buriedSeen`, for the tests) but never store them, so they are never targets.
- Sources: (1) a scan of the loaded chunks around the bot before each target (`World.find`, radius 32: about 2 ms on
  the test cave); (2) block updates: a cell that becomes open (the bot dug it, someone removed a block) exposes its
  neighbours, a block placed next to an open cell is exposed; (3) the miner's own digs (`noteDug`).
- Memory: a seen position stays seen while the block there is unchanged, also after its chunk unloads; when the world
  model shows another block there it is forgotten. Unloaded positions are not targeted (no plan into unloaded world).
  Persisted in the world cache (next part).

### Exposure is not visibility

An ore facing a sealed air pocket inside the rock counts as seen although no player could have looked into the
pocket (the test cave's corridor is sealed on purpose: the bot tunnels in). Water does not expose (an ore whose only
open side is under water is not seen); glass and leaves do not either (they have collision boxes). A stricter
line-of-sight rule for *targeting* would forget ores the bot walked past and was not used; line of sight is enforced
for the *dig* instead (the loop, step 4).

### Ore memory across restarts

Every record the OreMemory makes (scan, block update, own dig) flags the world cache's mark of that block as
**seen**: bit 1 of the mark's flags byte in the region record (format in [../world-cache.md](../world-cache.md) "Seen
marks"). So the records live per server (`<config dir>/cache/<server id>/`) and survive a restart:

- `OreMemory.recall(origin, 96)` (run by every `!mine` scan) brings back the seen marks within 96 blocks, loaded or
  not, as records of kind `cache`; a loaded position whose block is something else now is skipped. Remembered ore is a
  target with `mineSeenOnly` on too: it was seen once.
- A mark disappears with its block (mined, replaced), so the memory forgets it; a column that loads again keeps the
  flags of its remembered record.
- Passive recording: with a world cache attached, every 100 ticks (`oreScanTicks`) the mine controller runs
  `OreMemory.scanMarks(feet, 24)` (`ORE_SCAN_RADIUS`) over the cache's marks of the loaded columns (same exposure rule),
  so ores the bot only walks past are remembered too, without visiting every block.
- A block update can reach the memory before the cache has the mark; such records are flagged on the next passive
  scan.

### Unreachable ores

An unreachable ore (behind water) once cost three full goto attempts of about 3 s each ("no progress possible", 0
segments) before it was skipped. Now:

- the nearest `PROBE_CANDIDATES` (3) safe candidates are probed with a bounded plan (6 000 nodes / 40 ms, `wire.ts`);
  the first whose plan leaves the start node wins. A probe without progress whose search was not cut short marks the
  ore unreachable at once; one cut short is taken only when no other candidate leads anywhere (then the full plan
  decides);
- the approach's full plan without progress (`none`, or a partial plan of one node) marks it unreachable without
  walking; a goto that ends without a single segment does too;
- unreachable = skipped for the rest of the session (`MineTask` keeps the set across runs) and put on the navigator's
  failure blacklist (all its failures at once, so the tree finder, the feller and later gotos skip it for 6 000
  ticks). `stats.unreachable`, `stats.unreachableMs`, `stats.probes`.

## The loop in mode `v3`

This is the loop of mode `v3` (with the approach of mining v3 below); mode `baritone` (the default) replaces steps 2
and 3 by one prune and one composite goto ("The loop in mode `baritone`"). Both modes share steps 1 and 4 to 7 and
"Mine until n" (a dead end explores instead of ending `none_left`).

1. Stop when `mined >= n` (`done`), health < 8 (`low_health`), or the next target needs a pickaxe and none is in the
   inventory (`no_pickaxe`).
2. Scan (and recall the cache's seen marks), then take the candidates of the asked names (seen ones, plus the known
   ones with `mineSeenOnly` off), nearest first, that are not blacklisted or unreachable and that the navigator's break
   rules allow (`breakBlocker`: not next to water or lava (6 neighbours), no sand / gravel on top, not the block under
   the feet, not protected). An unsafe target is reported in `stats.unsafe` with the rule and blacklisted, unless the
   rule is one the job's own digging lifts (sand / gravel on top or an unsupported one beside, the block under the
   feet, a neighbour not loaded yet): such a target **waits**, reported once, and is looked at again on the next scan
   (blacklisting them had left every sand block under another one, so `!get sand` mined only a bed's top layer). No
   target left: `none_left`. Of the nearest 3 the first whose probe plan leads somewhere is chosen ("Unreachable
   ores").
3. Approach: `goto` a `near` goal on the **eye** (feet + 1.62) within 3.5 blocks of the target's centre,
   `allowBreak: true`. Before walking, `nav.plan` is asked for the route and its dig cells are counted; more than `mineTunnelLen()`
   (default 32) blacklists the target for this run; a plan without progress marks it unreachable. A target that was
   unloaded when chosen is checked once its chunk is loaded (another block there now: blacklisted).
4. Line of sight: rays from the eye to the centres of the target's open faces and its centre; when none reaches it,
   the first solid block on the ray is dug (same break rules), up to 3 blocks.
5. Dig with `requireHarvest: true` (the Digger's best tool; `no_tool` blacklists), note the dug cell, `collect` within
   5 blocks for 120 ticks (approach radius 1.2; everything but the keeper's junk `DEFAULT_JUNK`, which the stash step
   throws away: rotten flesh it dropped was otherwise picked up again at every ore). The drop of an ore in a wall
   usually stays in the hole it left, where nobody can stand: when that collect picked nothing up, the bot walks to the
   standable cell right next to the hole (`stats.pickupWalks`), waits 15 ticks for the server's pickup and collects
   once more (without it 4 of 8 coal were left in their holes).
6. Any failure counts against the target; 3 failures blacklist it.
7. Mending (docs/survival.md "Mending"): after each ore the job digs (the target and each block of its vein), before
   the next dig, the miner calls its `afterOre` hook (skills/mine/wire.ts `setAfterOre`). In a `!mend` job it holds a
   damaged Mending piece the bot only carries in the main hand while the ore's orbs come (at most 70 ticks, ended by a
   hostile that can hurt the bot during it: survival.md "The hold rule"; the `!mend` mine source itself starts only
   with no hostile within 16); otherwise it returns at once (the pickaxe and the armour take the orbs where they are).

Nothing is placed and nothing is lit in mode `v3`. `stop()` bumps the run's generation and cancels the running skill
synchronously (the Digger sends `abort_break` on the next tick).

## Mining v3: the direct approach, veins, several kinds

Mode `v3` (`!set mineMode v3`) and the parts both modes share. It came from the owner's ask to mine straight to an
ore instead of struggling through, break the whole group, pick it up and go on to the next nearest group, to dig
straight down when that is the way, to pick up wood dropped during a wood job, and to batch several ores into one
trip (decision 0038). Files: `skills/mine/tunnel.ts` (plan, rules, step primitive, run), `skills/mine/vein.ts` (flood
fill), `skills/collect/sweep.ts` (the floor sweep), the loop in `skills/mine/miner.ts`, the wiring in
`skills/mine/wire.ts`.

### The approach: a cheap probe, then walk or tunnel

Before every approach (setting `mineDirect`, default on) the miner asks for a walk without digging: a bounded probe
plan (home logistics' `probePath`: 4 000 nodes, 300 ms of search, sliced with yields, so physics never waits). A path
that is at most 3 x the straight line + 8 blocks (`WALK_DETOUR` / `WALK_SLACK`) is walked (dig-through allowed). No
path, or a longer detour: the direct tunnel. An ore that cannot be reached costs one probe and one tunnel plan (the
whole verdict in 0 to 20 ms in the e2e) instead of three full plans of 100 000 nodes and their gotos. `mineDirect off`
is the older approach (the dig-through walk only). The walk probe costs 1 to 21 ms on the flat world (3 probes in 53
ms in the cave).

### Direct tunnels (`tunnel.ts`)

| Step | Cells dug (top first) | Note |
|---|---|---|
| flat | the head and feet cells of the next column | horizontal tunnels into walls: the default |
| up | the head room over the old head, the next column's head and feet one higher | a staircase up, never a pillar |
| down | the next column at the old head height, the feet height and one lower | a diagonal staircase the walk planner climbs back |
| shaft | the block under the feet | the bot stands on what it digs and drops into it (owner's call) |

- **Planned whole before the first dig**, on the world model: each step the one that brings the feet closest to where
  the ore can be mined from (ore at feet or head height beside the feet), never back the way it came; with more height
  than ground to cover it turns right / left every step (a 2 x 2 spiral), so an ore straight below is reached by
  stairs too. The plan ends when the eye is within 4.5 of the ore with a clear line of sight, or when the ore (or
  another block of the asked kinds) is the next cell to dig: the miner's sight digs and dig take over.
- **Rules for every cell**: the navigator's break rules (`nav.breakRules()`, `breakBlocker` without the under-feet
  rule; one shared rule set, `nav/baritone/helper.ts` `avoidBreaking`, the table in docs/dev/pathfinding.md "Rules"): the
  protected area around home (`protectRadius`), built blocks (`isBuiltBlock`) and containers, liquid in or next to the
  cell, a gravity block over it (or an unsupported one beside it), ice, infested and unknown blocks. The planner's cell
  view (`TunnelCell`: open / solid / hazard) comes from the same set (`tunnelCell`: Baritone's `canWalkThrough` /
  `canWalkOn` / `avoidWalkingInto`): a ladder's or vine's cell counts as open (walked through, not dug), and a hazard
  without a box in the line (fire, a berry bush: "air" to the break rules) ends the plan with `hazard at x y z` instead
  of being walked into. A cell the way back stands on is never dug; every new feet cell needs a solid dry floor (a step
  blocked only by the shape of the ground may go one step round, e.g. walk to the hill's foot first). The first
  blocked cell ends the plan and the ore is skipped with the reason (`tunnel blocked: protected at x y z`) before
  anything is dug. Every cell is checked again on the live world right before its dig. A straight line blocked by a
  liquid falls back to the dig-through walk (same rules; it may go around); a protected block does not.
- **Shafts**: extra rules before each block: the block below known and solid (never into a cave or an unknown block),
  no liquid in the column or its 4 side neighbours 1 or 2 blocks below, no pointed dripstone in the 3 x 3 below within
  3 blocks, no gravity block over the shaft's top, never within 2 blocks of the world's floor. The staircase plan is
  taken unless the shaft plan digs 8 or more blocks fewer (`SHAFT_SAVES`); the shaft goes horizontal to the ore's
  column first, then down. A shaft needs a way back before it starts: throwaway blocks for a pillar (depth + 4) or a
  staircase up from its bottom (planned too). When the shaft is the short way and finds a hazard under the ore
  (liquid, dripstone, a cave), the ore is skipped with that reason instead of a long staircase down beside it.
- `mineTunnelLen` caps the planned blocks of one tunnel (plan longer: skipped for the run).
- **Back up**: a run that tunnelled below its first tunnel's start goes back there at its end (done or nothing left):
  the walk (staircases are climbable), then a pillar with throwaway blocks (the navigator's pillar-up moves), then a
  staircase dug up (`planTunnel` with a feet goal) and the walk again (`climbTo`'s `pillarFirst`). The pillar goes
  first because it is the quicker climb: about 12 ticks a block against a staircase step's two digs and a walk (out of
  a 10-deep shaft the pillar took 6.1 s, a staircase of 24 blocks 21.6 s; a coal job's staircase of 12 digs up 5
  blocks 7.5 s: decision 0127 addendum "where the ore jobs' time goes"). An ore job's pillar places the throwaway
  blocks its walks picked up, a running build's blocks (a map art's dirt) only when nothing else is carried
  (`BotSkills.pillarLast` is set while any mining job runs, so `pillarOrder` keeps them last); a kind whose drops a
  pillar places mines the pillar's blocks first (below). Every cell it digs is under the same rules as a walk's: the base, a
  build's placed and kept cells, and the navigator's kept cells (a quarry's treads). This is `returnUp`.
  `!quarry`'s climb keeps the older order: a staircase of at most 12 dug blocks (`DIG_WAY_MAX_BLOCKS`) before the
  pillar, a longer one after it.
- **One primitive**: `clearStep` digs the direct tunnels and branch mining's staircase and tunnels
  (`BranchRun.doStep`); `stairStep` / `flatStep` live in tunnel.ts (branch.ts re-exports them).

The direct tunnel's pace (73 to 74 blocks per minute with iron, 90 with netherite on stone) includes the walk into each
new cell; the Digger's break time alone is 8 / 5 ticks per stone block.

### A kind whose drops a pillar places

Stone (its drop is cobblestone, so `!get cobblestone` is `!mine stone`), dirt, deepslate, netherrack: the kind's drops
that are throwaway blocks (`jobOwnBlocks`). The climb back up would pillar with what the job was asked for (a `!get
cobblestone 64` said done with 59 to 61 when its climb after the last block pillared), so such a job ends with the
count asked for carried, or says what it holds and why:

- **The climb's blocks first** (`climbReserve`): right before the climb back up (the count met, the drops picked up,
  the body more than 1.5 below where the run went down, not a branch run), the miner asks its probe for the plan to
  the top with placing and counts its placements (the height when the probe finds none). That and `CLIMB_SPARE` 1
  (a walk may place one more than its plan), beyond the other throwaway blocks carried and the job's own carried over
  its count (a tunnel's drops), are mined first, from where the body is; then it measures again, at most
  `RESERVE_ROUNDS` 3 rounds a climb (`mine: the climb back up to X places N blocks (planned); M other throwaway blocks
  carried, K stone over the count: E more stone first`, or `none more`). A round that finds no more of the kind
  climbs out and ends done when the job holds what was asked.
- **The pillar places the job's own blocks last** (`BotSkills.pillarLast`, set while the job runs, cleared when it
  pauses or ends): any walk's pillar places the other throwaway kinds carried first, the job's own only when none is,
  and a running build's blocks (`BotSkills.buildPlaces`: a map art's dirt) only when nothing else is carried.
- **The pillar before the staircase** (`climbTo`'s `pillarFirst`, every miner climb: decision 0127 addendum
  "where the ore jobs' time goes"): with its blocks mined first the pillar is the quickest way up; a staircase of
  any length only when the pillar does not get there. A staircase took 11.5 to 13.1 s where the pillar took 5.4 to
  6.2 s, and the greedy staircase plan finds no step up in a hollow the job dug round the body.
- **The count is the inventory's** (`MineQuota.held`, `minedCount`): the items of its own kinds gained while the job
  ran (what a pause, a stash step or another job moved left out), not the blocks it broke. The end line, the job's
  result, its status and the count a resumed job goes on from say that count.
- **A rest from where it ends** (`topUp`): short of the count after the climb (the climb placed more than its reserve,
  a drop was never picked up), the rest is mined from there, at most `TOP_UP_ROUNDS` 2 rounds, each with its own
  reserve and climb. Still short, the job ends with `got N of M stone: the climbs back up placed P of them and mining
  more here did not make up for it: run it again for the rest` (or `some of their drops were never picked up`).

Ore jobs (no throwaway block among their drops) count the blocks they broke and keep the climb order above.

### Veins (`vein.ts`)

After the first block of a vein the group is the flood fill of the same kind through face and edge neighbours
(18-connected; deepslate twins and lit redstone count as one kind; at most 64 blocks). The miner takes it from where it
stands: the nearest block in reach (4.6) and in sight, a line-of-sight dig (same rules) when one is in reach but
hidden, a step into the vein's own holes (no digging) when the next block is out of reach; no scan or re-plan between
blocks; it stops when the kind's quota is met. A member the rules refuse for now (sand or gravel still over it, the
block under the feet) stays in the group and is taken once the blocks over it are dug, so a sand pillar or bed in
reach goes top down without a new plan; a member refused for good (beside water, protected) leaves the group.

Then one collect over the whole group and a walk into each hole whose drop is still there (the rock over a hole
without head room is dug first when the rules allow). `!status`: `mine diamond_ore 3/7 (dig, 0 skipped, vein 3/7)`;
`stats.veins` has each group (size, mined, first and last block, collected).

#### Sand and gravel in bulk

`fallSafe`, the vein's `digRule`. The owner's rule against digging under a falling block is about not suffocating: a
block landing in the bot's own cells. A dig the vein makes from where the body stands may take a block with sand or
gravel over it (or an unsupported one beside it) when no column that can fall overlaps the body (the body's 0.6-wide
box, an unknown cell counts as unsafe). The column then drops into the dug cell; after `DIG_SETTLE_TICKS` (12) the cell
is a member again and is dug from the same spot: a pillar 10 high beside the bot, its top out of reach, is taken from
the bottom in one vein (11 blocks, 1 composite). The walks and the composite goals still never dig under a falling
block (a goal there would put the body in the column).

### Produce on the floor (`collect/sweep.ts`)

Before it chooses its next target every work job picks up its own kind of items within 8 blocks (its own drops left
behind, what the owner dropped): mine (ore drops), gather wood (logs, saplings, sticks, apples: `!get wood` with logs on
the floor takes them before a tree), food (food items, leather, feathers, wool). Nothing of the kind near: one scan of
the entities, no collect call, no grace wait (an older per-target sweep waited 10 ticks every time). Before the job
ends the miner also walks into the holes of its run whose drop is still there. Farm and build are not wired.

### Several kinds in one trip

`!mine iron_ore 8 coal_ore 16 diamond_ore 4` (and `!get iron 8 coal 16`, `!get ores 32`, docs/get.md): one job with a
quota per kind. The candidates are the kinds still below their quota, nearest first across kinds from wherever the bot
stands; a kind drops out when its quota is met; the job ends when every quota is met or nothing is left. `ores` is
every ore kind with one quota. Status `mine: iron 5/8, coal 16/16, diamond 0/4 (dig, 0 skipped)`, start `mining in one
trip: 8 iron_ore, 16 coal_ore, 4 diamond_ore`, end `mine iron+coal+diamond: iron 8/8, coal 16/16, diamond 4/4 done`.
The NL step `mine` takes `more: [{block, count}]`. One kind behaves as before.

### Settings of the approach

| Setting | Default | What |
|---|---|---|
| `mineDirect` | on | the walk probe and the direct tunnels / shafts; off: the dig-through walk only |
| `mineTunnelLen` | 32 | blocks of one direct tunnel at most (and branch mining's tunnel without a find); 1..256 |
| `digPenalty`, `protectRadius` | 60, 48 | (navigator) every dug block of a walk costs 60 ticks; nothing is dug within 48 of home; built blocks never: the tunnels obey the same rules |

## Mining v4: MineProcess

Setting **`mineMode`** (`v3` | `baritone`, default `baritone`), the Baritone port (decision 0043; Baritone `23723891`,
LGPL-3.0, THIRD_PARTY_NOTICES.md). Mining v3 joins three planners by hand-tuned thresholds (the walk probe, the "3 x
straight line + 8" detour rule, the straight tunnel / shaft planner with `SHAFT_SAVES` and `mineTunnelLen`, the
sight-dig fallback) and picks one target at a time. Baritone's `MineProcess` puts every known ore into one
`GoalComposite` of column goals and runs the normal pathfinder, where digging is a move cost (the dig moves of
docs/pathfinding.md): tunnels, staircases and shafts fall out of one search and the planner picks the cheapest
reachable ore by itself.

Files: `bot/src/skills/mine/baritone/mineProcess.ts` (ported: `coalesce`, `internalMiningGoal`, `prune`,
`plausibleToBreak`, `isNextToAir`, `droppedItems`, `goalComposite`, the settings as constants), the goals in
`nav/goals.ts`, the loop in `mine/miner.ts` (`mineComposite`, `gotoComposite`, `pruneNow`, `dugOnTheWay`,
`nothingKnown`), `mine/tunnel.ts` `shaftHazard`.

### The loop in mode `baritone`

1. Stop rules as in mode `v3` (n mined, health, no pickaxe for the heading ore).
2. Scan, then **prune** the memory's candidates (`OreMemory.targets` under the current `mineSeenOnly`) and the job's
   dropped items: dedupe; a loaded position that is not an asked block any more is dropped; `plausibleToBreak` (rule
   table) refuses with the reason (reported once in `stats.unsafe`, blacklisted; a rule the digging lifts, such as
   sand on top, only waits: step 2 of mode `v3`). The refusals are counted, not logged a block at a time (decision
   0147): each prune or probe pass that refused some logs one line, `mine: skipped 578 blocks: protected_area 578
   (stone at x y z: protected_area; ...)`, the count by rule, `(waits)` on a rule that only waits, and 3 examples
   (`SKIP_EXAMPLES`); a mine beside a protected home of stone logged 590 lines before this, 13 after. Then the Y
   limits; the blacklists (the run's, the session's unreachable set, the navigator's failure blacklist); nearest first
   by our estimate (octile distance of the columns + the height difference); at most 64 (`mineMaxOreLocationsCount`).
   An ore no carried tool harvests (`canHarvest`, the Digger's rule: diamond with a stone pickaxe) is no candidate;
   when only such ores are left the job ends `no_pickaxe` (`no tool in the inventory harvests diamond_ore`; any slot
   counts, the Digger pulls a main-inventory pickaxe into the hotbar; with another wanted kind still harvestable the
   job explores for that one instead), and an ore the walk digs counts only while a harvesting tool is carried.
3. **One goto** to the composite of every candidate's goal (`coalesce`: `threeBlocks` = the feet in the ore's cell or
   one / two below it, `twoBlocks` when a gravity block sits on the ore; a drop: its cell), `allowBreak` and **always
   `allowPlace`**, whatever the owner's `allowPlace` setting for walks (the dig-down move needs the pillar back up;
   the navigator drops place without throwaway blocks; no block is placed inside `protectRadius` of home, in the
   thread and the worker alike), planned in the planner worker when one is attached. Every 40 ticks on the way
   (`MINE_GOAL_UPDATE_TICKS`; Baritone 5) the memory is scanned and pruned again; the member the body heads for gone
   (mined, blacklisted, something else; a drop picked up or gone says `the drop is gone`, and the composite line names
   a drop `nearest cobblestone drop at ...`) cancels the walk and the loop builds a new composite.
4. On arrival: the reached member (`GotoReport.reached`) is mined as in mode `v3` (`takeOre`: line-of-sight digs,
   `requireHarvest`, the vein from it, the collect and the hole walk); an ore the walk dug itself (the feet in its cell)
   counts as mined, and so does any other ore of the composite the path dug on the way (`dugOnTheWay`: the path to one
   cave ore can dig its neighbours). A drop member whose collect gains nothing counts as a failure (3 blacklist it), so
   the same drop goal does not come back forever.
5. Failures: a goto that never got a segment or whose last plan found no path (no path to any member) blacklists the
   candidate nearest the feet by straight line for the session (Baritone `blacklistClosestOnFailure`; a last plan with
   status `none` counts as Baritone's `calcFailed`). A second such goto in a row from the same feet cell with nothing
   dug since, both real "no path" answers (`unreachable` after an exhaustive plan or a no-progress one over loaded
   world; not a timeout or unloaded chunks), blacklists every member of its composite for the run (one member per pass
   had spun the bot in place for 15 minutes over 64 members; the next pass takes other ores or explores). A goto that
   timed out (2 minutes) with no segment also skips, for the run, the candidates of the same block touching that
   closest one (Chebyshev distance 1: its vein, as unreachable as it; on a fresh world the next 3 ores of one vein had
   timed out the same way, 8 of a 10-minute step: `mine: 3 iron_ore touching x y z skipped for this run with it`). Any
   other failure counts against the heading member, 3 failures blacklist it (ours).
6. Nothing left after prune: "Mine until n".

Not used in mode `baritone` (left intact for `v3`): the walk probe, the detour ratio (`WALK_DETOUR` / `WALK_SLACK`),
`SHAFT_SAVES`, `mineTunnelLen` for the approach, the straight tunnel planner. Kept from v3: the floor sweep before each
target, the vein, the drop pickup walk, `returnUp` (the climb back to where the first dig below the start began),
pause / resume / stop (a pause during a sweep keeps the job), `protectRadius` and built blocks.

The suites attach the planner worker in mode `baritone`, as the live bot does (`plannerThreads` 1): without it the
in-thread plan budget cut the dig-heavy composite searches short (a hill, a shaft: "unreachable" after 2.7 s).

### Mine until n

Both modes. When prune (or v3's candidate list) leaves nothing and the job is below n, the job does not end: it runs
the explore fallback, which is branch mining (`mine/branch.ts` `branchMore`, wired by `attachBranch`; Baritone's
`exploreForBlocks` / `GoalRunAway` branch point is not ported, see the rule table), one layout step per loop pass with
a rescan after each. The memory learning ore ends the round and mining resumes; the next dead end starts round + 1 (a
round counts once the explorer took a step; the same branch run continues where it was). `none_left` only when the
explorer itself gives up (its own budget: `mineTunnelLen` blocks of tunnel at the Y without a find, blocked, health, no
pickaxe, or not a branch ore). The status line while exploring:
`mine iron_ore 212/1000: exploring (round 3, 420 blocks)` (`!status`, `!get status`); the end line says how far it
explored: `mine iron_ore: 212/1000, no seen iron_ore left, explored 3 rounds (420 blocks dug)`.

### Rule table: Baritone and ours

| Baritone (`MineProcess.java` / `Settings.java`) | Ours | Kept | Why |
|---|---|---|---|
| `coalesce` with `forceInternalMining` false: `GoalThreeBlocks` unless a `FallingBlock` is above, then `GoalTwoBlocks` | same (`coalesce`); the `forceInternalMining` branch ported too (unit-tested, off) | Baritone's | the goal shape is the point of the port |
| `GoalComposite` (heuristic = min over members) | our `any` goal (already the same) | the same | |
| `GoalThreeBlocks` / `GoalTwoBlocks` heuristic: `GoalBlock.calculate` (xz + y part) | `columnH`: max(octile, levels to the feet range), plus the levels beyond 4 priced from our costs (docs/dev/pathfinding.md "Goals") | Baritone's (y part taken) | octile only scored a body straight over an ore 0: no partial path ever left the start (coal 13 below) |
| `mineGoalUpdateInterval` 5 ticks, re-validates the whole goal | 40 ticks; re-plans only when the heading member is gone | ours | a scan is 2 ms on the main thread and a changed composite re-plans in the worker; every 5 ticks would cancel more walks than it finds ore |
| `mineMaxOreLocationsCount` 64 | 64 | Baritone's | |
| sort by straight-line `distSqr` from the feet | octile of the columns + height difference | ours | a walk-cost estimate; an ore 8 down ranks behind one 8 across |
| `blacklistClosestOnFailure` (true): no path, the closest known ore put on the process' own blacklist | same rule; ours (`markUnreachable`) is broader: skipped for the whole session (across `!mine` jobs) and put on the navigator's failure blacklist (6 000 ticks, every other skill skips it too) | Baritone's rule, our reach | the unreachable rule of decision 0021: an ore with no path is not worth a second plan in this session; plus ours: 3 failures of the same cell blacklist it |
| `plausibleToBreak`: `getMiningDurationTicks < COST_INF` and not `avoidBreaking`; not bedrock above and below | the shared rule set (`breakRule`: `breakBlocker` without the under-feet rule: liquid beside, gravity above, unknown, `protectRadius`, `isBuiltBlock`) + Baritone's bedrock rule + the shaft hazards under a candidate below the feet (`shaftHazard`: a liquid 1-2 below, dripstone within 3 below) | ours (stricter) | rule 6: the owner's rules by name; Baritone's `MovementDownward` / `MovementFall` are less careful |
| `allowOnlyExposedOres` + `allowOnlyExposedOresDistance` 1 (`isNextToAir`) | `mineSeenOnly` (off by default: buried ore too); the memory's 6-neighbour exposure rule | ours | the owner's setting; both modes gated |
| `legitMine`, `legitMineYLevel`, `legitMineIncludeDiagonals` (mine only what is seen, strip-mine at a Y) | not ported: `mineSeenOnly on` + branch mining (`mineBranchY`) | ours | the same behaviour exists, measured (decision 0030) |
| `exploreForBlocks` (true): `GoalRunAway` from a branch point at `legitMineYLevel` | branch mining (`branchMore`) round after round | ours | reuse, not a second explorer; ours digs a planned layout under the dig rules |
| `minYLevelWhileMining` / `maxYLevelWhileMining` (0 / 2031) | constants -64 / 320 | ours | the overworld's limits |
| `mineScanDroppedItems` (true) + `droppedItemsScan`; a drop within 3 blocks of a plausible ore is not its own goal | same over the entity list with the job's drop names (`isJobDrop`), radius = the scan radius | Baritone's | |
| `mineDropLoiterDurationMSThanksLouca` (keep a mined position as a goal while its drop may still land) | the collect after each dig, the hole walk, the floor sweep, the end-of-job pickup | ours | measured since mining v3 (7 of 7 diamonds) |
| `WorldScanner` / `CachedWorld` (`maxCachedWorldScanCount`), unloaded positions kept | the ore memory (`seen.ts`, recall from the world cache); unloaded (cached) candidates kept, never read | the same rule | rule 7: never a block outside the world model |
| in goal: `MineProcess` turns to and breaks every known ore it can reach | `takeOre`: line-of-sight digs, `requireHarvest`, the vein flood fill; `dugOnTheWay` counts ores the path took | ours | the Digger and the vein are measured |
| `notificationOnMineFail` | the `!mine` end line with the skip reasons and how far it explored | ours | chat replies |
| path costs (`ActionCosts`, Java break times) | `nav/costs.ts`, `digPenalty` 60 ticks per dug block | ours | rule 5: our Bedrock tick costs are measured |

### The default mode

`baritone` is the default since it passed its gate (`mine-baritone` twice: mode `baritone` mined as many ores as v3 in
less time with `mineSeenOnly` off and on, and the regression suites `mine-cave`, `mine-tunnel`, `mine-vein`,
`mine-memory`, `mine-rock`, `explore-mine` passed in both modes; decision 0043 "Measured: MineProcess"). `!set mineMode v3`
brings back mining v3, whose code stays. The library default without the option (`createMinerFor(parts, {})`,
`new MineTask(deps)`) is still v3, so the unit and e2e tests that do not name a mode keep measuring v3; the chat command and
`!get` read the setting.

## Branch mining

`!mine <ore> n` with no such ore known would end `none_left`. For a branch ore (coal, iron, copper, gold, redstone,
lapis, diamond, emerald, with their deepslate twins) the loop's dead end calls `branchMore` (skills/mine/branch.ts, one
line in `MineTask.run`): each call digs one step of the layout and returns to the loop, which scans again, so the
normal mine loop mines whatever the new cells exposed (or, with `mineSeenOnly` off, whatever came within its 32-block
scan). Chat: `branch mining iron_ore: none known, digging down to y 16 (staircase from x y z)` when it starts; at the
end, besides the usual `mine iron_ore: 3/3 done`, `branch iron_ore: 3/3 in 148 s; iron at y 16: staircase 50 steps,
tunnel 3 + 8 in 1 branch, 3 finds, 169 blocks dug` (plus the reason when the layout ended it:
`, 64 blocks of tunnel without iron (mineTunnelLen 64)`, `health 9`, `no pickaxe`, `staircase blocked at ...`).

With `mineSeenOnly` off (the default) the scan sees buried ore through the rock, so the run tunnels to the first ore
that comes within 32 blocks while it digs down, which can be above the best Y; the layout then continues from where it
was. Branch mining in the classic sense (only the faces the tunnels open count) is `mineSeenOnly on`; the e2e runs
that way with `mineTunnelLen 64`. Iron along a branch tunnel at y 16 is about 4.4 blocks per 100 blocks of tunnel
(decision 0030 "Measured: branch mining"); a 32-block scan sees every buried iron block in a sphere of 32, which is why
the default finds ore long before the tunnel level.

### The Y of each ore

`mineBranchY`, a text setting: `auto` or a whole number -64..320; a number applies to every ore.

| Ore | auto Y | Vanilla 1.18+ distribution (as of 1.21; Minecraft Wiki "Ore" and the worldgen `placed_feature` files `ore_*`) |
|---|---|---|
| coal | 40 | `ore_coal_upper` uniform 136..320 plus `ore_coal_lower` triangle 0..192 (peak 96, less air exposure lower down); 40 keeps it under most of the terrain in stone, well inside the lower band |
| iron | 16 | `ore_iron_middle` triangle -24..56, peak 16 (plus small veins uniform -64..72 and the mountain band 80..384) |
| copper | 48 | `ore_copper` triangle -16..112, peak 48 |
| gold | -16 | `ore_gold` triangle -64..32, peak -16 (badlands: extra uniform 32..256) |
| redstone | -58 | `ore_redstone_lower` triangle -96..-32 (peak -64, clipped at the world floor) plus uniform -64..15; -58 is the lowest level with no bedrock in the tunnel |
| lapis | 0 | `ore_lapis` triangle -32..32, peak 0 (plus buried uniform -64..64) |
| diamond | -58 | `ore_diamond` triangle -144..16 (peak -64, clipped), most at the floor; -58 like redstone |
| emerald | 232 | mountain biomes only, triangle -16..480, peak 232: used only when the bot stands at or above 232 (on a mountain); below that the run is skipped (`none_left`) |

### The layout

Absolute coordinates, so it continues after the miner walked off to an ore, a pause, the stash step or `!pause`.

| Part | Rule |
|---|---|
| start | outside the base: when the bot stands within `protectRadius` of home, it first walks (the normal nav, up to 2 minutes) to a standable surface cell `protectRadius` + 3 from home, on the line from home through the bot first, then 45 degrees either way, up to 3 tries (`branch: inside the base (protectRadius 48 round home): walking out to x y z before digging`); the run starts there, facing away from home. No cell reached: the run is skipped with the reason said (`branch mining iron_ore: inside the base (protectRadius 48 round home) and no way out of it found`). A staircase started at home would dig the base's ground, and every ore it exposed there would be refused as protected (docs/dev/early-game.md "Other ground") |
| direction | the cardinal direction the bot faces (`world.self.yaw`); after a walk out of the base, the direction away from home |
| staircase | from the feet cell where the run starts to the Y: one block down (up when the Y is above) per step; per step 3 cells of the next column are cleared (the old head height, the old feet height, the new feet), so the body never goes straight down and the planner climbs back up the same stairs; a blocked step turns right, then left; all three blocked: back 3 steps up the staircase and turn off to one side there (next part), at most 6 times a run, then the run ends `blocked` |
| main tunnel | 2 high, in the staircase's last direction; blocked: turns right / left |
| branches | after every 3 blocks of main tunnel one branch to the left and one to the right, 2 high, up to 16 blocks; a blocked branch ends there; the bot walks back to the junction between them |
| dig rules | every cell passes the navigator's `breakBlocker` with the navigator's break rules (not next to water or lava, no sand / gravel above, not the block under the feet, nothing protected, nothing within `protectRadius` of home); every new feet cell needs a solid dry floor (cave gaps turn the staircase) |
| ore in the way | a layout cell holding the asked ore is left to the miner once (the step returns, the scan finds it in the tunnel wall, the loop mines and collects it); still there the next time: dug as a tunnel block |
| torches | `allowPlace` on and torches carried: one on the floor of the cell just left, every 8 blocks of tunnel |
| stop | n mined (the miner), `mineTunnelLen` tunnel blocks (main + branches) at the Y without a find, health below 10, no pickaxe, blocked |
| end | a run that ended by itself (not `!stop` / `!mine stop`) walks back to the staircase's top (`walking back to the surface`, a user process through the PvE walk, so trip readiness applies) along the run's own way ("The way back walks the mine's own way") and then home when a home point is set |

### A blocked staircase backs up and turns

The staircase checks every step against the dig rules before it digs (water or lava beside a cell, sand or gravel over
one, no dry floor). A step blocked straight on turns right, then left. A tip blocked all three ways used to end the run
`blocked`, and the miner then said `none_left`; gravel in the stone and water in caves are common on the way to y -58,
and the benchmark's `!mine diamond_ore 4` ended 0 of 4 that way on every spot that was run (decision 0127).

A player backs up and goes round. The staircase keeps its own way, each step's feet cell and the direction into it
(`trail`). When the tip is blocked all three ways, it goes back `DETOUR_BACK` (3) steps up that way, walks there, and
tries a step to the right, then to the left, of the direction the staircase took from there. If both are blocked or
tried, it goes back one more step, up to 6 back. The first step that passes becomes the staircase. Its next steps go on
in the new direction, and the steps below it stay as a dead end. A step tried once is not tried again
(`detoursTried`). After `DETOURS` (6) detours in one run, a tip blocked all three ways ends the run as before:
`staircase blocked at x y z after 6 detour(s)`. The dig rules are the same for every step, so a detour never digs next
to water or lava, nor under gravel.

### The way back walks the mine's own way

A mine's walk back to where it began (the branch run's `walking back to the surface`, the miner's `returnUp` after a run
that went down) used to be one goto to that cell. The way there is long: up the staircase, back through the miner's
own cuts and the caves it walked, with drops it took that no walk climbs back. As one goto the planner did not find it
within its budget and the long dig search dug a new way through the rock (decision 0127 "Addendum: the way back walks
the mine's own way").

So a mining job records its way (`skills/mine/trail.ts` `Trail`, fed every tick by `wire.ts` while the job runs,
pre-emptions and trips home included): each feet cell the body stood in (on the ground or in water), linked to the cell
stood in before it (not across a move of more than `TRAIL_LINK_MAX` 6 blocks: a teleport, a respawn). The walk back
(`walkTrail`) finds the cheapest way along those cells from the body to the goal (Dijkstra over the steps stood in and
the trail cells touching each other; a climb of more than one block is priced as the dig it needs; a cell no body can
stand in now `NO_STAND_PRICE`, 4, more) and walks it in legs of `LEG_CELLS` (16) cells, each to a cell the body stood in
and can stand in now (`stand`: its two cells open and a floor under them). A cell that fails it is passed over to the
first one after it along the way that passes: a shaft dug straight down has no waypoint in it, since the body stood in
each of its cells and dug that cell's floor next (on the benchmark the first leg into such a shaft asked for a cell in
its air; the goto ended `not standable` and the climb spent 30 s on the ladder before the walk fell back). The price is
for a staircase: on each step the body also stood at the step's edge, its centre over the step below while its box
still rested on the upper one, so the trail holds a second chain of cells one above each step, with no floor. A way up
along those edges costs what the way up the steps does; on the benchmark the way took the edges, every cell of it was
passed over and one leg took 80 steps of the staircase at once (874 ticks of its 1 200). The log line of the way says
the stretches passed over (`N cells no body stands in now: ...`). A leg is first a walk that digs and places nothing, bounded as the
climb's walk is (`climbWay`, decision 0072 point 72), so its search is small and ends at once when no plain way is
there. Where the body took a one-way move on the way down (a fall of 2 or 3, a shaft dug straight down, a descent whose
head room for the climb back was never dug), that walk finds nothing and the leg is climbed instead: the miner's
`climbTo` to the leg's end (its bounded walk, a short staircase, the pillar), and on the branch run's walk the same walk
with the caller's own options and a pillar allowed for that leg only (`climbPlace`: `allowPlace` on, so the planner
pillars back up the shaft's own column with the blocks the run dug instead of digging a staircase beside it; a goal
that near takes the short dig steps of point 71). The branch run's walk (chat/commands-explore.ts, `trailGoto`) makes each leg a PvE walk of its own
(`pve.walk`, the walk a trip takes: the flight layer wraps it, and a leg 16 cells long is far under any flight's
distance, so it walks); the miner's climb (`returnUp`, before `climbTo` to the top) takes the miner's own goto. A wrapper
around the walk's mover would not do: the flight layer replaces `pve.walk` with its own function, which walks with the
controller's mover.

The trail is for a long way back only. A goal nearer than `TRAIL_MIN_DIST` (24 blocks, straight) is left to the climb and
the plain walk, whose bounded searches find a near way (a mine dug round the body, a vein a few shafts deep: walked
back cell by cell it took longer than the climb straight up). So is a trail way longer than `TRAIL_DETOUR` (2) times the
straight distance, one that winds back and forth through a mine's own cuts. A body off the trail by more than
`TRAIL_ENTRY_R` (4) blocks, a goal off it, a trail with no way between them, or a leg that fails ends the trail walk; the
walk goes on from where the body stands as before (one goto, the climb's walk, pillar and staircase). Each reason the
trail is not taken is logged (`the way back: not along the mine's own way (N cells): ...`). In the miner a pause or
pre-emption ends it like a goto (`interrupted`); taken up again, the way is found again from where the body stands. On
the branch run's walk a leg is a process of its own: a pre-emption pauses that leg and it goes on after, a `!stop` ends
the walk back. `!quarry` walks its own treads already (`walkStairs`) and is unchanged.

## Where a run leaves the body

A run in mode `baritone` walks with `allowBreak` and `allowPlace`: it digs straight down a one-wide shaft to an ore under
its feet and pillars back up with the cobblestone it dug, or drops 2 and 3 blocks down a cut it made. Where it stops
(the target count reached, the job's step ended at dusk, a pause), the body may stand where no plain walk leaves: part
of the way up a shaft on its own pillar, or in a pocket whose way in was a drop. `returnUp` climbs out with the miner's
own rules, but it is a walk of its own, started when the run ends: the job's next step, the night rule or an owner's
command takes the body first. Their walks are plain gotos (no place moves, the dig way's 12 blocks), and from such a
place they were refused at once (on a fresh plains world the furnace step's walk home 3 of 3 by day, from 17 and 28
under home's level; decision 0111).

So the navigator sees that the body is shut in and digs a stair out with up to 128 natural blocks
([../pathfinding.md](../pathfinding.md) "Shut in"): no caller has to know it started in a mine. Nothing is dug in the
base, and no pillar is placed by a plain walk; `returnUp` is unchanged.

## Quarry and tunnel

`!quarry` digs out a box for its stone, `!tunnel` cuts a straight tunnel (decision 0053). Both are built from parts
that existed: each slice of the box is a `!build clear` (the builder's stand planner and runner: walk to a stand, dig
with the Digger's tool choice, verify, collect every 16 digs), every cell passes the navigator's break rules, the way
out is the miner's climb, the stash step is the mine process's.

```
!quarry here <w> <d> <depth> [north|south|east|west]   d forward from one block ahead, w wide around the
                                                       bot (an even width has the extra column on the
                                                       right), from the block under its feet down depth
                                                       layers; the direction the bot faces without one
!quarry <x1> <y1> <z1> <x2> <y2> <z2>                  any box, corners inclusive, in any order
!tunnel <here|north|south|east|west> <length> [<w>x<h>] from the bot's feet, w wide around its column,
                                                       h high from its feet; default 3x3
!quarry stop | status, !tunnel stop | status           (`!stop` stops either)
```

| Rule | What |
|---|---|
| order | quarry: layers top first; tunnel: cross-sections nearest first. A layer wider than 64 on a side is dug in parts (`QUARRY_PART_SIDE`): the fewest even tiles of at most 64 x 64, row by row and every other row backwards (each part beside the one before), from the stair corner, the same order every layer, each part one slice with its own plan (`quarry 80x2x4 layer y 64 part 2/2`); the status says `layer 2/4, part 3/6`; a part not loaded yet is walked to first (no digging), and the treads are read at each layer's first part (not loaded from a far part: the bot walks to the stairs to look). Each slice is planned on the live world when it starts and again after every pause (eat, fight, night, the stash step); far from the job (24 blocks) the bot first walks back (no digging, no placing): to the quarry's stair head, to the tunnel's last cleared block. A quarry's first layer starts at the stair head (the bot walks there first when farther than 6 blocks: a box given by corners) |
| refusals | the navigator's break rules (`breakBlocker`) without the protected area: the owner gave the box, so `protectRadius` does not apply, but built blocks, containers, beds, spawners, ice, infested blocks, a liquid in or next to the cell, a gravity block right above or unsupported beside, the floor under the bot's feet are never dug. Besides: a built block by name (a torch, a rail, a carpet: no collision box, the rules call them air; `protected`), the support of what hangs on a cell (a built block or a hard non-cube block on top: a wall, a door, a torch, a chest: `supports a block`; a built non-cube block on a side: a wall torch, a ladder, a sign, a button: `holds a wall block`) and a cell a player stands on (`player on it`, at the plan and at the dig). A refused cell is shown to the builder's planner as unbreakable (it stays, the bot may stand on it); the rules are asked again right before each dig |
| liquids | a cell refused for a liquid stops its column: nothing under it is dug in the later layers (`stopped column (liquid)`), so water and lava stay walled in by their own rock. No sealing with placed blocks |
| stairs | a quarry deeper than 1 keeps depth - 1 treads along its perimeter, from the column nearest the bot, each one lower than the last (a spiral when the box is deeper than its perimeter; at least 4 blocks between treads of one column). The bot walks in and out on them without placing or digging, inside the base too, from the stair head (the feet cell outside the box beside the first tread: an open one first, then the bot's side; read with the treads before each layer). A 1-wide box gets a straight staircase as long as the box, so one deeper than its length + 1 is refused, and a 1x1 box deeper than 1. Before each layer the treads above it are read again: each solid, the 3 cells over it open or diggable (not refused; the bot's or a player's feet on one is no refusal here); a cave, a liquid or a refused cell there (water behind the wall, a chest) ends the job `blocked: no way out below y N` before it goes deeper, and the bot climbs out. The treads are the navigator's kept cells while the job lives (`Navigator.keptCells`: no goto digs them, a fight's or an unload trip's included). Track RF64 (`stairTop`, `QuarrySpec.top`; Realm check 60: a 5x3x5 box whose top 2 layers were air over the grass got its first treads in the air: the job stopped after 1 cell, `no way out below y 97: the tread at ... is open (air)`, and the climb out pillared 2 cobblestone outside the box): with the command's `floor` probe the stairs start from the first layer, from the top down, where an outside side of the first tread's column holds a floor with room over it; the layers above need no treads (`wayOut`'s count starts there) and the stair head stands on that ground (a side with a floor under it first). A first-tread column solid inside the box with no ground beside it (a box by a drop), or no ground found: the top as before. At the start `stairsBroken` reads the treads as `wayOut` will: an open or liquid first tread refuses the box with `wayOut`'s words, a later one is said in the start line (`it stops above y N (...)`) |
| end | quarry: back up to the stair head before every end but a stop (done, `no way out`, no pickaxe, inventory full, a failed slice) and before the stash step walks off (`QuarryJob.surface`, the step's `leave` hook): the treads one at a time with walks that dig nothing (a cell left over a tread is dug first: inside the base no other walk would), else tunnel.ts `climbTo` (walk, else pillar with throwaway blocks, both bounded by `climbWay` (docs/dev/pathfinding.md "A short walk that digs"), else a staircase dug inside the box under the job's own refusals, outside it under the miner's rules and what hangs on a cell); tunnel: the bot stays at its end |
| tunnel | after each cross-section the centre column (feet and head) must be open, else the tunnel ends `blocked` with the reason; floor holes of the cross-section get a throwaway block (cobblestone, dirt, ...); a torch every 8 blocks when torches are carried, on the floor of the cross-section's left column (by the left wall of a tunnel 3 wide or more; in a narrower one the first floor cell of the cross-section or the two behind it clear of the bot's body). Neither needs `allowPlace` (the walker's pillar setting) |
| inventory | the stash step of the mine process (`tasks/process/stashStep.ts`): fewer than 2 free slots -> chest (`stashChest`), shulker box, dropping junk; the dug blocks' items are the produce (kept, boxed first). `!set quarryKeepStone off`: stone, cobblestone, deepslate, dirt and the like count as junk and are dropped when full, and the job's collects leave them on the ground (throwaway blocks only while short of `throwawayMin`). Still full: out of the pit, a trip home to unload and back to the stair head, then the slice it was on is planned again (a tunnel keeps its torches); with no home or no room at home the job ends with why (docs/home.md "A full inventory is a trip home") |
| limits | a pickaxe in the inventory; quarry at most 512 across (`QUARRY_MAX_SIDE`: `quarry: 601x6x4 is too big (at most 512 across): quarry it in two boxes`) and 384 deep (`QUARRY_MAX_DEPTH`, the world), at most 64 blocks from the bot (`QUARRY_MAX_AWAY`) and loaded (`the box is 80 blocks away (at most 64): !goto near it first`; a box in parts: its first part), no player in or over it (`quarry: a player is in or over the box ...`); tunnel 1..4096 long (`TUNNEL_MAX_LEN`), 1..9 wide, 2..9 high (`TUNNEL_MAX_SIDE`). Why each: docs/commands.md "Limits" |
| progress | `QuarryProcess.checkpoint()`: `{ kind, slice, slices, dug, skipped, trips }`, the slice being dug of all of them; a job made with `new QuarryJob(spec, host, { from: slice })` starts there (the slices before it are taken as done) |
| start | `quarry 8x4x8 going east: x y z to x y z, 4 layers, stairs from x y z` (`going`: the direction `here` resolved) |
| shovel | Track RF62/RF63, chat/commands-quarry.ts `shovelSource`, `shovelStep`. Track RF64 (`homeShovels`; Realm check 60: the plan counted every plain shovel in the chests, the take's `gearPick` + `toolOk` refused the only iron one, worn 10/250 at `toolWearLimit` 10, and never tried the 2 stone ones): the plan counts the home kinds by the take's own rule (commands-get.ts `homeGearCounts` with the uses read at the chest, RF59's `gearLeft`: more than `toolWearLimit`; uses not read for every piece: all counted), worn ones said (`the shovels in the chests at home are worn`); the take tries the planned kind, then every other usable home kind, then a craft (`shovelSource(toolOk, false)`), each failure in the log, before the hand |
| status | `quarry 8x4x8: layer 2/4, 120 dug, 3 skipped (run), eta 1 min 20 s`; the end line adds the reasons, the time, the blocks by kind and torches: `quarry 8x4x8: layer 4/4, 253 dug, 0 skipped done in 412 s [253 stone]` |

Files: `bot/src/skills/mine/quarry.ts` (boxes, slices, the staircase, the argument forms, `QuarryJob`),
`bot/src/tasks/process/quarry.ts` (`QuarryProcess`), `bot/src/chat/commands-quarry.ts` (the commands and the wiring),
`bot/src/tasks/process/stashStep.ts` (the stash step, shared with `MineProcess`). Shared helpers it reuses:
`skills/mine/wire.ts` `minerTunnelWorld` / `throwawayCount` / `feetFloorOf` (the miner's), `skills/mine/tunnel.ts`
`climbTo`, `skills/mine/branch.ts` `placeTorch`, `skills/build/types.ts` `key` / `fmtCell`. One nav hook:
`Navigator.keptCells` (a set every goto's `noBreak` starts with).

## Tests

| Test | What |
|---|---|
| `bot/test/unit/skills/mine.test.ts` | exposure (walls, two-deep, behind water), memory updates (digging exposes, mining forgets), targets order, line of sight and the blocker, names, the loop with fake skills: nearest first, lava skipped, buried ignored, done / low_health / no_pickaxe, blacklist after 3 failures, tunnel cap, sight digs, stop; buried ore targeted with `mineSeenOnly` off, one plan without progress = unreachable for the session and on the blacklist, a goto without segments, pause / resume, records persisted and recalled, `scanMarks` |
| `bot/test/e2e/gaunt-mine.test.ts` (bds-gaunt) | `!mine sand 32` on 12 2 x 2 sand patches, guard on, home 90 blocks away: a zombie summoned at the loop's drop sweep takes control, the job resumes and ends `done` 32/32 with no home return (twice); the code before the fix ended `paused after 8/32` and walked home |
| `bot/test/e2e/mine-cave.test.ts` | the cave of decision 0016 "Measured: mining" (`mineSeenOnly` on), and `!mine` / `!mine stop` through the real chat commands from the server console; the unreachable skip and the buried-ore case with `mineSeenOnly` on / off |
| `bot/test/e2e/mine-memory.test.ts` (bds-dig) | ore seen in run 1 mined by a new CLI process from memory ("Ore memory across restarts"); env `DIG_BDS_HOST` / `DIG_BDS_PORT` / `DIG_BDS_CONTAINER`, `MINE_VERBOSE=1` (the CLI's output) |
| `bot/test/unit/skills/branch.test.ts` | the Y table, layout geometry, BranchRun on a fake voxel world (staircase, tunnel, branches, turns at water / gaps / gravel, stop rules, the ore left to the miner, torches, the hole walk), `branchMore` (announce, end line, return) |
| `bot/test/e2e/explore-mine.test.ts` (bds-explore) | `!mine iron_ore 3` with no iron known: staircase to y 16, branches, 3 iron picked up, back on the surface within 10 min, no liquid next to any opened cell (truth); env `EXPLORE_BDS_*` (docs/explore.md) |
| `bot/test/unit/skills/mine-tunnel.test.ts` | fixture worlds: tunnel geometry (horizontal, staircase down / up, spiral, another ore in the line), every dig rule, every shaft rule (liquid / dripstone / cave / unknown below, gravity over the top, world floor), staircase vs shaft, the climb-back plan, runTunnel's re-check, clearStep's defer, the vein fill, the sweep |
| `bot/test/unit/skills/mine-v3.test.ts` | the MineTask loop: probe then walk / tunnel, a long detour tunnels, a blocked tunnel skips at once with the reason, `mineDirect` off, shaft + pillar back, shaft + staircase back, lava under the ore, veins as one group (status, one collect, quota), several kinds nearest first, `ores`, `!mine` / `!get` forms, the NL steps |
| `bot/test/e2e/mine-tunnel.test.ts` (bds-dig) | ore 4 under the floor (staircase, back on the floor), 8 into a wall (iron and netherite pickaxe), 6 up in a hill, 10 straight down (shaft, pillar back), lava / dripstone under the ore, stone bricks in the line, water / lava by the line (no liquid next to an opened cell, truth), the cheap unreachable verdict; `MINE_BEFORE=1` runs it without assertions |
| `bot/test/e2e/mine-vein.test.ts` (bds-dig) | a 7-block diamond vein (one group, 7 diamonds, truth), logs spawned 5 blocks away picked up by the gather job, `!mine iron_ore 4 coal_ore 6 diamond_ore 2` against three single jobs (walked distance) |
| `bot/test/unit/skills/mine-baritone.test.ts` | `coalesce` (the three goal shapes, the asked block above / below, `forceInternalMining`), the goals in the planner (done set, heuristic, blacklist key), `prune` (loaded, still ore, protected, built, beside lava, gravity above, bedrock, the shaft hazard below, Y limits, blacklist, nearest N by estimate, dropped items), the loop in mode baritone (buried ore with `mineSeenOnly` off / not with on, the real planner digging to it, ore dug by the walk, another ore dug on the way, quotas, `blacklistClosestOnFailure` with and without segments, the rescan interval and re-plan, the rules at prune time, no pickaxe, the setting), mine until n in both modes (explore -> ore learnt -> mined -> explore again -> done), a pause during a sweep keeps the job |
| `bot/test/unit/skills/nav-goals.test.ts`, `nav-worker.test.ts` | `twoBlocks` / `threeBlocks` done sets, heuristic and key; 20 mine-shaped composite queries (buried members with `mineSeenOnly` off, exposed with it on) plan identically in the worker (status, cost, expansions, length, break set, member) |
| `bot/test/e2e/mine-baritone.test.ts` (bds-bari) | the stone block of decision 0043 "Measured: MineProcess" in both modes x both `mineSeenOnly`, 3 runs each, then mode baritone against v3 on ores and seconds per ore (within 10 %); env `BARI_BDS_*`, `MINE_BARI_RUNS` (3) |
| `bot/test/e2e/mine-rock.test.ts` (bds-explore) | `!mine iron_ore 4` from a cave with the iron 5 to 10 blocks into the rock (start chosen with truth:find): done within 5 min, 4 raw iron (truth), no liquid next to an opened cell |
| `bot/test/unit/skills/quarry.test.ts` | here / tunnel boxes, layer order, the size limits (512 across, the world deep), the parts of a wide layer (tiles, their order, a whole job in parts, a job going on from its checkpoint), the argument forms, the staircase (perimeter order, spiral clearance, 1-wide box), whole jobs on the builder's fake world: the box empty but the treads, water (the water and its neighbours stay, the columns under them stop), built blocks and gravel over the box, stop, pause + resume far away (re-plan, walk back), no pickaxe, the tunnel (lane, floor fill, torches, blocked by water); 1x1 / 1-wide refusals, the stair head, the site (64 blocks, loaded, players), treads walkable after a 4x4 and a 2x2 spiral job, a cave in a tread and water beside a cell over a tread (`no way out`, the bot out), supports kept (planks, a torch on top, a wall torch beside, a torch in the box), a player at plan and dig time, the walk to the stair head and the kept cells, the dig-time feet floor, the collect filter, a 1x2 tunnel's torch; wayOut with a player / the bot on a cell over a tread and a blocked stair head, an open stair head first, inventory full in the pit bottom with a cell left over a tread and walks that dig nothing (the bot gets out, digging it), `surface()` before the stash walk, no pickaxe mid-job (out first) |
| `bot/test/e2e/quarry.test.ts` (bds-dig) | `!quarry here 8 8 4 east` on a stone platform (blocksdiff: air but the 3 treads, back up, the cobblestone carried, `!quarry status`), `!tunnel east 20` (3x3, 2 torches, the floor kept), a quarry with a water source in the top layer (exact blocksdiff of what stays), water outside the far wall (the cell beside it and under it stay, the treads walkable, the bot out), a plank wall with a wall torch + a door + a torch on the box (all survive with their supports), a 2x2x6 spiral, `!stop` mid-quarry (nothing dug afterwards); env `QUARRY_BDS_HOST` / `QUARRY_BDS_PORT` / `QUARRY_BDS_CONTAINER` (127.0.0.1, 19148, bds-dig), `QUARRY_VERBOSE=1` |

### Running the suites

The e2e suites of mining v3 run on bds-dig (`DIG_BDS_*`,
`farm-truth.ts connectFarmBot(prefix, { target, container })`) and bds-explore (`EXPLORE_BDS_*`); `mine-cave` runs on bds-dig too with `FARM_BDS_PORT=19148
FARM_BDS_CONTAINER=bds-dig`. `MINE_MODE=v3` / `baritone` runs `mine-cave`, `mine-tunnel`, `mine-vein`, `mine-memory`,
`mine-rock` and `explore-mine` in that mode (unset: the createMinerFor suites run v3, the CLI suites the setting's
default); in mode baritone the createMinerFor suites attach the planner worker and v3's own tunnel-plan assertions are
skipped.

```sh
node scripts/bds.mjs --profile farm up      # bds-farm, udp/19186
node scripts/bds.mjs --profile farm pack    # truth pack (truth:field / truth:crops are in it)
cd bot
BDS_E2E=1 pnpm exec vitest run --project e2e mine-     # about 65 s
```

Env: `FARM_BDS_HOST` (127.0.0.1), `FARM_BDS_PORT` (19186), `FARM_BDS_CONTAINER` (bds-farm), `FARM_VERBOSE=1` (skill
logs). Every run builds in its own random 64-block cell from x, z = 6144 (`FarmArea`), uses run-unique truth ids, and
clears the area at the end.
