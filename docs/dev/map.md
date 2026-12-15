# The map: how it works

The panel's map screen: the shared painting module, the textures, what goes over the wire (tiles, topics, marks, the
slice, the overview), the overview's squares and how they are built, the page's stores, how to add an overlay or an
action, and the tests. The views, layers, overlays and actions as the owner sees them are in the user guide,
[../map.md](../map.md) (its "Layers", "Overlays" and "Actions" tables are the registries' documentation, which the
guard test reads). Decisions: [0062](../decisions/0062-map-screen.md) (the map screen),
[0141](../decisions/0141-map-overview.md) (the overview), [0060](../decisions/0060-surface-layer.md) (the surface
layer, block colours), [0061](../decisions/0061-panel-push-and-modules.md) (the push channel, browser modules,
budgets), [0046](../decisions/0046-item-icons.md) (the art reader),
[0156](../decisions/0156-panel-by-the-owners-questions.md) (the panel's layout around the map, the preview, the limits
before sending), [0161](../decisions/0161-live-map-positions-and-faces.md) (the live positions and the faces).

## Files

| File | What |
|---|---|
| `health/panel/client/paint.ts` | the shared painting ("Painting") |
| `health/panel/client/tiles.ts` | the tile store: fetches, the `map` topic, gaps, the palette, the slice, the kept tiles (an LRU) |
| `health/panel/client/overview.ts` | the overview on the page: its level, the index and batches, the kept squares, drawing, a tap's pixel |
| `health/panel/client/squares.ts` | an overview square decoded and painted with `paint.ts`'s rules (pure) |
| `health/panel/client/mapview.ts` | the screen: layout, drawing, the tap sheet, layers, the waypoints for the command bar's suggestions |
| `health/panel/client/mapinput.ts` | gestures (pan, pinch, wheel, tap, box handles) |
| `health/panel/client/maptex.ts` | the textures of the closest zooms |
| `health/panel/client/overlays.ts` | markers from `map-live` and marks, and their drawing |
| `health/panel/client/positions.ts` | the live markers: the bot, the players and the mobs on their own canvas (`#mapmk`), the glide (`Tracks`), faces, names, follow ("Live positions") |
| `health/panel/client/mapsheet.ts` | the sheet: what was tapped, the actions with their limits, the preview |
| `health/panel/client/mapdefs.ts` | the registries: overlays (`MAP_OVERLAYS`), layers (`MAP_LAYERS`), actions (`MAP_ACTIONS`, `pointActions`, `boxActions`, `tunnelTo`), their limits (`boxLimit`) (pure; the server and the guards import it) |
| `health/map/live.ts` | `MapLive`: the topics, `/api/map/tiles`, `/api/map/slice`, the window registry |
| `health/map/data.ts` | `MapBuilder` (tiles, `live()`), `packTile`, `GlobalPalette` |
| `health/map/overview.ts` | `MapOverview`: the squares built from the cache in slices, their tokens and `ver`, the index, the answers |
| `health/map/schema.ts` | `CompactTileSchema`, `SliceTileSchema`, `OverviewSquareSchema` |
| `world/cache/summary.ts`, `world/cache/cache.ts` | `decodeMapColumns` (a record's columns and surface only); `regionVersion`, `mapRegions`, `mapRegion` |
| `health/map/paint.ts` | `PAINT_JS` for the debug page, generated from `paint.ts` |
| `health/panel/marks.ts` | `/api/marks`: chests with contents, herds, block marks |
| `health/panel/positions.ts` | `PositionsLive`: the `positions` topic (`samplePositions`) and `GET /api/face/<id>` |
| `health/panel/faces.ts` | `FaceStore`: the faces cut out of the player list's skins (`cutFace`), their PNGs ("Faces") |
| `health/panel/icons/colours.ts` | `BlockColours.texture` (`/tex/`) |

## The screen

The map is a canvas in the panel's layout ([../panel.md](../panel.md) "Layout"): on a desktop (from 800 px) it is
always shown on the left, under the Now strip and over the command bar; on a phone it is the Map tab. The Now strip
carries what the map's own HUD did (health, food, the job with its ETA, Stop). The map's switches (layer, overlays,
textures) are kept in `localStorage` `bbpanel-map`, in try/catch like every storage access; map prefs version 2 drops
an `ores` switch stored by version 1 once, and version 3 a `spawners` one stored before it (Track MP2: both x-ray,
off by default; `client/mapdefs.ts` `storedSwitch`). A page that does not show the map (`views.shows('map')` false: a phone on
another tab) joins no map topic and fetches no tile until the map shows. Gestures are in `client/mapinput.ts`.

**Limits before sending.** `boxLimit(id, box, feet?)` in `mapdefs.ts` holds the bot's limits for each box action as
data, the same numbers as [../commands.md](../commands.md) "Limits": a quarry at most `QUARRY_MAX_ACROSS` 512 across
and within `QUARRY_MAX_AWAY` 64 blocks of the bot's feet, a build at most `BUILD_MAX_BLOCKS` 262 144 (Clear and Fill by
volume, Floor by area, Wall along the drag times its height). The sheet turns an action over one off and shows the text
`boxLimit` returns, with what to do; the bot's own checks refuse the rest. No box is held to 64 on a side.

## Painting

Painting lives in one module, `health/panel/client/paint.ts`. It has no imports but types, reads no browser global
(base64 is decoded in the module), and covers:

- decoding a tile (the `/map.json` form and the compact form);
- surface colours;
- relief shading against the column to the north;
- liquid depth shading;
- the class view, and the class fallback for columns without surface data;
- the freshness fade;
- the Y-slice;
- the text a tap shows.

The map screen imports it as a browser module. The `/map` page is a classic inline script on the plain health server,
which has no panel, no `/ui/` route and no token, so it embeds the same file as text: `health/map/paint.ts`
`PAINT_JS` is `paint.ts` with its types stripped (Node's `stripTypeScriptTypes`, as the panel serves its modules) and
the `export` keywords dropped, made once per process. A unit test checks that `PAINT_JS` paints the same pixels as the
module.

**Freshness.** A loaded (live) tile is drawn as it is. A remembered tile is mixed toward pale grey
(`MAP_PALE`, 168 172 178) by

    fade(age) = ramp(age) x (0.25 + 0.35 x (1 - 2^(-age / 24 h)))
    ramp(age) = 0 up to 1 h (MAP_FADE_GRACE_MS), then rising to 1 over the next hour (MAP_FADE_RAMP_MS)

So it is 0 for the first hour, 0.27 at two hours, 0.43 after a day, 0.51 after two days, and approaches 0.6. The
older the memory, the paler the column, but memory less than an hour old looks like loaded ground: a disc refreshed by
`!scan` (each chunk loaded for a moment, then remembered) drew as a patchwork of loaded and faded squares when the fade
started at 0.25. A column's age counts from when the bot last held it: the cache stamps `updatedAt` when a column
unloads (it saw every change while it was loaded). Loaded tiles have an outline on the debug page.

The `surface` layer in a roofed dimension (the Nether) uses the cache's under-roof layer. The `class` layer is the
cache's 2-bit classes (air, solid, water, lava) shaded by height.

## Textures

`GET /tex/<block>.png` is the block's top face, 16 x 16 (decision 0046's reader of the installed `minecraft-assets`
package, the same tints as the map colours). It has the same name rule (`[a-z0-9_]{1,64}`), the same token, and the
same caching as `/icons/`: a day for a picture, 5 minutes for a 404. Art at higher resolution is scaled to 16 x 16, and
an animated texture uses its first frame. The page (`client/maptex.ts`) builds one 256 x 256 canvas per tile, with each
column's texture shaded and faded like its colour: at most 3 per frame (the others show their colours until a later
frame, so a pan stays smooth), 96 kept, the least recently drawn dropped first. Textures start at 10 CSS px a block. A
404 keeps the colour. The textures are off when the server has no art (`state.icons` false) or when the owner switched
them off. Nothing derived from the art is in git.

## Wire

| What | How |
|---|---|
| First load and window changes | `GET /api/map/tiles?cid&cx&cz&r&pal[&since&win][&live=1]`, gzipped. It returns the compact tiles of the window (r up to 16 chunks; incremental with `since` + `win` like `/map.json`) and registers the window of client `cid` for the `map` topic. The page asks when the view leaves the registered window or grows, and again every 45 s to keep the registration (it expires after 2 min). |
| Tile changes | The `map` topic on the panel's stream (`GET /api/stream?topics=...,map`), an event topic. Every second, when the cache's revision moved, the server sends the tiles that changed in any registered window: `{from, rev, dim, tiles?, palFrom?, palette?}`. A message whose `from` is newer than the page's revision means one was missed, so the page fetches with `since` = its revision. A dimension change sends `{reset: true}` and the page reloads its window. With no streaming client nothing is sent, and the revision moves on, so a late client gets no backlog. A message holds at most the `mapMessage` budget (less 8 000 for its head and palette) of tiles; the rest wait for the next seconds, and every part but the last keeps `rev` = `from`, so a page's revision moves only once its window is whole (a missed part is fetched again with the 45 s touch). A record decoded again from the cache (a fetch of a window, the tile LRU) keeps the revision it was written with (`WorldCache` `recordRev`, rev 0 for one older than the process), so a fetch is never sent once more as a change (Track RF25: on the Realm a zoom out over a scanned disc sent the 1089 tiles of a radius 16 window again, 359 700 bytes, and the phone's stream was dropped). |
| Positions | The `positions` topic, a state topic out of the replay ring that only a stream naming it gets (the page names it while the map shows and the tab is visible): `{dim, e: {id: [kind, x, y, z, yaw, name, face?]}}`. Sampled every 100 ms while such a stream listens. See "Live positions". |
| Faces | `GET /api/face/<id>?v=<face>`: a player's face, 8 x 8 PNG, for an owner or a member (403 below, 401 not signed in, 404 no face); cached a day (the URL carries the face's version). See "Faces". |
| Overlays | The `map-live` topic, a state topic (a snapshot, then deltas): `{dim, bot: [x, y, z, yaw], trail: [[x, z]...], path, goal, busy, result, ents: {id: [kind, type, x, y, z, name?]}, home, shelter, wps: [[name, x, y, z]...]}`. Sampled every second while a stream listens. A trail point `[x, z, 1]` is a jump to there, not joined to the one before (`MapBuilder.sample`): the server moved the body since the last point (`SelfState.moves`: its own `move_player`, a respawn, a dimension change) and it is over a block away, or a step over 4 blocks faster than 80 a second (the live markers' snap, decision 0161), or over 4 blocks after more than 5 s without a point. `/map.json`'s trail marks the same points `jump: true`. |
| Marks | `GET /api/marks?cx&cz&r` for the view's window, every 15 s while the map shows: chests with what the chest memory knows (`top`, `stacks`, `size`, `readAt`), herds with when they were seen (`at`; a wild herd unseen for `HERD_MAP_MS`, 10 min, is left out, and the page fades each ring from 1 to 0.3 over that time), and `blocks` (ores, spawners, beds, stations, farmland, forests) from the cache's marks. |
| Y-slice | `GET /api/map/slice?y&cx&cz&r&pal` (r up to 8): `{y, tiles: [{cx, cz, live, updatedAt, y, c, n?, p?}]}`. `c` is the cache class of each cell (64 bytes), and `n` + `p` the block names of loaded columns (u8 indices into `p`, which indexes the palette; 255 = air or unknown). Fetched per height. |
| Overview | `GET /api/map/overview?lvl&rect&pal` (the index of the view) and `GET /api/map/overview?lvl&sq&pal` (a batch of squares), gzipped. No topic: see "Overview". |
| Without the stream | The page polls `/api/map/tiles` every 2 s with `live=1` (the overlays come along) and the slice with it. The overview is asked the same way with or without the stream. |

Every action opens the panel's preview and is posted through `POST /api/cmd` on Run now or Add to queue, under the
panel's rate limit and owner, like every panel action.

**Overlay data.** Each overlay row of [../map.md](../map.md) "Overlays" reads one source: `bot` `positions` `bot`;
`trail` `map-live` `trail`; `path` `map-live` `path` and `goal` (the navigator's report); `waypoints` `map-live` `wps`
(the afk task's waypoints); `home` `map-live` `home` and `shelter`; `players`, `hostiles`, `passive` `positions` of
kind player, hostile, passive or neutral (herds for `passive` from `/api/marks`); `items` `map-live` `ents` of kind
item. Until the first `positions` message, and while the page polls, `bot` and the players and mobs come from
`map-live` `bot` and `ents`. `ores` `/api/marks` `blocks.ore` (cache marks); `chests` `/api/marks` `chests`; `spawners`, `beds`, `stations`, `farmland`
`/api/marks` `blocks.spawner`, `blocks.bed`, `blocks.station`, `blocks.farmland`; `forests` `/api/marks`
`blocks.forest`: a chunk with `FOREST_LOGS` or more log marks, placed at the logs' centroid.

**Compact tiles** (`CompactTileSchema`) cut the payload in two ways:

- **Heights.** `yb` (a base) plus `y8` (256 x u8 offsets, 255 = nothing) when the tile's height range fits in 254, else
  `y` (int16) as before.
- **Surface y.** `sd` (256 x int8, surface y minus height) when every offset fits, else `sy` as before.

**The palette.** `p` indexes one global palette per process (`GlobalPalette`), append-only, so each answer and message
carries only the entries the client lacks (`pal` = how many it has, `palFrom` / `palette` = the new ones). The server
waits for an entry's colour before it sends the entry, so a colour never changes after a client has it.

**After the first load,** the stream moves only the tiles that changed: about 1.4 KB per tile on generated terrain.
The overlays come once a second as `map-live` deltas. The budgets are in `health/panel/budgets.ts` (`mapMessage`,
`mapLive`, `mapLiveDelta`, `mapFetch`); `panel-budgets.test.ts` checks them on synthetic worst cases. The measured
sizes against `/map.json` are in decision 0062 "Measured".

## Live positions

The bot, the players and the mobs near the bot move on the map about 10 times a second (decision 0161).

**The server** (`health/panel/positions.ts`). The `positions` topic is a state topic of the hub
([../panel.md](../panel.md) "Live updates") with `sampleMs` `POSITIONS_SAMPLE_MS` (100), `replay: false` and
`named: true`. Like every topic it is sampled only while a stream carries it. `named` keeps it out of a stream that
asks for no topic list (a script's). `replay: false` keeps its messages out of the replay ring, which they would fill
in under a minute; a stream that resumes gets its snapshot instead. A sample (`samplePositions`) reads only what is
kept: the bot's feet from its input loop (the task's `position()`), its facing from the command it moves with
(`loop.command.yaw`; the world model's own yaw changes only with a server move), and the players and mobs from the
world model's entities (the server's move packets; a player's feet are its eye less 1.62, its facing the head yaw).
Players: all the bot sees, at most 64. Mobs: hostile, neutral and passive, the `LIVE_ENTITIES` (64) nearest. Items
stay on `map-live`. Places to 0.1 block, facings to whole degrees 0..359 (a mob's 0). No pitch: the map is 2D, and a
delta would carry it on every turn of the head. An entry is `[kind, x, y, z, yaw, name, face?]` under the runtime id
(`bot` for the bot), the name the player's or the mob's type. The hub sends the change (one or two numbers for a
walking player) or the snapshot when that is shorter. The budgets are `positions`, `positionsDelta` and
`positionsSecond`.

**The page** (`client/positions.ts`). `setupLiveLayer` draws on its own canvas, `#mapmk`, over `#mapcv` (no pointer
events), so a frame clears and redraws the markers only, never the tiles. It joins the topic (`page.listen`) when the
map shows and the tab is visible, and leaves it (`page.unlisten`, the transport's `off`) otherwise; the transport
reopens the stream with the new topic list and resumes. Until the first message, and while the page polls, it takes
the bot and the `ents` of `map-live` instead (once a second, no facing for the players). `Tracks` keeps a track per id:

- a new sample starts a glide from where the marker is drawn to the sample, over one sample period;
- past the sample the marker goes on at its last speed for at most `EXTRAPOLATE_MS` (150 ms), then stops;
- a step longer than `SNAP_MIN` (4 blocks) and faster than `SNAP_SPEED` (80 blocks a second) snaps (a teleport, a
  respawn); a dimension change starts every track afresh;
- an id missing from a sample fades over `FADE_MS` (2 s) and is dropped; a facing turns the short way.

Frames come from `requestAnimationFrame` (`Env.requestAnimationFrame`; a 33 ms timer without it) only while something
glides, goes on or fades, and none while the map or the tab is hidden. The bot and each player are drawn as their face
(`GET /api/face/<id>?v=<face>`, an `<img>` drawn 16 CSS px square with image smoothing off) in a frame (white for the
bot, the `players` colour for the others) or, without a face, a circle in a colour from the name with its first letter.
The facing arrow starts at the frame's edge in its direction. Mobs are the dots of their overlay. Names show at 6 CSS
px a block and closer, under a mouse pointer within 12 px, and for 4 s after a tap. The overlay switches (`bot`,
`players`, `hostiles`, `passive`) apply as before; `overlays.ts` leaves these out of the base layer
(`markers(..., false)`).

**Follow.** While positions arrive, the layer re-centres the map (a full redraw) when the bot is drawn more than an
eighth of the map's smaller side (at least 24 CSS px) off the centre, or has stopped off it. `map-live`'s
once-a-second re-centring applies only while they do not. A tap reads the live markers where they are drawn
(`LiveLayer.near`), within 14 CSS px.

**What the bot can see.** The server sends the bot the entities within its entity range, about 70 blocks on BDS
(`tasks/process/locator.ts`: a player tracked at 70, not at 80, whatever chunk radius the client asked for). A larger
view distance would not show more players, and the panel adds no query of its own for players out of range.

## Faces

`health/panel/faces.ts`. `FaceStore` listens to the connection from the panel's start: `start_game` (the bot's own
unique id; every face is forgotten), the `add` records of `player_list` (unique id, name, skin), its `remove` records
(by uuid), and `player_skin` (a new skin by uuid). It cuts the face out at once and keeps only that (8 x 8 RGBA, 256
bytes, at most 256 players). The skin itself is not kept, written or sent anywhere. `cutFace`:

| Skin | Face | Hat layer |
|---|---|---|
| 64 x 64 | 8 x 8 at (8, 8) | 8 x 8 at (40, 8), laid over by its alpha |
| 64 x 32 (the old layout) | 8 x 8 at (8, 8) | at (40, 8), only when it has a transparent pixel (the game's rule for that layout) |
| 128 x 128 | 16 x 16 at (16, 16), each 2 x 2 block averaged by alpha | 16 x 16 at (80, 16), the same |
| any other size, a persona (`persona` true or a `geometry.persona_...` patch), data of the wrong length, an empty face | none: the page draws the letter | |

The face's own pixels are drawn opaque, as the game does. Its version is the first 8 hex digits of its SHA-1. The
positions carry it, so a page asks for a face once and again only when the skin changes. The PNG (`icons/png.ts`
`encodePng`, about 120 bytes) is made on the first request and kept. `GET /api/face/<id>` takes the positions' id
(`bot`, or a runtime id whose unique id the world model knows) and answers `image/png` with
`cache-control: private, max-age=86400`. bedrock-protocol logs the bot in with the library's 256 x 256 persona skin,
so the bot's own marker is its letter.

## Overview

The full-detail tiles stop at a window of radius 16 chunks (`MAP_TILES_MAX_R`, 33 x 33 chunks) round the view's
centre: one tile is about 1.4 KB on the wire, so a wider window would cost too much. Zoomed out past it, the page draws
an **overview** under the tiles: every chunk the world cache holds, in memory or in its region files, coarse. Decision
0141.

**Squares and levels.** The unit is a *square*: one region of the cache (32 x 32 chunks, 512 x 512 blocks). A square
comes at one of two levels:

| Level | Blocks a pixel | Pixels | When the page uses it |
|---|---|---|---|
| fine (`OVERVIEW_FINE` 4) | 4 x 4 columns | 128 x 128 | the view is wider than the tiles' window and a block is at least 0.75 device px (a pixel of the square then covers 3 or more) |
| coarse (`OVERVIEW_COARSE` 16) | a chunk | 32 x 32 | below 0.75 device px a block; the tiles are then neither fetched nor drawn |

On a screen of 1 device px per CSS px the coarse level starts below 0.75 px a block; on one of 3, below 0.25.

A pixel takes the most common surface name of its columns (as the game's zoomed-out maps do), their mean surface y for
the relief, the class at that y, and the mean depth of a liquid. A roofed dimension uses the under-roof layer, as the
tiles do. The page paints a square with the tiles' rules (`client/squares.ts` on `paint.ts`): the colour, the relief
against the pixel to the north (the north square's last row at the edge), liquids darker with depth, the class view,
and each chunk's freshness fade.

**Seen and not seen.** Each square carries each chunk's age in minutes (`t`: 0 = loaded now, 65 535 = never seen). A
chunk never seen is transparent, so the map's dark background shows there, as for a missing tile. A remembered chunk
fades with the freshness curve, by its own age. A tap on the overview names the pixel's block and mean y, marked
`(overview)`, with the chunk's age. It offers no Dig: a pixel is a mean of 16 or 256 columns.

**The wire.**

1. `GET /api/map/overview?lvl&rect=rx0,rz0,rx1,rz1&pal`: the index of the view, every square in the rect that holds a
   chunk, with its `ver` (`-1` when it is not built yet): `[[rx, rz, ver]...]`. The rect is at most 160 squares a side.
2. `GET /api/map/overview?lvl&sq=rx,rz,ver;...&pal`: the squares the page lacks or holds at another `ver`, nearest the
   view's centre first. One answer carries at most `OVERVIEW_BATCH_FINE` 6 fine or `OVERVIEW_BATCH_COARSE` 64 coarse
   squares. A square whose `ver` the page has comes back as `{same: true}`. One still building after 2 s is in
   `pending`, and the page asks for it again a second later.

A square (`OverviewSquareSchema` in `health/map/schema.ts`):

- `p`: a local table of global palette indices (up to 255 names), and `n`: per pixel a u8 into it (255 = no name: the
  class colour);
- `yb` + `y8` (u8 offsets) when the square's height range fits in 254, else `y` (int16);
- `c`: the class, 2 bits a pixel; `d`: liquid depth, u8 a pixel, only when the square has a liquid;
- `t`: per chunk its age, u16 minutes.

The palette is the tiles' global palette (`pal` / `palFrom` / `palette`, the same rule). Answers are gzipped; the
budget `mapOverview` (256 000 gzip) is over the worst case.

**Cost, and where it is paid.** A square is built on the server when a page asks for it, one square at a time. A
remembered chunk is inflated and only its column arrays and surface trailer are read (`summary.ts`
`decodeMapColumns`). A region file is read whole, without entering the cache's region LRU. A loaded chunk is read from
its live summary. The build runs in slices of at most 4 ms, which yield to the event loop between them, so the bot's
tick never waits on it. Each built square keeps a token per chunk (the record's CRC-32, or the live summary's
revision). A rebuild runs when the cache's counter for that region moved, at most every `OVERVIEW_REFRESH_MS` (30 s),
and only when a page asks; it re-reads only the chunks whose token changed. `ver` is a CRC of the tokens, so a rebuild
with no change gives the same `ver` and the page keeps its square. `ver` also holds a per-process salt, so after a
restart, which brings a new global palette, the page fetches its squares again. The server keeps the coarse level of up
to 1 024 squares (about 20 KB each) and the fine level of the 48 most recently asked (about 100 KB each). Older fine
squares are rebuilt when asked again.

**The page** keeps 768 coarse squares and 64 fine ones (least recently received dropped first). It asks for the index
150 ms after the view settles and every 30 s while the overview shows. It draws the other level's squares first, so a
zoom shows what it had until the new level comes. The overview uses no stream topic: it works the same with or without
the stream, and a page that does not show the map asks for nothing.

**Kept tiles.** The page keeps up to `MAP_TILES_KEEP` 2 048 tiles, about two full windows of radius 16 or 25 of radius
4. In a phone browser a tile with its canvas is about 15 KB, so that is about 30 MB at most. When the store is full,
the least recently fetched tiles outside the window go first. The `map` topic only covers the registered window, so a
kept tile may miss changes. A kept tile that was loaded is shown as remembered from the moment it left the window, and
fades from then on. When it is back in the window, the next fetch brings it again (it was outside the registered
window, so it comes whole). A message for a kept tile is still taken; a message for a tile the page never had, outside
its window, is not.

**The three zooms** (a phone, 360 x 640 CSS px): close, 3 CSS px a block, about 120 x 213 blocks, inside the tiles'
window, no overview request; out, about 0.9 px a block, about 405 x 720 blocks (25 x 45 chunks), the fine overview
with the window's tiles and kept tiles drawn over it, a tap outside the tiles reads the overview; far, down to 1/16 px
a block, up to 5 760 x 10 240 blocks (360 x 640 chunks), the coarse overview, no tile fetched or drawn, the overlays
still drawn.

## Recipes

### Add an overlay

1. Add an entry to `MAP_OVERLAYS` in `client/mapdefs.ts`: an id, a label, a colour, on or off by default, and the
   source. The layers panel gets its switch from this, so the markup needs no change.
2. If the data is new, add it to the source:
   - `MapBuilder.live()` in `health/map/data.ts` for something that moves (sampled every second, sent as deltas). Keep
     it small: the `mapLive` budget.
   - `mapMarks` in `health/panel/marks.ts` for something remembered (fetched every 15 s).
3. Push the markers in `markers()` in `client/overlays.ts` behind `on('<id>')`, with a shape and a label. Add `more`
   lines if a tap should show details.
4. Add a row to [../map.md](../map.md) "Overlays", and its source to "Wire" above. The guard test fails until the row
   is there.
5. Run the unit tests: `map-guards.test.ts`, `panel-budgets.test.ts`, and `panel-page.test.ts` for the screen.

### Add a map action

1. Find the chat command. If none does the job, add one in a new `chat/commands-map.ts` and register it in
   `index.ts`, with help text naming its subcommands. (No command was missing so far, so there is no
   `chat/commands-map.ts`.)
2. Add an entry to `MAP_ACTIONS` in `client/mapdefs.ts`: an id, a label, the kind (`point` or `box`), `command` (its
   words, e.g. `build clear`; the guard checks they are registered), a `doc` line, and `point` / `box` returning the
   exact command, or null when it does not apply. A name to ask goes in `prompt`, with `{name}` in the command.
3. A destructive box action gets `confirm` in `boxActions`, which makes the preview's Run now red. A limit the bot
   refuses goes in `boxLimit`, so the sheet says it before sending.
4. Add a row to [../map.md](../map.md) "Actions". The guard test checks the row and the `!command`.
5. Test it end to end against a BDS: `test/e2e/panel-map.test.ts` shows how.

## Reviewer checklist

- [ ] Every action shows its exact command (and a box's size) in the preview before it is sent, and only Run now or
      Add to queue posts it (`POST /api/cmd`, the panel's rate limit and owner).
- [ ] Every `MAP_ACTIONS` command is registered, and every action, overlay and layer has its row in
      [../map.md](../map.md) (`map-guards.test.ts`).
- [ ] The browser modules read no browser global outside `boot.ts`, and each one stays under 20 KB
      (`panel-modules.test.ts`, `panel-budgets.test.ts`).
- [ ] A new wire field is in `schema.ts` (`CompactTileSchema`, `SliceTileSchema`) and in "Wire" above. A topic message
      stays under its budget.
- [ ] Nothing derived from Mojang art is committed: `/tex/` and `/icons/` read the installed package at run time.
- [ ] A page that does not show the map still joins no map topic, and the map still works without the stream (it polls with
      `live=1`). The overview uses no topic, and an answer stays under `mapOverview`.
- [ ] The live markers redraw only `#mapmk`; a frame is asked only while something moves or fades, and none while the
      map or the tab is hidden. The `positions` topic stays out of the replay ring and under its budgets.
- [ ] A skin is never stored or sent on: only its face, in memory, to a signed-in owner or member.
- [ ] No real coordinates, names or server details in tests or docs.

## Tests

- `test/unit/health/map-colours.test.ts`: the painting, `PAINT_JS` equal to the module, the compact decode, the
  freshness curve, and `BlockColours.texture`.
- `test/unit/cache/map-live.test.ts`: `/api/map/tiles` (compact, palette once, windows, `live=1`), the `map` topic over
  a real hub and SSE (`from` chaining, dimension reset, quiet without clients), `map-live`, the slice, the routes, and
  the payload against `/map.json`.
- `test/unit/health/panel-page.test.ts` "the map screen": the screen on the fake DOM. It covers the map tab, the
  topics, tiles over the stream and gaps, the tap sheet with Go here, a waypoint name, Dig, box Clear and Floor, the
  slice, kept switches, follow and pan, and the poll fallback. The overview cases: zoomed out, the index then the
  squares, drawn, a tap on the overview; the coarse level with no tile fetch; the same without the stream; nothing
  asked while the map does not show; kept tiles after a pan away and back, and the `MAP_TILES_KEEP` limit.
- `test/unit/cache/map-overview.test.ts`: the overview. It covers `decodeMapColumns` against the full decode, the
  cache's region list and counters, the pixels, ages and never-seen chunks, liquids and heights, incremental rebuilds
  and `same`, the slices yielding, the index and its refresh, batches and `pending`, the route (gzip, 400s), the
  painting in `squares.ts`, and the sizes (`PANEL_MEASURE=1`).
- `test/unit/health/panel-menu.test.ts`: the action commands (`pointActions`, `boxActions`) and the block marks.
- `test/unit/health/panel-shell.test.ts`: the limits before sending (`boxLimit`), with the panel's layout guards.
- `test/unit/health/panel-positions.test.ts`: the faces (64 x 64 with a hat, 128 x 128, 64 x 32, the skins without a
  face, the store following the player list, the PNG round trip), the sample, the topic (about 10 a second, only while
  named, out of the ring, a resume's snapshot, the sampling stopping with the last stream) and `/api/face/<id>` by role.
- `test/unit/health/panel-live.test.ts`: the page's live markers on the fake DOM with a clock and frames: the glide,
  the extrapolation cap, the snap, the fade, the short turn; faces, letters and dots on `#mapmk`; hover and tap names;
  no frame while hidden, the topic joined only while the map shows; the `map-live` fallback.
- `test/unit/health/panel-budgets.test.ts`: the `positions` budgets with 1 and 10 players (`PANEL_MEASURE=1`).
- `test/unit/health/panel-server.test.ts`: `/tex/` behind the sign-in.
- `test/unit/health/map-guards.test.ts`: the guards (decision 0062: each built command fits one chat message; every
  action, overlay and layer has exactly one row in [../map.md](../map.md); every overlay is drawn).
- `test/e2e/panel-map.test.ts` on bds-cache (`BDS_E2E=1`). The map screen loads, and tiles over the stream match the
  truth for sampled columns. A Y-slice matches the truth. Go here sends `!goto` and the bot arrives. A box Clear digs a
  small area. A waypoint set from the map is in `!wp`. It also prints the sizes of decision 0062 "Measured". Run it
  from `bot/`:

  ```
  BDS_E2E=1 PANEL_MAP_E2E_PORT=9950 npx vitest run --project e2e --silent=false test/e2e/panel-map.test.ts
  ```

  It builds a floating stone platform at y 200 in a random far area and removes it afterwards.
- `test/e2e/panel-overview.test.ts` (`BDS_E2E=1`, any world): the bot is teleported over a grid of hops
  (`OVERVIEW_HOPS`, default 5: about 9 400 chunks; 8: about 24 000). Then the whole area's overview is fetched as the
  page does: the index, every coarse square, and the fine level near the centre. It checks that each hop shows and
  nothing far outside does, the budget, `same` on a second ask, and that the bot answers `/healthz` meanwhile. It
  prints the sizes and build times of decision 0141 "Measured" (`PANEL_OVERVIEW_E2E_PORT`, `P6_OUT` for a file of the
  lines).
- The panel-core, panel-actions and panel-stream e2e also run on a generated world. They need
  `CORE_BDS_PORT=19184 CORE_BDS_CONTAINER=bds-cache CORE_FEET_Y=240`: their floor then floats at y 238 to 239.
- `test/e2e/panel-positions.test.ts` on bds-core (`BDS_E2E=1`, `PANEL_POSITIONS_E2E_PORT`): two players with classic
  64 x 64 skins; one walks a known path by its own client, and the `positions` topic carries it about 10 times a second
  within a block of where that client had it; `/api/face/<id>` is each player's face, the bot's 404. The measured lines
  go to `PANEL_POSITIONS_OUT`; `PANEL_POSITIONS_HOLD_MS` keeps both players there (the walker going round a square) for
  screenshots of the page.
