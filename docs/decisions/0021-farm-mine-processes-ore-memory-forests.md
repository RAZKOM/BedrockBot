# 0021: Farming and mining as processes, persisted ore memory, remembered forests, plantings that do not race pickups

Date: 2026-10-29. Status: accepted (PLAN.md Phase 7 wave 7, Track Z: integration debt from wave 6).
Servers: BDS 1.26.60.6 (`bds-core` normal difficulty, `bds-farm`, `bds-dig`, `bds-cache` seed 7).
Details and numbers: [../farming.md](../farming.md), [../mining.md](../mining.md),
[../world-cache.md](../world-cache.md).

## Context

Wave 6 left five open items: `!farm` and `!mine` ran beside the process manager (guard, flee and
night could not pre-empt them, `!pause` / `!stop` / `!status` did not know them) and created their
own Hotbar and Containers (two Containers on one connection: each logged `item_stack_response ...
unknown slot` for the other's requests, seen on the Realm); the ore memory lived in RAM only; the
gather task did not walk to forests it had seen before; PlaceSkill got `rejected` right after a
harvest (the farmer retried). During the wave the owner added two requests: skip unreachable ores
after one plan (the Realm spent minutes on a dozen ores behind water, 3 x about 3 s each) and make
the seen-face rule an option (`mineSeenOnly`, default off).

## Decisions

1. **`!farm` and `!mine` are user processes** (`tasks/process/farm.ts`, `mine.ts`), built like
   `GatherProcess`: pre-emption = `FarmTask.pause()` / `MineTask.pause()` (the running skill is
   cancelled, the loop holds, counters stay, an interrupted dig is not a failure), resumption =
   `resume()` (a fresh scan). The farm runs until stopped, survives a death and reports `idle()` while
   it waits for crops (the keepalive nudge may run); mining ends by itself and does not survive a
   death. The two exclude each other (each stops the other's process); other commands stack as
   usual. `!status`, `!pause`, `!resume`, `!stop` need nothing new.

2. **One Hotbar and one Containers per bot.** The afk task's registration line passes the PvE Hotbar
   and the task's Containers (already attached to the skills) into `registerFarmCommands`; it only
   creates its own when none are given (tests). The settings getters (`useBoneMeal`,
   `mineTunnelLen`, `mineSeenOnly`) come from the same line.

3. **The cause of the `rejected` plantings is a pickup race, and the farmer avoids it.** Packet
   traces (10 of 10 rejections in a 9 x 9 cycle): the click carries the held seed stack (count and
   stack id); the server merges a picked-up seed drop into that stack in the tick before it reads the
   click, finds a different stack, and refuses: `update_block` with the old block, then a full
   inventory resync. The client's model was up to date when the click was built (the pickup is
   decided on the server, 1 to 2 ticks later). So the fix is in the farmer: harvest everything in
   reach first, then plant (the drops near the body are picked up meanwhile), and wait at most 16
   ticks before a planting while a fresh drop of that seed lies within 2 blocks. PlaceSkill also
   re-checks the slot and the selection right before the click (re-selecting when the stack moved),
   which removes the other, model-side stale-item cases. Measured: 0 rejected over 2 cycles (162
   plantings) in each of 3 runs, cycle times about unchanged (72 to 76 s against 66 to 75 s before).

4. **Ore memory persists as a flag on the world cache's marks.** Bit 1 of a mark's flags byte
   (`seen`) in the region record; old readers ignore it (they read bit 0), so the record version
   stays 1. Every record the OreMemory makes flags the mark (`WorldCache.markSeen`); a column that
   loads again takes the flags of its remembered record (`decodeSeenMarks`: inflate and read only the
   marks, no summary built); `seenMarks(origin, r)` brings them back (`OreMemory.recall`, every scan,
   96 blocks). A mark disappears with its block, so a mined or changed ore forgets itself. A cheap
   passive scan over the marks of the loaded columns (every 100 ticks, 24 blocks, only with a cache)
   records ores the bot merely walks past.

5. **`mineSeenOnly` (default off) decides the candidate set, nothing else.** Off: every known
   matching block (buried ones in loaded chunks, marks of the cache), nearest first, tunnelling to it
   under the same rules (tunnel cap, `next_to_liquid`, never the block under the feet). On: wave 6's
   legit rule. Seen ores are persisted either way.

6. **An unreachable ore costs one plan.** A plan that does not leave the start node (`none`, or the
   navigator's "no progress possible": a partial plan of one node) or a goto that never got a segment
   going marks the ore unreachable for the session and puts it on Track R's blacklist (all its
   failures at once). The nearest 3 candidates are ranked by a bounded probe plan (6 000 nodes /
   40 ms); a candidate whose probe was cut short without progress is only taken when none of the
   others leads anywhere (the full plan then decides).

7. **Gather walks to remembered forests through the finder, not the navigator.** `find.ts` groups
   logs (loaded and cached, Track R's blacklisted ones left out) into clusters (`findLogClusters`);
   when find-tree finds nothing within its radius, `GatherWoodTask` walks to the nearest cluster with
   an `any` goal (near its 8 nearest logs, r = 4) and searches from there. A cluster that yields no
   tree, or cannot be reached, has its logs blacklisted (the blacklist's failure count at once).

## Consequences

- `registerFarmCommands` takes `processes`, `hotbar`, `containers`, `gather` and the settings
  getters; the registry line (Track U's, now Track Z's) passes them. Without `processes` it behaves as
  in wave 6 (the mine-cave stop test uses that path).
- `WorldCacheStats` has `seenCarried` / `seenCarryMs`; loading a known column decodes its record's
  marks once (measured 0.021 ms per chunk over 2 013 natural-terrain records).
- The gather forest walk only knows trees `findTrees` can verify on arrival (soil under the trunk);
  logs outside a vertical window (24 below, 48 above the bot) are not forests.
- The legit rule is no longer the default: on the Realm `!mine` tunnels to buried ore unless
  `!set mineSeenOnly on`.
- Open: the farm's waiting state still holds the user-process slot (a later `!goto` stacks on top);
  a crop dug at the moment of a pre-emption may still break server-side (counted as planted, not
  harvested, once); the passive ore scan needs the world cache (no cache: only `!mine`'s own scan).

## Measured: ore memory and unreachable ores

`mine-memory` (bds-dig, BDS 1.26.60.6): run 1 (in process, cache in the CLI layout) recorded the 4 exposed ores of a
small cave in 1.9 to 2.5 ms and flagged 4 marks; after the restart a new CLI process (`--set mineSeenOnly=on`) 48
blocks away (beyond the 32-block scan) got `!mine coal_ore 4`: the first target was
`coal_ore ... (cache, 46.0 blocks; 4 seen, 4 remembered)`, all 4 remembered ores were mined 24.7 to 28.6 s after the command (4 coal, truth), the 4
control ores built 48 blocks the other way before the bot joined (never seen) were never touched.

`mine-cave` (bds-farm): two ores floating 7 blocks over the bot and one on the ground 10 blocks away: the ground ore
first, both floating ones skipped as unreachable with 1 failed goto each (the first walks under them), the whole run
12.9 s, 9 probe plans in 92 to 101 ms in total. Before, each would have cost 3 failed gotos. The other cave rows are in
decision 0016 "Measured: mining".

## Measured: plantings that do not race pickups

A packet trace of the real farmer on a 9 x 9 field (a temporary probe in `farm-process.test.ts`: every `update_block`,
inventory packet and click with ticks) showed the same pattern for 10 of 10 rejections:

```
129 -> click 6816,6431 slot 0 held 16#923 model 16#923      (seed stack: count 16, stack id 923)
129 <- inventory_transaction slot 0: 16 -> 17 #925          (a seed drop picked up into that stack)
131 <- update_block 6816,6431 air  (x2)                     (the click refused: the old block)
131 <- inventory_content (inventory, armor, ui, offhand)    (full resync)
```

Harvest drops are picked up about 10 ticks after they spawn.

| Measure (`farm-field`, bds-farm) | Before (the first farmer) | After |
|---|---|---|
| `rejected` plantings over cycles 1 + 2 (162 plantings) | 22 log lines (`place ... rejected`), 8 retries in cycle 1 (4 to 8 a cycle) | **0** in each of 3 runs (no `rejected` log line, `plantRejected` 0, `plant retries 0`) |
| cycle 1 / cycle 2 | 74.5 s / 65.6 s | 71.6 / 75.6 s, gate run A 72.3 / 75.9 s, gate run B 75.9 / 77.2 s |
| ticks waited for pickups | - | 0 (the harvest-first order already lets them settle) |

A first version that waited for any drop within 2.5 blocks (old ones that lie out of the server's pickup range
included) also gave 0 rejections but cost 113.9 s / 135.4 s per cycle; only fresh drops count. One run with the
harvest-first order left a wheat and a seed drop in a corner of the field: the final collect looked for drops in a
square but collected in a circle of the same radius (6 round the centre; a 9 x 9 field's corner drop lies up to 6.4
away), so it now uses the square's circumradius.

## Measured: the farm as a process

`farm-process` (bds-core, normal difficulty): 5 x 5 mature wheat, the bot in the middle, guard on, `!farm 3`, a zombie
summoned 7 blocks away after 4 harvests.

| Measure | Result |
|---|---|
| guard takes control from the farm | `fighting zombie` 61 to 109 ms after the summon; stack `guard:active farm:paused`, `FarmTask.state` `paused` |
| zombie dead / farm resumed | 3.4 to 4.4 s / 6.7 to 7.3 s after the summon (the fight's drop pickup first) |
| field done | 28 to 35 s after `!farm`: 25 farmland, 25 wheat (truth); 0 rejected plantings |
| `!pause` / `!resume` / `!stop` | `paused: farming (25 harvested) ...`, the farmer `paused`; `resumed: farming ...`; `stopped (was farm ...)`, stack empty |

A crop being dug when the guard takes control may still break on the server (one run: 24 harvested, 25 planted, the
field complete).

## Measured: remembered forests

`cache-gather` on bds-cache (seed 7; the rules: docs/world-cache.md "Remembered forests", "Seen marks"):

- Seed 7 has trees almost everywhere (nearest natural log from 41 random starts: 3 to 71 blocks, median 7), so the
  suite plants its forest 100 blocks away or closer (at least 52, beyond the 48-block search) when natural logs are
  nearer, keeping it the nearest cluster.
- Run with the forest 68 blocks away: after the restart the CLI's `!gather 8` logged `no tree within 48 blocks;
  walking to a forest of 25 logs (0 remembered) at -1773 65 -1778, 65 blocks away`, arrived, felled 2 trees and was
  done with 10 logs 54.5 s after the command (truth:inv), 5.3 blocks from the forest. At 52 to 100 blocks the forest
  is still in the loaded view distance of 10 chunks: `remembered` counts the cache's marks of unloaded columns and is
  0 here; unit tests cover cached ones.
- Two earlier runs found the planted trees on stone / sand ground: `findTrees` needs soil under a trunk, so the walk
  ended with `no tree found there` and the cluster was blacklisted (the suite now sets grass under each trunk).
- The first e2e run on seed 7 walked to log clusters at y -10 to -14 under a y 64 start, an underground structure,
  and found them unreachable one after the other: hence the window of 24 below to 48 above the bot.
- `decodeSeenMarks` over the stored records of a natural-terrain run (bds-cache, cache-gather: 2 013 chunks) costs
  0.021 ms per chunk, so a login of 369 columns pays under 10 ms for the carry.

## Addendum (2026-12-09): a log house is no forest (Track RF7)

On the live world a remembered forest's centre lay inside a log house, and the gather walked there. Decided: a
remembered forest with a built block at its centre, or with at least half of 4 or more loaded logs beside built blocks,
is blacklisted (`builtForest`), and a walk to a forest goes to the log nearest its mean (`forestAnchor`). Every tree
that lost a log counts once in `treesFelled`, also one cut short and finished later. Measured: unit rf7.test.ts (3
cases, fail on the base source). Details in [../dev/wood.md](../dev/wood.md) "Not trees" and "GatherWood".
