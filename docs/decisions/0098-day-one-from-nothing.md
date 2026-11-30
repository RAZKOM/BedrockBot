# 0098: Day one from nothing (Track E1)

Date: 2026-11-17. Status: accepted. `!craft` chains and `!get <craftable>` / `!get kit` are on (commands); the night
shell (`nightShell`) ships off. Details and numbers: [../early-game.md](../early-game.md).

## Context

An owner who starts the bot on a fresh survival world with an empty inventory types what a player would: a crafting
table, a wooden then a stone pickaxe, a sword, food, a shelter for the night. Measured on a fresh normal-difficulty
world (BDS 1.26.60.6), the commands as they were:

- `!get crafting_table` (and every crafted item): `get: I do not know how to get crafting_table`.
- `!craft crafting_table` with logs only: `craft: no oak_planks for crafting_table (need 4, have 0)`; the owner had to
  craft planks, then the table, then sticks, then the pickaxe, one command each.
- `!craft wooden_pickaxe` with a table, planks and sticks carried, by the trees it had just felled: `craft: made no
  wooden_pickaxe (no_table)`, the log `no free cell next to the bot for a crafting table`. Every cell round the feet was
  leaf litter or leaves; the crafter used the shulker box's spot rule (a lid needs air over the box).
- `!craft stone_pickaxe`: `craft: no stone_tool_materials for stone_pickaxe (need 3, have 0)`, a recipe tag the owner
  cannot type or get.
- `!craft white_bed`: `no recipe`; the item is `bed` on Bedrock.
- The night: the shelter an owner can set is a point on the ground. In the open the bot was shot by skeletons and
  died (an empty bot and a bot with the stone kit alike).

## Decision

1. **Craft chains (`skills/craft/chain.ts`).** `planChain` takes from what is carried and crafts what is short from
   recipes over it, depth 5: planks from logs, sticks from planks, a crafting table when a 3 x 3 recipe needs one and
   none is carried or near (counted once, not consumed). A tag cell (any planks, any stone tool material) tries the
   carried kinds first, then a default (`oak_planks`, `cobblestone`). What cannot be crafted is named as the raw item.
2. **`!craft` runs the chain in the same process.** The start line says what is crafted first, the end line what was;
   a refusal names the raw material and says when `!get` would get it all (`craft: no cobblestone for stone_pickaxe (3
   cobblestone missing; it would craft 1 crafting_table, 4 stick first; !get stone_pickaxe gets it all)`).
3. **`!get <craftable>` and `!get kit` (`skills/items/obtain.ts`, `chat/commands-kit.ts`).** An item the catalog does
   not know but a recipe makes is an obtain job: the planner names the next command from the inventory (`!gather n` for
   the logs of every target in one trip, `!mine stone n` for cobblestone, `!kill sheep n` for wool, `!food n`,
   `!craft item n`), a block no carried tool harvests gets its pickaxe first (stone: wooden; iron ore: stone), and the
   job runs that command as the owner, waits for its process to end and asks again. It ends when everything is carried,
   when a step gets nothing (with that command's reply), on `!get stop`, or when the owner types a command that moves the
   bot. Food is the soft target: with some food carried a step that finds no more animals ends the job as done, with the
   count. What has no rule (iron ingots: smelting) is refused with the reason. `!get kit` is a crafting table, a stone
   sword, pickaxe and axe, 16 cobblestone kept, 6 food.
4. **A table goes where a table fits (`skills/craft/table-spot.ts`).** The ring round the feet; empty, or a cover a
   hand clears at once (leaf litter, a flower, a tuft: dug first); a full solid, not built top under it; no lid rule.
5. **`<colour>_bed` names the bed item** in `!craft` and `!get`.
6. **The night shell (`nightShell`, off).** Inside the shelter after dusk, under the open sky (nothing but air or a tree's
   leaves and logs in the 24 cells over the head: a canopy is no roof) and with throwaway blocks for every open cell, the bot walls itself in with Track M1's shell
   (`skills/survival/seal.ts`, 10 blocks on open ground: the 8 round the feet and the head, the roof and its support;
   never the dig-in); a cover in its cells (leaf litter, a flower) is dug first. At dawn, before the walk home, it digs one side open: the side farthest from the hostiles, only
   cells it placed. The rest stands; the next night it places the open side again, and its own roof does not count as a
   roof. Two tries a night; a new shelter forgets the old shell. With a hostile within 16 at dawn the shell stays
   shut until none is, at most 1800 ticks (`NIGHT_SHELL_DAWN_WAIT`: the sun up, the undead burning); opened at 23000
   with a skeleton near, a bot was shot from 20 to 6 at the open side.

## Consequences

- From an empty inventory `!get kit` took 124 to 213 s on a fresh world in 13 of 13 runs (one log trip, 7 to 9
  steps), `!get stone_pickaxe` 42 to 46 s on a test patch; the owner types one command instead of eleven.
- The chain only uses grid recipes the server sent; furnace recipes (smelting) are not chained, so nothing made of iron
  is reachable from `!get` yet.
- The table may now go on a cleared litter or flower cell; the crafter digs it (the cover drops as an item).
- The shell changes the shelter cell's surroundings for good (8 blocks stand after dawn). It is off by default because it
  places blocks round the body and was measured in one forest only. There, off: a death in each of 4 nights; closed: 7
  nights, no death, no damage by night in 6 (a spider bit through the corners in one); numbers in the doc.
- Not covered: a bed placed and slept in, iron, armour, a furnace and cooked food, a farm; the order these come in is
  the doc's "Still missing".

## Measured

BDS 1.26.60.6 (itzg/minecraft-bedrock-server 2026.10.2), a default-generated world (a forest with stone under it near
spawn), difficulty normal, the daylight cycle and mob spawning on, the bot alone with an owner in spectator mode far
away; each run on a freshly generated copy of the same world. The e2e cases on a flat, peaceful test server with the
truth pack. The rules: [../dev/early-game.md](../dev/early-game.md) "From nothing: the obtain job", "The first night and the night
shell".

Day one before the obtain job: an empty bot, the owner's commands in the order a player would ask, each read before
the next (time from the command to the reply that ends it):

| Command | Time | What it said |
|---|---|---|
| `!inv` | 1.8 s | `inv 0/36 ... items none` |
| `!get crafting_table` | 1.8 s | `get: I do not know how to get crafting_table; I can get: wood, ores (...), stone, ...` |
| `!get wood 8` | 45 s | `gather done: 12/8 logs` (two trees by hand) |
| `!craft crafting_table` | 1.8 s | `craft: no oak_planks for crafting_table (need 4, have 0)` |
| `!craft oak_planks 12`, `!craft crafting_table` | 2.3 s each | crafted |
| `!craft wooden_pickaxe` | 1.8 s | `craft: no stick for wooden_pickaxe (need 2, have 0)` |
| `!craft stick 4` | 2.3 s | crafted |
| `!craft wooden_pickaxe` | (no end line) | `crafting 1 wooden_pickaxe (...)`, then `craft: made no wooden_pickaxe (no_table)`: no cell round the feet took the table (leaf litter round it, leaves over it); the end line was lost to the reply limit |
| `!get stone 16` | 1.8 s | `mine stone: stopped at 0/16, no tool in the inventory harvests stone` |
| `!craft stone_pickaxe` | 1.8 s | `craft: no stone_tool_materials for stone_pickaxe (need 3, have 0)` (a recipe tag) |
| `!get food` | 47 to 83 s | `food: 6/6 items from 1 cow, 1 pig, 1 sheep; cook: no furnace or smoker within 32 blocks; the raw food is kept` |
| `!craft furnace` | 1.8 s | `craft: no stone_crafting_materials for furnace (need 8, have 0)` |
| `!home set`, `!shelter set` | 1.8 s | `home set to ...`, `shelter set to ...` (where the bot stands) |
| `!kill sheep 3` | 1.8 s | `kill sheep: 0/3, no more within 32 blocks` (the food hunt had taken them) |
| `!craft white_bed` | 1.8 s | `craft: no recipe for white_bed ...` (the item is `bed` on Bedrock) |

At the end of that day: logs, planks, sticks, a crafting table, raw meat; no pickaxe, no sword. The night after (the
bot alone at the shelter on open grass): skeletons shot it from beyond reach while zombies closed in; it fled, came back
to the shelter, was shot again (health 3 at one point), and died to an arrow two thirds through the night; it ended the
night alive after the respawn, 138 blocks from home, fleeing.

With the obtain job, the same day:

| Command | Time | What it says |
|---|---|---|
| `!get kit` | 124 to 213 s (13 runs) | `getting the kit (crafting_table, stone_sword, stone_pickaxe, stone_axe, 16 cobblestone, 6 food): first !gather 4`, each step's own replies, then `get kit: done in 124 s, 7 steps (gather 4, craft wooden_pickaxe 1, mine stone 24, craft stone_sword 1, craft stone_pickaxe 1, craft stone_axe 1, food 5)` |
| `!get stone_pickaxe` | 43 s (test patch) | `getting stone_pickaxe: first !gather 3`, then `get stone_pickaxe: done in 43 s, 4 steps (gather 3, craft wooden_pickaxe 1, mine stone 3, craft stone_pickaxe 1)` |
| `!craft wooden_pickaxe` with 6 logs | 7.7 s | `crafting 1 wooden_pickaxe (first 12 oak_planks, 1 crafting_table, 4 stick, crafting table)`, `crafted 1 wooden_pickaxe (3 oak_planks, 2 stick used) in 1.2 s; crafting table placed and picked up; first crafted 12 oak_planks, 1 crafting_table, 4 stick` |
| `!craft stone_pickaxe` with planks only | at once | `craft: no cobblestone for stone_pickaxe (3 cobblestone missing; it would craft 1 crafting_table, 4 stick first; !get stone_pickaxe gets it all)` |
| `!craft wooden_pickaxe` on leaf litter | 5.7 s | crafted; the table on a litter cell cleared first, picked up after |
| `!get iron_pickaxe` | at once | `get iron_pickaxe: no way to get iron_pickaxe yet: it needs iron_ingot, which is not gathered, mined, hunted or crafted from those` (before decision 0099) |

The table spot on a flat server, litter in every cell round the feet and leaves over them: before `craft: made no
wooden_pickaxe (no_table)` at once; after, crafted in 5.7 s, the table picked up again.

The kit on the fresh world, 13 runs from an empty inventory, each from a new copy of the world: all done, in 124 to
213 s (7 to 9 steps); one log trip each (4 logs asked, 5 or 6 felled), `mine stone 24` 49 to 58 s, each stone tool 3.3
to 8.4 s (the table placed and picked up each time), the food hunt 20 to 90 s. A first kit without the cobblestone and
with food as a hard target ended `stopped ...: !food 2 got nothing` with 4 of 6 food and no animal left within 48:
food became the soft target. In some runs the dug table's drop was not picked up before the next step planned, so the
job crafted a second table (and mined 3 more stone for the sticks' planks); both were picked up two steps later
(decision 0101 holds the table standing and counts it).

## Measured: the first night

`!get kit`, then `!home set` and `!shelter set` where the kit ended (the forest's edge, open grass or a clearing), the
clock to 11000, the bot alone until 500 the next morning, no armour, a stone sword. Monsters within 16: the server's
own count every 10 s by night (samples with one / samples, most at once), where it was taken.

| Run | Shell | Monsters within 16 | Deaths | Damage | End |
|---|---|---|---|---|---|
| owner, no kit (no tools, raw food) | none | - | 1 (arrow) | 45 in 11 hits, health 3 before the death | alive, 145 from home, fleeing |
| kit 1 | off | - | 1 (arrow) | 34 in 9 | alive, 66 from home (the food chore) |
| kit 2 | off | - | 1 (arrow) | 45 in 11 | alive, 119 from home, fleeing |
| kit 3 | off | 13 / 57, 5 | 3 (a witch's potions) | 106 in 59 | health 5, 24 from home, fleeing |
| kit 4 | on, not built (leaves over the head: the first rule took them for a roof) | - | 0 | 4, after dawn | home |
| kit 5 | on, 9 blocks | - | 0 | 0 | home |
| kit 6 | on, 10 | 40 / 56, 6 | 0 | 0 by night; 19 after it opened at 23000 (a skeleton at the open side, 20 to 6) | 24 from home (a hunt) |
| kit 7 | on, 10 | 7 / 55, 3 | 0 | 0 | home |
| kit 8 | on, 10, the dawn wait | 9 / 56, 2 | 0 | 0 | home |
| kit 9 | on, 2 placed, 5 cells open (leaf litter, before the cover rule) | 33 / 56, 5 | 1 (arrow) | 51 in 17 | health 8, 13 from home, fleeing |
| kit 10 | on, 5 placed, 3 open (leaf litter) | 56 / 56, 6 | 0 | 0 | shut at the end (4 hostiles at dawn) |
| kit 11 | on, 10, the cover rule | 32 / 55, 3 | 0 | 0 | shut at the end (1 hostile at dawn) |
| kit 12 | on, a leaf litter cell dug, 7 placed | 44 / 56, 9 | 0 | 12 in 6: a spider's bites through the shell, 20 to 9 | home |
| kit 13 | on, 9 | 13 / 56, 2 | 0 | 0 | home |

Off (and the owner's day without a kit): a death in each of the 4 nights. With the shell closed: 7 nights, no death,
no damage by night in 6 of them with up to 6 monsters within 16; in the 7th (9 within 16 at once) a spider bit the bot
6 times from outside the shell. The shells that stayed open came from leaves over the head (kit 4: the canopy rule) and
leaf litter in the cells (kits 9 and 10: the cover rule; with litter round the feet on the test server, 0 placed and 10
open in 3 of 3 before, walled in with 10 after the 4 litter cells were dug); the dawn wait came from kit 6.

The shell on a flat test server, 4 runs: walled in 2.4 to 4.4 s after the clock went to dusk (10 blocks, 6 of 16
cobblestone left), out and home 4.0 to 4.9 s after the clock went to dawn (2 of 2 cells dug, 8 left standing); under a
leaf canopy 3 over the head walled in with 9 (the leaves hold the roof, no support); under planks nothing placed
(`a roof over the shelter (oak_planks ...)`); off, nothing placed after 8 s inside.

## Open points

- A shelter that is one: `!shelter set` marks a point; on open grass it holds the bot where skeletons shoot it. The
  night shell (off) closes that gap where it was measured; on by default it needs runs on slopes, ledges and in water (a
  cell with no floor under it stays open) and a creeper's blast (it opens the shell).
- Not proven: the night shell on real terrain beyond the one forest; a creeper at the shell (the blast opens it); a
  shelter on a slope or a ledge; the corners (a spider reached through them once). The dawn wait on the fresh world past
  the run's end: three times it held the shell shut with hostiles near until the run stopped at 500; whether it opens at
  the cap with mobs still near was seen only on the test server. The cover rule on the fresh world: one night (kit 12)
  dug a litter cell and closed; the before and after numbers are the test server's. The obtain job with other wood kinds
  than oak and birch, in a desert or on snow, or with the stone deep under the surface (decision 0103 ran other ground);
  `!get bed` on real terrain (decision 0100). Anything on the Realm.
