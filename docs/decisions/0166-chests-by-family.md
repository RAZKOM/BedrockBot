# 0166: The home chests hold one item family each; spare gear is judged by everything the bot owns

Date: 2026-12-01. Status: accepted. It replaces the label rule of [0028](0028-home-logistics.md) (rules 2 and 3 of
the decision table) and widens the mob gear part of [0137](0137-junk-never-stored.md). No new setting, no new
dependency. Details are in [../home.md](../home.md) "What goes where" and [../dev/home.md](../dev/home.md) "Item
families".

## Context

The unload put a stack with the same item, else in a chest whose label matched the item's category by word, else in
the emptiest unlabelled chest. A chest with no label filled with whatever came first, so the chests at home ended up
mixed; a labelled chest that did not match took nothing else, so a stack stayed carried beside a half-empty chest. The
six categories behind the labels (`ores`, `wood`, `food`, `blocks`, `junk`, `tools`, the rest misc) left most items in
misc. `!chests` listed every container with its top contents, which says nothing about where things are.

What counted as spare gear was judged against what the bot wore and carried only: a sword stored at home or in a
carried box did not make a carried one spare, and of the enchantments only four kept a piece.

## Decision

1. **Every item has one family**, one of 17 (ores and ingots, wood, stone and building blocks, dirt and sand, food,
   farming, redstone, tools, weapons and armour, mob drops, brewing, enchanting, decoration, transport, nether, end,
   misc): rules on the name first, a table for the rest. Misc only with a reason (not an item, creative only, storage,
   an old name); a unit test runs every item of the game data.
2. **A chest's family** is a family word in its label, its own (anvil) name or a sign on it or above it, else the
   family it holds most stacks of. The name and the sign are read each time the chest is opened.
3. **Where a stack goes**: a chest with the same item, else a chest of its family (one that names it first), else an
   empty chest (which is then that family's), else any chest with room. The last step means a stack is never left
   carried while there is room. One function places for the unload, the fill step, the inventory-full trip, a
   build's park and the sort.
4. **`!chests`** gives one line per family: its chests, nearest first, and how full; then the empty ones, the chest of
   spares and a hint for a mixed chest.
5. **`!chests sort`** moves stored stacks so each chest holds one family where there is room: to the family's chest or
   an empty one, never into another family's chest; what has no room stays and the reply says so. Never shulker
   boxes, never the chest of spares. It runs only when asked and is refused while a build runs, since the build takes
   its blocks from these chests; while a build runs no stored stock moves by itself (no tidy step either).
6. **Spare gear** is one judgement (`spareGear`): a piece is spare only when the bot owns a better or equal piece for
   the same use, counting what it wears, carries, holds in its boxes and stores at home. Never spare: a piece with any
   enchantment (Mending among them), and what the caller keeps (the kit's items, a tool kept for mending, a player's
   recovered things, what a running build carries, the build's boxes, the fireworks box). The junk rule's mob gear uses
   it; the unload keeps a Mending piece and a running build's tools carried.

## Consequences

- A stack can land in another family's chest when its own and every empty chest are full; `!chests sort` moves it
  later when room appears.
- An enchanted iron sword is no longer thrown away; it is stored, as any worse gear is.
- The categories stay for `!stock` and the storage search, which group coarser on purpose.
