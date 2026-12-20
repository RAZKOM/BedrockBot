# The early game

On a fresh survival world the bot can start with an empty inventory: one command gets it stone tools and food, a second
iron tools, armour, a shield, a bucket and a bed, and it gets through the nights on its own while it works.

## Day one: what to type

A typical first day, each command after the last one has finished:

| You type | What the bot does |
|---|---|
| `!get kit` | fells a few trees, crafts a wooden pickaxe, mines stone, crafts a stone sword, pickaxe and axe, keeps 16 cobblestone, hunts 6 food. About 2 to 4 minutes. |
| `!home set`, `!shelter set` | marks where it is as home and as the place it goes at night |
| `!get kit iron` | mines iron ore, sets a furnace down, smelts, crafts an iron pickaxe, sword, a shield, a bucket and the armour the ore allows, cooks its food, and makes and sets down a bed when sheep are near. 12 to 35 minutes, often over a night or two. |
| `!get bed` | hunts 3 sheep of one colour, crafts a bed and sets it down by home, so the bot sleeps there and respawns there |
| `!farm new` | makes a small wheat field near home (see [farming.md](farming.md) "A starter farm") |

`!get <item>` works for anything a recipe makes from things the bot can gather, mine or hunt: `!get stone_pickaxe`,
`!get furnace`, `!get iron_ingot 9`, `!get bucket`, `!get chest 2`, `!get white_bed`. Things it can just collect
(`!get oak_log 8`, `!get stone 16`, `!get beef`) work as before.

Turn on the night shell before the first night unless the bot has a bed or a roofed shelter: `!set nightShell on`
("Dusk and the night").

## Getting an item from nothing

`!get <item> [n]` with an item the bot has to make starts a job that works out the next step from what it carries, runs
it as if you had typed it (`!gather 4`, `!mine stone 24`, `!kill sheep 3`, `!food 6`, `!craft stone_pickaxe 1`), and
plans again when the step ends, until everything is carried. A tool it needs comes first: stone needs a wooden pickaxe,
iron ore a stone one. Every step answers in chat as usual.

What you see:

```
!get kit
getting the kit (crafting_table, stone_sword, stone_pickaxe, stone_axe, 16 cobblestone, 6 food): first !gather 4
... (each step's own replies)
get kit: done in 124 s, 7 steps (gather 4, craft wooden_pickaxe 1, mine stone 24, craft stone_sword 1, craft stone_pickaxe 1, craft stone_axe 1, food 5)
```

- `!get kit` (also `!get kit early`): a crafting table, a stone sword, pickaxe and axe, 16 cobblestone (for the night
  shell) and 6 food.
- `!get status` shows the step it is on: `get kit: step 3 !mine stone 24: ... (52 s)`. After the job: `get: idle
  (last: get kit: done in ...)`.
- `!get stop` ends the job and its step: `stopped get kit after 2 steps (at !mine stone 24)`.
- A command that moves the bot or gives it other work (`!goto`, `!come`, `!stop`, `!mine`, ...) ends the job too:
  `get kit: stopped by !goto after ...`.
- Food: with some food carried, a hunt that finds nothing more ends the job as done with the count (`food 4 of 6`).
- The end line also says what happened on the way: `replaced the stone_pickaxe (worn)`, `picked up the crafting
  table`, `used the furnace at x y z again`, `paused for 1 night`, `looked for sheep: walked 412 along the axes in 240
  s, none seen`. When the chat is busy or the bot has just died, the end line is held back and sent as soon as it can
  be (up to 2 minutes).
- A job takes at most 40 steps and 10 minutes a step.

## Craft chains: `!craft` makes the ingredients first

`!craft <item> [n]` with too few planks, sticks or other ingredients crafts them first from what the bot carries, and
sets a crafting table down (and picks it up again) when the recipe needs one:

```
!craft wooden_pickaxe
crafting 1 wooden_pickaxe (first 12 oak_planks, 1 crafting_table, 4 stick, crafting table)
crafted 1 wooden_pickaxe (3 oak_planks, 2 stick used) in 1.2 s; crafting table placed and picked up; first crafted 12 oak_planks, 1 crafting_table, 4 stick
```

- It uses what is carried first; spruce logs make spruce planks, and so on for every wood.
- It never uses tools, armour, food or the flight kit as an ingredient, and keeps what `craftReserve` holds.
- When a raw material is missing it names it and says whether `!get` can fetch it all: `craft: no cobblestone for
  stone_pickaxe (3 cobblestone missing; it would craft 1 crafting_table, 4 stick first; !get stone_pickaxe gets it
  all)`.
- The table goes on a free spot next to the bot; leaf litter, flowers or grass there are cleared first, and in a
  one-wide tunnel the bot digs a side spot out of the wall.
- A bed is `bed` on Bedrock; `white_bed` and the other colours name it too.

## The iron age: `!get kit iron`

From the stone kit, `!get kit iron` (or `!get iron kit`) gets an iron pickaxe, an iron sword, a shield and a bucket,
then as much iron armour as the ore covers, a bed when sheep are near, 16 cobblestone and 6 food. It mines 33 iron ore,
sets a furnace down, finds fuel (coal near, else planks or logs), smelts, crafts, puts the armour on and the shield in
the offhand, and cooks its raw food.

The parts work on their own too:

| You type | What it does |
|---|---|
| `!furnace` | sets a furnace down where the bot cooks (within 16 of home, or next to the bot without a home); crafts one from 8 cobblestone first if needed |
| `!furnace status` | the furnaces it would use |
| `!smelt [item] [n]` | walks to that furnace, puts the input and fuel in, waits by it and takes the output: `!smelt` (everything it carries), `!smelt iron 9`, `!smelt sand`, `!smelt beef 32`; more than 8 items go into up to 4 furnaces of its own, set down near home and picked up at the end |
| `!get iron_ingot [n]` | mines the ore and smelts it (also `gold_ingot`, `copper_ingot`, `glass`); `!get iron` still only mines raw iron |
| `!get iron_pickaxe`, `!get bucket`, `!get shield`, `!get iron_helmet`, ... | the same, through the ingots |

What to know:

- Smelting takes 10 s an item in a furnace, and the bot waits by it the whole time. More than 8 items go into up to 4
  furnaces of its own side by side: 64 iron takes about 3 minutes instead of the 11 one furnace takes. If it
  has to flee or the night comes, the furnace keeps going and the bot comes back for the output.
- A furnace it sets down stays; near home it is the home's furnace from then on.
- When the ore runs short, the armour is what it leaves out, and the end line says so: `get kit iron: done in 274 s,
  14 steps; short: iron_chestplate, iron_leggings, iron_helmet (!mine iron_ore 33 got 13); ...`.
- On a fresh world the whole iron kit took about 33 minutes over two nights in the runs that finished.

## A bed: sleeping through the night

The bot sleeps by itself in a bed within 8 blocks of its shelter or home (`autoSleep`), and a bed skips the night when
everyone online sleeps. A bed is also where it respawns.

| You type | What it does |
|---|---|
| `!bed` | sets the carried bed down by home, else by the shelter, else where it is (and marks a `bed` waypoint there); by day it clicks it once so the bot respawns there |
| `!bed status` | the beds it sleeps in and the beds it carries |
| `!get bed` | hunts 3 sheep of one colour, crafts the bed, then `!bed` |

- Sheep: it hunts within 32 blocks, then walks to up to two flocks it has seen before, then searches up to 96 blocks
  out along four lines for at most 5 minutes, by day only.
- While no bed is set down, the food hunt leaves 3 sheep alive for one.
- It does not use shears.

## Dusk and the night

At dusk a `!get` job ends the step it is on, says where it will spend the night, waits, and goes on by itself at dawn
(`jobDusk`, on):

```
get kit iron: paused for the night at step 6 (mine iron_ore 33: 15 of 33), at the shelter 10 64 3; resuming at dawn
get kit iron: dawn: going on (paused at !mine iron_ore 33)
```

Where it spends the night, the first that applies: a bed it can sleep in; the shelter (or home if no shelter is set);
the nearest roofed spot it can walk to, such as the end of a tunnel (`in the roofed spot at x y z`); walled in where it
is, when the night shell is on and it carries the blocks (`walled in where it stands (x y z)`). With none of them it
works on through the night and says so at the end (`worked through a night (nowhere to shelter)`).

**The night shell (`nightShell`, off).** A shelter set with `!shelter set` is only a point: on open ground skeletons
shoot the bot there all night. With `!set nightShell on` the bot walls itself in at an open shelter after dusk (10
throwaway blocks around its feet and head and over it) and digs one side open at dawn, once nothing hostile is within
16 blocks or 90 s have passed. It leaves a shelter that already has a roof as it is. In the measured nights, without it
the bot died in each of 4; walled in, in none of 7.

**The shell's blocks (`shellBlocks`, off).** A death drops the blocks. With `!set shellBlocks on` the bot keeps 10: it
digs dirt or stone near it by day (one-deep holes, never inside the base around home, never within 4 blocks of the
shelter): during a job before dusk and before the job ends, otherwise as a chore when it is idle.

## The morning after a night

The sun burns zombies and skeletons from about 23460 and they are gone by about 60 of the day; creepers, spiders,
witches and husks do not burn. With `!set jobMorning on` a job that waited out a night stays in the shelter until the
sun has done its work and nothing hostile is within 16 blocks, for at most 150 s:

```
get kit iron: morning: waiting (a creeper 9 blocks off)
get kit iron: dawn: going on after 150 s (the morning did not clear: witch 4 blocks off)
```

With `!set morningWay on`, for 2 minutes after such a night its walks keep 16 blocks away from hostiles where a way
around them exists (`walked out wide of the hostiles after a night` in the end line). Both are off by default; use them with
the night shell on.

## Mobs while it works

The bot strikes what comes within reach and flees below 8 health (`fleeHealth`), as always. On top of that, with guard
off:

- `workGuard` (on): it fights a witch near a job, and a lone skeleton or other archer that shoots at it from 16 blocks
  or less while its health is 14 or more, then goes back to work.
- `workArchers` (off): with two archers or more shooting at it, it walls itself in where it works, eats, and opens up
  once fewer than two are within 16 and its health is full; after 60 s walled in it stops the job.
- `creeperRise` (off): a creeper lit 2 or more blocks below (at the foot of a pillar) makes it go 2 blocks up.
- In a one-wide shaft a strike made with a block or a pickaxe in hand is made with its sword or axe instead.

## Setbacks

- **Worn tools.** A tool with fewer than `toolWearLimit` (10) uses left does not count: the job crafts a new one first,
  and a mine step stops when its pickaxe wears out and goes on with the new one (`replaced the stone_pickaxe (worn)`).
- **The crafting table** stays up between the job's crafts and is picked up before the bot walks off and at the end;
  one within 16 of home stays as the home's table.
- **A death in a job.** By default the job ends: `get kit iron: stopped by a death (arrow) after 580 s, 5 steps (at
  !smelt raw_iron 33); !set deathReturn on walks back for the drops`. With `!set deathReturn on`, by day it walks back
  (up to 160 blocks, before the drops vanish: 5 minutes once someone is near them; after a lava or fire death it goes
  for what landed beside it), picks the drops up, takes a smelt's output
  from the furnace and goes on: `recovered 5 of 5 stacks in 21 s; ...; going on with the job`. In a world that keeps
  inventories (`/gamerule keepinventory true`) nothing drops, so it never walks back: with `deathReturn` on the job goes
  on from where the bot respawned (`died (mob); I kept my things (the world keeps inventories): going on with the
  job`); off, it ends as above, saying it kept its things.
- **Low health.** A mine step that stopped for low health is followed by a wait until the health is back to 14 (up to
  3 minutes), then the job goes on.
- **No room for the table in a mine.** A craft that fails for want of room is tried again at home.
- **A step that is mostly fleeing** (a skeleton in the shade it cannot reach) ends the job after 2 minutes and names
  the mob: `...: 25 flights took 70 s (skeleton); the step was mostly flight`.

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `jobDusk` | on | a `!get` job waits out the night where the bot shelters and goes on at dawn |
| `nightShell` | off | walls the bot in at an open shelter at night, opens one side at dawn |
| `shellBlocks` | off | keeps the 10 blocks the night shell needs, dug from the ground near the bot |
| `jobMorning` | off | after a night, the job waits until the sun has burned the undead and nothing hostile is within 16 (150 s at most) |
| `morningWay` | off | after a night, the job's walks keep 16 blocks from hostiles for 2 minutes |
| `smeltShell` | off | a smelt that runs past dusk with no shelter or home within 16 waits walled in by the furnace |
| `smeltCookers` | 4 | a `!smelt` of more than 8 items goes into up to this many furnaces, blast furnaces or smokers of its own, set down near home and picked up at the end; 1: one furnace |
| `smelterKeep` | off | those furnaces stay standing near home as its smelter instead of being picked up |
| `cookFurnace` | on | with raw food and no cooker of its own near, it sets one down: near home a smoker or furnace carried, from the home chests or crafted from 8 cobblestone, outside every build and picked up after the cook; with no home, a furnace by it |
| `deathReturn` | off | after a death in a `!get` job, walk back by day for the drops and go on |
| `workGuard` | on | with guard off, fight a lone archer and a witch near a job, then go on |
| `workArchers` | off | with guard off, wall in from two archers or more at a job |
| `creeperRise` | off | go 2 blocks up over a lit creeper below |
| `autoSleep` | on | go to bed by itself at night |
| `toolWearLimit` | 10 | a tool with fewer uses left is not used and gets replaced |
| `protectRadius` | 48 | nothing within this distance of home is dug; mining and digging for blocks walk out of it first |
| `farmFood` | off | the farm feeds the bot before the hunt ([farming.md](farming.md)) |

## When it fails

| You see | What it means, what to do |
|---|---|
| `get <item>: no recipe for ...` / `no way to get ... yet: it needs ...` | the item cannot be made from things the bot can gather, mine or hunt (diamonds, nether items): get the missing part another way |
| `get bed: stopped after 30 s, 2 steps: !kill sheep 3 got nothing (kill sheep: 0/3, no more within 32 blocks)` | no sheep found, also after the search: bring sheep near, or give it 3 wool of one colour |
| `food 4 of 6: !food 2 got nothing (...)` | no animals left near; the job ended done with less food |
| `...: !mine iron_ore 7 got nothing (mine iron_ore: failed: got 0 of 7 iron_ore: the 29 iron_ore I know near are left alone: 20 inside the protected area round home, 9 sand or gravel over it)` | the ore it knows is inside the base around home or under sand: `!goto` somewhere else and run the job again, or lower `protectRadius` |
| `furnace: the walk home failed (...)`, `night: shelter unreachable (...), attempt 1/3` | the walk could not get there; the reason follows in brackets. A bot shut in a mine digs its own way out (up to 128 blocks) |
| `craft: no free cell next to the bot for a crafting table`, `craft: made no ... (no_table)` | no room for the table: no free cell by the feet, none on natural ground within 6 blocks and none on a built floor by the feet; inside a `!get` job it walks home and tries again, typed by hand move the bot first |
| `bed: no two free cells in a row next to me for it`, `furnace: no free cell next to me for it` | move the bot to open, flat ground |
| `bed: no bed carried (3 wool of one colour and 3 planks make one: !get bed)` | `!get bed` |
| `night shell: 0 throwaway blocks for 10 open cells; standing in the open` | it has no blocks: give it 10 cobblestone or dirt, or `!set shellBlocks on` |
| `night shell: 2 cell(s) open (x y z no_face, ...), 8 block(s) placed` | there was nothing to place a block against at those spots (a drop, a table); pick a flatter shelter |
| `get ...: stopped by a death (...)` | see "Setbacks"; `!set deathReturn on` |
| `get ...: stopped after ...: ...; the step was mostly flight` | a mob it cannot fight kept chasing it off: give it a sword, or move the work elsewhere |
| `get ...: stopped after ..., 40 steps: 40 steps and not done` | the step limit; run the command again, the job carries on from what is carried |
| `cook: no fuel (...)` | nothing left to burn: give it coal, planks or logs |

## What it does not do

- It makes no charcoal and no shears. A `!smelt` of more than 8 items goes into up to 4 furnaces of its own, set down
  near home and picked up again (blast furnaces for ores and smokers for food when what it carries makes them; never a
  furnace you set down; [build.md](build.md) "A split smelt (Track SM2)"). For 8 or fewer, a blast furnace or smoker you place
  near home is used: raw metal and ore smelt in the blast furnace and food cooks in the smoker, each
  twice as fast as in a furnace (`!smelt` says `smelting 32 raw_iron in the blast furnace at ...`); the rest (sand,
  cobblestone) goes to the furnace after. It uses one at a time. It never uses one that is part of a machine (a hopper
  over or under it or feeding it from the side, a hopper minecart within 2 blocks, redstone touching it), nor one that
  holds something it did not put there (your input, your fuel, a lava bucket): your automatic smelter and its fuel are
  left alone.
- It makes only the armour the first 33 iron ore covers; it does not go back for more.
- It does not fight archers at range unless `workGuard` or guard is on, and it does not clear mobs from the shelter's
  door in the morning.
- A death outside a `!get` job walks nowhere; `deathReturn` has not been tried on real terrain.
- The night shell covers the four sides and the roof, not the corners; on slopes, ledges and in water a side may stay
  open.
- A farm does not feed the bot in its first week: the first wheat comes on day 3 or 4.

How it works: [dev/early-game.md](dev/early-game.md) (decisions 0098, 0099, 0100, 0101, 0103, 0104, 0111, 0112, 0117,
0119, 0120; the farm 0102, 0105).
