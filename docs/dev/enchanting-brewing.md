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
