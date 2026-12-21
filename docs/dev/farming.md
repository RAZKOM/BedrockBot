# Farming: how it works

This guide covers `!farm` (`bot/src/skills/farm`): the crops and their packets, trampling, the field and its route,
the greedy loop, seeds and deposits, and the starter farm of `!farm new` with its water, seeds and the farm chore.
What to type and what the bot says is in the user guide, [../farming.md](../farming.md). The decisions it rests on:
[0016](../decisions/0016-farming-and-mining.md) (the farmer, trampling by where it stands),
[0021](../decisions/0021-farm-mine-processes-ore-memory-forests.md) (the process, plantings that do not race pickups),
[0102](../decisions/0102-starter-farm.md) (the starter farm, the farm chore and bread),
[0105](../decisions/0105-starter-farm-water-seeds.md) (water and seeds for the plot) and
[0142](../decisions/0142-farm-field-and-route.md) (the field and its route). The loop is the sibling of GatherWoodTask
([wood.md](wood.md)); placing is in [../interaction.md](../interaction.md), digging in [../digging.md](../digging.md).
The measurements are in those decisions.

## The API

```ts
import { createFarmer } from './skills/farm/index.ts';
const { farm } = createFarmer({ skills, world, loop, source: conn, hotbar, containers }, { useBoneMeal: () => settings.useBoneMeal });
void farm.start({ center: { x: 10.5, y: -60, z: 3.5 }, radius: 8 });   // runs until farm.stop()
farm.state;   // scan | walk | harvest | bonemeal | plant | collect | to_chest | deposit | waiting | full | stopped | failed
farm.stats;   // harvested, planted, boneMealUsed, boneMealGrown, trips, deposited, trampleRoutesRefused, harvestTicks, plantTicks ...
```

`!farm [radius] [wait]` takes a radius 1..64 (`MAX_FARM_RADIUS`; was 32; 64 is four chunks, still loaded and ticked
around the bot), default 8 (`DEFAULT_FARM_RADIUS`). It farms the farmland around where the bot stands and follows the
field as it walks (`farming r=8 around 10 -60 3, following the field`); `!farm 8 wait` keeps the field within the
radius of the start, re-scanned every minute until stopped. `!farm` stops a running `!mine` (they exclude each other).

## Files

| File | What |
|---|---|
| `bot/src/skills/farm/crops.ts` | `CROPS` (block, seed, produce, mature stage), `growthOf`, `isMature`, `fieldCell`, `scanField` (pure) |
| `bot/src/skills/farm/farmer.ts` | `FarmTask` (the loop; the route runner, `depositPlan`, the take-back, `foundLine`, `endLine`), `workInReach`, `routeTramples`, `floorOf`, `eyeAt` |
| `bot/src/world/cache/farmland.ts` | Track RF45: `FarmlandMemory` (the farmland record and the chests with no way, `farm.json`; `WorldCache.farm`) |
| `bot/src/skills/farm/route.ts` | the field (`floodField`) and its route (`planRoute`), pure |
| `bot/src/skills/farm/extra.ts` | the other crops (Track FD1): `EXTRA_CROPS`, `extraKindOf`, `fruitOnStem`, `cocoaLog`, `extraWorkAt`, `scanExtra` (pure), `ExtraCrops` (the pass `FarmTask` runs when the field is done) |
| `bot/src/skills/farm/click.ts` | `ItemClicker.useOn(p, item)`: an item used on a block (bone meal), resolved on the block's update |
| `bot/src/skills/farm/index.ts` | `createFarmer`, `createMiner` (wiring onto BotSkills / World / InputLoop / Hotbar / Containers) |
| `bot/src/tasks/process/farm.ts` | `FarmProcess` |
| `bot/src/chat/commands-farm.ts` | `!farm`, `!mine`; `registerFarmCommands` (called from tasks/registry.ts); `farmerOf`, the `!farm new` hook |
| `bot/src/skills/farm/plot.ts` | the starter plot's site (`findPlotSite`, `checkSite`), `ownBase`, `onRim`, `TILLABLE` (pure) |
| `bot/src/skills/farm/setup.ts` | `FarmPlotJob` (seeds, water, clear, till, plant, fence), `fenceItems`, `hoeCarried`, `breakForSeeds`, `mixedFence` |
| `bot/src/skills/farm/water.ts` | surface water for the plot (`surfaceSource`, `openAbove`), pools (`poolsOf`, `waterPools`), the search legs (`searchLegs`) (pure) |
| `bot/src/tasks/process/farm-new.ts` | `FarmNewProcess` (`farmnew`), `FarmChore` (`farmchore`, `farmFood`) |
| `bot/src/chat/commands-farm-new.ts` | `!farm new [n]`, the site and own-base checks, the hoe and fence obtain steps, bread, `fieldCount`, `plotSizeAt` |
| `packs/truth/src/farm.ts` | `truth:field`, `truth:crops` |
| `docker/compose.farm.yml` | `bds-farm` |

## Crops

Block states on BDS 1.26.60:

| Crop block | Seed item (planted) | Produce | States | Mature | Drops seen (one crop each) |
|---|---|---|---|---|---|
| `wheat` | `wheat_seeds` | `wheat` | `growth` 0..7 | 7 | 1 wheat + 0..3 seeds |
| `carrots` | `carrot` | `carrot` | `growth` 0..7 | 7 | 2 carrots (probe) |
| `potatoes` | `potato` | `potato` | `growth` 0..7 | 7 | 3 potatoes (probe) |
| `beetroot` | `beetroot_seeds` | `beetroot` | `growth` 0..7 | 7 | 1 beetroot + 2 seeds (probe) |

Farmland is `farmland` (`moisturized_amount` 0..7; collision top 0.9375, so the planner stands on it as a partial floor
in its own cell). Crops have no collision box and hardness 0.

### Other crops

`extra.ts` (Track FD1) finds and works the crops that are not farmland crops. `FarmTask.extraPass` runs it when the
field has no work left (the drops swept, before the seed take-back), the same radius round the field's scan centres;
`only` (`!farm 16 melon`, the `!get` routes) skips the field's work. A work item is walked to with `getToBlock`
(reach 4.3, `digWay` off, `avoidFarmlandDrops`), worked with everything else in reach from that stand, then the drops
of the crop's items are collected within 6 blocks and a pod or wart planted back.

| Kind | Block (states) | Ripe | Work | Item |
|---|---|---|---|---|
| melon, pumpkin | `melon_block` / `pumpkin` beside `melon_stem` / `pumpkin_stem` (`growth` 0..7, `facing_direction`) | a stem of its kind beside it that points at it (`facing_direction` 2..5 = -z, +z, -x, +x), or a grown stem (7) pointing nowhere | dig the fruit | `melon_slice` (3..7), `pumpkin` |
| sugar cane | `reeds` (`age` 0..15, the block's own timer) | the bottom block of a column 2 tall or more | dig the second block: the rest above pops | `sugar_cane` |
| sweet berries | `sweet_berry_bush` (`growth` 0..7) | `growth` 3 and up | an empty-hand use (`ItemClicker.useOn(p, null, { avoid: ['bone_meal'] })`): the bush drops to 1 | `sweet_berries` |
| cocoa | `cocoa` (`age` 0..2, `direction` 0..3) on a jungle log | `age` 2 | dig, then place `cocoa_beans` on the log's face (the log beside the pod; two logs: by `direction`) | `cocoa_beans` |
| nether wart | `nether_wart` (`age` 0..3) on `soul_sand` | `age` 3 | dig, place `nether_wart` on the soul sand | `nether_wart` |

Measured on BDS 1.26.60 (test/e2e/fd1-crops-fish.test.ts `FD1_CASE=crops`): a stem that grew its fruit at +z reads
`facing_direction` 3, at -z 2; a pod's `direction` 1, 2 and 3 sit at +x, +z and -x of their log (so 0 at -z), and a
bean placed on a log face gets that direction from the server. A garden of 3 melons, 1 pumpkin, 3 cane columns, 3
ripe bushes, 3 pods and 2 warts beside 8 ripe wheat took one `!farm 12` of 52 s: every fruit broken and its stem left,
the cane cut to 1 block, the bushes back to growth 1, the pods and warts planted again (11 melon slices, 6 cane, 7
berries, and 6 beans and 3 wart left over after the planting).

A fruit with no stem of its kind pointing at it is a build, never broken. The bush is a danger cell for the planner
(`terrain/classify.ts`), so no walk stands in or crosses one. Each item gets `EXTRA_TRIES` (2) tries; the counts go to
`FarmStats.harvestedByCrop` (the end line's by-crop list) and `ExtraCrops.stats` (items picked up, planted again).

### The chest near the field

A chest that answers `container_full` is dropped once it took what it could (`dropChest(chest, 'full', halves)`),
with the other half of a double chest (`chestNeighbours`, 54 slots), and said: `farm: inventory full, stored 64
carrot in the chest at x y z; it is full now (2 241 carrot still carried)` (before Track RF43 it said `(keeping 903
carrot to plant)` for what the full chest left). A chest dropped for any reason (full, no way, did not open, took
nothing) is no deposit failure: the next deposit goes to the next chest at once (`depositRound` 'next'), then to the
trip home; the run stops only when no chest is left and there is no home, and then names each chest and why
(`farm: stopped: no chest near the field takes the harvest: the chests at a, b are full; the chest at c: no way to it`,
`chestsWhy`). On the Realm (check 40) the field's double chest was full: on the old rule its first deposit took a
stack (no failure), the next took nothing (failure 1), its other half nothing (2), a chest in a house had no way (3),
and the run stopped `I can't find a way of 93 blocks or less to the chest at ...` with a home set to unload at.

The farm's own chest trip follows the unload rules (`keepRules` from the settings): the stacks `heldBack` keeps for an
unload (`foodReserve` food, the `seedReserve` of each replant item, milk, the rocket materials) are never stored, and
with `autoUnload` off the end of a run stores nothing (`stashSurplus` is the only store that is not a full
inventory). A `FarmTask` without rules (the unit tests, `!farm new`'s own runs) stores as before.

A chest dropped for `no way to it` is kept in the farmland record (Track RF45, `refuseChest`, `CHEST_REFUSED_MS` 24 h):
the runs in that time pass it over (`findChest`), said once a run in the log (`farm: not the chest at x y z (no way to
it on an earlier run; tried again in 24 h)`). A deposit that stores clears the drop's error (`goto chest: ...`,
`open chest: ...`) from the run's `lastError`, so it no longer shows in the end detail. On a Realm (check 42) every run
walked toward the same walled-in chest, dropped it and named it at the end. A chest that did not open is tried again
by the next run as before.

**The chest by its walk** (Track RF55, `findChest`, `byWalk`, `storedNear`, `CHEST_WEIGH_MS` 1000). Realm check 51: a
mid-run trip from a stand at the field's top chose a chest 21 blocks off in a line, a 115-block walk (28 s) round the
field's wall, while two other chests were nearer by their walks. With a planner, the candidates (the nearest
`CHEST_CHOICES` round the centre and round the body, and `storedNear`: the chests the run stored in within
`FIELD_CHEST_NEAR` of the field that are not dropped, refused or remembered full) are sorted by the straight line and
planned in that order, each within the bound `walkToChest` would walk it with (`nearBlockBound` +
`FARM_WAY_LONG`), until `CHEST_WEIGH_MS` has passed (one is always planned); the shortest walk wins, ties by the
line. A double chest's other half is not planned again. With no short way to any, the nearest in a line goes to
`walkToChest` as before (its drop-downs onto a lower terrace, its refusal and the 24 h record): a chest with no short
way is passed over only while another has one, and is not recorded as refused (the weighing knows no drop-down). The
log: `farm: chests by walk from x y z: x y z 10 off, a walk of 30; x y z 11 off, a walk of 10; ... (6 ms)`. The home
unload's chests lie within the home area, are path-probed by `!chests scan` and the chore (`MAX_READS` by path), and
are planned from the records' room: the same fault was not seen there and it is unchanged. On bds-home (rf55.test.ts
`chest`: a yard round the nearer chest with its gate on the far side): the yard's chest 9 off in a line and a walk of 30,
the open one 15 off and a walk of 14: the walk to the chest 14.2 blocks in 69 ticks, before 30.0 blocks in 128 ticks
(to the yard's chest); the weighing 4 ms.

A chest kept out of the choice (`refusedBefore`, `rememberedFull`) is said once a run for both halves of a double
chest (`skipSaid`: `farm: not the chest at x y z (nor its other half at x y z) (remembered full when read 3 h ago, no
room for carrot)`; before, one line for each half).

The checks hold per double chest (Track RF57, `chestOut`, `otherHalf`): the chest search, `storedNear` and the stash
chest pass over a chest when it or its other half is dropped this run (`badChests`), refused (`refusedBefore`) or,
for the deposit, remembered full. The other half is the one the chest's block entity names (`chestPairOf`, RF54's
pair: `pairx`, `pairz`), else the chest beside it (`chestNeighbours`). Before, a refusal recorded for one half left the
other in the choice: on the Realm (check 52) the half of a refused double chest was weighed by its walk and chosen.

A chest that is part of a machine (Track RF59, `machineOut`, skills/container/machine.ts `chestMachine`: SB2's
`cookerMachine` read at the chest and at its other half) is out of every choice: `chestOut` (the search, `storedNear`,
the deposit) and the stash chest's `why` (`part of a machine`), said once by `skipSaid`. The home unload plans over the
same rule (logistics.ts `storeRecords`, [home.md](home.md) "What goes where"). On the Realm (check 55) the end stash
chose the output chest of the owner's hopper smelter (the hopper beside it pointing in) and a mid-run deposit had put
121 carrots there.

A full chest is kept there too (Track RF54, Realm check 50: a mid-run trip walked 31 s to a field chest three runs had
found full, which the home memory never reads: it lies past `homeChestRadius`). `dropChest(chest, 'full', halves,
items)` refuses the chest and its other half with the names the deposit tried to store and the time (`RefusedChest.at`,
`items`, both in `farm.json`). `refusedBefore` passes over such a chest only for those items (one full of carrots is
still tried for potatoes) and not when the home memory's record of it (`FarmDeps.chests`, `memoryRecord`) was read
after the refusal with room for them (`chestHasRoom`: an unread record, a free slot, or room on a partial stack).
`findChest` also passes over a chest the home memory holds full with no room for what the run stores now
(`rememberedFull`; the end's stash already did, `stashChest('known')`). Each is said once a run: `farm: not the chest at
x y z (full when a run opened it 2 h ago, no room for carrot; skipped until it is read with room, or in 22 h)`, `farm:
not the chest at x y z (remembered full when read 3 h ago, no room for carrot)`. The home unload planned from the
records' `free` and `room` before (unloader.ts), so it never walked to a chest remembered full. Tests: rf54.test.ts
section 2 (the real FarmTask on a field with the planner: the second run never opens the chest the first found full;
read with room since, it is used; other items; the file).

## Packet facts

Verified on BDS:

- **Planting** is PlaceSkill's placement unchanged: `inventory_transaction` item_use / click_block on the **top face
  (1) of the farmland** with the seed in the selected slot as `held_item`
  (`skills.place(cropCell, { face: 'up', item: 'wheat_seeds' })`). The server answers 1 to 2 ticks after the click with `update_block` = the crop at `growth` 0 (3
  to 4 ticks from the call with the look); the truth pack sees `playerInteractWithBlock` (farmland, face Up, the seed)
  and `playerPlaceBlock` (the crop block). Same for carrot, potato, beetroot_seeds.
- **Bone meal** is the same click on the **crop** (face up) with `bone_meal` held. The server answers 2 ticks after the
  click with the crop's new `growth` (probe: 0 -> 4 -> 7, i.e. 2 to 5 stages per use, two uses from 0) and one bone
  meal less; `playerInteractWithBlock` (wheat, Up, bone_meal). On a mature crop the click does nothing the farmer
  needs. `ItemClicker` resolves on that `update_block` (`rejected` when the block came back unchanged).
- **Harvest** is a dig of the crop: hardness 0, 1 bot tick from the call to the `update_block` (any tool, the hand is
  chosen when no tool helps). An immature crop is never dug by the farmer.

Measured on a 9 x 9 field: harvest 1 tick median (0 to 2; table 0, hardness 0); planting 4 ticks median (3 to 4) from
the call (2 look ticks + 1 to 2 for the answer); about 0.9 s per crop for a full harvest-and-replant cycle, walking and
collecting included (decision 0016 "Measured: farming").

## Harvest and planting several a tick

One crop at a time cost about 6 ticks a harvest (`dig()`: the look, the break, the server's answer, then the 5-tick
break delay counted from it) and about 5 a planting (2 look ticks and the answer). A player does neither: a ripe crop
breaks at the first touch and a click plants. So the farmer sends the whole reach at once:

- **Harvest**: every crop read mature just now in reach from where the body stands goes to `Digger.breakMany`
  (`HARVEST_PER_TICK` 8 a tick; one crop alone is a plain `dig()`). Each break is the instant break of `dig()` (start,
  predict and stop in one input) with no look first and no break delay between two; the button is released with the
  next input. A crop the server put back (`restored`) is not counted and is tried again in a later pass, like a refused
  dig. The Digger sends only blocks that are instant with the held item (`not_instant` otherwise); an unripe crop is
  instant too, so it is the farmer that never lists one (each cell read again right before the batch).
- **Planting**: the cells to plant, grouped by seed, go to `PlaceSkill.placeMany` (decision 0128) with `face: 'up'`
  (the farmland's top only, never a wall beside the cell), `PLANT_PER_TICK` 8 clicks a tick. Before each batch the
  farmer waits for the pickups about to land in the held stack (the next part's `settle`); a click past the held
  stack's end (`no_item`) goes into the next batch with the next stack; a cell the batch finds no face for
  (`no_face`, its reach is not the farm's) is planted on its own after it; a refused click (`rejected`) is counted, the
  batch clicks nothing after it (`haltOnReject`: `halted`), and the refused and unclicked cells go into one more batch
  from the same stand (Track RF48, "Rejected plantings and the pickup race" below).

Measured on bds-farm (a 9 x 9 field of ripe wheat round the body, 80 crops):

| What | Ticks for 80 | Answers |
|---|---|---|
| raw breaks, 1 a tick | 81 | 80 broken, 0 put back |
| 2, 4, 8, 16 a tick | 42, 21, 11, 7 | 80 broken, 0 put back each |
| 80 in one input | - | the player was disconnected |
| `breakMany` 4 and 16 a tick | 21 and 6 | 80 broken, 0 failed |
| `placeMany` of wheat seeds, 16 a tick | 5 for one stack of 64 | 64 planted (the rest `no_item` and `no_face`) |

So the server checks neither the break delay nor the look for an instant block, takes at least 16 a tick, and the
Digger never sends more than `MANY_MAX_PER_TICK` (16) in one input. The farm uses half that. In `farm-field` a
harvest-and-replant cycle of the 9 x 9 field took 29.8 and 30.9 s (72.2 and 68.2 s in decision 0016 "Measured:
farming"), 81 of 81 each, 0 plantings refused, no seed left lying; the bench's farm jobs: docs/benchmarks.md "The
fixes, before and after".

## The farm as a process

`!farm` adds a `FarmProcess` (`bot/src/tasks/process/farm.ts`, user priority 40) to the afk task's ProcessManager
([../processes.md](../processes.md)):

| Event | Effect |
|---|---|
| guard / flee / night / a newer command wants control | `FarmTask.pause()`: the running dig / place / goto / click is cancelled at once, the loop holds (state `paused`), counters stay |
| control back | `FarmTask.resume()`: the loop scans the field again and goes on |
| `!pause` / `!resume` | the same pause / resume (`paused: farming (12 harvested) (!resume to continue)`) |
| `!stop`, `!farm stop`, `!mine` | the process is stopped (`FarmTask.stop()`) |
| `!status` | `processes: [active] farm r=3 at 10 -61 3: 25 harvested, 25 planted, 0 bone meal, 0 trips (waiting)` |
| death | the farm survives it (paused while dead, resumed after the respawn) |
| nothing to do | it keeps control (a later command stacks on top) but reports `idle()`, so the keepalive nudge runs |

The afk task's Hotbar (the PvE one) and Containers are passed in by the registration line; the farm creates none of
its own (two Containers on one connection each logged the other's `item_stack_response` as `unknown slot`).
`useBoneMeal` comes from the runtime settings.

## Trampling

The truth pack read the farmland after each try (`probe-trample`, 4 tries per height, fresh cells):

| Fall onto farmland | Trampled |
|---|---|
| 0.3, 0.5, 0.6, 0.75 | 0/4 each |
| 0.9, 1.0, 1.1 | 1/4 each |
| 1.25 | 2/4 |
| 1.5, 2, 3 | 4/4 each |
| jump in place on farmland (fall 1.25) | 4/6 |
| walking over a 6-cell strip 6 times (sprint allowed) | 0 |
| a 1-block drop (goto) onto farmland | 0/1 (but see 1.0 above) |
| a jump up onto farmland one block higher (fall about 0.3) | 0/1 |

**Sneaking does not prevent it** (`farm-sneak-land`, BDS 1.26.60.6): fresh lanes (a 2-block stone ledge 1 or 2 high,
then 4 moist farmland cells without crops), the bot walks off (no sprint, no sneak on the ledge) and with sneak holds
the key from its first airborne tick until 20 ticks after landing (25 to 27 ticks of sneak per try); the truth pack
reads the lane (any `dirt` = trampled). Conditions interleaved try by try.

| Ledge (fall onto farmland) | Without sneak | Sneak from mid-air through the landing |
|---|---|---|
| 1 block (1.0625) | 5/16 (a 2-try first run: 0/2) | 8/16 (first run: 2/2) |
| 2 blocks (2.0625) | 16/16 (first run: 2/2) | 16/16 (first run: 2/2) |

Sneak is no better at 1 block (if anything worse, within noise) and changes nothing at 2, so the follower does not
sneak on drops, and the farm takes no drop onto farmland while another way exists ("Terraced fields" below).

**One terrace, by pace** (Track RF38, e2e `rf38-trample`, a probe: `RF38_PROBE=1`, BDS 1.26.60): a fall of one terrace
(farmland onto farmland one block lower, a fall of 1.0, as on a terraced field) off a 2-cell upper lane, a fresh lane
per try, conditions interleaved:

| Step off | Speed off the edge | Trampled |
|---|---|---|
| walk (forward, no sprint) | 0.215 blocks a tick | 8/32 |
| sprint | 0.279 | 9/32 |
| the navigator's goto (its drop move) | 0.215 | 3/16 |

About 1 in 4 whatever the pace (a slower step off changes nothing), as the 1.0 row and the sneak table above. On the
trampled cell, the bot standing on it: the hoe used on the dirt under the feet tilled it 4 of 4, and a carrot planted
into the cell the body stands in took 4 of 4 (the placer's body check skipped: `box: []`). So a landing onto farmland
costs at most a few ticks when a hoe and the seed are carried: the cell is tilled and planted again where it lies.

**Where the step lands, and what is under the landing** (Track RF40, e2e `rf40-step`, a probe: `RF40_PROBE=1`, BDS
1.26.60): the farm's step down as `dropDown` makes it (a goto to the take-off, then one goto onto the landing, `maxWay`
4) on lanes like the Realm's terraces: the take-off farmland hollow under it, the landing farmland with air under it
(as the Realm's x 393 onto 392) or on dirt (x 386 onto 385), a fresh lane per try, conditions interleaved:

| Step off | Speed off the edge | Touched down past the edge | Goto ticks | Trampled (air under / dirt under) |
|---|---|---|---|---|
| the navigator's drop at walking pace, from the take-off's centre | 0.211 blocks a tick | 1.11 (every try; 1.08 from a walk 5 cells long) | 20 to 27 | 13/40 / 11/40, every one the cell past the one planned |
| creeping (`creepDrops`) | 0.008 | 0.33 (every try) | 36 | 17/56 / 12/36, every one the cell planned |

The overshoot is the walking pace: the follower's drop rule lets go of forward when the body's speed is over 0.12
blocks a tick, but that speed is the velocity left after the ground's friction (0.546 of the tick's move), 0.118 at
walking pace, so a walk steps off at full pace and its fall carries it on 0.8 past the point its box clears the
ledge: 1.11 past the edge, into the next cell, every time. A creeping step (forward pressed only while the move after
the press stays at `DROP_CREEP` 0.11 a tick or less) leaves the ledge at almost no speed as the box clears it and
touches down 0.33 past the edge, in the cell planned, for 9 to 16 ticks more.

Neither what is under the landing, nor its moisture, nor the pace changes the trample: 30 of 96 with air under the
landing farmland against 23 of 76 on dirt, 24 of 80 at walking pace against 29 of 92 creeping, and creeping 13 of 40
onto dry farmland (`moisturized_amount` 0) against 16 of 52 onto wet (7): about 3 in 10 each (as the tables above). On
the Realm (check 38) every landing from x 393 onto x 392 trampled (4 of 4) and 1 of 7 from 386 onto 385: at 3 in 10
each, 4 of 4 has odds of about 1 in 100. The lanes rule out the hollow under the landing, the soil's moisture and the
pace; what else that terrace has (the walkway's slabs over it, where the take-off walk left the body) was not found.

On a later Realm run (check 45) 5 of 12 steps down trampled, against 0 of 4 in check 44: both fit the rate of 3 in 10
(5 or more of 12 has odds of about 1 in 4, 0 of 4 about 1 in 4 too), so nothing differs between the runs to find. A
step down of one terrace is a fall of 1.0 onto farmland, over the 0.75 that never tramples, and nothing the bot
controls lowers the chance (pace, sneak, a creeping step, the soil's moisture, what is under the landing: the tables
above), so the farm takes no such drop while another way exists and tills and plants a trampled landing again where it
lies. What the run did show is a model fault: every trampled landing took a correction of 0.7685, the model falling 4
ticks through the dirt the farmland became under the feet; the model now lifts the body onto a top that rose 1/16 into
the feet (docs/movement.md "Stairs and partial blocks", Track RF49).

So: walking never tramples; jumping in place and dropping onto farmland can. The planner has no per-cell hook, so the
farmer:

1. stands to work: it chooses the standing cell (NavGrid.stand) that reaches the most work, with a +4 penalty for cells
   on farmland, harvests weighted 3, plantings and bone meal 2, plus 0.3 x the distance from the bot; reaches are
   planned with a 0.35-block margin (the body stops up to 0.3 off the centre): dig 5 (eye to the closest point) and the
   server's 10 (corner), click 5 and 7.19;
2. asks `nav.plan` for the route to each of the 12 best cells and refuses a route with a `drop` of more than 0.75
   blocks (`SAFE_FALL`) whose landing floor is farmland (`stats.trampleRoutesRefused`; the planner calls the 0.0625
   step from grass onto farmland a drop too, that one is fine: counting it had refused every route into the field);
3. never presses jump itself. `collect` walks to drops over the field (walks only on a flat field).

On a 9 x 9 field with a grass rim the middle column is 4.78 blocks from the rim for planting, beyond the planning
margin, so the bot steps onto the farmland for the middle cells (walking, no trample).

### Farmland the farm knows

The farm tills a dirt or grass cell only where it saw farmland (Track RF45): the farmland record
(`world/cache/farmland.ts` `FarmlandMemory`, `WorldCache.farm`; a sidecar `farm.json` of the world cache's directory,
one file per dimension like `herds.json`, written with the cache's flush; without a world cache the farm task keeps one
in memory, `FarmDeps.known`). Every scan and whole-field read records each farmland cell it sees with its crop
(`noteLost`, `seen`: written again only when new, when its crop changed or when older than `FARMLAND_REFRESH_MS`, 1 h;
kept `FARMLAND_KEEP_MS`, 30 days, since last seen; at most 65 536 a dimension, the oldest out first). Then, within the
box of the scanned cells and one more each side, each recorded cell that is now dirt or grass with air over it is
farmland the field lost: it joins the run's soils with its recorded crop, is tilled and planted like a trampled cell,
logged (`farm: x y z was farmland when I saw it last (3 h ago), dirt now: I till and plant it again`, or `...: no hoe
carried to till it`) and counted apart (`stats.holes`; the end line `; 2 farmland lost since an earlier run tilled and
planted again (x y z, x y z)`, or `2 farmland lost since an earlier run left as dirt (x y z)`). A recorded cell that is
now anything else (stone, a path block, water) is forgotten: its owner changed it. A dirt cell never seen as farmland is
never tilled and never said.

Why: Track RF44's rule (dirt or grass with air over it and farmland on all four sides at its level) tilled 8 of the
owner's dirt cells on a Realm's terraced field (check 42), dirt for months: cells under the terraces' steps have
farmland on all four sides. The rule could not tell a cell that was farmland from one that never was (the map cache
keeps no farmland under a crop that is gone); the record can. It starts empty: a cell lost before any run saw it is
left to its owner.

Farmland that turns to dirt while no run works (the watch's `onOther` with the task idle or done) goes into the record,
and the log says `farm: the farmland at x y z turned to dirt: <cause>; no farm run now: the next one tills it`. Before,
the ended run's listener promised `I till and plant it again` with nothing running: the task's `running` counts a run
whose state is `done`; the farm's own check is now `active` (running and not done).

### Terraced fields

Rows of farmland one block apart on a slope (a large sloping carrot field on the Realm):

- the farmer's plans and gotos pass `avoidFarmlandDrops` (GotoOptions), which sets the planner's `farmlandNoDrops`:
  no move falling more than 0.75 onto farmland is taken at all (`nav/astar.ts` relax; it crosses to the planner
  worker), so routes take the steps and paths around the terraces instead of jumping off a terrace onto the crops.
  The farm's walks pass it: the stands, the collect and the sweep of drops, the till step and the walk to the chest.
  Before Track RF37 such a move had a price and the planner tested the goal before the walk's bound, so a walk to a
  cell one terrace down took the priced drop when nothing else was near: on the Realm one `!farm` run on a terraced
  carrot field trampled 2 cells that way, and the farmer's own fallback stepped down a terrace (`TERRACE_FALL` 1.1,
  `HOE_FALL` 3 with a hoe) unprepared when every route fell onto farmland;
- **every other walk prices such a landing** (Track RF38): `!goto`, `!home go`, the trip home from the field, the
  chores' walks. With no rule at all (Track RF37 to RF38) a `!home go` from the top of the Realm's terraced field
  trampled a cell (correction 0.83: the server's farmland turned to a full block under the feet). The navigator sets
  `farmlandDropCost` (`FARMLAND_DROP_COST` 200 ticks, about 56 blocks of sprint) on every walk without
  `avoidFarmlandDrops`: a way round within that is taken, else the landing (docs/dev/pathfinding.md "Farmland"). A
  cell such a walk trampled is mended by the farmland watch below;
- **the farmland watch** (`skills/farm/trample.ts` `TrampleWatch`, one per bot, wired in `farm/index.ts`): a farmland
  block that turns to `dirt` or `grass_block` (`TRAMPLED_SOILS`) under the body (within 0.8 of the cell's centre,
  the feet 0.5 to 2.5 over the soil) while a walk is under way or ended within `TRAMPLE_GAP_TICKS` (20) is the
  walk's: with a hoe and the seed of the crop that stood there (remembered from the crop's own update to air, or named
  by the farm's step down) it waits for the body on the ground and the seed's pickup, holds the walk
  (`BotSkills.holdWalk`: the follower pauses, as for a fall's recovery), uses the hoe on the cell under the feet and
  plants the seed into the cell the body stands in, then lets the walk go on (`walk: trampled the farmland at x y z
  (carrots stood there); tilled and planted carrot again`). With no hoe or no such seed, or health under
  `TRAMPLE_MIN_HEALTH` 10, the cell is noted once in the log (`...; no hoe carried to till it again`) and left.
  Track RF41: "under the body" means where the body is or was within the gap: the watch keeps the body's position of
  each tick of the last `TRAMPLE_GAP_TICKS` (`step`) and takes a cell any of them stood over (`overCell`). The
  server's update comes a round trip after the landing; on the Realm (check 39) five cells were trampled with no
  `walk: trampled` line (362 68 -47, 357 67 -39, 392 72 -22, 371 69 -29, 392 72 -15), each one the walk had already
  left, or the cell beside the one a step landed on (the body touched it and was set back on the cell planned: 232 72
  -54 by the step onto 392 72 -23); the farmer found and tilled them later, as below;
- **farmland that turns to dirt with no walk of the bot's over it** (Track RF43, `TrampleWatch.onOther`,
  `OtherTrample`): on the Realm (check 40) a run tilled 17 cells again and only 6 had a `walk: trampled` line (204 68
  -56 twice, 371 69 -28, 392 72 -28 among the rest), with drowned walking the field and every tilled cell's farmland
  dry. The log had no mob positions, so the watch now says what it sees: the nearest body other than the bot's (the
  world model's entities, not items, orbs or projectiles: `bodiesOf`) within `OTHER_REACH` 1.2 of the cell's centre
  with its feet 0.5 to 2.5 over the soil is the cause (`mob`, with its kind); else empty farmland whose
  `moisturized_amount` was 0 dried out (`dried`: the game turns empty dry farmland to dirt on a random tick); else
  the bot's own body over it with no walk (`self`), or `unseen`. A farm run whose field holds the cell logs it at once
  (`farm: the farmland at x y z turned to dirt: trampled by a zombie; I till and plant it again`, or `dried out (no crop
  on it and no water near)`, `its carrots broken, nobody seen over it`) and tills it in the run as any trampled cell; the
  end line counts the causes (`(3 trampled during the run, tilled and planted again: 2 by mobs, 1 dried out)`,
  `tilledText`). On bds-home a pig summoned 3 over a young crop trampled it on the first try and was named;
- **the watch's mends are the run's** (Track RF45, `TrampleWatch.onMended`): while a run is active each trample the
  watch dealt with on the bot's walk (tilled, planted, or left) is counted by the farm when the watch is done with it,
  wherever the walk went (the walk off to an unload trip too); before, only the farm's own step down counted its
  landings, and a trample on any other walk had its `walk: trampled ...` line but no place in the end line. The step
  down no longer counts its landings itself when the watch reports them;
- **the only way drops onto farmland: a step down, prepared** (Track RF38). On the Realm (check 37) `!farm 8` from the
  fourth of the owner's seven terraces worked one terrace and ended `1 086 farmland left: the only way to them drops
  onto farmland` (191 harvested; the run before Track RF37 took 1 564): every terrace steps down one block straight
  onto the next one's farmland and the walkways stand 1.5 to 2.5 over the terraces, so on the upper terraces every way
  down is such a drop (on the lower ones the dirt cells under the steps, earlier landings never tilled again, were
  the ways down). Now a stand's walk refused under both bounds, the walk to the chest, a chosen stand none of whose
  routes passes (the greedy loop), and the last sweep of drops on a level no walk reached (4 or more drops,
  `SWEEP_STEP_MIN`) step down (`dropDown`), only with a hoe carried: the way is planned with the drop priced
  (`FarmPlanOptions.drops`), its first landing on farmland found (`firstLanding`), and the landing chosen among that
  cell and those up to `LANDING_SHIFT` 2 along the terrace's edge whose take-off has a way without a drop
  (`landingChoices`: a ripe crop first, then empty with the seed carried, empty, a young crop last, 0.75 a cell off
  the planned one). The bot walks to the take-off (no drop), harvests a ripe crop on the landing from there, tells the
  farmland watch the seed (`expect`), walks onto the landing (one move, `maxWay` 4) and waits for the watch
  (`settle`): a trampled cell is tilled and planted again, an untrampled empty one planted. A young crop is not
  harvested first: it loses its growth then, against 1 in 4 on the landing. The log says each step (`farm: stepped down
  onto the farmland at x y z (the only way to the stand at x y z; its crop harvested first): trampled, tilled and planted
  again`), the end line counts them (`; stepped down a terrace onto farmland 6 times (the only way)`), at most
  `MAX_LANDINGS` 8 a walk. The farm's own walks keep `farmlandNoDrops`: only the step itself lands.
  Without a hoe it is as Track RF37 left it: planned once with the rule lifted (`onlyDrop`, never walked; `stats.dropWays`)
  to say why, the stand's cells left (`dropLeft`) and said once (`farm: the only way to the stand at x y z drops onto
  farmland (it would trample it); leaving 12 cells there (with a hoe I step down and till what the landing tramples)`),
  the stand's level shut while the body stays on its level (`shutLevels`), the end line counting them (`48 farmland
  left (5 of them empty): the only way to them drops onto farmland (a path or steps down the terraces lets me reach
  them, or a hoe: I step down and till what the landing tramples)`); the chest with no way but a drop stops the job
  (`farm: stopped: I can't get back to the chest at x y z from the field without a drop onto farmland (it would trample
  it): a path or steps down the terraces lets me, or a hoe (I step down and till what the landing tramples)`);
- **a step is judged by the body** (Track RF40). On the Realm (check 38) a step whose landing trampled its cell ended
  the goto `unreachable after 13 ticks, 2.1 blocks`: the trampled cell is a full dirt block, so the body stands a block
  over the goal's node, and the farm took the failed goto for no way at all, gave the stand up with the hoe-less line
  (`the only way to the stand at 379 71 -20 drops onto farmland ...; leaving 65 cells there`) while the watch tilled
  and planted the landing 0.3 s later (3 stands, 379 71 -20, 378 71 -46 and 388 72 -36). Now the step asks the farmland
  watch where the body touched down after it began (`TrampleWatch.landedSince`: the soil under the feet on the first
  tick on the ground after one in the air, or a cell trampled under the body), with the feet more than half a block
  under the take-off's; else the body's own cell once it is that low (`TOUCHDOWN_WAIT` 10 ticks for a body still in
  the air). A landing is a step done whatever the goto said: the watch settles that cell (tilled and planted again if
  trampled), the chosen cell is planted from where the body stands if it is not the one landed on, and the walk to the
  stand goes on. The step's line names the cell landed on (`farm: stepped down onto the farmland at 384 71 -40 (chosen:
  385 71 -40) ...` when they differ). The step's goto creeps off the ledge (`GotoOptions.creepDrops`, the table in
  "Trampling": 0.33 past the edge, in the cell chosen; before, 1.11, the cell past it, as on the Realm: 225 planned,
  224 landed). With a hoe carried a step that could not be made says why (`dropWhy`): `farm: no step down a terrace to
  the stand at x y z (the step onto x y z did not land (unreachable)); leaving 12 cells there`, the end line `48
  farmland left: no step down a terrace reached them (no walk without a drop to the edge above x y z)`; the hoe-less
  words only without a hoe. The end line counts the landings it mended (`stepsLine`: `; stepped down a terrace onto
  farmland 11 times (the only way), 5 landings trampled and tilled again`, and `, 1 trampled and left` for one the
  watch could not mend). The walks that failed: on the Realm 62 gotos ended `unreachable` and 29 drops were left in
  842 s, 8 stacks lying on the field after, many of them the cells of stands given up that way; on the BDS copy of two
  terraces with every way down onto farmland (e2e `rf38-farmland` `farm`) the run now ends with 14 `unreachable` and
  2 drops left in 88 s, every cell harvested and planted (before Track RF40, on the same copy: 70 and 29 in 93 s);
- **empty cells left are counted** (Track RF38). On the Realm 10 cells (388 73 -46..-34, 389 73 -48) were harvested
  and never planted again, and the end line said nothing: the stand on the terrace above (395 73 -36) harvested 77
  cells, those of the terrace below among them (`place: 62 of 68 carrot, 6 not: no_item`); their carrots fell one
  terrace down, where no walk without a drop reached them, so there was no seed for them, and the end line counted only
  empty cells with no seed carried, that failed, or that were left for a drop. Now every empty cell left is said:
  `10 empty farmland left (not reached this run)` for one with its seed carried and never failed, `(5 of them empty)`
  among the cells left for a drop;
- **a level no walk reached** (Track RF38): on the Realm 114 walks ended `unreachable` and 170 pickups `left where it
  lies` in 88 s, the last sweeps picking up 0 and leaving 49, 25 and 24 drops (58 carrots left lying). A walk to a drop
  one terrace down takes about 0.3 s to fail (3 plans), and each drop was tried in turn. The farm's collects now pass
  `levelSkip` (`CollectOptions`): once a walk to an item on another level (the item's floor) from the body's level
  ends unreachable, the other items of that level are passed over in the same collect (`, 12 passed over on a level no
  walk reached`), and the farm keeps the drops it gave up (`missed`) across its collects until the body's level
  changes. Track RF61: the farm's collects say none of it in their own lines (a Realm run logged `N passed over on
  a level no walk reached` and `18 left where it lay before` on every collect); they hand the drops to the run's
  tally (`CollectOptions.tally`, farmer.ts `pickTally`) and the run's end log says each drop once (`; drops given up
  by the pickups: 12 on a level no walk reached, 18 left where they lay before`). A collect of another job says them
  as before. With a hoe the last sweep steps down to them (above);
- **one memory for the levels** (Track RF51): a Realm run on a terraced field still logged 35 `goto unreachable
  without a segment`, 33 of them walks to drops one terrace down: the drop sweep walked to a level, then the collect
  right after it walked to the same level again (each with a memory of its own, keyed differently), and each walk was
  planned two or three times (plain, then digging the terrace up to 12 blocks, then with the falls that hurt), about
  9 s a run. Levels are now heights (`floorLevel`, `itemLevel` in `collect.ts`: the floor under the feet, an item's
  floor 0.125 under it), so a body on farmland and a drop on a full block one terrace down are not one level any more
  (the drop's level had been the body's for 0.0625 of height); the farm keeps one `LevelWays` for its sweeps and
  collects (cleared when the body's level changes) and a level pair learnt `unreachable` within 8 blocks (`LEVEL_NEAR`)
  of the body is passed over by both; and the sweep's and the pickups' walks pass `digWay: false` and `hurtFalls:
  false` (one plan each: a drop is never worth a dig or a fall that hurts). A drop under a block at head height (no
  room to stand by it) still costs one walk;
- **a hoe repairs trampling** (the owner's call: one broken farmland is no blocker): every farmland block seen in the
  run is remembered; one that is `dirt` or `grass_block` with air above later was trampled (`TRAMPLED_SOILS`: on the
  Realm one of the two cells trampled read `grass_block` after, and the end check, which looked for `dirt`, said
  `1 613 farmland, none empty`) and becomes `till` work (the hoe used on its top face, `ItemClicker`), then it is
  planted with the crop remembered for it (`stats.tilled`; the end line adds `(2 trampled during the run, tilled and
  planted again)`). Without a hoe, or a cell that would not till, the end line says it: `1 farmland trampled during
  the run and left as grass (no hoe carried to till it again)`. A cell trampled after the scan is `blocked` for
  planting (`fieldCell` checks the soil) until it is tilled. Track RF41: the end check is made before the walk to the
  chest with the seeds left over (`stashSurplus`), and on the Realm (check 39) that walk stepped down a terrace onto
  the cell beside 385 71 -28, trampled it, and the run ended `1 611 farmland, none empty` with the cell dirt and its
  carrot gone. After that walk the field is read again (`lateLook`: `scanNow` following, `scanWhole` on the route):
  a cell empty or trampled that the end check did not have sends the run back to the field once (`farm: 1 farmland
  empty or trampled since the end check (385 71 -28): back to it`, `lateBack`) when the bot can mend it (a hoe for a
  trampled cell, the seed for an empty one), and the end line is made again; otherwise the end line is made from that
  read (`1 farmland trampled during the run and left as dirt (no hoe carried to till it again)`; a cell trampled on the
  second walk to the chest, after the run went back: `1 farmland trampled after the end check and left as dirt (on the
  walk to the chest)`), never `none empty` while one is. Track RF43: a cell the late look sends the run back to is
  counted `after the end check` (`stats.tilledLate`: `(1 trampled after the end check, tilled and planted again)`), not
  `during the run`. A run that is stopped or fails (a deposit, a death) says the farmland it leaves empty or
  trampled (`leftAtStop`: `farm: stopped; ...; 3 farmland left empty (x y z, ... and 1 more)`): on the Realm (check 40)
  run 1 failed on its deposit and left 381 72 -37 farmland with no crop, said nowhere (the run's harvests are not
  logged a cell at a time, so how it lost the crop is not known: most likely harvested and not yet planted when the
  deposit stopped the run; run 2 planted it);
- **a jump onto farmland**: a walk across a field's water line swam into it and jumped out onto the row beyond (`swim`,
  then `swimOut`), and 2 cells of a 100 x 15 field with a water line were trampled that way (both modes, e2e
  farm-route; the bot's place at each was beside the line). With `avoidFarmlandDrops` a `jump`, `parkour` or `swimOut`
  move landing on farmland is no move (`nav/astar.ts` FARMLAND_JUMPS), so the walk goes round the line's end or over a
  bridge; the farmer's own check (`farmlandDrop`) counts such a landing as a fall of `JUMP_FALL` 1 (refused). The
  farmer's collect passes `avoidFarmlandDrops` too (pickups walking across the line trampled 5 cells before);
- **a jump up a terrace is no fall** (Track PF2). A `jump` up lands from its apex (`JUMP_APEX` 1.2522 over the take-off,
  `jumpLandingFall`): up a terrace one block high it falls 0.25, under `FARMLAND_SAFE_FALL`, so neither the planner's
  price nor `farmlandDrop` counts it (a jump with less rise than 0.5, a `parkour` or a `swimOut` still does). Measured on
  BDS (e2e pf2-terrace): 24 walks up a terrace onto farmland with young carrots, 0 of 144 cells trampled. Before, every
  such jump cost the 200 ticks of a fall (the price before Track RF37), more than a near walk's bound: on the Realm's terraced carrot field 183 pickups
  of the farm's own drops one terrace up ended `unreachable: left where it lies` within a few ticks, and 627 walks to
  stands one terrace up the same way, a week of the owner's runs;
- a pass with no standing cell sets aside only the work the refused cells were picked for (setting aside every work
  item of the whole followed field had ended the job `done` after three such passes, at 94 of 1491 cells);
- **never shut in** (Track FM1). The walks are bounded (the chest's near bound, 3 x the distance + 16 blocks; a stand's
  `wayBound`) and the planner counted the farmland price against the bound, so one terrace step used up most of it. On
  the Realm (`!farm`, a field of 1 636 farmland, 49 x 35, terraces one block apart, every row farmland, the other way
  down round the field's far end) the bot worked its way up the terraces and, with the inventory full on an upper one,
  found no way to the chest 20 blocks off (bound 77 blocks, about 274 ticks; the three steps down cost 600): the search
  ran dry after 616 nodes, and the job ended `farm: failed (deposit failed 3 times in a row)`. The start node was right
  (feet 69.9375 in the farmland cell; the line's `on torch` named the block under the farmland, which the WARN line now
  skips: a body on a partial block's top is `on` that block). Track FM1 then left the price out of the bound as a last
  resort and stepped down one terrace onto the crops, tilling the trampled cells again; Track RF37 takes no drop onto
  farmland, so:
  - the walk to the chest (a deposit, a take-back) is planned within the near bound, then `FARM_WAY_LONG` more (the way
    round the field to its path or steps); with no way the job says why (the drop line above, else `I can't find a
    way of 77 blocks or less to the chest at x y z: clear a way to it, or bring me closer`, `the chest at x y z did not
    open (...)`, `the chest at x y z took nothing (full?)`), three failed trips stop it;
  - a route stand's walk has the cheap and the long bound; a refusal's log line says what each pass found
    (`(cheap none, long partial)`);
  - a route stand on a cell that changed since the pass was planned (a trampled cell under it tilled and planted again
    by an earlier stand) is no stand now: its cells go to the next pass, not counted as a refused walk.

  The unit `farm-terraces.test.ts` works a field like it with the real planner (40 x 12, four terraces one block apart,
  a stair at the far end, the bot full on the top terrace, every fall of more than 0.75 onto farmland trampling, the
  real farmland watch): the deposit walks round by the stair, 480 of 480 harvested and planted, nothing trampled. With
  no stair and a hoe the bot steps down to the chest a terrace at a time (6 steps, each landing trampled, tilled and
  planted again) and the whole field is done, `480 farmland, none empty`; with the field not full and a hoe all 480
  are harvested and planted (7 steps). With no hoe the top terrace is worked (273 harvested) and the 240 cells below
  are left and said (`the only way to them drops onto farmland`), nothing trampled. With work only on the top terrace and
  the bot at the chest the jumps up are taken (no fall). With terraces two blocks apart it stops with the line above
  and tramples nothing. The sweep of drops passes over the drops on a level no walk reached (one walk tried, not one per
  drop: on the Realm 8 `unreachable` walks in 11 s down a terrace; `; 5 cells on a level no walk reached passed over`).

  The e2e `rf37-farm-terrace` (bds-home, three terraces of 4 x 12 ripe carrots one block apart, walled so the short way
  down is a drop onto farmland, the bot on the top one): with a way round the field's end all 144 harvested and planted
  in 87 s, nothing trampled; walled (no hoe), the top two terraces worked from the top (96 harvested), the 48 cells below left
  and said, nothing trampled (on 961aac72 the bot dropped down the terraces: 2 cells trampled and the end line `144
  farmland, none empty`, as on the Realm); a cell set to `grass_block` mid-run is tilled and planted again and said (on
  961aac72 left as grass, `none empty`).

  The Realm field's part (`test/unit/fixtures/terrace-field.json`, from the map cache: two terraces, T1 farmland at y
  68 on x 358..364 and T2 at y 69 on x 365..371, rows z -48..-31, the walkway z -49 1.5 over them; its dirt cells tilled
  and planted, so every way down is a landing on farmland as on the upper terraces): `rf38.test.ts` works it with the
  real FarmTask from T2 (with a hoe 246 of 246 harvested and planted, one step down, no farmland lost; with no hoe T1
  left and said), and the e2e `rf38-farmland` rebuilds it block for block on bds-home
  (walled round, random ticks off): `!farm` from T2 with a hoe and 16 carrots harvested and planted 246 of 246 in 79 s
  with 4 steps down (none of those landings trampled in that run), no farmland lost, 24 walks `unreachable` and 5
  drops left where they lay (on 1dc9585e: 179 harvested, `72 farmland left: the only way to them drops onto
  farmland`, 156 walks `unreachable` and 89 drops left where they lay in 74 s); a plain `!goto` from T2 to T1 walked
  14 rows round to the one way down onto dirt (7.7 s; on 1dc9585e straight down onto the farmland, 3.0 s); with no
  other way each walk landed on farmland, the first trampled cell was tilled and planted again at once (on 1dc9585e
  left as dirt), and with no hoe it was noted once in the log (on 1dc9585e said nowhere).

### A full hotbar

On that field the harvested carrots went to the main inventory behind a full hotbar, and PlaceSkill / ItemClicker gave
up (`move_failed`) when no hotbar slot was empty, so nothing was planted. Both park the least useful hotbar item
(`hotbarRoom` in `place/place.ts`: no tools, the selected slot last) in a free main slot first.

## The field and its route

`!farm` (setting `farmRoute`, on) finds the whole field first and works it along one planned route. `!farm r wait`,
the farm chore and `!farm new` keep the greedy loop ("The greedy loop") with the best stand each pass; `farmRoute` off
gives `!farm` the greedy loop too.

**The field** (`skills/farm/route.ts` floodField, pure): from the farmland within the command's radius, everything
joined to it, past the radius:

| Joins | Stops |
|---|---|
| farmland next to farmland (8 neighbours), 1 up or down | a block over the field's level: a fence, a wall, a hedge, a bank |
| up to 2 columns of other ground at the field's level between farmland: a path, a water line, grass, a hole, an open gate | 3 or more columns of other ground |
| columns not loaded: the world cache's remembered surface (farmland, or a crop over it) | 128 from the start (`FIELD_RANGE`; the greedy loop's `FARM_FOLLOW_RANGE` 64 cut a 100-long field worked from one end), 8 192 cells (`FIELD_MAX`); the end line then says `the field goes on past what one run takes` |

Columns neither loaded nor remembered are the field's frontier. After each stand the farm looks whether a frontier
column, or a field cell that was not loaded, is known now; then it fills again and appends stands for the new cells
with work to the route.

**The route** (planRoute, pure): the cells with work now (ripe, empty with a seed carried, bone meal, trampled to
till) are covered by stands. The field is cut into strips 7 wide (`STRIP`: a stand reaches about 4 each way) along its
long side; the strips are swept one after the other, each the other way (serpentine), starting at the corner nearest
the bot. The first uncovered cell in that order picks, among the stands that reach it (plant and harvest reach with
the 0.35 margin, never the cell the body stands in), the one with the best score: the uncovered cells of its strip it
covers (the next strip's at half), less 1 for each cell of the strip it would leave behind it, less 4 on the farmland
(`ON_FARMLAND`: a stand on the farmland must cover 4 cells more than one on a rim, a path or a water edge) and 1 more
while the cell under it still has work (`OWN_CELL`), less 0.15 a block from the last stand. Along a strip no stand goes
back, unless nothing else reaches the cell. Walking on farmland never tramples it (only a fall of more than 0.75 does,
"Trampling"), so in a wide field the stands are on the farmland in a line down the middle of each strip. A stand below
the farmland it serves ("Stands a walk reaches cheaply") counts only for cells no level stand reaches.

**Walking it**: at each stand the cells it was planned for are read again (a cell done from an earlier stand is
skipped); a full inventory deposits first, a missing seed is taken back first; the walk is planned and refused as
below; at the stand the loop's work runs unchanged (harvest first, the pickup wait, bone meal, till, plant, collect,
plant). A pass ends at its last stand; the field is read again and a new pass plans the cells that still have work (a
crop broken or trampled meanwhile, a stand not reached). A pass that did nothing counts a failure on each of its cells,
so three such passes end the run.

The first line says the field (with `; it goes on out of view` when the fill reached columns neither loaded nor
remembered), the plan and the seed need; after a deposit said first, only `farm: route of ...; needs ...`:

```
farm: field of 1 678 farmland (62 x 31): 1 128 to plant, 0 to harvest, 550 growing; route of 41 stands, about 10 min; needs 1 128 carrot, carrying 346
farm: 412 planted, 0 harvested; stand 12 of 41, about 7 min left
farm: done, nothing left to harvest or plant: 1 678 farmland, none empty; 0 harvested, 1 128 planted, 0 bone meal, 1 deposit trip, took 782 carrot in 2 trips
```

The time (`routeSeconds`) is the route's straight walk at 4.3 blocks a second, `CELL_SECONDS` 0.11 a cell and
`STAND_SECONDS` 13 a stand. Track RF43: the earlier 0.3 s a cell and 1.5 s a stand came from a flat field (decision
0142 "Measured": `about 8 min` for 1 134 cells, about 6 taken) and were far short on a terraced one: on the Realm
(check 40) 19 stands and 693 cells took 361 s and 26 stands and 322 cells 423 s (the first line said `about 7 min` for
the whole field); the walks between stands, the drops' pickups and the steps down a terrace cost most of a stand's
time, the cells little. The new figures fit both runs within a fifth; on a flat field the time said is long (bds-home:
`about 35 s` for 2 stands and 45 cells that took 50 s with three chest trips). Progress comes at most once a minute
(`PROGRESS_MS`).

## Stands a walk reaches cheaply

A stand 14 blocks off once took a 93 s walk of 189 blocks that dug 6 blocks: its plan came back `partial` (the search
cut by its budget over unloaded world), and the stand check only refused `none`. So, for the route's stands and the
greedy choice alike:

- the walk to a stand is planned within a bound, `wayBound`: 2 x its straight distance + 16 blocks (`FARM_WAY_FACTOR`,
  `FARM_WAY_SLACK`); with nothing in that bound the best 6 (`FARM_LONG_TRIES`) are planned with 64 more
  (`FARM_WAY_LONG`: a gate round a fence, a terrace step, which the planner's farmland drop cost makes dear). Only a
  `found` plan counts. The greedy choice adds the walk (0.3 a block, `WALK_WEIGHT`) to the stand's score and stops
  planning once no stand left can beat the best (a walk is never shorter than the straight line);
- the farm never digs a way: its walks (stands, the chest, the walk back to the field) pass `digWay: false`, and the
  goto keeps to the plan's bound (`maxWay`). A goto that finds no way leaves that stand for the run (until a wait),
  says `farm: no walk to the stand at x y z without digging; trying the next one` (at most 3 times a run) and takes
  the next;
- **a hole in the field**: a stand whose feet are more than 0.5 below the top of the lowest farmland it reaches
  (`isSunk`; a water hole 2 deep leaves the feet 2 below) only serves cells no stand at the field's level reaches, and
  only when a plan from it back to the bot's place exists and drops onto no farmland;
- more than 24 blocks (`FARM_FAR`) from the nearest work (back from a take at home, after a flee), the bot walks to the
  field first (a `near` goal, nothing dug) and plans the stands from there;
- **another stand before the long bound** (Track RF51): the route scores stands by the farmland they stand on, so a
  stand on a field's rim (a machine's wall by the field, no farmland under it) beat the farmland stands next to it; on
  the Realm no walk within the cheap bound reached it, the long bound found one of 133 blocks round the machine (31 s
  for 1 cell) and no walk led back onto the field from it. When the cheap bound finds no walk to a route stand, the
  route's other stands that reach all of its cells (not sunk, not failed twice) are planned within their own cheap
  bound first, nearest first, 3 at most (`STAND_OTHER_TRIES`), with the same farmland drop rule; the first found is
  walked to and works the cells (`farm: no walk to the stand at x y z within 26 blocks; the stand at x y z reaches its
  cells within 20 (9 blocks)`, `stats.otherStands`); only when none is found does the long bound run.

## What the farm says

`!farm` replies with the start line, then (to the same speaker; lines said while it starts come after the start line):

| When | Line |
|---|---|
| first (greedy) | `farm: 57 farmland: 57 empty, 0 ripe, 0 growing; planting 57 with carrot`, or why nothing: `no farmland within 8 of x y z; nothing to do`, `no seed carried for 57 empty` |
| first (route) | the field line above; Track RF46: the cells to till and plant again (trampled, or farmland lost since an earlier run, with a hoe carried) count as to plant: `3 to plant (3 to till first)` (a Realm run said `0 to plant` with 3 lost cells it then tilled), and their seed counts in the needs |
| a deposit | `farm: inventory full, stored 1 408 carrot in the chest at x y z first (keeping 346 carrot to plant)` (`first` while nothing is planted or harvested yet), said after the deposit from what the chest took (`moved`); the stacks are planned again at the chest (drops picked up on the way count) and chosen by slot and item, so a stack the chest takes part of (onto a partial stack there) is stored whole; nothing stored: no line, the trip counts as failed |
| no chest | with a home set: the trip home (`inventory full: unloading at home, back in about 2 min`, docs/home.md "A full inventory is a trip home"), then back to the field and on, bone meal and a reserve of each seed (`seedReserve`) kept; no home or no room there: the run ends partly done, `farming stopped after 120 harvested: inventory full and no home chest has room: put a chest at home, or !home set`. Without the home logistics (the CLI farm task): `farm: inventory full and no chest within 24 to store the harvest in; waiting` (once) |
| another field | `farm: moving on to another field: 81 farmland, 30 blocks away at x y z (following: farmland found at the edge of a scan, within 64 of the start)`: a stand whose cells are not joined (at most 2 columns of other ground between) to the field worked before. Track RF45: a stand in no known field (a lost cell being tilled) says nothing and keeps the field worked, and a field that overlaps any field worked this run is no move (on a Realm the line came twice for the same field) |
| a take-back | `farm: out of carrot with 1 128 empty farmland left: taking up to 1 088 from the chest at x y z`, with none there `farm: none in the chest; taking up to 1 088 carrot from the home chests`, then `farm: took 576 carrot; planting on` |
| a refused walk | `farm: no walk to the stand at x y z without digging; trying the next one` |
| the end | `endLine()`: `farm: done, nothing left to harvest or plant: ...`, `farm: out of carrot: 1 128 empty farmland left (none in the chest, none at home)`, `farm: ... N empty farmland not planted after 3 tries`, `10 empty farmland left (not reached this run)`, `48 farmland left: the only way to them drops onto farmland (...)`, then `(2 trampled during the run, tilled and planted again)` and `; stepped down a terrace onto farmland 6 times (the only way)` when so, `farm: failed (reason)` |

The farm chore and `!farm new` pass no `say`: they stay quiet.

The end line goes to the game chat through `endShort()` (Track RF44, RF51): the whole `endLine()` when it is at most
`FARM_CHAT_BYTES` (80) bytes, else `farm: <head>; N harvested, M planted`, the head being the outcome's first part
(`done: 1 610 farmland, none empty`, or the first thing left and `and 2 more`), cut at `FARM_SHORT_BYTES` (160); the
whole line goes to the web panel and the log (chat/commands-farm.ts `onEnd(short, full)`, the full one at the `verbose`
level). On a Realm the done line of a terraced field was 326 characters in the game chat, and a small field's done line
of 124 bytes (bone meal and deposit trips counted) went whole under the old 160-byte rule; it is now `farm: done: 360
farmland, none empty; 4 harvested, 4 planted`.

### Bites

A bite under way holds the farm's hand (Track RF44, `FarmDeps.eating`: the survival kit's `EatController.busy`): the
harvest's dig, each planting batch, a single plant, the till and the bone meal click wait for it, `BITE_WAIT_TICKS` (80)
at most, the ticks counted in `stats.biteTicks` (the run's last log line: `N ticks waited for bites`). The kit's
automatic bite starts at a stand (no walk within `WALK_GAP_TICKS`), most often in the settle after a harvest, and a
planting from the held stack or a slot change cut it: on a Realm run 8 of 11 eat clicks were not started and 2 of 4
bites given up, the plantings of 59 and 62 carrots running between a bite's clicks. The eater's side (a full stack, the
held stack settled before the click) is in docs/movement.md "Using an item". e2e `rf44-farm-eat` on bds-home (a 14 x 12
field of ripe carrots, 20 carrots carried in one stack, the food held at 14, easy, 3 runs): on 1e44c4d4 16 clicks, 14
not started by the server, 1 bite eaten, 4 given up (cut by the farm's plantings or not started after the retries);
now 10 clicks, 5 not started, 5 eaten, none given up, at most 2 corrections a run. The 5 not started were the first
click of a bite: the server drops the first click into the air after a use on a block (a planting, a break), and in a
farm run every bite comes after one. Track RF48 sends a throwaway click with the bite's then (docs/movement.md "Using an
item"): 3 runs, 11 clicks, 1 not started (a session's first click), 10 eaten, none given up.

## Seeds: kept, taken back, counted

A deposit that kept one stack of each seed (of each seed item the largest stack stayed) let a run with many carrots by
a large field plant 64 cells and end `nothing left to harvest or plant` with about 1 100 cells empty and the carrots in
the chest it had just filled. So:

- **wants**: every scan (or the route's reading of the whole field) counts the empty farmland by the seed it wants (its
  crop, the field's commonest, else the seed planted most this run, else the one carried most);
- **the deposit** (`depositPlan`, pure): first the produce that is no seed (wheat, beetroot, poisonous potatoes), all of
  it; then of each seed every stack beyond what the wants need (`seedStacks`: the largest stack always stays, the
  margin for the harvests' replanting); then, only while fewer than `minFreeSlots` are free, the smallest wanted stacks
  (never a seed's last). Tools, blocks and the rest stay. (Storing the surplus only until `minFreeSlots` + 2 slots were
  free kept 19 stacks: `keeping 1 216 carrot to plant` at each of 7 deposits on a field with few empty cells);
- **the stash** at the end of a `!farm` run done (`stash`, set by `!farm`; a `!get` of a crop clears it, the farm chore never sets it):
  the seeds beyond what the cells left empty want, the largest stack kept, go into the field's chest (the one the run
  used, else one near the field; never a trip home): `farm: stored 81 carrot the field needs no more in the chest at x y z
  (keeping 64 carrot)`. The produce stays carried (a loaf needs its wheat). A chest the run chose that is no use (no
  way to it within the chest walk's bound, it did not open, it took nothing) is dropped as a deposit drops it (Track
  PF1's `dropChest`) and the next nearest one tried, up to `CHEST_CHOICES` (Track RF40: on the Realm the nearest chest,
  17 blocks off as the crow flies, stood in a house beyond the field's wall, the walk round longer than the bound, 129
  blocks, and the run ended `the seeds left were not stored`); a chest the owner named is tried once. Track RF46 (a
  Realm run ended 65 blocks from home with 206 carrots over the keep and no line: its chests stood 26 to 30 off the
  start, outside `findChest`'s radius + 16 of the start and of the bot): past `findChest` the stash takes
  `stashChest`: a chest the run stored the field's produce in (its deposits, and the containers its trips home stored
  produce in: `TripResult.into`), else a container the home logistics remember (`FarmDeps.chests`, the home control's
  chest memory) within `FIELD_CHEST_NEAR` (16) across and `FIELD_CHEST_DY` (16) up or down of the farmland the run saw,
  no shulker box, not dropped this run or refused by an earlier one, not remembered full with no room for the seeds, and
  still a chest or barrel where the world shows it; nearest to the bot first (logged `farm: using the chest at x y z for
  the seeds left (stored in this run | a known one near the field)`; with none, `farm: no chest near the field for the
  seeds left (N remembered containers near it: x y z full, ...)` names each one passed and why). Track RF50 (a Realm run
  ended by the field's far end; `findChest` chose a hut's chest 21 off as the crow flies, a 118.7-block walk round the
  field's wall, which took 85 and was full, and the stash stopped there: 850 over the keep stayed carried with no line
  and no walk home, while the run's own field chest had room): the stash goes on until the surplus is stored or no
  chest is left (`stashNext`, up to `CHEST_CHOICES`): the chest in use, else `stashChest('run')` (the run's own chests:
  a field chest the run used is nearer the field than a far pick by `findChest`), else `findChest`, else
  `stashChest('known')`. A chest that took part and has no room for the rest is said (`farm: stored 85 carrot in the
  chest at x y z; 850 carrot more to store`) and dropped (`it took only part`), and the next one taken; a store clears
  an earlier `deposit: container_full` from `lastError`. What stays carried after the last chest is said with what comes next
  (`FarmOptions.afterStash`, chat/commands-farm.ts `afterStashOf`): `farm: 206 carrot over what I keep not stored: <why>`
  (`<why>`: `no chest near the field`, `the chest at x y z is full`, `2 chests tried, the chest at x y z took only part`)
  and `; I take them home` (out of the home area within the trip's cap: the caller walks home, `returnHome` with
  `unstashedWhy`, `FarmTask.unstashed`), `; the home chore stores them` (in the home area) or `; home is too far to
  walk them there (!home go)`; no home: no tail;
- **the take-back** (`refill`, `!farm` only): with empty cells left whose seed none is carried of, the farm walks to its
  chest and takes that seed (`ChestSkill.take`, nothing dug on the way), else from the home chests by the home
  logistics' `takeLoose` (one visit a chest, `minFreeSlots` left free), as much as the cells want and the room allows
  (at least a stack when a slot is free). A seed none was found of is not asked again in the run (a wait clears it);
- **the end** counts what is left empty and why; `nothing left to harvest or plant` only when no empty cell is left.

The stash and the end's deposit store to the item where the chest skill can (Track RF44, `surplusMoves`, pure; the
`depositSlots` skill): of each seed what is over the field's wants and the kept reserve, whichever is more (without keep
rules the largest stack), the smallest stacks first, the last one in part. The stack rule left 96 carrots in two stacks
carried against a reserve of 64 (both stacks under 64), and the idle unload later walked 81 blocks to the field's chest
for the 32 over.

## Following the field

`follow` (FarmOptions), the default for `!farm` in the greedy loop. The owner's ask: find the nearest crops, harvest
and replant them, and keep going as more come into view, until nothing is ready to harvest and no empty farmland can
be planted.

- **Scan centres** (`areas`): the start, then every place the bot worked from, and farmland found within 1 of a scan's
  edge (the field goes on there). A new centre within half the radius of another, farther than `maxRange`
  (`FARM_FOLLOW_RANGE`, 64) from the start, or past `FARM_FOLLOW_AREAS` (128; was 32, a big field filled them) is not
  added. Each pass scans around every centre and works the union (cells counted once): a strip 30 long is worked end to
  end with radius 3.
- **Planting**: an empty cell gets the crop remembered for it (or the field's most common crop) when its seed is
  carried, else the seed carried most, so an empty field is planted and a field whose own seed ran out gets what the
  bot has.
- **The end**: no harvest, plant or bone meal work left in any centre: drops are collected around the bot, then the
  job ends `done` (no waiting for crops to grow).
- **Each cell once** (Track RF43): the run notes the first time it sees each cell (`once`, applied to every scan);
  only a crop ripe at that first sight is harvest work (`owed`), a crop that ripens later is counted as growing
  (`ripeLater`). On the Realm (check 40) `!farm 8` on a field of 1 611 farmland made 16 passes in 38 minutes, the later
  ones for the 9 to 46 cells ripened since the pass before (the field ripened about as fast as the bot worked it:
  about 34 cells a minute, a pass about 47 min), and the second run was stopped by hand after 27 minutes. Now one
  pass does the field and the run ends (then the end check and the late look as before); the end line says what it
  left: `farm: done, every cell worked once: 1 611 farmland, none empty; 212 ripened during the run, left for the next
  one`. Empty cells, trampled ones and bone meal are work whenever they are seen; `wait` (no follow) harvests what
  ripens as before. The deposit chest is looked for around the start, then around the
  bot.
- `!farm status` shows `following (N areas)`. `!get wheat` drives the same `!farm` and gets its done line.

## The greedy loop (`FarmTask`)

Each pass: inventory check -> scan -> work -> stand -> act:

- **Inventory full** (fewer than `minFreeSlots`, 2, free slots and something to deposit): walk to the chest
  (`opts.chest`, else the nearest chest or barrel within radius + 16 of the centre), open, deposit what `depositPlan`
  chooses ("Seeds: kept, taken back, counted": the produce that is no seed, then only the seed stacks the empty
  farmland does not want; anything else, e.g. tools and blocks, stays), close. No chest: state `full`, re-check after
  `waitTicks`. Track PF1: a chest the farm chose itself that no walk gets to (`no way to it`; a walk cut by a stop or a
  fight does not count: Track RF59, `walkToChest`, `CHEST_WALK_CUTS` 1: a walk ended `interrupted` or by the pause
  waits for the pause to end (`pauseOver`) and walks again once; cut again, the trip returns with `walkCut` set, the
  chest stays in the choice and nothing is recorded; the end stash waits out a pause too and says `fights cut the walk
  to the chest at x y z 2 times`; on the Realm a fight-cut walk had dropped the chest with `no way to it` and the end
  line said `(goto chest: ... failed (interrupted))`), that does not open, or that takes nothing is dropped for the run (`dropChest`, `badChests`,
  logged `farm: not the chest at x y z (no way to it): the next deposit goes to another one`) and the next deposit goes
  to the nearest other one (`findChest` takes the nearest `CHEST_CHOICES` 8 round the centre, then round the body, and
  the chests the run stored in near the field, then weighs them by their walk: below);
  with none left the run stops at once (`depositStop`, the home trip when a home is set) instead of after three failed
  trips. A chest named with `opts.chest` is never dropped (three failures stop the run, as before). On a Realm the
  nearest chest to a terraced field stood in a house the walk's bound did not reach: three walks to it and `farm: failed
  (deposit failed 3 times in a row)` after 909 harvested, with a reachable chest 20 blocks off.
- **Scan** the farmland within the radius (x and z, 4 up / down); empty cells get the crop last seen there (memory per
  farmland block), else the field's most common crop.
- **Work**: harvest mature crops; plant empty cells whose seed is carried; bone meal growing crops when `useBoneMeal()`
  (default true, read every pass) and bone meal is carried. A cell that failed 3 times is left alone until the next
  wait. A stand where nothing got done counts as a failed one (two and it is left: on a dry 3 x 3 plot the only stand
  off the farmland was the middle, its planting of the cell next to the body was refused before any click, and the
  loop chose the same stand for ever).
- **Act** at the chosen cell, everything in reach from where the body actually stopped: harvest every mature crop in
  one batch; bone meal each growing crop until mature (at most 8 uses), then harvest it; plant the empty cells in one
  batch a seed (after the wait for a fresh seed drop within pickup range, next part); pick the drops within 6 blocks
  up on one walk ("Drops picked up on one walk"); plant what is still empty, from the stand again when the walk ended
  off it. Harvest comes first and planting after.
- **Nothing to do**: collect drops still lying in the field, then following: `done`; else (`wait`) state `waiting` and
  re-scan after `waitTicks` (1200) until `stop()`. With bone meal on, replanted crops are bone-mealed in the next passes
  until the bone meal is gone.

The bot works the middle of the field standing on the farmland (one stand reaches about 60 cells) and the edges from
the rim.

## Rejected plantings and the pickup race

BDS refused (`rejected`) plantings into cells next to the body and some right after harvests while drops were being
picked up: cells the body (+0.15) touches are not planted from there, and a `rejected` planting is retried once after 3
ticks (`stats.plantRetries`).

The cause of the rest (decision 0021): the click carries the held stack (count, stack id) and the server compares it
with the slot when it processes the click. Harvest drops are picked up about 10 ticks after they spawn; when such a
pickup merges into the held seed stack in the server tick before the click is read, the stacks differ and the click is
refused (`update_block` with the old block, then a full inventory resync). The client model was current when the click
was built (the server decides the pickup 1 to 2 ticks later), so refreshing the held item cannot fix it alone. Fix:

1. the farmer harvests everything in reach first and plants afterwards (the nearby drops are picked up meanwhile), and
   before each planting waits (at most `SETTLE_TICKS` 16) while a **fresh** drop (seen less than 1 s ago) of that seed
   lies within 2 blocks of the body (`stats.settleTicks`); old drops out of the server's pickup range do not count;
2. PlaceSkill re-checks the slot and the selection right before the click and selects again when the stack moved
   (stale-model cases); the held item is built from the slot at that moment;
3. the single retry after a `rejected` stays as a safety net (`stats.plantRejected` counts them).

A batch planting right after a large batch harvest still races the pickups (Track RF48). On a Realm farm run two
batches logged `place: 8 of 64 carrot in 9 ticks (8 a tick), 56 not: rejected` and `16 of 38 ..., 22 not: rejected`,
each within a second of a harvest of 68 and 37 crops: the settle waits at most 16 ticks, the first tick's clicks (8
and 16) were taken, every later one refused (the held count they named was no longer the server's). The refusals were
real (each refused cell read air and was planted by the batches of a later pass, 30 s later; no harvest came between),
but the run said only `farm: plant carrot at x y z: rejected` for each and `78 plantings rejected` at the end, never
that they were planted after. Now:

- `placeMany` with `haltOnReject` (the farm sets it) clicks nothing once a click of the call is refused: every later
  click names the same stale stack (the server's resync comes after its refusal). The cells not clicked fail `halted`;
  on the Realm the answer comes 2 to 3 ticks after the click, so a few ticks of clicks still go out (`plantHalted`).
- the refused and halted cells of a batch go into one more batch from the same stand after `REJECT_RESYNC_TICKS` (3)
  ticks and the settle, said in one line: `farm: 3 carrot plantings refused by the server, 48 not clicked after it (the
  held stack changed under the clicks: a pickup); planting 51 again from here`. A cell that fails that batch too is
  logged as before (`farm: plant carrot at x y z: rejected again (left for a later pass)`) and left for a later pass.
- `plantRejected` counts the server's refusals only (a halted cell is none), `plantAgain` the cells the batch after
  planted, and the end line says both: `... 3 plantings rejected (51 planted again at once), ...`.

The final collect uses the field square's circumradius (`ceil((radius + 2) x sqrt 2)`, 9 for radius 4): a circle of
the square's own radius (6) missed a corner drop up to 6.4 away (`dropsNear` looks in a square).

## Drops picked up on one walk

The server picks an item up when it lies in the body's box grown by 1 block sideways (about 1.3 from the body's
centre). A walk to each drop (the `collect` skill: nearest first, a stop and a short wait at each) cost about 12 ticks
a drop; on a 9 x 9 field the pickups took a third of the job's ticks. The farmer's own sweep (`sweepDrops`) instead:

- takes the farm's drops (`FARM_ITEMS`, only those the inventory has room for) within 6 of where it stands;
- walks them in rows (`sweepRows`): the drops are cut into bands 3 wide (`SWEEP_COVER` 1 to each side of a middle
  line), laid along x or z at the offset that gives the shortest walk (the bands' lengths, the steps between them and
  `SWEEP_BAND_COST` 2 blocks a band for its stop; a tie goes along the longer side: one drop on a field's rim makes a
  band a block longer rather than a fourth band), and each band is one straight walk along its middle line,
  from a cell next to its first drop to a cell next to its last (a cell a body stands in, its floor within 1.5 of the
  drop's height, looked for up to 2 cells inward). The bands go to and fro, the nearer one first, so a 9 x 9 field is
  three walks along it. A band end with no cell to stand in (water, a wall) gives no walk;
- then, for the drops the rows left (`sweepCells`): the fewest cells whose 3 x 3 covers them all (greedy, the most
  drops first, ties to the nearer cell), walked nearest first and the walk shortened (`shortenWalk`, 2-opt). A row
  or cell whose drops are gone already (picked up on the way) is passed over;
- each walk is a block goal with the farm's rules (no fall onto farmland, no dig, the near bound), so it never tramples;
- waits after the rows and at the end at most `SWEEP_SETTLE` (4) ticks while a listed drop lies within 1.5 of the
  body (the server hands an item over a tick or two after the touch);
- counts what came into the inventory, per item, as collected (`stats.sweeps` counts the sweeps).

What no cell covers (a drop over water, on a ledge) is left to the plain `collect` after it, as before; the end of the
job sweeps first too. A sweep that ended away from the stand walks back to it when cells of that stand are still empty
and in its reach (the seeds came with the drops), and plants them from there.

## A starter farm

`!farm` works farmland that exists; `!farm new [n]` makes a plot first, then `!farm` (and the farm chore) work it. n is
odd, 3 to 9 (default 9): one water source keeps farmland moist up to 4 cells away, so a 9 x 9 round one water cell (80
cells to plant) is the largest plot one bucket waters.

```
!farm new 5
farm new: a 5x5 plot round 13 -61 2 (7 from home; 0 of 24 tilled already, no water yet)
farm new: done in 43 s: 24 of 24 tilled, 24 planted (0 seeds from 0 grass), water poured; 23 of 23 fences and the gate; !farm harvests it (farmFood off: no farm chore)
```

**The site** (`skills/farm/plot.ts`, pure, unit-tested): the nearest n x n of `grass_block`, `dirt` or a path (or
farmland already) at one height round the anchor (home, else where the bot stands) within 24 blocks, with air or a
plant a hand clears (grass, a flower, leaf litter) over each cell and air or a plant over that, a full block under the
middle and a floor under every cell of the ring one out (the fence line; a solid block there holds the line as it is,
and so does a fence or a gate: a fence post has collision boxes but is not a full block, and refusing it had laid out a
second plot next to the first). No plot cell within 3 of the anchor, no built block. The owner's builds are never
touched: inside `protectRadius` of home the plot may lie only when the base is the bot's own (no built block within
protectRadius of home but a bed, a crafting table, a furnace and the fence of its own farm); else every plot cell lies
past protectRadius + 2, and the start line says why
(`outside the base: 3 built blocks within 48 of home, oak_planks at x y z`). Built blocks more than 8 under home do not count: a farm on the surface touches no cellar, and the world
generates "built" kinds deep down (the `raw_copper_block` and raw iron blocks of large ore veins). A refusal names the
commonest reasons with their counts (`no 9x9 site of flat grass or dirt within 24 of home (<n> tried: something over
the ground <n>, not grass or dirt <n>, ...); try a smaller n`).

**The work**, in order (`skills/farm/setup.ts`, a user process `farmnew` that guard, flee and night take control from;
a resume goes on with the step it was in, and each step looks at the world again):

| Step | What |
|---|---|
| hoe | with none carried, the obtain job ([../early-game.md](../early-game.md)) gets a stone hoe, else a wooden one |
| seeds | the bot walks to the plot first when it is more than 24 off (the hoe's log trip can end out of range of the plot's chunks: 120 blocks for logs left the seed step searching unloaded chunks); short and tall grass, ferns and large ferns within 24 of the plot broken (wheat seeds drop from 1 in 8), every one in reach of a stand before the next walk, and the drops picked up, until there is a seed for every cell without a crop, none is left, or 150 s; with none left within 24 and time left, out to 48 ("Seeds for the plot") |
| water | the empty bucket filled at surface water seen or found ("Water for the plot"), the walk back to the middle, the middle dug (up to 3 tries: one dig had timed out and the plot stayed dry) and the bucket emptied into it; with no bucket or no water the plot stays dry (crops grow, slower) and the end line says why |
| clear, till | the plants on the soil dug (the hoe refuses a covered cell), each cell clicked with the best hoe carried; on a dry plot only as many cells as there are seeds carried (bare dry farmland turns back to dirt), the count read off the world |
| plant | the farmer's loop (following the field, as `!farm`) plants the farmland with the seeds carried |
| fence | the fences for the free rim cells and a gate, from the obtain job, placed round the plot, the gate in the side facing home; after the planting, so a wood trip does not hold the crops back. The wood: a kind carried that covers the whole fence (planks, or logs at 4 planks each), else the commonest logs within 32 of the plot, else the kind carried most, else oak (`oak_fence` and `fence_gate`, `birch_fence` and `birch_fence_gate`, ...). A try that ends short is followed by one more from the wood carried then, of mixed kinds if no one kind makes it all (`mixedFence`: the gate from the kind carried most, then each kind's posts as far as its own planks go; posts of different woods join). A fence or a gate on the line is never a free cell (an open gate has no collision box). A place refused before any click (`in_body`: the bot on the last free cell of the line) makes the bot step two cells off the line; a cell refused 3 times is left, and the step ends after 3 passes per line cell |
| home | the walk home, when home is set |

The `farm` waypoint marks the water cell (the plot's size is read back off the farmland round it). Run again, it does
what is left: on a plot set up, 1 s (`24 of 24 tilled, 0 planted ..., water already; no fence needed`). `!farm stop`
stops it, `!farm status` adds its step and the farm chore's state.

### The farm chore and bread

`farmFood`, off by default. With it on, the farm chore (`tasks/process/farm-new.ts`, PRIORITY.chore, process name
`farmchore`, not `farm`, which is `!farm`'s own) works the bot's own farm by day with no user process and the food
chore idle, when the `farm` waypoint is within 64: when 16 crops are ripe (or a quarter of the crops when they are
fewer than 64: a watered plot keeps all its cells tilled but plants only the seeds carried), or the food carried is
under `foodMin` and the ripe crops and the wheat carried make a loaf (3). It harvests and replants the plot with the
farmer's loop, then walks to the cells beside the middle water (the pickup box reaches 1.3 out), picks up the drops
that fell into it, and works the field again when it did, so the seeds plant the bare cells. Then it walks out of the
plot (inside a fenced plot every cell round the feet is a crop or a fence, so a crafting table has no room) and crafts
all the wheat into bread (3 wheat a loaf, 5 food points; a crafting table carried or crafted, set down and picked up
again), then walks home. After a run that harvested nothing it looks again after 5 minutes. While the farm can feed the
bot (a loaf from the ripe crops and the wheat carried, a run going) the food chore starts no hunt; it hunts when the
farm has nothing to give; one ripe crop alone does not start a run while food is short. Off by default: it digs crops
and places seeds by itself.

The seed top-up: with nothing to harvest and 8 or more farmland cells bare (no crop on them), the chore breaks plants
within 40 of the plot for up to 60 s and the farmer's loop plants what it got (`farm chore: 22 of 80 cells bare, 0
seeds carried: seeds for the bare cells`); at most once every 10 minutes. With seeds carried for them it breaks nothing
and plants. A harvest that is due goes first. A watered plot keeps all its cells tilled whatever the seeds were, so
this is how its bare cells fill without waiting for the harvests' seeds.

### Water for the plot

The rules (`skills/farm/water.ts`, pure, unit-tested), for any world:

| Rule | What |
|---|---|
| surface water | a still source with no water on it and the cells above it open (air, plants, leaves) for 24 and up to the plot's height plus 8. Caves are left out: a cave can be more than 24 high, and a pool reached through a cave strands the bot below the plot |
| pools | the sources grouped (within 4 on x and z, 2 on y), nearest the plot first; one try a pool (a walk to its nearest cell, then a click on a source in reach), at most 4 before the search and 4 more during it |
| seen | the loaded blocks within 160 of the bot are read first-hand; with the world cache, a column its map layer remembers with water on top is a candidate up to 256 from the plot, and the walk there decides |
| search | with nothing known within 256: out 96 from the plot along +x, +z, -x, -z, 32 at a time, a look after each step (the server loads the chunks round the bot as it walks); at most 300 s |
| back | the walk back to the middle is tried once more with a looser goal and twice the time when it ends out of reach; still out of reach, the plot stays dry, the water is kept, and a rerun pours |

The end line always says wet or dry and why:

| End line | When |
|---|---|
| `water poured (filled 17 off)` | a loaded pool 17 from the plot |
| `water poured (filled 161 off, seen before)` | a pool the cache remembered |
| `water poured (filled 236 off, walked 227 looking)` | found on the search walk |
| `water poured (carried)` | a water bucket was carried |
| `water dry (none seen within 256, walked 529 looking)` | nothing found |
| `water dry (2 tried, none reached, nearest 21 off, walked N)` | pools known, none reached |
| `water dry (water carried, not back at the plot (reason))` | the bucket is full, the middle out of reach |
| `water dry (no bucket)`, `water dry (not poured (reason))` | no bucket; the pour refused and no water showed within 2 s |

After a pour that does not show at once the job looks at the middle again every 500 ms for up to 2 s before it calls
the plot dry: a pour answered `rejected` whose water shows within 2 s counts as poured and is logged (`the pour read
rejected; the water showed within 500 ms`). Water carried on a trip that crosses dusk is part of the `farmnew`
process, so the night process takes control from it as from any user process; the resume runs the water step again
from where the bot is.

Dropped (decision 0105): filling the bucket whenever a job passes water (it touches every walk for one bucket, and the
world cache already remembers the water those walks saw); siting the plot by the water (the site rules stay; the fetch
is paid once); an endless water source at home (one plot needs one bucket).

### Seeds for the plot

Wheat seeds come from short grass, tall grass, ferns and large ferns, 1 in 8 a plant on BDS (the e2e fern case: 201
ferns gave 25 seeds). The set-up's seed step breaks every plant in reach of a stand before it walks to the next, and
when none is left within 24 of the plot with time left it goes on out to 48 (a mountain plot had 11 plants within 24).
The step stays capped at 150 s: it breaks about 1.2 plants a second on a fresh world either way (146 to 216 in the 150
s), so more time would delay the planting; the farm chore's top-up fills the rest of a watered plot later.

Fresh-world runs: [../early-game.md](../early-game.md) "A farm".

## Truth commands

`packs/truth/src/farm.ts`:

| Command | Args | `data` on success |
|---|---|---|
| `field` | `x y z w d crop growth [moist]` | `{from, to, cells, crop, growth, moist}`: farmland (`moisturized_amount` = moist, default 7) on x..x+w-1, z..z+d-1 at y, `crop` (`none` = air) with `growth` at y + 1; at most 1024 cells |
| `crops` | `x y z w d` | `{w, d, soil[], crop[], growth[], soilCounts, cropCounts}`: per cell (x fastest, then z) the block at y and the crop at y + 1 (`null` / -1 when air) |

## Tests

| Test | What |
|---|---|
| `bot/test/unit/skills/farm.test.ts` | crops and growth, field scan and crop memory, reaches (the 9-wide field's middle), floors, `routeTramples`; the loop with a fake world and skills: 3 x 3 harvest + replant from off-field cells, bone meal on / off, deposit when full keeping one seed stack, a trampling route refused, stop; `!farm` / `!mine` parsing; harvest-first order and the pickup wait, pause / resume, `FarmProcess` paused by a fake guard and resumed, `!stop`; a stand where nothing got done; the batch harvest and planting (never an unripe crop, the seed onto the farmland's top, a refused break or planting not counted, a cell with no face planted alone), `sweepCells` and the sweep of a stand's drops |
| `bot/test/e2e/farm-field.test.ts` | the 9 x 9 wheat field, two cycles, chest deposit when full, bone meal (decision 0016 "Measured: farming") |
| `bot/test/e2e/farm-sneak-land.test.ts` (probe) | drops off 1- and 2-block ledges onto fresh farmland with and without sneak held in the air; prints trampled / tries per condition (env `SNEAK_TRIES`, default 12) |
| `bot/test/unit/skills/farm-new.test.ts` | the plot site (flat, covers, soil, built blocks, no floor, the rim, a farm set up before, the protected base), `ownBase`, `!farm new` words, fence names, the plot job's phases on a fake world (pond water, dry, no hoe, no seeds, a pause), the farm chore's trigger and `canFeed` |
| `bot/test/e2e/early-farm.test.ts` | `!farm new` 5 x 5 with water, fences and gate; the farm chore and bread; no hoe and no fences (crafted); not the bot's own base; seeds from grass (env `CRAFT_BDS_*`, a flat world) |
| `bot/test/unit/skills/farm-water.test.ts` | surface water and caves, pools, a pool under the plot with water 23 off, a pool not reached, remembered water, the search walk, nothing within 256, none reached, the walk back out of reach, a cancel; seeds from one stand, ferns, the wide ring; the farm chore's seed top-up |
| `bot/test/e2e/early-farm-water.test.ts` | water: a sealed pool under the plot and a pond 20 off, a pond 117 off, a pond 222 off remembered by the world cache, a pond 236 off found by the search walk, none within 256, a pour answered `rejected`; seeds: ferns, a 9 x 9 in dense grass; the chore's top-up (env `CRAFT_BDS_*`, `E8_CASES`, `E8_BEFORE=1` records without asserting) |
| `bot/test/unit/skills/farm-route.test.ts` | `depositPlan`, a full inventory by a field larger than a stack, the take-back from the chest and home, the end lines, a partial plan refused, every plan bounded and no walk digging, a goto with no way, `isSunk` and `wayBound`, the hole in the field, the walk to a far field, the lines said and their order, a move to another field, `fieldOf`, `!farm` options; `floodField` (gaps, fences, the frontier, the range) and `planRoute` (coverage, the serpentine, off-farmland, a sunk stand, uncovered); the route runner on a field with a water line and a path, round a water hole, a cell broken after its stand, the field growing as it loads |
| `bot/test/unit/skills/farm-terraces.test.ts` | Tracks FM1, RF37 and RF38: the real FarmTask, the real planner (findPath on a GenWorld) and the real farmland watch on a terraced field, falls onto farmland trampling (the sim: `skills/farm-sim.ts`): deposits from the top terrace walk round by the stair, nothing trampled; no stair and a hoe: steps down to the chest, the whole field done; the field not full: with a hoe every terrace worked, with none the top one and the rest left and said; the top terrace's stands reached from the chest by jumps up the terraces; the sweep passes over a level no walk reaches, and with a hoe steps down to it; two-block terraces stop with the plain line, nothing trampled |
| `bot/test/unit/rf38.test.ts` | Track RF38: the planner's farmland price (a way round within it, the landing without one, a goal on the landing cell and past it alike, a bound under the price), the navigator's options; the farmland watch (tilled and planted, no hoe or seed noted once, not the walk's, a farm landing's seed, a real goto held while it works); `landingChoices`; the Realm check's field (`fixtures/terrace-field.json`) with the real FarmTask; the end line's empty count; the collect's level skip |
| `bot/test/e2e/rf38-farmland.test.ts` | Track RF38 on bds-home: the Realm field's part rebuilt from the fixture: `!farm` with a hoe works both terraces, no farmland lost; a plain `!goto` down a terrace walks round to a way onto dirt; with no other way a trampled cell tilled and planted again, with no hoe noted once; `steps` (Track RF40): `!farm` from T2 onto a ripe T1 until a landing tramples, each run done with every step counted and landed on the cell its line names, the trampled one mended and counted (`RF38_BEFORE=1` notes a base run) |
| `bot/test/unit/rf40.test.ts` | Track RF40: the creeping step off a ledge (`creepDrops`) touches down in the cell planned, a plain walk's a cell on; on the Realm check's field (`fixtures/terrace-field.json`, loader `skills/terrace-field.ts`) a landing that tramples and ends its goto `unreachable` is a step made, mended and counted, one a cell past the planned one named and both cells planted, a step that never left the take-off says why with a hoe; `stepsLine`; the watch's touchdowns; the run-end stash takes the next chest when the nearest has no way |
| `bot/test/unit/rf41.test.ts`, `bot/test/e2e/rf41-farm.test.ts` (`RF41_RUNS`, `RF41_NOTES=<file>`) | Track RF41: the farmland watch takes a trample whose update comes after the body moved on, or of the cell beside the one it landed on, not one the body never stood over or left more than 20 ticks before; a cell trampled on the walk to the chest after the end check: with a hoe the run goes back and the end line is true, without one the end line says it (the farm sim); the chest read as it closes, the pen lure (food.md) and the enchantment names. e2e on bds-home: a 6 x 6 field, a cell set to dirt while the run walks to the chest after it: tilled and planted, 4 of 4 (on 21532652 left as dirt with `none empty`) |
| `bot/test/unit/rf43.test.ts` | Track RF43: a field that ripens as it is worked (15 crops ripened every 20 harvests): the run ends `done` with each ripe crop harvested once and the rest said, `wait` as before; `routeSeconds` against the Realm's two runs; a full double chest said full and dropped with its other half, the walled chest dropped, home taken, and with no home the stop line naming each chest; the watch's causes (a zombie, empty dry farmland, nobody, the bot with no walk), `bodyOver`, `bodiesOf`; a zombie's trample mid-run said, mended and counted by a mob, a dried cell likewise; `tilledText`; the late look's cell counted after the end check; a stopped run's empty farmland said. 11 of 12 fail on 8de951b0 (the `wait` case passes) |
| `bot/test/unit/rf44.test.ts` | Track RF44: the eater's full stack and the settle before a click (pickups into the held stack, a fresh drop in reach); the farm's hand holding while a bite runs; `surplusMoves`; `endShort`; the idle unload's near chest for a stack or less; the tidy with a hotbar of kept kit, and refused before its walk with no slot to free; `lostFarmlandAt` and the field with a dirt cell inside (Track RF45: left as dirt, never seen as farmland); `homeThere`, `homeLooseCounts`, `planChain` `extra`, `homeIngredients`. 17 of 18 fail on 1e44c4d4 (the rules-alone unload case passes there by design) |
| `bot/test/unit/rf45.test.ts` | Track RF45: the farmland record (seen, kept, forgotten, a refused chest's expiry, the file after a restart, a dimension's file); the owner's step cells (dirt with farmland on four sides) left over two runs; cells a first run saw lost after it (a corner, an inner cell) tilled, planted and named after a restart, one made stone forgotten, the ended run's listener promising nothing; no hoe: named; the watch's `onMended`; a mend during the run counted, one after it not; a chest with no way kept out of the next run after a restart and out of the end detail; `noteFieldMove`; the `!get` start line from home, `slotsWith`; `!stock` with boxes in one of two chests; the home chore's walk home after a job; `othersWindow`. 12 of 13 fail on 73e081f2 (bot/src reverted, the new record module kept: its own case passes); so does the RF45 case in `skills/m10-rules.test.ts` (the idle walk home past a zombie with no way) |
| `bot/test/e2e/rf45-farm-dirt.test.ts` (`RF45_BEFORE=1`, `RF45_NOTES=<file>`) | Track RF45 on bds-home: an 11 x 9 field of ripe carrots with 3 step cells of dirt (farmland on four sides) and an iron hoe: `!farm` leaves the steps dirt and says nothing of them; two cells it worked (an inner one, the corner) set to dirt after it: the idle listener says the next run tills them, the next `!farm` tills and plants both and names them in the end line, the steps still dirt |
| `bot/test/e2e/rf44-farm-eat.test.ts` (`RF44_ROUNDS`, `RF44_BEFORE=1`, `RF44_NOTES=<file>`) | Track RF44 on bds-home: `!farm` on a 14 x 12 field of ripe carrots with 20 carrots carried in one stack and the food held at 14: clicks, clicks not started, bites eaten and given up (see "Bites") |
| `bot/test/unit/skills/farm.test.ts`, `skills/place-skill.test.ts`, `rf48.test.ts` | Track RF48: a planting batch with a refusal planted again at once from the same stand (counts, the line, the end line); `placeMany` with `haltOnReject` clicks nothing after a refusal; a bite after a use on a block sent with a throwaway click first, `Connection.lastClick` |
| `bot/test/unit/rf51.test.ts`, `bot/test/e2e/rf51-terrace.test.ts` (`RF51_RUNS`, `RF51_BEFORE=1`) | Track RF51: levels by height (a drop on a full block one terrace down is not the body's level), one level memory for the farm's sweeps and collects within 8 blocks, the pickups' walks with no dig and no hurting fall, the sweep's one walk; another route stand within its cheap bound before the long bound; the use scale's mean; the box before the walk with a full hotbar; the end line in chat at 80 bytes; on the sim and fakes. On bds-home: Track RF38's terraced field (`test/e2e/terrace-field.ts`, shared with `rf38-farmland`) ripe on both terraces, `!farm` runs: 23 walks `unreachable` in 3 runs and 1 plan with digging or a hurting fall, 85 s a run, every cell done (on 3246e672 43 and 73, 88 s) |
| `bot/test/unit/rf57.test.ts` ("8") | Track RF57: a refused double chest's other half (paired by its block entity) is not chosen by `findChest`; another chest is |
| `bot/test/unit/rf55.test.ts`, `bot/test/e2e/rf55.test.ts` (`RF55_ONLY=chest,bite`, `RF55_BEFORE=1`) | Track RF55: the chest by its walk (a chest nearer in a line in a yard with its gate on the far side, another a short walk off: every deposit to the short walk, the yard's chest never walked to; with no planner the line as before), one skip line per double chest; bds-home: the walk to the chest 14.2 blocks against 30.0 |
| `bot/test/unit/rf50.test.ts`, `bot/test/e2e/rf50.test.ts` (`RF50_ONLY=stash,forecast,getback,useend,corner`, `RF50_RUNS`, `RF50_BEFORE=1`, `RF50_LOG=1`) | Track RF50: the end stash after a chest that took only part goes on to the next (a remembered chest near the field), says what stays carried after the last, takes the run's own chest before one in view; the forecast of a deposit's full stacks and the box taken first; `!get` out of a box at its chest; a bite the server ends after the let-go re-slowed, the server's pace in a bite learnt from a steady correction, the step-up unchanged by a use; on fakes. On bds-home: `stash` (a chest in view with room for 24, the rest to a remembered one), `forecast`, `getback`, `useend` (the server's end against the let-go), `corner` (an open door crossed with and without a bite) |
| `bot/test/unit/rf46.test.ts` | Track RF46: the input loop slows a bite only from the server's start (pending walks at its pace, a refusal replays nothing, a start re-simulates the inputs since the click, a late start, a correction while pending kept, a bite let go before its start); the eater's click `CLICK_AFTER_SWITCH` inputs after a switch; the end's stash to a remembered chest near the field, to a chest a trip home stored in, and the line with what comes next; the start line's cells to till; the unload's box before the walk, the tidy's put-back, `unloadShort` |
| `bot/test/e2e/rf46-farm-stash.test.ts` (`RF46_BEFORE=1`, `RF46_NOTES=<file>`) | Track RF46 on bds-home: `!farm 4` on an 8 x 8 field of ripe carrots; a chest 16 and 16 off the far corner in the home logistics' chest memory takes the carrots over the keep; with no chest and home 40 off, the end's line says why and the bot walks home |
| `bot/test/e2e/rf46-farm-bite.test.ts` (`RF46_N`, `RF46_ONLY=walk,drop,silent,farm`, `RF46_BEFORE=1`, `RF46_NOTES=<file>`) | Track RF46 on bds-home: bites with a switch to the food's slot 12 ticks into 40-block walks (`drop`: the first click kept from the server; `silent`: the same on walks with no sprint, so no flags packet answers it, as on the Realm), and a farm run's bites (rf44-farm-eat's field): bites eaten, first clicks not started, the corrections whose input lay in a bite (none over 0.1) |
| `bot/test/e2e/rf43-farm.test.ts` (`RF43_CASES=ripen,full,mob`, `RF43_BEFORE=1`, `RF43_NOTES=<file>`) | Track RF43 on bds-home: `ripen` an 8 x 16 field, water under glass, randomtickspeed 60: one pass, `done`, the ripened ones said; `full` a double chest with room for 63, a walled chest, an open one: the harvest in the open one, `done`; `mob` a pig summoned over a young crop mid-run: named, tilled, planted, counted |
| `bot/test/e2e/rf40-step.test.ts` (probe) | Track RF40: the farm's step down onto farmland with air or dirt under the landing, at walking pace and creeping: speed off the edge, where it touched down, trampled / tries (`RF40_PROBE=1`, `RF40_TRIES`, `RF40_CONDS`) |
| `bot/test/e2e/rf38-trample.test.ts` (probe) | Track RF38: one terrace down onto farmland by walk, sprint and the navigator's goto, trampled / tries each; the hoe and a planting on the cell under the feet (`RF38_PROBE=1`, `RF38_TRIES`) |
| `bot/test/unit/rf37.test.ts` | Track RF37: the split smelt's spot on the Realm check's home hall (`fixtures/home-hall.json`), the claimed items and the unload, the bite held while walking |
| `bot/test/e2e/rf37-farm-terrace.test.ts` | Track RF37 (bds-home): terraces walled so the short way down drops onto farmland: with a way round every cell worked, walled the top terrace worked and the rest said, no farmland lost; a cell set to grass mid-run tilled and planted again |
| `bot/test/e2e/farm-route.test.ts` | the rim case, the large field against the greedy way, the take-back, no seed (decision 0142 "Measured"; gate `FARM_ROUTE=1`, env `CRAFT_BDS_*`, `FARM_ROUTE_CASES`, `FARM_ROUTE_OUT`) |
| `bot/test/unit/fd1.test.ts` | Track FD1: the farm's chest keeps to the unload rules (autoUnload off, the reserves, a full inventory), the other crops (the stem rule, cane, berries, cocoa, wart, the pass in both loops, `only`, a full inventory), the `!get` routes; `!fish` (arguments, kinds, the rod, a run by catches and by minutes, a place given up) and the food chore's fish phase |
| `bot/test/unit/pf1.test.ts` | Track PF1: the farm's own chest with no way to it dropped for the next nearest (the real FarmTask and findPath on a GenWorld), a named chest kept, the stop at once with none left; the Nether trip's growing mined-out wait and its file; the session scan's hour |
| `bot/test/e2e/pf1-farm-chest.test.ts` | Track PF1 on bds-home: `!farm` with the nearest chest in a room with no door stores the wheat in the next chest and ends done |
| `bot/test/unit/rf59.test.ts`, `bot/test/e2e/rf59-machine.test.ts` | Track RF59: the farm passes over a machine's chest (a hopper beside it pointing in) for its mid-run deposits and its end stash, nearer by walk or not; a walk to the chest cut by a fight walked again and the chest kept (the real FarmTask and findPath on a GenWorld); on bds-home a field with a hopper-fed chest nearer than a plain one |
| `bot/test/unit/pf2.test.ts` | Track PF2: a jump up a terrace onto farmland is no fall (the landing fall, the pickup's bounded way one and two terraces up, `farmlandDrop`), the way down still off the farmland; the navigator's repeated search at unloaded world; the bow's next place; the lava pour |
| `bot/test/e2e/pf2-terrace.test.ts` | Track PF2 on bds-home: the farmer's collect picks up the drops one and two terraces up; 24 walks up a terrace onto farmland, the cells read back (the trample probe) |
| `bot/test/e2e/fd1-crops-fish.test.ts` | Track FD1 on bds-farm: `FD1_CASE=crops` (a garden of each other crop by a wheat field, `!farm 12`), `fish` (`!fish FD1_FISH_N` at a pool), `chore` (the food chore fishes); env `CRAFT_BDS_*`, `FD1_OUT` |
| `bot/test/e2e/farm-process.test.ts` (bds-core) | `!farm` as a process: the guard taking control and the resume, `!status`, `!pause` / `!resume` / `!stop` (env `CORE_BDS_*`, `CORE_VERBOSE=1`); it looks the process up by its name `farm` |

### Running the suites

```sh
node scripts/bds.mjs --profile farm up      # bds-farm, udp/19186
node scripts/bds.mjs --profile farm pack    # truth pack with truth:field / truth:crops
cd bot
BDS_E2E=1 pnpm exec vitest run --project e2e farm-
```

Env: `FARM_BDS_HOST` (127.0.0.1), `FARM_BDS_PORT` (19186), `FARM_BDS_CONTAINER` (bds-farm), `FARM_VERBOSE=1` (skill
logs). Every run builds in its own random 64-block cell from x, z = 6144 (`FarmArea`), uses run-unique truth ids, sets
`randomtickspeed 0` for the suite (exact stages; set back to 1 at the end) and clears the area at the end.
