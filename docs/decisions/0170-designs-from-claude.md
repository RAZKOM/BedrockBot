# 0170: Designs from Claude: `!design`, the two-part design and the presets

Date: 2026-12-09. Status: accepted. It adds to [0020](0020-natural-language-front-end.md) (the Claude API transport:
the same key, the same error lines, Node's fetch, no SDK) and to [0033](0033-builder.md) (the builder builds a design
like any structure file). One new config block (`design`), no new setting, no new dependency. Details are in
[../build.md](../build.md) "Design" and "Presets" and [../dev/design.md](../dev/design.md).

## Context

The owner asks for things the builder can build but nobody has drawn: "a nice house", "an underground house", "a bridge
across this gap using only the block types in your inventory". A model can draw them, but its answer is only useful when
it fits the real terrain, uses blocks the bot can get, and is something the builder can place in order. A wrong answer
must never reach the world, and every call costs the owner money.

A house is the same house on any flat place; what changes from place to place is the work round it: a slope levelled or
filled, a foundation down to the ground, trees in the way, a stairway down to a door dug into a hill, a path. Drawing the
whole house again for each place costs a long answer every time, and a house drawn once, checked and built once is
better than one drawn fresh.

The builder reads structure files: the JSON layer format (`formats/layers.ts`) lists what each cell holds and skips
air. A dig-out (a cellar, a tunnel, a door into a hill) is cells that must become air, which the layer format cannot say:
a `.` or a space is "leave the world as it is", not "dig".

## Decision

1. **The model designs, the bot checks, the owner builds.** `!design <words>` reads the site round the owner (or a
   waypoint, a cell), sends it with the materials, the rules and the presets to Claude (`claude-fable-5-2`, effort
   `high`, streamed, the server's fallback on), and checks the answer: it parses, its block ids and states are the
   game's, the builder can place every block (each block clicked onto a face its states name has a block at that face
   before it), every cell lies in the site, no cell is a block a player built, nothing floats, nothing falls, nothing is built or dug in water or lava, a dig-out never touches water or lava and has a way
   in from the open air, and the bill fits what the bot can get (or, with "only what you carry", what it carries). A
   failed check goes back to the model with its errors, at most twice. The answer is data: only the checked design is
   saved, and nothing is built until the owner types `!build design <name>`.
2. **A design is two parts: the structure and the site work.** The structure is a preset by name (with a count of
   copies for one that repeats) or a structure of its own (layers, legend, `clear` boxes), drawn in its own frame and
   turned by the answer's rotation. The site work fits it into the world, in the site's frame and never turned: `dig`
   boxes (cells made air: a slope cut back, a stairway, trees and boulders in the way), `fill` boxes (a block put in the
   free cells only: a foundation down to the ground, a filled dip, a path) and `set` boxes (every cell made the block, a
   natural block dug first: a path through grass, a retaining wall in a cut slope). The model picks the closest preset
   when one fits (a short answer: only the site work is new) and writes the site work for the real terrain either way.
   The two parts are kept apart in the saved design, the bill counts both, the site work never lies in the structure's
   own cells and never touches a block a player built (a `fill` leaves every block standing, a `set` on one is an
   error).
3. **The dig-out is a field of its own, `clear`: boxes of cells in the structure's frame.** Not a legend kind: a legend
   character that means "dig" would change what an existing layer file means to `!build file` (which would read it as a
   block named `air` and refuse or skip it), and the layer format would no longer be "the blocks, air skipped". Boxes are
   short for the model to write (a room is one box) and turn with the layers. The saved file keeps the world cells to
   dig (`digs`: both parts' dug cells and the natural blocks in the cells either part builds), so the dig-out is fixed
   when the design is made and a resume digs the same cells.
4. **The design file is a JSON layer file with more fields.** `<config dir>/build/designs/<name>.json` (format
   `bedrockbot-design`, version 2) holds the structure's padded layers and legend (a preset's copied in, so a later
   change to the preset changes no saved design; `!build file <name>` and the bill read it like any layer file), its
   place (`at`, `rotation`), `digs`, the site work's blocks by kind (`site`), the preset it came from, the request, the
   model and its cost. `!build design <name>` runs three parts, each a job like any build (its order, scaffold, fetch,
   resume and end check): the dug cells (a clear of those cells only), then the site work's blocks still free, then the
   structure as a file build at `at` with `rotation`. The next part starts when the last one ended done; a dig or site part that
   ends with cells left goes round again while each round gets more (a dig-out brings its deeper cells in reach), and
   one that gets no more says so: the next `!build design <name>` starts from what is left. A structure file of the
   same name in a build folder found first is refused, not built in its place.
5. **The presets are product data that ship with the bot.** `bot/data/presets/<name>.json` (format
   `bedrockbot-preset`, version 1): a header (name, about, the ground it needs: `level`, `buried` or `span`, size, the
   door's cell and the way out, the repeat step of one that repeats, the bill) and the layers, legend and `clear` boxes.
   They are part of the program, like the block and recipe data it reads, not plans or notes: a test keeps each header
   true to its layers and each preset passing the design checks on a site of its ground. The build folders find them
   last (a file of the same name in the owner's folders wins for `!build file`); `!build files` leaves them out and
   `!design presets` lists them. `!build preset <name> [x y z] [rotation]` builds a `level` or `span` preset with its
   own dig-out; a `buried` one needs a way down for its place, which only `!design` writes. Each preset was drawn by
   the model on a recorded site, checked by the same checks and built once on a test server; one is added the same way.
6. **The money is guarded.** One design at a time; the month's spend is counted from every call's usage (a refused, cut
   or failed answer costs too) in `design-spend.json` beside the designs, against `design.monthlyUsd` (default 40);
   past it `!design` is refused until the month turns. Asking for a design is the owner's alone; `!design list`,
   `cost` and `presets` are a member's to read, and `!build design` and `!build preset` a member's to build (building
   costs nothing). The prices are one table in code with the model ids.
7. **The call keeps playing.** The call runs beside whatever the bot does (no process holds the body); `!design` says
   `designing ...` at once and the design comes in a later line.

## Consequences

- A design is checked against the world as it was read; a block placed in the site afterwards is found when the build
  runs (a cell a player built since is left as it is, a dig cell holding the design's own block is not dug again).
- The model sees the site as text: a 48 x 48 slice at most, 32 tall or deep. Larger designs and sites that span
  unloaded chunks are out of reach of one `!design`.
- A preset is the same for every place; a place it does not suit gets a structure of its own (a longer, dearer answer).
- The checks cannot judge taste: a design that passes is buildable, not necessarily good.

## Addendum (2026-12-10): versions, the change call, a preset copied (Track DG2)

The owner asked to see the designs in the panel, in 3D, and to change one by saying what to add, remove or change,
going back to an earlier one when a change is worse. The panel's half is [0061](0061-panel-push-and-modules.md)'s
addendum and [../panel.md](../panel.md) "Designs"; how it works: [../dev/design.md](../dev/design.md) "Versions".

1. **A design has versions.** `build/designs/<name>.json` stays the current version (what `!build design`,
   `!build file` and DG1's readers read); `build/designs/versions/<name>/v<n>.json` holds every version with what was
   asked for it (`change`), the version it came from (`from`), the answer it was placed from (`answer`), its bill
   (`need`) and the site it was checked against (`slice`). A design made before versions is version 1, copied into the
   folder the first time it changes. `!design versions <name>` lists them (a member's to read), `!design use <name> v<n>`
   makes one current (the owner's), `!design forget` forgets them all. The versions folder is no build folder: the file
   lists never read it.
2. **The site is kept with the design.** The slice the checks read is kept beside the versions
   (`versions/<name>/site-<ref>.json`, one per site, its reference a hash of its text), column by column as runs of
   (kind, count) with the flags the checks read (free, water, lava, solid, built by a player, falls): 18 to 32 KB for
   the scenes' slices of 18 000 to 45 000 cells, read back cell for cell as it was read. A change is checked against
   it: the place may be far from the bot (its chunks not loaded), and once the design is built its blocks would read as
   a player's and fail "no cell is a block a player built". A design made before versions has none: its first change
   reads the site round it again, its own blocks there read as air.
3. **A change is one call that answers the whole design.** `!design change <name> <words>` sends the site as it was
   read, the materials now, the current version in the answer's own schema (its kept answer; a preset's name and
   copies; one written back from the file for a design made before versions) and the words, with the same system block
   (cached), checks and at most two repair rounds as `!design`. The answer is the whole changed design, not a list of
   edits: an edit format would be a second schema with its own checks, while the whole design is an answer the model
   already writes well, and costs about the same (the change rounds measured: $0.12 to $0.19 against $0.29 for the
   first design they changed). The reply says what changed (blocks added, removed and changed, cells more or fewer
   dug) and how to go back. A change that fails its checks keeps the current version; every call counts against
   `design.monthlyUsd` and says its cost.
4. **`!design from <preset> [at <place>] [<words>]`** sends a preset's structure written out as layers, legend and
   `clear` boxes and asks for it changed by the words, as a design of its own (`basedOn` names the preset). The preset
   that ships never changes.
5. **The current version is what is built, over any other.** `!build design <name>` builds the current version. A
   cell another version builds that this one leaves empty or fills with another block is dug first, only when the world
   holds that version's block there (a block a player put there since stays). A cell that was not free (or liquid) in
   that version's kept site is dug only where this version puts another block: a floor set into the grass where this
   one wants nothing stays as it is (a hole is no more the grass than the floor is). The undo cells ride with the design
   to the builder's dig part, before its own dug cells (a cell both dig holds a version's block, not a player's),
   highest first. A structure with every block there already after the dig (a version that only took blocks away) is
   no build: `build design <name>: done, its N blocks there already`.

Rejected: an edit format (above); keeping the latest version only (the owner asked to go back); reading the site again
for every change (the reasons in 2); a change as a new design of another name (the owner thinks of one house in
versions, and the build of a version over another needs to know which cells were the design's own).

Measured (2026-12-10, real calls on the recorded scenes, all checked on their first round): the starter house copied
with a covered porch, $0.29 in 53 s; "add a chimney", $0.13 in 28 s (6 blocks added, 1 changed); "remove the porch",
$0.12 in 23 s (45 blocks removed, 12 fewer cells dug); "add a flower bed of poppies along the front wall" typed on the
panel, $0.19 in 25 s (12 blocks added; it said the bot cannot get poppies and left the bed ready for them); "add a small
oak bench beside the door" typed on the panel, $0.22 in 32 s (2 blocks added; the screen opened the new version by
itself); the large house copied onto the stone-house scene, asked "on this hillside" (the model read the site as
level and said so), $0.12 in 22 s. Six calls, $1.07 in all. On a test server (bds-build), the recorded rounds: v2 (the
porch and the chimney) built and read back 249 of 249 cells, then v3 built over it: the porch's 33 blocks dug in 39 s,
the structure there already (`build design <name>: done`), 237 of 237 cells read back with the porch's cells air.

## Addendum 2 (2026-12-10): a bridge between two points (Track DG3)

The owner asked for `!design bridge <a> to <b>`: a bridge of the span segment between two points, on any ground, built
by the builder like any design. Rules for the owner: [../build.md](../build.md) "Bridges"; how it works:
[../dev/design.md](../dev/design.md) "A bridge".

1. **The bot draws a plain bridge itself, with no call.** Copies of a span segment along the line, its rise as an even
   slope by stairs of the deck's family (a slab, else a full block, when it has none), pillars down to the ground,
   arches or none, and a landing at each end, are rules, not taste: the bot computes them and the reply says `no call`
   and `cost $0 (no call)`. Words beyond the supports ("with lanterns on the posts") go to one call that gets the plan,
   the segment and the strip and answers the whole bridge, with `!design`'s checks, repair rounds and budget.
2. **Cardinal lines, or one turn.** The points share an x or a z (one run), or the route is two runs and a square at
   the corner, the longer run first. A turn needs a segment whose walk is in its middle; else the reply says the points
   must share an x or a z. A rise steeper than one up a block is refused, not stretched.
3. **A strip, not a square.** A bridge may be 256 long, far over a design's 48-block site: the ground is read 16 to
   each side of the line (with the landings), kept with the design as the column runs of a site and a mask of the
   columns in it. The checks' "outside the slice" means outside the strip.
4. **It must walk.** Every bridge, drawn or answered (and every change of one), is walked from end to end on the
   design's floor blocks (and the solid ground near the line) with 2 free cells over each, steps of 1 up or down; one
   that does not walk is refused, and an answer gets its repair rounds with where the walk stops. Where the deck meets
   solid ground (a bank, an end) the ground is the deck: nothing is dug there first, which the builder could not reach
   before the deck is built.
5. **Refused, with what to do:** points more than 256 apart, a deck or head room through a block a player built, a
   deck in water or lava, and a part of the line not loaded (`take me near that part first (!goto x y z)`). No pillar
   stands in water or lava (the builder does not build in liquids), deeper than 24, or in a pit the bot could not walk
   out of (it builds a pillar from its foot, before the deck: measured on a test server, a dry gap 3 deep with no way
   out left it stuck down there): the reply says so.

Rejected: any heading (a diagonal deck of blocks is a staircase of corners no segment repeats along); a call for every
bridge (the plain case is geometry, and a call costs money and a minute); a bigger square site (a 256-long bridge
would read 65 536 columns, most of them nowhere near it).

Measured (2026-12-10): two real calls through the plan, both checked and walked on their first round: "with lanterns
on the posts every 8 blocks" on the recorded gap, $0.26 in 41 s (142 blocks + 54 of site work); a turned bridge with
"arches under it and a lantern on each corner post", $0.59 in 136 s (67 long, 370 blocks + 104 of site work, 285 cells
dug); $0.85 in all. On a test server (bds-build), `!design bridge` with no call across a gap 20 wide to a bank 3 higher (24 blocks
along, 7 copies, a rise of 3 by 3 steps), built by `!build design` and walked by `!goto`: over water 2 deep, no pillar,
126 blocks in 26 s, 126 of 126 read back, walked end to end in 6 s with the feet never under the near bank's level;
over a dry gap 3 deep with a ramp out of it, 4 pillars (14 blocks of site work) and the deck, 140 blocks in 65 s, 140
of 140 read back, walked in 5 s the same way. Before the pit rule the same dry gap with no way out left the bot
stuck at its floor with the top layer's 14 blocks unbuilt.

## Addendum 3 (2026-12-10): a model per job (Track DG4)

Every design call went to one model (Fable 5.2), whatever it did. Placing a preset or adding a chimney is a smaller
task than drawing a house from words, and Fable is the dearest model.

1. **Five jobs, a model each.** `draw` (a new design), `fit` (`!design from <preset>`), `bridge` (the words on a drawn
   bridge), `change` (`!design change`) and `repair` (a round after the checks refused an answer, whatever the first
   round's job). Config: `design.models.<job>`, else `design.model`, else the job's measured default. Allowed:
   Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5; the config refuses any other id.
2. **The request by model.** Fable 5.2 is sent no `thinking` field (it thinks always); the others
   `thinking: { type: "adaptive" }`. Haiku 5.5 has no server-side fallback, so its requests carry neither `fallbacks`
   nor the beta header. A repair round on another model reads the same conversation (the answer as text and the
   errors); only the cache is lost.
3. **Prices for every model.** `PRICES` holds every allowed model and the fallback's targets (Opus 5, Opus 4.8,
   Sonnet 5), with Haiku 5.5's long-prompt prices over 100 000 prompt tokens. A call is charged to the model that
   answered (a fallback's model when one did), and the spend file keeps each month by model.
4. **Said.** The reply's cost names the model (`cost $0.02 by Sonnet 5.5`), and `!design cost` gives the month by
   model.
5. **The defaults, by measurement** (dev/design.md "Measured", "A model per job": 62 real calls in 53 runs on the recorded
   sites and fixtures, $3.03), but for `draw`. `draw` stays on Fable 5.2, by the owner's word: the checks measure
   whether a design builds on small scenes, not how good it looks, and Fable and Opus draw much better buildings. Every
   other job gets the cheapest model whose answers passed the checks and were as good as Fable's (the site work too,
   and the door reached): `fit` Sonnet 5.5, `bridge` Opus 5.5, `change` Opus 5.5, `repair` Sonnet 5.5. On those
   cases a job's cost fell from $0.05 to $0.18 on Fable to $0.01 to $0.10.

Rejected: Haiku 5.5 as a default. It kept every case at a fortieth of Fable's cost but did not do what was asked in
three of ten: a porch described and not built, a torch where a lantern was asked, a 7 x 7 room called 9 x 9. Sonnet
for `change` and `bridge`: it needed repair rounds where Opus needed none, at about Opus's cost or more, and it changed
the bridge segment's blocks. One model chosen by the size of the words: the job is known before the call, the words'
size is not a measure of the task. Sonnet for `draw`: its three drawings passed the checks in one round each at a
sixth of Fable's cost, but the checks do not judge how a building looks, and the owner wants the better drawing. A design bigger than the presets (the next track) may change this: measure
again then.

## Addendum 4 (2026-12-10): a bill a person can read, swapping block kinds, and a design build that fetches (Track DG6)

The owner, after `!design` drew a pagoda, read `13x25x13 at 720 100 -275, 1448 blocks + 123 of site work, 41 cells
dug; has 0 of 20 kinds; from home 437 cobblestone, ...; to get 248 cobbled_deepslate_stairs; ...` and asked what it
meant: what is missing, and could it use other kinds it has stored. Then: the chat should say little, the web UI the
rest. And a real fault: `!build design cherry_blossom_pagoda_keep` dug its site, then its site part was refused (`add
fetch to get, craft and smelt them first`) though the materials were at home, and the refusal was said at the verbose
level, so the bot stood idle with no line the owner saw. Rules for the owner: [../build.md](../build.md) "The bill and
swapping block kinds"; the screen: [../panel.md](../panel.md) "Designs"; how it works: [../dev/design.md](../dev/design.md)
"The reply, the bill and swaps".

1. **Two short lines in the chat, the rest in the panel.** A design's reply is its name and what it is (or what
   changed, or what was swapped), then the size in words, the one materials fact that matters (`all materials at
   home`, `missing 248 cobbled deepslate stairs (I can get them)`), the cost and `details and materials in the panel
   (Designs)`, with the build command and a change's way back while the line holds them. For the pagoda: `13 wide, 25
   tall, 13 deep: 1 448 blocks + 123 for the ground work; missing 248 cobbled deepslate stairs (I can get them); this
   design cost $2.16 by Fable 5.2; details and materials in the panel (Designs)` (203 bytes; its build command, 52
   more, no longer fits once the cost names the model, addendum 3; a shorter name keeps it). A count is said with its
   noun's plural where the noun counts one by one (`11 cobblestone slabs`, `5 glass panes`), as it is for a stuff or
   a plural name (`8 cobblestone`, `72 oak stairs`). `!design bill <name>` stays for a player without the panel: the missing kinds first, each with how
   it is got, then how many kinds are at home or carried.
2. **One bill.** The builder's own `billOf` over the cells left to build is the only count: `!build materials design`,
   `!design bill`, the reply's fact and the panel's table read the same rows (need, carried, at home, missing, how).
   The minutes are given only where the pace is known (mining stone-like blocks, smelting); a total with a kind of
   unknown pace has none rather than a guess.
3. **A swap is a version, with no call.** `!design swap <name> <block> with <block> [only structure|site]` and
   `!design swap <name> stored` rewrite the current version's answer (a material's full block takes its building
   shapes with it; a shape swaps that kind; the states the new kind has are kept), place it at the kept site and run
   every check before it is saved as the next version; `!design use` goes back. `stored` takes, for each missing kind,
   the stored kind of the same shape that holds the count, closest in name; a full block only for one sharing a word of
   its name (a lantern is no swap for cobblestone).
4. **A design build fetches by itself.** `!build design` and `!build preset` always carry `fetch`: the owner asked for
   the build, and the build getting what it needs from home (and making or gathering the rest) is what it means. A
   refusal of a build (`BUILD_REFUSED`: quiet, a reply) is said where the player sees it, also when the part was
   dispatched by the chain, its whole text kept for the panel's build card.

Rejected: a longer chat reply with the whole bill (the owner reads the panel); a swap through a model call (a kind for a
kind is a rule, and a call costs money and a minute); swapping a full block for any stored full block (by
count alone cobblestone would go for lanterns); a `fetch` the owner must remember (the fault above).

Measured (2026-12-10, a test server, bds-build): a house designed with every kind given, then the oak stairs taken
away and 100 spruce stairs stored instead: `!design bill` said `missing 72 oak stairs (craft from 108 oak planks), 8
cobblestone (I would mine them: under a minute)`; `!design swap <name> stored` made version 2 with 72 spruce stairs
for the oak ones in 1 s, no call (no stored kind holds the cobblestone, said); `!build design` with no `fetch` got the
cobblestone and built it (68 dug, 255 blocks and the site work, 181 s with a resume for 2 skipped cells), 261 of 261
cells read back as designed.

## Addendum 5 (2026-12-10): large designs: a program of shapes, a site's summary, the ground levelled, rooms lit (Track DG5)

The owner asked for `!design a big beautiful stone castle with four towers, a keep, curtain walls and a gatehouse`
"much bigger than 48 x 48": castles, walled towns, cathedrals, harbours, up to a 256 x 256 footprint and 128 high,
checked and buildable by the survival builder and by an instant build, seen in the panel's 3D view and changed by
`!design change`. Drawn cell by cell, such a design cannot be written: a castle 46 x 45 and 29 high was cut at the
answer's limit with 11 of its 29 layers written ("How large a design gets"). Rules for the owner:
[../build.md](../build.md) "Two parts: the structure and the site work"; how it works:
[../dev/design.md](../dev/design.md) "The site", "The answer", "Shapes", "The checks", "Files", "The 3D view".

1. **A structure may be a program of shapes** (`program.ts`): boxes (solid, hollow, walls, frame), cylinders, cones,
   pyramids, domes, roofs of stairs, arches, lines, staircases and single cells, parts drawn once and placed with a
   turn or a flip, repeats, rings of copies and mirror images, a mix of kinds per cell. The bot expands it into the
   cells every check, the file, the builder and the view read; the answer keeps the program, so a change changes the
   program. Bounded before it runs: 1 500 shapes, 64 parts 4 deep, 40 million cell writes.
2. **A large site is a summary** (over 64 across): the mean ground, how uneven it is and what covers it in blocks of
   columns, at most 64 a side, the player's blocks listed. A 256 site on hills is 28 209 characters (268 296 cell by
   cell). The answer meets the ground cell by cell itself: `level` (an area's ground made level at a height: dug over
   it, filled under it with dirt) and `footing` (the free cells under the structure filled down to the ground), read
   off the site when the answer is placed, so a summary's roughness never reaches the world. A large site more than a
   fifth not loaded is refused before the call, with the part to go to.
3. **The site's size follows the words.** A castle, a cathedral, a palace: 128 across, 192 when big, 256 when huge; a
   town, a village, a harbour: 256; a size named: that size and 16 more; at most 256 across and 128 up. A structure,
   its site work and its dug cells are each at most 262 144 (the builder's most for one build).
4. **Inside, once it stands** (`inside.ts`): two checks on the world as the design leaves it. No floor under a roof
   (a room, an attic, a spire's hollow) is dark enough for a mob to spawn, the design's lights falling by one a cell
   as the game's block light; and when the structure has a door, the owner walks to one from where they stood. When
   dark floors are all that is wrong with an answer drawn as a program, the bot stands torches on them itself (10
   apart along a floor, pass after pass, one more shape in the program, no call) before a repair round: the measured
   cathedral failed after two repair rounds whose torches stood on nothing, and is kept after its first round so.
5. **One call, at medium effort on a large site.** At effort `high` Fable 5.2 spent the whole 64 000 tokens of a
   castle on thinking (695 s, $2.78) and wrote no answer; at `medium` it drew the castle as a program in 266 to 293 s
   and 20 000 to 26 000 tokens, $1.21 to $1.30 with Sonnet's repair rounds after it, and a walled town, a cathedral and
   a harbour the same way (166 to 357 s, $0.88 to $1.42). `design.largeEffort`
   (default `medium`) is the effort of every call whose site is over 64 across; `design.effort` stays `high` for the
   rest.
6. **Large files and views are packed.** A design's long cell lists are kept as boxes and a large one is written
   without indentation (a castle of 95 000 blocks: 817 KB, 5.6 MB before); a view of more than 20 000 cells goes as
   runs over its frame with a character a cell for its kind (that castle: 43 KB gzipped, 548 KB before), and the view
   draws no block closed in on six sides by full blocks (105 634 drawn of 191 349).
7. **The presets are programs too.** Each was drawn again by real calls as a program, twice with its size, door and
   ground fixed (16 calls, $9.90), and the better of each pair by its textured view ships where the survival builder
   built it whole on a test server: six of the eight. The storage room stays as it was (neither new one was built
   whole: the ridge of its gable roof, 7 and 8 up over a room of chests, had no stand in reach, also after `!build
   resume`), and so does the bridge segment (neither new one had its log posts). The six are richer (oak frames,
   plinths, gable roofs with eaves, lit rooms; 144 to 782 blocks where they were 120 to 576), so an instant build of
   one takes more commands (3.7 to 6.3 blocks a command where they were 4.3 to 18.4).

Rejected: two levels of calls (a layout, then a call per component): one call wrote a castle's whole program at
medium effort within the answer's limit, and a layout call would add a call's time and cost and seams between
components the checks would have to find. A higher `maxTokens` for large sites at effort `high` (128 000: some
$5 and 20 minutes a call, untried) where medium answered in four minutes. The site cell by cell to 256 (268 296
characters, about 90 000 tokens a call). A grass top for levelled ground (the bot cannot get grass blocks; grass
grows onto dirt by itself). Raising the instant build's box limit (262 144 cells, decision 0157's): a castle 150
across is over it; that is the instant builder's to change.

## Addendum 6 (2026-12-11): a design call you can follow, and a turn with no call (Track DG7)

Context: the owner asked for a change from the panel and could not tell whether it ran: a design call shows only its
first `designing ...` line, and a castle's first round took 586 s. The first change from the panel never reached the
bot; the second did. Then a change that only turned the castle 180 degrees cost $0.90 and five minutes of calls (Opus
5.5 and a Sonnet repair round) for what the bot can do itself.

1. **The call can be followed.** The call in flight keeps its round's model, its phase (waiting, thinking, writing) and
   the answer's tokens as they stream (`ANSWER_CHARS_PER_TOKEN` 1.4: thinking streams nothing, so the answer is what
   is counted). `!design status` says them in one line (a member may read it); the panel's Designs screen shows them
   as a card with the words asked and the time; a second `!design` says which call runs and for how long.
2. **The owner can cut it.** `!design cancel` (and the card's Cancel) aborts the call: no further round, nothing saved,
   and the least it cost (its input and the answer streamed; a cut call's thinking is billed and not reported) is
   added to the month's spend and said. Rejected: refunding or hiding a cancelled call's spend (it was paid).
3. **An action from the panel says how it went.** What lost the first change (nothing of the first try is in the bot's
   log, so it never reached the command runner): the change box cleared its words before the send and said every
   outcome only in a 5-second toast; the box took 400 characters where the panel's command takes 256 (`POST /api/cmd`
   answers 400 for a longer one and logs nothing; the owner's words are a long sentence); a refusal of the page itself
   (the banner off for a moment) was a toast too; and a send while another design's view loaded went nowhere (or to
   the design still on screen). Now the box takes what fits, sends once with a visible state, keeps its words until the bot took them, and says the
   refusal (the server's, the roles', the bot's) under it in plain words; `page.run` gives a command's answer with
   whether it was taken.
4. **A turn is the bot's own.** `!design turn <name> 90|180|270` makes the next version turned about its footprint's
   middle on its kept site with no call: the structure's rotation and its states, the site work turned with it, its
   level and footings made again on the ground where they now lie. Site work fitted to a slope (a box on ground of
   another height once turned, a terrace) is refused with the change call named. The turned version is checked like
   any. A change whose words ask only for a turn is done so (the owner's words for the castle are one): the castle of
   the recorded hills turns 180 with no call, its one level and its footings made again (unit test). Rejected: asking
   the model for the site work alone after a turn (a call for what is often plain), and turning a bridge (its ends are
   fixed).

## Addendum 7 (2026-12-15): a design built somewhere else, and longer words from the panel (Track BD2)

Context: building a demo world showed two gaps. A saved design could only be built where it was made. Moving it meant a
new call or a hand-made file. And the words of a large design did not fit the panel's command: the panel refused a
`!design` line longer than 256 characters with "command longer than 256 characters".

1. **A design is moved with no call.** `!build design <name> at <x y z | waypoint | here> [0|90|180|270]` saves a copy
   for the new place (`<name>_at_<waypoint>` or `<name>_at_<x>_<z>`, with `movedFrom`: the design, its version, the
   place and the turn). It then builds the copy as any design, instantly too (`instant`) (skills/build/design/move.ts).
   - **Kept:** the structure, its turn plus the angle given about its middle, with the middle of the footprint over
     the x z given. Its lowest layer stands as high above the y given as it stood above the feet it was asked at
     (replaced by addendum 8: the floor sits as deep in the ground there as it sat in the old ground).
   - **Kept:** the surface under each column of the old structure and its old site work (the highest solid cell under
     the structure's lowest block once the old site work was done), moved with it.
   - **Kept:** the blocks the old site work laid on that surface or set above it (paths, steps, walls), turned with it.
   - **Fitted to the new ground:** what stands above the kept surface is dug (never the structure's cells, water,
     lava or a block a player built). The free cells under the surface are filled with dirt, at most `FOOTING_DEPTH`
     (48) deep.
   - **Dropped:** the old site work's other digs and fills.
   - The copy is checked like any version. The same ask again builds the copy already made. Making the copy is the
     owner's, as `!design` is.
   - Rejected: a call to fit the site again. It costs money and minutes for what the old site's shape already says.
   - Rejected: carrying the old digs and fills over as boxes. They are the old ground's, and they leave the new ground
     cut or floating.
   - Rejected: levelling the whole footprint at the base. That digs under a terraced castle's upper walls and leaves
     them floating.
2. **The panel takes longer words.** A `!design` line from the panel or `POST /api/cmd` may be up to 1 160 characters
   (`DESIGN_WORDS_MAX` 1 000 characters of words and room for the head). Every other command keeps 256.
   - A line from the game's chat is refused when it reaches 256 characters, because the game cuts a longer line and
     its words would not all be there. The refusal says how many characters of words fit after the head, and that the
     panel takes 1 000.
   - Rejected: raising the limit for every command. Nothing else needs it, and a long line is mostly a paste by
     mistake.

## Addendum 8 (2026-12-20): a moved design sits on the ground there (Track RF56)

Context: on the Realm a starter house drawn on a hillside's low ground was moved to a flat meadow. It was asked from a
step 5 high beside it, and addendum 7 kept its lowest layer 5 under that y: the copy sank 5 into the meadow, its dig
out made a pit of 262 cells and a trench, took 352 s, and the bot ended shut in at the bottom. The reply said nothing
of it. The same dig out felled a tree's crown beside the house from pillars 6 high.

1. **The depth comes from the old ground, the height from the new one** (skills/build/design/move.ts `seatDepth`,
   `groundUnder`). How deep each column of the structure's floor (its bottom layer) went into the ground it was drawn
   on is read from the kept site slice; the structure keeps the lower quartile of those depths (a house set into a
   slope sits on its low side, a foundation or a cellar keeps its depth). The floor goes that deep under the ground at
   the new place: the middle height of the ground under the moved floor's columns, read near the y given. A design
   with no slice read keeps the rule of addendum 7.
   - Rejected: the deepest or the mean depth. A slope's cut is the old hill's, not the house's: the starter house's
     east wall stood 5 under the step, 19 of its 49 columns on the ground.
   - Rejected: the y given as the floor. A waypoint's or `here`'s y is the feet there, which says little of the ground
     under a footprint 7 wide; read the ground.
2. **A tree's crown is not the footprint's ground** (`refitSite`, `TREE_HEAD` 2). In each column only a tree's blocks up
   to 2 over the kept surface are dug, and a trunk going up from there; a crown hanging over from a tree outside stays.
3. **The reply says how it sits** (`sunkText`): `on the ground`, `sunk 3 into the ground`, `sunk up to 4 into the
   ground`.
