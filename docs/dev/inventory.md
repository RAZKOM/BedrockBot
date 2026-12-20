# Room in the inventory: how it works

The bot keeps 4 inventory slots free when it is idle, by the cheapest step that loses nothing of worth, in the order a
player takes them: at home the unload does it; away from home a merge, the junk, the rockets' own box and a carried box
do it. This guide covers the room chore, the home chore's slot trigger and the spares job, the exchange into a full
hotbar, a drop that stays dropped, the junk rule and the `!test inv` presets. The user side is
[../inventory.md](../inventory.md). Decisions: [0090](../decisions/0090-room-in-the-inventory.md) (room in the
inventory), [0137](../decisions/0137-junk-never-stored.md) (junk), [0014](../decisions/0014-survival-kit.md) (the
keeper's junk and throwaway rules); the home unload is [home.md](home.md).

Why: a full inventory picks nothing up. The ore a dig breaks, the loot of a fight, the shulker box of a refill or of a
stash step lie on the ground and are lost. A late-game bot sat at 36 of 36 for hours with a netherite kit, seven stacks
of loose rockets beside its fireworks box, five empty shulker boxes and seven kinds of food; a new bot fills the same
36 slots with stone and mob drops in an hour of mining.

## Files

| File | What |
|---|---|
| `bot/src/skills/inventory/junk.ts` | the junk rule ("The junk rule" below): `junkOf`, `mobGearJunk`, `junkPickup` (the collect after a fight), `chestJunk` (`!unload junk`), `isMobGear`, `ARROW_KEEP` 64, `MEMBRANE_KEEP` 8, `VALUED_ENCHANTS`; the gear classes and ranks the unloader shares (`gearClass`, `gearRank`, `UNUSED_GEAR`) |
| `bot/src/skills/inventory/owned.ts` | Track RF36: `LootMarks` (the mob gear the bot picked up from the ground that was not its own), `ownedGearSlots` (the junk rule's `keep`), `guardedNames` / `setGearWants` (what the vault's emergency box lacks: the junk rule's `protect`), `setOwnDrops` (the after-death coordinator's check of a pickup against its death's stacks), `gearKey`, `LOOT_MATCH_MS` |
| `bot/src/skills/inventory/room.ts` | `planRoom` (pure), `roomSlotsOf`, `stackKey`, `roomAskLine`, `ROOM_FLOOR` 4, `ROOM_TARGET` 6, `ROCKETS_LOOSE` 128, `STONE_LIKE`, `KEEP_LOOSE`, `ROOM_COMPACT` |
| `bot/src/tasks/process/room.ts` | `RoomChore`: the idle chore that runs the plan one step at a time |
| `bot/src/tasks/process/unload.ts` | `unloadWanted`: the home chore's trigger, the free slots counted; `HomeChore.unloadDue`; `sparesWanted`, `sparesKeptLine`, the `spares` job |
| `bot/src/skills/home/unloader.ts` | `unloadableStacks` also counts the spare empty boxes and the free slots; `planUnload(..., { spares })`, `spareChestState` |
| `bot/src/skills/home/logistics.ts` | `HomeLogistics.returnSpares` (the spares job's trips), `spareChest` |
| `bot/src/skills/supply/supply.ts` | `Supply.putInto`: a carried box placed, the stacks put in, the box picked up again |
| `bot/src/skills/survival/index.ts` | `SurvivalKit.merge`; the kit registers its `exchange` |
| `bot/src/skills/container/exchange.ts` | the exchange by inventory model, `RateLimit` (once a minute a key) |
| `bot/src/skills/place/place.ts`, `bot/src/skills/farm/click.ts` | `hotbarRoom(..., exchange)`, the fetch into a full inventory |
| `bot/src/chat/commands-home.ts` | the wiring (what the chore reads and the skills it drives) |
| `bot/src/skills/inventory/thrown.ts` | `ThrownItems` (the bot's own throws by entity id, `thrownFor`), `throwDirection`, `throwAway` (a drop stays dropped) |
| `bot/src/skills/test/inv.ts`, `bot/src/chat/commands-test.ts` | `!test inv` (`keptReason`, `isKeptFood`, `snapshotInv`, `presetStacks`, `planPreset`, `planRestore`, `protectedSlots`, `InvTest`: `restore`'s wait, `tick`, `restoreFirst`, `waiting`; `INV_SAVE_LIMIT_MS`, `RESTORE_WAIT_MS`) |
| `bot/src/skills/supply/boxes.ts`, `bot/src/skills/supply/supply.ts` | `BoxOps.takeBack`, `Supply.unbox` (the restore takes a preset's boxed items back out; `boxedExcess` in inv.ts says what) |
| `bot/src/skills/test/guard.ts` | `SaveGuard`, `heldBySave`: what the home chore, the logistics, the stash step and the food chore ask while a save waits |

## Why a slot stays taken

| Reason | Late game | Early game (stone tools, an hour of mining) | What a player does | Slots |
|---|---|---|---|---|
| Gear | the worn set; pick, shovel, sword, axe; the elytra; a bow and 15 arrows | stone tools | keeps the gear; the bow goes into a chest | 7 (5 kept) |
| The flight kit | 422 loose rockets beside a fireworks box of 165 | - | keeps a trip's worth loose, the rest in the rockets' box | 8 (3 kept) |
| Spare boxes | 5 empty shulker boxes | - | keeps one, the rest go back to the chest of spares | 5 (1 kept) |
| Food | 7 kinds, 88 items beside 40 carrots and potatoes | bread | keeps it (the bot keeps 64 of food and 32 of each seed it replants) | 7 to 9 |
| The throwaway reserve | 16 cobblestone | 16 of the throwaway blocks | keeps a stack to pillar and bridge | 1 |
| Mob drops and odds | bone, redstone, stick, seeds, a grass block | rotten flesh, string, bones, arrows, flint | drops the junk, stores the rest | 5 to 6 |
| Split stacks | a fight's sweep: the same food or drop in two slots | the same block in two slots | merges them | 1 to 3 |
| Filler | - | 10 stacks of cobblestone, deepslate, dirt, andesite, diorite, granite, tuff, gravel | drops the filler beyond a stack or two, or stores it | 15 to 20 |

Why five empty boxes get carried (the log can say which applied, e.g. `out of the box in slot` or
`flight kit: refill`):

- a fireworks box emptied by refills is no longer the fireworks box (that is the box that holds rockets and nothing
  else), so it becomes a spare and the kit uses the next rockets-only box;
- the Supply empties carried boxes for food, torches, rockets for a flight with none loose, and a build's blocks, and
  keeps the empty box;
- `!bring` loads whole boxes, later used up;
- an unload or a fill step interrupted with its box carried.

Only the unload sends spares back to the chest of spares (it keeps one for the stash step). With 6 stacks to unload,
under its bar of 8, and the empty boxes counting for nothing, it never ran; hence the slot trigger and the spares job
("The home chore").

Loose rockets beyond a trip are not unloadable: the flight kit keeps every loose rocket (it is a keep item of every
drop, stash and unload). The room plan moves the ones beyond two stacks into the fireworks box instead.

Elytra (docs/flight.md "An elytra on hand"): every elytra is a keep item of a drop and of the stash step. A swap before
a long flight leaves the worn one carried; the unload at home stores the elytra that are low (fewer than 100 uses over
the worn limit, no Mending) beside the one with the most uses ([home.md](home.md) "Elytra"), so worn elytra do not pile
up in the inventory. The room chore keeps every elytra (none goes into a carried box).

## The floor

`ROOM_FLOOR` 4 free slots, and once a pass starts it plans on until `ROOM_TARGET` 6 are free (the next pickup then does
not start it again). Four, because:

- a box step (the stash's, the Supply's, the flight kit's refill) needs one slot for the box coming back and one for
  what lies there and is picked up with it (the Supply keeps two free for that: `ENSURE_MIN_FREE`);
- a fight's sweep and a dig's drop each bring a new kind;
- the stash step starts a job's clean-up below 2 free (`MIN_FREE_SLOTS`), so the floor sits above it.

## The steps

`planRoom(slots, options)`: nothing with 4 or more free; else these steps in this order until 6 are free. The chore
runs the first step, reads the inventory again and plans again.

| Step | Where | What | Never |
|---|---|---|---|
| merge | anywhere | split stacks of one item (the same name, metadata and wire NBT: a crafted rocket of another flight or an enchanted book stays apart) into one, the main inventory's stack onto the hotbar's; only when it frees a slot | a shulker box, an item that does not stack, the junk the next step drops |
| junk | away from the home chests | the junk ("The junk rule": the keeper's junk list, mob gear no better than what the bot has, arrows (not with `mobBow` on) and phantom membranes over their caps), dropped below the floor instead of at 36; a piece of mob gear from its own slot | anything the keeper never drops (food, logs, torches, bones, gunpowder, the flight kit), gear that is not mob gear, what a running job wants |
| rockets | anywhere | loose rockets beyond `ROCKETS_LOOSE` 128 (two stacks; a trip burns about 20 to 40) into the fireworks box, whole stacks, the main inventory's first; the hotbar's stack and the fullest stay loose | a box with no room; with no fireworks box the rockets stay loose |
| box | away from the home chests, below the floor only, `stashShulker` on | what the unload would put away (its plan with no chest: not the gear, the food and seed reserves, the throwaway reserve, the milk reserve, the rocket materials of one craft round, the flight kit, the boxes) into a carried box with room: a `bot_loot` box, then a box this chore filled earlier in the session, then an empty unnamed box; things of value before filler | the fireworks box, a box the bot cannot read, a box owed to a chest, a box holding anything else (a box of sand stays a box of sand); torches, buckets, bone meal, the crafting table, ender pearls (`KEEP_LOOSE`: a skill takes them loose) |
| compact | away from the home chests, a crafting table within reach | redstone, lapis and emeralds into their blocks (9 -> 1) when that frees a slot (`compactRunner`, the crafter's) | anything else (iron and gold are crafted from, coal burns); at home the unload compacts (`compactOnUnload`) |
| stone | away from the home chests, `dropStone` above 0 | of each stone-like kind (cobblestone, cobbled deepslate, dirt, coarse dirt, grass block, podzol, gravel, sand, red sand, andesite, diorite, granite, tuff, calcite, stone, deepslate, netherrack, blackstone, basalt, dripstone, mud) `dropStone` (64) kept, the rest dropped, the main inventory's smallest stacks first | what a `!get` of the last hour was getting (`!get stone` keeps its cobblestone); flint, clay, ores |

At home with chests (a home set, at least one container read, `autoUnload` on) the chore merges and moves rockets
only: the unload stores the rest, and the home chore unloads below the floor too.

### The box step

The box step uses the Supply's box routine (`Supply.putInto`, under the logistics' serial lock): the box goes into the
hotbar (the kit's exchange with a full inventory), is set down on a free cell next to the bot, filled, broken and
picked up again. Not on a cell that would lose its drop (a ledge), with water or lava beside it or over the lid, or
with sand or gravel over the lid (the flight kit's `unsafeBoxCell`). A box not picked up again is fetched by the next
job, as every Supply box.

The chore remembers the boxes it filled by what they hold (`boxPrint`) and fills one of them before an empty one, so
the loot of a session goes into one box rather than one box a pass.

An empty box with a custom name other than `keepBoxName` (`labelled`, e.g. `owner_stuff`) is never a loot box; a name
says someone means it for something. And every move onto a partial stack (the deposits into a box or chest, the takes
out of one, the refill from the fireworks box) needs the same wire NBT as the stack it tops up
(`container/chest.ts stacksOnto`, the merge step's `stackKey`): the server refuses to merge rockets of another flight,
enchanted books, named items or potions (error 55), so such a stack goes into an empty slot instead, and a box of
partial Flight 1 stacks with no empty slot is full for Flight 2 rockets. The refill counts no room on a loose stack its
box's rockets do not merge onto, so the box's own slot still stays free for it.

A box in the main inventory with the hotbar full (the usual state of a full inventory) is brought in by the survival
kit (`SurvivalKit.hotbarWhy`: an empty hotbar slot, else the least useful hotbar stack exchanged with it by the kit's
`exchange`, each stack's wire item kept); when it does not come in, the step says why (`the box is not in the hotbar:
the survival kit stayed busy ...`, `... the swap ... failed (...)`) instead of a bare line. A box just set down that
gets no `container_open` is clicked once more, and the log names the block over its lid.

The box step's check that the right box was placed counts the boxes carried by what they are (name, custom name,
contents), wherever they lie: an exchange that gives the fireworks box the plain box's old slot, a resync or a keeper
move between the place and the check no longer reads as a wrong box (decision 0090, point 14).

### The cell over the lid

`container/stash.ts lidOpen`, every box cell (the room chore, the Supply, the stash step, the flight kit's open-air and
cave refills), measured on BDS 1.26.60 (`test/e2e/box-lid.test.ts`): a box opens under air, short grass, a fern, a
flower, a vine or a cobweb, and stays shut under anything with a collision box however thin (a carpet, a slab, glass,
leaves, stone). The rule is the box cell's own (air or a replaceable plant, no collision box, no liquid) and never a
snow layer or fire; a shaft's carved cell digs such a lid first.

## The home chore

`unloadWanted(load)`: the home chore unloads when idle at home with more than 8 stacks of unloadable items or a full
shulker box, and also with fewer than 4 free slots and anything to unload: a stack, or a spare empty box (the unload
keeps one for the stash step and sends the rest to the chest of spares). With 4 or more free, or nothing to unload, the
first two bars alone. The room chore waits while an unload runs or is due (`HomeChore.unloadDue`).

### Spare boxes go back on their own

With nothing to unload, the home chore runs a small `spares` job whenever it is idle at home with `autoUnload` on,
whatever the free slots (a room pass that left 5 free and 6 stacks met neither unload bar and kept five empty boxes):

- what goes: the empty unnamed boxes carried beyond the stash step's one (none is held back when a `bot_loot` box
  serves the stash step), the same count the unload sends back (`load().spares`);
- where: the chest of spares only, a read chest (not a box block) that holds an empty shulker box or is labelled
  boxes, box, shulkers or spares, with a free slot (`spareChestState`; the one with the most empty boxes first);
- nothing else moves: not the loot, not a box that holds anything, not the fireworks box, not a box it cannot read
  (`planUnload(..., { spares: true })`, `HomeLogistics.returnSpares`);
- a job that moved no box or left one (the memory said room a chest no longer has) waits 10 minutes
  (`SPARES_BACKOFF_MS`);
- with no chest of spares, or only full ones, the boxes stay and the chore says so once, in the log and in chat
  (`sparesKeptLine`: `... I know no chest of spares at home (...)` or `... the chest of spares at home is full`). It
  says it again only after a chest of spares with room was known in between.

The log line is `unload (spare boxes): unloaded: 4 green_shulker_box -> chest 1 2 3; kept 1 green_shulker_box`. The
room chore waits for the job (`unloadDue`). A full unload (the bars above) still sends spares back, and with no chest
of spares it puts them into the emptiest chest, which then is one.

## When

The chore (`room`, auto, priority 30 like the other chores) wants control only when all of these hold:

- no user process (running, paused or held) and no `!test` series;
- nothing else in control for 3 s (`ROOM_SETTLE_MS`: a flight, a fight and its sweep, a flee, the night shelter, the
  home return, a home job all keep it off, and the sweep after a fight picks up first);
- the inventory unchanged for 3 s (a pile of drops being picked up, items being given: the pass plans on what is there
  once it stops);
- the survival kit, the stash step and the home logistics idle, no skill running (a command's `!drop` or `!place`), no
  hostile within 12 blocks (`ROOM_MOB_RANGE`);
- at home, no unload running or due;
- fewer than 4 slots free and a step to take.

A command pre-empts a pass at once (priority 40 over 30): the step's skill is cancelled and the rest waits for the next
quiet. A step kind that failed (no cell for the box, a refused drop) is not planned for 5 minutes
(`ROOM_STEP_BACKOFF_MS`); a pass that freed nothing waits 2 minutes (`ROOM_RETRY_MS`).

The lines: one `inventory: ...` log line a step and one a pass; one chat line a pass that boxed loot or dropped stone,
at most every 10 minutes (`ROOM_SAY_MS`); merges, the junk and the rockets are not said. With the room short and no
step left, `roomAskLine` asks at most once an hour for the same reason (`ROOM_ASK_MS`; the line with its numbers taken
out is the reason, so `3 slots free` after `2 slots free` is not a new one), and only `ROOM_ASK_QUIET_MS` (60 s) after a
user process was last running, paused or held: the 3 s quiet (`ROOM_SETTLE_MS`) lets a pass start right after a goto,
the ask waits, since the owner's next command often follows. The replies are quoted in
[../inventory.md](../inventory.md) "What you see". The bot does not craft and place a chest of its own when it has a
home and no chest: it cannot tell a build or a path from open ground, and it asks instead.

## A full inventory and the hotbar

The place skill's `selectItem` and the farm's click bring an item from the main inventory into a full hotbar by parking
the hotbar's least useful item (no durability first, the selected slot last, never one the job wants) in a free main
slot. With 36 of 36 there is none: both failed with `move_failed` and said nothing, so a build block or the bone meal
in the main inventory was never used. With no free main slot, the wanted item and that hotbar item change places in
one swap request (the survival kit's `exchange`, registered under the inventory model in `container/exchange.ts`, the
one the hotbar puller uses):

    place: cobblestone moved from slot 20 to 8 (bone exchanged into 20: the inventory is full)

With no exchange (no survival kit), or a refused move, the reason goes to the log once a minute per item and reason:

    place: no hotbar slot for cobblestone (slot 20): the inventory is full (36 of 36) and no exchange is wired

## A drop stays dropped

Bedrock hands an item to a player whose box (grown by about 1 block sideways) touches it once its pickup delay (about
2 s) has run out; the bot cannot refuse it. A stack dropped at the feet of a bot that stands still comes back, and a
collect walks to anything in reach (on the Realm the stone step dropped 434 cobblestone three times in 12 s). Two rules
(`bot/src/skills/inventory/thrown.ts`, decision 0090 point 13):

- **The collector skips the bot's own throws.** The keeper announces every drop request before it goes out
  (`ThrownItems.expect`); an item actor of that item that spawns at the body (within 1.5 blocks sideways, from 0.5
  below to 2.5 above the feet) within 2 s is the throw, and every collect (a fight's sweep, a job's, a box pickup)
  skips its runtime id for 5 minutes, an item's despawn time. A zombie's rotten flesh beside the bot's own is a new
  entity and is picked up.
- **The body walks away** (the junk and stone steps, `throwAway`): it faces a direction with no block within 3 cells
  at the feet and the head (the throw does not bounce back off a wall; nothing unloaded), the opposite one free too if
  it can, looks a little above the horizon, drops, and walks at least 4 blocks from any of its stacks that landed
  within 3. One log line says it: `inventory: threw 434 cobblestone: 7 items seen thrown, walked out of reach: ok`.

The keeper's own junk drop at 36 of 36 runs during jobs too and does not move the body; the collector rule holds
there. Measured: decision 0090 "Measured".

Two more rules close the loop where a throw came back anyway (the Realm: the room chore threw 8 cobblestone, the walk
away dug stone and made more, and the collect and the next throw went round for minutes):

- **The walk away never digs or places** (`throwAway`'s goto: `allowBreak`, `allowPlace` and `digWay` off): a walk
  that cannot get clear without digging ends where it can, and makes no new junk on the way.
- **A throw that came back is not thrown again there.** The bot's own `take_item_entity` of one of its throws
  (`entities.onTake`, the collector's runtime id) is remembered (`ThrownItems.taken`): for `THROWN_BACK_MS` (2 min)
  and within `THROWN_BACK_R` (8 blocks) of where it was thrown, `cameBack(name)` is true and the keeper's plan, the
  stash step's `dropJunk` (it throws through `throwAway` now, never at its feet), the room chore's drop and `!unload`'s
  junk throw at home leave that kind carried (`stash: not throwing cobblestone again here: picked back up after the
  last throw`). Elsewhere, or after 2 minutes, it is thrown again. The home throw counts only a throw that walked
  away (`throwAway` marks its stacks, `cameBack(name, at, { away: true })`): the keeper's drop at the feet comes back
  as a rule (it stands still), and on the Realm such a drop at the start of a walk kept 4 rotten flesh and 1 string
  out of the next unload's throw without a word. What the home throw keeps for this reason is said in its line
  (`kept 4 rotten_flesh: it came back after the last throw here`).

A job that walks on after a throw must not walk over it. At home the throws land where the next walks go: on
bds-home `!unload` threw 60 junk and walked clear, then the home chore's walks to the next chests went over the stacks,
picked 59 items back up, and `!unload junk` then left them carried (the rule above) while the reply had said they were
thrown away. So:

- **Every walk keeps off the bot's own throws.** The planner's avoidance (docs/dev/survival.md "Avoidance")
  counts each own thrown stack still on the ground, for as long as it lies (`THROWN_KEEP_MS`, 5 minutes, an item's
  despawn time; `ThrownItems.recent`, `throwSpots`), like a hostile mob of radius 1.3 (2 minutes until Track RF6: on
  the Realm a `!goto home` 161 s after an unload walked over its junk and carried it again): a cell on the stack costs
  about 107 ticks (`THROWN_WEIGHT` 3 times a mob's cost since Track RF10; 36 before, and on the Realm `!goto home` after
  an unload still crossed the throw by the home door), so a walk goes round it when a way of up to about 30 more blocks
  a cell exists and crosses it when none does (a 1-wide tunnel). A goal on or beside a stack is reached as before. The
  survival kit installs it with the avoidance (Track RF11; before, the first home throw did, so a throw by the guard or
  the stash step before any home throw was not kept off); nothing else changes in the planner.
- **The throw lands away from where the job goes next** (`ThrowAwayDeps.clearOf`, `throwDirection`'s `clear`): the
  home throws name the home's containers, and of the free directions the bot takes the one whose landing point
  (`THROW_LAND`, 3 blocks out) is farthest from the nearest of them. The container it stands at (within 2.5 blocks)
  and any farther than 16 blocks are not counted. Since Track RF10 the home throws name home too (`goesTo`), however
  far: the throw lands on the far side from it (`THROW_NEXT_R`, a point 8 blocks towards it counts as a container), and
  the walk out of reach keeps no farther from home than the bot stood plus a block (`runAway`'s `tether`; with no such
  walk, any way out). On the Realm the throw by a chest beside the door went out of the door, and the walk out of reach
  went 3 blocks on the same way: the next `!goto home` walked back over it. Since Track RF11 every throw asks where the
  bot walks next as it throws (`ProcessManager.nextWalk`: the goal of the walk the running job, or the paused or queued
  job of the highest rank, goes on with: a `!goto`'s goal, the tree a gather fells, the last block a mine aimed at, a
  quarry's exit), home when no job walks on: the home throws, the room chore's drop and the stash step's drop stage.
- **Not into the cells the chests are read from** (Track RF11, `standCells`, `THROW_STAND_R` 2.5): beside each home
  container within 16 blocks, the one the bot stands at included, the cells a body stands in to read it (the four
  sides, at its height or a block below, room for the feet and the head, a floor) are where the next chores stand.
  Of the free directions only those landing at least 2.5 blocks from all of them are taken while one exists; then the
  rules above choose. The home throws and the room chore's drop name the home's containers. On the Realm an unload
  threw 9 rotten flesh into the chest aisle (the chests near the feet were not judged) and the home chore, reading
  the chest beside it 42 s later, stood there and carried them again.
- **Not onto the ways the home chores walk** (Track RF12, `walkCells`): the straight ways between every two of the
  stand cells, home and the places the home chores use (a bed, a furnace, a smoker, a table, an anvil; `HOME_STATION`,
  within 16 of home: `ThrowAwayDeps.walksTo`) no more than 12 blocks apart (`HOME_WALK_SPAN`), on the feet's floor
  (within 3), and every cell within 2.5 blocks of one, are kept clear too. When no free direction from where the bot
  stands lands off them (`clearThrow`), it first walks to the nearest cell within 12 blocks from which one does
  (`clearThrowSpots`, at most 3 tried, never digging or placing; none reached: it throws where it stands, as before),
  and the log line says where it threw from (`... (junk) from 335 57 -52 (off the home's walks)`). On the Realm, two
  rows of chests 8 apart with the aisle between: the unload threw from beside the second row and the pile landed in the
  aisle 2.8 blocks from every stand cell; the next chest reading crossed from row to row there and carried it all again.
- **Not onto the orbs and items lying near** (Track M15, `ThrowAwayDeps.keepOff`): every junk throw, at home or not,
  keeps away from the experience orbs and the items (not its own throws) lying within 16 blocks, as from a home's
  containers: the watcher's walk to the orbs and a collect go there next. Away from home on the Realm a throw landed by a
  kill's orbs: the walk to them was refused for it (they lay by what the bot threw away), and a fight there picked the
  throw back up. A walk's junk whose throw left nothing (it came back after the last throw there) is said once and stays
  carried (`pve: the junk on the walk to the orbs stays carried (...)`), not three times in a second.
- **Remembered while they lie** (Track RF12, `THROWN_REMEMBER_MS`, 30 minutes): an item despawns after 5 minutes only
  while its chunk ticks. The bot's own throws are skipped by the collects and kept off by the walks as long as their
  actors are there (`throwSpots` asks the entities), not 5 minutes: the Realm's pile still lay in the aisle 6 minutes
  after the throw (the bot had been 100 blocks off meanwhile) and the walks no longer knew it.
- **Another item of the kind picked up on the walk is no throw that came back** (Track RF12, `ThrownItems.others`): the
  throw's count takes off what the bot picked up meanwhile that it had not thrown (the guard's throw after a fight said
  `1 rotten_flesh came back to me after the throw` for the next kill's rotten flesh picked up on the walk out of reach).
- **What came back anyway is said.** `ThrownItems.returned` counts the bot's own throws it took back, by name; the
  replies of `!unload` and `!unload junk` count as thrown only what is not carried again (`lessReturned`) and add what
  came back (`unload junk: threw away 0 phantom_membrane, 128 rotten_flesh (from 2 chests), 128 in all; 12
  phantom_membrane came back to me on my way and I still carry them (!drop phantom_membrane)`).
- **The unload's throw counts what left the inventory** (`leftInventory`): for each kind the count carried before
  the throw minus after it, never more than was asked; what did not go is named and logged (`inventory: ... came back
  to me after the throw`), never said as thrown.
- **The junk throw's line counts what left too** (Track RF9): `!unload`'s and the home chore's junk throw logs `inventory:
  threw away 7 rotten_flesh (junk): ...` from `leftInventory`, after the throw, not from what it meant to throw.
- **A walk to experience orbs keeps off them as well**: the mend watcher's walk to a kill's orbs is refused when the
  orbs lie within 2.5 blocks of an own throw (docs/dev/survival.md "On the way"); on the Realm such a walk took back
  the 7 rotten flesh a fight's junk throw had just left.
- **Every pickup has a log line** (`pickupLine`, skills/survival/index.ts at `entities.onTake` for the bot's own takes):
  `pickup: 1 lead at 400 72 -93`, `pickup: 7 rotten_flesh at 400 72 -93 (my own throw, back)`. Which are INFO
  (Track RF10, `pickupLevel`): an own throw back always, whatever runs (a throw that came back is a fault to see); a
  pickup with no job or during a walk (`goto`, `come`, `follow`, `fly`, `bring`, `portal`, `surface`: a walk picks up
  nothing on purpose); DEBUG while a collect runs or during a job that picks up as its work (mining, farming, building:
  their own lines count it). No chat line. Track RF63 (`JOB_OWN_PICKUPS`): a job whose own pickups are few kinds
  (`eggs`: eggs, `shear`: wool, `light`: torches, `breed`, `milk`, `explore`: none) logs any other pickup at INFO (on
  the Realm 2 feathers and a raw chicken came in on `!eggs` with no line).

## The junk rule

Decision [0137](../decisions/0137-junk-never-stored.md). One rule (`skills/inventory/junk.ts`), asked by the room
chore's junk step, the unload ([home.md](home.md) "Junk is never stored"), the collect after a fight and `!unload
junk`. Why: a long build at a site with home chests filled its inventory and then the site chests with what the fight
reflex's kills dropped and the collect picked up (damaged bows, iron and leather armour, iron swords, rotten flesh,
arrows, phantom membranes), so the chests filled and the build's crafts found no room.

| Kind | Junk | Kept |
|---|---|---|
| name | the keeper's junk list (the survival kit's `junk` setting, `DEFAULT_JUNK` in survival/keeper.ts: rotten flesh, poisonous potatoes, string, spider eyes) | bones (bone meal) and gunpowder (rockets): the keeper never drops them; anything a running job wants (a build's bill, a `!get`'s item, a farm's produce) |
| mob gear | bows, crossbows, and swords and armour of the tiers mobs wear or hold (wooden, stone, copper, golden and iron swords; leather, chainmail, copper, golden and iron armour), damaged or not, that the bot picked up as loot ("Own gear and loot" below) | a piece of the bot's own (owned.ts `ownedGearSlots`, passed as `keep`); a name the vault's emergency box lacks (owned.ts `guardedNames`, passed as `protect`); a piece with any enchantment (decision 0166, junk.ts neverSpare); a piece the spare judgement keeps (junk.ts spareGear, decision 0166): per use (an armour slot, the sword, the bow, the crossbow) every piece the bot owns is ranked (the unloader's rank: the armour score, the tool tier; then the uses left, a piece known by name only counting as unworn; then what the bot already has before a candidate), and the first is never spare; what it owns is the armour worn, what it carries, what its carried boxes hold and what the home chests hold; the slots a caller keeps (`keep`: a tool kept for mending, what a running build carries) count as owned and are never judged; a bow or crossbow when none is carried, boxed or at home; one golden armour piece when no other is worn, boxed or at home (junk.ts goldKept, RC16: the Nether trip wears it; the unload keeps it carried: unloader.ts gearKept); a carried one whatever the boxes and the chests at home hold, while none is worn and no other is carried (Track RF17: `CoverPiece.away`, the trip does not look in them) |
| spare plain bows, `mobBow` on (Track RF21) | as mob gear | the join stock: a spare plain bow carried or on the ground with at least `BOW_STOCK_SHARE` (half) of a new bow's uses that no join takes now (`bowJoins`: the kept plain bow is not worn), the most uses first, while the home chests hold fewer than `BOW_STOCK_CAP` 48 bows with the ones kept so (`bowStock`): the unload stores it, the kit joins it later. A bow does not stack, so the cap is in slots and the stock never grows past it. RC21's `!unload` threw away spare plain bows with 301 and 102 uses while the kit joined home bows with about 100; with 41 at home the 301 one is stored now, the 102 one thrown |
| arrows | every arrow when no bow or crossbow is kept; beyond `ARROW_KEEP` (64) when one is; none while `mobBow` is on | up to 64, counted with what the home chests hold; with `mobBow` on never junk, carried or in a chest, whatever bow is carried (`bowGear`: they are the bow's kit; Track BK2: with the only bow carried spent the unload threw 72 away), a pickup up to 64 carried whatever the home chests hold (Track BW2: with 1064 arrows at home, a fight's pickup threw the bow's 57 away), and the ones the unload does not keep stored like loot |
| phantom membranes | beyond `MEMBRANE_KEEP` (8), carried and in the home chests together, and only while no elytra is owned (junk.ts ownsElytra: worn, among the items judged, in `own`, in the carried boxes or the home chests) | every one while an elytra is owned (the renewal's material: the home unload threw 2 away with 240 at home, Track RF4); else 8: two renewals of a fully worn elytra (`!repair` takes 4) |

Diamond and netherite gear, tools (a pickaxe, an axe, a shovel, a hoe), the shield, the trident and the elytra are
never mob gear. With `keepMobGear` on the mob gear rows keep everything.

Where it acts:

- The collect after a fight (the guard and the kill job, `tasks/pve.ts collectAfterFight`) is given a filter: an item
  on the ground that the rule would drop again (judged against the inventory and the worn armour) is not walked to. A
  piece that ranks above the bot's own is picked up. The server still hands over every item within reach of the bot,
  and one kill's loot lies in a heap at the bot's feet: on a test server most of it came in during the fight itself,
  before the collect started (the collect's own count held none of the junk in 3 of 3 runs). So the inventory is
  counted by name when each fight starts (`junkSnapshot`), and after the collect (10 ticks for the last pickup's slot
  update) the junk of every kind that grew since is thrown away (`pve: picked up junk with the drops (...): throwing
  it away`), once more if the walk out of the throw's reach picked more up (at most 3 rounds). With a bow among it the
  line comes after the throw and says what was done (Track RF21, pve.ts `junkDone` over throwJunk's `joined` and
  `dropped`: `... (1 bow): joined 1 bow into the bow kept`, `...; threw away 2 rotten_flesh`; RC21 said `throwing it
  away` for a skeleton's bow it then joined). The filter and the
  throw judge with what the unload judges with: the home chests read and the carried boxes (`HomeLogistics.junkHave`,
  wired as `PveController.junkHave` in chat/commands-home.ts and spread into the builder's filter), and the slots
  `!recover` fetched for a player (items/recovered.ts `recoveredSlots`) as `keep`. Before, the pickup saw only the
  inventory, so the first bow of a fight was "the one bow" and its arrows were kept with it, while the next unload
  would have thrown both.
- Copper armour and the copper sword (Bedrock 1.21.110 on: mobs wear and hold them) are mob gear: armour.ts
  MATERIALS (2, 4, 3, 1 points), tools.ts TIERS 190 and ARMOUR_MAX (121, 176, 165, 143), junk.ts TOOL_RANK 2.5
  (between stone and iron), anvil.ts repairMaterials (copper ingots). Before, a copper helmet was no mob gear and was
  never junk.
- `!inv` tools (survival/index.ts `inventoryTools`) and `!mend status`'s pieces without Mending (mend.ts
  `mendStatusLine`) leave out `strayGear` (junk.ts: a bow or crossbow, the unused mob gear): the bot never uses them,
  so they are not its gear. A Mending bow is still mended and named; a trident is named as before.
- The builder's own pickups (the drops of a dug column, a scaffold or a wrong block: `chat/commands-build.ts
  buildPickupFilter`) pass the same filter, with the running build's items protected, so mob loot lying among the
  drops stays where it is.
- The room chore's junk step (away from the home chests, below the floor) drops it; a piece of mob gear by its slot.
- The unload (at home) throws it away instead of storing it ([home.md](home.md)).
- `!unload junk` takes it out of the home chests and throws it away ([home.md](home.md) "Taking junk out of the
  chests").

Every drop goes through `throwAway` ("A drop stays dropped"): the bot walks clear of it, and the collector never picks
up its own throws. A bot with an armour slot empty puts on a junk piece it takes (better than none): it is then worn,
not thrown, and not counted. Measured: decision 0137 "Measured".

### Own gear and loot

Track RF36 (decision 0137 addendum). B12 meant the junk rule for the worn, plain mob gear a kill drops and a collect
picks up. On the Realm (RC36) it threw away the bot's own crossbow twice (the unload at home, then the farm's deposit
trip; it despawned) and, after a re-kit, the emergency kit's golden chestplate, chainmail helmet and iron sword: each
was spare against what the home chests hold, and nothing said where a piece came from. `skills/inventory/owned.ts`
keeps that record:

- a pickup is the server's `take_item_entity` by the bot (the survival kit's `onTake`); one of mob gear with no
  enchantment that was not the bot's own throw (`ThrownItems`) nor one of the stacks its last death dropped
  (`tasks/after-death.ts` `ownDrop`: the name, the wear and the enchantments of the death's snapshot) is loot. Track
  RF39: every pickup is offered to `ownDrop` first, gear or not, so the death's list loses each stack taken back
- the pickup's slot update comes a tick or more after the take, now and then before it: a rise of the carried count of
  that identity (`gearKey`: the name, the wear, the enchantments) within `LOOT_MATCH_MS` (3 s) of a pickup of that name
  is the loot; the identity is kept, not the slot, so a move within the inventory keeps it
- an identity whose carried count (the main inventory, the armour, the offhand) falls under its loot count loses the
  rest: stored, thrown, worn out; one taken out of a chest later is the bot's own
- `ownedGearSlots` is every main-inventory slot of mob gear that is not loot (of an identity partly loot, the loot ones
  from the end of the inventory: a pickup fills the first free slot). The callers add it to the rule's `keep`: the collect
  after a fight (`pve.ts junkView`), the unload (`planUnload`'s `ownedGear`: never junk but stored or kept as any gear,
  not the `keepGear` that is never unloaded), the room chore's junk step (`RoomOptions.ownedGear`) and the builder's
  pickup filter. Kept slots count as owned, so a mob's iron sword is still spare against the bot's own
- the vault: while it is in use (an emergency box in it, or `autoVault` on), the plain armour and tool names its
  emergency box lacks are protected (`setGearWants` in chat/commands-vault.ts, kept 2 s): stored, for the next fill

With no survival kit (unit tests of the rule alone) nothing is registered and every piece is judged as before. After a
restart every piece carried is the bot's own (the marks live in the process). Unit: bot/test/unit/rf36.test.ts.

### Bows of one kind combine

Skeletons drop worn bows, and the junk rule keeps one plain bow (no enchantment) and throws the rest. Since Track RF11
the spare plain bows are joined into the kept one first while it is worn, in the 2 x 2 crafting grid of the inventory
screen: the game's grid repair (a multi recipe, whose output the server computes: both items' uses left and a bonus of
5 % of the whole, floored, at most new; `combinedDamage` in skills/survival/tools.ts). The recipe index keeps the multi
recipes' network ids (`RecipeIndex.multiIds`, `repairId()` under `REPAIR_ITEM_UUID`), and `Crafter.combine(a, b)` sends
the same requests as a craft: the two bows placed into grid cells 28 and 29, then `craft_recipe` with the join's id,
`consume` of both cells and `place` of the output into the first bow's slot.

- **Which bows** (`bowJoins`, junk.ts, pure): the kept bow is the least worn plain bow in the inventory that is no
  spare; the spares (the junk rule's bow picks) join it most uses left first, as long as the kept one has lost uses
  and the join pays. Track RF22, the rule chosen (`bowJoinPays`): a spare is joined when the kept bow is worn (under
  `BOW_WORN_SHARE`, a tenth, of its uses left: whatever the join loses), or when the join loses at most
  `BOW_JOIN_WASTE` (a tenth of a new bow, 38 uses) past 384 (`bowJoinWaste`: both bows' uses left and the grid's
  bonus over a new bow's); a spare it does not take is skipped (a smaller one may still be joined) and stays a spare:
  join stock with `mobBow` on (RF21's rule and cap, below), else junk. On a Realm the unload joined good spares into a
  kept bow that had lost a single use (a 222 into a 300 lost 138 uses), and the join stock was reached only beside a
  kept bow never used. The bow kit's joins from home (docs/dev/pve.md "The bow") stop at the first join that does not
  pay; the bow taken for it stays carried, and the unload stores it back as join stock. Since
  Track RF12, with no plain bow kept (a bow in the home chests makes every carried one a spare) the spares join with
  each other all the same, into the least worn of them; the joined bow is then thrown or kept by the junk rule as any
  (on the Realm two worn plain bows were thrown whole). A
  join loses every enchantment, so an enchanted bow is never joined, as the kept one or as a spare (an anvil may join
  it later); with an enchanted bow kept, the plain ones are thrown as before.
- **Where**: before every junk throw that holds bows (the home throws and the guard's throw after a fight, both
  through `throwJunk` in chat/commands-home.ts; the room chore's drop). Since Track BK1, with `mobBow` on, also when the
  bow's kit is taken from home: a worn plain bow carried (or the one just taken) gets plain bows from the home chests
  joined into it, one take at a time (docs/dev/pve.md "The bow"). What was joined is not thrown; a join the
  server refuses is logged and the bow is thrown as before. The room chore's line says it (`joined 1 spare bow into
  the one I keep, dropped 0 bow (junk)`).
- **The pickup**: a plain bow on the ground is picked up while its join into the kept plain bow pays (`junkPickup`,
  Track RF22; before RF22 while the kept one had lost any use); else it is judged as any spare (join stock or junk).
  Before Track RF11, a bow more worn than the kept one was left as junk.

Measured on BDS (e2e bow-combine.test.ts on bds-core): the server takes the join and the truth pack reads the
predicted wear, 3 of 3 pairs (300 + 250 worn: 147; 100 + 380: 77; 383 + 383: 363).

## Test presets on a server with cheats

`!test inv <preset>` (owner only, `testMode` on, the op check of `!test`; `bot/src/skills/test/inv.ts`) lets the bot
set its own inventory by slash commands on any world with cheats on where it is an operator (a backup of the Realm, a
test server), so the room cases can be set up without the truth pack. The presets and their replies are in the user
guide, [../inventory.md](../inventory.md) "Test inventories".

How a preset goes:

1. Refused while a trip, a flight, a fight, a test series, another process in control (a room pass: try again in a
   moment) or a skill runs, and while an earlier save waits for its restore. The first reply comes before the command
   returns (the panel's command box shows only what is said meanwhile), and every refusal is one INFO line with its
   reason (`test inv: refused: ...`).
2. The save: every slot with its NBT, the boxes' contents and the worn pieces, in memory and in
   `<tests dir>/inv-saved.json` (a restart keeps it; the restore removes it).
3. The server's count of every item it will clear (`/clear @s <item> -1 0` counts without clearing) must match the
   inventory model, else nothing is cleared. A name the server does not know stays in place.
4. The reply says what stays in place before anything is cleared. The food the bot eats (not rotten flesh and the
   other bad kinds) is not cleared: it stays in its slot and the restore puts its saved count back, so a preset never
   takes the food below what the bot carried ("While a save waits").
5. One `/replaceitem` a slot (`keep` into an empty one, so a pickup meanwhile is not overwritten), under a do-nothing
   user process (taken before the save, released after the last command) so no chore moves items meanwhile; the
   commands paced under the harness's 60 a minute (a preset is about 8 counts and 30 slots in 5 to 9 s; a restore
   within the same minute waits up to 45 s for the limit). The log has a `test inv <preset>: before: ...` and an
   `after: ...` line with the free slots and every count.
6. Then the room chore acts on its own as it would (3 s of quiet, fewer than 4 free).

### What the commands can give back

Measured on BDS 1.26.60 (bds-home), by the bot's own `command_request`:

| Item | A command gives it back? | So |
|---|---|---|
| a plain item (no NBT): food, blocks, drops | yes: name, count, metadata as the data value (a potion's kind) | cleared and restored |
| a firework rocket of duration 1 | yes: `/replaceitem` gives `Fireworks {Flight 1, no explosions}` | cleared and restored |
| a crafted rocket of duration 2 or 3, one with explosions | no | stays in place |
| durability (a tool, armour, the elytra) | yes: the data value is the `Damage` | stays in place anyway: gear, the elytra and the owner's tools are never cleared |
| enchantments | no (`/enchant` works on the held item only, up to the enchantment's level) | stays in place |
| a custom name, any other NBT (maps, books, banners) | no | stays in place |
| a shulker box | an empty unnamed one only, never its contents | every box stays in place |
| the worn pieces, the offhand | (not touched) | never touched |

### The restore

- A slot that held a restorable stack or nothing gets it back by `/replaceitem` (or `air`).
- A slot holding a kept item now (the hotbar puller moved the sword there) is never overwritten: its saved stack comes
  by `/give`. Each kept item of the save claims one slot (by name and NBT without the wear: a new tool has no NBT, the
  same tool after one dig has `{Damage: 1}`), its own with the same wear first, then any slot worn as much or more, so
  the preset's new stone pickaxe goes and the owner's worn one stays; gear of a kind no preset gives, boxes, elytras,
  enchanted or named items that were not in the save stay too: a restore only ever overwrites restorable stacks and
  the presets' own stone tools. The `/give` commands run after every `/replaceitem` (`/give` takes the first empty
  slot, and a later `/replaceitem ... air` could clear it; the rockets preset's box came back into a lower slot its own
  moves had freed, so the stack saved there was given and then lost). Such a restore holds the same stacks with the
  box and that stack in each other's slots.
- The slots to empty go before the saved stacks: with the food in place a preset's stacks can sit beside the slot a
  saved partial stack goes back to (on bds-farm 3 of 8 `full` runs ended with 48 of the preset's cobblestone moved
  onto the owner's restored 16 between two commands); with the empties first no saved partial stack ever sits beside a
  preset's stack of its own item.
- `sweep` is left out (and said) while a kept item of the save is not carried: it may lie on the ground.
- What the room chore put into a box of the save is taken back out. A command can neither give nor clear a box's
  contents, and on the Realm the preset's boxed items (798 cobblestone, 82 coal, 74 raw copper, 46 raw iron and more
  in the bot's bot_loot boxes) stayed after the restore, and the next unload at home put 55 stacks of them into 23 of
  the owner's containers. So after the commands the restore places each box that gained items where the room chore
  places it (`BoxOps.takeBack`, the Supply's box ops under the logistics' lock), takes out exactly what the box gained
  since the save, by item name (`boxedExcess`: an item the box held as much of before is never touched), the box's
  last slots first (a deposit fills the free slots after the box's own stacks), breaks it, picks it up, and a second
  plan puts every slot as saved (the items taken out go by `/replaceitem`: nothing is dropped). Up to 3 rounds when
  the inventory has no room for all of it at once. The box comes back into the first free slot, not always its own
  (on bds-farm a bot_loot box of 12 bone took 14 kinds of the `full` preset, 829 items, and held 12 bone again after a
  48 s restore, in slot 30 instead of 12). A box's items of the same name but other NBT (crafted rockets beside the
  preset's) are told apart only by that order. Kept items moved or gone and changed worn pieces are said too.
- One line before and after in the log; a refused command stops it and keeps the save.

### While a save waits

A preset fills the inventory with made-up items. Until the restore they must not leave the bot for the owner's chests,
and the bot must stay as safe as it was. On the Realm a series ran `fullbar`, which cleared the food and gave none: 19
s later the food chore started (nothing to eat), the bot walked home for food, and the home chore unloaded 55 stacks
of the preset (coal, glass, logs, planks, raw metals, leather, wheat, paper) into 23 of the owner's containers; eight
`!test inv restore` in 11 minutes were refused (another process in control), and neither the panel nor the log showed
it. The rules (one module the movers ask, `bot/src/skills/test/guard.ts`):

| What | While a save waits | Why |
|---|---|---|
| the home chore's unload, spares and tidy jobs, the unload after a `!get` | held until the restore (no job starts; the scans still run, they move nothing) | the incident; held, not restored first: every preset leaves fewer than 4 free, the unload's own trigger, so restoring first would end every preset at home within a second |
| `!unload` | refused: `unload: not now: a !test inv full save from 09:30:31 UTC waits for its restore (!test inv restore first)` | the same items |
| the logistics' deposits (unload, tidy, spares, whoever starts them) | end at once, `held: ...`, nothing walked or moved | a second lock behind the first: no caller is missed |
| the stash step (a `!mine`, `!quarry`, `!gather`, `!get` filling up) | held: the job ends `inventory full` | its chest step puts the job's stacks into the owner's chest |
| the food chore | the restore runs first, on its own, then the chore goes on as before | it hunts away from the spot and walks home; the saved inventory has the food. Food is never held: when no restore can run (testMode off, not an operator, one failed in the last minute) the chore goes as before |
| the guard, the flee, the reflex, the eater, the night shelter | never held | a fight is never held |
| the room chore | runs (at home too: it does not wait for an unload that will not come) | that is what a preset tests |

A walk home after a full quarry still goes (it keeps the bot out of the pit): nothing is unloaded there until the
restore.

**The food stays.** The presets leave the food the bot eats in place, so the food chore has no reason to start in the
first place; gear (the weapon and the armour) stays in place already.

**A restore during a fight waits.** `!test inv restore` while the guard fights (or the flee, the night shelter, a room
pass) waits for the guard to hand back, at most 3 minutes (`RESTORE_WAIT_MS`: long enough for a fight with a few
mobs, short enough that the owner hears back), then keeps the save. A chore below the owner's commands (the food chore,
the home return) is no reason to wait: the restore's hold takes control from it. A series, a flight or the owner's own
command still refuses it.

**The time limit.** A save waits at most 10 minutes (`INV_SAVE_LIMIT_MS`; a fill takes 5 to 9 s, a room pass 2 to 9
s, and the Realm series waited 25 s before its restore), then the bot restores it on its own and says so in chat. A
save from before a restart counts from its own time. With testMode off nothing is sent: the log says once that the
save waits and the unload with it.

## Tests

```sh
pnpm --filter bot exec vitest run --project unit inventory-room room-chore fetch-full place-skill home-logistics home-unloader
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e home-room --silent=false   # bds-home; ROOM_RUNS (default 5)
pnpm --filter bot exec vitest run --project unit inventory-junk                       # the junk rule
BDS_E2E=1 HOME_JUNK=1 pnpm --filter bot exec vitest run --project e2e home-junk --silent=false   # HOME_BDS_* picks the server
pnpm --filter bot exec vitest run --project unit test-inv test-commands
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e test-inv --silent=false    # bds-home; T3_OUT=<file> for the notes
```

- `inventory-room`: the plan over made-up slots: the late-game inventory (36 of 36 with three split stacks; without
  them, 33), an early-game inventory, every rule on its own (keys, boxes, junk, stone, compaction, the home case), the
  lines, the home chore's trigger.
- `inventory-junk`: which mob gear is junk and which is kept (worn and carried tiers, the least worn, any
  enchantment, bows with one stored, `keepMobGear`, a job's items), the name junk (never bones or gunpowder), the
  arrow and membrane caps with the chests counted, the collect's filter and `collectAfterFight` (only this collect's
  junk thrown), the unload's plan (junk never moved, filled or boxed; the chore trigger), an unload that throws its
  junk away, the room step's slots, `chestJunk` and `!unload junk` through the home fakes.
- `home-junk` (e2e): the three cases of decision 0137 "Measured", by the server's own counts (truth:items,
  truth:container).
- `room-chore`: the chore against fakes: the quiet, one step at a time, the log and chat lines, a pre-emption, the box
  it filled taking the next loot, the backoffs, the ask line.
- `fetch-full` and `place-skill`: the farm click and the place skill with 36 of 36, before (no exchange) and after.
- `home-unloader` and `home-logistics` (the spares job): the plan moves only the spare boxes and only into a chest of
  spares; the chore runs it at 5 free, backs off after one that moved none, keeps the boxes and says so once with no
  chest of spares.
- `home-room` (e2e, bds-home, the inventories set slot by slot by truth): the late-game inventory away from home; the
  early game away from home, then stacks of cobblestone given until 2 are free; the place and click faults before and
  after; the late-game inventory at home with chests and a chest of spares; the same at home with 5 free (the spare
  boxes go back, nothing else moves); at home with no chest of spares (the boxes stay, one line).
- `test-inv` (unit): what stays in place, the presets, the preset and restore plans, the runner against a fake server
  (the order of the reply and the first clear, a count the server disagrees on, a refused command, a pickup meanwhile,
  the owner's tool swapped with the preset's, the status line's bytes); "While a save waits": no preset takes the food
  below what was carried (each preset, food in the hotbar too) and the restore is exact after the bot ate, refusals
  said at once and logged, a restore that waits out a fight and one whose wait runs out, the time limit (and a save
  from a file), `restoreFirst` for the food chore, the held lines once a save; the boxed items taken back out (only
  what each box gained) and the line when they cannot be. `supply-recovery`: `takeBack` takes only what is asked, the
  box's last slots first, and picks the box up again. `home-logistics`, `stash`, `food` and `test-commands`: the home
  chore, the deposits, the stash step and the food chore under a waiting save, and the guard on the afk registry.
- `test-inv` (e2e, bds-home, by the bot's own commands): each preset on an owner's inventory (worn netherite, an
  enchanted sword, a pickaxe, the elytra, a fireworks box, a named box, loose rockets, food): the kept slots and the
  preset's stacks by the server's own inventory read, a room pass (fullbar: the place skill's exchange), the status,
  the restore with every slot and count as before; a refusal while a user process runs and a second preset refused
  (each one INFO line). Then: the food chore asking to run while a save waits (the food cleared by a command: the
  restore goes first, on its own, the food is back, no hunt), a restore during a fight (two zombies summoned at
  difficulty easy: it waits, then runs), the time limit (shortened to 20 s), an unload due at home (the chests
  unchanged for 25 s, `!unload` refused), a carried bot_loot box holding 12 bone under the `full` preset with
  `dropStone 0` (the room pass boxes the preset's items into it; after the restore it holds 12 bone again and every
  carried count is as saved). Every preset case checks the boxes hold what they held; and the Realm's hotbar (the box
  exchanged with the fireworks box, `T3_PRESETS=v1d` runs only those cases) and the early preset's drop left lying 60
  s idle and through a fight's collect.
- `thrown`, `collect` (the bot's own throws), `survival` (every drop announced) and `supply` (the box census): a drop
  stays dropped, and the box is followed through an exchange.
