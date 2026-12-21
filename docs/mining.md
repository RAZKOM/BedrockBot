# Mining ores

The bot mines the ore you name, digging its way there under safety rules, and picks up what drops. It can also dig
out a box for its stone (`!quarry`) or cut a straight tunnel (`!tunnel`).

## What to type

| Command | What it does |
|---|---|
| `!mine <block> [n]` | mines n blocks of that kind (default 1, up to 100 000), e.g. `!mine coal_ore 8`. `coal` means coal ore and deepslate coal ore |
| `!mine <block> n <block> n ...` | several kinds in one trip, each with its own count, nearest first: `!mine iron_ore 8 coal_ore 16 diamond_ore 4` |
| `!mine ores n` | n blocks of any ore |
| `!mine status` | what it is doing and how many ores it knows: `mine coal_ore: dig, 3/8 mined, 0 tunnelled, 1 skipped, mode baritone, 12 seen (4 remembered)` |
| `!mine stop` | stops the job (`!stop` does too) |
| `!get coal 4` | the everyday way to ask for ore: `!get` picks mining when the item is mined (docs/get.md) |
| `!quarry`, `!tunnel` | see "Quarry and tunnel" below |

`!mine` stops a running `!farm`, and `!farm` stops `!mine`. Guard, flee and the night shelter take over when they
must; the job goes on afterwards. `!pause` holds it and `!resume` lets it go on.

## What you see

```
!mine coal_ore 8
mining 8 coal_ore/deepslate_coal_ore
mine coal_ore: 8/8 done
```

Other end lines (the chat's end line and the job's note on the panel and Discord are the same words, from one
function: `mineEnd` in tasks/process/mine.ts):

- `mine coal_ore: partly done: got 5 of 8 coal_ore: no more coal_ore known near: explore further, or mine elsewhere;
  2 left alone: beside water or lava`: nothing more of it is known and no new ore was found by branch mining (below);
  the targets the break rules leave alone are counted with their reason (a container or a built block, inside the
  protected area, sand or gravel over it, beside water or lava, under the feet).
- `mine ender_chest: failed: got 0 of 1 ender_chest: the ender_chest I know near is left alone: protected (a container
  or a built block: never mined); my own is picked up by !put <item> in ender with Silk Touch`: nothing was mined and
  every one known is left alone: the line says why instead of `explore further`.
- When branch mining could not start, the end line says why and what to do:
  `mine emerald_ore: failed: got 0 of 2 emerald_ore: no more emerald_ore known near, and emerald is mined at y 232 in
  the mountains (standing at y 63): bring me up into the mountains, then run it again`; inside the base: `... walk me
  out of the base, then run it again`.
- `mine coal_ore: partly done: got 3 of 8 coal_ore: my health got low: let me heal, then run it again`: it stops
  below 8 health.
- `mine coal_ore: partly done: got 3 of 8 coal_ore: no pickaxe that can mine coal_ore is carried: craft or bring one`
  (diamond needs an iron pickaxe or better); a pickaxe set aside to be mended says so:
  `the netherite_pickaxe is set aside to be mended (10 uses left; !mend): bring another pickaxe, or mend this one`.
- `mine coal_ore: stopped after 3/8`: the answer to `!mine stop`.
- Several kinds: `mining in one trip: 8 iron_ore, 16 coal_ore, 4 diamond_ore`, then
  `mine iron+coal+diamond: iron 8/8, coal 16/16, diamond 4/4 done`.
- Stone, dirt, deepslate and netherrack (what `!get cobblestone 64` mines) are blocks the bot also places to climb
  out of its holes. Such a job mines the blocks its climb back up will place on top of the count, places its other
  spare blocks first, and counts what it carries, so `64/64 done` means 64 more in the inventory. When the climb took
  more, it mines the rest where it came up. Still short: `mine stone: partly done: got 60 of 64 stone: the climbs back up
  placed 6 of them and mining more here did not make up for it: run it again for the rest`.
- After branch mining the end line says how far it dug:
  `mine iron_ore: partly done: got 212 of 1000 iron_ore: no more iron_ore known near: explore further, or mine
  elsewhere; explored 3 rounds (420 blocks dug)`.

`!status` shows the job with its progress and time left, for example `mine coal_ore 3/8 (dig, 1 skipped), eta 40 s`,
`mine diamond_ore 3/7 (dig, 0 skipped, vein 3/7)` while it takes a group of ore blocks, or
`mine iron_ore 212/1000: exploring (round 3, 420 blocks)` while it branch-mines.

## Which ore it goes for

By default (`mineSeenOnly` off) the bot goes for every matching block it knows: the server sends every block of the
loaded chunks, so the bot knows buried ore within about 32 blocks, plus ore it remembers from earlier visits. It
digs its way to buried ore. With `!set mineSeenOnly on` it mines only ore it could have seen: ore with at least one
face open to air (or remembered from when it was). Either way it remembers the ore it has seen, also after a restart.

Safety rules hold in every case: it never digs a block next to water or lava, never one under sand or gravel (unless
the falling blocks cannot land on it), never the block under its own feet, never within `protectRadius` (48) of home,
and never a block someone built (planks, glass, a chest ...).

It takes a whole group of the same ore at once and picks up every drop, also drops that fell into the hole an ore
left. Before each new target it picks up its own kind of items lying within 8 blocks.

## Mining v4 and v3 (`mineMode`)

There are two ways the bot plans its digging; `!set mineMode` chooses. The default, `baritone`, is mining v4: it
plans one way to every ore it knows at once and takes the cheapest. `!set mineMode v3` is the older mining v3: one ore
at a time, walking where it can and otherwise digging a straight tunnel or a shaft to it (a tunnel of at most
`mineTunnelLen` blocks). Both keep the same safety rules and both branch-mine when nothing is known.

### The loop in mode `baritone`

In mode `baritone` the bot looks at every ore it knows (at most 64, nearest first), drops those its safety rules refuse,
and walks one planned way that ends at the cheapest of them, digging through rock on the way and placing blocks to
climb back out of a hole it dug (it places nothing within `protectRadius` of home). Every 2 seconds on the way it looks
again; when the ore it heads for is gone, it plans again. On arrival it mines the ore and the rest of its group.

An ore it cannot reach is skipped for the rest of the session; after two "no way" answers in a row from the same spot
it skips that whole group of ores for the job. The blocks its rules refused are counted, one log line a look, not one
a block: `mine: skipped 578 blocks: protected_area 578 (stone at x y z: protected_area; ...)`.

The details: [dev/mining.md](dev/mining.md) "The loop in mode `baritone`".

## Branch mining: when no ore is known

When the bot knows no ore of the kind (coal, iron, copper, gold, redstone, lapis, diamond, emerald), `!mine` does not
give up. It digs a staircase down to that ore's best depth and digs a 2-high tunnel with side branches there, mining
whatever ore it finds, until it has n:

```
branch mining iron_ore: none known, digging down to y 16 (staircase from 120 64 -40)
branch iron_ore: 3/3 in 148 s; iron at y 16: staircase 50 steps, tunnel 3 + 8 in 1 branch, 3 finds, 169 blocks dug
```

The depths (`mineBranchY auto`): coal 40, iron 16, copper 48, gold -16, redstone and diamond -58, lapis 0, emerald 232
(only on a mountain). `!set mineBranchY 12` digs every ore's tunnel at y 12. It starts outside the base: standing
within `protectRadius` of home, it first walks out past the base's edge. It puts a torch down every 8 blocks when
`allowPlace` is on and it carries torches. A blocked staircase (gravel, water) backs up and turns. When the run ends by
itself, the bot walks back up the staircase (`walking back to the surface`) and then home when home is set. It
walks back the way it came, through its own tunnels and up the steps it dug, a short stretch at a time; where it
dropped down on the way (a hole it dug straight down, a ledge), it climbs back up there, building up with the blocks
it dug or digging a few steps, instead of digging a new tunnel.

## Quarry and tunnel

`!quarry` digs out a box layer by layer, top first, for its stone, and leaves a staircase in the wall to walk out on.
`!tunnel` cuts a straight tunnel. Both need a pickaxe.

| Command | What it does |
|---|---|
| `!quarry here <w> <d> <depth> [north\|south\|east\|west]` | the box in front of the bot: d blocks forward starting one block ahead, w wide around the bot (an even width has the extra column on the right), from the block under its feet down depth layers; the way the bot faces unless you name one. `!quarry here 8 8 4` |
| `!quarry <x1> <y1> <z1> <x2> <y2> <z2>` | any box, corners included, in any order |
| `!tunnel <here\|north\|south\|east\|west> <length> [<w>x<h>]` | a straight tunnel from the bot's feet, w wide around it and h high, default 3x3: `!tunnel here 20`, `!tunnel east 40 5x4` |
| `!quarry status`, `!tunnel status` | progress and time left |
| `!quarry stop`, `!tunnel stop` | stop (`!stop` stops either) |

```
!quarry here 8 8 4 east
quarry 8x4x8 going east: x y z to x y z, 4 layers, stairs from x y z, about 4 min
quarry 8x4x8: layer 2/4, 120 dug, 3 skipped (run), eta 1 min 20 s
quarry 8x4x8: layer 4/4, 253 dug, 0 skipped done in 412 s [cells: 253 stone]
```

What it leaves alone: built blocks (planks, torches, rails, carpets), chests and other containers, beds, spawners,
ice, a block that holds up a door, torch, ladder or sign, a block under a player, and anything next to water or lava;
nothing under such a liquid cell is dug in the layers below, so water and lava stay walled in. Inside the base it
digs (you gave the box), but never those. At the end of a quarry the bot climbs back out on its staircase. A layer
wider than 64 is dug in parts of at most 64 x 64; the status then says `layer 2/4, part 3/6`. A tunnel gets a torch
every 8 blocks when the bot carries torches, and holes in its floor are filled. A quarry about 8 x 8 x 4 takes about
4 minutes with a diamond pickaxe (about 63 blocks a minute). The start line's estimate counts the box's cells at that
rate, the dirt, sand and gravel cells at 1.35 s each by hand when no shovel is carried; the end line counts the cells dug
by block (`[cells: 41 dirt, 9 stone]`), not the drops.

**A shovel first.** A box with 16 or more dirt, sand, gravel or other shovel cells and no usable shovel carried (one
worn down to `toolWearLimit` does not count) gets one before the first dig: at home the best plain shovel out of the
home chests (netherite, diamond, iron, stone), else an iron shovel crafted from what is carried, else a stone one. A
shovel in a chest that its last read found worn down to `toolWearLimit` is not counted (the plan and the take judge by
the same rule), and when the kind planned does not come out, the next kind in the chests is tried, then a craft,
before the cells are dug by hand. On a Realm the start line promised `an iron_shovel from the chests at home` when the
only one there was worn, and the 2 stone shovels in another chest were never tried. The
start line says where it comes from, decided before the line is said (`a shovel first for its 54 dirt and sand cells (an
iron_shovel from the chests at home)`), the step its line (`quarry: took an iron_shovel out of the chests at home for
the 54 dirt and sand cells`). With none to be had the start line says the cells are dug by hand and why (`its 71 dirt
and sand cells by hand (home out of reach; no stick to craft a stone one)`), and the game chat's end line ends `dirt by
hand`. While 16 or more such cells are left, between two layers the bot crafts one as soon as what the box gave makes
it possible (a tree's logs for the sticks, the stone's cobblestone): `quarry: crafted a stone_shovel from what the
quarry dug for the 40 dirt and sand cells left`.

**The stairs start at the ground.** The staircase is cut from the layer that has ground beside the stairs' corner:
when the top layers of the box are open air (a box drawn above the grass), the treads begin at the grass and the bot
climbs out onto it, with no block placed outside the box. Before, its first treads were in the air, the job stopped
after its first layer (`no way out below y 97: the tread at ... is open (air)`) and the climb out pillared cobblestone
outside the box. The start checks the treads as the job will: a first tread that is open now (a cave, air) is refused
with the job's own words (`quarry: no way out below y 64: the tread at ... is open (air) (the stairs' first tread: pick a
box whose stair corner is solid)`), and a later one makes the start line say where the job will stop (`...; it stops
above y 58 (the tread at ... is open (air))`).

The game chat's end line is a short form that fits the chat: `quarry 5x3x5: 73 dug in 99 s (46 dirt, 25 grass_block, 2
stone); dirt by hand`, fewer kinds of cell when it is long; the whole line goes to the panel and the log.

The dug stone is the produce: it is kept. `!set quarryKeepStone off` drops stone, cobblestone, deepslate and dirt when
the inventory is full instead.

## A full inventory

A job that has its count never empties its inventory or goes home: `!mine coal_ore 8` at 8 of 8 ends done where it
stands, however full. With fewer than 2 free slots before that, the job empties its inventory: into the `stashChest` when one is set, else a carried
shulker box, and junk is dropped. Still full, it walks home, unloads there and comes back to go on:
`inventory full: unloading at home, back in about 2 min`. With no home, or no room in the home chests, the job ends
with what it did:
`mine coal_ore: failed after 2/4 (inventory full and no home chest has room: put a chest at home, or !home set)`. Home more than 1 000 blocks away: it does not walk there by itself, and the job ends partly done with
`inventory full and home is 8193 blocks away: I only go home to unload by myself within 1000 blocks; !home go sends me
home, or !drop <item> makes room`. See docs/home.md "A full inventory is a trip home".

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `mineMode` | `baritone` | how it plans: `baritone` (all known ore at once) or `v3` (one ore at a time) |
| `mineSeenOnly` | off | on: only ore with a face open to air |
| `mineDirect` | on | (mode `v3`) dig a straight tunnel or shaft to ore no walk reaches; off: walk and dig through only |
| `mineTunnelLen` | 32 | blocks of one tunnel at most, and of branch tunnel without a find (1..256) |
| `mineBranchY` | `auto` | the depth of branch mining: `auto` (each ore's best) or a number -64..320 |
| `protectRadius` | 48 | nothing is dug within this many blocks of home (0 = off); built blocks are never dug anywhere |
| `digPenalty` | 60 | how much a walk avoids digging: 60 means a walk of about 13 extra blocks beats one dug block |
| `quarryKeepStone` | on | off: `!quarry` and `!tunnel` drop stone and dirt when full |
| `throwawayMin` | 16 | blocks kept for pillars and filling holes |
| `stashChest` | `none` | a chest (`x y z`) a full inventory is emptied into |

## Limits

| What | Limit | When you need more |
|---|---|---|
| `!mine` count | 1 to 100 000 | a full inventory is a trip home, so a large count only takes longer |
| `!quarry` size | at most 512 across and 384 deep (the world) | `quarry: 601x6x4 is too big (at most 512 across): quarry it in two boxes` |
| `!quarry` distance | the box within 64 blocks and loaded | `quarry: the box is 80 blocks away (at most 64): !goto near it first` |
| `!quarry` shape | a 1-wide box at most its length + 1 deep, a 1x1 box 1 deep (no room for stairs out) | make it wider |
| `!tunnel` | 1 to 4096 long, 1 to 9 wide, 2 to 9 high | `tunnel: 10x3: width 1..9, height 2..9` |

Why each limit is what it is: docs/commands.md "Limits".

## When it fails

| You see | What to do |
|---|---|
| `mine needs a task that can walk (start with --walk, --home or --target realm)` | start the bot with walking |
| `usage: !mine <block> [n] \| <block> n <block> n ... \| stop \| status` | check the block name and the count |
| `mine coal_ore: 5/8, no seen coal_ore left ...` | nothing more is known and branch mining gave up or does not apply (not a branch ore, emerald below 232): walk elsewhere, or `!explore` first |
| `... no tool in the inventory harvests diamond_ore` | give it a better pickaxe |
| `... stopped at 3/8, health low` | let it eat and heal, then run it again |
| `tunnel blocked: protected at x y z` (mode `v3`) | the straight way passes a protected or built block: mine from another side |
| `branch mining iron_ore: inside the base (protectRadius 48 round home) and no way out of it found` | walk it out of the base first |
| `staircase blocked at x y z after 6 detour(s)` | water or gravel all around: try from another spot |
| `quarry needs a pickaxe` | give it a pickaxe |
| `quarry: a player is in or over the box (at x y z); step off it first` | step off |
| `quarry: the box is not loaded (x y z): !goto near it first` | `!goto` near the box |
| `blocked: no way out below y N` | a cave, water or a chest beside the staircase: the bot climbed out; quarry a box that avoids it |
| `quarry ...; could not get back up: ...` | the bot is still in the pit: `!top` |
| `not running a quarry` | nothing to stop |

## What it does not do

- It does not light its tunnels except the torches of branch mining and `!tunnel`.
- A straight tunnel (mode `v3`) does not go around a protected block in its line; it skips the ore.
- In mode `baritone` it places blocks to climb out of its own holes even when `allowPlace` is off for walks (never
  within `protectRadius` of home).
- Ore seen in chunks that are not loaded is remembered but walked to only through ground the bot remembers.

How it works: [dev/mining.md](dev/mining.md). Decisions 0016, 0021, 0030, 0038, 0043, 0053, 0127.
