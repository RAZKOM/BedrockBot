# 0006: Wood skills: serialisation by pre-emption, re-path instead of pillar-up, predicted stack moves

Date: 2026-10-29. Status: accepted (PLAN.md tasks 4.3 to 4.6). Server: BDS 1.26.60.6 (`bds-wood`,
flat world, truth pack). Details and numbers: [../wood.md](../wood.md).

## Decisions

1. **Skills are serialised by pre-emption, not by a queue.** Every public `BotSkills` call cancels
   the skill that is running and starts at once. The navigator, the digger and the look controller
   all finish their promise synchronously inside `cancel()`, so the old skill has released yaw/pitch
   before the new one sets them. A queue would make `goto` start asynchronously (callers and the
   nav tests check `nav.busy` right after the call) and would let a stale goto run after the task
   has moved on; the existing behaviour "a new goto interrupts the old one" is kept and extended to
   dig, lookAt, collect, fellTree and the chest calls. Compound skills (collect, fellTree) call the
   navigator and the digger directly, one at a time, and stop when a cancel epoch changes.

2. **Re-path, no pillar-up.** On the flat test world every log of a tree up to 7 logs is in reach
   from a cell next to the trunk (feet + 6 is 4.40 from the eye; feet + 7 is 5.40, beyond
   `DEFAULT_REACH` 5), and the test trees are 4 to 6. Pillar-up needs block placement under the
   feet while jumping (an `item_use` click on the block below, predicted by the movement model),
   which is new physics and protocol work without a test that needs it. The feller instead walks to
   the best standable cell that reaches the next log (also cells on higher ground), and reports logs
   no cell reaches in `left`. Revisit for real terrain with tall trees (jungle, dark oak, spruce).

3. **Stack moves are predicted and reconciled, one request at a time.** BDS answers an
   `item_stack_request` with an `item_stack_response` (counts and new stack ids), not with
   `inventory_slot` for the player inventory, so the model applies each `place` at once and takes
   counts and stack ids from the response; an error or a 3 s silence rolls it back. Moves are sent
   and awaited one by one (a deposit of a full inventory is at most 36 round trips of about one tick
   each): batching several actions into one request would save little and makes a partial failure
   hard to attribute.

4. **Only logs count and only logs are dug.** The target counts logs of any kind in the chest;
   saplings and other drops are collected (they lie where the logs fall) but neither counted nor
   deposited. The feller refuses any non-log block unless `allowDig` (`--allow-dig`) names it, so a
   wrong tree detection cannot dig into a house.

5. **Death handling is borrowed, not owned.** GatherWood uses Track I's `RespawnController`
   (`ctx.respawn()`): its `death` event pauses the task (skills cancelled), its after-respawn hook
   resumes it from find-tree. The task does not walk back to the death point; the spawn point is
   expected near the forest.

## Measured

BDS 1.26.60.6 (container `bds-wood`, udp/19150, RakNet, offline, flat world, peaceful, survival,
`server-authoritative-block-breaking` on, pick-range scalar 1.5, TICK_DISTANCE 10), bedrock-protocol `c9e1fbf2` /
minecraft-data 3.117.0 + the 1.26.60 patch. Bare hands throughout (no axe: 60 ticks per oak log), so the times are an
upper bound; an axe would cut the digging time by 2x (wooden) to 7.5x (diamond). The rules: docs/dev/wood.md.

**`wood-gather`** (the CLI, `--target-logs 64`, 24 trees / 115..126 logs, chest in the middle):

| Run | Time to 64 logs in the chest | logs/h (to 64) | Deposited at the end | Trees | Trips | Corrections | Deaths | Failures |
|---|---|---|---|---|---|---|---|---|
| first full run | 304.6 s | 756 | 67 | 14 | 1 | 1 | 0 | 0 |
| suite run A1 | 288.7 s | 798 | 67 | 13 | 1 | 1 | 0 | 0 |
| suite run A2 | 267.9 s | 860 | 65 | 13 | 1 | 0 | 0 | 0 |
| final run 1 | 268.3 s | 859 | 67 | 14 | 1 | 0 | 0 | 0 |
| final run 2 | 336.4 s | 685 | 68 | 14 | 1 | 1 | 0 | 0 |

All well under the 15 min limit (worst 5.6 min); the CLI exited 0 every time. Logs/h as the task reports it over its
whole run: 738 to 915. One trip each time: the bot carries all the logs (64 fit in one slot) and deposits once. A short
run (`WOOD_GATHER_TARGET=16`): 65.9 s. The truth check after each run found no tree that lost its base log but kept
logs above it.

**`wood-fell`** (5 oak trees, 24 logs): 24/24 logs broken in 89 to 120 s every run, 0 corrections while felling (1
correction per test, at the teleport into the area), 0 dig failures, one re-path per tree (walking to it; a tree next to
the previous one needed none), no log left from base to base + 5 (truth:find). The first two full-suite runs failed the
collect count by one (23 of 24 logs in the inventory: the grace period, docs/dev/wood.md "Collect"); after the fix 5 of
5 runs had inventory = truth:inv = logs broken = 24.

**`wood-chest`**: open in 200 to 231 ms (two of them are the look ticks), one `item_stack_request` per stack, 0 errors,
10/10 logs in the chest per truth:container, from the hotbar and from main-inventory slots (onto the existing stack),
every run.

**`wood-death`** (target 15): killed while carrying 3 to 6 logs, respawned 2.1 s later next to the chest, resumed 0.5 s
after that, done in 76 to 92 s with 15 to 17 logs deposited; in two of four runs the logs dropped at the death were
picked up again by a later collect.

## Addendum (2026-12-03): wood at a player's pace

`!get oak_log 64` on the wood bench spent 44 % of its time on pickups: the logs were dug from the farthest
cell in reach, so their drops lay at the trunk's foot for a walk after the tree, and a sapling or stick resting on the
leaves was searched for twice in every collect and sweep near it (each search ends `unreachable`), tree after tree.
Point 2 gains a first walk; the collect skill gives up sooner.

6. **The fell starts beside the foot** (`footSpots`): a cell beside a bottom trunk column, so every log's drop, which
   falls down the emptied column, lands in the body's pickup box and is picked up as it lands, as a player's is. At
   most 2 walks, each the re-path's (a short way only); no cell reached: felled from where the body stands, as
   before; a short oak whose lowest leaves ring its trunk at head height has no such cell and is felled from outside
   the ring, as before (digging into the ring first was tried: one leaf did not open it). At the end of a fell from
   the ground a log drop resting on the leaves gets the leaf under it dug, as on the pillar: point 4 gains this leaf
   dig, never in the protected area. The rest of the feller is unchanged: bottom up, the re-path, the pillar, the
   safety rules.
7. **An item no way reaches is given up at the first answer** (`collectItems`): the second approach was the same
   search 10 ticks later and never found a way. A caller may keep the items it gave up on with where they lay
   (`CollectOptions.missed`): its later calls skip one still lying there and walk to one that moved (the leaves under
   it decayed). The gather keeps one for its run; every other caller keeps none, so each of its calls searches once.

Kept: saplings, sticks and apples are still picked up where a walk reaches them; the counts and the end line come
from the server's answers as before. Measured: docs/benchmarks.md "The fixes, before and after" point 4 (the wood
job's median 145.9 -> 113.5 s, 1 579 -> 2 062 logs an hour, pickups 340 -> 171 s over 5 runs).
