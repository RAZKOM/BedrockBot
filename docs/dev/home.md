# Home logistics: how it works

The bot finds the containers around home, remembers what they hold, decides where each stack it carries goes, boxes
full chests and full loads into spare shulker boxes, takes stored items back out for `!bring` and for any job through
one supply layer, and walks a long job's full inventory home. The commands, replies and settings are in the user guide,
[../home.md](../home.md); the panel's Items tab over the same memory is [storage.md](storage.md). Decisions:
[0028](../decisions/0028-home-logistics.md) (chest memory, the decision table, spare boxes),
[0035](../decisions/0035-home-walking-distance.md) (walking distance), [0040](../decisions/0040-bring.md) (`!bring`),
[0044](../decisions/0044-boxing.md) (boxing, `bot_loot`, packing priority),
[0052](../decisions/0052-shulker-aware-jobs.md) (the supply layer, the bring extract, the crop reserve),
[0065](../decisions/0065-storage-database.md) (the storage index), [0096](../decisions/0096-milk-on-hand.md) (room
for a take), [0137](../decisions/0137-junk-never-stored.md) (junk), [0144](../decisions/0144-room-near-home.md) and
[0145](../decisions/0145-a-start-that-loses-the-connection.md) (a build's boxes and items),
[0090](../decisions/0090-room-in-the-inventory.md) (the slot trigger, the spares job).

## Files

| Path | What |
|---|---|
| `bot/src/skills/home/discovery.ts` | `findContainers` (World.find over loaded columns plus the world cache's marks), `chestNeighbours` (double chest halves), `visitOrder` |
| `bot/src/skills/home/unloader.ts` | `planUnload`: the decision table, pure; `unloadableStacks` (the chore's trigger); `UnloadStep` (`box`, `compact`), `planBoxSteps`, `emptyNamed`, `blocked`; `fill` steps (`planFillSteps`, `fillTarget`), tidy steps (`planTidySteps`, `box` with `tidy`); `slotsForTake`, `roomChoice`; `setCompactPlanner`, `setCompactRunner` |
| `bot/src/skills/inventory/junk.ts` | the junk rule (`junkOf`, `chestJunk`, `junkCandidate`, `dropOrders`); the unloader takes the junk out of its plan, the logistics throw it away (`dropPlannedJunk`, `doCleanJunk`, `junkCleanLine`) |
| `bot/src/skills/home/families.ts` | decision 0166: every item's family (`familyOf`: rules, then a table; `misc` only with a reason, `miscReason`), the words on a chest that name one (`familyOfWords`, `declaredFamily`), a chest's family (`chestFamily`: declared, else the most stacks) |
| `bot/src/skills/home/categories.ts` | the coarser categories of `!stock` and the storage search (`ores`, `wood`, `food`, `blocks`, `junk`, `tools`) |
| `bot/src/skills/home/memory.ts` | snapshot -> record, records -> unloader targets, the `!chests` / `!stock` lines (`chestsLine`, `familyLines`), `signOf` (a container's own name or a sign on it) |
| `bot/src/skills/home/stock.ts`, `storage.ts`, `search.ts` | decision 0065: the counting `!stock` and the storage index share; the storage index (every container in every dimension plus the carried items, freshness); the ranked search with its groups and aliases ([storage.md](storage.md)) |
| `bot/src/skills/home/logistics.ts` | `HomeLogistics`: the scan and unload jobs (walk, open, snapshot, deposit, spare boxes), serialised; `withdraw` (walk, open, take, refresh); `takeLoose`; `fillStep` (rounds through the carried boxes: `emptyBox` with `only`), `tidy` / `tidyDue` / `tidySteps`, `settle` / `debts` (a failed or interrupted box step puts back what it took), `leftBoxes` / `pickUpOrFetch`, `MAX_FILL_ROUNDS`; `returnSpares`, `spareChest` |
| `bot/src/skills/home/trip.ts` | `HomeTrip`: a long job's full inventory walked home, unloaded (`unload`'s `hold`: the job's own items stay) and walked back ("The trip home" below) |
| `bot/src/skills/home/reach.ts` | `chestGoal` (the walk to a container), `probePath` (a bounded, sliced probe plan), `verdict` (path length against `homeChestWalk`), `pathBlocks`, `homeChestReach`, `homeArea` (the home area, below) |
| `bot/src/tasks/home-area.ts` | Track RF23: `choreArea` (a chore's look at the home area: the home logistics' when wired, else the home point's reach), `choreHere` (in it, or the `not here: ...` reason a chore with work due gives), `NOT_HERE` |
| `bot/src/world/cache/chests.ts` | `ChestMemory`: the per-server chest memory, a sidecar of the world cache (`chests.json`); `inBoxes` (what the full shulker boxes hold); decision 0065: `onChange` (the panel's `storage` topic) and `byDimension` |
| `bot/src/skills/home/bring.ts` | `resolveBringItem` (the word -> item names), `planBring` (carried first, nearest chest, boxes last), `stockOf`, `parseBringArgs`, `itemsText`, `wholeOk`, `halfBox` |
| `bot/src/tasks/process/bring.ts` | `BringProcess` (user: the withdrawal, then the delivery) |
| `bot/src/chat/commands-bring.ts` | `!bring`, `BringController`, the delivery walk (come's logic), the `!get` stock hint |
| `bot/src/tasks/process/unload.ts` | `HomeJobProcess` (user: `!unload`, `!chests scan`), `HomeChore` (auto, PRIORITY.chore); `unloadWanted`, `sparesWanted`, `sparesKeptLine` |
| `bot/src/chat/commands-home.ts` | `!unload`, `!stock`, `!chests`, `!boxes`; wiring of the chore, the room chore, the block-update trigger, the `!get` hook, the trip |
| `bot/src/skills/container/chest.ts` | slot type per block kind (`slotTypeForBlock`), `snapshot` / `snapshotOf`, `depositSlots`, `take`, `stacksOnto`, the shulker box names and NBT readers |
| `bot/src/world/containers.ts` | `setSlotType` / `slotTypeOf`: the item_stack_request slot type per open window; a whole stack moved into an empty slot keeps its wire item (NBT) |
| `bot/src/config/settings.ts` | `homeChestRadius` (number, 16, 2..48), `homeChestWalk` (path blocks, 64, 0..256; 0 = radius only), `autoUnload` (boolean, on), `getSuggestsBring` (boolean, on), `keepBoxName` (text, `bot_loot`; 1..32 characters), `foodReserve` (items, 64, 0..2304), `seedReserve` (items per seed kind, 32, 0..2304), `throwawayMin` (blocks, 16), `compactOnUnload` (on), `milkKeep` (2), `fireworksKeep` (64), `elytraSpare` (on) |
| `bot/src/skills/nav/goals.ts` | `getToBlock` option `low` (a side cell's feet up to `low` blocks below the block; default 1) |
| `bot/src/skills/home/boxing.ts` | named boxes (`isKeptBox`, `keepBoxName`), carried boxes and spares, `placesExactly`, the `!boxes` line, the `kept 4 bot_loot boxes` line |
| `bot/src/world/inventory.ts` | `itemDisplayName(raw)`: an item's custom name from the wire item's NBT |
| `bot/src/skills/container/stash.ts` | the named box first, packing priority (`DROP_FIRST`, `packClass`, `packOrder`, `boxChoice`), the re-pack |
| `bot/src/skills/supply/boxes.ts` | `BoxOps`, the shared box primitives (place a carried box off the cells to avoid, `takeOut`, `putIn`, break and pick up, fetch a box left on the ground) |
| `bot/src/skills/supply/supply.ts` | `Supply` (`available`, `ensure`, `room`, `stow`, `topUpThrowaway`, `putInto`), `setSupply` / `supplyOf` (one per task, registered by commands-home) |
| `bot/src/skills/supply/bow.ts` | Track BK1: the bow's kit from home (`bowKitNeed`, `bowPick`, `BowKit`: the home chore's `bow` job; [pve.md](pve.md) "The bow") |
| `bot/src/world/cache/ender.ts`, `bot/src/skills/home/ender.ts` | decision 0175: `EnderMemory` (the ender slots as last read, the ender chests known by place and dimension; `ender.json`), `watchEnder`, `EnderOps` (the session: which ender chest, set down, open, use, close, pick up), `enderRefusal`, `keepFor` ("The ender chest" below) |
| `packs/truth/src/home.ts` | `truth:chestput` (fill a container block), `namebox`, `nameinv`, `boxmix`; reading one is `truth:container` |
| `docker/compose.home.yml` | `bds-home`, udp/19196, flat, peaceful |

## Processes

| Process | Kind, priority | Wants control |
|---|---|---|
| `unload`, `chests` (`HomeJobProcess`) | user, 40 | until the job ends |
| `home-chore` (`HomeChore`) | auto, 30 (chore) | within 8 blocks of home (4 vertical) and no user process: the session scan, appeared containers; with `autoUnload` on and at least one read container: more than 8 stacks of unloadable items or any full shulker box, or fewer than 4 free slots with anything to unload, a spare empty box included (an unload that left items or failed waits 5 minutes); with nothing to unload, the `spares` job: the empty boxes beyond the stash step's one into the chest of spares, whatever the free slots (none known or full: kept, said once; one that moved none waits 10 minutes; [inventory.md](inventory.md)), or a `!get` job that just ended at home (anything unloadable; the line `unloaded: ...` goes to chat after the job's reply); nothing to unload and a tidy step due: the `tidy` job (one that boxed nothing waits 10 minutes); Track BK1: with `mobBow` on and a read container known (`autoUnload` on or off), after an unload that is due, the `bow` job when the bow's kit lacks what the home chests hold (one that took nothing waits 10 minutes; [pve.md](pve.md) "The bow"); Track BK2: the `bow` job's take walks to the chests, and a cut one goes on where it was cut. Track RF42: after the `bow` job, the `silk` job while the bot carries an ender chest and no Silk Touch pickaxe and the chest memory knows one at home (`ChestRecord.silk`, a pickaxe kind; `autoUnload` on or off): `fetchSilkPickaxe` takes it back (one that took none waits `SILK_BACKOFF_MS` 10 minutes). Track RF23: every job starts anywhere in the home area ("The home area" below; before, the scan, unload, spares and tidy jobs needed 8 of the home point and only the bow job the chests' reach); out of it with an unload or the bow job due, the status says `home chore: idle (not here: 43 blocks from home, out of the home area)`. Track RF45: a job that ends more than `CHORE_HOME_BACK` (8, level) from home walks home after it once no other job is due (`HomeChoreDeps.homeFar`, `walkHome`: the home return with `ifIdle`, gated by the pve's `homeWayBlock` with `reach`, see docs/dev/pve.md `jobHome`); blocked, `home chore: tidy done 18 blocks from home: not home yet: <why>` once a reason, tried again at each look. On a Realm (check 42) the tidy walked 74 blocks to a field's chest and left the bot there |
| `room` (`RoomChore`) | auto, 30 (chore) | idle with fewer than 4 free slots and nothing else in control for 3 s: merges split stacks and moves rockets beyond two stacks into the fireworks box; away from the home chests also the junk, loot into a carried box, compaction and stone beyond `dropStone`; at home it waits while an unload is due ([inventory.md](inventory.md)) |

`!unload` and `!chests scan` are user processes (priority 40): `!stop` ends them, flee / guard / night pre-empt them
and the job runs again from a fresh plan when it resumes. `all` empties the full shulker boxes carried first (placed,
opened, emptied into the inventory, broken, picked up) and then unloads their items like the rest.

All the jobs run one after the other on one `HomeLogistics` (a pre-empted job finishes its current step before the next
starts). All container traffic goes through the task's one Containers: `requests` in the report are the job's own
item_stack_requests (one per (stack, destination slot)), `shared` counts every request on the Containers while the job
ran (the keeper restocking the hotbar, the placer fetching the box into the hotbar).

### One job at a time, but never for good

The logistics' jobs (scan, unload, withdraw, park, take) and the supply's box jobs run one after the other
(`HomeLogistics.serial`). A job waits for the one before it at most 10 minutes (`LOCK_MAX_MS`), then goes on with a
warning in the log: a box step that never ended (its waits were due at ticks of a clock that had started again, see
docs/build.md "Every box step ends") held every later job until the bot was restarted.

**A teleport ends the job (Track RF7).** A chest job (scan, unload, withdraw) that sees the bot moved more than
`MOVED_FAR` (16) blocks by a teleport (the input loop's `teleport` event carries `from` and `to`) ends where the bot
is: the walk to the next chest is stopped, the chest it was going to is not marked, and the log says `home: moved N
blocks by a teleport during a chest job: it ends here (no walk back)`. Before, every teleport during the home chore's
chest read was followed by a walk back (162 blocks once).

**The unload line counts what left.** The unload plans its moves from what is carried; a kind it meant to store that
left the inventory some other way while it walked (the keeper's throw, a death drop, a player's take) is named:
`; 3 string left the inventory meanwhile (not into a chest)` (`goneMeanwhile`), so the stacks counted and the items
gone agree. The log says `unload:` once.

## Discovery

- Where: every chest, trapped chest, barrel and shulker box block within `homeChestRadius` (default 16, a sphere around
  the home block's centre). Loaded columns are searched block by block (World.find without a class: ~110 k blocks for
  r = 16, done only when a scan runs); unloaded columns through the world cache's marks (chests, trapped chests,
  barrels and shulker boxes are marks: `isInteresting` in world/cache/classes.ts).
- When: `!chests scan` (every container, also those read in the last 10 minutes); automatically (the chore) once per
  session when the bot first stands within 8 blocks of home with no user process and every column within
  `homeChestRadius` of home is loaded ([../world-model.md](../world-model.md) "Seen areas": a scan of half-loaded
  columns would end the session's search on what it had not seen); and when a container block appears
  within the radius (a block update: read that one) or disappears (forgotten at once, no walk). The bot's own box
  placing and breaking during a job is ignored.
- What: every container not read in the last 10 minutes (and not remembered as unreachable) is probed ("Walking
  distance probes" below); for the session's scan (the chore's first at home after a spawn, `ScanOptions.session`) the
  last hour (`SESSION_FRESH_MS`, Track PF1: a restart or a reconnect is no absence; the chest memory and its read times
  are in the world cache, and within a session no scan reads a container again either. On a Realm 48 such scans in a
  week read all 89 containers in reach again, about 70 s each, most minutes after the last read); the reachable ones are visited in nearest-neighbour order, at most 64 per scan: walk
  (`chestGoal`), open, snapshot, close. A container that does not open is reported and not retried for 2 minutes by
  the chore; one whose block is no container any more is forgotten.
- Double chests: the window has 54 slots (`inventory_content`). The open half becomes the record (`double: true`, size
  54), its other half the `partner`, which is never a container of its own (not read, not a target, left out of
  `!chests` and `!stock`). The other half is the one the chest's block entity names (`pairx`, `pairz`, sent with the
  chunk and by `block_entity_data`; `chestPairOf` in discovery.ts: a cell beside it with a chest of the same kind), else
  the single same-kind horizontal neighbour (`chestNeighbours`; two or more and no block entity: none recorded).
- Track RF54 (Realm check 50: 92 of 182 `unreachable`; 71 of them stood behind a double chest in a storage wall two
  chests deep, the front chest's other half by its contents, with a single chest beside it): the scan pairs the found chests by
  their block entities before it probes (`pairHalves`: the half read before stays the record, else the one nearer
  home); the other half gets no record (one it had, unread or stale, is dropped: its contents are its twin's), is not
  probed, not counted in `found` or `reachable`. When no way reaches the kept half and one reaches the other, the
  other is probed and becomes the record (`chestGoal` of either half opens the same window). On bds-home (e2e
  rf54-chests: 5 columns 2 high, 4 of them doubles front to back) 523e3472 found 20, 10 unreachable; now 12, 2 (the
  two singles shut in behind). Tests: rf54.test.ts section 3.

### A scan across a lost connection

`HomeDeps.session` counts the connection's closes. A scan that sees it change ends with `connection lost`. It marks
nothing unreachable and remembers no container read after the close: the visit in flight is closed and dropped.

## Walking distance probes

The radius alone read every container above floor level as a walk that failed (`goto: unreachable` after 3 plans),
so a container is home storage only when a walk from home reaches it (decision 0035):

- **Candidates**: the radius stays the cheap filter (`homeChestRadius`, 16, up to 48).
- **Probe plans first** (no walking): every candidate gets a bounded plan (reach.ts `probePath`: 4 000 nodes / 300 ms
  of search, in 8 ms slices with a yield to the event loop between them, on the main thread like the miner's probes,
  never digging or pillaring) from home, or from the bot when it stands within 8 blocks of home. The path's length
  (sum of the steps, blocks) is the container's walking distance. A container is **unreachable** when the probe finds
  no path (`no path`, `no path within 4000 nodes`, `no path in the loaded world`) or a path longer than
  `homeChestWalk` (`path 38 blocks`; default 64: a multi-floor house's upper-floor chests are 40 to 45 path blocks
  from a basement home; `0` = no probes, radius only).
- **From home after all**: a probe from the bot's spot that finds no path, while the bot stands off home's block, is
  made again from home. Its result is the container's: `unreachable` is only for a container no path from home
  reaches (a row of chests 33 path blocks from where a chore had left the bot was marked unreachable, and the next
  bill ignored a fresh record).
- **Unreachable memory**: the record keeps `unreachable` (the reason), `unreachableAt` and (Track RF56)
  `unreachableFrom`, the cell the probe or the walk started from, in `chests.json`; scans skip it for an hour,
  `!chests scan` probes it again at once, a read clears it, `!chests clear unreachable` takes the mark off, `!chests clear all` forgets it with the rest. A walk that fails
  during a scan (`goto: ...`) marks it too. Unreachable containers are never unload targets; `!stock` still counts what
  they held when read.
- **A mark from elsewhere** (Track RF56, logistics.ts `markedAway`, `MARK_MOVED` 8): a mark whose start cell lies more
  than 8 blocks (on any axis) from where this scan's probes start is probed again whatever its age, and a build's fetch
  (`BuildHost.reprobe`) runs a scan of just those before its bill. A scan whose bot stands off home where no walk
  from it reaches a container while one from home does (the probe from home passed after the bot's own failed) and
  whose walk there then fails, marks nothing: that container goes to `failed` (`... (a walk from home gets there)`) and
  the others only home reaches go to `pending`, no walk each. On the Realm a build's fetch scanned from a trench the
  build had dug: 17 walks failed, all 17 chests were marked for an hour, and the next round gathered logs and sand
  that the chests held.
- **Marks made near the body** (Track RF58, `markedElsewhere`, `reprobeLine`, `ChestRecord.unreachableShut`): the
  marks kept for their hour whose start cell is another cell than the feet's (within `MARK_MOVED`) are grouped by that
  cell; each group's nearest container is probed from where the scan's probes start, and when the probe finds a way
  the whole group is probed and read as fresh ones (`chests: the 3 containers marked unreachable from x y z probed
  again: a way from here reaches x y z`). One probe a group, so a group still out of reach costs one plan. A mark made
  by a probe or a walk whose start was shut in (below) keeps `unreachableShut` (the places the body could stand) and
  is probed again from any other cell (`markedAway`). The build's reprobe (`BuildHost.reprobe`) hands the scan every
  mark with a start cell and lets the scan judge them from where the bot stands; before it chose the marks by the
  body's distance and the scan judged them from home, so a mark made 4 blocks off was never tried again.
- **A start shut in** (Track RF58, skills/nav/shut.ts `shutNodes`, `shutWords`, `SkillResult.shut`): a walk whose
  every plan was an exhaustive `none` from a standable start, and that walked no segment, failed for its start, not
  its goal: the region the body stands in has no way out, whatever its size (Track RF60: a closed room counts; the
  bound is `SHUT_NODES` 4096, for the cost; docs/dev/pathfinding.md "A start shut in"). A scan whose walk fails so
  marks nothing, puts the rest in `pending`, logs `chests: I am shut in at x y z: no way out without digging: N
  containers left for a scan from elsewhere, none marked by this scan` (` (N kept from earlier)` when older marks
  stand) once and stops walking; a scan whose probes start at home while the bot stands elsewhere first probes the
  nearest container from the body (Track RF60: on the Realm the probes from home said 17 reachable and the walks from a
  closed room 4 below then failed one by one), and a probe that finds the start shut in ends it the same way with no
  walk; the end line says the shut words (`ScanReport.shutIn`). Unreachable entries carry
  `from` (`unreachableFrom`: ` from x y z`; with more places the nearest one or two to where the scan stood,
  `ScanReport.at`: ` from x y z and 1 more place`, Track RF59). On the Realm a `!chests scan` from a 1 x 1 pocket
  walked to all 19 containers, marked each for the hour and said `19 unreachable`. The home chore (Track RF59,
  `HomeChore.shutAt`) keeps the cell a scan found shut in and starts no scan of its own while the feet stand in it (on
  the Realm it scanned again 1 s after `!chests scan` had said shut in); `!get`'s take from such a start ends with the
  shut words (`WithdrawReport.shutIn`, `EnsureResult.shutIn`, commands-get.ts `shutGetLine`).
- **The build's probe** (Track RF59, RF60, logistics.ts `marksFor`, `ScanOptions.probeOnly`, commands-build.ts
  `billLacks`): the build's reprobe hands the scan only the marks whose last read holds what the bill lacks: first
  those holding the blocks themselves (to make or short), nearest the body first until those are covered, and only
  when they fall short those holding the materials it gets (on the Realm the nearest-first pass over both took the sand
  chest, met the sand, and left the chest of glass marked: the bill planned a smelt), and the scan runs `probeOnly`: a
  probe that finds the way clears the mark and the last read stands (`ScanReport.cleared`, `reprobeLine`'s `N reachable
  by plan`); nothing is walked to or read. Before any probe the controller says the job's line with its estimate
  (`BuildHost.reprobe`'s `first`). On the Realm a `!build fill` of 4 glass walked to and read all 17 marked chests in
  32.4 s before its first line.
- **The park's words** (`doPark`): every chest with room tried and none got to is `no chest at home with room I could
  get to (17 chests I could not reach: goto: unreachable)`, no longer `no chest at home has a free slot`; two failed
  walks in a row that never left the spot stop it (`no walk from x y z where I stand to a chest at home (...)`).
- **Read cap**: the reachable ones are sorted by path length; the nearest 64 are read (nearest-neighbour between
  them), the rest is `pending`: the chore reads them at the next idle moment at home (64 at a time), also after a
  `!chests scan`.
- **The goal** (`chestGoal`): `getToBlock` with reach 4, `face: false` (the rule for container goals: a chest inside a
  stack or a wall of chests has no face turned to a cell the bot can stand in) and `low: 3` (from a side column the
  feet may be up to 3 blocks below the container, so a chest on a 3-high stack or a pillar is read from the floor;
  reach still decides). The probe uses the same goal as the walk, so "reachable" means the walk's goal can be reached.
- **Cost**: 7.7 to 9.7 ms per candidate on a flat test world (the walled-in ones run to the 4 000-node budget, the
  others finish in a few hundred nodes), so 181 candidates cost about 2 s of probing (at most 181 x 300 ms if every
  one hit the time budget) instead of 181 walks (decision 0035 "Measured").

`homeChestReach` (home/reach.ts) is the home point's part of the looser test the withdrawal and the supply use for "in
reach of home": within `homeChestRadius` + 8 across and 16 up or down, or `atHome`. `HomeLogistics.inReach` is the home
area (next section), which holds that and more.

### The home area

Every home chore starts in one place: the home area (Track RF23, reach.ts `homeArea`, `HomeLogistics.area`). A bot
standing anywhere the home logistics can work from counts as home:

- the home point's reach (`homeChestReach`: `homeChestRadius` + 8 across, 16 up or down), or within 8 of the home
  point (4 up or down, `atHome`);
- within 8 across and 16 up or down of a known home container (the chest memory's records within `homeChestRadius` + 1
  of home, a build's own boxes left out) or of the anvil by home (`homeAnvil`: within `anvilHomeRadius` of home, looked
  up with `World.find` at most every 10 s, `ANVIL_LOOK_MS`).

The rule is the bow job's of Track BK2 grown by the containers' and the anvil's own reach, so the walk from where the bot
stands to any of them is short; the chores walk the rest (a take walks to its chest, the repair chore to the anvil). The
chores that start by it: the home chore (scan, unload, spares, tidy, bow), the repair chore (`autoRepair`,
`repairSpares`), the elytra swap (`autoElytra`), rockets (`autoRockets`), milk (`autoMilk`) and the mend chore
(`autoMend`); each takes it through `choreArea` (tasks/home-area.ts) with the logistics' look wired
(`homeAreaOf(task)`, chat/commands-home.ts) and the home point's reach alone without it. The blocks chore
(`shellBlocks`) has no home check: its take asks the chests in reach (`homeInReach`). The food stock (64 of home), a
build's upkeep (48) and the walk home of `!milk` and the PvE jobs are no idle chores and keep their own distances.

A chore with work due out of the area does not start and says why once a state, in its status, its `!goals` row and its
log: `repair chore: not here: 43 blocks from home, out of the home area` (or `27 blocks below home`, `no home set`); a
chore with nothing due says nothing. On the Realm (RC23) the unload ended at a chest 16.6 blocks from the home point,
where the repair chore (16 of the home point) stood idle 4 minutes with a worn spare due and nothing said; the chest and
the anvil by home lie up to about 23 out.

## Chest memory

`ChestMemory` (world/cache/chests.ts), one file per dimension: `<cache dir>[/dim<n>]/chests.json`.

```json
{"version":1,"chests":[{"x":3,"y":-60,"z":-2,"kind":"chest","label":"ores","size":27,"free":25,"stacks":2,
 "contents":{"coal":20,"iron_ingot":10},"room":{"coal":44,"iron_ingot":54},"boxes":{"empty":0,"full":0},
 "double":false,"readAt":1793300000000},
 {"x":-3,"y":-60,"z":-1,"kind":"chest","size":54,"free":54,"stacks":0,"contents":{},"room":{},
 "boxes":{"empty":0,"full":0},"double":true,"partner":{"x":-3,"y":-60,"z":0},"readAt":1793300000000}]}
```

One file per dimension beside the cache's regions (like `herds.json`), written with the cache's flush (every 30 s and
at exit, temp file + rename), read lazily; at most 512 records per dimension (the oldest reads go first). A record with
`readAt` 0 was found but not opened yet. `HomeLogistics.records()` reads the memory of the dimension the bot is in;
`homeRecords(dim)` reads the overworld's home records from any dimension (Track RP1: `!elytra status` in the Nether).
Without a world cache (`BEDROCKBOT_CACHE=0`, tests) the memory lives in memory
only. Every chest trip of a job writes the container's fresh snapshot.

Track RF41: so does every container any job opens and closes near home, not only the home chores' trips. The chest
skill tells its closing window to `BotSkills.onContainerClosing` (where, the block, the window as it stands), and
`HomeLogistics.noteRead` remembers it when it is a container of home (an unknown one: within `homeChestRadius` + 1 of
home, not a shulker box, not in a build's box; the half of a remembered double chest goes to that record) and no home
job is reading it itself: `readAt` is set and a walk that got there clears the `unreachable` mark (`chests: read the
chest at x y z as it closed (12 stacks); no longer unreachable (path 65 blocks)`). On the Realm (check 39) the chest
the farm stored 2 060 carrots in was still `never read, unreachable: path 65 blocks` after the run, so `!stock carrot`
did not count it.

A record also carries `boxList` (one entry per full box, its contents from the boxes' NBT `Items` at every read;
`inBoxes` is their sum), `fullStacks` (full stacks per item, counted at every read; the tidy step reads it), and the
`unreachable` / `unreachableAt` pair. A named (`bot_loot`) box in a chest counts neither as an empty nor as a full box
(`boxes.empty` / `full` leave it out; `inBoxes` counts what it holds), so it is never taken as a spare.

`remember` reads the open window's slots as they are when it runs (`inventory.window(id).slots`, as the snapshot does),
never the list the window opened with: the server's `inventory_content` for an open window replaces its slot list, and
a record written from the list of the open (Track RF50, Realm check 46) had a box put in after such a packet as a full
box with no contents (`!stock carrot` short by its 828 until the chest was read again), a box taken out as neither empty
nor full, and full stacks deposited after the open not counted (the tidy step after the deposit not planned).

`elytra` (decision 0121 addendum 6) lists each loose elytra at the last read with its wear: `left` (uses), `mending`,
`unbreaking` (the level), `enchants` (how many) and `repairCost` (the prior-work tag), absent when there is none
(`elytraWearOf`, written by `remember` at every read, so a take or a park keeps it true). `!elytra status` says an
elytra at home by its uses and the spare pass picks a worn spare from it (docs/dev/flight-kit.md "Worn spares"); a
record read before the field was kept has the count only (`N at home (wear unknown)`).

## Decision table (`planUnload`)

For every stack, the first rule with a container that has room wins; a stack is split when the container fills (free
slots and partial stacks are simulated as the plan goes):

| # | Rule | Order among candidates |
|---|---|---|
| 1 | `same`: the container already holds this item | most of the item first |
| 2 | `family`: the container's family is the item's (`chestFamily`: a family word on it, else what it holds most stacks of) | a container that names the family first, then the most stacks of the family, then the most free slots |
| 3 | `empty`: an empty container that names no family (it becomes the item's family's for the rest of the plan) | most free slots first |
| 4 | `any`: any other container with room | not the chest of spares first, then one that names no family, then the most free slots |
| - | overflow: no container has room | spare shulker box ("Spare shulker boxes" below) |

Ties go to the container nearest the bot. A container with no free slot and no partial stack of the item is skipped.
A stack or less of an item (the whole amount carried that the unload moves) goes first to a container within
`UNLOAD_NEAR` (16) of the bot by rules 1 to 3 (`pickNear`; Track RF44), and only by the table when none near takes it so:
on a Realm the idle unload walked 81 blocks to a field's chest holding 44 stacks of carrots (rule 1, the most held) to
store 32, and back. More than a stack goes by the table alone.
Rule 1 counts the items inside a chest's full boxes too (a chest holding the item only inside full boxes is its home),
and the kinds with a home (rule 1) claim their room before the others' rules. The chest of spare shulker boxes is never
a family or an empty container (rule 4 only, last). Rule 4 is why a stack is never left carried while there is room at
home; the old rule kept a labelled chest for what matched its label and left items carried beside a half-empty chest.
`placeIn` is the one function behind the four rules: the unload, the fill step's target (`fillTarget`), the box step,
a build's park (`placeStacks`) and the sort all ask it.

**A machine's chest** (Track RF59, skills/container/machine.ts `chestMachine`, logistics.ts `storeRecords`): every
plan of a deposit the bot chooses (the unload, the spares, the sort, the room a take makes, a build's park) runs over
`storeRecords()`, the records without the containers `chestMachine` calls part of a machine: SB2's `cookerMachine` (a
hopper over or under, a hopper beside pointing in, redstone touching, a hopper minecart within 2) read at the container
and at a double chest's other half (the block entity's pair, else `chestNeighbours`), each logged once a session
(`home: not the chest x y z for a deposit (part of a machine: ...)`). The takes read `records()` with their own skips.
The farm (`FarmTask.machineOut`) uses the same rule for its chest and its end stash; `!put ... in x y z` and an owner's
named chest are used as named. On the Realm the farm's end stash and an earlier mid-run deposit put 121 carrots into the
output chest of a hopper smelter (the hopper beside it, `facing_direction` 2, pointing in), and the unload had no rule.
The smelt's and the vault's machine skips use `chestMachine` too, so a double chest fed at its other half is skipped.

### Item families

Decision [0166](../decisions/0166-chests-by-family.md). `families.ts` gives every item of the block data one of 17
families (ores, wood, stone, dirt, food, farming, redstone, tools, combat, drops, brewing, enchanting, decoration,
transport, nether, end, misc), by rules first (`_log`, `_planks`, `_ore`, `raw_`, `_ingot`, `_sword`, the armour
pieces, the dyes and colours ...; inedible food such as rotten flesh is a drop, `foodInfo` decides the rest of food),
then a table for what no rule reaches. `misc` holds only items with a reason (`miscReason`: not an item, creative
only, Education Edition, storage, an old name ...): the unit test runs every item through `familyOf` and fails on a misc
without one. Shulker boxes and chests are `misc` (storage): the box rules place them, never the families.

A container's family: a family word in its label, its own name (the block entity's `CustomName`, an anvil name) or a
sign on it (the four sides or the cell above, either half of a double chest; `signOf`, read at each open and kept as
`ChestRecord.sign`); else the family it holds most stacks of (`judgedFamily`, a tie in `FAMILIES` order; boxes in it
are left out). The categories of `!stock` and the storage search (`categories.ts`) stay as they were.

### `!chests` and `!chests sort`

`!chests` is `chestsLine` (the counts, the kinds with their labels, then `N families, M mixed, E empty, U not read
yet`) and `familyLines`: one line per family in `FAMILIES` order with its reachable containers nearest first and the
slots used, `(mixed)` on one holding more than one family; then the empty ones, the chest of spares, and a hint when
one is mixed. Each line at most 256 characters (`... and N more`).

`!chests sort` (`HomeJob` `sort`, `HomeLogistics.sort`): `planSort` freezes each container's family, then for each
container nearest first and each item not of its family places the item by rules 1 to 3 only, in containers of the
item's family (rule 1 counts only there); what finds no room is `left`. Never a shulker box block, the stacks of boxes
inside a chest, or the chest of spares. The job opens the nearest container with stacks to move, takes them while 2
inventory slots stay free (`SORT_FREE`), puts each into the planned container (the nearest first), what did not fit by
the unload's rules (rule 4 too, at worst back where it was), then the next, at most `MAX_SORT_TRIPS` (32). A container
that gave nothing is skipped for that item for the run. It is refused while a build runs (`HomeDeps.building`: a
build process, or the build's controller holding a job) and while a `!test inv` save holds the chests.

### Reserves: crops, seeds, milk and rocket materials

- **Crops and food** (decision [0052](../decisions/0052-shulker-aware-jobs.md)): the crops that are also food
  (`CROP_FOODS`: carrot, potato, beetroot, melon slice, sweet berries, glow berries) are not kept whole: a food reserve
  of `foodReserve` items (default 64) is filled by the other food first (bread, cooked meat ...), then by the crops
  with the best food value (nutrition + saturation); the crops beyond it are unloaded like loot. Of every item `!farm`
  replants (`SEEDS`: wheat seeds, beetroot seeds, carrot, potato ...) `seedReserve` (default 32) stays. Both show as
  `food_reserve` in the kept list; at 0 every crop and seed goes. The autoUnload trigger counts the crop stacks beyond
  the reserve.
- **Milk** (decision [0096](../decisions/0096-milk-on-hand.md), docs/pve.md "Milk on hand"): `milkKeep` (default 2)
  milk buckets stay, and with fewer carried, the empty buckets that would refill the rest (`milk_reserve` in the kept
  list). Further milk buckets and empty buckets are unloaded like loot; at 0 all of them go.
- **Rocket materials** (decision [0097](../decisions/0097-rockets-on-hand.md), docs/dev/flight-kit.md "Rockets on hand"): the
  rockets stay whole (the flight kit); of the materials one craft round to `fireworksKeep` (default 64) from nothing
  stays: ceil(keep / 3) paper and gunpowder (22 each for 64), and sugar cane, a multiple of 3, for the paper of that
  round not carried (`rocket_reserve` in the kept list). The rest is unloaded like loot; at 0 all of it goes.

### Elytra

Decision [0108](../decisions/0108-an-elytra-on-hand.md), docs/flight.md "An elytra on hand". An elytra is gear, but the
stock rule's swaps leave worn ones behind, so the elytra get a rule of their own (`elytraToStore`,
`UnloadSlot.store`). The one with the most uses left, worn or carried, always stays: it is the one the next flight puts
on, so the only flyable elytra is never stored. Every other carried elytra that is low (fewer than 100 uses over its
worn limit) and has no Mending is unloaded like loot. A spare above that line stays (a fresh spare carried is the
cheapest source away from home), and a Mending one stays to be mended. With `elytraSpare` off every elytra stays.

### What is never unloaded

Food (other than the crops above), totems, ender chests, and of the gear (anything with durability or armour) only the
best of each class (`gearKept`: each armour slot with the worn armour counted, each tool kind by tier, shield, shears,
elytra ...; spares of that rank stay). Worse pieces and the gear the bot has no skill for (`UNUSED_GEAR`: bow,
crossbow, trident, fishing rod, mace ...) are unloaded like loot, unless they are junk ("Junk is never stored" below).
A bot in full netherite no longer carries leather and gold armour, bows and an iron sword around. Decision 0166: a
piece with Mending is never unloaded (it mends while carried), nor the slots `HomeDeps.gearKeep` names (`PlanOptions.keepGear`:
while a build runs, the digging tools it carries; it fetches and crafts several and wears them down; with `mobBow` on,
the best bow that shoots and arrow stacks up to 64, [pve.md](pve.md) "The bow"). Track RF42: one Silk Touch pickaxe
always stays (`silkKept`: of several the most uses left, then the lowest slot), whatever pickaxe outranks it: it alone
picks the bot's ender chest up again. On the Realm (check 40) the idle unload stored the Silk Touch diamond pickaxe
beside a netherite one and left the carried ender chest with nothing to pick it up. The stash, the packing and the
ender steps never store a tool (`depositable`: no durability item), the junk rule judges mob gear only, and the farm's
deposit stores produce, so the unload was the one way out. Of the other kit tools the rule keeps the best hoe (by
tier; a worse one is stored), every pair of shears (one rank), the best rod (RF12); a bow only with `mobBow` (the
bow's kit, `keepGear`), else it is stored or, as mob gear, junked. A kept slot that is no gear (the arrows) stays too and is said
with the kept (Track BW3: RC18's `kept` line named the bow and left its 53 arrows out). With `mobBow` on the arrows not
kept are stored like loot, never junk (Track BK2: with the only bow carried spent the unload threw 72 away).

Also kept: the throwaway reserve (`throwawayMin`, 16 blocks of cobblestone, dirt, cobbled deepslate and netherrack in
all, cobblestone first, held back from the last slots of a kind) and one empty shulker box (the stash step's; none when
a `bot_loot` box serves the stash step). Further empty boxes go to the box chest (the container holding the most
shulker boxes; a placed shulker box never takes a box); full boxes (NBT `Items` not empty) go there too, or with `all`
are emptied, one after the other (the box is placed, its items taken into the inventory but for the slot the box needs
back, then it is broken and picked up; what was taken is unloaded before the next box, and a box that did not fit at
once is emptied again after that). The fireworks box is never emptied, and `unloadableStacks().fullBoxes` (the
autoUnload trigger) leaves it out.

While a build exists, its carried boxes and loose-only items stay too ("What a build carries" below).

**A `!get`'s count** (Track RF60, RF61; chat/commands-home.ts `keepGot`, `gotKept`, `GET_KEEP_MS` 5 min;
`HomeDeps.gotKept`; unloader.ts `PlanOptions.holdCount`): what a `!get` brought is held by count, from the last slots
of its kind like the reserves, for 5 minutes or until the owner's `!unload`. The count is set where the items arrive:
the take from the home chests (`!get`'s stock job, inside its process, before the chore can look) adds what it took,
and a mine, gather or farm job's end (`getEnded`) adds what it asked for, at most what is carried. Every plan
(`plan`, `load`, `unloadableStacks`) holds it, so the count makes no unload due and the stacks beside it (the bot's
own surplus of the same item past the reserve included) are stored as ever; the end line says each kind kept once,
its reasons summed (`kept 208 dirt`). On a Realm (check 57) a `!get dirt 192` taken from home with 11 dirt carried
set no keep (RF60's keep was only for a job, and a take from home is none): the 192 made the unload due and it stored
all but the reserve's 16. On bds-home (bot/test/e2e/rf61-keep.test.ts) with 51 dirt and 7 other stacks carried the
take keeps all 243 and no unload starts; with 2 more stacks the unload stores the 9 others and 35 of the dirt and
keeps 208.

**The cook's fuel** (Track RF62; skills/food/finder.ts `cookFuelKeep`, `HomeDeps.cookFuelKept`, logistics.ts
`gotOpt`): while raw food is carried, 1 coal (then charcoal) for every 8 raw items, at most 4, is added to the count
held above, so the idle unload leaves a cook its fuel. On a Realm (check 58) the chore stored the coal a cook was about
to burn and the cook said `no fuel` with 744 coal at home.

**A stock of the owner's is no junk** (Track RF63; skills/inventory/junk.ts `JunkOptions.stockedKept`, `homeStocks`,
`JUNK_STOCKED` 64; unloader.ts `planUnload`): in the unload's plan an item of the name junk list that the home chests
(`stored`) hold 64 or more of is stored like loot, not thrown (on the Realm the unload threw a given string away with
704 string at home). `!unload junk`, the chest junk and the pickups judge as before.

**Junk thrown outdoors** (Track RF62; chat/commands-home.ts `throwJunk`; skills/inventory/thrown.ts `underBuiltRoof`,
`outdoorSpot`, `OUTDOOR_STEPS` 32): a throw under a built block (`isBuiltBlock`) within 8 over the feet walks first to
the nearest cell by `WalkFlood` with no built roof over it nor over the cells 2 off it (no breaking, placing or
digging); with none, or the walk failing, the junk stays (`indoors: ...`). On a Realm the unload threw a spider eye
onto the floor of the owner's house (the home point is inside it).

**A running job's claimed items** (Track RF37, skills/inventory/claims.ts `claimItems`, `claimedItems`; `HomeDeps.claimed`):
a user job that needs what it carries claims those kinds for as long as it runs (`!smelt`: its input, the fuel, the
cookers and their materials). Every unload plan holds them like the job's `hold`, and a deposit already under way skips
them (`depositSlots`' `skip`, asked before each request): on the Realm the home chore was storing what it carried as a
`!smelt raw_iron 8` began, stored the 8 raw iron with the rest, and the smelt found nothing to smelt.

### Junk is never stored

Decision [0137](../decisions/0137-junk-never-stored.md), the rule in [inventory.md](inventory.md) "The junk rule".
Before the decision table runs, the plan takes out the junk (`UnloadPlan.junk`, `junk.ts junkOf`): the keeper's junk
list, mob gear no better than what the bot has (the rows above store bows, crossbows and worse gear: a plain iron
sword, damaged leather armour and a bow from a mob are not stored), arrows (never while `mobBow` is on) and phantom
membranes over their caps (what the chests hold counts first: with 8 membranes in a chest every carried one is junk). Junk is never moved, never kept,
never overflow, never packed into a box or a fill step, also not into a chest labelled `junk`. The unload throws it
away last, after its chest trips and the tidy steps (`HomeDeps.dropJunk`: one `throwAway`, the bot walks clear of the
drop and never picks it up again), and says so: `...; threw away 40 rotten_flesh, 1 iron_sword (junk)`. With no dropper
wired the junk stays carried and the line ends `junk: kept 40 rotten_flesh: no way to drop it`. The chore's trigger
(`unloadableStacks`) counts the junk slots only when a dropper is wired, and a run that could not throw its junk away
backs off like one that moved nothing.

### Taking junk out of the chests

`!unload junk` throws the carried junk away first, then visits, nearest first, each read home chest whose remembered
contents name a possible junk item (`junkCandidate`; a chest of stone is not opened). There it judges the chest's
stacks (`chestJunk`: by the same rule, against what the bot carries and wears and what the other chests hold, so of the
bows in the chests one stays when the bot carries none, and 8 membranes and 64 arrows (with a bow; every arrow while
`mobBow` is on, and a chest of arrows is then not opened for them) stay in all), takes
the junk stacks out while 2 slots stay free, re-reads the chest into the memory, closes it and throws the junk away; a
chest it could not empty in one go is opened again. Shulker boxes in the chests are not opened. When name junk is left
in the memory the reply adds `the chests still hold ...`. It is a user process like `!unload` (`!stop` ends it).

### The box rows

Before the rules, the plan's `box` steps (and the `compact` steps) run first:

| # | Rule | When |
|---|---|---|
| 0a | compact (the crafter's hook) | `plan.compact` not empty and a runner installed (`setCompactRunner`): run once before the chest trips |
| 0a' | fill | the bot has a full box's worth (27 x maxStack) of a stackable item, loose plus in its bot_loot boxes (with `all` its other full boxes too), the reserve held back, a target with a free slot and a spare are known ("Full boxes from what the bot carries") |
| 0b | box | the chests holding the item (loose or boxed) cannot take what the bot carries of it, and a spare empty box is known (carried first, else the chest nearest to the target holding empty boxes) |
| - | blocked `no_spare` | the same, but no spare known: the item goes by rules 2 / 3, or is left (`left 192 cobblestone (no room; chest 1 2 3 is full and no spare shulker box is known)`) |
| - | blocked `boxes_full` | the target chest holds no loose stack of it and has no free slot for a box (a chest full of full boxes): `left ... (no room; chest 1 2 3 is full of boxes)` |

The deposit order puts the kinds with a home (rule 1) before the others, so they claim the room first.

### Spare shulker boxes

When unloadable items are left and every container is full: the nearest container holding an empty shulker box
(`boxes.empty` in the memory) is opened, one empty box is taken (into a free hotbar slot; with a full hotbar an
unloadable hotbar stack is moved to the main inventory first, while the window is open), the box is placed on a free
cell next to the bot (the stash step's `boxSpots`), opened (slot type `shulker`), filled with the overflow, closed,
broken and picked up, and the full box goes back into the box chest (the slot it came from is kept for it in the
plan), else into the emptiest container with a free slot. Up to 3 boxes per run. The overflow box never takes the
stash step's `DROP_FIRST` junk.

The stash step's box (decision 0090 point 11 and its Track RF8 addendum) is the one unnamed empty box carried: the
field fills it, the unload empties it and keeps it. The unload's first line counts what it will take out of carried
boxes by the emptying's own rule (unloader.ts `boxesToEmpty`: a box with stacks in it that is not the flight kit's and
not unread, named boxes only with `!unload all`), so `unloading 24 stacks (19 of them out of 1 shulker box) into 90
known containers` agrees with the `unloaded:` line that follows (`unloadStartLine`; before, `unloading 5 stacks`
left the box out). The box's part is counted the way the end counts (Track RF9, unloader.ts `startCount`, `emptiedSlots`): the
emptied boxes' contents are laid out in the free slots as the emptying will put them, and the planner's own
`unloadableStacks` runs on that inventory, so what the unload keeps of them (the throwaway reserve, the crop, milk and
rocket reserves, the flight kit) is not counted; `(N of them out of ...)` is left out when no stack of the box goes.
Before, a box's every stack was counted: `unloading 26 stacks (23 out of 1 shulker box)` then `unloaded: 23 stacks`.

## Boxing

Decision [0044](../decisions/0044-boxing.md): a chest too full for what the bot carries of an item gets a spare box
filled with it; the owner's named boxes belong to the bot; a full box's worth carried is boxed whole; a chest's own 27
full stacks of one item are boxed in place. The case behind it: 8640 sand will not fit in one chest already partly full
of sand, so an empty shulker box from the chest of spares takes it.

### Named boxes (`bot_loot`)

- **What**: a shulker box whose custom name is the setting `keepBoxName` (text, default `bot_loot`; case, colour codes
  such as `§6` and surrounding spaces ignored). The name comes from the item NBT
  (`world/inventory.ts itemDisplayName`), verified on BDS 1.26.60 (bds-home, a box named by `truth:nameinv`): an
  unnamed box has `extra.has_nbt: 0`; a named full one has `Items` and `display` side by side (naming keeps the
  contents; a named box placed, filled, broken and picked up keeps its name). A named empty one:

  ```
  extra.nbt.nbt.value = {display: {type: 'compound', value: {Name: {type: 'string', value: 'bot_loot'}}}}
  ```
- **Rules**: never unloaded as an item, never put into a chest, never used for boxing, never a spare, never dropped by
  `!drop all` / `!drop items` (`dropped 193 items of 2 kinds; kept 2 bot_loot boxes`; the drop skips those slots, so an
  unnamed box of the same colour still goes), nor by an explicit `!drop undyed_shulker_box`
  (`dropped 1 undyed_shulker_box; kept 2 bot_loot boxes`: `!drop bot_loot [n]` drops them, `!drop slot <0..35>` one
  slot whatever it holds, which is what the panel's Drop button sends), nor by `!drop flightkit` (only the fireworks
  box's own slot goes).
- **The stash step** fills it before any unnamed box, the emptiest named box first: the place skill takes the first
  hotbar box of a colour, so a chosen box in the main inventory is moved into the hotbar first (`SurvivalKit.hotbar`;
  before that, a full `bot_loot` box in the hotbar was refilled over and over while eight empty ones of the same colour
  waited, and the job stopped `inventory still full`). With a named box carried no unnamed box is held back for the
  stash step.
- **`!unload`** empties it into the inventory (placed, opened, emptied, broken, picked up; between deposit passes when
  the inventory has no room yet, up to 6 passes) and unloads its items like loose stacks; the box stays carried (`kept
  2 bot_loot boxes`). Emptying a box leaves two inventory slots free, the box's own and one for whatever else lies there
  and is picked up with it (with one, the pickup once found the inventory full). A box not picked up again (`unload:
  emptying a box: the box was not picked up again (left at x y z)`; the collect tries radius 4, 6 and 10) does not end
  the job with its items in the inventory: one more deposit pass unloads them, no further box is emptied in that run,
  then the bot walks back to the box and picks it up (`unload: the box left at x y z: picked up on the second try`).
- The fireworks box is checked first and keeps its own rule.
- A box whose wire item is unknown (no raw item for its slot, e.g. after a refused request rolled the slot back): its
  name and contents are unknown, so it is kept (`unknown_box`), never a spare, never stored or taken as one, until the
  server sends the slot again.
- An empty box with any other custom name (`labelled`) is never a loot box or a spare ([inventory.md](inventory.md)).

### The box step

1. **The spare**: a carried unnamed empty box (not the stash step's), else one taken out of the chest the plan names
   (into the last free hotbar slot, which the keeper's restock does not use first; with a full hotbar a movable hotbar
   stack goes to the main inventory first, while the window is open). With every hotbar slot still full after that
   (kept items only), no spare is taken: the step fails `no free hotbar slot to place a shulker box from`
   (logistics.ts `NO_HOTBAR_SLOT`; the same in the overflow's `viaSpareBox`), since the place would fail anyway.
   With no hotbar stack the unload moves, a kept one goes to the main inventory instead (the last hotbar slot first;
   still carried), and when no slot can be freed at all (no free hotbar slot, and fewer than 2 free main slots or only
   boxes in the hotbar: `hotbarRoom`) the step fails before it walks to the chest of spares (Track RF44: on a Realm the
   tidy walked 77 blocks to it and then gave up, every hotbar slot holding kept kit).
   A step that took a spare out of a chest remembers that chest and the empty boxes carried before it (the debt's
   `spareFrom`, `spares`): when the step fails or is cut short, `settle` puts back what it took of the item and then
   `returnSpare` puts one empty box back into that chest (the step's own box first while it is still empty) when more
   are carried than before, `unload: put the empty shulker box taken for <item> back into <chest>`; when it cannot
   (the chest full, the walk failed) the unload's line says `kept an empty shulker box from chest X Y Z: it could not
   go back (...)`. The overflow's spare goes back the same way when it was not filled. Before, `settle` matched only a
   box holding the item, so on the live world a tidy step whose place failed (`the box is not in the hotbar`: a full
   hotbar and another box of that name earlier in the inventory) kept the empty spare it took, with no line.
2. **Rounds** (at most 4): walk to the target chest, take its loose stacks of the item (fullest first, as many as the
   box's free slots and the inventory's free slots allow), move the box into the hotbar while the window is open if
   the place skill would pick another box, close; place the box next to the bot (`placesExactly`: the selected hotbar
   box; another box placed is picked up again and the step fails), fill it with the item's stacks (fullest first, the
   throwaway reserve held back; planned again after each pass, up to 3, because the survival keeper may move a stack
   meanwhile), break it, pick it up. Another round only when the inventory's room limited the take.
3. **Store**: the full box goes into the target chest (the freed slots); the memory is refreshed from the window: the
   box with its contents (`inBoxes`), the loose stacks reduced.
4. Then the deposits plan again from the fresh memory: the bot's stacks of that item go into that chest.

The bot's own produce is boxed too when the chest has fewer free slots than the bot carries and no loose stack (a chest
of boxes with one free slot: 27 stacks of produce in one box). Never boxed: mixed kinds, kept items (food, tools,
armour, totems, rockets), unstackable items, the reserve. At most 4 box steps a run (`MAX_BOX_STEPS`); a failed step
(`skip`) plans that kind without boxing for the rest of the run. A box broken by someone else while placed is picked up
without a dig. `!unload all` empties full boxes through `placesExactly` / `boxToHotbar`: a box in the main inventory
behind another box of its colour makes the bot walk to the nearest chest first to move it to the hotbar.

**A bite during a box step** (Track RF49, `BoxOpsDeps.bite`, `BoxBite`, `BOX_BITE_WAIT_TICKS` 80): each of BoxOps'
steps (`putIn`: place, fill, dig, pickup; `takeOut`, `takeBack`, `breakAndPickUp`), the stash step's box
(container/stash.ts `viaShulker`) and the flight kit's refill from its box (fly/kitops.ts `refillFromBox`) first wait
for a bite under way (at most 80 ticks) and then hold the survival kit's eater off until they end (`SurvivalKit.holdEat`:
a bite that is not urgent does not start; an urgent one, food 10 or less or health under 10, still does). A dig of the
box that ends with it standing (anything but `no_block` or a cancel) waits for a bite under way and digs once more
(`unload: the dig of the box at x y z ended timeout (a bite under way: waited 23 ticks for it); digging it again`). A
box still standing after that is said with what it holds: the notice `a shulker box (27 stacks of carrot) still stands
at x y z; I break it and pick it up when I am near it again` (`boxHeldText`), the report's `standing` and its line
(`a box of 27 stacks of carrot left standing at x y z (break: timeout); I pick it up when I am near it again`,
`standingLine`, in the unload's line and as the tidy's line when it boxed nothing). On the Realm (check 45) the home
chore's tidy placed and filled a box, a bite began as its dig ran, the dig timed out after 12 ticks (the hand switched
to the food) and the box of 1 024 carrots stayed standing with `tidy: nothing boxed`. e2e `rf49-bites` `box` on
bds-home (a chest of 27 stacks, a bite forced 2 ticks into the box's dig, 2 runs): on 58f9850b `dig: timeout after 16
ticks`, `unload: nothing moved`, the full box standing, 2 of 2; now the dig again after the bite (23 ticks), the box
boxed and stored, nothing standing or lying, 2 of 2. A bite forced before the dig's own slot switch is cut by it
(`eat: carrot interrupted`) and changes nothing.

### Full boxes from what the bot carries

A bot carrying several `bot_loot` boxes part full of one item fills whole spare boxes with it and stores them, instead
of dumping it all loose into the item's chest.

- **Count** (planner, `planFillSteps`): per stackable kind (not kept items, not boxes), the loose stacks (`movable`, the
  reserve held back) plus what the carried `bot_loot` boxes hold (NBT `Items`, `UnloadSlot.boxItems`; with `all` every
  other full box too; never the fireworks box, never an unknown box), less the reserve those items would add once
  emptied (cobbled deepslate is a throwaway kind: 16 stay with the bot). Every full box's worth (27 x maxStack: 1728
  deepslate) is one `fill` step, `MAX_FILL_STEPS` (6) a run: 36 slots and a handful of bot_loot boxes hold about 6.
- **Target**: rule 1 (the chest holding the most of it, loose or boxed), else 2 (its family's), else 3 (an empty
  chest), else 4 (any with room); never the chest of spares (one holding unnamed empty boxes, or labelled for boxes: a chest of
  empty boxes is not one of full ones), not even by rule 1; a full box needs one free slot. A carried unnamed full box
  of one kind (a step that could not store it) is stored by the same rule; only with no other room does it go to the
  box chest. No target or no spare: no step, the items unload loose (with every chest full the overflow fills a spare).
- **Spare**: a carried unnamed empty box first (with a bot_loot box carried every unnamed empty box is one), else one
  out of the chest of spares nearest the target (never a named box, never the fireworks box).
- **Order**: fill steps first, then the box steps (planned with what the fills left), then the deposits; the rest
  inside the bot_loot boxes is emptied and unloaded loose afterwards.
- **Room first**: the rounds must complete the box within `MAX_FILL_ROUNDS` (12): a take moves at most (free - 1)
  stacks (2 slots stay free while a box stands), then a fill; 2 x ceil(items from the boxes / ((free - 1) x 64)) + 1
  rounds. Too few free slots: the fill is put off (its kind held back, `hold`) until the other items are deposited,
  then tried once more; still too few: no fill, the items unload loose.
- **Execution** (`fillStep`, rounds, `MAX_FILL_ROUNDS` 12): while the loose stacks (reserve held back) do not cover
  what the spare lacks and a carried box holds more, that box is placed and **only that item** is taken out of it
  (`emptyBox` with `only`; the 2-free-slot rule of emptying holds, so the box comes back), most-of-it box first; else
  the spare is placed next to the bot, filled (merging into partial stacks, so it ends at 27 x 64), broken, picked up.
  Then the full box goes into the target chest and its record is refreshed (`inBoxes`).
- **Failures**: a failed step takes its items back out of the spare; what stays in it (no room) goes into the item's
  chest with the box, never a partly filled box into the chest of spares. The kind is not filled again in this run
  (`noFill`; box steps and the overflow boxes still take it); the rest unloads loose. A fill round that adds no full
  stack ends the step. A target found full after all (the memory older than the chest) gets the box in the emptiest
  other chest with a free slot that holds no spares; with none it stays carried (the target rule above).
- **Boxes on the ground**: a box not picked up again (a spare, or a bot_loot box after a take) is walked to at once
  (`pickUpOrFetch`); the boxes left are a list (`leftBoxes`), also kept on a cancel, fetched at the end of every run
  and at the start of the next. A pickup only counts the sort of box broken (a bot_loot box never becomes the spare,
  and an unnamed box picked up with it never counts as the bot_loot box).
- **Pre-emption**: a box placed right when the job is cancelled is broken and picked up again (`placeBox`, for every
  user of it); the fill's own break and pickup ignore the cancel; the resumed run plans again from what is there.
- Reply: `boxed 2 full boxes of cobbled_deepslate into chest 2 -60 1` (per kind and chest); `UnloadReport.filled`.
  Timings: decision 0044 "Measured: full boxes".

### Full boxes out of the chests

- **What**: a home chest (the chest memory's read, reachable containers within `homeChestRadius`; never a shulker box
  block, never the chest of spares, i.e. one holding unnamed empty boxes or labelled `shulkers` / `boxes` / `spares`)
  holding 27 **full** stacks or more of one stackable item loose (`ChestRecord.fullStacks`, counted at every read;
  partial stacks never count) gets a `box` step with `tidy`: 27 of its full stacks into a spare, the full box back into
  that chest. Never items held in fewer than 27 full stacks, never items moved between chests, only whole full boxes;
  the step still fails before taking anything when the chest holds fewer full stacks than the memory said.
- **When**: at `!unload` (and the automatic unload) after the bot's own items (the deposits, the overflow boxes), and
  as the idle chore's `tidy` job: with `autoUnload` on, at home, no user process and nothing to unload, when `tidyDue`
  (a step plans). `MAX_TIDY_STEPS` (4) per run; the planner stops when no spare is left, and counts only spares that
  can be taken: a chest whose counted empty box the take refused (named, no wire item) gives none until it is read
  anew (`noSpareFrom`). A failed (chest, item) is not planned again until that chest is read anew (`noTidy`), so the
  chore never retries a failing step forever. A tidy job that boxed nothing (or failed) makes the chore wait
  `TIDY_BACKOFF_MS` (10 min) before the next one.
- **Execution**: the box step above (spare, rounds of takes from the chest, place, fill, break, pick up, store). The
  reserve it holds back is the bot's own at the start (the chest's stacks taken out never become the bot's 16-block
  reserve). A failed box step (tidy or not) puts what it took back into the chest it came from (`settle`): the partly
  filled box and, for a tidy step, the loose stacks; an interrupted one owes them (`debts`) and the next run
  (`!unload` or the tidy job) puts them back first. Boxes left on the ground are fetched after each failed step and at
  the end. Track RF46: a tidy step that succeeds puts back with the box what it took out and the box did not hold
  (`restMoves`: the loose count over the bot's own at the start). Its reserve counts full stacks only, so a bot holding
  63 of its reserve of 64 took a 28th stack for a box of 27 and walked off with it; the unload's line then said `kept 64
  carrot` with 127 carried.
- **The box before the walk** (Track RF46, `spareFirst`, `tidyAfter`): before its deposits, an unload plans them on the
  chest memory and, when they leave a tidy step due at a chest whose spare is not carried, the chest of spares nearer
  the bot than that chest and `SPARE_FIRST_FAR` (16) or more from it, takes the empty box first (`unload: took an empty
  box from x y z before the walk to x y z (N blocks on): its deposit leaves 27 full stacks of carrot to box`). The box
  is kept for the step (`PlanOptions.keepSpares`; carried, it serves the step and counts as a carried spare even when it
  is the only one, the stash step's). Before, a trip home walked out to the far chest, back to the chest of spares for the
  box and out again. Track RF49: the reason is worked out again at the chest of spares, with its window open, from the
  inventory of that moment (`takeSpare`'s `still`): when the deposit no longer leaves the step, nothing is taken
  (`unload: no box taken before the walk to x y z: the deposit no longer leaves 27 full stacks of carrot to box there`).
  On the Realm the items were gone by then and a box was taken with the old reason. Track RF50: the forecast counts the
  full stacks the deposit leaves as the deposit lays items down and as the tidy step counts them (`depositFullStacks`:
  the partial stacks of the item there are topped up first, so the moves make whole stacks only past their room; short
  of it at least n / 63 of them fill; partial stacks never count). Before, it added the moves in whole stacks. A Realm
  unload forecast 27 full stacks of carrot at a field's chest, took the box first and found no tidy step after the
  deposit: the record the tidy planned on after the deposit was the window as it opened (`remember` below), so the box
  went back to the chest of spares. Track RF51: with the hotbar full (a farm's trip home with a full inventory) the box
  could not be taken (`hotbarRoom` wants a free hotbar slot or 2 free main slots), so the trip walked out to the far
  chest, back to the chest of spares and out again (on the Realm about 150 blocks more, 35 s of a 92 s trip). Now, when
  the deposit frees 2 or more slots (`depositFrees`: the stacks the plan moves whole), the box is taken into any free
  slot of the main inventory (`takeSpare`'s `mainOk`; `unload: took an empty box ... into the main inventory (the
  hotbar is full; the deposit frees 12 slots)`), and the box step moves it into the hotbar at the far chest, with the
  window open, before its takes fill the room a hotbar stack needs to move out (`hotbarWhileOpen`). With a box carried
  the plan may fill it from the inventory first (a fill step) while no slot is free to move a hotbar stack through: then
  the box and a hotbar stack the unload stores change places by one swap request (the survival kit's exchange,
  container/exchange.ts; `unload: the box in slot 35 swapped with the hotbar's carrot (slot 1): no free slot to move it
  through`). Before the swap a run on bds-home said `fill a box of carrot: the box is not in the hotbar` and carried the
  box back to the chest of spares.
- **Boxes owed back** (Track RF49, `sparesOwed`, `owedSpares`, `PlanOptions.returnSpares`): a box taken for a tidy step
  that did not come (the deposit fit loose, the items left another way, the run cut short) is owed back to the chest of
  spares when the unload or tidy ends (`unload: the empty box taken for a tidy step that did not come goes back to the
  chest of spares`); the next unload or tidy serves its own tidy step with it first; the spares job returns it, the last
  carried box too (the stash step's rule keeps one spare carried only for a bot that carried it before), and the owed
  boxes count as spares for its trigger (`unloadableStacks`). Only boxes still carried empty and unnamed count; one used
  or filled since owes nothing. Before, the box became the stash step's spare and stayed carried for good, and a later
  unload took a second one.
- Reply: the box step's line, the chore logs `tidy: ...`:
  `boxed 27 stacks of cobblestone from double chest 3 -60 -1 into a shulker (box from chest ...)`.

### The `compact` hook

Crafting an item into its block form (iron ingots into iron blocks) to make room is the crafter's; the logistics
crafts nothing itself. The contract:

- **Plan**: `UnloadPlan.compact?` (`{kind, count}[]`, `count` = items), filled by the crafter's
  `compactPlanner(slots, plan, chests)` (`setCompactPlanner`) at the end of `planUnload`. The planner is called on
  every plan (`HomeLogistics.plan()`, the chore's load check, each deposit round): it must be pure and cheap.
- **Run**: the crafter's `compactRunner(list, cancelled)` (`setCompactRunner`, unloader.ts). `HomeLogistics.unload`
  calls it once, under its serial lock, before the chest trips (after `all` emptied the full boxes) when a runner is
  installed and the list is not empty; without a runner it is skipped silently. The runner must not call back into
  HomeLogistics (the job holds its serial lock: a nested job would wait forever). Its fragment goes into the `!unload`
  reply after the deposits (`unloaded: ...; compacted 27 raw_iron into 3 raw_iron_block; ...`); a runner that throws
  gives `compact failed: <message>` and the unload goes on. `compactOnUnload` (on) turns it off.

### Packing priority in the stash step

When the bot's boxes already hold other items and a job's produce waits, the produce gets the room:

| Order | What | Rule |
|---|---|---|
| 1 | junk that is no building block (`DROP_FIRST`: rotten flesh, poisonous potatoes, string, spider eyes, snowballs, kelp, seagrass, vines, and the mob drops the bot has no use for, `MOB_JUNK`: arrows, feathers, eggs; bones, seeds and flint are not in it: bone meal, replanting) | dropped before a box is filled (a `drop` step; a drop the keeper refuses as busy is tried once more 10 ticks later), never boxed (unless the job is getting it); the home unload's overflow box never takes them either |
| 2 | the job's produce (`StashJob.wanted`) | boxed first |
| 3 | other items of value | boxed next |
| 4 | filler blocks (the rest of `STASH_JUNK`: cobblestone, dirt, sand, gravel, stone kinds, ...) | boxed last, only when no produce waits |
| re-pack | a box (named or not) holding stash junk the job does not want while produce waits | the junk taken out stack by stack into a free inventory slot, the produce deposited into each freed slot, the junk dropped right after the box is picked up again; once per box (afterwards it holds no junk, and the order above never boxes junk while produce waits). Needs a second free inventory slot besides the box's: with the inventory completely full there is no re-pack (the keeper's own full-inventory drops raced the takes) |

**Which box** (`boxChoice`): the owner's named (`bot_loot`) box first; then the box that already holds the kinds
waiting to be packed (`sameKinds`: the produce, else the other items of value, else filler), so part stacks are topped
up and each box keeps to one kind; then the emptiest. The emptiest first spread every kind over every box (a few rotten
flesh in each box after long mining runs).

Reply / log: `re-packed 1 box: dropped 1280 junk, boxed 20 stacks of sand` (also in the stash step line). Filler is
boxed last rather than dropped first: the get-stash regression (coal wanted, 34 stacks of cobblestone) still boxes 27
stacks of cobblestone. The re-pack's junk is thrown from the job's spot, looking up and away from the box cell
(decision 0044 "Open points").

## The trip home

`skills/home/trip.ts` (`HomeTrip`, one per bot, set by the home commands; the user side is
[../home.md](../home.md) "A full inventory is a trip home"). A long job whose inventory fills runs the stash step first
([get.md](get.md) "Stash"); when that leaves fewer than 2 slots free, the job's own process (the stash step for
`!quarry`, `!tunnel` and `!mine`; the job's loop for `!gather` without a chest and `!farm` with no chest near the
field) runs the trip:

0. **Is the job done?** A job that has what it was asked for never stashes or trips (`StashJob.done`: a `!mine` at
   its count ends done where it stands, however full). On the Realm a mine at 8 of 8 with 2 slots free walked toward
   a home 8 000 blocks off.
1. **Can a trip help?** No home: `NO_HOME_WHY`. Home more than `TRIP_MAX_BLOCKS` (1 000) away sideways: `farWhy`,
   `inventory full and home is 8193 blocks away: I only go home to unload by myself within 1000 blocks; !home go
   sends me home, or !drop <item> makes room`, and the job ends partly done where it stands (1 000 blocks is about 11
   minutes home and back; past it the walk is a journey the owner should choose; only this trip is capped: the
   builder's fetch rounds and `!home go` walk any distance). A `!test inv` save holding the chests: `inventory full and the home
   chests are held (...)`. Home chests known and the unload plan stores nothing: no room in them (`NO_ROOM_WHY`) or
   everything carried is kit (`ALL_KIT_WHY`). No chest known at home yet: the trip goes and reads them there (a scan;
   none found: `NO_ROOM_WHY`).
2. **Say it once**, `normal`, to whoever asked for the job (`tripLine`): home and back at about 3.3 blocks a second,
   the path taken as 1.3 times the straight line, plus 30 s for the unload.
3. **Walk home** (the job's own walking settings: `allowBreak`, `allowPlace`, `sprint`), within 2 blocks of the home
   point; the time limit grows with the distance (1 minute plus 0.75 s a block, at most an hour); the watchdog ends a
   walk that gets nowhere.
4. **Unload** with `!unload`'s rules (the decision table above); the job's `hold` stays too (a tunnel's torches, a
   farm's bone meal). Fewer than 4 slots free after it (`TRIP_MIN_FREE`): the job ends with the reason.
5. **Walk back** to the cell the trip started from (a quarry's stair head: it climbs out first); a walk back that fails
   is logged and the job goes on from where it stands; a farm plans its route again from where it stands instead.
   The job goes on where it was: the quarry plans the part it was on again, the mine scans again, the gather counts
   the logs stored at home toward its target.

A pre-emption (a fight, the flee, the night, `!pause`, a newer command) moves the manager's control and cancels the
trip like the stash step (`processes.onControl`); the job is resumed with the body and checks again. The trip walks:
flying it (`autoFly`) is not wired yet. The trips of a job are in its checkpoint (`trips`).

## Slot types

Verified on BDS 1.26.60.6 (bds-home):

| Container | `container_open` | item_stack_request `container_id` |
|---|---|---|
| chest, trapped chest | window_type `container`, 27 slots | `container` (ContainerSlotType 7) |
| double chest (two chests placed by a player facing the same way) | window_type `container`, 54 slots, `coordinates` = the half clicked | `container` |
| barrel | window_type `container`, 27 slots | `barrel` (58); `container` is refused with `item_stack_response { status: 50 }` |
| shulker box | window_type `container`, 27 slots | `shulker` (30); `container` and `shulker_box` are refused (status 50) |
| ender chest | window_type `container`, 27 slots (the opener's own ender slots) | `container` |

The chest skill sets the slot type per window on the shared Containers when it opens a container
(`slotTypeForBlock`), so nothing switches the Containers' option. Two chests set next to each other with truth:set
(the script API's `setPermutation`) do not pair (27 slots each); two placed by the bot from the same side do (both
`minecraft:cardinal_direction` east, 54 slots), and so do two set by the console's `/setblock` with the same
`cardinal_direction` (rf54-chests: facing east they pair along z, with `pairx`/`pairz`/`pairlead` in the block
entity), so the e2e places its double chest with the bot or the console. A barrel opened right
after it was closed missed one click in a probe (`container_open` timeout); the visit clicks once more after a
timeout. An ender chest's window takes `container` like a chest (bds-home, Track EC1's e2e).

## The ender chest

Decision 0175, Track EC1. Every ender chest opens onto the same 27 slots for one player, so they are the bot's own
storage, which goes wherever it goes.

**Memory.** `EnderMemory` (world/cache/ender.ts) holds the slots as last read (name, count, enchantments; `readAt`) and
the ender chests known, keyed by dimension and cell, each `bot` (set down by the bot) or `seen`; a `bot` mark is never
downgraded, at most 64 are kept. It is a sidecar `ender.json` of the world cache's directory, flushed with the cache;
with no cache directory (the e2e) the home control keeps one in memory (`HomeControl.enderMemory`). `watchEnder`
(commands-home) reads every ender chest window the bot opens, on the open, on each `Inventory.onChange` of that window
and on the close, and marks the cell `seen`; a block update that removes a known ender chest forgets it.

**The session** (`EnderOps.session`, one at a time, `busy`; Track RF35: a second one waits for the first up to
`BUSY_WAIT_MS` 30 s, or until its own job is cancelled, before `busy with the ender chest`):

| Step | Rule |
|---|---|
| pick | in the home area (overworld, within `homeChestRadius` of home): the nearest ender chest standing there; else the nearest within `findR` (16) of the bot; else, carrying one, set it down (with `needSilk` only when a Silk Touch pickaxe is carried); else a remembered one in this dimension within `walkR` (64) |
| set down | on one of the first 3 free cells beside the feet (`boxSpots`, the stash box's cells), `place({ face: 'up', item: 'ender_chest' })`, remembered `bot` |
| walk | to a standing one: `getToBlock`, reach 4 |
| open | `open` once more after a `timeout`; a cell that is no ender chest is forgotten |
| use | the job's callback with the window; the slots read before and after |
| end | the one set down is picked up (`pickUp`); a `bot` one found standing is picked up too when a Silk Touch pickaxe is carried now; a `seen` one is never dug |

`pickUp` digs only an ender chest the memory marks `bot`, with a Silk Touch pickaxe (enchantment 16, any pickaxe tier):
a hotbar one, else one moved into the hotbar (the survival kit's `hotbarWhy`), then `dig(at, { tool, ownEnder: true })`
and a collect filtered to the ender chest within 4, then 6 blocks. Without one it stays standing and remembered
(`left`, said in the end line: `left standing at x y z (no Silk Touch pickaxe to pick it up ...)`).

**The Digger's guard** (skills/dig/digger.ts): an ender chest is never `pullTool`'s target, and `dig` answers
`ender_chest_kept` unless `ownEnder` is set, then `no_silk_touch` unless the slot used holds a Silk Touch pickaxe. Every
other dig (a quarry, a build clear, a dig way) fails on it; the planner already never digs one (a protected
block, terrain/classify.ts). Track RF35: a build clear leaves one out of its plan (`Plan.spared`, `1 ender chest left
standing at x y z (never dug)` in the plan line, no `missing` in the end line); `!mine ender_chest` ends with why
(`the ender_chest I know near is left alone: protected (...)`, tasks/process/mine.ts `leftAloneWords`).

**Commands.** `!put <item> [n] in ender` / `!put slot <n> in ender` (`parsePutArgs` with `at: 'ender'`; a `!put ... in
x y z` naming an ender chest points to the ender form) run a `WorkProcess('put')` around `EnderOps.put` (a resumed run
puts only the rest). `!bring <item> [n] from ender` (`parseBringArgs` `ender`) runs `BringProcess` with `job.ender`: its
withdrawal is `EnderOps.take` for what is not carried yet, its delivery as before. A plain `!bring` whose chests hold
too few names the ender count (`12 in my ender chest: !bring diamond from ender`). `!get ender_chest [n]`
(`GetController.enderChest`, wired by commands-home) counts 8 obsidian and an eye of ender each with `Supply.available`
(carried, the carried boxes, the chests at home); short, it says what and stops; else `Supply.ensure` each (home: true)
and the crafter makes them. The eye of ender is in `neverConsume` and `INGREDIENT_ONLY_FOR` lets it be an ingredient of
the ender chest only (`keepFor`, the crafter's `kept`). `!stock ender` is `enderStatusLine` (`enderListing`; `!stock ender_chest`
counts ender chests as any item). Track RF35: `!put`'s end line is the command's answer (`endAnswer`, chat/scope.ts
`answerLater`): the panel's POST /api/cmd waits for it, not only its first 3 s.

**The stash step** (skills/container/stash.ts `viaEnder`, `Stash.ender`, `stashEnder` on): after the chest, before the
first drop and the shulker box, when an ender chest stands within 6 blocks or the carried one and a Silk Touch pickaxe
are carried, the memory says it has room, and something of `packClass` 0 or 1 is carried. It deposits those stacks in
packing order (no shulker box, no filler, no junk); the step line is `my ender chest at x y z: moved ...`. What goes
in is `enderMoves` (Track RF35): those stacks less what the bot uses itself: all gunpowder and paper (`ENDER_KIT_KEEP`,
the rockets' makings; Realm check 35 put the 22 gunpowder in as value), the arrows while `mobBow` is on, the unload's
`heldBack` reserves (crops, seeds, milk, sugar cane, by the live settings), `KEEP_LOOSE` (water bucket, buckets,
torches, bone meal, crafting table, ender pearls, a chest) and `MEMBRANE_KEEP` phantom membranes; a kind kept in part
keeps its smallest stacks.

**The Nether trip** (`NetherTripDeps.enderSpares`, `netherEnderSpares` off): before `park`, the stray elytras that
`enderRefusal` allows (no Mending, not the one the flight kit flies with) go into the ender chest; their slots are not
parked and nothing is owed for them.

**Safety.** Each player has their own ender slots: the bot sees only its own, so whatever the owner put into an ender
chest, even one the owner placed, is out of its reach. An ender chest the bot did not set down is never broken.

## The ender vault

Decision 0176, Track EV1. The ender chest's 27 slots kept as shulker boxes by theme; the player side is
[../home.md](../home.md) "The ender vault".

| Module | What it holds |
|---|---|
| `skills/home/vault-kit.ts` | `VaultKit` and the `vaultKit` setting's parse (`parseVaultKit`: name and count pairs, `off` = 0, each up to `VAULT_KIT_MAX`; the emergency box's stacks, `EMERGENCY_FIXED_STACKS` 9 plus food, blocks and torches by 64, at most 27) |
| `skills/home/vault.ts` | pure: `themeNeeds` (the kit per theme), `readLedger` (the slots and labels to boxes), `vaultDiff`, `nextVaultStep`, `rekitWhy`, the chat words (`vaultLine`, `themeWords`, `bulkWords`) and the panel's `VaultCard` |
| `skills/home/vault-ops.ts` | `VaultOps`: `fill` (one step), `takeFrom` (a theme box out, its items taken, the box back), `swap` (the stash step's), `accepts` (what may go in) |
| `skills/home/vault-rockets.ts` | pure (Track RF47): `planVaultRockets` (the rockets a step makes, from what, what limits it), `flightRound`, `rocketMakeLine` (`!vault status`), `usedWords`; `VAULT_CRAFT_MS` |
| `tasks/process/vault.ts` | `runVault` (`!vault fill`'s steps and the chore's pass), `VaultChore`, `VaultControl` (the fly command's refill and the panel's card) |
| `tasks/process/silk.ts` | `!get silk_touch_pickaxe`: `silkStock`, `silkPrecheck`, `makeSilkPickaxe` |
| `chat/commands-vault.ts` | the wiring: `!vault`, the deps of all the above, the re-kit hook, the stash step's `vault`, the Silk Touch job's hook in `GetController` |

**The ledger.** `EnderMemory.slots()` carries each box's contents from its NBT (`EnderSlot.box`, `ledgerSlots`, read
on every open by `watchEnder` and by each session's `setSlots`) and its custom name; `EnderMemory.labels()` maps a slot
to the theme the vault's own moves gave the box there, saved in `ender.json` (`labels`) and dropped when the slot no
longer holds a box. `readLedger`: a labelled box keeps its theme; an unlabelled one takes the theme its contents say
(only rockets, only elytras, only the emergency kit's items, else bulk); a second box of a theme counts as bulk. A box
is labelled in the ledger only: an anvil rename would cost levels and an anvil trip.

**The kit and the diff.** Emergency: one of each armour piece and tool, any tier (`ARMOUR_TIERS`, `TOOL_TIERS`; the
best tier the home stock holds is gathered, a plain piece only: `plain`), `EMERGENCY_FOODS` (nutrition 5 or more, not
risky, precious, a stew or honey), `THROWAWAY_BLOCKS`, a water bucket, torches. Rockets: `firework_rocket`. Elytras:
spares with at least `ELYTRA_VAULT_SHARE` 0.5 of their uses left, `enderRefusal` with `vaultMendingElytra`. Bulk: the
empty boxes wanted; full ones are counted apart. `vaultDiff` gives each theme's slot, needs and shortfall, the bulk
counts, the free slots and the loose stacks. `nextVaultStep` takes the emergency box first, then rockets, elytras, the
bulk empties; a new theme box needs a free slot and a spare box, a bulk box leaves a slot for each theme box still
missing, and a step needs something to hand for it (`VaultAvail.have`: the bot's surplus and the home stock).

**The moves.** Every box goes through the existing routines: the ender chest by `EnderOps.session` (with `takeSlot`
for one slot to a chosen inventory slot), a box set down, filled or emptied and picked up again by `BoxOps.putIn` and
`takeOut` (skills/supply/boxes.ts, the stash step's box code). `fill` gathers first (the surplus: rockets beyond
`fireworksKeep` in the main inventory, throwaway blocks beyond the unload's reserve; then `Supply.ensure` with
`pick.accept`, `pick.skip` and `pick.looseOnly`: loose stacks of the chests at home only, never a box's contents, never a
machine's chest (`cookerMachine`: a hopper smelter's chests), never a box a build keeps (`buildKindsOf`)), then puts the
items into the theme's box (taken out of the ender chest when the theme has one, else an empty unnamed box carried or
from the spare boxes at home), the box back in and labelled. While the emergency box is filled the survival kit's
automatic armour step is held (`SurvivalKit.holdArmour`): on bds-home the gathered iron armour was worn on the way and
never reached the box. What was gathered and did not fit stays carried; the next unload puts it away.

**The rockets it makes** (Track RF47, decision 0176 addendum). On a Realm (check 42b) the rockets theme stayed at
112/256 for good: every rocket at home was in the owner's boxes, which the vault never opens, and the bot's own were its
reserve, while about 63 000 gunpowder and 318 paper lay loose there. The fill now has a third source after the surplus
and the loose home stock, `VaultOpsDeps.make` (asked for each need name; the wiring makes rockets only). The wiring
(chat/commands-vault.ts `craftRockets`) plans with `planVaultRockets`: the materials are the loose paper, gunpowder and
sugar cane the vault may take at home (`atHome`: reachable, read, no machine's chest, no kind a build keeps) and the
carried ones; `flightRound` (ceil(`fireworksKeep` / 3), the unloader's `rocket_reserve`) of each stays in the carried
and home stock together, and its carried part stays carried (the crafts use the carried materials over it first, then
the home's); sugar cane is kept for the round's paper the paper does not cover. The crafts are the box's short rounded
up to a whole craft (the one or two over stay the bot's own), capped by the room (the materials taken, the paper made,
the rockets made, `VAULT_CRAFT_SPARE` 2 slots kept for the box). The materials come through `Supply.ensure` (`home`,
`boxes: false`, `looseOnly`, the machine skip), paper from cane through the crafter at a table carried or near, the
rockets through the crafter with `!rockets`'s plain recipe (1 paper and 1 gunpowder, flight 1, decision 0097), all
within `VAULT_CRAFT_MS` (3 min); the crafted rockets are gathered items like any other, so the box step takes them (from
the slots the pass gained first). `passWords` says `made 144 rockets for the rockets box (48 paper, 48 gunpowder)` when
only the crafted ones went in, else `topped up the rockets box (192 items; made 66 rockets from 22 paper, 22
gunpowder)`. The step choice counts what can be made (`VaultAvail.have`), and with none it says why after the theme's
other reason (`VaultAvail.makeWhy`: `rockets: only in boxes at home, none to make (paper: none at home)`). A craft that
made nothing (the materials did not come out, no table, the craft refused) sets a wait of `CRAFT_MISS_MS` (an hour, as
a home take that gave none) logged once; meanwhile nothing counts as makeable and `!vault status` says `rockets
112/256: no crafting for 52 min more (the last craft: ...)`. `!vault status` has a rockets line while the box is short of
what the surplus and loose home rockets cover (`rocketMakeLine`: `I can make all 144 (48 paper, 48 gunpowder at home)`,
`I can make 36 (paper: 12 left)`, `none to make (paper: none at home)`). The owner's boxes are never opened and the
carried rockets never go in beyond the surplus over `fireworksKeep`, as before.

**The chore** (`VaultChore`, persistent, chore priority, `autoVault` off): at home (the home area), by day
(`isChoreTime`), with no user process, no hostile within `VAULT_THREAT` 24 that can reach the bot (`choreThreatOf`),
and an ender chest to hand there without leaving it standing. Track RF42: a probe still running holds the start with
its own reason (`choreStart`: `not now: a drowned 15 blocks off, its way to me not known yet`, said once like a
threat); with nothing due, a hostile's `not now` gives way to the vault's own reason. On the Realm (check 40) the chore
had no attempt in 13 minutes with a gap `!vault fill` filled in 6 s, then held 16 minutes on `not now: a drowned 6
blocks off` for a mob killed long before: the guard's probes reached only the first mob or two of the chore's ask, so
the zombies, creepers and drowned in a cave and water under home stayed `not known yet` for good, and the reason was
never replaced
([pve.md](pve.md) "Path-reachable targets": the queue, `WAIT_MAX_MS`). A pass is one step (`runVault` with max 1): the ender
chest read once if never read, then the Silk Touch job once, then `nextVaultStep`. A step that did something looks
again after `VAULT_RETRY_MS` 5 s, one that did nothing after `VAULT_BACKOFF_MS` 10 min, a complete vault after
`VAULT_CHECK_MS` 60 s. Any job, fight or command cancels it (the process manager). `!vault fill` runs the same steps
as a `WorkProcess('vault')`, up to `VAULT_FILL_STEPS` 12.

**The uses.**

| Use | Where | Rule |
|---|---|---|
| re-kit after a death | `RespawnController.afterRespawn` hook (registered after the trip home's) | skipped while a job claims the respawn (`respawnClaimed`); Track RF36: after a death that lost the bot's things the chores wait for it (tasks/after-death.ts, [death.md](death.md) "The bot's own death") and it waits for the sweep of its own drops; `rekitPlan` says what to take: the whole box for a bare bot, the parts it had and lacks after a partial pick-up (`only`), else no (no emergency box, an empty one, or `I still have my gear`: `keepInventory`); the ender chest with `needSilk` (the carried one is gone with the death): one at home or within 16, else a known one within 64, judged from the body, from home and from the respawn point (`from`) and walked to; `takeFrom('emergency', only)`, then `SurvivalKit.equip()`; a refusal after such a death said once when the vault holds an emergency box |
| the fill's sources (Track RF36) | `atHome`, `fromHome`, `surplus`, `avail.boxed` | a plain need counts a chest's plain pieces only (`ChestRecord.enchanted`: the loose enchanted items by name, read by logistics.ts `remember`; `takeableIn`), and a chest whose read has none is skipped (`noneToTake`; on the Realm 7 of 18 withdraws opened one and took nothing); food from the bot's surplus over max(`foodStock`, `foodMin`) hunger points, counted once over every food of a pass (`foodSurplus`, VaultOps `planned`); a need with none loose at home and some in boxes there is said `only in boxes at home` (`VaultAvail.boxed` over `inBoxes`): the owner's boxes are never opened for the vault |
| rockets on a trip | chat/commands-fly.ts `craftHere`, after crafting | still short: `VaultControl.rockets(need)` takes `max(need, 64)` up to what the box holds (`takeFrom('rockets', ...)`, `needSilk`, `walkR` 0: never a walk); the line `fly: took 64 rockets out of my ender vault; going on` |
| full boxes away from home | skills/container/stash.ts `viaVault`, `Stash.vault` | before the loose ender step and after each box step, up to `VAULT_ROUNDS` 3 a stash: with no carried box with room, the full carried boxes (`fullBoxes`: no name, not the flight kit's, 27 slots used) go in as bulk and one empty bulk box comes out (`VaultOps.swap`, one open, `needSilk`, `findR` 6, `walkR` 0); the loose ender step then runs only when no box takes the produce |

**The Silk Touch pickaxe.** `ChestRecord.silk` counts the Silk Touch books of a chest read since Track EV1
(`logistics.remember`, enchantment 16), and the Silk Touch tools by name; a chest with enchanted books and no `silk` is
unread. Track RF42: a Silk Touch pickaxe lying in a chest at home comes first (`silkStock.stored`, `silkPicksIn`;
`silkLine` names it; `fetchSilkPickaxe`: the chests the memory names, `PICKAXE_KINDS` cheapest first, of a kind no
Mending first, then the fewest enchantments), for `!get silk_touch_pickaxe`, the vault chore's `silk` step and the home
chore's `silk` job; a fetch that brings none goes on to the make. `silkStock.picks` no longer counts a Silk Touch
diamond pickaxe as a base. Track RF52 (Realm check 48: the bot's own pickaxe lay in a hopper line's chest, which
`cookerMachine` keeps the stock and the takes out of; `!get silk_touch_pickaxe` saw none and spent an owner's Silk Touch
book on an owner's pickaxe): a take-back asks every chest (`SilkDeps.take`'s `anyChest`: the wiring's machine skip is
for the materials only), `silkStock` counts a Silk Touch pickaxe before the machine skip (`stored`, or `storedAway`
for a chest marked `unreachable`, said by `silkLine`), and nothing is made while the memory holds one: `silkAway`
refuses `!get silk_touch_pickaxe` when the only ones lie in chests the bot cannot reach, `fetchSilkPickaxe` refuses
when a take brought none and the memory, read again, still holds one (`the one in the chest at x y z did not come out
(why); I make no other one while it is there`; a take that found the record stale goes on to the make), and
`silkPrecheck` refuses while any read chest holds one. The vault chore's `silk` step is not due while one is out of
reach. The other kit take-backs (spare elytras, the bow's kit, the hoe, `!get ender_chest`) never had the machine skip. `silkPrecheck` refuses
before anything moves (no book or unread one, no diamond pickaxe without Silk Touch or Fortune, no anvil and less than
`ANVIL_IRON_PLENTY` 62 ingots' worth of iron, fewer than `SILK_BOOK_LEVELS` 4 levels). `makeSilkPickaxe` takes the book
(the withdrawal's `accept` reads each book at the chest; the lowest `repairCost` first) and a pickaxe from home (never
the one the bot digs with), plans with `combineOp` and `checkOp`, walks to the anvil (`homeAnvil` or one within 16,
else one crafted from 3 iron blocks and 4 ingots or 31 ingots, set down on `boxSpots` and picked up after) and uses it
with the prediction. A carried Silk Touch tool is the dig's last choice among those that harvest a block
(skills/dig/tools.ts `better`, hotbar-moves.ts `digToolScore`), so a block drops as before.

With no Silk Touch book at home (none read, or the books read have none) the job goes to an enchanting table
(Track ST1, chat/commands-silk-table.ts, docs/dev/enchanting-brewing.md "The enchanting corner" and "Rolling for Silk
Touch"): `tablePlan` says the plan or the refusal first, then the table by home is used or the bot's own corner is set
up, and books are rolled until Silk Touch; a Silk Touch book from the rolls goes through `makeSilkPickaxe` with the
carried book and the pickaxe the rolls looked with (`SilkOptions.pick`: no take from the chests). `ChestRecord.books`
notes a chest's enchanted books by their enchantments (`booksOf`), written by the same read as `silk`. The vault chore's
`silk` step takes the table path only with `silkByTable` on and a plan that is ready; `!get silk_touch_pickaxe` takes it
whatever the setting.

**The panel.** `StorageSummary.vault` (`VaultControl.card`), rendered by the Storage view's `#st-vault` note: the read
age and free slots, each theme's `have/want` and what it lacks, the bulk boxes, the Silk Touch line and the chore's
state.

**Tests.** `bot/test/unit/ev1.test.ts` (the setting, the ledger, the kit's diff, the chore's choice, each move through
the real `EnderOps`, the stash swap, the Silk Touch job, the panel card; the fakes are `test/unit/vault-fakes.ts`).
`bot/test/unit/rf47.test.ts` (Track RF47: the rockets plan on the Realm's numbers, the round kept, sugar cane, room and
the limits' words; the fill with a `make` source through the real `EnderOps`; the step choice and its `none to make`
reason; `runVault` making and storing them). e2e `home-vault-rockets` on bds-home (the chore makes 96 rockets from the
loose paper and gunpowder beside an owner's box of 1 728 rockets in a chest, the bot's own kit kept; with no paper
`!vault status` and `!vault fill` say why and nothing is crafted). e2e `home-vault` on bds-home (4 cases: the
Silk Touch book from a chest on a plain diamond pickaxe at the anvil, the fill, the re-kit after `/kill`, the full box
40 blocks from home); the Silk Touch book comes from the truth pack's loot table `truth/silk_book` (`/loot insert x y z
loot "truth/silk_book"`), since no command gives an enchanted book.

## Model fixes (world/containers.ts)

Found by the e2e while the survival keeper restocked the hotbar during a box pickup:

- A whole stack moved into an empty slot keeps its wire item, and an ok response keeps it too: a stored full box is
  counted as full in the snapshot right away (before, the chest's record said "empty" until the next visit).
- A refused or timed-out request restores only the slots the server has not rewritten since the prediction, and an ok
  response refills a slot it filled that another request's rollback emptied meanwhile (the item kind from its own
  prediction). Before, the survival keeper's hotbar restock (16 cobblestone from slot 31 to slot 1) racing the box take
  and pickup left the model wrong: once the picked-up full box vanished from the model ("not picked up again"), once
  the 16 kept cobblestone did (`item_stack_response ...: 16 items in unknown slot 0:1`), 3 of about 12 runs. With both
  fixes the keeper still collides (status 49 / 50, `bad_destination`) in about half the runs and the model stays
  right. The box is taken into the last free hotbar slot (the keeper restocks the first ones), and a box is filled in
  up to 3 planning passes (a stack the keeper moved meanwhile is found again).

## Bring

Decision [0040](../decisions/0040-bring.md). `!bring` takes items already stored in the chests at home and carries
them to a player or home; `!get` makes new ones, near home taking one item from the chests first (Track RF42,
[get.md](get.md) "One item from the chests at home"), never an enchanted piece of gear. The comparison and the replies are
in the user guide ([../home.md](../home.md) "Bring stored items"). The panel's Items tab counts the way `!stock`
does (`skills/home/stock.ts`, shared) and sends `!bring <item> <n> [home]` and `!chests scan` from its buttons
([storage.md](storage.md)).

### Planning (`skills/home/bring.ts`, pure)

1. **The word**: the item names the chest memory or the inventory knows that match it first (`torches` -> torch,
   `shulker` / `box` -> any shulker box), then the `!get` catalog's (`iron` -> iron_ingot, then raw_iron; `wood` ->
   every log the memory knows; `diamonds` -> diamond). Loose stacks of the first name are taken first. n defaults to
   one stack (16 ender pearls, 1 box).
2. **Carried first**: what the bot carries of those names counts; only the rest comes from chests. The bot_loot and
   fireworks boxes are not counted as boxes already carried.
3. **Nearest chest first, by the memory's counts** (read, reachable containers within `homeChestRadius`; never the
   other half of a double chest), straight-line distance from the bot.
4. **Shulker boxes: whole for large amounts, taken out of for small ones** (decision
   [0052](../decisions/0052-shulker-aware-jobs.md)). The memory knows every full box's contents (`boxList`). The
   threshold is **half a box** (`halfBox`: 27 x the stack size / 2: 864 dirt, 216 ender pearls, 13 diamond swords):
   - still needed at least half a box: whole boxes holding at least half a box of the item are taken first, fullest
     first, before loose stacks; then the loose stacks;
   - less: the loose stacks first; then a box holding **nothing but the item** comes whole when what is still missing
     is at least what it holds (it would be emptied anyway; `!bring diamond 2` with a box of 2 diamonds brings the
     box); otherwise what is still missing is **taken out** of one box (a mixed box, or a need smaller than the box):
     the smallest box that holds enough, else the fullest; never a `bot_loot` box. The box is taken into a free hotbar
     slot, the chest closed, the box placed next to the bot (boxes.ts `takeOut`), just what is missing taken out, the
     box broken, picked up and put back into the chest it came from (`storeBox`; it keeps the rest);
   - a mixed box holding less than half a box of the item is never taken whole, also for a large need: items are
     taken out of it. An extract therefore never empties a box, so no empty box goes back into a chest (it would count
     as a spare there; `bring.ts wholeOk`, the plan and the withdrawal share it).
   - The extract never loses the box: a box that cannot be placed (no free cell, the place fails) or does not open
     comes whole; an interrupted extract (the box is always picked up again) or a box its chest no longer takes is a
     debt: the next withdrawal or unload puts it back into that chest first (found by the NBT it holds), never into
     another chest. Meanwhile the box is owed: no Supply source or stow target, never unloaded or emptied elsewhere. A
     put-back that fails (the chest full, the box not with the bot) is kept and said in the reply (`the shulker box
     from chest 1 2 3 could not go back yet (...)`), and given up after 3 tries (`gave up putting the shulker box back
     into chest 1 2 3 (...); it stays with me`).
   - The replies say which: `a full shulker box comes along` / `2 full shulker boxes out of chest ...`, or `some taken
     out of a shulker box, which goes back` / `10 taken out of a shulker box from chest ..., the box went back`.
   - `extract` (Track RF50, `WithdrawRequest.extract`, `Supply.ensure`'s `extract`, `planBring`'s last argument): no
     whole box for half a box or more; what is missing is taken out of a box at its chest and the box goes back, and a
     box comes whole only when the take empties it. `!get` takes from home this way (it wants the items, not the box):
     on the Realm a `!get carrot 900` took a box of 1 728 whole, kept 900 and the next unload filed the box of 828 in
     another chest. `!bring` keeps whole boxes (the owner gets the box).
   - `!bring shulker` takes empty boxes before full ones.
5. **Short**: what the chests do not hold is said at the start (`only 8 known: 12 short`) and at the end (`12 short:
   the chests hold no more`); the bot brings what there is.

### The withdrawal (`HomeLogistics.withdraw`)

Plan, walk to the plan's first chest (the scan's goal, `face: false`, the same reach rules as a scan), open it, take
the item's stacks with `chest.take` (or whole boxes), refresh that chest's record from the window, close, plan again. A
chest that held less than remembered gives what it has and the refreshed memory sends the next round to the next
chest; a chest that gives nothing is not tried again in this job. With a choice read at the chest
(`WithdrawRequest.pick`: an elytra's or a bow's uses, which the memory does not keep), a chest whose loose stacks the
choice refused all of is left out of the next round's plan, so the round goes to the next chest holding the item
(Track BK2: the plan covered a want of 1 from the nearest chest alone, its worn bow was refused, and the take ended
there with 49 plain bows in the others). A choice may rank the chests too (`pick.chest`, Track RF21: the plan takes the
chests ranked higher first, then the nearest): the bow's choice ranks a chest by its best bow (`ChestRecord.bow`, the
best `bowScore` of its loose bows when read), so a take of one bow walks to the chest with the best one. An extract needs 3 free inventory slots (the box, and
two kept free while taking out); without them the box comes whole. The memory follows every take at once: counts go
down, an emptied chest loses the item, a box taken out leaves the box counts and `inBoxes`; `!stock` shows it right
away and the next scan refreshes it anyway.

### Several kinds in one take (`HomeLogistics.takeLoose`)

A build's fetch names a dozen kinds of a few blocks each (docs/build.md "Rounds for a furnished part").
`takeLoose(want)` takes the loose stacks of all of them in one job: `want` is how many more of each item (not what is
carried in all); each read chest the memory says holds any of them loose is opened once, the nearest first, and every
wanted stack in it is taken while more than `keepFree` inventory slots (default 1) stay free. A stack that tops up a
carried one needs no slot and still comes. Nothing comes out of a shulker box in a chest (`!bring` does that, a kind at
a time), no room is made (the caller asks for what fits), and the memory follows each chest at once. It ends
`inventory_full` when a wanted stack found no slot, `interrupted` when cancelled. `looseCounts()` is what the read
chests hold loose, by item. No chat command uses it: `!bring` stays one item with its delivery walk.

### Making room for a take

Decision [0096](../decisions/0096-milk-on-hand.md) point 12. A take with no free slot for what it wants used to end
`inventory_full` at the chest with nothing taken (a bot home from a long job with every slot full could not take two
buckets out of a chest holding hundreds). The withdrawal makes the room first, in one place, so every caller gets it:
`!bring`, `Supply.ensure`'s home route (the milk, the rockets and their materials), the trip readiness.

1. **The slots the take needs** (`slotsForTake`, unloader.ts): the stacks of the item beyond what the carried partial
   stacks of it hold (in the first name's stack size: a milk bucket 1, an empty bucket 16), one per whole box, three to
   start a take out of a box; plus `spare`, the slots the caller's job needs after the take (`WithdrawRequest.spare`,
   `EnsureOptions.spare`): one for the crafted rockets after a take of paper or gunpowder, two after sugar cane (the
   paper, then the rockets), k - 1 after a take of empty buckets (a stack of k buckets turns into k milk buckets; the
   last fills in place).
2. **Before each chest trip**, with fewer free slots than that, and in reach of home (`homeChestReach`): the missing
   number of stacks is unloaded first. After a take that still ran full (a stack that did not merge) once more; two
   room steps per withdrawal at most.
3. **Which stacks go** (`roomChoice`, unloader.ts, pure): those an unload plan without box or fill steps moves whole
   into one chest. So nothing the unloader keeps goes (the kit, gear and food, the throwaway, crop and seed reserves,
   `milk_reserve` and `rocket_reserve`, the fireworks box, `bot_loot` boxes); a stack whose reserve stays frees no slot
   and stays; no shulker box goes (an unload of loot, never of the carried boxes); the take's own item never goes;
   while a build runs, nothing its fetch needs goes either (what the current bill needs, brings, makes or makes from,
   docs/build.md "Trips, chores and a full inventory"). The chest taking the most such slots first (the fewest trips),
   the main inventory before the hotbar, the last slot first; only as many as needed.
4. **No room made** when nothing qualifies (`nothing to unload (what I carry is kept, or no chest has room for it)`),
   when a `!test inv` save holds the chests (`held: ...`), or out of reach of home (`not at home: I am 60 blocks from
   home (they count within 24)`): the take then runs as before and ends `inventory_full`; the reply gives that reason.

The log: `withdraw: no room for 2 stacks: unloading 2 first`, then `withdraw: made room: unloaded 2 stacks (64 tuff, 64
calcite) into 1 container in 3.1 s; 2 free`. The report (`WithdrawReport.room`) carries the slots needed, the stacks
unloaded and where, and why none (or too few) were; `roomLine` words it for the replies: `!bring` (`brought 2 buckets
home (from 1 chest; made room: unloaded 1 stack (64 andesite))`), `!milk` and `!rockets` (`...; made room: unloaded 2
stacks (64 tuff, 64 calcite)`). `Supply.ensure` says a full inventory in words: `my inventory is full (no room made:
...)`.

### The delivery

`!come`'s walk: the tracked player (the follower's `come`, within 2 blocks), else the locator bar's position (up to 4
legs, then the tracked player), trip readiness first (a long trip with food or health below 14 eats and puts armour
on). `home`: a walk to within 2 blocks of the home point. Nobody to bring to (Track RF35, chat/commands-bring.ts):
a plain `!bring` for a player not online (`BringHost.online`: the PvE tracker sees no such player) or from the console
starts only when home is within `BRING_HOME_NEAR` (64) blocks on the level, else the command refuses at once
(`bring: Steve is not online and home is 500 blocks off: nobody to bring coal to (...)`); a bring from the ender chest
then gets `to: { here: true }` and ends where it stands (`DeliverResult.at` `here`, `took 5 diamonds (...); I keep them
here`). A player gone on the way (`offlineFallback`): home within 64 blocks (`Steve is not online, so I took them
home`), else kept here with the distance said; an ender bring always kept here. All of it is `done`: everything asked
for came (Realm check 35 left `job bring partly done` for 5 of 5). The items stay in the bot's inventory (`!drop torch
64` hands them over).

A bring sent while one runs is queued (`BringController.queue`, at most `BRING_QUEUE_MAX` 8, `(after the bring under
way)`), never replacing the running one, and started in its own command's scope (chat/scope.ts `inScope`) when that one
ends; a stop drops the queue (`; 2 waiting brings dropped`). `EnderOps.session` waits for a session under way up to
`BUSY_WAIT_MS` (30 s) before `busy with the ender chest` (Realm check 35: a second bring 6 s after the first stopped
it and then failed busy at once).

`BringProcess` (tasks/process/bring.ts) is a user process (priority 40) with two phases; a pre-emption (flee, guard,
night, a newer command, `!pause`) cancels the running step and the phase runs again on resume: the withdrawal takes
only what is still missing (carried counts), the walk starts again from where the bot stands. `!bring stop` / `!stop`
end it.

NL (`!do`): the `bring` step (`{"command":"bring","item":"torch","count":64,"to":"home"?}`): "bring me 64 torches",
"fetch some coal from home", "bring the diamonds to me" map to it; "get me coal" stays `get`. The prompt's step lines
say the difference, so the answer step can explain it.

## Builds and the home logistics

### A build's boxes and cells

Decision [0144](../decisions/0144-room-near-home.md). While a build exists (running, paused, stopped or resumable;
after a restart the progress file gives its kinds and box), `HomeDeps.build` (tasks/process/build.ts `buildKindsOf`)
names what it places. The home logistics then:

- take no shulker box of a kind the build places for a spare: not a carried one (`carriedSpare`), not one parked in a
  chest (`takeSpare`), and not one counted as an empty box in a chest for a fill or a stash (`PlanOptions.buildBoxes`);
- box none of the build's items (the unload's and the tidy's `skip`): they stay loose, where the build's fetches take
  them;
- read no container inside the build's box as a home container. `records()` and the scan leave it out, so the boxes a
  stopped build placed at its site inside the home radius are neither filled by an unload nor counted as home stock.

A finished build's boxes are home containers again.

While a build runs (decision 0166, `HomeDeps.building`) stored stock never moves by itself: no tidy step
(`tidyDue` is false, `tidySteps` does nothing) and `!chests sort` is refused. A build's park (`park`, `parkRoom`,
`parkChests`) puts each stack by the unload's rules within the home chests (`records()`, within `homeChestRadius`),
the nearest chest with a stack for it first, and falls back to any chest with room.

### What a build carries

Decision [0145](../decisions/0145-a-start-that-loses-the-connection.md). `HomeDeps.build` also names the build's
loose-only items (`loose`: banners by colour, a water build's buckets; materials.ts `looseOnlyItems`). While a build
exists, the unload (`planUnload`'s `build` option) keeps:

- the build's carried boxes: every unnamed box of a known kind that is not the flight kit and is empty or holds the
  build's items (`buildCarried`, kept as `build_box`). They are the build's stow room: not spares, not boxed, not
  counted as full boxes for the chore;
- its loose-only items (`build_loose`): never stored, never boxed (a banner's colour is lost in a chest's count).

A fetch build refused after its plan counts as existing for an hour, or until another build command or `!build stop`
(docs/build.md "A start that loses the connection"). Before, the idle unload after a refusal stored the bot's 8 empty
white boxes and 3 banner stacks.

### Boxes a chore left out

An interrupted box step marks its box standing in the shared box state (the logistics' and the Supply's). The next
home job picks it up first (`settleDebts`), and so does a build: before its bill, so the box's contents are counted
(docs/build.md).

## Supply

Decision [0052](../decisions/0052-shulker-aware-jobs.md). One layer answers "how many of this do I have" and "get me n
of it loose" for every job, so no feature hand-rolls box handling.

| Part | What |
|---|---|
| `BoxOps` (supply/boxes.ts) | the primitives: `place` (a carried box on a `boxSpots` cell next to the bot, never on a cell `avoid` names nor below one), `takeOut` (items out of a placed box, two inventory slots always free, optional item filter and amount), `putIn` (place, deposit up to 3 passes, break, pick up), `breakAndPickUp` / `pickUpOrFetch` / `fetchLeft` (a box left on the ground is fetched later), `recover`, `takeBack` |
| `Supply.available(item)` | loose + inside the carried boxes (not the fireworks box, not unknown ones; `bot_loot` boxes count) + the chest memory at home (loose and boxed, `stockOf`) |
| `Supply.ensure(item, n, opts)` | n loose by the cheapest route: the carried box holding most of it, just what is missing taken out (at most 4 boxes, stopping at the first round that does not end with the box back; 2 free inventory slots needed, else `my inventory is full`); with `home` the rest through `!bring`'s withdrawal. The box work runs under the logistics' serial lock (never during an unload, scan or withdrawal) |
| `Supply.room(item)` | how many more fit loose with 4 slots kept free: the build caps a refill to it |
| `Supply.stow(item, keep)` | the loose surplus beyond `keep` into a carried box with room (`bot_loot` first, then the emptiest) |
| `Supply.topUpThrowaway(min)` | `ensure` over the throwaway kinds |
| `Supply.putInto` | a carried box placed, the stacks put in, the box picked up again (the room chore's box step) |

**The box state.** The logistics' BoxOps and the Supply's share one state: `standing` (cells where a box stands or is
being placed, marked before the place and cleared once the box is confirmed gone; the home chore ignores their block
updates) and the left boxes. A cancel never leaves a box standing: the box is always broken and picked up again. A box
whose break was interrupted stays `standing`; `recover` breaks and picks it up and fetches the left boxes at the start
of the next unload, withdrawal, ensure, stow or build run (the build: on the ground, never on a column), within 24
blocks of the bot only (a farther one is kept). Chat says where a box was left (`left a shulker box on the ground at x
y z; I pick it up when I am near it again`); a box on the ground is given up after 3 walks or 30 minutes (`gave up on
the shulker box left at x y z (not found)`). After a cancel the clean-up is one break and one pickup within 4 blocks
(no walk): the process that pre-empted owns the bot.

**What each job takes out of a carried box** (through `restockFromBoxes` / `carried`):

| Job | What it takes out of a carried box |
|---|---|
| eating (`EatController`, also trip readiness) | no food loose, or only bad food: 16 of the good foods (`BOX_FOODS`: no rotten flesh, raw chicken or golden apples), then eats; never while fighting, in water or off the ground |
| the food chore | counts the food in the boxes with the loose food (`boxedFoodPoints`): no hunt while the boxes hold enough |
| `!tunnel`, `!quarry` torches, branch mining | no torch loose at a torch spot: 32 torches (`TORCH_RESTOCK`) |
| flights (`!fly`, autoFly) | no rockets loose and no fireworks box: 64 rockets from any other carried box (a `bot_loot` or mixed box) before the takeoff; the kit check (`kitReady`) counts them |
| milk (docs/pve.md "Milk on hand": the readiness of a long trip, `!milk`, the milk chore) | fewer than `milkKeep` (2) milk buckets loose: the missing ones out of a carried box, then (in reach: within `homeChestRadius` + 8 of home) out of the home chests through the withdrawal; `!milk` and the chore also take empty buckets the same way for the cows. `!unload` and the room chore keep `milkKeep` milk buckets and the empty buckets that refill the rest (keep reason `milk_reserve`) |
| rockets (docs/dev/flight-kit.md "Rockets on hand": `!rockets`, the rockets chore, the readiness of a long trip that may fly) | fewer than `fireworksKeep` (64) rockets in all carried places: rockets out of the home chests (at home only), then paper and gunpowder loose, out of a carried box, then (at home only) out of the home chests through the withdrawal, and sugar cane the same way when the paper is short and a crafting table is carried or near; the readiness of a trip takes only from the inventory and the carried boxes. `!unload` and the room chore keep the materials of one craft round (keep reason `rocket_reserve`) |

Other users:

- `!bring`: its extract is `BoxOps.takeOut`; its spare-box and fill steps (`viaSpareBox`, `boxStepRun`, `fillStep`) use
  `BoxOps.putIn`; `Supply.ensure`'s home route is the bring withdrawal.
- `!build` (docs/build.md "Materials"): the materials count the carried boxes; the runner refills a block it ran out
  of from a box placed off the build's footprint, tops up a column's blocks and scaffold blocks on the ground before
  pillaring, and stows the rest at the end.
- The throwaway reserve: the build's scaffold top-up. Navigation, mining and the fall clutch read the loose inventory
  only (decision 0052, "Deferred").
- `!get` stays chest-free: it never calls the home route.

## Tests

```sh
pnpm --filter bot exec vitest run --project unit home- cache/chests       # unit, fakes only
node scripts/bds.mjs --profile home up && node scripts/bds.mjs --profile home pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home- --silent=false   # ~75 s
```

Env: `HOME_BDS_HOST` (127.0.0.1), `HOME_BDS_PORT` (19196), `HOME_BDS_CONTAINER` (bds-home), `HOME_VERBOSE=1`. Every
run uses its own random 256-block cell from x, z = -30720, settings and waypoints in memory, no world cache directory;
the containers are emptied and the area cleared at the end.

| Files | What |
|---|---|
| `bot/test/unit/skills/home-*.test.ts`, `bot/test/unit/cache/chests.test.ts`, `bot/test/unit/chat/home-commands.test.ts` | unit tests on fakes |
| `bot/test/unit/skills/home-bring.test.ts`, `bot/test/unit/chat/bring-commands.test.ts` | `!bring` on fakes |
| `bot/test/unit/skills/home-boxing.test.ts`, `stash-packing.test.ts` | boxing and packing priority on fakes |
| `bot/test/unit/skills/supply.test.ts`, `supply-recovery.test.ts`, `build-supply.test.ts`, `home-crops.test.ts`, `home-fakes.ts` | the supply layer on fakes (the fake home is `home-fakes.ts`) |
| `bot/test/unit/skills/take-room.test.ts`, `home-trip.test.ts` | room for a take, the trip home |
| `bot/test/unit/skills/ender.test.ts`, `bot/test/e2e/home-ender.test.ts` | the ender chest on fakes; on bds-home: crafted, set down and left standing without Silk Touch (a dig refused), taken from where it stands, picked up after its next use with Silk Touch, the carried one set down and picked up ("The ender chest") |
| `bot/test/unit/skills/home-families.test.ts` | the families (every item), where a stack goes, `!chests` lines, `!chests sort`, the spare judgement, park by family |
| `bot/test/e2e/home-chests.test.ts`, `home-shulker.test.ts`, `home-reach.test.ts`, `home-bring.test.ts`, `home-truth.ts` | e2e on bds-home (`home-truth.ts` holds the truth helpers) |
| `bot/test/e2e/home-boxing.test.ts`, `bot/test/e2e/home-supply.test.ts` | e2e on bds-home |
| `bot/test/unit/bk1.test.ts`, `bk1-get-chore.test.ts`, `bot/test/e2e/home-bowkit.test.ts` | Track BK1: the bow's kit from home on fakes and on bds-home |
| `bot/test/unit/rf42.test.ts`, `bot/test/e2e/home-rf42.test.ts` | Track RF42: the Silk Touch pickaxe kept and taken back, `!get` from home first, the vault chore over penned mobs, `only enchanted at home`, on fakes and on bds-home |
| `bot/test/unit/rf49.test.ts`, `bot/test/e2e/rf49-bites.test.ts` | Track RF49: a bite during a box step (the eater held, the dig again after a bite, a box left standing said with what it holds), the spare's reason at the chest and the boxes owed back, on fakes; on bds-home the box case (a bite forced into the box's dig) |
| `bot/test/unit/rf51.test.ts`, `bot/test/e2e/rf51-hotbar.test.ts` (`RF51_RUNS`, `RF51_BEFORE=1`) | Track RF51: the box before the walk with a full hotbar and one main slot free: taken into the main inventory, moved into the hotbar at the far chest, 27 stacks boxed there and no walk back to the chest of spares (46 blocks along the line against 126); a fill step with no slot free swaps the box into the hotbar; with no slot free nothing taken first. On bds-home: a full chest of spares 3 off home, a far chest of 14 stacks 40 off, the bot with a pickaxe and 34 stacks of carrot, `!unload`: 3 of 3 the box taken first, swapped into the hotbar and filled with 1 728 carrots stored in the far chest, 15.5 s and 43 blocks a run (on d2b658d4 `no free hotbar slot`, out to the far chest and back to the spares 3 of 3, 22.6 s and 82 blocks) |
| `bot/test/unit/rf52.test.ts`, `bot/test/e2e/rf52-home.test.ts` | Track RF52: the faces in sight of a table, the table spots past the feet and on a built floor, the `!get` end lines at `quiet` (a failure with the alert priority) and their 80-byte chat form; the bot's Silk Touch pickaxe counted and taken back from a machine's chest, nothing made while one is recorded (out of reach, not come out, the precheck); `tableStock` (lapis blocks, stored bookshelves), `cornerNeeds`, `lackAt` and the plan line's lack, `leftoversOf`; on fakes (16 of 17 fail on 02007377, the body-cell guard passing by design). On bds-home: a table under a furnace with a chest beside it on a plank floor used by its south face, a carried table set on the grass past a plank floor 2 round and on the planks with them 9 round, the Silk Touch pickaxe put into a chest under a hopper counted by `!vault status` and taken back by `!get silk_touch_pickaxe` (4 of 4; on 02007377 4 of 4 fail: `made no iron_block (no_table)` three times, `Silk Touch pickaxe: none`) |
| `bot/test/unit/rf50.test.ts`, `bot/test/e2e/rf50.test.ts` | Track RF50: the forecast's full stacks (`depositFullStacks`) and the box taken first with the record read from the window as it is; `planBring`'s `extract`, a `!get` out of a box at its chest, the box back with its contents in the record; on bds-home `forecast` (a far chest of 14 full stacks: the box taken first, 27 boxed there) and `getback` (`!get carrot 900` out of a box of 1 728, the box back in its chest, the record and `!stock` true) |
| `bot/test/unit/bk2.test.ts`, `bot/test/e2e/home-bowkit-worn.test.ts` | Track BK2: arrows never junk with `mobBow` on, a bow that is not worn first, the kit where the chests are in reach, the Mending hand off the bow, the phantom's take-up; the kit and the unload with worn and spent bows on bds-home |
| `bot/test/unit/rf59.test.ts`, `bot/test/e2e/rf59-machine.test.ts` | Track RF59: `chestMachine` (a hopper over, under, beside pointing in, at the other half), the farm's mid-run deposits and end stash and the home unload past a machine's chest, `!put` into it as named; a fight-cut walk to the farm chest walked again; `marksFor` and the probe-only scan (no walk), the build's line before its probe; the shut chore, the named places, a cut outside coordinates, the worn gear at home; on bds-home a field with a hopper-fed chest nearer than a plain one |

The e2e cases:

- `home-chests`: a home of 4 chests (coal + iron, oak logs, an empty double chest placed by the bot, 3 empty shulker
  boxes) and a barrel with 5 dirt; `!chests scan` (memory = truth for all 5, the double chest one record of 54 slots),
  `!chests label ... wood`, `!chests`, `!stock coal`, `!stock shulker`; `!unload` with 2 stacks of coal, 2 of oak
  logs, 3 of cobblestone, 32 dirt, bread and an iron pickaxe (coal to the coal, logs to the wood chest, cobblestone to
  the double chest, dirt to the barrel through `barrel` slots, bread / pickaxe / 16 cobblestone kept, 12 requests);
  `autoUnload`: 10 stacks, `!goto` home, the chore unloads them.
- `home-reach`: 2 floor chests (one with 5 coal), a chest on a 3-high stone pillar, 2 chests walled in (3 x 3 x 3
  stone), 1 chest 12 blocks away in a walled room whose door is on the far side; `!chests scan`, `!chests
  unreachable`, `!chests`; `!set homeChestWalk 0` + `!chests scan` (decision 0035 "Measured").
- `home-shulker`: the same home, every container filled with stone (truth:chestput), 30 stacks of cobblestone: 2 boxes
  filled and stored, 16 cobblestone kept, no box left in the world, the box chest's boxes hold 1728 and 176
  cobblestone and one stays empty.
- `home-boxing`: (a) a chest of 27 stacks of cobblestone + a chest of 3 empty boxes, 10 stacks carried,
  `throwawayMin 0`: `!unload` boxes 27 stacks there (box from the box chest), the chest holds 1 box (1728) + 10 stacks, the bot no
  cobblestone, memory and `!stock` (`cobblestone: 2368 in chest ... (1728 of them in boxes)`) agree with truth; (b) 2
  `bot_loot` boxes (one holding 27 stacks of sand), 20 stacks of sand, the sand chest with 17 stacks (10 free), 3
  spares: 2 box steps, all 64 stacks in the sand chest (2 boxes + 10 loose), both named boxes carried and empty, `kept
  2 bot_loot boxes`; (c) `!drop all` keeps the 2 named boxes, drops an unnamed one; (d) the stash step fills the named
  box (hotbar slot 2), not the unnamed one in slot 1; (e) a full chest, no spare: `left 192 cobblestone (no room; chest
  ... is full and no spare shulker box is known)`; (f) a named box holding 20 stacks of rotten flesh + 7 of sand, the
  inventory full of sand (1 slot free): re-packed, the box holds 27 stacks of sand, the flesh is dropped; (g) 4
  `bot_loot` boxes of 10 stacks of cobbled deepslate + 2 loose stacks, a chest with 5 stacks of it (room), 3 spares:
  one full box (27 x 64) filled and stored in the deepslate chest, the other 960 loose there, the spare chest holds 2,
  the 4 named boxes carried and empty, nothing on the ground; (h) a double chest (placed by the bot) with 30 loose
  stacks of cobblestone, 3 spares, the bot carrying none: `!unload` leaves 1 full box + 3 stacks there.
- `home-bring`: 4 chests by truth (A: 40 torches + 2 stacks of cobblestone, B 10 blocks from A: 30 torches + 1 stack,
  C: 8 iron ingots + 64 coal, D: a shulker box holding 2 diamonds, filled by truth as a block, broken and stored by the
  bot), a second connection 30 blocks east, `!chests scan` first: `!bring torch 64 to <player>` (64 carried, within 2
  blocks of the player, 6 left in memory and truth, `!stock torch`), 3 stacks of cobblestone, `!bring iron 20` (12
  short, 8 brought), `!bring diamond 2` (the box comes whole: it holds just the 2 diamonds), `!get coal 4` (the hint
  line, then `!get stop`), `!bring coal home` from 20 blocks away (within 2 blocks of home).
- `home-supply`: chest A with 640 loose dirt + a box of 1728 dirt, B with a box of 1728 sand, C empty: `!bring dirt
  1000` (the box whole, the loose dirt stays), `!bring sand 10` (taken out, the box back in B); `!build` with a carried
  box of cobblestone 14 blocks out of the home radius (the refill, the box off the footprint); `!unload` of a farm haul
  (the crop surplus goes, the reserve stays).
- `home-room` ([inventory.md](inventory.md)): inventories set slot by slot by truth (`setslot`, the fireworks box by
  `boxdrop`) under a held user process; the room chore away from home (the late-game and the early-game inventory),
  the place and click faults with 36 of 36, and the home chore's slot trigger at home with a chest of spares;
  `ROOM_RUNS` runs a case (default 5).
- `home-junk` (`HOME_JUNK=1`): the junk cases ([inventory.md](inventory.md) "Tests").

The timings of these runs are in the decisions: 0028, 0035, 0040, 0044 and 0052, each under "Measured".

### Truth commands (`packs/truth/src/home.ts`)

| Request | Answer |
|---|---|
| `chestput x y z typeId amount [stacks\|all]` | `{typeId, size, slots, free}`: `stacks` stacks of `amount` into the first free slots of the block's inventory |
| `namebox x y z slot\|boxes name` | `{typeId, named}`: the custom name (ItemStack.nameTag) of the item in that slot of the container, or of every shulker box in it; the item keeps its data (a box its contents) |
| `nameinv playerName slot\|boxes name` | the same in a player's inventory |
| `boxmix x y z typeId amount stacks [typeId amount stacks]...` | an undyed shulker box dropped as an item at x y z holding those stacks in that order (placed, filled a tick later, destroyed; like fly.ts `boxdrop` with mixed contents) |

The pack's loot table `truth/silk_book` (packs/truth/loot_tables/truth/silk_book.json, Track EV1) gives one enchanted
book with Silk Touch: `/loot insert x y z loot "truth/silk_book"` puts it into a container.
