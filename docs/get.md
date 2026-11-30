# `!get` and the stash step (wave 8, Track AD)

`!get <item> [n]` is the one front door for work: the bot decides by itself whether the item is
gathered (trees), mined (ores and plain blocks), hunted (food mobs, spiders) or farmed (crops), and
runs the matching process. When the inventory fills during mining, gathering or hunting, the
**stash step** makes room (a chest, a carried shulker box, dropping junk) and the job goes on.
`!get` makes new things; bringing stored things is `!bring` (wave 10, Track AS, "`!get` or `!bring`"
below): `!get` never takes items out of a chest or any other container (the stash step only deposits;
Track AM, docs/ux.md, unit test `test/unit/chat/ux.test.ts` "!get never takes from chests").
Decision record: [decisions/0025-get-front-door-and-stash.md](decisions/0025-get-front-door-and-stash.md).

## Files

| Path | What |
|---|---|
| `bot/src/skills/items/catalog.ts` | the catalog: item words -> strategy, item, target block / crop / mob, default count, the command it runs |
| `bot/src/chat/commands-get.ts` | `!get`, `GetController` (dispatch, `!get stop`, `!get status`, the farm round check), builds and registers the `Stash` |
| `bot/src/skills/container/stash.ts` | `Stash` (the step), `boxSpots`, `withSlotType`, `setStash` / `stashFor` |
| `bot/src/tasks/process/mine.ts` | `MineProcess.tick()`: the stash step while mining (Track AD lines) |
| `bot/src/tasks/process/food.ts` | `FoodJob.run`: the stash step before a hunt (Track AD lines) |
| `bot/src/tasks/gatherWood.ts` | `GatherWoodTask.stash` and the call where the inventory is full (Track AD lines) |
| `bot/src/config/settings.ts` | `stashChest` (text: `x y z` / `none`), `stashShulker` (on) |
| `packs/truth/src/get.ts` | `truth:stuff`, `truth:getinv`, `truth:boxitems` |
| `bot/test/unit/get-catalog.test.ts`, `get-processes.test.ts`, `skills/stash.test.ts` | unit tests on fakes |
| `bot/test/e2e/get-front.test.ts`, `get-stash.test.ts`, `get-truth.ts` | e2e on bds-get |
| `docker/compose.get.yml` | `bds-get`, udp/19194, flat, peaceful |

## Commands (owner only, afk task with walking)

| Command | Reply |
|---|---|
| `!get <item> [n]` / `!get [n] <item>` | `getting 20 oak_log: gathering wood`, then the replies of the command it runs (`gathering 20 logs (no chest: keeping them)`, `gather done: 24/20 logs`) |
| `!get coal 4` | `getting 4 coal: mining coal_ore`, `mining 4 coal_ore/deepslate_coal_ore`, `mine coal_ore: 4/4 done`; Track AS: with at least 4 coal in the chests at home (memory, box contents too) the first line is `getting 4 coal: the chests hold 64 (!bring coal 4 fetches it); mining coal_ore anyway` (setting `getSuggestsBring`, on) and it still mines |
| `!get wheat` | `getting wheat: farming wheat (one round of the field)`, `farming r=8 around ...`, then `get wheat: 81 wheat harvested (81 crops in all), the field is done` (the round check is unit-tested on fakes; no e2e yet) |
| `!get bread` | `get: I do not know how to get bread; I can get: wood, ores (coal, iron, gold, copper, diamond, redstone, lapis, emerald), stone, dirt, sand, gravel, flint, clay, food (beef, pork, mutton, chicken), string, crops (wheat, carrots, potatoes, beetroot)` |
| `!get iron 8 coal 16` / `!get 8 iron and 16 coal` (wave 10, Track AQ) | `getting 8 raw_iron, 16 coal: mining iron_ore, coal_ore in one trip`, `mining in one trip: 8 iron_ore, 16 coal_ore`, at the end `mine iron+coal: iron 8/8, coal 16/16 done` (see "Several ores in one trip") |
| `!get ores 32` (Track AQ) | `getting 32 ores: mining every ore kind in one trip (n blocks of any ore)`, `mining 32 ores (every kind)`, `mine ores: 32/32 done` |
| `!get stop` | `stopped mine coal_ore 2/4 (dig, 0 skipped)`: the job `!get` started (else any running gather / mine / food / farm); `get: nothing to stop` |
| `!get status` | `get: 4 coal via !mine coal_ore 4: mine coal_ore 2/4 (dig, 0 skipped); stash: 1 attempts (1 ok, 0 full), last: shulker box at ...: moved 1728 cobblestone in 27 requests (28 on the shared Containers), picked up again, box full`; `get: idle`; `get: idle (last: 8 oak_log via !gather 8)`; after an obtain job, its end line (Track E10) |

Track E1 (docs/early-game.md "From nothing", ADR 0098): an item the catalog does not know but a recipe makes
(`!get stone_pickaxe`, `!get crafting_table`, `!get bed`) and `!get kit` start an obtain job: it runs `!gather`,
`!mine`, `!kill sheep`, `!food` and `!craft` one after the other as the owner, re-planning from the inventory after
each (`getting stone_pickaxe: first !gather 3` ... `get stone_pickaxe: done in 43 s, 4 steps (gather 3, craft
wooden_pickaxe 1, mine stone 3, craft stone_pickaxe 1)`). `!get stop` and `!get status` cover the job; what has no
way is refused with the reason.

Track E2 (docs/early-game.md "The iron age", ADR 0099): the job also smelts. `!get iron_ingot [n]` (and the other
smelted items: `gold_ingot`, `copper_ingot`, `glass`) is the job's, not the catalog's: it mines the raw ore, sets a
furnace down where the cooker looks and runs `!smelt` (plain `!get iron` still mines raw iron). `!get furnace` crafts
one from 8 cobblestone and sets it down. Iron items (`!get iron_pickaxe`, `bucket`, `shield`, `iron_sword`, the armour
pieces) chain through it, and `!get kit iron` (also `iron kit`) asks for the iron kit. A target worn (armour, the
shield in the offhand) counts as carried.

Track E3 (docs/early-game.md "A bed", ADR 0100): `!get bed` ends with `!bed`, which sets the bed down where the night
rule sleeps in it; a bed already standing there counts as got. A `!kill` step that finds none within 32 walks to the
nearest flock the food hunt remembers (`goto x y z` in the step list, two at most) and hunts again. The iron kit ends
with a soft `bed` step.

Track E4 (docs/early-game.md "Wear and setbacks", ADR 0101): the job plans without the tools past `toolWearLimit`, so
a nearly worn pickaxe is replaced before the step that needs it, and a mine step whose pickaxe reaches the limit is
ended there and the rest mined with a fresh one (`replaced the stone_pickaxe (worn)`). The table it sets down stands
between its crafts, counts as carried and is picked up before a step that walks off and at the end (`picked up the
crafting table`; within 16 of home it stays). A furnace the bot set down is used again within 64 (`used the furnace
at x y z again`). A death in a step ends the job and names the furnace that holds the smelt; with `deathReturn` on
(off by default) the job walks back by day for the drops and the furnace output and goes on (`recovered 5 of 5
stacks in 21 s`), or says why not.

Track E7 (docs/early-game.md "Dusk, the shell's blocks, the end line", ADR 0104): at dusk the job ends its step,
says where the night is spent (`paused for the night at step 6 (mine iron_ore 33: 15 of 33), at the shelter x y z;
resuming at dawn`) and goes on at dawn by itself (`dawn: going on`); with nowhere to shelter it works on (`jobDusk`,
on by default). With `shellBlocks` on (off by default) it keeps the night shell's 10 blocks, dug before dusk and at
its end. Its end line is kept when the chat rate limit is full and sent as soon as a slot frees.

Track E10 (docs/early-game.md "Early-game leftovers", ADR 0112):

- **A hunt with no herd left.** A hunt for a job's material that found none within 32, and has no remembered flock
  left to walk to, searches once a job: legs 96 out along the axes, 32 at a time, at most 300 s. It walks to the first
  mob of the kind seen and hunts again. The end line says how far it looked (`looked for sheep: walked 412 along the
  axes in 240 s, none seen`, or `..., one seen 71 off`).
- **Flights in a step.** A step the flight on foot kept taking says so in the end line (`!gather 4: 0 of 4 logs in
  182 s: 6 flights took 141 s (skeleton)`). A step that is mostly flight ends the job early (`get oak_planks: stopped
  after 121 s, 1 step: !gather 4: 0 of 4 logs in 120 s: 25 flights took 70 s (skeleton); the step was mostly
  flight`). Mostly flight means 120 s run, fewer items than one every 30 s, 3 or more flights and 40 % of the time fleeing.
- **`!get status` after a job.** Once a job has ended, `!get status` names its end line as the last (`get: idle
  (last: get stick: done in 21 s, 2 steps ...)`) unless a plain `!get` came after it.

Track E9 (docs/early-game.md "The way home and the morning after", ADR 0111): a step's walk home from where the
mine step left the bot (the foot of a shaft, a pocket under a drop) is no longer refused: the walk digs a stair out
(docs/pathfinding.md "Shut in"), and a walk that still fails says why (`furnace: the walk home failed (unreachable:
rule protected_area: ...)`). With `jobMorning` on (off by default) a job that waited out a night goes on once the
sun has burned the undead on open ground (time of day 60) and no hostile is within 16, by 2000 at the latest
(`morning: waiting (the sun is not up)`, then `dawn: going on after 53 s`); the night rule keeps the bot in its
shelter until then. Three ends of a job that left the bot alive with its work undone are gone: a craft step that
made nothing for `no_table`, `open_failed` or `request_failed` is tried again (twice a job; at home when the place
was the fault: `crafted again at home after no room for a table`); a mine step that stopped `health low` is waited
out (health 14, 180 s at most, twice a job: `waited for health after a step that stopped for it`); the step limit
is 40 (was 24), and a step the job cut at dusk does not count.

Track E11 (docs/early-game.md "Early-game leftovers, round two", ADR 0117): a cook or smelt step that gained nothing
and said `timeout in the furnace` or `request failed` is tried once more (`OBTAIN_COOK_RETRIES` 1: `cooked again
after a furnace timeout`); a gather after one stopped while the flight held it runs (it waited for ever before). With
`morningWay` on (off by default) a job that waited out a night walks out wide of the hostiles: for 120 s its walks
plan with the mob avoidance at 16 blocks instead of 4 (`morning: the walk out keeps 16 blocks from hostiles for
120 s (near: zombie 15)`).

`!get` replies first, then runs the command as a copy of the owner's line through the chat's own
handler (like a `!do` plan step), so `!stop`, `!pause`, `!status` and the command's own replies work
as for the command typed by hand. The old commands (`!gather`, `!mine`, `!food`, `!farm`) stay.
Counts above the command's own maximum are cut to it (2304 logs, 9216 blocks, 64 food) and the reply says so: `getting 9216 sand: ... (asked 20000, at most 9216)`.

## Catalog

| Item words (also with `minecraft:`, plural) | Strategy | Runs | Item / note |
|---|---|---|---|
| wood, log(s), tree(s), timber | gather | `!gather n` | logs; any log kind counts |
| oak, oak_log, oak_wood, birch, spruce, jungle, acacia, dark_oak, mangrove, cherry, pale_oak (and `_log`, `_wood`) | gather | `!gather n` | `<kind>_log`; the gather task fells any tree, so other kinds count too |
| coal, coal_ore, deepslate_coal_ore | mine | `!mine coal_ore n` | coal |
| iron, raw_iron, iron_ore, iron_ingot | mine | `!mine iron_ore n` | raw_iron |
| gold, raw_gold, gold_ore | mine | `!mine gold_ore n` | raw_gold |
| copper, raw_copper, copper_ore | mine | `!mine copper_ore n` | raw_copper |
| diamond(s), diamond_ore | mine | `!mine diamond_ore n` | diamond |
| redstone, redstone_dust, redstone_ore | mine | `!mine redstone_ore n` | redstone |
| lapis, lapis_lazuli, lapis_ore | mine | `!mine lapis_ore n` | lapis_lazuli |
| emerald(s), emerald_ore | mine | `!mine emerald_ore n` | emerald |
| quartz, nether_quartz_ore | mine | `!mine quartz_ore n` | quartz |
| stone, cobble, cobblestone | mine | `!mine stone n` | cobblestone |
| dirt, sand, red_sand, gravel, clay, andesite, diorite, granite, tuff, calcite, netherrack, obsidian, deepslate | mine | `!mine <block> n` | the block (clay: clay_ball, deepslate: cobbled_deepslate) |
| snowball(s), snow (Track B17) | mine | `!mine snow n` | snow blocks and snow layers (the miner takes both), dug with a shovel: counting blocks dug, a snow block drops 4 snowballs (a layer fewer); snow blocks and layers are crafted from them, never got |
| flint | mine | `!mine gravel n` | flint drops from about 1 in 10 gravel: counting gravel dug |
| food, meat, beef, steak, pork(chop), mutton, chicken, rabbit | hunt | `!food n` | any food mob counts (`!food` has no kind filter) |
| string, cobweb | hunt | `!kill spider n` | counting spiders killed |
| wheat, seeds, wheat_seeds, carrot(s), potato(es), beetroot(s), beetroot_seeds | farm | `!farm` | one round of the field (until nothing is left to do), or until n of that crop were harvested |
| ores, ore, all_ores, every_ore (Track AQ) | mine | `!mine ores n` | every ore kind, n blocks in all (no quota per kind) |
| anything else | unknown | - | the reply lists the categories |

## Several ores in one trip (wave 10, Track AQ)

The owner asked (2026-10-30) for `!get ores`, or several ores batched into one efficient trip, instead of
separate `!get iron`, `!get coal` and so on that may retrace a lot of steps. `!get <item> n <item> n ...` (count after or before each item, `and` and commas ignored) where every
item is mined (ores and plain blocks of the catalog) becomes one `!mine <block> n <block> n ...`: one job,
one trip. Its candidates are the kinds still below their quota, nearest first across kinds from wherever
the bot stands (not kind by kind); a kind drops out when its quota is met; the job ends when every quota
is met or nothing is left. `!status`: `mine: iron 5/8, coal 16/16, diamond 0/4 (dig, 0 skipped)`.
`ores n` is every ore kind with one quota of n. A wood, food or crop item among several is refused
(`usage: !get <item> n <item> n ... (several items in one !get are ores and mined blocks only (oak_log is
gathering wood))`); one item keeps the single form. The NL plan step `get` takes `more: [{item, count}]`
(example: "get me 8 iron and a stack of coal"). Measured in docs/mining.md "Mining v3".

Defaults: 16 logs, 8 ore or blocks, 6 food, one round of a field. Plain blocks are mined like ores:
with `mineSeenOnly` off (the default) the nearest one the bot knows, tunnelling to it under the
mining safety rules (docs/mining.md).

## Stash

Called where the inventory fills, with fewer than 2 free inventory slots:

| Where | When |
|---|---|
| mine process | every tick in control (also right at the start), not while collecting a drop: the task pauses for the step and resumes after it |
| food job (`!food`, `!get beef`, the food chore) | before the hunt starts or resumes |
| gather task (`!gather`, `!get wood`, afk task only) | at the full-inventory check, when no logs wait for the job's own chest trip |

Steps, in order, until 2 slots are free:

1. **Chest**: the `stashChest` setting (`!set stashChest 10 -60 3`), else the job's own chest (a
   gather `!gather N x y z`): walk there (`near`, 2 blocks), open, deposit, close.
2. **Shulker box** (`stashShulker` on, a box carried; with several, the one with the most free slots by its NBT `Items`, a box with all 27 used is skipped): place it on a free cell next to the bot (none free, as in a 1-wide mine shaft: it digs the cell and the one above on one of the 4 sides, under the miner's break rules: nothing beside a liquid, under a gravity block, built or inside `protectRadius`; `stash: no free cell next to the bot: dug 2 blocks for the box at x y z`)
   (empty, empty above for the lid, a full solid top below that is not a container, not reaching
   into the body; nearest of 12 cells first, up to 3 tries), open, deposit (slots addressed as
   `shulker`), close, break it (the Digger's best tool; a shulker box drops itself with its contents
   with any tool), pick it up (collect radius 4, then 6). A failed open or deposit still breaks and
   picks it up again.
   Track AV (docs/home.md "Packing priority in the stash step"): a box named `bot_loot` (`keepBoxName`)
   first; junk that is no building block (rotten flesh, string, spider eyes, ...) is dropped before the
   box is filled; the box takes the job's produce first, other valuables next, filler blocks last and only
   when no produce waits; a box already holding junk while produce waits is re-packed
   (`re-packed 1 box: dropped 1280 junk, boxed 20 stacks of sand`).
3. **Drop junk**: junk only (`STASH_JUNK` in stash.ts: the survival keeper's junk such as rotten flesh and string, plus filler
   blocks: cobblestone, dirt, gravel, sand, stone, deepslate, tuff, seeds, leaves, ...), never the job's produce, ore, ingots or gems;
   throwaway blocks keep 16 for pillaring. Through the survival kit's `drop(name, n)`.
4. **Give up**: still fewer than 2 free: `ifFull` answers false and the stash says `stash: inventory full
   (...)`. A mine, a quarry, a tunnel and a gather without a chest of its own then walk home, unload and come
   back (docs/home.md "A full inventory is a trip home"); with no home or no room there, and for the other
   jobs, the job ends: `mine coal_ore: failed after 2/4 (inventory full and no home is set: !home set by a
   chest, then run it again)`, `gather failed: ... (inventory full)`, a food job with reason `inventory_full`.

Deposited: every stack `keepOnDropItems` does not keep (the job's produce and junk); tools, weapons,
armour, real food, totems, shulker boxes and ender chests stay. After a chest or box step the bot
walks back to the block it stood on. A guard fight, a flight, the night shelter or a new command
(any control change of the process manager) cancels a running step; the job checks again once it has
control back. Every attempt is logged (`stash (mine): 0 -> 27 slots free in 4.0 s: shulker box at
29825 -60 30080: moved 1728 cobblestone in 27 requests (28 on the shared Containers), picked up
again, box full`) and kept in `Stash.attempts` (last 50); `!get status` shows the last one.
`requests` are the step's own item_stack_request round trips (one per stack moved); `shared` counts
every request on the task's one Containers while the step ran (the keeper restocking the hotbar with
cobblestone added one in every run).

The box has to be in the hotbar to be placed: the place skill fetches a box from the main inventory
only into an EMPTY hotbar slot (`place: move_failed` otherwise, the whole job then ends "inventory
still full"). With a full hotbar the stash swaps the chosen box in first (`SurvivalKit.hotbar`; the
slot given up is picked by `pickHotbarVictim`: junk, else an ordinary item, the flight kit's rockets
and a shulker box last) and warns in the log when it cannot (`stash: the box in slot N could not be
moved into the hotbar ...`, plus the kit's own `hotbar: ...` line with the reason).
`placesExactly` (home/boxing.ts) is the one rule behind this, for the stash, the supply layer and the
home unload alike.

### Packet facts (BDS 1.26.60.6, verified on bds-get)

| What | Seen |
|---|---|
| Placing `undyed_shulker_box` on a full block (`place`, face up) | `update_block` 4 ticks after the call (2 after the click); world model `undyed_shulker_box`, boxes `[[0,0,0,1,1,1]]`, hardness 2 |
| Opening it (the chest skill's click) | `container_open { window_type: 'container', coordinates, runtime_entity_id: -1 }`, then `inventory_content` with 27 slots |
| `item_stack_request` `place` into its slot 0 with `container_id: 'container'` | refused: `item_stack_response { status: 50 }` (also `'shulker_box'`) |
| the same with `container_id: 'shulker'` (ContainerSlotType 30) | ok; the response names the container `shulker` |
| Breaking it with a stone pickaxe | 15 ticks (Digger table), drops one `undyed_shulker_box` item entity |
| Picking it up | the inventory slot's item carries NBT `Items` (one compound per stack: `Name`, `Count`, `Slot`, `Block`); placed again, the block holds the same stacks (truth:container) |
| Script API 2.10.0 on the box item | no `minecraft:inventory` component (truth:getinv lists no contents): the contents cannot be read by the truth pack from the item |

## Measured (e2e on bds-get, 2026-10-29)

Three runs of `get-front` + `get-stash` (5/5 green each, 129 to 134 s per run):

| What | Result |
|---|---|
| `!get 20 oak_log`, 4 oak trees of 6 logs, iron axe | `gather done: 24/20 logs` (the last tree is finished) in 26.9 to 29.2 s from the command |
| `!get coal 4`, 4 coal ore 3 blocks under the floor, 2 blocks away, stone pickaxe | `mine coal_ore: 4/4 done` in 18.2 to 20.7 s; 5 blocks dug on the way (sight line + tunnel), 4 coal |
| stash, shulker box (0 slots free, 34 stacks of cobblestone) | 0 -> 27 slots free in 4.1 to 6.3 s: place (4 ticks), open, 27 item_stack_requests (28 on the shared Containers: the keeper restocked the hotbar once), close, break (15 ticks, stone pickaxe), pick up, walk back; the job then finished 4/4, 23.8 to 26.3 s from the command in all |
| stash, `stashChest` 10 blocks away | 0 -> 27 slots free in 6.8 to 6.9 s (4.5 to 4.6 s for walk + deposit, the rest walking back); 27 requests (28 shared); job 4/4 in 26.4 to 26.7 s |
| contents after the box came back | NBT `Items` 1728 cobblestone; placed again: 1728 cobblestone (truth:container) |

## Tests

```sh
pnpm --filter bot exec vitest run --project unit get-catalog get-processes stash       # unit, fakes only
node scripts/bds.mjs --profile get up && node scripts/bds.mjs --profile get pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e get- --silent=false          # ~2.5 min
```

Env: `GET_BDS_HOST` (127.0.0.1), `GET_BDS_PORT` (19194), `GET_BDS_CONTAINER` (bds-get),
`GET_VERBOSE=1` (the bot's log). Every run uses its own random 256-block cell from x, z = 28672,
random truth request ids; the area is cleared and drops removed at the end.

- `get-front`: an oak stand of 4 persistent trees, `!get 20 oak_log` (the reply names the gather
  process, `gather done: 24/20 logs`, truth counts >= 20 oak logs); 4 coal ore 3 blocks under the
  floor (stone around), `!get coal 4` (`mine coal_ore: 4/4 done`, 4 coal, the ores gone); `!get bread`
  (the unknown reply, no process started).
- `get-stash`: inventory full (stone pickaxe, a shulker box, 34 stacks of cobblestone, 0 free),
  `!get coal 4`: the stash step places, fills (27 stacks, 27 requests), breaks and picks up the box,
  the job finishes 4/4; the box item's NBT holds 1728 cobblestone and the box placed again holds 1728
  cobblestone (truth:container), no box or drop left; then `!set stashChest <chest 10 blocks away>`
  and the same: 27 stacks in the chest (truth:container), the box stays in the inventory, empty.

### Truth commands (`packs/truth/src/get.ts`)

| Request | Answer |
|---|---|
| `stuff playerName typeId stacks` | `{name, typeId, stacks, slots}`: full stacks into the first free slots in one request |
| `getinv playerName` | like `inv`, plus the contents of items that carry an inventory component (bundles; not shulker boxes in 2.10.0) |
| `boxitems x y z r` | item entities within r, with nested contents when readable |

## Home logistics (wave 9, Track AG)

What a job brings back now has a place to go: the bot remembers the containers within
`homeChestRadius` of home and what they hold, and `!unload` (or the `autoUnload` chore) puts each
stack with the same item, in a chest labelled for it, or in the emptiest chest, filling a spare
shulker box from the box chest when every chest is full (docs/home.md). A `!get` job that ends
within 8 blocks of home is followed by such an unload, and its line `unloaded: 64 coal -> chest
100 63 -48, ...` comes after the job's own reply. The stash step itself is unchanged; its shulker
box names, the NBT reader and the `shulker` slot type moved to the chest skill
(`skills/container/chest.ts`), which now sets the slot type per window on the shared Containers
(`shulker` for shulker boxes, `barrel` for barrels, verified; `container` for chests), so the stash
no longer switches the Containers' private option.

## `!get` or `!bring` (wave 10, Track AS)

| | `!get <item> [n]` | `!bring <item> [n] [to <player>\|home]` |
|---|---|---|
| makes or moves | makes new items (gathers, mines, hunts, farms) | moves items already stored in the chests at home |
| takes from chests | never | only from chests (half a box or more: whole boxes first; less: loose stacks, then a few out of a box) |
| ends | where the job ends; at home `!unload` / the `autoUnload` chore put it away | within 2 blocks of the player; `home`, the console or a player not online: at home |
| stock known | the reply names `!bring` when the chests already hold n | the reply says what is short |

Track BJ (decision [0052](decisions/0052-shulker-aware-jobs.md)): `!get` stays chest-free. The shared supply
layer (docs/home.md "Supply") is the only route that takes from the chests at home, and only `!bring` (and a job
asking `Supply.ensure` with `home` explicitly) uses it; `!get` never does. `!bring` takes whole shulker boxes for
half a box or more, and takes a few items out of a box (the box goes back) for less.

The same item words work for both (`iron`, `wood`, `coal`, `diamonds`); `!bring` also knows any item
the chest memory knows (`!bring torches`, `!bring shulker`). The planning rules, the delivery and the
measurements are in docs/home.md "Bring"; decision [0040](decisions/0040-bring.md). NL: "get me coal"
is `get`, "bring me 64 torches" / "fetch some coal from home" is `bring`.

## Open points

- ~~`world/containers.ts` should know the slot type per window~~ done in wave 9 (Track AG):
  `Containers.setSlotType`, set by the chest skill when it opens a container; shulker boxes are in
  `CONTAINER_BLOCKS` from the start.
- No ender chest step yet (same click and window; the slot type is unverified).
- The food job checks for room only before a hunt; a long hunt that fills the inventory picks
  nothing more up until the next job. Farming keeps its own chest trips (no stash call).
- `!get oak_log` counts any log kind (the gather task has no species filter); `!get beef` hunts any
  food mob.
- The miner refuses to dig a sight line under its own feet; the stash walks back to the block the
  job had the bot on, which avoids that after a box pickup, but a miner that ends up standing on the
  line by itself still skips the ore (Track Z's `mineOne`).
