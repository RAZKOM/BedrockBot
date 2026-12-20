# Wood: how it works

This guide covers wood gathering (`bot/src/skills/{tree,collect,container}`, `bot/src/tasks/gatherWood.ts`): the skill
facade and its serialisation, the tree model, felling with a temporary pillar, collecting drops, the chest's packets
and the GatherWood task. What to type and what the bot says is in the user guide, [../wood.md](../wood.md). The
decisions it rests on: [0006](../decisions/0006-wood-skills.md) (serialisation, re-path, predicted stack moves),
[0051](../decisions/0051-temporary-scaffold.md) (pillar-up and pickups that may dig and place) and
[0021](../decisions/0021-farm-mine-processes-ore-memory-forests.md) (remembered forests, the gather process). Digging
itself (break times, reach, `abort_break`) is in [../digging.md](../digging.md); movement in
[../movement.md](../movement.md) and [../pathfinding.md](../pathfinding.md). The measurements are in decision 0006.

## The API

```ts
const world = new World(conn);
const loop = new InputLoop(conn, { world: flatWorld() });
const hotbar = new Hotbar(conn, { inventory: world.inventory, runtimeId: () => world.self.runtimeId });
const containers = new Containers(conn, world.inventory);
const skills = new BotSkills({ loop, world, hotbar, containers, source: conn });
loop.start();
await conn.connect(target);

const tree = skills.treeAt({ x: 10, y: -58, z: 4 });           // from any log
const r = await skills.fellTree(tree!);                           // bottom up, re-paths when out of reach
const c = await skills.collect(8, 400, { origin: tree!.base });  // walk over the drops
const trees = skills.findTrees(48);                               // closest first
const o = await skills.open({ x: 0, y: -60, z: 0 });              // chest next to the bot
if (o.ok) {
  await skills.deposit(o.view, (i) => i.name.endsWith('_log'));
  await skills.closeContainer(o.view);
}
```

## Files

| File | What |
|---|---|
| `bot/src/skills/tree/tree.ts` | `detectTree`, `treesFrom`, `remainingLogs`, `logKind`, `isLog`, `isLeaves`, `looksBuilt` (pure, over a block lookup) |
| `bot/src/skills/tree/feller.ts` | `fellTree` (bottom-up felling with re-pathing and pillar-up), `standSpots`, `pillarSpots`, `planColumn` |
| `bot/src/skills/place/scaffold.ts` | `ScaffoldRecord` (cells placed as scaffold), `pillarStep`, `clearScaffold` (dig it again), `dropUnder` |
| `bot/src/skills/collect/collect.ts` | `collectItems` (walk over item entities, inventory-full detection, the `hard` walk that may dig and place) |
| `bot/src/skills/container/chest.ts` | `ChestSkill` (open / deposit / close), `clickBlockTransaction`, `maxStackOf` |
| `bot/src/world/containers.ts` | `Containers`: container_open / container_close, item_stack_request with prediction, item_stack_response |
| `bot/src/world/inventory.ts` | raw wire `ItemV4` per slot (`rawItem`), `setItem`, `removeWindow`, `freeSlots`, `room` |
| `bot/src/skills/index.ts` | `BotSkills`: the skills above behind one facade, serialised (next part); `attach()` for Hotbar / Containers |
| `bot/src/tasks/gatherWood.ts` | `GatherWoodTask` (state machine), `gatherTask` (CLI TaskDefinition), `useCachedForests` |
| `bot/src/tasks/process/gather.ts` | `GatherProcess` (`!gather` on the afk task) |
| `bot/src/chat/commands.ts` | `registerGatherCommands` (`!gather`) |
| `packs/truth/src/wood.ts`, `woodShapes.ts` | `truth:container`, `truth:tree`, `truth:find`; `treeShape` |

## Skill serialisation

Every public `BotSkills` call (`goto`, `dig`, `lookAt`, `collect`, `fellTree`, `open`, `deposit`, `closeContainer`)
first cancels the running one, synchronously (the navigator, the digger and the look controller all finish their
promise inside `cancel`), and then starts. So goto and dig never steer yaw/pitch at the same time. `collect` and
`fellTree` are compound: they call the navigator and the digger directly, one at a time, and check a cancel epoch
between steps; `cancel()` or any new public call ends them with `interrupted`. `status().running` names the skill that
runs. `dig()` returns the full `DigResult` (`DigOptions` / `DigResult` are exported from `skills/index.ts` and
`skills/types.ts`).

## Tree model

### Detection

From any log: flood fill over logs of the **same kind** (`oak_log` -> oak; stripped logs never count), 26-connected
(branches touching only by an edge or corner belong to the tree), at most 160 logs (a 2 x 2 trunk 30 high and its
branches; 96 before) and 8 blocks horizontally from the start log, and at most 8 columns in the lowest 3 layers (a log
wall is not a tree). It is a tree when at least 3 leaves are within 2 blocks of its logs and its lowest logs stand on
soil (dirt, grass, podzol, mud ...); a log column on planks or without leaves is refused (`minLeaves: 0`,
`requireSoil: false` relax that). Two trunks side by side are one tree; canopies that touch do not join trees.

### Not trees

`looksBuilt` (a log cabin next to leaves was once felled as a 57-log spruce): a bottom layer wider than 2 x 2, a layer
with more than 9 logs, mostly sideways logs, or a built block (planks, glass, stairs, slabs, fences, torches, lanterns
...), a stripped log or a door / chest touching a log; and no tree with a log inside `protectRadius` of home is ever
listed (`findTrees`).

A remembered forest (the log clusters of decision 0021) is no forest when a built block stands at its centre or at
least half of 4 or more loaded logs touch built blocks (also chests, barrels, furnaces, smokers): `builtForest` drops
it with `gather: forest at x y z (N logs) blacklisted: a building, not a forest: ...`. The walk to a forest goes to the
log nearest the cluster's mean (`forestAnchor`), never to the mean itself, which lay inside a log house on a live
world.

One rule for the walk and the felling (Track RF57, `tree.ts` `treeExcluded`, `fellableLogs`): `findTrees` drops a
whole tree when any of its logs is in the protected area (`inProtectedArea`), while the walk to a forest used to drop
only the logs in it, so on the Realm the walk went 114 blocks to a trunk just outside the base whose branch reached in,
and the felling then found no tree. The walk now keeps a cluster's log only when the felling would: a loaded log's
tree (`detectTree`) is kept or dropped whole by `treeExcluded`; a log that is not loaded is dropped when it is in the
area or within `TREE_REACH` (8) of it (a tree that may reach in); a log more than `TREE_SPAN` (16) from the area is kept
with no tree read. With a kind named, the walk's goals are the cluster's logs of that kind (`logCounts`) when it has
any loaded, so `!gather 16 birch` walks to a birch, not to the oak trunk nearest the cluster's mean.

### Felling order

By y, then by distance from the trunk axis (mean x/z of the lowest layer).

### Reach

The feller digs a log when it is within `DEFAULT_REACH` (5, eye to the closest point of the block) and the server's
corner limit ([../digging.md](../digging.md) "Reach"). Standing next to a trunk, the eye is at feet + 1.62 and the
highest log within reach is the one at feet + 6 (distance 4.40); feet + 7 (5.40) is out. So trees up to 7 logs are
felled from the ground.

### Beside the foot

Before the first log the feller walks to a cell beside the trunk's foot (`footSpots`), unless the body already stands
where the drops land. Every log's drop falls down the trunk column, which is empty below it since the logs go bottom
up, and lands at the bottom log's height; the server hands it to a body whose box grown by `PICKUP_SIDE` 1.3 sideways
(and 0.5 up and down) holds it, so from a cell beside the column each drop is picked up as it lands, as a player's is.
Felled from the farthest cell in reach (up to 4.75 blocks off), the drops lay at the foot for the collect after the
tree to walk to (the wood bench: about 4 s a tree in that collect before this, a walk and up to 10 ticks of waiting a
drop; 2.2 s after, docs/benchmarks.md "The fixes, before and after" point 4).

The cells: the 8 neighbours of each bottom trunk column (never a trunk column), with the feet at the bottom log's height
or 1 or 2 lower (a slope down from the trunk), standable (`NavGrid.stand`), the first log in reach (`checkReach`; a
blacklisted log is not counted, and a tree whose logs are all blacklisted gets no walk).
Scored `-2 x (bottom columns covered) - 3 x (remaining logs in reach) + 0.3 x the straight distance from the body + 0.5
x the height difference`; a 2 x 2 trunk has cells beside two of its columns. Only cells that cover more columns than
where the body stands are tried, at most `FOOT_TRIES` 2 walks, each the re-path's (`block` goal, `nearWay`, 600
ticks); when none ends there the fell goes on from where the body is, as before. `FellOptions.foot` false leaves the
walk out. Each walk counts as a re-path in the result.

A short tree's lowest leaves hang at head height in a ring 2 wide round its trunk (an oak of 4 logs), so no cell beside
its foot is standable or reached without digging 2 or 3 leaves: it is felled from outside the ring as before, and the
walk after the tree digs its way to the drops (2.5 to 4.4 s on the bench). Digging the head leaf of one cell beside the
trunk first was tried and dropped: the walk into it then ended `unreachable` every time (4 of 4 trees in one run, 3
such oaks and a spruce), the ring still closed.

At the end of a fell from the ground, a log drop that drifted off the trunk column and came to rest on the leaves
beside it (a spruce's leaves reach the trunk) gets the leaf under it dug, at most 6, in reach, never in the protected
area, as on the pillar (`dropStuckLogs`), and the fell waits 10 ticks for it to fall. Before this the walk after the
tree built a pillar of throwaway blocks to such a drop and dug it again (about 8 s on the bench).

### Re-path

When the next log is out of reach: every standable cell (NavGrid.stand) within 4 blocks horizontally and 6 below / 1
above the log from which it is in reach (reach - 0.25 margin) is scored by `-3 x (remaining logs in reach) + distance
to the trunk + 0.3 x distance to the bot + 0.5 x height difference`; the bot walks to the best (up to 4 tries). A log no
cell reaches is skipped and reported in `left` (`{ ok: false, reason: 'logs_left' }`), unless a pillar reaches it
("Pillar-up"). Without throwaway blocks a log no stand cell reaches is skipped (unit test: a 9-high trunk ends with 7
broken, 2 left, and the log line says `no throwaway blocks for a pillar`).

**Shut in** (Track RF58, `FELL_SHUT_WALKS` 2, `FellResult.shut`): a walk whose start is shut in says so
(`SkillResult.shut`, the places the body can stand: [pathfinding.md](pathfinding.md) "A start shut in"). Two such
walks in a row (beside the foot or to a stand cell) end both loops, and with no stand reached the fell ends
`shut_in` before any pillar (a pillar is no way out of a pocket: its walk would start there too). The gather ends at
once (`I am shut in at x y z: no way out without digging`). On the Realm a gather from a 1 x 1 pocket in the base tried
the same oak 82 times in 226 s: every fell ended `hostile_near` or `logs_left`, neither counted against the tree.

**Only logs are dug** besides the pillar's way: `fellTree` refuses any other block unless `allowDig(name)` says yes
(`--allow-dig`). Leaves are dug only where they are in the pillar's column (the head room of the next jump) and under
a log drop resting on them ("Beside the foot"); its own scaffold blocks only when it digs them down.

Test trees (`packs/truth/src/woodShapes.ts`, placed by `truth:tree`): a log column 4..6 high, leaves radius 2 without
corners at top - 1 and top, a plus shape at top + 1 and top + 2. The lowest leaves are at y + h - 2, so the cells next
to the trunk are free up to y + 1 and the drops are reachable.

## Pillar-up

The owner asked why the bot does not build temporary pillars while gathering and break them afterwards: with wood it
got stuck on tall trees and left floating tree parts behind (decision 0051). When no stand cell reaches the next log
and the bot carries scaffold blocks, the feller builds a temporary pillar. Scaffold blocks are the throwaway kinds
carried (`DEFAULT_THROWAWAY`: cobblestone, dirt, cobbled deepslate, netherrack, stone ...) that the hotbar's tools or
the hand **harvest**, fastest to dig first (`BotSkills.scaffoldItems`): without a pickaxe dirt, never cobblestone (dug
by hand: 200 ticks a block, and no drop). No harvestable kind carried: no pillar at all.

1. **Column** (`pillarSpots`): every column within 2 blocks of the log (the trunk column itself once its lower logs are
   gone). Its foot is the first cell under the log's height that is not passable (air, leaves and the tree's own logs
   are passable) and must be standable with the feet and head cells free. `planColumn` finds the lowest top feet height
   from which the log is in reach (reach 4.75 less 0.35 for the sneaking eye, and the server corner limit) and checks
   every cell from the foot to 2 above the top (the jump's head room): passable, none inside the protected area. Score:
   blocks + 0.5 x leaves - 2 x logs reachable from the top + 0.1 x walk. At most `maxScaffold` (40) blocks and
   `scaffoldBudget()`: the scaffold kinds carried; the keeper's reserve (`throwawayMin`, 16) is lent only while no
   scaffold block was ever left behind (`ScaffoldRecord.lost`); after one was, the pillar never dips into it.
2. **Climb**: no pillar is started or grown with a hostile mob within 12 blocks (`hostile_near`). Walk to the foot
   (`goto block`, no digging), then per block: dig the head room (2 and 3 above the feet: leaves, or a log of the tree,
   which counts as felled), `PlaceSkill.place(feet cell)` (jump, place under the feet, land), record the cell
   (`ScaffoldRecord`, with the block placed), hold sneak. A click the server confirms late (the placer's 20-tick
   timeout under lag, or an interrupted click) is re-checked for 40 ticks and recorded when the block shows up
   (`recordPlaced`): the dig-down never meets an unrecorded block in mid-air.
3. **Fell from the pillar**, sneaking (knockback or a correction does not push it off the 1 x 1 top): the loop digs
   every log in reach; when the next log is above, the pillar grows in the same column (2 tries per log); when it is
   not reachable from this column the bot comes down first and the loop starts over from the ground. It never walks off
   the pillar. A hostile within 12 blocks: it comes down at once and the fell ends with `hostile_near` (gather does not
   count that against the tree). It stops on the last block (1 above the ground, a harmless fall): a mob hitting it at
   the foot spoils every dig there (e2e: 3 timeouts in a row from the knockback), so that block stays pending until the
   next fell, a cancel or a goto without a hostile near digs it. Dirt that grass grew over still counts as its own
   (`sameScaffold`). A dig spoiled by a hit is tried again (3 times) before a block is given up. Once a pillar was
   needed, the whole fell is capped at 1200 + 60 x logs ticks (`maxTicks`, `time_cap`; it comes down first).
4. **Come down** (`clearScaffold`, also at the end). First, a log drop that bounced onto the canopy (resting on leaves,
   out of reach of any later walk) gets the leaf under it dug from the pillar so it falls (at most 6 leaves; e2e: 1 of
   20 spruce logs stayed on the leaves for 90 s before this). Then, standing on a recorded cell, sneaking, dig the block
   under the feet and drop one block (no fall damage), down to the ground. The drop of each block falls with the bot
   and is picked up on the way. Only recorded cells that still hold the block placed there are dug; a recorded cell
   holding anything else is never touched.

### The pending scaffold outlives the job

The record is `BotSkills.scaffold`, not the fell's. A fell that something else takes over on top of its pillar (the
guard, `!stop`, `!come`, eating, night, a death pause) leaves its cells there, and:

- a cancel, and any new skill but the feller (goto, collect, ...), starts the dig-down at once (`descendFirst`); a goto
  or collect waits for it, then walks. A newer call does not stop the dig-down (stopAll leaves its digger alone), so a
  guard chasing a mob first comes down, sneaking, block by block, instead of fighting from a 12-high 1 x 1 column. The
  waiting goto counts as `nav.busy` (a `Navigator.queue` slot), so `if (nav.busy) cancel()` callers (follow,
  GotoProcess, pve, night) take it back: a cancel drops it and no stale walk runs after the dig-down; `status().busy`
  covers the dig-down. The dig-down first waits for a placement still settling (a pillar jump in the air, a late
  confirmation, a compound skill that places). Combat on scaffold (`skills.onScaffold()`) strikes but never steps,
  sneaking; flee's panic run comes down first instead of sprinting off the top;
- the next fell digs any pending scaffold first; a column the bot is no longer on (it fell off, died and respawned) is
  walked onto when it can be, else the bot pillars up beside it with harvestable blocks and strips the old column from
  the top down on the way down.

### The protected area

Nothing is placed and no leaves are dug within `protectRadius` of home (the navigator's break rules' distance test,
`BotSkills.inProtectedArea`). A log only a pillar would reach there is skipped with
`no pillar: inside the protected area (no scaffold in the base)` in the log; logs the ground reaches are felled as before. `FellResult` adds `pillars`,
`scaffoldPlaced`, `scaffoldRemoved`, `scaffoldLeft` (with why), `leavesDug`.

### Temporary scaffold in general

`skills/place/scaffold.ts`. `ScaffoldRecord` holds the cells placed only to reach something; `clearScaffold` digs them:
down the column the bot stands on, stripping every other recorded column in reach from its top down to the feet level
on the way (a dig-down that would make the bot fall more than 3 blocks is refused: that block stays); else it walks
onto the top of a column (no digging or placing on the way) and digs it down; else it digs the topmost cell of a column
from the side, only while standing on natural ground (not scaffold) no higher than that cell; else it pillars up beside
the column (once) and strips it on the way down. Anything else stays and is logged as `scaffold: leaving x,y,z (...)`,
and counts in `lost`. A dig interrupted by another skill is tried again (only dispose or death stop the dig-down). The
cell under the feet is never given up: failed digs (hits, corrections) back off 1 s every 3 tries, and after 6 the
column stays pending (`pending: ...` in the result, not `lost`) for the next dig-down; a dig-down that would make the
bot fall more than 3 blocks also keeps the column pending. With a hostile near (checked on every pass) the dig-down
stops 1 block above the ground. The navigator's place hook records a cell only if it was free before the click. Worn
tools (the Digger's `toolOk`) do not count when choosing harvestable scaffold kinds.

Collect's second approach to an item goes onto the item's floor only (`near`): the first one's `getToBlock` member can
already be met where the bot stands, beside the cell but outside the server's pickup box for an item lying at a cell
corner (seen twice in the wood-fell e2e: two gotos of 0 blocks, then a log given up).

### Pickups that may dig and place

`collect` with `hard`. An item the plain walk reports `unreachable` (a drop on a ledge, in a hole, caught on leaves) may
get a walk (`BotSkills.scaffoldGoto`) onto the item's own floor (`near`, not the plain walk's `getToBlock` beside and 2
below it, which once ended on a 2-block pillar out of pickup reach of an item at a cell corner) with `allowBreak` and
`allowPlace`, under the navigator's rules (protected area, built blocks, `digPenalty`). On such a walk the navigator
digs **natural terrain only** (`isNaturalTerrain`: stone kinds, dirt, sand, gravel, ores, leaves, snow ...; never logs,
cobblestone, planks, glass, obsidian, ice, sandstone, paths, amethyst, glazed terracotta or anything built: the dig
action refuses and the planner routes around), and places only harvestable scaffold kinds. Bounds: `hardBlocks` (8)
blocks dug + placed (`block_budget` beyond); per walk min(`hardTicks` 300, max(120, the collect's timeout)) ticks; per
collect call at most `hardWalks` (2) walks within about the caller's own timeout; one walk per item actor across
collects (the sweeps run before every target). Only the job's main items get one: logs for wood (gather's collect and
sweep), the ore drops for the miner, food for the hunter; never saplings, sticks, apples or seeds (`isMinorDrop`). The
blocks the walk placed (also those confirmed late: the walk waits for the re-checks) go into `BotSkills.scaffold` and
are dug again after the pickup. `CollectResult` adds `hardWalks`, `scaffoldPlaced`, `scaffoldLeft`.

## Collect

`collect(radius, timeoutTicks, { origin, filter, near, attemptsPerItem })`: repeatedly picks the nearest item entity
(EntityTracker, `minecraft:item`) within `radius` of the origin (Track RF35: on the level, and at most `radius` above or
below: a cylinder, `inCollectRange`; drops on a pit floor 7 down and 4 off lay at 8.1 in a ball and were left by `r=8`) that fits into the inventory
(`Inventory.room(name, maxStack)`), walks to it with `goto({ type: 'near', p, r: 0.8 })` and waits up to 10 ticks for the server's
`take_item_entity`. Items that were not picked up after 2 approaches are skipped. An item no way reaches (the walk ends
`unreachable` or `blacklisted`, and no walk that may dig is due) is given up at the first answer: a second approach
was the same search on the same ground 10 ticks later (`unreachable` again in every case of the wood bench; the second
search and a wait of 10 ticks after each, 1.4 to 1.5 s more an item). A caller that keeps `missed` (a map runtime id
-> where the item lay, `CollectOptions.missed`) gets each item it gave up on recorded there, and its later calls skip an item still lying where it was (within `MISSED_MOVE` 0.5
on every axis); one that moved (the leaves under it decayed and it fell) is walked to again. The gather keeps one map
for its run, used by its sweeps (`sweepItems` counts no such item, so a sweep with nothing else near makes no call) and
by its collect after each tree; other callers keep none and try again in each call, as before. The map drops items no
longer in the world once it holds more than `MISSED_KEEP` 256. Two timing rules came from failed e2e runs:

- **Grace period** (`graceTicks`, 10): the drop of the block broken last arrives as `add_item_entity` a moment after
  the `update_block` that ends `dig()`. A `collect` started right after felling saw no item and returned at once; the
  bot walked off and one log stayed at the trunk (2 of the first 2 full-suite runs: 23 of 24 logs). `collect` reports
  "nothing to collect" only after 10 ticks.
- **Falling drops** (`settleMs` 250, `maxSettleTicks` 60): an item whose position changed within the last 250 ms is
  still falling (from a log higher up); planning a path to its mid-air position fails as unreachable, so collect waits
  for it to land.

Result: `{ ok, reason?, gained (inventory delta by name), pickedUp, skipped, ticks, corrections }`; `reason` is
`inventory_full` when only items that do not fit are left, `timeout`, or `interrupted`.

**No fall into a pit** (Track RF34, skills/collect/wayback.ts). The navigator plans falls of a few blocks down, so
a walk to a drop may take a fall the walk cannot climb back: the guard's pickup after a fight (`collect r=8`) dropped
6.9 blocks into the pit a clear had just left (its stair dug) for 2 of the stair's blocks, and the bot sat on the pit's
floor. Before the walk to a drop lying WAY_BACK_DROP (2) or more under the feet, the walk back is proved (build/sim.ts
`walkReach` from the drop's cell to the feet or a cell beside them, within WAY_BACK_BOX 16 round both: an
over-estimate of what the goto can do, so a set back proves no walk); a drop with no walk back is given up and left
where it lies (`collect: cobblestone at x y z not walked to (a fall of 7 into a place no walk climbs out of): left
where it lies`). Places a job knows are out of every walk are marked (`BotSkills.offWalks`, OffWalks: a clear's pit
once the last step of its stair is dug, RunnerDeps `outOfWalks`) and skipped without the proof, from outside them only,
for OFF_WALKS_MS (an hour). The mend's orb walk asks the same (`noWayBack`).

Logs broken next to the bot are picked up without walking (the server hands a drop to a player within about 1.3
blocks, about 10 ticks after `add_item_entity`); logs from higher up fall down the empty trunk column and are picked up
the same way, so `collect` after a tree felled from beside its foot ("Beside the foot") usually walks only for drops
that bounced away and for saplings from leaf decay. Picked-up items arrive as `inventory_slot` / `inventory_content` /
clientbound `inventory_transaction` for window 0; `truth:inv` agreed with the model in every run.

## Packet shapes of a chest

These work on BDS 1.26.60.6. Open (client -> server), `inventory_transaction`:

```js
{ transaction: { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [],
  transaction_data: { action_type: 'click_block', trigger_type: 'player_input',
    block_position: { x, y, z }, face,                       // the face seen from the eye (faceToward)
    hotbar_slot: selected, hand: 'main_hand',
    held_item: <the held slot's ItemV4 exactly as the server sent it, or the empty item>,
    player_pos: <eye position, feet + 1.62>,
    click_pos: <centre of that face, block-relative, e.g. {x:0, y:0.5, z:0.5} for west>,
    block_runtime_id: <the chest's network runtime id from the chunk store>,
    client_prediction: 'success', client_cooldown_state: 'off' } } }
```

The bot looks at the chest first (2 ticks) and must be within about 4.5 blocks (eye to the closest point; the server
rejects far clicks silently). bedrock-protocol writes one extra byte after `legacy_request_id` for the optional
`legacy_transactions`; the server's own clientbound `inventory_transaction` carries that byte too (fixtures), so the
shape is symmetric and correct.

Server answers (about 200 ms after the click, including the 2 look ticks):

```js
container_open   { window_id: 2, window_type: 'container', coordinates: { x, y, z }, runtime_entity_id: -1n }
inventory_content { window_id: 2, input: [27 x ItemV4], container: {...}, storage_item: {...} }   // sent twice
```

Move a stack (client -> server), `item_stack_request`, one request per move, awaited one by one:

```js
{ requests: [{ request_id: -1,                // negative odd, counting down: -1, -3, -5 ...
  actions: [{ type_id: 'place', legacy_type_id: 1, count: 10,
    source:      { slot_type: { container_id: 'hotbar' }, slot: 0, stack_id: 1 },      // 'inventory' for slots 9..35
    destination: { slot_type: { container_id: 'container' }, slot: 0, stack_id: 0 } }],  // 0 = empty slot, else its stack id
  custom_names: [], cause: 'chat_public' }] }
```

`legacy_type_id` must be set (the serializer writes an `undefined` u8 otherwise and BDS drops the request: no response,
the first probe timed out). Stack ids are the server's stack network ids (`stack_id` of the ItemV4 in inventory_content
/ inventory_slot / inventory_transaction).

Answer, `item_stack_response`:

```js
{ responses: [{ status: 'ok', request_id: -1, containers: [
  { slot_type: { container_id: 'hotbar' },    slots: [{ slot: 0, hotbar_slot: 0, count: 0, custom_name: '', filtered_custom_name: '', durability_correction: 0 }] },
  { slot_type: { container_id: 'container' }, slots: [{ slot: 0, hotbar_slot: 0, count: 10, item_stack_id: 6, ... }] } ] }] }
```

followed by an `inventory_slot` for the chest window. The model applies the move at once (prediction), then takes
counts and new stack ids from the response; on `status: 'error'` or no answer within 3 s it rolls the prediction back.
Partial stacks of the same item are filled first (stack size from minecraft-data), then empty slots; `container_full`
when neither is left.

Close: client `container_close { window_id: 2, window_type: 'container', server: false }`; the server answers
`container_close { window_id: 2, window_type: 'none', server: false }`.

## GatherWood

State machine (`GatherWoodTask.state`): `find` -> `fell` -> `collect` -> (`to_chest` -> `deposit`) -> `find` ... ->
`done` | `failed` | `stopped`; `waiting` while the bot cannot act (not spawned, loop not ready, dead) and `dead` while
paused by a death.

- **find**: `findTrees(searchRadius, origin = chest)` (World.find over the `log` class index, then `detectTree` per
  candidate), nearest to the bot first; a tree that failed twice is skipped. With no tree within the radius it walks to
  a remembered or far forest (`useCachedForests`, decision 0021: the log clusters within `forestRadius` 256, at most
  `maxForestWalks` 8 walks; a forest that yields no tree is blacklisted). 5 rounds without any tree (100 ticks apart)
  -> `failed` (`no trees within 48 blocks`).
- **fell** (walks to the tree itself, beside its foot first; every tree that lost a log counts once, also one cut short by
  a fight or a death and finished later: `treesFelled` keeps the trunk columns counted), then **collect** (radius 8 around the base, 300 ticks).
  The sweep before each target and the collect after each tree share one `missed` map a run ("Collect"): a sapling or
  stick on the leaves that no walk reaches is searched for once, not again before each tree.
- **deposit** when the logs carried reach what is still missing, or when fewer than 2 inventory slots are free: goto
  `near` the chest (r 2), open, deposit every `*_log` stack, close. Logs of any kind count; saplings, apples and sticks
  are picked up but never counted or deposited. `!get log` says so (`getting 20 logs: gathering wood (any log kind
  counts)`). **A kind named** (Track RF11: `!get oak_log`, `!gather 20 more oak`, `GatherOptions.kind`) counts that
  kind only (`logCounts`, `logsIn`, `logsHeld`, the deposit), fells only its trees (the tree list is filtered by
  `Tree.kind`) and walks only to forests holding a loaded log of it (`forestHasKind`: one of the cluster's first 32
  logs, or some not loaded); with none near it says so (`no oak trees within 48 blocks (only oak logs count; !get log
  takes any kind)`). Before, `!get oak_log` felled any tree and counted every kind, so 20 birch logs ended the job.
- **a forest's logs** (Track RF58, tree.ts `trunkGrounded`, `groundedLogs`, `TRUNK_DEPTH` 32): a loaded log counts
  for a forest only when its column goes down through logs to ground (dirt, stone, any block that is not a log, leaves,
  air, a plant or a liquid) within 32; a log over leaves or air is a branch. A cluster with none is blacklisted (`no
  trunk down to the ground (branch logs only)`); otherwise the walk aims at the grounded logs, the centre their mean.
  A log not loaded says nothing and is kept. A fell ending `hostile_near` with no log broken counts for the tree
  (`HOSTILE_TREE_TRIES` 3, then the tree is given up as at `treeAttempts`).
- **the count** (`gathered()`): the logs held (`logsHeld`: loose stacks and the logs inside carried shulker boxes,
  read from the box's wire NBT) plus what went into a chest or home, less what was carried at the start. Logs the
  stash step boxes stay held; logs it puts into the stash chest leave the inventory and are added to the stored count,
  so the count never goes back (Track RF8; before, 31 logs boxed by the stash step took a gather from 31 to 0 of 64).
- **death**: tasks/respawn.ts presses respawn; on its `death` event the task pauses (skills cancelled), its
  after-respawn hook waits for the chunks and resumes from `find`. Items dropped at the death are not fetched back
  explicitly (collect may pick them up later if they lie near a tree). The respawn point must be near the forest
  (`/spawnpoint`), otherwise there are no trees within the search radius and the task fails after 5 rounds.

On the afk task `!gather` runs this as a `GatherProcess` (user priority; it survives a death, paused while dead): the
end line is `gather done: 16/16 logs` or `gather failed: 3/16 logs (reason)`.

## Tests

| Test | What |
|---|---|
| `bot/test/unit/skills/tree.test.ts` | detection from every log, branches, touching trees, kinds, refusals (bare column, not on soil, too big), order, `treesFrom` |
| `bot/test/unit/skills/tree-feller.test.ts` | closed loop (FakeConnection + InputLoop + BotSkills + a stand-in server that breaks a block 3 ticks after start_break): bottom-up order, re-path, 9-high trunk leaves 2, cancel, a new skill cancels the running one, `standSpots` |
| `bot/test/unit/skills/collect.test.ts` | nearest first, inventory full, partial stacks, unreachable, never picked up, filter, cancel, timeout |
| `bot/test/unit/skills/tree-pillar.test.ts` | pillar-up on fakes: a 20-high spruce and a 2 x 2 jungle 25 high felled, every scaffold block dug again, only its own blocks dug, falls of 1; no throwaway blocks = as before; protected area; `planColumn` / `pillarSpots`; `clearScaffold` (a replaced block left alone, a drop of 5 refused, a column walked onto from a ledge); collect's `hard` walk; a fell cancelled 10 up leaves its cells pending in the shared record and the next fell digs them down first; a pillar the bot is not on is climbed beside and stripped top down; a late-confirmed placement is recorded; scaffold kinds only harvestable, the reserve lent only until a block was lost; hostile near: no pillar, comes down sneaking; a fall of 4 refused, 3 allowed; minor drops and the sweep's hard filter; at most 2 hard walks per collect; natural terrain only; log walls and logs touching built blocks |
| `bot/test/unit/skills/container.test.ts` | window tracking, the exact request shape, prediction / reconciliation / rollback / timeout, serialisation round trip with the 1.26.60 protocol, `ChestSkill` open / deposit / close / container_full / refusals |
| `bot/test/unit/skills/gather.test.ts` | state machine with fake skills: one trip, inventory full, failing trees, no chest, death pause/resume, stop/waiting; `!gather` parsing |
| `packs/truth/test/unit/wood-shapes.test.ts` | `treeShape` |
| `bot/test/e2e/wood-fell.test.ts` | felling and collecting on `fell-forest` (5 oak trees) |
| `bot/test/e2e/wood-chest.test.ts` | the chest on `chest-room` |
| `bot/test/e2e/wood-gather.test.ts` | the gather task from the CLI on `gather-forest` (24 trees, about 120 logs) |
| `bot/test/e2e/wood-death.test.ts` | the CLI bot is killed while carrying logs and still delivers 15 logs |
| `bot/test/e2e/wood-pillar.test.ts` | pillar-up: a 20-high spruce and a 2 x 2 jungle 22 high felled with no log and no cobblestone left, back on the ground, no damage; a log on a 4-high ledge picked up with the `hard` walk and its scaffold dug again; a husk summoned while the bot is 10 up: it comes down, the pillar is gone, a second fell finishes the tree; a goto taking over the fell 8 up: dug down first, then walked, no damage |

### Running the suites

```sh
node scripts/bds.mjs --profile wood up      # docker compose -f docker/compose.wood.yml up -d, wait for "Server started."
node scripts/bds.mjs --profile wood pack    # deploy the truth pack into docker/data/wood, restart
cd bot
BDS_E2E=1 pnpm exec vitest run --project e2e wood          # all wood-* e2e files (about 10 min)
BDS_E2E=1 WOOD_GATHER_TARGET=16 pnpm exec vitest run --project e2e wood-gather   # a short gather run
```

Env: `WOOD_BDS_HOST`, `WOOD_BDS_PORT` (19150), `WOOD_BDS_CONTAINER` (`bds-wood`), `WOOD_VERBOSE=1` (skill logs and the
CLI's log), `WOOD_GATHER_TARGET` (default 64); version and transport from `bot/test/e2e/env.ts`. Every run builds its
layouts in its own random 128-block cell from x, z = 2048 (`WoodArea`) and uses run-unique truth ids (`DigTruth`), so
concurrent runs do not collide.
