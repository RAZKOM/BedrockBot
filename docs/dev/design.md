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
| one real call for "a small house on this slope" (a grass slope; the call through a relay on the machine with the key) | it picked starter_house turned 180 (its door south), with a cobblestone footing on the low side, a stair doorstep and a gravel path: 12 of site work, 23 dug ($0.08 to $0.19 in three calls, 20 to 29 s); placed by commands | 205 of 205 |

The first build of large_house left its ridge out: a beam of logs along x with nothing at either end (each log is
clicked onto the east or west face of the next one) and the slabs on it. The order check now refuses such a row; the
preset's ridge is planks and farm_shed's beam starts from its corner posts. Placed by commands, a wall torch set before
its wall drops at once: the test sets the blocks that hang on a face after the rest of their part. The animal pen's
gate ended open: the bot walks in and out through it, and the builder's end line names the state it left
(`1 with other states: fence_gate ... (open_bit=0 not 1)`) but does not close it.
