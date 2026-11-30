# Home logistics: chest memory, `!unload`, spare shulker boxes (wave 9, Track AG)

The owner's idea: the bot should know the chests within a radius of home on its own, look at what they
hold, and decide where to unload; a chest of empty shulker boxes could be used too when a chest fills up
with regular item stacks. The bot now finds the containers around home, remembers what they hold, decides where each
stack it carries goes, and fills spare shulker boxes when the chests are full.
Decision record: [decisions/0028-home-logistics.md](decisions/0028-home-logistics.md).
Track AN (the follow-up, [decisions/0035-home-walking-distance.md](decisions/0035-home-walking-distance.md)):
containers by walking distance, an unreachable memory, a read cap per scan ("Walking distance" below).
Track AS (wave 10, [decisions/0040-bring.md](decisions/0040-bring.md)): `!bring` takes stored items out
of the chests and carries them to the owner ("Bring" below).
Track AV (wave 11, [decisions/0044-boxing.md](decisions/0044-boxing.md)): boxing a full chest's stacks into
spare shulker boxes at `!unload`, the owner's `bot_loot` boxes, `!boxes`, packing priority in the stash step
("Boxing at the chests" below).
Full boxes (wave 12): `!unload` fills spare boxes with every full box's worth of one item the bot has, loose and in its
`bot_loot` boxes ("Full boxes from what the bot carries"), and boxes a home chest's own 27 full stacks of one item
there, also as an idle chore ("Full boxes out of the chests").

## Files

| Path | What |
|---|---|
| `bot/src/skills/home/discovery.ts` | `findContainers` (World.find over loaded columns plus the world cache's marks), `chestNeighbours` (double chest halves), `visitOrder` |
| `bot/src/skills/home/unloader.ts` | `planUnload`: the decision table, pure; `unloadableStacks` (the chore's trigger) |
| `bot/src/skills/inventory/junk.ts` | Track B12: the junk rule (`junkOf`, `chestJunk`, `junkCandidate`, `dropOrders`); the unloader takes the junk out of its plan, the logistics throw it away (`dropPlannedJunk`, `doCleanJunk`, `junkCleanLine`) |
| `bot/src/skills/home/categories.ts` | item categories and label matching (`ores`, `wood`, `food`, `blocks`, `junk`, `tools`) |
| `bot/src/skills/home/memory.ts` | snapshot -> record, records -> unloader targets, the `!chests` / `!stock` lines |
| `bot/src/skills/home/stock.ts`, `storage.ts`, `search.ts` | decision 0065: the counting `!stock` and the storage index share; the storage index (every container in every dimension plus the carried items, freshness); the ranked search with its groups and aliases ([storage.md](storage.md)) |
| `bot/src/skills/home/logistics.ts` | `HomeLogistics`: the scan and unload jobs (walk, open, snapshot, deposit, spare boxes), serialised; Track AS: `withdraw` (walk, open, take, refresh) |
| `bot/src/skills/home/trip.ts` | `HomeTrip`: a long job's full inventory walked home, unloaded (`unload`'s `hold`: the job's own items stay) and walked back ("A full inventory is a trip home") |
| `bot/src/skills/home/reach.ts` | Track AN: `chestGoal` (the walk to a container), `probePath` (a bounded, sliced probe plan), `verdict` (path length against `homeChestWalk`), `pathBlocks` |
| `bot/src/world/cache/chests.ts` | `ChestMemory`: the per-server chest memory, a sidecar of the world cache (`chests.json`); Track AS: `inBoxes` (what the full shulker boxes hold); decision 0065: `onChange` (the panel's `storage` topic) and `byDimension` |
| `bot/src/skills/home/bring.ts` | Track AS: `resolveBringItem` (the word -> item names), `planBring` (carried first, nearest chest, boxes last), `stockOf`, `parseBringArgs`, `itemsText` |
| `bot/src/tasks/process/bring.ts` | Track AS: `BringProcess` (user: the withdrawal, then the delivery) |
| `bot/src/chat/commands-bring.ts` | Track AS: `!bring`, `BringController`, the delivery walk (come's logic), the `!get` stock hint |
| `bot/src/tasks/process/unload.ts` | `HomeJobProcess` (user: `!unload`, `!chests scan`), `HomeChore` (auto, PRIORITY.chore) |
| `bot/src/chat/commands-home.ts` | `!unload`, `!stock`, `!chests`; wiring of the chore, the block-update trigger, the `!get` hook |
| `bot/src/skills/container/chest.ts` | slot type per block kind, `snapshot` / `snapshotOf`, `depositSlots`, `take`, the shulker box names and NBT readers (moved here from stash.ts) |
| `bot/src/world/containers.ts` | `setSlotType` / `slotTypeOf`: the item_stack_request slot type per open window; a whole stack moved into an empty slot keeps its wire item (NBT) |
| `bot/src/config/settings.ts` | `homeChestRadius` (number, 16, 2..48), `homeChestWalk` (Track AN: path blocks, 32, 0..256; 0 = radius only), `autoUnload` (boolean, on), `getSuggestsBring` (Track AS: boolean, on), `keepBoxName` (Track AV: text, `bot_loot`; 1..32 characters), `foodReserve` (Track BJ: items, 64, 0..2304), `seedReserve` (Track BJ: items per seed kind, 32, 0..2304) |
| `bot/src/skills/nav/goals.ts` | Track AN: `getToBlock` option `low` (a side cell's feet up to `low` blocks below the block; default 1) |
| `packs/truth/src/home.ts` | `truth:chestput` (fill a container block); reading one is `truth:container` |
| `bot/test/unit/skills/home-*.test.ts`, `bot/test/unit/cache/chests.test.ts`, `bot/test/unit/chat/home-commands.test.ts` | unit tests on fakes |
| `bot/test/unit/skills/home-bring.test.ts`, `bot/test/unit/chat/bring-commands.test.ts` | Track AS: unit tests on fakes |
| `bot/test/e2e/home-chests.test.ts`, `home-shulker.test.ts`, `home-reach.test.ts` (Track AN), `home-bring.test.ts` (Track AS), `home-truth.ts` | e2e on bds-home |
| `bot/src/skills/home/boxing.ts` | Track AV: named boxes (`isKeptBox`, `keepBoxName`), carried boxes and spares, `placesExactly`, the `!boxes` line, the `kept 4 bot_loot boxes` line |
| `bot/src/world/inventory.ts` | Track AV: `itemDisplayName(raw)`: an item's custom name from the wire item's NBT |
| `bot/src/skills/home/unloader.ts` | Track AV: `UnloadStep` (`box`, `compact`), `planBoxSteps`, `emptyNamed`, `blocked`; wave 12: `fill` steps (`planFillSteps`, `fillTarget`), tidy steps (`planTidySteps`, `box` with `tidy`) |
| `bot/src/skills/home/logistics.ts` | wave 12: `fillStep` (rounds through the carried boxes: `emptyBox` with `only`), `tidy` / `tidyDue` / `tidySteps`, `settle` / `debts` (a failed or interrupted box step puts back what it took), `leftBoxes` / `pickUpOrFetch`, `MAX_FILL_ROUNDS` |
| `bot/src/skills/container/stash.ts` | Track AV: the named box first, packing priority (`DROP_FIRST`, `packClass`, `packOrder`), the re-pack |
| `bot/test/unit/skills/home-boxing.test.ts`, `stash-packing.test.ts`, `bot/test/e2e/home-boxing.test.ts` | Track AV: unit tests on fakes, the e2e on bds-home |
| `bot/src/skills/supply/boxes.ts` | Track BJ: `BoxOps`, the shared box primitives (place a carried box off the cells to avoid, `takeOut`, `putIn`, break and pick up, fetch a box left on the ground), moved here out of `HomeLogistics` |
| `bot/src/skills/supply/supply.ts` | Track BJ: `Supply` (`available`, `ensure`, `stow`, `topUpThrowaway`), `setSupply` / `supplyOf` (one per task, registered by commands-home) |
| `bot/test/unit/skills/supply.test.ts`, `supply-recovery.test.ts`, `build-supply.test.ts`, `home-crops.test.ts`, `home-fakes.ts`, `bot/test/e2e/home-supply.test.ts` | Track BJ: unit tests on fakes (the fake home moved to `home-fakes.ts`), the e2e on bds-home |
| `docker/compose.home.yml` | `bds-home`, udp/19196, flat, peaceful |

## Commands (owner only, afk task with walking)

| Command | Reply |
|---|---|
| `!unload junk` | Track B12: `unload junk: taking the junk out of 5 known containers and throwing it away`, then `unload junk: threw away 128 rotten_flesh, 12 string, 1 iron_sword (from 2 chests), 141 in all` ("Junk out of the chests" below) |
| `!unload [all]` | `unloading 8 stacks into 5 known containers`, then `unloaded: 176 cobblestone -> double chest -3 -60 -1, 32 dirt -> barrel 0 -60 -4, 128 coal -> chest 3 -60 -2, 128 oak_log -> chest 3 -60 2 (wood); kept 16 cobblestone, 1 iron_pickaxe, 5 bread`; with full chests `unloaded: 1904 cobblestone -> shulker box (into chest -3 -60 3); 2 shulker boxes filled and stored; kept ...`; a full box's worth carried: `unloaded: 960 cobbled_deepslate -> chest 2 -60 1; boxed 1 full box of cobbled_deepslate into chest 2 -60 1; kept 4 bot_loot boxes`; a chest's own 27 stacks: `...; boxed 27 stacks of cobblestone from double chest 3 -60 -1 into a shulker (box from chest -2 -60 2)`; `unload: no home set (!home set)`, `unload: I know no chest near home yet (!chests scan)`; `left 5 dirt (no room)` when nothing had room |
| `!stock [item]` | `iron_ingot: 128 in chest 100 63 -48 (ores), 64 in barrel 90 63 -48 (192 in all)`; `!stock shulker`: `shulker_box: 3 in chest 1 2 3 (3 empty)`; no item: the totals; `stock: no diamond in the 5 containers I know` |
| `!chests` | `chests: 6 remembered (3 reachable, 3 unreachable: !chests unreachable): 6 chests \| chest 3 -60 2: 26/27 free, 5 coal (0 min ago) \| ...`; the counts by kind with their labels (`3 chests (ores, wood), 1 barrel, 1 double chest`), then each reachable container, nearest first (chat cuts at 256 characters) |
| `!chests scan` | `chests: reading the containers within 16 blocks of home (walks of up to 64 blocks)`, then `chests: 181 within 16 blocks, 140 reachable within 32 path blocks, read 64 (76 pending), 41 unreachable, in 95 s` (blocks found: a double chest is two; `2 read less than 10 min ago`, `1 forgotten`, `could not open 1 2 3 (open: timeout)` when so; with `homeChestWalk 0` no `reachable` part). Probes the unreachable ones again |
| `!chests unreachable` | Track AN: `chests: 3 unreachable: chest -6 -60 5: no path within 4000 nodes (0 min ago) \| chest 12 -60 0: path 38 blocks (0 min ago) \| ...`, nearest first, at most 3 messages (the last ends `... and 12 more (!chests clear forgets them, !chests scan tries again)`); `chests: none unreachable` |
| `!chests clear` | `chests: forgot 181 containers (41 unreachable); I read them again the next time I stand near home (or !chests scan)` |
| `!chests label x y z <text>` / `none` | `chests: chest 3 -60 2 (wood) labelled`; up to 32 characters |
| `!boxes` | Track AV: `boxes: 4 spare (1 carried, 3 in chest 1 2 3); carrying 2 bot_loot boxes (1 empty, 1 holding 1728 sand)`; `boxes: no spare empty box known (carried or in the chests I know); no bot_loot box carried` |
| `!bring <item> [n] [to <player>\|home]` | Track AS: `bringing 64 torches to Steve (from 2 chests)`, then `brought 64 torches (from 2 chests)` ("Bring" below) |

The panel's **Storage** view (decision 0065, [storage.md](storage.md)) searches the same memory across every
dimension, plus what the bot carries. It counts the way `!stock` does (`skills/home/stock.ts`, shared) and
sends `!bring <item> <n> [home]` and `!chests scan` from its buttons.

`!unload` and `!chests scan` are user processes (priority 40): `!stop` ends them, flee / guard /
night pre-empt them and the job runs again from a fresh plan when it resumes. `all` empties the full
shulker boxes carried first (placed, opened, emptied into the inventory, broken, picked up) and then
unloads their items like the rest.

## Discovery

- Where: every chest, trapped chest, barrel and shulker box block within `homeChestRadius` (default
  16, a sphere around the home block's centre). Loaded columns are searched block by block
  (World.find without a class: ~110 k blocks for r = 16, done only when a scan runs); unloaded columns
  through the world cache's marks (chests, trapped chests and barrels were marks already; shulker
  boxes are marks since this track, `isInteresting` in world/cache/classes.ts).
- When: `!chests scan` (Track B6: every container, also those read in the last 10 minutes); automatically (the chore) once per session when the bot first stands within 8
  blocks of home with no user process; and when a container block appears within the radius (a
  block update: read that one) or disappears (forgotten at once, no walk). The bot's own box placing
  and breaking during a job is ignored.
- What: every container not read in the last 10 minutes (and not remembered as unreachable) is probed
  (Track AN, below); the reachable ones are visited in nearest-neighbour order, at most 64 per scan:
  walk (`chestGoal`), open, snapshot, close. A container that does not open is reported and not
  retried for 2 minutes by the chore; one whose block is no container any more is forgotten.

## Walking distance (Track AN)

The owner's Realm: 181 containers within `homeChestRadius` 16 of home, and every one above floor
level ended `goto: unreachable` after 3 plans; the owner asked for walking (pathfinding) distance to the
chests instead of a radius, or a toggle between the two. Now:

- **Candidates**: the radius stays the cheap filter (`homeChestRadius`, 16, up to 48).
- **Probe plans first** (no walking): every candidate gets a bounded plan (reach.ts `probePath`:
  4 000 nodes / 300 ms of search, in 8 ms slices with a yield to the event loop between them, on the
  main thread like the miner's probes, never digging or pillaring) from home, or from the bot when it
  stands within 8 blocks of home. The path's length (sum of the steps, blocks) is the container's
  walking distance. A container is **unreachable** when the probe finds no path (`no path`, `no path
  within 4000 nodes`, `no path in the loaded world`) or a path longer than `homeChestWalk` (`path 38
  blocks`; default 64 (a multi-floor house: the owner's upper-floor chests are 40 to 45 path blocks from a basement home), `0` = no probes: radius only, as before Track AN).
- **From home after all** (Track B16): a probe from the bot's spot that finds no path, while the bot stands off home's
  block, is made again from home. Its result is the container's: `unreachable` is only for a container no path from
  home reaches (a row of chests 33 path blocks from where a chore had left the bot was marked
  unreachable, and the next bill ignored a fresh record).
- **Unreachable memory**: the record keeps `unreachable` (the reason) and `unreachableAt` in
  `chests.json`; scans skip it for an hour, `!chests scan` probes it again at once, a read clears it,
  `!chests clear` forgets it with the rest. A walk that fails during a scan (`goto: ...`) marks it too.
  Unreachable containers are never unload targets; `!stock` still counts what they held when read.
- **Read cap**: the reachable ones are sorted by path length; the nearest 64 are read
  (nearest-neighbour between them), the rest is `pending`: the chore reads them at the next idle
  moment at home (64 at a time), also after a `!chests scan`.
- **The goal** (`chestGoal`): `getToBlock` with reach 4, `face: false` (main's rule for container
  goals: a chest inside a stack or a wall of chests has no face turned to a stand cell) and `low: 3`
  (new option: from a side column the feet may be up to 3 blocks below the container, so a chest on a
  3-high stack or a pillar is read from the floor; reach still decides). The probe uses the same goal
  as the walk, so "reachable" means the walk's goal can be reached.

Probe cost, measured on bds-home (home-reach e2e, flat world, final code): 6 candidates in 46 to 58
ms of wall clock, **7.7 to 9.7 ms per candidate** (4 runs, 2 on the final code) (the 2 walled-in ones run to the 4 000-node budget, the
4 others finish in a few hundred nodes); unit test on a generated world: the same layout gives the
same verdicts. The owner's 181 candidates therefore cost about 2 s of probing (at most 181 x 300 ms
if every one hit the time budget), instead of 181 walks.
- Double chests: the window has 54 slots (`inventory_content`). The open half becomes the record
  (`double: true`, size 54), its single same-kind horizontal neighbour the `partner`, which is never a
  container of its own (not read, not a target, left out of `!chests` and `!stock`).

## Decision table (`planUnload`)

For every stack, the first rule with a container that has room wins; a stack is split when the
container fills (free slots and partial stacks are simulated as the plan goes):

| # | Rule | Order among candidates |
|---|---|---|
| 1 | same: the container already holds this item | most of the item first |
| 2 | label: its label names the item's category, or the item itself (`coal`, `oak_log`) | most free slots first |
| 3 | emptiest: an unlabelled container | most free slots first |
| - | overflow: no container has room | spare shulker box (below) |

Ties go to the container nearest the bot. A container with no free slot and no partial stack of the
item is skipped; a labelled container that does not match is used only by rule 1. Categories
(`categories.ts`): ores (ores, raw metals, ingots, gems, coal, redstone, lapis, quartz, their blocks),
wood (logs, wood, planks, stems, saplings, sticks), food (real food, crops, seeds, eggs), blocks
(stone-like and building blocks), junk (the stash step's junk list), tools (anything with durability,
armour), misc. Label words: `ores` / `ore` / `metals` / `minerals` / `ingots` / `gems` / the metal
names; `wood` / `logs` / `planks` / `timber`; `food` / `meat` / `crops` / `farm`; `blocks` / `stone`
/ `cobble` / `building` / `dirt`; `junk` / `trash` / `misc` / `drops`; `tools` / `gear` / `weapons` /
`armour`.

Crops and food (Track BJ, decision [0052](decisions/0052-shulker-aware-jobs.md)): the owner reported that
harvested crops were never unloaded because the bot counted them as food. The crops that are also food (`CROP_FOODS`: carrot, potato,
beetroot, melon slice, sweet berries, glow berries) are no longer kept whole: a food reserve of `foodReserve` items
(default 64) is filled by the other food first (bread, cooked meat ...), then by the crops with the best food value
(nutrition + saturation); the crops beyond it are unloaded like loot. Of every item `!farm` replants (`SEEDS`: wheat
seeds, beetroot seeds, carrot, potato ...) `seedReserve` (default 32) stays. Both show as `food_reserve` in the kept
list; at 0 every crop and seed goes. The autoUnload trigger counts the crop stacks beyond the reserve.

Milk (Track K1, decision [0096](decisions/0096-milk-on-hand.md), docs/pve.md "Milk on hand"): `milkKeep` (default 2)
milk buckets stay, and with fewer carried, the empty buckets that would refill the rest (`milk_reserve` in the kept
list). Further milk buckets and empty buckets are unloaded like loot; at 0 all of them go.

Rocket materials (Track R9, decision [0097](decisions/0097-rockets-on-hand.md), docs/flight.md "Rockets on hand"): the
rockets stay whole as before (the flight kit); of the materials one craft round to `fireworksKeep` (default 64) from
nothing stays: ceil(keep / 3) paper and gunpowder (22 each for 64), and sugar cane, a multiple of 3, for the paper of
that round not carried (`rocket_reserve` in the kept list). The rest is unloaded like loot; at 0 all of it goes.

Elytra (Track K4, decision [0108](decisions/0108-an-elytra-on-hand.md), docs/flight.md "An elytra on hand"): an elytra
is gear, but the stock rule's swaps leave worn ones behind, so the elytra get a rule of their own (`elytraToStore`,
`UnloadSlot.store`). The one with the most uses left, worn or carried, always stays: it is the one the next flight puts
on, so the only flyable elytra is never stored. Every other carried elytra that is low (fewer than 100 uses over its
worn limit) and has no Mending is unloaded like loot. A spare above that line stays (a fresh spare carried is the
cheapest source away from home), and a Mending one stays to be mended. With `elytraSpare` off every elytra stays as
before.

Never unloaded: food (other than the crops above), totems, ender chests, and of the gear (anything with durability or armour) only the
best of each class (`gearKept`: each armour slot with the worn armour counted, each tool kind by tier,
shield, shears, elytra ...; spares of that rank stay). Worse pieces and the gear the bot has no skill for
(`UNUSED_GEAR`: bow, crossbow, trident, fishing rod, mace ...) are unloaded like loot, unless they are junk ("Junk is never stored" below) (2026-10-31 Realm: a bot
in full netherite carried leather and gold armour, bows and an iron sword around; before, everything
`!drop items` keeps stayed), the throwaway reserve (16 blocks of cobblestone, dirt, cobbled deepslate
and netherrack in all, cobblestone first, held back from the last slots of a kind) and one empty
shulker box (the stash step's). Further empty boxes go to the box chest (the container holding the
most shulker boxes; a placed shulker box never takes a box); full boxes (NBT `Items` not empty) go
there too, or with `all` are emptied, one after the other (the box is placed, its items taken into the
inventory but for the slot the box needs back, then it is broken and picked up; what was taken is
unloaded before the next box, and a box that did not fit at once is emptied again after that). The
fireworks box is never emptied.

### Junk is never stored (Track B12)

Decision [0137](decisions/0137-junk-never-stored.md), the rule in [inventory.md](inventory.md) "Junk". Before the
decision table runs, the plan takes out the junk (`UnloadPlan.junk`, `junk.ts junkOf`): the keeper's junk list, mob gear
no better than what the bot has (the rows above store bows, crossbows and worse gear: a plain iron sword, damaged
leather armour and a bow from a mob are no longer stored), arrows and phantom membranes over their caps (what the
chests hold counts first: with 8 membranes in a chest every carried one is junk). Junk is never moved, never kept,
never overflow, never packed into a box or a fill step, also not into a chest labelled `junk`. The unload throws it
away last, after its chest trips and the tidy steps (`HomeDeps.dropJunk`: one `throwAway`, the bot walks clear of the
drop and never picks it up again), and says so: `...; threw away 40 rotten_flesh, 1 iron_sword (junk)`. With no dropper
wired the junk stays carried and the line ends `junk: kept 40 rotten_flesh: no way to drop it`.
The chore's trigger (`unloadableStacks`) counts the junk slots only when a dropper is wired, and a run that could
not throw its junk away backs off like one that moved nothing.

### Junk out of the chests (`!unload junk`, Track B12)

Chests filled before this rule (or by hand) hold junk. `!unload junk` throws the carried junk away first, then visits,
nearest first, each read home chest whose remembered contents name a possible junk item (`junkCandidate`; a chest of
stone is not opened). There it judges the chest's stacks (`chestJunk`: by the same rule, against what the bot carries
and wears and what the other chests hold, so of the bows in the chests one stays when the bot carries none, and 8
membranes and 64 arrows (with a bow) stay in all), takes the junk stacks out while 2 slots stay free, re-reads the
chest into the memory, closes it and throws the junk away; a chest it could not empty in one go is opened again.
Shulker boxes in the chests are not opened. Reply:
`unload junk: threw away 128 rotten_flesh, 12 string, 1 iron_sword (from 2 chests), 141 in all`; nothing there:
`unload junk: no junk in the chests at home or carried`; and, when name junk is left in the memory, `the chests still
hold ...`. It is a user process like `!unload` (`!stop` ends it).

Track AV, before the rules: the plan's `box` steps (and Track AW's `compact` steps) run first; rule 1
counts the items inside a chest's full boxes too, and the kinds with a home (rule 1) claim their room
before the others' label / emptiest rules ("Boxing at the chests" below).

| # | Rule (Track AV rows) | When |
|---|---|---|
| 0a | compact (Track AW's hook) | `plan.compact` not empty and a runner installed (`setCompactRunner`): run once before the chest trips |
| 0a' | fill (wave 12) | the bot has a full box's worth (27 x maxStack) of a stackable item, loose plus in its bot_loot boxes (with `all` its other full boxes too), the reserve held back, a target with a free slot and a spare are known ("Full boxes from what the bot carries") |
| 0b | box | the chests holding the item (loose or boxed) cannot take what the bot carries of it, and a spare empty box is known (carried first, else the chest nearest to the target holding empty boxes) |
| - | blocked `no_spare` | the same, but no spare known: the item goes by rules 2 / 3, or is left (`left 192 cobblestone (no room; chest 1 2 3 is full and no spare shulker box is known)`) |
| - | blocked `boxes_full` | the target chest holds no loose stack of it and has no free slot for a box (a chest full of full boxes): `left ... (no room; chest 1 2 3 is full of boxes)` |

### Spare shulker boxes

When unloadable items are left and every container is full: the nearest container holding an empty
shulker box (`boxes.empty` in the memory) is opened, one empty box is taken (into a free hotbar slot;
with a full hotbar an unloadable hotbar stack is moved to the main inventory first, while the window
is open), the box is placed on a free cell next to the bot (Track AD's `boxSpots`), opened (slot type
`shulker`), filled with the overflow, closed, broken and picked up, and the full box goes back into
the box chest (the slot it came from is kept for it in the plan), else into the emptiest container
with a free slot. Up to 3 boxes per run.

## Boxing at the chests (wave 11, Track AV)

The owner asked that the bot find a chest full of empty shulker boxes, load items from a full chest into a box,
break the box and put it back in the chest: 8640 sand will not fit in one chest already partly full of sand, so
an empty shulker box should simply be used.
Decision record: [decisions/0044-boxing.md](decisions/0044-boxing.md).

### Named boxes (`bot_loot`)

- **What**: a shulker box whose custom name is the setting `keepBoxName` (text, default `bot_loot`; case,
  colour codes such as `§6` and surrounding spaces ignored). The name comes from the item NBT
  (`world/inventory.ts itemDisplayName`), verified on BDS 1.26.60 (bds-home, a box named by
  `truth:nameinv`): an unnamed box has `extra.has_nbt: 0`; a named empty one
  `extra.nbt.nbt.value = {display: {type: 'compound', value: {Name: {type: 'string', value: 'bot_loot'}}}}`;
  a named full one has `Items` and `display` side by side (naming keeps the contents; a named box placed,
  filled, broken and picked up keeps its name).
- **Rules**: never unloaded as an item, never put into a chest, never used for boxing, never a spare, never
  dropped by `!drop all` / `!drop items` (`dropped 193 items of 2 kinds; kept 2 bot_loot boxes`; the drop
  skips those slots, so an unnamed box of the same colour still goes), nor by an explicit
  `!drop undyed_shulker_box` (`dropped 1 undyed_shulker_box; kept 2 bot_loot boxes`: `!drop bot_loot [n]` drops
  them, `!drop slot <0..35>` one slot whatever it holds, which is what the panel's Drop button sends), nor by `!drop flightkit` (only the fireworks box's own slot goes); the stash step fills it before any
  unnamed box, the emptiest named box first: the place skill takes the first hotbar box of a colour, so a
  chosen box in the main inventory is moved into the hotbar first (`SurvivalKit.hotbar`; before that fix
  a full `bot_loot` box in the hotbar was refilled over and over while eight empty ones of the same colour
  waited, and the job stopped `inventory still full`); `!unload` empties it into the inventory (placed, opened, emptied, broken, picked up; between
  deposit passes when the inventory has no room yet) and unloads its items like loose stacks; the box stays
  carried (`kept 2 bot_loot boxes`). A box not picked up again (`unload: emptying a box: the box was not picked
  up again (left at x y z)`; the collect tries radius 4, 6 and 10) no longer ends the job with its items in the
  inventory: one more deposit pass unloads them, no further box is emptied in that run (2026-10-31 Realm: the
  items were pulled into the inventory and left there), then the bot walks back to the box and picks it up
  (`unload: the box left at x y z: picked up on the second try`). Emptying a box leaves two inventory slots
  free, the box's own and one for whatever else lies there and is picked up with it (with one, the pickup
  once found the inventory full). With a named box carried no unnamed box is held back for the stash step.
  The fireworks box (Track AU) is checked first and keeps its own rule.
- A box whose wire item is unknown (no raw item for its slot, e.g. after a refused request rolled the slot
  back): its name and contents are unknown, so it is kept (`unknown_box`), never a spare, never stored or
  taken as one, until the server sends the slot again.
- In a chest a named box counts neither as an empty nor as a full box (`boxes.empty` / `full` leave it out;
  `inBoxes` counts what it holds), so it is never taken as a spare.

### The box step

1. **The spare**: a carried unnamed empty box (not the stash step's), else one taken out of the chest the
   plan names (into a free hotbar slot; with a full hotbar a movable hotbar stack goes to the main
   inventory first, while the window is open).
2. **Rounds** (at most 4): walk to the target chest, take its loose stacks of the item (fullest first, as
   many as the box's free slots and the inventory's free slots allow), move the box into the hotbar while
   the window is open if the place skill would pick another box, close; place the box next to the bot
   (`placesExactly`: the selected hotbar box; another box placed is picked up again and the step fails),
   fill it with the item's stacks (fullest first, the throwaway reserve held back; planned again after each
   pass, up to 3, because the survival keeper may move a stack meanwhile), break it, pick it up. Another
   round only when the inventory's room limited the take.
3. **Store**: the full box goes into the target chest (the freed slots); the memory is refreshed from the
   window: the box with its contents (`inBoxes`), the loose stacks reduced.
4. Then the deposits plan again from the fresh memory: the bot's stacks of that item go into that chest.

The bot's own produce is boxed too when the chest has fewer free slots than the bot carries and no loose
stack (a chest of boxes with one free slot: 27 stacks of produce in one box). Never boxed: mixed kinds,
kept items (food, tools, armour, totems, rockets), unstackable items, the reserve. At most 4 box steps a run
(`MAX_BOX_STEPS`); a failed step (`skip`) plans that kind without boxing for the rest of the run.

## Full boxes from what the bot carries (wave 12)

The owner keeps a chest full of empty shulker boxes and asked that a bot carrying 5 `bot_loot` boxes half full of
deepslate notice it can fill one or more whole boxes with that deepslate: instead of dumping all of it loose into the
deepslate chest while unloading, it should fetch an unnamed box, fill it with deepslate and store the full box.

- **Count** (planner, `planFillSteps`): per stackable kind (not kept items, not boxes), the loose stacks (`movable`,
  the reserve held back) plus what the carried `bot_loot` boxes hold (NBT `Items`, `UnloadSlot.boxItems`; with `all`
  every other full box too; never the fireworks box, never an unknown box), less the reserve those items would add once
  emptied (cobbled deepslate is a throwaway kind: 16 stay with the bot). Every full box's worth (27 x maxStack: 1728
  deepslate) is one `fill` step, `MAX_FILL_STEPS` (6) a run: 36 slots and a handful of bot_loot boxes hold about 6.
- **Target**: rule 1 (the chest holding the most of it, loose or boxed), else 2 (label), else 3 (the emptiest unlabelled
  chest); never the chest of spares (one holding unnamed empty boxes, or labelled for boxes: a chest of empty boxes is not
  one of full ones), not even by rule 1; a full box needs one free slot. A carried unnamed full box of one kind (a step
  that could not store it) is stored by the same rule; only with no other room does it go to the box chest. No target
  or no spare: no step, the items unload loose as today (with every chest full the overflow fills a spare as before).
- **Spare**: a carried unnamed empty box first (with a bot_loot box carried every unnamed empty box is one), else one
  out of the chest of spares nearest the target (never a named box, never the fireworks box).
- **Order**: fill steps first, then the box steps (planned with what the fills left), then the deposits; the rest
  inside the bot_loot boxes is emptied and unloaded loose afterwards, as before.
- **Room first**: the rounds must complete the box within `MAX_FILL_ROUNDS` (12): a take moves at most (free - 1)
  stacks (2 slots stay free while a box stands), then a fill; 2 x ceil(items from the boxes / ((free - 1) x 64)) + 1
  rounds. Too few free slots: the fill is put off (its kind held back, `hold`) until the other items are deposited, then
  tried once more; still too few: no fill, the items unload loose.
- **Execution** (`fillStep`, rounds, `MAX_FILL_ROUNDS` 12): while the loose stacks (reserve held back) do not cover
  what the spare lacks and a carried box holds more, that box is placed and **only that item** is taken out of it
  (`emptyBox` with `only`; the 2-free-slot rule of emptying holds, so the box comes back), most-of-it box first; else
  the spare is placed next to the bot, filled (merging into partial stacks, so it ends at 27 x 64), broken, picked up.
  Then the full box goes into the target chest and its record is refreshed (`inBoxes`).
- **Failures**: a failed step takes its items back out of the spare; what stays in it (no room) goes into the item's
  chest with the box, never a partly filled box into the chest of spares. The kind is not filled again in this run
  (`noFill`; box steps and the overflow boxes still take it); the rest unloads loose. A fill round that adds no full
  stack ends the step. A target found full after all (the memory older than the chest) gets the box in the emptiest other
  chest with a free slot that holds no spares; with none it stays carried (the target rule above).
- **Boxes on the ground**: a box not picked up again (a spare, or a bot_loot box after a take) is walked to at once
  (`pickUpOrFetch`); the boxes left are a list (`leftBoxes`), also kept on a cancel, fetched at the end of every run and
  at the start of the next. A pickup only counts the sort of box broken (a bot_loot box never becomes the spare, and an
  unnamed box picked up with it never counts as the bot_loot box).
- **Pre-emption**: a box placed right when the job is cancelled is broken and picked up again (`placeBox`, now for every
  user of it); the fill's own break and pickup ignore the cancel; the resumed run plans again from what is there.
- Reply: `boxed 2 full boxes of cobbled_deepslate into chest 2 -60 1` (per kind and chest); `UnloadReport.filled`.
- Measured (e2e (g) on bds-home, 2026-10-30, 2 runs): 4 bot_loot boxes of 10 stacks + 2 loose stacks: the fill step
  23.2 / 25.7 s (spare out of the box chest, 3 takes of 1600 deepslate out of the boxes, 1 fill of 27 stacks, store),
  the whole `!unload` (with emptying the 4 boxes' rest and the deposits) 42.6 / 46.3 s.

## Full boxes out of the chests (tidy, wave 12)

The owner asked that a home chest holding enough of one item to fill a shulker box get that box filled.

- **What**: a home chest (the chest memory's read, reachable containers within `homeChestRadius`; never a shulker box
  block, never the chest of spares, i.e. one holding unnamed empty boxes or labelled `shulkers` / `boxes` / `spares`)
  holding 27 **full** stacks or more of one stackable item loose (`ChestRecord.fullStacks`, counted at every read;
  partial stacks never count) gets a `box` step with `tidy`: 27 of its full stacks into a spare, the full box back into
  that chest. Never items held in fewer than 27 full stacks, never items moved between chests, only whole full boxes;
  the step still fails before taking anything when the chest holds fewer full stacks than the memory said.
- **When**: at `!unload` (and the automatic unload) after the bot's own items (the deposits, the overflow boxes), and as
  the idle chore's `tidy` job: with `autoUnload` on, at home, no user process and nothing to unload, when `tidyDue`
  (a step plans). `MAX_TIDY_STEPS` (4) per run; the planner stops when no spare is left, and counts only spares that can
  be taken: a chest whose counted empty box the take refused (named, no wire item) gives none until it is read anew
  (`noSpareFrom`). A failed (chest, item) is not planned again until that chest is read anew (`noTidy`), so the chore
  never retries a failing step forever. A tidy job that boxed nothing (or failed) makes the chore wait `TIDY_BACKOFF_MS`
  (10 min) before the next one.
- **Execution**: the existing box step (spare, rounds of takes from the chest, place, fill, break, pick up, store). The
  reserve it holds back is the bot's own at the start (before, the chest's stacks taken out could become the bot's
  16-block reserve). A failed box step (tidy or not) puts what it took back into the chest it came from (`settle`): the
  partly filled box and, for a tidy step, the loose stacks; an interrupted one owes them (`debts`) and the next run
  (`!unload` or the tidy job) puts them back first. Boxes left on the ground are fetched after each failed step and at
  the end.
- Reply: the box step's `boxed 27 stacks of cobblestone from double chest 3 -60 -1 into a shulker (box from chest ...)`;
  the chore logs `tidy: ...`.
- Measured (e2e (h), 2 runs): 30 stacks in a double chest, the bot carrying none: the tidy step 8.8 / 9.0 s (1 round of
  27 takes), the whole `!unload` 9.2 / 9.4 s.

### The `compact` hook (Track AW)

Crafting an item into its block form (iron ingots into iron blocks) to make room is Track AW's. The contract:

- **Plan**: `UnloadPlan.compact?` (`{kind, count}[]`, `count` = items), filled by Track AW's
  `compactPlanner(slots, plan, chests)` (`setCompactPlanner`) at the end of `planUnload`. The planner is
  called on every plan (`HomeLogistics.plan()`, the chore's load check, each deposit round): it must be pure
  and cheap.
- **Run**: Track AW's `compactRunner(list, cancelled)` (`setCompactRunner`, unloader.ts). `HomeLogistics.unload`
  calls it once, under its serial lock, before the chest trips (after `all` emptied the full boxes) when a
  runner is installed and the list is not empty; without a runner it is skipped silently. The runner must
  not call back into HomeLogistics (the job holds its serial lock: a nested job would wait forever). Its
  fragment goes into the `!unload` reply after the deposits (`unloaded: ...; compacted 27 raw_iron into 3
  raw_iron_block; ...`); a runner that throws gives `compact failed: <message>` and the unload goes on. The
  logistics crafts nothing itself.

### Packing priority in the stash step

The owner asked what happens when the bot has 5 shulker boxes, is asked for 27 x 64 x 5 sand, and has already
filled some boxes with other items: it should take those back out and give the sand priority once it sees the
space is short.

| Order | What | Rule |
|---|---|---|
| 1 | junk that is no building block (`DROP_FIRST`: rotten flesh, poisonous potatoes, string, spider eyes, snowballs, kelp, seagrass, vines, and the mob drops the bot has no use for, `MOB_JUNK`: arrows, feathers, eggs; bones, seeds and flint are not in it: bone meal, replanting) | dropped before a box is filled (a `drop` step; a drop the keeper refuses as busy is tried once more 10 ticks later), never boxed (unless the job is getting it); the home unload's overflow box never takes them either |
| 2 | the job's produce (`StashJob.wanted`) | boxed first |
| 3 | other items of value | boxed next |
| 4 | filler blocks (the rest of `STASH_JUNK`: cobblestone, dirt, sand, gravel, stone kinds, ...) | boxed last, only when no produce waits |
| re-pack | a box (named or not) holding stash junk the job does not want while produce waits | the junk taken out stack by stack into a free inventory slot, the produce deposited into each freed slot, the junk dropped right after the box is picked up again; once per box (afterwards it holds no junk, and the order above never boxes junk while produce waits). Needs a second free inventory slot besides the box's: with the inventory completely full there is no re-pack (the keeper's own full-inventory drops raced the takes) |

**Which box** (`boxChoice`): the owner's named (`bot_loot`) box first; then the box that already holds the
kinds waiting to be packed (`sameKinds`: the produce, else the other items of value, else filler), so part
stacks are topped up and each box keeps to one kind; then the emptiest. It used to be the emptiest box
first, which spread every kind over every box (the owner saw a few rotten flesh in each box after long
mining runs; that junk is dropped first now, and the unload's overflow box no longer takes it).

Reply / log: `re-packed 1 box: dropped 1280 junk, boxed 20 stacks of sand` (also in the stash step line).
Filler is boxed last rather than dropped first: the get-stash regression (coal wanted, 34 stacks of
cobblestone) still boxes 27 stacks of cobblestone.

### Measured (e2e on bds-home, 2026-10-30, home-boxing 6/6 green in two gate runs, 137 to 147 s per run)

| What | Result |
|---|---|
| (a) a full chest of cobblestone (27 stacks), 10 stacks carried, spares 4 blocks away: the box step (take the spare, take 25 stacks, place, fill 27, break, pick up, store) | 12.5 to 14.5 s, **1 round** (25 stacks out: the inventory's 25 free slots plus 2 own stacks fill the box); the whole `!unload` 14.3 to 16.4 s, 62 requests (66 shared), 5 chest trips |
| (b) 17 stacks of sand in the chest (10 free), 20 stacks + a bot_loot box of 27 stacks carried | 2 box steps of 10.0 to 11.6 s and 14.1 to 14.4 s, 1 round each (13 and 6 stacks out of the chest); the whole `!unload` (with emptying the named box) 36.7 to 38.7 s, 116 requests, 8 chest trips; the chest then holds 2 boxes (1728 each) + 10 stacks |
| (d) the stash step into the named box (27 stacks of cobblestone) | 3.8 s |
| (f) re-pack: 20 stacks of rotten flesh out, 20 stacks of sand in | 10.4 to 13.5 s for the stash step, 40 requests (20 takes, 20 deposits) |
| (e) a full chest, no spare | 0.2 to 0.3 s (no walk), the reply names what is left and why |
| before the fill was planned again per pass | 1 of 3 runs needed a second round: the survival keeper moved a stack during the fill (26 of 27 stacks went in) |

### Memory file (`<cache dir>[/dim<n>]/chests.json`)

```json
{"version":1,"chests":[{"x":3,"y":-60,"z":-2,"kind":"chest","label":"ores","size":27,"free":25,"stacks":2,
 "contents":{"coal":20,"iron_ingot":10},"room":{"coal":44,"iron_ingot":54},"boxes":{"empty":0,"full":0},
 "double":false,"readAt":1793300000000},
 {"x":-3,"y":-60,"z":-1,"kind":"chest","size":54,"free":54,"stacks":0,"contents":{},"room":{},
 "boxes":{"empty":0,"full":0},"double":true,"partner":{"x":-3,"y":-60,"z":0},"readAt":1793300000000}]}
```

One file per dimension beside the cache's regions (like `herds.json`), written with the cache's
flush (every 30 s and at exit, temp file + rename), read lazily; at most 512 records per dimension
(the oldest reads go first). A record with `readAt` 0 was found but not opened yet. Without a world
cache (`BEDROCKBOT_CACHE=0`, tests) the memory lives in memory only. Every chest trip of a job writes
the container's fresh snapshot.

### A full inventory is a trip home

`skills/home/trip.ts` (`HomeTrip`, one per bot, set by the home commands). A long job whose inventory fills runs
the stash step first (docs/get.md "Stash"); when that leaves fewer than 2 slots free, the job's own process
(the stash step for `!quarry`, `!tunnel` and `!mine`; the job's loop for `!gather` without a chest and `!farm`
with no chest near the field) runs the trip:

1. **Can a trip help?** No home: `inventory full and no home is set: !home set by a chest, then run it again`.
   A `!test inv` save holding the chests: `inventory full and the home chests are held (...)`. Home chests known
   and the unload plan stores nothing: no room in them (`inventory full and no home chest has room: put a chest
   at home, or !home set`) or everything carried is kit (`inventory full of things I keep (tools, food, rockets,
   the kit): !drop what I do not need`). No chest known at home yet: the trip goes and reads them there.
2. **Say it once**, `normal`, to whoever asked for the job: `inventory full: unloading at home, back in about 2 min`
   (home and back at about 3.3 blocks a second, the path taken as 1.3 times the straight line, plus 30 s for the
   unload).
3. **Walk home** (the job's own walking settings: `allowBreak`, `allowPlace`, `sprint`), within 2 blocks of the
   home point; the time limit grows with the distance (1 minute plus 0.75 s a block, at most an hour); the
   watchdog ends a walk that gets nowhere.
4. **Unload** with `!unload`'s rules (the decision table above): tools, weapons, armour, food, rockets, totems,
   the throwaway reserve, the food and seed reserves and one empty shulker box stay; the job's `hold` stays too
   (a tunnel's torches, a farm's bone meal). Fewer than 4 slots free after it: the job ends with the reason.
5. **Walk back** to the cell the trip started from (a quarry's stair head: it climbs out first); a farm plans its
   route again from where it stands instead. The job goes on where it was: the quarry plans the slice it was on
   again, the mine scans again, the gather counts the logs stored at home toward its target.

A pre-emption (a fight, the flee, the night, `!pause`, a newer command) moves the manager's control and cancels
the trip like the stash step (`processes.onControl`); the job is resumed with the body and checks again. The trip
walks: flying it (`autoFly`) is not wired yet. The trips of a job are in its checkpoint (`trips`).

### Processes

| Process | Kind, priority | Wants control |
|---|---|---|
| `unload`, `chests` (`HomeJobProcess`) | user, 40 | until the job ends |
| `home-chore` (`HomeChore`) | auto, 30 (chore) | within 8 blocks of home (4 vertical) and no user process: the session scan, appeared containers; with `autoUnload` on and at least one read container: more than 8 stacks of unloadable items or any full shulker box, or (Track V1) fewer than 4 free slots with anything to unload, a spare empty box included (an unload that left items or failed waits 5 minutes); with nothing to unload, the `spares` job: the empty boxes beyond the stash step's one into the chest of spares, whatever the free slots (none known or full: kept, said once; one that moved none waits 10 minutes; [inventory.md](inventory.md)), or a `!get` job that just ended at home (anything unloadable; the line `unloaded: ...` goes to chat after the job's reply); wave 12: nothing to unload and a tidy step due: the `tidy` job (one that boxed nothing waits 10 minutes) |
| `room` (`RoomChore`, Track V1) | auto, 30 (chore) | idle with fewer than 4 free slots and nothing else in control for 3 s: merges split stacks and moves rockets beyond two stacks into the fireworks box; away from the home chests also the junk, loot into a carried box, compaction and stone beyond `dropStone`; at home it waits while an unload is due ([inventory.md](inventory.md)) |

Both jobs run one after the other on one `HomeLogistics` (a pre-empted job finishes its current step
before the next starts). All container traffic goes through the task's one Containers: `requests` in
the report are the job's own item_stack_requests (one per (stack, destination slot)), `shared`
counts every request on the Containers while the job ran (the keeper restocking the hotbar, the
placer fetching the box into the hotbar).

## Slot types (BDS 1.26.60.6, verified on bds-home)

| Container | `container_open` | item_stack_request `container_id` |
|---|---|---|
| chest, trapped chest | window_type `container`, 27 slots | `container` (ContainerSlotType 7) |
| double chest (two chests placed by a player facing the same way) | window_type `container`, 54 slots, `coordinates` = the half clicked | `container` |
| barrel | window_type `container`, 27 slots | `barrel` (58); `container` is refused with `item_stack_response { status: 50 }` |
| shulker box (Track AD) | window_type `container`, 27 slots | `shulker` (30); `container` and `shulker_box` are refused (status 50) |

The chest skill now sets the slot type per window on the shared Containers when it opens a container
(`slotTypeForBlock`), so nothing switches the Containers' option any more. Two chests set next to each
other with `/setblock` (truth:set) do not pair (27 slots each); two placed by the bot from the same
side do (both `minecraft:cardinal_direction` east, 54 slots), so the e2e places its double chest with
the bot. A barrel opened right after it was closed missed one click in a probe (`container_open`
timeout); the visit clicks once more after a timeout.

## Bring (wave 10, Track AS)

The owner asked for a retrieve command that brings items to the player instead of unloading at home, or some
way to tell fetching already stored items apart from gathering new resources, with either one ending at the
player or at home. Decision record:
[decisions/0040-bring.md](decisions/0040-bring.md).

| | `!get <item> [n]` | `!bring <item> [n] [to <player>\|home]` |
|---|---|---|
| what | makes new items: gathers, mines, hunts, farms | takes items already stored in the chests at home |
| source | the world | the chest memory (`!stock`), loose stacks first, full shulker boxes as the last source |
| ends | where the job ends; at home `!unload` (or the `autoUnload` chore) puts it away | at the player (within 2 blocks), or home with `home`, from the console, or when the player is not online |
| chests | never takes from a chest (the stash step only deposits) | only takes |
| hint | `getting 16 iron: the chests hold 128 (!bring iron 16 fetches it); mining iron_ore anyway` when the chests hold n (`getSuggestsBring`, on) | `bring: no torch in the 5 containers I know (!stock torch; !get torch makes new ones)` |

### Planning (`skills/home/bring.ts`, pure)

1. **The word**: the item names the chest memory or the inventory knows that match it first
   (`torches` -> torch, `shulker` / `box` -> any shulker box), then the `!get` catalog's
   (`iron` -> iron_ingot, then raw_iron; `wood` -> every log the memory knows; `diamonds` -> diamond).
   Loose stacks of the first name are taken first. n defaults to one stack (16 ender pearls, 1 box).
2. **Carried first**: what the bot carries of those names counts; only the rest comes from chests.
3. **Nearest chest first, by the memory's counts** (read, reachable containers within
   `homeChestRadius`; never the other half of a double chest), straight-line distance from the bot.
4. **Shulker boxes: whole for large amounts, taken out of for small ones** (Track BJ, decision
   [0052](decisions/0052-shulker-aware-jobs.md); the owner noted that asking for only 10 dirt
   still brought a whole shulker box, which only a large request should). The memory knows every full box's contents (`boxList` on the chest record, one entry per box, from
   the boxes' NBT `Items` at every read; `inBoxes` is their sum). The threshold is **half a box**
   (`halfBox`: 27 x the stack size / 2: 864 dirt, 216 ender pearls, 13 diamond swords):
   - still needed at least half a box: whole boxes holding at least half a box of the item are taken first,
     fullest first, before loose stacks; then the loose stacks;
   - less: the loose stacks first; then a box holding **nothing but the item** comes whole when what is still
     missing is at least what it holds (it would be emptied anyway; `!bring diamond 2` with a box of 2 diamonds
     brings the box); otherwise what is still missing is **taken out** of one box (a mixed box, or a need smaller
     than the box): the smallest box that holds enough, else the fullest; never a `bot_loot` box. The box is taken into a free hotbar slot, the chest closed, the box placed next to
     the bot (boxes.ts `takeOut`), just what is missing taken out, the box broken, picked up and put back into the
     chest it came from (`storeBox`; it keeps the rest);
   - a mixed box holding less than half a box of the item is never taken whole, also for a large need: items are
     taken out of it. An extract therefore never empties a box, so no empty box goes back into a chest (it would
     count as a spare there; `bring.ts wholeOk`, the plan and the withdrawal share it).
   - The extract never loses the box: a box that cannot be placed (no free cell, the place fails) or does not
     open comes whole as before; an interrupted extract (the box is always picked up again) or a box its chest no
     longer takes is a debt: the next withdrawal or unload puts it back into that chest first (found by the NBT it
     holds), never into another chest. Meanwhile the box is owed: no Supply source or stow target, never unloaded or
     emptied elsewhere. A put-back that fails (the chest full, the box not with the bot) is kept and said in the
     reply (`the shulker box from chest 1 2 3 could not go back yet (...)`), and given up after 3 tries (`gave up
     putting the shulker box back into chest 1 2 3 (...); it stays with me`).
   The replies say which: `a full shulker box comes along` / `2 full shulker boxes out of chest ...`, or
   `some taken out of a shulker box, which goes back` / `10 taken out of a shulker box from chest ..., the box
   went back`. `!bring shulker` takes empty boxes before full ones.
5. **Short**: what the chests do not hold is said at the start (`only 8 known: 12 short`) and at the
   end (`12 short: the chests hold no more`); the bot brings what there is.

### The withdrawal (`HomeLogistics.withdraw`)

Plan, walk to the plan's first chest (the scan's stand cell, `face: false`, the same reach rules as a
scan), open it, take the item's stacks with `chest.take` (or whole boxes), refresh that chest's record
from the window, close, plan again. A chest that held less than remembered gives what it has and the
refreshed memory sends the next round to the next chest; a chest that gives nothing is not tried again
in this job. Track BJ: an extract needs 3 free inventory slots (the box, and two kept free while taking out);
without them the box comes whole. The memory follows every take at once: counts go down, an emptied chest loses the item, a
box taken out leaves the box counts and `inBoxes`; `!stock` shows it right away and the next scan
refreshes it anyway.

### Several kinds in one take (`HomeLogistics.takeLoose`, Track B13)

A build's fetch round names a dozen kinds of a few blocks each ([build.md](build.md) "Rounds for a furnished part").
`takeLoose(want)` takes the loose stacks of all of them in one job: `want` is how many more of each item (not what is
carried in all); each read chest the memory says holds any of them loose is opened once, the nearest first, and every
wanted stack in it is taken while more than `keepFree` inventory slots (default 1) stay free. A stack that tops up a
carried one needs no slot and still comes. Nothing comes out of a shulker box in a chest (`!bring` does that, a kind
at a time), no room is made (the caller asks for what fits), and the memory follows each chest at once. It ends
`inventory_full` when a wanted stack found no slot, `interrupted` when cancelled. `looseCounts()` is what the read
chests hold loose, by item. No chat command uses it: `!bring` stays one item with its delivery walk.

### One job at a time, but never for good (Track B13)

The logistics' jobs (scan, unload, withdraw, park, take) and the supply's box jobs run one after the other
(`HomeLogistics.serial`). A job waits for the one before it at most 10 minutes (`LOCK_MAX_MS`), then goes on with a
warning in the log: a box step that never ended (its waits were due at ticks of a clock that had started again, see
[build.md](build.md) "Every box step ends") held every later job until the bot was restarted.

### Room for a take (Track K3)

Decision [0096](decisions/0096-milk-on-hand.md) point 12. A take with no free slot for what it wants used to end
`inventory_full` at the chest with nothing taken; a bot home from a long job with every slot full could not take two
buckets out of a chest holding hundreds. The withdrawal now makes the room first, in one place, so every caller gets it:
`!bring`, `Supply.ensure`'s home route (the milk, the rockets and their materials), the trip readiness.

1. **The slots the take needs** (`slotsForTake`, unloader.ts): the stacks of the item beyond what the carried partial
   stacks of it hold (in the first name's stack size: a milk bucket 1, an empty bucket 16), one per whole box, three to
   start a take out of a box; plus `spare`, the slots the caller's job needs after the take (`WithdrawRequest.spare`,
   `EnsureOptions.spare`): one for the crafted rockets after a take of paper or gunpowder, two after sugar cane (the
   paper, then the rockets), k - 1 after a take of empty buckets (a stack of k buckets turns into k milk buckets; the last
   fills in place).
2. **Before each chest trip**, with fewer free slots than that, and in reach of home (`homeChestReach`, home/reach.ts:
   within `homeChestRadius` + 8 across and 16 up or down, or `atHome`): the missing number of stacks is unloaded first.
   After a take that still ran full (a stack that did not merge) once more; two room steps per withdrawal at most.
3. **Which stacks go** (`roomChoice`, unloader.ts, pure): those an unload plan without box or fill steps moves whole
   into one chest. So nothing the unloader keeps goes (the kit, gear and food, the throwaway, crop and seed reserves,
   `milk_reserve` and `rocket_reserve`, the fireworks box, `bot_loot` boxes); a stack whose reserve stays frees no slot and stays;
   no shulker box goes (an unload of loot, never of the carried boxes); the take's own item never goes; while a build
   runs, nothing its fetch needs goes either (Track B6: what the current bill needs, brings, makes or makes from,
   docs/build.md "Trips, chores and a full inventory"). The chest taking
   the most such slots first (the fewest trips), the main inventory before the hotbar, the last slot first; only as
   many as needed.
4. **No room made** when nothing qualifies (`nothing to unload (what I carry is kept, or no chest has room for it)`), when
   a `!test inv` save holds the chests (`held: ...`), or out of reach of home (`not at home: I am 60 blocks from home
   (they count within 24)`): the take then runs as before and ends `inventory_full`; the reply gives that reason.

The log: `withdraw: no room for 2 stacks: unloading 2 first`, then `withdraw: made room: unloaded 2 stacks (64 tuff, 64
calcite) into 1 container in 3.1 s; 2 free`. The report (`WithdrawReport.room`) carries the slots needed, the stacks
unloaded and where, and why none (or too few) were; `roomLine` words it for the replies: `!bring` (`brought 2 buckets
home (from 1 chest; made room: unloaded 1 stack (64 andesite))`), `!milk` and `!rockets` (`...; made room: unloaded 2
stacks (64 tuff, 64 calcite)`). `Supply.ensure` says a full inventory in words: `my inventory is full (no room made:
...)`.

### A build's boxes and cells (Track B15)

Decision [0144](decisions/0144-room-near-home.md). While a build exists (running, paused, stopped or resumable; after a
restart the progress file gives its kinds and box), `HomeDeps.build` (tasks/process/build.ts `buildKindsOf`) names what
it places. The home logistics then:

- take no shulker box of a kind the build places for a spare: not a carried one (`carriedSpare`), not one parked in a
  chest (`takeSpare`), and not one counted as an empty box in a chest for a fill or a stash (`PlanOptions.buildBoxes`);
- box none of the build's items (the unload's and the tidy's `skip`): they stay loose, where the build's rounds take them;
- read no container inside the build's box as a home container. `records()` and the scan leave it out, so the boxes a
  stopped build placed at its site inside the home radius are neither filled by an unload nor counted as home stock.

A finished build's boxes are home containers again.

### What a build carries (Track B16)

Decision [0145](decisions/0145-a-start-that-loses-the-connection.md). `HomeDeps.build` also names the build's loose-only
items (`loose`: banners by colour, a water build's buckets; materials.ts `looseOnlyItems`). While a build exists, the
unload (`planUnload`'s `build` option) keeps:

- the build's carried boxes: every unnamed box of a known kind that is not the flight kit and is empty or holds the
  build's items (`buildCarried`, kept as `build_box`). They are the build's stow room: not spares, not boxed, not
  counted as full boxes for the chore;
- its loose-only items (`build_loose`): never stored, never boxed (a banner's colour is lost in a chest's count).

A fetch build refused after its plan counts as existing for an hour, or until another build command or `!build stop`
(docs/build.md "A start that loses the connection"). Before, the idle unload after a refusal stored the bot's 8 empty
white boxes and 3 banner stacks.

### Boxes a chore left out (Track B16)

An interrupted box step marks its box standing in the shared box state (the logistics' and the Supply's). The next home
job picks it up first (`settleDebts`), and so does a build: before its bill, so the box's contents are counted
(docs/build.md).

### A scan across a drop (Track B16)

`HomeDeps.session` counts the connection's closes. A scan that sees it change ends with `connection lost`. It marks
nothing unreachable and remembers no container read after the close: the visit in flight is closed and dropped.

### The delivery

`!come`'s walk: the tracked player (the follower's `come`, within 2 blocks), else the locator bar's
position (up to 4 legs, then the tracked player), trip readiness first (a long trip with food or
health below 14 eats and puts armour on). `home` (or the console, or a player who is not online):
a walk to within 2 blocks of the home point, and the reply says why (`Steve is not online, so I took
them home`). The items stay in the bot's inventory (`!drop torch 64` hands them over).

`BringProcess` (tasks/process/bring.ts) is a user process (priority 40) with two phases; a
pre-emption (flee, guard, night, a newer command, `!pause`) cancels the running step and the phase
runs again on resume: the withdrawal takes only what is still missing (carried counts), the walk
starts again from where the bot stands. `!bring stop` / `!stop` end it.

### Replies

| Command | Reply |
|---|---|
| `!bring torch 64 to Steve` | `bringing 64 torches to Steve (from 2 chests)`, then `brought 64 torches (from 2 chests)` |
| `!bring iron 20` (8 in stock) | `bringing 20 iron to Steve (from 1 chest, only 8 known: 12 short)`, `brought 8 iron_ingots (from 1 chest; 12 short: the chests hold no more)` |
| `!bring diamond 2` (only in a box of 2) | `bringing 2 diamonds to Steve (from 1 chest, a full shulker box comes along)`, `brought 1 shulker box holding 2 diamonds (from 1 chest; a full shulker box out of chest 0 -60 -4)` (Track BJ: the box would be emptied anyway) |
| `!bring sand 10` (a box of 1728 sand) | `bringing 10 sand to Steve (from 1 chest, some taken out of a shulker box, which goes back)`, `brought 10 sand (from 1 chest; 10 taken out of a shulker box from chest 0 -60 -4, the box went back)` |
| `!bring dirt 1000` (boxes of 1728 dirt) | `bringing 1000 dirt to Steve (from 1 chest, a full shulker box comes along)`, `brought 1 shulker box holding 1728 dirt (from 1 chest; a full shulker box out of chest 0 -60 -4)` |
| `!bring coal home` | `bringing 64 coal to home (from 1 chest)`, `brought 64 coal home (from 1 chest)` |
| `!bring torch` (none) | `bring: no torch in the 5 containers I know (!stock torch; !get torch makes new ones)`; no chest read: `bring: I know no chest near home yet (!chests scan)` |
| `!bring status` / `stop` | `bring: bring 64 torch to Steve: walking to Steve, 12 blocks left (running)`, `bring: idle (last: brought ...)`; `stopped bring ...`, `bring: nothing to stop` |
| failures | `bring: carrying 64 torches but could not get to Steve: not_found`; `bring: found no torch: the chests held less than remembered (!chests scan reads them again; ...)` |

NL (`!do`): the `bring` step (`{"command":"bring","item":"torch","count":64,"to":"home"?}`): "bring me
64 torches", "fetch some coal from home", "bring the diamonds to me" map to it; "get me coal" stays
`get`. The prompt's step lines say the difference, so the answer step can explain it.

## Supply: one shulker layer for every job (wave 12, Track BJ)

The owner noticed that the smart shulker box features were not applied to every feature, building and
scaffolding included. Decision [0052](decisions/0052-shulker-aware-jobs.md). One layer answers "how many of this
do I have" and "get me n of it loose" for every job, so no feature hand-rolls box handling.

Only `!build` used it until the owner pointed out again that the bot knew what its boxes held but never used it
for food and the like. Now also (through `restockFromBoxes` / `carried`):

| Job | What it takes out of a carried box |
|---|---|
| eating (`EatController`, also trip readiness) | no food loose, or only bad food: 16 of the good foods (`BOX_FOODS`: no rotten flesh, raw chicken or golden apples), then eats; never while fighting, in water or off the ground |
| the food chore | counts the food in the boxes with the loose food (`boxedFoodPoints`): no hunt while the boxes hold enough |
| `!tunnel`, `!quarry` torches, branch mining | no torch loose at a torch spot: 32 torches (`TORCH_RESTOCK`) |
| flights (`!fly`, autoFly) | no rockets loose and no fireworks box: 64 rockets from any other carried box (a `bot_loot` or mixed box) before the takeoff; the kit check (`kitReady`) counts them |
| milk (Track K1, docs/pve.md "Milk on hand": the readiness of a long trip, `!milk`, the milk chore) | fewer than `milkKeep` (2) milk buckets loose: the missing ones out of a carried box, then (in reach: within `homeChestRadius` + 8 of home, Track K2) out of the home chests through the withdrawal; `!milk` and the chore also take empty buckets the same way for the cows. `!unload` and the room chore keep `milkKeep` milk buckets and the empty buckets that refill the rest (keep reason `milk_reserve`); further milk and empty buckets are unloaded like loot |
| rockets (Track R9, docs/flight.md "Rockets on hand": `!rockets`, the rockets chore, the readiness of a long trip that may fly) | fewer than `fireworksKeep` (64) rockets in all carried places: rockets out of the home chests (at home only), then paper and gunpowder loose, out of a carried box, then (at home only) out of the home chests through the withdrawal, and sugar cane the same way when the paper is short and a crafting table is carried or near; the readiness of a trip takes only from the inventory and the carried boxes. `!unload` and the room chore keep the materials of one craft round (keep reason `rocket_reserve`) |


| Part | What |
|---|---|
| `BoxOps` (supply/boxes.ts) | the primitives: `place` (a carried box on a `boxSpots` cell next to the bot, never on a cell `avoid` names nor below one), `takeOut` (items out of a placed box, two inventory slots always free, optional item filter and amount), `putIn` (place, deposit up to 3 passes, break, pick up), `breakAndPickUp` / `pickUpOrFetch` / `fetchLeft` (a box left on the ground is fetched later), `recover`. A cancel never leaves a box standing: the box is always broken and picked up again. The logistics' BoxOps and the Supply's share one state: `standing` (cells where a box stands or is being placed, marked before the place and cleared once the box is confirmed gone; the home chore ignores their block updates) and the left boxes. A box whose break was interrupted stays `standing`; `recover` breaks and picks it up and fetches the left boxes at the start of the next unload, withdrawal, ensure, stow or build run (the build: on the ground, never on a column), within 24 blocks of the bot only (a farther one is kept). Chat says where a box was left (`left a shulker box on the ground at x y z; I pick it up when I am near it again`); a box on the ground is given up after 3 walks or 30 minutes (`gave up on the shulker box left at x y z (not found)`). After a cancel the clean-up is one break and one pickup within 4 blocks (no walk): the process that pre-empted owns the bot |
| `Supply.available(item)` | loose + inside the carried boxes (not the fireworks box, not unknown ones; `bot_loot` boxes count) + the chest memory at home (loose and boxed, `stockOf`) |
| `Supply.ensure(item, n, opts)` | n loose by the cheapest route: the carried box holding most of it, just what is missing taken out (at most 4 boxes, stopping at the first round that does not end with the box back; 2 free inventory slots needed, else `my inventory is full`); with `home` the rest through `!bring`'s withdrawal. The box work runs under the logistics' serial lock (never during an unload, scan or withdrawal) |
| `Supply.room(item)` | how many more fit loose with 4 slots kept free: the build caps a refill to it |
| `Supply.stow(item, keep)` | the loose surplus beyond `keep` into a carried box with room (`bot_loot` first, then the emptiest) |
| `Supply.topUpThrowaway(min)` | `ensure` over the throwaway kinds |

Users:

- `!bring`: its extract is `BoxOps.takeOut`; its spare-box and fill steps (`viaSpareBox`, `boxStepRun`,
  `fillStep`) use `BoxOps.putIn`; `Supply.ensure`'s home route is the bring withdrawal.
- `!build` (docs/build.md "Materials"): the materials count the carried boxes; the runner refills a block it
  ran out of from a box placed off the build's footprint, tops up a column's blocks and scaffold blocks on the
  ground before pillaring, and stows the rest at the end.
- The throwaway reserve: the build's scaffold top-up. Navigation, mining and the fall clutch read the loose
  inventory only (see the ADR, "Deferred").
- `!get` stays chest-free: it never calls the home route.

### Measured (e2e home-supply on bds-home, 2026-10-31, 4/4 green, 131 s)

| What | Result |
|---|---|
| `!bring dirt 1000`, chest A: 640 loose dirt + a box of 1728 dirt | 2.9 s; the box carried whole, A keeps its 640 loose dirt |
| `!bring sand 10`, chest B: a box of 1728 sand | 7.8 s; 10 sand carried, the box back in B, memory `boxList [{sand: 1718}]` |
| `!build` fill 5 x 3 x 5 cobblestone, 20 loose + a carried box of cobblestone | 75 / 75 placed in 62 s; 55 out of the box (placed off the footprint), the box holds 73, 0 loose cobblestone left, the 16 dirt reserve kept |
| `!unload` with 192 carrots, 64 wheat seeds, 20 cooked beef | 148 carrots and 32 seeds unloaded; 44 carrots, 32 seeds and the beef kept |

### Measured (e2e on bds-home, 2026-10-30, two runs, 6/6 green each, 89 s per run)

| What | Result |
|---|---|
| 64 torches: 40 + 30 in two chests 10 blocks apart, to a player 30 blocks away | 13.6 / 13.7 s from the command; 1.92 blocks from the player; truth: 64 torches carried, 6 left (memory and truth) |
| 3 stacks of cobblestone (2 + 1) from the same two chests to the same player | 13.6 / 13.7 s; 1.92 blocks from the player; truth 192 cobblestone |
| iron 20 with 8 iron ingots in one chest | 7.4 / 7.5 s; 8 brought, 12 short said twice |
| diamond 2, only in a shulker box | 7.5 s; the box (NBT 2 diamonds) carried, the chest's record without boxes. Track BJ second review: the box comes whole again (it holds nothing but the 2 diamonds asked for) |
| coal home, the bot 20 blocks east | 5.5 / 5.6 s; 1.95 blocks from home, 64 coal |

## Measured (e2e on bds-home, 2026-10-29)

Final code: two gate runs of `home-chests` + `home-shulker` (5/5 green each, 75.4 s per run with
both files in parallel) and six runs of `home-shulker` alone (6/6); figures below span those and the
earlier runs of the same scenarios:

| What | Result |
|---|---|
| `!chests scan`, 5 containers (6 blocks) within 7 blocks | read in 5.9 to 6.1 s; memory equals truth:container for every container (counts, free slots, size) |
| `!unload`, 8 stacks into 4 containers (coal, logs, double chest, barrel) | 5.4 to 5.6 s, 4 chest trips, 12 requests (12 on the shared Containers) |
| autoUnload chore, 10 stacks after a 12-block `!goto` home | the unload itself 2.2 to 2.9 s (17 to 18 requests); done 5.8 to 6.9 s after the `!goto` |
| spare boxes: 30 stacks, every container full, 3 empty boxes in the box chest | 1904 cobblestone into 2 boxes (1728 + 176) in 14.1 to 16.4 s, 7 chest trips, 34 requests (37 to 39 shared: the survival keeper restocking the hotbar and the placer fetching the box); both boxes back in the box chest (NBT `Items` read from the chest window's inventory_content), 16 cobblestone kept (truth and model agree) |

## Tests

```sh
pnpm --filter bot exec vitest run --project unit home- cache/chests       # unit, fakes only
node scripts/bds.mjs --profile home up && node scripts/bds.mjs --profile home pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home- --silent=false   # ~75 s
```

Env: `HOME_BDS_HOST` (127.0.0.1), `HOME_BDS_PORT` (19196), `HOME_BDS_CONTAINER` (bds-home),
`HOME_VERBOSE=1`. Every run uses its own random 256-block cell from x, z = -30720, settings and
waypoints in memory, no world cache directory; the containers are emptied and the area cleared at
the end.

- `home-chests`: a home of 4 chests (coal + iron, oak logs, an empty double chest placed by the bot,
  3 empty shulker boxes) and a barrel with 5 dirt; `!chests scan` (memory = truth for all 5, the
  double chest one record of 54 slots), `!chests label ... wood`, `!chests`, `!stock coal`,
  `!stock shulker`; `!unload` with 2 stacks of coal, 2 of oak logs, 3 of cobblestone, 32 dirt, bread
  and an iron pickaxe (coal to the coal, logs to the wood chest, cobblestone to the double chest,
  dirt to the barrel through `barrel` slots, bread / pickaxe / 16 cobblestone kept, 12 requests);
  `autoUnload`: 10 stacks, `!goto` home, the chore unloads them.
- `home-reach` (Track AN): 2 floor chests (one with 5 coal), a chest on a 3-high stone pillar, 2 chests
  walled in (3 x 3 x 3 stone), 1 chest 12 blocks away in a walled room whose door is on the far side;
  `!chests scan`: `chests: 6 within 16 blocks, 3 reachable within 32 path blocks, read 3, 3 unreachable,
  in 4.9 to 5.1 s` (walled: `no path within 4000 nodes`, far: `path 38 blocks`), `!chests unreachable`
  lists the 3, `!chests` counts them apart; `!set homeChestWalk 0` + `!chests scan`: the far chest is read,
  the walled ones fail their walks (`goto: unreachable`): `read 1, 2 unreachable, 3 read less than 10 min
  ago, in 48 to 52 s`. Final code: 2 runs of all three files in parallel, 8/8 green each (141 to 147 s); 2 earlier
  runs (before `face: false`) green too.
- `home-shulker`: the same home, every container filled with stone (truth:chestput), 30 stacks of
  cobblestone: 2 boxes filled and stored, 16 cobblestone kept, no box left in the world, the box
  chest's boxes hold 1728 and 176 cobblestone and one stays empty.
- `home-boxing` (Track AV): (a) a chest of 27 stacks of cobblestone + a chest of 3 empty boxes, 10 stacks
  carried, `throwawayMin 0`: `!unload` boxes 27 stacks there (box from the box chest), the chest holds 1
  box (1728) + 10 stacks, the bot no cobblestone, memory and `!stock` (`cobblestone: 2368 in chest ...
  (1728 in boxes)`) agree with truth; (b) 2 `bot_loot` boxes (one holding 27 stacks of sand), 20 stacks of
  sand, the sand chest with 17 stacks (10 free), 3 spares: 2 box steps, all 64 stacks in the sand chest
  (2 boxes + 10 loose), both named boxes carried and empty, `kept 2 bot_loot boxes`; (c) `!drop all` keeps
  the 2 named boxes, drops an unnamed one; (d) the stash step fills the named box (hotbar slot 2), not the
  unnamed one in slot 1; (e) a full chest, no spare: `left 192 cobblestone (no room; chest ... is full and
  no spare shulker box is known)`; (f) a named box holding 20 stacks of rotten flesh + 7 of sand, the
  inventory full of sand (1 slot free): re-packed, the box holds 27 stacks of sand, the flesh is dropped;
  (g) wave 12: 4 `bot_loot` boxes of 10 stacks of cobbled deepslate + 2 loose stacks, a chest with 5 stacks of it (room),
  3 spares: one full box (27 x 64) filled and stored in the deepslate chest, the other 960 loose there, the spare chest
  holds 2, the 4 named boxes carried and empty, nothing on the ground; (h) wave 12: a double chest (placed by the bot)
  with 30 loose stacks of cobblestone, 3 spares, the bot carrying none: `!unload` leaves 1 full box + 3 stacks there.
- `home-bring` (Track AS): 4 chests by truth (A: 40 torches + 2 stacks of cobblestone, B 10 blocks from
  A: 30 torches + 1 stack, C: 8 iron ingots + 64 coal, D: a shulker box holding 2 diamonds, filled by
  truth as a block, broken and stored by the bot), a second connection 30 blocks east, `!chests scan`
  first: `!bring torch 64 to <player>` (64 carried, within 2 blocks of the player, 6 left in memory and
  truth, `!stock torch`), 3 stacks of cobblestone (measured), `!bring iron 20` (12 short, 8 brought),
  `!bring diamond 2` (the box comes whole: it holds just the 2 diamonds), `!get coal 4` (the hint line, then
  `!get stop`), `!bring coal home` from 20 blocks away (within 2 blocks of home).
- `home-supply` (Track BJ): chest A with 640 loose dirt + a box of 1728 dirt, B with a box of 1728 sand, C empty:
  `!bring dirt 1000` (the box whole, the loose dirt stays), `!bring sand 10` (taken out, the box back in B);
  `!build` with a carried box of cobblestone 14 blocks out of the home radius (the refill, the box off the
  footprint); `!unload` of a farm haul (the crop surplus goes, the reserve stays).
- `home-room` (Track V1, [inventory.md](inventory.md)): inventories set slot by slot by truth (`setslot`, the fireworks
  box by `boxdrop`) under a held user process; the room chore away from home (the late-game and the early-game
  inventory), the place and click faults with 36 of 36, and the home chore's slot trigger at home with a chest of
  spares; `ROOM_RUNS` runs a case (default 5).

### Truth commands (`packs/truth/src/home.ts`)

| Request | Answer |
|---|---|
| `chestput x y z typeId amount [stacks\|all]` | `{typeId, size, slots, free}`: `stacks` stacks of `amount` into the first free slots of the block's inventory |
| `namebox x y z slot\|boxes name` | Track AV: `{typeId, named}`: the custom name (ItemStack.nameTag) of the item in that slot of the container, or of every shulker box in it; the item keeps its data (a box its contents) |
| `nameinv playerName slot\|boxes name` | Track AV: the same in a player's inventory |
| `boxmix x y z typeId amount stacks [typeId amount stacks]...` | Track AV: an undyed shulker box dropped as an item at x y z holding those stacks in that order (placed, filled a tick later, destroyed; like fly.ts `boxdrop` with mixed contents) |

## Open points

- Track AV: re-pack junk: dropped at the box cell, the bot walked back over it and picked up 448 to 512 of
  1280 rotten flesh again in 2 of 3 runs. Now the bot walks back to the job's spot first, looks up and away
  from the box cell, then drops it: 1280 of 1280 on the floor in the review rerun. A job that later walks
  over the spot may still pick some up (the keeper drops it again when the inventory fills).
- Track AV: `!unload` empties a named box only when the inventory has 2 free slots; a run that starts with
  a full inventory deposits first and empties the box in the next pass (up to 6 passes).
- Track AV: the `!unload` reply lists every deposit; past 256 characters (the chat limit) it becomes `unloaded: 14 stacks
  into 3 containers`.

- The placer picks the first hotbar box of the wanted name: with `all` and a full box that is not in
  the hotbar while an empty box of the same colour is, the empty one may be placed (it is then just
  picked up again; the full box stays carried).
- A pre-emption while a spare box stands placed leaves it there; it then counts as a container at
  home (it holds the items) and the next scan reads it.
- No ender chest support (the slot type is unverified).

## Model fixes (world/containers.ts)

Found by the e2e while the survival keeper restocked the hotbar during a box pickup:

- A whole stack moved into an empty slot keeps its wire item, and an ok response keeps it too: a
  stored full box is counted as full in the snapshot right away (before, the chest's record said
  "empty" until the next visit).
- A refused or timed-out request restores only the slots the server has not rewritten since the
  prediction, and an ok response refills a slot it filled that another request's rollback emptied
  meanwhile (the item kind from its own prediction). Before, the survival keeper's hotbar restock
  (16 cobblestone from slot 31 to slot 1) racing the box take and pickup left the model wrong: once
  the picked-up full box vanished from the model ("not picked up again"), once the 16 kept
  cobblestone did (`item_stack_response ...: 16 items in unknown slot 0:1`), 3 of about 12 runs. With
  both fixes the keeper still collides (status 49 / 50, `bad_destination`) in about half the runs and
  the model stays right. The box is now taken into the last free hotbar slot (the keeper restocks
  the first ones), and a box is filled in up to 3 planning passes (a stack the keeper moved meanwhile
  is found again).
