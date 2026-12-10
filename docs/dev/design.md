# `!design`: how a design is made, checked and built

`!design <words>` reads the site, asks Claude for a design, checks the answer and saves it; `!build design <name>`
builds it with the builder ([../build.md](../build.md) "Design" is the user part; decision
[0170](../decisions/0170-designs-from-claude.md)). A design is two parts: the **structure** (a preset that ships with
the bot, or a new one drawn for the request) and the **site work** that fits it into the real terrain. The model
writes both; the bot only ever builds what passed the checks.

| Path | What |
|---|---|
| `bot/src/chat/commands-design.ts` | the command: the site read, the materials, the call beside whatever the bot does, the lines, the files, the spend guard |
| `bot/src/skills/build/design/api.ts` | one streamed call (Node's fetch, no SDK), the prices, the refusal and the server's fallback |
| `bot/src/skills/build/design/prompt.ts` | the system block (the rules, the presets, two examples), the materials block, the request, a repair round's text |
| `bot/src/skills/build/design/site.ts` | the slice of the world the model reads, as text |
| `bot/src/skills/build/design/answer.ts` | the answer's schema, the structure and site work placed in the world, the saved file |
| `bot/src/skills/build/design/check.ts` | the checks a design passes before it is kept |
| `bot/src/skills/build/design/designer.ts` | the rounds: the call, the checks, at most 2 repair rounds |
| `bot/src/skills/build/design/presets.ts` | the presets: their schema, their place in the repository, their copies, their line in the prompt |
| `bot/src/skills/build/design/store.ts` | the designs folder and the month's spend |
| `bot/src/skills/build/design/versions.ts` | a design's versions (the folder, list, load, make current), the kept site's file, what changed between two versions, the answer a change starts from, the cells a build over another version takes down first |
| `bot/src/health/panel/designs.ts`, `designshapes.ts`, `vendor.ts`; `client/designs.ts`, `scene.ts`, `viewer.ts` | the panel's Designs screen: its topic and routes, the blocks' shapes and colours, three.js served from the package, the screen, the 3D view's pure half and its three.js half ([../panel.md](../panel.md) "Designs") |
| `bot/data/presets/<name>.json` | the presets that ship with the bot |
| `bot/src/chat/commands-build.ts` | `!build design` and `!build preset`: the parts in order (`designArgs`, `presetArgs`, `nextPart`, `partsLeft`, `designThen`) |

## The call

One POST to the Messages endpoint, streamed, with the key, the version header and the error lines `!do` uses
([natural-language.md](natural-language.md)). The body: the model (`design.model`, default `claude-fable-5-2`),
`max_tokens` (`design.maxTokens`, 64 000: the model's thinking counts in it), `output_config.effort` (`design.effort`,
`high`), `stream: true`, `fallbacks: "default"` with the beta header `anthropic-beta: server-side-fallback-2026-07-01`.
No `thinking` field, no temperature, `top_p`, `top_k` or assistant prefill: the model refuses them.

- **The answer** is every text block of the stream joined; thinking blocks are not kept and never sent back.
- **A refusal** (`stop_reason: refusal`) is an answer: the reply says the model declined, with `stop_details.category`
  when there is one, and nothing is saved. With the fallback on, the server may run the request on another model
  first; `usage.iterations` then lists each model's tokens, and the reply names the model that answered.
- **Cut at its length** (`max_tokens`): the JSON is not whole, so there is no repair round; the reply says it was cut.
- **Errors**: the HTTP status lines of `!do` (401 the key refused, 404 the model unknown: `design.model`, 429, 529, 5xx),
  a network failure, the timeout (`design.timeoutMs`, 600 000 ms). A key is never in a log line or a reply.
- **The cost**: the usage priced from `PRICES` (each iteration at its model's prices; cache reads at their price, 5-minute
  cache writes at 1.25 x input). A model not in the table is priced as the design model and the cost said as an
  estimate. Every call adds to the month's spend, whatever its end.

The call runs beside the bot's work: no process holds the body, so the bot keeps playing while the model thinks (a
design takes about a minute; a repair round as long again).

## The prompt

Three blocks, in this order:

1. **The system block** (cached): the rules, the answer's schema, the Bedrock block ids and the few states the builder
   reads (stairs, slabs, logs, doors, beds, torches, lanterns, ladders, furnaces and chests, gates, trapdoors, leaves),
   what the bot can build (support, gravity, no liquids or order-dependent redstone, walking, no digging beside water or
   lava or under sand), the presets, two worked examples. It is the same for every call while the presets are, so a
   repair round and the next `!design` read it from the cache.
2. **The materials** (cached: the same for a repair round): what the bot carries (inventory and carried boxes), what the
   home chests hold (the chest memory), and the building kinds it gets itself (`DESIGN_KINDS` the builder's bill can
   gather, mine, chop, craft or smelt: `BuildController.canGet`). With "only what you carry" (`CARRIED_ONLY_RE`) only the
   carried blocks and their counts.
3. **The site and the words** (after the last cache breakpoint).

A repair round adds the answer as the assistant's turn and the checks' errors as a user turn (at most 25), and asks
for the whole corrected answer.

## The site

A square slice of the loaded world round the owner's feet, a waypoint or a cell (`!design at ...`), sized by the words
(`sitePlanFor`): a small build 16 across and 16 up, a plain one 32 and 24, a large one (a tower, a castle, a hall) 48
and 32; a dig-out (underground, cellar, tunnel) 24 or 32 across and 16 or 24 deep; a span (a bridge, across a gap) 48
across and 32 deep. The owner stands at the front: the slice puts the owner near its edge with the slice ahead of
them (or centred for `!design at`).

The frame is the world's axes moved: x east, z south, y up, column 0 / row 0 the north-west corner, y 0 the site's feet
level. Per column the ground height (the first free cell over the top solid or liquid block) and the top block, as a
grid with the common value said once and the exceptions listed; for a dig-out every layer cell by cell from the depth
up to the highest ground (stone, dirt, ores, caves, water `~`, lava `%`), repeated layers said once. Blocks a player
built (terrain/classify.ts `protect`: crafted blocks, containers, beds) are `#`.

## The answer

```json
{ "name": "oak_cottage", "about": "a one-room oak cottage on a cobblestone footing",
  "structure": { "preset": "starter_house" },
  "origin": [12, -1, 6], "rotation": 0,
  "site": { "dig":  [[x1, y1, z1, x2, y2, z2]],
            "fill": [{ "box": [x1, y1, z1, x2, y2, z2], "block": "cobblestone" }],
            "set":  [{ "box": [x1, y1, z1, x2, y2, z2], "block": "gravel" }] } }
```

- **The structure**: `{ "preset": <name> }` (with `"repeat": N` for a preset with a repeat step), or a new one in the
  JSON layer format (`layers`, `legend`; [../build.md](../build.md) "Files") with `clear`: boxes of its own cells dug to
  air (a buried room's inside). Its frame is its own (x the column, y the layer, z the row, from 0); `origin` is where
  its min corner goes in the site's frame after `rotation` (clockwise from above, the turned frame's min corner the
  anchor, as `!build file` turns a file).
- **The site work** is in the site's frame and never turned: `dig` boxes dug to air (levelling, a cut into a slope,
  trees and boulders in the way, a stairway down to a buried door), `fill` boxes whose free cells (air, plants, snow)
  get a block while the ground's own blocks stay (a footing down to solid ground, a filled hollow), `set` boxes whose
  every cell becomes the block (a path in the grass, steps cut into a slope, a retaining wall). Later boxes win, `set`
  over `fill`. The site work never goes in the structure's own cells.

Natural blocks in the structure's cells and in `set` boxes are dug first: the place planner leaves a cell holding
another block as it is, so they join the cells to dig.

## The checks

Each failure is a line for the repair round, with positions in the site's frame and a few examples:

| Check | Rule |
|---|---|
| shape | the JSON parses and has the schema: a preset or a new structure, not both; a repeat only with a preset that repeats; at most 48 x 32 x 48 cells, 64 boxes of each kind, 40 000 site work cells, 20 000 blocks in all |
| ids | every block id is in the game's palette (`bot/data/block-palette`), every state is one it has with a value it takes; a Java id names its Bedrock id |
| placeable | the builder places every block (states.ts `resolveBlocks`: no liquids, no refused family, a door's or bed's two cells) |
| fits | every cell in the slice |
| apart | no site work block in a cell of the structure |
| built | no cell is a block a player built (never dug, replaced or built into; a `fill` box leaves one as it is) |
| liquids | nothing built into or dug out of water or lava |
| digs | no dug cell beside water or lava, none under sand or gravel that would fall in |
| gravity | sand, gravel, concrete powder and anvils stand on a block that stays |
| support | no group of touching blocks floats: each touches a world block that stays (a cell not loaded is not called floating) |
| order | a block the builder clicks onto a face its states name (a log on its side, a stair, a slab, a torch, a door) has a block at one of those faces before it: the world's, or one placed before it (the site work goes in first; a plain block goes on any face or a scaffold). A beam of logs laid along x with nothing at either end is a row no block of it can start: the builder leaves it out, and the blocks on it with it |
| way in | the dug space reaches the open air through free, dug or passable cells (doors, torches, ...): the bot walks in |
| bill | the blocks of both parts are what the bot can get (the bill: carried, the home chests, gathered, crafted, smelted), or with "only what you carry" at most the carried counts |

## Rounds

`runDesigner`: a call; the answer parsed, placed and checked; a design with errors goes back with them, at most
`REPAIR_ROUNDS` (2) times. Before a repair round the month's budget is read again: past it the design ends failed.
The outcomes: `ok`, `failed` (the last errors), `refused`, `cut`, `error`; each with the calls made and their cost.

## Files

`<config dir>/build/designs/<name>.json` (`designDir`; tests: `values.designs`; none with `--no-config`): a JSON layer
file of the structure (its copies drawn out, padded to its frame), so `!build file <name>` reads it like any other,
with `format: "bedrockbot-design"`, `version: 2`, the preset and repeat it came from, `at` and `rotation` (where
`!build design` builds the structure), `size`, `digs` (every cell either part digs, highest first), `site` (the site
work's blocks by kind with their world cells), `asked` (where and facing which way it was asked for), the request, the
model, the cost and the counts. A name never shadows a structure file or a preset (`freeName`: `hut`, `hut_2`).

The month's spend is `design-spend.json` beside the designs folder: `{ "2026-12": { "usd": 2.14, "calls": 5 } }` by UTC
month, written after every call.

## Versions

Decision 0170's addendum. `versions.ts`; `!design change|from|versions|use` in `commands-design.ts`.

- **The folder.** `build/designs/<name>.json` is the current version, the file every reader reads (`!build design`,
  `!build file`, `!design list`). `build/designs/versions/<name>/v<n>.json` holds every version, the current one too
  (`saveVersion` writes both), each with `rev`, `from` (the version it was changed from), `change` (what was asked),
  `basedOn` (the preset a copy started from), `answer` (the answer it was placed from: a change starts from it),
  `need` (its bill) and `slice` (its kept site). A design saved before versions has no `rev`: it reads as version 1
  and is copied into the folder the first time it changes (`keepFirst`). `useVersion` copies a version back as the
  current file; `forgetDesign` removes the folder with the file. `listDesigns` reads the top folder only, so the
  versions never show as designs or structure files.
- **The kept site.** `site.ts` `snapshotSite` turns the slice the checks read into a file: per column of the slice and
  a ring of one round it, from one under `low` to one over `high`, runs of `kind,count` (kind -1: not loaded) over a
  table of the kinds with their flags (free, water, lava, solid, built, falls) and the top cell. `siteFromSnapshot`
  reads it back as a `SiteSlice`, cell for cell what `readSite` read (unit test: every cell of the three scenes), and
  undefined outside it. The file is `versions/<name>/site-<ref>.json`, `ref` the first 12 hex digits of the text's
  sha256, so the versions of one design share one file. A `!design` snapshots the slice it read and checks against
  the snapshot (the same cells the kept file gives back).
- **The change call.** The request is `prompt.ts` `changeText`: the site's text from the kept site, then `THE CURRENT
  DESIGN: version N of "<name>" (<about>), in the answer's schema, at this site:` and its JSON (`answerOf`: the kept
  answer; for a design with none, an answer written back from the file: the preset and copies, or the layers, legend
  and `clear` boxes from its dug cells inside the frame, the site work's cells as `set` boxes per block and the other
  dug cells as `dig` boxes), then `CHANGE asked by the owner: <words>` and the rule to answer the whole design and keep
  everything else as it is. The system block is the same as `!design`'s (cached between them). A design without a
  kept site reads the site again round its centre with its own blocks read as air (`withoutDesign`), and that site is
  kept with the new version. `!design from <preset>` is `fromPresetText`: the preset's structure written out
  (`presetStructure`) as the start, the words as the change, the site read where it is asked (`planForPreset` sizes
  the slice to the preset: a large one 48 across, a buried one a dig-out's).
- **What changed.** `designDiff(a, b)` over both parts' cells (`designCells`: the site work, then the structure over
  it): added, removed and changed blocks (another block or other states) and the dug cells added and removed;
  `diffText` says it in the reply and the panel. A change reply is the design's line, then what changed with the
  facts, then the cost and `!design use <name> v<from>`.
- **A build over another version.** `undoCells(dir, d)`: the cells another version builds that `d` leaves empty or
  fills with another block, each with the blocks those versions put there, leaving out a cell `d` leaves empty that was
  not free (or water or lava) in that version's kept site: the ground a version set a block into stays unless `d` puts
  another block there. `commands-build.ts` hands
  them to the dig part (`PlacedParts.undo`); `partsLeft` digs one only when the world holds one of those blocks there
  now (`undoDigs`: a cell holding anything else, a player's block or the ground, is left), highest first with the
  rest of the digs. They are read before the version's own dug cells, so a cell this version digs that holds another
  version's block is dug, not left as a block a player built. When nothing is left to dig or to build as site work,
  `structureThere` reads the structure's cells with the plan's `cellFill`: none to place ends the build with the
  design's done line (`build design <name>: done, its 197 blocks there already, 1 wooden_door in other states (left)`:
  a door the bot walked through stays open, the builder never closes one) instead of a file build that would say
  `nothing to do`.
- **The state the panel shows.** `DesignCommand.busyNow()` (the call in flight: its kind, name, words, start and
  round; `designer.ts` `onRound` moves the round), `lastNow()` (how the last call ended: its first lines and cost),
  `rev` and `onChange(fn)`, fired on a start, a round, an end, a save, a `use` and a `forget`.

## The 3D view

`health/panel/designs.ts` turns a version (or a preset) into `DesignView`, the answer of `GET /api/designs/view`: one
frame round everything it shows (the origin, the size), a palette of the block kinds it uses (`ViewKind`: the name,
a colour, its boxes in sixteenths, see-through or not) and flat number lists, four numbers a cell (x y z kind): the
structure's blocks, the site work's, the kept site's ground that shows (`terrainCells`: a cell not free with a free
neighbour, or a solid one beside water or lava; the design's own cells left out; the nearest 24 000 kept), the dug
cells left as air (three a cell), and what changed from the version it came from (added and changed cells three a
cell, removed ones four with their old kind). The answer is gzipped (the large house on a 48 x 48 slice of hills,
8 664 ground cells: 25 628 bytes; on ground that is all caves, its 24 000-cell cap: 81 164).

- **Shapes** (`designshapes.ts` `shapeOf`): a cube, or a few boxes for the blocks that are not: slabs (top or bottom),
  stairs by their direction and upside down, doors (the lower half draws the whole door, a box a half, so each half
  has its own texture), trapdoors, panes and bars,
  fences and walls, carpets, plates, rails, snow layers, torches, lanterns, candles, ladders and vines, beds, chests,
  signs, buttons, pots and plants. Glass, ice, water and lava are see-through.
- **Colours** (`colourOf`): the map art's colour table (`mapart.ts` `MAP_COLOURS`) for the block or the block its
  name comes from (`oak_stairs` the planks', `red_stained_glass` the red concrete's), then the panel's average colour
  of the block's texture when the icons have it, then a small table and the words of the name (a log darker than its
  planks, a dye colour); grey for the rest.
- **Drawing** (`client/scene.ts`, pure, and `client/viewer.ts`, three.js): one instanced mesh per kind and part
  (structure; site work tinted amber; the ground dimmed and see-through), line boxes for the dug cells and the
  changes (added green, changed amber, removed red), a hemisphere and a sun light, and a frame drawn only when
  something changed (a turn, a switch, the layer slider). The layer slider keeps the layers from the bottom up to it
  (the cells over it left out, so a room under the ground shows from above); the switches show or hide the site work,
  the ground and the changes. Drag turns, a wheel or a pinch zooms, a right drag or two fingers move.
- three.js is served by the panel from the installed package (`vendor.ts`) and imported the first time the screen
  opens (decision 0061's addendum).
- **Game textures** (decision 0061 addendum 2, a per-device switch, off by default; absent when the bot has no
  `minecraft-assets` package). The view is asked with `&tex=1`; `icons/blocktex.ts` (`BlockTextures`) gives each kind
  its faces and the view an atlas: per kind the Java block state's variant that matches its Bedrock states
  (`javaProps`: the facing, `pillar_axis`, upside down, the slab's half, a door's half; `pickVariant`: the variant
  that matches, the plain value of what the states do not say), its model resolved as the item icons resolve it; per
  face direction the texture of the model's largest box toward it, the faces of the same box laid over it (the grass
  side's overlay) and tinted as the game tints them (`mapTint`: grass, leaves); the variant's x and y turns move the
  faces and, without `uvlock`, turn their textures (a log on its side has its rings at its ends, a furnace its front
  its way). A face the model does not have (a ladder's edge, a door's top) takes the model's particle texture; a block
  with no model box (a chest, water) stays in its colour. A face's code is `tile * 36 + right * 6 + down` (the axes the
  texture's right and down run along); `client/scene.ts` `boxUv` lays the tile on each box face from the middle of the
  box's cell, a texel a sixteenth (as the game's default UV: a slab's side shows the texture's lower half, a torch its
  middle columns), and `viewer.ts` draws those kinds white under one `Texture` (nearest texels, no mipmaps, unflipped,
  an alpha test: 0.5 for leaves and cut-out glass, 0.05 with blending for the see-through kinds), the site work and
  the ground tinted as before. The atlas: 16-pixel tiles each with its edge repeated a pixel out (18 x 18 cells, so a
  nearest texel never reads a neighbour), about square, built on its first request from the package's PNGs and kept
  (24 atlases, 256 tile lists) by its key, a hash of its tiles; `GET /api/designs/atlas/<key>.png` serves it as
  immutable. Nothing of the art is in git.

## A bridge

`!design bridge` (decision 0170 addendum 2, `skills/build/design/bridge.ts`; the rules for the owner in
[../build.md](../build.md) "Bridges"):

1. **The segment** (`segmentOf`, `presetSegment`): a span preset (or a design made from one) as slices across its
   run: its width, height and step, the walk column (the one nearest the middle with a floor block and 2 free cells
   over it in every slice), the deck block (that floor block). A preset that repeats along x is turned to run along z
   first.
2. **The route** (`routeOf`): one run when the points share an x or a z; else two runs and a square at the corner of
   the segment's width, the longer run first (the other order tried when it fails). A turn needs an odd width with the
   walk in the middle, and each run longer than half the width. The deck heights are an even slope over the slices
   (`round(k * rise / (n - 1))`, so no step is more than 1); a slice with a lower neighbour is a step, its stair rising
   toward the higher side. The last slice is the segment's first (a post at each end); the corner is level with the
   lower of its two neighbours.
3. **The strip** (`stripOf`, site.ts `readStrip`): the frame round the route, 16 out from every centre cell and the
   landing cells (Chebyshev), as a `SiteSlice` of `side` x `rows` columns with `inside` saying which columns are near
   the line; the height from the lowest deck less the deepest pillar to the highest deck plus the segment and 3. It is
   kept with the design (`SiteSnapshot.rows`, `mask`: runs of out and in, the columns out of the strip and its one-cell
   ring stored empty) and read back with them; `siteText` says it is a strip and gives the line (`bridge`) where a
   site gives the owner's place. The checks' "outside the slice" is `columnIn` (inside the mask).
4. **The plan** (`planRoute`): the segment's cells per slice, turned to the heading (`rotateStates`); at a step the
   deck block becomes the family's stair (`deckFamily`) facing up the slope, or a slab, with a deck block under it;
   the corner square is deck with rails on its outer sides and posts at its corners. The head room (2 cells over every
   walk cell) is collected; refusals: a cell the strip cannot read (`unloaded`: the first and last such cell along the
   line, the blocks from the first end and a `!goto` there), a block a player built in the deck or its head room, water
   or lava on the deck. Natural blocks in the head room are dug. Pillars at the edge columns of every
   `round(8 / step)`th post, down to the first solid cell (`drop`: none over water or lava, none deeper than 24, both
   noted; none in a pit: `walksOut`, a breadth-first search over the strip's ground columns from the pillar's foot,
   steps of 1 up and falls of 3 at most, to a column beside an end and level with it; the builder builds the pillars
   from their feet before the deck and would be stuck down there); arches fill a quadratic curve between pillared
   posts under the deck. The landings run out up to 6 cells from each end, a step of 1 at most toward the ground
   there, filled under and dug over. A floor cell (the deck, a
   step, the corner's square) the world holds solid ground in is left out: the ground is the deck there, and the
   builder, which digs before it builds, could not reach a cell in a far bank before the deck is built. The walk takes
   the solid ground within 3 of the line as floor.
5. **The answer** (`bridgeAnswer`): the plan as an ordinary answer in the site's frame (rotation 0): layers with a
   legend of the blocks used, the site work as fill boxes per block (`cellBoxes`) and dig boxes. It is placed and
   checked like any answer with `BRIDGE_LIMITS` (a structure up to 308 long, 64 high, 2 048 boxes, 80 000 site
   cells), and then walked (`walkErrors`): a breadth-first search from the first end's feet over cells standing on a
   design floor block with 2 clear cells (`PASSABLE_RE` blocks count as clear), steps of 1 up (the head clear at +2)
   or down. Its line names where the walk stops, for a repair round.
6. **Words** (`supportsOf`): `no supports`, `arches`, a material (`<block> pillars`, `arches of <block>`, `stone`)
   change the plan; what is left after the filler words goes to one call (`bridgeText`: the strip, the segment's JSON
   along +z, the plan's JSON, the owner's words; the answer is the whole bridge, rotation 0) with the same system
   block, checks, walk and repair rounds. A plan longer than 24 000 characters is not sent (the model would write it
   all again): the reply asks for the plain bridge, a shorter one or one with no turn.
7. **The file** keeps `bridge` (`BridgeMeta`: the ends, the segment, the supports, the length, the copies, the turn).
   A change of a bridge is checked with the same limits and walk, and its prompt says it is a bridge and where its
   ends are.

## Building a design

`!build design <name>` runs the parts in order, each a builder job of its own with the builder's fetch rounds,
scaffold, resume and end check:

1. **dig** (`design <name> dig`): a clear of the cells still to dig, read from the world now (`partsLeft`: not free,
   not water or lava, not holding the block the design puts there, not a block a player built since: left as it is
   and logged). The planner digs only the listed cells, highest first.
2. **site** (`design <name> site`): a file build of the site work's cells still free.
3. **structure** (`file <name> x y z rot`): the design's own file at its place. A structure file of the same name found
   first in a build folder is refused, not built in its place.

When a part ends `done` the next is dispatched as the same command once the build's hold is over (`designThen`). A dig
or site part that ends done with cells of it still left is dispatched again while each round leaves fewer
(`DESIGN_PART_ROUNDS`, 8; `lastPart` counts the rounds of the same part at the same place): the clear planner skips the
cells it has no stand for, and a room dug into a hill has none for its deeper cells until the cells above them are dug
(measured: an underground house in a stone hill, 186 of 438 cells in reach at the first plan). A round that gains
nothing says so and stops (`!build design <name>` tries again, from round 1). A stopped or failed part ends the chain.
A resume of a part goes on with the next when nothing of it is left.

## Presets

`bot/data/presets/<name>.json` ship with the bot (product data, not a plan: decision 0170). Each is a JSON layer file
with a header: `format: "bedrockbot-preset"`, `version: 1`, `name`, `about`, `ground` (`level`: its layer 0 is its floor,
laid in the ground's top layer; `buried`: dug into solid ground, its clear boxes its inside, its way down site work;
`span`: a bridge segment whose copies join along its `repeat` step), `size`, `door` (its lower cell and the way out, at
rotation 0), `repeat`, `bill` (the items its cells take), `layers`, `legend`, `clear`. A unit test reads every preset
and checks its header against its layers (size, bill, the door's cell), and that it passes the checks on a site of its
ground kind (design-presets.test.ts).

- **In a design**: the system block lists each preset with its size, ground, bill, and per rotation its footprint and
  the cell in front of its door from the origin, so the model can place it and lead a path to the door without
  turning it by hand. A design that names a preset writes only its place and the site work (a shorter, cheaper answer).
- **`!build preset <name> [x y z] [rotation]`**: the preset's min corner at x y z, or without them at the cell under
  the bot's feet (its floor laid in the ground, its door at the ground: spec.ts `presetPlace`): its clear cells and the
  natural blocks in its cells dug first (`preset <name> x y z rot dig`), then the preset's file built. A buried preset
  is refused there: its way down depends on the place (`!design` writes it). `!build file <name>` builds a preset's
  blocks alone (the presets folder is the last build folder); `!build files` lists the owner's folders only.
- **Making one**: a recorded design's structure becomes a preset file with its header computed; it is checked like any
  design and built once on a test server before it ships.

## Measured

Real calls (Fable 5.2, effort high, on the recorded sites of design-scenes.ts; 2026-12):

| Request | Answer | Rounds | Cost | Time |
|---|---|---|---|---|
| a nice house, flat ground, presets offered | its own oak cottage, 255 blocks + 5 of site work, 68 dug | 1 | $0.35 | 69 s |
| an underground house, stone, presets offered | the underground_house preset and its stairway, 266 blocks, 426 dug | 1 | $0.10 | 20 s |
| a bridge with only the carried blocks, presets offered | its own plank bridge within the carried counts (the preset needs logs), 73 blocks + 18 of site work | 1 | $0.09 | 21 s |
| `!design bridge` with words (decision 0170 addendum 2): "with lanterns on the posts every 8 blocks" on the recorded gap; a turned bridge with "arches under it and a lantern on each corner post" | the plan with lanterns, 142 blocks + 54 of site work; the turned one 67 long, 370 blocks + 104 of site work, 285 dug; both walked | 1 each | $0.26, $0.59 | 41 s, 136 s |
| the eight presets, each drawn on its own site with no presets offered | 21 to 576 blocks | 1 (the underground house 2) | $0.14 to $0.57, $2.25 in all | 37 to 146 s |

A design that starts from a preset costs a fraction of one drawn whole: its answer is the place and the site work.

On a test server (`bot/test/e2e/build-design.test.ts`, a flat peaceful world with the truth pack): the recorded answers
through `!design at` (the test's own fetch, no call), built by the real builder with `!build design <name>` or
`!build preset <name> x y z`, then every cell read back against the design (block names; a door's upper half too):

| Case | Built | Read back |
|---|---|---|
| the flat-ground recording (its own cottage) | 68 dug, 5 of site work, 255 blocks in 3.6 min; two ridge slabs with no stand in reach went in with one `!build resume` | 261 of 261 |
| the underground_house preset dug into a stone hill, its stairway from the door up | 438 cells dug in 3 rounds (186, 246, 6), then 266 blocks; 7.3 min | 438 of 438 |
| the bridge_segment preset in 3 copies across a 9-wide gap, turned 270 | 9 dug, 63 blocks; 30 s | 63 of 63 |
| each level preset by `!build preset` | starter_house 89 s, storage_room 112 s, large_house 273 s, watch_tower 133 s, farm_shed 49 s, animal_pen 61 s; none skipped | every cell |
| the recorded change rounds (decision 0170 addendum): the starter house copied with a porch (v1), a chimney added (v2) and built; the porch removed (v3) and built over v2 | v2: 66 dug, 3 of site work, 245 blocks in 133 s; v3: the porch's 33 blocks dug in 39 s, then `done, its 197 blocks there already, 1 wooden_door in other states (left)` (the door the bot walked through, left open) | v2 249 of 249; v3 237 of 237 with the porch's cells air |
| decision 0170 addendum 2: `!design bridge` (no call) across a gap 20 wide to a bank 3 higher, 24 along, rising 3 by 3 steps | over water 2 deep: no pillar, 126 blocks in 26 s; over a dry gap 3 deep with a ramp out: 4 pillars first (14 blocks), then 126 blocks, 65 s; each walked end to end by `!goto` in 5 to 6 s, never down in the gap | 126 of 126; 140 of 140 |
| one real call for "a small house on this slope" (a grass slope; the call through a relay on the machine with the key) | it picked starter_house turned 180 (its door south), with a cobblestone footing on the low side, a stair doorstep and a gravel path: 12 of site work, 23 dug ($0.08 to $0.19 in three calls, 20 to 29 s); placed by commands | 205 of 205 |

The first build of large_house left its ridge out: a beam of logs along x with nothing at either end (each log is
clicked onto the east or west face of the next one) and the slabs on it. The order check now refuses such a row; the
preset's ridge is planks and farm_shed's beam starts from its corner posts. Placed by commands, a wall torch set before
its wall drops at once: the test sets the blocks that hang on a face after the rest of their part. The animal pen's
gate ended open: the bot walks in and out through it, and the builder's end line names the state it left
(`1 with other states: fence_gate ... (open_bit=0 not 1)`) but does not close it.
