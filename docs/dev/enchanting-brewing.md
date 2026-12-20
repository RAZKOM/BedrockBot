# Enchanting and brewing: how it works

`!enchant` at an enchanting table and `!brew` at a brewing stand. What the player types and sees is in the user
guide, [../enchanting-brewing.md](../enchanting-brewing.md). The decision: [0163](../decisions/0163-enchanting-and-brewing.md).
It builds on [0150](../decisions/0150-how-a-job-ended.md) (a job's result), [0155](../decisions/0155-roles-and-panel-sign-in.md)
(roles) and the anvil's item stack requests ([0121](../decisions/0121-renewing-an-elytra-at-an-anvil.md), `skills/items/anvil-use.ts`).

| File | What it holds |
|---|---|
| `bot/src/skills/enchant/table.ts` | pure: the enchantments by Bedrock id, the table's power from its bookshelves, the offers packet, the choice, what goes on a table, the refusal of an enchanted item |
| `bot/src/skills/enchant/enchanter.ts` | one enchant over the protocol (`Enchanter`), and the screen helpers the brewer shares (`openScreen`, `closeScreen`, `resyncInventory`) |
| `bot/src/skills/brew/recipes.ts` | pure: the potions, their aux values and ingredients, the steps, the plan, what is short and the line that says it |
| `bot/src/skills/brew/brewer.ts` | one round at a stand over the protocol (`Brewer`): fuel, bottles, the steps, the bottles back |
| `bot/src/tasks/process/enchant.ts`, `brew.ts` | the jobs and the user processes (`EnchantProcess`, `BrewProcess`), their end lines and results |
| `bot/src/chat/commands-enchant.ts` | the two commands, their words, the wiring (the supply layer, the waypoints, the farm's item clicker for water) |
| `bot/src/chat/roles.ts` | `enchant` and `brew` rows of `COMMAND_ROLES` (member) |
| `bot/src/skills/enchant/corner.ts` | pure: where the bot's own enchanting table and its 15 bookshelves go by home, and in which order (Track ST1) |
| `bot/src/skills/enchant/silk-roll.ts` | the rounds that read a table's offers until Silk Touch (`rollForSilk`), the choices of a round |
| `bot/src/tasks/process/silk-table.ts` | `!get silk_touch_pickaxe` at a table: the plan line and its refusals (`tablePlan`), setting the corner down (`buildCorner`), the job (`silkByTable`) |
| `bot/src/chat/commands-silk-table.ts` | its wiring: the table by home, the materials at home and the craft chain, the chests the books go to |

Request ids: the enchanter's from -600001 down, the brewer's from -700001 (the ranges are listed in
`skills/items/anvil-use.ts`, whose `AnvilRequests` both use with their own start).

## The table

Measured on BDS 1.26.60.6 (bds-craft; `test/e2e/enchant-brew.test.ts` with `EB_PROBE=enchant` logs every packet):

| Step | On the wire |
|---|---|
| open | the chest click on the table; `container_open` with `window_type: 'enchantment'`, an `inventory_content` of the window's 2 slots, and an empty `player_enchant_options` |
| fill | `place` of the item (count 1) into `enchanting_input` slot 14, `place` of up to 3 lapis into `enchanting_lapis` slot 15; the response gives their stack ids there |
| offers | `player_enchant_options` with three options, about 0.25 s after the fill |
| choose | one request: `{ type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: <the option's id>, times_crafted: 1 }`, `consume` 1 from `enchanting_input`, `consume` k + 1 from `enchanting_lapis`, `place` 1 from `creative_output` slot 50 (stack id: the request's own id) into a player slot |
| back | `place` from `enchanting_lapis` (and `enchanting_input` when nothing was chosen) into player slots, before the screen closes |

Each option has `cost` (the level it needs), three lists of enchantments by how they work (`equip_enchants`,
`held_enchants`, `self_enchants`: `{ id, level }`) and `option_id`. The item got exactly the listed set in every run
(3 of 3, a book among them), so the bot reads the whole offer, not the table's one hint. Taking option k (0, 1, 2)
took k + 1 levels and k + 1 lapis whatever its cost: level 30 -> 27 for the third, 30 -> 29 for the first.

**The option id.** It is the recipe network id the choice names: the ids count on from the last crafting recipe
(4770 on that server) with every offer set, three at a time (4771 to 4773, then 4774 ...). minecraft-data 3.119.0 reads
the field as a zigzag varint and BDS writes it plain, so 4777 arrives as -2389 and 4778 as 2389. Sent back as read,
the choice was refused (status 37); `optionNetworkId` turns it back. The unit test reads a captured packet
(`test/unit/fixtures/enchant-options-1.26.60.json`).

**An enchanted item** (a Mending pickaxe) gets an empty offers packet, and a choice for it is refused with status 37;
the end line then says why (`the table offers nothing for the iron_pickaxe: it is already enchanted (Fortune III)`).

**What stays in a table is lost.** Unlike a chest or a stand, the table keeps nothing: the item and the lapis left in it
when the screen closes were gone from the player and the table in every probe. So the enchanter takes back what it put
in, done or not, before it closes; what it could not take back is said in the end line (`the table kept ...`).

**The power** (`tablePower`): the eight cells round the table one block out must be air at the table's level and one
above; behind each, two blocks out, a bookshelf at either height counts, and a corner cell also opens the two cells
beside its corner. 15 count at most. A cell the bot has not loaded counts as nothing. The e2e's 15 shelves (11 on
three sides at the table's level, 4 above) gave a third offer of 30 in every run.

**The choice** (`chooseOffer`): `best` is the highest cost it can pay, `cheap` the lowest; an enchantment picks, among
the offers naming it that it can pay, the highest level of it, then the cheaper. It can pay an offer when its level is
at least the cost and it has k + 1 levels and k + 1 lapis in the table.

**The refusal** (`enchantedRefusal`): an item with any enchantment never goes on a table by name, whoever asks, and the
line says Mending when it has it. Named by slot, it goes on for an owner only (the scope's role, `currentScope()`).
`candidates` puts the plain stacks of a name first, so a plain pickaxe is taken before an enchanted one.

**The inventory model.** A response names the table's slots by the screen's numbers (`enchanting_input` 14,
`enchanting_lapis` 15) where the window's own `inventory_content` holds them at 0 and 1: `windowSlotOf`
(world/containers.ts) turns one into the other, so the response's counts and stack ids land on what the model holds.
Every request writes the model first (the item and the lapis in, the result, each take-back) and puts it back if the
request is refused, so no response names a slot the model holds nothing for (on a Realm every enchant logged
`... items in unknown slot 59:14` and the like, then asked the server for the whole inventory). After an enchant
that took, the whole inventory is still asked for once: only the server has the enchanted item's NBT. A screen that
enchanted nothing asks for it only when a request was refused or a response named a slot the model did not expect
(`Containers.stats.unknownSlots`). The brewer does the same at the stand (its slot numbers are the window's): the
brewed bottles come into the window's model by the server's own `inventory_slot` and back by the take-back, so a
round asks for the whole inventory only on such a doubt. The unit test (`stack-raws.test.ts`) replays the Realm's
responses on the real model.

## The enchanting corner

`!get silk_touch_pickaxe` with no Silk Touch book at home needs a table of power 15 by home (Track ST1, decision 0163
addendum). It takes, in order: an enchanting table at the `enchanting` waypoint; one the bot set down itself
(`PlacedBlocks`); the strongest within 48 blocks of home that the bot can see (the owner's, used as it stands). With
none, it sets up a corner of its own (`cornerSpot`):

- **The layout** (`cornerAt`). The table in the middle of a 5 x 5 whose 25 cells have natural ground under them (a full
  top, no built block, nothing a click opens, no leaves) and air or a plant over them, two high. The 16 cells of the ring
  two out take the bookshelves at the table's level, but one: the entrance, beside an edge's middle (never a corner, so
  the eight inner cells stay air as `tablePower` asks), on the side toward home first. A ring cell whose ground rises
  takes its bookshelf one up; with the ring short of 15 cells (rock, or a cell refused below), the rest go one up over
  the others, over natural ground first. Only 15 fit with one entrance. The bot stands in the table's cell to set the
  bookshelves down (every ring cell is within reach from there), low ones first, then by the entrance to set the table
  down and to enchant.
- **Apart from the owner's things** (`cornerCellOk`). Every block set down passes the split smelt's cell rule
  (`smelterCellOk`: no container, ender chest, cooker or machine part within `OWNER_CLEAR` 2 on every axis, not in a
  build's box, under no built roof), and no built block (a path, a wall, a torch) is within 2 of it either. A cell beside
  an unloaded or unknown one is refused: nothing is set down next to what the bot cannot see. The bot's own blocks
  count as air.
- **On no way** (`wayOut`). The cells come in the order of their walk from home (`WalkFlood`, the navigator's stand
  rules, up to `CORNER_WALK` 48 steps). A layout that fits is set on the flood's overlay, each block with the cell over
  it closed too (a jump onto a bookshelf is no way), and is kept only when every cell the entrance walked to within
  `CORNER_LOCAL` 10 steps is still walked to within 26, the cell by the entrance is reached, and home is reached from it.
  At most `CORNER_CHECKS` 64 layouts are checked a look (about 10 ms each on the home hall fixture).
- **Kept.** Every block set down is recorded in `PlacedBlocks` (raised to 64 for it) and the `enchanting` waypoint
  marks the table (`auto`; one the owner named is never moved). A corner stopped half way counts its bookshelves as set
  down the next time.
- **The materials** (`chainWith`). The craft chain over what the bot carries and the loose stacks at home: the table
  from 4 obsidian, 2 diamonds and a book (a diamond block is uncrafted when the diamonds are short), each bookshelf from
  6 planks and 3 books, books from paper and leather. Track RF52 (Realm check 48): bookshelves and an enchanting table
  carried or loose at home count (`tableStock`, `cornerNeeds`: only the rest is made, and the plan line's need is the
  rest's); lapis blocks count 9 each (`tableStock`; the roll's lapis take crafts blocks down for what the loose lapis
  lacks). What the chain lacks is the refusal's list, said at the level the corner is planned at (`lackAt` in
  skills/craft/chain.ts: the chain with `raw` set for books, obsidian, diamonds and planks, then for each, by bisection,
  how many more of it the stock still makes): `I lack 2 diamonds and 24 books`, where the chain's raw list read `1
  diamond_block, 90 sugar_cane and 168 rabbit_hide`; otherwise the bot fetches the inputs (`Supply.ensure`, home, loose
  stacks only) and crafts the table and the bookshelves before the walk. At the job's end (done or failed, not
  stopped) every name it took out of the chests or crafted (the fetches, the chain's steps, the crafter's own crafting
  table, the roll's books, lapis and pickaxe) goes back as far as it is carried over what the bot carried when the job
  began (`leftoversOf`; before, a fixed list of six names left 86 planks and a crafted table carried after a failed
  corner); an enchanted book never (the books made are stowed by themselves).

## Rolling for Silk Touch

The table's offers come from its seed and the item on it; the seed changes only when an enchant is taken (measured
below: the same book read twice got the same three offers). So a look costs nothing, and a roll costs the cheapest
offer, 1 level and 1 lapis. `rollForSilk` (skills/enchant/silk-roll.ts) does rounds of:

1. **The pickaxe.** A plain diamond pickaxe from home goes on the table (never the one the bot digs with). An offer with
   Silk Touch that the levels pay is taken: a Silk Touch pickaxe straight from the table, and the job ends. Otherwise
   the enchanter takes it back unenchanted. A pickaxe with no offers at all is not looked at again.
2. **The book.** An offer with Silk Touch that leaves the 4 levels the anvil asks after it is taken, and the book goes
   onto the pickaxe at the anvil (tasks/process/silk.ts, `makeSilkPickaxe`, the pickaxe the rounds looked with).
   Otherwise the book takes the cheapest offer that leaves 5 levels (a Silk Touch book at the next round is still paid)
   and the next round reads new offers.

The rounds end:

| End | When | The line's reason |
|---|---|---|
| `silk` | a pickaxe or a book got Silk Touch | (the pickaxe's line) |
| `kept` | an offer with Silk Touch the levels do not pay: never rolled away, it stays until the table enchants something | `the table offers Silk Touch on a book for level 30, and I have level 22: it stays offered ...` |
| `cap` | the next roll would pass `silkRollLevels` (30) | `the cap of 30 levels is spent (silkRollLevels; !get silk_touch_pickaxe rolls on)` |
| `levels` | too few levels for the cheapest offer | `too few levels left for the cheapest offer (level 4; ...)` |
| `books`, `lapis` | none left to roll with | `no plain book left ...`, `no lapis lazuli left` |
| `room` | fewer than 2 free slots and nothing put away (an enchanted book does not stack) | `no room for more books (...): make room (!unload at home), then ask again` |

The books made go into a chest at home when the free slots run under 2 and at the end (`logistics.put`), and the chest
memory notes them by enchantment (`ChestRecord.books`, `booksOf` in table.ts: `{ "Efficiency IV": 2, "Unbreaking II,
Mending": 1 }`), so a later read knows what the home holds without opening the chests.

**The names** (Track RF41): `ENCHANTMENTS` in table.ts names every Bedrock id 0 to 41 with its top level, and
`enchantText` is the one way a line names an enchantment: the anvil's lines (`anvil.ts` `enchantName`, which said
`enchantment 15 II` for Efficiency on the Realm), the trade and Mending lines (`offers.ts` `enchantWords`: `Unbreaking
III`, was `unbreaking III`), the book notes. Ids 0 to 37 match minecraft-data's Bedrock list; 38 Wind Burst, 39
Density, 40 Breach and 41 Lunge (the spear's; a Realm book said `enchantment 41 3` before) were measured on BDS 1.26.60
(e2e `rf41-pen` `ids`: each put on a mace or an iron spear by `/enchant` and read back from the item's NBT). The anvil's top levels come from the same table.

Track RF41 also looked into a `!get silk_touch_pickaxe` (Track EV1) that saw no Silk Touch book among 80 at home while a
read nine hours later knew 3: nothing was wrong in the read. The 80 books were all the home held then; 12 more, the Silk
Touch ones among them, were picked up off the floor at home later (a player had dropped them) and stored by the unload
chore, which made 92.

**The plan line** (`tablePlan`) is said before anything moves: the corner (or the table that stands), the books it
needs against those at home, the cap and the level. Refusals, in this order: a level under what the table's top offer
asks (`topLevel`: 30 at 15 bookshelves, 8 + power / 2 + power under it), no lapis, no place for a corner, a cap of 0,
the materials the chain lacks, no book left to roll. `silkByTable` (off) lets the vault chore start the same job by
itself when the plan is ready.

## The stand

Measured on BDS 1.26.60.6 (`EB_PROBE=brew`, `EB_PROBE=bottle`):

| Step | On the wire |
|---|---|
| open | `container_set_data` for the window (property 0 the brew time, 1 the fuel left, 2 the fuel the last powder gave) before `container_open` with `window_type: 'brewing_stand'`, then an `inventory_content` of 5 slots: 0 the ingredient, 1 to 3 the bottles, 4 the fuel |
| fuel | `place` of 1 blaze powder into `brewing_fuel` slot 4. Into an empty tank it burns at once: the slot empties and properties 1 and 2 go to 20 |
| bottles | one request of up to 3 `place` actions into `brewing_result` slots 1 to 3 |
| brew | `place` of 1 ingredient into `brewing_input` slot 0; property 0 counts 400 down to 0 in 20 s, then each bottle changes in place (`inventory_slot`: `potion:0` -> `potion:4`, new stack ids) and the ingredient is gone |
| back | `place` from `brewing_result` into an empty player slot, one bottle each (potions do not stack: into an occupied slot status 50) |
| water | a `click_block` on a water source holding a glass bottle fills one; the water stays (no `update_block`), so the answer is the inventory: a glass bottle less, `potion:0` more (3 of 3). The click asks `keepsBlock` (farm/click.ts): the same block in the answer (a Realm resends the water) or none is a click done, not `rejected` |

A stand keeps its contents when the screen closes, so a round that stops midway (`!stop`, a refusal) takes its bottles
and the unused ingredient back before it closes. The brewer only uses a stand whose bottles and ingredient slots are
empty: what is in them belongs to someone. Blaze powder lying in the fuel slot counts as 20 brews each.

**The fuel** is remembered per stand (`Brewer.fuelAt`, from property 1 when the round ends), so the plan before the
walk only asks for blaze powder when the stand it last saw had too little for the brews ahead. A stand never seen asks
for one.

**The plan** (`planBrew`): the steps from water bottles to the asked potion (nether wart to awkward, the ingredient,
redstone or glowstone dust, gunpowder); it starts at the latest step whose input the bot carries `n` of (3 awkward
potions skip the wart). A round is up to 3 bottles through every step; each step a round takes one ingredient. Glass
bottles cover the water bottles short. `shortOf` counts what the bot carries loose, in its carried boxes and in the
chests at home when home is in reach (the supply layer's `available`); the line is said before anything moves.

**Room for the water bottles** (`bottleSlots`, `bottleRoomWhy` in chat/commands-enchant.ts): a filled water bottle does
not stack, so each needs a slot of its own; the last glass bottle of a stack becomes one in its own slot. With no room
the server drops the filled bottle on the ground (the Realm: one free slot, `!brew` filled 1, lost 1 and blamed the
bottles). Before it walks to the water the bot counts the slots it needs and refuses with `no room: water bottles do
not stack, 2 free slots are needed and 1 is free; make room (!drop <item>, or !unload at home), then brew again`;
while it fills it stops before a fill with no room (`fillWhy`). The brewer's take-back puts each bottle in an empty
slot and drops what has none at the feet with a log line (it said so already); the enchanter's take-back stacks
lapis and returns the item into the slot it came from: neither loses an item.

**Waiting at the stand**: the job holds the bot while a step brews; the watchdog sees each step and each bottle made
as progress, and `waitingFor` says it waits on the stand. A step whose brew time never starts within 2 s (an
ingredient these bottles do not take) or that has not finished in 30 s ends the round.

## Measured

On bds-craft (`test/e2e/enchant-brew.test.ts`, a table with 15 bookshelves and a stand set by command, levels by `/xp`;
each case in every full run, times from the command to the end line):

| Case | Result |
|---|---|
| `!enchant diamond_pickaxe best` at level 30 | the third offer (30), level 30 -> 27, 3 of 6 lapis used, in 1.2 s; the item got 1 to 3 enchantments |
| `!enchant diamond_pickaxe cheap` | the first offer, level 30 -> 29, 1 lapis, in 1.3 to 1.4 s |
| a Mending pickaxe by name | refused in 0.3 s; no screen opened, the bot did not move |
| the same pickaxe by slot, as the owner | the table opened, offered nothing; the pickaxe (with Mending), the 3 lapis and level 30 kept, in 3.3 to 3.5 s (2 s of it waiting for offers that do not come) |
| `!brew healing 3` from 3 glass bottles | 3 bottles filled at water 3 blocks away, 2 brews, 3 healing potions in 42 s; the stand empty after, fuel left 18 |
| `!brew swiftness 3` without sugar | the missing line in 0.5 to 0.6 s; no screen opened, nothing filled, the bot did not move |
| `!stop` 3 s into a step | `brew: stopped (0 made)`; the 3 water bottles and the nether wart back in the inventory 0.8 to 0.9 s after the stop, the stand empty |

On bds-home (`test/e2e/home-silk-table.test.ts`, Track ST1: a home with two chests holding books, oak logs, obsidian, a
diamond block, lapis and a plain diamond pickaxe, an anvil, no table; levels by `/xp`, `silkRollLevels` 60):

| Case | Result |
|---|---|
| `!get silk_touch_pickaxe` with no table | the plan line first; the table and 15 bookshelves crafted from the chests (a diamond block uncrafted), set down more than 2 from the chests and the anvil (power 15 by `tablePower`), the `enchanting` waypoint at the table; Silk Touch in 31 to 41 s from the command (4 runs, the craft and the corner included) |
| the same book read twice at the table | the same three offers (costs and enchantments) both times |
| a second `!get silk_touch_pickaxe` | the plan names the bot's own table, nothing set down; 4 to 38 s |
| 32 runs in all | Silk Touch in every run: 30 straight on the pickaxe from the table, 2 a Silk Touch book then the anvil (4 levels more); rolls median 2, max 17; levels at the table (= lapis) median 5, mean 6.5, 90th percentile 14, max 20 |
| the books made | put away at home every run, over the second chest once the first had no room for all (an earlier tree kept 17 books: it looked only for a chest with room for all of them) |
