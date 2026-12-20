# `!light`: an area safe from hostile spawns

Hostiles (zombies, skeletons, creepers, spiders) spawn wherever a floor is dark enough, inside a base's buildings too,
in broad daylight under a roof. `!light` works out which spots of an area a hostile could spawn on and puts down as few
torches as light every one of them. It says the count first and places nothing until you say `yes`.

## What to type

| Command | What it does |
|---|---|
| `!light <radius>` / `!light <radius> here` | The square of that radius round the bot (1 to 64), from 8 blocks under its feet to 16 over them (less for a small radius). |
| `!light <radius> <x y z>` / `!light <radius> <waypoint>` | The same square round a place. |
| `!light <design>` | A design `!design` saved: its box, 2 blocks round it (the doorstep, the foot of the walls) and its roof. |
| `!light <waypoint>` | A square of radius 16 round the waypoint. |
| `!light <x1 y1 z1 x2 y2 z2>` | Any box (feet cells: a spot counts when a mob's feet would be in the box). |
| `... instant` | On a world where the bot is op'd: the torches set at once with `/setblock`; `!undo` takes them away again ([operator.md](operator.md)). |
| `... yes` | No preview: it starts at once. |
| `!light yes` / `!light no` | Runs the preview that waits (5 minutes), or drops it. |
| `!light status` / `!light stop` | How far it is; stop it (the torches placed stay). |

The preview gives the numbers before anything changes:

```
!light 12
light: 12 round me (340 64 -58): 214 dark spawn spots of 610 (96 dark by day too): 7 torches (4 on walls, 3 on floors); 20 carried
light: !light yes places them; !light no drops it
```

With too few torches carried it says what the coal or charcoal and sticks it carries make (`7 torches (...); 0 carried,
8 can be crafted from what I carry`).

The end line starts with how it ended (`done`, `partly done`, `failed`), then says what it placed (counted in the world
at the end: a torch whose click a fight interrupted and the server placed counts, one no longer there does not), in
how long, and any spot still dark with why:

```
light: done: 12 round me (340 64 -58): placed 7 torches in 48 s, no dark spawn spot left
light: partly done: design castle: placed 23 torches in 240 s; 120 spawn spots still dark (9 out of reach on foot: `instant` places them if I am op'd)
light: failed: design castle: no torch placed in 219 s; 8353 columns of the area not seen (not loaded): walk near them and run it again
```

The end line goes to whoever typed the command, at the chat's quiet level, once; its game-chat short form leaves out
the area's label and keeps the rest (`light: done: placed 7 torches in 48 s, no dark spawn spot left`). `!light yes`
says the count and an estimate of about 6 s a torch (`light: placing the torches of 12 round me (340 64 -58): 7 torches,
about 42 s`). An `instant` job's end line names the
area the same way (`light: done: 19909 118 -403 to 19990 167 -327: 12 torches in 1.7 s; !undo takes them away`).

Planning takes about 0.2 s for a radius of 16 and under a second for 64 (a yard of 129 x 25 x 129 with walls: 109
torches). An area of more cells than 128 x 48 x 128 is refused (light it in parts), and so is one the bot has not
loaded (go near it first). A member may light an area, as they may `!build`; `instant` is the owner's. `!queue add`
takes `!light` only with `yes` at the end (`!queue add !light 16 home yes`): see the preview first.

## Where the torches go

- **Spawn spots.** A cell a hostile can spawn in: a floor whose top is whole under it (not glass, leaves, stairs, a
  slab's bottom half, a carpet), two cells of room with no block and no water, and a block light of 0. By day the sky must be dark there
  as well (under a roof, in a cave); at night the open sky counts too. See "Measured on BDS" for the rule.
- **As few torches as light them all.** Every cell a torch could go in is tried with its own light (a flood fill
  through the world as it is), and the torch that lights the most spots still dark is taken next, until every spot is
  lit; a torch no spot needs any more is dropped. Where two places light the same spots, a torch on a wall comes
  before one on a fence or a wall post, before one on the floor (a wall torch takes no floor and is not walked into).
- **Never by redstone or a machine.** No torch goes in, on or next to (the 26 cells round) redstone dust, a repeater,
  a comparator, an observer, a piston, a hopper, a dropper, a dispenser, a rail, a lever, a button, a pressure plate,
  a target, a tripwire, a note block, a sculk sensor, a daylight sensor, a redstone lamp or block, a trapped chest, a
  copper bulb, or a door, trapdoor, fence gate or furnace one of those touches (a door on a circuit, a cooker in the
  owner's machine): a torch is a redstone power source and would switch them. Not on farmland, in a crop or over
  farmland either, and not where a player or the bot stands.
- **Spots left.** A spot only a forbidden cell would light stays dark; the preview says how many and where the first
  is (`light: 3 spots no torch may light (14 next to redstone): first at 12 64 -40`).

## Survival

The bot crafts the torches the preview counted from the coal or charcoal and sticks it carries before its first walk
(also the walk to an area it has to load first). It plans from the blocks it knows, then gets the torches it needs:
the ones it carries, then the ones the coal or charcoal and sticks it carries make (four a craft; sticks from planks,
planks from logs), before any walk; only
what is still short comes from its carried shulker boxes and the home chests ([home.md](home.md)), and what the craft
lacks is fetched from them as well. It walks to each torch's cell, the nearest next, and places it on the face
planned. Short of torches, it places the ones that light the most first and says why the rest are dark
(`short of 2 coal`). A torch that could not be placed is planned again from another cell after the round, up to 3
rounds.

- **The walks never dig or build, nor fall far.** The area is usually someone's base, so every walk of `!light` breaks
  no block and places none, whatever `allowBreak`, `allowPlace` and `digWay` say, and takes no fall that would cost
  health. A torch spot no walk reaches that way (the top of a sealed tower, a roof with no stairs) is out of reach on
  foot.
- **Out of reach is found fast.** Each walk has a bound: 3 times the straight line to the spot plus 24 blocks of flat
  walking (a climb counts at its price). It is planned first within that bound, by the walk's own rules (at most
  40 000 nodes and 1 s); a search that finds no way within the bound has tried every way there is within it, and the
  spot is skipped at once, in well under a second. A walk is also capped in time, in its plans' length and in the
  blocks it walks (1.25 times its bound, from its planned way when the search found one), so a walk whose plans keep
  ending short cannot wander. When the search is cut (the edge of the loaded world, or its budget) and the nearest it
  gets is more than 4 blocks under the spot (the floor of a tower whose top room has no stairs), the spot is skipped
  as well, and a walk ends at once when its plan stops that far under the spot. A spot skipped is not planned again, nor the cells within 2 of it, and the end line says
  how many were skipped, with the hint that `instant` places them when the bot is op'd.
- **A refused torch is not tried again.** When the server refuses a torch, its cell is not planned again in that job,
  and neither is that kind of torch (floor or wall) on that block: the planner takes a neighbour. The end line says
  how many were refused and on what (`2 refused by the server (floor grass_path)`).
- **Cells not loaded are never guessed.** A plan is made only over the area loaded: when part of it was dropped
  (the bot walked home for torches), the bot walks near it first, and a torch whose cell is not loaded is walked to
  and read there, not skipped as taken. An area that stays not loaded after 4 walks ends `partly done` or `failed`
  with the count of columns not seen. "No dark spawn spot left" is said only of an area read whole.

It is a job like `!build`: the flee, a guard fight and the night rule pause it, and the resume plans the area again
from the world as it is (the torches placed so far light their part). `!stop` or `!light stop` ends it.

After a job begun at home that ended away from it (more than 8 blocks, at most 256), the idle bot walks home 60 s
after the job's end ([processes.md](processes.md)). `!stop` holds that walk (and the chores) for 5 minutes, and stops it when it has
begun, so a light job far out can be followed by another command there.

## Instant

`!light ... instant` (the owner's, the bot op'd with cheats on) turns the plan into one
`/setblock x y z torch ["torch_facing_direction"="..."] keep` a torch, at the `buildInstantRate`. Nothing is saved
first: the `!undo` entry is the list of torches set, and `!undo yes` takes each away with
`/fill x y z x y z air replace torch` (a cell holding something else by then is left as it is). Such a torch list never
pushes a build's save out of the undo book ([operator.md](operator.md) "Undo"). A cell that is no longer air when its
command comes is left as it is (`keep`) and counted in the end line. The preview and `!light yes` are the
operator's ([operator.md](operator.md) "Preview, then yes").

## Measured on BDS

Bedrock's light is not Java's, so the rules here were measured on BDS 1.26.65.1 with the truth pack
(`truth:light` reads `getLightLevel` and `getSkyLightLevel` of every cell of a box; `truth:spawnlog` logs every natural
spawn with the light at its feet) by `bot/test/e2e/light-measure.test.ts`. The model gives the server's level in
every open cell of the measured scenes (`bot/test/unit/light.test.ts`).

### Block light

A source gives its level at its cell (a torch 14, a lantern, glowstone, a sea lantern, a shroomlight,
a froglight, a jack o'lantern, a campfire and a beacon 15, a lit furnace 13, an end rod and a copper torch 14, a soul
torch, a soul lantern, a soul campfire and crying obsidian 10, a redstone torch, an enchanting table, an ender chest
and glow lichen 7, an amethyst cluster 5, magma 3, a brown mushroom 1; minecraft-data's `emitLight` matched all of
them). It loses a level a step to each of the six neighbours. A block that is not a full opaque cube lets it through:
glass, leaves, water, slabs, stairs, fences, walls, chests, panes, cobwebs, snow layers, trapdoors, scaffolding,
slime, honey and carpet lose nothing more, ice and a hopper take 3 a step instead of 1 (the step loses the block's
filter or 1, whichever is larger: not 1 plus the filter). Stone, dirt, mud, soul sand, packed ice and tinted glass
stop it. An opaque source (glowstone) reads 0 at its own cell and gives its light to its neighbours.

### Sky light

15 under the open sky, straight down through air and glass with no loss. Once it is less than 15
(through leaves, water, beside a roof) it spreads and loses a level a step like block light: under a 7 x 7 roof on
posts the middle reads 11, under 3 x 3 leaves 13. The night darkens it: the server reads 15 at noon and 4 at
midnight in the open (11 off), 9 just before sunrise (time 23000).

### The spawn rule

A hostile (a zombie, a skeleton, a creeper, a spider, a witch) spawns only where the block
light at its feet is 0. By night that is all it takes, in the open as well; by day the sky must be dark too (under a
roof, in a cave). Measured with a dark stone room 31 x 3 x 31 and an open grass yard, each with a torch in the middle,
natural spawning on and the mobs cleared every 5 s, 240 s at noon and 240 s at midnight:

| | by day (noon) | by night (midnight) |
|---|---|---|
| hostile spawns in all (slimes and endermen apart) | 110, every one at block light 0 and sky light 0 | 1 627, every one at block light 0 |
| in the room | 48, none within the torch's 13 blocks (18 there if light did not count) | 67, none within 13 blocks (25 if it did not count) |
| in the open yard | 0 | 13, none within 13 blocks of the torch; the sky light there reads 4 |

So a block light of 1 keeps hostiles out day and night, and `!light` lights every spawn spot to at least 1; the
night's sky light (4 at midnight) keeps nothing out. The sky limit by day between 0 and 15 was not measured; the
preview's "dark by day too" counts a sky light of 7 or less, as Java does.

### Floors

In a dark room by day and by night (75 cells of each kind, 150 tries in all): mobs spawned on grass (28),
stone (22), dirt (20: the farmland dried), a top slab (15), ice (8) and in a snow layer of one (21: it has no
collision box); none on glass, leaves, upside-down stairs, a bottom slab or a carpet. Farmland, a path, soul sand and
mud (a top 0.875 to 0.94 high) were not measured; they count as spawn floors, so they get light.

Not kept out by light: slimes spawned in slime chunks below y 40 at any light (95 of them), and 2 of 3 endermen by
day spawned in the open at light 15.

### Torch supports

The bot's own click (sneaking, a torch in hand) on the top and on the side of 113 blocks, each read back
(`bot/test/e2e/light-support.test.ts`, BDS 1.26.60). The planner puts a floor torch only where the server took one,
and the test fails when the two disagree.

| Floor torch | Blocks |
|---|---|
| Taken | every full block tried (stone, dirt, grass, sand, gravel, planks, logs, wool, concrete, ores, ice, glass, slime, honey, a beacon, a spawner, a furnace, a barrel ...), soul sand, mud, a top slab, a double slab, upside-down stairs, a top trapdoor, a fence, a wall, a glass pane, iron bars, a hopper |
| Refused | a path, farmland, a chest, an ender chest, a shulker box, a lectern, a composter, a cauldron, an enchanting table, a stonecutter, a daylight sensor, a carpet, a campfire, leaves, scaffolding, a snow layer, a bottom slab, stairs, a bottom trapdoor |

A wall torch was taken on the side of every full block tried and refused on panes, bars, fences, walls, slabs,
stairs, trapdoors, a hopper and the blocks above that refuse a floor torch (a composter took one on its side). The
planner puts wall torches on solid full blocks other than redstone, machines and glass; a path is no longer a floor
for a torch, though mobs spawn on it (it gets light from a neighbour).

## Tests

- `bot/test/unit/light.test.ts`: the model against the measured scenes (`bot/test/unit/fixtures/light-scenes-1.26.65.json`),
  the spawn rule, the planner (a dark room, a room with pillars, an open yard, redstone, a lever on a door, a wheat
  field), the survival job with fakes, the instant plan's commands and the words.
- `bot/test/e2e/light-cmd.test.ts` on `bds-light` (udp/19214, flat, normal; `node scripts/bds.mjs --profile light`):
  a dark room with a redstone line and an open yard; hostiles spawn there at night; `!light` in survival with only
  coal and sticks crafts and places the torches; then the server reads no dark spot and the same night spawns none
  there (slimes and endermen apart). A second room lit by `!light ... instant yes`, then `!undo yes`. LIGHT_SPAWN_S
  sets the spawn window. Measured: 76 hostiles spawned in the room and the yard in 150 s of night before; `!light`
  planned 10 torches (4 on walls, 6 on floors) for the 1 135 dark spots, crafted them and placed them in 50 s; after,
  0 dark spots by the server and no hostile in 150 s of night (2 slimes). The instant room took 4 torches in 0.8 s.
- `bot/test/unit/rf26.test.ts`: an area dropped after the preview, one that stays not loaded, a tall build whose top
  is out of reach (no walk there, every walk without digging or placing), a walk that fails, refused torches, the undo
  book's kinds, crafting before fetching, the end line's head.
- `bot/test/e2e/light-support.test.ts`: the torch supports measured (see "Torch supports"); the planner must agree
  with the server on every block.
- `bot/test/e2e/light-rf26.test.ts`: a stone tower with a sealed top room (skipped fast, not a block of it dug), an
  area left 250 blocks behind (walked back to and lit), a grass_path floor (no refused click), an instant `!light`
  after 10 saves (none pushed out, `!undo yes` takes the torches away), and torches crafted from the coal and sticks
  carried while the home chest holds 64.
- `bot/test/e2e/light-measure.test.ts` (LIGHT_MEASURE=1): the measurement above, written to `.work/lt1/measure.json`;
  `bot/test/unit/fixtures/light-scenes-1.26.65.json` is made from it.
