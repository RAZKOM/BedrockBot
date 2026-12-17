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
| `bot/src/skills/build/design/prompt.ts` | the system block (the rules, the shapes, the presets, three examples), the materials block, the request, a repair round's text |
| `bot/src/skills/build/design/site.ts` | the slice of the world the model reads, as text (cell by cell, or a summary for a large site) |
| `bot/src/skills/build/design/answer.ts` | the answer's schema, the structure and site work placed in the world (a program expanded, the ground levelled and footed), the saved file |
| `bot/src/skills/build/design/program.ts` | a structure drawn as a program of shapes: read, checked and expanded into cells ("Shapes") |
| `bot/src/skills/build/design/check.ts` | the checks a design passes before it is kept |
| `bot/src/skills/build/design/inside.ts` | the world once the design stands: its dark floors under a roof, the walk to its door (two checks of `check.ts`) |
| `bot/src/skills/build/design/designer.ts` | the rounds: the call, the checks, at most 2 repair rounds |
| `bot/src/skills/build/design/presets.ts` | the presets: their schema, their place in the repository, their copies, their line in the prompt |
| `bot/src/skills/build/design/store.ts` | the designs folder and the month's spend |
| `bot/src/skills/build/design/versions.ts` | a design's versions (the folder, list, load, make current), the kept site's file, what changed between two versions, the answer a change starts from, the cells a build over another version takes down first |
| `bot/src/health/panel/designs.ts`, `designs-worker.ts`, `designshapes.ts`, `vendor.ts`; `client/designs.ts`, `scene.ts`, `viewer.ts` | the panel's Designs screen: its topic and routes, its worker ("The panel's heavy work"), the blocks' shapes and colours, three.js served from the package, the screen, the 3D view's pure half and its three.js half ([../panel.md](../panel.md) "Designs") |
| `bot/src/skills/build/design/need.ts` | a design's need now (what `!build design` still places), for the builder's bill and the panel's worker, and the snapshot of the cells it reads |
| `bot/data/presets/<name>.json` | the presets that ship with the bot |
| `bot/src/chat/commands-build.ts` | `!build design` and `!build preset`: the parts in order (`designArgs`, `presetArgs`, `nextPart`, `partsLeft`, `designThen`) |

## The call

One POST to the Messages endpoint, streamed, with the key, the version header and the error lines `!do` uses
([natural-language.md](natural-language.md)). The body: the model of the call's job (below), `max_tokens`
(`design.maxTokens`, 64 000: the model's thinking counts in it), `output_config.effort` (`design.effort`, `high`),
`stream: true`, `fallbacks: "default"` with the beta header `anthropic-beta: server-side-fallback-2026-07-01`. No
temperature, `top_p`, `top_k`, thinking budget or assistant prefill: every model allowed refuses them.

- **A model per job** (decision 0170 addendum 3; `design/config.ts` `DESIGN_JOBS`, `DESIGN_JOB_MODELS`): `draw` (a new
  design from words), `fit` (`!design from <preset>`), `bridge` (the words on a drawn bridge), `change`
  (`!design change`) and `repair` (a round after the checks refused an answer, whatever the job). A call's model is
  `design.models.<job>`, else `design.model`, else the job's measured default ("Measured"). The allowed models are
  `api.ts` `DESIGN_MODELS`: Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5; the config refuses another id.
- **The request by model** (`api.ts` `MODEL_SPECS`, `designBody`, `designHeaders`): Fable 5.2 thinks always and is sent
  no `thinking` field; Opus 5.5, Sonnet 5.5 and Haiku 5.5 are sent `thinking: { type: "adaptive" }`. Haiku 5.5 has no
  server-side fallback: its requests carry neither `fallbacks` nor the beta header (a refusal is said as it is).

- **The answer** is every text block of the stream joined; thinking blocks are not kept and never sent back.
- **A refusal** (`stop_reason: refusal`) is an answer: the reply says the model declined, with `stop_details.category`
  when there is one, and nothing is saved. With the fallback on, the server may run the request on another model
  first; `usage.iterations` then lists each model's tokens, and the reply names the model that answered.
- **Cut at its length** (`max_tokens`): the JSON is not whole, so there is no repair round; the reply says it was cut.
- **Errors**: the HTTP status lines of `!do` (401 the key refused, 404 the model unknown: `design.model`, 429, 529, 5xx),
  a network failure, the timeout (`design.timeoutMs`, 600 000 ms). A key is never in a log line or a reply.
- **The cost**: the usage priced from `PRICES` (each iteration at its model's prices; cache reads at their price, 5-minute
  cache writes at 1.25 x input): every allowed model and the fallback's targets (Opus 5, Opus 4.8, Sonnet 5), Haiku
  5.5 at its long-prompt prices over 100 000 prompt tokens. A model not in the table is priced as the dearest and the
  cost said as an estimate. Every call adds to the month's spend, whatever its end, and to its model's share
  (`design-spend.json` `months.<month>.models`; `!design cost` says the month by model). The reply's cost names the
  model that answered (`cost $0.12 by Sonnet 5.5`; `by Fable 5.2, then Sonnet 5.5` when a repair round asked another).

The call runs beside the bot's work: no process holds the body, so the bot keeps playing while the model thinks (a
design takes about a minute; a repair round as long again).

- **Progress** (Track DG7): `StreamState` keeps the call's phase (`waiting` for the first event, `thinking` from
  `message_start` and in a thinking block, `writing` in a text block) and the answer's characters; `callDesign` hands
  them to `onProgress` after each chunk. Thinking streams nothing (its blocks come empty), so the count is of the
  answer: about `chars / ANSWER_CHARS_PER_TOKEN` (1.4, measured on the recorded repair rounds, which think little:
  1.31 to 1.73 characters a billed output token). `DesignCommand` keeps them on `busy` with the round's model
  (`onRound(round, model)`); the panel's topic samples them every 2 s, `!design status` says them.
- **Cancel** (Track DG7): `!design cancel` aborts the job's `AbortController`; `callDesign` joins its signal to the
  timeout's (`AbortSignal.any`) and throws a `DesignApiError` marked `cancelled` with the least the call cost: the input
  `message_start` reported and the answer's tokens as streamed (a cut call's thinking is billed and never reported).
  The designer stops before another round; the cost goes to the month's spend and the end line says it.

## The prompt

Three blocks, in this order:

1. **The system block** (cached): the rules, the answer's schema, the Bedrock block ids and the few states the builder
   reads (stairs, slabs, logs, doors, beds, torches, lanterns, ladders, furnaces and chests, gates, trapdoors, leaves),
   what the bot can build (support, gravity, no liquids or order-dependent redstone, walking, no digging beside water or
   lava or under sand), the shapes of a program ("Shapes"), what a large build needs (the ground under it, light in
   every room, a way to its door), the presets, three worked examples (a house in layers, a dug room, a small fort as a
   program). It is the same for every call while the presets are, so a repair round and the next `!design` read it from
   the cache.
2. **The materials** (cached: the same for a repair round): what the bot carries (inventory and carried boxes), what the
   home chests hold (the chest memory), and the building kinds it gets itself (`DESIGN_KINDS` the builder's bill can
   gather, mine, chop, craft or smelt: `BuildController.canGet`). With "only what you carry" (`CARRIED_ONLY_RE`) only the
   carried blocks and their counts.
3. **The site and the words** (after the last cache breakpoint).

A repair round adds the answer as the assistant's turn and the checks' errors as a user turn (at most 25), and asks
for the whole corrected answer.

## The site

A square slice of the loaded world round the owner's feet, a waypoint or a cell (`!design at ...`), sized by the words
(`sitePlanFor`): a small build 16 across and 16 up, a plain one 32 and 24, a large one (a tower, a hall, a mansion) 48
and 32; a grand building (a castle, a cathedral, a palace, a fortress) 128 across and 96 up, 192 when it is big, 256
when huge; a settlement (a walled town, a village, a harbour) 256 and 96; a size the words name (`a 150 x 120 castle`,
`60 high`) the size and 16 more round it, at most 256 across and 128 up (decision 0170 addendum 5). A dig-out
(underground, cellar, tunnel) is 24 or 32 across and 16 or 24 deep; a span (a bridge, across a gap) 48 across and 32
deep; the words of a size named are left out of those two tests (`a castle 70 blocks across` is no span). The
owner stands at the front: the slice puts the owner near its edge with the slice ahead of them (or centred
for `!design at`).

The frame is the world's axes moved: x east, z south, y up, column 0 / row 0 the north-west corner, y 0 the site's feet
level. Per column the ground height (the first free cell over the top solid or liquid block) and the top block, as a
grid with the common value said once and the exceptions listed; for a dig-out every layer cell by cell from the depth
up to the highest ground (stone, dirt, ores, caves, water `~`, lava `%`), repeated layers said once. Blocks a player
built (terrain/classify.ts `protect`: crafted blocks, containers, beds) are `#`.

**A large site** (more than `FULL_TEXT_SIDE`, 64, columns a side; a bridge's strip and a dig-out stay cell by cell) is
said as a summary (`siteSummaryText`): the frame and the owner as for a small one, then grids of blocks of `step` x
`step` columns (at most `SUMMARY_CELLS`, 64, a side: 2 x 2 for 128, 4 x 4 for 256): each block's mean terrain height
(under the trees: a tree's logs and leaves are not ground), how uneven it is, and what covers it (the commonest top
block, or a player's block `#`, water `~`, lava `%`, trees `T`, not loaded `?` when there), and the cells of a
player's blocks listed. The answer meets the ground cell by cell itself (its `level` and `footing`, below) and the
checks name any cell that is wrong, so the model needs the lie of the land, not each column. On hills a 128 site is
23 684 characters this way (69 127 cell by cell), a 256 site 28 209 (268 296); reading a 256 site takes 1.6 s. A
large site that is more than a fifth not loaded is refused before the call, with the middle of the part to go to
(`unloadedPart`: `bring me nearer (!goto) or ask for something smaller`): the bot holds only the chunks the server
sends round it.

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
- **Or a program** (`"structure": { "program": { "materials", "parts", "shapes" } }`, decision 0170 addendum 5):
  shapes the bot expands into cells ("Shapes"). The expansion is the structure's layers and legend from there on (the
  file, the checks, the builder, the 3D view); the answer keeps the program, so a change changes the program.
- **The site work** is in the site's frame and never turned: `dig` boxes dug to air (levelling, a cut into a slope,
  trees and boulders in the way, a stairway down to a buried door), `fill` boxes whose free cells (air, plants, snow)
  get a block while the ground's own blocks stay (a footing down to solid ground, a filled hollow), `set` boxes whose
  every cell becomes the block (a path in the grass, steps cut into a slope, a retaining wall). Later boxes win, `set`
  over `fill`. The site work never goes in the structure's own cells.
- **The ground under a large build** (decision 0170 addendum 5; the answer reads it from the site cell by cell, so
  the model writes it without knowing each column): `"level": [{ "area": [x1, z1, x2, z2], "y": 0, "block":
  "dirt" }]` makes an area's ground level at `y`: the world's blocks at `y` and over it dug (a hill's top, trees),
  its free cells under it filled down to the ground with `block` and the top one with `top` (both dirt when not
  given: the bot cannot get grass blocks, and grass grows onto dirt by itself); and `"footing": [{ "block": "cobblestone", "upTo": 0, "area": [...],
  "depth": 48 }]` fills the free cells under the structure's lowest block of each column (at `upTo` or lower) down to
  the ground, at most `depth` (`FOOTING_DEPTH`, 48, when not given; 128 at most), so no tower stands on air over a
  dip. Water and lava are left as they are (nothing is built in them, and a
  footing stops there), and so are a player's blocks: such a cell is named by the checks.

Natural blocks in the structure's cells and in `set` boxes are dug first: the place planner leaves a cell holding
another block as it is, so they join the cells to dig.

## Shapes

`program.ts` (decision 0170 addendum 5). A structure of a hundred thousand blocks drawn cell by cell is millions of
characters (a 256 x 128 x 256 frame in layers is 8.4 million): more than any answer holds. Drawn as shapes it is a few
hundred lines: a wall is a box, a tower a part placed four times round a centre, merlons a repeat, a roof one shape.

```json
{ "materials": { "wall": { "mix": [["stone_bricks", 7], ["cobblestone", 2], ["andesite", 1]] } },
  "parts": { "tower": [ { "cylinder": [0, 0, 0, 10, 18, 10], "block": "$wall", "fill": "walls", "thick": 2 },
                        { "cone": [-1, 19, -1, 11, 29, 11], "block": "spruce_planks", "fill": "hollow" } ] },
  "shapes": [ { "box": [40, 0, 26, 88, 12, 74], "block": "$wall", "fill": "walls", "thick": 3 },
              { "part": "tower", "at": [35, 0, 21], "ring": { "around": [35, 21, 93, 79], "count": 4 } },
              { "arch": [60, 0, 26, 68, 7, 28], "block": "air", "style": "round" } ] }
```

- **Shapes**: `box` (fill `solid`, `hollow`, `outline`, `walls`, `frame`; `thick` 1 to 16), `cylinder` (any axis),
  `cone`, `pyramid`, `dome`, `sphere`, `roof` (stairs over a footprint: `gable` along a ridge, `hip`, `shed`, `flat`;
  overhang, gable ends, a cap of slabs, what fills under it), `arch` (round or pointed: with `air` a gateway or a
  window cut through a wall), `line`, `stairs` (a staircase walking up a way, a full block under each step), `cells`
  (doors, beds, torches, furniture), `part` (a part placed at a cell, turned or flipped inside its own box) and `group`
  (shapes under one modifier).
- **Modifiers**, on any shape: `repeat` [n, dx, dy, dz], `ring` (2 or 4 copies turned round the middle of a
  footprint), `mirror` (across x, z or both), `keep` (only cells no shape wrote yet), `only` (only over cells holding
  the named blocks).
- **Blocks**: an id, `{ name, states }`, `$material`, `air`, or a `mix` chosen per cell by a hash of the cell (the
  same answer always gives the same cells). States turn with a part's turn and flip and with a mirror (a stair's way
  up, a door's facing and hinge, a torch's wall: `states.ts` `rotateStates`), so a part is drawn once.
- **Rules**: later shapes write over earlier ones; `air` makes a cell empty (dug when the world holds a block there);
  a cell no shape writes is the world's. The program is drawn in the site's frame (origin 0 0 0, rotation 0; another
  origin moves the program's 0 0 0 there and turns it about it).
- **Bounds** (`readProgram`, refused with the shape's path before anything runs): 1 500 shapes (`MAX_SHAPES`), 64
  parts, parts 4 deep, 4 096 cells in one `cells`, 256 copies of a repeat, a part's frame 256 a side, 2 000 kinds,
  40 million cell writes (`MAX_WRITES`, copies counted). The expansion is a grid of the program's box (`expandProgram`)
  and then layers and a legend (`answer.ts` `programLayers`): the structure as any other from there on.

## The checks

Each failure is a line for the repair round, with positions in the site's frame and a few examples:

| Check | Rule |
|---|---|
| shape | the JSON parses and has the schema: a preset or a new structure (layers or a program), not both; a repeat only with a preset that repeats; a program within its bounds ("Shapes"); at most 256 x 128 x 256 cells (decision 0170 addendum 5; the site read is the real bound), 256 boxes of each kind, 1 000 000 site work cells (boxes, `level` and `footing` together); the structure's blocks, the site work's and the cells dug each at most 262 144 (`MAX_BUILD_CELLS`, the builder's most for one build) |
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
| lit | (decision 0170 addendum 5, `inside.ts` `darkInside`) no floor inside is dark where a mob spawns once the design stands: the world after it (`afterWorld`: the design's blocks, its digs, the site's cells) is lit from the design's lights (a torch 14, a lantern 15, a soul torch 10, glowstone and sea lanterns 15, ...) falling by 1 a cell through cells that are not opaque (air, glass, slabs, stairs, fences, doors pass it); a cell is spawnable at light 0 with 2 free cells over a full opaque block (not bedrock, magma, soul sand or honey); it is inside when a block over it stops the sky and no free cell open to the sky is within 2 air steps (a room, an attic, a spire's hollow over a floor; a courtyard or an open shed is not). Only the structure's own cells and its clear cells are asked (the ground round it is the world's). When it is an answer's only fault the bot lights a program itself ("Rounds"). The error names a few cells spread over the build and asks for a light within 12 |
| doors | (decision 0170 addendum 5, `inside.ts` `doorReach`) when the structure has a door or a fence gate and the owner's feet stand on a floor, a walk from the feet in the world after the design (steps up of 1 with head room, drops of 3 at most, ladders) reaches one of them; a bridge's strip has its own walk check |
| bill | the blocks of both parts are what the bot can get (the bill: carried, the home chests, gathered, crafted, smelted), or with "only what you carry" at most the carried counts |

## Rounds

`runDesigner`: a call to the job's model; the answer parsed, placed and checked; a design with errors goes back with
them to the repair model (`design.models.repair`: the conversation is the answer as text and the errors, so any model
reads it), at most `REPAIR_ROUNDS` (2) times. Before a repair round the month's budget is read again: past it the design ends failed.
The outcomes: `ok`, `failed` (the last errors), `refused`, `cut`, `error`; each with the calls made and their cost.

**The bot's own torches** (decision 0170 addendum 5, `lightUp`): when an answer's only fault is dark floors inside (the
lit check) and its structure is a program turned 0, the bot stands torches on the dark floor cells itself before any
repair round, no call: `torchSpots` picks dark cells at least `TORCH_APART` (10) apart along a floor (each floor its
own), the torches go into the program as one more `cells` shape (so the kept answer holds them and a change keeps
them), and the answer is placed and checked again; the cells still dark get the next pass (at most 8 passes and 2 000
torches). Any other fault after a pass, or no fewer dark cells, ends it and the repair round goes on as before. The
real cathedral (Measured) came back with 66 dark floor cells as its only fault: Sonnet's two repair rounds lit some
and then stood 12 torches on nothing, and the design failed ($1.64); replayed with the bot's torches it is kept after
its first round with 14 torches ($1.39).

## Files

`<config dir>/build/designs/<name>.json` (`designDir`; tests: `values.designs`; none with `--no-config`): a JSON layer
file of the structure (its copies drawn out, padded to its frame), so `!build file <name>` reads it like any other,
with `format: "bedrockbot-design"`, `version: 2`, the preset and repeat it came from, `at` and `rotation` (where
`!build design` builds the structure), `size`, `digs` (every cell either part digs, highest first), `site` (the site
work's blocks by kind with their world cells), `asked` (where and facing which way it was asked for), the request, the
model, the cost and the counts. A name never shadows a structure file or a preset (`freeName`: `hut`, `hut_2`).

A large design's file is packed (`store.ts` `writeDesignJson`, decision 0170 addendum 5): a cell list longer than
`BOXED_FROM` (256: the digs, a site work kind's cells) is kept as boxes (`digBoxes`, a group's `boxes`: `cellBoxes`, a
greedy cover, each cell in one box) and read back into cells (`unpackDesign`), and a design of more than
`COMPACT_FROM` (20 000) blocks and dug cells is written without indentation. A castle of 95 000 blocks with 82 000
of site work and 45 000 dug cells is 817 KB this way (5.6 MB before). A program's answer keeps the program
(`answer`), so its version files carry it too.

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
  `diffText` says it in the reply and the panel. A change reply's first line is the name, the version and what
  changed; its second the size, the one materials fact, the cost, the panel pointer and `!design use <name> v<from>`
  (the last while it fits, below).
- **A build over another version.** `undoCells(dir, d)`: the cells another version builds that `d` leaves empty or
  fills with another block, each with the blocks those versions put there, leaving out a cell `d` leaves empty that was
  not free (or water or lava) in that version's kept site: the ground a version set a block into stays unless `d` puts
  another block there. `commands-build.ts` hands
  them to the dig part (`PlacedParts.undo`); `partsLeft` digs one only when the world holds one of those blocks there
  now (`undoDigs`: a cell holding anything else, a player's block or the ground, is left), highest first with the
  rest of the digs. They are read before the version's own dug cells, so a cell this version digs that holds another
  version's block is dug, not left as a block a player built. When nothing is left to dig or to build as site work,
  `structureThere` reads the structure's cells with the plan's `cellFill`: none to place ends the build with the
  design's done line (`build design <name>: done, its 198 blocks there already`; a door the bot walked through stays
  open, the builder never closes one, and since Track B39 it counts as the build's own: before, `..., 1 wooden_door in
  other states (left)`) instead of a file build that would say `nothing to do`.
- **A turn** (Track DG7, `turn.ts`): `turnAnswer` sets the answer's `rotation` on by the turn and moves its `origin`
  so the placed footprint keeps its middle (the min corner `at0 + floor((size0 - size1) / 2)`); every box and area of
  the site work goes through the same turn about the old footprint's frame (`placeStructure`'s mapping, any integer
  cell), so a cell beside the structure stays beside the same wall. `level` and `footing` read the ground when placed;
  a `dig`, `fill` or `set` box, and the levels when they lie at more than one height, are kept only when every column
  they cover has the same ground height (`SiteSlice.ground`) at the turned column. `turnAsked(words)` reads a change's
  words clause by clause: a clause with a turn word and an amount (90, 180, 270, `opposite`, `around`, `left`, a side)
  is a turn, a clause with neither nor any word of a part, a block, a size or a material is passed over, anything else
  sends the words to the call; `frontOf` finds the entrance (the footprint side nearest a door, else the side that
  faced the owner) for a side named.
- **The state the panel shows.** `DesignCommand.busyNow()` (the call in flight: its kind, name, words, start and
  round; `designer.ts` `onRound` moves the round; Track DG7: the round's model, the phase and the answer's tokens), `lastNow()` (how the last call ended: its first lines and cost),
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

**A large view** (decision 0170 addendum 5): a view of more than `PACK_FROM` (20 000) cells goes with each list packed
(`packView`, `packCells`): `r` the runs of cells over the view's frame (in the order x, then z, then y: a gap, a
length, ...), `k` one character a cell for its kind from `VIEW_KIND_CHARS` (91 characters that need no escape in JSON;
two a cell, `w: 2`, past 91 kinds). The screen reads it back (`client/scene.ts` `unpackView`) into the same lists. A
castle of 95 000 blocks with 82 000 of site work on a 192 slice: 2.79 MB of JSON and 548 KB gzipped plain, 350 KB
and 43 KB gzipped packed (19 ms to pack, 17 ms to read back); the whole view takes 0.5 s to build. And the drawing
leaves out a cell of the structure or the site work closed in on all six sides by full, opaque blocks it draws
(`sceneCells` with the view's kinds and size: a wall's core, a filled footing; under the layer cut a cell's upper
neighbour counts as open): that castle draws 105 634 instances of 191 349 cells.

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

### The panel's heavy work

Rule (Track PV1): nothing the panel asks for holds the bot's event loop: the Realm drops a bot whose loop stops for
seconds. A design's view and its bill are made in a worker (`designs-worker.ts`, started on the first ask, ended after
a minute idle): it reads the files, lays the view out, counts the need and writes the answer (packed, JSON, gzipped).
The main thread keeps only what reads the bot's state, each piece short: the world at the cells the need reads, taken
in slices of 8 ms (`need.ts` `snapshotCells`; the worker counts the need on that snapshot with the builder's own rule,
`designNeedNow`), the builder's bill of the need, the colours and the textures. Each answer is kept by the design's
name, version and file stamp and the stock's number (two minutes at most, as the world is not in the key), and an
answer being made is shared: two panels opening one design make it once. A design 256 across on a 256 slice (over 300
000 cells of structure and site work) opens with the loop's longest gap 19 ms on the Mac and again at once
(`panel-designs-pv1.test.ts`). The bill's seconds were the craft chain's (`skills/craft/chain.ts`): white wool tried its
30 dye recipes, each the other wools' 30, five deep, and a bed its 336 recipes over them (20 s for a house's bill on the
Realm, 58 s for it on BDS); a wool made for a recolouring is now made without recolouring again, and a search keeps
what each step left by everything it reads, so the same bills come in milliseconds; `!craft`, `!design` and `!build`
read the same chain.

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

## The reply, the bill and swaps

Track DG6 (decision 0170 addendum 4). The owner reads the chat little and the panel much: a design's reply is two
lines (`commands-design.ts` `finish`). The first: `design <name>[ vN (from vM)]: ` and what it is (a new design), what
changed (`diffText`, a change), what was swapped (a swap) or the bridge's plan. The second, `replyLine`: the size in
words (`sizeWords`: `13 wide, 25 tall, 13 deep: 1 448 blocks + 123 for the ground work`), the materials fact
(`materialsFact`) and the cost (`this design cost $2.16 by Fable 5.2`, with `then <model>` after a repair round on another;
`no call, no cost`) always; then `details and materials in
the panel (Designs)` (`DETAILS`), `!build design <name> builds it` and a change's way back, each while the line stays
within `LINE_BYTES` (250). Notes (a cut answer, kinds a swap kept) go to the log and the panel's last line.

- **One bill** (`skills/build/design/bom.ts`). `BuildController.designBillOf(d)` is the source: the site work still to
  build (`partsLeft`) and the structure's cells not holding their block now, as items (`designNeed`: `resolveBlocks`,
  `itemsUsed`, `billNeeds`; a double slab is its slab), through the builder's `designBill` (the same `billOf` as `!build
  materials`). `billRows` turns its `BillItem`s into rows: carried (`loose + boxed`), at home, missing (`make +
  short`), how (`have`, `craft`, `smelt`, `mine`, `gather`, `hunt`, `get`, `cannot`) with words and minutes. The
  minutes share the bill's `get` steps out to the rows that use them (each unit once): stone-like blocks mined at
  `MINE_PER_MIN` (60; the direct tunnel does 73 to 74 with iron on stone, docs/dev/mining.md), a smelt `SMELT_S` (10 s);
  a row whose getting has no known pace has none, and so has the total. Rows sort the missing first, those it cannot
  get first among them. `!design bill` (`billWords`, 680 bytes: whole entries while they fit, the rest counted), the
  `!design` fact, `!build materials design` and the panel all read these rows. With no builder (a test, a task without
  one) `stockBill` counts the stock and the host's `canGet`. Kinds are said by the game's names (`plainName`:
  underscores as spaces, and `GAME_NAMES` for Bedrock's odd ids: `stone_stairs` is `cobblestone stairs`,
  `wooden_door` `oak door`); the panel gets the same names with the table (`names`). A count takes its noun's plural
  where the noun counts one by one (`countName`, `countedName`: `11 cobblestone slabs`, `5 glass panes`, `2 bookshelves`;
  the `COUNTED` last words), and stays as it is for a stuff or a plural name (`8 cobblestone`, `72 oak stairs`).
- **Families** (`swap.ts`). `familyOf(name)` splits a block into a material stem and a shape by its suffix (`_stairs`,
  `_slab`, `_double_slab`, `_wall`, `_fence`, `_fence_gate`, doors, logs, terracotta, concrete, wool ...; planks and
  `_bricks`/`_tiles` are a material's full block), with a table for Bedrock's odd names (`stone_stairs` is cobblestone
  stairs, `normal_stone_stairs` stone, `end_bricks` end stone brick, `wooden_door` oak). `memberOf(stem, shape)` finds
  the palette's block of a material in a shape. `swapPlan(from, to, kinds)`: a full block to a full block maps every
  kind of the design of that material in `FAMILY_SHAPES` to the same shape of the new one (or keeps it, said); one
  shape maps that kind (and a slab's double slab). `keptStates` keeps each state the new kind has with that value
  (`weirdo_direction`, `upside_down_bit`, `minecraft:vertical_half`, `pillar_axis` ...). `swapAnswer` swaps the legend
  and the site work's blocks, the level's and the footing's kinds too (`only structure|site` one part).
- **A swap is a version.** `!design swap` expands the current version's answer at its kept site (`keptSite`, like a
  change), swaps it, places its structure (`placeAnswer` of the answer without its site work) with the saved site work
  swapped cell for cell (`swapSite(designSite(cur))`, each cell `set`, the saved digs; Track RF14: placed again from the
  answer, a `level` or `footing` needs the site read, and every swap of a `!design from <preset>` design on hills was
  refused `site: "level" and "footing" need the site read`, `only structure` too), runs the checks (`checkJob`; a
  bridge's walk too) and saves it through
  `finish` as the next version, `kind: 'swap'`, `usd: 0`. `stored` takes each missing row's kinds and the first
  `storedOffers` entry that holds the row's need: the stored kinds (carried and at home, less what the design itself
  uses, `used`) of the same shape, those holding the count first, then by `closeness` (the words of the stems they
  share), then by count; a full block needs a shared word.
- **The panel** (`health/panel/designs.ts` `billView`, `GET /api/designs/bill`; `client/bom.ts`): the rows with each
  missing one's `offers` (6 at most) and `shapes` (every kind of a missing row's shape, `shapeKinds`, 120 at most);
  the topic's `stock` is a hash of the stock (`stockKey`) that the screen compares with the table's to ask again. A
  tapped row's kinds are the view's `mark` (`markKinds`): those kinds outlined, the others at 0.12 opacity.

## Building a design

`!build design <name>` (and `!build preset`) gets what it needs by itself: the flags always carry `fetch`
(`withFetch`), so each part, dispatched as `design <name> site fetch` and so on, brings from home and makes or gathers
the rest, as `!build ... fetch` does. A refusal of a build (its spec, its materials, a part it cannot start) says its
first line with `BUILD_REFUSED` (quiet, a reply: the player sees it even when the part was dispatched, whose lines are
otherwise progress) and keeps the whole under `refused` for the build card and `!build more`. Seen on the Realm before
it: a pagoda's site part, dispatched after its dig, was refused for want of `fetch` at the verbose level and the bot
stood idle with no line the owner saw.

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
  blocks alone (the presets folder comes after the owner's build folders); `!build files` lists the owner's folders and
  the built-in files (`bot/data/builds/`), not the presets.
- **Making one**: a recorded design's structure becomes a preset file with its header computed; it is checked like any
  design and built once on a test server before it ships. A preset drawn as a program (decision 0170 addendum 5)
  keeps it as `program`, moved to its own frame (its cells from 0 0 0), and its `layers`, `legend` and `clear` are
  that program expanded: a unit test expands it again and compares cell for cell. `!design from` sends such a preset's
  program, so the copy is changed as shapes.

## Measured

Real calls (Fable 5.2, effort high, on the recorded sites of design-scenes.ts; 2026-12):

| Request | Answer | Rounds | Cost | Time |
|---|---|---|---|---|
| a nice house, flat ground, presets offered | its own oak cottage, 255 blocks + 5 of site work, 68 dug | 1 | $0.35 | 69 s |
| an underground house, stone, presets offered | the underground_house preset and its stairway, 266 blocks, 426 dug (with the redrawn preset the same answer places 206 blocks, 362 dug) | 1 | $0.10 | 20 s |
| a bridge with only the carried blocks, presets offered | its own plank bridge within the carried counts (the preset needs logs), 73 blocks + 18 of site work | 1 | $0.09 | 21 s |
| `!design bridge` with words (decision 0170 addendum 2): "with lanterns on the posts every 8 blocks" on the recorded gap; a turned bridge with "arches under it and a lantern on each corner post" | the plan with lanterns, 142 blocks + 54 of site work; the turned one 67 long, 370 blocks + 104 of site work, 285 dug; both walked | 1 each | $0.26, $0.59 | 41 s, 136 s |
| the eight presets, each drawn on its own site with no presets offered | 21 to 576 blocks | 1 (the underground house 2) | $0.14 to $0.57, $2.25 in all | 37 to 146 s |
| the presets redrawn as programs (decision 0170 addendum 5): each asked twice with its size, door and ground fixed, no presets offered; the better of each pair by its textured view ships when the survival builder built it whole (storage_room kept: neither new one's ridge was reached; bridge_segment kept: neither new one had its log posts) | 144 to 782 blocks | 1 (one starter house 2) | $0.15 to $1.31, $9.90 for the 16 | 35 to 322 s |

A design that starts from a preset costs a fraction of one drawn whole: its answer is the place and the site work.

### A model per job

Real calls through the real `!design` on the recorded sites (design-scenes.ts: flat ground, a stone hill, a water gap)
and the recorded DG2 and DG3 fixtures, effort high, one run per case and model (2026-12-10; decision 0170 addendum 3).
`draw`: a house, an underground house, a bridge with the carried blocks. `fit`: `from starter_house with a covered
porch`, `from large_house` on the hill, `from farm_shed`, `from underground_house`. `change`: a chimney and the porch
removed (on the recorded v1 and v2), side windows and a lantern by the door (on the recorded cottage). `bridge`: the
lanterns words on the recorded gap. `repair`: a recorded answer broken three ways (raised 4 so it floats, block ids
misspelt, the stairway taken out) handed in as round 1, the repair round real. Kept: the design was saved; a door
reached: a walk from where the owner stands to the door over the design, its site work and the ground.

| Job | Model | Kept | First round | Repair rounds | Cost (mean) | Seconds (mean) | Doors reached |
|---|---|---|---|---|---|---|---|
| draw | **Fable 5.2** | 3 of 3 | 2 | 1 | $0.120 | 20 | 2 of 2 |
| draw | Opus 5.5 | 3 of 3 | 3 | 0 | $0.040 | 12 | 2 of 2 |
| draw | Sonnet 5.5 | 3 of 3 | 3 | 0 | $0.019 | 9 | 2 of 2 |
| draw | Haiku 5.5 | 3 of 3 | 3 | 0 | $0.003 | 24 | 2 of 2 (one said 9 x 9 of a 7 x 7 room) |
| fit | Fable 5.2 | 4 of 4 | 4 | 0 | $0.117 | 25 | 3 of 3 |
| fit | Opus 5.5 | 4 of 4 | 3 | 1 | $0.056 | 20 | 3 of 3 |
| fit | **Sonnet 5.5** | 4 of 4 | 3 | 1 | $0.034 | 19 | 3 of 3 |
| fit | Haiku 5.5 | 4 of 4 | 3 | 1 | $0.003 | 27 | 3 of 3 (the porch said, not built) |
| bridge | Fable 5.2 | 1 of 1 | 1 | 0 | $0.181 | 37 | - |
| bridge | **Opus 5.5** | 1 of 1 | 1 | 0 | $0.095 | 38 | - |
| bridge | Sonnet 5.5 | 1 of 1 | 0 | 1 | $0.160 | 107 | - (the plank posts and oak stairs dropped, torches added) |
| change | Fable 5.2 | 3 of 3 | 3 | 0 | $0.139 | 30 | 3 of 3 |
| change | **Opus 5.5** | 3 of 3 | 3 | 0 | $0.058 | 22 | 3 of 3 |
| change | Sonnet 5.5 | 3 of 3 | 1 | 2 | $0.048 | 27 | 3 of 3 |
| change | Haiku 5.5 | 3 of 3 | 1 | 2 | $0.005 | 44 | 3 of 3 (a torch for the lantern asked) |
| repair | Fable 5.2 | 3 of 3 | 3 | 0 | $0.085 | 16 | 3 of 3 |
| repair | Opus 5.5 | 3 of 3 | 3 | 0 | $0.039 | 13 | 3 of 3 |
| repair | **Sonnet 5.5** | 3 of 3 | 3 | 0 | $0.028 | 17 | 3 of 3 |

The defaults are in bold. `draw` stays on Fable 5.2 for the look, by the owner's word: these checks measure whether a
design builds and is reached on small scenes, not how good it looks, and Opus and Fable draw much better buildings
than the cheaper models. Every other job has the cheapest model that kept every case, as good as Fable's: on `fit` Sonnet's site work was
within 9 cells of Fable's each time (dug 70 for 66, 102 for 104, 38 for 38, 417 for 426; site blocks 0 to 3 for 3 to
5), every door reached. Haiku 5.5 kept every case at a fortieth of the cost but did not do what was asked in three of
ten (a porch described and not built, a torch for the lantern asked, a 7 x 7 room called 9 x 9): not a default, there
to choose. Sonnet on `change` needed repair rounds in two of three at about Opus's cost, and on `bridge` a repair round,
more than Opus's cost, and it dropped the segment's plank posts and oak stairs and added torches nobody asked for. Not measured: Haiku on `bridge` and `repair`; more than one run
of each; designs bigger than the presets. 53 runs (62 real calls), $3.03 in all.

### How large a design gets

Track B33 asked for castles on the recorded flat site (the large site: 48 x 48, 32 up), with the bot's defaults (the
model, effort high, `design.maxTokens` 64 000 for the thinking and the answer together, `design.timeoutMs` 600 000):

| Request | Outcome | Output tokens (thinking) | Answer | Cost | Time |
|---|---|---|---|---|---|
| "a big beautiful castle" | done in one round: its own castle 25 x 11 x 25 (four corner towers, curtain walls with wall-walks, a gatehouse, a two-storey keep), 1 680 blocks + 15 of site work, 134 dug | 42 489 (39 088) | 7 619 characters | $1.71 | 416 s |
| "a big beautiful castle that fills the whole site, about 46 x 46, ... corner towers up to 30 high, ... a tall keep" | cut (`max_tokens`): no design | 64 000 (58 018) | 21 824 characters written: 11 of its 29 layers of a 46 x 45 castle | $2.57 | 600 s |

So `!design` holds a castle of a quarter of the site at its defaults, and one that fills the site breaks at the
answer's token limit, with the call's time limit reached in the same second: the thinking took 58 000 of the 64 000
tokens, and the layers of a castle 46 x 45 and 29 high are about 57 000 characters (some 17 000 tokens) at the rate
the answer came. Such a call would need about 80 000 tokens and 750 s: `design.maxTokens` (up to 128 000) and
`design.timeoutMs` (up to 1 800 000) in config.json allow it, at about $3.30 a call, untried. The answer format itself
fits it (a row at most 48 characters, at most 32 layers, at most 20 000 blocks); a repair round would send the whole
answer back and cost as much again.

Since decision 0170 addendum 5 a large design is a program of shapes on a site read as a summary (the hills of
design-scenes.ts `hillsWorld`: hills, a lake, trees, a hut; the owner's words; real calls through `!design`, 2026-12-10):

| Request | Effort | Answer | Rounds | Output tokens | Cost | Time |
|---|---|---|---|---|---|---|
| "a big beautiful stone castle with four towers, a keep, curtain walls and a gatehouse" (192 site) | high | cut (`max_tokens`): all 64 000 tokens thinking, no design | 1 | 64 000 | $2.78 | 695 s |
| the same | medium | a castle 37 x 27 x 37 on the plateau by the lake: 7 693 blocks + 246 of site work, 3 640 dug | 2 (Sonnet's repair 21 s) | 24 474 + 3 721 | $1.30 | 291 s |
| the same | medium | 45 x 34 x 45: 13 574 blocks + 603, 4 393 dug, 110 lights (a level's grass top refused: since then dirt) | 3 | 20 087 + 3 843 + 3 730 | $1.21 | 266 s |
| the same, with the prompt's "at least 80 across" | medium | 83 x 31 x 47, 69 shapes: 18 456 blocks + 5 666 (a levelled courtyard, the walls footed down the slope), 4 232 dug, 78 lights | 1 | 26 105 | $1.27 | 293 s |
| `!design change` of the 45 castle: "make the four towers 6 blocks taller and add a small chapel with a door and windows in the courtyard" | high (Opus 5.5) | 2 657 blocks added, 968 removed, 746 changed | 1 | 5 731 | $0.24 | 47 s |
| "a walled town with houses along its streets, a market square, a church and two gates" (256 site) | medium | a T-shaped town 122 x 27 x 46, 116 shapes: 15 houses, a square with a well and stalls, a church with a spire, six towers, two gates; 21 255 blocks + 3 572, 11 166 dug, 15 doors | 1 | 32 460 | $1.42 | 357 s |
| "a huge gothic cathedral with two west towers, a spire over the crossing, flying buttresses and a rose window" (256 site) | medium | 92 x 55 x 45: 36 547 blocks + 2 648, 17 785 dug. Its first round's only fault: 66 dark floor cells; Sonnet's two repair rounds then stood 12 torches on nothing and it failed ($1.64, 429 s). Replayed with the bot's own torches ("Rounds"): kept after round 1 with 14 | 1 | 31 568 | $1.39 | 351 s |
| "a harbour on the lake with stone quays, two wooden piers, a warehouse, a harbour master's house and a lighthouse" (256 site) | medium | 40 x 29 x 25 on the lake's east shore: a levelled quay, two piers, a warehouse, a house, a lighthouse; 2 271 blocks, 4 135 dug (round 1 had a bed: none to be had) | 2 | 14 073 + 2 682 | $0.88 | 166 s |
| "a stone chapel about 11 x 15 of cobblestone, stone bricks and spruce only, with a small bell tower, a door facing me, windows and light inside" (flat, 32 site) | high | 13 x 24 x 17, 920 blocks + 18, 170 dug | 1 | 19 779 | $0.80 | 207 s |

The time is the model's: the bot's own work on the 83 castle takes under a second (parse 6 ms, expand 21, place with
the level and footing 45, the checks 246 with lit 45 and the door walk 31, the view 335 and its packing 10), on the
hand castle of the tests (`castle_hills`, 155 x 64 x 155, 94 951 blocks + 81 953, 45 009 dug) 2.3 s (place 310 ms,
checks 1 434, view 483). The answer is 5 000 to 8 000 characters however large the castle: a castle 83 across costs
what a house of 600 blocks does. What holds: the 256 x 128 x 256 bounds, 262 144 cells each for the structure, the
site work and the digs, `maxTokens` 64 000 at medium effort (20 000 to 33 000 used), `timeoutMs` 600 000 (at most
360 s used). The model keeps to the size the prompt asks for: asked only for "a big castle" it drew 37 and 45 across
on a 192 site; the prompt's line "a big castle ... at least 80 across" gave 83.

On a test server (`bot/test/e2e/build-design.test.ts`, a flat peaceful world with the truth pack): the recorded answers
through `!design at` (the test's own fetch, no call), built by the real builder with `!build design <name>` or
`!build preset <name> x y z`, then every cell read back against the design (block names; a door's upper half too):

| Case | Built | Read back |
|---|---|---|
| the flat-ground recording (its own cottage) | 68 dug, 5 of site work, 255 blocks in 3.6 min; two ridge slabs with no stand in reach went in with one `!build resume` | 261 of 261 |
| the underground_house preset dug into a stone hill, its stairway from the door up | 374 cells dug in 3 rounds (156, 216, 2), then 206 blocks in 48 s; 6.4 min (before its redraw: 438 dug, 266 blocks, 7.3 min) | 374 of 374 |
| the bridge_segment preset in 3 copies across a 9-wide gap, turned 270 | 9 dug, 63 blocks; 30 s | 63 of 63 |
| each level preset by `!build preset` (as redrawn, decision 0170 addendum 5) | animal_pen 106 s, farm_shed 63 s, starter_house 192 s (32 scaffolds), large_house 496 s (40 scaffolds; 6 cells of its roof went in with one `!build resume`, 24 s), watch_tower 392 s (233 scaffolds: its roof overhangs a 5 x 5 shaft), storage_room as before 112 s (before the redraw: starter_house 89 s, large_house 273 s, watch_tower 133 s, farm_shed 49 s, animal_pen 61 s) | every cell |
| the recorded change rounds (decision 0170 addendum): the starter house copied with a porch (v1), a chimney added (v2) and built; the porch removed (v3) and built over v2 | v2: 66 dug, 3 of site work, 245 blocks in 133 s; v3: the porch's 33 blocks dug in 39 s, then `done, its 197 blocks there already, 1 wooden_door in other states (left)` (the door the bot walked through, left open) | v2 249 of 249; v3 237 of 237 with the porch's cells air |
| decision 0170 addendum 2: `!design bridge` (no call) across a gap 20 wide to a bank 3 higher, 24 along, rising 3 by 3 steps | over water 2 deep: no pillar, 126 blocks in 26 s; over a dry gap 3 deep with a ramp out: 4 pillars first (14 blocks), then 126 blocks, 65 s; each walked end to end by `!goto` in 5 to 6 s, never down in the gap | 126 of 126; 140 of 140 |
| one real call for "a small house on this slope" (a grass slope; the call through a relay on the machine with the key) | it picked starter_house turned 180 (its door south), with a cobblestone footing on the low side, a stair doorstep and a gravel path: 12 of site work, 23 dug ($0.08 to $0.19 in three calls, 20 to 29 s); placed by commands | 205 of 205 |
| decision 0170 addendum 5: a real call's castle on the flat site (48 x 18 x 48, 9 221 blocks, 483 dug) by `!build design <name> instant` (decision 0157 addendum "instant builds") | 2 347 commands (105 of them clones) planned in 21 s, set in 569 s at 240 commands a minute, undone in 34 s | 9 221 of 9 221 |
| a real call's chapel (13 x 24 x 17, 920 blocks + 18 of site work, 170 dug) by the survival builder | 170 dug in 118 s, the site work in 4 s, the chapel in about 20 min (22 min in all, no food carried); the bell tower's tip, a lone stone brick wall 23 up, had no stand in reach, also after `!build resume` | 938 of 939 |

The first build of large_house left its ridge out: a beam of logs along x with nothing at either end (each log is
clicked onto the east or west face of the next one) and the slabs on it. The order check now refuses such a row; the
preset's ridge is planks and farm_shed's beam starts from its corner posts. Placed by commands, a wall torch set before
its wall drops at once: the test sets the blocks that hang on a face after the rest of their part. The animal pen's
gate ended open: the bot walks in and out through it, and the builder's end line names the state it left
(`1 with other states: fence_gate ... (open_bit=0 not 1)`) but does not close it.
