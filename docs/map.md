# The map

The control panel ([panel.md](panel.md)) shows a 2D map of what the bot knows about the world: the ground it has
seen, the bot and what is around it, and the places it remembers.

Tap a block or drag a box to send the bot there or set it to work. Every action is one chat command: the sheet opens
the panel's preview with the exact `!command` (and a box's size), and **Run now** or **Add to queue** sends it like
every panel action ([panel.md](panel.md) "The preview").

The map is painted from the bot's world cache ([world-cache.md](world-cache.md)): loaded ground is bright, ground the
bot only remembers is paler the older the memory, and ground it never saw is dark. The `/map` debug page
([world-cache.md](world-cache.md) "Debug map") stays; it paints with the same colours.

## Views

- **Desktop** (from 800 px wide): the map is always on the left, under the panel's Now strip (health, food, the job
  with its time left, **Stop**) and with the command bar under it; the rest of the panel is on the right. On the map's
  right are its controls: follow (the target), zoom `+` / `-`, box mode, and layers.
- **Phone**: the **Map** tab at the bottom. The strip folds to one line with Stop.

The map's switches (layer, overlays, textures) are kept in this browser. A phone on another tab loads nothing for the
map until the map shows.

**Gestures** are touch first:

- **Drag** pans. **Pinch** zooms about the fingers' midpoint. The **wheel** zooms about the pointer. The zoom goes
  from 1/16 CSS px per block (a 360 px phone then shows 5 760 blocks across: "Zooming out") to the closest zooms,
  where each block shows its texture.
- **Tap** a block for its sheet. A right-click or a long-press does the same.
- **Follow** (on at the start) keeps the bot centred. Panning turns it off; the target button turns it on again and
  re-centres.
- **Box mode** (the square button): a drag draws a box, and the four corner handles can then be dragged. A tap draws a
  one-block box.

The layout works from 360 px wide: the controls sit in one column on the right, and the sheet slides up from the
bottom; from 800 px the sheet is a card on the right.

## Layers

| id | What it shows |
|---|---|
| `surface` | The default. Each column in its surface block's map colour, shaded like the in-game map: relief against the column to the north, liquids darker with depth with the game's checkerboard. In a dimension with a roof (the Nether) the ground under the roof is shown, so you see the floor the bot walks on and not the bedrock roof. At the closest zooms (10 CSS px per block and more) each column shows its block's top-face texture. |
| `class` | Only air, solid, water and lava, shaded by height: what the map knew before it had surface blocks, and what columns without surface data always show. |
| `slice` | A horizontal cut at one height. The **-** / **+** buttons or the slider move it one block at a time; it starts at the bot's feet. Remembered columns show air (dark), solid (grey), water (blue) or lava (orange) for each block. Loaded columns show the real block's colour, and a tap names it (`100 12 -50: iron_ore`). The slice covers at most 8 chunks around the view. |

## Zooming out

Zoomed out past the detailed area around the view's centre (33 x 33 chunks), the map shows an **overview** under it:
every chunk the bot has seen, coarser. It looks like the detailed map, only coarser: one pixel stands for 4 x 4 blocks,
or for a whole chunk at the farthest zooms. Chunks never seen stay dark. A tap on the overview names the most common
block of that pixel and its mean height, marked `(overview)`, with the chunk's age (`remembered, seen 3 h 5 min ago`);
it offers no Dig, because a pixel stands for many blocks.

What a phone (360 x 640 CSS px) shows:

- **Close** (3 CSS px a block, the start): about 120 x 213 blocks. Loaded chunks bright, remembered ones faded,
  textures from 10 px a block. The status reads `N chunks`.
- **Out** (about 0.9 px a block): about 405 x 720 blocks. The overview fills every seen chunk at 4 blocks a pixel, the
  detailed map of the centre drawn over it. The status reads `N chunks, overview 1:4 (squares)`.
- **Far** (down to 1/16 px a block): up to 5 760 x 10 240 blocks: the whole area the bot has seen, a pixel a chunk,
  faded by age. The bot, its trail, waypoints and home are still drawn. The status reads
  `N chunks, overview 1:16 (squares)`.

The Y-slice layer has no overview: it shows its 8 chunks around the view.

## Overlays

Each overlay has a switch in the layers panel.

| id | Default | Data | Drawn as |
|---|---|---|---|
| `bot` | on | the bot's position and heading | a white arrow by its heading, drawn last |
| `trail` | on | where the bot went (about one point a second, 300 kept) | a faint line |
| `path` | on | the bot's planned path and goal | a yellow line and an X at the goal |
| `waypoints` | on | the bot's waypoints | cyan diamonds, named at close zoom |
| `home` | on | home and the night shelter | green (home) and violet (shelter) squares |
| `players` | on | players the bot sees | dots, named at close zoom |
| `hostiles` | on | hostile mobs | red dots |
| `passive` | on | passive and neutral mobs, and the herds the bot remembers | green dots; herds as rings (`herd: 5 cow (penned)`) |
| `items` | off | items on the ground | small yellow dots |
| `ores` | off | ores the bot's memory marks | diamonds coloured by ore (diamond cyan, iron tan, gold yellow ...). Off by default (the owner's choice): the marks include ores buried in stone the bot never saw (the server sends whole chunks), so it is x-ray. A switch stored by an older page is dropped once |
| `chests` | on | the chests the bot remembers | brown squares; a tap shows what the bot knows is inside (`holds 12 coal, 3 iron ingot (2/27 slots)`, `read 3 min ago`) |
| `spawners` | on | spawners | crossed squares |
| `beds` | on | beds | red squares |
| `stations` | off | crafting tables, furnaces, smokers, blast furnaces | tan squares |
| `farmland` | on | farmland | brown cells |
| `forests` | off | a chunk with many logs, at the logs' centre | green rings with the log count |

A tap lists the markers within 1.5 blocks under the block's name: its height, and for a chest its contents.

## Actions

The sheet offers the actions that apply. For a block, "feet" means the block above the tapped one: its surface y + 1,
or the bot's y when the map does not know the height.

| id | Label | Command | When |
|---|---|---|---|
| `walk` | Go here | `!goto x feet z` | the height is known, or the bot's is |
| `fly` | Fly here | `!fly x feet z` | the bot wears or carries an elytra |
| `wp` | Set waypoint... | `!wp set <name> x feet z` | asks a name in the preview (1..32 of a-z 0-9 _ -); Run now stays off until it is valid |
| `home` | Set home here | `!home set x feet z` | as Go here |
| `shelter` | Set shelter here | `!shelter set x feet z` | as Go here |
| `dig` | Dig this block | `!build clear x y z x y z` (a 1 x 1 x 1 clear) | the block is known and not air, water, lava or bedrock |
| `tunnel` | Tunnel to here | `!tunnel <north/south/east/west> <length>` | the block is within one block of a straight line north, south, east or west of the bot, 2 to 4096 away (`!tunnel` digs a 3 x 3 tunnel from the bot's feet) |
| `clear` | Clear | `!build clear x1 y1 z1 x2 y2 z2` | a box |
| `fill` | Fill | `!build fill x1 y1 z1 x2 y2 z2 <block>` | a box and a block picked from the inventory |
| `floor` | Floor | `!build floor x1 y1 z1 x2 z2 <block>` | a box and a picked block (at the lower y) |
| `wall` | Wall | `!build wall x1 y1 z1 x2 z2 <height> <block>` | a box and a picked block; along the drag, first corner to second, from the lower y up |
| `quarry` | Quarry | `!quarry x1 y1 z1 x2 y2 z2` | a box at most 512 across, within 64 blocks of the bot (a layer wider than 64 is dug in parts) |

The box's y range is two numbers. They default to the lowest and highest surface of the box's columns, and you can
edit them. The sheet shows the size (`5 x 3 x 5 = 75 blocks`) with every box command. The block picker lists the blocks
the bot carries, most first. A box action that destroys (Clear, Quarry) has a red Run now.

**Limits before sending.** A box action over one of the bot's limits is off in the sheet, with the reason and what to
do: a quarry wider than 512 (`600 across: a quarry is at most 512. Split it in 2.`) or more than 64 blocks from the bot
(`... Send it near first (Go here), then quarry.`); Clear and Fill over 262 144 blocks, Floor over 262 144 in area, Wall
over 262 144 along the drag times its height (`300 000 blocks: a build is at most 262 144. Split it in 2.`). These are
the bot's own limits ([commands.md](commands.md) "Limits"). A box is not held to 64 on a side.

**What is not offered.** Mining a single ore by position needs no command of its own: Dig is `!build clear` on one
block. `!get <ore>` does not take a position.

**Offline.** While the bot is not in the world the sheet shows the connection's state instead of actions, as the
panel's menus do.

## When it fails

- **A block shows its colour, not its texture**: the server has no game art installed, or the textures are switched
  off in the layers panel, or the texture is missing for that block. The colours are always there.
- **Parts of the map are dark**: the bot has never seen those chunks.
- **The overview fills in late**: a square is built when the page first asks for it; one still building is asked
  again a second later. Remembered ground in the overview can be up to 30 s behind the bot's memory.
- **The map lags a second or two**: the page lost its live connection and is polling (every 2 s); it still works.
- **Ground you panned away from looks pale**: the page keeps tiles it showed before, but treats them as remembered once
  they leave the detailed area; they are fetched fresh when you come back.
- **An action is missing from the sheet**: it does not apply there (Fly here needs an elytra, Dig a known solid block,
  Tunnel to here a block straight north, south, east or west of the bot).
- **An action is greyed out with a reason**: the box is over one of the bot's limits ("Limits before sending"). Split
  it, or send the bot nearer first.

How it works: [dev/map.md](dev/map.md). Decisions [0062](decisions/0062-map-screen.md) (the map screen),
[0141](decisions/0141-map-overview.md) (the overview), [0060](decisions/0060-surface-layer.md) (the surface layer and
colours), [0156](decisions/0156-panel-by-the-owners-questions.md) (the panel's layout around the map).
