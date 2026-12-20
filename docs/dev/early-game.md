# The early game: how it works

What the bot does on a fresh survival world when it starts with nothing: the obtain job behind `!get <craftable>` and
`!get kit`, craft chains, the night shell, the iron age (a furnace, smelting, cooked food, iron tools and armour), the
shaft, the furnace wait, the bed, wear and setbacks, the starter farm, other ground, dusk and the shell's blocks, the
way home and the morning after, the mine's dangers and two archers at the work. What a player types and sees:
[../early-game.md](../early-game.md). The decisions:
[../decisions/0098-day-one-from-nothing.md](../decisions/0098-day-one-from-nothing.md) (the obtain job, craft chains,
the night shell), [../decisions/0099-iron-age.md](../decisions/0099-iron-age.md),
[../decisions/0100-shaft-furnace-bed.md](../decisions/0100-shaft-furnace-bed.md),
[../decisions/0101-wear-and-setbacks.md](../decisions/0101-wear-and-setbacks.md),
[../decisions/0102-starter-farm.md](../decisions/0102-starter-farm.md),
[../decisions/0103-early-chain-other-ground.md](../decisions/0103-early-chain-other-ground.md),
[../decisions/0104-dusk-shell-blocks-creeper-end-line.md](../decisions/0104-dusk-shell-blocks-creeper-end-line.md),
[../decisions/0105-starter-farm-water-seeds.md](../decisions/0105-starter-farm-water-seeds.md),
[../decisions/0111-way-home-and-morning.md](../decisions/0111-way-home-and-morning.md),
[../decisions/0112-early-leftovers.md](../decisions/0112-early-leftovers.md) (the shell's open sides, the cook's fuel,
sheep for the bed, a step lost to flights),
[../decisions/0117-early-leftovers-round-two.md](../decisions/0117-early-leftovers-round-two.md),
[../decisions/0119-mine-dangers.md](../decisions/0119-mine-dangers.md),
[../decisions/0120-two-archers-at-the-work.md](../decisions/0120-two-archers-at-the-work.md). The runs each rule rests
on are in the decision's "Measured" part.

The fresh-world numbers were measured on BDS 1.26.60.6 (itzg/minecraft-bedrock-server 2026.10.2): default-generated
worlds (the first a forest with stone under it near spawn; then plains, a desert, a snowy spruce taiga, mountains and
a river bank), difficulty normal, the daylight cycle and mob spawning on, the bot alone with an owner in spectator mode
far away, a freshly generated copy of the world for every run. The e2e cases run on a flat, peaceful test server with
the truth pack.

## Files

| Path | What |
|---|---|
| `bot/src/skills/craft/chain.ts` | `planChain(index, targets, slots, opts)`: the crafts that make the targets from what is carried (planks, sticks, a crafting table first), and the raw materials still missing; `chainText`, `carried`; a tag cell tries the kinds a recipe makes from what is carried (`tagCandidates`) |
| `bot/src/skills/craft/table-spot.ts` | `tableSpots`: where a crafting table may be set down next to the feet (a cover such as leaf litter is cleared first; a wall cell dug out when no cell is free, `dig`); `clearableCover`, `canHarvestCarried` |
| `bot/src/skills/craft/crafter.ts`, `bot/src/chat/commands-craft.ts` | `!craft` runs a chain in its process; the table spot rule; the job's tables (`holdTables`, `ownTables`, `sweepTables`), the wider pick-up of a dug table's drop, the job's own table used with no clear line (`ownTableInReach`) |
| `bot/src/skills/items/obtain.ts` | `nextAction(index, targets, slots, opts)`: the next command towards a set of targets (gather, mine, hunt, food, craft, furnace, smelt, cook, bed) or why there is none; `EARLY_KIT`, `IRON_KIT`, `minedBlockFor`, `pickaxeFor`, `canHarvestWith`, `foodCarried`, `itemAlias`; the fuel rule, soft targets, worn items counted; the `bed` step (`last`), `noDyeRecipe`; `gatherCommand` (`!gather` asked for the total) |
| `bot/src/chat/commands-kit.ts` | `ObtainController`: the obtain job behind `!get <craftable>` and `!get kit`; `registerKitCommands` (after `!get` and the crafter); the herd walk for a hunt, a soft hunt capped; the worn-tool stop in a mine step; the held tables and their sweep; the death handling (`afterDeath`, `deathReturn`); `coalNearOutsideBase` (the fuel rule's coal outside the base); `duskDue`, `nightPause`, `refillDue`, `refill`; the wait for the morning (`jobMorning`), `ObtainController.nightPaused`; the craft tried again (`OBTAIN_CRAFT_RETRIES`), the cook or smelt tried again (`OBTAIN_COOK_RETRIES`), the wait for health (`OBTAIN_HEAL_HEALTH`, `OBTAIN_HEAL_MS`, `OBTAIN_HEAL_WAITS`), the step limit (`OBTAIN_MAX_STEPS` 40); the end line's notes; the wiring (`jobDusk`, `shellBlocks`, the blocks chore, the kept end line) |
| `bot/src/chat/commands-get.ts` | `!get`, `!get stop`, `!get status` (which names the obtain job's end line) |
| `bot/src/chat/kit-night.ts` | the job at dusk: `shelterPlan`, `herePlan` (where the night is spent), `DUSK_STOPS`, `beforeDusk`, `stepProgress`, the ports `ObtainNight`, `ObtainBlocks` |
| `bot/src/chat/kit-morning.ts` | the morning rule: `morningBlock`, `nearestHolding`, `censusText`, `MORNING_SUN`, `MORNING_BURN`, `MORNING_NEAR`, `MORNING_MAX`; the walk out (`MORNING_WAY_RADIUS`, `MORNING_WAY_MS`) |
| `bot/src/chat/kit-search.ts` | the hunt's search walk (`huntLegs`, `standAt`, `ObtainController.search`) |
| `bot/src/chat/kit-flights.ts` | the flights in a step (`StepFlights`); the ports `preempt`, `seen`, `position`, `standY` |
| `bot/src/chat/chat.ts` | `Chat.sayKept` (a line kept past the rate limit) |
| `bot/src/tasks/night-shell.ts` | `NightShell` (`nightShell`): walled in at an open shelter after dusk, a side dug open at dawn; `roofOver`, `shellExit`, `enclosedSpot` (a roofed spot the body can walk to), `shellStepOut` (out of a shell over a hole) |
| `bot/src/tasks/night.ts` | `NightSafety.shell` (the hooks: inside after dusk; before the walk home at dawn); `NightSafety.wantsControl` (control kept while the night shell is still shut after dawn); `NightSafety.retryNow`; `NightSafety.hold` (the dawn waits in the shelter; `HELD_DAWN_MS`); a refused walk says why |
| `bot/src/skills/survival/seal.ts`, `bot/src/skills/place/place.ts` | the shell's cells: `faceSupports` (a support or a brace before a cell with no face), `openCellsText`; `clickableBlock`, `clickableName` |
| `bot/src/skills/survival/shell-blocks.ts`, `bot/src/tasks/shell-refill.ts` | the shell's blocks: `refillCell`, `refillCells`, `refillBlocks`, `shellShort`; `refillDeps` (the base, the shelter's ground, the walk out), the `blocks` process, `BlocksChore` (`blockschore`) |
| `bot/src/skills/food/smelt.ts` | what a furnace makes of what (`SMELTS`, `PLANNED_SMELTS`), which block takes what (`cookerTakes`), `smeltTicksOf`, `fuelItems`, `smeltableCounts` |
| `bot/src/skills/food/furnace.ts` | `placeFurnace`: a furnace set down where the cooker looks (by home, or next to the bot); `furnacesCarried`, `furnaceReasonText` |
| `bot/src/skills/food/cook.ts` | the cooker: `inputs`, `limit` and the block kind for a smelt (the furnace's container, fuel and output as for food); `planFuel` (one kind that covers the batch), the second fuelling (`COOK_REFUELS`); the smelt opens its own furnace first (`prefer`) |
| `bot/src/tasks/process/smelt.ts`, `bot/src/chat/commands-smelt.ts` | `SmeltJob`, `SmeltProcess`; `!furnace`, `!smelt`, the cook step's furnace (`cookFurnace`); placed furnaces recorded and offered, `SmeltControl.held` / `collect` |
| `bot/src/tasks/smelt-shell.ts` | `SmeltShell` (`smeltShell`), `smeltOutlastsDay`, `shellStandCell`, `smeltShellBrace` |
| `bot/src/skills/mine/miner.ts` | after a timeout the closest ore's touching vein is skipped with it; the rescan log says why each known ore was not taken (`goneWhy`) |
| `bot/src/skills/mine/branch.ts`, `bot/src/chat/commands-explore.ts` | branch mining walks out of the base first (`leaveBase`, `baseExits`, `BASE_EXIT_MARGIN`; `BranchHost.protectedArea`) |
| `bot/src/skills/combat/combat.ts`, `bot/src/skills/combat/reflex.ts`, `bot/src/tasks/pve.ts` | the blade strike (`PveRules.bladeStrike`; docs/dev/pve.md "The blade strike"); `workThreat` (`workGuard`) |
| `bot/src/tasks/creeper-rise.ts`, `bot/src/tasks/work-archers.ts`, `bot/src/skills/combat/hostiles.ts` | `creeperRise`; `workArchers`; the one archer list |
| `bot/src/skills/survival/bed-place.ts` | `placeBed`, `bedSpots`, `sheepForBed`, `bedsCarried`; the walk's refusal named |
| `bot/src/tasks/process/bed.ts`, `bot/src/chat/commands-bed.ts` | `BedJob`, `BedProcess`; `!bed [status]`, `bedControlOf` |
| `bot/src/skills/food/finder.ts`, `hunter.ts`, `bot/src/tasks/process/food.ts`, `bot/src/chat/commands-food.ts` | the hunt's `keep` (the bed's sheep) |
| `bot/src/skills/items/wear.ts` | `usableSlots` (the inventory without the tools the worn-tool rule refuses), `wornTools`, `replacedBy`, `toolKind` |
| `bot/src/skills/items/placed.ts` | `PlacedBlocks`, `placedOf(task)`: the furnaces the bot set down (`FURNACE_RECALL` 64) |
| `bot/src/skills/items/death-return.ts` | `deathReturnPlan` (whether and how long to walk back to a death spot), `stacksRecovered` |
| `bot/src/tasks/process/recover.ts` | `RecoverProcess` (`recover`: the walk back and the pick-up), `WorkProcess` (the job's `tables` sweep) |
| `bot/src/skills/farm/plot.ts`, `setup.ts`, `bot/src/tasks/process/farm-new.ts`, `bot/src/chat/commands-farm-new.ts` | `!farm new` (the plot, its work), the farm chore (`farmFood`), bread ([../farming.md](../farming.md) "A starter farm") |
| `bot/src/skills/nav/navigator.ts`, `bot/src/skills/nav/digway.ts` | a walk whose body is shut in digs out (`digOutShutIn`, `DIG_OUT_MAX_BLOCKS`; [../pathfinding.md](../pathfinding.md) "Shut in") |
| `bot/src/skills/nav/reach.ts` | a refused walk says why (`walkFailWords`; the furnace step, the bed step and the night rule ask the navigator) |

## From nothing: the obtain job

An item the `!get` catalog does not know but a recipe makes, or a smelted item (`iron_ingot`), starts an obtain job.
`!get kit` (also `kit early`, `kit starter`) asks for the early kit (`EARLY_KIT`): a crafting table, a stone sword,
pickaxe and axe, 16 cobblestone kept (the night shell's 10 cells, pillars) and 6 food. `!get kit iron` (`iron kit`)
asks for the iron kit (`IRON_KIT`, "The iron age"). The job is a loop (`nextAction`, then the command, then again):

1. Every target carried: done. Food counts any item the bot eats that is not a bad or emergency food. Worn items count
   as carried, for the targets and for a step's gain.
2. Everything can be crafted from what is carried: `!craft <first short target> <n>` (its chain is crafted with it).
3. Else the raw materials missing: logs (any kind) by `!gather <n>`, cobblestone and the catalog's mined items by
   `!mine <block> <n>`, wool by `!kill sheep <n>`. A block no carried tool harvests (stone with a bare hand) gets its
   pickaxe first: the pickaxe joins the targets ahead of the rest, so the logs for both come in one trip (stone needs a
   wooden pickaxe, iron ore a stone one, diamond ore an iron one: `pickaxeFor`; the iron pickaxe through smelted
   ingots). Logs first, then a target the inventory can make now (the pickaxe), then mining, then hunting. A smelted
   target adds the furnace, fuel and smelt steps ("The obtain job smelts").
4. Food last: `!food <n>`. With some food carried, a food step that gets nothing (no animals left near) ends the job as
   done with the count (`food 4 of 6`). In the stone kit no food at all is a stop; in the iron kit food is soft.

Each command runs as the owner's own line (the replies, `!stop`, `!status` work as typed by hand). The job waits for the
process it started (`OBTAIN_START_MS` 1500 for it to start: a refusal starts none; at most 10 minutes a step,
`OBTAIN_STEP_MS`; 40 steps, `OBTAIN_MAX_STEPS`: a step the job cuts itself at dusk does not count), then plans again
from the inventory. It ends:

- done: `get kit: done in 124 s, 7 steps (gather 4, ...)`;
- a step that got nothing: `get bed: stopped after 30 s, 2 steps: !kill sheep 3 got nothing (kill sheep: 0/3, no more
  within 32 blocks)`;
- `!get stop`: `stopped get kit after 2 steps (at !mine stone 24)` (its process is stopped too);
- an owner command that moves the bot or starts other work (`!goto`, `!come`, `!stop`, `!mine`, ...): `get kit:
  stopped by !goto after ...`;
- nothing to do: `get stone_sword: already carried`, or the reason there is no way (`no recipe for ...`, `no way to get
  iron_pickaxe yet: it needs iron_ingot, ...`).

`<colour>_bed` names the bed item (`!get white_bed`, `!craft white_bed`; the item is `bed` on Bedrock): three wool of
one colour and three planks, at a table.

The end line gathers what happened on the way as notes (`replaced the stone_pickaxe (worn)`, `used the furnace at x y
z again`, `picked up the crafting table`, `paused for 1 night`, `dug the night shell's blocks`, `looked for sheep: ...`,
a step's flights) and, with soft targets dropped, `short: <items> (<the step that fell short>)`. It goes out kept past
the chat rate limit ("The end line").

### Craft chains

`!craft <item> [n]` with too little of an ingredient that a recipe makes from what is carried crafts that first, in the
same process (one `!stop` ends it all). The rules (`planChain`):

- What is carried is used first; only the shortfall is crafted, and a step's surplus (12 planks from 3 logs) stays for
  the next.
- A recipe never consumes its own output or an item on the way to it (no loops), depth 5 at most.
- A 3 x 3 recipe with no table carried or standing near adds one crafting table (4 planks), counted once for the chain
  and not consumed: the crafter places it and picks it up. This holds with every material carried too: `!craft
  furnace` with no table crafts the table first (`!craft` and the job alike).
- A tag cell (any planks, a stone tool material) tries the kinds carried, most first, then the kinds a recipe makes
  from something carried (spruce planks with spruce logs carried: `tagCandidates`), then a default (`oak_planks`,
  `cobblestone`), then the rest the server knows, six kinds at most. Kinds are not mixed in one cell's count.
- What no recipe makes from what can be had is missing and named as the item (`cobblestone`, never the tag
  `stone_tool_materials`). With `raw` given (the obtain job), a recipe that would need something that cannot be
  gathered, mined or hunted is not chosen: `iron_pickaxe` is missing `iron_ingot`, not the iron block an ingot unpacks
  from.
- Tools, armour, food and the flight kit are never ingredients (`neverConsume`); `craftReserve` holds.
- The obtain job never dyes: a recipe with a dye in it is left out of its plans (`noDyeRecipe`). The server's full
  recipe set re-dyes every wool colour and every bed from the others, and planning through all of them blocked the
  event loop 15 to 53 s before a step while the wool was missing. `!craft` alone still plans with every recipe.
- An ingredient of a recolouring recipe (white wool from red wool and bone meal) is made without recolouring again,
  and one search keeps what each step left, by the item, the count, the depth and everything else it reads: the same
  plans in milliseconds where the whole search over the dyes took seconds ([design.md](design.md) "The panel's heavy
  work").

The refusal says what would be crafted first and, when the obtain job could get the rest, `!get <item> gets it all`:
`craft: no cobblestone for stone_pickaxe (3 cobblestone missing; it would craft 1 crafting_table, 4 stick first; !get
stone_pickaxe gets it all)`.

### The crafting table spot

A table has no lid, so the crafter does not look for a shulker box's cell (an empty cell with air over it), which a bot
that has just felled trees, among leaf litter with leaves over it, does not find. The rule (`tableSpots`):

- the 12 cells round the feet at the feet's height (the four sides, the corners, two out), free ones first, nearest
  first;
- the cell empty (air or a replaceable plant), or a cover a hand clears at once (leaf litter, petals, a flower, a tuft,
  a sapling, a mushroom; never leaves, liquids, containers or anything a click opens), which is dug first;
- a full solid top under it, not a built block and not a container; not in the body;
- when no cell passes (a one-wide tunnel whose open cell a furnace took), a wall cell is dug out: one of the four sides
  at the feet's height, a natural block a carried tool harvests (stone, dirt, deepslate, ...), never a built one, with
  a full top under it, no falling block or liquid over it, and no liquid or unloaded cell next to it or under it. In
  e2e (a one-wide stone tunnel, the furnace in its open cell) `!craft iron_pickaxe` dug a side cell and crafted in 5.6
  to 6.3 s.

When the ring has no cell (a room floored with planks: every cell by the feet stands on a built block), two more tiers
come before `no_table`:

- `tableSpotsNear`: the cells within `TABLE_SPOT_NEAR` (6) of the feet, at the feet's height or one up or down,
  outside the ring, by the same cell rules (natural ground under them), nearest first. The crafter walks to the first
  three in turn (`getToBlock`, reach 3, within a near bound) and sets the table down from where it stands (the ring
  there first, else the cell itself): `craft: no free cell next to the bot on natural ground: the table went 1 off at x
  y z after a short walk`.
- The ring again with built floors allowed (`tableSpots(..., { builtFloor: true })`; containers still not, no wall
  dug): `craft: no natural ground near for a crafting table: set down on the built floor at x y z (picked up again
  after the craft)`.

Measured on bds-home (a plank floor round home): planks 2 round, the table went 1 off onto the grass and the craft took
7.7 s with the walk; planks 9 round, the table stood on the planks by the feet, 5.9 s; on 02007377 both `no free cell
next to the bot`, `no_table`.

### Which face of a table

The crafter's `visibleFace` (and `visible`) checks every face the eye is in front of (`look.ts facesFacing`: the face
toward the eye first, as `faceToward` names it, then the others by how far the eye is past their planes), each by a
0.2-block ray from the eye to the face's centre and to 4 points 0.3 along it; the first clear one is clicked and looked
at. The server takes a click on any face the player can see. At a Realm home (Realm check 48) a table's top, the face
toward the eye, was under a furnace and its west side a chest; its south face was clear. The top-only check found the
table `not visible`, the crafter wanted its own, found no cell on the planked floor, and `!get silk_touch_pickaxe`
ended `crafting 1 enchanting_table made 0 (no table)`. A table every face of which in sight is covered is still not
used.

### A step lost to flights

The job counts the flights while a step runs (`chat/kit-flights.ts`): the flee process holding the body, their time,
and the hostile kinds within 24 then (`FLIGHT_MOBS_NEAR`).

- Every step's record carries them: `!gather 4: 0 of 4 logs in 182 s: 6 flights took 141 s (skeleton)`, as a note in
  the end line.
- A step is ended as mostly flight when all of these hold: it has run 120 s (`FLIGHT_STEP_MIN_MS`), it gained fewer
  items than one every 30 s (`FLIGHT_GAIN_MS`), it had 3 or more flights (`FLIGHT_MIN`), and 40 % or more of its time
  went on fleeing (`FLIGHT_SHARE`). The job then stops with `get oak_planks: stopped after 121 s, 1 step: !gather 4: 0
  of 4 logs in 120 s: 25 flights took 70 s (skeleton); the step was mostly flight`.
- The share alone is not the measure: the flights are short (about 3 s each), and the walk back to the tree between
  them is lost as well.
- A step that still gets its items goes on, flights or not. A gather that works gets a log every few seconds. "Nothing
  gained for 120 s" was tried first and missed a run that took 2 logs in 180 s (33 flights, 97 s fleeing).
- When the bot flees is not changed. Before the rule, skeletons in the shade under spruce paused a gather flight after
  flight until its 10 minutes ran out, and the end line said `stopped by the step's 10-minute limit (!gather 2) after
  600 s`, with nothing about the flights.

### `!get status` after a job

An obtain job that ended after the last plain `!get` is the last:
`get: idle (last: get stick: done in 1 s, 1 step (craft stick 4))`, cut at 160 characters. Before, `!get status` named
the last plain `!get` (`get: idle (last: 8 oak_log via !gather 8)`). While a job runs: `get kit: step 3 !mine stone 24: ... (52 s)`; while it waits out a night
the step is its phase (`paused for the night`, `waiting for the morning to clear`, `waiting for health`).

## The first night and the night shell

The night rule walks the bot to its shelter at dusk and holds it there (docs/survival.md). A shelter an owner sets with
`!shelter set` is a point; on open ground it is no shelter: skeletons shoot the bot from beyond reach while zombies
close in. With the shell off the bot died in each of 4 measured nights; with the shell closed, in none of 7 (decision
0098).

### The night shell (`nightShell`, off by default)

With `!set nightShell on`, once the night rule has the bot inside its shelter after dusk (`NightSafety.shell`):

- under the open sky only: nothing but air, or a tree's leaves and logs, in the 24 cells over the head (an unknown cell
  counts as a roof); a shelter under a roof is a real one and is left as it is (`night shell: a roof over the shelter
  (oak_planks at y 70): not walling in`, once a night). The canopy rule came from a shelter under an oak, leaves 2 over
  the head, which the first rule (nothing solid over the head) took for a roof;
- with throwaway blocks for every open cell (cobblestone first, then dirt and the other kinds the mob-proof shell
  uses); short, it says so once a night and stands in the open (`night shell: 0 throwaway blocks for 10 open cells;
  standing in the open`);
- it places the mob-proof shell (`skills/survival/seal.ts`): the four cells round the feet, the four round the head,
  the cell over the head (with a support for it first on open ground): 10 blocks; a solid cell is left as it is; never
  the dig-in; under a leaf canopy the leaves hold the roof (9 blocks, no support);
- a cover in one of those cells (leaf litter, a flower, a tuft: the table spot's `clearableCover`) is dug first: it
  takes no block and gives the cell over it no face;
- at most two tries a night (a cell a mob stands in);
- at dawn, before the walk home, it digs one side open: the feet and head cells of the side farthest from the
  hostiles, only cells it placed itself (a wall that was there is never dug). The rest stays; the next night it places
  that side again (2 blocks) and its own roof does not count as a roof. A new shelter forgets the old shell;
- standing in a hole, no side opens at the feet (every side's feet cell is a wall that was there): the way out is a
  step up through a side. The shell digs that side's head cell, its own roof over the head and its block over the
  side's head cell, where they are: the shell's own blocks only (`shellStepOut`). Without it a shelter in a one-deep
  hole opened one head cell and the bot stood under its own roof with no step out (`no move from the start`);
- with a hostile within 16 at dawn it stays shut, checked each second, until none is or 90 s (1800 ticks,
  `NIGHT_SHELL_DAWN_WAIT`: the clock near 800, the sun up and the undead burning) have passed; the walk home waits with
  it (`night shell: 1 hostile(s) within 16 at dawn: shut for up to 90 s`, then `clear after 7 s: opening`). A dawn the
  morning rule already held 90 s or longer opens at once ("The morning after").

The shell walls the four sides and the roof, not the corners: a spider bit the bot 6 times through them in one
measured night. On a flat test server it walled in 2.4 to 4.4 s after the clock went to dusk and was out and home 4.0
to 4.9 s after dawn.

### The night shell's open sides

A block goes in only against a face, a solid neighbour the server lets the bot click. Air, a plant, a crafting table
and a furnace are not faces: the last two open on a click. Placed in a fixed order, a cell with no face beside, under or
over it got `no_face` on every try: on a river bank whose ground one side of the shelter is one lower (grass at the
floor's height minus one, a tuft over it), that side's feet cell and the head cell over it stayed open
(`seal: 8 block(s) placed, 2 cell(s) still open (0 0 -1, 0 1 -1)`); a crafting table in a feet-ring cell (the job's
own table by the shelter) left the head cell over it open.

The rule (`faceSupports`, every shell: night, smelt, the reflex's seal): the cells are taken in an order where each has
a face, in the world or in a cell placed before it.

- A feet-ring cell over a step down gets a support under it first: up to 2 deep, bottom-up, when the lowest has a face.
  One support is enough for any drop, because it touches the block the body stands on (`night shell: walled in, 11
  block(s) placed`).
- A cell over an interactive block gets a corner brace at its height, beside it, when that cell is free and faced
  (`walled in, 10 block(s) placed`: the brace and 9 cells).
- On open ground nothing changes (10 cells).
- The faces are the world's own (`SealDeps.face`, the nav grid plus the block's name).
- With only the shell's own 10 blocks and a support needed, the shell is placed as far as the blocks go (the cell
  planned last stays open) instead of being refused. A blocks refill digs 10, so such a bank stays one short.

A shell that does not close names each open cell and why:
`night shell: 2 cell(s) open (x y z no_face, x y z no_face), 8 block(s) placed`, kept as `NightShell.lastOpen`.

### A death in the night

After a death in the night the bot respawns, the night rule takes it back to the shelter, and the shell refuses (`night
shell: 0 throwaway blocks for 10 open cells; standing in the open`). With `shellBlocks` on, the blocks chore digs 10 the
next morning ("The shell's blocks"). Nothing is built for the night itself: a dig needs the bot out of the shelter cell
for 10 to 30 s, at night, with the mobs that killed it near, and whether that is safer than standing guard at the
shelter was not measured (the only measured night deaths were arrows at an open shelter). The safest answer with the
rules that exist is the bed: after a death the respawn is by the bed, and the night rule sleeps there with no blocks at
all.

## The iron age

From the stone kit, one command gets iron tools, a shield, a bucket and the armour the ore allows: `!get kit iron`. Its
parts are commands of their own.

| Command | What it does |
|---|---|
| `!furnace` | sets a furnace down where the cooker looks; crafts one from 8 cobblestone first when none is carried (its table chained); one standing there already: nothing placed |
| `!furnace status` | the furnaces the cooker would use |
| `!smelt [item] [n]` | walks to that furnace (setting one down first when none stands there), puts the input and the fuel in, waits, takes the output; `!smelt` alone smelts everything smeltable carried; the item is the metal (`iron`), the raw item, the ore, the ingot, `sand` or `cobblestone` |
| `!get furnace` | an obtain job: crafted if needed, then set down |
| `!get iron_ingot [n]` | an obtain job: raw iron mined, the furnace, the fuel, the smelt (also `gold_ingot`, `copper_ingot`, `glass`); `!get iron` still mines raw iron |
| `!get iron_pickaxe`, `bucket`, `shield`, `iron_sword`, `iron_helmet`, ... | an obtain job through the ingots; a pickaxe tier needs the one below |
| `!get kit iron` (`iron kit`) | an iron pickaxe, an iron sword, a shield, a bucket (9 ingots); the four armour pieces as soft targets (24 more ingots, the best points per ingot first); a soft bed last ("A bed"); 16 cobblestone kept; 6 food |

### The furnace and where it stands

The cooker looks for a furnace within 16 of home, or of the bot when no home is set. `placeFurnace` puts one there:
with a home the bot walks within 3 of the home point and sets it down next to its feet, without one next to where it
stands. The cell is the crafting table's (a free cell round the feet, a cover cleared first, a wall cell dug last; see
"The crafting table spot"). A furnace that stands there is used; a second is never placed. A furnace set down stays:
near home it is the home's furnace from then on. The furnaces the bot set down are remembered for the run ("Wear and
setbacks").

### Smelting: the bot waits by the furnace

A furnace smelts an item in 200 ticks (10 s); a smoker takes food only and a blast furnace raw metal and ore only, each
in 100 ticks. A blast furnace that stands where the cooker looks smelts the ores and raw metal first, the furnace the
rest after (Track SB1, docs/dev/food.md "Cooking in a furnace or smoker"); never one that is part of a machine or holds
what the bot did not put there (Track SB2); the bot never makes one. `!smelt` keeps the
furnace's container open for the whole smelt and takes the output when the input is used up: 33 raw iron is 5.5 minutes
standing there. The other way (put the input in, walk off to the next step, come back) needs a second trip and a
furnace nobody else uses in between; it is not built. A flee or a guard fight closes the container; the furnace smelts
on, and when the smelt resumes the bot goes back to that furnace first, even with nothing left to put in, waits out
what is still in it and takes the output (before, a flee 78 s into a smelt of 33 left them all in the furnace and the
resumed smelt ended `smelted nothing`).

Fuel goes in for the items in the input: coal 8 items, planks and logs 1.5 (the cooker's rule). Charcoal is not made: a
log is 8 items as charcoal but 10 s in the furnace first; as 4 planks it is 6 items at once.

### The obtain job smelts

A smelted target adds these steps to the job, after everything is mined:

1. The raw input of every target, mined in one `!mine` step (33 iron ore for the iron kit; a stone pickaxe first).
2. The furnace: crafted (`!craft furnace`, 8 cobblestone), then set down (`!furnace`).
3. The fuel, the cheapest that is near, for the smelt and the raw food carried together:
   - what the later crafts leave of the fuel carried now (planks a craft would make from a log are not counted: the
     furnace may burn that log first, and the next craft's `!gather 1` then found no tree; the planner crafts the
     planks before the smelt);
   - else coal when a coal ore is known within 24 blocks (`COAL_NEAR`), outside the base ("Other ground"), and a
     carried pickaxe harvests it (`!mine coal_ore n`, one coal 8 items; the kit's pickaxes can wear out on the iron,
     and a job once stopped on `!mine coal_ore 2 got nothing (... no tool in the inventory harvests coal_ore)`);
   - else planks from the logs left (`!craft oak_planks n`);
   - else logs (`!gather n`).
4. `!smelt raw_iron n`, then the crafts. Once a furnace stands, raw food carried is cooked (`!cook`) before the food
   is counted.

The armour pieces are soft targets: when the mine step comes back short, each piece the iron carried no longer covers
(the tools, the shield and the bucket first, then the boots, then the rest) is dropped, and the end line names them and
the step that fell short. A mine step that reaches the 10-minute step limit while soft targets are asked ends with what
it got instead of stopping the job.

```
get kit iron: done in 274 s, 14 steps; short: iron_chestplate, iron_leggings, iron_helmet (!mine iron_ore 33 got 13); steps: mine iron_ore 33, ...
```

The food stays soft in the iron kit with none carried: the bot eats the stone kit's food during the mine and the smelt
(a quarter of an hour), and a hunt that then finds nothing ends the job done with `food 0 of 6: !food 6 got nothing
(...)` instead of stopping it. The stone kit keeps its rule (no food at all is a stop).

Worn items count as carried, for the targets and for a step's gain: the armour pass puts a crafted piece on and the
shield goes to the offhand right after its craft (read as nothing gained, the shield's craft once stopped the job).

`cookFurnace` (on, the food group): `!cook`, and the food hunt when the bot is within 64 of home or has no home, set a
cooker down when raw food waits and none of the bot's own stands near; one carried, from the home chests, or crafted
from 8 cobblestone (the hunt keeps the 16 the night shell needs; `!cook` uses any). Near home it goes down by the
smelter's spot rules and is picked up after the cook (Track RF62, docs/dev/food.md "The cook near home runs as a
smelt"). Off: a free cooker near home only, else the raw food is kept.

A goto that times out with no segment blacklists the closest ore; the miner also skips the ores touching a timed-out
one (the same block, Chebyshev distance 1) for the rest of the run
(`mine: 3 iron_ore touching x y z skipped for this run with it`). Without it, 3 more ores of one vein timed out the same way and took 8 of the step's 10 minutes.

### The fuel

The furnace's fuel slot takes one kind. `planFuel` takes the best kind that covers the batch alone; when the slot runs
empty with input left, it is fuelled again from what is carried (up to 3 times, `COOK_REFUELS`), and `no fuel` comes
only when nothing is carried that burns ([food.md](../food.md) "Fuel for the whole batch"). Before, the job counted the
kinds together: with 6 raw beef, 3 planks and 2 logs it counted 7.5 items of fuel, the cooker put in the 3 planks (4.5
items), cooked 4 and said `cook: no fuel (...) (cooked 4 cooked_beef first)` with the 2 logs still carried. Now:
`cooked 6 cooked_beef ... (63 s, fuel 3 oak_planks, 2 oak_log)`, with `cook: the fuel ran out with 2 beef left:
fuelled again`.

## A mob at the top of a shaft

A walk that has to go up where there is no step pillars: it jumps and places a block under its feet, the block item in
the hand. In a one-wide shaft (the mine step's own, or any hole) a mob that comes down from the top stands on the bot's
head, out of the flight's reach. The reflex (docs/pve.md "The reflex") struck it with what the hand held: a block or
the fist takes 0.9 from a zombie's 20, so the zombie lives through 20 strikes and more (on a fresh world a death by
day: 20 to 0 in 6 s, 14 strikes with the cobblestone, no way out).

The rule (`PveRules.bladeStrike`, on): a reflex strike made with a block, a digging tool between digs or nothing in the
hand is made with the best sword or axe in the hotbar, and the hand goes back for the job's next action (docs/pve.md
"The blade strike"). A stone sword takes a zombie in 3 or 4 strikes. The other ways (stop climbing, a block over the
head) are not built: they change every pillar the walk makes; the strike changes only what a strike already made hits
with.

## The furnace wait

A smelt of 33 is 5.5 minutes; started late in the day it runs into the night, and the bot stands in the open the whole
time. Two ways out:

- **Leave.** With a home or a shelter set, the night rule takes the bot there at dusk (docs/survival.md); the furnace
  smelts on without it, and the smelt resumes after: the bot walks back to that furnace, waits out what is left in it
  and takes the output. No new code: this is the night rule and the smelt's resume (decision 0099). With neither set
  there is nowhere to go. The night process keeps control while its shell is shut after dawn
  (`NightSafety.wantsControl`): it used to let go during the shell's dawn wait, the smelt then planned its walk from
  inside the shell (`cook: furnace ... unreachable`) and the job ended with the ingots in the furnace. The smelt
  resumes once the side is dug open.
- **Wait inside a shell (`smeltShell`, off by default).** With no home or shelter within 16 of the furnace, a smelt
  that will not end before dusk (200 ticks an item plus 400, against the ticks left before 12000: `smeltOutlastsDay`)
  or one started by night waits walled in: the bot steps onto a cell next to the furnace (`shellStandCell`: a side at
  its height with feet and head free and a full top under it), builds the mob-proof shell round itself (the furnace is
  one wall, so it still opens), smelts, then digs one side it placed open: at once by day, at dawn by night (with a
  hostile within 16 then, after up to 1800 ticks, as the night shell). The cell over the furnace has no face to place
  against but the furnace's top, and a click there opens the furnace: a brace goes on its diagonal first, against the
  head-ring block (`smeltShellBrace`; without it, 6 placed and that cell, the roof's support and the roof open). 10
  blocks; a pause (a flee, the night rule) leaves the shell standing for the resume. It builds and digs, so it ships
  off.

## A bed

The night process sleeps in a bed within 8 of the shelter or home (or at the `bed` waypoint), from 12542 to 23459, and
a bed skips the night when everyone online sleeps (docs/survival.md).

| Command | What it does |
|---|---|
| `!bed` | sets the bed carried down where the night rule finds it: by home (the bot walks within 3 of it first), else by the shelter, else where it stands (and sets the `bed` waypoint there unless one is set); by day it clicks it once so the respawn point moves there; one standing there already: nothing placed |
| `!bed status` | the beds where it sleeps and the beds carried |
| `!get bed` | an obtain job: 3 wool of one colour from sheep (`!kill sheep 3`), planks, the craft, then `!bed` |
| `!get kit iron` | ends with a soft `bed` step, planned once the iron, the armour and the food are met or dropped (made and set down when the sheep are there; else `short: bed`) |

Rules, for any world:

- **The spot** (`bedSpots`). Two cells side by side next to the feet (the foot 1 or 2 out, the head one further, on one
  of the four sides), both free or holding a cover the hand clears (leaf litter, grass, flowers), a full top under
  both, a free cell over both, not water or lava. The bot faces from the foot to the head and clicks the top of the
  block under the foot.
- **The spawn point.** A click on a bed by day is refused (`tile.bed.noSleep`) and the server moves the spawn point to
  it anyway; `!bed` makes that click right after placing.
- **The wool.** A sheep killed drops 1 wool of its colour; a bed takes 3 of one colour. With fewer sheep than that
  within 32 the job walks to the nearest flock it remembers (the food hunt's herd memory, up to 200 away; two walks at
  most, `OBTAIN_HERD_WALKS`), then hunts again.
- **The food hunt leaves them** (`sheepForBed`, the hunt's `keep`). With no bed where the night rule looks and none
  carried, the food hunt leaves 3 wild sheep less the wool already carried (of the colour with most), on top of
  `foodLeave`.
- **No shears.** A shear gives 1 to 3 wool and keeps the sheep, but shears are 2 iron the iron kit puts in armour.

### Sheep for the bed

The server sends a player the mobs within about 64 to 80 blocks (on the flat test server sheep 39 and 65 off were sent,
80 to 192 not), so the herd memory holds only those the bot came that near, and a mark is where a sheep stood then. On
fresh worlds sheep stand alone or in twos, spread over 100 blocks and more; a desert may have none within 256. A look
of 32 misses most of them. Four ways were weighed:

- a wider look: the server sends mobs only within its range, so a wider radius sees none of the far ones;
- string to wool (4 string, `minecraft:string_to_wool`, in the server's recipes): an early bot carries no string;
- a reply that says how far it looked: kept, but on its own it finds no sheep;
- a bounded search walk by day: chosen.

**The search walk (`chat/kit-search.ts`).** A hunt for a job's material that got none, with no remembered herd left to
walk to, searches once a job in the shape of the farm's water search:

- legs 96 out (`HUNT_SEARCH_OUT`) along +x, +z, -x and -z, 32 at a time (`HUNT_SEARCH_STEP`), at most 300 s
  (`HUNT_SEARCH_MS`);
- after each step it looks at the mobs the server has sent; the first of the kind seen is walked to (when it is more
  than 24 off, `HUNT_SEEN_NEAR`) and the hunt runs again;
- a leg that moves less than 8 is given up for the next;
- the steps are the job's own `!goto` steps, so `jobDusk` ends them at dusk (the job searches again by day) and the
  flight count covers them;
- the end line says how far it looked: `looked for sheep: walked 412 along the axes in 240 s, none seen` or `..., one
  seen 71 off`.

A flock within the server's range is in the herd memory already, and the herd walk reaches it (3 of 3 in 31 to 35 s
with a flock 70 off); the search is for one past it.

## Wear and setbacks

The obtain job used to end short or stop on things that were not the world's: a pickaxe worn out in the mine step, a
second table or furnace crafted where one stood, a death in any step (decision 0101).

### Worn tools

The worn-tool rule (`toolWearLimit`, default 10 uses left; a Mending item at `mendAt` is set aside the same way) is what
the digger and the miner use to pick a tool, but two gaps let a worn tool through: the digger takes the selected slot
when every tool is refused, so a worn pickaxe already in hand digs on; the miner's composite mode (the default) checks
the pickaxe only when no candidate is left. So a mine step ran its pickaxe to the end (in e2e a stone pickaxe with 13
uses left mined 5 iron ore and ended with 8 left), and the planner counted it as carried and never replaced it. Now:

- **The plan leaves worn tools out.** `nextAction` plans on the inventory without the items the rule refuses
  (`skills/items/wear.ts` `usableSlots`). A pickaxe under the limit is not a pickaxe for the plan, so the planner's own
  pickaxe rule crafts the cheapest one that harvests the block (3 of the kit's cobblestone and 2 sticks for a stone
  one) before the step that needs it. A worn tool is never an ingredient. It stays carried.
- **The job ends a mine step at the limit.** While a mine step runs, the job compares the usable pickaxes with those at
  the start of the step. Once none harvests the step's block any more, it stops the step, and the next plan replaces
  the pickaxe and mines the rest. The job does this, not the miner, so plain `!mine` is unchanged.
- **A step cut short that way caps nothing.** A short mine step drops the soft targets (the iron kit's armour) the
  material no longer covers. It does not when the step ended on wear. A worn-out step that got nothing does not end the
  job either.
- The end line says it: `replaced the stone_pickaxe (worn)`.

### The job's tables and furnaces

- **The table stands between the job's crafts.** While a job runs, the crafter keeps the table it sets down standing
  (`holdTables`: `crafting table kept at x y z for the next craft`) and walks back to one within 16. The plan counts the
  table as carried, so the kit's own table target crafts no second one. Before a step that walks off (gather, mine,
  hunt, food) and when the job ends, the job walks to the tables it left within 24 (`TABLE_SWEEP`) and picks them up
  (`picked up the crafting table`). Within 16 of home (`TABLE_HOME_KEEP`) a table stays, as the home's own (`the
  crafting table stays by home`). A table whose drop did not come into the inventory is looked for again, wider and
  for longer (6 blocks and 200 ticks, after 3 and 100). A job stopped by the owner leaves its table.
- **The crafter clicks a table that still stands once more before it gives up.** Four crafts in 5 s at the held table:
  the armour pass moved the new shield to the offhand at the moment of the fourth click, which went unanswered
  (`craft: made no bucket (open_failed)`).
- **The furnaces the bot sets down are remembered** (`skills/items/placed.ts`), per task, for a run. The smelt offers
  one that still stands within 64 of the bot (`FURNACE_RECALL`), together with the cooker's own within 16, and opens it
  first (`prefer`). With no home set, the walk to the coal used to cost a second furnace. The end line says `used the
  furnace at x y z again`. `!furnace`, `!cook` and the cooker's own set-down (`cookFurnace`) still look within 16 only:
  when the memory was first shared with them, `!cook` saw a furnace 40 off, set none down, then found none within its
  16 (`cook: no furnace or smoker within 16 blocks of home`).
- **Fuel into a burning furnace.** `!cook` opened the furnace 1.3 s after the smelt there, while it still burned, and
  the fuel move was refused (`cook: place 3 oak_planks 9 -> furnace_fuel 1: 50`): the smelt leaves a plank in the fuel
  slot, the beef going in lights the furnace, which takes that plank as the fuel move naming it goes out. A retry 10
  ticks later did not end it (the refusal put the plank back in the model). The fuel goes in before the input and a
  refusal keeps the server's slot (docs/dev/food.md "Fuel before the input").

### A death in a job (`deathReturn`, off by default)

A death stops the step's process. The job keeps its state (targets, steps, notes) and the inventory as it was just
before the death; it waits up to 120 s for the respawn (`OBTAIN_DEATH_WAIT_MS`).

- **Off:** the job ends `stopped by a death (cause) after T, N steps (at !step)`, names the furnace that holds a stopped
  smelt, and points at the setting (`!set deathReturn on walks back for the drops`).
- **The world keeps inventories** (the game rule `keepInventory`, read by `world/game-rules.ts` from `start_game` and
  `game_rules_changed`; `ObtainDeaths.kept`): nothing dropped, so `deathReturnPlan` never walks back (`kept`, first of
  its rules, by day or night). On: the job goes on from the respawn (`died ...; I kept my things (the world keeps
  inventories): going on with the job`). Off: the end line says it kept its things instead of the walk-back advice. An
  unknown rule (not received) counts as off.
- **On:** the job holds the afk task's walk home after the respawn (`respawnClaimed`). Once the respawn has settled, it
  walks back by the normal nav as the `recover` user process (the flee, a guard fight and the night process take the
  body from it) only when all of these hold (`deathReturnPlan`):
  - the death spot is known and not in the void;
  - the cause is not the void (`dropsLost`: everything fell out of the world); after lava or fire it goes with
    `partly` (what fell in burned; in a measured small pool 3 of 7 stacks were thrown clear and lay there), and the
    walk-back line says so;
  - it is day, with 1 200 ticks of daylight left;
  - the spot is within 160 blocks of where the bot respawned;
  - the walk, at 3 blocks a second, ends before the drops despawn (`dropClockMs`): items despawn 5 minutes after they
    fall, but only while a player is near enough for their chunk to tick (the server's simulation distance; measured:
    with a player 250 blocks off the items lay 426 s and were gone 297 s after one came near). `DROP_ACTIVE_RANGE`
    (128 blocks, more than that server's tick distance of 4 chunks, so a wrong guess errs on the clock running) is the
    range taken: a respawn farther off means the clock stood still,
    and only the walk's last 128 blocks count. A respawn within 128 blocks counts the time since the death as before. The walk budget is what is left
    plus the part of the walk outside the range;
  - fewer than 2 returns in this job.

  It picks the drops up within 8 of the spot (20 s at most). If a smelt was stopped, it then goes back to that furnace,
  waits out what is inside and takes the output, putting nothing more in. The job goes on from the inventory:
  `recovered G of O stacks in S s (lost ...); smelted ...; going on with the job`. When it does not go, the end line
  says why (`not going back: it is night or near dusk ...`) and the walk home is made. With `shellBlocks` on, the
  shell's blocks are dug first after a death the job goes on from.

## The starter farm

`!farm` works a field that exists; `!farm new [n]` makes a plot (a hoe, seeds from grass, water, a fence), and the farm
chore (`farmFood`, off) harvests it and bakes bread before the hunt runs. The command and its rules are in
[farming.md](../farming.md) "A starter farm", "Water for the plot" and "Seeds"; the fresh-world days are in decisions 0102
and 0105. What the early game rests on:

- Near a fresh spawn the animals feed the bot for three days (no hunger death in the trials), but each hunt takes the
  herd near home with nothing growing back.
- Wheat grows a stage on a random tick, with a chance that moist farmland about triples; on BDS the night is slept
  through, so the crops grow by day only, about 10 minutes of game time a day. A dry plot gives no ripe wheat in three
  days; a watered one gives the first on day 3 or 4 and about a loaf a day from day 4. The seeds of each harvest go
  back in, and the chore's seed top-up plants every cell by day 6.
- While food is short, a farm run starts only when the ripe crops and the wheat carried make a loaf (3); the hunt goes
  first until then (`8 food points carried (< 10), 5 crops ripe`). With one ripe crop enough, a bot walked out 7 times
  in three days for 11 wheat.
- `farmFood` stays off: the farm does not feed the bot in its first week, and the field it leaves on day 6 feeds it
  from then on.

## Other ground

The chain was first measured on one forest, then on plains, a desert (sand to the horizon, the nearest tree 50 blocks
off), a snowy spruce taiga (snow layers, powder snow), mountains (spawn on a slope at 64 to 147 high) and a river bank
(water on three sides) (decision 0103). Rules for any world:

- **The base round home is never dug, and a step that needs the ground plans outside it.** An owner sets home where
  the kit ended, so the iron kit's mine step starts inside `protectRadius` (48). Branch mining walks out of the base
  first (docs/mining.md "Branch mining", the start row: `leaveBase`, `baseExits`) and digs away from home; the fuel rule
  counts a coal ore only outside the base (`coalNearOutsideBase`: with home set and the bot by the furnace, that is no
  coal within 24, and planks or logs burn instead). The miner's rescan log says why each known ore was not taken
  (`goneWhy`).
- **Any wood.** A planks (or other tag) cell tries the kinds a recipe makes from what is carried before the default
  oak: spruce logs make spruce planks ("Craft chains").
- **`!gather N` is a total.** With no chest the gather ends once N logs are carried, so the job asks for the logs it
  carries plus the ones it needs (`gather 4` with 2 carried gets 2: `gatherCommand`). The job's step list shows that
  total.
- **The job's own table is used where it stands.** A table the crafter set down itself within reach is used again even
  when no line from the eye to a face it can see is clear (any face counts: "Which face of a table"), as when the line
  to its nearest face crosses a block (a table in a notch of a pit: the click that
  opened it when it was set down needs no line): `craft: our table at ... has no clear line to its face: used as it
  stands`. Other tables still need the line.

## Dusk, the shell's blocks, the end line

Arrows by dusk and night killed most fresh-world bots: in a job's step that ran into the evening, and in the nights
alone, where the night shell had no blocks after a death (decision 0104). A job now waits out the night, keeps the
shell's blocks, and keeps its end line when the chat rate limit is full. The creeper that killed one bot in a mine step
is in [pve.md](../pve.md) "A creeper in reach" (measured; the rule built for it ships off).

### Dusk (`jobDusk`, on)

- **The step ends at the night rule's dusk** (time of day 12000). While a step that walks or waits runs (a mine, a
  gather, a hunt, the food step, a smelt, a cook, a walk to a herd: `DUSK_STOPS`), the job ends it at dusk (`duskDue`).
  A craft, the furnace step and the bed step are short and run on; the pause comes before the next step.
- **The job keeps its state** (targets, steps, notes, what fell short) and says where the night is spent: `get kit
  iron: paused for the night at step 6 (mine iron_ore 33: 15 of 33), at the shelter 10 64 3; resuming at dawn`
  (`stepProgress`). `!get status` says `paused for the night`.
- **It waits** (`nightPause`, polled each second, `NIGHT_POLL_MS`) until the night is over and the night process has
  let go of the bot (asleep in a bed: the night is skipped; walled in: the shell's dawn wait; with `jobMorning` on, the
  morning rule).
- **At dawn it goes on by itself**: `get kit iron: dawn: going on (paused at !mine iron_ore 33)`. A smelt ended at dusk
  left its input in the furnace, which smelted on; the job takes the output first (`...; smelted 8 iron_ingot in the
  furnace at x y z`). Then it plans again from what is carried. The end line carries `paused for 1 night`.
- A step ended at dusk caps nothing, is no dead end and does not count against the step limit. A job started by night
  runs on and pauses at the next dusk. A death or the owner's `!get stop` ends the wait as it ends a step.

**Where the night is spent** (`shelterPlan`, `herePlan`), in this order:

1. a bed where the night rule sleeps (`autoSleep` on);
2. the shelter, or home when no shelter is set (the night rule's shelter is set to home for the night and put back at
   dawn). With `nightShell` on the bot walls in there as an idle bot does;
3. with neither set: the nearest enclosed spot the bot can walk to (`enclosedSpot`; `in the roofed spot at x y z`): a
   full floor, a roof that is no tree within 6 over the head (`ENCLOSED_ROOF`), and at most 2 of the 8 cells round the
   feet and the head open (a tunnel's end, a niche). It is looked for by a flood over cells a body stands in, 12 blocks
   round the feet (`ENCLOSED_RADIUS`) and 8 up and down, so a pocket behind rock is never chosen;
4. else where it stands, when the night shell will wall in there (`nightShell` on, its 10 blocks carried, the open sky
   over it: `walled in where it stands (x y z)`); the night rule's shelter is that cell for the night and unset again
   at dawn;
5. else nowhere: the job works on tonight as it did before and says so at its end (`worked through a night (nowhere to
   shelter)`). Standing still all night in the open, or in a cave, is no safer than working.

When the night rule gives the walk to its shelter up (3 tries), the place is chosen once more from where the bot is (3
to 5 above); with nowhere there either, the pause ends and the job goes on (`the shelter is out of reach and no roofed
spot is near: going on tonight`; the end line notes `worked through a night (the shelter out of reach)`).

The step the job ends cancels the walk the night rule began in the same second. That try does not count
(`NightSafety.retryNow`): the walk starts again at once, where it used to say `night: shelter unreachable
(interrupted), attempt 1/3; staying put, retry in 60 s` and leave the bot in the open for that minute.

`jobDusk` is on by default: with a shelter, a home or a bed the body does at night what the night rule did with it
before (the walk there, the hold), and with none of them and no shell the job runs on as before. What it changes for a
bot with a base: a `!get` job at dusk walks home (with only home set, it used to work on) and goes on the next morning
instead of ending in the night. It does not keep arrows off a bot at an open shelter: that is the night shell's part
(`nightShell`, off) with its blocks.

### The shell's blocks (`shellBlocks`, off)

The night shell places 10 throwaway blocks on open ground (its 9 cells and the roof's support, `SHELL_BLOCKS`) and
stands in the open with fewer. A death drops them all. With `!set shellBlocks on` the bot keeps 10 (cobblestone, dirt
and the other kinds the shell places):

- **Where they come from** (`refillCells`). The ground near the bot, within 10 blocks, nearest first: dirt kinds by
  hand (grass, dirt, podzol: a dirt block each), natural stone kinds with a pickaxe the worn-tool rule allows (stone,
  deepslate, andesite, diorite, granite, tuff, sandstone). Sand and gravel are not dug (no kind the shell places).
- **Which cell** (`refillCell`). Its top is open (air, a plant, a snow layer), and it lies on a surface: at least 3 of
  the 4 cells beside the one over it are open, so the floor of a hole is never dug and every hole stays one deep. Never
  under or next to the feet, never a cell a liquid touches, never a built block (planks, bricks, cobblestone: what
  someone set down), never within 4 of the night rule's shelter (the shell needs its floor), never in the base (the
  navigator's protected area: `protectRadius` round home).
- **Inside the base** nothing qualifies: the bot walks out of it first, by branch mining's ways out (the line from home
  through the bot at `protectRadius` + 3, then 45 degrees either way: 3 tries), and digs there (`blocks: inside the
  base (48 round home): walking out to x z before digging`).
- **When.** A job digs them from 1 200 ticks before dusk (`REFILL_LEAD`) when it is short (once a day; it ends its step
  for it: the `blocks` step, `refillDue`), first after a death it goes on from (`deathReturn`), and before its end line
  (`dug the night shell's blocks`, or `the night shell N blocks short`). With no job running, the blocks chore
  (`blockschore`) digs them by day when nothing else runs and no hostile within 16 can reach the bot or shoot it
  (`BLOCKS_THREAT`, Track CT1: docs/dev/survival.md "The mend chore"; `!goals` shows `not now: ...`): after a
  respawn it comes before the walk home, and a death in the night is made good in the morning (`blocks chore: 0 -> 10
  shell blocks, 10 dug`). A refill that ends short waits 5 minutes.

It is off by default because it digs the ground on its own (one-deep holes, 10 a refill at most, outside the base).

### The end line

A job's end line (`get kit iron: done ...`, `stopped ...`, `failed ...`) goes out through `Chat.sayKept`: when the chat
rate limit is full, or the bot is not spawned (a death, a reconnect), the line is kept and sent as soon as a slot frees,
in order. At most 4 lines are kept, each for 2 minutes; the same line is kept once. A kept line is a reply (or an
alert when tagged so): it goes before the job steps waiting, after the newest step of its own job, and is never dropped
for them (docs/chat-style.md "Which line goes first"). Seen once on a fresh world: a job's `stopped` line and its last
step's reply in the same second, and the owner saw neither.

## The way home and the morning after

Three things the dusk rule left (decision 0111): the walk home from the mine was refused at once, bots died in the first
minutes of the day after a night, and no iron kit finished within a run.

### The walk home from the mine

**Why it was refused.** The mine step's own walks dig and place: one digs straight down to an ore under its feet and
pillars back up, another drops down a cut it made. The walk that comes next is another caller's and plans as every goto
does: no place moves, and a dig way of at most 12 natural blocks. From inside the shaft that is an exhaustive search of
a closed pocket, and the goto ends `unreachable` within a few ticks (`no path (exhaustive search, 1 nodes expanded): no
move from the start ...`). The miner's own way back (`returnUp`, which may dig) is a walk of its own that the job's next
step takes the body from. It is not the staircase of branch mining (that one has steps of 1 and is walked), not the
base's protect rule, not unloaded chunks and not a search limit. Seven refusals, each asked again offline on the run's
own world cache with every later dig and placement undone, all looked the same: the body 5 to 36 under home's level in
a shaft or a cut, the plain search `none` after 1 to 29 nodes, the 12-block dig way `none` after 495 to 2 658, and a
way out of 13 to 61 dug blocks.

**The rule.** A goto whose last level ends in an exhaustive `none` over loaded world is shut in, and plans once more
with a dig way of 128 blocks (`digOutShutIn`, `DIG_OUT_MAX_BLOCKS`; [pathfinding.md](../pathfinding.md) "Shut in": `goto:
shut in (...): no way out on foot or with 12 dug blocks; digging out, up to 128 natural blocks`). The dig way's rules
hold: natural terrain, nothing in the base, nothing beside a liquid or under gravel or sand, no place moves. It follows
the setting `digWay` (on). A block dug on the way out of a pit counts as progress for the goto's timeout (a budget of
ticks without getting a block nearer the goal; a stair gains a block every two or three digs, and one walk home once
ended `furnace: the walk home failed (timeout)` after 36 blocks of its stair).

**A walk that fails says why** (`walkFailWords`). The furnace step, the bed step and the night rule ask the navigator
why a walk was refused and say it: `furnace: the walk home failed (unreachable: no digging in the
base (protectRadius))`, `night: shelter unreachable (unreachable: budget: the searches or the walk ran out before the
goal), attempt 1/3`. `budget` is a search's limit; `world` means nothing gets there.

### The morning after

**When the undead burn.** The night rule's dawn is 23000. Six undead summoned on an open plain at 22900 (three zombies,
three skeletons, nobody near, their health read every second): the first fire damage came at 23446 (the three
skeletons), 23494 and 23640 (two zombies); three were gone at 23867 and one at 39 of the next day. One skeleton walked
down into a cave at 12 health and lived. One zombie never caught fire in 3200 ticks. So on open ground the sun starts at
about 23460 (the tick a bed stops taking a sleeper) and is done by about 60; in shade, in water or underground nothing
burns at all, and a creeper, a spider, a witch or a husk never does.

**What stands round the shelter at dawn.** The truth pack's list of every mob within 48 of the bot, asked every 5 s from
600 ticks before dawn to 2400 of the day: the crowd is 16 to 32 blocks off, not at the door (within 16: 0 to 2 on plains
and at a river, 2 to 7 in a desert), and it does not thin out by itself: as many stood within 32 when the job went on as
before dawn, because what is left by then does not burn (creepers, spiders, husks, a witch) or stands in shade or
water. Where the bot goes first is its mine, 31 to 135 blocks from home, straight through that ring.

**What the other rules do with a morning.**

- The night rule lets go at 23000. A night shell stays shut while a hostile is within 16, for 90 s at most, then opens
  the side away from them. Both happen before anything burns.
- Without the morning rule the job goes on the moment the night rule lets go, and its step walks at once: the mine step
  50 to 90 blocks to where it was. Trip readiness (eat and heal under 14, no trip by night without a chestplate) is
  asked by `!come`, `!follow`, `!kill` and the walks of the PvE layer, not by `!mine`.
- The reflex strikes what comes within reach under every step (a zombie takes 3 or 4 strikes of a stone sword, a
  creeper 4). The flight on foot starts under 8 health (`fleeHealth`) and takes the body from the step
  (`mine: paused`); the step goes on when it ends. Guard is off unless the owner turns it on.
- **An archer** out of reach gets no answer from the flee until the health is under 8: with a blade carried the flight
  does not start for it earlier, and nothing walks at it (`workGuard`, "The mine's dangers", now fights a lone one).
- **A witch** is not a night mob: she does not burn and does not leave. With guard on and a blade she is the first
  target within 12 (docs/dev/pve.md "The witch, by kit"); with guard off, as a job runs, the reflex strikes her only within
  reach, the potion side step runs for a splash it sees coming, and the flight starts under 8 health, which her poison
  has by then (`workGuard` now fights her). A flight or a guard fight takes the body from the step and gives it back; no
  step waits for a witch to be gone.

**The rule (`jobMorning`, off).** A job that waited out a night goes on only once (`morningBlock`):

1. the sun is up: the time of day has reached `MORNING_SUN` 23460 (`morning: waiting (the sun is not up)`);
2. the undead it burns are gone: `MORNING_BURN` 600 ticks later, 60 of the day (`the undead are burning`; a mob seen
   burning counts as burning for 2.5 s, `BURNING_MS`);
3. no live hostile is within `MORNING_NEAR` 16 blocks of the bot, burning or not (`a creeper 9 blocks off`:
   `nearestHolding`);
4. or `MORNING_MAX` 3000 ticks have passed since the night rule's dawn (2000 of the day, 150 s). A mob that is still
   near then is not leaving by itself, and the job says so: `dawn: going on after 150 s (the morning did not clear:
   witch 4 blocks off)`. The bound also runs on the wall clock, so a server whose clock stands still does not hold the
   job for ever.

The log gets a census of what stands within 32 (`MORNING_CENSUS`, `censusText`) at dawn and when the job goes on. Until
then the night rule keeps the bot where it spent the night (`NightSafety.hold`: `dawn: staying in the shelter for the
morning (...)`): a night shell stays shut, the walk home at dawn waits, and no other process takes the body. A night
shell has a dawn wait of its own (shut while a hostile is within 16, 90 s at most); a dawn that was held 90 s or longer
(`HELD_DAWN_MS`) has waited for it, and the shell opens at once, on the side away from what is near. So the longest
morning is the rule's 150 s, not 150 and 90. A clear morning costs 53 s of the 650 between dawn and dusk. The rule
waits and nothing else: it digs and places nothing and changes no fight rule. It asks only about a job that paused for
the night (`ObtainController.nightPaused`); an idle bot's dawn is as before.

**Why these numbers, for any world.** Leaving at 23000 is leaving by night: nothing has burned yet, at the shelter or on
the way (one run found 7 zombies and 3 skeletons at full health at its mine, 77 blocks from where it had spent the
night, 30 s after dawn). From 60 of the day what stood in the open is gone. 16 blocks is the range an archer or a witch
hits from and the night shell's own dawn radius. What the rule cannot do is clear what does not burn, or stands in shade
or water: it holds for it up to its bound and then goes.

**Off by default.** Every measured run had the night shell on, and the night shell is off by default: without a shell
the rule would hold the bot in an open shelter while a hostile is within 16, and no run looked at that. With
`nightShell` on it is the cautious choice (`!set jobMorning on`).

### The iron kit to its end

Watched to its end line over two nights, an iron kit met four faults that were the job's; the job now handles them:

- **The craft in the mine's last cut.** The mine step ends where its last ore was, in a cut one cell wide; the job's
  next step crafts the furnace there. The crafter digs a side cell of stone for its table where it can, never a falling
  block or a cell under one; in a cut with gravel beside it, it found no cell (`craft: no free cell next to the bot for
  a crafting table`), or set the table under the cut's floor and could not open it, and twice the server refused a
  craft at a table there (`request_failed status 49`). A craft step that ends `no_table`, `open_failed` or
  `request_failed` with nothing made is tried again, twice a job at most (`OBTAIN_CRAFT_RETRIES` 2): the table is
  picked up, and when the place is the fault (the first two) the bot walks home first, where the furnace step and the
  smelt are anyway (`crafted again at home after no room for a table`, `crafted again after a table that did not
  open`). A refused request is tried where the bot is (`crafted again after a refused request`). A craft typed by hand
  in such a place still ends `no_table`.
- **A mine step that stopped `health low`.** The miner ends under 8 health. The job used to end there with the bot alive,
  having cut its targets as if the ore were short. It now waits for the health to come back to 14
  (`OBTAIN_HEAL_HEALTH`; up to 180 s, `OBTAIN_HEAL_MS`; twice a job, `OBTAIN_HEAL_WAITS`; a witch's poison holds the
  health at 1 for up to 45 s, then about 4 s a point) and plans again, capping nothing; the kit eats and the flee rule
  runs as ever (`waited for health after a step that stopped for it`).
- **The step limit.** A fresh world's iron kit over two nights needs more than 24 steps (two pickaxes worn out and
  replaced, stone for the furnace, a craft tried again, the food cooked in three goes). The limit is 40
  (`OBTAIN_MAX_STEPS`; the early kit takes 6 to 9, the iron kit from a full early kit 12 to 14) and a step the job cuts
  itself at dusk does not count.
- **The walk home's timeout**: a dug block counts as progress ("The walk home from the mine").

## The walk out, a paused gather and the cook retried

Three faults the morning rule and the dusk rule's runs left (decision 0117), each reproduced first as an e2e case in
`early-round2.test.ts` and in unit tests.

### A gather after a stopped pause

The afk task keeps one gather task (`GatherWoodTask`) for every `!gather`. When the flight on foot takes the body, the
gather is paused (the process manager's `halt('pause')`). A gather stopped while it was paused (the job's flight rule
ends the step, `!get stop`, `!gather stop`) kept its pause, and the next run sat in its loop waiting for a resume that
never came (`processes gather 0/2 logs (find, 0 trees)`, nothing logged after its start, for 90 s). A gather paused by
the night rule and stopped there did the same.

The rule: a run never inherits a pause; the gather's start and stop clear it.

### The cooker's timeout

The furnace's batch time and why a cook said `timeout` are in [food.md](../food.md) "The batch's time". In short: the cook
put in 1 plank for 2 beef with 6 logs carried, had no second fuelling and read the deadline before the fuel; the fuel
plan ("The fuel") takes the logs now. What was left is a race: a true shortage whose last item runs into the deadline.
It now says `no fuel (cooked 1 cooked_beef first)` with the cooked and the raw beef carried and the furnace empty.

**The job.** A cook or smelt step that gained nothing and said `timeout in the furnace` or `request failed` is tried
once more (`OBTAIN_COOK_RETRIES` 1), as a craft is (`OBTAIN_CRAFT_RETRIES`): the cooker takes what cooked and the input
back first, so the step starts clean at the same furnace. `no fuel` is not retried.

### The walk back out (`morningWay`, off)

The ring 16 to 32 blocks from the shelter is as full when the job goes on as before dawn, and the job's first walk is to
its mine, 31 to 135 blocks off, straight through it. No new fight rule and no change to when the bot flees. Three ways
were weighed:

- a longer wait for creepers only: the mornings that ran to the bound were held by zombies in shade, husks, skeletons
  and witches as often as creepers, and a wait does not move them;
- the next step starting with what is near in its line: it says, and changes nothing the body does;
- the navigator's own mob avoidance, wider for the walk out: chosen. The navigator prices a cell near a hostile
  ([survival.md](../survival.md), `avoidMobRadius` 4: melee reach and a margin, capped per mob) and keeps it passable, so a
  way round is taken when one exists and a goal inside a zone is still reached.

**The rule.** With `morningWay` on, when a job that waited out a night goes on, its walks plan with the mob avoidance at
`MORNING_WAY_RADIUS` 16 (an archer's and a witch's reach, the morning rule's own `MORNING_NEAR`) for
`MORNING_WAY_MS` 120000 (the two minutes the morning's damage is counted in), then it is put back (`morning: the walk out keeps 16 blocks
from hostiles for 120 s (near: zombie 15)`; the end line notes `walked out wide of the hostiles after a night`). An
owner's radius already 16 or wider is left as it is. It applies after every night the job waited out, not only when
something stood near the shelter: a plan prices the hostiles the bot knows when it plans, and a mob at the mine 90
blocks out is in no census at the shelter. Limits it keeps from the avoidance: a mob more than 3 blocks above or below a
cell is not priced, and a mob the server has not sent yet is not known. It ships off: it changes no fight or flee rule
and costs seconds, but its gain on real ground is a wider berth (the nearest hostile on the walk 5.6 blocks against
3.1, medians), not fewer deaths; the goal it walks to does not move.

## The mine's dangers

The deaths after the morning were at the mine, not on the walk: an arrow and a witch's potion while mining, a creeper's
blast as the bot dug its own pillar down onto it (a zombie at the foot too, struck first by the reflex), and a fall in a
flight after two skeletons at the shelter's door had shot the job as it went on (decision 0119; the rules are in
[pve.md](../pve.md) "A job at work and the shooters" and "A creeper under the feet").

In the scenes built from them the bot knew each mob from the first tick after it was summoned (6 to 17 blocks off);
nothing was missed, the rules chose not to act:

- With guard off nothing fights at range: the reflex strikes what comes in reach, and the flee starts below
  `fleeHealth` (8). Under fire the work went on until the flee, then the job walked back to its ore and was shot again
  (2 to 11 flights a minute).
- The flee leaves a witch the bot "fights first" (`firstTarget`) alone, a rule written for guard on; with guard off
  nobody fought her, so she was neither fought nor run from.
- A creeper cannot climb. It waits at the foot of a pillar the walk dug down, and lights when the body comes to about 3
  blocks over it. The reflex strikes it as it comes in reach: most runs took 1.6 or less, a few took 17 to 18.6.
- At the door, the reflex struck the near skeleton in reach before the shell opened; the job then went on under the
  other's arrows.

Two settings (`workThreat` in `tasks/pve.ts`; `tasks/creeper-rise.ts`):

- **`workGuard`** (on by default): guard's own fight for a job at work while guard is off: a witch the bot fights first,
  and a lone archer that shoots at it (it aims at the bot or hit it in the last 10 s, in sight) from 16 or less, at 14
  health or more; a fight on an archer ends when a second comes within 16. A fight on two archers was tried and
  dropped: the first died, the second shot the bot during the approach, the damage was as with no fight and nothing was
  mined; counting only the archers that aimed let a second fight begin at 12 health, and one run of 5 died. `workGuard`
  is not worse in any scene and better in three (the witch, one archer, the door); it walks up to 16 blocks to an
  archer, over ground the scenes do not have (edges, water, a cave mouth). It shipped off and is on by default since the
  decision's addendum.
- **`creeperRise`** (off): a lit creeper 2 or more blocks under the feet (and within 3 level): up 2 blocks on throwaway
  blocks, the navigator's own pillar move, and stand until it is gone or 3 s. Every run rose (a fuse that went out lit
  again when the body came back down after 3 s; a rise is about 26 ticks); the blast then came 4 to 5 under the feet,
  but its push threw the body off the one-wide top in 14 of 15 runs, a fall that costs 2 to 4. It trades a rare
  near-fatal blast for a sure small one, and costs more on average: off.

## Two archers at the work

`workGuard` does not take two archers (the second shoots while the first is fought), and the parched (the desert's
skeleton) was out of every pve archer rule (decision 0120; the rules are in [pve.md](../pve.md) "One archer list (Track
E13)" and "Two archers at the work (Track E13)").

With two skeletons 10 and 12 off a bot that mines in the open, the job stopped at health 8 and the flee then ran again
and again: each run ended 16 from the skeletons (`no threat within 16`), inside their range, and the next arrow under 8
started the next one.

**The rule (`workArchers`, off).** With guard off, while two archers or more within 16 shoot at a job at work: wall in
where it stands with throwaway blocks (the night shell's wall, the side facing the nearest first), eat, and open the
side away from them once fewer than two are within 16 at full health (19 or more: natural regeneration stops up to a
point short of 20 after an armoured hit, docs/dev/survival.md "Health that stops short of full"); the job is stopped
after 60 s walled in. A hit in
the shell gives the body back to the flee (out of it, no shell for 30 s); 5 s between shells. It leaves up to 8 blocks
of its shell where the job was. The wall works because of what a skeleton does without a line on its target: it walks
up to it. At the wall it is in the reflex's reach, and the reflex kills one, then `workGuard` fights the other from
full health. Walking out to 24 from them gave them the bot on the way out and back, and they followed; a sortie at the
nearest from full health finished a few seconds sooner and cost about 5 more a run.

**The parched.** It was an archer for the fight's sprint in (`isArcher`) and a melee mob for the duel, the flee's
shooter scan, the dodge and `workGuard`, because pve kept its own copy of the archer list. The lists are now one
(`skills/combat/hostiles.ts`; [pve.md](../pve.md) "One archer list"). This is not a setting: every archer rule counts it.

`workArchers` is off by default: better in the scene it was made for and not worse at the door, but on real ground it
acted once and the fresh worlds' totals were worse with it, most of it in fights it took no part in. It is the
candidate to turn on after a series on rough ground.

## Tests

Unit tests are under `bot/test/unit/` (`skills/`, `chat/`, `tasks/`), e2e cases under `bot/test/e2e/`. The paths:
`bot/test/unit/skills/craft-chain.test.ts`, `bot/test/unit/chat/kit-commands.test.ts`,
`bot/test/unit/tasks/night-shell.test.ts`, `bot/test/unit/skills/smelt.test.ts`,
`bot/test/unit/fixtures/crafting-data-iron-1.26.60.json`, `bot/test/unit/skills/blade-strike.test.ts`,
`bot/test/unit/tasks/smelt-shell.test.ts`, `bot/test/unit/skills/obtain-wear.test.ts`,
`bot/test/unit/chat/kit-setbacks.test.ts`, `bot/test/unit/tasks/recover-process.test.ts`,
`bot/test/unit/skills/farm-new.test.ts`, `bot/test/unit/skills/branch.test.ts`, `bot/test/unit/chat/kit-coal.test.ts`,
`bot/test/unit/chat/kit-dusk.test.ts`, `bot/test/unit/tasks/kit-night.test.ts`, `bot/test/unit/chat.test.ts`,
`bot/test/unit/skills/seal-faces.test.ts`, `bot/test/unit/chat/kit-search.test.ts`,
`bot/test/unit/skills/nav-shut-in.test.ts`, `bot/test/unit/chat/kit-morning.test.ts`, `bot/test/unit/work-archers.test.ts`;
`bot/test/e2e/dayone-craft.test.ts`, `bot/test/e2e/iron-smelt.test.ts`, `bot/test/e2e/early-shaft.test.ts`,
`bot/test/e2e/early-wear.test.ts`, `bot/test/e2e/early-farm.test.ts`, `bot/test/e2e/fresh-days.test.ts`,
`bot/test/e2e/early-base.test.ts`, `bot/test/e2e/early-dusk.test.ts`, `bot/test/e2e/early-leftovers.test.ts`,
`bot/test/e2e/early-mine.test.ts`, `bot/test/e2e/early-home.test.ts`, `bot/test/e2e/early-round2.test.ts`; the others
sit beside them.

- Unit, the obtain job and the chain: `craft-chain.test.ts` (the chain on the recorded early recipes: planks, sticks,
  the table, tags, beds, kept items; spruce logs make spruce planks), `obtain.test.ts` (the next command; a whole kit, a
  bed and a stone pickaxe from nothing on a simulated inventory), `table-spot.test.ts` (the measured litter case, the
  tunnel), `kit-commands.test.ts` (the job: done, a step that gets nothing, stop, a moving command; the shield in the
  offhand, the iron kit with 13 iron; the herd walk, the bed last), `obtain-gather.test.ts` (the gather total). The
  recipes are the server's own: `bot/test/unit/fixtures/crafting-data-early-1.26.60.json` (89 grid recipes recorded
  from BDS 1.26.60.6) and `crafting-data-iron-1.26.60.json` (99: the early ones, iron tools, armour, the bucket, the
  shield, shears).
- Unit, the night: `night-shell.test.ts` (sky, blocks, tries, the exit, NightSafety's order at dawn; control kept while
  the shell is shut; `retryNow`, the step up out of a shell over a hole; `NightSafety.hold`: the dawn waits in the
  shelter, the shell shut, no walk home; a dawn held 90 s opens the shell at once; a body pushed out is not held),
  `seal-faces.test.ts` (flat ground unchanged, the river step, the code before, a deeper drop, a pillar, nothing to
  face, the table and its brace, 10 blocks for 11 cells, the shell's open-cell line).
- Unit, the iron age: `smelt.test.ts` (the smelt table, `!smelt` words, the cooker smelting on a simulated furnace,
  the job: crafted, placed, resumed at its furnace; the preferred furnace, a smelt that only collects),
  `obtain-iron.test.ts` (the smelt steps, the fuel rule, the soft armour, the pickaxe tiers, on the recorded iron
  recipes), `mine-baritone.test.ts` (the vein after a timeout), `food.test.ts` (the fuel table, the second fuelling; a
  furnace that lags the bot's clock by 0, 10 and 15 ticks: `no_fuel` with the beef cooked and the furnace emptied; one
  that never cooks: `timeout`).
- Unit, the shaft, the furnace wait, the bed: `blade-strike.test.ts` (the swap and its refusals), `smelt-shell.test.ts`
  (when, the cell, the brace, the pause, the open at dawn), `bed-place.test.ts` (the spot, covers, the job, the wool
  count), `kit-search.test.ts` (the legs, the standing cell, a flock found on the second leg, none, dusk).
- Unit, wear and setbacks: `obtain-wear.test.ts` (the plan without worn tools, the placed furnaces, the death-return
  rule, the stacks recovered), `kit-setbacks.test.ts` (the job on a fake host: a pickaxe worn out in a step and
  mid-step, the held table, a death with the setting off, on by day and on by night), `craft-crafter.test.ts` (Track RF52: a table used by a clear side with its top and another side covered, a table set down on natural ground past a plank floor and on the floor itself; the held
  table and its sweep, home's table kept, the wider drop pick-up; the own table in reach used with no clear line),
  `recover-process.test.ts`, `test-recovery.test.ts` (two respawn claims).
- Unit, the farm: `farm-new.test.ts` (the site, the own base and the ore vein under it, the fence kind and the mixed
  fence, the plot job on a fake bot: the pond, the far water, a dig that times out, a dry plot tilled for its seeds,
  the walk to the plot for seeds, the fence with the bot on the line, mixed posts; the farm chore: when it starts, the
  threshold from the crops, the drops in the water, the food chore's `farmFirst`), `farm.test.ts` (a stand where
  nothing gets done), `farm-water.test.ts` (surface water and caves, pools, the pool under the plot, remembered water,
  the search walk, nothing found, none reached, the walk back, seeds from one stand and the wide ring, the chore's seed
  top-up).
- Unit, other ground: `branch.test.ts` (the walk out of the base, its direction, no walk outside it), `kit-coal.test.ts`
  (coal inside the base not counted).
- Unit, dusk and the blocks: `kit-dusk.test.ts` (the job on a fake host: a mine step ended at dusk and gone on with at
  dawn, a job started by night, nowhere to shelter, the shelter out of reach, the blocks dug before dusk and at the end,
  the end line through `sayEnd`; the morning wait: says so once, goes on with the seconds waited, the cap's line, the
  bound on the wall clock, `!get stop` in the wait; a craft that made nothing for `open_failed`, `request_failed` or
  `no_table` tried again, at home when the place was the fault, twice at most; a mine step that stopped `health low`
  waited out, its bound and its count; a smelt step tried once more after a furnace timeout and after a refused
  request, the second failure ends the job, `no fuel` is not retried; the walk out set up once as the job goes on after
  the night, before its next step), `kit-night.test.ts` (the night's time span, the refill time span, the step's
  progress, the plan, the enclosed spot and its flood), `shell-blocks.test.ts` (the cells, the dig from a hole, a hole's
  floor, the base and the walk out, the shelter's ground, the blocks chore), `chat.test.ts` (`sayKept`),
  `kit-flights.test.ts` (the count, the bounds, a step ended as mostly flight, one flight noted, the status line).
- Unit, the way home and the morning: `nav-shut-in.test.ts` (the two places the walk was refused from, as the planner
  saw them: both searches exhaustive, the stair out; the closed loop out of both; a stair slower than the caller's
  timeout; the dig way off; a pit of built blocks with its cause; a tower with a fall allowed; a refused walk's words in
  the furnace step and the night rule), `kit-morning.test.ts` (the sun, what holds and what does not, a burning mob, the
  cap, the census; the walk out's radius on, off and with the owner's own wider; the guards), `gather.test.ts` (a run
  stopped while paused, and a run paused and started again: the next run gathers).
- Unit, the mine's dangers: `skills/work-guard.test.ts` (the lone archer that aims or hit, not one that does not, not
  past 16; off, guard on, no blade, low health; only for work, not idle, a walk, a kill job or `!pause`; a second
  archer in range, aiming or not, stops a pick and ends a fight on an archer; the health bar; the witch first, also
  below `fleeHealth`; melee mobs and creepers not its business), `creeper-rise.test.ts` (the lit creeper 2 or more under
  the feet and within 3 level, not one on the bot's level, unlit, too far aside, with no blocks or no room, the nearest
  of two; the rise over the job, the hold until it is gone or 3 s, a failed walk up that stands for the blast, the
  retry wait, off), `work-archers.test.ts` (the trigger: two archers in range, one shooting; not one, not two that do not
  shoot, not one in reach, not with a melee mob or a creeper close, not without a job at work; the shell over the job,
  the side facing the nearest first; a bite in the shell; the open side away from them once fewer than two are in range
  at full health; the job stopped after 60 s; hit in the shell: out of it, no shell for 30 s; the 5 s between shells;
  off, no shell possible; the parched as pve counts it, and the process there and idle with the setting off),
  `skills/archer-lists.test.ts` (the one list against the game's ids, the other lists built from it, no copy of an
  archer id elsewhere).
- e2e (flat, peaceful, the truth pack; `CRAFT_BDS_PORT` / `CRAFT_BDS_CONTAINER` choose the server):
  - `dayone-craft.test.ts` (chain, names, litter), `dayone-get.test.ts` (a stone pickaxe from nothing, `!get stop`, a
    refusal), `dayone-shell.test.ts` (on: walled in at dusk, out and home at dawn; off: nothing placed; leaf litter
    round the feet: dug, then walled in; a zombie boxed 8 away at dawn: shut until it is killed, opened 3.3 s after;
    under a leaf canopy: walled in; under planks: nothing placed);
  - `iron-smelt.test.ts` (`!furnace`, `!smelt` of 5, a furnace by home, `!cook` setting one down, the tunnel),
    `iron-get.test.ts` (`!get iron_pickaxe` from the stone kit, `!get iron_ingot`, `!get kit iron` with 13 iron ore in
    the ground);
  - `early-shaft.test.ts` (a zombie at the top of a one-wide obsidian shaft: killed with the sword, the top reached;
    `EARLY_SHAFT_*` for the A/B), `early-smelt.test.ts` (the smelt by night with mobs: walled in, 8 ingots, out at dawn;
    `EARLY_SMELT_SHELL=off|leave` for the other ways), `early-bed.test.ts` (no home: the bed by the bot over a litter
    cover, the waypoint; home 10 off: the bed there and a respawn by it; a night slept through);
  - `early-wear.test.ts` (`wear`: the limit reached mid-step; `worn`: past it at the start; `furnace`: the walk to the
    coal with no home; `death` and `night`: `deathReturn` on by day and by night; `E4_BEFORE=1` records without
    asserting, for the base tree);
  - `early-farm.test.ts` (a 5 x 5 by home with a pond and the run again: nothing to do, the gate open; the farm chore and
    its bread; the hoe and the fence crafted; a base that is not the bot's own; seeds from grass),
    `early-farm-water.test.ts` (9 cases on a flat world: a pool under the plot, a pond 117 off, one remembered 222 off,
    one found 236 off by the search, none, a pour read `rejected`, ferns, dense grass, the top-up). `fresh-days.test.ts`
    is the harness for the days left alone (`FRESH_DAYS=1`; `FRESH_PHASE=setup|day|probe`, `FRESH_FARM`, `FRESH_WATER`,
    `FRESH_SET`, `FRESH_ASK`; not a gate: it needs a fresh normal world);
  - `early-base.test.ts` (`base`: the staircase with home where the bot stands; `spruce`; `coal`: coal ore inside the
    base; `gather`: 2 logs carried and `!get chest 2`; `pit`: the kit in a one-wide pit; `E5_BEFORE=1` records without
    asserting, for the base tree);
  - `early-dusk.test.ts` (`pause`: a mine step at dusk, walled in at the shelter, gone on with at dawn; `smelt`: the
    furnace's output taken at dawn; `here`: walled in where it stands; `nowhere`: worked on; `pit`: a shell over a hole
    in the base opened by a step up; `off`: the rule off), `early-blocks.test.ts` (`chore`, `base`: the walk out of the
    base, `job`: dug before dusk, `death`: 10 blocks after a respawn and the shell closed that night; `E7_BLOCKS=off` for
    the before side). The creeper replica `early-creeper.test.ts` is in pve.md;
  - `early-leftovers.test.ts` (`step`, `table`, `fuel`, `flee`, `bed`, `status`; `E10_BEFORE=1` records without
    asserting, `E10_CASE` picks cases);
  - `early-home.test.ts` (`shaft`: `!furnace` from the foot of a shaft in a block of stone 19 wide, home 16 off;
    `night`: the night rule's walk from there; `craft`: `!get furnace` there with a table carried: no cell for the
    table, home, crafted there; `morning`: a creeper boxed 10 blocks from the shelter at dawn holds the paused job and
    the shell, and the job goes on once it is gone; with `jobMorning` off the job goes on at once; `E9_BEFORE=1` records
    without asserting, for the tree before);
  - `early-round2.test.ts` (`gather`, `short`, `mix`, `way`; `E11_BEFORE=1` and `E11_COOK_E9=1` record without
    asserting on the trees before, `E11_WAY_OFF=1` the way with the setting off, `E11_CASE` picks cases);
  - `early-mine.test.ts` (`pillar`, `archers`, `archer`, `witch`, `door`, `parched`; `E12_SET` the arm's switches,
    `E12_N` runs a case, `E12_ZOMBIE=1` a zombie at the pillar's foot, `E12_EXPECT=1` asserts no death, `E12_UNTIL=step`
    (a run ends when its job ended) or `both` (when its job ended and its mobs are dead)).
