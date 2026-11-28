# The map screen

The control panel ([panel.md](panel.md)) opens on a full-screen 2D map of what the bot knows about the
world: its world cache ([world-cache.md](world-cache.md)) with the surface layer
([decisions/0060](decisions/0060-surface-layer.md)), the bot and what is around it, and the places it
remembers. You can tap a block or drag a box to send the bot there or set it to work. Every action is
one chat command: the sheet shows the exact `!command` (and a box's size) first, and one tap on **Send**
posts it through `POST /api/cmd` like every panel action. Decision:
[decisions/0062](decisions/0062-map-screen.md).

The `/map` debug page ([world-cache.md](world-cache.md) "Debug map") stays. It is a plain page on the
health server that polls `/map.json`, and it paints with the same module as the map screen
("Painting" below).

## Views

- **Map** (the default). A fixed full-screen canvas over the page. In the top left a compact HUD
  shows health, food, the current job with its ETA, and **Stop** (`!stop`). On the right are the
  controls: **Cards**, follow (the target), zoom `+` / `-`, box mode, and layers.
- **Cards**: the panel's cards as before. The **Map** button in the header goes back to the map.

The choice is kept in this browser: `localStorage` `bbpanel-view`, in try/catch like every storage
access. A tiny script in `<head>` applies it before the first paint, so a phone that chose the cards
does not flash the map. The map's switches (layer, overlays, textures) are kept in `bbpanel-map`. A
page on the cards joins no map topic and fetches no tile until the map shows.

**Gestures** (`client/mapinput.ts`) are touch first:

- **Drag** pans. **Pinch** zooms about the fingers' midpoint. The **wheel** zooms about the pointer.
  The zoom goes from 1/16 CSS px per block (a 360 px phone then shows 5 760 blocks across, all from
  the overview: "Overview" below) to the closest textured zooms.
- **Tap** a block for its sheet. A right-click or a long-press does the same.
- **Follow** (on at the start) keeps the bot centred. Panning turns it off; the target button turns it
  on again and re-centres.
- **Box mode** (the square button): a drag draws a box, and the four corner handles can then be
  dragged. A tap draws a one-block box.

The layout works from 360 px wide. The HUD shrinks and ellipsises the job, the controls sit in one
column on the right, and the sheet slides up from the bottom; from 760 px the sheet is a card on the
right.

## Layers

| id | What it shows |
|---|---|
| `surface` | The default. Each column in its surface block's map colour, shaded like the in-game map: relief against the column to the north, liquids darker with depth with the game's checkerboard. In a roofed dimension (the Nether) the under-roof layer is shown, so you see the floor the bot walks on and not the bedrock roof. At the closest zooms (10 CSS px per block and more) each column shows its block's top-face texture ("Textures"). |
| `class` | The cache's 2-bit classes (air, solid, water, lava) shaded by height: the view from before the surface layer, and what columns without surface data always show. |
| `slice` | A horizontal cut at one height. The **-** / **+** buttons or the slider move it one block at a time; it starts at the bot's feet. Remembered columns show the 2-bit class of each cell (air dark, solid grey, water blue, lava orange). Loaded columns show the real block's colour, and a tap names it (`100 12 -50: iron_ore`). The slice is fetched per height for at most 8 chunks around the view (`GET /api/map/slice`). |

## Painting

Painting lives in one module, `health/panel/client/paint.ts`. It has no imports but types, reads no
browser global (base64 is decoded in the module), and covers:

- decoding a tile (the `/map.json` form and the compact form);
- surface colours;
- relief shading against the column to the north;
- liquid depth shading;
- the class view, and the class fallback for columns without surface data;
- the freshness fade;
- the Y-slice;
- the text a tap shows.

The map screen imports it as a browser module. The `/map` page is a classic inline script on the plain
health server, which has no panel, no `/ui/` route and no token, so it embeds the same file as text:
`health/map/paint.ts` `PAINT_JS` is `paint.ts` with its types stripped (Node's
`stripTypeScriptTypes`, as the panel serves its modules) and the `export` keywords dropped, made once
per process. A unit test checks that `PAINT_JS` paints the same pixels as the module.

**Freshness.** A loaded (live) tile is drawn as it is. A remembered tile is mixed toward pale grey
(`MAP_PALE`, 168 172 178) by

    fade(age) = 0.25 + 0.35 x (1 - 2^(-age / 24 h))

So it is 0.25 at once, 0.43 after a day, 0.51 after two days, and approaches 0.6. The older the
memory, the paler the column. Loaded tiles have an outline on the debug page.

**Textures.** `GET /tex/<block>.png` is the block's top face, 16 x 16 (decision 0046's reader of the
installed `minecraft-assets` package, the same tints as the map colours). It has the same name rule
(`[a-z0-9_]{1,64}`), the same token, and the same caching as `/icons/`: a day for a picture, 5 minutes
for a 404. Art at higher resolution is scaled to 16 x 16, and an animated texture uses its first
frame. The page builds one 256 x 256 canvas per tile, with each column's texture shaded and faded like
its colour: at most 3 per frame (the others show their colours until a later frame, so a pan stays
smooth), 96 kept, the least recently drawn dropped first. A 404 keeps the colour. The textures are off when the server has no art (`state.icons`
false) or when the owner switched them off. Nothing derived from the art is in git.

## Wire

| What | How |
|---|---|
| First load and window changes | `GET /api/map/tiles?cid&cx&cz&r&pal[&since&win][&live=1]`, gzipped. It returns the compact tiles of the window (r up to 16 chunks; incremental with `since` + `win` like `/map.json`) and registers the window of client `cid` for the `map` topic. The page asks when the view leaves the registered window or grows, and again every 45 s to keep the registration (it expires after 2 min). |
| Tile changes | The `map` topic on the panel's stream (`GET /api/stream?topics=...,map`), an event topic. Every second, when the cache's revision moved, the server sends the tiles that changed in any registered window: `{from, rev, dim, tiles?, palFrom?, palette?}`. A message whose `from` is newer than the page's revision means one was missed, so the page fetches with `since` = its revision. A dimension change sends `{reset: true}` and the page reloads its window. With no streaming client nothing is sent, and the revision moves on, so a late client gets no backlog. |
| Overlays | The `map-live` topic, a state topic (a snapshot, then deltas): `{dim, bot: [x, y, z, yaw], trail: [[x, z]...], path, goal, busy, result, ents: {id: [kind, type, x, y, z, name?]}, home, shelter, wps: [[name, x, y, z]...]}`. Sampled every second while a stream listens. |
| Marks | `GET /api/marks?cx&cz&r` for the view's window, every 15 s while the map shows: chests with what the chest memory knows (`top`, `stacks`, `size`, `readAt`), herds, and `blocks` (ores, spawners, beds, stations, farmland, forests) from the cache's marks. |
| Y-slice | `GET /api/map/slice?y&cx&cz&r&pal` (r up to 8): `{y, tiles: [{cx, cz, live, updatedAt, y, c, n?, p?}]}`. `c` is the cache class of each cell (64 bytes), and `n` + `p` the block names of loaded columns (u8 indices into `p`, which indexes the palette; 255 = air or unknown). |
| Overview | `GET /api/map/overview?lvl&rect&pal` (the index of the view) and `GET /api/map/overview?lvl&sq&pal` (a batch of squares), gzipped. No topic: see "Overview" below. |
| Without the stream | The page polls `/api/map/tiles` every 2 s with `live=1` (the overlays come along) and the slice with it. The overview is asked the same way with or without the stream. |

**Compact tiles** (`CompactTileSchema`) cut the payload in two ways:

- **Heights.** `yb` (a base) plus `y8` (256 x u8 offsets, 255 = nothing) when the tile's height range
  fits in 254, else `y` (int16) as before.
- **Surface y.** `sd` (256 x int8, surface y minus height) when every offset fits, else `sy` as
  before.

**The palette.** `p` indexes one global palette per process, append-only, so each answer and message
carries only the entries the client lacks (`pal` = how many it has, `palFrom` / `palette` = the new
ones). The server waits for an entry's colour before it sends the entry, so a colour never changes
after a client has it.

**Measured.** These numbers compare `/map.json` with `/api/map/tiles` for the same window on bds-cache's
generated terrain (from the panel-map e2e measurement lines; gzip is `gzipSync` level 6). Two
random areas are shown: land with forest, and open ocean. At r=12 the window held 399 tiles, the chunks
the bot had seen.

| Window | Area | `/map.json` raw | `/map.json` gzip | `/api/map/tiles` raw | `/api/map/tiles` gzip |
|---|---|---|---|---|---|
| r=4 (81 tiles) | land | 173 849 | 30 408 | 119 668 (-31 %) | 23 793 (-22 %) |
| r=4 (81 tiles) | ocean | 156 340 | 10 265 | 128 608 (-18 %) | 9 588 (-7 %) |
| r=12 (399 tiles) | land | 825 256 | 146 786 | 558 779 (-32 %) | 110 639 (-25 %) |
| r=12 (399 tiles) | ocean | 767 670 | 42 994 | 634 715 (-17 %) | 41 246 (-4 %) |

**After the first load,** the stream moves only the tiles that changed: about 1.4 KB per tile on
generated terrain. The first message after a client registers was 25 tiles, 35.7 KB; one changed block
was 1 tile, 1.0 KB.

**The open page over 10 s** (r=4, the bot standing):

- The `map` topic sent 12 messages, 14 711 B raw (2 379 B gzip). Over ocean it sent 12 messages, 37 445 B raw
  (2 830 B gzip).
- The old page's poll, five `/map.json?since=&win=` calls, would have moved 22 005 B raw (7 074 B gzip) on
  land and 39 959 B raw (6 402 B gzip) over ocean,
  because each answer repeats the overlays and the palette.

The overlays now come once a second as `map-live` deltas, which these counts do not include. The unit
budget test measures a busy delta at 1 276 B.

The budgets are in `health/panel/budgets.ts` (`mapMessage`, `mapLive`, `mapLiveDelta`, `mapFetch`).
`panel-budgets.test.ts` checks them on synthetic worst cases.

## Overview

The full-detail tiles stop at a window of radius 16 chunks (`MAP_TILES_MAX_R`, 33 x 33 chunks) round
the view's centre: one tile is about 1.4 KB on the wire, so a wider window would cost too much. Zoomed
out past it, the page draws an **overview** under the tiles: every chunk the world cache holds, in
memory or in its region files, coarse. Decision: [decisions/0141](decisions/0141-map-overview.md).

**Squares and levels.** The unit is a *square*: one region of the cache (32 x 32 chunks, 512 x 512
blocks). A square comes at one of two levels:

| Level | Blocks a pixel | Pixels | When the page uses it |
|---|---|---|---|
| fine (`OVERVIEW_FINE` 4) | 4 x 4 columns | 128 x 128 | the view is wider than the tiles' window and a block is at least 0.75 device px (a pixel of the square then covers 3 or more) |
| coarse (`OVERVIEW_COARSE` 16) | a chunk | 32 x 32 | below 0.75 device px a block; the tiles are then neither fetched nor drawn |

A pixel takes the most common surface name of its columns (as the game's zoomed-out maps do), their
mean surface y for the relief, the class at that y, and the mean depth of a liquid. A roofed dimension
uses the under-roof layer, as the tiles do. The page paints a square with the tiles' rules
(`client/squares.ts` on `paint.ts`): the colour, the relief against the pixel to the north (the north
square's last row at the edge), liquids darker with depth, the class view, and each chunk's freshness
fade. So the overview looks like the tiles it stands for, only coarser.

**Seen and not seen.** Each square carries each chunk's age in minutes (`t`: 0 = loaded now, 65 535 =
never seen). A chunk never seen is transparent, so the map's dark background shows there, as for a
missing tile. A remembered chunk fades with the freshness curve above, by its own age. A tap on the
overview names the pixel's block and mean y, marked `(overview)`, with the chunk's age (`remembered,
seen 3 h 5 min ago`). It offers no Dig: a pixel is a mean of 16 or 256 columns.

**The wire.**

1. `GET /api/map/overview?lvl&rect=rx0,rz0,rx1,rz1&pal`: the index of the view, every square in
   the rect that holds a chunk, with its `ver` (`-1` when it is not built yet): `[[rx, rz, ver]...]`.
   The rect is at most 160 squares a side.
2. `GET /api/map/overview?lvl&sq=rx,rz,ver;...&pal`: the squares the page lacks or holds at another
   `ver`, nearest the view's centre first. One answer carries at most `OVERVIEW_BATCH_FINE` 6 fine
   or `OVERVIEW_BATCH_COARSE` 64 coarse squares. A square whose `ver` the page has comes back as
   `{same: true}`. One still building after 2 s is in `pending`, and the page asks for it again a
   second later.

A square (`OverviewSquareSchema` in `health/map/schema.ts`):

- `p`: a local table of global palette indices (up to 255 names), and `n`: per pixel a u8 into it
  (255 = no name: the class colour);
- `yb` + `y8` (u8 offsets) when the square's height range fits in 254, else `y` (int16);
- `c`: the class, 2 bits a pixel; `d`: liquid depth, u8 a pixel, only when the square has a liquid;
- `t`: per chunk its age, u16 minutes.

The palette is the tiles' global palette (`pal` / `palFrom` / `palette`, the same rule). Answers are
gzipped.

**Cost, and where it is paid.** A square is built on the server when a page asks for it, one square
at a time. A remembered chunk is inflated and only its column arrays and surface trailer are read
(`summary.ts` `decodeMapColumns`). A region file is read whole, without entering the cache's region
LRU. A loaded chunk is read from its live summary. The build runs in slices of at most 4 ms, which
yield to the event loop between them, so the bot's tick never waits on it. Each built square keeps a
token per chunk (the record's CRC-32, or the live summary's revision). A rebuild runs when the cache's
counter for that region moved, at most every `OVERVIEW_REFRESH_MS` (30 s), and only when a page asks;
it re-reads only the chunks whose token changed. `ver` is a CRC of the tokens, so a rebuild with no
change gives the same `ver` and the page keeps its square. `ver` also holds a per-process salt, so
after a restart, which brings a new global palette, the page fetches its squares again. The server
keeps the coarse level of up to 1 024 squares (about 20 KB each) and the fine level of the 48 most
recently asked (about 100 KB each). Older fine squares are rebuilt when asked again.

The Y-slice layer has no overview: it shows its 8 chunks round the view.

**The page** keeps 768 coarse squares and 64 fine ones (least recently received dropped first). It asks
for the index 150 ms after the view settles and every 30 s while the overview shows. It draws the
other level's squares first, so a zoom shows what it had until the new level comes. The overview uses
no stream topic: it works the same with or without the stream, and a page on the cards asks for
nothing.

**Kept tiles.** The page used to drop every tile outside its window. It now keeps up to
`MAP_TILES_KEEP` 2 048 tiles, about two full windows of radius 16 or 25 of radius 4. In a phone
browser a tile with its canvas is about 15 KB, so that is about 30 MB at most. When the store is full,
the least recently fetched tiles outside the window go first. The `map` topic only covers the
registered window, so a kept tile may miss changes. A kept tile that was loaded is shown as
remembered from the moment it left the window, and fades from then on. When it is back in the window,
the next fetch brings it again (it was outside the registered window, so it comes whole). A message
for a kept tile is still taken; a message for a tile the page never had, outside its window, is not.

**What the page shows at three zooms** (a phone, 360 x 640 CSS px):

- **Close** (3 CSS px a block, the start): about 120 x 213 blocks, inside the tiles' window. Full
  tiles as before: loaded chunks bright, remembered ones faded, textures from 10 px a block. No
  overview request. The status reads `N chunks`.
- **Out** (about 0.9 px a block): about 405 x 720 blocks, 25 x 45 chunks, wider than the window. The
  fine overview fills every seen chunk of the view at 4 blocks a pixel. The full tiles of the window
  round the centre, and kept tiles from before, are drawn over it. Never-seen chunks stay dark. The
  status reads `N chunks, overview 1:4 (squares)`. A tap outside the tiles reads the overview.
- **Far** (down to 1/16 px a block): up to 5 760 x 10 240 blocks, 360 x 640 chunks. The coarse
  overview, a pixel a chunk: the whole area the bot has seen, faded by age, dark where it never went.
  No tile is fetched or drawn. The overlays (the bot, its trail, waypoints, home) are still drawn.
  The status reads `N chunks, overview 1:16 (squares)`. On a screen of 1 device px per CSS px the
  coarse level starts below 0.75 px a block; on one of 3, below 0.25.

**Measured.** The synthetic numbers come from `PANEL_MEASURE=1 ... test/unit/cache/map-overview.test.ts`
on the PC. The cache was written to region files, and its "natural" terrain is noise heights with a few
names, water and sand. Gzip is level 6.

| Cache | Level | Answer | Raw | Gzip | Build |
|---|---|---|---|---|---|
| 8 400 chunks, a 21-chunk trail over 27 squares | index | 27 squares | 271 | - | - |
| the same | coarse | all 27 squares, 1 answer | 197 055 | 19 962 | 427 to 542 ms in slices (44 to 56 us a chunk, longest slice 8 ms) |
| the same | fine | 6 squares, 1 answer | 443 119 | 36 724 | - |
| 4 096 chunks, a block of 4 squares | coarse | 4 squares | 29 425 | 6 342 | 206 to 227 ms (48 to 51 us a chunk) |
| the same | fine | 4 squares | 295 425 | 57 846 | - |
| the same, random names (worst case) | fine | 4 squares | 296 065 | 201 030 | - |

One full square (1 024 chunks) took 51 ms in all, with the longest slice 5 ms, and timers ran between
the slices. Reading a region file (about 350 KB) takes about 2 ms, and the decode 25 to 28 us a chunk
once warm. On a cold process the first build has one event-loop gap of about 40 ms, which is code
warm-up and not a GC pause; after that the longest gap is about 8 ms. The server's memory is about
1.1 MB for 27 coarse and 6 fine squares. On the Mac (the test host, at nice 10) the same test built
the trail's 27 coarse squares in 272 ms (28 us a chunk, longest slice 8.2 ms) and the block's 4 in
121 ms (longest slice 4.5 ms); the sizes were the same to a few bytes.

On a flat test server (e2e `panel-overview`), a bot was teleported over a grid of 8 x 8 hops, 20
chunks apart. That gave 23 936 chunks seen, in 36 squares:

- index 609 B, 3 ms;
- all 36 coarse squares in one answer: 212 805 B raw, 5 929 B gzip, 464 ms;
- the server's work: 414 ms, 17 us a chunk, longest slice 4.8 ms;
- the bot's `/healthz` meanwhile answered in at most 5 ms;
- 12 fine squares in 2 answers: 8 135 B gzip, the larger 4 109;
- asked again with their `ver`s: 36 of 36 `same`, 2 097 B.

A flat world compresses far better than real terrain, so the synthetic natural terrain above is the
guide for sizes. The budget `mapOverview` (256 000 gzip) is over the worst case.

## Overlays

Each overlay has a switch in the layers panel; the switches are built from `mapdefs.ts`
`MAP_OVERLAYS`, so the markup needs no change for a new one.

| id | Default | Data | Drawn as |
|---|---|---|---|
| `bot` | on | `map-live` `bot` | a white arrow by its yaw, drawn last |
| `trail` | on | `map-live` `trail` (about one point a second, 300 kept) | a faint line |
| `path` | on | `map-live` `path` and `goal` (the navigator's report) | a yellow line and an X at the goal |
| `waypoints` | on | `map-live` `wps` (the afk task's waypoints) | cyan diamonds, named at close zoom |
| `home` | on | `map-live` `home` and `shelter` | green (home) and violet (shelter) squares |
| `players` | on | `map-live` `ents` of kind player | dots, named at close zoom |
| `hostiles` | on | `map-live` `ents` of kind hostile | red dots |
| `passive` | on | `map-live` `ents` of kind passive or neutral, and `/api/marks` herds | green dots; herds as rings (`herd: 5 cow (penned)`) |
| `items` | off | `map-live` `ents` of kind item | small yellow dots |
| `ores` | off | `/api/marks` `blocks.ore` (cache marks) | diamonds coloured by ore (diamond cyan, iron tan, gold yellow ...). Off by default (owner's choice): the marks include ores buried in stone the bot never saw (the server sends whole chunks), so it is x-ray; map prefs version 2 drops an `ores` switch stored by version 1 once |
| `chests` | on | `/api/marks` `chests` | brown squares; a tap shows what the chest memory knows (`holds 12 coal, 3 iron ingot (2/27 slots)`, `read 3 min ago`) |
| `spawners` | on | `/api/marks` `blocks.spawner` | crossed squares |
| `beds` | on | `/api/marks` `blocks.bed` | red squares |
| `stations` | off | `/api/marks` `blocks.station` (crafting tables, furnaces, smokers, blast furnaces) | tan squares |
| `farmland` | on | `/api/marks` `blocks.farmland` | brown cells |
| `forests` | off | `/api/marks` `blocks.forest`: a chunk with `FOREST_LOGS` or more log marks, placed at the logs' centroid | green rings with the log count |

A tap lists the markers within 1.5 blocks under the block's name: its height, and for a chest its
contents.

## Actions

The sheet offers the actions that apply (`mapdefs.ts` `MAP_ACTIONS`). For a block, "feet" means the
block above the tapped one: its surface y + 1, or the bot's y when the map does not know the height.

| id | Label | Command | When |
|---|---|---|---|
| `walk` | Go here | `!goto x feet z` | the height is known, or the bot's is |
| `fly` | Fly here | `!fly x feet z` | the bot wears or carries an elytra |
| `wp` | Set waypoint... | `!wp set <name> x feet z` | asks a name (1..32 of a-z 0-9 _ -); Send stays off until it is valid |
| `home` | Set home here | `!home set x feet z` | as Go here |
| `shelter` | Set shelter here | `!shelter set x feet z` | as Go here |
| `dig` | Dig this block | `!build clear x y z x y z` (a 1 x 1 x 1 clear) | the block is known and not air, water, lava or bedrock |
| `tunnel` | Tunnel to here | `!tunnel <north/south/east/west> <length>` | the block is within one block of a straight line north, south, east or west of the bot, 2 to 256 away (`!tunnel` digs from the bot's feet) |
| `clear` | Clear | `!build clear x1 y1 z1 x2 y2 z2` | a box |
| `fill` | Fill | `!build fill x1 y1 z1 x2 y2 z2 <block>` | a box and a block picked from the inventory |
| `floor` | Floor | `!build floor x1 y1 z1 x2 z2 <block>` | a box and a picked block (at the lower y) |
| `wall` | Wall | `!build wall x1 y1 z1 x2 z2 <height> <block>` | a box and a picked block; along the drag, first corner to second, from the lower y up |
| `quarry` | Quarry | `!quarry x1 y1 z1 x2 y2 z2` | a box (`!quarry` caps each side at 64) |

The box's y range is two numbers. They default to the lowest and highest surface of the box's columns,
and you can edit them. The sheet shows the size (`5 x 3 x 5 = 75 blocks`) with every box command. The
block picker lists the blocks the bot carries, most first.

**What is not offered.** Mining a single ore by position needs no new command, because Dig is
`!build clear` on one block. `!get <ore>` is not positional. No command was missing, so there is no
`chat/commands-map.ts`.

**Offline.** While the bot is not spawned the sheet shows the banner's state instead of actions, as
the panel's menus do.

## Files

| File | What |
|---|---|
| `health/panel/client/paint.ts` | the shared painting (above) |
| `health/panel/client/tiles.ts` | the tile store: fetches, the `map` topic, gaps, the palette, the slice, the kept tiles (an LRU) |
| `health/panel/client/overview.ts` | the overview on the page: its level, the index and batches, the kept squares, drawing, a tap's pixel |
| `health/panel/client/squares.ts` | an overview square decoded and painted with `paint.ts`'s rules (pure) |
| `health/panel/client/mapview.ts` | the screen: the view switch, layout, drawing, the tap sheet, layers, HUD |
| `health/panel/client/mapinput.ts` | gestures (pan, pinch, wheel, tap, box handles) |
| `health/panel/client/maptex.ts` | the textures of the closest zooms |
| `health/panel/client/overlays.ts` | markers from `map-live` and marks, and their drawing |
| `health/panel/client/mapsheet.ts` | the sheet: what was tapped, the actions, confirm before Send |
| `health/panel/client/mapdefs.ts` | the registries: overlays, layers, actions (pure; the server and the guards import it) |
| `health/map/live.ts` | `MapLive`: the topics, `/api/map/tiles`, `/api/map/slice`, the window registry |
| `health/map/data.ts` | `MapBuilder` (tiles, `live()`), `packTile`, `GlobalPalette` |
| `health/map/overview.ts` | `MapOverview`: the squares built from the cache in slices, their tokens and `ver`, the index, the answers |
| `world/cache/summary.ts`, `world/cache/cache.ts` | `decodeMapColumns` (a record's columns and surface only); `regionVersion`, `mapRegions`, `mapRegion` |
| `health/map/paint.ts` | `PAINT_JS` for the debug page, generated from `paint.ts` |
| `health/panel/marks.ts` | `/api/marks`: chests with contents, herds, block marks |
| `health/panel/icons/colours.ts` | `BlockColours.texture` (`/tex/`) |

## Recipes

### Add an overlay

1. Add an entry to `MAP_OVERLAYS` in `client/mapdefs.ts`: an id, a label, a colour, on or off by default,
   and the source. The layers panel gets its switch from this.
2. If the data is new, add it to the source:
   - `MapBuilder.live()` in `health/map/data.ts` for something that moves (sampled every second, sent
     as deltas). Keep it small: the `mapLive` budget.
   - `mapMarks` in `health/panel/marks.ts` for something remembered (fetched every 15 s).
3. Push the markers in `markers()` in `client/overlays.ts` behind `on('<id>')`, with a shape and a
   label. Add `more` lines if a tap should show details.
4. Add a row to "Overlays" above. The guard test fails until the row is there.
5. Run the unit tests: `map-guards.test.ts`, `panel-budgets.test.ts`, and `panel-page.test.ts` for
   the screen.

### Add a map action

1. Find the chat command. If none does the job, add one in a new `chat/commands-map.ts` and register
   it in `index.ts`, with help text naming its subcommands.
2. Add an entry to `MAP_ACTIONS` in `client/mapdefs.ts`: an id, a label, the kind (`point` or
   `box`), `command` (its words, e.g. `build clear`; the guard checks they are registered), a `doc`
   line, and `point` / `box` returning the exact command, or null when it does not apply. A name to
   ask goes in `prompt`, with `{name}` in the command.
3. A destructive box action gets `confirm` in `boxActions`, which makes Send red.
4. Add a row to "Actions" above. The guard test checks the row and the `!command`.
5. Test it end to end against a BDS: `test/e2e/panel-map.test.ts` shows how.

## Reviewer checklist

- [ ] Every action shows its exact command (and a box's size) before it is sent, and only Send posts
      it (`POST /api/cmd`, the panel's rate limit and owner).
- [ ] Every `MAP_ACTIONS` command is registered, and every action, overlay and layer has its row here
      (`map-guards.test.ts`).
- [ ] The browser modules read no browser global outside `boot.ts`, and each one stays under 20 KB
      (`panel-modules.test.ts`, `panel-budgets.test.ts`).
- [ ] A new wire field is in `schema.ts` (`CompactTileSchema`, `SliceTileSchema`) and in "Wire"
      above. A topic message stays under its budget.
- [ ] Nothing derived from Mojang art is committed: `/tex/` and `/icons/` read the installed package
      at run time.
- [ ] A page on the cards still joins no map topic, and the map still works without the stream (it
      polls with `live=1`). The overview uses no topic, and an answer stays under `mapOverview`.
- [ ] No real coordinates, names or server details in tests or docs.

## Tests

- `test/unit/health/map-colours.test.ts`: the painting, `PAINT_JS` equal to the module, the compact
  decode, the freshness curve, and `BlockColours.texture`.
- `test/unit/cache/map-live.test.ts`: `/api/map/tiles` (compact, palette once, windows, `live=1`),
  the `map` topic over a real hub and SSE (`from` chaining, dimension reset, quiet without
  clients), `map-live`, the slice, the routes, and the payload against `/map.json`.
- `test/unit/health/panel-page.test.ts` "the map screen": the screen on the fake DOM. It covers the
  view switch, the topics, tiles over the stream and gaps, the tap sheet with Go here, a waypoint
  name, Dig, box Clear and Floor, the slice, kept switches, follow and pan, and the poll fallback.
- `test/unit/cache/map-overview.test.ts`: the overview. It covers `decodeMapColumns` against the full
  decode, the cache's region list and counters, the pixels, ages and never-seen chunks, liquids and
  heights, incremental rebuilds and `same`, the slices yielding, the index and its refresh, batches and
  `pending`, the route (gzip, 400s), the painting in `squares.ts`, and the sizes (`PANEL_MEASURE=1`).
- `test/unit/health/panel-page.test.ts` (Track P6 cases): zoomed out, the index then the squares,
  drawn, a tap on the overview; the coarse level with no tile fetch; the same without the stream;
  nothing asked on the cards; kept tiles after a pan away and back, and the `MAP_TILES_KEEP` limit.
- `test/unit/health/panel-menu.test.ts`: the action commands (`pointActions`, `boxActions`) and the
  block marks.
- `test/unit/health/panel-server.test.ts`: `/tex/` behind the token.
- `test/unit/health/map-guards.test.ts`: the guards.
- `test/e2e/panel-map.test.ts` on bds-cache (`BDS_E2E=1`). The map screen loads, and tiles over the
  stream match the truth for sampled columns. A Y-slice matches the truth. Go here sends `!goto` and
  the bot arrives. A box Clear digs a small area. A waypoint set from the map is in `!wp`. It also
  prints the sizes above. Run it from `bot/`:

  ```
  BDS_E2E=1 PANEL_MAP_E2E_PORT=9950 npx vitest run --project e2e --silent=false test/e2e/panel-map.test.ts
  ```

  It builds a floating stone platform at y 200 in a random far area and removes it afterwards.
- `test/e2e/panel-overview.test.ts` (`BDS_E2E=1`, any world): the bot is teleported over a grid of
  hops (`OVERVIEW_HOPS`, default 5: about 9 400 chunks; 8: about 24 000). Then the whole area's
  overview is fetched as the page does: the index, every coarse square, and the fine level near the
  centre. It checks that each hop shows and nothing far outside does, the budget, `same` on a second
  ask, and that the bot answers `/healthz` meanwhile. It prints the sizes and build times above
  (`PANEL_OVERVIEW_E2E_PORT`, `P6_OUT` for a file of the lines).
- The panel-core, panel-actions and panel-stream e2e also run on a generated world. They need
  `CORE_BDS_PORT=19184 CORE_BDS_CONTAINER=bds-cache CORE_FEET_Y=240`: their floor then floats at
  y 238 to 239.
