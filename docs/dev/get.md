# `!get`: how it works

`!get` is the one front door for work: the catalog maps an item word to a strategy (gather, mine, hunt, farm) and the
command that runs it, an item a recipe makes starts the obtain job, and the stash step makes room when a job's
inventory fills. The user side is [../get.md](../get.md). Decisions:
[0025](../decisions/0025-get-front-door-and-stash.md) (the front door and the stash step),
[0040](../decisions/0040-bring.md) (`!get` stays the maker, `!bring` the fetcher),
[0052](../decisions/0052-shulker-aware-jobs.md) (`!get` stays chest-free; since 0040's Track RF42 addendum `!get`
takes one item from home first), [0044](../decisions/0044-boxing.md)
(packing priority in the stash step); the obtain job is decisions 0098, 0099, 0100, 0101, 0104, 0111, 0112 and 0117
(docs/early-game.md).

## Files

| Path | What |
|---|---|
| `bot/src/skills/items/catalog.ts` | the catalog: item words -> strategy, item, target block / crop / mob, default count, the command it runs |
| `bot/src/chat/commands-get.ts` | `!get`, `GetController` (dispatch, `!get stop`, `!get status`, the farm round check; Track BK1: the stock step for a bow and arrows, `GetStock`; Track RF42: `runHome`, `stockItemOf`, `homeGearCounts`, `GET_HOME_NEAR`), builds and registers the `Stash` |
| `bot/src/skills/container/stash.ts` | `Stash` (the step), `boxSpots`, `withSlotType`, `setStash` / `stashFor`, `STASH_JUNK`, `lidOpen` |
| `bot/src/tasks/process/mine.ts` | `MineProcess.tick()`: the stash step while mining |
| `bot/src/tasks/process/food.ts` | `FoodJob.run`: the stash step before a hunt |
| `bot/src/tasks/gatherWood.ts` | `GatherWoodTask.stash` and the call where the inventory is full |
| `bot/src/tasks/process/stashStep.ts` | the stash step and the trip home shared by the long jobs |
| `bot/src/config/settings.ts` | `stashChest` (text: `x y z` / `none`), `stashShulker` (on), `getSuggestsBring` (on), `mineSeenOnly` (off) |
| `packs/truth/src/get.ts` | `truth:stuff`, `truth:getinv`, `truth:boxitems` |
| `docker/compose.get.yml` | `bds-get`, udp/19194, flat, peaceful |

## Dispatch

`!get` replies first, then runs the command as a copy of the owner's line through the chat's own handler (like a `!do`
plan step), so `!stop`, `!pause`, `!status` and the command's own replies work as for the command typed by hand. The
old commands (`!gather`, `!mine`, `!food`, `!farm`) stay. Counts above the command's own maximum are cut to it (2304
logs, 9216 blocks, 64 food) and the reply says so.

**n more, on every route** (Track RF4, decision 0025 addendum). Each route counts what it gets from its start: the mine
the blocks it mines, the hunt the food items gained, the farm the crops harvested. The gather alone counted the logs
carried (`!gather N` with no chest ends once N are carried, docs/wood.md), so `!get oak_log 32` with 34 logs carried
ended at once (`gather done: 34/32 logs`, nothing gathered). The catalog now runs `!gather N more`
(`GatherOptions.more`: `stats.startCarried` is taken off; `GatherWoodTask.gathered()`), whose start line says `gathering
32 logs more than the 34 I carry` and whose end line `gather done: 32/32 logs gathered, 66 carried`. The obtain job (an
item a recipe makes, a smelt) takes the item carried at the start onto the count it is given (`ObtainController.targetsFor`
with `carried`: `!get iron_ingot 8` with 3 carried plans 11, said `8 more iron_ingot (11 in all)`); with no count one
carried is enough, and a kit counts what is carried. The build's `!get` steps ask for what it lacks, so they meant n more
all along. A mine for another item than its block ends naming the item asked for (`asked`, `MineProcess.askedFor`,
`mineLabel`: `!get cobblestone 64` ends `mine cobblestone: 64/64 done`, not `mine stone`); flint and snow keep the block
(they count blocks dug).

Defaults: 16 logs, 8 ore or blocks, 6 food, one round of a field. Plain blocks are mined like ores: with `mineSeenOnly`
off (the default) the nearest one the bot knows, tunnelling to it under the mining safety rules (docs/mining.md). The
farm round check (`!get wheat`) is unit-tested on fakes; there is no e2e for it.

`!get` itself never opens a container (the stash step only deposits; unit test `test/unit/chat/ux.test.ts` "!get
takes from chests only through the stock step"): what it takes from home goes through the task's Supply
(`GetStock`, wired by chat/commands-home.ts), the bow's kit ("A bow and arrows from the stock") and one item near home
("One item from the chests at home"). Where that step does not take (far from home, a kind a build keeps), with
`getSuggestsBring` on and the chests at home holding at least n (the memory, box contents too), the first line names
`!bring` (`BringController.hint`) and the job runs.

### One item from the chests at home

Track RF42 (Realm check 40, decision 0040 addendum). `!get diamond_pickaxe 1` and `!get iron_leggings 1` went to the
obtain job's `first !gather 1` (the second felled a birch, then `!mine iron_ore 7` dug) with plain iron leggings put in a
chest at home minutes before (the diamond pickaxes there were enchanted): the
obtain job plans from the inventory alone and `!get` took from no chest but for the bow's kit. Now `runHome` runs after
the bow's step and the ender chest's, before the smelt, lava and catalog routes, for one item `!get` names
(`stockItemOf`: the catalog's item for a gathered, mined, hunted or farmed kind, `!get iron` being raw iron; not `logs`,
`food` or a farm's round with no count; else the name, `white_bed` being `bed`). The count is the route's: a catalog
kind's default (16 logs, 8 blocks, 6 food) or the count, n more; a made item with no count wants one carried, the worn
pieces counted (`GetStock.have().worn`). The source (`GetStock.have`, chat/commands-home.ts) counts nothing farther than
`GET_HOME_NEAR` 64 blocks across from home or of a kind a build keeps (`buildKeepsOf`, `buildStockOf`: the build's own
`get` steps make them, as before); of gear (durability or armour) only the plain pieces lying loose
(`homeGearCounts`: the record's count less `ChestRecord.enchanted`), taken by `Supply.ensure` with `boxes: false` and a
`pick` that accepts no enchantment, ranks the most uses left first, walks to the chests that hold a plain one and
skips the others, `looseOnly`; any other item as `!bring` takes it (the carried boxes, then the home route; far from
home the carried boxes only, `home` off). With none
to take and enchanted pieces there, the reply says so (`get diamond_pickaxe: the 2 at home are enchanted (!bring
diamond_pickaxe takes one); I get a plain one`) and the route makes a plain one. What the take did not give goes to the
route with the count left, once (`noStock`), under the name typed.

Track RF44 (Realm check 41): the obtain job's ingredients come from home too. Before the job's first step that gets a
raw material (gather, mine, hunt, shear, smelt: `RAW_STEPS`), once a job (`ObtainJob.homeTried`), `homeIngredients`
(skills/items/obtain.ts, pure) plans the chain with the loose stock at home counted as carried (`ChainOptions.extra`;
the targets themselves never: they are the stock step's) and of each item takes what the plan uses beyond the carried
pool; `ObtainHost.fromHome` takes them one item at a time through `GetStock.take` (the stock step's rules) and the job
plans again, its note `took 8 oak_planks from the chests at home`. The stock is `GetStock.homeLoose` (`homeLooseCounts`:
the loose contents of the source records, no shulker box, no kind a build keeps, gear only plain), empty farther than
`GET_HOME_NEAR` from home. A smelt's input is not taken (the chain plans crafts; raw iron at home is still mined). The
start line names the boxed stock apart (`homeThere`, `Availability.homeBoxed`: `(242 there, 5 192 more in boxes)`):
before, `(5434 there)` counted 5 192 ingots inside shulker boxes.

Track RF45 (Realm check 42): the start line plans with that take (`ObtainController.firstText`). When the first step
is a raw one (`RAW_STEPS`) and `fromHome` is set, `homeIngredients` over the carried slots gives what home gives, and
the next step of the plan with those items added to the slots (`slotsWith`, stacks of 64 in free slots) follows:
`getting bowl: first 3 birch_planks from the chests at home, then !craft bowl 1`. Before, the line named the plan
without home (`first !gather 1`), and the job then took planks from home and never gathered. With nothing at home the
line is `first !<command>` as before.

### Several ores in one trip

`!get <item> n <item> n ...` (count after or before each item, `and` and commas ignored) where every item is mined
(ores and plain blocks of the catalog) becomes one `!mine <block> n <block> n ...`: one job, one trip. Its candidates
are the kinds still below their quota, nearest first across kinds from wherever the bot stands (not kind by kind); a
kind drops out when its quota is met; the job ends when every quota is met or nothing is left. `ores n` is every ore
kind with one quota of n. A wood, food or crop item among several is refused; one item keeps the single form. The NL
plan step `get` takes `more: [{item, count}]`. Measured in docs/dev/mining.md "Mining v3".

### A bow and arrows from the stock

Track BK1 (decision 0172 addendum): `!get bow` and `!get arrow` (`GET_STOCK_ITEMS`) ask the task's Supply first
(`GetStock`, wired by chat/commands-home.ts): with any in a carried box or the home chests (the chest memory) and fewer
carried than asked (a count is that many more; none: one bow, or up to `GET_ARROWS_DEFAULT` 64 arrows in all), a user
process (`WorkProcess` `get`) runs `Supply.ensure` (the carried boxes, then the home route; a bow by the bow choice's
ranking, `bowPick`; Track BK2, `stockBows`: with bows at home, first one that is not worn from the home chests alone,
every chest asked, then the boxes and the chests by the ranking, and the reply names home first: RC20's take gave a
Power II bow with 15 uses, the first chest's best, over about 49 plain ones with 200 to 380; Track RF21: the chest with
the best bow first, by the chest memory's `ChestRecord.bow`, not the nearest), and what the stock lacks
goes to the obtain job after (`... ; 24 more to make`). With nothing
stored, or enough carried, the obtain job answers as before. It is the narrowest chest source `!get` could have: the
bow's kit is stored far more often than made (a bow needs string, which the bot does not get by itself), and every
other item stays `!bring`'s.

### The obtain job

An item the catalog does not know but a recipe makes, and `!get kit`, start an obtain job: it runs `!gather`, `!mine`,
`!kill sheep`, `!food`, `!smelt` and `!craft` one after the other as the owner, re-planning from the inventory after
each; what has no way is refused with the reason. The rules live in docs/early-game.md; the numbers `!get` shows:

- smelted items (`iron_ingot`, `gold_ingot`, `copper_ingot`, `glass`) are the job's, not the catalog's; a furnace is
  set down where the cooker looks (decision 0099);
- `!get bed` ends with `!bed`; a `!kill` step that finds none within 32 walks to the nearest flock the food hunt
  remembers (`goto x y z` in the step list, two at most) and hunts again (decision 0100); with no remembered flock
  left it searches once a job: legs 96 out along the axes, 32 at a time, at most 300 s, then walks to the first mob of
  the kind seen (decision 0112);
- the job plans without the tools past `toolWearLimit`; a mine step whose pickaxe reaches the limit ends there and the
  rest is mined with a fresh one; the table stands between crafts, counts as carried and is picked up before a step
  that walks off and at the end (within 16 of home it stays); a furnace the bot set down is used again within 64;
  `deathReturn` (off) walks back by day for the drops and the furnace output (decision 0101);
- at dusk the job ends its step and goes on at dawn (`jobDusk`, on); `shellBlocks` (off) keeps the night shell's 10
  blocks, dug before dusk and at its end; the end line is kept when the chat rate limit is full and sent as soon as a
  slot frees (decision 0104);
- the walk home from where the mine step left the bot digs a stair out (docs/dev/pathfinding.md "Shut in"), and a walk that
  still fails says why (`furnace: the walk home failed (unreachable: no digging in the base ...)`); `jobMorning` (off)
  goes on once the sun has burned the undead on open ground (time of day 60) and no hostile is within 16, by 2000 at
  the latest; a craft step that made nothing for `no_table`, `open_failed` or `request_failed` is tried again (twice a
  job); a mine step that stopped `health low` is waited out (health 14, 180 s at most, twice a job); the step limit is
  40, and a step the job cut at dusk does not count (decision 0111);
- a step the flight on foot kept taking says so in the end line; a step that is mostly flight ends the job early:
  120 s run, fewer items than one every 30 s, 3 or more flights and 40 % of the time fleeing (`get oak_planks: stopped
  after 121 s, 1 step: !gather 4: 0 of 4 logs in 120 s: 25 flights took 70 s (skeleton); the step was mostly
  flight`); once a job has ended, `!get status` names its end line unless a plain `!get` came after it (decision
  0112);
- a cook or smelt step that gained nothing and said `timeout in the furnace` or `request failed` is tried once more
  (`OBTAIN_COOK_RETRIES` 1); a gather after one stopped while the flight held it runs; `morningWay` (off) plans the
  walks for 120 s with the mob avoidance at 16 blocks instead of 4 (decision 0117).

## Stash

Called where the inventory fills, with fewer than 2 free inventory slots (`MIN_FREE_SLOTS`):

| Where | When |
|---|---|
| mine process | every tick in control (also right at the start), not while collecting a drop: the task pauses for the step and resumes after it |
| food job (`!food`, `!get beef`, the food chore) | before the hunt starts or resumes |
| gather task (`!gather`, `!get wood`, afk task only) | at the full-inventory check, when no logs wait for the job's own chest trip |

Steps, in order, until 2 slots are free:

1. **Chest**: the `stashChest` setting (`!set stashChest 10 -60 3`), else the job's own chest (a gather `!gather N x y
   z`): walk there (`near`, 2 blocks), open, deposit, close.
2. **Shulker box** (`stashShulker` on, a box carried; with several, the one with the most free slots by its NBT
   `Items`, a box with all 27 used is skipped): place it on a free cell next to the bot (empty, empty above for the
   lid, a full solid top below that is not a container, not reaching into the body; nearest of 12 cells first, up to 3
   tries; the lid rule is [inventory.md](inventory.md) "The cell over the lid"). None free, as in a 1-wide mine shaft:
   it digs the cell and the one above on one of the 4 sides, under the miner's break rules (nothing beside a liquid,
   under a gravity block, built or inside `protectRadius`). Then open, deposit (slots addressed as `shulker`), close,
   break it (the Digger's best tool; a shulker box drops itself with its contents with any tool), pick it up (collect
   radius 4, then 6). A box whose open got no answer (`timeout`) or whose contents never came (`no_contents`) is
   clicked again after 10 ticks, up to 2 tries (`OPEN_TRIES`), each logged (`stash: the box at 4 12 -7 did not open (no
   answer to the click): trying again`); before Track RF9 one lost click sent the filler to the drop step. A box that
   never opened says so in the step's line (`shulker box at 4 12 -7: did not open (no answer to the click, 2 tries),
   picked up again`), not `moved nothing in 0 requests`. A failed open or deposit still breaks and picks it up again. The box order and the packing
   priority (a `bot_loot` box first, `DROP_FIRST` junk dropped, produce before valuables before filler, the re-pack)
   are [home.md](home.md) "Packing priority in the stash step".
3. **Drop junk**: junk only (`STASH_JUNK` in stash.ts: the survival keeper's junk such as rotten flesh and string,
   plus filler blocks: cobblestone, dirt, gravel, sand, stone, deepslate, tuff, seeds, leaves, ...), never the job's
   produce, ore, ingots or gems; throwaway blocks keep 16 for pillaring. Through the survival kit's `drop(name, n)`.
   `quarryKeepStone` (on) makes stone the produce of `!quarry` and `!tunnel`.
4. **Give up**: still fewer than 2 free: `ifFull` answers false and the stash says `stash: inventory full (...)`. A
   mine, a quarry, a tunnel and a gather without a chest of its own then walk home, unload and come back
   ([home.md](home.md) "The trip home"); with no home or no room there, and for the other jobs, the job ends (`mine
   coal_ore: failed after 2/4 (...)`, `gather failed: ... (inventory full)`, a food job with reason
   `inventory_full`).

Deposited: every stack `keepOnDropItems` does not keep (the job's produce and junk); tools, weapons, armour, real food,
totems, shulker boxes and ender chests stay. After a chest or box step the bot walks back to the block it stood on (the
miner refuses to dig a sight line under its own feet, so this keeps it off the line after a box pickup). A guard fight,
a flight, the night shelter or a new command (any control change of the process manager) cancels a running step; the
job checks again once it has control back. Every attempt is logged and kept in `Stash.attempts` (last 50); `!get
status` shows the last one. `requests` are the step's own item_stack_request round trips (one per stack moved);
`shared` counts every request on the task's one Containers while the step ran (the keeper restocking the hotbar with
cobblestone added one in every run).

The box has to be in the hotbar to be placed: the place skill fetches a box from the main inventory only into an EMPTY
hotbar slot (`place: move_failed` otherwise, the whole job then ends "inventory still full"). With a full hotbar the
stash swaps the chosen box in first (`SurvivalKit.hotbar`; the slot given up is picked by `pickHotbarVictim`: junk,
else an ordinary item, the flight kit's rockets and a shulker box last) and warns in the log when it cannot (`stash:
the box in slot N could not be moved into the hotbar ...`, plus the kit's own `hotbar: ...` line with the reason).
`placesExactly` (home/boxing.ts) is the one rule behind this, for the stash, the supply layer and the home unload
alike. The home chore ignores the block updates of the stash step's own box cell (`Stash.boxAt`) while the step runs.

The shulker box names, the NBT reader and the `shulker` slot type live in the chest skill (`skills/container/chest.ts`),
which sets the slot type per window on the shared Containers (`shulker` for shulker boxes, `barrel` for barrels,
verified; `container` for chests; [home.md](home.md) "Slot types"). After a job the home logistics put its haul away: a
`!get` job that ends within 8 blocks of home is followed by an unload ([home.md](home.md) "Processes").

### Packet facts

Verified on BDS 1.26.60.6 (bds-get):

| What | Seen |
|---|---|
| Placing `undyed_shulker_box` on a full block (`place`, face up) | `update_block` 4 ticks after the call (2 after the click); world model `undyed_shulker_box`, boxes `[[0,0,0,1,1,1]]`, hardness 2 |
| Opening it (the chest skill's click) | `container_open { window_type: 'container', coordinates, runtime_entity_id: -1 }`, then `inventory_content` with 27 slots |
| `item_stack_request` `place` into its slot 0 with `container_id: 'container'` | refused: `item_stack_response { status: 50 }` (also `'shulker_box'`) |
| the same with `container_id: 'shulker'` (ContainerSlotType 30) | ok; the response names the container `shulker` |
| Breaking it with a stone pickaxe | 15 ticks (Digger table), drops one `undyed_shulker_box` item entity |
| Picking it up | the inventory slot's item carries NBT `Items` (one compound per stack: `Name`, `Count`, `Slot`, `Block`); placed again, the block holds the same stacks (truth:container) |
| Script API 2.10.0 on the box item | no `minecraft:inventory` component (truth:getinv lists no contents): the contents cannot be read by the truth pack from the item |

## Tests

```sh
pnpm --filter bot exec vitest run --project unit get-catalog get-processes stash       # unit, fakes only
node scripts/bds.mjs --profile get up && node scripts/bds.mjs --profile get pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e get- --silent=false          # ~2.5 min
```

Unit tests on fakes: `bot/test/unit/get-catalog.test.ts`, `get-processes.test.ts`, `skills/stash.test.ts`;
`rf42.test.ts` (Track RF42: the item from home first, the enchanted line, the rest to the route, what is not taken).
`rf44.test.ts` (Track RF44: `homeThere`, `homeLooseCounts`, `planChain` `extra`, `homeIngredients`).
E2E `bot/test/e2e/home-rf42.test.ts` `get` on bds-home (plain leggings taken, enchanted boots said). E2E on
bds-get: `bot/test/e2e/get-front.test.ts`, `get-stash.test.ts`, `get-truth.ts`. Env: `GET_BDS_HOST` (127.0.0.1),
`GET_BDS_PORT` (19194), `GET_BDS_CONTAINER` (bds-get), `GET_VERBOSE=1` (the bot's log). Every run uses its own random
256-block cell from x, z = 28672, random truth request ids; the area is cleared and drops removed at the end.

- `get-front`: an oak stand of 4 persistent trees, `!get 20 oak_log` (the reply names the gather process, `gather
  done: 24/20 logs`, truth counts >= 20 oak logs); 4 coal ore 3 blocks under the floor (stone around), `!get coal 4`
  (`mine coal_ore: 4/4 done`, 4 coal, the ores gone); `!get dragon_egg` (the unknown reply, no process started: within the 256-byte reply, the right words first,
  whole items, the rest as `and N more`).
- `get-stash`: inventory full (stone pickaxe, a shulker box, 34 stacks of cobblestone, 0 free), `!get coal 4`: the
  stash step places, fills (27 stacks, 27 requests), breaks and picks up the box, the job finishes 4/4; the box item's
  NBT holds 1728 cobblestone and the box placed again holds 1728 cobblestone (truth:container), no box or drop left;
  then `!set stashChest <chest 10 blocks away>` and the same: 27 stacks in the chest (truth:container), the box stays
  in the inventory, empty.

Timings: decision 0025 "Measured".

### Truth commands (`packs/truth/src/get.ts`)

| Request | Answer |
|---|---|
| `stuff playerName typeId stacks` | `{name, typeId, stacks, slots}`: full stacks into the first free slots in one request |
| `getinv playerName` | like `inv`, plus the contents of items that carry an inventory component (bundles; not shulker boxes in 2.10.0) |
| `boxitems x y z r` | item entities within r, with nested contents when readable |
