# Storage

The control panel's **Items** tab answers "what do I have and where is it": what the bot carries, every container
the bot remembers, in every dimension, and the shulker boxes inside them. Search as you type and bring things with one
`!bring` through the panel's preview.

## Opening it

On a desktop, **Items** is a tab on the right, beside the map; on a phone it is the **Items** tab at the bottom
([panel.md](panel.md) "Items"). On a desktop the panel remembers the tab you chose.

Items shows only what the bot already knows: the containers it has read at home (`!chests scan`, every unload,
every container it opens; [home.md](home.md)) plus its inventory and its own ender chest as it was when it last
opened one ("in the bot's ender chest"; [home.md](home.md) "The ender chest"). It never opens a container by itself. `!stock` in
chat counts the same way, so the chat and the panel always agree.

## What the tab shows

- **Search** on top, over what is carried and what is stored. Results come as you type. Each result shows the item's
  icon (when the server has icons) and its total with how many are carried; every place with its count, flagged "in a
  shulker box", "read 3 min ago", "12 blocks from home" and any reason the bot cannot walk there; the item's last
  deposits and withdrawals; **Bring...**, and **Map** on each container line.
- Then one of three: **Carried** (the inventory grid, [panel.md](panel.md) "The inventory grid"), **Stored** or
  **Changes**.
- **Stored**: the containers: known, read, never opened, stale (read over 24 hours ago), unreachable, slots used,
  carried, and what its ender chest holds once it was read. When any are never opened or stale, **Read them now** opens the preview of `!chests scan`. Then the totals
  by category, a button per category that searches its group.
- **Changes**: the newest deposits and withdrawals.
- **The ender vault** (under Stored, once the bot's ender chest was read): each theme box against its kit (`Emergency:
  120/137 (missing helmet, 16 food)`), the bulk boxes, the Silk Touch pickaxe and whether `autoVault` fills it now
  ([home.md](home.md) "The ender vault").

## Search

Type an item the way you would say it:

- item names (`diamond`, `iron_ingot`, `minecraft:coal`);
- readable names (`iron ingot`) and the game's own names (`steak` finds `cooked_beef`);
- plurals: `diamonds`, `torches`, `berries`;
- the start or part of a name: `diam` finds diamond, `pick` finds every pickaxe;
- common words, through the groups and aliases below.

The best matches come first (the exact item, then an alias, then a group member, then names that start with or contain
what you typed), then by how many you have. An answer lists at most 12 items, each with at most 8 places. An item that
is known to the game but stored nowhere says so: "no emerald in the 4 containers I know (!get emerald makes new
ones)". A word that names a group also gives the group's total and number of kinds.

### Groups

A group word finds every item of a kind. "registry items" is how many items of the game each group matches.

<!-- storage:groups -->
| group | words | from | members | registry items |
|---|---|---|---|---|
| `ores` | `ore` `ores` `mineral` `minerals` `metal` `metals` `gem` `gems` `ingot` `ingots` | categories | ores, raw metals, ingots, gems, coal, redstone, lapis, quartz and their blocks (the unloader's `ores` category) | 50 |
| `wood` | `wood` `woods` `timber` `lumber` | categories | logs, wood, planks, stems, hyphae, saplings, sticks (the `wood` category) | 75 |
| `logs` | `log` `logs` `stem` `stems` | name pattern | every `_log` and `_stem`, stripped ones too | 27 |
| `planks` | `plank` `planks` `board` `boards` | name pattern | every `_planks` | 13 |
| `food` | `food` `foods` `meat` `crop` `crops` | categories | real food, crops, seeds, eggs (the `food` category: the eater's food table) | 39 |
| `blocks` | `block` `blocks` `building` | categories | stone-like and building blocks (the `blocks` category) | 116 |
| `tools` | `tool` `tools` `weapon` `weapons` `gear` | survival tables | anything with durability that is not armour (the survival kit's durability table) | 47 |
| `armour` | `armour` `armor` `armours` `armors` | survival tables | helmets, chestplates, leggings, boots, the elytra (the armour table) | 29 |
| `shulker` | `shulker` `shulkers` `box` `boxes` | shulker names | every shulker box colour | 18 |
| `junk` | `junk` `trash` `drops` | categories | what the stash step drops (the `junk` category) | 26 |
| `wool` | `wool` `wools` | name pattern | every `_wool` | 16 |
<!-- /storage:groups -->

### Aliases

A word with no kind behind it finds the items it usually means, most likely first.

<!-- storage:aliases -->
| word | items, most likely first |
|---|---|
| `iron` | `iron_ingot`, `raw_iron`, `iron_block`, `iron_nugget`, `raw_iron_block` |
| `gold` | `gold_ingot`, `raw_gold`, `gold_block`, `gold_nugget`, `raw_gold_block` |
| `copper` | `copper_ingot`, `raw_copper`, `copper_block`, `raw_copper_block` |
| `netherite` | `netherite_ingot`, `netherite_scrap`, `ancient_debris`, `netherite_block` |
| `coal` | `coal`, `charcoal`, `coal_block` |
| `lapis` | `lapis_lazuli`, `lapis_block` |
| `redstone` | `redstone`, `redstone_block` |
| `quartz` | `quartz`, `quartz_block` |
| `stone` | `cobblestone`, `stone`, `cobbled_deepslate`, `deepslate`, `smooth_stone` |
| `cobble` | `cobblestone`, `cobbled_deepslate` |
| `seeds` | `wheat_seeds`, `beetroot_seeds`, `pumpkin_seeds`, `melon_seeds` |
| `pearl` | `ender_pearl` |
| `pearls` | `ender_pearl` |
| `rocket` | `firework_rocket` |
| `rockets` | `firework_rocket` |
| `fireworks` | `firework_rocket` |
| `steak` | `cooked_beef` |
<!-- /storage:aliases -->

## Actions

Every action that changes anything is one chat command. The panel's preview shows the exact command first;
**Run now** or **Add to queue** sends it, and the bot's reply shows over the command bar. Run now is off while the bot
is not in the world; Add to queue still takes it.

<!-- storage:actions -->
| action | button | command | what it does |
|---|---|---|---|
| `bring` | Bring | `!bring` | the bot takes n of the item out of the chests (its planner picks them: nearest first, loose before boxes) and brings it to the player the panel runs as |
| `bring-home` | Bring home | `!bring` | the same, but the bot carries it to the home point |
| `scan` | Read them now | `!chests scan` | walks to every container within homeChestRadius of home not read in the last 10 minutes (the never-opened and stale ones included) and looks inside |
| `map` | Show on map | none (local) | local: switches to the map, centres it on the container and highlights it |
<!-- /storage:actions -->

**Bring...** is one picker, in Items and on the map's chest sheet. It builds the command and opens the preview:

- **How many**: quick picks 1, 16, 64, a stack (when the stack size is not one of those) and all (up to 2 304, the
  `!bring` limit), or any number.
- **Where to**: "to <player>" or home. The command is `!bring <item> <n>` or `!bring <item> <n> home`.
- **Who "me" is**: panel commands run as the first owner name in the bot's config. The picker says "to <name>", and
  the items go to that player when online, else home. With no owner configured the panel runs as the console, which
  has no position, so the picker says "to me (home)".
- **The source**: `!bring` picks the chests itself (nearest first, loose stacks before boxes), not the chest you were
  looking at. The picker says so.

**Show on map** switches to the map, stops following the bot, centres on the container, zooms in and rings it for 12
seconds. A container in another dimension gives a short note instead, because the map shows the bot's dimension.

**The map's chest sheet**: a tap next to a remembered chest with contents adds **Bring...**, which opens the picker
with what that chest holds.

## When it fails

| What you see | What to do |
|---|---|
| a container listed as never opened or stale | **Read them now** (`!chests scan`) |
| a place flagged with an unreachable reason | the bot cannot walk there from home: open the way or raise `homeChestWalk`, then `!chests scan` ([home.md](home.md) "Walking distance to the chests") |
| "no ... in the N containers I know" | the item is stored nowhere the bot has read: `!get` makes new ones |
| Run now is greyed out | the bot is not in the world yet; Add to queue still takes it |

## What it does not do

- It never opens a container or scans by itself; only **Read them now** does.
- **Bring...** cannot take from a chosen chest: `!bring` picks its own. It offers only what the chests hold; for the
  ender chest type `!bring <item> from ender`.
- Home has no dimension and is taken as the overworld: with a home in the nether, distances are shown from the bot
  only.

How it works: [dev/storage.md](dev/storage.md). Decisions [0065](decisions/0065-storage-database.md) (storage as a
database) and [0156](decisions/0156-panel-by-the-owners-questions.md) (carried and stored in one tab).
