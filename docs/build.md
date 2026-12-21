# `!build`: the builder (wave 9, Track AL)

The bot builds simple structures legitimately, from its own inventory, with the same clicks a player
makes: fill / clear / replace a box, walls, floors, pillars and structure files (`.mcstructure`, a
hand-written JSON layer format, and since Track B2 the Java files people share: Sponge `.schem`, MCEdit
`.schematic`, Litematica `.litematic`, vanilla `.nbt`). Decision records:
[decisions/0033-builder.md](decisions/0033-builder.md), [decisions/0124-block-states.md](decisions/0124-block-states.md)
(block states: orientation, two-cell blocks, attached blocks), [decisions/0125-java-files-and-bill.md](decisions/0125-java-files-and-bill.md)
(Java files, the bill of materials, a fetch that crafts and smelts), [decisions/0128-builder-at-full-size.md](decisions/0128-builder-at-full-size.md)
(large builds in sections, tall builds, resume, speed: "Large builds (Track B3)"), [decisions/0129-builds-from-shulker-boxes.md](decisions/0129-builds-from-shulker-boxes.md)
(a large build fed from shulker boxes: "Shulker boxes (Track B4)"), [decisions/0132-map-art-builds.md](decisions/0132-map-art-builds.md)
(map art on the map grid, sparse files, tiled sections: "Map art"), [decisions/0136-upper-floor-with-a-real-kit.md](decisions/0136-upper-floor-with-a-real-kit.md)
(one load rule for the carried boxes, cells that wait, a stand on a carpet, blocks nothing holds refused: "The upper floor
with a real kit (Track B11)"), [decisions/0140-every-block-of-a-file.md](decisions/0140-every-block-of-a-file.md)
(the sneak key, water from buckets, vines, coral fans, banners, the cells no column reaches: "Every block of a file
(Track B14)"). Placing and digging themselves are
the PlaceSkill and the Digger ([interaction.md](interaction.md), [digging.md](digging.md)).

## Files

| Path | What |
|---|---|
| `bot/src/skills/build/types.ts` | `BuildBlock`, `BuildSpec`, block name helpers, `MAX_BUILD_CELLS` (262 144 since Track B3), `SECTION_CELLS` (4096) |
| `bot/src/skills/build/states.ts` | Track B1: block states (`placementOf`: the click each block needs, what is verified, the refusals; `chooseClick`; `doorHinge`; `rotateStates`; `resolveBlocks`; `unsupportedBlock`, `itemFor`) |
| `bot/src/skills/build/spec.ts` | `!build` arguments -> `BuildSpec` (`~` coordinates, Bresenham walls), `buildStepText` (the NL step) |
| `bot/src/skills/build/sim.ts` | the world plus the build's changes (`SimWorld`), stand / reach / support rules, reachability (`reachableStands`); Track B9: a way out of a stand (`wayOut`); Track B10: the cheapest way out of a pocket, digging (`digWayOut`); Track B11: a proof that no walk gets to a stand (`walkReach`), a body on a carpet (`feetFree`), stands in cells filled later (`SimWorld.standOver`) |
| `bot/src/skills/build/plan.ts` | the planner: order, stands, support scaffolds, scaffold columns, dig lists (`planBuild`, `planBuildAsync`) |
| `bot/src/skills/build/materials.ts` | materials against the inventory, the throwaway reserve (`usable`, `materialsOf`, `materialsLine`) |
| `bot/src/skills/build/runner.ts` | `BuildRunner`: executes the steps on the bot (walk, place, dig, pillar, descend, verify, retry, skip); Track B3: bursts of clicks, the time by kind, the restock end, the scaffold blocks out; Track B10: dug out of a pocket, the cells dug placed again; Track B11: the one load rule for the carried boxes (`restock`, `stretch`, `evict`), cells that wait, a column climbed again |
| `bot/src/skills/build/job.ts` | Track B3: `BuildJob`, a build in sections (`placeSections`, `boxSections`), each planned when the one before is done; the restock rounds, the sweep, the resume survey, the scaffold a restart left |
| `bot/src/skills/build/worker.ts` | Track B3: the planner worker (a section's area as a snapshot, `BuildPlannerClient`, `runBuildPlanWorker`; started through `startWorker`) |
| `bot/src/skills/build/progress.ts` | Track B3: the progress file (`BuildProgress`: the command, the file's hash, a bitset of the cells done, the scaffold blocks out, the state) |
| `bot/src/skills/build/formats/mcstructure.ts` | `.mcstructure` reader and writer (little-endian NBT) |
| `bot/src/skills/build/formats/layers.ts` | the JSON layer format |
| `bot/src/skills/build/formats/index.ts` | structure folders (`buildDirs`, `BUILTIN_BUILDS_DIR`), the extensions (`STRUCTURE_EXTENSIONS`), `readStructure`, `loadStructure`, `listStructures` (`!build files`), rotation (`placeStructure`) |
| `bot/data/builds/` | Track MA1: the structure files that ship with the bot (the last build folder; "Formats") |
| `bot/src/skills/build/formats/nbt.ts` | Track B2: Java NBT (gzipped or not, big-endian), the size limits, long values |
| `bot/src/skills/build/formats/schem.ts`, `schematic.ts`, `litematic.ts`, `vanilla.ts` | Track B2: the Sponge, MCEdit, Litematica and vanilla structure readers, and a writer of each for the tests |
| `bot/src/skills/build/formats/java.ts`, `java-blocks.json` | Track B2: Java block ids and states to Bedrock (one module, one data file), checked against the game's block palette |
| `bot/src/skills/build/formats/java-cells.ts` | Track B2: a Java file's cells through the mapping, the unknown blocks counted |
| `bot/src/skills/build/bill.ts` | Track B2: the bill of materials (have, make, get, cannot) and the fetch's next command |
| `bot/src/skills/build/kept.ts` | Track F23: the inventory slots that are no material (`keptSlots`: the fireworks box, a named box, a box that holds items, the flight kit, the tools), the build's count without them (`keptCounts`), the bill's note (`keptNote`) |
| `bot/test/unit/skills/kit-kept.test.ts`, `place-skill.test.ts` ("Track F23"), `bot/test/e2e/build-kit.test.ts` | Track F23: the kept slots, the count, the bill's note and the fetch's `!bring` total, `!bring`'s carried boxes, the placer's skipped slots; e2e: a build of 2 red boxes with a red fireworks box carried (`KIT_KEPT=1`) |
| `bot/src/skills/build/mapart.ts` | Track B7: the map grid (`mapCorner`), a map art's layout with its noob line (`mapLayout`), the y over the ground (`mapArtY`, `groundTop`), the kinds whose Bedrock map colour differs (`MAP_COLOUR_DIFFERS`) |
| `bot/src/skills/build/hang.ts` | Track B11: the blocks of a structure file that nothing holds (`unheld`, `withoutUnheld`, `neverClicked`): refused before planning; Track B14: the vines that hang under a vine (`hung`) |
| `bot/src/skills/build/water.ts`, `bucket.ts` | Track B14: a file's water (`isSource`, `bucketsFor`, `fillsBySelf`, `comesBack`), the empty buckets filled at the world's water (`fillAtWorldWater`) |
| `bot/src/skills/build/drain.ts` | Track B19: the liquid in the cells a structure file leaves empty (`drainCells`: bodies closed in and at most `DRAIN_MAX`, `hasDrain`); the drain's plan is plan.ts `planDrain` |
| `bot/test/unit/skills/build-b19.test.ts`, `bot/test/e2e/build-changed.test.ts` | Track B19: liquid cells placed into or drained, cells undone since placed, the end line's counts, the resume's examples (`BUILD_CHANGED=1`) |
| `bot/test/unit/skills/build-b20.test.ts`, `bot/test/e2e/build-water.test.ts` | Track B20: cells no walk of the plan reaches walked to and planned again, a block got as it is not crafted from raw materials to get, a block of another dimension, the home containers read again after a get or take that brought none (`BUILD_WATER=1`) |
| `bot/src/skills/build/reply.ts` | Track B5: the reply budget (`REPLY_LINES`, `LINE_BYTES`, `FULL_BYTES`), the summaries (`materialsSummary`, `stepsLine`, `cannotLine`, `fitEntries`: `+N more`), the full materials text (`materialsFullDense`), the pages (`pageLines`) |
| `bot/src/tasks/process/build.ts` | `BuildProcess` (a user process) |
| `bot/src/chat/commands-build.ts` | `!build`, `BuildController` (plan, materials, fetch, status, stop), registration |
| `bot/src/config/settings.ts` | `buildScaffold` (on); Track B3: `buildColumnMax` (6), `buildBurst` (4), `buildResume` (on); Track B22: `buildScaffoldKeep` (map); Track B28: `buildWalkways` (off); Track B35: `buildRise` (0, off) |
| `bot/src/skills/build/descent.ts`, `bot/test/unit/skills/build-b22.test.ts` | Track B22: the scaffold the build hides (`Keeper`, `keepRuleOf`), the way off a column (`landings`, `chooseLanding`, `waterDrop`), up on the build with no walk down (`stranded`, `comeDown`); Track B28: the drop's air keys (`airKey`) and its end |
| `bot/src/skills/build/walkway.ts`, `bot/test/unit/skills/build-b28.test.ts`, `bot/test/e2e/build-walkway.test.ts` | Track B28: walkways, the build's own blocks at height as stands (`walkwayKind`, `walkwayFlood`, `walkPath`, `stepDown`, `stepUp`, the time model `WALKWAY_S`); the probe of the sneak's edge rule and the water drop on BDS |
| `packs/truth/src/build.ts` | `truth:blocksdiff` (with states), `truth:blockstates` |
| `bot/test/unit/skills/build-plan.test.ts`, `build-states.test.ts`, `build-formats.test.ts`, `build-fakes.ts`, `bot/test/unit/build-commands.test.ts`, `bot/test/unit/fixtures/build/gate.mcstructure` | unit tests on fakes, the hand-built fixture |
| `bot/test/unit/skills/build-java.test.ts`, `build-bill.test.ts`, `bot/test/unit/fixtures/crafting-data-build-1.26.60.json` | Track B2: the Java readers (hand-built files and round trips), the mapping's guard, rotation, the bill on the server's own building recipes |
| `bot/test/e2e/build-box.test.ts`, `build-shapes.test.ts`, `build-java.test.ts`, `build-states.test.ts`, `build-truth.ts` | e2e on bds-build (Track B2: a Java house built from raw materials; Track B1: every family of states at 0, 90 and 180) |
| `bot/test/e2e/build-measure.test.ts`, `build-probe.ts` | Track B1: the measurements behind the rules (`BUILD_MEASURE=1`, raw clicks with a chosen face, point and view) |
| `bot/test/e2e/build-speed.test.ts` | Track B1: one structure of 40 oriented blocks timed (`BUILD_SPEED=1`; it imports nothing from the builder, so it runs on older code too) |
| `bot/test/unit/skills/build-b3.test.ts`, `bot/test/unit/build-commands.test.ts` ("large builds") | Track B3: safe stands, clustering, bursts, columns kept, grown and chosen by cover, digs from a column top, the restock, sections, the job, the resume, the scaffold a restart left, the progress file, the planner worker; the controller's rounds, stop, resume and restart |
| `bot/test/e2e/build-large.test.ts`, `build-hall.test.ts`, `build-rate.test.ts` | Track B3: a 5 801-block castle from the home chests with a stop, a resume and a restart (`BUILD_LARGE=1`); a 734-block hall timed on the code before and after (`BUILD_HALL=1`); the server's place rate (`BUILD_RATE=1`) |
| `bot/test/e2e/castle.ts` | the large-build generator (Track B3's castle with its defaults; smaller forts with options) |
| `bot/src/skills/supply/supply.ts`, `boxes.ts` | Track B4: the boxes as the build's source and store (`contents`, `boxRoom`, `takeMany`, `stowMany`, `outstanding`, `watch`, `adopt`; `BoxState.onChange`) |
| `bot/test/unit/skills/build-b4.test.ts`, `build-supply.test.ts`, `build-bill.test.ts`, `supply.test.ts`, `bot/test/unit/build-commands.test.ts` ("carried shulker boxes") | Track B4: the boxes in the progress file, the job's cells no box goes on, the boxes picked up before a resume builds, the box process; the runner's loads; the bill's pool and box steps; the multi-kind take and stow; the controller's pickup, box steps, stop and resume |
| `bot/test/unit/build-replies.test.ts` | Track B5: the guard: every `!build` reply for a 125-kind fixture with every bill section full within 3 lines of 250 bytes, `!build more` holding all of it, the log and `GET /api/build`, and 8 commands at once through the real chat sender with no line dropped (`B5_PRINT=<file>` writes every reply with its bytes) |
| `bot/test/unit/skills/build-b11.test.ts`, `bot/test/unit/build-commands.test.ts` ("Track B11") | Track B11: the reach proof, the waits, a column climbed again for what did not fit, the load rule, cut off and planned again, a scaffold block left in a target cell, the shelf, the dig-out's cost, the round's rules, the job's rounds of skips, the planner's last tries, a stand on a carpet, the blocks nothing holds, a Java button's face, the ore rule, a step that brought nothing twice |
| `bot/test/unit/skills/build-b13.test.ts`, `bot/test/unit/build-commands.test.ts` ("Track B13"), `bot/test/unit/skills/home-bring.test.ts` ("take") | Track B13: a round's slots, the take of many kinds and its stows, the dead weight, a `!get` that waits, the reach proof after a trip, a plan again from another cell, a bot taken away, the bill over cells in place, a done build resumed, a scaffold block dug at the end; the logistics' `takeLoose` |
| `bot/test/e2e/build-boxes.test.ts` | Track B4: a 2 348-block fort fed only from 9 shulker boxes (raw materials crafted and smelted), stopped with a box out and resumed (`BUILD_BOXES=1`) |
| `bot/test/unit/skills/build-b14.test.ts`, `place-skill.test.ts` ("Track B14"), `bot/test/unit/build-commands.test.ts` ("Track B14") | Track B14: the new placements, what hangs on a block a click uses, hanging vines, the water rules and a pool built on fakes, the buckets, the last tries (a roof no column of 6 reaches, the longer reach), the water's sections, the end line; the sneak key and an item by its metadata in the PlaceSkill |
| `bot/test/e2e/build-every.test.ts`, `build-measure-b14.test.ts` | Track B14: a file with every kind the builder used to refuse or skip, built with nothing refused or skipped (`BUILD_EVERY=1`); the measurements behind it (`BUILD_MEASURE_B14=1`, raw clicks with the sneak key, buckets, vines, fans, banners) |
| `docker/compose.build.yml` | `bds-build`, udp/19200, flat, peaceful |

## Commands (owner only, afk task with walking)

Coordinates are block coordinates; `~` is the bot's own feet coordinate and `~N` an offset from it
(`!build pillar ~2 ~ ~ 5 cobblestone`).

| Command | Reply |
|---|---|
| `!build fill x1 y1 z1 x2 y2 z2 <block> [fetch]` | `building fill 5x3x5 cobblestone: 75 to place`, at the end `build fill 5x3x5 cobblestone: done, 75 / 75 placed, 0 skipped in 56 s (80 blocks/min)`. Every free cell (air, grass, water is refused) of the box; cells holding the block already count as done, other blocks are left (`3 occupied (left)`) |
| `!build clear x1 y1 z1 x2 y2 z2` | `building clear 5x3x5: 75 to dig` ... `build clear 5x3x5: done, 75 / 75 dug, 0 skipped in 113 s (40 blocks/min)`; the drops are picked up. An ender chest in the box is left out of the plan, said once (`1 ender chest left standing at x y z (never dug)`); the rate counts only the cells dug, placed or replaced, and a clear's end line names no `missing` blocks |
| `!build replace x1 y1 z1 x2 y2 z2 <from> <to> [fetch]` | every `<from>` in the box is dug and `<to>` placed in its cell (`replaced`) |
| `!build wall x1 y z1 x2 z2 <height> <block> [fetch]` | a wall along the line (x1, z1) -> (x2, z2) (straight or diagonal, 8-connected), from y up |
| `!build floor x1 y z1 x2 z2 <block> [fetch]` | a one-block-high rectangle at y |
| `!build pillar x y z <height> <block> [fetch]` | a column from y up (height 1..64) |
| `!build file <name> [x y z] [0\|90\|180\|270] [skip unknown] [fetch]` | a structure file with its min corner at the bot's feet or at x y z, turned clockwise (seen from above) by the angle; a file with blocks that have no Bedrock block is refused unless `skip unknown` (see "Unknown blocks") |
| `!build file <name> map [x z \| x y z] [valley] [skip unknown] [fetch]` | Track B7: a map art on the map grid (`building file art map at 1984 -60 -65 (2x2 maps from 1984 -64, noob line north): ...`): its first map square is the one holding x z (the bot's feet without them), the noob line north of it, and without a y every column's lowest block one above that column's highest block; blocks with another map colour on Bedrock are refused unless `skip unknown`; no rotation; Track B8: `valley` re-heights it to the lowest staircase with the same map and builds it from free stands with hidden supports (see "Map art") |
| `!build materials [<build>] [more [page]]` | `materials for wall 10x4 cobblestone: 40 cobblestone; need 40 more cobblestone (throwaway reserve 16 short, never built with)`, or `...; have everything`; without arguments: the running or the last build. Track B1: the blocks the builder refuses follow on the same line (`; 2 refused (water: no liquids; ...)`, see "Block states"), or on a line of their own when the first would pass the chat's length. When something is missing the bill follows (`bill for ...`, `bill: ...`, see "Bill of materials"), then one line per unknown block (`unknown: create:gearbox x 4 (not a Bedrock block)`). Track B5: all that only when it fits in 3 lines; else a summary in 3 (the totals, `most: ...`, the bill's steps) ending `(all: !build more)`; `more [page]` pages through the whole of it ("Replies that fit the chat") |
| `!build more [page]` | Track B5: a page (3 lines) of the full text of the last reply that left something out (`... (page 1 of 9: !build more 2)`); past the end the last page; `build: nothing more to show (...)` when no reply left anything out |
| `!build files [more [page]]` | Track B2: `build files: house (schem, 5x3x5, 65 blocks, 2.1 KB), tower (litematic, 7x20x7, 610 blocks, 4 unknown, 3.0 KB)`: the files of the folders with their format, size, block count, unknown blocks and bytes (the files that ship with the bot marked `built in, `; at most 40 read; a file that cannot be read with its reason; `too big to build` past 262 144 blocks, 4096 before Track B3); Track B5: past 3 lines `build files: 40 files: ..., +33 more (all: !build more)`, `more [page]` pages through all of them |
| `!build status` | `build: 212 / 640 placed, 3 skipped, eta 4 min` (`(paused)` while pre-empted), `build: idle (last: ...)`; Track B3: a large build adds its section (`, section 2 of 3`), a fetch round its step (`build: fetching materials for ... (round 4): step 2, !bring ...; 1710 / 5801 placed, ...`) |
| `!build stop` | `stopped build fill 5x3x5 cobblestone: 40 / 75 placed, 0 skipped`; `build: nothing to stop`; Track B3: with scaffold blocks out (the bot on a column) `...; taking 9 scaffold blocks down`: they come down in a process of their own; Track B4: with a shulker box set down `...; picking up 1 shulker box` (also after the scaffold) |
| `!build resume` | Track B3: `resuming build file castle at 36967 -60 38508: 1474 of 5801 done`, then as a new build; the cells done before are checked against the world first (`; 3 changed since, 2 air again (placed again): x y z air, x y z air, 1 another block (left as it is): x y z stone`; Track B19: each count with its own examples; Track B33: such a cell is not done, the build's total keeps it and its end line says it), scaffold blocks a restart left are dug first (`; 14 scaffold blocks left from before (dug first)`), Track B4: shulker boxes the progress names are picked up before anything is built (`; 1 shulker box left out (picked up first)`); `build: nothing to resume`, `build: ... is done (nothing to resume): its 264 cells read, 261 in place; 3 cells hold another block (left as they are): x y z stone, ...` (Track B13: only with every cell done; a build that ended `done` with cells skipped goes on and tries them again; Track B33: a done build is read first, and one with cells gone, changed or not loaded goes on, `...; done before: every cell is read again`; a done clear or replace answers `is done (nothing to resume)` as before), `build: cannot resume ...: castle.schem changed since it started` |

A build that needs more blocks than the inventory holds is refused with the materials line and `(add
fetch to get, craft and smelt them first)`, then the bill. With `fetch` the bot works through the bill
first (Track B2, see "Fetch"): what the home chests hold, raw materials with `!get`, crafts and smelts,
then the build. What nothing can make is refused before any command (`build: nothing fetched: cannot get
3 end_stone (no recipe and !get does not know it)`, then the materials line).

The build is a **user process** (priority 40, docs/processes.md): flee, guard, night and newer
commands pre-empt it, `!pause` holds it, `!resume` / the end of the pre-emption continue at the same
step, `!stop` and `!build stop` end it, a death drops it. `!status` shows it in the stack (`[active]
build fill 5x3x5 cobblestone: 12 / 75 placed, 0 skipped, eta 46 s`). One build at a time (a new one
replaces the old). Track B3: a build over 4096 cells, or one whose blocks do not fit in the inventory, runs in
sections with fetch rounds between them ("Large builds (Track B3)"); every build keeps its progress, and one that was
running when the bot went away goes on by itself when it is back (`buildResume`).

A finished build is dark inside, and hostiles spawn in it by day under its roof: `!light <design>` (or
`!light x1 y1 z1 x2 y2 z2` for any build) puts down as few torches as keep them out ([light.md](light.md)).

## Design

`!design` asks Claude to design a structure for a real place in the world; the builder builds it when you say so
(decision [0170](decisions/0170-designs-from-claude.md); how it works: [dev/design.md](dev/design.md)). Asking is the
owner's alone: each design is a paid call to the Claude API with the key `!do` uses (natural-language.md "Setup with the
Claude API"); without a key `!design` says how to set one.

| Command | Reply |
|---|---|
| `!design <words>` | for where you stand, its front facing you: `designing "a nice house" (about a minute or more; the design comes in a later line)`, then two short lines: `design oak_beam_cottage: an oak-framed cottage with a cobblestone base` and `9 wide, 8 tall, 9 deep: 255 blocks + 5 for the ground work; missing 24 glass (I can get them); this design cost $0.35 by Fable 5.2; details and materials in the panel (Designs); !build design oak_beam_cottage builds it` (the materials fact is `all materials at home`, `all materials carried`, or the biggest missing kind and how many more; the panel has the rest) |
| `!design at <waypoint\|x y z> <words>` | the same round a waypoint or a cell (from Discord or the panel, where nobody stands at the place), its front facing your way when you stand near the bot, else south |
| `!design change <name> <words>` | the next version of a design: `designing v2 of starter_house_porch: "add a chimney" (about a minute or more; it comes in a later line)`, then `design starter_house_porch v2 (from v1): 6 blocks added, 1 changed` and the size, materials and cost line (with `!design use starter_house_porch v1 goes back` when it fits) |
| `!design turn <name> 90\|180\|270` | the next version turned clockwise (seen from above) about the middle of its footprint, on its own site, with no call: `design gothic_castle v3 (from v2): turned 180 clockwise about its middle` and the size, materials and `no call, no cost` line; a change whose words ask only for a turn (`rotate it 180`, `facing the opposite way`, `entrance to the north`) is done the same way and says `(the words asked only for a turn: done with no call)` ("Turning a design" below) |
| `!design status` | the call running in one line: `design: designing v2 of gothic_castle ("Can we change the orientation of t...") for 3 min 12 s: round 1 by Opus 5.5, thinking (nothing comes until it writes); !design cancel stops it` (`writing its answer, about 4 300 tokens so far` once it writes), or `design: no call running; the last (5 min 2 s ago): ...` |
| `!design cancel` | the call running is cut: `design: cancelling designing v2 of gothic_castle (...) (what it spent is still paid; the end line says how much)`, then `design: cancelled after 3 min 20 s; nothing saved; spent at least $0.31 by Opus 5.5 (the thinking of a cut call is paid too and not told)`; counted in the month's spend |
| `!design from <preset> [at <waypoint\|x y z>] [<words>]` | a design of its own that starts from a preset, changed as the words say: `design starter_house_porch (from the preset starter_house): the 7 x 7 cobblestone starter house with a 2-deep covered porch on the front ...`; the preset itself never changes |
| `!design bill <name>` | brief, for the chat: `bill for pagoda: missing 248 cobbled deepslate stairs (craft from 372 cobbled deepslate, which I would mine: about 6 min); and 19 kinds at home or carried; about 6 min to get it all (the table and swaps: the panel, Designs)`; the same numbers as `!build materials design <name>` |
| `!design swap <name> <block> with <block> [only structure\|site]` | the next version with one kind (or a material and its shapes) swapped, no call and no cost: `design pagoda v2 (from v1): swapped 248 cobbled deepslate stairs for stone brick stairs` |
| `!design swap <name> stored` | every missing kind swapped for the closest stored kind of its shape that holds the count: `design pagoda v3 (from v2): swapped 12 lantern for soul lantern (oak door: no stored kind of its shape holds 2)` |
| `!design versions <name>` | `starter_house_porch: v1 "with a covered porch on the front" (242 blocks, $0.29), v2 "add a chimney" (248 blocks, $0.13), v3 current "remove the porch" (203 blocks, $0.12); !design use starter_house_porch v<n> makes one current, ...` |
| `!design use <name> v<n>` | `design starter_house_porch: v2 is the current version now ("add a chimney", 248 blocks); !build design starter_house_porch builds it` |
| `!design list` | `designs (2, newest first; !build design <name> builds one): hill_house (underground_house, 9x5x9, 206 blocks, 362 dug), starter_house_porch v3 (7x9x9, 203 blocks, 54 dug)` |
| `!design forget <name>` | `design hill_house forgotten` (every version) |
| `!design cost` | `designs this month: $2.14 in 5 calls of the $40.00 budget (design.monthlyUsd); by model: Fable 5.2 $1.80 in 3, Sonnet 5.5 $0.34 in 2` |
| `!design presets` | `presets (8; !build preset <name> [x y z] [rotation] builds one, !design may start from one): animal_pen (9x7x9, 174 items), bridge_segment (3x3x4, 21 items, repeats), ...` |
| `!build design <name> [skip missing]` | builds it where it was designed, getting what it needs from home and making or gathering the rest by itself (as if `fetch` was given): its dug cells first (`build design hill_house [dig out]: done, 362 / 362 dug ...`), then its site work (`build design hill_house [site work]: done ...`), then its structure (`build file hill_house at ...`), each with the bill, fetch rounds, scaffold and resume of every build; `!build materials design <name>` counts its structure's blocks at its place |
| `!build preset <name> [x y z] [rotation] [skip missing]` | builds a preset (fetching like a design) with its floor in the ground under the bot's feet, its corner there (or its corner at x y z), turned by 0, 90, 180 or 270: the cells it stands in dug first, then its blocks |
| `!build design <name> at <x y z\|waypoint\|here> [0\|90\|180\|270] [instant]` | a saved design built somewhere else: a copy of it there (`<name>_at_<waypoint>` or `<name>_at_<x>_<z>`), its structure kept and its ground work fitted again to the ground there, with no call; then built as `!build design` builds it (or instantly). The owner's ("A design built somewhere else" below) |
| `!build design\|preset\|file <name> ... instant` | on an op'd world, the owner's: the same cells at once with the game's commands; a preview (`build: preset large_house at ... instantly: 782 blocks to set in 125 commands ...`), `!build yes` runs it, `!undo` puts it back ("Instant builds" below) |

Say what you want in plain words: "a nice house", "a small stone tower", "an underground house" (the site's layers under
the ground are read and the house is dug out, with a stairway in), "a bridge across this gap". With "only what you
carry" (or "using only the block types in your inventory") the design uses only the blocks the bot carries, each at
most the count it has; otherwise it may use what the home chests hold and what the bot can mine, chop, craft and smelt
itself. `!design list`, `cost`, `presets`, `status`, `versions` and `bill` a member may read; `!build design` and `!build preset` a member
may build. A design build the owner started that is refused or stops says so in one line the player sees (the detail
is in the panel's build card and `!build more`). The panel's Designs screen shows the same designs and presets in 3D and does the same commands
([panel.md](panel.md) "Designs").

### Two parts: the structure and the site work

A design is a **structure** and the **site work** that fits it into the place. The structure is one of the presets
(below) or one drawn for this request; the model takes the closest preset when one fits (a shorter, cheaper answer) and
draws a new one when none does. The site work is always written for the real ground: a slope levelled or cut back, a
dip filled, a foundation down to the ground under a corner that overhangs, trees and boulders in the way dug, a
stairway down to a door dug into a hill, a path or steps to the door, a retaining wall where a slope is cut. The reply's
`+ 5 of site work, 68 cells dug` counts it, and the bill counts both parts.

`!build design <name>` builds the parts in order: the cells to dig (both parts' digs and the natural blocks where
either part builds), then the site work's blocks, then the structure. Each part is a build like any other (the same
bill, fetch, scaffold, resume and end check); the next starts when the last one ended done. A dig-out opens its own
way in as it goes, so cells out of reach when it was planned come in reach: a dig or site work part that ended with
cells left goes round again by itself while each round gets more of them (8 rounds at most). One that gets no more
says `!build design <name> tries again`, and that command starts from what is left.

What a design never does: it never builds by itself; it never digs, replaces or builds into a block a player built
(site work that would fill a cell leaves a block standing there, and site work that would replace one is refused); its
site work never lies in the structure's own cells; it never uses water or lava, redstone whose working depends on the
order blocks are placed, blocks the bot cannot get, or blocks it has nothing to place against (a beam of logs on its
side with nothing at either end); it never builds or digs in water or lava, beside them or under
sand and gravel; and once it stands, no floor under its roofs is dark enough for a mob to spawn (an attic and a
spire's hollow too; when that is all that is wrong with a design drawn in shapes, the bot puts torches there itself),
and you walk from where you stood to one of its doors. A design that fails these checks goes back to the model with
what was wrong, twice at most; then the reply says what was wrong and nothing is saved (`design: no buildable design after 3 rounds ($1.10): what was wrong:
...`). A refusal and an answer cut off at its length are said the same way. The design is checked against the world as
it is when it is made; build it soon.

The site the model reads is sized by the words: a small build 16 across, a house 32, a large building (a tower, a
hall, a mansion) 48, a dig-out 24 to 32, a bridge 48; a castle, a cathedral, a palace or a fortress 128 across (192
when big, 256 when huge), a walled town, a village or a harbour 256; a size you name (`a 150 x 120 castle`, `60
high`) that size with room round it. The most is 256 x 256 blocks and 128 high (decision
[0170](decisions/0170-designs-from-claude.md) addendum 5), and a structure up to 262 144 blocks. A large site is read
as a summary (the lie of the land in blocks of columns), and the design levels the ground it needs and puts a footing
under every wall where the ground falls away. Stand near the middle of where it should go: a large site that is more
than a fifth not loaded is refused with the part to go to first. A design that needs more is out of reach of one
`!design`.

Designs are files in `build/designs` next to the config file (`<name>.json`, a JSON layer file the builder reads like
any other, with the design's place in the world, its digs and its site work); `!build file <name>` builds the
structure's blocks alone (no digs, no site work) wherever you say.

### Versions and changes

A design keeps its versions: `!design change <name> <words>` ("add a chimney", "remove the porch", "make the roof
stone") is one call that gets the current version, the site as it was read when the design was first made and the
materials now, and answers with the whole changed design; it is checked like a first design (twice more at most) and
saved as the next version, which becomes the current one. The reply says what changed (blocks added, removed and
changed, cells more or fewer dug) and how to go back. A change that fails its checks keeps the current version. Each
change is a paid call like `!design`, counted against `design.monthlyUsd`, and says its cost.

The site is kept with the design, so a change is checked against the ground the design was made for wherever the bot
is, and the design's own blocks, built since, are not taken for a player's. A design made before versions were kept is
version 1; its first change reads the site round it again, its own blocks there read as air.

`!design versions <name>` lists the versions with what was asked for each; `!design use <name> v<n>` makes one current
(going back, or forward again); `!design forget <name>` forgets them all. `!build design <name>` builds the current
version. Built over another version, it first takes down what that version built and this one does not want: a cell it
leaves empty or fills with another block is dug when it still holds the other version's block (a block a player put
there since stays); a block the other version set into the ground is dug only where this one puts another block (a floor
set into the grass where this one wants nothing stays as it is). A version that only takes blocks away ends with the dig:
`build design <name>: done, its 198 blocks there already`.

`!design from <preset> [at <place>] [<words>]` copies a preset into a design of its own to change ("with a covered
porch on the front"); the preset that ships stays as it is. The copy's site work is written for the place like any
design.

Versions are files too: `build/designs/<name>.json` is the current version, `build/designs/versions/<name>/` holds
every version (`v1.json`, `v2.json` ...) and the sites they were checked against; the builder's file list never shows
that folder.

A call takes from seconds to ten minutes (a castle's first round thought for 586 s). While it runs, `!design status`
and the panel's Designs screen say what it is, the model and the round, how long so far and what the call does: it
thinks first (nothing comes back while it thinks), then writes its answer, counted in tokens as it comes. A second
`!design` while one runs says which one runs and for how long. `!design cancel` cuts it; what it spent is still paid,
counted in the month's spend and said in its end line (at least: the API does not tell how much a cut call thought).

### Turning a design

`!design turn <name> 90|180|270` makes the next version turned clockwise (seen from above) about the middle of its
footprint, on the site it was drawn on, with no call and no cost. The structure turns with its block states (a stair's
facing, the side a door or a chest faces, a log's axis); its site work turns with it: one level of the ground and the footings
under the walls are made again where they now lie (the ground is read again from the kept site), and a box of site work
(a cut, a fill, a path, steps) is turned where the ground under it lies at the same height once turned. Site work
fitted to the slope where it stands (a box on a step, a terrace of levels at different heights) cannot be turned without
the model: the reply says so and names the change call (`!design change <name> turn it 180 and fit the ground work
again`, a paid call). The turned version is checked like any version; a turn that fails a check saves nothing.

A `!design change` whose words ask only for a turn is done as one, with no call: `rotate it 180`, `turn it around`,
`facing the opposite way`, `a quarter turn left`, `the entrance should be 180 degrees rotated`, and a side for the
entrance or the front (`entrance to the north`: the side of the footprint nearest one of its doors, or the side that
faced you when it was asked, turned to that side). Words that ask anything more (`rotate it and add a tower`, `rotate
the tower`) go to the call. A bridge does not turn (its ends are fixed: draw another).

### A design built somewhere else

A design is drawn for the ground where it was asked: `!build design <name>` builds it there. `!build design <name> at
<x y z | waypoint | here> [0|90|180|270]` builds it at another place, with no call and no cost (decision
[0170](decisions/0170-designs-from-claude.md) addendum 7). The bot saves a copy for the new place, named
`<name>_at_<waypoint>` or `<name>_at_<x>_<z>` (a minus sign written `m`), and then builds the copy as any design,
in parts, with its bill, resume and `!undo`. Add `instant` at the end to build it instantly on an op'd world.

What is kept:

- **The structure**: its blocks, their states and its turn. The angle given turns it further, clockwise about its
  middle. The middle of its footprint goes over the x z given.
- **How it sits on the ground** (Track RF56). The bot reads how deep each column of the structure's floor went into
  its old ground (the floor is its bottom layer; a roof's eaves and a balcony over nothing say nothing of that). The
  structure keeps the depth of its less buried side: the value a quarter of its floor columns are at or under. A house
  drawn on flat ground keeps its foundation, a house set into a slope sits on the ground on its low side (the cut into
  the hill on its high side was the old hill's), a cellar keeps its depth. The floor then goes that deep into the
  ground at the new place: the ground there is the middle height of the ground under the moved floor's columns, read
  near the y given (up from it when the y is inside the ground, down when it is over it). For a waypoint or `here`,
  that y is the feet there. A y given in the air or in a hole still gives the ground there, not the y. Before, the
  lowest layer kept its height over the feet the design was asked at: a house drawn beside a step 5 high, from the
  step, sank 5 into a flat meadow (a pit of 262 cells, the bot shut in at its bottom).
- **The shape of the ground under and round it.** For each column of the old structure and of its old site work, the
  bot reads the surface height that the old ground had once the old site work was done. That surface is the highest
  solid block under the structure's lowest block: a terrace, a courtyard, the floor under an arch, a path. The surface
  moves with the structure, so a castle terraced into a slope keeps its terraces.
- **The blocks the old site work laid on that surface or set above it** (a gravel path, steps, a lamp post, a
  retaining wall). They are laid again at the new place.

What is fitted again to the new ground:

- In each of those columns, every block standing above the kept surface is dug: a hill's top, trees, an overhang.
  The bot never digs the structure's own cells, water, lava or a block a player built. Of a tree it digs what stands
  up to 2 over the surface and the trunk going up from there; a crown hanging over a column from a tree outside is
  left (it does not stand on the ground the build uses). Before, the dig out felled the canopy of a tree beside the
  house from pillars 6 high.
- The free cells under the surface are filled with dirt down to the ground, at most 48 deep.
- The old site work's other digs and fills are not carried over. They belonged to the old ground.

The reply says where the copy sits (`house v2 moved to 20225 95 -494: on the ground, 52 columns of ground fitted (12
cut down, 3 filled up)`; `sunk 3 into the ground`, `sunk up to 4 into the ground` when one side goes deeper) and starts
the build of the copy at once; its name is kept whole in the lines, the place at its end. The copy is checked like any
version: what fails (a player's block in its cells, water under its walls) saves nothing, and the reply says why. The site at the new place must be loaded. A bridge cannot be moved: draw another with `!design
bridge`. The copy remembers where it came from. Asking again for the same version, place and turn builds the copy
already made; a new version of the design makes a new copy. A member may build the copy once it exists (`!build design
<name>_at_...`). Making it is the owner's, as `!design` is.

### The bill and swapping block kinds

A design's bill is the builder's own (decision [0170](decisions/0170-designs-from-claude.md) addendum 4): for every
kind the cells left to build need, how many the bot carries, how many the home chests hold, how many are missing and how
it gets them (`craft from 372 cobbled deepslate, which I would mine`, `I would gather them`, `I cannot get them by
myself`), with the minutes where the pace is known (mining stone-like blocks at 60 a minute, smelting at 10 s an item).
`!design bill`, `!build materials design`, the `!design` reply's one fact and the panel's table count the same.

A swap makes the next version with no call: `!design swap <name> <from> with <to>`. Blocks are named by id
(`cobbled_deepslate_stairs`) or in words (`cobbled deepslate stairs`). Naming a material's full block (`cobblestone`,
`stone_bricks`, `oak_planks`) swaps that material's building shapes with it (its block, stairs, slabs, walls, fences
and fence gates, each for the same shape of the new material where it has one; the ones it has none of stay and the
reply says so); naming a shape (`cobblestone stairs`) swaps that kind alone, for the same shape of the material named.
A stair keeps its facing and whether it is upside down, a slab its half, a log its axis (every state the new kind has).
`only structure` or `only site` swaps in that part alone. The site work stays cell for cell as it was made (a swap
changes kinds, never where the ground work goes), so a design whose ground was levelled or given a footing (a design
from a preset on a slope) swaps from anywhere like any other. The swapped design is checked like any version (a swap that
would break a check saves nothing), and `!design use <name> v<n>` goes back. A kind the bot cannot get (leaves, say) is
no refusal of the swap: an instant build sets it, so the reply says once that a survival build needs it given
(`swapped 98 oak fences for oak leaves (a survival build needs 98 oak leaves given: I cannot get them)`), and only the
survival build refuses for lack of it. `!design swap <name> stored` swaps each
missing kind for the stored kind of its shape (carried and at home, less what the design already uses of it) closest in
name that holds the whole count; a full block is only swapped for one that shares a word of its name.

### Bridges

`!design bridge <a> to <b> [using <segment>] [<words>]` draws a bridge between two points (decision
[0170](decisions/0170-designs-from-claude.md) addendum 2). A point is `x y z`, a waypoint or `here` (where the bot
stands); each is where one stands at that end (a solid block named is taken as the block under the feet). The
segment is `bridge_segment` unless `using` names another `span` preset or a design made from one (`!design from
bridge_segment ...`). The Designs screen has the same form (from, to, segment, words).

The bot draws it itself, with no call and no cost:

- **The line.** Copies of the segment along the line, turned to its heading. Two points that share an x or a z make
  one straight run. Two that do not make two runs with a square landing at the turn (the longer run first); a segment
  whose walk is not in its middle cannot turn, and the reply says the two points must share an x or a z.
- **The rise.** An even slope over the line, a step of 1 at most between neighbours: each step is a stair of the deck's
  family (`stone_bricks`: `stone_brick_stairs`, `oak_planks`: `oak_stairs`) with the deck block under it, or a slab
  when there is no stair, a full block when neither. A rise steeper than one up a block is refused.
- **The supports.** Pillars of the deck block down to solid ground at the segment's posts, every 8 blocks or so; none
  over water or lava (the builder does not build in liquids: the reply says so), deeper than 24, or in a pit the bot
  could not walk out of again (it builds a pillar from its foot, before the deck is there: steps of 1 up, a way out
  within 16 of the line). The words may ask
  for `no supports`, `arches` (a curve between the pillars, under the deck's width) or a material (`cobblestone
  pillars`, `arches of stone_bricks`).
- **The ends.** A landing at each end, out to 6 blocks, that meets the ground: filled below, the 2 cells over it dug.
  Where the deck meets solid ground (a bank) the ground is the deck: nothing is dug or built there.
- **The ground.** Read from the world cache as a strip 16 to each side of the line (a bridge may be up to 256 long:
  far more than a design's 48-block site). It is kept with the design like any site.

Words beyond the supports ("with lanterns on the posts every 8 blocks", "a roofed bridge") go to one call with the
strip, the segment and the plan, with `!design`'s checks, repair rounds and month's budget. The reply says which: `a
bridge of bridge_segment, no call` and `cost $0 (no call)`, or `one call for "..."` and its cost, with the length, the
copies, the rise and its steps, the pillars, the turn, the bill and the build time.

Every bridge, drawn or answered, must walk: from one end to the other each step on the deck is at most 1 up or down
onto a floor block with 2 free cells over it. A plan or an answer that does not walk is refused (an answer gets its
repair rounds with where the walk stops).

It is refused, with what to do, when the points are more than 256 apart along the ground, when the deck or its head
room meets a block a player built (choose ends round it), when the deck would lie in water or lava, or when part of
the line is not loaded (`the line is not loaded from x 118 z 200 (15 blocks from the first end) ...: take me near that
part first (!goto 118 64 200)`).

A bridge is a design: `!design change` changes it (the walk is checked again), `!design versions` and `use` work as
for any design, and `!build design <name>` builds it in the usual order (the site work: pillars and landings, bottom
layer first; then the deck).

### Presets

Presets are builds that ship with the bot: each was designed on a test site, checked like any design and built once
on a test server. `!design presets` lists them; `!build preset <name>` builds one on level ground with no call and no
cost; `!design` may start from one and write only the site work for the place.

| Preset | Size (x y z) | Ground | What |
|---|---|---|---|
| `starter_house` | 9x10x9 | level | a 7 x 7 oak-framed house on a cobblestone plinth: framed windows, a spruce stair gable roof, a north door, a crafting table, a furnace, a chest and torches |
| `large_house` | 13x18x11 | level | a two-storey 11 x 9 oak-framed house: a stone brick plinth, log posts and beams, a spruce gable roof with an overhang, a chimney at the gable end and a north door |
| `underground_house` | 9x5x9 | buried | a 9 x 9 room dug into stone: a stone brick lining on a deepslate plinth, oak posts and beams, a plank floor, a crafting table, a furnace, a chest, torches and a door on its west side |
| `storage_room` | 9x5x7 | level | a stone brick room with 24 chests along three walls, a crafting table, a furnace, high windows and a slab roof |
| `watch_tower` | 7x16x7 | level | a 5 x 5 stone brick tower with log corners: two lit rooms, a ladder up to a fenced lookout under a spruce gable roof |
| `bridge_segment` | 3x3x4 | span | one 4-long piece of a bridge: a stone brick deck, fence rails, log posts with a torch; copies join end to end |
| `farm_shed` | 7x7x5 | level | a shed open at the front: an oak log frame on a cobblestone plinth, windows, a spruce gable roof, two chests, a crafting table |
| `animal_pen` | 9x7x9 | level | an oak-fenced pen with a north gate and torch posts round an oak-framed stable: a spruce gable roof, a chest and a manger |

Each preset but `storage_room` and `bridge_segment` is kept as a program of shapes (walls, roofs, rows of windows), and `!design from
<preset>` changes that program as `!design change` changes a design's.

The ground a preset needs: `level` stands on flat ground with its floor in the ground's top layer (`!build preset`
digs the cells it stands in, the site work of a `!design` levels or fills the ground first; its start line says about
how long the dig-out and the building take at the rates measured on the Realm, 40 cells dug and 150 blocks placed a
minute: `building clear ... (35 blocks); about 2 min in all`, Track RF57, and with `fetch` the take from home: 10 s
and 5 s a kind not carried in full, Track RF58: on the Realm a house said `about 80 s` and took 127 s, 35 of them its
fetch); `buried` is dug into the
ground and needs a way down to its door, which only `!design` writes for the place (`!build preset` refuses it and says
so); `span` repeats along its length (a design asks for as many copies as the gap needs) and rests its ends on the
ground. The files are `bot/data/presets/<name>.json`: a short header (the name, what it is, the ground, its size, its
door's cell and the way out, its repeat step, its bill) and the layer format's layers and legend. A file of the same
name in your `builds/` folder wins for `!build file`; `!build files` lists your own files and the built-in ones
("Formats"), not the presets.

### The `design` config block

| Key | Default | What |
|---|---|---|
| `model` | each job's own (below) | the model of every job `models` does not name |
| `models` | `draw`: `claude-fable-5-2`; `fit` and `repair`: `claude-sonnet-5-5`; `bridge` and `change`: `claude-opus-5-5` | a model per job: `draw` (a new design), `fit` (`!design from`), `bridge` (the words on a drawn bridge), `change` (`!design change`), `repair` (a round after the checks refused an answer); each one of `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` |
| `effort` | `high` | the model's effort (`low`, `medium`, `high`, `xhigh`, `max`) |
| `largeEffort` | `medium` | the effort of a call on a large site (over 64 across: a castle, a cathedral, a town); at `high` a castle's thinking ran past `maxTokens` with no answer |
| `timeoutMs` | 600000 | how long one call may take |
| `maxTokens` | 64000 | the answer's length at most (its thinking included) |
| `monthlyUsd` | 40 | the month's spend at most (UTC months); past it `!design` is refused until the month turns |

```json
{ "design": { "monthlyUsd": 20 } }
```

A job's model is `models.<job>`, else `model`, else the job's default: Fable 5.2 draws a new design (for how it looks),
and each other job has the cheapest model measured to pass the checks with answers as good as Fable's (decision 0170
addendum 3). The reply's cost names the model that answered
(`cost $0.02 by Sonnet 5.5`) and `!design cost` splits the month by model.

Each call's cost is the API's usage at the model's prices (with the 5-minute cache: the rules are sent once and read
back cheaply in a repair round): a new design on Fable 5.2 took $0.05 to $0.57 in the measured runs, a
preset fitted, a change or a bridge's words on the default models $0.01 to $0.10 ([dev/design.md](dev/design.md) "Measured"). The month's spend counts every call, a refused or failed one too; `!do`
is not counted.

## Order rules

- **Place builds**: bottom layer first. Inside a layer the cell farthest from where the bot stood
  when the build started comes first and the order works towards the bot, so the bot never walls
  itself in; a cell without any clickable neighbour yet waits for one that has (the farthest cell
  with a support goes first, else the farthest). Track B3: once the bot is at a stand it places every ready cell
  of the layer that stand reaches, and the cells of the next 4 layers above it reaches that stand on a block
  (placed or there), the lowest first, never beside or over its own body: a wall goes up several layers a
  stand. Each column of cells still goes from the bottom up. When that stand has nothing left, the next cell is
  the ready one of the layer nearest the bot (the farthest from the start on a tie), not the next by distance from
  the start: that order took the cells of a ring round the start (a curtain wall) from opposite sides in turn. A cell
  with no stand when its turn comes (its stands are blocks of the layer still to place: a room's floor inside its
  walls) waits for the rest of the layer and is tried again, round after round while each round places something,
  and only then skipped as `out of reach`.
- **Stands**: the bot works from a stand: feet and head cells free (no collision box, no liquid; Track B11:
  a carpet or a layer of snow in the feet cell is no obstacle, the body stands on it),
  neither of them a cell the build fills later, a full block top under the feet, no lava, fire,
  cactus, magma ... next to the body. The cell must be within 4.5 blocks of the eye (eye = feet +
  1.62, to the cell's centre), not in the body, and for placing a clickable neighbour (solid, not a
  door / chest / ... ) within the PlaceSkill's click reach (5 to its closest point; the server allows
  7.19 to its corner). The current spot is kept when it qualifies, else the bot walks to the nearest
  stand (a goto to any of the 12 nearest, `allowBreak` and `allowPlace` off so the walk never digs
  through or pillars onto the structure).
- **Reachability** (planner): stands joined by 4-neighbour steps of at most one block up or down,
  both ways walkable (no drop the bot cannot climb back), seeded from the bot and from every stand on
  the edge of the work area (the build's box plus 6 blocks; the edge is assumed reachable from
  outside). Placed blocks become stands as the build grows (a floor's middle is reached by walking
  on its edge).
- **Clear / replace**: dig lists, top layer first. Inside a layer the cells go in lanes 4 wide, back and
  forth along the layer's longer side, from the corner nearest the bot (the next layer from the corner
  where the last one ended): consecutive digs are neighbours, so one stand digs everything around it
  before the bot moves on. A dig's stand more than one block over its target costs 3 per block more, so
  the bot follows the dig down into the pit instead of walking the rim (the planner's walks step one
  block up or down; from the rim a pit two deep is out of reach). Measured on the planner (flat world,
  stand-to-stand walking): a 32 x 32 layer 368 blocks instead of 10 050 with the old nearest-first
  rings, a 32 x 32 x 4 box 1 389 instead of 40 278, every cell dug in both. Never the block
  under the feet (a stand on the target is not used), never a block next to water or lava, never an
  unbreakable one; liquids are skipped. A replace digs the cell and places the new block from the
  same stand (it needs another clickable neighbour of the cell).
- **Verify**: every placement is checked in the world model after the server's `update_block` (the
  block name at the cell, and for a structure file's blocks the states the click chooses: see "Block
  states"), every dig too (no collision box left). A failed step is retried twice (walking again),
  then skipped and reported (`skipped: x y z (place: rejected)`).

## Scaffolding (`buildScaffold`, default on)

Scaffold blocks are throwaway blocks (cobblestone, dirt, cobbled deepslate, netherrack; kinds the rest
of the build does not use first), placed to reach or to click, and removed afterwards; their drops
are picked up. Track B3: a kind a carried tool (or the hand) harvests goes first: without a pickaxe dirt before
cobblestone, which by hand takes 10 s a block and drops nothing (a tall build's columns are hundreds of blocks:
carry a pickaxe). The digs wear the tool out (an iron pickaxe lasts about 250 scaffold blocks; the e2e castle's
columns take about 1 100): in a job with `fetch`, when no carried tool harvests the scaffold kind any more (a tool
the survival kit keeps from breaking, with a few uses left, does not count: the digger does not use it), the bot
asks a fetch round for stone pickaxes at the foot of its next column, or of one whose dirt runs out before its top
(enough for the scaffold blocks left, at most 2, beyond the worn ones it carries; made of cobblestone and sticks,
when the bill can make or get them), once until one digs the kind again; without one it goes on by hand. The worn
tools stay in the inventory. Out of scaffold blocks on the ground, the bot first picks up what lies round it and
waits up to 3 s for it (the drops of a column it has just dug come in a moment later), then asks a round. Out of
them on a column (a top's support block, a column that grows), the bot never walks off to fetch: that cell (or the
column's cells) is skipped for the sweep and the column comes down as usual, so a short count costs a few cells, not
the build. A round counts the scaffold blocks carried once: the peak against everything carried (the reserve too,
it comes back when the column is dug), and only the shortfall is fetched (each stone pickaxe takes 3 cobblestone
from the same pool).

- **Support scaffold**: a target cell with no clickable neighbour at its turn gets the shortest chain
  (up to 3) of scaffold blocks from a cell that has one, through free cells that the build does not
  fill later. They are dug at the end of their layer (highest first). The e2e overhang (a block one
  cell beside the top of a 3-high post, nothing under it) needs exactly one.
- **Scaffold column**: a target out of reach from every reachable stand (e.g. the 7th block of a
  pillar: from the ground the eye reaches cell centres up to 5 blocks above the feet) gets a column
  within 2 blocks of it (Track B11: up to 4 when no base within 2 serves): the bot walks to the column's base, pillars up (the PlaceSkill's
  jump-and-place, docs/interaction.md "Pillar-up") until the target is in reach (the fewest blocks,
  then the top closest to the target), places from the top everything of that layer it reaches, then
  digs the column under its feet top-down, landing on each block, and picks up the drops. A column
  is at most `buildColumnMax` high (default 6; Track B3: kept, grown and chosen by what its top reaches, see
  "Height"; Track B14: a cell nothing else reaches gets one of up to 16, see "Cells nothing reaches: the last tries"). When the bot is pushed off a column (a pre-emption, a flight), the resumed build digs the column
  from the ground and pillars again.
- **Step** (Track B9): a target with no reachable stand and no column (the middle of a floor's second layer, its top
  two over the ground) gets one scaffold block on the ground beside a reachable stand, from whose top the floor is one
  step up; dug at the end of its layer like a support ("What a fetch round gathers").
- `!set buildScaffold off`: such cells are skipped (`no support (buildScaffold off)`, `out of reach
  (buildScaffold off)`). Track B14: a cell whose neighbour is in the click reach is still placed from up to 5.5 away
  (the 7th block of a pillar, clicked on the 6th; the 8th is skipped).

## Materials

`materials` counts the blocks the plan places per item (cells already right are not counted) and
compares them with the inventory. The survival keeper's throwaway reserve (`throwawayMin` throwaway
blocks, default 16) is **never** built with: a throwaway kind is usable for the build only beyond what
the reserve still needs after the other throwaway kinds are counted (75 cobblestone + 16 dirt builds
75 cobblestone; 91 cobblestone alone too; 75 cobblestone alone stops at 59: `build ...: stopped at 59
/ 75 placed: out of cobblestone (16 kept as the throwaway reserve)`). Scaffold blocks may be lent
from the reserve, because they come back. The scaffold note (`1 scaffold block, picked up again`)
and a reserve shortfall are added in brackets.

Carried shulker boxes (Track BJ, decision [0052](decisions/0052-shulker-aware-jobs.md), docs/home.md "Supply"):
what the carried boxes hold counts as material (not the fireworks box; `bot_loot` boxes do), and the line says
what will come out of them (`...; have everything (out of my shulker boxes as needed: 55 cobblestone)`). The
runner uses the task's `Supply`:

- **Refill**: out of a block (or of scaffold blocks) while on the ground, it takes what the rest of the build
  still needs of it (at most what fits loose with 4 slots free, `Supply.room`) out of the carried box holding most
  of it (`Supply.ensure`); the box is placed on a cell
  next to the bot that is not in the build's footprint (the planned cells and the pillar / descend columns),
  emptied of just that, broken and picked up. Never from a column top.
- **Before a column**: on the ground before pillaring, the column's own blocks and the scaffold blocks for it
  (its height, plus the throwaway-kind places on it) are topped up the same way; scaffold blocks prefer the
  throwaway kinds the build does not place.
- **Stow**: at the end (done or stopped), what was taken out and not used goes back into a carried box
  (`Supply.stow`, down to what the build held at the start).
- **A pause** (`!stop`, `!build pause`, a pre-emption) during a refill: the box is picked up again; a box whose
  break was interrupted stays marked and the next run recovers it first (`Supply.recover`), on the ground only:
  never while the next step is a column top's place or the descend (a walk would leave the column).
- **Inventory full**: the boxes still hold the block but nothing more fits loose: the build stops with `my
  inventory is full (my shulker boxes still hold 100 cobblestone)` instead of `out of cobblestone`.
- Stats: `refills`, `refilled`, `stowed`. Without carried boxes nothing changes: `out of cobblestone` stops it.

Measured (e2e home-supply on bds-home, 2026-10-31): fill 5 x 3 x 5 cobblestone with 20 loose and a carried
box: 75 / 75 placed in 62 s, 55 out of the box in one refill, no loose cobblestone left over.

## Bill of materials (Track B2)

`skills/build/bill.ts` (pure: counts and recipes in, the bill out). For each item the build places (a double
slab counts two slabs; the scaffold blocks short count as cobblestone):

1. **Have**: out of the usable inventory first (the throwaway reserve held back, as above), then the carried
   shulker boxes (the runner takes them out itself, Track BJ; Track B4: everything they hold is in the pool the
   making draws on too, see "Shulker boxes"), then the **home chests** as the chest memory
   knows them (`!chests scan`, docs/home.md; loose items and what the boxes in them hold).
2. **Make**: what is still short is planned at once by the crafter's own chain (`skills/craft/chain.ts`, the
   recipes the server sent at login: docs/crafting.md) on one pool, what is left in the inventory, in the carried
   boxes (Track B4) and at home,
   so two items that need the same planks share them; a crafting table is added when a 3x3 recipe needs one.
   What the chain cannot craft is **smelted** when the smelter makes it (`SMELTS` in skills/food/smelt.ts:
   glass from sand, stone from cobblestone, smooth stone from stone, bricks from clay balls, ...), its input
   from the pool or itself smelted, crafted or got (smooth stone: cobblestone -> stone -> smooth stone). An ingot
   is left to `!get`, which mines and smelts it itself.
3. **Get**: a raw material the pool does not hold is got with `!get` when the catalog gathers, mines or hunts it
   (clay balls as `!get clay`, 4 a block; farming is not used: it never ends by itself).
4. **Cannot get**: the rest, with the reason (`no recipe and !get does not know it`; before the server's
   recipes arrived `no recipes yet`).
5. **Furnace and fuel**: a smelt needs a furnace: when none stands where `!smelt` looks and none is carried,
   one is added (crafted from 8 cobblestone by `!furnace`, which sets it down within 16 of home). Fuel burns 8
   smelts a coal or charcoal and 1.5 a plank or a log (the smelter's own `fuelValue`): what the pool holds is
   burned in the smelter's order (coal and charcoal, then planks), then logs, crafted into planks first when the
   recipe is known (a log as four planks smelts 6 items, as a log 1.5).

   A smelt of more than 8 items goes into up to 4 cookers of the bot's own, set down near home for it and picked up
   again: "A split smelt (Track SM2)" below.
6. **The reserve**: a throwaway kind (cobblestone, dirt, ...) brought or got also brings or gets what the
   reserve lacks, or the reserve would keep what came.

`!build materials` says the materials line, then the bill when something is missing, each line within one
chat reply (250 characters: the chat cuts a reply at 256; a long list goes on in the next line, split at a
`|`, `;` or `,`). Track B5: when that is more than 3 lines a summary is said instead and the whole is kept for
`!build more` ("Replies that fit the chat"). The cannot step names the reason once for all the items it covers
(`cannot get 2297 smooth_quartz, 364 moss_block (no recipe and !get does not know it)`). The e2e house with its raw
materials in a home chest, in full (5 lines: the chat gets the summary in the next section, then 2 pages):

```
materials for file house at 100 -60 20: 22 oak_planks, 15 oak_slab, 10 oak_stairs, 8 oak_log, 4 stone_bricks, 3 glass, 2 smooth_stone, 1 brick_block; need ...
bill for file house at 100 -60 20: oak_planks 22: have none; craft 22 from 6 oak_log | oak_slab 15: have none; craft 15 from 9 oak_planks | oak_stairs 10: have none; craft 10 from 18 oak_planks |
oak_log 8: have 8 at home | stone_bricks 4: have none; craft 4 from 4 stone | glass 3: have none; smelt 3 from 3 sand | ...
bill: from home: 24 oak_log, 3 sand, 30 cobblestone, 4 clay_ball; craft first 1 crafting_table; a furnace (8 cobblestone); smelt 6 cobblestone -> stone, 3 sand -> glass, 2 stone -> smooth_stone, 4 clay_ball -> brick; fuel 3 oak_planks,
8 oak_planks (from 2 oak_log)
```

## A split smelt (Track SM2)

`skills/food/split.ts`, `skills/food/smelter.ts`; decision [0099](decisions/0099-iron-age.md) addendum (2026-12-18).
One furnace smelts an item in 10 s, so `!smelt iron 64` stood more than 10 minutes by it. A `!smelt` of more than 8
items (typed, or a step of `!get`, `!build ... fetch` or the kit) is split across up to `smeltCookers` (4) cookers of
the bot's own, one per 8 items: 9 to 16 items in 2, 64 in 4 of 16 each. The rules:

- **Only the bot's own.** The cookers it set down itself and remembers (within 16 of home, still standing, not
  part of a machine) and the ones it sets down now. A furnace, smoker or blast furnace someone else set down is
  never one of a split's; 8 items or fewer still go into the one furnace where the cooker looks, as before.
- **Which kind.** The fastest that takes every input: raw metal and ore go into blast furnaces (5 iron ingots,
  3 smooth stone and a furnace each), food into smokers (4 logs and a furnace each), at 5 s an item, when the
  carried materials make all of them; else furnaces (8 cobblestone each, the 16 the night shell keeps left over).
  Carried ones are set down first. A blast furnace or smoker counts twice in the shares (64 raw iron in one blast
  furnace and three furnaces: 25, 13, 13, 13). At home (Track RF37) the materials the carried ones lack come out of
  the home chests first: cobblestone, logs, smooth stone and iron ingots, loose stacks only, never from a machine's
  chest (the owner's hopper smelter), a shulker box or a kind a running build keeps. With 16 cobblestone carried (the
  night shell's) and cobblestone at home, 64 raw iron go into 4 furnaces made from 32 of the home's.
- **Cookers the home chests hold** (Track RF57). At home, the blast furnaces, smokers and furnaces the home chests
  hold loose come before any craft: for each kind, fastest first, the carried ones, then the stocked ones taken out of
  the chests; only the cells left over are crafted. Stocked furnaces are used where no blast furnace or smoker is
  carried, stocked or can be made for all the cells. On the Realm a chest held 2 blast furnaces and 14 furnaces, and
  `!smelt raw_iron 12` crafted 2 furnaces and 2 blast furnaces from the home's iron; now it takes the 2 blast
  furnaces. They are picked up at the end like the crafted ones (the home unload stores them back). The one-furnace
  smelt takes a stocked furnace before it crafts one too.
- **The input from home** (Track RF57). At home, `!smelt <item> [n]` takes what it lacks of the item out of the
  home chests first (the count asked is the total: `!smelt raw_iron 12` with 4 carried takes 8; with no count and none
  carried, up to a stack), loose stacks only, and coal or charcoal for what it then carries when the carried fuel is
  short. On the Realm the idle unload had stored the 12 raw iron just mined, and `!smelt raw_iron 12` said `nothing to
  smelt`. Away from home it says where some is: `smelt: nothing to smelt (no raw_iron carried; 12 in the chests at
  home: ask me there, or !bring raw_iron 12)`.
- **Where.** Round one stand, the nearest by walk from home (at most 48 blocks' walk; from the bot without a home):
  the cells a crafting table may take (free, a natural full top under it), never the four beside the feet, with no
  container (the ender chest too), cooker, hopper, redstone or other machine part of the owner's within 2 blocks on
  every axis (a 5 x 5 x 5 cube round the cell: Track RF39; before, 2 across but only 1 up or down, so on the Realm a
  blast furnace stood 2 below and 2 beside a barrel in the house wall), no built block beside it or over it, and outside a build's box. **The cookers never close a way** (Track RF37): with
  them set down, the stand still walks home, and to within reach of every other cooker of the run, and no cell a walk
  near the stand passes is taken. On the Realm the old rule (the nearest stand by distance, within 10 blocks) took a
  stand 81 blocks' walk off in a 1-wide tunnel and set the furnaces at both ends: the bot was shut in a pocket of 3
  cells. Nothing is set down without a pickaxe to pick it up again (unless `smelterKeep`). With no such stand, or
  fewer than 2 cookers to be had: one furnace, and the start line says why.
- **Fuel shares.** Each cooker gets the fuel for its share as it is filled (the cooker's fuel rule). The split
  takes the most cookers whose shares the carried fuel covers: even shares first, then shares in whole coals (40
  items in 4: 10 each take 8 coal, 16, 8, 8 and 8 take 5), then fewer cookers; with fuel for no split, one furnace.
- **The run.** The bot opens one container at a time: it fills each cooker (fuel, then input) and closes it, a few
  seconds each, then waits by the one that is ready first, takes its output, fills it again when its share is more
  than a stack, and goes on to the next. The last take of a cooker takes the fuel left in it back too.
- **The end.** Every cooker set down for the smelt is dug and picked up, its drop collected, unless `smelterKeep` is
  on (they stay as the bot's smelter and the next split uses them); one that still holds something is left
  standing, said in the end line. A split stopped with `!stop` leaves its cookers with what is in them; the next
  split uses them and picks them up. The end line counts the cookers that smelted; one that dropped out first (not
  reached, did not open) is said apart (`out of the run: the furnace at x y z (why)`). A `!smelt` started near home
  (within 64) that ends more than 8 blocks from it walks home at once, as `!food` and `!repair` do (Track RF39; before,
  the bot stood at the stand until the idle walk home a minute later); not after `!stop`.
- **One furnace.** A `!smelt` with no furnace standing where the cooker looks sets one of its own down by the same
  rules (one cell, crafted from the home chests' cobblestone when none is carried) and picks it up after the smelt
  (`furnace placed at x y z (crafted) and picked up again`). Before, it went beside the bot, on the Realm 1 block from
  the ender chest, and stayed.
- **Its items are its own.** The input, the fuel and the cookers' materials of a running `!smelt` are claimed: the
  home chore's unload never stores them, also when it is finishing its deposit as the smelt starts (on the Realm it
  stored the 8 raw iron of a `!smelt raw_iron 8` and the smelt said `smelted nothing (0 s)`). A smelt whose input left
  the inventory before it ran says so: `smelt: nothing to smelt: I no longer carry the 8 raw_iron I had when asked`.

`!smelt` says the split at the start and the end, and why not when it uses one furnace. The start line says about how
long it takes (Track RF57: the items at 10 s each over the cookers, a blast furnace or smoker counting twice, and 15 s
for setting a split's cookers down and picking them up; the measured times below are within a quarter of it). With the
input out of the chests at home it plans the cookers as if the input were carried and adds 10 s for the take (Track
RF58; on the Realm `!smelt raw_iron 12` said no time and took 47 s):

```
smelting 64 raw_iron in 4 of my own furnaces (16 each), about 3 min
smelting 12 raw_iron in 2 of my own blast furnaces (6 each), about 45 s; 2 cookers out of the chests at home
smelting 12 raw_iron: 12 out of the chests at home first, about 55 s
smelted 64 iron_ingot in 4 of my own furnaces (166 s, fuel 8 coal); picked up 4
smelting 64 raw_iron; setting a furnace down first (one furnace: too little cobblestone for 4 furnaces (8 each, the night shell's 16 kept; none in the chests at home))
```

The reasons: `smeltCookers is 1`, `no pickaxe to pick my own furnaces up again`, `too little cobblestone for N
furnaces (...)` (no home, none or not enough at home, not at home), `no free spot for my furnaces within 48 blocks'
walk of home`, `the fuel I carry covers one furnace only`.

Raw food is a `!smelt` input too (`!smelt beef 32`: 4 smokers of 8).

Measured on BDS 1.26.60.6 (e2e `smelt-parallel`, home on flat ground with a furnace, a chest and a hopper of someone
else's 3 blocks off; the time from the command to the end line, the craft, setting down and picking up included):

| `!smelt` | one furnace (before) | split | |
| --- | --- | --- | --- |
| iron 64 (8 coal, cobblestone, a pickaxe) | 642 s | 184 s: 4 furnaces crafted, 16 each, 4 picked up | 0.29 |
| beef 32 (4 coal, cobblestone, logs) | 322 s (`!cook`) | 73 s: 4 smokers crafted, 8 each | 0.23 |
| iron 64 with 20 iron ingots and 12 smooth stone | 642 s | 110 s: 4 blast furnaces crafted, 16 each | 0.17 |
| iron 8 | 82 s | 82 s: the furnace by home, nothing set down | 1 |

The blast furnaces take 110 s against the furnaces' 184 s for 64 raw iron (the smelt itself 86 s against 166 s), for 5
iron ingots each that come back as the blast furnace (it is picked up again). The someone else's furnace was never
opened and nothing was set down within 2 blocks of it, its chest or the hopper.

In the Realm check's home hall rebuilt on BDS (e2e `rf37-smelt-home`, Track RF37: a hall of chests, the owner's hopper
smelter, the ender chest 2 off the home point and a 1-wide tunnel 10 blocks off): `!smelt raw_iron 64` with 32
cobblestone set 2 furnaces down round a stand 32 blocks' walk from home, 333 s, both picked up and the walk home after
(Track SM2: both ends of the tunnel, the bot shut in, as on the Realm); with 16 cobblestone and 256 in a chest of the
hall, 4 furnaces from 32 of the chest's, 182 s, all picked up; `!smelt raw_iron 8` with no furnace standing, one
crafted from the chest's cobblestone and set down 3 or more off the ender chest, 90 s, picked up again.

## Replies that fit the chat (Track B5, decision [0130](decisions/0130-build-replies-that-fit.md))

The chat sends at most 8 replies in 10 s and keeps 16 lines waiting for 60 s; past that a line is dropped
([chat-style.md](chat-style.md) "The reply queue"). Two lines of 250 bytes never join on the wire (the join limit is
480 bytes), so each takes a slot. A build file of 125 kinds made `!build materials` say 67 lines, and all were dropped.

**The budget**: a `!build` reply is at most **3 lines of at most 250 bytes** (`REPLY_LINES`, `LINE_BYTES` in
`skills/build/reply.ts`; bytes, not characters). 3 lines leave 5 of the 8 slots for everything else, and 8 build
commands typed at once (24 lines) still fit the 8 sent and the 16 waiting. An end line over 250 bytes goes on in a
second line; the fetch's first reply has 2 (the line about the boxes picked up may come before it).

**Whole when it fits.** A reply whose whole text wraps into 3 lines is said as it is (a small build's materials and
bill, the e2e strings). Otherwise a summary is said and the full text kept:

| Reply | Summary |
|---|---|
| `!build materials`, a build refused for its blocks | the totals (`9573 blocks, 125 kinds: 127 have (30 at home), 3273 to make or !get, 6173 cannot get (smooth_quartz 2297, ..., +103 more)`), the biggest items (`most: smooth_quartz 2297, stone_bricks 900, ..., +110 more`), the bill's steps (each step in full, else its biggest entry and `+N more`, else `N kinds`, whatever fits) with the refused and unknown counts; the refusal ends `(add fetch to get, craft and smelt them first; all: !build more)` |
| a fetch refused for what cannot be got | `build: nothing fetched: cannot get 6173 blocks of 108 kinds (no recipe and !get does not know it): 2297 smooth_quartz, ..., +101 more`, then the totals |
| the fetch's first reply | its steps, each as above |
| `!build files` | the files that fit, `+N more` |
| the plan line, the end line, `!build status`, `!build stop`, `!build resume` | the lists cut with `+N more` (`fire bedrock kelp +2 more: not placeable by the builder; +2 more reasons`); a line that still does not fit is cut in the third line with `... (+N more lines: !build more)` |
| a done line with no parts and no notes (Track RF58) | in the game chat `build file starter_house_west_of_oak: done, 192 / 192 placed in 62 s`: a copy's `_at_<place>` and the place said again, `0 skipped` and the rate left out; the panel and the log keep the whole line. Track RF59: a short line too (a fill's `done, 4 / 4 placed, 0 skipped in 8 s (29 blocks/min)`, 76 bytes, went whole) |
| the rate of a resumed build (Track RF59) | the blocks a minute of the cells this run did over this run's time: a resumed shed said `144 / 144 placed in 7 s (1154 blocks/min)` with the 118 placed before the resume counted |
| the start line (Track RF59) | every build's start line says about how long it takes (`building fill 4x1x1 glass: 4 to place; about 2 s`), a `!build fill` too; a fetch's steps line ends with the whole job's estimate (`...; about 40 s in all`) |

Every list that leaves something out says `+N more`, and every summary ends with `(all: !build more)`. The e2e house
(65 blocks, 8 kinds, its raw materials at home):

```
materials for file house at 100 -60 20: 65 blocks, 8 kinds: 8 have (8 at home), 57 to make or !get
most: oak_planks 22, oak_slab 15, oak_stairs 10, oak_log 8, stone_bricks 4, glass 3, smooth_stone 2, brick_block 1
bill: from home: 30 cobblestone, +3 more; craft first 1 crafting_table; a furnace (8 cobblestone); smelt 6 cobblestone -> stone, +3 more; fuel 8 oak_planks (from 2 oak_log), +1 more (all: !build more)
```

**The full text** of the last reply of each topic (materials, refused, fetch, files, plan, status, end, stop, resume)
is kept by the controller, wrapped at 210 bytes (`FULL_BYTES`: room for the page note), at most 400 lines. It goes:

- to the chat by `!build more [page]`, 3 lines a page (`... (page 1 of 9: !build more 2)`; the last page ends `(page 9
  of 9)`), the last topic kept; `!build materials <build> more [page]` and `!build files more [page]` keep and page
  through those directly;
- to the log once, as INFO lines: `build: materials for file house at ...: the full text, 27 lines (!build more pages
  through it)`, then `build: [1/27] ...`; the same text kept again is not logged again;
- to the panel: `GET /api/build` answers `{ "texts": [{ "topic", "title", "lines", "at" }] }`, the newest first
  ([panel.md](panel.md); no card shows them yet).

In the full materials text each fact is said once: the totals and notes, the refused blocks with their reasons, the
bill's entries without those nothing has or makes (the cannot step names them), the bill's steps, the unknown blocks
grouped by reason. For the 125-kind file that is 27 lines (9 pages) instead of 67.

## Fetch (Track B2)

`!build ... fetch` works through the bill one command at a time, through the chat's own handler as the owner
(the replies are each command's own), and makes the bill again after each command:

1. what cannot be got stops it before any command;
2. each take from the home chests: `!bring <item> <n> home` (the trip ends at home);
3. each raw material: `!get <item> <n>`;
4. a craft of a build item that the chain can craft now from what is carried, an item another one is made
   from last (the planks after the stairs and slabs that use them): `!craft <item> <n>` (the table is crafted,
   set down and picked up by `!craft`);
5. the fuel's planks: `!craft oak_planks <n>`;
6. the furnace: `!furnace`;
7. a smelt whose input is carried, the deepest first: `!smelt <input> <n>` (at most 64 a command);
8. then the crafts that waited on smelted items (stone bricks from stone, a bricks block from bricks) come up
   in 4 on the next bill; when nothing is missing the build is planned again and started.

Track B4: with carried shulker boxes the boxes handed over are picked up first, and a take out of the boxes comes
before each craft, the furnace, the fuel and each smelt whose materials are in them, a stow into them when the
inventory runs short of room ("Shulker boxes").

Track B13: with the home chests' loose stacks known, step 2 is one step for every kind that fits (`take from home: 24
oak_log`, then `take from home: 3 sand, 30 cobblestone, 4 clay_ball`), not a `!bring` a kind; a round of a large build
gets (step 3) only after its takes and crafts and only while the build lacks what it asked for; a round that reaches
its 40 commands with that in hand ends and the build goes on ("Rounds for a furnished part").

The fetch is a **user process** (named `build`, like the build it starts): each command's own process
pre-empts it and it gets control back in between, so the home chore (which runs only without a user process)
does not unload what one step brought before the next uses it. `!build status` says the step (`build: fetching
materials for file house at ...: step 7, !smelt cobblestone 6 (25 s; 140 s in all)`), and `!status` lists it.
`!build stop` ends the fetch (the running command's own process is left to its command; `!stop` ends both), a
death drops it. It stops with a line when a command changed nothing (the same command with the same inventory
twice), when nothing can be done from what is carried (`nothing to do from what I carry (cannot craft 4
stone_bricks yet: 4 stone_bricks needs 2 more cobblestone); left: ...`), after 40 commands or after an hour; a command that started
no process within 3 s counts as done. The line says why the command changed nothing when its job said it, and why the
walk home to try it there failed (`!get gravel 2 changed nothing (got 0 of 2 gravel: ... inside the protected area
round home); no walk home from here (unreachable)`).

Each fetch (and each round) first probes again the home chests that were marked unreachable from somewhere else than
where the bot stands now, more than 8 blocks off (Track RF56), before its first bill counts the home stock: a mark says
only that no walk from that spot got there. With the chest read, what it holds is taken (`take from home: 4 glass`), not
made (`!get 4 sand`, a furnace, `smelt 4 sand -> glass`).
A scan from a spot only a walk from home gets out of (a pit, a closed room) marks nothing: the chests it could not
walk to are left for a scan from elsewhere. Marks made from a spot near where the bot stands now are probed again as a
group when a way from here reaches the nearest of them (Track RF58: on the Realm a fetch ran from 4 blocks beside
the trench its marks were made in and kept them all), and the line says what came of it (`build: before the bill: 3
marked unreachable from elsewhere probed again: 3 read, 0 unreachable`, or `I am shut in at x y z: no way out without
digging`). Before, a fetch read the home chests from a trench the build had dug and
marked all 17 unreachable for an hour; the next round felled three trees up to 170 blocks off for 12 oak logs while a
home chest held 128, and walked 170 blocks home for 2 sand while another held 128 glass.

The probe asks only about the marked chests whose last read holds what the bill lacks: first those holding the blocks
themselves, then, while those fall short, what they are made of, nearest first until that is covered, and it plans the way rather than walking there: a plan that finds the
way clears the mark and the chest's last read counts (`2 marked unreachable from elsewhere probed again: 2 reachable by
plan, 0 read, 0 unreachable`). When there are any, the job's line with its estimate comes first (`build wall 10x4
glass: 2 home chests marked unreachable hold what it lacks: probing them before the fetch; about 40 s in all`). Track
RF59: on the Realm a `!build fill` of 4 glass said nothing for 33 s while it walked to and read all 17 marked chests.
Track RF60: one pass over both, nearest first, took the chest of sand, met the sand and left the chest of glass marked;
the bill then planned to smelt the sand.

The wood a craft of the fetch uses (the planks of a chest, a crafting table, sticks) comes from what is carried or
stocked: spare logs or planks of a kind the build does not place first, then the build's own kind (the next bill takes
more of it), and a kind none of which is carried, at home or placed by the build only when nothing else can be had.
Before, the round planned its chest and table of mangrove planks (Bedrock has recipes of their own for them) with oak,
spruce and cherry logs at home, gathered for 139 s with no mangrove tree near, and stopped.
The take from home brings those spare logs with the rest (Track RF58, bill.ts `Bill.craftUses`: what the craft steps
use is taken in the same take as a craft's inputs); before, the fetch's line said `from home: 1 spruce_log` while the
take left it, and the crafts used the build's oak.

## Large builds (Track B3, decision [0128](decisions/0128-builder-at-full-size.md))

### Size

A build may have up to 262 144 cells (`MAX_BUILD_CELLS`: a structure file of that many blocks, a box of that
volume). One over 4096 cells (`SECTION_CELLS`), or one whose blocks do not fit in the inventory, is a **job**
(`skills/build/job.ts`) of sections:

- **Sections.** Place builds in bands of whole layers from the bottom up, each at most 4096 cells; a layer larger
  than that in even strips across its longer side (as few as fit), the farthest from the bot first. The blocks every
  build places last (power sources, doors, beds, tall plants: "Block states") are sections of their own at the end.
  Clear and replace in slabs of whole layers from the top down.
- **Planned one at a time.** A section is planned when the one before it is done, on the world as it is then (so it
  stands on what the last one built), in the planner worker (`skills/build/worker.ts`, started through `startWorker`;
  the main thread if the worker fails) on a snapshot of the section's area (its cells plus 3 sideways, 8 below, 4
  above; at most 4 M cells). Only the running section's plan is kept: the memory a build takes is one section's plan,
  its snapshot while it is planned, and one bit a cell for the progress.
- **The sweep.** A cell a section skipped (out of reach then, its support in a later section) gets one more try at the
  end, and the states that follow the neighbours (a fence beside the next section) are read again then.
- **The whole bill first.** `!build ... fetch` checks the bill of the whole build before anything (what cannot be got
  refuses it before any command); a build taller than 4 counts the scaffold blocks of one tall section (24) too. Without
  `fetch` a build whose blocks are not all there is refused as before.
- **Fetch rounds.** Out of a block on the ground, or short of one at a section's start, the job ends `restock` with
  its place kept; the controller runs a fetch round for the next stretch (what the running section has left that fits
  in the free slots, less a margin of 4, and the boxes' room; Track B9: never the sections after it, "What a fetch
  round gathers"; the bill's `!bring ... home`, `!get`, `!craft`, `!smelt` as in "Fetch"), then the bot walks back near its next
  stand (when farther than 16) and goes on at the same step. On a column top a missing block leaves the cell for the
  sweep (the bot never walks off a column to fetch). A worn-out scaffold tool asks a round too ("Scaffolding"): the
  round brings the tool first. A command of a round that changes nothing away from home (more than 6 blocks) is
  tried once more at home (a craft at a column's foot inside the build found no free cell for its table). At most
  100 rounds; a round that brings nothing new stops the build with its reason, the scaffold blocks out coming down
  first.
- **Replies.** `building file castle at 38247 -60 37996: 5801 to place in 2 sections; fetching in rounds as it goes`;
  `!build status` adds `, section 1 of 2, 3 fetch rounds`; the end line `build ...: done, 5799 / 5799 placed, 0
  skipped in 2582 s (54 blocks/min) (2 sections, 5 fetch rounds), 889 scaffolds placed / 889 removed`. The time and
  the rounds are those since the last resume (a resume is a new job on the progress); a cell found in place when a
  section is planned (a burst's last clicks as a stop came) counts as there, not placed, in both numbers. The log has
  each section's plan (`build: section 2 of 2 (1833 cells): 1833 to do, 0 already, 0 skipped, 889 scaffolds (peak
  22), 2031 steps in 5856 ms`), each round and the runner's time by kind.

### Height

- **Columns up to `buildColumnMax`** (default 6, at most 32). A fall from the top of a column costs its height less 3
  in health, so the default stays at the old builder's 6; a tall build sets it first (`!set buildColumnMax 28`: the
  e2e castle's tower is 25 high). The rules that keep a tall column safe:
  - the bot goes up and comes down its own column only, landing on each block; a column's top is never walked to or
    from, and the bot never steps off it;
  - while the bot stands on a column it put up, `Skills.onScaffold()` is true (decision 0051's rule): combat strikes
    without stepping and sneaks, the flee comes down first, and nothing else walks it off;
  - no stand of the build, on the ground or on the build's own blocks, is beside a drop deeper than 3 (the fall that
    costs no health; `safeEdge`, in the planner and in the runner's stand choice);
  - `!build stop` with scaffold blocks out takes them down (the bot first, from the column it stands on), in a
    process of its own; a death drops the build as before; a restart leaves them, recorded (see "Resume").
  - a cell of the build whose place, dig or replace was under way when the stop came and that holds what the plan
    wants once the step comes back is counted as done (`build: the torch at x y z landed after the pause: counted`,
    runner.ts `lateCell`, Track RF58): on the Realm a torch landed 25 ms after `!build stop`, the stop line said one
    placed less and `!build resume` ran its step again.
- **A column is kept and grown.** On a column the bot places from its top every ready cell it reaches, the layers
  above too; when the next cell is out of reach it grows the column by up to 3 blocks if that reaches it, and comes
  down only when nothing more is in reach (or support scaffold blocks of the layer wait to be dug from the ground).
- **A new column's height** is chosen by what its top reaches: among the bases within 2 of the cell and the heights
  that reach it (up to 4 above the least), the top that reaches the most cells still to place, less 0.75 a block of
  height (a block whose states the click chooses counts only from a top that gives them with a natural view). On the
  e2e castle this halved the scaffold blocks of the tall section (2 247 to 1 134 on the planner) and the walks (858 to
  573).
- **The build's own blocks** are stands like the ground as soon as they are placed (a floor, a wall top within the
  reach rules); a roof is built from columns beside it, never from its slopes (a stair's top is not a full block). Its
  ladders are climbed and its doors passed by the plan's walks, and with `buildRise` the column the bot stands on rises
  with the build ("Tall builds").
- **Clear and replace use columns too:** a cell out of reach from the ground is dug (or replaced) from a column top,
  which comes down after.

### Resume

Every build keeps its progress in `<config dir>/build/<server>.json` (`skills/build/progress.ts`; memory only with
`--no-config`): the command's words and the feet it was typed at (so `~` and a file's anchor come out the same), the
label, a structure file's name and SHA-256, the targets' box, the cells done as a bitset over the box, the scaffold
blocks out, the owner who started it (the fetch's commands run as them) and the state: `running`, `stopped` (`!build
stop`, a death, a stop) or `done`. It is written atomically (a temp file, then a rename), at most every 10 s while cells
are done, within 1 s of a scaffold block going up, and at once when the state changes.

- **`!build resume`** goes on with the last build: the file must be the same (its hash), and every cell marked done
  is checked against the world first: air again is placed again, another block is left and reported (never dug:
  someone changed it), so the reply says what it found (`resuming build ...: 1474 of 5801 done; 2 changed since, 1 air
  again (placed again): 36968 -60 38508 air, 1 another block (left): 36970 -59 38510 stone`; each count gives its own
  examples since Track B19).
- **A build that ended with cells left** (Track B13): `done` with fewer cells done than it has (skipped: out of
  reach, a block in the way) resumes too and tries them again; with every cell done the reply is `build: ... is done
  (nothing to resume)`. A design's or a preset's dig out that is done goes on with the parts not done (Track RF56: its
  site work, then its structure), as `!build design <name>` would; before, it answered `[dig out] is done (nothing to
  resume)` while the site work had not begun.
- **A restart.** A build `running` when the bot went away goes on by itself once it is back (`buildResume`, default
  on): 5 s after it spawns, alive, and when no command of its own runs (a `!goto`, a `!chests scan` the owner typed
  goes first), and only within 128 blocks of the build's box sideways (`AUTO_RESUME_NEAR`): back farther away (a
  respawn at the world spawn, a server that kept no position) it says `build: ... was running when I went away, but
  it is 53919 blocks away: !build resume goes on` and walks nowhere by itself. With `buildResume` off it waits for
  `!build resume`, or for the setting turned on later in the session. The scaffold blocks it left are dug first, the
  column under its feet first (it comes down the way it went up), then the others, each from the ground; a scaffold
  cell that holds something else now is forgotten. What it carried must still be carried: a server that gives a
  returning player an empty inventory leaves the build to fetch it all again from home, and what it was carrying is
  gone.

### Speed

- **Where the time goes.** The runner counts its time by kind (walk, place, dig, pillar, collect, wait, refill, fetch)
  and logs it at the end (`build: time walk 35 s, place 17 s, wait 4 s (31 walks, 0 retries)`). Before Track B3 a
  75-block fill spent 35 of its 55 s walking between stands and 17 s placing one block at a time; after, it takes
  10 s, and the 734-block hall of "Tests" 221 s instead of 1 103 s ("Measured (Track B3)").
- **The server's place rate** (e2e build-rate: one stand, 48 free cells round it, each with a block under it to click):
  the PlaceSkill one at a time, as the builder did, 0.21 blocks a tick (0.27 without its look ticks); raw clicks
  without waiting for the answers 0.94 a tick at 1 a tick, 1.7 at 2, 3.0 at 4, 4.8 at 8 and 6.9 at 16, every click
  accepted. A click with the held item's old count is refused (the bot counts its stack down itself), and a block
  clicked on one placed in the same tick is taken when the click names the new block.
- **One stand places all it reaches.** The planner picks a stand by the cells of the layer it reaches (each one worth
  0.6 blocks less of walk, `COVER_WEIGHT`, among the 16 nearest stands) and then places
  every ready cell from it, the farthest first, and the cells of the 4 layers above it reaches that stand on a block,
  before it moves on; a column top does the same for every layer it reaches. Then the next cell is the one nearest
  the bot, and a cell out of reach waits for the rest of its layer ("Order rules"). On the planner (flat world, the
  e2e castle of 5 801 blocks in its two sections, stand-to-stand walking): 421 stand moves and 6 437 blocks walked
  with 86 cells skipped out of reach before these two rules, 514 moves and 2 458 blocks with none skipped after; the
  e2e hall (734 blocks) 89 moves, 612 blocks and 20 skipped before, 83, 326 and none after. The layers above alone
  (before the nearest-cell rule) took the castle's low section from 387 stand moves to 262.
- **Bursts.** The plain blocks one stand reaches (the same item, the same column top) go in one `placeMany` call,
  `buildBurst` clicks a tick (default 4, at most 16 a burst; 0: one at a time as before); each step then finds its
  block there and is verified like any other (one tick of wait for the burst, not one a block); a click the server
  refused is placed again the usual way. Blocks whose states the click chooses stay one at a time (their own look and
  verification).

## Shulker boxes (Track B4, decision [0129](decisions/0129-builds-from-shulker-boxes.md))

A build can be fed from shulker boxes alone: boxes of the build's blocks, or of what they are made from (logs, sand,
cobblestone), and `!build ... fetch` crafts and smelts what the build places out of what the boxes hold, as it does from
the home chests. The box work is the task's `Supply` (docs/home.md "Supply"), under the home logistics' lock.

- **Boxes handed over.** `!build ... fetch` first picks up the shulker boxes lying within 8 blocks of the bot
  (`HANDED_RADIUS`; the owner dropped them for the build) and says `build: picked up 8 shulker boxes lying near me (8
  carried now)`; with none lying there it says nothing. A box put in a home chest is home once the chest is read
  (`!chests scan`): the bill counts what it holds, and `!bring` brings the box itself (the home's own rule, docs/home.md
  "bring"), which is a carried box from then on: the materials come out of it on site.
- **One pool.** The bill counts the usable inventory, then everything the usable carried boxes hold (not the
  fireworks box; `bot_loot` boxes do), then the home chests, as one pool: the crafting chain makes planks, stairs and
  slabs from logs in a box as from logs carried, and the smelts take sand out of a box as out of the inventory. What
  the making takes out of the boxes is the bill's first step (`bill: from my boxes: 236 oak_log, 26 cobblestone; craft
  first ...`). A throwaway kind taken out of a box (the furnace's cobblestone) takes what the reserve lacks with it.
  Only what the crafter was given can be used up: an item it keeps (a shulker box or a tool in a home chest) stays in
  the pool (before, it counted as used and the fetch brought the box home: `!bring orange_shulker_box 1 home`).
- **The fetch's box steps.** Besides `!bring`, `!get`, `!craft`, `!furnace` and `!smelt`, a step of the fetch (and of
  a fetch round) can be `take out of my boxes: 64 oak_log, 4 sand` or `stow into my boxes: oak_stairs, oak_planks`:
  - a take brings what the next craft (its inputs), the furnace (8 cobblestone), the fuel or the next smelt (at most
    64) needs, before that command;
  - a craft whose inputs come out of the boxes is cut to what the inventory holds with 3 slots kept free (its inputs
    and every step's output, in stacks: 36 stairs need 54 planks from 14 logs, 4 slots), so the crafter never runs
    out of room mid-craft (where it would drop the grid); the rest comes in the next take and craft;
  - with fewer than 8 slots free the build items the fetch has finished go into the boxes first (never a throwaway
    kind, a craft's or a smelt's input or the fuel), so what a round made and the inventory cannot hold goes back
    into a box;
  - each box step is a user process of its own (`build-boxes`: it pre-empts the fetch's process, which gets control
    back after it), says one log line (`build: fetch for ...: took 64 oak_log out of 1 box`), and when pre-empted
    runs again for what is left. `!build status` names it (`step 3, take out of my boxes: ...`).
- **A round's fit counts box room.** A fetch round brings what fits in the free slots plus the free slots of the
  carried boxes (the log says both), so what the round makes beyond the inventory can be stowed. Track B9: what is
  had already (carried or boxed) costs no slot, and the slots a park would free count as free.
- **The runner loads the stretch ahead.** On the ground, at a section's start and after each fetch round, the runner
  takes out of the boxes in one go (`Supply.takeMany`: each box holding any of it set down once, the one holding the
  most first) what the next steps place, as far as it fits in the free slots less 4 (and the throwaway reserve's
  share of a throwaway kind); when the take needs more room than there is, the loose build items that stretch does
  not use go into a box first (`Supply.stowMany`). Before a column the column's blocks are loaded the same way. Out
  of a block later it refills as before ("Carried shulker boxes" in "Materials").
- **Where a box goes.** On a free cell beside the bot (no block, no liquid, the cell above it free, a full block under
  it: never over a drop), never on a cell of the build (every section's, done or not; a clear's or replace's whole
  box), on a cell of a scaffold column or a planned stand of the running section, or under one of them. With no such
  cell beside the bot (beside a wall, among stands) it walks to the nearest stand within 6 that has one and tries once
  more; Track B9: with none within 6 (deep inside a wide build, every cell round the bot a cell of a later layer), the
  nearest within 32 sideways and 12 below, and a fetch round's box step goes `LAND_MARGIN` outside the build's box
  ("What a fetch round gathers").
- **Only where its drop stays in reach** (decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md)). A
  dug box pops out a little sideways, so a cell takes a box only when each of its 8 neighbours stops the drop (a block
  with a collision box) or has a floor at most 3 below the box's floor (`BOX_DROP_FALL`), with no water or lava and
  nothing unloaded on the way (supply/boxes.ts `boxDropSafe`). This holds for every box job, the home chores' and
  `!bring`'s too. A column top or a 1-wide strip at height has no such cell (`no free cell for the box next to the bot
  (none where its drop stays in reach)`); a wide floor of the build at height has them away from its edges. The bot
  up over a drop with none near walks down to the nearest stand on the ground a walk reaches (steps up of 1, drops
  of 3, 24 sideways), or with no such walk comes down the job's way down ("Scaffold the build hides"), and tries again.
- **No box left in the world.** The progress file records every box set down and not yet picked up (`boxes`: standing,
  or broken and lying on the ground), saved before the box's place request goes. `!build stop`, a stopped fetch and a
  build's end pick the boxes up in a process of their own once the work has wound down (`stopped build ...: 612 / 2348
  placed, 0 skipped; picking up 1 shulker box`). A resume (`!build resume`, or by itself after a restart) adopts the
  boxes the file names and picks them up before it builds anything (`resuming build ...: 612 of 2348 done; 1 shulker
  box left out (picked up first)`); a recovery still waiting when the resume comes gives way to it. A box not found
  where it was left (a player took it) is given up with a line in chat, as before (docs/home.md). Empty boxes are
  kept, never dropped.
- **A pickup is the box gained** (decision 0167). A box counts as picked up only when the boxes carried went up by
  count and a box of its kind, name and contents is carried more often than before; a carried box that only changed
  slots (the keeper's hotbar move, a resync) is no pickup. Before, a new slot index counted, so a pickup that gained
  nothing could be logged `picked up on the second try`.
- **Where it fell.** A box not picked up round its cell is looked for where its item lies: a shulker box item within 8
  blocks sideways (`DROP_LOOK`) and not above the cell, the nearest first (`the box left at X Y Z (its drop 12 below):
  picked up on the second try`). Right after any box work the runner walks to a box left within 32 blocks
  (`FALLEN_NEAR`), down first when it stands up on the build, before it places anything else.
- **A box lost is an alert.** What a box holds is noted when it is set down and each time it is closed. A box given up
  says so as an alert with what it held (`build ...: lost a shulker box at X Y Z (not found where it fell), holding
  1664 blue_terracotta: my materials are counted again without it`); the next bill counts only what is there, and a
  kind that is now short is said ("Short of a kind").

## Map art (Track B7, decision [0132](decisions/0132-map-art-builds.md))

A map art is a structure file meant to be seen on a held map: a picture of blocks laid one per column over whole
128 x 128 map squares, often staircased (each block up, level or down from the one north of it, for the map's three
shades), with one extra row on the north side (the **noob line**: the blocks the first row's shading is measured
against). A Java Litematica map art of 2 x 2 maps is one region of 256 x 145 x 257: 9.5 M cells, 65 792 blocks.

Map arts can ship with the bot as built-in files ("Formats"): any install builds them by name with no file copied, and
a user's file of the same name takes their place. A built-in map art uses only blocks whose map colour is the same on
Bedrock as on Java (`MAP_COLOUR_DIFFERS` refuses the rest), so it builds without `skip unknown`.

### Reading it

| Limit | Value | Why |
|---|---|---|
| `.litematic` region box (`MAX_SPARSE_VOLUME`) | 16 Mi cells (dense formats: 4 Mi) | a map art's box is mostly air: 2 x 2 maps at 145 high are 9.5 M cells |
| unpacked NBT of a `.litematic` (`MAX_SPARSE_NBT_BYTES`) | 16 MiB (others: 64 MB) | the memory guard: the parsed NBT costs about 9 bytes of heap a byte (the map art's 6 MB of longs: 55 MB); 16 MiB stays under about 150 MB |
| blocks read (`MAX_READ_BLOCKS`) | 524 288 (twice a build's 262 144) | counted before any block is kept: a file a little over the build limit is still listed with its count |
| progress box (`PROGRESS_MAX_CELLS`) | 16 Mi cells, the bitset deflated in the file past 64 KiB | the map art's box is a 1.2 MB bitset (9.5 M cells), mostly zeros: deflated, the file stays small |

The cells are read from the packed longs as 32-bit words (no BigInt a cell). Measured on the PC (node 24): the map art
read in 172 ms, a peak of 77 MB of heap, 11 MB kept.

### Sections

A build whose footprint is wider than a section, more than 3 layers high and at most 2 cells a column on average is
**sparse**: its sections are tiles of 32 x 32 columns at every height (`TILE_SIDE`), in rows back and forth from the
corner nearest the bot (the next tile beside the last), each low to high; the sweep the same way. Bands of whole
layers (the dense rule) spread one section over the whole footprint: minutes of planning each and the bot walking end
to end. A tile plans in 1 to 25 s in the planner worker.

A block with nothing beside it to click against (a staircase block high over open ground) is placed from a scaffold
column next to it: from the column top a scaffold block is set beside the cell, the cell placed against it, that block
dug again, then the column. Columns are at most `buildColumnMax` high (32 at most): a map art needs it set high
(`!set buildColumnMax 32`). Blocks higher than a column reaches are skipped (`no support`): the builder does not stand
on the art's own staircase (the drops beside it are deeper than 3), and it does not flatten the art or change its
blocks. A layer's cells out of reach are retried at most 8 rounds (`LATER_ROUNDS`).

### The map grid

`!build file <name> map [x z | x y z] [valley] [skip unknown] [fetch]` puts the file's first (north-west) map square on the
game's map square holding x z, or the bot's feet. A scale-0 map covers x and z from 128 k - 64 to 128 k + 63, centred
on 128 k: Java's grid, and measured the same on Bedrock (BDS 1.26.65.1: maps made with an empty map at six places, on
both sides of a square's edge and at negative coordinates, came back with their origin at 128 k). A file one row
longer than whole maps (`size.z % 128 == 1`) has the noob line, and it goes just north of the first map row. Without
a y, every column's lowest block goes one above that column's highest block that is not air (water counts; since
Track B8 plants and tree parts do not: a plant is built over, a tree is refused, see "Valley"); every column of the art must be loaded, or the reply says how many are not (`map: the ground of 16
of 65792 columns is not loaded (stand nearer the art's middle, or give x y z)`): standing at the art's middle of 2 x 2
maps, 16 of its 65 792 columns were out of sight on the test server. The reply names the corner and the maps:
`building file art map at 1984 -60 -65 (2x2 maps from 1984 -64, noob line north): 65792 to place in 72 sections`. The
progress keeps the chosen corner and y: a resume does not read the ground again (the art stands on it). No rotation.

### Bedrock map colours

Measured on BDS 1.26.65.1 (e2e build-mapart): 98 kinds set on flat ground level with the block north of it, 1 and 3
higher and 1 and 3 lower, read from a map's pixels. Bedrock shades like Java: the base colour x 220/255 when level,
x 255/255 when higher and x 180/255 when lower (steps of 1 and 3; Track B8 found that a step of 1 shades at only one
parity of x + z: see "Valley"). Every map art palette block measured shows Java's
colour (the wools, terracottas, concretes, planks, stone, deepslate, diorite, clay, dirt, sandstone, iron and raw iron
blocks, mushroom stem, verdant froglight, ...), except:

| Block | Java map colour (higher) | Bedrock (higher) | Candidates (not substituted) |
|---|---|---|---|
| `grass_block` | 127,178,56 | biome tinted (145,188,88 in plains) | `slime` (127,178,56 on Bedrock) |
| `oak_leaves`, `spruce_leaves`, `birch_leaves` (and the other leaves) | 0,124,0 | biome tinted (63,92,24 / 52,82,52 / 69,90,46 in plains) | none measured |
| `purple_concrete`, `mycelium`, `amethyst_block` (and the purple wool, carpet, concrete powder, shulker box, budding amethyst) | 127,63,178 | 153,90,205 | none measured; the nearest: `magenta_concrete`, `purpur_block` (178,76,216) |

With `map` these are refused like unknown blocks (`art: 2 blocks have no Bedrock block or map colour: purple_concrete
x 2 (another map colour: Bedrock's purple is lighter)`); `skip unknown` builds without them. Blocks with no Bedrock
block at all are the Java reader's unknown blocks ("Unknown blocks"). Dirt next to grass turns into grass on a random
tick, so a map art builds its dirt pixels as coarse dirt (next part).

### Pixels by map colour (Track B31, decision [0160](decisions/0160-scaffold-the-build-hides.md) addendum 2)

On a live 2 x 2 map art the dirt pixels turned into grass: the ground's grass beside the art spreads onto a dirt top in
the light on a random tick, and from there to the dirt pixels beside it. On a map grass is green and dirt brown. The end
check could not see it: it took grass for the dirt placed, a rule meant for houses (decision 0135: a resume of a house
found 180 such cells).

- **A pixel is right by its map colour.** A map art's column top is right when it is the block the art wants (lit or
  powered alike), or another block with the same Bedrock map colour (`MAP_COLOURS`, `mapart.ts pixelRight`):
  `jungle_planks` or `packed_mud` on a dirt pixel is right, grass on it is wrong. A kind whose Bedrock colour differs
  from Java's (grass, leaves, the purples) matches only itself. A block the game turns into another (dirt) is never
  right for another block's pixel. Other builds keep the house rule: grass where dirt was placed is the dirt placed.
- **Dirt pixels are built as coarse dirt.** It has the same map colour, and grass never spreads to it. The plan swaps
  the block in (`MAP_STABLE`). The file stays as it is, and the hidden cells under a top and a valley art's supports
  keep their own blocks. Dirt is the only block in the colour table that the game changes on an open top: raw copper
  does not oxidise and packed ice does not melt. Grass, leaves and mycelium are refused for their colour anyway. The start line, the materials reply and the status each say it once: `dirt pixels built as
  coarse_dirt (same map colour; grass does not spread to it)`.
- **Coarse dirt is crafted:** 2 dirt and 2 gravel make 4, a 2 x 2 recipe that needs no table. The bill gets gravel
  with `!get gravel` or from the home chests, like any raw material. For an art with 1 806 dirt pixels, the bill makes
  452 crafts from 904 dirt and 904 gravel. Each dirt or grass pixel the bot digs drops a dirt, so an art that is
  already built mostly needs gravel.
- **An art built before is fixed on `!build resume`.** Every dirt pixel the progress marks done, whether it is grass
  now or still dirt, stays done and is counted on the resume line: `; 16 dirt pixels to build again as coarse_dirt
  (same map colour; grass does not spread to it)`. The end check's pixel rounds then dig each one and place coarse
  dirt. The end line counts them: `map pixels: 128 checked, 16 fixed (16 dirt pixels made coarse_dirt)`.

Measured on BDS 1.26.60.6 with e2e build-dirt (`BUILD_DIRT=1`), flat and peaceful:

- **Colours.** On a map, level with the block north of them, dirt and coarse dirt both show 130,94,66. That is dirt's
  Java colour 151,109,77 times 220/255. Grass shows 125,162,75 (plains).
- **Spread.** The random tick speed was raised to 200 for 60 s. Every cell with grass round it was counted, both level
  with the ground and one block above it. Grass took 16 of 16 dirt cells and 0 of 16 coarse dirt cells.
- **A flat art of 16 x 8 with 86 dirt pixels**, fetched from a home chest of dirt and gravel, with the rest of the
  blocks carried.
  - Before, dirt was placed and the end line said `map pixels: 128 checked, 0 fixed`. Two pixels were already grass at
    the end. After 60 s at random tick speed 200, all 86 dirt pixels were grass. Six were set back to dirt and the art
    was resumed. The resume said `128 checked, 0 fixed`, and 86 cells still differed.
  - After, one fetch round took dirt and gravel and crafted 86 coarse dirt (`craft coarse_dirt 86`). The art was built
    with 0 cells different, and 0 pixels were green after the same 60 s. Six pixels were then set to grass and 6 to
    dirt, and the art was resumed. The resume said `12 dirt pixels to build again as coarse_dirt (...)`, and the end
    line said `map pixels: 128 checked, 12 fixed (12 dirt pixels made coarse_dirt)`. Each part had one dig section and
    one place section, and afterwards 0 cells differed.

### Far away

A map art far from home (say 10 000 blocks) is reached by a trip (flight or teleport) that is Track B6's; the build
itself fetches from the carried shulker boxes (Track B4) and goes home only for what they lack: with boxes holding the
whole bill it never walks home.

Blocks that fall (sand, red sand, gravel, concrete powder, anvils, `GRAVITY_RE`) are placed only on a block that stays
(bottom up, as every build is): one over air or over a scaffold block is skipped (`it falls (nothing under it)`). Before
Track B7 the planner could place one against a side neighbour (a support chain's last block), where it would fall. A staircased map art of sand or concrete powder
is therefore mostly skipped (each block needs a permanent block under it, which the file does not have); the map art
measured has no falling blocks.

### Valley (Track B8, decision [0133](decisions/0133-valley-map-art.md))

`!build file <name> map [x z | x y z] valley [skip unknown] [fetch]` builds the same map from a much lower staircase.
**Shading on Bedrock.** Both games shade a pixel by e = dy x 4/5 + ((x + z) & 1 - 0.5) x 0.4, dy the block's height over
the block north of it: higher when e > 0.6, lower when e < -0.6, else level. A step of 1 lands exactly on 0.6 at one
parity; Java's doubles come out a hair over it (every step of 1 shows), Bedrock's do not. Measured (BDS 1.26.60.6, e2e
build-mapart with `BUILD_MAPART_SHADE=1`: stone over flat grass, 24 pixels a case, both parities):

| Step | x + z even | x + z odd |
|---|---|---|
| +2, +3 | higher | higher |
| +1 | **level** | higher |
| 0 | level | level |
| -1 | lower | **level** |
| -2, -3 | lower | lower |

So a Java map art built as it is shows the wrong shade on a Bedrock map wherever a step of 1 falls on the wrong
parity: 22 083 of the 65 536 pixels of the 2 x 2 map art (34 %). `stepShade` (mapart.ts) is the rule.

**The re-height.** A pixel's shade depends only on its step to the block north of it, so each north-south strip (one x)
is re-heighted on its own to the least heights whose Bedrock shades are the ones the file means (the sign of its steps):
a rise or a drop of 1 where the parity shows it and 2 where it does not, and a level step either the same height or a
step of 1 the map shows level (up at an even x + z, down at an odd one). A backward pass gives every block the least
height the steps after it need, a forward pass sets each block to the least its step from the block before allows;
every block is then as low as it can be (lowering any one changes a pixel). Every strip's lowest block is at 0 (over
the corner's y), and the strips no longer stand on each other (Litematica's staircases lift whole strips for the
east-west steps; those shade nothing). The parity is the world's (`x + z` of the column; a map square starts at an even
coordinate, so the pixel's is the same). The art keeps every block and colour, and every pixel shows the shade the file
means; a file with two blocks in a column is refused.

| | The 2 x 2 map art (65 792 blocks) |
|---|---|
| height of the art | 145 before, 106 after (77 if every step of 1 shaded, as on Java) |
| a strip's height after | 17 at least, 43 at the median, 61 at p90, 106 at most |
| pixels (the file read as Java means it, the build as a Bedrock map shows it) | 65 536: 0 differ for the re-heighted art, 0 for the build's own cells (supports in); 22 083 for the file built as it is |

**Supports.** A block with nothing to click against when its turn comes gets cobblestone (`MAP_SUPPORT`) under it,
never seen: a support is always under an art block of its own column, so it is never a column's top and the map does
not see it. They are found a tile (32 x 32 columns, the sections') at a time, so any order of tiles works: within a
tile every layer's group of side-by-side cells needs one anchor (a block or a build cell under one of its cells, a block
already in the cell or beside it); a group without one gets the shortest chain down under one cell, to a cell that has a
block or a build cell beside it or under it. The world's blocks count (read when the command is given); a resume reads
them again, and the supports already placed are blocks by then; where the world is not loaded the ground is taken just
under the art's lowest block (the same supports wherever the bot stands). The 2 x 2 map art re-heighted: 52 940
supports (0.80 a block: the steps of 2 and the level steps of 1 leave fewer side-by-side neighbours), cobblestone in
the bill like any other block (from boxes or home).

**Free stands.** A valley spec is planned free (`PlanOptions.free`): a stand places every ready cell it reaches at any
height (not the 3 x 3 cells at or above the feet), not only the current layer's, the cover of a stand counts all of
them, and when the stand has nothing left the next is the nearest ready cell of any later layer. Its scaffold columns
go as high as the art needs (`BuildSpec.column`: the art's height less 3, at most `MAP_COLUMN_MAX` 128), over
`buildColumnMax` when that is lower: with columns of 32 a valley art's blocks more than about 37 over the ground are
out of reach (6.5 % of the first three tiles of the art measured). A fall from 32 already kills, so the taller column
adds no new risk; the column rules of "Height" hold. Measured offline (the whole re-heighted art and its supports
planned tile by tile on a flat world, the sweep in, columns up to 103): all 65 792 art blocks placed, 119 461 cells,
103 639 blocks walked, 10 457 stand moves (11 cells a move), 3 523 columns of 74 982 scaffold blocks (0.63 a cell);
105 s of planning. On the earlier (Java-shade) valley, free stands walked 63 971 blocks in 9 316 moves for 93 657
cells against 141 637 in 20 956 layer by layer.

**Ground.** Without a y the corner goes one above the highest ground under any column (water counts, plants and tree
parts do not): the reply names the range (`y 71 over ground 68..70`). A plant in a cell of the art is replaced by the
block; anything else in a cell of the art or over it (a tree's leaves, terrain) is refused with the count, the kinds and
the first cells (`map: 12 blocks stand in or over the art (8 oak_leaves, 4 oak_log; ...): clear them first or give a
higher y`). The reply's plan line says what was chosen: `building file art map valley at X Y Z (2x2 maps from X Z,
noob line north): N to place in S sections; valley 106 high (a strip 43 at the median), was 145; y Y over ground A..B;
52940 cobblestone supports under blocks with nothing to click`.

**No scaffold left.** At the end of a valley build (the sections and the sweep done) the scaffold blocks the progress
still has in the world (a section that could not reach them to dig) are dug by sections of their own, once.

### Measured (Track B8, e2e build-mapart `BUILD_MAPART_VALLEY=1`, 2026-11-23, BDS 1.26.60.6, flat, peaceful)

The 2 x 2 map art above, `!build file <art> map <x> <z> valley fetch` (then with the flat ground's y: from the corner
the bot does not see every column) at a map square about 50 000 out, the bot starting 40 in from the north-west corner,
`buildColumnMax` 32 (the valley's columns go higher), 4 shulker boxes handed over (the first 6 144 cells' blocks) and
66 boxes in three home chests south of the art (the rest of the exact bill, the cobblestone supports in it); one loop
of 15 minutes:

| What | Measured |
|---|---|
| the plan line | `... valley 106 high (a strip 43 at the median), was 145; 52940 cobblestone supports under blocks with nothing to click`: 118 732 cells in 72 sections |
| stop and resume | stopped at 250 s with 562 placed, resumed at once (`562 of 118732 done`) |
| the loop | 870 cells in 739 s of building: 435 art blocks and 426 supports; 4 239 cells an hour, **2 119 art blocks an hour**; 0 skipped |
| blocksdiff | 0 of 861 placed cells (art and supports) |
| the map | a map made over the built part: 403 art pixels compared, 403 with the file's colour and the shade it means, 0 other |
| where the time went | the low part first (562 cells in 250 s: walk 120 s, place 67 s, pillar 27 s); then higher cells from columns of up to 50 (308 in 490 s: pillar 212 s, walk 172 s, place 37 s) |
| projected | 31 h for the 65 792 art blocks at the loop's rate; the offline plan's 74 982 column blocks (about 1.47 s each up and down, Track B3) make the higher tiles slower: about 40 h for the whole art |

Run before the parity rule (each step of 1 as Java shades it), the same map compare found 39 of 123 pixels level where
a step of 1 up stood at an even x + z: the measurement of "Shading on Bedrock" followed from it. Without the taller
columns 701 of the first tile's 1 953 cells were skipped (`no support`).

### Measured (Track B7, e2e build-mapart, 2026-11-23, BDS 1.26.65.1, flat, peaceful)

The 2 x 2 map art above (27 kinds, no unknown or refused blocks), `!build file <art> map <x> <z> fetch` at a map square
about 50 000 out, the bot standing at the art's middle, `buildColumnMax` 32, an iron pickaxe and 4 stacks of
cobblestone carried, 5 shulker boxes handed over (the first 6 144 cells' blocks) and 36 boxes in two home chests 6
south of the art (the rest of the exact bill):

| What | Measured |
|---|---|
| the map grid | maps made at x z 41000 41000, 41063 41100, 41064 40935, 41023 41023, 41024 41024 and -300 -700: origins 40960 40960, 41088 41088, 41088 40960, 40960 40960, 41088 41088 and -256 -640 (scale 0): squares 128 k - 64 .. 128 k + 63 |
| the y | without one: `the ground of 16 of 65792 columns is not loaded` from the middle; with the flat ground's y the corner and y as chosen (`map at X -60 Z-1 (2x2 maps from X Z, noob line north)`) |
| start | 3 to 5 s from the command (the 5 boxes picked up, the job of 72 sections: 8 of the noob line's 32 cells, 64 tiles of 1 024) |
| one 15-min loop | 720 s, stopped and resumed at 243 s (resumed 14 s after the stop: `13 of 65792 done`): 42 placed, 3 489 skipped (the first tiles stand up to 144 high), blocksdiff 0 of 42; 214 blocks an hour (the run before, without the resume's bill fix: 347 an hour over 56) |
| where the time went | pillars 236 s, walking 43 s, placing 19 s, digging 13 s, the boxes 11 s, a fetch round 14 s (a worn pickaxe) in the second part; a tile of 1 024 cells plans in 20 s (594 to do, 8 645 scaffold blocks) |
| the whole art, planned offline (flat, columns of 32) | 38 367 of 65 792 placed (58 %), 27 391 `no support` (too high for a column of 32), 34 out of reach, 261 support scaffolds left out of reach; 11 275 columns, 219 821 scaffold blocks; 765 s of planning |
| projected | at 214 blocks an hour, about 180 hours for the 38 367 the planner reaches |

Every block high over the ground costs a scaffold column of its height, placed and dug: about 8 s a block. Map art
needs another way of standing (on the art's own rows, or a flattened file) to be practical.

### Tall valley builds (Track B21, decision [0154](decisions/0154-tall-valley-builds.md))

A valley map art 230 to 280 blocks from home went at about 700 cells an hour on a live server and lost cells and a
life on the way. Ten general rules came of it:

- **Stands taken as reached from outside are the ground.** The planner takes the stands on the side faces of a
  section's area as reached from outside. A face that cuts through a tall build already standing (the neighbour tile
  of a map art) gave its tops, 20 to 100 blocks up, as reached, and the plan sent the bot to stands and column bases
  no walk gets to (`walk to the column: unreachable` three times, then every cell of that column skipped). A `free`
  (map art) plan takes only the lowest stand of each face column, and only within `LOW_SEED_RISE` (4) of the lowest
  of the whole ring (sim.ts `lowSeeds`). Other builds keep every face stand.
- **A column the bot is no longer on is dug and put up again.** A pillar step whose base holds the column's own
  blocks (the bot pushed off, a pillar that failed part way) used to walk to the base, which its own block fills. The
  runner digs what stands of it and pillars again from the base (`build: not on the column at X Y Z (N of it up):
  digging it away and pillaring again`); in the air over its own column it lands first.
- **A column is climbed again only for cells that waited for their item** (`out of <item> on the column`). Cells that
  waited for a cell under them that was skipped find it missing again: on the live server each such column was climbed
  4 more times for nothing.
- **The scaffold is never dug by hand while a pickaxe kept for mending is in the hotbar.** A tool with Mending worn into
  its reserve (`mendAt`, above the hard `toolWearLimit`) is set aside by the wear rule, so the build asks a round for
  a stone pickaxe; when that round could not make or take one, the build dug its columns by hand (199 ticks a
  cobblestone). Now, when no other tool can be got (no round, or the round brought none), the runner digs the scaffold
  kinds with the kept tool, down to the hard limit, and says so once (`digging them with the netherite_pickaxe kept for
  mending (150 uses left, used down to 10)`). Only a tool in the hotbar is used; a usable one that comes later wins.
- **A round for the scaffold pickaxe counts the ones it brought.** The kit's tools are kept slots the bill never counts,
  so a round for a stone pickaxe took 2 from home, then 2 more, then stopped on `cannot craft 2 stone_pickaxe yet`, and
  the job asked no round for one again. A stone pickaxe with more uses left than the wear limit now counts as had, and a
  round that stopped short but brought one goes on with it (`going on with the stone_pickaxe it brought`); later
  rounds may ask again.
- **A tool is crafted of what is carried, the build's own blocks too.** The bill's craft chain spares what the build
  still needs (Track B15), so with oak planks and cobblestone carried but all needed by the art, a round for a stone
  pickaxe planned its table of another wood and its head of cobbled deepslate, asked `!get` for both (none brought),
  and stopped on `cannot craft 2 stone_pickaxe yet`. For an item with durability (a tool), when the sparing chain
  misses what no carried box holds, the chain without sparing is used (bill.ts `craftChain`): 6 planks and 6
  cobblestone are worth two pickaxes that dig hundreds of scaffold blocks.
- **A descend whose dig times out waits for the hotbar and digs again.** When a scaffold pickaxe wears out on a column,
  the dig pulls the next one from the main inventory. If the keeper is stacking blocks at that moment, the server
  refuses the move, and the hotbar tries no pull for that job for `PULL_RETRY_MS` (10 s). The step's 3 tries fell
  within 1.5 s, each with the wrong tool in hand (`timeout after 8 ticks (expected 3)`), so the column was left and the
  bot fell 12 blocks off it. A descend dig that times out now waits `DESCEND_AGAIN_TICKS` (220, 11 s) and digs once
  more (`build: descend at X Y Z timed out: waiting 11 s for the hotbar, then digging again`).
- **A box taken out of the main inventory gets a hotbar slot from a tool.** A take out of a carried shulker box needs
  the box in the hotbar. The swap gave up when every hotbar slot was a tool or the selected one, and a round stopped
  (`my shulker boxes hold 3 light_blue_terracotta, but nothing came out of them (... no slot to swap the box into)`)
  with 6 pickaxes in the hotbar, 4 of them worn to 10 uses and kept back. Now the box swaps with a tool, which goes to
  the box's main-inventory slot (the dig or the fight pulls it back when it needs it). The order is: a tool kept back
  for wear first, then a second tool of a kind the hotbar holds a better one of, then any other tool but a weapon.
  It is never the selected slot or the flight kit (survival/keeper.ts `pickHotbarToolVictim`).
- **A round takes for the sections ahead.** A round brought what the running section had left and nothing more
  (Track B9: a round that gathered for later sections crafted their planks ahead and filled the inventory). Late in a
  map art the sections are leftovers (25 cells to do of 1 039), and on the live server each sent the bot 230 blocks
  home for one or a few blocks (`fetch round 2 ... : 1 light_gray_terracotta`) while the barrels held thousands: 26
  cells placed in 37 minutes. Now a round whose running section fits goes on with the sections after it, in their
  order, as far as the free slots and the boxes' room hold. It takes only the kinds the home chests hold loose (taken
  as they are, never crafted ahead) (job.ts `roundAhead`).
- **A site farther than the food chore reaches keeps its food through the rounds.** The food stock refills from home
  only within `STOCK_HOME_NEAR` (64) of it. A build farther away takes food from the home chests in each fetch round
  while fewer than `foodStock` points are carried, the most nourishing first, up to twice the stock. Replaced by
  "Food through a build": the rule measured the site from a file build's first cell and never ran on a live art.

#### Measured (Track B21, 2026-11-30)

Offline (bot/test/unit/skills/build-b21.test.ts with `B21_MAPART_FILE`): every section of the 2 x 2 valley art
planned as the job plans it, each step applied to a flat world, each walk checked by a flood from where the bot really
stands (step up 1 with head room, drops to 3):

| What | Before | After |
|---|---|---|
| cells placed, skipped | 118 732, 0 | 118 732, 0 |
| walks no flood gets to | 129 (68 of them to a column's base) | 5 (none to a column's base) |
| column blocks a placed cell | 0.54 (64 049 in 3 264 columns, highest 98) | 0.57 (67 474 in 3 328 columns, highest 103) |
| walks | 10 290 of 119 681 blocks | 10 145 of 117 197 blocks |
| hours at the live rates (1.47 s a column block, 0.16 s a cell, 2.4 s a walk) | about 38 | about 40 |

The columns stay the main cost: 26 of the 40 hours. The plan before was cheaper on paper because some of its stands
were out of reach. A generated art 64 x 33 (61 high; the case CI runs) plans the same before and after: 4 035 of
4 035, 137 columns, 0.74 column blocks a cell, 0 walks out of reach.

E2E (bot/test/e2e/build-mapart-tall.test.ts, `BUILD_MAPART_TALL=1`, BDS 1.26.65.1, flat, peaceful). A generated art one
map square wide and 15 rows deep, strips climbing and falling by turns, re-heighted by `valley` to 22 high: 1 920
cells and 2 564 cobblestone supports. Its blocks are in 8 barrels at home 121 blocks south, with 8 stone pickaxes, a
stack more of planks and of cobblestone, and 32 cooked beef. The bot carries 4 stacks of netherrack and a Mending
netherite pickaxe worn to 150 of 2 031 (under its reserve), and no food. The same test, on the base code and on this
track's:

| What | Before (base code) | After |
|---|---|---|
| end | stopped at 88.8 min, not done: 3 724 place lines (a whole run logs about 4 710), 109 in its last 15 min | done, 4 484 / 4 484 placed, 0 skipped, in 85.9 to 87.7 min (3 runs: 3 069 to 3 133 cells an hour; 4 299 to 4 351 placed at 80 min) |
| blocksdiff over the box | (not run) | 0 of 46 080 (2 runs) |
| scaffold blocks dug | 986 with a stone pickaxe, then 290 by hand (192 netherrack at 2 s, 98 cobblestone at 10 s) | 1 941 and 1 939 with a stone pickaxe, 14 and 16 by hand (2 runs) |
| stone pickaxes | the 8 from home; then `cannot craft 2 stone_pickaxe yet` and every later round went on without one | the 8 from home, then 8 crafted of what was carried |
| fetch rounds | 10, the last ones for 5 to 29 cobblestone each (the hand dug the scaffold slowly while the stone ran short) | 11 to 12 for the whole art (2.5 to 2.7 per 1 000 cells) |
| food | none taken (the chore's 64-block limit) | `took 10 cooked_beef from home` in the first round |
| walks out of reach, skips, falls | 0, 0, 0 | 0, 0, 0 (before the descend retry: 2 descends skipped and a fall of 12 blocks, 10 HP) |
| where the time went | (no end line) | pillar 1 897 s, place 1 514 s, walk 856 s, wait 175 s, collect 86 s |

#### Still missing (Track B21)

- Fewer column blocks: the columns are about two thirds of the time, on the live server and in the e2e alike, and the
  new rules do not cut them (0.57 column blocks a cell offline). Standing on the art or bridging along a strip would.
- A round takes ahead only what the home chests hold loose: a kind that must be crafted or got still waits for its
  own section.
- Tools kept back for wear stay carried: a build neither parks them at home nor drops them, and they take inventory
  slots (only their hotbar slots are given up to a box). Scaffold digging wears a pickaxe by about 400 uses an hour,
  and Mending gets no XP at a build site, so a kept tool only comes back by `!mend` at home.
- The kept tool is taken from the hotbar only, and a box take may have moved it to the main inventory.
- A tool's craft that falls back to the build's own blocks may leave the build short of them; the next round gets more
  (`!get` the logs), which needs trees or a home that holds more than the exact need.
- A round with no free slot cannot craft its pickaxe.
- No Realm run of the new rules. A `!build resume` of a build that ran on older code goes on with these rules: the
  progress file holds the cells done and the scaffolds standing, not an order, and every section left is planned again.

### Scaffold the build hides (Track B22, decision [0160](decisions/0160-scaffold-the-build-hides.md))

A tall valley map art spends about two thirds of its time on scaffold columns, put up and dug down block by block,
though most of each column stands under the art's own blocks where no map shows it. Its live run also stopped twice on
a strip top: a walk planned from there, with only drops down, failed in 0 s and was tried again. The rules:

- **A scaffold cell the finished build hides stays** (`buildScaffoldKeep`: `map` by default, `on`, `off`). For a map art
  that is any cell below its column's highest art block; with `on`, in any build also a cell below a build cell and
  walled in at its height by build cells on all four sides (within `KEEP_SIDE_LOOK`, 64). A scaffold cell that would
  show, or that is a cell of the build, is dug as before. The rule is plain data (`KeepRule`) so the plan worker gets
  it; the job builds it for each section from the whole build's columns (descent.ts `keepRuleOf`).
- **The bot comes off a kept column without digging it.** When a column ends, the planner keeps the most of its lowest
  hidden cells that it has a way down from: a step to a side of at most `STEP_DROP` (3) always, or, with a water bucket
  carried when the section is planned, a water drop of up to `WATER_DROP_MAX` (48) onto a block that takes the water
  (a full block, not waterloggable, nothing to use). A landing must be no higher over the ground than the column's base
  (the first block below that is neither a build cell nor a kept block): landing on a neighbour strip left the next
  walks out of reach (97 walks to a column's base in the offline measure before this rule), and a walk from it must get
  out of a small pocket (`landingOpen`: past 10 blocks sideways or more than 1 500 stands; a pit between taller strips
  closed by the kept block itself left 4 to 8 walks to a column's base out of reach). The kept cells count as
  used blocks in the plan's peak, so the bill and the fetch rounds bring them. At run time the runner digs down to the
  kept part, looks for the way again (the plan's landing, or any harmless step) and takes it: `build: down by a step of
  3 off the column at X Y Z (3 blocks left under the build)` or `build: water drop of 21 off the column at X Y Z onto X Y
  Z: down, 0 HP lost, 46 ticks (...)`. The water drop walks off the top towards the landing, lets go in the air and
  asks the fall guard for its clutch whatever the fall would cost (`FallGuard.wanted`); it is taken only with the
  clutch on, a water bucket, health of 12 or more (`WATER_DROP_HEALTH`), no hostile within 16, outside the home and
  never in the Nether. With no way, or a failed drop, the rest of the column is dug as before (`the column at X Y Z dug
  down after all (...)`). A column whose cells wait for their item is dug whole: it is climbed again. A climb over 3
  starts with a water bucket carried put into the hotbar, so the fall guard can clutch a fall off the column (pushed
  off with the bucket in the main inventory, a fall of 16 cost 13 HP). The elytra glide is not used here: it needs 16
  blocks and more of run and landing checks of its own.
- **A kept block never costs a cell.** A section's plan with kept scaffold that leaves a cell the plan without it
  places is planned again with the columns those cells stood on in the plan without (their bases) dug as before
  (`KeepRule.noKeep`), the other columns keeping theirs; when that still leaves one, the plan without kept scaffold is
  taken. A base used again for a higher column is the case: under the highest point of an art the plan without kept
  blocks grew one base six times (to 93 high), and a block kept on it after its first use left the 4 highest cells
  with no column. Only a plan that leaves a cell pays the second plan (the whole art planned in 150 s against 134 s
  with every column dug).
- **Kept blocks are remembered.** They leave the progress's scaffold list (so no cleanup and no resume digs them) and
  go in as column runs (`kept`, `x,y,z,n`), so a resume knows they are part of the build. Scaffold blocks a run before
  left that the build hides stay too, at a resume (`N scaffold blocks left from before (M dug first, K hidden under the
  build: left)`) and at the end's cleanup. The end line says `/ N left hidden`.
- **A walk the build starts from up on the build comes down first** (before a section's walk, a walk in, the way back
  and a fetch round, and when the job starts). The bot is up on the build when it stands on build or kept blocks more
  than 3 over the ground and no walk (steps up of 1, drops of 3, within 24 sideways) gets to a stand on anything else
  (a ground floor or a room shut in by the build never counts). With the water descent allowed, it walks to the stand
  with the least drop onto the ground and drops (`build: water drop of N from X Y Z (stranded on the build) ...`).
  Otherwise, on a map art (or on any build after a walk from there failed), it digs the block under its feet, one at a
  time, never into a liquid or over a drop of more than 3, until a walk gets off (`build: came down by digging N blocks
  under me`); a build cell dug so is placed again by the section check. A walk that fails within 1.5 s from the same
  cell to the same goal twice comes down (forced) and tries once more; with no way down the job stops: `the walk ... fails
  at once from X Y Z (...): get me down (a water bucket in my inventory lets me drop) and !build resume`.
- **A map art ends with a check of its pixels.** After the last section (and on `!build resume` of a done map art),
  each column's top block, the highest cell of the file there, is read from the world; a tile not loaded is walked
  near first. A block above a top (up to 64 over the art) is dug, a missing or wrong top is dug if needed and placed
  again; then the check runs once more (`PIXEL_ROUNDS`, 2). The end line says `map pixels: N checked, N fixed` and,
  when any, how many are still wrong or could not be read. Since decision 0160's addendum it is part of the end check,
  which reads every cell counted done too ("The end check").
- **Small faults.** A section with nothing left to place (all marked, or all in place) is passed without the walk to it
  (a resume walked about 6 s to each of 5 sections to plan `0 to do`). A stand whose walk touched unloaded world is
  given up after one try (`the walk to the stand at X Y Z touched unloaded world: not tried again`). The eta waits for
  200 cells (or a tenth of the build) and a minute of work since the job started or resumed (a resume's first tiny
  rounds said `eta 50434 min`). A fetch line names each kind once. A trip that moved the bot faster than 30 blocks a
  second without a flight says `moved by the server (a teleport or a respawn: 203 blocks in 1 s)`.
- **Why the total moved, and what holds it now.** The status total is the cells done before plus the cells of each
  section: before a section is planned its cells, after it its plan's work. A plan does not count the cells it finds
  holding their block already (`already`), cells another block fills (`occupied`) or cells out of reach (skipped), so
  the total fell as each section was planned, and a resume started from another count again: the progress marks only
  the cells it saw placed, so a placement a stop cut short, or a cell whose chunk was not loaded at the resume (`5660
  not loaded yet (kept done)` counts those as done), moved cells between `done` and the sections. The number of
  sections moved too: a resume puts a cleanup section first for each scaffold column a run before left. Now the cells
  in place when the job starts are out of the total from the start, and the cells a section's plan finds in place
  later count as done (`found`), so the total stays the cells to place; a cell skipped as its section ran and tried
  again in a section of its own counts once (it counted in both: `4484 / 4485 placed` for an art of 4 484); skipped
  and occupied cells still leave it, and the status says how many were skipped. A column's own step skipped (its pillar
  or its descend, the bot pushed off it) is no skip at the end when every cell its plan placed from that column's top
  holds its block and the column's scaffold is gone (a cleanup dug it) or hidden; else it stays one (the end line said
  `2 skipped; missing: 2 block` for an art placed whole).

#### Measured (Track B22, 2026-12-01)

Offline (bot/test/unit/skills/build-b22.test.ts, `B22_MAPART_FILE`, build-measure.ts): every section planned as the job
plans it, each step applied to a flat world, each walk checked by a flood from where the bot really stands. A kept
block costs 0.75 s (the jump up of the column, no dig down) instead of 1.47 s, a water drop 3 s.

| What | Every column dug (B21) | Kept, no bucket | Kept, a water bucket |
|---|---|---|---|
| 2 x 2 valley art (118 732 cells): placed, skipped | 118 732, 0 | 118 732, 0 | 118 732, 0 |
| column blocks put up, left standing | 67 474, 0 | 68 826, 7 237 | 68 915, 40 480 (1 919 water drops) |
| walks no flood gets to (to a column's base) | 5 (0) | 5 (0) | 6 (0) |
| hours (cells an hour) at the live rates | about 40 (2 999) | about 39 (3 068) | about 34 (3 521) |
| generated art 64 x 33, 61 high (4 035 cells): placed, skipped | 4 035, 0 | 4 035, 0 | 4 035, 0 |
| column blocks put up, left standing | 2 989, 0 | 3 025, 397 | 3 025, 2 074 (102 water drops) |
| walks no flood gets to | 0 | 0 | 0 |
| cells an hour at the live rates | 2 405 | 2 501 | 2 962 |

With a bucket about 59 % of the column blocks stay and the art takes about 15 % less time; without one about 11 %
stay and the gain is small. Before the two rules above that keep this free (a landing that walks out of a pocket, a
kept block that costs a cell), the same measure left the art's 4 highest cells (96 to 98 over the ground) with keeping
on, and 4 (bucket) or 8 (no bucket) walks to a column's base out of reach: the open landing took the bases to 0, the
second plan the cells. The generated art and the e2e art below
plan the same with and without the two rules (the same counts in every row of the measure).

E2E (bot/test/e2e/build-mapart-tall.test.ts, `BUILD_MAPART_TALL=1`, BDS on bds-build, flat, peaceful): the art of
"Tall valley builds" above (1 920 cells, 2 564 supports, 22 high, home 121 blocks away).

| What | B21 (every column dug) | B22 (kept, a water bucket) |
|---|---|---|
| result | done, 4 484 of 4 484, 1 skipped (a descend timed out) | done, 4 484 of 4 484, 0 skipped |
| time, cells an hour | 86.7 min, 3 103 | 76.8 min, 3 501 |
| time lines | pillar 1 917 s, place 1 519 s, walk 857 s | pillar 1 673 s, place 997 s, walk 928 s |
| scaffold blocks placed, dug, left hidden | 1 955, 1 953, 0 | 1 955, 725, 1 230 |
| scaffold digs with the pickaxe (its wear) | 1 955 (netherrack, 273 s) | 725 (cobblestone, 533 s) |
| water drops, health lost, deaths | 0, 0, 0 | 125 (5 to 17 deep), 0, 0 |
| blocksdiff over the box, map pixels | 0 of 46 080, not checked | 0 of 46 080, 1 920 checked, 0 fixed |

The after run carried a water bucket and had 20 more stacks of cobblestone at home (the kept blocks use them up;
the base run dug its netherrack back up and placed it again, so its digs were fast ones). Every kept block is under an
art block (the e2e's hidden-cell diff).

Pushed off (`BUILD_MAPART_TALL_PUSH`: the server moves the bot 1 block sideways when it stands more than 8 up, at most
once in 5 minutes, 6 times a run; the same art with a bucket): before the bucket went into the hotbar for a climb, 4
pushes cost 33 HP in 3 hits (a fall of 16 not clutched: 13 HP); after it, 6 pushes cost 10 HP in 2 hits (falls the
fall guard did not see coming: 4 and 6 HP), the rest clutched or landed on a strip; 0 deaths in both. The cells a push
left (11 placements and the 414 that waited on them in one run) were placed by the section's try after; blocksdiff
0, map pixels 1 920 checked, 0 fixed; 87.2 min, 3 085 cells an hour; the end line counted the column's pillar step a
push cut short as a skip (fixed since: a column step is no skip once its cells are placed and its scaffold is gone).
On the final tree: 6 pushes, 11 HP in 3 hits (1, 4 and 6), 0 deaths; done, 4 484 of 4 484, 0 skipped, blocksdiff 0,
pixels 1 920 checked, 0 fixed; 87.4 min, 3 079 cells an hour; 2 279 scaffold blocks placed, 822 dug, 1 445 left
hidden; 139 water drops, 0 HP lost in them. The pushes cost about 10 minutes against the run without them.

#### Still missing (Track B22)

- Walkways: standing on the build at height instead of a column (planned against columns by cost, placed outward
  under the edge guard, the navigator walking them, with resume, pre-emption and pushed-off cases) are not built.
- The elytra glide as a way off a column or down from the build.
- A kept column uses up its scaffold blocks: the rounds bring more of them, so a build far from home makes more trips.
- The water drop is the fall guard's clutch: it was measured on flat ground only; a landing near lava, a slope or a
  mob was not tried. Without a bucket only the lowest 3 blocks of a column stay.
- A done map art gets its pixel check only when resumed; the check reads the world model, not the map item.
- Pushed off a column, the places left from its top are skipped at once (`not on the scaffold column`) and placed by
  the section's try after, with every cell that waited on them (414 in one run): the column is not climbed again then
  and there. Some falls off a push are not seen coming by the fall guard (1 to 6 HP).
- No Realm run.

### Still missing

- Standing on the art: the staircase is 1 wide with drops deeper than 3 beside it, which the stand rules refuse. Since
  Track B8 a `valley` build reaches every block from columns as high as the art needs; the columns are its main cost
  (0.63 column blocks a cell in the offline plan). Without `valley` blocks over a column's reach are still skipped.
- Bridging along a row instead of columns: not planned.
- Falling blocks over air (a sand map art) are skipped, not supported from below.
- The trip to a far map art (flight, teleport) and the chores on the way: Track B6.
- Support scaffolds a section cannot dig again (`scaffold left (out of reach)`) stay in the world in a build without
  `valley` (261 in the B7 plan of this art); a `valley` build digs them at its end.
- The whole art built end to end (about 40 hours) has not been run: the loop measured its first tile.

## Trips, chores and a full inventory (Track B6, decision [0131](decisions/0131-fetch-builds-that-run-by-themselves.md))

A `!build ... fetch` runs by itself at a site far from home: its trips go the way `!goto` goes, the home chores wait
until it is over, and a full inventory makes room in the carried boxes instead of undoing the step before.

- **Trips home and back.** A fetch step done at home (`!bring ... home`, `!furnace`, `!smelt`) from farther than
  `flyMin` first travels home, and after the fetch (or a fetch round, or the boxes picked up after a stop) the trip
  back to the build is taken the same way. A trip farther than `flyMin` goes through the walk `!goto` uses: flown when
  `autoFly` is on and the flight kit is ready, walked otherwise (docs/flight.md). The trip back aims at a point
  `LAND_MARGIN` (4) blocks outside the build's box on the side the bot comes from, on the ground the world model has
  there. It never aims at a build cell, a scaffold column or a stand; the last few blocks are walked. Each such trip
  says one log line: `build: trip home for !bring stone_bricks 70 home: 104 blocks: flew in 8 s to ..., there; 0
  blocks from the goal`, or `walked (no flight: autoFly is off)` and the like. Shorter trips walk as before.
- **No chore during a build.** From the command (or a resume) to the end of the build, its fetch and the box pickup
  after it, a process `build-hold` stands in the process list. It is a user process ranked just over the chores and
  under every command, and does nothing. The chores (the home unload, mend, rockets, food, the room chore, ...) start
  only with no user process at all. Before, they took the body in the gaps between the build's own processes: at a
  fetch round's start, after the plan, at a step's end. The unload then put a carried full box and what was just
  brought back into the chests. `!stop` and `!build stop` end the hold with the rest. `!status` shows it as `build ...:
  between steps (the home chores wait)`.
- **A take's room keeps the build's items.** A take from the home chests with a full inventory makes room by
  unloading loot first (docs/home.md "Room for a take"). While a build's fetch runs, everything its current bill (the
  fetch's, or a large build's round's) needs, brings, makes or makes from (inputs, fuel) is protected: the room is made
  from other items, build items the round does not use among them, or the take says why there is none. (Protecting
  every item of the plan stopped a large build's round of planks: its last stack found no room beside the glass and
  stairs left from the round before.) Before, `!bring iron_ingot 95 home` unloaded the 64 clay balls the step before had
  brought, and the next step brought them again.
- **What cannot be got reads the chests again once.** When the bill would say `cannot get` and the home chests are in
  reach, they are read again (forced, every chest) once before the reply. A chest changed since it was read (by a
  player, a hopper, a console command) is seen then. `!chests scan` reads every chest as well (it skipped those read
  in the last 10 minutes). An empty dyed shulker box in a home chest is that item (`red_shulker_box`) for the bill and
  for `!bring`.
- **A full inventory.** A fetch never brings more loose than fits beside what the next craft or smelt needs:
  - before a take that does not fit, the finished build items go into the carried boxes (as below 8 free slots), then
    the inputs that wait for their craft or smelt (the craft takes them out again a chunk at a time). The take's own
    item stays, and so do shulker boxes (a box does not go into a box);
  - when nothing could be stowed, the take is cut to what fits with one slot kept free;
  - a box the build places (its own `red_shulker_box`) is never stow room: it stays empty for its cell;
  - a stow that moved nothing is not asked again on that free-slot count, and a take that changed nothing on a full
    inventory stops the fetch with `my inventory is full (0 free slots): !bring oak_log 64 home needs room (give me an
    empty shulker box or take some items)`, not `changed nothing` and not a trip home;
  - a box step (a take or a stow) that changed nothing never sends the bot home: the boxes are the same there.
- **`fetch skip missing`.** `!build ... fetch skip missing` builds without what the bill cannot get. The cells of
  those items (the highest first, as many as the shortfall) are refused like the builder's own refusals: in the plan
  line (`2 refused (end_stone: cannot get it (skip missing))`) and as skipped in the status and the end line. The rest
  is fetched and built. Without it the build is refused with the bill's reason, as before. Without `fetch` it is an
  error (`skip missing goes with fetch`).

## What a fetch round gathers (Track B9, decision [0134](decisions/0134-fetch-rounds-that-fit.md))

A large build handed over in shulker boxes, with the bot's kit, empty boxes, the boxes the build places and raw
materials to make the rest, fills all 36 slots before the first block. A round has to make room before it can craft,
and has to gather no more than the next blocks need.

- **The running section only.** A round gathers what the running section has left to place, as far as it fits in the
  free slots (less 4) and the carried boxes' free slots; the sections after it get rounds of their own, at their start.
  What is had of an item, carried or in a box, costs no slot (it is there already). Before, a round took the next
  sections too while they fitted: it crafted their planks, slabs and stairs hours ahead, four slots of planks for each
  slot of logs, and the boxes' room went to blocks placed much later. A round costs only its steps when its materials
  are boxed (no trip); at a far site each round that needs the home chests is a trip home ("Trips, chores and a full
  inventory").
- **The rest of the build's need of the kinds it fetches** (Track B32, decision 0160 addendum 3). A round that brings
  a kind (the running section needs more of it than is had) brings, of that kind, what the sections after it still
  place too: every section, the end check's repair and pixel sections included, as far as the room holds and as far
  as it can be had without a gather (carried, boxed, loose at home, or crafted from those: `stocked`, the bill with no
  `!get`). Other kinds stay with their own sections (the rule above), so nothing is crafted ahead that the round does
  not bring anyway. Before, only kinds loose at home were taken ahead (decision 0154): a crafted kind came a section at
  a time. On a live map art the pixel rounds made 1 806 dirt pixels coarse dirt part by part, 18 to 60 coarse dirt a
  round with 26 to 28 slots free: 14 rounds.
- **Park what the round does not use.** With fewer than 8 free slots and free slots in the read home chests, the
  round's first step is `park at home: tuff, quartz, red_shulker_box, ...`: every loose stack of the kinds the round's
  bill does not use goes into the home chests (the nearest read chest with room first, never a shulker box block, each
  chest read again). Never parked: what the bill uses (its blocks, what it brings, takes out, crafts, smelts, burns or
  gets), what its crafts use of what is carried (the craft chain's inputs: the logs for its planks), the crafting
  table while a craft or a furnace still to make needs one, the furnace while a smelt does, the kit (anything that
  does not stack but a shulker box, food, rockets, and what the unload keeps: the ender chest, a totem), the throwaway
  reserve (the scaffold), and the carried boxes; of
  the boxes the build places, an empty one is parked until its section. A park asked again with the same inventory
  (parked, then brought back) is skipped, never a stop (e2e build-far: the logs parked and brought back, then the
  table parked and the stairs or the furnace not made, before these rules). The bill counts the
  home chests, loose and in boxes, so a later round brings what it needs back (`!bring red_shulker_box 6 home`). A
  far home is travelled to first, as for a take. A park is a box-work process of its own like a take or a stow,
  says one log line (`build: fetch for ...: parked 16 tuff, 6 red_shulker_box at home`), and is not asked again on a
  free-slot count where it moved nothing. The round's line counts the parks (`(1 parking 180 at home)`), and the
  round's fit counts the slots a park would free.
- **A box deep inside a wide build.** A box never goes on a cell of the build, and on the lower layers of a wide build
  every cell round the bot is one. The runner then looks for a stand with a free cell beside it within 32 blocks
  sideways and 12 below (after the usual 6), walks there and takes out what it needs; a fetch round's take or stow
  that finds no cell goes to the point `LAND_MARGIN` outside the build's box nearest the bot, or on out from it (at
  most 8 more, `BOX_OFF_MORE`) to the first stand that is no planned stand and has a free cell beside it (the stands
  of a wall's cells lie up to 4 outside the box), walks to within 1 of it and tries once more. Before, the refill
  failed, the round found nothing to fetch (the boxes held it) and the build stopped `out of
  light_blue_glazed_terracotta` at 678 of 9 406; with the walk to the margin alone the take found the planned stands
  all round the bot there and stopped `take out of my boxes: ... nothing moved` at 2 126.
- **A step up onto a raised floor.** The planner's walks step one block up or down. A floor two blocks thick laid on
  the ground has its top two over the ground, and while its second layer goes down every cell over its first is a
  cell of the build (no stand): placed from the ground round it, the second layer's middle was out of reach (the
  house's 46 x 51 ground floor: 1 292 of its 2 128 cells, and 1 583 more over them for want of support; 2 875 of the
  second section's 4 055 cells skipped, and the sweep placed none of them). A cell that has no stand and no column now
  gets a step: one scaffold block on the ground beside a reachable stand, from whose top a stand one higher that no
  walk reached is one step up, tried from the unreached stand nearest the cell (at most 4 tries, each checked with a
  fresh walk search; a failed search is not repeated until the plan's world changes). The step is a support of its
  layer (dug at the layer's end, made again by the next layer when it needs it). Planned offline on a flat world, the
  house's sections then skip 25 cells (17 + 8) instead of 3 279, the sweep places 4 of them, and the second section
  plans in 2.3 s instead of 25 s; the 21 left are blocks the file has hanging on nothing the planner can click (end
  rods on end rods that hang on nothing, buttons and signs on air or a flower pot, carpets on a crafter or a smithing
  table, which the planner does not count as a floor). The search walks back from the stands that would place the
  cell over the stands no walk reaches, nearest first, to one a step beside a reached stand leads up to.
- **A walk across a line of slabs.** The planner's stands are on full tops; a bottom half (a slab, a stair's low half)
  was neither a stand nor a cell to walk through, so a line of slabs on a floor (placed early from the ground, a
  wall going up several layers a stand) walled the floor's middle off: with the server's block shapes the house's
  second section still skipped 626 cells with the step. A walk now crosses a half top (`canCross`: half a step up and
  down); it is never a stand (the eye would stand half a block lower than the plan's). Planned offline with the
  server's shapes: the second section skips 22 cells instead of 626.
- **Out of a block with a full inventory.** A stretch's take goes box by box, the box holding most of what is wanted
  first, and the items come out in part stacks: it can fill the inventory before the box holding the block the build
  is out of (`my inventory is full (my shulker boxes still hold 99 dead_fire_coral_block)` right after a take for the
  next 318 blocks). Once a step, the build's other loose kinds (not the throwaway kinds, not a box the build places)
  then go back into the boxes and the block comes out; what the next steps place comes out again with the next take.
- **A way out of the stand.** The runner places a block from any stand that reaches it, not only the plan's (the
  plan's walks all check out: replayed offline with the server's shapes, every walk from one stand to the next of the
  house's three sections exists). A cell the build leaves open (a refused one) among blocks topped with bottom slabs
  is a stand with a rise of 1.5 on every side but one; standing in it, the runner placed the block on the last side
  and could not walk out again (20 minutes of `walk: unreachable`, a shulker box set down beside it never picked up
  again, `cannot get` at 5 778 of 9 384). A placement now never uses a stand the block would shut in (`wayOut`: from
  the stand, with the block there, a walk climbing at most 1.25 and dropping at most 3 still leaves the build's
  footprint grown by 3, or finds more than 4 096 cells), the burst of blocks clicked from one stand included. A first
  rule (3 blocks sideways, or 64 cells) was not enough: the runner then shut itself in a room of 13 cells by its last
  pane, after a restart. A map art and a build wider than 64 (`FOOT_MAX`) keep that local rule, a walk out of so wide
  a footprint being too long a search; the check runs for the nearest stands only, until the walk has its 12. A
  floor, for the plan's stands and this walk, is a top that covers the cell's centre, the goto's own rule: an open
  trapdoor's panel (1 high at one side of its cell) was a floor to the check and none to the goto, and the runner shut
  itself in the same room again (the goto's search expanded 13 cells). The planner's walk search no longer steps from
  a half top onto a full top one higher (a rise of 1.5).
- **The boxes the build places stay empty.** A carried box of a kind the build places (running, or stopped with a
  resume) is never a target of the room chore. After a stop, the chore boxed 24 green_wool and 8 more of the build's
  kinds into an empty red box that the house places in a later section, where a placed box keeps what it holds.
- **A box is dug by hand once the pickaxe is low.** Every refill sets a box down and digs it again: on the house 239
  box digs wore a new iron pickaxe down to the wear limit (`toolWearLimit`) at 3 685 placed, and then no carried tool
  dug the scaffold blocks. A box drops whatever breaks it, so it is dug with the fastest tool only while that tool has
  more than 64 uses left (`BOX_DIG_KEEP`, skills/supply/boxes.ts), then from a hand slot (60 ticks against 10). The
  pickaxe's last uses are left for the scaffold, which needs one.
- **A round for the scaffold tool that cannot make one does not stop the build.** The runner asks for a stone
  pickaxe when no carried tool digs the scaffold blocks. A round that then stopped (`cannot craft 1 stone_pickaxe yet`:
  the cobblestone it took went to the scaffold reserve, nine takes of 3) stopped the build. It now goes on, digging the
  scaffold by hand, and no later round of the job asks for the tool again.
- **A placement the stop interrupted.** `!build stop` can land while a block is being clicked: the server still makes
  it (the item is gone) but the progress never marks the cell. The resume's bill then counted that block again, and
  with the boxes holding exactly what the house needs it refused (`cannot get 1 cactus`: the dye for one more
  green_wool). The resume's survey now also marks done every cell not marked that holds its block already, states
  included (`BuildJob.survey`, the `found` count).
- **No `!get` for what a gather does not bring.** The catalog takes `stripped_pale_oak_log` for the logs of that
  wood (a chop gathers natural logs), so the bill planned `!get stripped_pale_oak_log 6` for the house's stripped
  wood; the gather found no trees and the build stopped at its third section (`!get stripped_pale_oak_log 6 changed
  nothing`). A gather now counts for the bill only when it brings the item itself (`getHow`): a stripped log is
  `cannot get` from the start unless it is carried, boxed or in a home chest.
- **A section's own skips, once more before the next.** The cells a section skips as it runs (a walk that failed
  three times, no stand in reach) are planned once more right after it (`[again]`, BuildJob.tryAgain), before the next
  section is planned; its plan's own skips still wait for the sweep at the end. Four ceiling cells the house's second
  section skipped (the scaffold for them on a stand the goto did not reach then; replayed offline the goto reaches it)
  were the landing at the top of its stairs: planned offline on the bot's own world, the third section skips 413 of its
  3 222 cells with that hole and 122 without.
- **Dirt turns to grass.** Dirt the build places beside grass, in the light, turns to grass by the game's random
  ticks while the build goes on (175 cells of the house by the first stop). Track B10: a dirt cell that is grass now
  is the dirt placed (`sameBlock`), for a resume and every check; before, a resume left such a cell as it was
  (`another block (left)`, 180 of the house). The house e2e counts a dirt cell that is grass now as matching.

## Room at home and short kinds (decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md))

### Room at home

A fetch round at home that is still short of inventory room after its park (fewer than 3 free slots, `UNBOX_MIN`: a
round for room, or a step that found the inventory full) makes room before it stops. One kind of step after the
other, each only while fewer than 5 slots are free (`UNBOX_FREE`), and once more while a pass made room
(skills/build/room.ts, chat/commands-build.ts `makeRoom`):

1. the park, as before ("What a fetch round gathers");
2. the stacks of a full carried box (27 slots used) that the next sections do not place: out of the box (two slots
   kept free for the take) and into the home chests by the unload's rules (`boxStacks`), then the loose build items the
   stretch does not place go into the room that made in the box;
3. a whole carried box that holds nothing the next sections place, the fullest first (`wholeBoxes`): never a box kind
   the build places, never the bot's named box, never the fireworks box (not in the list);
4. last, a tool carried twice or more of the same item that has fewer uses left than the best of that item and no
   Mending, the most worn first (`spareTools`): never the best of a kind, never a Mending item, never armour, the
   elytra, a bucket or the flight kit.

The next sections are the running one (what it still places) and the next one not done. The round says what it put
away (`build ...: fetch round 1: made room at home: put 64 items out of a full shulker box, a full
orange_shulker_box, 1 worn iron_pickaxe (a better one kept) into the chests (2 -> 4 free slots)`) and goes on. It stops
only when none of that leaves 3 slots free, with the reason as before (`... nothing more to park at home (the kit, the
blocks placed next, no box or worn spare tool to put away)`). Only at home: without the home logistics, or with the
home chests full, nothing is put away.

### Short of a kind

What the cells still to place use (`BuildJob.needAhead`) against what the bot carries, its carried boxes hold and the
home chests hold (by the chest memory) together: a kind that falls short and that the bill cannot get (no recipe,
`!get` does not know it, its raw material short) is said once a job, as an alert (decision
[0164](decisions/0164-which-line-goes-first.md)): `build ...: the build needs 260 more blue_terracotta than home and I
hold: it will stop when those run out`. It is checked at the start and at a resume, after each fetch round (the chests
it read may hold less than the memory said) and when a box is lost. The build goes on; it stops when the kind runs out
at the cells that need it, as before.

### The scaffold still standing

The cells no other walk, `!get`'s mine or direct dig breaks while a build exists (decision
[0144](decisions/0144-room-near-home.md), `Navigator.setBuildKept`) are its placed cells, and also its scaffold blocks
still out and the scaffold runs it left hidden ("Scaffold the build hides"): a walk that digs plans round a column the
bot may still stand on. The set is made again when a scaffold block is placed or dug (`BuildProgress.scaffoldGen`). The
runner's own walks never dig and it takes its scaffold down with the digger, so its own work is not held back (e2e
build-height `scaffold`: a pillar of 8, 2 scaffolds placed and 2 removed, nothing left round it).

### Measured (decision 0167, 2026-12-02, BDS 1.26.60, flat, peaceful)

- e2e build-height `strip` (the bot on a 1-wide strip 15 up with a stair down at its end, 64 stone only in a carried
  box, a row of 8 on the ground): before, the box was set down on the strip beside the bot, 16 over the ground (1 of 1
  runs; picked up there, as the bot stood beside it); after, `no free cell for the box next to the bot (none where its
  drop stays in reach)`, `walking down to` a stand on the ground 17 blocks along, the box set down there, done 8 of 8 in
  22 to 23 s, no box left (4 of 4 runs).
- e2e build-height `drop` (the bot in the middle of a 5 x 5 platform 12 up with a stair down; while the box stands the
  floor round it, but under the bot, is taken away and the console breaks the box): before, in 1 of 4 runs the drop fell
  to the ground, the pickups round its cell and the walk to the cell found nothing, the box was given up (`still not
  found (picked up by a player, or gone)`, no alert) and lay on the ground after `done`; in 3 the bot beside it caught
  the drop at once. After, 3 of 7 runs had the drop fall: the pickups round the cell gained nothing (3 collects), the one
  where it lay gained it (70 ticks), carried boxes 1 -> 1, no alert; in 4 it was caught at once.
- e2e build-room `fullbox` (1 free slot: 30 tools, a worn second iron pickaxe, a white box of 64 stone and 26 stacks
  of gunpowder, an orange box of 27 stacks of gunpowder, the glass and planks loose; a row of 30): before (the room steps
  off), the round parked the compass and stopped at 0 of 30 (`my inventory is full (2 free slots, my shulker boxes full,
  they hold 64 stone) and nothing more to park at home`); after, 4 of 4 runs: `made room at home: put 64 items out of a
  full shulker box, a full orange_shulker_box, 1 worn iron_pickaxe (a better one kept) into the chests (2 -> 4 free
  slots)`, 0 stops, done 30 of 30 in 68 to 72 s, blocksdiff 0, every tool of the kit and the box of stone kept.

### Still missing (decision 0167)

- No Realm run. The drop rule is checked for the box's own cell's neighbours only: a drop that pops farther than one
  cell (an explosion) is looked for within 8 blocks sideways; one farther is not.
- A box that fell where no walk gets (into lava, a closed cave) is given up after 3 tries, with the alert.
- The walk down for box work needs a walk to the ground (a stair, a slope) or the job's way down (a water drop, a map
  art's dig down); a build at height on a floor with no way down at all and no drop-safe cell still uses the relaxed
  rule (a cell of the build not placed yet) as before.
- Room at home puts a box's stacks away only out of a full box; a box with free slots but none of the next sections'
  kinds goes whole. The worn-tool step compares uses left only: a worse material (an iron pickaxe beside a netherite
  one) is not spare.
- The shortage check counts the home chests by the memory of their last read; a chest not read since it changed is
  counted as it was.

## A fetch round never runs empty (decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md) addendum)

### The round at the site

The round's first take is the kind the runner ran out of (the asked kind). Before, that take kept as many slots free as
the round's other steps (`UNBOX_FREE` 5 when a kind of the bill sits in a carried box and the boxes have no room, else
`HOME_TAKE_FREE` 1): with fewer free slots it took nothing, no stow or park was planned, and the bill ended `done`
by its round rule ("what fits came"). The round logged `done in 0 commands`, `went on without` the kind, and the build
climbed the next column and ran out again. Now (skills/build/bill.ts `nextFetchStep`, chat/commands-build.ts):

1. the asked kind gets one slot while `HOME_TAKE_FREE` stay free, whatever the other steps keep;
2. with no slot for it the round stows, else parks what the round does not use, else stops for room:
   `my inventory is full (1 free slot): no slot for the gray_terracotta the build is out of (the home chests hold 1463)`;
3. a round about to start with fewer than `UNBOX_MIN` (3) free slots for a kind home holds makes room at home first
   ("Room at home"), so the take keeps the reserve a stack out of a box needs;
4. a round that stopped for room and made it goes round once more; one that made none stops with why, as an alert;
5. a round that did nothing while short of room and out of a kind home holds is a stop for room, never `went on
   without` it.

### The loop guard

Three fetch rounds in a row (`LOOP_ROUNDS`) with nothing placed after any of them (the done count unchanged when the
next round starts) stop the build before the fourth, as an alert: `3 fetch rounds in a row and nothing placed after
any of them (out of ...): stopped instead of going round again; !build resume tries again`. Food rounds do not count.

### The tools a build carries

- The scaffold tool ask (Track B9) ends once a tool the wear rule lets dig the scaffold kind is carried. Before, once
  the tool kept for mending had dug, the ask stayed on for the rest of the section and every round asked
  `SCAFFOLD_PICKS` more on top of the fresh ones carried (on the Realm 2, 4, 5 and 7 stone pickaxes, 9 carried).
- At home, every round puts the tools worn to the wear limit with no Mending into the home chests
  (`room.ts wornTools`): the digger no longer takes them, they only hold slots. Never armour, the elytra, buckets, a
  box or the flight kit. In "Room at home" step 4 they go first, before a worse duplicate.

### The trip back

A trip back to the build that flies lands `LAND_MARGIN` outside the build's box (Track B6). The landing was the
ring's point nearest the bot, so with home a few blocks off the build's edge every trip back landed by home, and the
build then walked to its section. It is now on the bot's side only when that point is at most `LAND_SLACK` (12)
blocks farther from the next stand than the ring's point nearest the stand; else it is the point nearest the stand.
The landing is never up on the build: the ring lies outside the build's box, and its height is the ground's there (the
highest cell with a solid floor and two free cells over it, looked for from the box's top + 2 down; a floor of leaves
or a log is passed over, so a tree's crown is not the landing), or the box's bottom where that ground is not loaded.
The walk from the landing to the stand up on the build is the runner's own, a few blocks.
The trip's line says both distances: `build: trip back to the build: 115 blocks (115 to the landing off the build, 3
from the goal): walked (...) in 22 s to ... (off the build), there; 3 blocks from the goal`.

### A refused item stack request

A refused request (an `item_stack_response` with an error status) rolled the model's prediction back and was only
logged. The server refuses when the model and the world differ (a stale stack id, a slot that holds something else), so
the model was still wrong after it: on a test server a refused hotbar pull left the digger choosing a pickaxe the
server did not hold, three digs of a column timed out, the bot was shut in on the column, and placements in those
minutes went out of slots the model named wrongly. Now every refusal asks the server for the whole inventory
(world/resync.ts), and requests wait for it.

A walk's pillar (the navigator's place action) never places a block the running build places that is no scaffold kind
of the build (`BotSkills.noPillar`): the climb out of a pocket had pillared with 2 of the art's stone held in the hand
(stone is a navigator throwaway kind) and left them. The runner's climb now looks for every kind a pillar may place,
and the blocks it finds are dug at the end as scaffold.

### Measured (decision 0167 addendum, 2026-12-03, BDS 1.26.60, flat, peaceful)

- e2e build-room `farsite` (a strip 112 x 2 whose west end is 6 blocks from home, 200 gray_terracotta in the home
  chest, 24 stone in a full carried box, 33 tools: 2 free slots; autoFly on with no elytra and flyMin 20, so every trip
  goes the build's trip way and walks to its landing): before, the trips back landed 111, 32, 64 and 104 blocks from the
  next stand (each `walked ... in 1 s ... (off the build)`, at home's end of the strip) and one round went on without
  the gray_terracotta; done 224 of 224 in 339 s. After (2 of 2 runs): 4 rounds, none `done in 0 commands`, none
  `went on without`, the trips back 115, 79 and 47 blocks long each ended 3 blocks from the next stand, done 224 of
  224, blocksdiff 0, in 347 and 350 s (on foot the whole way is the same walk; the time saved is where the trip flies).
- The same with 1 free slot and a worn second iron pickaxe (`FARSITE_FREE=1`): before, 1 of 6 rounds `done in 0
  commands`, 1 `went on without`, trips back 111, 111, 32, 64 and 104 from the stand, 394 s; after, 4 rounds, 0 empty,
  0 `went on without`, trips back 3, 3 and 3 from the stand, 355 s, blocksdiff 0.
- e2e build-room `refused` (a move sent with a stale stack id): before, the server refused, no resync was asked and none
  came in 15 s; after, the refusal asked once and the server's whole inventory came 77 to 92 ms later, the model equal
  to the server's (2 of 2 runs).
- e2e build-room `fullbox` (decision 0167's case) on this code: done 30 of 30 in 67 s, 0 stops, blocksdiff 0.
- e2e build-mapart-tall (a water bucket, 21 stacks of cobblestone over the need): 13 fetch rounds, none `went on
  without`; 4 refused requests, each resynced in about 90 ms, nothing lost, never shut in; the pillars placed 1 790
  cobblestone and 192 netherrack and no art block; 9 worn stone pickaxes put away at home over 5 rounds (18 to 28 free
  slots after them); 4 312 cells at 70 min (decision 0167's run, at its average rate, about 4 080). It stopped at 4 461 of 4 484 after
  79 min, 16 skipped: one pillar under an overhang of the art was refused 3 times (`in_body`: the jump did not rise, its
  column dug again each time with its drops 14 below the stand, 1 picked up), and home's cobblestone ran out at round 11
  (decision 0167's run left 1 230 scaffold blocks hidden under the art, as this one did). Rounds 12 and 13 had 0
  commands (home held none, the bill had nothing to fetch) and the loop guard stopped the build with its line.

### Still missing (decision 0167 addendum)

- No Realm run. The empty round of the Realm (a boxed kind in the bill, 2 free slots) is shown by the unit tests; the
  e2e strip shows it with 1 free slot only (at 2 the base code's bill there named no boxed kind).
- The loop guard counts the cells done; a round that brought the kind but placed nothing because the cells wait for
  something else (a support, a box step) is counted as idle too.
- The worn-tool park runs only within reach of home (`HOME_NEAR`); a tool that wears out far from home is carried until
  the next round at home.
- `LAND_SLACK` is a fixed 12 blocks; a build whose ring point by the stand has no flat ground lands where `landOff`'s
  ground search puts it, as before.
- A refused request asks for the whole inventory every time; a run of refusals is bounded by the resync's own wait
  (one ask a `RESYNC_WAIT_MS`), not counted further.
- (Done in "A column under an overhang" below: a round for a kind home holds none of stops at once with a line that
  names the empty chests; a pillar whose jump a block beside it stops is centred, or given up after one more try, and
  the drops of a column dug from beside it are walked to.)

## A column under an overhang (decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md) addendum 2)

### The jump's head room over the whole body

A scaffold column is climbed one jump at a time: the bot jumps and places a block in the cell its feet left. The
plan keeps the column's own cells free up to the last jump's head room, and the place skill checks the two cells over
the feet in that column (`no_headroom`). Neither looked at the columns beside it. A walk to the column's base ends
within 0.3 of its middle (the follower's arrive radius), and the body is 0.6 wide: more than 0.2 off on an axis puts
the body under the neighbour column too. Where that column holds a block 2 over the feet at some step of the climb (a
strip of a map art already placed beside the column, a roof's edge), the jump hits it and does not rise: the place
skill says `in_body`. The runner then tried the same step three times (`STEP_ATTEMPTS`), each time from the same feet,
skipped the column's cells, dug the column, and the job's sweep planned the same column for them again.

Now (skills/build/runner.ts `jumpBlocked`, `headRoom`; chat/commands-build.ts `centre`):

1. before each jump the runner checks the cells 2 and 3 over the feet in every column the body overlaps;
2. a block there in a column beside the column: the bot centres first (a sneaking step towards the middle, at most
   `CENTRE_TICKS` 30 ticks, until it is within half of `CENTRE_OK` 0.15 of it on both axes) and checks again;
3. a jump that still did not rise (`in_body`, `no_headroom`) is centred and tried once more;
4. a second refusal, or a block that stays over the jump after centring, gives the column up at once, never three tries
   the same way: its base is noted, and every plan of the job after it chooses another column for those cells
   (`PlanOptions.noBases`); a plain build skips them as before.

A runner without the `centre` dependency (the quarry's) climbs as before.

### Drops that fall out of the pickup's reach

The pickup after digs looks round the bot (`collect`, 4 to 6 blocks). A cell dug from beside it, over a drop, drops
its item to the floor under it: a column dug from its side, a block dug from a column top. The tall map art's columns
were dug that way and their cobblestone fell 14 blocks; 1 of 14 came back, and home ran out of cobblestone.

Now each cell the runner digs that the bot does not stand on is noted with where its drop lands (`dropLanding`: the first
cell over a block or a liquid straight under it, up to 64 down) when that is `FALL_NOTE` (2) or more below it. Each
time the runner's pickup runs with the bot on the ground (never from a column top), it walks to each such landing where
drops lie now (within 3 sideways and 3 up or down), at most 3 walks a time and only within `FALLEN_NEAR` (32) blocks,
and picks them up there with the build's pickup filter, as for a box that fell (decision 0167). The log says
`build: 14 drops fell to x y z: walked to them: picked up 14 cobblestone`. A landing farther off is left, with a line.

### Status through a start and a resume

Between the command and the job's first section (the bill, a box pickup, the home chests read again, a trip home to read
them) `!build status` said `build: idle`; only a fetch round said `fetching`. A resume after a restart that went home
to read the chests answered `idle` four times in 30 s. Now, from the command (and from a resume, by hand or by itself)
until the job runs, the line says the start or the resume and its step, with the step's time and the time in all:
`build: resuming <label>: a trip home to read the home chests again (12 s; 14 s in all)`. The steps: reading the
command, picking up the shulker boxes handed over, planning (the sections, for a resume), counting the materials against
the inventory, the boxes and the home chests, picking up the shulker boxes left out, reading the home chests again (with
what cannot be got), a trip home to read the home chests again, reading the home chests. A fetch round says `fetching`
as before, and the job its count. Something that waits for a build to be between steps (a deploy check) waits while the
line says `starting`, `resuming` or `fetching`.

### A kind the home chests are out of

When the home chests have been read and a kind the build places is one nothing gets (no recipe, no `!get`), the bill's
reason starts with `the home chests are out of it;` (skills/build/bill.ts `HOME_OUT`). A fetch round asked for such a
kind stops at once, never `went on without` it and never empty until the loop guard: `cannot get 63
light_gray_terracotta (the home chests are out of it; no recipe and !get does not know it); the build still needs 3520
light_gray_terracotta: put it in a home chest and !build resume`. The count is what the build's cells left need of it
beyond what is carried and boxed.

The scaffold pickaxe is not such a stop. The tools the build parks at home as worn ("The tools a build carries") are
left out of the home counts for the rest of the session: a round took them back before, the next round parked them
again, and the round after said `went on without stone_pickaxe`. A round that asks for the scaffold tool while no fresh
one is carried then makes one on its own bill (a stone pickaxe: 3 cobblestone and 2 sticks, and the crafting table the
crafter needs; what it lacks of those is got as any bill gets it). When nothing makes one, the build says so once a
job, as an alert, and goes on digging the scaffold with a tool kept for mending while one lasts, else by hand: `build
<label>: no stone_pickaxe for the scaffold: none usable at home, making one stopped (!get cobblestone 3 changed nothing);
digging it with a Mending tool while one lasts, else by hand. Put a stone_pickaxe in a home chest`.

### Measured (decision 0167 addendum 2, BDS 1.26.60, flat, peaceful)

On bds-build, before (the base source) -> after, one run each:

- **A column under an overhang** (e2e build-height `overhang`: one block 8 over the floor, the column's base beside a
  block 4 over the floor in the next column, the bot standing 0.28 off the base's middle towards it, as a walk leaves
  it): `pillar ... skipped after 3 attempts: pillar: in_body`, then the top `the scaffold column failed`, 0 of 1
  placed, 2 skipped, blocksdiff 1 -> `stone at ... over the body's jump at y ...: centring first`, 1 of 1 placed, 0
  skipped in 6 s, 3 scaffolds placed and 3 removed, 0 `in_body`, blocksdiff 0 of 539. The cobblestone carried stayed
  32 both times and nothing lay on the ground: a column 2 or 3 high drops into the pickup's reach, so the walk to fallen
  drops is shown by unit tests only.
- **The status through a resume** (e2e build-room `status`: a wall 16x4 of end stone with fetch, stopped at 16, the bot
  56 blocks from home, its end stone put in the home chest after the chests' last read): the resume went home to read
  them (1 trip) and ended done, 64 of 64, in 60 s both times. The controller's line read every 250 ms from the resume's
  reply to the end line: 48 of 202 `build: idle` (the first 14 s) -> 0 of 202; `!build status` asked every 2 s: 6 of
  26 answers `idle` -> 0 of 26, the first 6 now `build: resuming wall 16x4 end_stone: a trip home to read the home
  chests again (N s; N s in all)`, then `reading the home chests`, then the job's line and the fetch round's.
- The scaffold pickaxe made or said, the stop for a kind the home chests are out of, the fallen drops' walk and the
  Mending lines in one: unit tests (test/unit/skills/build-b26.test.ts, 14 tests, 12 of them fail on the base source).
- The builder's e2e on the changed source, one file at a time, each passed: build-room 8 cases, build-food 4,
  build-height 4, build-box 3, build-craft 2 (its get case 20 of 20 mined, at the first try), build-kit 1.
- **build-mapart-tall** (a water bucket, 21 stacks of cobblestone over the art's need): on the base source it
  stopped at 4 461 of 4 484 after 79.0 min, its column under the overhang refused 3 times -> done, 4 484 of 4 484, 0
  skipped, in 77.3 min (3 483 cells an hour; decision 0167's run 76.9 min), blocksdiff 0 of 46 080, map pixels 1 920
  checked and 0 fixed, 10 fetch rounds, 125 water drops for 0 HP. A column under an overhang centred once (a block 3
  over the jump's feet in the next column, the feet 0.25 and 0.2 off the column's middle) and rose, 0 `in_body`. The
  8 stone pickaxes at home wore out over the rounds and were parked as worn (rounds 7 to 10); round 10 crafted 2
  (`!craft stone_pickaxe 2`), 0 `went on without`, the scaffold dug with a stone pickaxe 725 times and 0 by hand. The
  walk to fallen drops made 0 walks here (no drops lay where a noted drop landed).

### Still missing (decision 0167 addendum 2)

- No Realm run.
- The head room is checked from the model's blocks; a block the model has not seen (an unloaded neighbour) is not over
  the jump for it.
- A column given up is planned elsewhere only by a job's later plans; a plain build skips its cells, as before.
- Drops are looked for straight under the dug cell; a drop that bounced off a slope or was carried by water lands
  elsewhere and is left. The walks are bounded (3 a time, 32 blocks).
- The status steps are said from the start's and the resume's own steps; a wait inside one (the boxes' pickup walking)
  shows as that step for its whole time.
- The walk to fallen drops is shown by unit tests only: no e2e run had drops lying where one landed.
- A stone pickaxe is the only scaffold tool made; a build whose scaffold is another kind (netherrack, deepslate) asks for
  the pickaxe the same way.

## Where a map art's hours went (decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md) addendum 3)

### The hours of a live map art

A live valley map art ran 4.8 hours and placed 12 254 cells (2 574 an hour), with the builder of decision 0167
addendum 2 less its last fixes. Its log, cut by what the bot was doing (a walk is the time of its goto, a pillar jump,
a place and a dig of a scaffold block each the time from the line before it):

| What | Minutes |
|---|---|
| Walks under 20 blocks inside a section | 51.3 |
| Placing | 46.6 |
| Walks of 20 blocks or more inside a section | 39.8 |
| Pillar jumps | 35.6 |
| Shulker box work (placed, opened, taken from, dug, picked up) | 34.4 |
| Scaffold blocks dug | 19.4 |
| Fetch rounds: the trip home | 12.0 |
| Fetch rounds: the trip back | 11.6 |
| Fetch rounds: at home (the chests, the park) | 10.8 |
| Fetch rounds: from the landing to the next stand, and at the site | 5.9 |
| Walks that ended `unreachable` | 8.3 |
| Pickups | 3.3 |
| Water drops | 3.3 |
| The inventory (stows, hotbar moves) | 2.3 |

Inside those, the time no cell gained:

- **Columns climbed for nothing.** 86 of the 362 columns climbed placed no cell: 17.2 minutes. In 77 every cell on the
  top waited for a cell under or beside it that the run had left open (`waits for <cell> (nothing else to click)`), so
  each was climbed, waited on and dug down again; in 50 a cell waited for its item (`out of cobblestone on the column`,
  the next point).
- **A pillar that ate its own column's cobblestone.** The art placed both cobblestone and dirt; with a tie in rank the
  pillar took the first scaffold kind, cobblestone, and the column's cobblestone cell on its top waited for it. The
  column was climbed again (decision 0154's rule for an item wait) with the dirt still carried, the same way, until its
  4 climbs were used and the cell was skipped, with every cell over it.
- **Shulker boxes dug by hand.** 443 box digs at 60 ticks each, about 22 minutes: the Mending pickaxes set aside to be
  mended sat in the hotbar, and the box dig judged the fastest tool by itself without the digger's tool rule.
- **Walks to a box stand with no way.** A walk to a stand for a shulker box a block up beside the feet searched 24
  plans, into unloaded world, about 50 s, before it said `unreachable`: 10 such walks, about 8 minutes.
- **Water drops a cell long.** 26 of 114 water drops came down a cell past their landing, on the art's next strip, and
  the bot was stranded there (`shut in`, walks `unreachable`).
- **Every trip home to the home point.** A round's trip home ended at the home point; the take then walked about 43
  blocks back towards the build to the barrel that held the round's blocks.
- **Walks inside sections.** 112 walks of 20 blocks or more went more than twice the straight line plus 5 (23.6
  minutes): ways round the art's own terraces (below, "A stand only a long walk reaches is climbed to").

The same art after decision 0167 addendum 2 (53 minutes of it, the cells near its end, few to place): fetch rounds 23
minutes (the trip back 7.3, the trip home 5.8, at the site 5.3, at home 2.3, the rest of the way 2.3), walks of 20
blocks or more inside a section 13.3 minutes (9.2 of them walks more than twice the straight line plus 5, one of 129
blocks to a stand 1.4 blocks off at the same height), pillar jumps 5.4, placing 0.7. Of its 13 fetch rounds, 4 for
cobblestone ended `done in 0 commands, 0 s` (below, "A round for the scaffold's blocks gets them"), and the loop guard
of addendum 1 stopped the build after three of them. A kept column of 28 to 40 blocks used up a round's 49 at once. The
trips home were walked: the elytra had too few uses left for them.

Later the same art lost 1 hour 40 minutes to a body it could not move. During a fetch round's mine the bot came to stand
in a dug cave where its world model lacked a block the server had: about 13 000 movement corrections at one spot. The
round took 68 minutes (its `!get cobblestone 493` 14, the trip home that never left 5, the park 50); the runners then
failed 765 walks from where it stood (two spots, 8 blocks apart: it fell once) in 33 minutes, each `unreachable` in a
few ticks, and every section planned again from there skipped its cells: 206 columns (`pillar ... walk to the column:
unreachable`) and 1 816 cells, until a take that moved nothing stopped the build (below, "A build stops when the bot
seems stuck"). A rejoin put the model right. After it a round walked home first and ran `!get cobblestone 366` there,
where the base's protection covers every block in the mine's reach: 0 mined, and the build stopped; a later round did
the same with `!get dirt 69`, dirt being a colour of the art the home chests were out of (below, "No `!get` in the
base"); at the site a round had mined 50 cobblestone in 40 s. A shulker box left standing 8 blocks over the feet was
never walked to: its break answered `unreachable` at once, three times, and the bot went home without it (below, "A box
left standing is walked to").

### A column whose cells all wait is not climbed

Before the runner climbs a column, it looks at the column's cells as the top would see them (skills/build/runner.ts
`columnIdle`): a cell goes when a side of it can be clicked now, is one of the column's own blocks, or is a scaffold
block the column puts up, or when no side of it is a cell the run left open. When no cell goes (each waits for a cell
left open, or for a cell of the same column that waits) the column is not climbed: its cells wait at once with the
reason the top would have given, and its pillar, scaffold and descend steps pass (`idleColumns` in the stats; the log
says `build: the column at <cell> not climbed: its N cells wait (...)`). The cells are skipped at the end of the run and
planned once more by the job, as cells that waited were before. A column that also digs or replaces, or takes down a
scaffold block put up before it, is climbed as before.

### The pillar keeps its column's own kind

The pillar's block is the first of the throwaway kinds carried, ranked (`scaffoldItems`): kinds the hand or a carried
tool harvests first, then kinds the build does not place. Now, on a column, a throwaway kind that the column's own
cells still place ranks after every other harvested kind (`columnHold`, `HELD_RANK`), so the pillar climbs on the other
kind and keeps that one for its cells. With only that kind carried the pillar still takes it. In a job that knows the
home chests' counts the kind with the surplus comes first and a kind the build is short of is none ("The scaffold never
eats the build's own blocks").

Track B33 (decision 0167 addendum 5): a kind the build places anywhere comes after a kind it never places, even when
the steps left place neither. "Anywhere" means the cells its plan found done already, the job's other sections and its
repairs. Before, once a build's last cobblestone cell was placed, cobblestone and dirt tied for the scaffold and the
first one listed won. A resumed box of cobblestone and oak planks pillared on cobblestone while it carried 62 dirt, and
a repair of that box later needs the cobblestone.

### Walks to a box stand are bounded

The runner's walk to a stand for a shulker box that it found close by (`boxStand`, within `BOX_STAND_RADIUS` or
`BOX_STAND_FAR`) is bounded the way decision 0127 bounds a near walk: the navigator's search may cost at most `nearWay`
from where the bot stands (skills/nav/nearway.ts: 24, or 3 times the straight line plus 16). A walk that finds no way
within it is answered in a few ticks, and the box work goes on to its next choice. A bounded walk that ends without a
way is never taken as shut in: no dig-out follows it (`boundedFails` in the stats). The walk down off the build, to a
column's base and the job's trips are unbounded, as before (a way down from a height can cost far more than its
straight line); the walk to a place stand is below ("A stand only a long walk reaches is climbed to").

### A water drop comes down in its landing cell

The water drop off a kept column (decision 0154 addendum) walked off the top at full speed and let go once in the air.
The body leaves the top's edge fast and keeps most of that speed through the fall (air inertia 0.91 a tick): by the
movement model it comes down 1.0 to 1.2 blocks past the landing's middle, over the next cell (a drop of 8, 14 and 30
from a 1-wide top: x 2.48, 2.60 and 2.73 for a landing cell from 1 to 2). The live failures had come down 0.9 to 1.4
blocks past it. Now (skills/build/descent.ts `waterDrop`) the body walks to the edge sneaking, whose edge rule holds it
on the top, then steps off with the sneak let go (the first tick after it still moves as a sneak's, so it leaves
slowly), and in the air whole keys aim it (below, "The drop's air keys and its end"). Only whole keys are used: BDS
corrects a fraction of a key, and a step off at 0.2 of the forward key, which the model brought down by the middle, came
down 1.5 to 1.7 past it on the test server (67 of 125 drops). The log line of each drop says how far from the landing's
middle it came down (`, 0.2 from its middle`).

### The drop's air keys and its end (decision 0169 addendum 2)

Track B27's air keys held the back key while the body still moved away from the top or was past the landing's middle,
at most 20 ticks, then let go: the body drifted back and the top's side stopped it. On a live server a drop of 15 beside
the column the bot had come up came to rest against that column's face, the box 0.0002 into it (the server's positions
there are float32, in steps of 1/1024). The bot's movement model then stood the body on the column's side 7 blocks over
the landing, on the ground by its own reckoning, and the drop ended `landed elsewhere` while the server still had the
body falling: the fall guard no longer wanted the clutch, and the landing cost 2.4 HP unclutched. The drop does not rely
on what the model does at a face; it keeps away from it and lets the server say where the fall ends:

- **The air keys aim** (descent.ts `airKey`): each tick in the air the body's rest point (where it would stop with no
  key: its place plus its speed times 0.91 / 0.09) is held at the landing's middle within `DROP_BAND` (0.06) with whole
  keys, back while it lies past, forward while short; and the forward key while the rest point or the body comes nearer
  the top's face than half the body plus `FACE_GAP` (0.08). The box never rests against the face it fell beside. The
  walkway's step down (walkway.ts `stepDown`) uses the same keys.
- **The end of the fall is the server's**: the drop ends in the water, or on the ground no more than `LAND_NEAR` (1.2)
  over the landing while the server's last correction (within `FIX_FRESH`, 5 ticks) does not have the body falling
  higher than that. A stand higher up says one line (`build: water drop towards X Y Z: standing at ..., 7.0 over the
  landing, the server's last falling at ...: on towards its middle`), the keys go on towards the landing's middle, and
  the drop goes on while the server falls (at most `HIGH_GROUND_TICKS`, 40, once the server stops saying so).
- **The clutch counts the whole fall**: the fall guard is told where the wanted fall started
  (skills/fall/clutch.ts `FallGuard.wantedFrom`), so its clutch counts the fall from there whatever the prediction did
  on the way, and the drop waits for the clutch while the server's corrections still have the body falling.

### A shulker box is dug by the digger's tool rule

A box is dug with the tool the digger would choose under its own tool rule (a tool worn to its limit or set aside to be
mended is none), while that tool has more than `BOX_DIG_KEEP` (64) uses left (skills/supply/boxes.ts `boxDigSlot`).
Below that the fastest other tool the rule allows with more than 64 left digs it, and only with none the hand. Before,
the fastest tool in the hotbar was judged by itself: a pickaxe set aside to be mended, or one at its last 64 uses, sent
every box dig to the hand while another pickaxe the build carried had a hundred uses.

### The status of the build's own trips

The job's trips (to a section, back to the build, to the cells a plan could not reach), a fetch round's trip home and
the box steps run as processes of their own beside the build's (the walk is the one `!goto` uses, so it can fly). While
one held the body, the build's process was not in control and `!build status` added `(paused)`, as for a build another
command holds. Now the controller keeps the build's own work (chat/commands-build.ts `own`, `doingLine`) and the status
says it instead: `build: 1 204 / 4 484 placed, 3 skipped, section 6 of 72: walking to section 7 of 72 (120 blocks to go,
34 s)`, also between two processes of the job and on the trip back after a first fetch. `(paused)` stays for a real
hold: `!pause`, or a user process added after the trip began (an owner's `!goto` that pre-empts it). The job's trips
pass their own words to the trip, so its log line says them too (`build: trip to section 7 of 72: ...`).

### A take's trip goes to its chest

A fetch round's step done at home (a take, a park) went to the home point first when the bot was farther than
`flyMin` from it. A take then opened the read home chests that hold a loose stack of what it takes, the nearest to where
the bot stands first (skills/home/logistics.ts `takeLoose`). Now a take's trip goes to that chest: of the read home
containers that hold a loose stack of any item the round takes (the take's own choice, skills/home/bring.ts
`sourceRecords`; no shulker box), the nearest to the bot when the round starts (`takeChest`; the host's `takeFrom`).
So does the trip of a round that makes room at home before its take (decision 0167 addendum 1), for the kinds the
runner ran out of. A park's trip goes to the chest the park opens first: the read home chests the unload's rules put
its stacks in (decision 0166: the same item, its family, an empty chest, else any chest with room; no shulker box),
the nearest to the bot (chat/commands-build.ts `parkFirst`; the host's `parkTo`).
Without a home, a read chest that takes any or the host's reader, the trip goes to the home point as before.

### A round for the scaffold's blocks gets them

A fetch round for a kind the runner ran out of is done once some of that kind is carried or boxed (decision 0138: the
build goes on with what is had, the next round gets the rest). For the scaffold's throwaway kinds one block is no
column: the runner asks for them when the column's blocks are not all carried (`columnShort`). The bill counts the
scaffold's short under cobblestone and caps what is carried of a throwaway kind at the build's own cells of it, so
(for example) 12 cobblestone carried with 20 dirt made the round `done` before its get while the column still lacked
21. Now the bill keeps the scaffold short (`Bill.scaffold`, BuildController.billFor), and a round asked for a throwaway
kind is not done while it is short: its first step takes that kind from home or gets it (`!get cobblestone 21`). A get
that brings none twice stops the round with why, as any step does (decision 0136).

A round's scaffold blocks also cover the blocks the coming sections' columns leave standing (decision 0160: used up,
never dug back): the mean of the blocks the sections run so far planned to keep, else the running section's, for
`KEPT_AHEAD_SECTIONS` (2) sections, at most `KEPT_AHEAD_MAX` (128) and the stacks of the round's room but 2
(skills/build/job.ts `keptAhead`). Without columns kept, nothing changes.

### No `!get` in the base: the scaffold and a material home is out of are mined at the site

The owner gives a build's own materials, and the bot crafts what is made of them; the scaffold is in none of those
counts, so its throwaway blocks are the bot's own to get. A `!get` mines nothing deep in the base: every block of
`protectRadius` round home is protected, and the miner scans 32 blocks round the bot (`GET_SCAN`), so the host's
`inBase` is true while that scan lies wholly inside the protected sphere (in a base smaller than the scan, a get reaches
past it and runs as before). So no fetch runs a `!get` there (skills/build/bill.ts `nextFetchStep`, `FetchNow.inBase`,
`BASE_OUT`), and a round mines where it starts, out of the base, at the site:

- **Out of the base**, a round runs first, before its park and its trip home, the get of the scaffold's blocks
  (`Bill.scaffold` short, the get of its kind) or else the get of a kind the runner ran out of that is not carried,
  boxed or in a home chest (a build material such as dirt, an art's colour).
- **In the base**, a fetch whose next step would be a get does what else it can there first (the park, the takes, the
  crafts). Then the scaffold's share is left to the next round at the site, and a round with nothing else left is done;
  a build material, or what makes one, stops the fetch with `cannot get 69 dirt (the home chests are out of it; a !get
  mines nothing this deep in the base); the build still needs 422 dirt: put it in a home chest and !build resume`, after
  the home chests are read once more (they may have been filled since). A round that brought what the coming cells place
  goes on with it as before (decision 0144), and its next round, at the site, gets the kind first.

What the home chests hold of a kind is taken as before (the bill gets only what home lacks).

### A build stops when the bot seems stuck

A runner's walk that found no way (`unreachable`, `no path`, `no progress possible`, or `corrected`: a goto the server
kept moving back to where it began, which the runner treats as no way from here throughout, its cut off included) and
left the body where it was is counted, from where the body stands (within `STUCK_NEAR`, 1.5 blocks: a body the server
pushes about by a block is still on the same spot); a walk that got somewhere, a step done, or a failure farther off
starts the count again (a job keeps one count over all its runners, so planning again does not, `RunnerDeps.noWay`). The
walks to a place stand, a column's base, a box stand's unbounded walk, the probes to stands farther on, the walk back
after a trip and the climb all count; a bounded walk does not (it proves no short way only). Once the runner has found
itself cut off on that spot (decision 0136: no plan from here, no climb, no stand farther on reached) with at least
`STUCK_WALKS` (8) counted, the next such walk, or a column's walk it no longer tries there, stops the build; `STUCK_MAX`
(16) stop it in any case (skills/build/runner.ts `noteWalk`, `stopStuck`). The scaffold blocks of the section come down
where they can, as for any stop, and the end line is an alert: `build <label>: stopped at N / M placed, ...: I seem to
be stuck at X Y Z: 8 walks in a row from there found no way (no plan from here and no stand farther on); the cells stay
to do: move me (or reconnect me) and !build resume`. The cells are not skipped: a resume plans them again. Before, the
cut off's rule let every cell that needed a walk wait, the section's end skipped them, and the next section was planned
from the same spot.

### A box left standing is walked to

A shulker box whose break was interrupted stays standing until the box layer's recover breaks it (decision 0052). The
recover walked to it only when the box stood more than 3.5 blocks off across the ground; one 8 blocks over the feet
was dug from where the bot stood, out of reach, and answered `unreachable` at once. Now the distance is measured in
three dimensions (skills/supply/boxes.ts `recover`).

### A stand only a long walk reaches is climbed to

In a job (whose end digs the scaffold blocks a climb leaves, decision 0138; a map art always runs as one), from a cell
of the build (one the build places, or a scaffold block out), the walk to a place stand is bounded first by the nearest
stand (`nearWay`, as a box stand's walk above). A stand no walk within it reaches is climbed to within the same bound:
the walk that may pillar up and bridge with scaffold blocks (decision 0138's climb; what it places is kept as scaffold
blocks out and dug at the end), to the stands of that cell only (`standWalk`, `detourClimbs` in the stats). Only when
that finds no way either does the walk of any length follow, as before; a walk that touched unloaded world is given up
as decision 0160 says. On an art whose terraces differ by 2 or more, a stand beside the bot is often a walk down to the
floor and back up; a few blocks placed are the player's way. From the ground beside the build, and in a plain build (one
section, everything carried, which digs only the scaffold of its plan's own steps: `RunnerDeps.leftDug`), the walk is
bounded first too (Track B34), then the walk of any length follows with no climb between; from a cell where the short
way found none while nothing changed, the walk of any length goes at once (a bot stuck in one spot tries the short way
once). Getting into a build no walk enters is decisions 0136 and 0138's (a plan from where the bot stands, then the
climb of a cut off). The navigator places no block inside the base (`protectRadius`), so near home the climb finds no
way and the walk of any length follows. A stand across the build's own footprint (the straight line from the feet to it
meets the footprint: the ladder foot inside a house from outside its wall, or the way out) has the way round the build in
the bound too: `nearWayRound` adds the footprint's width and depth, so the way in by a door on the far side is found by
the first plan (Track RF15: from outside a house of 11 x 11 the bound was 24 and the way in 31 to 34 blocks; the
bounded plan ended `none` and the walk of any length found the way 0.1 s later).

### Stands no walk gets to are no goal (Track B34)

A walk to a place stand offers the goto up to 12 stands, nearest the bot first. Some of them can be shut in by the
build's own blocks, such as the inside of a box whose walls and roof are up. The runner leaves those out of the walk's
goals. The reach proof's flood from the bot's feet (sim.ts `walkReach` with `all`, at most `STAND_FLOOD_NODES` =
20 000 cells; a flood past that drops none) tells which stands no walk gets to. The log says `N stands for x y z shut
in where no walk from x y z gets: walking to the M others`, and the stats count them (`shutStands`). With a stand shut
in among the goals, the goto's search stayed at the wall nearest it. The first walk of a 5-cell repair on the Realm
offered 12 stands, 11 of them inside the closed box, and planned 8 times (113 000 to 651 000 nodes) over 31 s. That
night 4 zombies, a spider and a creeper had spawned inside the box. The navigator's mob avoidance priced every cell
round it, so each walk round the box searched a great deal (610 000 nodes for a walk of 8.8 blocks). The price of a
mob that no walk joins to the bot is the navigator's (nav/avoidance.ts, `avoidMobRadius` in docs/survival.md), and it
is not changed here. A build that leaves a dark room closed at night has mobs in it; lighting it is the player's way.

### Measured (decision 0167 addendum 3, BDS 1.26.60, flat, peaceful)

Before (the base source) -> after, on bds-build:

- **A stand only a long walk reaches** (e2e build-height `detour`: a job of 4 333 cells, the bot on a terrace of the
  build 3 up, the cell's stands on the terrace beside it 2 higher, whose only stair is on its far side): the walk of
  96.1 blocks (388 ticks), the build 20 s, 0 climbs -> the bounded walk refused in 4 ticks, a climb of 8.8 blocks with
  1 dirt block placed (54 ticks), the block dug at the end, the build 6 s; blocksdiff 0 of 13 545 both.
- **A take's trip and the status** (e2e build-room `chestwalk`: the build's blocks only in a chest 30 blocks from the
  home point towards a site 80 out, flyMin 20, 2 free slots, 192 cells in 3 fetch rounds): 3 trips home to the home
  point, 346 blocks walked while fetching in 69 s, the build 161 s; of 618 status lines (one every 250 ms) 142 said
  `(paused)` and none what the build did -> 4 trips home, the 3 takes' to that chest and the park's (a compass) to the
  chest it filled, an empty one by the home point; 238 blocks walked while fetching in 52 s, the build 143 s; of 548
  status lines none said `(paused)` and 143 said what the build did (`walking to ...`); blocksdiff 0 of 192 both.
- **The map art** (e2e build-mapart-tall, water drops, 21 extra columns), decision 0167 addendum 2's source -> this one:
  done, 4 484 of 4 484 with 0 skipped both, 77.3 -> 76.9 min, fetch rounds 10 -> 9, blocksdiff 0 of 46 080, map pixels 1
  920 checked and 0 fixed, the scaffold dug with a pickaxe 725 times and by hand 0, 125 falls with 0 HP lost and 0
  deaths; its 125 water drops all came down in their landing cell, 0.02 to 0.21 from its middle, 43 ticks a drop on
  average (with the step off at 0.2 of the forward key, an earlier version of this change: 67 of 125 landed elsewhere,
  1.5 to 1.7 past the middle, and one drop cost 2 HP; the build was done all the same, 76.5 min). The time lines of the
  run: pillar jumps 1 671 s, placing 940 s, walks 914 s.
- The unit file of these fixes (build-b27, 43 tests): 32 of the 40 run on the base source fail (the `corrected` case and
  the water drop's whole keys came after that run); the 8 that pass are "as before" cases. The pillar's kind, the idle
  column, the bounded box stand walk, the water drop beside a strip, the box dig's tool and the scaffold round are shown
  there: no e2e case reproduces those faults (the tall art's landings have no strip higher than them beside; the
  `cobble` case is green on the base too: its column is too short to run out).
- **A body that cannot move** (unit, build-b27: a job of a 5 x 5 floor whose every walk answers `unreachable` without
  moving the bot): the job ended `done` with nothing placed -> stopped after 8 walks with the stuck line as an alert,
  0 cells skipped, 0 placed; a walk that gets somewhere starts the count again (done, 25 of 25).
- **The gets in and out of the base** (unit, build-b27): the scaffold (12 cobblestone carried, 21 short, a park and a
  take at home in the same round): the park first, the get after it at home -> the get first at the site; in the base
  no get of them, and with nothing else left the round is done. A material (a round out of dirt, 69 short, none at
  home): the park first, then `!get dirt 69` at home -> the get first at the site; in the base the park and the takes,
  then the stop that says home is out of it and what the build still needs; a start's fetch in the base stops the
  same way.
- **A box left 8 blocks over the feet** (unit, build-b27): no walk, the break out of reach -> one walk, then the break.
- The builder e2e, one run each: build-room 9 of 9, build-height 6 of 6, build-box 3 of 3,
  build-food 4 of 4, build-craft 2 of 2 at the first try, build-kit 1 of 1.

### Still missing (decision 0167 addendum 3)

- No Realm run.
- The climb to a stand runs in a job only, from a cell of the build; the navigator places no block on a floor that is
  not a full block (an art of carpets) nor inside the base (`protectRadius`): there the walk of any length follows.
- The kept columns ahead are a guess from the sections run so far: a section with far taller columns than those before
  it still runs short, and its round then gets the rest.
- A user process that begins and ends inside one of the build's trips is not seen: the status counts the processes
  added since the trip began.
- A take's trip goes to the nearest chest that holds any of the round's items; a round of several kinds still walks
  between the home chests as the take goes.
- The box open retries of the live log (about 2 minutes) and the trips walked because the elytra had too few uses left
  were not looked into.
- A body the world model holds in the wrong place is not put right by the build: it stops and says so. The model's
  repair and the walks that keep failing from one spot are navigation's.
- A plain build (one section) whose bot is cut off still lets its cells wait and skips them at its end when no walk
  follows the cut off; only a job's next runner, or `STUCK_MAX` walks, stop it.
- The scaffold's get is always cobblestone (stone mined): at a site with no stone in the mine's reach (a flat world of
  dirt) it brings none twice and the round stops as before; no other throwaway kind is tried.
- A site deep inside the base gets no blocks by `!get` at all: the home chests must hold them. `inBase` is a sphere
  test with the miner's default scan; a get that would explore past the scan is not run there either.
- No e2e makes the bot stuck (the model and the server would have to disagree); the stop is shown by the unit test only.
  A walk the server kept moving back is known by the word `corrected` in its reason: the navigator that ends a walk so
  is not in this source, so that case is shown with a stand-in reason only.
- Out of the base only the scaffold's get and the get of an asked kind none of which is carried, boxed or at home run
  before the trip home; a get for what makes an asked kind (a smelt's input, a craft's) keeps its turn in the round,
  and in the base it stops the round like a material.

## Room for what runs out next (decision [0167](decisions/0167-a-build-never-loses-what-it-carries.md) addendum 4)

A live map art (a fixed load of 13 slots: Mending pickaxes set aside and loose rockets) stopped three times in 20
minutes with `my inventory is full (1 free slot): no slot for the dirt the build is out of (the home chests hold 244)
and nothing more to park at home`, each time after about 60 cells. Three faults together: its pillars went up on the
dirt the art places (15 dirt and 3 cobblestone in one pillar, with 5 454 cobblestone at home beyond the art's need), so
every round after one was `out of dirt`; each round asked as much as filled the inventory, so the next kind to run out
had no slot; and with no slot the round stopped, though the art's own blocks placed much later filled the inventory.
With the build stopped, the idle room chore then threw 473 of the cobblestone the art places (`dropStone`).

### The scaffold never eats the build's own blocks

In a job whose rounds take from the home chests, a throwaway kind the rest of the build places has a surplus
(`BuildJob.scaffoldSurplus`): what is had of it (carried beyond the reserve, and in carried boxes) and what the home
chests hold loose, less the build's need of it (the running section's steps left and every section after it) and less
the scaffold's use (the running section's scaffold blocks still to place and the kept columns of the next two
sections, as a round asks them). The runner's scaffold kinds (`scaffoldItems`, for a pillar, a support, a climb and the
refill from a box) follow it:

- a kind with a surplus under 0 is no scaffold at all: carried and home do not cover the build's need of it and the
  scaffold's use;
- a kind the build does not place comes first, then the build's kinds by the largest surplus (the harvested kinds
  first, as before);
- the column's own kind ("The pillar keeps its column's own kind") ranks last only while what is carried of it is fewer
  than the column's own cells and its height: with plenty carried it is the kind with the surplus like any other;
- with no other kind carried, the runner asks a round for one: a kind with a surplus known before one that may be
  nowhere.

The round's scaffold follows the same rule (`BuildJob.scaffoldKinds`, `RoundAsk.scaffoldKind` and `scaffoldOff`): the
scaffold blocks are asked as cobblestone unless the build is short of cobblestone, then as the kind the home chests
hold most of beyond the build's need; the carried blocks of a kind the build is short of count as none of the scaffold
(`materialsOf` `off`), and a runner's ask for such a kind is the build's own material, not the scaffold's. The
keeper's throwaway reserve (`throwawayMin`, never built with) is held the same way (`reserveWithout`): by the throwaway
kinds the build is not short of, so the carried blocks of a short kind count whole for the build, and a round that
brings the scaffold's kind brings the reserve's share with it (before, with 4 cobblestone and 10 of the art's dirt
carried, the reserve kept the dirt, and the rounds after asked for dirt the home chests no longer held). When no kind
but one the build is short of can be had, the rule is off and the scaffold is as before. A plain build (one section that
fits) and a build without the home chests' counts keep the ranking before.

### A round leaves room for what runs out next

A job's round (`roundAsks`, `BuildJob.roundNeed` with `RoundRoom`) counts its slots from the free slots as they are
(`freeSlotsOf`: a throwaway kind's stacks were counted free before while the asks also counted them had, so they were
counted twice), the parkable slots and the carried boxes' share. Its asks, taken in build order, grow only while the
inventory after the take keeps free:

- a slot for each kind the next sections need (the running section's steps left and the section after it) that the
  asks leave short, plus the take's own slot (`HOME_TAKE_FREE`), at most half the round's slots and never fewer than
  `SLOT_MARGIN` (4): with more kinds open than that no reserve gives each its slot, and the asks (the kinds that run out
  soonest, in build order) keep the other half (a slot for each of 25 kinds open left a round of 20 slots one stack, and
  the inventory filled a slot a round with the stacks still placed later);
- and the stacks the round's scaffold adds (the scaffold blocks less the throwaway blocks had beyond the build's own).

What is had of a kind always fits (it takes no slot more), and the amount that finishes a kind for the next sections
closes its slot. A kind carried in plenty for the next sections is not topped up for the sections after them, and the
kept columns ahead are asked only as far as the free slots allow. The round's line says once what it left out: `fetch
round 3 for ...: 19 free slots; left 6 slots free for the kinds the next sections run out of (dirt, white_wool) and a
take: 192 cobblestone, 40 scaffold blocks wait for a later round`.

### No dead end on a full inventory

A round that still has fewer than 3 free slots (`UNBOX_MIN`) and no carried box that takes anything parks the build's
own blocks placed latest (`laterSlots`, `BuildJob.nextUse`): those placed no more before any, then the latest first use,
the smaller stacks first; never a kind the round is for, the next cell's kind, an item that counts only loose, a kept
slot, a box or the kit; a throwaway kind last and only what is carried beyond the reserve and the running section's
scaffold. As few slots as leave 3 free; the round's asks for those kinds drop by what went (`made room at home: put 192
white_wool (placed later; a later round brings them back) into the chests (0 -> 3 free slots)`). The stop stays only when
nothing of the build's own can go.

### A resumable build keeps its blocks

While a build exists (it runs, or it is stopped with cells left and a resume goes on), its items and, with the scaffold
on, the throwaway kinds are its stock (`stockKinds`, tasks/process/build.ts `buildStockOf`): the home chores keep them
(chat/commands-home.ts `junkSettings`) and the room chore's `dropStone` step never throws them
(skills/inventory/room.ts: a kind in `wanted` is no stone to drop). Once the build is done, or another build takes its
place, they are not kept and `dropStone` applies as before.

### Measured (decision 0167 addendum 4, BDS 1.26.60, flat, peaceful)

Unit (test/unit/skills/build-b29.test.ts, 18 tests; 16 of them fail on the source before, the other 2 hold what
stays as before):

- the live numbers (dirt 222 on the bill, 9 carried and 244 at home; cobblestone 5 502, 357 and 5 454): cobblestone's
  surplus 285, dirt's 7, and with the kept columns of the next two sections at the mean so far (40 a section) dirt's
  is -73, so dirt is no scaffold; a column whose own cell is cobblestone with that dirt carried: its pillar went up on
  8 dirt before, on 8 cobblestone after;
- the round's scaffold: 30 dirt and 20 cobblestone carried, 9 dirt the build's own, 40 scaffold blocks: 0 short before
  (the dirt counted), 20 short after, asked as cobblestone;
- the reserve: 10 dirt and 4 cobblestone carried, a reserve of 16, 7 dirt asked: before the dirt counted 0 and the
  round asked `!get dirt`; after it counts 10 and the round brings 24 cobblestone (the scaffold's 12, the reserve's 12);
- the live asks with 13 slots of fixed load: before 2 free slots after the take with 4 kinds short; after a slot for
  each kind short and the take's; 25 kinds open in a round of 20 slots: the asks keep half the slots;
- 0 free slots: before the round stopped; after the kind placed latest went home and the round went on; with only the
  kit and the next cell's kind carried the stop is as before;
- a stopped build with cobblestone carried and `dropStone` 64: before 512 dropped, after none; once done, as before.

e2e (test/e2e/build-room.test.ts `nextkinds` and `stopchore`, one run a side on the old rules, `B29_BEFORE=1`, and on
the new). `nextkinds`: an art of 6 kinds on the ground (48 x 32 in 3 bands) and two rows of 16 cells 8 and 10 up
(1 568 cells, 1 section), 13 slots of a fixed load (12 tools and a stone pickaxe), 3 stacks of cobblestone and 1 of
dirt carried (19 free slots), the home chests holding each kind's count with the dirt 64 fewer (carried and home cover
the art's dirt and no more). Before -> after:

| | before | after |
| --- | --- | --- |
| end | done, 1 568 of 1 568 | done, 1 568 of 1 568 |
| stops | 0 | 0 |
| fetch rounds | 4 | 3 |
| free slots after each round | 1, 3, 20, 20 | 8, 9, 17 |
| rounds that took nothing | 1 (`done in 0 commands`) | 0 |
| `!get dirt` (the art's dirt short) | 1 (it mined the ground by the site) | 0 |
| scaffold blocks placed | 39 cobblestone, 1 dirt | 34 cobblestone |
| the build | 1 273 s | 1 253 s |

On the old rules this case did not fill the inventory: its floor's kinds are placed before the next one runs out, so
round 2 still ended at 3 free slots. Its dirt went short by what the pillar and the reserve kept, so the last round got
dirt with `!get`; in a base whose `protectRadius` covers the miner's scan that get does not run (addendum 3) and the
build stops there. A run of the new rules without the reserve's part (and with no pickaxe in the kit, so one round was
for a stone pickaxe) took 7 rounds: the last three `out of dirt` for 10, 7 and 4 while the reserve kept the art's dirt,
the last a `!get dirt 4`.

`stopchore`: a floor of 36 cells of cobblestone and dirt stopped after 5, 9 stacks of cobblestone and 5 of dirt carried,
2 free slots, `dropStone` 64. Before: the room chore's plan `stone cobblestone 510` and one pass dropped 510 cobblestone
(2 -> 9 free slots). After: no stone step and nothing thrown in 20 s (2 runs).

Again with the other build-room cases on the new rules: `nextkinds` the same (3 rounds, 8, 9 and 17 free slots, 0
stops, 34 cobblestone of scaffold, 1 255 s) with 0 of 21 648 blocks wrong (the cells, the two bars and the air round
them), `stopchore` nothing thrown.

### Still missing (decision 0167 addendum 4)

- No Realm run.
- The surplus rule runs in a job that takes from the home chests only. A plain build (one section that fits) and a
  build with no fetch rank the scaffold as before: the bill brings each kind's own count and the scaffold under
  cobblestone, but the runner may still climb on a kind the build places.
- The scaffold's use in the surplus is a guess: the running section's scaffold still to place and the kept columns of
  the next two sections at the mean of the sections so far. A section with far taller kept columns than those before it
  can still use a kind's surplus up; the kind is then no scaffold from the moment its surplus falls under 0.
- Part-way up a column whose kind runs out, a kind the build is short of is still none: the column fails as before
  (`out of throwaway blocks on the column`) and its cells wait for the sweep, and the next round brings the other kind.
- The home counts are the loose stacks the chest memory last read; blocks in boxes at home are not counted.
- The room kept is for the next sections only (the running section's steps left and the one after it); a kind that runs
  out two sections ahead gets no slot kept and comes in its own round.
- The park for room puts whole slots away; a stack partly used goes whole and comes back in a later round.
- No command ends a stopped build without starting another: until another build takes its place, a stopped build's
  blocks stay kept from `dropStone`.
- The job's own count of what is had still holds the reserve back from every throwaway kind, so a round may ask up to
  the reserve's count more of a short kind than its bill then takes (the slots it keeps are then a little more than it
  needs).
- The stop on a full inventory and the park that ends it are shown by unit tests: the e2e case on the old rules did
  not fill its inventory.

## Walkways (Track B28, decision [0169](decisions/0169-walkways.md))

A player builds a staircase map art standing on what is already placed: the strip just built is the floor for the next
cells. Without walkways the bot stands on the build's own blocks only where no drop deeper than the safe edge (3) is
beside the stand (Track B3), and a map art's strip has such a drop at both sides, so every high cell is reached from a
column that is climbed, used and dug down (or kept and dropped off, Track B22). With the setting `buildWalkways` on (off
by default) the build's own blocks at height are stands and steps where the body can be held on them, and the planner
takes them where they reach a cell in less time than a column does.

Where they help: a build whose next cell at height is within a step (level, or down 1 or 2) of a placed block the bot
can walk to, such as a strip placed beside a strip already up (the build-height case: 127 s with columns, 27 s along
the strip). Where they do not: a staircase map art on the valley rule (decision 0133). Its strips step 1 or 2 by the
column's parity and are built uphill from their low end, while a walk along one goes downhill only; the offline plans of
the tall e2e art took a column for each of the 173 cells a walkway was priced for (Measured, Still missing).

### The rule

- **A walkway cell** (skills/build/walkway.ts `walkwayKind`) is a stand on a full block of the build (a placed cell, or
  a scaffold cell the finished build hides and the build keeps, decision 0160; a full cube, the floor the edge rule was
  measured on) beside a drop deeper than the safe edge.
  The body holds the sneak key there: the sneak's edge rule keeps it from stepping off, but not from a knock (a husk's
  hit knocked the bot off a strip 12 up). A walkway is used only with a water bucket carried, and while the body stands
  on one the runner wants the fall guard's clutch for any fall (runner.ts `walkwayClutch`, decision 0169 addendum 3; the
  guard's own rule let that fall of 13 cost 10 HP), the bucket in the hotbar first; the wish is let go once the body
  is down off the walkway, a fall under way keeping it until the ground. Without a bucket the build's blocks are stands
  only where no fall off them costs health, as before. A scaffold block still to dig is never a walkway floor: a
  column's top is never walked off; the top of the cells a column keeps (hidden under the build) is a block of the
  build.
- **The moves** (walkway.ts `walkPath`): a level step is the forward key whole, sneaking, to the next cell's middle
  (within 0.1 of it); a step down of 1 or 2 (`stepDown`) is the water drop's step without the water: centred, to the
  edge sneaking, off it with the sneak let go, in the air the drop's aiming keys (descent.ts `airKey`), the sneak held
  again on the landing and the body centred; a step up of 1 (`stepUp`, a jump) only where neither end is beside a deep
  drop. Never a sprint, never a jump beside a deep drop; whole keys only (BDS corrects a fraction of a key, Track B27).
  The walk along the build is the cheapest by the time model below (`walkwayFlood`), within 32 blocks and 4 000 cells.
- **The navigator never walks a walkway** (it sprints and jumps): before any of its walks (a place stand off the
  walkway, a column's base, a pickup, the job's fetch round, a stop) the runner comes off the walkway by the build's own
  ways (runner.ts `offWalkway`): a walk along the build to the ground, a step down onto a landing no fall hurts, or the
  water drop (decision 0154), from where it stands or from a walkway cell on the way; the cheapest by the time model.
  Placing and digging from a walkway keep the sneak key: the runner holds it again after each click (the place skill
  lets the key go after a click on a support a plain click would use); the probe below placed and dug on both sides
  and at the end of a strip with the key held all through. The pickup does not walk off a walkway; the drops are
  picked up when the bot is down.
- **Planned by time** (plan.ts `walkwayFor`, `columnSeconds`; walkway.ts `WALKWAY_S`, one table with where each
  value was measured): a cell whose stand only a column reaches is placed from a stand up on the build when the walk
  there (0.86 s a level step, sneaking and centred; 1.55 s a step down; 0.65 s a step up) takes less time than the
  column (the walk to its base, off the walkway first when on one, 0.75 s a block up, 0.72 s a block dug down or the
  water drop when it is kept). Up on a walkway the next cell is placed from a stand along it while that walk is shorter
  than the way down and a walk (`walkwayServes`); otherwise the plan comes off it first. Up on a walkway the plan takes
  the nearest cell next, as the walk goes (a far cell taken first sent the plan off the walkway at once); a plan that
  comes off one looks for its columns from where it lands, the ground put in its area (a plan started up on the build
  had its area round the cells only and skipped every cell `out of reach`). A kept column's top stays the bot's stand
  (no water drop) when a walk along the build goes on from it to a stand that reaches a cell the top does not
  (`stayOn`). The order of the cells is the plan's as before (layer by layer, the nearest ready cell), not strip by
  strip: where the next cell is reached from a block the bot can walk to (level, or down 1 or 2), it walks there as it
  builds; a step up beside a deep drop is a jump and is not taken, so a strip built uphill beside a drop is not walked.
- **The rules that stay**: no stand with the head in a block; a column's top is never walked off; a walkway counts as a
  column for `onScaffold()` (combat does not step, the flee comes down first), for the job's stop, resume, pre-emption
  by a user command and a death; the cells, the bill and the fetch rounds are unchanged (the time line adds
  `; walkways: N walks of M steps (D down, F failed), O ways off (W by water), S s`). With the setting off every plan
  is the plan before it (a unit test holds it).

### The water bucket is build gear (decision 0169 addendum 1)

While a build runs or can be resumed and comes down by water (`buildScaffoldKeep` on, or `map` for a map art, or
walkways on), its water bucket is build gear: the home unload and the build's park never store it (`BuildKinds.loose`,
materials.ts `BUILD_GEAR`), and a fetch round, a start or a resume with none carried takes one from the home chests, or
an empty bucket when no full one is there (materials.ts `bucketGear`); the runner fills an empty one at water near the
site (skill bucket.ts) before columns a fall off would hurt (runner.ts `fillGear`; a fill that found no water is not
tried again for 10 minutes). On a live server an unload at home stored the bucket in a chest, and the build's columns
then came down by walks and digs for 9 hours, with no water drop at all.

Track RF35: a low build needs no bucket. A build whose cells span at most `LOW_BUILD_SPAN` (4) heights and whose plan
stands on no column higher than `STEP_DROP` (3) is placed from the ground and steps down from every column: its bill
lists no water bucket (materials.ts `bucketWanted`, `lowBuild`). Realm check 35 billed a wall of 4 stone bricks, 1
high, `water_bucket 1: have 1 at home` (the rising column, `buildRise` 16, asked for one on any build).

### Measured (Track B28, BDS 1.26.60, flat, peaceful but for the knock)

- **The sneak's edge rule on a 1-wide strip** (e2e build-walkway, one skills-level bot, each case at the e2e area, where
  the server's positions are float32 in steps of 1/256, and at x 9 600, steps of 1/1024): 11 blocks of a strip 15 up
  walked sneaking and centred on each cell in 190 and 192 ticks (0.86 and 0.87 s a block), back the same after the turn
  at its end, 0 corrections; the forward key held 40 ticks against the strip's end and against each side, sneaking: the
  body's middle stopped 0.263 to 0.273 past the block's face (the bot's and the server's within 0.001), on the strip,
  0 corrections; steps down of 1 and 2 in 26 to 31 ticks (1.3 to 1.55 s), in the landing cell, 0 HP, 0 corrections; a
  step up of 1 at the strip's end beside the drop (a jump, the sneak let go) 6 of 6 in 13 ticks; a block placed on each
  side and at the end of the strip and dug again: the sneak key held after each click, the body not moved.
- **A knock** (the same e2e, difficulty easy for the case, a strip 12 up, the sneak held, a water bucket in the
  hotbar): a husk caged on a stub beside the strip hit the bot once and knocked it off (its middle 1.97 from the cell's
  middle; the edge rule does not hold against a knock). With the fall guard's own rule the fall of 13 cost 10 HP, 20 ->
  7.5 (it left `fallMargin`, so no clutch); with the clutch wanted, as the runner wants it on a walkway, 1.5 HP, 20 ->
  18.5 (the hit only), the clutch's water under the body. A skeleton on the ground 7 off shot nothing in 40 s both
  times.
- **The water drop beside its own column** (the same e2e, a column of 16 and of 36, the landing in the next cell, a
  strip 4 high past it, a water bucket): 10 of 10 down in the landing cell by the server's feet, 0 HP, 0 corrections,
  the clutch's water each time; a drop of 16 in 48 and 49 ticks, of 36 in 60 and 61; the body's middle 0 to 0.04 from
  the landing's middle; the box's least gap to the column's face 0.118 at the e2e area and 0.159 to 0.182 at x 9 600
  (FACE_GAP 0.08), never on it.
- **A strip of 24 placed beside a strip 22 up** (e2e build-height `walkway`, a job, a water bucket carried, the stone
  strip there already; the same in two runs): walkways off, the bot at the strip's foot (a start up on the strip without
  walkways plans nothing there): done 24 of 24 in 127 s, 4 columns, 74 scaffold blocks placed and dug, 113 to 114 s of
  it pillaring, 4 walks of 40 blocks, 0 HP lost; walkways on, the bot up on the strip: done 24 of 24 in 27 s, 20 walks
  of one step along the strip (20 s with the way off), 0 scaffold blocks, 0 pillars, 1 water drop of 23 at the end, 0
  HP lost; 0 deaths and 0 cells wrong both ways.
- **The offline measure of the tall e2e art** (build-b28, the job's plans on a flat world, the time model): walkways off
  4 092 cells an hour, 176 columns; on 4 095, 173 columns, 14 kept tops stayed on, 9 walks along the build.
- **build-mapart-tall** (a 1 x 1 staircase art on the valley rule, 22 high, 4 484 blocks with its supports, home
  about 128 blocks off, a water bucket carried, the e2e's `WATER` and `EXTRA` 21; the physics change of the same day in,
  the body's box across in float32): walkways on: done 4 484 of 4 484, 0 skipped, 0 cells wrong of 46 080, map pixels
  1 920 checked and 0 fixed, 80.8 min, 11 fetch rounds; pillar 1 751 s for 1 969 pillar jumps (0.89 s a jump), 1 969
  scaffold blocks placed, 701 dug (508 s with a stone pickaxe, 11 by hand in 110 s), 1 268 left hidden; 10 walks along
  the build (8 steps down, 39 s), 12 ways off by water, 127 of 127 water drops in their landing cell by the server's
  feet (the deepest 16), 0 HP lost, 0 deaths. Walkways off on the same tree: done 4 484 of 4 484, 0 cells wrong,
  77.0 min, 9 fetch rounds; pillar 1 668 s for 1 955 jumps (0.85 s a jump), 1 955 placed, 725 dug (532 s, all with a
  pickaxe), 1 230 left hidden; 125 of 125 water drops in their landing cell, 0 HP lost. So walkways on cost 3.8 min on
  this art: 14 more pillar jumps and about 4 % more time a jump, 11 digs by hand (a pickaxe worn out in the middle of a
  column), 2 more fetch rounds (38 more cobblestone left hidden, the bucket's slot, one more pickaxe), 39 s along the
  build. Track B27's two runs before (no walkways, the physics before):
  76.5 and 76.9 min, pillar 1 671 s for 1 955 jumps (0.85 s a jump), 1 955 scaffold blocks placed, 725 dug (535 s),
  1 230 left hidden, 9 fetch rounds.
- **Where a column won** (the job's plans of the same art replayed offline with walkways on; the e2e log does not
  record the pricing): the first section priced a walkway against a column 135 times, the second 38; the column won all
  173, each time with no walkway stand in reach of the cell: 113 with the bot on the ground (no walk leads up onto the
  build there), 60 with it on the build (55 on a build cell, 5 on a walkway cell); none by cost, none for want of a
  bucket, and with a step up beside a deep drop allowed a walk reached none of the 173 either. Walkway stands placed 43
  cells, all after a kept top stayed on (14 tops); 2 978 cells were placed from column tops and 1 290 from stands on
  the ground or a low part of the build. The art's strips rise 21 over 15 rows in steps of 2, 1, 2, 1, each block on 1
  or 2 cobblestone supports; a column top serves about 26 cells, 0.53 s of pillar and dig a cell.

### Still missing (Track B28)

- No live run: walkways ship off (`buildWalkways`), as every body behaviour that can kill does until tried on real
  terrain.
- A walkway comes into a plan only when the bot is up on the build already: from a kept column's top, or a build
  started or resumed up there. A staircase map art does not use its strips: the valley rule (decision 0133) makes each
  step of a strip 1 or 2 by the column's parity, and every block hangs on the strip's chain from its low end, so a
  strip is built uphill while a walk takes it downhill only (no step up 2, and no jump beside a deep drop). On the tall
  e2e art the offline plans priced a walkway against a column 173 times and the column won each time, every time with
  no walkway stand in reach of the cell (113 from the ground, 60 from a stand on the build), none by cost; with a step
  up beside a deep drop allowed none of the 173 is reached either. The walkway's cells there come after a kept top
  stayed on (43 cells from 14 tops). Not built: a strip placed from the top down while walking down it (a kept column
  at its high end, each next block clicked onto the side face of the block the bot stands on, from the sneak's edge
  stop 0.27 past the face, then a step down of 1 or 2). It needs a stand at the edge in the reach check and a strip
  order for valley arts. By the time model it loses where a column top serves about 26 cells (0.53 s of pillar and dig
  a cell against 1.55 s a step down, the tall e2e art) and may pay on a taller art, whose columns are about 3 times
  higher for the same cells a top serves.
- A stone pickaxe can wear out in the middle of a column: the rest of that column is dug by hand (10 s a block of
  cobblestone) until the next fetch round brings a pickaxe. In the tall e2e with walkways on this came 3 times, 11
  blocks by hand, 110 s. A round does not yet count the pickaxe uses the columns ahead need.
- The edge rule was measured on stone only; the walk takes any floor whose collision is one full cube (the sneak reads
  the collision box, not the kind). Slabs, carpets, stairs and other part blocks beside a deep drop are no walkway.
- A step up beside a deep drop (a jump, the sneak let go) came up 6 of 6 in the probe but is not taken: three tries at
  two places are too few to rely on a jump beside a fall.
- A knock off a walkway was measured once a side, from a husk's hit on a strip 12 up; an arrow's knock was not (the
  skeleton shot nothing in 40 s), nor a knock with no water bucket in the hotbar (a walkway needs one carried; the
  runner puts it in the hotbar before it wants the clutch).
- The walk along the build stops on each cell's middle (0.86 s a block against about 0.77 s for an unbroken sneak);
  a straight run walked in one go was not tried.
- The time model's column values (walk start, pillar, dig) come from earlier e2e runs and the live time lines, not from
  this probe.
- A build started up on the build with walkways off plans nothing there when no walk leads down (`nothing to do`, every
  cell skipped `out of reach`), as before: the plan without walkways knows no water drop. A job of more than 4 096 cells
  comes down first; a smaller build needs a start on the ground.
- Up on a walkway a cell is placed from a stand along it within the time of a way down and a walk (`walkwayServes`, 5.4
  s); a cell farther along comes off the walkway even when its column would take longer than the walk.

## The end check (decision [0160](decisions/0160-scaffold-the-build-hides.md) addendum)

Asked whether anything checks that no block is missing once a build says done: on a live 2 x 2 valley map art the
answer was no, three ways. The art's done line had no `map pixels:` part: the pixel check walked to a part of the art
that was not loaded, the walk (a trip of the build's own) paused the build, and the check was not taken up again when
the build went on, so the art ended `done` unchecked. A restart's resume counted `118934 of 118730 done` and `51427 not
loaded yet (kept done)`: cells kept done that nobody read again before `done`, and more marked cells than the build
had. And the job's total then grew to 119 090: the resume chose the valley's supports again from the ground it saw, 156
supports in sections done long before, never placed. Since the end check every job (a large build, one fetched in
rounds, any resume) reads what it counts done before it says done, and a build the plain run would not check runs as a
job.

### What it reads

After the last section (and the section check's rounds, the sweep, the cleanup and the melt round), every cell the
progress marks done is read from the world, part by part (`TILE_SIDE`, 32 x 32 columns):

- a cell holding its block (or what the block becomes once placed) is done;
- air (or a liquid, or a layered cell with fewer layers than the file) where its block was is gone: placed again by a
  section of its own (`[end check]`), counted among the cells undone since placed;
- another block is left (never dug: someone changed it) and counted;
- the build's own water and its snow have their checks (the drain, the melt round), as before.

A map art's column tops are read in the same pass (decision 0160 point 5). A top is checked by its map colour ("Pixels
by map colour"). A block above a top, up to 64 over the art, is dug. A missing or wrong top is dug if it needs to be
and placed again. Since Track B31 the pixel round works part by part: for each part of 32 x 32 columns, nearest first,
one `[pixels]` section digs the part's blocks over or in its tops, highest first (a clear of the listed cells only),
and the next section places its tops again. Before this, the round made one dig section a column and then one place
section for all the tops: a plan and a walk for every pixel, which is far too many on a resumed art with about 1 800
dirt pixels. The round's digs also take the tops that a resume left as another block. Before, those were skipped, so
the place found the cell taken and the wrong top stayed. The check then reads again: a
round after the first reads only the parts a section since then changed and those it could not read. The cells gone
share the section check's end rounds (`UNDONE_END_ROUNDS`, 2: a cell broken again after each is left and said, never
placed in a loop); a map art's tops have the pixel rounds (`END_ROUNDS`, 2). The log says each round (`build: end
check: 4484 cells counted done read (2 walks to parts not loaded): 0 gone, 0 another block (left), 0 not read (not
loaded)`). The end line says it on a map art, beside the pixels, and on any build whose check walked, found another
block or could not read a cell: `done, 512 / 512 placed, 0 skipped ...; end check: 512 cells read (3 walks to parts not
loaded); map pixels: 512 checked, 1 fixed`.

### Parts not loaded

The bot's world model holds only the chunks round it (the server's chunk radius, and the model drops a column 2 chunks
past that). On the Realm the radius is 10 chunks (about 160 blocks) while a 2 x 2 art's corners are about 181 blocks
from its middle: no spot sees the whole art, so the check always walks there. The parts loaded are read first; then the
nearest part not read is walked near (its middle within the build's box, 16 blocks, `END_NEAR`) and read right after
the walk, with every other part loaded by then. What each part gave is kept in the job: across the pause each walk makes
(a walk is a trip of the build's own, which pauses its process; the job takes the check up where it was when it runs
again) and across the rounds, so the parts read before a walk are not lost when they drop out of view behind it. A part
the walk did not load is read as it is: its cells are not read. Its own line says each walk (`build: end check: the
part at X Z is not loaded (D blocks away): walking near it to read it`).

### Builds that run as a job

A small build (one section that fits) runs plain: one plan, one runner, no end check. Two kinds of it now run as a job:

- **A map art**, whatever its size: its pixels and cells are read before `done` (a plain run read none).
- **A build partly past the loaded world**: its plan skips the cells whose chunks are not loaded (`unloaded`), and a
  plain run left them out of its count. A flat art of 512 cells two map squares wide, started from one end with a
  chunk radius of 4, planned `192 to place, 320 skipped (unloaded)` and ended `done, 192 / 192 placed, 0 skipped`: 320
  cells never placed, never counted. A job walks there, plans them and reads every cell before `done` (one line says
  it: `build: 320 cells past the loaded world: run as a job (...)`).

### What it cannot read

A cell counted done that could not be read is no done build: the job stops with them, never `done` over cells nobody
read (`the end check could not read 50 cells of the build (their parts did not load where I walked): !build resume
reads them`). The resume says the cells it keeps done unread (`; 5660 not loaded yet (kept done; read before the
end)`), and a resume of a done map art reads every cell again with its pixels (`; done before: every cell is read again
and its map pixels checked`).

### The build's own cells at a resume

The resume counts the build's own cells: its total is the cells of the build as it is resolved now, and a cell the
progress marks done that is no cell of the build now is unmarked and said (`; 2 marked done that are no cell of the
build now (dropped)`; before, the marks counted: `118934 of 118730 done`).

A valley map art's supports (the blocks under an art block over a drop, decision 0133) are chosen once, when the build
starts, and kept in the progress (`supports`, a bitset over the box like the cells done): every resume builds the same
supports, whatever ground it sees then. A progress from before kept none: its supports are, once, the cells it marks
done that are no art cell, and those the art computes now under art blocks not placed yet; one line says it and they
are kept from then on (`build: X: N supports kept from now on (...)`).

### A plan made again that is the one cut off

A section whose walks to its stands found no way from where the bot stood (cut off) is planned again from there; when
that plan is the same as the one cut off (the same steps, the same stands), the same walks would fail again. Then the
runner climbs to its first stand at once (`build: section 56 of 72 planned again from X Y Z is the plan that was cut
off: climbing to its stands at once`) instead of walking first. On the live art a section of 5 cells was planned twice
the same, and the same walk failed again for about 45 s before the climb that got there.

### A command given during a fetch round

A fetch round runs its steps as processes of their own (the box steps, the `!get`s, the trips): each one added after an
owner's command outranked it (the manager runs the newest user process), so a `!repair elytra` typed during a round was
paused by the round's next step, again and again, and the next `!repair` said `repair: busy already`. Now a command
given after the build began (any user process in a scope of its own; the round's own steps and those its dispatch makes
are the build's) is waited for: the build's next step, its next process, the round's food, upkeep and box steps start
only once it has ended, said once a command (`build X: waiting for !repair elytra to end; the fetch round goes on after
it`, then in the log `... ended: the fetch round goes on (waited 12 s)`). The time waited does not count against the
round's limits. A round's upkeep step (decision 0121 addendum, run inline) stops at once when a command takes control
from the round (`build: fetch for X: !repair elytra was given: the upkeep step stops (the round waits for it)`), so the
command's own work never waits behind it.

### A section's plan skips are in its work

The status total is the cells to place (decision 0160 point 6). A section's plan that skipped cells (out of the loaded
world, out of reach) left them out of the section's work, and the sweep that placed them later is in no total: a strip
of 70 cells whose plan found 31 past the loaded world said `70 / 64 placed`. A section's plan skips are now in its work
(a column's own step skipped is not: its cells are); an [again] section of the skips of a section in no total (the
sweep's) is in none either. K9's e2e of a 384-cell strip said `384 / 336 placed`.

### `still wrong` is what the world holds after the last round (Track B32)

A round's sections change the parts they work in, and the next round reads those parts again: the parts a section
places in, the parts it digs in (a pixel round's dig sections, which place nothing: before, only the parts placed in
were read again, so a part whose blocks over its tops were all dug kept its first reading and the end line said `51
still wrong after 2 rounds` of blocks no longer there), and every loaded part (a walk or a fall changes parts no
section names). The last round reads the wrong tops and the blocks over tops it found once more before the line, and
says only those the world still shows; a column read wrong again is not counted fixed (`N fixed`).

### Placed never past the total (Track B32)

A cell the plan finds holding another block (`occupied`: a dirt pixel still dirt where the plan builds coarse dirt, a
top of an art built before) is no work of its section; a later round that places it (a pixel round, an end-check round)
counts it in the build's total as it places it (since Track B33 the total holds such a cell from the start: "Cells
holding another block are said"). Before, the total left such cells out and the placed count went past it: a resume of a stopped pixel round said `117877 / 117718` and then `119021 / 117718 placed` (its 1 303 dirt tops,
unmarked by the stop, placed by the next pixel round); a new build over an art built before, `16 / 0`.

### No scaffold outlives the build (Track B32)

The scaffold a run leaves out (the climbs, the walks with scaffold blocks, decision 0138) is dug once the sections are
done, and again after each end-check round that adds sections: those sections climb too, and their blocks were left
standing over the art (32 at one `done`). A climb keeps every throwaway block that appears near the body while it
walks (the world's block updates), wherever the walk went: the scan of a box round its start and its goals missed a
pillar staircase built above that box (169 blocks over a live art, found by its end check a day later). A scaffold
block still out when the build ends (no dig reached it) is said in the end line (`scaffold: ... / N still out (out of
reach)`). `climb ended: unreachable; 0 scaffold blocks left on the way` is the same climb ending with no way found and
nothing placed: it leaves nothing.

### Cells holding another block are said (Track B33, decision 0160 addendum 4)

A build leaves a cell that holds another block as it is: it never digs a block it did not place. Such a cell stays in
the build's total, is never counted placed, and the end line says it:

- **The total is the build's.** A cell a section's plan finds holding another block (`occupied`) stays in the
  section's work, so the total is every cell of the build. Before, a job dropped it: a file build of 264 cells with 3
  cells of stone in it ended `done, 261 / 261 placed` and never named the 3.
- **Placed counts only what is right.** A cell counted done that the end check reads holding another block comes off
  the placed count and is held like the cells the plan found occupied. The resume's survey does the same for the cells
  it reads changed to another block (`1 another block (left as it is): x y z stone`).
- **The end check reads the held cells too.** One that holds its block now is done (`found`). An empty one is placed by
  the check's own section (it is not counted as undone since placed: it never was). One still holding another block is
  said.
- **The end line says them**, first among its lists, so they are the last thing a cut takes: `build file box at x y z:
  done, 261 / 264 placed, 0 skipped in 9 s ...; 3 cells hold another block (left as they are): x y z stone, x y z
  stone, x y z stone`. Past 3 cells the line says `+N more`, and `!build more` lists them all. When the line is too long
  only the count stays. A plain run (one plan, no end check) says the cells its plan found occupied that still hold
  another block at its end. Since Track B34 its total holds those cells, as a job's does (`done, 24 / 25 placed ...; 1
  cell holds another block (left as it is): ...`), in `!build status`, the stop line and the end line alike. Before, a
  plain run of 218 cells with 3 of stone said `/ 215` in its status and its stop while its resume and end said 218.
  Cells already holding their block when a build begins are no work of it, in a plain run as in a new job; a resume
  counts them done. A clear or a replace counts its work.
- **The progress keeps how many** (`held`). A build done but for its held cells is done: its home chores no longer keep
  its blocks for it ("A resumable build keeps its blocks").

Nothing digs a held cell: a setting or argument that replaces them (only where `allowBreak` permits) is not made.

### Held cells are never billed (Track B34, decision 0160 addendum 5)

The bill counts only the cells the build will place. A cell the plan leaves holding another block (`occupied`, or a
layered cell with more layers than the file) is in the total but not in the bill. That holds for the bill before a
start, the bill of a resume, a fetch round's ask for the sections not planned yet, and what `!build status` says is
still needed. A job reads such cells by the plan's own rule (plan.ts `cellFill`) when it starts. Still billed: a cell
holding a scaffold block of the build (dug, then placed), a cell not loaded, and a map art's wrong tops (its pixel
rounds dig and place them). On the Realm, a resume of a box with 6 held cells billed `8 cobblestone, 3 oak_planks` for
5 cells that needed 3 cobblestone and 2 planks, and with 4 and 2 carried it refused a resume it could do. A held cell
that is emptied later is placed by the end check, and a fetch round brings its block.

### A resume of a done build reads it (Track B33)

`!build resume` of a done place build reads it before it answers. Before, only a map art did. Its survey reads every
cell the progress marks done (as any resume does) and every other cell of the build:

- **Every cell known and in place, or holding another block:** `build: file box at x y z is done (nothing to resume):
  its 264 cells read, 261 in place; 3 cells hold another block (left as they are): ...` (with none held, `its 264 cells
  read, 264 in place`). No job runs.
- **Anything gone, changed or not loaded:** the build goes on like any resume (`resuming build file box at x y z: 256
  of 264 done; 8 changed since, 5 air again (placed again): ..., 3 another block (left as they are): ...; done before:
  every cell is read again`). It plans what is gone, places it, and its end check reads every cell before it says done
  again.

A done clear or replace answers `is done (nothing to resume)` as before. Before, a done file build answered `is done
(nothing to resume)` without reading anything, while 5 of its cells were air and 3 were stone.

### Measured (decision 0160 addendum, BDS 1.26.60.6, flat, peaceful)

e2e build-endcheck (`BUILD_ENDCHECK=1`): a flat map art 256 x 2 (512 cells, two map squares wide) started from its west
end, the bot's chunk radius 4 (its world model drops a column 7 chunks off, 112 blocks), before -> after:

- **art** (a placed cell at the west end set to air while the bot stood about 200 blocks east, its chunk not in the
  bot's model): a plain run, `192 to place, 320 skipped (unloaded)`, then `done, 192 / 192 placed, 0 skipped in 73 s`
  with no end check and no `map pixels:` (the bot never went east, 320 of the 1 536 cells compared differ: the art's
  east part never placed) -> `done, 512 / 512 placed, 0 skipped in 200 s (4 sections); end check: 512 cells read (2
  walks to parts not loaded); map pixels: 512 checked, 1 fixed`; the cell found by the check after its walks and placed
  again, the world equal to the file (0 of 1 536 cells differ).
- **restart** (6 cells at the east end set to air, the bot gone and back at the west end, the 6 unknown to it): after
  the art before, the resume said `192 of 192 done; done before: its map pixels are checked` (the 320 not placed and
  the 6 gone unsaid) -> the resume said `512 of 512 done; 320 not loaded yet (kept done; read before the end); done
  before: every cell is read again and its map pixels checked`, the check walked 3 times and placed the 6 again (a flat
  art's cell is its column's top: the pixel check's): `done, 512 / 512 placed ...; end check: 512 cells read (3 walks
  to parts not loaded); map pixels: 512 checked, 6 fixed` in 49 s, 0 of 1 536 cells differ.

e2e build-room `elytra` (decision 0121 addendum's strip of 384 cells, 200 blocks from home, fetched in 4 rounds):
`384 / 336 placed` -> `done, 384 / 384 placed, 0 skipped in 147 s (2 sections, 4 fetch rounds); end check: 384 cells
read (1 walk to parts not loaded)`, 0 of 384 cells differ.

e2e build-repair (`BUILD_REPAIR=1`, Track B32): an art of 128 x 8 (384 dirt pixels in three parts, 12 cobblestone
blocks over the tops of a fourth, a staircase and a floating pillar) built, its dirt pixels set back to dirt, resumed,
stopped as its pixel round started (the tops unmarked, still dirt) and resumed again: `3 fetch rounds` of 128 coarse
dirt each, `done, 1024 / 640 placed ...; map pixels: 1024 checked, 393 fixed (384 dirt pixels made coarse_dirt), 9
still wrong` with 0 cells wrong in the world -> 1 round of 384 coarse dirt, `done, 1024 / 1024 placed ...; map pixels:
1024 checked, 393 fixed (384 dirt pixels made coarse_dirt)`, 0 cells wrong; about 860 s both (the home 10 blocks from
the art), no block left over the art either way (6 scaffolds placed, 6 removed).

### Still missing (decision 0160 addendum)

- No Realm run.
- A small build that runs plain (one section that fits, all of it loaded, not a map art, no fetch) has no end check;
  its runner checks each placement as before. Since Track B33 its end line says the cells its plan found holding another
  block, but its count stays its work.
- A part is read once a round: a cell changed in a part read before the bot walked on is seen only by the next round
  (if any) or a resume.
- The check reads the world model, not the map item: a map's own pixels are not compared.
- A cell left holding another block is said, never dug or placed (no setting replaces it, even with `allowBreak`).
- A command given during a step the round dispatched keeps the step: the round waits for the command at its next step.
  The trips home and the takes and parks done inline (not as processes) are not cut short by a command.
- The supports kept for a progress from before are those it marks and those the art computes under art not placed yet:
  a support the run before chose differently and never placed is not known.

## Food through a build (decision [0154](decisions/0154-tall-valley-builds.md) addendum, decision [0168](decisions/0168-no-takeoff-a-knock-kills.md))

A build of hours must never starve the bot. The food stock ([food.md](food.md) "What it does by itself") refills only
within 64 blocks of home, and a build at a far site spends most of its time there. So the build looks after its own food
(skills/build/food.ts, chat/commands-build.ts `takeFood`, `foodStep`, `foodRound`):

- **Every round at home takes food.** A fetch round, and a build's start fetch, take food out of the home chests while
  fewer than `foodStock` (40) points are carried (loose and in the carried boxes; rotten flesh and the like do not
  count), wherever the site is: the best food first, up to twice the larger of `foodStock` and `foodMin` (a round that
  left the bot under `foodMin` would send it home again at its first step back). A round keeps a slot for it when it
  names its blocks. The log says what it took (`build: food at home for fetch round 1 (0 food points carried,
  foodStock 40): took 10 cooked_beef from home`). `foodStock` 0 takes none.
- **Under `foodMin` (10) points carried the next step is a food step.** Between two steps (on the ground, never in the
  middle of a column) a build with fetch makes a trip home for food alone: a food round, `build: food round for <label>:
  8 food points carried (foodMin 10)`, which takes food up to twice the larger of `foodStock` and `foodMin`, and back to
  the build as after a round (`build: food round for <label> done in 41 s: took 9 cooked_beef; 80 food points
  carried`). The eater eats food in the carried boxes by itself, so boxed food counts as carried. With no food at home
  (by the chest memory), or a food round in the last 10 minutes that brought none, it says so once as an alert and goes
  on: `food while building <label>: 0 food points carried (under foodMin 10), and the home chests hold no food: put
  food in a home chest (the build goes on while my health is over 6)`; with food at home it ends `bring me food`. A
  plain run (a build of one section whose blocks are all in hand: it has no rounds) makes no trip home: it says so in
  the same alert (`..., and this build makes no trip home for food (one bigger than a section, or short of room,
  does)`).
- **Starving at critical health with no food to be had, the build stops.** With the food bar at 0, the health at 6 or
  less, no food carried and no food round to be had, the build takes its scaffold down and stops: `build <label>:
  stopped at N / M placed ...: starving with no food at home or carried: put food in a home chest and !build resume`.
  With food at home it makes the food round instead. A plain build stops too.
- **No takeoff at a health a knock kills.** A build's trips fly by the automatic flight, which refuses to take off
  under `fleeHealth` (never under 6); the trip walks and says why (decision 0168, docs/flight.md "A walk instead of a
  flight is always explained").
- **A resume after a death waits until the bot is home.** After a death, `!build resume` farther than 1 000 blocks from
  home says `build: <label> waits until I am home: I am 9500 blocks from home after the death (more than 1000); !home go
  or bring me back, then !build resume` and resumes nothing.

### Why the rule before never ran

The far-site rule took food only for a site farther than 64 blocks from home, measured from the box's middle, else from
the plan's first cell. A file build has no box; on a live map art the first cell lay 17 blocks from home while the art's
middle was about 170 away, so the rule took nothing, and said nothing, in 27 rounds over two days, with 160 golden
carrots in the home barrels. At the site the food stock refused (home farther than 64), the bot starved for 25 minutes,
built on to 0.78 health and died on the next round's takeoff.

### Measured (2026-12-02, BDS 1.26.60, flat)

The e2e build-food (test/e2e/build-food.test.ts, `BUILD_FOOD=1`) on a flat world, the site about 80 blocks from home,
before (the source before this change) and after:

- **A round takes food.** A fill 10x2x8 of stone with nothing carried and 32 cooked beef in a home chest: before, 1
  fetch round, no food taken, 0 beef carried at the end (35 s); after, `food at home for fetch round 1 (0 food points
  carried, foodStock 40): took 10 cooked_beef from home`, 10 beef carried at the end, 160 of 160 placed, blocksdiff 0
  (42 to 43 s, 3 of 3 runs).
- **Hungry in the middle of a section.** A job (fill 12x2x24, 576 cells, its stone fetched in rounds), 2 beef carried,
  `foodStock` 5, then `/effect hunger 60 255` (the bar empties in seconds) on normal difficulty: before, no food round,
  the food stock refused (home farther than 64), the health under 6 69 to 76 s after the effect, stopped by the test at
  126 to 464 placed (3 runs); after, a food round 51 to 52 s after the effect, the least health 7.0, 576 of 576 in 133
  to 135 s with 3 fetch rounds (3 of 3 runs).
- **No takeoff at 3 HP.** `/damage` to 3 HP, the automatic flight on: before, `!goto` 300 blocks off started a flight
  and `!fly` said `flying to ...` and took off; after, `!goto` walks with `not flying: health 3.0 is under 8: no takeoff
  (a knock at the takeoff or the landing would kill)` (the test's `fleeHealth` is 8), and `!fly` answers `fly: health
  4.0 is under 8: ...` and stays on the ground (2 of 2 runs).
- **A respawn far from home.** A death by `/kill` about 54 000 blocks from the world spawn, no elytra: before, the bot
  set off to walk home and was still walking after 120 s; after, `I respawned 54130 blocks from home and cannot fly: no
  elytra (...); I stay here (bring me an elytra and rockets, or !home go to walk)`, and the health the trip read was
  the server's 20 (3 of 3 runs).

A long build with food at home (build-mapart-tall, water on, 21 stacks of cobblestone over the need, 32 cooked beef in
a barrel; 4 484 cells): the first round took 10 cooked beef, no food step and no food round in 78.8 min (the bar never
went low enough to eat). It stopped at 4 465 of 4 484, at fetch round 11: 2 stone, 3 terracotta and 1 wool short at
home after every stack of them had been taken. The losses came after a refused hotbar move left the bot unable to dig
down a column (`descend ... timed out: waiting 11 s for the hotbar`), shut in, digging 2 of the build's blocks to get
out; no food work ran then. A run of the source before this change with the same configuration placed 4 484 of 4 484
in 76.9 min.

### Still missing

- No run on a live world yet.
- The eater is interrupted by the build's own steps (`eat: ... interrupted`, often several times a minute while a
  section places): the bar falls faster than it would with whole meals.
- A food round can come home to find the food stock has already taken food for it (the food stock acts at home): the
  round then says `took none`, and the bot is fed all the same.
- A plain run (one section, all its blocks in hand) makes no trip home for food; it only says so once.
- The food step runs between steps on the ground only, never in the middle of a column; a column of many blocks goes
  on while the bar is low.
- After a respawn far from home the bot stays where it respawned when it cannot fly; nothing yet fetches an elytra for
  it.
- The hunger in the e2e is extreme (`/effect hunger` at amplifier 255); a real day's hunger was not measured.
- A long build can end a few blocks short when blocks are lost on the way (seen once: a refused hotbar move, then a
  dig-out from a column); nothing counts or replaces them before the last round.

## Never stranded (Track B10, decision [0135](decisions/0135-never-stranded.md))

A build must never leave the bot somewhere it cannot walk out of, and when it is there anyway (its own blocks round
it, a pocket it was pushed or fell into, a pocket the world had) it gets itself out.

- **Every walk's goal has a way out.** B9's rule (`wayOut`, "A way out of the stand") held for the stand a block is
  placed from. The other walks of the runner were not checked: the walk to a box stand (any stand within 6, then 32
  sideways and 12 down, with a free cell beside it), the walk to a column's foot, and the foot a column top comes down
  on. A walk drops up to 3 blocks, so it can enter a pocket the build closed earlier from outside, and nothing walks
  out of one. Box stands are now checked with `wayOut`, the nearest 12; a block placed from a column top (and each
  block of a burst there) must leave the column's foot a way out once the column is dug (`baseOut`).
- **Dug out when shut in.** A walk of the runner that fails where the bot has no way out (`wayOut` from its feet), or
  fails twice from the same cell the way a shut-in walk fails (`no progress possible`, `unreachable`), digs the
  cheapest way out: `digWayOut` is wayOut's walk in which a cell in the way may be dug (a scaffold block costs 1, a
  block of the world 4 (never put back), a block of the build 6, one that does not drop itself 30, each step 1; never bedrock and the
  like, a container, an interactive block, a block under a falling one or beside a liquid; at most 8 cells). The bot
  digs along it (walking up to each dig), picks up the drops and walks again; at most 6 times a run. A wall 3 high
  round the bot costs 2 cells of one side; a wall of bedrock with soil under it is passed under.
- **What was dug goes back.** A cell of the running plan dug that way is placed again before the runner ends, from
  any stand (the way-out rule as ever); a cell of another section, or one the plan found there already, is unmarked
  in the progress and planned again in an `[again]` section right after the running one (at most 4 a job). A runner
  on its own (no job) places back a plain block it found there already; one with states is reported skipped.
- **A cell for a box.** When no stand with a free cell off the build is found near the bot (6, then 32 sideways and
  12 down), the box may go on a cell of the build not placed yet, standing on what is there; never a planned stand,
  a scaffold cell or a column of the plan, never a cell holding its block. It is picked up again at once, and a stop
  finds it in the progress file like any box out.
- **No false `out of`.** A refill that found no cell for its box leaves the item in the boxes; a fetch round's bill
  counts what the boxes hold as had, so the round did nothing (`done in 0 commands`) and the next ask stopped the
  build `out of stone` while the boxes held hundreds. Such a round now takes the items out itself (the round's own
  take, off the build's box when there is no cell where the bot stands) and counts it as a step; when nothing came
  out it stops with `my shulker boxes hold N item, but nothing came out of them (why)`. The runner's own stop, after
  a box job found no cell, says `no cell to set a shulker box down near x y z (my shulker boxes hold N item)`.
- **The boxes handed over, all of them.** `!build ... fetch` picks up the boxes lying near the bot in passes (at most
  3) while a pass brings one in: a box that lands after the first pass has planned its walks was left lying (8 of 9
  picked up), and the bill said `cannot get` for its blocks.
- **A round that fits what the kit leaves free.** A bot that carries its own kit (4 tools, a bow and arrows, an elytra,
  food, rockets, a throwaway stack, 17 boxes: 27 slots) has few free slots for a round. Two stops came of it: a round
  brought the finished blocks of the section from home (azalea leaves, moss, wool, coral: about 20 kinds) before the
  logs for its planks, and then `!craft jungle_planks 64` had no room (`cannot craft ... yet; my inventory is full`);
  and a round with 3 free slots ran `!bring azalea_leaves 128 home` twice (`changed nothing`): a take out of a box in a
  home chest needs the box's own slot and 2 more (`slotsForTake`), and the bill's rule kept only 1 free. Now a bring
  takes what the crafts use first; a craft that can be made now is made before a finished block is brought; a bring
  leaves 3 slots free (`FETCH_FREE_MIN`), and a finished block also the slots of what the crafts still make; a bring
  that does not fit stows the bill's loose items into the boxes first, else parks what the bill does not use, else
  brings the part that fits; a job's round with nothing more fitting and some of the bill carried is done with what
  came (the build goes on, the next round brings the rest). With nowhere to make room the stop says so: `my inventory
  is full (3 free slots, my shulker boxes are full) and the home chests are full: !bring ... needs 4 (give me an empty
  shulker box, or room in a chest at home)`, and a round stuck on its crafts adds `my shulker boxes too and the home
  chests are full` (read home chests none of which has a free slot; the Realm's two site chests were full, and four
  more chests let the build go on). The bow's arrows are the kit (never parked), like the rockets and the throwaway
  stack.
- **A round is cut to its room.** A third stop: a round sized to the whole running section (about 25 kinds, thousands
  of blocks) at 13 of 36 slots stuck on `!bring smooth_quartz 192 home changed nothing`. The section's free room was
  counted twice: the build's items carried held slots counted free, and what is had also cost no slot. A round's room
  is now the empty inventory slots (less `SLOT_MARGIN`, the build's items carried counted as taken), the slots it may
  park and the free slots in the carried boxes; `roundNeed` takes the running section's cells in build order
  (`remainingNeed().seq`) until that room runs out, one slot more for each kind not had (the stack a craft or a take
  passes through). What is had costs nothing. Nothing is filled up to a stack from later cells: what a round brings is
  the part the runner places before it runs out again, so nothing of it is left to fill the boxes (filled up, a test
  with 17 slots of room stuck in its eighth round). A round with no room at all still asks one stack of the next kind,
  and the fetch makes room for it or says why it cannot. The test: the kit above with 7 free slots and 10 in the
  boxes, 25 kinds of 100 cells: 20 rounds of at most 8 kinds, `done` 2 500 / 2 500.
- **The table comes too.** The craft chain counts a crafting table in a box or a home chest as had and puts it back
  (a table is not used up), so no step brought it: on the test server a round parked the table, a later round needed
  a furnace (smooth stone slabs), and `!furnace` (which crafts from what is carried) stopped the build with `!furnace
  changed nothing`. When the furnace or a craft needs a table, none is carried and none is crafted, the bill takes one
  out of a box (`unbox`, before anything else) or brings it from home.

## The upper floor with a real kit (Track B11, decision [0136](decisions/0136-upper-floor-with-a-real-kit.md))

A bot that carries its own kit has few free slots, and a furnished house has floors covered in carpet, lamps on posts
and shelves on walls. With both, the house's upper floor stalled: cells skipped for want of room on a column took the
floor from the cells over them, each of those was tried three times with a walk search of half a minute, and nearly
every shortage was a fetch round. The rules below hold for any build.

- **One load rule: the inventory is the boxes' cache.** Everything the runner takes out of the carried boxes on the
  ground goes through one rule (`BuildRunner.restock`):
  - the **stretch** is the steps ahead, in order, as far as their kinds fit in the slots the build may fill: the free
    slots less 4 (`LOAD_MARGIN`) and the stacks of loose build items a box would take;
  - each kind of the stretch comes **as the stretch places it**, no more: at the stretch's end the build's slots are
    free again, and the next load needs no room made;
  - when the take needs more free slots than there are, loose build items the stretch does not place go into a box
    first: the kinds the plan places last first (those it places no more before any), whole kinds, only as many as it
    takes (`evict`). The items of the build's other sections count (the job tells the runner the whole build's items).
    A kind the stretch places is never put away, so no load undoes the one before it;
  - what still does not fit is left for the next load, the kinds used first first.
  Out of one block after that (its box came after a full inventory), that kind alone comes, one stack, with room made
  the same way. Before, three rules worked against each other: a refill took everything the plan had left of one kind
  (300 planks), the next load put all but its stretch's share back (297), a take stopped part-way at a full inventory
  (5 green wool of a stretch's 30), and each such shortage with a full inventory ended in a fetch round whose one step
  was a stow that the next load undid. Whole stacks (a stack takes its slot whatever it holds) were tried and are
  worse: the house built offline by the real job and runner on a fake bot (15 free slots) took 89 loads and 63 stows
  with them, 94 loads and no stow without; with 9 free slots 376 and 277 against 387 and 3. What a stack brings too
  much of has to be put away when the next kinds need its slot.
- **A round that only stows is no round.** A fetch round's stow (`nextFetchStep`, below 8 free slots) runs only when
  the round still has something to bring, get, make or take out that needs the room. 57 of the house's 60 rounds
  before the restart were that one stow, each undone by the load after it.
- **A block no box takes comes when its cell is next.** A shulker box does not go into a shulker box: the 6 boxes the
  house places near the end of a section were brought by the section's first round and held 6 of 15 free slots through
  it. A round leaves such blocks out until the runner is out of one at its cell (`roundNeed`), then brings all the
  section places of that kind in one trip; a section's start does not ask a round for them.
- **A column never starts with a load it cannot carry.** Before a pillar the same load rule runs from the pillar's
  step: the column's own places are the head of the stretch, room is made for them, and what still does not fit is
  not taken. On the top a cell whose block is not carried **waits** (`wait:`) when a box holds it or a round can get
  it: it is not tried three times and not skipped. After the descend the runner loads again on the ground and climbs
  the same column for what waited (`columnAgain`, at most 4 climbs a column, `COLUMN_CLIMBS`; a fetch round first when
  nothing of it is carried or boxed). Steps done on the first climb are passed over; the column's blocks are counted
  out and in again.
- **Cells that wait.** The runner keeps the cells it should have filled and left open (`missing`). A later cell that
  has only such a cell to click, or whose planned stand has such a cell for its floor and no other stand reaches it,
  waits untried. So does a cell with no stand in reach while cells are missing, a cell whose walk the proof below
  rules out, and one whose walk the goto found no way for from where the bot stands. At the run's end what still
  waits is skipped with why it waited (`waited: ...`), and the job plans it again.
- **Planned again, bottom up, while a round places something.** The cells a section skipped as it ran are planned
  once more right after it (Track B9). Such an `[again]` section, and the sweep at the end, now try their own skips
  again as long as the one before placed something, at most 3 deep (`AGAIN_ROUNDS`), their plans' own skips with them:
  a floor cell placed in one round is the stand or the support of the cells over it in the next. Such a section (and
  the last blocks, and a scaffold block a restart left) is planned over the whole build's area, not one cut close
  round its few cells (`insideArea`, up to 2 M cells, `WHOLE_AREA_MAX`; a sparse build keeps its tiles): the planner
  takes every stand on its area's side faces as reachable from outside, and the faces of an area round 71 cells of a
  roof were on the roof, so the plan stood there and every walk was `unreachable`.
- **A walk no goto can make is not planned.** Before a walk to a stand the runner floods the cells a body could get
  to from its feet (`sim.ts walkReach`): steps of up to 1.25 with head room, drops of any depth, jumps over gaps of up
  to 4, ladders, vines, scaffolding and water climbed, doors, trapdoors and gates passed, carpets and other low blocks
  stood in, and, once the flood leaves the build's box, every cell of the box's faces. It allows more than the goto
  does, so when it reaches none of the stands no walk does, and the cell waits. A body the proof finds shut in where
  it stands digs itself out first, as after a failed walk (Track B10), and the proof runs again. The set is kept until
  a step or a dig-out changes the world. Before, each such walk searched about 125 000 nodes for 28 s before
  `unreachable`, three times a cell.
- **A build's walks never dig.** The navigator's dig way (`digWay`, on by default) digs up to 12 `natural` blocks when
  a walk has no way on foot, whatever `allowBreak` says, and a build's own stone, dirt, ore and leaves are natural
  blocks to it. After the house's restart a walk to a scaffold block left inside it searched 29 s, dug a block of the
  stone floor's second layer and went through; the cell was planned again and a fetch round smelted a stone for it
  (`fetch round 1 (out of stone): 1 stone`, in every run). A goto can now say `digWay: false` (`GotoOptions`), and the
  runner's walks, the dig-out's own walks and the build's short trips do: no way on foot is `unreachable`, the proof
  above says so without a search, and a body shut in digs out by the builder's own rule, which knows its cells.
- **A body stands on a carpet.** A stand's feet cell may hold a low block lying on the floor (a carpet, a layer of
  snow: every box of it at most 0.13 high, `LOW_TOP`; `feetFree`), for the plan's stands, the runner's, the way-out
  walks and the dig-out's search (which took a carpet for a block in the way and dug 3 of the house `to get out` of a
  room it could walk out of). A column still never starts on one (its first block goes into the feet cell), nor in a
  cell that holds a button, a torch, a plate or a rail: those have no collision box, a body stands in their cell, but
  no block goes there (`pillar: occupied`: a column planned on a floor button, and the 31 cells of its top skipped). Before, a carpeted room had no
  stand once its carpet was down: what goes over the carpet was reached from columns through the floor below or not
  at all. Planned offline, the house's upper floor skips 0 cells instead of 58 and uses 143 scaffold blocks instead
  of 375.
- **A column's base up to 4 away.** A scaffold column's base is looked for within 2 of the cell first (`COLUMN_NEAR`),
  then up to 4 (`COLUMN_FAR`) while a top still reaches the cell: furniture took every free cell under the high walls
  of a room two floors high.
- **A stand in cells the build fills later.** As its last try for a cell out of reach, the planner looks for a stand
  whose cells the build fills in a later layer (they are air until then; `SimWorld.standOver`); the step is marked
  `over` and the runner stands there for it too. A floor's second layer under a furnished room: every stand over it
  within reach was a cell of the furniture, and 5 plain cells of the house stayed open under it for good.
- **A block with states waits for its layer like a plain one.** A plain cell with no stand at its turn waits for the
  rest of its layer and is tried again while a round places something (Track B3). A block with states was skipped at
  once and left to the sweep at the build's end, shut in by then. Which cells that hit depended on where the bot stood
  when the section was planned: planned offline from eight starts, the house's second section skipped 4 double slabs
  from one, 4 stairs, a double slab and a block facing the player from another, a trapdoor from two. Now it waits the
  same way (unless a support chain or a door's hinge blocks were already set for it), then gets the last try above:
  from all eight starts every cell of the house is planned.
- **Blocks nothing holds are refused up front** (`skills/build/hang.ts`). A file made with creative tools holds
  blocks no placement gives: a sign on a cauldron, a carpet on a crafter, an end rod on a tripwire hook, two end rods
  end to end, a rod over nothing. For a block that one face holds (a wall sign, a button, a torch, a lantern, an end
  rod; a carpet, a plate, a rail or a pot on its floor), with its holder the cell behind that face:
  - a holder that is a block of the file the builder never clicks (a click opens or uses it, or it has no face):
    `on cauldron, which the builder never clicks`;
  - a block that falls without its holder, when the file has nothing there inside its own box, or only a refused
    block: `it hangs on nothing in the file`, `it hangs on <block>, which is refused`;
  - two such blocks that hold each other: `it hangs on end_rod, which hangs on it`.
  They are listed with the builder's other refusals in the plan line and are not in the bill. A holder outside the
  file's box is the world's: the planner looks. A block that only needs a face to click and has none still gets a
  scaffold block. Before, they were planned section after section and ended the build as skipped cells (18 of the
  house).
- **A Java button on a floor or under a ceiling.** Java keeps a button's side in `face` (floor, wall, ceiling) and its
  turn in `facing`; only `facing` was mapped, so a floor button came out as a wall button with nothing behind it (5 of
  the house). `face` now decides first (floor: up, ceiling: down). A lever's `face` is still not mapped (see "Limits").
- **A get must bring the item itself.** `!get copper_ore` mines the ore, which drops raw copper: a round of a build
  that places copper ore ran it 30 times and ended `37 commands in 3600 s and still short`. A block whose drop is
  something else (an ore, stone, deepslate) is `cannot get` up front, with the reason (`!get brings raw_copper: the
  block itself needs a Silk Touch tool`), unless a digging tool with Silk Touch is carried; an ingot stays a get (`!get`
  mines and smelts it). And whatever a step is for, one that left the bot with no more of its item twice is not run a
  third time: the fetch stops with `!get copper_ore 2 brought no copper_ore 2 times` (the inventory changed each time,
  so the same-command check never saw it).
- **A dig-out picks up what it dug.** The pickup after a dig-out reaches the farthest block dug (2 more for a drop's
  bounce, 4 to 16 blocks; before: 4 round the end of the way), so a block of the build dug at the start of an 8-cell
  way is carried again when it is placed back.
- **Cut off: planned again from where the bot stands.** A plan holds from the place it was made at: the planner joins
  its stands to the bot's feet (and to its area's edge), not to wherever the bot is later. Back from a fetch round on
  the ground beside a house whose floor lies 2 over it (the walk out had dropped off the floor), no walk got to any
  stand of the upper floor's plan: every cell cost a walk search of 120 000 nodes and 28 s and then waited (8 cells in
  4 minutes, 3 218 to go; a stall of that shape was seen on a real world too: nothing placed for 15 minutes while the
  skips rose by 4). Three rules, for a trip, a fall or a death alike:
  - *After a round* the bot walks back to the cell it stood in when the round began (`BuildRunner.backTo`). When no
    walk gets there (the reach proof says so in milliseconds, else the walk's own search), the section is planned again
    at once from where the bot stands (`BuildJob.planAgain`), over the whole build's area: the planner takes every
    stand on its area's side faces as reachable from outside, and a section's own area (its cells and 6 round them)
    can end over the floor below. The upper floor of the house is narrower than the house: planned again over its own
    area from a nook on the ground, its first stands were still on the floor 2 up; over the whole build's area the
    plan starts with a scaffold step outside (133 scaffold blocks instead of 132).
  - *While building*, two walks in a row that find no way, with nothing done between (`CUT_WALKS`; a walk the reach
    proof rules out counts and costs nothing), end the section's runner with `again`, and the job plans the section
    again from there. What the runner did stays counted (`JobSection.before`), its skips and its plan's are the new
    plan's to try, and the scaffold blocks it left out are dug first by sections of their own, as after a restart. A
    section is planned again once, and once more only after something was placed since (a plan that did not help is
    not made twice).
  - *Nobody plans again* (a single runner, or the plan made again did not help): after 4 such walks (`CUT_PROBE`) the
    runner walks to up to 2 stands of later steps at least 8 blocks from every stand it failed for (`CUT_PROBES`,
    `PROBE_FAR`). One reached: it was a pocket, the cells behind it wait and the rest goes on. None: the bot is cut
    off, and every cell that needs a walk waits at once while it stands there (`cut off: no walk from x y z gets to
    the build's stands`), before anything is taken out of a box for it, so the section ends in seconds, not after a
    search a cell.
- **The reach proof looks over the whole build.** Its box was the running plan's cells and stands (and 3 round them).
  Round an upper floor's cells that box's side faces lie over the floor below, and the proof takes whatever is on its
  faces as reached from outside: a bot on the ground beside the house was never proved cut off. A job now gives the
  whole build's box (`RunnerDeps.buildBox`; not for a sparse build such as a map art): on flat ground the two walks
  above are proved impossible in milliseconds.
- **A scaffold block of an earlier plan in a target cell.** After a plan made again, a target cell that still holds a
  scaffold block the progress has out is skipped with its reason (`a scaffold block left out stands in it`,
  `PlanOptions.ours`), not counted `occupied` and left for good; the blocks the sections dug first did not reach are
  dug once more before the sweep (`addLeftOut`), which then places those cells.
- **A dig-out of a bot that is not shut in takes nothing the build cannot place again.** Track B10 digs out after two
  failed walks from one cell too (`strict`), and counted a block of the build that drops nothing (leaves, glass, a
  pane) at 30. Stuck beside furniture, not shut in, the bot dug its way through 2 smooth quartz and 1 azalea leaves of
  a hedge: the leaves were gone, `placed again later` took one from the stock, and the next round stopped the build
  3 200 blocks before its end (`cannot get 1 azalea_leaves`). After two failed walks such a block now has no cost: it
  is not dug (`digCost`); shut in for real it stays the last resort. The cells behind a walk that keeps failing wait
  and are planned again (see "Cut off").
- **A shelf is never clicked.** A click on a shelf's front puts the stack in the hand into the shelf. The builder
  clicked one to place the smooth quartz in front of it: `2 of 16 smooth_quartz ..., 14 not: rejected`, three more
  tries `rejected`, and the 14 blocks left of the stack were in the shelf, where no bill and no count looks (`cannot
  get 13 smooth_quartz` 600 blocks before the end). A click on its top placed a block as on any other. Shelves
  (`*_shelf`) are now among the blocks whose click does something else (`isInteractive`, with chests, pots and the
  chiseled bookshelf): never the support of a placement, for the builder and every other skill; a cell with a shelf
  alone to click gets a scaffold block, and a block that hangs on one is refused up front.
- **One stream of stack requests at a time.** A craft and a pass of the survival kit (the keeper stocking the hotbar,
  armour, a bite) each send item stack requests and predict their slots. Run in the same ticks, one's rollback wiped
  the other's prediction: 2 of 6 starts of the house ended in their first round, one with the craft's planks on the
  server and not in the model (`8 items in unknown slot`, then `take out of my boxes: 2 jungle_log: nothing moved`),
  one with every later move refused (`moving white_shulker_box 10 -> 7 failed: error`, `my shulker boxes hold 1798
  stone, but nothing came out of them`). The inventory model now says when a job owns its slots (`Inventory.own`,
  `owned`): the kit starts no pass of its own while a craft runs (`handsBusy`), a craft waits for a pass under way to
  end (at most 40 ticks, `OWN_WAIT_TICKS`), and a craft whose output slot is empty in the model when the answer comes
  takes the server's word for it (`keepOut`).

## Rounds for a furnished part (Track B13, decision [0138](decisions/0138-rounds-for-a-furnished-part.md))

A furnished room is many kinds of a few blocks each: pots, buttons, shelves, lamps, carpets. When those lie loose in the
home chests (a build that stopped a few times leaves them there: the chores put loose blocks away), each one the
build runs out of is a fetch round. Seen on a real world: a round every 30 to 70 blocks, 10 to 15 commands and 2 to 3
minutes each, about 500 blocks an hour; twice a round ran into its limit of 40 commands and stopped the build. The
rules below hold for any build.

- **A slot a kind, one more for the round.** A round names the cells ahead in build order until its room runs out
  (`roundNeed`: the free inventory slots less 4, the slots a park frees, the free slots in the carried boxes). A kind
  not had cost its stacks and one slot more, "the stack a craft or a take passes through": a dozen kinds of 1 to 20
  blocks filled 24 slots. The kinds pass through the same free slots one take after the other and end in the boxes, a
  slot each: the round now counts one such slot in all. What is had of a kind tops up its stack: 20 held and 30 asked
  cost no slot (one before).
- **A take from home names every kind that fits.** With the home chests' loose stacks known (the chest memory), the
  kinds a bill brings come out several at a time: the step `take from home: 3 flower_pot, 2 jungle_button, 14 lantern,
  ...` is one job of the home logistics (`takeLoose`), which opens each chest that holds any of them once, the nearest
  first, and takes every wanted stack in it. It leaves 1 inventory slot free (`HOME_TAKE_FREE`): a take of loose
  stacks needs no slot beside its stacks and the stow after it none either (the box set down frees its own); the 3
  kept free before are what a shulker box taken out of a chest needs. What the crafts use (logs for planks) comes
  first and alone, with the 3 slots kept as before; then the crafts; then the finished blocks. A kind that lies in a
  shulker box inside a chest is still a `!bring` of its own, and so is every kind when the loose stacks are not known.
- **A stow carries every kind brought since the last.** The stow into the carried boxes runs when the next take does
  not fit (below 8 free slots with more to bring, or no slot for the next kind) and takes all the bill's loose kinds
  in one box job. The last takes of a round stay loose when they fit as the inventory is: the build places them next.
  Before, with 4 or 5 free slots and 3 kept free, every `!bring` was one kind and every second step a stow of that
  kind.
- **The kit's dead weight is parked first.** A round that goes to the home chests anyway (its bill brings something)
  starts with one park, whatever the free slots: the loose kinds neither its bill nor the build uses, the empty boxes
  the build places (no box takes them; the round of their cell brings them back), and the carried empty shulker boxes
  neither the round nor the rest of the build needs as room. The stacks the build's cells still to place would add to
  what is carried and boxed (`BuildJob.stacksAhead`; the round's own bill when that is more) and 27 slots more
  (`SPARE_BOX_ROOM`) stay in the boxes that hold something and the empty ones kept; the rest go into the chests (`park
  at home: oak_log, red_shulker_box, 5 empty shulker boxes`). Counted by the round's bill alone, a first round of ten
  kinds parked 5 of 6 empty boxes and left the next round, of 75 kinds, 41 box slots of 176. A block of the build is never dead weight (a box takes it: parked, a later round brought it
  back), nor the kit. A round parks once: what the bot picks up while it runs (mob loot) is no park step of its own
  (`park at home: gunpowder` before), unless a take finds no room any other way. Each slot freed is a kind more a take:
  a kit of 30 slots left 6 free, 18 with the parking.
- **A round at its limit goes on.** A round that reaches 40 commands (or an hour) with the kind the build ran out of
  in hand is done: the build goes on and the next round brings the rest. It stopped the build before (`fetch round 3:
  40 commands in 646 s and still short`). With nothing of it in hand it stops as before.
- **No tree cut while the stock lets the build go on.** A round's `!get` (trees cut, ore mined) comes after its takes
  and after the crafts the stock gives, and not at all while the build has what it asked for: a craft short of logs
  makes the part the logs in reach give (`craft oak_planks 80` of 100), and with the planks in hand the round is done.
  The next round, when that stock is used up and nothing of the kind is left in the chests or the boxes, gets the
  rest. Before, a round short 16 logs of about 200 went to cut trees first. A fetch that is no round (a small build's)
  gets first, as before. A round's bill is the round's own: the logs it brings are those of the planks its cells
  place (`bring oak_log 10` for 40 planks of a section that places 800).

### Back into the build

A plan holds from the place it was made at ("Cut off", Track B11). These rules get the bot back onto it after a trip,
a flee or a fall without walks that find no way, each a search of up to half a minute.

- **Back from a round: the proof first.** After the walk back (to the cell the bot left, when one is known), the
  runner asks the reach proof for the stands of the next 12 steps (`cutNow`, `CUT_AHEAD`): all proved out of reach
  from the feet, and the next cell not within reach, the section is planned again at once (`build: back from the round
  at x y z, no walk from here gets to the stands ahead: planned again from here`). A round asked from the ground (the
  bot had come down off a raised floor for a box before it ran out) came back to the ground: the walk back was done,
  and the next two walks searched for a way up.
- **No walk back: the bot climbs back.** The way out of a building is often a drop, which no walk climbs. When no
  walk gets back to the cell the bot left (the proof, or the goto's own search), it climbs there with scaffold blocks
  (the climb below) before anything is planned from outside: the plan it has still holds from that cell. A plan made
  outside a house whose walls are closed reaches no cell inside: the last 3 blocks of the house e2e, brought by a
  round of their own, were planned `0 to do, 3 skipped` from the ground beside it and the build ended `done, 3
  skipped`. A bot taken away while a section ran goes back to the cell it stood in when it was paused the same way.
- **Back from a trip: one walk, not two.** Where the proof says nothing (it over-estimates the goto), the first walk
  that finds no way after a trip asks for the plan (`CUT_WALKS_BACK` 1; 2 while building, where one failed walk may
  be a pocket).
- **A walk back that ended elsewhere is no walk back.** `backTo` took any end but `no way` for back (a timeout, stuck
  on the way); now only an arrival, or an end within 2 cells of the cell it left.
- **Planned again from another cell.** A section was planned again once, and once more only after something was
  placed since. Cut off a second time with nothing placed (back from the next round at another spot, pushed, fallen),
  the runner got no plan, probed, and every cell that needs a walk waited and was skipped (116 cells in a few minutes
  on a real world). Now a plan is made again once a feet cell, at most 3 cells with nothing placed between
  (`AGAIN_CELLS`), and the runner asks once more before it lets every cell wait. From the same cell a plan that did
  not help is still not made twice.
- **No plan to be had: the bot climbs.** Seen on a real world with the roof left to place: after every trip the bot
  came back into a ground-floor room, every roof cell and every column logged `waits: cut off: no walk from x y z
  gets to the build's stands`, the job asked the next small round, came back to the same room, and placed nothing in
  20 minutes over 6 rounds; put onto the upper floor it placed at once. A plan made from the cell the bot stands in
  is not made again from it (`planFrom`: it did not help), and when no plan is to be had (refused, or nobody plans)
  the runner gets itself up before any cell waits: one walk to the nearest of the stands it needs and of the stands
  and column bases of the 12 steps ahead (at most 24 goals) that may pillar up with scaffold blocks (`climb`: the
  navigator's pillar moves, `allowPlace`; nothing is dug; `CLIMB_TICKS` 2 400), once a feet cell. The blocks it
  leaves on the way are found by looking through the box of the start and those stands before and after, and are
  the build's scaffold blocks out: the progress has them, a later plan skips a target cell one stands in, and they
  are dug at the end. Up there the walks work again, and when they do not the section is planned again from the new
  cell. With no scaffold block carried, or no way found, the cells wait as before. A runner made by a plan on the way
  back from a trip asks after its first walk that finds no way, like one that came back itself.
- **Taken away from the build.** When the bot is farther than 16 blocks (`BACK_FAR`) from the build's box as its
  process gets control back (a flee that ran 200 blocks, a death), it walks back first, as after a round. From there
  the chunks of the build are not loaded: every cell had `no stand in reach`, was skipped in seconds, and the sweep
  was planned `0 to do, 1101 skipped` and the job ended `done`. No section is planned or run from farther than 48
  blocks (`AWAY_MAX`): when the walk back does not get there the job stops with `I am 203 blocks from the build and
  the walk back did not get there (!build resume goes on)`, its cells not skipped.
- **A build that ended with cells left is resumed.** `!build resume` answered `is done (nothing to resume)` for any
  build whose state is `done`. A build `done` with fewer cells done than it has (skipped: out of reach, a block in the
  way) now resumes like a stopped one and tries them again; with every cell done it says `is done` as before.
- **The bill does not count what stands there already.** A resume marks the cells that hold their block already; a
  build begun again with the same file and corner did not, and its bill before any section asked for the whole file
  (`cannot get 2040 smooth_quartz, ...` over a house mostly built). The job's materials now leave out every cell that
  holds its block with the states a placement gives (`BuildJob.inPlace`), marked or not.
- **A scaffold block left out is dug at the end.** The scaffold blocks the progress still has out when the sections
  are done are dug by sections of their own, once, for any build (a map art's before, and a build planned again); a
  house ended `41 placed / 39 removed`.

### Every box step ends

Seen on a real world: a round's stow set a box down, opened it (`opened red_shulker_box at ...: window 34, 6 stacks`),
and then nothing for 29 minutes: no stack moved, no close, no timeout. `!build stop` ended the round, and the pickup
of the box after it hung the same way until the bot was started again.

- **A cause found in the code: waits counted in ticks of a clock that starts again** (whether the connection had
  spawned again just then was not read from that world's log). The open, the close and the pickup of a
  container step wait in ticks of the input loop (`waitTicks`), and the loop takes its ticks from the connection,
  whose clock starts at 1 again with every spawn (a reconnect). A wait begun before it was due at a tick of the old
  clock (tick 1 728 000 after a day) and did not end. The step in flight then held the home logistics' lock (its jobs
  and the supply's box jobs run one after the other), and every box job after it waited for that lock: no walk, no
  dig. A wait now keeps the ticks it had left when the clock starts again (`InputLoop.onTick`).
- **Bounded by the clock too.** At a placed box the open (20 s), each take or deposit call (120 s) and the close (10 s)
  end by the clock whatever their ticks do (`BoxOps`, `bounded`); a step that ran out is said (`... the close did not
  end in 10 s: given up`), counts as failed (`timeout`), and the box is broken and picked up as after any failed open,
  so it is carried again or kept as standing for the next recovery.
- **The lock is not held for good.** A job of the home logistics waits for the one before it at most 10 minutes
  (`LOCK_MAX_MS`), then goes on with a warning.

## Every block of a file (Track B14, decision [0140](decisions/0140-every-block-of-a-file.md))

A file made with creative tools holds blocks a builder that only knows plain clicks cannot place: a sign on a cauldron,
a pool, vines, two end rods that point at each other. Until this track they were refused before anything was planned
or skipped at the end. Each kind below was measured on a server (e2e `build-measure-b14`: raw clicks with a chosen
face, the sneak key up or down, the server's blocks read back) and is now placed the way the measurement allows, or
refused with what was measured.

### A click on a block that uses it: the sneak key

A block whose click opens or uses it (a chest, a crafter, a trapdoor, a button: `place.ts isInteractive`) takes a
placement when the sneak key is held. Measured with a plain block on the top face of 51 kinds, the key down and up:

| | With the key | Without |
|---|---|---|
| containers, tables, furnaces, a hopper, an anvil, a loom, a beacon, a brewing stand, a grindstone (26 kinds) | placed | a window opened, nothing placed |
| trapdoors, a fence gate, buttons, a lever, a repeater, a comparator, a daylight detector | placed | the block was used (opened, pressed, switched), nothing placed |
| a cake, a bed, a flower pot, a note block | placed | nothing placed (a bite taken from the cake) |
| a decorated pot | placed | nothing placed, one block of the stack gone into the pot |
| a shelf, a chiseled bookshelf (every face) | placed | the front face took the whole stack; the other faces placed |
| an iron trapdoor, a bell, a lectern, a composter, a jukebox, a tripwire hook | placed | placed |

With the key down every kind took the block and none was opened, used or fed. The file's own pairs, each with the key:
a sign on the side of a cauldron (empty or full), a carpet on a crafter, a smithing table and a chest, an end rod on
a button and on a tripwire hook, a flower pot on a trapdoor closed in the upper half of its cell. A pot on a trapdoor
in the lower half was not placed with the key or without: what lies on a floor (a carpet, a pot, a plate, a rail) on
a trapdoor that is open or in the lower half is refused (`on <trapdoor>, which is open or in the lower half`).

The rule: the builder's `clickable` is `sneakClickable` (place.ts): any block with a box that is not replaceable, and
a tripwire hook, string, a button and a lever, which have none. The runner passes `sneak` with every placement; the
PlaceSkill takes a face that needs no key first, and for a block a plain click would use it holds the key
`SNEAK_TICKS` (6) before the click and releases it after the answer. A merge (a candle on a cake, a second slab) is
never clicked with the key. Track B11's rule that a shelf is never clicked ended here: it had measured the plain
click.

Still never clicked (no box and not measured): torches, redstone dust, rails, pressure plates, signs, banners,
saplings, ladders, vines, small plants. A block one face holds whose holder is one of them is refused (`on <holder>,
which the builder never clicks`).

### A block for the click

An end rod stays when the block it was clicked on goes (measured on all six faces, and a second rod clicked on the
first). So it needs a face, not a holder: with nothing there the planner gives it a scaffold block like any block that
only needs a face. Where the only cell for that block is one the build fills later (two rods end to end: each one's
face is the other's cell), the block goes into that cell for the click and is dug right after, then the second rod is
clicked on the first (`plan.ts clickTemp`). With nothing beside that cell either (the pair in the air), a chain of
support blocks comes first and is dug with the layer's.

String (`trip_wire`, the item `string`) goes on any face, on the top of another string too, and stays when the block it
was clicked on goes. It has no box; the step is verified by the block's name.

### Vines

`vine_direction_bits` names the side the holder is on (south 1, west 2, north 4, east 8); the face clicked is the
holder's side face towards the vine. Measured: cobblestone, glass and leaves hold a vine, a slab does not; a second
click into the cell adds no face; a click under a block places none; no click on a vine places one under or beside it
(the bottom, a side, with the key or without).

- **One face:** placed on its holder's side face. More than one face, or none (held from above only), is refused.
- **Under a vine.** A vine stays under a vine on the same side with nothing behind it (placed on a block that was then
  removed, it was there 10 s later; alone it was gone). Such a vine (`hang.ts hung`: its holder's cell is empty or
  holds a block without a face, the cell over it holds a vine with the same bits) is placed after the vine over it,
  on a block set into its holder's cell and dug at once. A block of the build in that cell (another vine) is placed
  after it. These cells are planned with the last blocks.

### Coral fans, candle cakes, grindstones

- A **dead coral fan** lies on the top of a full block (measured: cobblestone and glass; not leaves, a slab or a
  stair) or hangs on a side, the block then `dead_<kind>_coral_wall_fan` with `coral_direction` west 0, east 1, north
  2, south 3 by the face clicked. It goes when its block goes, so never on a scaffold block. A living fan placed out
  of water is the dead block at once (measured): refused, `a living coral fan dies out of water`. Fans are planned
  with the last blocks: a rug of them covers a floor and has no box, so no scaffold column stands on one.
- A **candle cake** has no item: a cake on the floor, then one click on its top with the candle (`candle_cake`,
  `white_candle_cake`, ...). Measured hungry and fed: the candle went on, no bite was taken; with the sneak key
  nothing happened. The materials count the cake and the candle.
- A **grindstone** on a side takes its `direction` from the face (south 0, west 1, north 2, east 3), standing or
  hanging from the view. It goes with its block in all three (standing too: never on a scaffold block). A Java
  file's `face` (floor, wall, ceiling) is the Bedrock `attachment` (standing, side, hanging); it was dropped before,
  which refused every Java grindstone.

### Banners

A banner's colour and pattern are block entity data. A Java file names the colour in the block (`white_wall_banner`):
the mapping keeps it as a `colour` state, which is no Bedrock state and is never compared. The item is `banner` with
the colour as its metadata (measured: 15 places white, 7 light gray, 0 black; `white_banner` is no item), written
`banner/15` in the materials and counted that way by the inventory (`world/inventory.ts itemSpec`). On a wall the
banner faces the way of the face clicked, on a floor it turns with the view like a standing sign; it goes with its
block. The pattern is never placed: the end line says `N banners plain (a pattern is not placed)`. A Bedrock structure
file gives no colour: refused.

Banners are carried loose: no shulker box or chest counts a banner by colour. A fetch round keeps a build's banners
and buckets out of its dead weight and out of the room it makes (`materials.ts looseOnlyItems`).

### Water

`skills/build/water.ts` (the rules, pure) and `bucket.ts` (the trip to the world's water). Measured:

| | |
|---|---|
| a water bucket on a face of a full block | a source (`water`, `liquid_depth` 0) in the cell at that face, into flowing water too; the bucket is empty |
| the empty bucket on a source | the bucket is full; the cell flows or is empty |
| a cell with two sources beside it, over a block | a source by itself within 2 s, and again after its water is taken |
| a source with one source beside it | does not come back |
| a source over soul sand, over magma | `bubble_column` within 4 ticks (`drag_down` false, true); the bucket takes it like a source |

**In a file** a source is `water` with `liquid_depth` 0 (a Java file's `water[level=0]`; a file that names no depth
means a source). Any other depth (1 to 7 flowing, 8 and over falling) and Bedrock's `flowing_water` is water on its
way: no cell of the build, not counted, not refused. A bubble column is a source the file wants over soul sand or
magma. Lava is refused. A block typed by name stays refused (`!build fill ... water`: `no liquids`).

**Last.** Water is planned after every other block of its plan, and in a large build it lies in sections of its own
after every other section, so it never flows into a cell that is not built yet.

**The fewest pours.** A stand outside a pool reaches about two cells in from its rim, and the pool's own cells are
never stood in. So the planner does not pour every cell: each pour is the cell in reach that makes the most cells fill
by the game's rule (`fillsBySelf`), a cell of a pool before a single one, the nearest on a tie; the cells that fill
follow as steps that only wait (`self`: up to 10 s, then poured after all). A pool 12 by 8 takes 11 pours for its 96
cells. A source over soul sand or magma, poured or filled by itself, is a bubble column within 3 s and counts as a
source for the cells beside it (measured); the step waits 8 s for it, then keeps the water and says so with the other
states. With the world's random ticks off (`randomtickspeed 0`) no bubble column forms over soul sand that is already
there (measured: the same pours, plain water after 10 s).

**The click** goes on a face of a full block that takes no water itself and uses no click (`ClickNeed.dry`: a slab, a
stair, a fence or leaves would take the water inside, `skills/fall/waterlog.ts`). The source is looked for in the
world for 3 s after it: a pour into flowing water is the same block name to the click's own answer.

**The bucket.** The bill asks for `bucket`: two when a source of the file comes back (a cell with two of the file's
water cells beside it), else one a cell up to four; a full bucket counts as one. Empty, it is filled from a source of
the build that comes back (`comesBack`), waited for until it is a source again; while there is none, at the nearest
still water of the world (the farm's search, `skills/farm/water.ts`: within 256 blocks, never the build's own water)
and back. With two buckets that is one trip. With no bucket the build asks a fetch round or stops `out of bucket`;
with no water to fill it, `no water for the bucket (...)`.

Not done: a waterlogged block of a Java file is placed dry and a filled cauldron empty (the mapping drops both).

### Cells nothing reaches: the last tries

`buildColumnMax` (6) is the limit of the scaffold columns the plan chooses freely. A cell that would be skipped as
out of reach now gets, in this order:

1. a stand in cells the build fills later (Track B11);
2. a stand up to `LAST_REACH` (5.5) from the cell's centre, when the block it is clicked on is within the click reach
   less `FAR_MARGIN` (0.4). The server measures the block clicked, not the cell the new block goes into: 4.5 to the
   cell is the builder's own margin. The step says `far` and the runner looks for its stand with that reach;
3. a column of `buildColumnMax` or less from whose top that longer reach holds;
4. a column higher than `buildColumnMax`, up to `COLUMN_LAST` (16), then such a column with the longer reach.

A cell with no face to click beside a cell that still waits (the outer ring of a roof whose inner ring was out of
reach when its turn came) waits with it and goes in after it; it was skipped at once as `no support`.

What this was for: a roof 15 over the ground and 7 over the floor under it. With a column limit of 16 a test build
placed every cell; with 6, built offline, the same file skipped the 35 cells of the roof's outer edge that the real
build had skipped. With the last tries the offline build places all of them with a limit of 6.

Still out of reach: a cell more than `COLUMN_LAST` over every stand; a cell whose only stands are on a floor that takes
no column (carpets) more than 5.5 from it.

### The end line

`build file ...: done, N / M placed, K skipped in T s ...; missing: 98 water, 35 dark_oak_planks, 29
dead_brain_coral_fan, ..., +4 more kinds; 11 banners plain (a pattern is not placed); skipped: ...; N refused (...)`.
`missing` counts the skipped and the refused cells together by kind, the most first, 6 kinds on the line and all of
them in `!build more`.

### Measured (Track B14, e2e build-every and build-house, 2026-11-28, BDS 1.26.60.6, flat, peaceful)

**build-every** (a layers file of 423 cells: every kind of this section, a pool of 28 cells with 2 bubble columns, a
single source, a roof 14 over the ground; two empty buckets, a pond 12 blocks off its box; `buildColumnMax` 6):
`done, 423 / 423 placed, 0 skipped in 255 s (99 blocks/min), 65 scaffolds placed / 65 removed; 2 banners plain (a
pattern is not placed)`, nothing refused, truth:blocksdiff 0 of 3 825 with the states, one trip to the pond (25 blocks
walked), both buckets back. Two or three scaffold blocks of 64 did not come back in each run (their drops fell into the
pool, and the pickup that went after one stood in the water for a moment). The same
build with `randomtickspeed 0`: the two cells over soul sand stayed plain water (`2 with other states`), the rest the
same.

**build-house** (a house of 9 573 blocks in 46 x 18 x 51, a Java file; the site state of Track B13's run: the kinds of at
most 64 and the logs loose in 8 home chests, a stop and a resume at a quarter, the bot put into a ground-floor room at
93 %; `buildColumnMax` 6, where the runs before used 16; the 11 banners by colour and two empty buckets carried loose,
the cake, the coral fans, the vines and two signs in the home chests; no restart of the bot: the harness gives an
inventory back by item name, which loses a banner's colour):

| | Before (Track B13, column limit 16) | Track B14 (column limit 6) |
|---|---|---|
| refused before planning | 185 cells (98 water, 30 coral fans, 13 vines, 11 banners, 12 end rods, 7 string, 6 bubble columns, 3 signs, 2 carpets, a pot, a candle cake, a grindstone) | 0 |
| placed, skipped | 9 388 of 9 388, 0 | 9 573 of 9 573, 0 |
| the end line | `done, 9388 / 9388 placed, 0 skipped` | `done, 9574 / 9572 placed, 0 skipped in 6500 s (66 blocks/min) (7 sections, 6 fetch rounds), 252 scaffolds placed / 252 removed; 11 banners plain (a pattern is not placed)` |
| from the command | 6 902 s | 7 912 s (4 356 blocks an hour) |
| truth:blocksdiff with the states | 0 (the refused cells any block) | 0 of 42 228 (41 dirt cells grass by the game; an empty cell beside a vine any block; a banner by its block and facing) |

(`9574 / 9572`: a cell skipped by a section's plan and placed by the sweep is counted placed but not in the total, as
before this track.) The water: 104 cells (a pool of 12 by 8, 2 single sources side by side, 6 bubble columns over soul
sand), poured last in a section of its own: 15 pours, one trip to a pond 20 blocks off for the first two, the bucket
filled from the pool after that, 89 cells filled by themselves and none of them had to be poured after all, the 6
bubble columns formed, both buckets back. The fetch: 55 commands in 8 rounds (6 takes from home, 14 stows, 5 parks, 11
crafts, 1 bring). Time by kind: walk 2 714 s, place 1 698 s, refill 1 489 s, wait 253 s, pillar 239 s, collect 43 s,
dig 23 s (1 251 walks, 22 retries). A first run parked the build's 11 banners in a home chest with the round's dead
weight (a chest counts `banner`, not its colour): a build's banners and buckets are now kept through every round
(`materials.ts looseOnlyItems`).

**The same house built offline** (the real planner, job and runner on a fake bot; a column limit of 6): before this
track 9 353 of 9 388 placed, 35 skipped (8 `no support`, 27 `out of reach`): the cells of the roof's outer edge, the
same count the real build had skipped; with the last tries 9 573 of 9 573. With the longer reach alone 5 of the 35
stayed out of reach, with a reach of 6 two; the taller column places all of them.

### Still missing

- Waterlogged blocks and filled cauldrons (above).
- A vine on more than one face, glow lichen, sculk veins, resin clumps: one face a click, the others not measured.
- A banner's pattern, a sign's text, a container's contents: block entity data.
- Buckets and banners in a carried shulker box are not counted.
- A wall coral fan and a vine on leaves were measured on one kind of leaves.

## The kit is never a material (Track F23, decision [0143](decisions/0143-the-kit-is-never-a-material.md))

On the Realm a house placed 6 red shulker boxes, and the bot's fireworks box was a red shulker box of 499 rockets. The
fetch round brought 5 from the home chest and then counted 6 (`red_shulker_box 6: have 6 carried`): the kit's box was
one of the build's 6 and would have been placed in the house with the rockets inside. The count was the inventory's by
name, and the placer took the first slot of the name. Track B13 saw the same rule from the other side: a box of a kind
the build places that held items was still counted as one of its blocks.

`skills/build/kept.ts` names the inventory slots that are no material (`keptSlots`), each with why:

| Kept | What |
|---|---|
| `fireworks` | the fireworks box: a shulker box of rockets only, or the slot named with `!fly box` |
| `named` | a box named with the keep name (`bot_loot`, docs/home.md) |
| `full` | any other shulker box that holds something: placed, its contents would be built into the world |
| `kit` | the elytra, the rockets, anything with durability (tools, weapons, armour) |

A box whose wire item is unknown is counted as before: it cannot be told (the Supply never uses one as room either).

- **Never counted.** The build's count of an item (`keptCounts`: the materials, the bill's loose pool, the runner, the
  job's rounds) leaves the kept slots out. A build that places shulker boxes counts the empty ones only: a box the
  owner hands over empty or a box a fetch brought from home is one; the fireworks box and a box that holds items never
  are. The fetch's own counts (`FetchNow.kept`: the `!bring <item> <n> home` totals, the crafts' chain, the slots a
  take adds) leave them out too, and a kept slot still takes its slot (the room a round counts).
- **Said in the bill.** `red_shulker_box 6: have 5 carried (1 more is the fireworks box, kept)`; `2 more hold items,
  kept`; `1 more is my own named box, kept`; several reasons joined with `; `.
- **Never placed.** The runner's placements name the kept slots to the PlaceSkill (`skipSlot`), which takes another
  slot of the item or says `no_item`; a burst of clicks the same (`placeMany`).
- **Never parked or stowed into as the build's.** A fetch never parks a kept slot as dead weight (`parkKinds`), and the
  Supply never uses the fireworks box as a source or a store (as before; an empty box of a kind the build places is
  never stow room: Track B6).
- **`!bring` counts the same way** (`notCarriedBoxSlots`): the named boxes, the fireworks box (also the slot `!fly box`
  named) and a box that holds items are no carried box of their kind, so `!bring red_shulker_box 6 home` with the
  fireworks box carried brings 6, and the bill's command and the bring agree.

### Measured (Track F23)

e2e build-kit (`KIT_KEPT=1`, bds-build): a build of 12 stone bricks and 2 red boxes on them, the fireworks box a red
box of 128 rockets in hotbar slot 0 (the slot the placer took first), 16 rockets loose and an elytra, the home chest 2
empty red boxes and 16 stone bricks. The bill: `red_shulker_box 2: have 2 at home (1 more is the fireworks box, kept)`;
the fetch `take from home: 12 stone_bricks | bring red_shulker_box 2 home`; done, 14 of 14 placed, 0 skipped,
blocksdiff 0 of 24, both placed boxes empty, the fireworks box still in slot 0 with its 128 rockets (3 runs; the bill's line checked in the last 2).

### Still missing

- A box in a home chest that holds items is counted by the chest memory as a box of its kind (the memory keeps the
  boxes' contents, not their colour by contents): a fetch could take one for a build block; the build would then count
  it as kept and ask again.
- Food, torches, logs and planks are never dropped by the keeper but are materials: a build may use them.

## Room near home (Track B15, decision [0144](decisions/0144-room-near-home.md))

On the Realm a from-scratch rebuild of a house stopped at about 2 100 of 9 600 placed, 12 blocks from home chests that
had room: `my inventory is full (my shulker boxes still hold 45 stone)`. The kit left 3 or 4 free slots, and no empty
box was carried. Later runs stopped on a round's limit of 40 commands. One round spent them on take and stow pairs while
the stone it was asked for needed a `!get` and a smelt. Another, with 8 spare boxes, sized itself to 216 slots of box
room. The build's own `!get cobblestone` dug 17 placed cells of the house's floor. After a stop, the idle home chore
boxed the build's smooth quartz into one of the house's own red boxes. Fixed in general, each with a unit test:

- **Room is made, not given up.** The runner takes a block out of a carried box with `LOAD_MARGIN + 1` (5) free slots,
  and also with `UNBOX_MIN` (3) to 4: then it takes one stack, of the next cell's kind first. With fewer, and a fetch, it
  asks a round for room (`restock` with `room`), once a step. That round parks at home everything the stretch ahead
  does not place, the build's own items included. A small fetch build whose blocks are all had but do not fit the free
  slots runs as a job, so it has rounds; a plain run stopped at its first block. A stop for room comes only when the
  round left fewer than 3 free slots. It says so: `my inventory is full (2 free slots, my shulker boxes full, they hold
  64 stone) and the home chests are full` (or `nothing more to park at home (the kit and the blocks placed next)`).
- **A round leaves the runner its room.** While the bill has boxed items it needs and the boxes have no room for the
  runner's evict, a round's takes leave `UNBOX_FREE` (5) free slots (`takeFree`; one otherwise). Without room in the
  carried boxes (no spare box), the build's own loose items that the next stretch does not place are parked when the
  round is short of room. A round's share of the boxes' room is the room less those 5 slots, and at most what
  `ROUND_PAIRS` (12) take and stow pairs carry.
- **What it ran out of comes first.** A round gathers the kind the runner ran out of before anything else. If home
  holds it loose, it is first in the take of its class and the other kinds ride along. Otherwise its `!bring`, `!get`,
  furnace, fuel, smelt or craft comes first, following the chain down to what is missing.
- **A round at its limit goes on.** A round that ends at its 40 commands, or short, goes on whenever it brought
  anything the coming cells place, and not only the asked kind. The cells of a kind it went without wait for a later
  round (`wait:out of stone (a later round brings it)`). It stops only when it brought nothing usable.
  A step that moved nothing (a take into a full inventory) ends the round the same way: the round goes on with what it
  brought, the step is the next round's. A step that brought nothing twice away from home still gets its one try at
  home (a craft with no free cell for its table inside the house).
- **A round names what fits.** With no room in the carried boxes, the build's own carried stacks are not counted as
  room to park: what is had of a kind already takes no slot in the round's list, and counting it twice let a round name
  twice the kinds its free slots hold. The carried kinds the round does not name are parked and give their slots to the
  next round.
- **A step of two items asks once for each.** A candle cake is a cake, then a candle: the step asks a round for the
  cake, then one for the candle. The same kind asked twice at one step stops as before.
- **A job keeps its crafting table and its coal.** A carried crafting table, coal and charcoal are never parked while
  a job lasts. Parked, the next round's craft made another table of the planks it carried, the build's own, and a smelt
  burned them.
- **Crafts and furnaces spare the build's planks.** While a job runs, a recipe cell that takes any planks (sticks, a
  table) takes the planks with the most over what the cells still to place use, the most plentiful only when none has
  any to spare (the bill's chain picks the same way). A furnace burns a fuel kind the build does not place first, then
  one carried beyond its need, a build's block only when nothing else burns. A smelt of 3 cobblestone burned 2 of the house's spruce planks (planks are fuel, its coal had been
  parked), no box held more of them, and the house stopped `!get spruce_log 1 changed nothing` at 8 266 of 9 573.
- **A top-up needs no free slot.** A take from a home chest that only fills a carried stack of its kind is made with
  fewer free slots than the take keeps (0 too); a take of 1 log onto a carried 16 ended `inventory_full` before.
- **Fewer take and stow pairs.** A take that a stow follows fills every free slot, not all but one: the stow sets its
  box down in the slot the box held. The furnished room of the unit test now moves 14 kinds a take, where it moved 13.
- **A build's boxes and cells stay the build's.** While a build exists (running, paused, stopped or resumable, also
  after a restart: the progress file keeps its kinds), the home logistics:
  - take no box of a kind it places for a spare, carried or in a chest;
  - box none of its items: they stay loose for its rounds;
  - read no container inside its box as a home container (docs/home.md).
  No walk, mine, `!get`, farm, tunnel or dig-out breaks a cell it has placed: `noBreak` for every goto, and the
  `kept` break rule for direct digs (`avoidBreaking` says `protected`). That holds outside the base's protected sphere
  too.
- **A chunk not received is unknown, not air.** A subchunk the server answers with an error is asked again (3 tries)
  and then stays unknown. It used to be stored as all air: the first resume after a restart read `256 changed since, 256
  air again` in one chunk at one height. The resume keeps such cells done and says `N not loaded yet (kept done)`.
- **The trip line says why it walked.** A build's trip log gives the automatic flight's recorded refusal (Track F23),
  or that no flight was asked for this trip, instead of a list of possible reasons.

### Measured (Track B15)

On bds-build (flat, peaceful), each case on the final code:

- **The house with the Realm-like kit** (e2e build-house: the 9 573-block house, buildColumnMax 6, no spare box, the 6
  red boxes the house places, 11 banners and 2 buckets loose, about 30 slots of kit and junk, the bill loose in 12
  home chests, a stop at 25 % and a resume): done, 0 refused, 0 skipped, blocksdiff 0 of 42 228, 9 109 s from the
  command, 91 rounds, 18 parks, 52 crafts, 2 smelts (on coal: 30 of 32 left), the 11 banners placed plain, both
  buckets carried at the end. The runs before the last fixes stopped at 4 168 (`take from home: 1 jungle_log: nothing
  moved`), 5 556 (`!craft jungle_stairs 4 brought no jungle_stairs 2 times`), 5 955 (`out of candle`, the rounds down
  to 1 free slot) and 8 266 (`!get spruce_log 1 changed nothing`, the spruce planks burned).
- **The same house with 4 spare white boxes**: done, 0 skipped, blocksdiff 0 of 42 228, 7 232 s from the command
  (4 767 blocks an hour), 16 rounds (the largest 31 commands, none short), 115 commands in all: 37 stows, 3 takes,
  3 parks, 18 crafts, 1 smelt (coal 31 of 32 left), the 11 banners placed plain, both buckets carried.
- **The first 35 % of the house**: with no spare box, 3 351 placed in 1 418 s (8 505 an hour), 16 rounds, 4 parks, 23
  home takes, 0 stows; with 4 spare white boxes, 3 352 in 1 395 s (8 652 an hour), 2 rounds, 12 stows, 17 takes.
- **0 free slots** (e2e build-room, `room`): a kit with no free slot, the build's stone in a full carried box, the
  home chest beside it: the round parked `smooth_quartz, compass`, done 30 of 30, blocksdiff 0, 37 s. Before: `my
  inventory is full (my shulker boxes still hold 64 stone)` at 0 of 30.
- **A stopped build and the chore** (`chore`): a build of 18 with 2 white boxes it places, stopped at 14, 2 empty
  white boxes in the home chest; the unload put the loose stone, quartz and dirt into the chest and no box; the
  resume ended done, blocksdiff 0 of 32, both placed boxes empty. Before: the unload filled the build's placed boxes.
- **A build's `!get` near its cells** (`mine`): a floor of 96 stone on a stone patch, stopped at 41 with the protect
  radius at 3: `get cobblestone 87 | smelt cobblestone 55`, done 96 of 96, blocksdiff 0 of 144; 87 of the 98 patch
  cells mined, 41 skips logged for the build's own cells.

### Still missing

- With 2 free slots or fewer and no room in the boxes, the runner asks a round for room. It does not swap a loose stack
  into the box it takes from.
- With no spare box, a furnished stretch has small rounds: the house's second section took about 60 rounds of a few
  kinds each (the house ran at 3 784 blocks an hour in all, against 8 505 in its first 35 %).
- The build's need that spares planks and fuel counts the whole job, not what a round carries: with every carried
  planks kind needed later and no other fuel, a furnace still burns a build's planks.
- None of this has run on the Realm.

## A start that loses the connection (Track B16, decision [0145](decisions/0145-a-start-that-loses-the-connection.md))

On the Realm a hands-off rebuild of a house was set up at home: the bill loose in home chests, the build's empty boxes
in another chest, the bot carrying its kit, banners and buckets. The start straddled a network drop and then counted
most of the house as `cannot get`. Refused, the build stopped protecting its kinds, and the idle home chore stored the
bot's 8 empty white boxes and its banners. A chore's box was left standing when a `!build` interrupted it. Another
start ignored a fresh chest record because the bot stood 33 path blocks from it. A later run with the same kit placed
about 4 700 blocks an hour. Fixed in general, each with a unit test:

- **No count from a half-read world.** The controller keeps the connection's session (a counter of closes). A start
  that lost the connection after the command, or while the home chests were read again, waits until the bot is back
  in the world before it counts. Back means spawned and alive, the inventory sent again after the close and still for
  a second, the chunks round the bot loaded, and 5 s since the spawn (`READY_SETTLE_MS`). It waits up to 60 s
  (`READY_MS`), 3 times if the connection drops again. Then it reads the home chests again and makes the bill from that
  read. Not back in time, it says so and counts nothing: `build <label>: the connection was lost while reading the home
  chests for the bill, and I was not back in time to count again; the same command starts it again` (`!build resume
  goes on` for a resume). Measured: kicked 0.7 s after the command, the first inventory after the spawn was empty, and
  the first contents came 215 ms later.
- **A scan across a drop marks nothing.** The home scan ends `connection lost` when the session changes. The visit in
  flight is not remembered, and no container is marked unreachable for it.
- **A fetch step across a drop counts for nothing.** The step is not counted as tried. Once the bot is back, the bill is
  made again and the same step runs again.
- **A refused build stays the build.** A fetch build refused after its plan (`nothing fetched`, `cannot get`, a fetch
  stopped short) keeps its boxes, items and loose-only items for the home chores. That lasts until another build
  command, `!build stop` (`build: nothing to stop (<label>, refused before, is no longer kept for the chores)`) or an
  hour (`REFUSED_KEEP_MS`).
- **A box left out is picked up before the count.** A box a chore or an earlier session left standing or on the ground
  is picked up before the bill. What it holds is counted, and a refused build no longer leaves it out (the job's
  `boxesFirst` came only after the bill).
- **Home chests counted from home.** The scan's probe from the bot's spot failing while the bot stands off home is
  probed again from home (docs/home.md "Walking distance"). `unreachable` stays only for containers no path from home
  reaches.
- **The kit leaves room for the build.** The round's park moves the kit's spare food. That is every food kind but the
  one with the most nutrition carried, once that kind alone holds 50 hunger points (`KIT_FOOD_KEEP`). Tools, weapons
  and anything with durability stay (decision 0143).
- **Scaffold blocks past the reserve go into a box.** A throwaway kind (dirt, cobblestone and the other scaffold blocks)
  that the build also places was never stowed. Carried past the reserve (`throwawayMin`) by a stack or more, a round's
  stow and the runner's room-making evict put all but the reserve into a box. The runner also keeps what the stretch
  ahead places. On the Realm kit, a round took 355 dirt for the house: 6 slots, never stowed.

### Why the Realm kit ran at 4 700 an hour

The kit had 36 slots and 27 used: 8 empty white boxes, a fireworks box, 3 tools, an elytra, a sword, 2 rocket stacks,
banners and buckets, 5 kinds of food, dirt and gunpowder. The house places dirt.

- **The B15 take rule held as written.** The carried boxes had room for every boxed stack of the round (about 190 free
  box slots against 26 stacks). So `takeFree` left one free slot, on the rule that the runner makes its own room.
- **The runner could not make room.** It stows only loose build items, and a throwaway kind was never one. The 355
  dirt held 6 slots, the food 5 and the gunpowder 1. The round's park moved the gunpowder only, since food was the kit.
  The round ended with 2 free slots.
- **So the runner took out 1 to 3 blocks at a time.** With 3 to 5 free slots the runner takes one stack (`UNBOX_MIN`),
  and the stretch of one slot ends at the next kind not carried: a cell or two in a mixed wall. A box went down and up
  every 1 or 2 blocks: 82 takes in 10 minutes, a median of 2 blocks each.

With the two fixes, the round's last take still leaves 1 free slot. The runner's first evict then puts 221 dirt and 5
other kinds into the boxes, and its loads come 10 slots at a time (`320 stone ... for the next 468 blocks`).

A look-ahead (a take with room for 2 stacks or fewer bringing what the next 64 steps place) was tried and dropped. With
3 kinds in turn it put away and took out again every 2 cells (40 box operations against 20).

### Measured (Track B16)

On bds-build (flat, peaceful). The e2e build-house ran with the Realm kit to 30 % (`BUILD_HOUSE_KIT`: the kit above,
with the fireworks box dropped beside the bot; the bill in 9 home chests; the house's 6 empty red boxes in a tenth,
`BUILD_HOUSE_BOX_CHEST`; autoUnload on after the start, `BUILD_HOUSE_UNLOAD`):

- **Before:** 914 placed in the first 10 minutes (about 5 500 an hour). 82 takes out of a box, a median of 2 blocks
  each. The first round ended with 2 free slots.
- **With the fixes:** 2 875 placed in 1 051 s (9 849 an hour), 2 118 in the first 10 minutes, no skip. 2 rounds: the
  first parked 37 items (5 kinds of food and the gunpowder) and ended with 1 free slot. Then 3 evicts (the first put
  221 dirt and 5 other kinds away) and 10 takes of 4 to 10 kinds each (`320 stone ... for the next 468 blocks`). The 11
  banners and 2 buckets stayed carried. A run with the stow-after rule relaxed instead gave 9 546 an hour. The kit
  without its white boxes, for comparison, ran at 12 705 an hour to 14 %.

The e2e build-start (gated `BUILD_START`, `BUILD_START_ONLY` picks cases), each case on the final code:

- **kick:** a fetch build whose home memory is stale, the bot kicked 0.7 s after the command, during the start's scan.
  The scan ended `connection lost`. Back 2.4 s later, the first inventory after the spawn held 0 stacks and the next
  one 200 ms later held 1. The bill after the wait read `cannot none`, and the build ran done, 26 of 26.
- **refused:** a fetch build refused for a kind nothing makes (`nothing fetched: cannot get 2 sea_lantern`), then
  the idle chore with autoUnload on. It unloaded 768 loose stone and kept the 3 white boxes (one holding 256 stone),
  the 2 banners and the 2 buckets.
- **boxing:** the chore's box set down at the chests, and a `!build` right after. The interrupted step broke its box
  and picked it up 2 to 5 s later, under the build's hold, and none was left standing.
- **row:** 8 chests in a row up to 28 blocks east of home with `homeChestWalk` 32, and the bot 7 west of home. Its scan
  read 8 and marked 0 unreachable, and the build ran done, 6 of 6. Without the re-probe from home: 7 read, 1
  unreachable (`path 35 blocks`).

### Still missing

- A start that loses the connection while its fetch round is at a chest waits for the bot to be back; a drop during a
  craft or a smelt is not tested on a live server.
- The refused build's hold is in memory only: after a restart a refused build is no longer kept.
- A spare weapon (an iron sword beside a netherite axe) stays the kit and keeps its slot.
- With 8 empty boxes carried (216 free box slots) none is parked as spare. The whole job's room ahead keeps them all,
  and they hold 8 of the 36 slots.
- The home e2e suites (bds-home) were not rerun for the unload change. The build-room `chore` case and the build-start
  `refused` case cover it on bds-build.
- None of this has run on the Realm.

## Layered blocks (Track B17, decision [0146](decisions/0146-layered-blocks.md))

A layered block is one cell that takes several items, one click each: snow layers (`height` 0 to 7, 1 to 8 layers),
sea pickles (`cluster_count` 0 to 3, 1 to 4 pickles) and candles (`candles` 0 to 3, 1 to 4). The count states are
0-based: a snow cell of `height` 3 is 4 layers. On the Realm a house had snow layer cells of 4 layers next to
froglights, end rods and campfires, and some of them melted. The bill then asked 4 layers a cell again, nothing could
get snow, and a resume left the part-melted cells as `another block`. Fixed in general, each with a unit test:

- **Counted by layer.** A cell whose file count is H and whose block in the world is the same block with h needs
  H - h items, and none when h is H or more (`states.ts` `layerFill`, `itemsLeft`). The plan, the job's materials and
  its sections' items, a round's want and the runner's takes count this way. 7 cells of 4 layers melted to 4, 3, 4, 4,
  3, 2 layers and one bare cell ask 8, not 16.
- **Topped up, never left.** A lower cell is placed onto: the plan puts it in the work, the resume's survey unmarks it
  (`snow_layer height=2 not 3 (topped up)`, `N with fewer layers (topped up)` in the reply) and the runner clicks
  only the merges left. A higher cell is `another block` and is left as it is (`snow_layer height=6 not 3 (more than
  the file)`); the end line says `N with more layers than the file (left)`. A cell of another kind is dug or refused
  as before.
- **A top-up walks first.** The walk to a stand that reaches a cell is part of the first click. A cell that already
  holds some of its block has no first click, so before the fix the merges were clicked from wherever the bot stood:
  on the Realm `place <cell> skipped after 3 attempts: add to it: out_of_reach`. The runner now walks to a stand from
  which the cell is in reach (`canDigFrom`, the build reach) before it tops up.
- **Snow can be got.** The server's recipes make it: 4 snowballs give 1 snow block in the hand's grid, and 3 snow
  blocks give 6 snow layers at a table (docs/crafting.md). `!get snowball` mines snow (`!mine snow`), which takes snow
  blocks and snow layers dug with a shovel and never a cell the build placed. The bill gets snowballs as 4 a snow
  block dug. Without a shovel carried it says `no shovel carried: snow drops snowballs to a shovel only`; with no snow
  block or layer within 32 blocks of the bot that the mine may dig (`SNOW_NEAR`; the world model; never the build's
  own cells or the base inside `protectRadius`) it says `no snow known within 32 blocks of me outside the base`. Snow
  carried or at home is used first, whatever the world holds.
- **Melting.** A snow layer melts on a random tick where the block light is over 11. The bot never changes the world's
  rules, so the build lives with it: a build with snow layer cells runs as a job whatever its size (a plain run has
  no second look), snow layer cells go in the build's last stretch (late sections), and before
  `done` the job reads its snow cells again and tops up the ones that melted (a lower cell, or a bare cell the build
  had marked), at most `MELT_ROUNDS` (2) rounds. The end line says `snow: N melted and topped up, N melted again (left
  after 2 rounds), N by a block light over 11 (they melt again)`.
- **The light estimate.** The server sends no light, so the block light at a cell is estimated from the block data
  (`melt.ts`): each source's `emitLight` (a froglight or a campfire 15, an end rod or a torch 14) falls by at least 1 a
  block and by each block's `filterLight` (an opaque block stops it). Sky light is not counted (it does not melt
  snow), nor a source's state (an unlit campfire counts as lit, so the estimate errs towards `it melts`).

Not covered: pink petals (one item a cell, `growth` ignored), turtle eggs of more than one egg (refused), a double slab
or a candle cake as a partial fill, ice and snow blocks melting, powder snow, getting a shovel, and `!get snow` giving
snow blocks (it gives snowballs). The snowball count is blocks dug times 4, and a snow layer drops fewer, so a round
that digs layers can come short; the next bill then asks again. Measured with an iron shovel on BDS 1.26.60: a snow
block drops 4 snowballs, a layer of 1 drops 1, of 4 drops 2, of 8 drops 4.

### Measured (Track B17)

On bds-build (flat, peaceful; BDS 1.26.60.6). The e2e build-layers (gated `BUILD_LAYERS`, `BUILD_LAYERS_ONLY` picks
cases), each case on the final code:

- **layers:** a file of snow cells of 2, 4, 6 and 3 layers and sea pickles of 1, 2, 3 and 4, with the 4-layer cell set
  to 2 layers, the 3-layer cell to 6, the 3-pickle cell to 1 and the 4-pickle cell to 2 before the build. The plan said
  `8 to place in 2 sections` (the pickles first, the snow last); the end `done, 7 / 7 placed, 0 skipped in 6 s;
  1 with more layers than the file (left); 3 topped up`. It used 10 snow layers (the bare row takes 15: 2 were there,
  the higher cell took none) and 7 pickles (of 10), every cell at the file's count, the higher one at 6 layers.
- **melt:** 3 snow cells of 4 layers round a froglight and one 8 blocks off, `randomTickSpeed` 60 (restored to 1
  after). `done ... in 20 s (4 sections); 1 topped up; snow: 3 melted and topped up, 2 melted again (left after 2
  rounds), 3 by a block light over 11 (they melt again)`. The far cell stayed at 4 layers; the cells by the light went
  on melting after the end (one bare a second later). At this tick speed a cell melts between the clicks of its own
  placement too.
- **get:** a fetch build of 2 snow cells of 4 layers (8 layers), nothing in any chest, an iron shovel and 8 snow blocks
  12 to 15 blocks off home, past its base. The round ran `!get snowball 6` (6 blocks dug, 24 snowballs and more picked
  up), then `!craft snow_layer 8` (6 snow blocks from 24 snowballs, then 12 layers at the table), and the build ended
  `done, 2 / 2 placed` in 42 s, both cells at 4 layers, 4 layers carried after. Before the base was left out of the
  search, the same round dug none: every snow block was inside `protectRadius` (`protected_area`).

The other build suites, once each on the final code: build-room, build-box, build-boxes, build-java, build-kit and
build-start (results in the track's gates).

### Still missing

- None of this has run on the Realm.
- A snow cell by a strong light melts again after the build ends; the bot does not come back to it.
- A melt round's cells count again in the end line's placed total (`7 / 8 placed` for 4 cells and 3 topped up).
- The get case's round ran a `!get oak_log 1` it did not need (a crafting table stood by home; no tree, so it changed
  nothing) before `!craft snow_layer 8`: the bill planned a table for the 3 x 3 layer recipe.
- `!get snowball` with no shovel carried is refused by the bill; the bot does not craft or fetch a shovel for it.

## A round never undoes itself (Track B18, decision [0147](decisions/0147-a-round-never-undoes-itself.md))

On the Realm a rebuild of a house stopped in a round for 2 campfires (each 3 sticks, 1 coal and 3 logs) with 3 free
slots and the rest of the inventory a kit. The round parked 3 kinds, took the logs and planks out of a box, ran
`!get cobblestone 20` beside home, stowed the coal and the logs, took them out again and stopped on the same stow
(`stow into my boxes: coal, oak_log: nothing moved`). Nothing was crafted. Fixed in general, each with a unit test:

- **What a fetch took out stays out.** The fetch keeps the kinds it took out of the carried boxes (`FetchNow.unboxed`).
  No stow and no park of that fetch puts them back, and each stow is checked before it runs (`stowUndoes`): one that
  would put back what was taken out is logged `not run, it would put back <kinds> taken out in this fetch` and planned
  away at that fill.
- **A stow planned twice is planned away once.** A stow planned again with the same inventory is skipped at that free
  count, as a park already was. The round goes on with the next step or stops with the real reason.
- **A craft's room is its fullest point.** The craft chain says what each step uses up (`ChainPlan.uses`, docs/crafting.md
  "The recipe index and the plan"). A chunk's slots are the peak of the inventory followed through the chain: the
  materials taken out first, then each step's output on and its inputs off. Before, every output was a slot of its own
  and nothing was used up: 2 campfires asked for 5 slots beyond the 3 kept free, where 3 in all do. A craft of what is
  carried keeps 1 slot free (`CRAFT_FREE_MIN`); a craft whose materials come out of a box keeps 3 (`FETCH_FREE_MIN`).
- **The crafts that wait keep their inputs.** The last-resort stow (nothing else fits) leaves loose what the waiting
  crafts use and puts only the rest into a box. Before, it stowed the craft's own coal and logs.
- **The stop names the craft.** `nothing to do from what I carry (cannot craft 2 campfire yet: 2 campfire needs 2 free
  slots and I have 1) ...`, never `nothing moved` for a step that was never going to help.
- **No scaffold blocks for a section that places none.** A round asked for 16 scaffold blocks at least (24 at a
  section's start) whatever the section placed. The bill's scaffold short and the throwaway reserve's shortfall then
  made `!get cobblestone 20` (16 and the reserve, less what was carried), and the get mined beside home. A round now asks
  none when the steps left in the running section place no scaffold. The get line of a throwaway kind says what it is
  for: `step <n>: !get cobblestone <n> (throwaway blocks: <n> carried; <n> short for <n> scaffold blocks, <n> short of
  the reserve <n>)`.

The mine's own lines are counted too (docs/mining.md "The loop in mode `baritone`"): one line a scan for the blocks its
rules refused, in place of one a block (80 253 lines in 10 s on the Realm).

The skipped cells of the house's floor of stripped logs (`pillar: no stand that gives its states`, 3 cells with
`pillar_axis` x and z) were planned offline from the file: the whole house placed but the floor, then the floor alone,
with the real block shapes and from a stand on the floor and outside it. All 104 cells planned, none skipped, so the
cause is not found. It may depend on what the world held at the plan (a cell beside it placed or not, an entity).

### Measured (Track B18)

On bds-home (flat, peaceful, BDS 1.26.60.6). The e2e build-craft (gated `BUILD_CRAFT`, `BUILD_CRAFT_ONLY` picks cases):

- **campfire:** a fetch build of 2 campfires. The logs (16), coal (8) and planks (16) only in a carried white box; a
  red box of 128 rockets; 3 empty boxes; diamond tools, an elytra, 64 rockets, 3 kinds of food, 3 kinds the build does
  not use and 23 more tools; 3 free slots. Base code: the round asked `scaffolds 16`, ran `!get cobblestone 32` (no
  stone in reach) and stopped at 0 of 2: `fetch round 1: !get cobblestone 32 changed nothing`. With the fixes: one
  round of 3 commands in 8 s (`park at home` 5 kinds, `take out of my boxes: 6 oak_log, 2 coal, 8 dark_oak_planks`,
  `!craft campfire 2`), `scaffolds 0`, no stow, done, both campfires placed.
- **get:** `!get cobblestone 20` with home's ground 2 layers of stone in a square of 17 (578 blocks, all inside
  `protectRadius` 12) and a patch of 98 stone 24 blocks east. Base code: 590 mine lines (578 of them `skipping`). With
  the fixes: 13 mine lines, 1 of them the skip summary (`mine: skipped 578 blocks: protected_area 578 (...)`). Both: 20
  cobblestone in 33 s, 0 of the 578 home blocks dug, 20 of the patch dug.

On the same server: build-room 4 of 4 (its `mine` case logged 1 skip line, where Track B15 logged 41), build-box 3 of
3, build-java, build-kit, build-start 4 of 4 and mine-baritone 13 of 13 (v3 7.9 and baritone 7.3 s an ore). build-boxes
ended done, 2 348 of 2 348, with no scaffold or box left and the 9 boxes back, but its truth:blocksdiff said 277 of
18 942. That is exactly the fort's cells with states (20 logs, 238 stairs, 19 slabs): the truth pack on that server is
older than the state-aware blocksdiff (Track B1) and compares type ids only.

### Still missing

- The cause of the floor's skipped cells (above).
- The craft's peak counts whole stacks of each kind; a crafter that fills a part stack it does not count could need a
  slot more than the plan said. The crafter's own check still refuses then, and the round stops with why.
- None of this has run on the Realm.

## What changes under a build (Track B19, decision [0148](decisions/0148-what-changes-under-a-build.md))

A build's site can hold water or lava, and its cells can change while it runs: a creeper's blast, a player, snow that
melts. On the Realm a build cell that held water was left as `occupied`, cells a blast took after they were placed
stayed holes until a resume, and an end line was cut at the chat limit before its melt count. Fixed in general, each
with a unit test (bot/test/unit/skills/build-b19.test.ts):

- **A block goes into water or lava.** A cell that holds a liquid, a source or flowing, takes the build's block like an
  air cell (`placeInto` in sim.ts: `replaceable` or a liquid). The plan, the second cells of two-cell blocks, the
  runner's occupied checks, bursts and blocks with states use it. The place skill always clicked into liquids; only
  the builder's own test left them out. A water cell of the file over lava stays `occupied` (it would make obsidian).
- **The liquid in the file's empty cells is drained.** A structure file's air cells are no cells of the build, so the
  liquid in them stayed. A job of a file now looks through the build's box, once, before its own water sections or at
  the end (drain.ts `drainCells`). The liquid in cells the file leaves empty is split into bodies (6-connected). A
  body is drained when no cell of it touches liquid outside the body and it has at most `DRAIN_MAX` (256) cells. The
  drain is a section of scaffold steps (`planDrain`): a throwaway block into each cell, the lowest first (each one the
  next one's support), then each dug, the highest first. Its blocks are scaffold blocks, counted as scaffolds and not
  as the build's. A body fed from outside the build (a river through the site, the sea under a pier) would flow back
  the moment its block is dug; it is left, like a larger one. The end line says it:
  `; liquid in 13 cells the file leaves empty: 13 drained`, or `..., 0 drained, 2 left (it flows in from outside the
  build)`, `N left (more than 256 in one body)`, `N left (out of reach, or it came back)`. A file build with such
  liquid in its box runs as a job (`hasDrain`), so a small one drains too.
- **Cells undone since placed are placed again.** After each section, and before `done` at most `UNDONE_END_ROUNDS`
  (2) times, the job reads each cell its progress marks done (`findUndone`). A cell is gone when it holds air, a liquid
  or a block without a box where the build's block was, or fewer layers than the file. Snow is left to the melt rounds
  ("Layered blocks"); another block is left as well (a resume names it). The cells found are unmarked and placed again
  by a section of their own (`[undone]`), next, with what is carried or fetched in rounds. A cell placed again counts
  once in the placed total. No check runs right after such a section, so a cell broken again each time is placed at
  most twice more and then said: `; 3 cells undone since placed, 3 placed again, 1 gone again (left after 2 rounds)`.
  The check is one block read for each done cell, never one for each block placed (100 000 cells in well under a
  second in the unit test).
- **A stop names the cells it cannot get.** A round that cannot get an item adds the cells undone since placed of its
  kinds: `build file x: stopped at 24 / 30 placed, 0 skipped: fetch round 3: ...; 10 quartz_block cells undone since
  placed (a blast or a player?)`.
- **The end line keeps its counts.** The done line is the counts first (placed, skipped, sections, scaffolds, plain
  banners, the layer and snow notes, the drain and the undone cells), then the lists: the missing kinds, the skipped
  cells, the cells with other states and the refused blocks. When it does not fit 3 lines (`REPLY_LINES`), the lists
  are cut from the last, each leaving its count (`; 3 with other states`, `; 8 refused`), and the line ends `(all:
  !build more)` (reply.ts `endLine`); `!build more` still has the full text. Before, a long list came before the melt
  count and the chat's cut took it. An entry a later section's runner placed is dropped from the earlier ones, and a
  snow cell with fewer layers at the end is counted as melted, not listed `with other states`.
- **Each resume count has its own examples** (Track RF7: a cut list ends `+N more`). `; 3 changed since, 2 air again (placed again): x y z air, x y z
  flowing_water, 1 another block (left): x y z stone` (`resumeChanges`). Before, one list of examples followed the last
  count, so an air cell placed again read as `1 another block (left): x y z air`. A done cell that holds a liquid is
  named as the liquid and placed again.
- **A cell no stand reaches says so.** A block with states that no stand the plan's walks reach is skipped with
  `<family>: no stand in reach (no walk from where I stood gets to one)` (`NO_STAND_REACHED`). `no stand that gives its
  states` now means a stand was reached and none of them gave the block its states.

The 6 cells of one wall skipped `pillar: no stand that gives its states` on the Realm were looked at again offline. The
house's file was planned in its 5 sections over a flat world, each from the stand the section before ended on, with
an ideal runner, from 6 starts round the house: 0 pillar cells skipped. With the start fixed outside a closed part of
the house, every cell with states of a section that no walk from there reaches is skipped with that reason. So a
section planned from a place cut off from that wall gives exactly the Realm's line; the reason now says which it was.
The Realm's start and cells are not known.

### Measured (Track B19)

On bds-build (flat, peaceful, BDS 1.26.60.6). The e2e build-changed (gated `BUILD_CHANGED`, `BUILD_CHANGED_ONLY` picks
cases):

- **water:** a 5 x 2 x 5 file whose lower layer is a pit in the ground: a ring of stone on both layers, the pit's middle
  cell stone, the rest empty. The pit held two water sources, one in a ring cell and one in an empty cell, flowing over
  the rest at depths 1 to 5: 17 cells the file wants solid held water, 8 empty ones too. Done, 33 of 33 placed, 0
  skipped, in 27 s; `8 scaffolds placed / 8 removed; liquid in 8 cells the file leaves empty: 8 drained`; blocksdiff 0
  of 50. A 3 x 2 x 3 file over lava (a source in a ring cell and in the empty middle, flowing lava at depths 2 to 6 in 7
  ring cells): done, 16 of 16, 0 skipped, in 10 s, 1 drained, blocksdiff 0 of 18. Before, every such cell was
  `occupied` and left.
- **undone:** a fetch build of 10 quartz blocks, 20 stone and a snow layer (a job, its first fetch round for stone).
  The 10 placed quartz cells were set to air once the first section was done; 3 spare quartz carried, 3 in a home
  chest, none anywhere else. The check before `done` found the 10, placed the 3 carried, took the chest's 3 in a round
  and stopped: `stopped at 27 / 31 placed, 0 skipped: fetch round 3: !get quartz 16 changed nothing; 10 quartz_block
  cells undone since placed (a blast or a player?)`, the row 6 of 10. After a /give of 4 and `!build resume`
  (`27 of 31 done`): done, 31 of 31, blocksdiff 0 of 180.
- **layers:** 4 snow cells of 4 layers by a froglight with randomTickSpeed 60, and 8 kinds nothing has (`fetch skip
  missing`). The done line kept its counts whole and came in 3 chat lines (513 bytes): `done, 4 / 4 placed, 8 skipped in
  15 s ...; snow: 4 melted and topped up, 3 by a block light over 11 (they melt again); missing: ... +2 more kinds; 8
  refused (...)`, with nothing listed `with other states`.

The house of Track B16 (9 573 cells, the Realm kit, 30 % of it): 2 872 placed in 1 065 s (9 707 an hour) on the base
code, 2 874 in 1 050 s (9 857 an hour) with the checks. No cell was found undone and no liquid in the house's box.
The same server ran build-layers 3 of 3, build-craft 2 of 2, build-room 4 of 4, build-start 4 of 4, build-box 3 of 3,
build-boxes 1 of 1, build-java 1 of 1 and build-kit 1 of 1.

### Still missing

- A plain (not job) run does not read its cells again; only a job does (a build with snow, liquid to drain, more than
  4 096 cells, or a fetch that does not fit runs as one).
- A body of liquid fed through a cell the build places is drained only when that cell is placed by the end; a liquid
  that comes back after `done` is not read again.
- The cause of the Realm wall's skips is narrowed down, not proved.
- None of this has run on the Realm.

## Cells no walk of the plan reaches (Track B20, decision [0149](decisions/0149-cells-no-walk-of-the-plan-reaches.md))

A plan holds from where it is made. Its walks stay inside the section's area, climb at most one block and cross no
liquid ("Reachability"), so a section planned while the bot stands outside a closed part of the build (a raised,
hedged platform, a walled courtyard, an island) reaches none of the stands inside it. On the Realm a hands-off rebuild
of a house ended `done` with its pond (98 water cells) and 6 bubble columns skipped `water: no stand that gives its
states`, the logs of one wall's floor `pillar: no stand that gives its states` and 4 snow layers. Offline, the house's
5 sections planned on a flat world with an ideal runner skip none of them from stands inside the house; planned while
the bot stands outside (where a round's trip home brings it back), every cell of the two last sections (the snow, coral
fans, vines and observers; the pond and the columns) is skipped, and so are the wall's logs. Fixed in general, each
with a unit test (bot/test/unit/skills/build-b20.test.ts):

- **The plan says which cells it did not reach.** A cell skipped as `no stand in reach (no walk from where I stood gets
  to one)`, a plain cell out of reach with no reached stand within `LAST_REACH` of it, and a cell with no support for
  that reason are listed in `Plan.unreached`, each with a free stand that would place it, walked to by the plan or not
  (`Planner.anyStand`, the nearest to the cell). A reached stand that gives no states is still `no stand that gives its
  states`: walking does not help there.
- **The job walks there and plans again.** Before a section runs, while its plan has unreached cells, the job walks by
  the navigator to the nearest such stand (`JobDeps.approach`, within 1 block) and plans the section again from where
  the bot then stands. It stops after `WALK_IN_TRIES` (3) walks, after a walk that did not move the bot, or when a plan
  reaches no more cells than the one before; the plan from where the bot stands last is the one that runs. The log
  says each: `build: section 5 of 5: 92 cells no walk from x y z gets to (first at x y z): walking to x y z and planning
  again`, `build: section 5 planned again from x y z: 0 cells no walk gets to (92 before), 0 skipped (104 before)`. A
  plain build whose plan has unreached cells runs as a job. A pause on the way counts nothing of the plan; it is made
  again when the job goes on.
- **A block got as it is is not crafted from raw materials that must be got too.** On the Realm a round made andesite
  stairs' andesite from diorite and the diorite from quartz, and stopped `!get quartz 4 changed nothing` in the
  overworld with andesite in the ground. The chain now leaves such an item missing, so the bill gets it
  (`ChainOptions.got`: the blocks `!get` mines that drop themselves); a recipe whose inputs are carried, boxed or at home
  is still used. The bill also knows the bot's dimension: a block the game generates in one dimension only (catalog.ts
  `minedOnlyIn`: nether quartz ore, netherrack, soul sand and the like; end stone) is no raw material in another, and a
  short one says `quartz is mined in the nether only, and I am in the overworld`. Within one fetch, an item a `!get`
  brought none of is no raw material of a craft, nor is an item got the same way (no tree for oak logs is no tree for
  any log): the chain takes another recipe where it can, and the build's own item is still got. With no other recipe
  a failed get makes nothing a cannot: the bill is made as if it had not failed (a snow round's table asked an oak
  log that found no tree, and its craft went ahead without it). docs/crafting.md has the chain's side.
- **A take or a get that brings none reads the home containers again.** Once a fetch (the start's or a round's), a
  `!get` or a take from home that brought none of its item, or a bill stuck on what cannot be got, reads the home
  containers again (forced, the nearest first) before anything says `cannot get`. When they are out of reach the bot
  goes home to read them (`readHomeAgain`): `build: <why>: the home chests are out of reach to read again: going home
  to read them`. A resume whose bill comes up short does the same; a new build's start still reads them only in reach.

The wall's 3 cells on the Realm (two stripped oak logs along x and a stripped spruce log along z) each need a click on
the face of the log beside them along their axis; from a stand inside the house each is placed, from outside none.
Their cause is the same cut-off.

### Measured (Track B20)

Offline, the house of Track B16 (9 573 cells) planned on a flat world section by section with an ideal runner, each
section from the same stand outside the house: without the walk-in its two last sections planned 0 of 46 and 0 of 104
cells (all skipped); with the walk-in each walked once and planned all of them (46 of 46, 104 of 104), 3 cells skipped
in the whole house (two end rods with no support, a grindstone with nothing to hang on: the same from inside). The
search for the stands added under 10 ms a section; the pond section's plan took 3.5 s from outside and 0.4 s from
inside.

On bds-build (flat, peaceful, BDS 1.26.60.6), the e2e build-water (gated `BUILD_WATER`, `BUILD_WATER_ONLY` picks cases):

- **water:** a file of 198 cells on an island in a moat 2 wide (4 blocks round the file's box: the planner walks
  through no water, the navigator wades): a basin with 25 sources, two bubble columns 3 high in glass over soul sand
  and over magma, and a trough of 3 sources on a wall 4 high; 2 empty buckets carried, the bot outside the moat. The
  plan from there placed nothing (198 skipped, 100 with a stand that would place them), so the build ran as a job;
  its first section walked in once and planned all 164 of its cells from the island. Done, 198 of 198, 0 skipped, in
  69 to 73 s over 3 runs; blocksdiff 0 of 560 with the states (water `liquid_depth` 0, `drag_down` of each column); the 2 buckets filled
  at the moat 7 blocks off (no source of the build comes back before the pond has two), and carried at the end. The
  water cells then set to air and the same file built again from outside the moat: the plan placed none of the 13 to
  23 still empty (the rest flowed full again first), the water section walked in once, done, all of them, 0 skipped,
  in 16 to 19 s, buckets filled at the moat 3 blocks off, blocksdiff 0 of 560, both buckets carried.
- **craft:** 4 andesite stairs with `fetch`, cobblestone carried, andesite and stone in the ground past the base and no
  quartz: `!get andesite 6` (mined), `!craft andesite_stairs 4`, done, 4 of 4, blocksdiff 0; no `!get quartz` or
  `!get diorite`.
- **home:** a job of 20 stone, 6 sea lanterns and a snow layer 40 blocks from home; once it had started the bot's 6
  lanterns were taken and put in a home chest, after the last scan. Its round (`out of sea_lantern`) went home to read
  the chests (`the home chests are out of reach to read again: going home to read them`, `1 read`), took the 6 and the
  build ended done, 27 of 27, 0 skipped, blocksdiff 0 of 100, with no `!chests scan`.

In e2e build-layers a snow round's table asked an oak log with no tree near (`!get oak_log 1` brought none); with
the failed get counted as no raw at all the round stopped `cannot get 8 snow_layer`; made as if it had not failed, the
round went on to `!craft snow_layer 8` and the build ended done, 2 of 2.

The runner's hot path is not changed (the walk-in is in the job before a section runs, the reads in the fetch), so the
house's speed was not measured again.

### Still missing

- None of this has run on the Realm.
- A cell the navigator cannot get to either (no path: a gap only a scaffold bridges) is skipped as before, after one
  walk that does not move the bot; the plan builds no way in.
- The dimension list covers the blocks the mine digs; a gathered or hunted item is taken as found anywhere.
- A plan made from outside a large closed part costs as much as one from inside, made twice (a section of 104 water
  cells: 3.5 s from outside, 0.4 s from inside, offline).

## Tall builds (Track B35, decision [0171](decisions/0171-the-build-is-the-ground.md))

A player builds a tower or a house of many storeys from inside it, going up with it. The planner's walks ("Order
rules", "Reachability") stepped one block up or down over full and half tops only: a ladder (a box and no top) and a
closed door were walls to them, though the navigator climbs the one and opens the other. A design whose storeys are
joined by their own ladders had every stand of its upper floors cut off: its cells were placed from columns outside,
and the floors' middles, out of every column's reach, were skipped `no stand in reach (no walk from where I stood gets
to one)` with the cells resting on them. A keep whose door went in at its first layer was shut to the plan from then on.

- **Ladders and vines are a way up and down** (sim.ts `climbBody`). A cell holding one of the navigator's climbers,
  the head cell free or a climber too, neither cell one the build fills later, is a cell the body holds: the planner's
  walks go up and down a column of them, onto one from a stand beside it (at its level, or from over its top) and off
  one onto a stand beside (at its level, or one up: off the top rung onto the floor round a ladder's hole). A climber's
  cell is never a stand, and a ladder is a way only once it is placed.
- **Doors a hand opens are a way through** (sim.ts `doorWay`): a door that is not iron, or a fence gate, over a floor,
  its upper half or air over it, is passed at its level. An iron door is a wall.
- **Every walk of the builder's** knows both: the plan's stands (`reachableStands`), a stand's way out (`wayOut`: the
  way out of a storey is down its ladder), the dug way out of a pocket (`digWayOut`: a ladder or a door is never dug)
  and the runner's reach proof (`walkReach`, which climbed and passed doors already).
- **A rising column** (`buildRise`, blocks, 0 = off, the default): the column the bot stands on may grow with the build
  up to that height, at most 3 blocks a time as the next cells need, so a tall room is built from one column in it,
  a block of scaffold a layer, instead of a column of its own for each stand. A new column is at most
  `buildColumnMax` unless its top reaches enough more cells to pay for the blocks over it (Track B39, "Nothing left
  out of reach"), and the last resort's column ("Cells nothing reaches: the last tries") may be as high as the rise.
  The rise is planned only with a water bucket carried (a job looks again at each section; a fetch round brings one
  while the setting is on), and the bucket goes back into the hotbar each time the column grows past 3, for the fall
  guard's clutch. Every column rule of "Height" stays: up and down its own column, never walked to or from, dug down at
  the end. It ships off: a knock off a column 40 up kills without the clutch, and it has not been tried on real terrain.

### Measured (Track B35, offline)

The job's plans on a flat world whose blocks have the game's own shapes (a stair's two boxes, a slab's half, a
ladder's panel), each section planned from where the last left the bot and walked into as the job does, its steps
applied and every walk checked against the world as it then is (bot/test/unit/skills/build-b35-measure.ts); the time
from the rates the Realm measured. `buildColumnMax` 6.

| build | before | after |
| --- | --- | --- |
| pagoda keep, 13 x 25 x 13, 1 448 cells, storeys joined by ladders | 1 289 placed, 159 skipped; 228 columns of 2 124 blocks; 323 walks; about 68 min | 1 448 placed; 1 column of 1 block; 163 walks; about 10 min |
| room 6 x 6 x 50, 998 cells | 458 placed, 540 skipped; 117 columns of 1 334 blocks; about 38 min | the same with `buildRise` 0; with `buildRise` 64: 998 placed, 1 column of 47 blocks, 9 walks, about 4 min |
| large_house preset as it was before decision 0170 addendum 5 redrew it, 576 cells | 576 placed; 2 columns of 6 blocks; 77 walks; about 5 min | the same |
| B33's castle, 44 x 19 x 44, 3 617 cells (no stair or ladder to its upper floors) | 3 545 placed, 72 skipped; 524 columns of 4 196 blocks; 799 walks; about 144 min | 3 581 placed, 36 skipped; 516 columns of 4 156 blocks; 812 walks; about 144 min |

The castle's keep was shut by its door at its first layer: its first upper floor's middle is now placed from columns
inside it. Its second upper floor sits over a storey with no way up, and its middle is still out of reach.

### Measured (Track B35, bds-build)

The same builds by the bot on the flat peaceful test world (bot/test/e2e/build-tall.test.ts), the code before the
track and after it; "missing" is what the world lacks at the end, read cell by cell. The room from the inventory (with
`buildRise` 64 after, a water bucket carried), the pagoda fetched from home chests, the house after its dig out.

| build | before | after |
| --- | --- | --- |
| room 6 x 6 x 50, 998 cells | 457 placed, 541 missing; 1 318 scaffold blocks, 116 climbs; 2 227 s (pillar 2 028 s) | 998 placed, 0 missing; 47 scaffold blocks, 1 column; 127 s (pillar 73 s) |
| pagoda keep, 1 448 cells | stuck in a corner its walks could not leave: 1 155 placed, 194 skipped, 297 missing; 1 178 scaffold blocks, 150 climbs, 319 walks; 2 875 s (pillar 1 810 s) | 1 448 placed, 0 missing; 1 scaffold block, 1 climb, 273 walks; 639 s (place 280 s, walk 233 s) |
| large_house preset as it was before decision 0170 addendum 5 redrew it, 576 cells | 576 placed; 6 scaffold blocks, 2 climbs, 122 walks; 363 s | 576 placed; 6 scaffold blocks, 2 climbs, 117 walks; 348 s |

Every scaffold block was dug at the end, and no run died. The pagoda's walks went down its ladder holes 6 times after
(5 blocks at most, no health lost); before, one fall of 4 cost 1 health.

### Still missing (Track B35)

- None of this has run on the Realm; `buildRise` waits for a check there.
- A wall top 1 wide beside a deep drop is a stand only as a walkway (decision 0169, `buildWalkways`), which a plan uses
  only once the bot is up on the build.
- Scaffolding blocks (the bamboo block) are not climbed by the plan's walks.

## Nothing left out of reach (Track B39, decision [0171](decisions/0171-the-build-is-the-ground.md) addendum)

A cell is skipped as out of reach only when no way the bot can make gets to it. Three gaps closed:

- **A storey no walk reaches gets a way up of its own** (plan.ts `climbWay`). A storey of the build that no stair,
  ladder or door joins (B33's castle keep has three floors and no way from its first to its second) had the middle of
  the floor over it out of every column's reach: columns stand outside, and nothing stands on a floor being built. When
  a cell's only stands lie in such a storey, the plan makes a way into it: a cell of the storey's floor is dug from
  below as a hatch, and a ladder is put up the wall under it, bottom up, from the floor below into the hatch cell; the
  plan's walks then climb it ("Tall builds") and step off its top onto the floor round the hatch. The hatch is a plain
  full block of the build that drops itself (no glass, ice, leaves, ore, bookshelf, container), beside a full block the
  ladder hangs on all the way down to a stand the walks reach, at most 6 ladders; the fewest ladders first, at most 4
  ways a plan. When the plan ends the ways are taken down, the last made first: the ladders dug top down and the hatch
  placed again, each from a stand under the storey (never over the hatch: the bot is not left in the storey with its way
  down gone). The ladders are scaffold: no cell of the build, not counted placed, never marked done; the hatch placed
  again is counted once, as when it was first placed. A way that cannot be made (no ladders to be had, a hatch dig that
  fails) leaves the cells it served skipped as before, and a hatch left open is said: `its way up left open (out of
  reach)`. The runner digs a hatch or a ladder from its planned stand only: from over it the bot would shut itself in.
- **A dig-out digs from its own floor.** A clear's cells were taken top down, and a cell no stand reached when its turn
  came was skipped at once; the top layer of a cellar dug into a hill sits one block high under the rock, with no stand
  under it until the layers below are out. Now such cells wait and are tried again after the rest (as the place loop's
  later rounds do), so a cellar's top is dug from its own dug floor. The e2e cellar (the underground_house preset in a
  stone hill 15 high, 371 cells): its first plan dug 179 and skipped 192 (`out of reach`; the second round dug the
  rest); now 371 in one plan, none skipped.
- **The build's own door is its own at a resume** (states.ts `ownBlock`). The bot's walks open the build's doors, so a
  resume read `1 changed since, 1 another block (left as it is): ... wooden_door` of a door it built and left open. A
  door, trapdoor or fence gate that a hand opens is now the build's block open or shut (and a door with either hinge,
  which its neighbours choose at the click); its kind, its facing, its half still count, and an iron door stays strict.
  The resume's survey, the plan's "already there" and the job's held cells use the rule; the end check still reads
  every state.

**With `buildRise`, a column over `buildColumnMax` pays for itself.** A column is chosen by the cells its top reaches,
less 0.75 a block (decision 0128). With the rise on, the planner also looks at columns as high as the rise and takes
one over `buildColumnMax` when its top reaches enough more cells to pay 1.5 more for each block over the limit
(`COLUMN_OVER_COST`). B33's castle at the limit of 6 put up 516 columns of 4 156 blocks for 3 617 cells, 350 of the
keep's placing 3 cells or fewer each (a 6-high top reaches one cell of the keep's high layers), and 311 of them went
over 6 high anyway as last tries; a ring 6 x 6 x 18 with no way in, with `buildRise` 64, put up 12 columns of 115
blocks (on the Realm 13 of 126) because the rising column serves one side. Without the rise nothing changes:
`buildColumnMax` holds as before but for the last tries.

### Measured (Track B39, offline)

The job's plans as in "Measured (Track B35, offline)" (bot/test/unit/skills/build-b39.test.ts, `B39_MEASURE=1`), the
world read cell by cell at the end; `buildColumnMax` 6. The presets are dug into level ground first, as `!build design`
does, the bot starting beside them.

| build | before | after |
| --- | --- | --- |
| B33's castle, 3 617 cells, `buildRise` 0 | 3 581 placed, 36 skipped; 516 columns of 4 156 blocks; about 144 min | 3 617 placed, 0 skipped, 1 way up (6 ladders); 421 columns of 2 963 blocks; about 113 min |
| the same, `buildRise` 16 (or 64) | 3 581 placed, 36 skipped; 332 columns of 2 782 blocks at 24 | 3 617 placed, 0 skipped, 1 way up; 82 columns of 607 blocks (17 % of the cells), highest 14; about 41 min |
| underground_house dug into a hill, 371 cells | first plan: 179 dug, 192 skipped; 2 plans | 371 dug in 1 plan |
| two storeys 11 x 11 x 11 of stone bricks, no stair or ladder, 681 cells | 672 placed, 9 skipped (the roof's middle) | 681 placed, 1 way up (5 ladders), every scaffold block and ladder dug, the hatch back |
| ring 6 x 6 x 18, no way in, `buildRise` 64 | 12 columns of 115 blocks | 9 columns of 85 blocks, highest 14 |
| watch_tower preset, 286 cells | 286 placed, 0 columns | the same |
| large_house preset, 782 cells | 782 placed; 10 to 12 columns of 42 to 45 blocks | the same |
| pagoda keep, 1 448 cells | 1 448 placed, 1 column of 1 block | the same |

The watch tower's 233 scaffold blocks and the house's unreachable walks in the DG5 presets run were before Track B35:
with its ladders the plan puts up no column there. A tenth of the cells in scaffold is out of reach for the castle: its
walls and keep stand 12 to 19 high round open courts, and a top reaches about 4.5 blocks; 82 columns serve 1 694 cells
from their tops, 21 a column. Fewer would need the bot to walk on the build's own wall tops (`buildWalkways`) or a
column inside a ring that no walk gets into.

### Measured (Track B39, bds-build)

The two storeys 11 x 11 x 11 of stone bricks (`build-tall`, `BUILD_TALL_ONLY=storeys`) from the inventory with 16
ladders, 128 dirt and an iron pickaxe: 680 of 681 placed in 461 s, 162 scaffold blocks placed and dug, 0 left; the way
up made at the end of the plan (the hatch dug with the pickaxe, 5 ladders placed bottom up), climbed, the roof's middle
placed from the upper storey, the ladders dug top down from the floor below and the hatch placed again; 1 fall of 5
blocks with no health lost, 0 deaths. The one cell missing is a ground floor cell skipped `in_body` at the start (a
burst from a stand beside it, three tries with the body in the cell), not the way's.

### The way up walked in at once (Track DR2)

On the Realm the same two storeys took 444 s, skipped 2 cells and left a ladder lying on the upper floor. Four causes,
each closed:

- **The way was made from outside the house.** Its hatch dig and its ladders took the stand nearest the bot, which
  stood outside: the ladders went up through the wall (a face the body cannot see, which the server takes), and the bot
  was left outside with its walk in to the ladder too long for the near walk. The plan now takes, for each part of the
  way, a stand on the ladder's side of its wall (the room it climbs from; for the hatch one under it) when one does it,
  else any as before.
- **The near walk's bound counted prices, not the walk** (decision 0127 addendum, docs/dev/pathfinding.md "A price is
  not a walk"): under the house's roof every node costs the sky price, so the bounded walk to the ladder found no way.
- **A column block that landed after its step was cut** (a guard's pre-emption between the click and its answer) was
  in no book: the column dug again left it hanging over the gap, and the next climb's jump under it was refused
  `no_headroom` (the cell skipped). A block of a throwaway kind stacked on the column's booked blocks is now booked and
  dug with them.
- **The top ladder's drop popped onto the upper floor**, out of every walk's reach once the hatch was closed
  (`left where it lies`). The ladder in the hatch is now dug from the rung under it: the bot walks to the ladder's foot
  (a goto ends on no ladder cell), climbs it with jump held and holds the rung sneaking until the drop is picked up; the
  rest from the floor below as before. The dig on the ladder takes the off-ground time (a fifth of the speed, as the
  server breaks for a body not on the ground; at the ground's time the server timed out every try and put the ladder
  back). A rung not reached, or a dig there that fails, leaves the ladder to its stand below.

And a descend dig that times out (a slow server tick, or a bite of food under way: the hand holds the food) is dug again
at once, after the bite; only a second timeout waits 11 s for the hotbar (B21's case: a tool the keeper had not pulled).
On the Realm two such waits stood the bot 11 s each on a column with the right pickaxe in its hand.

Measured on bds-build (BDS 1.26.60, the same case as "Measured (Track B39, bds-build)"): 681 of 681 placed, 0 skipped,
in 466 s, 162 scaffold blocks placed and dug, 0 left, 0 cells differ, the top ladder dug from its rung and all 16
ladders carried at the end, 1 fall of 5 blocks with no health lost, 0 retries, no hotbar wait (before: 680 of 681 in
461 s). On the way there two runs showed what the rung needs: a goto to the rung itself ends unreachable (a climb node is
no goal; the dig fell back to the stand below, whose drop that time fell down the shaft and was picked up), and a dig
from the rung at the ground's time timed out three times and left the ladder in the hatch (1 skipped).

### Still missing (Track B39)

- None of this has run on the Realm; the ladders come from the build's fetch (crafted from planks like any derived
  block) and a way is not made when none can be had.
- (Closed by Track B40, below: a burst's cell the body stands in skipped `in_body`; a ring with no way in taking a
  column a side. Closed by Track B41: a storey whose floor has no plain full block beside a wall that runs down to a
  reached stand, a glass floor or a room hung under a roof, got no way.)

## A doorway of its own, a step aside, steps out of a pit (Track B40, decision [0171](decisions/0171-the-build-is-the-ground.md) addendum 2)

- **A ring no walk gets into rises on a column inside** (plan.ts `doorways`). A ring (walls and no way in: the Realm's
  test ring 6 x 6 x 18) was built from columns outside, at least one a side: a column outside reaches the walls of one
  side. With `buildRise` on, the planner looks at the build as it will be (every cell still to place a full block): the
  stands no walk from the area's edge gets to are an inside. Over an inside the build rises 4 or more above, it leaves a
  doorway: a cell of the wall at the inside's floor (a plain block, no sand or gravel, with a stand inside and one
  outside beside it in a line) and the cell over it, if that is the build's too. The doorway waits until the plan's
  end, and no scaffold block or column goes into it. The bot walks in and rises on one column inside, the column
  growing to the next layer's cells first when its top reaches nothing more (`riseFirst`); the column is dug, the bot
  walks out, and the doorway is placed last from stands outside, the lower cell first (a cell no stand outside reaches
  is skipped: `its doorway left open`). A doorway whose wall is built over it already is taken first (a plan made
  again keeps its opening), else the one nearest the start; at most 4 a plan. A column inside was chosen over a walk on
  the ring's top: the top of a wall is 1 wide with a drop of its height on both sides (decision 0169 keeps such walks
  off unless `buildWalkways` says so). Without the rise nothing changes.
- **A cell the body reaches into is placed after a step aside** (runner.ts `bodyAside`). A walk ends up to 0.3 off its
  cell's middle, and the body then reaches into the cell beside its stand: B39's e2e skipped a ground-floor cell
  `in_body` after three clicks from the same stand. Before a click the runner checks the body's box against the cell
  (place.ts `cellInBody`); when it is in, the bot centres on its stand (the navigator's `centre`), else walks to another
  stand for the cell; a burst leaves such a cell to the single click.
- **A pit no walk leaves is climbed out of by steps cut up its side** (sim.ts `pitWayOut`). DG3's bridge on the test
  server built its pillars from the floor of a dry gap 3 deep, and the bot stood there for good (`I seem to be stuck`):
  a walk climbs 1, and the dig-out (Track B10) digs only out of a pocket smaller than the build's footprint. Now, when no
  walk gets from the feet to the stands the runner needs and the feet lie in a pocket of at most 4 096 cells lower than
  those stands, it digs a stair up the pit's side, at most 16 cells (a side 6 high takes 12), that the goto's own strict
  walk climbs, and walks again. On the first failed walk the stair digs no block of the build's; after a second, as any
  dig-out does (the build's blocks dug are placed again later). The way-out search now counts the cells its own way dug
  (a stair that turned back stood on its own dug head room). The bridge planner builds pillars again in a pit whose
  sides are 6 high or less (`PIT_RISE`); deeper pits keep them out as before.

### Measured (Track B40, offline)

As in "Measured (Track B39, offline)" (bot/test/unit/skills/build-b40.test.ts, `B40_MEASURE=1`), `buildColumnMax` 6.

| build | before (B39) | after |
| --- | --- | --- |
| ring 6 x 6 x 18, no way in, `buildRise` 64 | 9 columns of 85 blocks, highest 14; 29 walks of 163 blocks; about 4 min | 1 column of 15 blocks inside; 10 walks of 36 blocks; about 2 min; the doorway placed last |
| the same with a roof | 9 columns of 85 blocks | 2 columns of 26 blocks |
| ring 10 x 10 x 18, `buildRise` 64 | 17 columns of 164 blocks; about 8 min | 4 columns of 58 blocks; about 4 min |
| ring 6 x 6 x 18, no rise | 77 columns of 660 blocks | the same |
| B35's room 6 x 6 x 50 (a doorway of its own), `buildRise` 64 | 1 column of 47 blocks | the same |
| B33's castle, `buildRise` 0 | 421 columns of 2 963 blocks; about 113 min | the same |
| the same, `buildRise` 16 | 82 columns of 607 blocks; 417 walks of 3 843 blocks; 18 unreachable walks; about 41 min | 34 columns of 324 blocks; 365 walks of 2 857 blocks; 13 unreachable walks; about 32 min |
| the same, `buildRise` 64 | 82 columns of 607 blocks | 33 columns of 313 blocks, highest 17; about 32 min |

Every cell placed, none skipped, no scaffold left, every cell as planned at the end in each. The castle's keep and
towers are rings in this sense: their insides get doorways and columns of their own (keep 28 columns of 286 blocks to
7 of 109 at a rise of 64).

### Measured (Track B40, bds-build)

The ring 6 x 6 x 18 of stone bricks (`build-tall`, `BUILD_TALL_ONLY=ring`, `buildRise` 64) from the inventory with 128
dirt and an iron pickaxe, the same file on the code before and after:

| | before (B39) | after |
| --- | --- | --- |
| time from the command | 200 s (pillar 131 s, walk 47 s) | 52 s (pillar 23 s, walk 13 s) |
| columns, scaffold blocks | 9 columns, 85 blocks placed and dug | 1 column inside, 15 blocks placed and dug |
| walks | 33 | 18 |
| placed, cells that differ, scaffold left | 360 of 360, 0, 0 | 360 of 360, 0, 0 |

0 falls, 0 health lost in both.

### Still missing (Track B40)

- None of this has run on the Realm, and the rise it needs is off by default.
- A walk on a ring's own top is still not planned (decision 0169: a 1-wide top beside a deep drop).
- (Closed by Track B41, below: a ring whose wall has no plain block with a stand on both sides at the inside's floor,
  and a pit deeper than 6 or with sides the bot may not dig. A ring of glass had a doorway already: glass is a plain
  block.)

## The last ring and pit gaps (Track B41, decision [0171](decisions/0171-the-build-is-the-ground.md) addendum 4)

- **Any opening a walk takes is a ring's doorway** (plan.ts `doorways`). B40's doorway was a wall cell at the inside's
  floor, a plain block that does not fall, with level ground on both sides. A ring of sand, a tower with a floor of its
  own, a ring on a plinth and a ring on a slope had none and were built from 2 or 3 columns outside. Now the doorway's
  lowest cell is a cell of the wall beside a stand of the inside, level with it or a step up or down, with a floor under
  it; over it the cell above, and the one over that when the step into it or out of it needs the head room (3 cells).
  Outside, a stand beside it level or a step up or down; else a step of scaffold on the ground outside under the stand
  (placed first, dug last from outside). Its cells may be sand or gravel, and the sand or gravel over it, which would
  fall into the opening, waits with it and is placed after it, bottom up, from outside. Among doorways: built over
  already first, then the fewest blocks (a step counts 2), then the nearest. A ring that has none is built from columns
  outside as before, and the plan's log line says why (`no doorway into the ring round x y z (no cell of its wall that
  can wait open has a floor under it): built from columns outside`). A storey (an inside whose floor is a block of the
  build over a room under it) gets no such line: its way in is the way up (`climbWay`), not a doorway (Track RF16: a
  house's upper storey was logged so, then entered by its hatch).
- **A way up hangs on scaffold of its own, and its hatch may be glass** (plan.ts `climbWay`). B39's way needed a hatch
  of a block that drops itself and a wall running down beside its ladders to a reached stand. A storey with a glass
  floor had no hatch, and a room on pillars (nothing under its floor) had no wall: their upper cells were skipped. Now a
  hatch may be a block whose dig drops nothing of it (glass) or another item (stone, deepslate, glowstone, sea lantern,
  bookshelf, packed and blue ice); one more of its item is on the plan's bill. Where no wall runs down beside a ladder's
  cell, a scaffold block goes there first, bottom up from stands under the storey; the ladders hang on them and the
  blocks are dug top down after the hatch is placed again. B39's ways come first.
- **Out of a deeper pit, or one whose sides may not be dug** (runner.ts `climbPit`, sim.ts `pitColumn`). B40's stair
  cut up a pit's side dug at most 16 cells (a side 6 high); a pit 10 deep, a shaft 2 x 2, or a pit in sand (a dig under
  sand is refused) left the bot on its floor, every cell of the build skipped `walk: unreachable`. Now the stair digs up
  to 32 cells (a side 10 high), and the runner also looks for a column: two cells of the pit's floor side by side
  against its wall, a scaffold block a level by turns (the block beside the feet at their level, a step up onto it, the
  block it came from dug from there) until the rim is a step up. Never more than two blocks stand and none is left;
  the drops fall into the pit, so it uses a block a level. The column is taken when no stair is found or the stair
  digs more than twice the column's blocks (each placed and dug), and the bot carries enough (else it says so); it
  goes up to 16 deep (the last resort's column height). The bridge planner builds pillars in pits up to 16 deep.
  A pit under the build's own footprint (its floor within the footprint grown by 3, where the shut-in rule looks) is
  asked as a pit first: when the walk's stands lie higher than the pit, the stair or the column is tried before the
  shut-in rule's dig out, which only cut a niche into the pit's wall (Track RF16: in a pit 10 deep beside a wall the
  rule dug 2 blocks, `shut in ... digging 2 blocks to get out`, before the column took over). The column's own drops
  still fall to the pit's floor: a block a level is used up, as the column is priced. Measured on bds-build (e2e
  build-tall `pitnear`: a pit 6 x 3, 10 deep, the wall of 4 along its edge): before, `shut in ... digging 2 blocks to
  get out` and then the column of 9; after, the column of 9 alone, 4 of 4 placed in 22 s, no scaffold left.

### Measured (Track B41, offline)

As in "Measured (Track B39, offline)" (bot/test/unit/skills/build-b41.test.ts, `B41_MEASURE=1`), `buildColumnMax` 6,
rings 6 x 6 x 18 of stone bricks unless said, `buildRise` 64 for the rings.

| build | before (B40) | after |
| --- | --- | --- |
| ring of stone bricks | 1 column of 15 blocks; 10 walks of 36 blocks | the same |
| ring of glass | 1 column of 15 blocks (glass is a plain block) | the same |
| ring of sand | 3 columns of 43 blocks; 23 walks of 100 blocks; about 3 min | 2 columns of 27 blocks (the doorway's sand placed from outside) |
| ring with a floor 1 high inside | 3 columns of 43 blocks; about 3 min | 1 column of 14 blocks; about 2 min |
| ring on a plinth 2 high | 3 columns of 43 blocks; about 3 min | 1 column of 13 blocks; about 2 min |
| ring on a slope (a block up for each across, up to 10) | 2 columns of 22 blocks; 16 walks of 70 blocks | 1 column of 11 blocks; 12 walks of 24 blocks |
| two storeys 11 x 11, a glass floor between | 672 of 681 placed, 9 skipped (the roof's middle), no way up | 681 placed, 1 way up (a glass hatch, 5 ladders), 1 glass more |
| a room 11 x 11 on four corner pillars, its floor 5 up | 413 of 422 placed, 9 skipped (the roof's middle) | 422 placed, 1 way up (6 ladders on 5 scaffold blocks, dug) |
| B33's castle, `buildRise` 16 / 64 | 34 columns of 324 blocks / 33 of 313 | the same |

Every cell placed, none skipped, no scaffold left, every cell as planned at the end in each "after". The builder on the
floor of a pit (bot/test/unit/skills/build-b41.test.ts, FakeBot, walks by the reach proof), a wall of 4 on the ground
beside it to build, 64 dirt carried:

| pit | before (B40) | after |
| --- | --- | --- |
| 6 x 6, 3 deep | out by steps, 3 digs | the same |
| 6 x 6, 6 deep | out by steps, 12 digs | out on a column of 5 blocks (5 placed, 5 dug) |
| 6 x 6, 10 deep | 0 of 4 placed, stuck (`walk: unreachable`) | out on a column of 9 blocks; with 4 dirt carried, by steps of 24 digs |
| shaft 2 x 2, 10 deep | 0 of 4 placed, stuck | out on a column of 9 blocks |
| 6 x 6, 4 deep, sides of sand | 0 of 4 placed, stuck | out on a column of 3 blocks, no sand dug |
| 6 x 6, 8 deep, sides of sand | 0 of 4 placed, stuck | out on a column of 7 blocks, no sand dug |

### Measured (Track B41, bds-build)

`build-tall` (`BUILD_TALL_ONLY=glassring|sandring|pit|sandpit`, `buildRise` 64) on BDS 1.26.60, the same file on the
code before and after. The rings from the inventory with 128 dirt; the pits in a mound of stone, 6 x 6, the bot on the
floor, a wall of 4 stone bricks on the mound 7 off the pit, 64 dirt carried:

| | before (B40) | after |
| --- | --- | --- |
| ring of glass 6 x 6 x 18 | 52 s, 1 column of 15 blocks, 18 walks | the same |
| ring of sand 6 x 6 x 18 | 117 s (pillar 66 s), 3 columns of 43 blocks, 27 walks | 77 s (pillar 41 s), 2 columns of 27 blocks, 23 walks |
| pit 10 deep | 0 of 4 placed in 2 s (`walk: unreachable`) | 4 of 4 in 22 s: out on a column of 9 blocks, 9 dug |
| pit 8 deep, sides of sand | 0 of 4 placed in 2 s | 4 of 4 in 20 s: out on a column of 7 blocks, 7 dug, no sand dug |

Every ring cell placed, 0 cells that differ, 0 scaffold left, 0 falls, 0 health lost in each.

### Still missing (Track B41)

- None of this has run on the Realm, and the rise the rings need is off by default.
- A pit with no two floor cells side by side against a wall it may click (a pit 1 wide) is not climbed out of; the
  bridge planner keeps pillars out of pits deeper than 16. (A pit deeper than 16: Track B42 below.)
- A way up still needs a hatch cell that may be dug and placed again: a floor all of blocks with states (slabs,
  stairs) or of what may not be broken gets none.

## Deep pits and slab floors (Track B42, decision [0171](decisions/0171-the-build-is-the-ground.md) addendum 6)

- **Out of a pit of any depth** (sim.ts `pitColumn`, `PIT_DEEP`). B41's column out of a pit stopped at 16 deep (the
  last resort's column height); in a pit 40 deep every cell of the build was skipped `walk: unreachable` and the bot
  stood on its floor for good. The column now goes as deep as the world is high (PIT_DEEP 384, to bedrock), a block a
  level, each dug from the next one up, as before. It needs a block carried for each level (their drops fall to the
  pit's floor); with fewer it is not started and the log says so (`the 39 scaffold blocks up its wall are more than the
  20 carried`). There are no rest landings: never more than two blocks stand, and the fall guard's bucket is held from
  a column of 3 up, so a slip lands in water. The bridge planner keeps PIT_CLIMB (16) for its pillars.
- **A clear keeps its own way out as it digs down** (sim.ts `keptStair`, plan.ts the clear's plan, runner.ts
  `stairDig`). A `!build clear` of a shaft 3 x 3, 40 deep dug every cell and left the bot on the shaft's floor, with
  no walk out (the steps cut out of a pit climb 10 at most) and no blocks carried for a column. Now a clear whose box
  reaches STAIR_KEEP (6) levels or more under the ground beside it leaves one cell of its edge at each level, going
  round the edge a cell a level: a spiral stair of its own blocks, each step a step up from the one under it, the top one
  beside a stand on the ground outside the box. The rest of the box is dug top down as before (the walks go down the
  stair); then the bot climbs the stair and digs it from the bottom up, each step from the one over it and the top one
  from the ground, and ends beside the pit. A step is never a block that falls (sand, gravel, concrete powder, an
  anvil) or one with a liquid beside it; the turn of the ring (where it starts, which way it goes) is the first whose
  every step holds, the one whose top is nearest the bot first; with none (a side of sand the whole way down) no stair
  is kept and the pit's column gets the bot out. The stair's drops fall into the pit and are not walked to (the drops
  of the rest are picked up as the dig goes; Track B43: the floor is picked up before the climb and the end line counts
  what fell). A box with a side of 1 keeps none (the planner never stands in a shaft 1 wide). A clear in several
  sections (more than 4 096 cells) keeps one stair for the whole box (Track B43, below). A listed clear (a map art's
  pixels), a replace and a resumed clear with cells left keep none.
- **The stair is held while the clear runs, and the pickups never dig** (Track RF32: runner.ts `holdStair`, `stairAt`,
  `fillStep`; chat/commands-build.ts `holdStair`, `keptCells`; skills/collect `digWay`). On the Realm a pickup walk to a
  drop lying under a step (`no way without digging up to 12 natural blocks; planning with it`) dug the step, 2 runs of
  2, and the climb ended at the gap with the bot 18 down. Now every step still standing is held from the start of the
  run until it is dug in its turn: it is one of the build's kept cells, so no walk plans through it (the navigator's
  `noBreak`) and no direct dig takes it (the miner's and the farmer's break rules), whoever walks (the pickups, the
  keeper's and the chores' walks, a `!goto`). The steps are let go when the run ends (done, stopped or failed; a
  pause keeps them). The builder's own pickups never dig a way (`digWay` off for them): a drop no plain walk reaches is
  left where it lies and counted (`build: 2 drops left lying: no walk that digs nothing reaches them (5 in all)`,
  `stats.dropsLeft`). A step found gone on the way up all the same (dug by a player) is filled with a carried
  throwaway block from the step under it and climbed on (`build: the stair's step at x y z was gone: filled with dirt
  to climb on`), then dug in its turn; with no block carried the climb ends there with that line.
  Unit: bot/test/unit/skills/build-rf32.test.ts; e2e: build-deep's `deepdrops` (a shaft 3 x 3, 30 deep, drops made in
  the cells under steps at the bot's level as it digs, the steps watched the whole run).
- **A floor of bottom slabs is a floor the bot stands on** (sim.ts `halfFloor`, `canStand` with `half`, `eyeOf`,
  `inBody`). B9 took no stand on a half top: the eye would stand half a block lower than the plan's. A house whose
  ground floor was bottom slabs had no stand on that floor; its inside was placed from the steps of its own stair and
  from outside, and on bds-build the walks to those few stands timed out (`move timeout`, then `walk: blacklisted`):
  155 of its 432 cells were skipped, the walls over the doorway and most of the roof. Now a bottom
  slab (or a stair's low half) in the feet's own cell, the cell over it free and the one over that free where the head
  reaches (its lower 0.3: a top slab there leaves room), is a stand for placing and digging, with the eye half a block
  higher and the head in the cell two up (no block of the build goes there while the bot stands on it). It is the
  navigator's own node for such a place (its feet cell is the slab's), and the walks of the plan reach it as they cross
  the slab. A column's base still needs a full top (no jump climbs onto a block from half a block up), and the walk
  model is B9's.
- **A slab is never clicked on the half face of a slab of its kind** (states.ts `slabJoins`). A slab clicked on the top
  of a bottom slab of its own kind, or on the bottom of a top slab of its kind, makes that slab a double slab and the
  cell beside stays empty: a step of two bottom slabs, one over the other, had its upper slab's click land on the
  lower one. Such a face is no support of the click; a side or another block is clicked.
- **The end check reads a slab's half and a double slab's second slab** (states.ts `slabShort`, job.ts `readPart` and
  the re-reads, plan.ts `cellFill`). The end check counted a cell done by its block's name, and the single slab is what a
  double slab is placed as: a double slab's cell holding one slab (its second click cut off) and a slab on the wrong half
  were read done, and the plan left both as other blocks for good. Both are now gone to the end check (placed again):
  the double slab's cell is topped up with its second slab, the wrong half dug and placed again.

### Measured (Track B42, offline)

bot/test/unit/skills/build-b42.test.ts, FakeBot with walks by the reach proof, `buildColumnMax` 6, safeEdge 3:

| case | before (B41) | after |
| --- | --- | --- |
| the builder on the floor of a pit 6 x 6, 40 deep, a wall of 4 beside it to build, 64 dirt | 0 of 4 placed (`walk: unreachable`) | out on a column of 39 blocks (39 dug), 4 of 4 placed |
| the same in a shaft 2 x 2, 40 deep | 0 of 4 placed | out on a column of 39 blocks, 4 of 4 placed |
| the same with 20 dirt | 0 of 4 placed | no column, the log says the 39 blocks are more than the 20 carried |
| `!build clear` of a shaft 3 x 3, 40 deep, then the wall | 360 dug, the bot on the shaft's floor, the wall unreachable | 360 dug (the last 40 the stair, bottom up), the bot on the ground beside it, 4 of 4 placed |
| the same, a shaft 2 x 2 | 160 dug, the bot on the floor | 160 dug, the bot beside it, the wall built |
| the slab house (below) with the game's shapes (build-b35-measure) | 432 of 432 from stands, none on the slab floor; 31 walks, 1 that no walk makes (to the stair's step) | 432 of 432 from stands, 34 walks, all of them made (the same house on planks: 42 walks, all made) |

### Measured (Track B42, bds-build)

`build-deep` (`BUILD_DEEP=1`, `BUILD_DEEP_ONLY=deeppit|deepclear|slab|slabinstant`) on BDS 1.26.60, the same file on
the code before and after. The pits in a mound of stone, the wall of 4 stone bricks on the mound 7 off the pit. The
slab house 9 x 9 x 9: a floor of bottom oak slabs inside walls of stone bricks with a doorway, an upper floor of top
oak slabs with a hole over a stair of 4 oak stairs up to it, a roof of stone brick double slabs; from the inventory
(64 dirt for scaffold) and `instant` (`!build yes`, the bot op'd):

| case | before (B41) | after |
| --- | --- | --- |
| the bot on the floor of a pit 6 x 6, 40 deep | 0 of 4 placed in 7 s (`walk: unreachable`) | 4 of 4 in 76 s: out on a column of 39 blocks, 39 dug |
| `!build clear` of a shaft 3 x 3, 40 deep, then the wall | 359 dug in 1 087 s (an iron pickaxe, worn out after 250: the rest by hand), the bot on the shaft's floor; the wall 0 of 4 (`walk: unreachable`) | 360 dug in 308 s (a diamond pickaxe), the bot on the ground beside the shaft; the wall 4 of 4 in 2 s |
| the slab house from the inventory | 277 of 432 placed in 272 s, 155 skipped (81 double slabs, 68 stone bricks, 6 slabs), 91 walks | 432 of 432 in 138 s, 66 walks, no scaffold |
| the slab house `instant` | 432 in 15 commands, 4 s, every cell as planned | the same |

Every cell read back as planned (a slab's half and a stair's facing too), 0 scaffold left, 0 falls, 0 health lost and
0 deaths in each "after".

### Still missing (Track B42)

- Track B43 (below) closed the shaft 1 wide and the clear in several sections, and says the stair's blocks it cannot
  bring back.

### Shafts 1 wide, the stair's blocks, one stair for a large clear (Track B43, decision [0171](decisions/0171-the-build-is-the-ground.md) addendum 7)

- **Out of a shaft 1 wide** (sim.ts `shaftOut`, runner.ts `climbShaft`). The column of two cells needs a pit 2 wide,
  and the steps cut up a side stop at PIT_RISE: a bot on the floor of a shaft 1 x 1, 30 deep, skipped every cell
  (`walk: unreachable`). Now, when neither is found and every cell a walk from the feet gets round lies in the column
  over them, the shaft is climbed to its rim (the first level, two or more up, with a stand beside the shaft):
  - by a **pillar**: a throwaway block under the feet a level (the place skill's jump), the rim a step up from the last;
    when the shaft is open over every jump and the blocks carried cover its levels (`rim.y - 1 - floor.y`);
  - else by **ladders** on a wall that carries them from the floor to under the rim (a full block beside each cell, the
    rim on its top): carried, or crafted from the sticks carried when short (RunnerDeps `craft`, the crafter: a table
    carried or standing near). The body is pushed to the far side of its cell first (a ladder's plate and a body in
    the middle of the cell meet: the server refuses the click; PlaceOptions `box` lets the click into the body's own
    cell where the plate misses it), the ladders of the feet's and head's cells and up to LADDER_AHEAD (4) over the feet
    go up, the body climbs (the jump held) to the rung under the last, holds it sneaking, puts up the next, and at the
    top steps onto the rim over the wall. The fall guard's bucket is held from STEP_DROP levels.

  Neither is taken back: a body in a cell 1 wide stands only on the block under it, and a block or ladder dug under the
  body falls to the shaft's floor. They stay in the shaft (`build: in a shaft 1 wide at x y z (unreachable): pillaring up
  29 throwaway blocks to the rim at x y z; they stay in the shaft`), and the end line says them (`29 left in a shaft it
  climbed`). With neither enough blocks nor ladders the log says both counts and the cells are skipped as before.
- **The pit's floor before the climb, the stair's blocks said** (runner.ts `pickFloor`, `stairLost`). Each step of a
  clear's kept stair is dug from the one over it: its drop falls past the body to the pit's floor, out of the pickup's
  reach, and once the stair is gone no walk goes down to it. No way up out of a pit leaves it empty and brings every block
  back (whatever the body climbs on is dug from above, and falls). So before the first step is dug the floor is picked
  up (the drops of the last digs since a pickup: up to COLLECT_EVERY, within the box round the feet, 8 to 16 blocks),
  each step whose drop lands more than a block under its stand is counted, and the end line says them with the drops
  a pickup gave up on (RF32's count, only logged before): `; 30 stair blocks fell to the pit's floor, 2 drops left out
  of reach`.
- **One stair for a clear in several sections** (job.ts `clearParts`, `jobStair`; PlanOptions `stairOf`, `stairDig`;
  Plan `stairHold`). The stair is found for the whole box (keptStair) when the first section is planned; each section
  leaves the steps in its layers and holds every step still standing (RF32's hold), and the last section (the lowest)
  digs the whole stair from the bottom up after its own cells, its plan's area the whole clear's (it reads every step
  and the stand outside). A sweep, a cleanup of scaffold, a redo and a resumed clear with cells left keep none.

Unit: bot/test/unit/skills/build-b43.test.ts (shaftOut's rim, levels and ladder wall, and where it finds none; the
builder out of a shaft 1 x 1, 30 deep, on a pillar of 29, on 30 carried ladders and on ladders crafted from 70 sticks,
and the line when it has neither; a shaft 3 x 3, 40 deep: the 320 drops of the main dig picked up before the climb and
the 40 stair blocks counted; the same clear in 4 sections of 10 layers: every cell dug, the stair dug last, every step
held from the first section, the bot on the ground). e2e: build-deep's `shaft1`, `shaftladder` and `stairdrops`.

### Measured (Track B43, bds-build)

build-deep (BDS_E2E=1 BUILD_DEEP=1, BUILD_DEEP_SHAFT 30), before (0631c822) and after:

| Case | Before | After |
|---|---|---|
| `shaft1`: the bot on the floor of a shaft 1 x 1, 30 deep, 64 dirt carried, a wall of 4 on the ground 7 off | 0 of 4 placed in 6 s (`no walk gets to a stand in reach`), the bot on the floor | 4 of 4 in 18 s, a pillar of 29 left in the shaft, said in the end line |
| `shaftladder`: the same with 40 ladders and no throwaway blocks | 0 of 4 in 6 s, the bot on the floor | 4 of 4 in 25 s, 30 ladders up the north wall (placed into the body's own cell, 3 to 4 ticks each), said |
| `stairdrops`: `!build clear` of a shaft 3 x 3, 30 deep | 269 of 269 dug in 227 s, 31 cobblestone short, 7 lying on the floor, nothing said | 270 of 270 in 231 s, 28 short, `30 stair blocks fell to the pit's floor, 1 drop left out of reach` in the end line |

The floor's pickup before the climb brought back 3 more blocks than before; the rest are the stair's own (a block a
level) and lie on the floor.

### Out of a pit by rising, cells tried again once out, a climb's leftovers (Track RF34)

- **A way out of a pit rises** (sim.ts `pitWayOut`, `pitRim`, digWayOut `rise`). The steps cut out of a pit end on
  its rim: the lowest level a stand beside the pit has an open column over it, and every dig of the way is a level up
  from the one before. A way at the floor's level is no way out: in a shaft 1 x 1, 30 deep, with a cave 6 off at its
  floor (shut in), the steps were found as a tunnel 2 high into the cave (any natural cell over the pit's top counted
  as out), the walks from the cave found nothing, five more rounds and six dig-outs followed, 55 natural blocks dug and
  the wall 1 of 4. Now the steps that do not rise are not found, and in a pit 2 x 2 or narrower the column or the
  shaft's climb (pillar, ladders) is taken before steps; in a shaft the climb is taken first whenever its blocks or
  ladders are at hand.
- **Cells given up on in a pit are tried again once out** (runner.ts `notePitFail`, `pitRetry`; RunnerDeps
  `forgetWalks`). A cell that waits or is skipped for a walk while the body stands in a pit (`walk: blacklisted`,
  `unreachable`, `no walk gets to a stand in reach`, `cut off ...`) is noted; once the body is out of the pit on the
  ground, the noted cells are opened again once, and the navigator's blacklist round the build is cleared first (a
  stand blacklisted from inside the pit stays blacklisted for 5 minutes, so the walks to it were refused at once):
  `build: out of the pit at x y z: 3 cells given up on for a walk from inside it tried again (the walks' blacklist round
  the build cleared)`.
- **What a climb left is dug at the end, or said** (runner.ts `digClimbLeft`). Scaffold a climb out left standing
  (`left for the end`) was dug only by a job's end; a plain run (a small build, no job) left it. Now the run's end walks
  to a stand for each (no dig or place on the way) and digs it, top down; one no walk gets to stays and is said in the
  log and the end line (`2 scaffold blocks left where a climb put them`).
- **The ladder climb's top** (runner.ts `ladderShaft`, RIM_IN). Off the top rung the jump is held only until the feet
  are over the rim's level, then the body sneaks, and the push stops RIM_IN (0.4) into the rim's cell: the jump and push
  held until the body stood on the rim carried it 7.5 blocks past it in hops, and it walked back.
- **The ladder climb's move corrections** (Track RF35, skills/place/place.ts `predictCells`). While a placement click
  waits for its answer the movement model sees the clicked cell as a full block; that view dropped the ladders' and
  vines' climbing, so on every ladder put up ahead the body fell in the model for 2 or 3 ticks (no climb clamp, no sneak
  hold) while the server held it: 16 corrections of 0.23 to 0.93 up a shaft of 30 on BDS (10 to 18 on a Realm). The
  view keeps the climbing now: 0 corrections on the same climb (e2e build-deep `shaftladder`).
- **No pickup into the clear's pit**: once a clear's stair is dug its pit is marked out of every walk for the pickups
  (dev/wood.md "Collect": no fall into a pit).

Unit: bot/test/unit/rf34.test.ts (pitWayOut in the shaft with the cave and in a pit 3 deep; the builder out of the
shaft with the cave on a pillar, nothing of the cave side dug; two cells skipped in the shaft placed once out; the
blacklist's `forgetIn`; a climb's leftovers dug at a plain run's end and the ones no walk reaches said; noWayBack,
OffWalks and collectItems by a pit 7 deep; the ladders' top with no overshoot; the owed line's grammar);
bot/test/unit/skills/mending-kit.test.ts (Mending already is done). e2e: build-deep's `shaftcave` and `pitpick`.

### Never shut in by its own digging, nothing left by a stop (Track RF56)

- **Out of its own pit before it leaves the work** (runner.ts `outOfOwnPit`). A section's end, a stop and every fetch
  round first check where the body stands: in a pit (a pocket a walk gets round in) that holds a cell the plan dug, the
  bot climbs out by the pit's own ways before anything else: a column of scaffold against its wall when the blocks are
  carried (nothing of the ground dug, the column taken down again), else steps cut up its side or a shaft's climb. The
  walks that come after (home, a fetch, the next section) start on the ground. One that finds no way out says it in the
  end line (`I stand in a pit I dug at x y z with no way out (at the section's end)`). Before, a moved house's dig out
  ended with the bot on its floor, 5 under the ground inside the base's protected area, where a walk neither digs nor
  builds up: the site work's fetch, every chest it read, `!home go` and the rounds after all ended `unreachable`, with
  17 cobblestone carried.
- **A stop leaves no block** (runner.ts `bookScaffold`). A scaffold block whose place was in flight when `!build stop`
  came is counted as scaffold when it lands, so the stop's cleanup takes it down with the others. Before, a pillar's
  cobblestone that landed 0.1 s after the stop stayed in the world.
- **`!home go` says why it cannot walk home**, in the words `!goto` uses: `home: unreachable (no digging in the base
  (protectRadius))`, the game chat's end line `home: unreachable (no digging in the base)`.

## Instant builds

Track B33, decision [0157](decisions/0157-operator-mode.md) addendum "instant builds". On a world where the bot is op'd, `!build design <name> instant`, `!build preset <name> [x y z] [rotation] instant`
and `!build file <name> [x y z] [rotation] instant` build the same cells at once with the game's `/fill`, `/setblock`
and `/clone`: a preview first (what it sets, in how many commands, what it replaces), `!build yes` runs it, the box is
saved first and `!undo` puts it back, every cell is read back after. They are the owner's (a member's `!build ...
instant` is refused like `!fill`), and the queue takes them only with `yes` at the end. The guide is
[operator.md](operator.md) "Instant builds"; how the commands are planned, and what the game does with them, is
[dev/operator.md](dev/operator.md) "Instant builds".

The cells are the builder's: a design's dug cells are air, its site work and structure as `!build design` builds them
(a cell of the site work holding a block someone built is left, as the builder leaves it), a preset's cells as
`!build preset` places them, a file's blocks as `!build file` reads them (`skip unknown` is the survival build's only).
A map art (`!build file <name> map [x z | x y z] instant`, Track BD2) is described below. What the survival build refuses (a block nothing holds, a block no item places) is refused
here too and named in the preview's `careful:` line. A version built over another (decision 0170 addendum) replaces the
other's blocks, as `!build design` does.

How long: the commands are few (a house 20 to 70, a castle of 1 700 to 3 600 blocks under 200, by box, copy and
overpaint), and the rate sets the time: under `buildInstantRate` commands a build goes at once, more wait for the
minute. A castle `!design` drew (1 695 blocks) went in 28 s at 240 a minute and takes about 3 minutes at the default
60; the survival builder estimated 30 minutes for it. A build more than 64 across goes in parts of whole columns
(Track B36), up to 512 x 384 x 512: the bot walks to each part the server does not reach, saves each into one `!undo`,
and `!build resume` goes on with one that stopped half way (the instant build's when it stopped after the survival
build did; [operator.md](operator.md) "Instant builds").

**A map art built instantly.** `!build file <name> map [x z | x y z] [skip unknown] instant` finds the map square the
same way the survival build does: the square that holds x z, or the bot's feet. It does not follow the ground column
by column. It lays the whole art flat at one level, one block above the most common ground height under it, so most
of it lies on the ground. A y given sets that level instead. Anything standing above the art in its columns is dug
in the same build: a hill's top, a tree, an overhang, and the plant on top of them. Water and lava stay. Ground lower
than the level is left as it is, with the art floating over it, which the map never shows. When the file has no noob
line, the bot adds one row north of the first map row, made of the first row's top blocks at their height, so the
top row shades flat like the rest. Dirt pixels are built as coarse dirt (see "Pixels by map colour"). The art, the
noob line and the clearing are one build, with one `!undo`. The preview names the map square, the level and how it
was chosen, how many blocks are cleared, how many columns float, and whether a noob line was added:
`build: map square -64 -64 to 63 63; level 71, one over the most common ground (70: 15621 of 16384 columns); noob
line added at z -65; 1802 blocks over it cleared (601 columns); 182 columns float over lower ground`. A resume of it plans again at the same level. `valley`
is the survival build's only.

**Plants and blocks held by another block hold on the first pass** (Track BD2). A flower, a petal, leaf litter, a
crop, a bush, roots and other blocks that rest on the block under them are set after the plain blocks round them,
even when a design names them without states. Every cell is read back after the build. A cell read back wrong is set
once more by itself before the end line, unless it is half of a door or bed or there are more than 512 such cells.
The end line counts these cells (`read back: every cell as planned (16 cells set a second time)`). A cell still wrong
after that is named, as before.

| Setting | Default | What it does |
|---|---|---|
| `buildInstantRate` | 60 | Commands a minute an instant build sends at most (10 to 240). A build of fewer commands goes at once, about 0.15 s a command; one of more waits for room each minute. BDS took 240 a minute (every answer under 0.11 s); a Realm is not measured, so the default is the one every operator command uses. |
| `buildInstantInFlight` | 1 | Commands an instant build sends before the first is answered (1 to 32). 1 is one at a time at `buildInstantRate`; more sets the pace itself (the minute's limit no longer applies): BDS built the 5 821 commands of a large castle in 7.7 min one at a time without the gap, 58 s with 8 and 14 s with 32 in flight, every block as one at a time builds it. Off until a Realm run measures it. |

## Creative mode

Track B33. The bot knows its game mode from the server (`start_game`, then `set_player_game_type`; World `self.gameMode`) and
never changes it. In creative:

- **A build takes its blocks from the creative inventory.** `!build ...` (any kind, with or without `fetch`) takes what
  the plan lacks from the creative menu the server sent at the join (`creative_content`), a stack a request (an item
  stack request: `craft_creative` with the menu entry, then the stack out of `creative_output` into a free slot,
  `skills/build/creative.ts`); no materials refusal, no fetch, gather, home chest, shulker box or upkeep. A build that
  does not fit the inventory runs as a job whose rounds are takes where the bot stands (`build: ... round N: from the
  creative inventory: 64 oak_planks, ...` in the log). A block the menu does not hold (a block only commands place)
  stops the build with what it is out of, as a survival build stops.
- **Nothing automatic takes the body** but the walk home: no flee, defence, night shelter, guard fight, eating,
  mending or chore ([processes.md](processes.md) "Chores and the queue"); nothing hurts, tires or wears a creative
  player. The commands work as before.

Back in survival everything is as before: the materials are counted, fetched and gathered again, and the chores run
by their own rules. An instant build does not need creative (only op), and creative does not need op.

## Formats

Folders, first hit wins: `values.builds` (tests), env `BEDROCKBOT_BUILDS`, **`builds/` next to the
config file** (`%LOCALAPPDATA%\bedrockbot\builds` on Windows, `~/.bedrockbot/builds` on the Mac; not
with `--no-config`), then `worlds/` in the working directory, then the presets (`bot/data/presets/`), and last the
**built-in files** that ship with the bot (`bot/data/builds/`, `BUILTIN_BUILDS_DIR`). The built-in folder is found
from the module's own place, not the working directory, so every checkout and the deploy have it; being last, a file
of yours with the same name wins (the built-in one is still read by its full name, `razkom.schem`). `!build file hut` looks for
`hut.mcstructure`, `hut.json`, `hut.schem`, `hut.schematic`, `hut.litematic`, `hut.nbt` in that order
in each folder (`!build file hut.litematic` reads that one file); names are letters, digits, `_ - .` (no
paths). The log line `build: !build ready (structure folders: ...)` lists them, `!build files` lists
the files (a name an earlier file answers is listed with its extension: `hut.nbt`; a built-in file is marked
`razkom (built in, schem, 128x1x128, 16384 blocks, 397 B)`). The built-in files today: `razkom`, a one-map flat map art
(128 x 1 x 128, red and black concrete), built with `!build file razkom map [x z]` or placed at once with
`!build file razkom x y z instant`. On a held map it shows as in [this picture](images/razkom-map.jpg).

**Size**: a file with more than 262 144 blocks (`MAX_BUILD_CELLS`; 4096 before Track B3) is refused
with its size (`castle: 300000 blocks in 100x30x100 is too big (at most 262144)`); air and structure
void are not blocks. One over 4096 blocks is built in sections ("Large builds (Track B3)"). Before that,
a Java file over 16 MB, over 64 MB unpacked or over 4 Mi cells is not read at all. Track B7: a `.litematic` region may
be up to 16 Mi cells and 16 MiB unpacked (a sparse box such as a map art; "Map art"), and a file of more than 524 288
blocks is refused before any block is kept.

**`.mcstructure`** (Bedrock structure blocks, `/structure save`, export from the game): uncompressed
little-endian NBT `{ format_version, size: [x, y, z], structure: { block_indices: [[...], [...]],
palette: { default: { block_palette: [{ name, states, version }] } } } }`. Cell (x, y, z) is index
`(x * sy + y) * sz + z` (x outermost, z innermost) of `block_indices[0]`; `-1` is structure void.
Air and structure void are not placed. The waterlogging layer, entities and block entity data (chest
contents, signs) are ignored. Verified against BDS: the truth pack's `probe.mcstructure` placed by
the server (`truth:place`) and the reader agree on every cell (build-shapes e2e).

**JSON layers** (written by hand):

```json
{ "name": "hut",
  "layers": [ ["#####", "#...#", "#####"],
              ["#####", "#...#", "#####"],
              ["ppppp", "ppppp", "ppppp"] ],
  "legend": { "#": "cobblestone", "p": "oak_planks" } }
```

`layers[0]` is the bottom; each layer is a list of rows (z = 0, 1, ...), each row one character per
column (x = 0, 1, ...). `.` and space are "no block" (nothing placed, nothing required). A legend
value is a block name or `{ "name": "oak_log", "states": { ... } }`.

### Java files (Track B2)

All four are gzipped (a plain file is read too) big-endian NBT, read with Node's own zlib and the NBT
reader the protocol stack already has (no new dependency). Each was written from the format's published
description; the fixtures are hand-built byte by byte where the layout is subtle (the varints, the packed
longs) and the rest round-trip through a writer of each format in the same module, used only by the tests.
No file from the wild was read (none was downloaded): files from other tools are not proven.

| Format | Reads | Does not read |
|---|---|---|
| Sponge `.schem` v1, v2, v3 (WorldEdit 7, FAWE, Amulet, most tools since 1.13) | `Width`, `Height`, `Length` (unsigned shorts), the `Palette` of block state strings and the block data, one unsigned LEB128 varint a cell (v1 and v2 at the root `Schematic`, v3 in `Schematic.Blocks.Palette` / `Data`); cell index `(y * Length + z) * Width + x` | block entities (chest contents, sign text), entities, biomes, `Offset` (the min corner goes where the command says) |
| MCEdit `.schematic` (MCEdit, Schematica, WorldEdit 6; before 1.13) | `Blocks` (the id's low 8 bits), `AddBlocks` (the high 4 bits, two cells a byte, the even cell in the high nibble), `Data` (the data value), `SchematicaMapping` (names for the ids); `Materials` must be `Alpha` (Java); the same index as Sponge. Each id and data value goes through the table of Java 1.12 ids (`legacy` in java-blocks.json: ids 0 to 255 but 36, 253 and 254, with their data values: wood kinds, colours, slab halves, stairs, logs' axes, torches, doors, beds, levels and ages) to a Java block state, then through the one mapping | `Materials` `Pocket` (refused with its reason), ids past 255 without a mapping, tile entities, entities |
| Litematica `.litematic` | every region of `Regions` (`Position`, `Size`, `BlockStatePalette`, `BlockStates`), placed relative to the lowest corner of them all; a negative size on any axis (the region runs from `Position` back to `Position + Size + 1`); each cell a palette index of max(2, bits of palette size - 1) bits packed from the low bit up across the longs (an index may span two longs); cell index `(y * sizeZ + z) * sizeX + x`; overlapping regions: the later one wins | tile entities, entities, pending ticks, the metadata (only the regions are read) |
| Vanilla `.nbt` (a Java structure block, data packs) | `size`, `palette` (or the first of `palettes`), `blocks` with `state` and `pos`; an unlisted cell is a structure void (left as it is) | block `nbt`, entities, the other palettes |

**Java blocks to Bedrock** (`formats/java.ts`, all rules in `formats/java-blocks.json`): one mapping for all
four formats, checked against the game's block palette of the bot's version (`bot/data/block-palette/`). In
order:

1. A namespace other than `minecraft:` is a mod's block: unknown (`not a Bedrock block`). Air, cave air, void
   air and structure void are no block. Java-only blocks (`test_block`, `test_instance_block`) are unknown with
   their reason.
2. A Java state that picks another Bedrock block (`byState`): `redstone_lamp[lit=true]` -> `lit_redstone_lamp`,
   unlit redstone torches, powered repeaters and comparators, the inverted daylight detector, the sticky
   piston head, cave vines with berries, `light[level=N]` -> `light_block_N`. A lit furnace, smoker or blast
   furnace is built unlit (the lit block has no item).
3. The renames (`rename`: `grass_block` stays, `short_grass`, `bricks` -> `brick_block`, `cobblestone_stairs`
   -> `stone_stairs`, `stone_stairs` -> `normal_stone_stairs`, `stone_slab` -> `normal_stone_slab`, `terracotta`
   -> `hardened_clay`, `light_gray_glazed_terracotta` -> `silver_glazed_terracotta`, `oak_door` ->
   `wooden_door`, `oak_trapdoor` -> `trapdoor`, `oak_fence_gate` -> `fence_gate`, `dirt_path` -> `grass_path`,
   wall torches -> the torch kinds, wall heads and skulls, the cauldrons, ... about 75), then the patterns
   (`*_sign` -> `*_standing_sign`, `*_wall_banner`, `*_bed` -> `bed`, `potted_*` -> `flower_pot`). Most ids
   are the same in both games (`oak_planks`, `white_wool`, `stone_bricks`, `smooth_stone`, ...): they are
   taken as they are when the palette has them.
4. A double slab (`type=double`) is the Bedrock double slab of that kind (`oak_double_slab`,
   `normal_stone_double_slab`, `double_cut_copper_slab`); the bill counts two slabs for it.
5. The states, by rules per Java family (`states`, the first rule whose Bedrock state the block has wins for
   each Java property; values are checked against the palette and a value it does not list is dropped):
   `axis` -> `pillar_axis`; stairs `facing` / `half` -> `weirdo_direction` (east 0, west 1, south 2, north 3) /
   `upside_down_bit` (`shape` is the game's to work out); slabs `type` -> `minecraft:vertical_half`; doors,
   trapdoors, fence gates, beds (`direction`, south 0, west 1, north 2, east 3; `open_bit`, `upside_down_bit`,
   `head_piece_bit`, `upper_block_bit`); wall and fence connections; torches (`torch_facing_direction`, the
   opposite of Java's `facing`); vines (`vine_direction_bits`); `facing` to `minecraft:cardinal_direction`,
   `facing_direction` (down 0, up 1, north 2, south 3, west 4, east 5), `minecraft:block_face`,
   `minecraft:facing_direction` or `direction`, whichever the block has; `rotation` -> `ground_sign_direction`;
   crop ages, snow layers, candles, sea pickles, cake bites, composter and respawn anchor levels, `lit`,
   `powered`, `open`, `hanging`, `attached`, `persistent` leaves, `half` of tall plants. `waterlogged` and
   Java-only properties are dropped.

Coverage: the guard test maps 1074 Java ids (the vanilla block ids of Java 1.21, written from the game's
list, not read from a Java registry) and every one gives a block the 1.26.60 palette knows; every rename,
pattern and byState target is a palette block; every legacy id the table has maps. The states are checked
on samples (logs, stairs, slabs, doors, beds, torches, walls, fences, vines, crops, leaves) and on every rule's
values against the palette; the placed states are Track B1's: the runner gives each block the mapped states
with the click that makes them and verifies them ("Block states"), and refuses the families no click gives.

**Unknown blocks**: a block that maps to nothing is counted by its Java state and reason (`create:gearbox
x 4 (not a Bedrock block)`; an MCEdit id the table does not know: `id 300 x 1 (not a vanilla block id)`, or
by its SchematicaMapping name). Choice: **refused by default**, `skip unknown` builds without them. A
missing block may carry a floor, close a wall or hold up a roof; building around it silently would leave a
hole the owner did not ask for. The refusal names as many as fit one reply, then `, K more kinds` (`house:
4 blocks have no Bedrock block: create:gearbox x 4 (not a Bedrock block) (add skip unknown to build without
them; !build materials lists them)`); `!build materials file <name>` lists them one a line after
the bill (at most 8 lines, then `N more kinds`); with `skip unknown` the label says `, 4 unknown skipped`
and those cells are left as they are.

**Rotation**: 90 / 180 / 270 turn the structure clockwise seen from above (east -> south); the min
corner of the turned structure is the anchor. The block states turn with it, once, for every format:
`rotateStates` (states.ts) in `placeStructure`; the readers, the Java ones too, hand over the file's
states unturned (Track B2's own turner, `formats/rotate.ts`, was folded into it when the tracks met, so no
state is turned twice). It turns every cardinal and facing state (`minecraft:cardinal_direction`,
`minecraft:facing_direction`, `minecraft:block_face`, `facing_direction`), `weirdo_direction`,
`direction` (a trapdoor's in its own order), `pillar_axis` and `portal_axis` (x and z swap),
`lever_direction`, `torch_facing_direction`, `ground_sign_direction` (+4 per quarter), `rail_direction`,
vine bits, a crafter's `orientation` and the keyed connection states (fences, walls, dust); vertical
directions and a stair's corner stay. The runner gives the block those states: see "Block states".

## Block states (Track B1, decision [0124](decisions/0124-block-states.md))

A structure file names every block's states. The builder gives each block its states with the click a
player makes: which face of which neighbour, the point on that face, the view sent with the click, where
the eye is, and clicks on the placed block afterwards. Every rule here was measured on BDS 1.26.60.6
(`build-measure` e2e: raw clicks with a chosen face, point and view on a flat world) and holds for any
world; Bedrock differs from Java in several (a piston faces the way the player looks, a door's facing is
a quarter turn from the view, the click point never chooses a door's hinge). The code is
`skills/build/states.ts`.

### What the server reads from a click

- **The face** (the side of the neighbour clicked): every attached block (torches, ladders, buttons,
  levers on a wall, wall signs, frames, heads on a wall, end rods, lightning rods, amethyst buds), a
  pillar's axis (the face's axis), a lantern's `hanging`, a slab's or stair's half (the bottom face of
  the block above gives the top half).
- **The point on a side face**: over the middle (y 0.75) gives the top half of a slab, a stair or a
  trapdoor, under it (0.25) the bottom half. The point on a top or bottom face changes nothing.
- **The view's cardinal**, quadrants split at 45 degrees (measured at 40 and 50): stairs, doors,
  trapdoors, gates, beds, every block that faces the player, repeaters, comparators, the axis of a lever
  on a floor or a ceiling, hanging signs, standing bells and grindstones, the level facing of six-way
  blocks.
- **The view's yaw to 22.5 degrees**: a standing sign's `ground_sign_direction` is the yaw plus 180 over
  22.5, rounded, modulo 16 (view 11 -> 8, 12 -> 9, 34 -> 10, -90 -> 4).
- **Where the eye is** (six-way blocks): facing up or down only when the eye is within 2 blocks of the
  cell's centre on both axes (1.0 counts, 2.0 does not); then more than 2 over the cell's bottom
  (measured 2.62; 1.62 is level) gives up, under the cell's bottom (-0.38) down; otherwise the view's
  cardinal. The planner keeps the eye 0.3 off both limits.
- **The neighbours** at the click: a door's hinge (below).

The server does not check that the view meets the clicked face. The builder looks at the click point
when that look already lies in the needed quadrant with 12 degrees to spare (a standing sign: within 5
degrees of its yaw), else it sends the needed direction's centre (a turned view) from wherever it
stands. The planner's stand choice counts a turned view as 2.5 blocks more walking, so natural views win
when a stand gives one at little cost.

### Families

| Family | States | The click | Verified |
|---|---|---|---|
| stairs | `weirdo_direction`, `upside_down_bit` | the view: east 0, west 1, south 2, north 3; upside down as a top slab | both at once; the corner shape has no state |
| slabs | `minecraft:vertical_half` | bottom: the top face below or a side low; top: the bottom face above or a side high | at once |
| double slabs | the name | a bottom slab, then a click on its own top face (point 0.5, 0.5, 0.5) with the same slab; a side clicked high or the block above clicked from below merge too; another kind of slab does not | the double's name |
| pillars (logs, basalt, ...) | `pillar_axis` | a face on the axis | at once |
| facing the player: furnaces, smokers, chests, pumpkins, glazed terracotta, looms, beehives, decorated pots, chiseled bookshelves, lecterns, shelves, petals | `minecraft:cardinal_direction`, `direction` or `facing_direction` | the view's opposite (placed looking south it faces north); a campfire faces the view, an anvil a quarter turn anticlockwise of it (looking south: east) | at once |
| doors | `minecraft:cardinal_direction`, `upper_block_bit`, `door_hinge_bit`, `open_bit` | the top face of the floor, the view a quarter turn anticlockwise of the facing (facing west: looking south); the upper half comes with it; open: one tap after | both halves at once (the hinge on the upper half), open after the tap (not iron) |
| trapdoors | `direction` (the view west 0, east 1, north 2, south 3), `upside_down_bit`, `open_bit` | the view; the half as a slab; open: a tap | at once, open after the tap (not iron) |
| fence gates | `minecraft:cardinal_direction`, `open_bit` | the view's opposite; open: a tap looking the way the gate faces (a tap looking back at it, as when it was placed, turns it round) | at once, open after the tap |
| beds | `direction`, `head_piece_bit` | the top face under the foot, the view the way the head goes (`direction` = the view: south 0, west 1, north 2, east 3); the head cell needs a floor too (rejected without) | foot and head at once |
| tall plants (sunflower, lilac, rose bush, peony, tall grass, large fern) | `upper_block_bit` | the top face of soil | both cells |
| torches (every kind) | `torch_facing_direction` | `top`: the top face; a side: the face of the block it hangs on (`west` = its support is to the west) | at once |
| lanterns (every kind) | `hanging` | the bottom face of the block above, else the top face below | at once |
| ladders, buttons, wall signs, frames, heads on a wall | `facing_direction` | the face clicked (a floor head's rotation is block entity data: not verified) | at once |
| end rods, lightning rods | `facing_direction` | the face clicked; an end rod on a side points back (`facing_direction` the opposite side); Track B14: an end rod stays without its holder, so a scaffold block serves | at once |
| Track B14: water, bubble columns | `liquid_depth` 0 | a water bucket on a face of a full block that takes no water; placed last ("Every block of a file") | the source in the world, a bubble column by its name |
| Track B14: string | none | `trip_wire` from `string`, any face | its name |
| Track B14: vines | `vine_direction_bits` (one side) | the side face of the block on that side | at once |
| Track B14: dead coral fans | `coral_direction` on a wall | the top of a full block; on a wall the face (west 0, east 1, north 2, south 3) | at once |
| Track B14: candle cakes | the name | a cake, then one click on it with the candle of its colour | the name |
| Track B14: banners | `facing_direction` on a wall, `ground_sign_direction` on a floor | as a wall sign and a standing sign; the item `banner` with the colour as metadata | at once (the colour and the pattern are block entity data) |
| amethyst buds and clusters | `minecraft:block_face` | the face clicked | at once |
| levers | `lever_direction`, `open_bit` | a side: the face clicked; a floor or a ceiling: the face and the view's axis (`up_north_south` looking north or south); on: a tap | at once, on after the tap |
| tripwire hooks | `direction` | the side face | at once |
| bells, grindstones | `attachment`, `direction` | standing: the top face, the view's opposite; hanging: the bottom face above, the view's opposite; on a side: that face | at once |
| hanging signs | `hanging`, `facing_direction` | hanging: the bottom face above, the view's opposite; on a wall: a side face across its facing | at once (`ground_sign_direction` counts only on a chain: a click leaves it 0, a structure turned by the game turns it; not verified) |
| standing signs | `ground_sign_direction` | the top face, the yaw | at once |
| repeaters | `minecraft:cardinal_direction`, `repeater_delay` | the top face, the view's opposite; each tap adds one to the delay (four come back to 0) | the facing at once, the delay after the taps |
| comparators | `minecraft:cardinal_direction`, `output_subtract_bit` | as a repeater; one tap for subtract | the facing at once, the mode after the tap |
| pistons, sticky pistons | `facing_direction` | the view's cardinal (it points the way the player looks); up with the eye over the cell, down with it under | at once |
| observers | `minecraft:facing_direction` | the view's cardinal; up with the eye under the cell, down with it over (it looks where the player looks) | at once |
| dispensers, droppers, barrels | `facing_direction` | the view's opposite; up with the eye over the cell, down with it under | at once |
| crafters | `orientation` | `<d>_up` on the level (d the view's opposite); `up_<d>` with the eye over, `down_<d>` under | at once |
| hoppers | `facing_direction` | down: the top or bottom face; a side: the face of the block it points at | at once |
| candles, sea pickles, snow layers | `candles`, `cluster_count`, `height` | the top face, then one more click on the block itself with the same item per candle, pickle or layer | the count after the clicks |
| rails, dust, carpets, plates, flower pots, cakes | `rail_direction` (rails) | the top face below | at the end (below) |
| fences, walls, panes, bars | the connections | any face | at the end |

States no click chooses: a rail's shape (it follows the rails next to it; a lone rail is north-south
with every view, measured), the connections of fences, walls, panes and dust, a stair's corner shape,
power and signal states, age and growth, contents and fill levels, and every block entity: sign text, a
bed's colour, a banner's pattern, a floor head's rotation, a container's items. A container is placed
empty, a sign blank, a bed in the colour of the bed item the bot holds. These states are not verified.

### Order and stands

- **Supports first.** A cell is placed only from the faces its states allow; one whose allowed support
  is a cell the build fills later (a lantern under a ceiling, a torch on a wall of the next layer) waits
  for it, into later layers if needed. A missing allowed support gets a scaffold chain that ends there,
  except for blocks that hang on their support (attached blocks, standing signs): a scaffold would take
  them down with it, so those are skipped (`torch: nothing to hang it on`).
- **Two-cell blocks**: the planner blocks both cells, the stand is never in either, the second cell must
  be free (`door: its second cell is taken`), a bed's head cell needs a floor.
- **Doors** after every other block but the power sources: their hinge is read from the neighbours at
  the click, which are all there then.
- **Power sources** last (below).
- **Six-way blocks facing up or down** need a stand over or under the cell (a scaffold column for up
  when no stand is high enough).

### Doors' hinges

Measured: the hinge is chosen at the click and kept when the neighbours change afterwards (a wall dug
after the door leaves it). With the view V, `next` is the cell a quarter turn anticlockwise of V and
`next2` the one clockwise (both levels). A door in `next` gives 1 (the pair), a door in `next2` gives 0,
else 1 when `next2` holds more full solid blocks (lower and upper level) than `next`; glass, leaves and
other doors do not count, cobblestone does. The click point does not matter. The planner predicts the
hinge; when the build's own neighbours give the other one, it places scaffold blocks (lower, then upper
level) on the side that gives the right one, places the door and digs them right after. Where no
scaffold can go (a cell of the build, a liquid) the door gets what its neighbours give and the plan
says so.

### Verification and retries

- Right after the click: the block's name and the states the click chooses, and its other cells (a
  door's upper half with the hinge, a bed's head, a plant's top). A wrong one is dug (its drop picked
  up) and placed again by the next attempt; what the third attempt places is kept and reported. When
  the item is out after such a dig, a wider pickup (8 blocks, 10 s) runs before the build stops as
  out of it (a drop that fell out of the first pickup's reach).
- Then the merges (more candles, a double slab) and the taps (a repeater's delay, open), then the end
  states.
- After the last step: every placed block's end states again (a later neighbour may change them) and
  the states that follow the neighbours (connections, rail shapes). A rail with another shape is dug and
  placed once more (its neighbours are all there now); the rest is reported.
- The end line: `build file hut at 10 -60 3 (90): done, 52 / 52 placed, 0 skipped in 141 s (22
  blocks/min); 1 with other states: rail 12 -60 5 (rail_direction=1 not 0)`.

### Ordered redstone (the choice)

Power sources (redstone torches, redstone blocks, daylight detectors, observers, sculk sensors, a lever
the build wants on) are placed after everything else; a lever is placed off and switched on by its
last tap. TNT in a build that has a power source is refused. Why: a part placed next to a live source
switches while the build goes on (a piston extends into a cell the build fills next, an observer pulses
into its neighbours, dust lights a repeater, which changes its name); built in that order the circuit
is still until its last block. Not done: an order inside the circuit, timing, verifying power states,
checking that the finished circuit works (a powered repeater and an unpowered one count as the same
block).

### Refusals

| Block | Why |
|---|---|
| lava (any); water typed by name (`!build fill ... water`) | no liquids (Track B14: a structure file's water sources are poured, "Every block of a file") |
| fire, portals, bedrock, barriers, command and structure blocks, spawners, vaults, farmland, paths, scaffolding, piston heads, moving blocks, kelp, seagrass, bamboo, vines that hang (cave, weeping, twisting), dripleaves, pointed dripstone, pale moss carpet, cocoa, powder snow, budding amethyst, frosted ice, chorus plants, end portal frames, reinforced deepslate | not placeable by the builder (no item, or it grows, or it needs more than a click) |
| wheat, carrots, potatoes, beetroot, stems, nether wart, torchflower and pitcher crops, sweet berries, sugar cane | crops grow from seeds (`!farm`) |
| glow lichen, sculk veins, resin clumps | one face per click (not measured) |
| a vine on more than one face, or with none (held from above only) | a click gives one face (measured, Track B14) |
| a living coral fan | it dies out of water: placed, it is the dead block at once (measured, Track B14) |
| a banner in a file that does not name its colour (a Bedrock structure file) | a banner's colour is block entity data |
| Track B14: what lies on a floor (a carpet, a pot, a plate, a rail) on a trapdoor that is open or in the lower half | `on <trapdoor>, which is open or in the lower half (no floor for it)` (measured with a flower pot) |
| a hanging sign on a chain (`attached_bit`), a bell or grindstone between two blocks, more than one turtle egg, a mushroom block side | not measured, or chosen by its neighbours in the wild |
| a hopper facing up, a head facing down | no click gives it |
| the second cell of a two-cell block without its first | the file is cut |
| Track B11: a block one face holds (a wall sign, a button, a torch, a lantern; a carpet, a plate, a rail or a pot on its floor) whose holder in the file is a block the builder never clicks (Track B14: one without a box, a torch, a sign, a rail; a block whose click uses it is clicked with the sneak key), or, for a block that falls without it, nothing or a refused block inside the file's box; two such blocks that hold each other | `on <holder>, which the builder never clicks`, `it hangs on nothing in the file`, `it hangs on <holder>, which is refused`, `it hangs on <holder>, which hangs on it` ("The upper floor with a real kit") |
| TNT in a build with a power source | it would be lit (ordered redstone) |
| a door, bed or tall plant typed by name (`!build fill ... oak_door`) | two-cell blocks need a structure file (their states) |

A structure file lists its refusals and builds the rest (`building file hut ...: 48 to place, 2 refused
(water: no liquids; standing_banner: a banner's colour ...)`), and `!build materials` lists them after
the materials. A block typed by name that is refused refuses the build.

## Truth commands (packs/truth/src/build.ts)

`truth:blocksdiff x1 y1 z1 x2 y2 z2 <palette> <runs>`: the box against an expected block list in the
canonical order of `truth:blocks` (y, then z, then x innermost); `<palette>` a comma list of ids
(`air,cobblestone`; `*` = any block), `<runs>` a comma list of `index*count`. Answer `{ count, diffs,
first: [{ x, y, z, expected, actual }] (20 at most), actual: { typeId: n } }`. Track B1: a palette
entry may name states, `name[key=value;key=value]` (`oak_stairs[weirdo_direction=1;upside_down_bit=1]`):
the cell must have those states too (others are not compared; `true` / `1` alike), and a state
difference's `actual` shows the compared states (`minecraft:oak_stairs[weirdo_direction=2]`). The
old form (names only) is unchanged.

`truth:blockstates x1 y1 z1 x2 y2 z2`: every cell of the box (4096 at most) with all its states, in
the same order: `{ from, to, size, order: 'yzx', palette: [{ typeId, states }], runs: [[index,
count]] }` (the e2e reads a structure BDS placed with it).

## Measured (e2e on bds-build, 2026-10-30, BDS 1.26.60.6)

Two gate runs of `build-box` + `build-shapes` (6/6 green each, 218 to 219 s per run), plus the
earlier runs:

| What | Result |
|---|---|
| fill 5 x 3 x 5 cobblestone (75 blocks), box 3 blocks from the bot | done in 56 s, **80 blocks/min** (walks included), 0 skipped, blocksdiff 0 of 75, 0 cobblestone and 16 dirt left, 1 correction; `!build status` 6 s in: `build: 9 / 75 placed, 0 skipped, eta 46 s` |
| clear of the same box (stone pickaxe) | done in 111 to 113 s, **40 to 41 blocks/min** with the pickup, blocksdiff 0 against air, all 75 cobblestone picked up |
| `!build materials` wall 10 x 4, empty inventory | `materials for wall 10x4 cobblestone: 40 cobblestone; need 40 more cobblestone (throwaway reserve 16 short, never built with)` |
| JSON overhang (4 blocks, 1 support scaffold) | done in 5 s, the scaffold placed and dug, blocksdiff 0 of 9, the 16 dirt back |
| pillar of 7 | done in 7 s; 6 from the ground, one pillar-up (highest feet -58.75 in the jump), the 7th from the column top, the column dug: the bot at -60.00 on the ground (truth:pos), blocksdiff 0 of 7, 2 corrections (the pillar jump and the landing) |
| probe.mcstructure placed by BDS vs the reader | 0 of 18 cells differ |
| gate.mcstructure (11 blocks: cobblestone posts, an oak log beam, a stair) built rotated 90 | done in 5 s (136 to 143 blocks/min: one stand for all), blocksdiff 0 of 18 |

Regression on bds-build with the shared-file changes (afk task registration, settings, NL schema,
truth pack): get-front, get-stash, nl-core (GET_BDS_* / CORE_BDS_* pointed at bds-build): 8/8 green,
152 s.

### Measured (Track B2, e2e build-java, 2026-11-22, BDS 1.26.65.1, flat, peaceful)

The house of "Tests" (65 blocks) from a home chest of raw materials (32 oak logs, 8 sand, 48 cobblestone, 8 clay
balls) 3 blocks from home and an empty inventory, as `.schem` v3, `.litematic` and `.nbt`:

| What | Result |
|---|---|
| the bill | `from home: 24 oak_log, 3 sand, 30 cobblestone, 4 clay_ball; craft first 1 crafting_table; a furnace (8 cobblestone); smelt 6 cobblestone -> stone, 3 sand -> glass, 2 stone -> smooth_stone, 4 clay_ball -> brick; fuel 3 oak_planks, 8 oak_planks (from 2 oak_log)` (30 cobblestone: 6 smelted, 8 the furnace, 16 the throwaway reserve) |
| the fetch | 15 commands in 183 to 185 s, the same in every run: 4 `!bring ... home` (0 to 4 s: the chest is in reach of home), `!craft oak_slab 15` (18 made, the planks and the table first, the table set down and picked up), `!craft oak_stairs 10` (12), `!craft oak_planks 21`, `!craft oak_planks 8` (the fuel), `!furnace` (crafted, set down by home), `!smelt cobblestone 6` (61 s), `!craft stone_bricks 4`, `!smelt sand 3` (31 s), `!smelt stone 2` (21 s), `!smelt clay_ball 4` (41 s), `!craft brick_block 1`; the smelting is 154 s of it, the 11 planks burned are the bill's 3 + 8 |
| the build | `done, 65 / 65 placed, 0 skipped in 45 s (86 blocks/min)` (45 to 46 s; green runs: 3 `.schem`, 3 `.litematic`, 1 `.nbt`); truth:blocksdiff 0 of 75 by names (the 65 blocks and the 10 air cells: the doorway and the room); left over: 2 stairs, 3 slabs (whole recipes), the 16 cobblestone of the reserve, the crafting table |

### Measured (Track B1, e2e build-speed, build-shapes, build-box, build-states, 2026-11-22, BDS 1.26.60.6)

| What | Before (the code without block states) | After |
|---|---|---|
| `build-speed`: 40 oriented blocks (8 stairs, 8 upside-down stairs, 8 slabs, 8 logs, 4 furnaces, 4 pumpkins), one layer | done in 16 s (152 blocks/min), 31 of 40 with other states | done in 25 s (97 blocks/min), 4 scaffolds placed / removed, 0 of 40 with other states |
| `build-shapes` gate.mcstructure turned 90 (11 blocks, a stair) | 5 s | 10 s, 2 scaffolds (the stair's half and facing), blocksdiff 0 of 18 |
| `build-box` fill 5 x 3 x 5 cobblestone / its clear | 56 s / 112 s | 57 s / 114 s (blocks by name take the old path) |
| `build-states` b1states (64 to place: 68 cells, 38 with chosen states), turned 0, 90, 180 | refused (doors, redstone) | 68 to 74 s each, 6 scaffolds, 8 or 9 turned views, blocksdiff 0 of 468 |
| `build-states` b1states2 (33 to place, 14 with chosen states), turned 0, 90, 180 | refused (not every family placeable) | 19 to 25 s each, 3 to 6 turned views, blocksdiff 0 of 288 |
| `build-states` a Java `.schem` (2 stairs, a log, a furnace, a chest), turned 90 and 270, after the merge with Track B2 | (the Java readers came with Track B2) | 8 and 9 s, 2 scaffolds each, blocksdiff 0 of 9 against hand-written states |

A structure with oriented blocks costs about 1.5 times the time of the same cells by name (more stand
changes, scaffolds for halves and hinges); blocks by name are as fast as before.

### Measured (Track B3, e2e build-large, build-rate, build-hall, build-speed, build-box, 2026-11-22, BDS 1.26.60.6, flat, peaceful)

The castle of "Tests" (5 801 blocks in 51 x 25 x 41: a curtain wall 7 high, a house under a stair roof, a tower 25
high, a staircase) from 5 home chests holding its items, 192 cobblestone and 4 spare logs, the bot carrying an iron
pickaxe; `!build file castle ... fetch` with `buildColumnMax` 28; a `!build stop` and `!build resume` at a quarter, the
bot gone and back at 60 %:

| What | Result |
|---|---|
| the place rate (build-rate: one stand, 48 cells) | the PlaceSkill one at a time 0.21 blocks a tick (0.27 without its look); raw clicks 0.94 a tick at 1 a tick, 1.7 at 2, 3.0 at 4, 4.8 at 8, 6.9 at 16, 48 of 48 accepted; the held stack's old count in the click: 18 of 48 taken; a block on one placed the same tick: 1 of 9 taken, 6 to 9 of 9 when the click names the new block |
| sections | 3 968 cells (the lower layers, all from the ground: no scaffold) and 1 833 (the layers above: 889 to 986 scaffold blocks planned, peak 21 to 22); planned in 1.3 s and 5.8 to 6.0 s in the worker; a resumed section's rest in 0.4 to 0.8 s |
| the low section (7 runs) | 1 470 to 1 481 blocks before the stop in 191 to 193 s (place 74 to 76 s, walk 57 to 58 s, wait 14 s, 88 walks); the stop with no scaffold out, the resume 6 s later; the next 2 000 blocks walk 379 to 389 s, place 143 to 145 s, wait 30 s (about 270 walks); the restart at 3 481 to 3 487 blocks: back where it was and going on by itself 15 to 16 s after it went away; the section done 22 to 23 min after the command: about 340 s per 1000 blocks, two thirds of it walking (the courtyard's walls between the nearest cells, "Limits") |
| the tall section (4 runs) | 1 833 blocks in 36 min in the two green runs (2 165 and 2 168 s; 1 757 and 1 808 in the two before, which stopped short of scaffold blocks: fixed, see "Scaffolding"): about 1 180 s per 1000; runner time pillar 1 277 to 1 321 s (going up, coming down and digging 868 to 889 scaffold blocks), walk 888 to 1 004 s, place 209 to 219 s, collect 48 to 54 s, wait 42 to 44 s, 453 to 485 walks; every scaffold block placed was removed |
| fetch rounds | 11 to 12 a run (3 + 3 + 5 in the green runs: the numbering starts again at the resume and at the restart), 8 to 34 s each (`!bring ... home` from the chests in reach of home, 1 to 6 commands); the iron pickaxe worn after 243 scaffold digs, then a stone pickaxe round every 8 to 14 min (a table, sticks, 2 pickaxes: 13 to 21 s; a craft at a column's foot inside the build with no free cell for its table tried again at home: 1 to 2 a run); the scaffold blocks the pickaxes took fetched again (`!bring cobblestone 22 home`) |
| the column stop (`BUILD_LARGE_AT=column`, once) | the stop on a column: its scaffold down first, 0 left; the restart on a column: 1 left, dug first by the resume (the column under the feet), then the build went on |
| the whole build (2 green runs, 59 to 60 min each with the test's setup) | `done, 5799 / 5799 placed, 0 skipped in 2582 s (54 blocks/min) (2 sections, 5 fetch rounds), 889 scaffolds placed / 889 removed` (2 559 s in the other; the time and the rounds since the restart; 2 cells a burst had placed as the stop came were found in place at the resume, so they count as there, not placed), 3 536 and 3 544 s from the command: 609 to 611 s per 1000 blocks; truth:blocksdiff 0 of 52 275 cells (the box, with states) both; no scaffold block left; 19 fetch commands after the restart; left over: 22 cobblestone, 6 worn stone pickaxes, 2 planks, the crafting table |
| the hall (build-hall: 734 blocks, 24 x 6 x 16, no column needed, from the inventory; the same file on the code before the track and after) | before: `done, 713 / 713 placed, 0 skipped in 1101 s (39 blocks/min)`, 1 103 s from the command (1 502 s per 1000 blocks), 21 cells left out of reach; after: `done, 734 / 734 placed, 0 skipped in 220 s (200 blocks/min)`, 221 s (301 s per 1000), every cell with its block and states |
| build-speed (40 oriented blocks, each with its own look and click) | before 26.6 s, after 27.2 s: no change (a block whose states the click chooses is placed one at a time, as before) |
| build-box fill 5 x 3 x 5 cobblestone / its clear | fill: before 55 s (walk 35 s, place 17 s), after 10 s (463 blocks/min); clear: 111 s before, 110 s after (digging is one block at a time, as before); blocksdiff 0 of 75 both |

On the planner alone (flat world, stand-to-stand walking), the castle's two sections took 421 stand moves, 6 437
blocks walked and 86 cells skipped out of reach before "one stand places all it reaches" and the nearest-cell rule,
514, 2 458 and none after; the hall 89, 612 and 20 before, 83, 326 and none after.

### Measured (Track B4, e2e build-boxes, 2026-11-22, BDS 1.26.60.6, flat, peaceful)

The fort of "Tests" (2 348 blocks in 41 x 14 x 33: 1 474 stone bricks, 555 oak planks, 228 oak stairs, 42 glass, 20 oak
logs, 19 oak slabs, 10 stone stairs) fed from 9 shulker boxes: 8 dropped beside the bot (24 stacks of stone bricks, 5
of oak logs, 2 of planks, 3 of cobblestone, 2 empty) and one in the home chest (a stack of sand); the bot carrying an
iron pickaxe only, `buildColumnMax` 12; `!build file fort ... fetch`, stopped at a quarter the first moment a box stood:

| What | Result (2 green runs: the resume after the stop's own pickup, and the quick resume) |
|---|---|
| the pickup | `build: picked up 8 shulker boxes lying near me (8 carried now)`; the boxes held 1 536 stone bricks, 320 oak logs, 128 planks and 192 cobblestone, 182 free box slots |
| the fetch (one round, 476 and 480 s) | 15 commands: `!bring sand 42 home` (it brings the chest's box), 7 takes out of the boxes (288 items: 204 logs in 4 takes before the crafts that use them, 42 cobblestone in 2, 42 sand), 5 crafts (228 oak stairs, 19 slabs, 425 and 28 planks, 10 stone stairs), `!furnace`, `!smelt sand 42`; the smelt alone about 420 s (one furnace, 10 s an item), the other 14 about 60 s; no stow needed (the round's makes fitted) |
| the runner's loads (4 a run) | at the start 345 planks, 36 glass, 4 stone stairs, 228 oak stairs and 24 slabs into a box to make room, then 896 stone bricks and 8 logs out of 3 boxes for the next 1 003 blocks; after the resume 578 stone bricks, 36 glass, 2 stone stairs, 410 planks and 12 logs out of 4 boxes for the next 1 038; then 228 oak stairs, 19 slabs and 60 planks out of 2 boxes for the last 307; one refill of 8 cobblestone for the scaffold |
| before the stop | 1 003 blocks in about 150 s after the round (walk 58 s, place 56 s, refill 14 s, wait 10 s; 99 walks) |
| the stop with a box out (at 636 and 641 s, 1 003 placed, a box standing for a load) | the progress file named the box at once (`boxes: {standing: [...]}`); `stopped build ...: 1003 / 2348 placed, 0 skipped; picking up 1 shulker box`. After the recovery: over in 4.3 s, 0 boxes in the world, the file's boxes gone, then `!build resume`. Quick: the resume taken 0.1 s after the stop, `resuming build ...: 1003 of 2348 done; 1 shulker box left out (picked up first)`, the box picked up 0.3 s later, before anything was built |
| after the resume | 1 345 blocks in 1 003 and 1 004 s (walk 492 to 493 s, pillar 286 to 287 s, place 151 to 152 s, wait 32 to 33 s, collect 22 to 23 s, refill 17 s; 326 walks): the house and its roof, 223 scaffold blocks placed and removed |
| the whole build (28 min a run with the test's setup) | `done, 2348 / 2348 placed, 0 skipped in 1004 s (80 blocks/min) (1 section), 223 scaffolds placed / 223 removed` (1003 s in the other), 1 647 s from the command both: 701 s per 1 000 blocks, about 520 s without the smelting; truth:blocksdiff 0 of 18 942 cells with states both; 0 scaffold blocks and 0 boxes (standing or lying) left; 9 boxes carried, 0 in the chest (the chest's came with `!bring sand`); left in the boxes 62 stone bricks, 96 logs, 142 cobblestone, 22 sand, 5 slabs, 3 planks, 2 stone stairs; loose the pickaxe, the crafting table and 24 cobblestone (the reserve); the furnace `!furnace` set down stays beside the build |

Found by the first runs (fixed before the green ones): the bill counted an item the crafter keeps as used when it was
in a home chest, so the round's first step was `!bring orange_shulker_box 1 home` ("Shulker boxes", "One pool").

### Measured (Track B6, e2e build-far, 2026-11-23, BDS 1.26.60.6, flat, peaceful)

`flyMin` 40, `autoFly` and `autoUnload` on; every control change of the process manager recorded from the command to
the end of the build.

| Case | Result |
|---|---|
| a far site: a hut of 119 blocks (49 oak planks, 70 stone bricks) 100 blocks from home; the home chest holds a full white box of stone bricks (1 728), 16 oak logs and a stack of cobblestone; the bot carries the flight kit and an iron pickaxe | steps `!bring stone_bricks 70 home` (the chest's box), `!bring oak_log 13 home`, `!craft oak_planks 49`; the trip home flown (104 blocks in 8 s, 0 from the goal), the trip back flown (102 blocks in 8 s to a point off the build, 11 from the goal, the rest walked); no chore got the body; `done, 119 / 119 placed`, 40 s from the command; blocksdiff 0 of 196 |
| a nearly full inventory: 33 of 36 slots (11 white boxes: one of 27 stacks of stone bricks, seven of dirt, three empty; 6 red shulker boxes the build places; 3 tools; 72 rockets; bread; 4 stacks of stone bricks, 2 of cobblestone and 4 of andesite loose); a yard of 67 blocks (45 stone bricks, the 6 red boxes, 8 iron bars, 4 oak stairs, 4 glass) by home; the home chest holds oak logs, 95 iron ingots, sand and coal | 12 steps: `stow into my boxes: stone_bricks`, four brings (3 logs, 6 ingots, 4 sand, 1 coal), `!furnace`, `!smelt sand 4`, then each craft (iron bars, oak stairs) with its output stowed after it; no `changed nothing`, no `inventory is full`, no room made at home; no chore; `done, 67 / 67 placed`, 130 s from the command; blocksdiff 0 of 90 |

The earlier suites on the same tree: build-boxes as in Track B4 (1 650 s from the command, 703 s per 1 000 blocks,
blocksdiff 0 of 18 942, the 9 boxes back); build-large 5 801 blocks in 3 756 s (648 s per 1 000), 4 fetch rounds after
the resume, blocksdiff 0 of 52 275, no scaffold left. Found by the first build-large run (fixed before the green one):
the room for a take protected every material of the plan, so a round of 270 planks found no room for its last stack
beside the glass and stairs left from the round before (`my inventory is full ...`); only the current bill's items are
protected now.

### Measured (Track B9, e2e build-house, 2026-11-24, BDS 1.26.60.6, flat, peaceful)

A Litematica house of 46 x 18 x 51 (9 573 blocks of 125 kinds, 167 refused, 9 406 to place) built from the 9 boxes it
was handed over in (its blocks and the logs for its wood), with the kit: an iron pickaxe and axe, 72 rockets, bread, 3
empty white boxes, the 6 red boxes the house places and 13 raw materials, 36 of 36 slots once the boxes are picked up;
two home chests beside the site, one holding 8 stripped logs (the bot can neither get nor make them). A `!build stop`
at a quarter, `!build resume`, a restart of the bot at 60 %.

| | Result |
|---|---|
| before Track B9 | `nothing to do from what I carry ...; my inventory is full` 4 s after the command, 0 placed |
| start to the stop | 2 353 placed in 908 s (the first 2 016 in 627 s: about 11 600 an hour on the ground floor) |
| the resume | 2 204 of 9 406 done: 150 cells of dirt had turned to grass (left as they are), the placement the stop interrupted found done |
| the restart | at 3 635 s (5 644 placed); boxes handed back 12 of 12; resumed 54 s later at 5 742 done |
| the upper floor | its section planned 120 cells skipped (the 5 cells the section before skipped tried again first; 413 without) |
| the end | 9 186 / 9 270 placed and 140 skipped after the sweep, 8 037 s from the command (about 4 100 blocks an hour); stopped `cannot get 12 smooth_quartz, 1 pale_oak_shelf` in the sweep's round |
| fetch | 26 rounds, 63 commands: 14 takes, 29 stows, 3 parks, 12 crafts, 5 brings, no get; 373 scaffold blocks placed and removed |
| time | walk 1 728 s, refill 945 s, place 695 s, pillar 541 s, wait 143 s (622 walks, 185 retries) |
| the world | blocksdiff 181 of 42 228 cells (52 dirt cells now grass counted as matching); the bot's world 0 of 42 228 from the server's; no box left out, none lying, no death |

Before the fixes of this track the runs ended: shut in a cell among slab-topped blocks at 5 778 (`cannot get` for a
box left beside it); the pickaxe worn out by 239 box digs at 3 685; shut in a room by its last pane (twice, the second
time over an open trapdoor's panel); `cannot get 1 cactus` on the resume (one green_wool placed as the stop came);
`!get stripped_pale_oak_log 6 changed nothing` at the upper floor; 419 skipped on the upper floor.

### Measured (Track B10, e2e build-stuck and build-house, 2026-11-24, BDS 1.26.60.6, flat, peaceful)

build-stuck (a 5 x 5 ring of planks 3 high built round the bot, 2 stone outside it): `digging 2 blocks to get out ...,
2 of the build's (placed again later)`, both placed again, `done` 2 / 2, blocksdiff 0, the bot outside the ring. With a
world dig cost of 2 it dug a trench of 3 under the ring instead (1 plank, 3 of the ground, left dug); 4 makes the wall
the cheaper way.

build-house, the house of Track B9 with a kit like a far build's: a netherite pickaxe, axe, shovel and sword, a bow,
64 arrows, an elytra, bread, 64 rockets, 26 cobblestone, 2 empty white boxes and the 6 red ones (27 slots with the 9
boxes handed over), the same stop, resume and restart; the restart now rebuilds the boxes and loose items from the
server's inventory (the truth pack sees a carried box, not what it holds: those come from the item data the server
sent the bot).

| | Result |
|---|---|
| the base (Track B9's code) | the boxes and loose items as the server had them at the restart, and every accounted kind before it adds up to what was handed over (smooth quartz 2 297: 926 placed, 10 loose, 1 361 boxed) |
| `!furnace changed nothing` | round 16 of the first run (2 743 placed): the table had been parked; fixed ("The table comes too") |
| start to the stop | 2 354 placed in 938 s |
| the restart | at 3 866 s, 5 649 placed in 60 rounds (Track B9: 24 rounds at that point); 11 of 11 boxes back; the model against the server: 1 white concrete powder; smooth quartz 2 291 of 2 297 accounted (6 neither placed, carried, in a chest nor lying; nothing of it dug) |
| the upper floor | not finished: 7 818 / 9 268 placed and 1 136 skipped when the harness gave up 6 h after the restart: 64 cells on columns `out of ... on the column` (the column's load did not fit the kit's free slots), then 652 `no stand in reach` and 210 `walk: unreachable` for cells over the floor they would stand on, each walk about 28 s of planning before it is given up |

Still missing: the column's load with a kit of 27 slots (the cells it leaves take the floor away from what comes over
it); a few smooth quartz lost before the restart (cause not found: not dug, not parked, not lying); rounds of the
house now take about 2.5 times as many as before (each smaller).

### Measured (Track B11, e2e build-house, 2026-11-27, BDS 1.26.60.6, flat, peaceful)

The house of Tracks B9 and B10 (9 573 blocks, 125 kinds, 46 x 18 x 51; 9 388 to place, 185 refused, 18 of them the
blocks nothing holds), the same kit (27 slots with the 9 boxes handed over, 9 free), the same stop, resume and bot
restart; before the restart's count the build is held, so no block is placed between the reads.

| | Track B10 | Track B11 |
|---|---|---|
| the end | not reached: 7 818 / 9 268 placed, 1 136 skipped, given up 6 h after the restart | `done`, 0 skipped, blocksdiff 0 of 42 228 (states too; grass on dirt counts), 6 566 s from the command: 5 151 blocks an hour |
| the stop and the resume | 2 354 placed in 938 s | 2 348 placed in 853 s, resumed at 866 s |
| the restart | at 3 866 s, 5 649 placed, 60 rounds | at 2 947 s, 5 633 placed, 3 rounds; back at 3 019 s with 11 of 11 boxes |
| fetch rounds | 60 before the upper floor | 4 in all, 35 commands (13 takes, 4 stows, 2 parks, 12 crafts, 4 brings), 7 to 44 s each |
| the upper floor (3 218 cells) | planned with 115 skipped and 269 scaffolds in 16 s (this track's first run, on the base); stalled | planned with 0 skipped in 3.4 s; made again in 4.1 s when the bot came back from its round cut off (133 scaffolds); built in 2 480 s: 4 670 blocks an hour |
| smooth quartz (2 297) | 2 291 at the restart | 2 297 at the restart and at the end |
| scaffold blocks | | 171 placed and removed after the restart, none left |
| boxes | 11 of 11 back | 11 carried at the end, the build's own 6 standing, none lying; no death |

The runner's own box work: 103 loads (`... for the next N blocks`), 8 times a kind put back to make room, 27 cells
that waited (16 for their item on a column, 11 for the cell they click), 2 columns climbed a second time, no cell
skipped as it ran. Time by kind over the three parts (853 s, 2 081 s, 3 393 s): walk 372 + 397 + 1 563 s, place 237 +
856 + 758 s, refill 83 + 640 + 698 s, wait 45 + 114 + 109 s, pillar 151 s, pickup 31 s, dig 21 s. The ground floor's
first section went at 11 600 blocks an hour as before.

What still cost time on that run: two dig-outs (4 and 2 blocks of the build, placed again) from one cell of a
furnished room where a walk would not begin (see "Limits"), and the walks after the restart (46 % of that part).

Runs before the last, each ended by one of the causes above and fixed in general: a craft and the keeper in the same
ticks (2 starts ended in their first round); cut off after the upper floor's first round (two runs); 14 smooth quartz
in a shelf (`cannot get 13 smooth_quartz` at 8 779 placed); 1 azalea leaves dug to get out (`cannot get 1
azalea_leaves` at 6 168 placed).

Planned offline (the registry's shapes, a flat world, every step done as planned): the four sections 0 + 2 + 0 + 0
skipped (the 2: end rods whose holder comes in the next section, placed by the sweep), 143 scaffold blocks for the
upper floor from inside the house and 133 over the whole build's area from the ground; before this track 48 cells
were left however the build ran. Run offline by the real job and runner on a fake bot (no walks, a store of slots
for the boxes): with 9 free slots 387 loads, 2 stows, 694 waits and 21 second climbs, with 15 free slots 94 loads, no
stow, 24 waits and 2 climbs, with 21 free slots 46 loads and no wait; every cell placed each time.

### Measured (Track B13, e2e build-house, 2026-11-27, BDS 1.26.60.6, flat, peaceful)

The house of Tracks B9 to B11 (9 573 blocks, 125 kinds, 9 388 to place) in the state of a site whose build stopped a
few times: every kind the boxes held at most 64 of and every log lie loose in 8 home chests beside the site (107 stacks
of 91 kinds, 1 428 items; `BUILD_HOUSE_HOME_MAX=64 BUILD_HOUSE_HOME_KINDS=_log$ BUILD_HOUSE_CHESTS=8`), 5 boxes keep the
other 121 stacks, and the kit carries its dead weight (6 empty boxes, the 6 boxes the house places, 23 logs it does not
use, a second bow, food): 31 of 36 slots. The same stop, resume and bot restart as before, and at 93 % the bot is held
on the upper floor, put into a ground-floor room and let go (`BUILD_HOUSE_ROOM_AT`).

| | the code before (same state) | Track B13 |
|---|---|---|
| the end | stopped at 2 126 of 9 386 after 856 s: `fetch round 2: 40 commands in 102 s and still short` | `done`, 0 skipped, blocksdiff 0 of 42 228, 6 902 s from the command: 4 899 blocks an hour |
| the second section's round (75 kinds) | 26 `!bring` of one kind each, 8 stows of at most 5 kinds, then the limit | 21 commands in 78 s: 8 takes of 643 items, 7 stows, the crafts |
| the upper floor (3 218 cells) | not reached | 2 425 s with its round, the climb back and the room step: 4 777 blocks an hour; one round of 16 commands in 58 s (4 takes of 755 items) |
| rounds | 1 before the stop | 6 in all, 47 commands: at each section's start (4, 21 and 16 commands), one for the 6 boxes the house places (3), one each for the last 3 blocks and 2 end rods of the sweep (2 and 1) |
| the dead weight | carried | the first round parks the 6 boxes the house places, the 23 logs and 1 of the 6 empty boxes (the rest are the room the build still needs); later rounds park 1, 3 and 2 more boxes as the build needs less (and once the crafting table) |
| back from the upper floor's round | | no walk back; climbed to a planned stand in 13 s and went on with the plan it had (no plan made again) |
| the room step | | held at 8 741 placed, put into the ground floor, let go: 35 more blocks 22 s later (in this world the walk up from that room exists) |
| boxes, scaffold | | 9 of 9 boxes back at the restart; 4 carried and 7 in the chests at the end, the house's 6 standing, none lying; 226 scaffold blocks placed and removed |

All in the boxes (Track B11's state) the same house took 6 566 s with 4 rounds of 35 commands, its upper floor 2 480 s
(4 670 blocks an hour). On the real world the faults were seen on, that stretch had gone at about 500 blocks an hour.

A run on the tree before the climb back ended `done, 9 385 / 9 385 placed, 3 skipped` (exit 1) after 6 568 s: the last
3 blocks came by a round of their own, the bot came back on the ground outside the closed walls, and the plan made
there skipped all 3 (`0 to do, 3 skipped`); see "No walk back: the bot climbs back".

## Limits

- No lava, no entities (paintings, armour stands; item frames are blocks on Bedrock and are
  placed), no block entity data (contents, sign text, a bed's colour, a banner's pattern, a floor head's
  rotation). The blocks in "Block states" / "Refusals" are refused, each with its reason
  (`lava: no liquids`); a structure file builds the rest and lists them. Track B14: a structure file's water
  sources are poured from buckets, last; a waterlogged block is placed dry and a filled cauldron empty.
- Track B14: `buildColumnMax` limits the columns the plan chooses freely; a cell nothing else reaches gets a column
  of up to 16 (`COLUMN_LAST`) and a reach of up to 5.5 to its centre ("Cells nothing reaches").
- States follow "Block states": what a click chooses is placed and verified, what follows the
  neighbours is verified at the end, the rest (power, age, contents) is neither. A block typed by
  name (`fill`, `wall`, ...) has no states: it gets what the click gives, and doors, beds and tall
  plants need a structure file.
- Redstone is placed in order (power sources last) but not checked as a circuit; TNT is refused in a
  build with a power source.
- A door's hinge is arranged with temporary scaffold blocks only where their cells are free; else
  the door takes what its neighbours give (`unmade` in the plan).
- A floor head's rotation and a hanging sign on a chain are not chosen; a head facing down, a hopper
  facing up, vines, glow lichen, coral fans, more than one turtle egg and mushroom sides are refused
  (not measured, or no click gives them).
- Up to 262 144 cells per build (Track B3), in sections of 4096; a build up to 4096 cells whose blocks fit is planned
  at once as before (on the main thread in chunks of 64 cells, yielding between them); a large one's sections in
  the planner worker. The progress box holds at most 16 Mi cells (Track B7; a 2 MiB bitset, deflated in the file past 64 KiB).
- A solid fill wider than about 9 in both directions leaves the middle of its upper layers out of reach: a stand is
  never a cell the build fills later, so inside a solid box there is none, the ground stands round it reach about 4
  in, and a column needs a free base within 2 of the cell (`out of reach`). Hollow builds (walls, rooms, towers) and
  floors are not affected (a floor's middle is reached by standing on its edge). The same as before Track B3.
- Scaffold columns are at most `buildColumnMax` high (default 6); a tall build needs it set first. A column needs a
  free base within 4 of the cell (Track B11; 2 before) and its own headroom; a roof is built from columns beside it,
  not from its slopes, and nothing bridges across a roof or a courtyard (a cell beyond 4 of every free base is `out of
  reach`).
- Track B11: a block that hangs on nothing in its file, or on a block the builder never clicks (a cauldron, a crafter,
  a trapdoor, a flower pot, a tripwire hook), is refused, not placed: no scaffold block stands in for a holder, and the
  builder never sneaks to click a block that opens. A Java lever's `face` (floor, wall, ceiling) is not mapped (its
  `lever_direction` is left out of the block's states and the lever takes what the click gives); a button's is. The carried boxes' cache is the free slots less
  4: with a kit that leaves fewer free slots than a wall has kinds, kinds go back into the boxes and come out again as
  the wall goes up.
- Track B11, still open: a walk that cannot begin from one cell of a furnished room (`no progress for 40 ticks ...
  (node 7/7)`, cause not found; the same cell on two runs of the house) ends as a dig-out through blocks of the build
  that are placed again (4, then 2, on the measured run), a detour of about a minute each. A section's first plan
  still uses the section's own area: a bot that starts it from outside is cut off for two proofs before the plan is
  made again over the whole build's. A walk search the proof cannot rule out (terrain as high as the build next to
  it) costs its 28 s twice before the plan is made again. The pickup skill's own walks may still dig natural blocks
  (it is not the builder's walk). A block dug to get out by a bot that is shut in, when it drops nothing and none is
  left, stops the build at its next round (`cannot get`). A scaffold block of an earlier plan that the sections made
  to dig it do not reach stays where it is until the end of the build, when it is dug before the sweep. A build's count can end over its total (`9393 / 9391 placed`)
  when cells dug to get out were placed twice.
- Clear and replace use columns too (Track B3), but deep holes are not dug (one-block steps only); a cell below a
  drop the bot could not climb back is skipped.
- A section is planned on the world as it is when it starts; a block someone places in its way while it runs is a
  step that fails (retried twice, then skipped and tried once more in the sweep).
- The stand choice and the next cell go by straight-line distance, not the walk: inside a walled courtyard the
  nearest cell may be on the other side of a wall (the walk goes round, through the gate), which is most of the walk
  time left on the e2e castle.
- The scaffold tool's wear is not in the bill: the tool is fetched when it is worn out (at the next column's foot), so
  the column it wore out on comes down by hand (cobblestone 10 s a block, nothing dropped); a restart that gives the
  items back as new (the e2e) hides wear.
- Shulker boxes (Track B4, "Shulker boxes"): boxes handed over are picked up only when dropped within 8 of the bot
  before `!build ... fetch` (or put in a home chest and read by a scan); a box a player takes while it stands is given
  up with a line in chat; a death drops the carried boxes with the body like any item (the resume finds no box to
  take from and fetches from home); the box opened first is the one holding the most of what is wanted, not the one
  the walk favours; a box's room is counted in free slots, not by what would stack into its part-filled slots. The
  progress file names the boxes out only for the last build.
- Trips and chores (Track B6, "Trips, chores and a full inventory"): the trip back aims off the build's box by the
  ground the world model has there (an unloaded column: the box's floor height); a fetch done away from home with
  the home chests out of reach does not read them again before `cannot get`; the build's own shulker boxes are
  carried for the whole build (they never wait in a home chest until their section); `skip missing` leaves out the
  highest cells of an item, not the ones that matter least to the shape.
- Resume: a cell done and changed since is left as it is (reported), whatever it is; a resume needs the same file
  (its hash) and the progress file of this server; the last build's record only (a new build replaces it).
- A structure must be reachable on foot around it; the work area's edge is assumed reachable from
  outside, and the navigator decides the real path (a stand it cannot reach costs one goto failure,
  retried twice).
- A support chain longer than 3 blocks or a column higher than `buildColumnMax` is not planned (the cell is
  skipped).
- Java files (Track B2): the readers follow the published layouts and were checked on files the tests
  write, not on files from other tools. Block entity data (chest contents, sign text, banners' patterns,
  heads' owners) and entities are not read. Java blocks with no Bedrock block are unknown (refused or
  skipped). Java states that Bedrock keeps elsewhere or works out itself (stairs `shape`, fence and wall
  connections the game recomputes, `waterlogged`) are mapped where the block has the state and otherwise
  dropped. The mapped states are placed as "Block states" says (Track B1: chosen by the click, verified, the
  families no click gives refused); the e2e house is compared by names, a turned `.schem` with stairs, a log, a
  furnace and a chest by states (build-states).
- The bill (Track B2) knows the smelts of the smelter's table and the grid recipes the server sent; stonecutter
  recipes, smithing and the furnace recipes the server has but the table lacks (smooth sandstone, smooth
  quartz, terracotta from clay blocks, cracked stone bricks, ...) are not used, so such blocks are `cannot get`
  unless carried or at home. The home chests count as the chest memory knows them: a chest emptied by a player
  since the last scan is found out by `!bring` (the next bill has less at home); one filled since is seen when a
  `cannot get` reads the chests again (Track B6). Dyes, concrete and other
  colour chains are only what the crafter's chain plans (concrete powder needs gravel and sand, which `!get`
  gets; concrete itself needs water).

## Tests

```sh
pnpm --filter bot exec vitest run --project unit build-                  # unit, fakes only (planner, runner, formats, commands)
node scripts/bds.mjs --profile build up && node scripts/bds.mjs --profile build pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e build- --silent=false   # build-box + build-shapes (~6 min)
```

Env: `BUILD_BDS_HOST` (127.0.0.1), `BUILD_BDS_PORT` (19200), `BUILD_BDS_CONTAINER` (bds-build),
`BUILD_VERBOSE=1` (the bot's log), `BUILD_LOG_FILE=<file>` (Track B6: the bot's log lines appended to a file as they come; vitest
shows a test's console only at its end). Every run uses its own random 256-block cell from x, z = 36864,
random truth request ids, waypoints and settings in memory (`no-config`) and its own temporary
structure folder; the area is cleared and drops removed at the end.

- `build-box`: `!build materials wall ...` (10 x 4) with an empty inventory (the exact line); a
  5 x 3 x 5 cobblestone box 3 blocks from the bot with exactly 75 cobblestone and 16 dirt (`!build
  materials` says `have everything`, `!build status` while it runs, the done line, truth:blocksdiff 0
  of 75, 0 cobblestone and 16 dirt left); `!build clear` of the same box (blocksdiff 0 against air,
  the cobblestone picked up).
- `build-shapes`: the JSON overhang (one support scaffold, blocksdiff 0 with the scaffold cell air,
  the dirt back); a 7-block pillar (one pillar-up, blocksdiff 0, the bot's highest feet y >= -59,
  at the end on the ground at -60 per truth:pos); the probe structure placed by BDS against the
  reader (0 differences), then the hand-built `gate.mcstructure` built with `!build file gate x y z
  90` (blocksdiff 0 against the rotated reader output).
- `build-replies` (unit, Track B5): see "Replies that fit the chat"; `B5_PRINT=<file>` writes each reply.
- `build-stuck` (Track B10): a file build of a ring of oak planks 5 x 5, 3 high, standing already, and 2 stone 8
  blocks off it, the bot inside the ring: it digs 2 planks of one side to get out (`build: shut in at ...`), places
  the stone, puts the 2 planks back from outside; the done line, truth:blocksdiff 0 over the file, the bot outside.
- `build-every` (Track B14, `BUILD_EVERY=1`; `BUILD_EVERY_OUT=<file>` appends the result line): a layers file of 423
  cells with every kind of "Every block of a file" (what stands on a cauldron, a crafter, a smithing table, a
  trapdoor, a button and a tripwire hook; end rods in the air; string; vines on a block, under a vine and beside one;
  coral fans; candle cakes; grindstones; two banners; a pool of 26 sources and 2 bubble columns, a single source; a
  roof 14 over the ground on four posts), built with the default `buildColumnMax` from two empty buckets and a pond 12
  blocks off: the done line with every cell placed and none skipped or refused, `2 banners plain`, truth:blocksdiff 0
  with the states (an empty cell beside a vine may hold one: vines grow), both buckets back.
- `build-craft` (Track B18, `BUILD_CRAFT=1`; `BUILD_CRAFT_ONLY=campfire|get` one case, `BUILD_CRAFT_OUT=<file>`
  appends the lines): `campfire`, 2 campfires whose logs, coal and planks are in a carried box only, 3 free slots and
  a kit: done, both placed, no stow of what the fetch took out, no get; `get`, `!get cobblestone 20` beside a home of
  protected stone: under 50 mine lines, the protected stone untouched, the stone dug from outside
  ("A round never undoes itself").
- `build-measure-b14` (Track B14, `BUILD_MEASURE_B14=1`; `BUILD_MEASURE_ONLY=<regexp>` the groups, `BUILD_MEASURE_LOG=
  <file>` each row as it comes): the measurements, nothing asserted; the table goes to `.work/b14/`.
- `build-far` (Track B6, `BUILD_FAR=1`; `BUILD_FAR_ONLY=far|full` one case, `BUILD_FAR_OUT=<file>` appends each
  case's line and the notes): the two cases of "Measured (Track B6 ...)": a far site with a box in the home chest
  (every trip farther than `flyMin` flew or says why not, no chore, the box's stone bricks fetched, `done`,
  blocksdiff 0), and a nearly full inventory with boxes (`done`, blocksdiff 0, no step undone by the next).
- `build-java` (Track B2): a 5 x 3 x 5 house (65 blocks: oak log corners, oak planks, 4 stone bricks, 2
  smooth stone, a bricks block, 3 glass, 10 oak stairs, 15 oak slabs) written by the test's own writer as
  `.schem` v3, `.litematic` or `.nbt` (`BUILD_JAVA_FORMAT`), a home with one chest of raw materials only (32 oak
  logs, 8 sand, 48 cobblestone, 8 clay balls) read by `!chests scan`, an empty inventory: `!build materials
  file house ...` (the bill; Track B5: the summary, then every page of `!build more`), then `!build file house ... fetch`: the fetch's commands with their times, the done
  line, truth:blocksdiff against the file's Bedrock names (`BUILD_JAVA_OUT` appends each run's line to a file).
- `build-states` (Track B1): two fixtures with every family of "Block states" (68 and 33 cells; one
  inventory does not hold every family's item): stairs, slabs, a double slab, a log, blocks facing
  the player, glazed terracotta, a piston, a dispenser facing down, a barrel facing up, two doors with
  hinge 1 (one beside a wall, one alone) and one open, a bed, a trapdoor, a gate, attached blocks
  on a wall, a hanging lantern, an end rod, dust, a repeater, a comparator, rails, a plate, signs,
  power sources, candles, snow, a sunflower; a chest, an anvil, a bell, a hopper into a block,
  amethyst, a crafter, walls, a lightning rod, petals, pickles, a standing lantern, a grindstone, a
  tripwire hook, hanging signs; built by hand with truth:setblock / truth:door, saved by the server
  (truth:save) and written to `.mcstructure` from the server's own states (truth:blockstates). For
  0, 90 and 180 the server places its saved copy turned (truth:place, so the expected states are
  turned by the game, not by `rotateStates`), the bot builds `!build file` beside it with a kit of
  exactly the items, and truth:blocksdiff compares every cell with the states that matter for it
  (`BUILD_STATES_ROTS` picks the angles). Then a Sponge `.schem` written by the test (Java stairs
  facing east and north, one of them upside down, a log along x, a furnace, a chest) is built turned 90
  and 270 and compared with states written out by hand: a state turned twice or not at all is a
  difference (`BUILD_STATES_JAVA=0` skips it). `build-measure` (`BUILD_MEASURE=1`, not in the gate) is
  the measurement harness the rules came from.
- `build-large` (Track B3, `BUILD_LARGE=1`, about an hour; not in the gate): a castle of 5 801 blocks in 51 x 25 x 41
  written by the test as a Sponge `.schem` v3 (a curtain wall 3 thick and 7 high with glass windows, crenellations and
  a gate; a house 21 x 15 with oak log corners, plank walls 8 high, windows, a doorway and a gable roof of 294 oak
  stairs and a ridge of slabs, its top 16 up; a tower 9 x 9 and 25 high with windows; a staircase of stone brick
  stairs up the wall), five home chests holding exactly its items, 4 oak logs more (the sticks and the table of the
  stone pickaxes made when the iron one wears out) and 192 cobblestone, an iron pickaxe and nothing
  else in the inventory, a world cache (the chest memory on disk, as the CLI keeps it) and `buildColumnMax` 28: `!build file castle x y z fetch`; at a
  quarter `!build stop` (the scaffold comes down) and `!build resume`; at 60 % the bot goes away where it stands and
  comes back as the same player with the same cache and progress file, where it went away and with what it carried
  (the test puts it there and gives the items back, with `buildResume` off until then: this server's offline players
  come back new, at the world spawn and empty-handed), and the build goes on by itself
  (`BUILD_LARGE_AT=column`: the stop at the first moment after a quarter that the bot stands on a scaffold column, the
  restart at the first such moment 400 blocks after the resume, so the stop takes a column down and the resume digs
  the one the restart left, under the bot's feet first); then every
  cell is compared with the states that matter for it and the ground round it is checked for scaffold blocks left
  (`BUILD_LARGE_OUT` appends each run's line to a file).
- `build-hall` (Track B3, `BUILD_HALL=1`): a hall of 734 blocks (24 x 6 x 16: a floor, walls 4 high with log corners,
  windows and a doorway, 48 oak stairs on top) from the inventory, timed; it imports only the structure reader and
  writer from the builder, so it runs on the code before Track B3 too (`BUILD_HALL_LABEL`, the line to
  `.work/b3/hall-<stamp>.txt`). `build-rate` (`BUILD_RATE=1`): the server's place rate (see "Speed").
- `build-tall` (Track B35, `BUILD_TALL=1`; `BUILD_TALL_ONLY=room|pagoda|house`, `BUILD_TALL_LABEL`, `BUILD_TALL_OUT=<file>`,
  `BUILD_TALL_RISE` (64), `BUILD_TALL_ROOM_H` (50)): a room of cobblestone 6 x 6 x 50, the pagoda keep fixture with its
  site work and `fetch` from home chests, the large_house preset; each case's line has the end line, the seconds, the
  cells placed and skipped, the scaffold blocks placed, dug and left, the climbs, the walks, the falls and the health
  lost, the deaths and the cells that differ. It imports nothing Track B35 adds, so it runs on the code before it too
  ("Tall builds"). The unit side is `build-b35` (the planner's walks, the pagoda, a keep shut by its door, the rising
  column; `B35_PRINT=<file>` appends each measure's line). Track B39's is `build-b39` (a way up into a storey no walk
  reaches, planned and run by the runner, a cellar dug from its own floor, columns over the limit with the rise, the
  build's own door at a resume; `B39_MEASURE=1` measures B33's castle, the presets and the cellar, `B39_ONLY=<regexp>`,
  `B39_RISE`, `B39_COLMAX`, `B39_PRINT=<file>`).
- `build-boxes` (Track B4, `BUILD_BOXES=1`, about half an hour; not in the gate): a fort of 2 348 blocks in 41 x 14 x 33
  from the large-build generator (`castle.ts`: a curtain wall 2 thick and 5 high, a house of planks 18 x 12 with log
  corners, glass windows and a stair roof with a slab ridge, a staircase of stone stairs), written as a Sponge `.schem`,
  fed only from 9 shulker boxes: 8 dropped beside the bot (stone bricks, oak logs, a few planks, cobblestone, two
  empty) and one in the home chest holding sand; the bot carries an iron pickaxe only, `buildColumnMax` 12. `!build
  file fort x y z fetch` picks the 8 up, the fetch takes the logs, the cobblestone and the sand out of the boxes,
  crafts planks, stairs, slabs and stone stairs, sets a furnace down and smelts glass; at a quarter, the first moment a
  box stands, the build is stopped (the progress file must name the box) and resumed: by default after the stop's own
  pickup (0 boxes in the world, all 9 carried or in the chest, the file's boxes gone), with `BUILD_BOXES_RESUME=quick` at once, so the
  resume picks the box up first. Then every cell is compared with its states, and the test checks 0 scaffold blocks
  and 0 boxes in the world (standing or lying) and the 9 boxes carried or in the chest (`!bring sand ... home` brings
  the chest's box) (`BUILD_BOXES_OUT` appends each run's line to a file).
