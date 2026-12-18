# The Nether: how it works

Dimension changes, portal travel, the Nether's hazards, the End and its credits, and what the Nether pays in
experience: the packets, the rules, the files and the tests. The player's side is in [../nether.md](../nether.md).
Decisions: [0041](../decisions/0041-dimensions-portals-nether-safety.md) (dimensions, portals, Nether safety),
[0126](../decisions/0126-fire-escape-and-held-witch.md) (the fire escape), [0110](../decisions/0110-mending.md)
(Mending). Recorded on BDS 1.26.60.6 (`bds-nether`, udp/19202). Elytra flight is in [../flight.md](../flight.md).

## Files

| File | What |
|---|---|
| `bot/src/world/dimension.ts` | names and ids, the per-dimension rules (`hasDayCycle`, `bedsWork`, `hasSurface`, `waterWorks`, `voidBelow`, `surfaceRefusal`), per-dimension waypoint names (`dimWaypointName`, `waypointDimension`), `DimensionWatcher` (answers the server's ack, reports `start` / `arrived`) |
| `bot/src/world/index.ts` | `World.dimensions` (the watcher, created before the World's own handlers), `change_dimension` takes the position as feet |
| `bot/src/world/credits.ts` | `CreditsWatcher` (the End's credits, below) |
| `bot/src/tasks/process/portal.ts` | `PortalProcess` (one trip), `FireProcess` (the fire / lava escape), `findPortal`, `portalBase`, `portalSides` |
| `bot/src/tasks/nether-trip.ts` | the quartz trip's rules, pure: `ghastCheck`, `arrivalCheck`, `entryCells`, `goldPlan`, `Trail`, `stayCheck`, `strayElytra`, `lavaEdges`, `stayCosts`, `netherOffer`; Track NQ2: `netherDigRule` (`fallUnder`), `stepRule`, `lavaOpened`, `dropAllowance`, `groundMissing`, `sameStack`, `portalPrice`, `frontFloors` |
| `bot/src/tasks/process/nether-trip.ts` | `NetherTripProcess`: the quartz trip as one job (Track NQ2: the dig to a buried ore, the safe dig, the climb back) |
| `bot/src/tasks/process/nether-owed.ts` | Track RF19: `OwedLedger` (the items a trip parked at home and has not taken back, kept in `<server>.parked.json` beside the queue's file) and `ParkedReturn`, the chore that takes them back at home (Track RF21: walking home for them from out of the chests' reach, through `!stop`'s quiet) |
| `bot/src/chat/commands-nether-trip.ts` | the trip wired to the bot (`wireNetherTrip`, called from chat/commands-mend.ts): its deps (the miner's tunnel view, a throwaway block placed, the very items parked fetched back), the source the mend planner prices (each portal's past trips), the fire escape's potion first, the lava edges and the planner's `maxDrop` while it runs in the Nether, a refusal asked before a trip starts |
| `bot/src/chat/commands-portal.ts` | `!nether`, `!overworld`, `!portal` and every per-dimension rule of the afk task (one registration line in tasks/registry.ts) |
| `bot/src/skills/portal/frame.ts` | Track NP1, pure: the frame (`Frame`, `frameCells`, `insideCells`, `obsidianFor`, `parseFrameSize`), the site rules (`checkSite`, `chooseSite`), `isLit`, the arrival's place to stand (`arrivalFix`) |
| `bot/src/skills/portal/job.ts` | Track NP1: `PortalBuildJob` (fetch, walk, dig, the builder's placing, light, verify) on injected deps |
| `bot/src/skills/portal/lava.ts` | Track NP1: obsidian from still lava (`pourSites`, `LavaObsidianJob`) |
| `bot/src/tasks/process/portal-build.ts` | Track NP1: `PortalBuildProcess`, `LavaObsidianProcess` and their end lines |
| `bot/src/tasks/portal-book.ts` | Track NP1: `PortalBook`, the portals known (`<server>.portals.json` beside the queue's file), `bookTrip` (PortalDeps.onTrip by task) |
| `bot/src/chat/commands-portal-build.ts` | Track NP1: `!portal build` / `yes` / `no` / `stop` (the preview), the book's wiring, the arrival's fix, `!get obsidian`'s lava hook (GetController `lava`) |
| `bot/src/skills/survival/fire.ts` | `fireEscape`, `fireOuts`, `BurnWatch` (the `onfire` flag, hurts while burning) |
| `bot/src/skills/nav/avoidance.ts` | lava sources and `LavaIndex`; spawners and lava forgotten on a dimension change |
| small named edits | `skills/index.ts` (the surface goal refuses in the Nether), `skills/nav/navigator.ts` (`costsOverride`), `chat/commands-nav.ts` (`!top`, `!goto` / `!wp set` per dimension, `waypointStoreOf`), `skills/combat/targeting.ts` (piglins and gold), `skills/survival/index.ts` (one line: `lavaWorld`), `config/settings.ts` (`portalRadius`), `nl/*` (`nether`, `overworld` steps) |
| `packs/truth/src/nether.ts` | truth `dimension`, `dimtp`, `dblock`, `dset`, `dfill`, `dfind`, `portal` |

## Packets (BDS 1.26.60.6, recorded on bds-nether)

Recorded with a `PacketRecorder` on the afk stack (probe runs, not committed), for a truth teleport across dimensions
(`Player.teleport(loc, { dimension })`) and for walking into a lit portal. Both look the same on the wire:

| Order | Direction | Packet | Shape and notes |
|---|---|---|---|
| 0 | in | `remove_entity` | every entity of the old dimension, just before the change |
| 1 | in | `change_dimension` | `{ dimension: 1, position: { x: 1102.5, y: 100, z: 500.5 }, respawn: false, loading_screen_id: 2 }`. `position` is the arrival **feet** for a teleport (y 100 for a teleport to y 100); after a portal it is approximate: the scaled source position (`{ x: 1102, y: 201.62, z: 500 }` once, the old eye height, when the Nether side had no portal yet) or the portal (`{ x: 1116.5, y: 58.5, z: 495.5 }`). `loading_screen_id` counts up per change (0, 1, 2, ...) |
| 1 | in | `level_event_generic` | event 19602 (sleeping players), same batch |
| 2 | in | `network_chunk_publisher_update` | the first one still at the old position, then at the new one, every tick (radius 160) |
| 3 | in | `level_chunk` / `subchunk` | `dimension: 1`; the client keeps requesting with `subchunk_request { dimension: 1, ... }` |
| 4 | in | `player_action` | `{ runtime_entity_id, action: 'dimension_change_ack', position: 0 0 0, result_position: 0 0 0, face: 0 }`, 0.4 to 3.3 s after `change_dimension` |
| 5 | out | `player_action` | the same: `{ runtime_entity_id, action: 'dimension_change_ack', position: 0 0 0, result_position: 0 0 0, face: 0 }` (DimensionWatcher sends it on the server's) |
| 6 | in | `move_player` | `mode: 'teleport'` (a script teleport) or `mode: 'reset'` (a portal, it can come just before the server's ack), the exact eye position (feet + 1.62) |
| 7 | in | `correct_player_move_prediction` | one or two right after the client ack (the server takes over from the old prediction) |

Not sent: `respawn`, `play_status`, `start_game`, `set_time` (the time comes with `sync_world_clocks` as before). The
client also does not need `serverbound_loading_screen` with the id (tried: no difference).

**The client ack is required.** Without answering the server's `dimension_change_ack`, BDS ignores every
`player_auth_input` in the new dimension: no movement, no correction, for as long as we watched (10 s of walking in
place, truth position unchanged). With the answer the server moves the player at once (a
`correct_player_move_prediction` follows). Sending `handled_teleport` again or the loading-screen packets does not
replace it.

The bot's own state: `set_entity_data` for the bot carries the `flags` with `onfire` (the fire escape reads it) and
`air` (counts down when the body is inside netherrack after a teleport). Truth `hurtlog` causes seen: `fire` (standing
in fire), `fireTick` (burning after leaving it), `lava`, `magma`.

## What changes on a dimension change

- **World model** (`World`): `self.dimension`, `self.pos` (the feet of `change_dimension`, exact again with the
  `move_player` after the ack), `chunks.clear(dimension)` (every column dropped: 369 to 393 columns at view distance 10
  to 11, each with an unload event, so the world cache stores them under the old dimension first), the entity list
  cleared. `level_chunk` of another dimension is ignored.
- **World cache**: keys every summary, herd mark and chest record by dimension: the overworld in `<dir>`, the Nether in
  `<dir>/dim1`, the End in `<dir>/dim2` (checked in the e2e: region files in `dim1` after the trip).
- **Planner**: the planner worker drops its mirror on the new dimension. The main thread's `NavGrid` caches classified
  cells by coordinates only, so `!nether`'s wiring clears it on every change (`skills.nav.grid.clear()`), and the lava
  index and the spawner index forget their positions when `world.self.dimension` changes.
- **Processes**: every user process but the portal trip itself and the home return are stopped (`dropped`), the walk
  in progress is cancelled; the log says `dimension change overworld -> nether: stopped goto`. The input loop needs
  nothing: until the ack the server ignores its inputs, the `move_player` after it resets the body.
- **Per dimension** (`chat/commands-portal.ts`):
  - night shelter and sleeping only in the overworld (`NightProcess.wants` is false elsewhere; `!sleep` replies `beds
    explode in the nether`);
  - home and the shelter are overworld points: flee, guard (centred on the bot instead) and the home return do not use
    them elsewhere; `!home go` replies `home is in the overworld, ...`;
  - waypoints: overworld names stay plain, the Nether's carry `nether_`, the End's `end_` (one flat store per server,
    waypoints/store.ts). `!wp set base` in the Nether stores `nether_base`, `!goto base` there finds it; `!goto home` in
    the Nether replies `waypoint home is in the overworld, not in the nether (!overworld first)`;
  - `!top` and the `surface` goal refuse in the Nether: `top: there is no surface in the Nether (a bedrock ceiling at y
    127); use !overworld to leave` (the search would only exhaust its budget under the ceiling);
  - the End: `skills.nav.costsOverride` sets `maxDrop` 1, so the planner takes no drop it cannot climb back (the
    irreversible-drop penalty is infinite there). The planner never walks off an edge without a floor within `maxDrop`
    anyway: over the void `!goto` replies `goto: unreachable` and the bot stays on the edge.
- **The panel** shows the dimension (`v-dimension`).

## Portals

- The block is `portal` with `portal_axis` `x` (the portal spans x, a body enters along z) or `z`. It has no collision
  box. terrain/classify.ts lists it as a hazard (`danger`), so the planner never paths into or through a portal: no
  walk travels by accident.
- **Finding one**: this dimension's `portal` waypoint (`portal` in the overworld, `nether_portal` in the Nether,
  `dimWaypointName`), else the nearest `portal` block within `portalRadius` (default 64; loaded columns, then the world
  cache's marks). A waypoint that holds no portal block now is searched again; a far waypoint first gets a `near` walk
  to it.
- **Stepping in**: `PortalProcess` walks with the planner to a cell a body steps into the portal from
  (tasks/nether-trip.ts `entryCells`): in front of or behind any column of the portal (the found one first), one block
  up in front where the cell in front is a block (a step down in), or in front of or behind the frame's side (the cell
  beside an outer column: the body steps in on a slant along the frame). A cell in front whose floor has a low top
  (soul sand's 0.875, a slab's half) is stood in one down, its feet within `STEP_UP` 0.5 of the portal's floor. Then it
  steps by hand into the portal block that cell faces (forward until the body centre is within 0.3 of its centre) and
  stands still. The arrival's step out takes the same cells.
- **A fresh entry.** BDS sends a body on only after it entered the portal afresh: its box off every portal cell for a
  moment first. A step back in at once after stepping out of the arrival portal waited 15 s in vain (6 of 20 stays), and
  a step to the edge of the portal's own cell is no step off (the box stays in the cell: two waits in vain, twice). So
  every step off goes until the body centre is within 0.1 of the cell's (`stepOff`, the box checked clear of the portal
  by `touchesPortal`), and the body stays off `PORTAL_OFF_TICKS` 20 ticks before it steps in: a body in the portal steps
  off first, a body that starts within 3 of the portal waits at its cell. Where nothing in front stands but magma, the
  body steps off onto the magma sneaking (sneaking keeps magma from hurting; the grid's `perch` gives the feet there:
  `stepOffCells`). No step off goes into a cell with fire in its feet or head cell (a ghast's fireball lights the
  magma in front: stepped into, it burned the body for 8). Nowhere to step off: one wait (the body may have entered
  afresh), then the outcome is `stuck` and the trip tells the player to put a block in front of the portal.
- BDS moves the player after about 4 s in the portal (3.8 s from the end of the step in, every trip; 4.7 s from
  starting to walk 3 blocks to it in the probe). The process waits up to 15 s (`PORTAL_WAIT_MS`), then steps off and in
  once more, then gives up with the reason.
- **Arriving**: it waits for the ack (movement is ignored before it), 10 ticks, the chunks within 1, then records the
  portal it arrived in (the lowest portal block of the nearest column) as the new dimension's `portal` waypoint and the
  one it left through as the old one's, and steps out of the portal (by hand: its own cell is a hazard to the planner).
- The Nether side: BDS links to a portal within range of (x / 8, z / 8) or builds one with an obsidian platform; back
  through it, the player arrives in the original portal (e2e: within 1 block of it).
- **The arrival's place to stand** (Track NP1, `PortalDeps.fixArrival`, `!nether` / `!overworld` only): when no cell to
  step out onto exists (`entryCells` empty), `arrivalFix` picks the side (in front of or behind the portal) needing the
  fewest changes: a floor block (a throwaway) into air, liquid or fire under each column's front cell, the natural blocks
  in its feet and head cells dug, never obsidian or a portal, never a block with a liquid beside it or a gravity block
  over it. A side that needs a forbidden dig is not used; no side: the old `stuck` path. The quartz trip keeps its own
  front floor (NQ2 `frontFloors`).
- **The book** (Track NP1): every crossing calls `PortalDeps.onTrip(from, to)`; `PortalBook.trip` notes both ends
  (`samePortal`: within `SAME_PORTAL_R` of a known one is that one) and links them; the build marks `built`, the
  arrival's fix `platform`. Kept in `<server>.portals.json`, written atomically.

## Building a portal (Track NP1)

- **The frame**: `origin` is the bottom-row corner cell, the frame spans `axis` with `w` x `h` cells; corners are left
  out by default (BDS lights a frame without them). The bottom row is sunk into the floor: the inside's floor is the
  obsidian and level with the ground, so the trip's step in needs no jump (`entryCells` finds the front cells as for any
  portal).
- **The site** (`checkSite`, cheapest checks first): loaded; the bottom row's cells are natural full blocks (dug and
  replaced), obsidian or air (a resumed build) with no gravity block over them; the cells above, up to `h - 1`, are air
  or plants (dug); a front stand on at least one side, level or one up; nothing protected (`isProtected`: built blocks,
  containers, beds, ...) within `BUILD_NEAR` 2 of the frame's box, nor over it up to `ROOF_UP` 24 (a hall wider than the
  margin); no liquid touching it; no lava within `LAVA_NEAR` 3.
  `chooseSite` tries both axes for every column within `SITE_RADIUS` 8 and floor heights from 4 under to 3 over the
  target, and keeps the cheapest: digs, plus 3 for a single side, plus half the distance and the height difference.
  The refusal sums the reasons (`inside a build (40); ...`).
- **Inside a build** (Track RF31, `insideBuild`): before the search, a target with a protected block over its column up
  to `ROOF_UP`, or a protected floor (or cell) with a protected block at feet or head height on each of the four sides
  within `SITE_RADIUS`, is refused: the search alone moved the frame into the alley or the yard beside the house (Realm
  check 31). The hint is `chooseSite` with `HINT_RADIUS` 12; its `siteTarget` (the middle column one up from the sunk
  row) is said as `!portal build x y z`, and a search round it finds that frame or one a block off.
- **The time** (Track RF31, `buildSeconds`): the walk (at least 0.7 s), each dig at `carriedBreakTicks` (the best of the
  36 slots and the hand) plus 0.15 s, 0.07 s an obsidian, the scaffold 1.85 s plus its break time, the light 1.15 s;
  whole seconds under 20, else to 5. Realm check 31: 6.8 s against 25 s before (2 grass by hand, the cobblestone with a
  netherite pickaxe); BDS with no pickaxe 28 s (stone 150 ticks a block by hand, the cobblestone scaffold 200).
- **The job**: checks the site again; the obsidian short is fetched with Supply (`ensure`, the carried boxes and the
  home chests) or the job ends naming `!get obsidian`; the igniter likewise; walks in front; digs; builds the missing
  frame cells through `BuildController.ownWork` (the builder's planner and runner, so its scaffold, reach and placing
  rules), up to `BUILD_ROUNDS` 3; checks every frame cell and a clear inside; clicks the top of each bottom-row inside
  cell with flint and steel (then a fire charge) and waits `LIGHT_WAIT_TICKS` 40 for the portal blocks; a fire that
  made none is put out. `!portal stop` pauses the runner, cancels the click and the skills.
- **Never dug**: `avoidBreaking` answers `protected` for obsidian or crying obsidian beside a `portal` block, so no walk,
  the miner or `!get obsidian` takes a lit frame. The world cache keeps `obsidian` and `portal` positions
  (`KEEP_NAMES`), so the miner and `!nether` find them in columns not loaded.
- **Obsidian from lava** (`obsidianFromLava`, off): a site is a lava source with air over it, a cell beside that air with
  a whole floor block (the pour cell) and a stand one further out on a whole block with room; refused when lava is at
  the stand's feet or head height within 2 or above it up to 6; `risky` (a fire resistance potion first, when carried)
  when lava lies within 1 under its edge. The job pours (`skills.place` with the water bucket on the floor's top), waits
  `POUR_WAIT` for the sources round it to turn, fills the bucket back (`ItemClicker.useOn` with the empty bucket, 3
  tries), waits `DRY_WAIT` for the flows to dry, digs each made block that `breakBlocker` allows (so none with lava or
  water beside it: the drop would burn) and collects. A source the water does not reach stays lava. Track RF31:
  `deepCause` refuses a source when any lava at its height within `DEEP_REACH` 4 (the water's reach in the 10 ticks
  before it is taken back) has lava or no whole block under it; `deepLava` words it for the reply before the miner runs
  (Realm check 31: a pool two deep got an obsidian lid and the line blamed the place to pour from). Undug made blocks
  are the end line's cause (`left`, the dig rule's words). Track RF32: `madeCells` (the sources at the lava's height
  within `DEEP_REACH`) are asked of `madeRule` (the break rules that hold for any block: `protectedArea`, the build's
  `kept`) before the pour (`madeCause`, `madeRefusal`, `madeWords`; Realm check 32: two pours in the base made 12 obsidian
  none could dig); `pourSites` orders by risky, then the fewest made cells, then distance; a pour that left obsidian
  for a rule other than `next_to_liquid`, or tried digs and dug none of what it made, sets `noMore` (no pour after it;
  Track PF2: obsidian left only `next_to_liquid` is no reason to stop, the next site is poured: on the Realm the job
  stopped `no more pours (none of the 1 obsidian made could be dug)` and the same command 22 s later got 2 of 2; GetController's
  `mine` callback asks the miner for the rest); `LavaEnd.left` counts the made blocks still obsidian at the end.
- **The book's truth** (Track RF31, `PortalBook.check`, `portalGone`): a record whose cell is loaded and whose box
  (`GONE_BOX` 2 across, one down, `GONE_UP` 3 up) is all loaded with no `portal` block is dropped and saved; the last
  `GONE_KEPT` 4 are said by `!portal status` and marked `(gone)` on the far side's link. Track RF32: the status takes
  them with `takeGone` (each said once), which drops the far side's links to them (saved): the far side reads as a
  portal gone through with no link (Realm check 32: the gone line came on every status). Checked on each column that
  loads with a record within a chunk of it, on the status and on a preview. The build notes the `portal` waypoint it
  moved (`waypoint`, `(the portal waypoint before)`) so its line's "!portal status lists both" holds.
- Truth `portal dim x y z axis [lit]` builds the frame; setting `portal` blocks directly does not work on BDS 1.26.60
  (they vanish again in the same tick), placing `fire` inside a complete frame lights it like flint and steel.

## Nether safety

### Lava

nav/avoidance.ts: lava cells with no lava right above (a pool's surface, a flow) within 20 blocks of the bot are
avoidance sources. A feet cell with such lava at the floor, feet or head level in its column or a neighbour column
costs 60 ticks (Chebyshev distance 0 or 1), 8 at distance 2. The planner keeps a free block between the path and a lava
lake whenever there is room (e2e, a lake between the bot and the goal: every planned cell 2 blocks off the lava, the
body centre at least 1.35 blocks from it on a diagonal step around the lake's corner, 0 damage). Lava is never stood
in, swum or dropped into, and the planner never digs a block with lava (or water) beside it (`breakBlocker`:
`next_to_liquid`, nav/actions.ts). The lava cost uses lava within 20 blocks of where the plan starts; a long walk
across a Nether plain re-plans in segments, so lava farther out is seen when the bot gets there.

### Fire and the fire escape

Fire, soul fire, magma and campfires are hazards (classify.ts): never a floor, never a cell to stand in. Magma: e2e, a
strip across the way with a gap: 0 cells on magma, 0 damage. Sneaking over magma is not planned (it would need a
"sneak" move); soul sand slows (a +4 path penalty, classify.ts), soul soil is a normal floor. Netherrack is diggable (a
natural block, not protected).

The fire escape (`FireProcess`, priority 101, above flee) runs when the bot burns (`onfire`, or the body in lava) and
lost health within 3 s, its own cell is not clear and it has no fire resistance: it strikes out the fire it stands in,
tries the ways out nearest first (clear cells, water, powder snow), climbs out of lava a block deep, walks through by
hand, then drinks a fire resistance potion, then pillars; out of the fire it eats (at most once per 10 s; the server
refuses at full food) and waits for the flames to go out (about 8 s of `fireTick`). The whole rule:
[survival.md](survival.md) "The fire escape". Fire on netherrack or soul soil does not go out by itself, so a ghast's
fireball that lights the ground leaves fire where the bot stands. No water bucket: water evaporates in the Nether; the
bot carries none on purpose.

### Mobs

- **Ghasts and blazes** stay archers and flyers (combat rules unchanged: fought only in reach).
- **Piglins** are neutral: a threat only once they target the bot (`target_eid`) or hit it. A piglin (not a brute) is
  never a threat while the bot wears any golden armour piece (`wearsGold`), since hitting one turns the group. Piglin
  brutes are always hostile; hoglins are hostile.

## Mob hazards measured in the Nether

Stays of quartz mining near a portal with spawning on and the bot's own rules (test/e2e/nether-stay.test.ts
`NETHER_PROBE=stay`; the tables are in decision 0041 "Measured: stays with mobs"). The rule set for a trip was that it
is built only if the stays are safe (no death in the series, the damage bounded). They were not: three deaths, all
with the iron kit, two of them in stays that ran a trip's own bounds. The trip was built later with a rule for each
cause below ("The quartz trip").

How it was measured: a flat test server whose Nether generates as on any world (nether wastes, basalt deltas, soul
sand valleys), difficulty normal, mob spawning on for the run (set back off at its end), fall and fire damage on, fire
spreading, keepInventory on. The bot runs the live rules: guard on with a radius of 16, the reflex, the flee at 8, the
fire escape, the shield. Two kits: the live one (netherite armour, sword and pickaxe, a shield in the offhand, 16
cooked beef, 32 cobblestone) and the iron one (iron armour, sword and pickaxe, bread, the same shield and blocks). At
each site a lit portal stands on a stone platform in the overworld; `!nether` goes through and the server links or
builds the Nether side (a real arrival); then a stay of `!mine quartz_ore 5` typed again after each end, and
`!overworld`. Damage by cause and by the damaging mob from the server's own record (truth:hurtlog); the mobs within 32
from the bot's entity list. Natural spawning near a portal gave few close mobs in 5 minutes, so a second series
summoned the Nether's mobs 20 s into the stay: walkers 10 to 14 blocks off, ghasts in open air 16 to 24 off and 3 to
10 up, blazes 8 to 12 off.

The causes, and the rules that cover them:

- **A ghast's fire (both deaths at one iron site).** The fireballs light the ground, and fire on netherrack or soul
  soil does not go out; the burning (about 1 a second, through any armour) and the blasts took 17 to 20 health in 8 to
  12 s. Both times the bot stood in fire on a ledge and the first fire escape (a clear cell within 6, then wait) chose
  a cell two blocks down and did not reach it (3 and 5 escapes in a row to the same cell): the cause the fire escape's
  rework fixed (decision 0126). No rule keeps the bot out of a ghast's line or leaves when one shoots: guard ignores a
  flyer out of reach for 10 s. The trip's bounds did not save it: the bound came at health 13.8, and both ways back
  (the portal's walk, the trail) failed from the ledge. The netherite kit had no death but did not meet this case (its
  ghast stay was in a basalt delta, 3.4 damage): fire passes through armour, so the kit does not cover it.
- **Lava round the portal (the death at another iron site).** The miner never digs a block with lava beside it
  (`breakBlocker`), yet between two visits the lava within 16 of the arrival more than doubled. A second trip to a
  portal finds the ground the last one left; this portal also had no free cell in front of it on any visit, so the bot
  could not leave that way.
- **Piglins' crossbows.** Piglins turn on a player who wears no golden piece. With the live kit 1 of 17 piglins seen
  targeted the bot and none hurt it (4 were summoned within 14 and came to 0.1); with the iron kit 2 to 7 a stay
  targeted it. With a golden helmet worn in place of the iron one, at the same two sites, none of 8 targeted the bot and
  piglin damage went to 0. Why the netherite stays were left alone was not found (the kit has no gold).
- **Hoglins and magma cubes**: guard and the reflex fought them (up to 17 fights a stay); 1.9 to 5.1 damage with
  netherite, 2.7 to 7.6 with iron. Bounded.
- **Blazes**: two summoned 8 to 12 off, no damage. **A fall**: 4 once (a drop the miner took).
- **The way back.** In 1 of 11 live stays the portal's walk found no way: the miner had left the bot in a shaft in a
  basalt delta, 6 under the portal and 16 off it, and each walk ran 3 plans of about 100 000 nodes that reached the
  unloaded world (3 of 3 walks from that cell failed). Four short walks back up the way it came reached the portal and
  `!overworld` went through (1 of 1). At one iron site the server-built portal had no standable cell in front of it
  (`no free cell in front of the portal`) on all three visits: no walk helps there. In 4 of 13 returns the server sent
  the bot to a portal of its own 130 to 190 blocks from the one it left (these test portals do not stand at matching
  coordinates; an owner's linked pair does).
- **Not seen**: a lava fall, a burn from lava under a mined block, a wither skeleton or a blaze near a fortress, a
  bastion, piglin brutes, a crimson forest's piglins turned by a hit.

What a trip needed before it was built: decision 0041 "Open points: a Nether trip for experience"; what was built:
its addendum and "The quartz trip" below. The harness keeps the stays (`NETHER_PROBE=stay` with `STAY_KIT`,
`STAY_SUMMON`, `STAY_GOLD`, `STAY_BACK`) and runs the trip itself with `STAY_TRIP=1`.

## Quartz for experience

Nether quartz ore pays 2 to 5 points (4 to 10 uses) an ore with any pickaxe, the most of any common ore after diamond,
and the Nether is full of it. What the bot does there today: it goes through a portal with `!nether` and back with
`!overworld` (the trip records both portals as waypoints), walks with the Nether's costs, escapes fire and lava burns,
and treats ghasts, blazes, piglins and hoglins as above. The miner works there as anywhere (`!mine quartz_ore 5`), and
`!mend`'s ore source looks at the loaded blocks within 24 of the bot (quartz counted at 3.5 points an ore), so a
`!mend` typed in the Nether near quartz mines it already. Quartz paid 3.3 to 3.9 points an ore in the stays, 195 to 303
points in a 5-minute stay with the live kit (about 400 to 600 uses). The counts near sites: decision 0110 "Measured:
Nether quartz". From the overworld the quartz trip goes there for it (below, `mendNether`).

## The quartz trip

`mendNether` (off by default) makes a trip to the Nether a source of experience for `!mend` and the mending by itself;
`!mend nether [<piece>] [minutes]` starts one now. The rules are pure functions in tasks/nether-trip.ts, each from an
open point of decision 0041; the job is `NetherTripProcess` (tasks/process/nether-trip.ts), one user process from the
first step to the last:

1. **Refused before anything moves**: not in the overworld, no `portal` waypoint in the overworld, nothing to mend
   (`!mend nether elytra`: that piece; a kind names a piece too, `pickaxe` the netherite pickaxe: skills/survival/
   mend.ts `pieceIs`), health or food under 14 (`NETHER_BELOW`), no pickaxe, no golden armour piece (`goldPlan`), an
   elytra worn that is not the piece, one carried with no chest at home in reach. `!mend nether` and the mend job's
   step ask the trip first (`NetherTripControl.refusal`) and say a refusal alone, with no job started: a refused trip
   started as a job said it went first and left a failed job behind as an away note (Realm check 16).
2. **The elytra stays home** (`strayElytra`, point 7): every elytra carried but the piece being mended goes into the
   chests at home (logistics.ts `park`); with no chest at home in reach the trip is refused. After the trip the very
   items parked are taken back (`supply.ensure` from home with a `pick` that accepts only a stack `sameStack` as one
   parked: its name, damage, enchantments, prior work and given name), as many as were parked: one take per identity
   (`fetchOwed`, Track RF33; one take that accepted any of them took 3 spares like the parked ones in slot order, left the
   Mending one owed and then took it too: 4 carried for 3 parked). Before, any elytra came
   back and only one: on the Realm the spare at 58 of 432 came back and the Mending one at 432 stayed in the chest, and
   of two parked one came back. The uses of the Mending items parked leave the trip's count (`countAway`): the end
   line's uses are the named piece's own, never below 0 (before, every Mending piece was summed and an elytra parked
   made `netherite_pickaxe +-432 uses`).
   Track EC1 (decision 0175, `netherEnderSpares`, off): before the park, the elytras `enderRefusal` allows (no Mending,
   not the one the flight kit flies with) go into the bot's ender chest (`NetherTripDeps.enderSpares`, `EnderOps.put`);
   they stay there, so they are neither parked nor owed. The Mending elytra is parked as before and never goes into the
   ender chest.
   Track RF19: what the park moved is on a note (tasks/process/nether-owed.ts `OwedLedger`) from the moment it left the
   inventory, kept in a file beside the queue's (`<server>.parked.json`, written at each change). Every end in the
   overworld with the body still the job's takes it back first (`takeBack`, `endBack`): a trip that never left (its
   walk to the portal cut short), a refusal after the stow (no golden piece came out of the chests), a park that moved
   only some. What a stop, a death, an end in the Nether or a restart leaves at home stays on the note, and the end
   line says so (`; the elytra stays in the chests at home (taken back when I am home)`). The return chore
   (`ParkedReturn`, auto at chore rank, no setting: the items are the bot's own kit) takes the very items back when the
   bot is in the overworld with the chests at home in reach, no command, no other process at work, no `!mend` job and
   no hostile that keeps a chore off; an owed item carried again (given by hand, `!elytra`) settles the note with no
   walk; five takes in a row that bring nothing back (2 minutes apart) give the note up with a warning.
   Track RF21: an end in the overworld out of the chests' reach (`homeChestReach`: `homeChestRadius` + 8 across, 16 up
   or down) walks home first (`takeBack`: a walk to within 3 of the home point, as the trip's walk home), then takes the
   items back; before, the take gave 0 from there (`fetchIds` asks the chests only in reach) and a `!mend stop` 39 off
   on the walk to the portal ended `0 of 1 elytra taken back`, the elytra at home for almost 3 minutes. The return chore
   walks home too (`walkHome`) when the bot is idle in the overworld out of the chests' reach and within
   `OWED_WALK_MAX` 256 of home (pve.ts JOB_HOME_MAX's bound: a far site is left to the owner), and `!stop`'s 5-minute
   quiet does not hold it (`Process.outranksQuiet`, tasks/process/manager.ts `quietHeld`): the flight kit owed outranks
   that window, but never a command or a job (it stays at chore rank, waits for no user process, no `!mend` job, no
   other process at work), and the quiet still holds it when it was the one in control at the `!stop` (the owner
   stopped that very work). A walk that does not get there is tried again 2 minutes later and is no miss (the items are
   still at home). `!stop`'s reply says what is owed (`ParkedReturn.note`: `; the elytra stays in the chests at home: I
   take it back first`, or `(taken back when I am home)` from farther than that or the Nether; several items: `3 elytra
   stay in the chests at home: I take them back first`, `owedStays`), and so does the typed
   `!mend` job's end line after its trip (`NetherTripReport.left`: `mend: nothing mended in 10 s; stopped: stopped
   (!stop); the elytra stays in the chests at home (taken back when I am home)`). The trip's own line says the stop
   once, in the manager's words (`ended: stopped by the owner`; before, `ended: stopped (stopped)`). Track RF22: the
   trip's lines say what is owed in the return chore's words (`NetherTripDeps.owedNote`, `ParkedReturn.note`), so the
   trip's end line and `!stop`'s reply in the same second agree (on a Realm the reply said `I take it back first` and
   the trip's line `(taken back when I am home)`, and the chore walked home for it at once). On a Realm the
   chore's trip parked the real elytra, a typed `!mend` cut its walk to the portal, the trip ended `failed` before its
   fetch step, and the bot had no elytra for 46 minutes (`no elytra; spares: 2 at home`). The pause of a park is
   covered too: the stow is not done again for an elytra no longer carried, so before, a pause there lost the items
   from the fetch. No other job parks an elytra (the build's upkeep parks set-aside Mending pieces but never the
   elytra, tasks/process/repair.ts).
   One golden armour piece is never junk while the bot has no other (skills/inventory/junk.ts `goldKept`: the one the
   trip would wear), and `!unload` keeps it carried while none is worn (skills/home/unloader.ts `gearKept`): `!unload`
   threw the trip's golden helmet away as spare against the netherite helmet worn, and the next trip was refused for
   no gold. Track RF17: golden armour in the chests at home or in a carried box no longer makes the carried piece spare
   (`CoverPiece.away`; on a Realm `!unload` threw the carried golden helmet away twice with six in the chests at home,
   where the trip does not look); a piece worn or a second carried one still does, and a chest's own golden pieces
   are judged as before. A trip with no golden piece carried or worn takes one out of the chests at home
   (`goldFetch`: the piece there that costs the least armour where it goes; the `gold` phase, the home withdrawal),
   logs `nether trip: the golden_helmet taken out of the chests at home` and wears it; it is refused only when the
   home has none either.
3. **Gold on** (`goldPlan`, point 4): a golden piece already worn is enough; else the carried golden piece that costs
   the least armour where it goes (`armourScore`: a golden helmet for a netherite one costs the least) is put on with a
   pin (armour.ts `wearSlot`: the armour pass leaves it), and the piece it replaced goes back on after the trip. A wear
   refused (the armour pass after a fight holds the armour: 1 of 30 stays) is tried again 20 ticks later, 3 times at
   most; then the gold's pin goes (`unpin`) and the armour pass puts the best piece on.
4. **There** (point 7): the portal trip (`PortalProcess`) runs as the job's own step, not a process of its own: the
   walk to the portal is a plain walk (no flight), a pause pauses it and a resume goes on with it. The dimension
   change keeps the trip (chat/commands-portal.ts: the rule that stops every user process on a change spares it).
5. **The arrival** (`arrivalCheck`, point 3): back at once when the body burns, when fire is within 3 blocks of the
   feet, or when the portal it arrived in has no cell to step in from (`entryCells` with only cells known to stand).
   The way back steps off the portal for 20 ticks and in again ("A fresh entry" above); a portal with nowhere to step
   off ends the trip `stuck`, in the portal: `I am in the portal at x y z in the Nether with nothing to stand on in
   front of it: put a block in front of it, then say !overworld`.
6. **The stay**: first the columns within 24 of the portal are waited for (`groundMissing` over `World.isLoaded`,
   looked at every 10 ticks for at most 400: `GROUND_WAIT_TICKS`): the portal's own wait covers the columns round the
   body only, and on the Realm the search ran 1.2 s after the arrival with the columns still coming, found nothing and
   called the portal mined out on both trips. A search that finds no ore while a column is still missing ends the stay
   `no quartz found ... (n of m chunks round it never loaded)` and is not `minedOut` (the report's own field; before,
   the wiring read `minedOut` off the end's words). The hand stages the piece (tasks/mend-hand.ts `stage`: in the hotbar
   for the whole stay, held at each break: `digPredict` preselects it, `afterOre` holds it for the orbs). The quartz
   within `NETHER_RADIUS` (24) of the portal, with an open face (skills/mine/seen.ts `isExposed`: a walk reaches it
   without digging) or buried (Track NQ2, "Digging to quartz" below: priced 4 blocks farther), nearest the body first;
   an ore with lava beside it or above it, gravel or sand on it, or a fortress or bastion block
   (`STRUCTURE_BLOCKS`) within 12 is skipped. Each ore: a walk to it (`getToBlock`, 400 ticks and at most 48 blocks of
   flat walking: decision 0127 `maxWay`), the dig with the right tool, the hold, the pickup. A dig that fails drops
   that ore; a walk that fails drops it and the ores within 2 of it, its vein on the same cliff (`nether trip: quartz at
   x y z left with 4 ores by it (the walk: unreachable)` in the log): unbounded, each unreachable ore of the first stays
   cost a search of the loaded world, 12 to 26 s, 9 of 16 ores at one site.
7. **The stay ends** (checked before each ore and every tick, also while survival has the body): a ghast that aims at
   the bot within 64 or a ghast's fireball within 12 (`ghastCheck`, point 1; Track NQ2: a blaze that aims at it within
   48, `BLAZE_NEAR`, or a blaze's small fireball within 12, the same); the bounds (`stayCheck`, point 6): the
   piece mended, health or food under 14, a flight on foot, a fire escape, more than 32 blocks from the portal (24 and
   8 of slack: a chase, a fall), the time (3 minutes by default, 10 at most). A walk or a dig under way is cancelled,
   and a dig to an ore goes no further (Track NQ2, `halted`: no nearer walk, no tunnel dig or step after the end; a
   ghast aimed at 8 blocks while a walk near an ore was under way, and the bot dug on down two steps into its fire and
   died there). The look at a dig's opening still runs, and so do the climb's digs on the way back.
8. **Fire resistance** (point 1): at the first burn with a fire resistance potion carried, the walk or dig under way
   stops and the stay drinks it first; the fire escape drinks first too while the trip is in the Nether
   (`FireProcess.drinkFirst`).
9. **No edge over a lava sea** (`lavaEdges`, point 7): while the trip is in the Nether the planner prices as lava the
   air over the lava cells the lava index keeps, up to 48 above them, where it lies beside a cell a body stands in
   (`Avoidance.edges`, worked out again when the lava index scans, over 12 blocks above and below the body): a walk
   keeps a block off an edge that drops into lava as it does beside a lava lake (60 ticks beside it, 8 one further).
   And no drop the walk cannot climb back (`stayCosts`: the planner's `maxDrop` 1 while the trip is in the Nether, as
   in the End, so no long falls either): with `allowBreak` and `allowPlace` off (the defaults) a walk neither digs a
   stair nor pillars, so a drop of 2 or 3 into a pit had no way back; the first stays of the built trip measured it (a
   crimson forest's canopy, the walk down 10 blocks to the ores, then `unreachable` back to the portal and the trail's
   hops failing for 3 minutes). Track NQ2: `maxDrop` is the trip's `dropAllowance`: up to 3 (no fall damage) while the
   throwaway blocks carried cover a pillar from the feet back to the portal's level and the drop, 4 to spare
   (`DROP_SPARE`, the miner's `PILLAR_SPARE`); 1 without them.
10. **Back** (point 5): with the tunnel view (Track NQ2) the climb to the portal's level first, from feet under it
    (skills/mine/tunnel.ts `climbTo` with `pillarFirst`: the bounded walk, a pillar of the blocks carried, a staircase
    dug up, its walks digging nothing and its digs the trip's safe digs: `climbed by a pillar of 4 blocks` in the end
    line); then the portal trip to the overworld; when its walk finds no way (`could not reach the portal`), the
    body walks back along the trail (`Trail`: a point every 3 blocks where it stood, the newest first) and the portal
    trip runs again once. Then the gold off, the walk home (when the trip started within 160 of home), the elytra back.

A death or `!stop` ends the job where it is (the end line says `I am in the Nether at x y z (!overworld takes me
back)` when it is there); `!mend stop` and the end of a `!mend` job's time ask it back (`wrapUp`): before the crossing
it ends, in the Nether the stay ends and it comes back. Track RF20: before the crossing means any step up to the walk
to the portal: the walk (the portal trip's `find` and `walk`) is stopped at once, nothing more is parked or put on, the
gold comes off and the elytra parked comes back out of the chests before the trip ends (`mend nether: ended before the
crossing: !mend stop`, and the reply `mend: the trip to the Nether ends before the crossing`; Track RF22: with the
elytra parked and the chests out of reach the reply says the walk home first, `mend: the trip to the Nether ends before
the crossing; walking home for the elytra first (43 blocks); autoMend waits 10 min (!mend starts it again)`,
`homeWalkNote`); a body already stepping
into the portal or waiting in it crosses and comes back at once. On a Realm a `!mend stop` 1 s after the park was
answered `coming back`, and the trip walked 188.7 blocks and crossed first. The job's result (`outcome`, decision 0150)
is the trip's own: done with its end line's words; a stop as every stopped job, except one that leaves an item in the
chests at home, which is said with it (`nethertrip: failed: stopped by the owner; the elytra stays in the chests at home
(taken back when I am home)`; before, `nethertrip: failed: failed (dug 0)` and the elytra said nowhere in the game).

**As a source** (tasks/process/mend.ts, tasks/xp-plan.ts): with `mendNether` on, in the overworld and with the
`portal` waypoint known, the mend job's state carries the trip (`MendSourceState.nether`), and `netherOffer` prices it
as the other sources are priced: 33.5 points a minute reaching the piece (`XP_NETHER`: 50 picked up a minute, a little
under the 60 the digging trips measured, empty ones included; 0.67 of them reach the piece, the trips' own share, NQ1
and NQ2 alike) after a setup of the walk to the portal and back (`walkSeconds`) and two crossings of 12 s, at most 67
points (`tripPoints` 100 picked up, the measured average of 20 digging trips to new portals: 108). Before Track NQ2:
34.4 a minute (40 x 0.86, the overworld mine's share), at most 103 (120, the most one walking trip brought). The
planner (the chore's and a `!mend` typed) takes it only when it is the fastest; a typed `!mend` keeps its own order for
the rest (the trip is weighed first and taken only when the planner prices it fastest of every source at hand). A trip
that would be refused is offered with why (`sourceRefusal`: no golden piece, no pickaxe, the bounds, the last trip
through this portal ended with no quartz left within 24 over loaded ground (Track NQ2: dug to as well) less than
`NETHER_MINED_OUT_MS` (30 minutes) ago, one ended less than 10 minutes ago without mending: `NETHER_AGAIN_MS`), so it
is never chosen (a typed `!mend nether` still goes). Track RF22: the end `no more quartz I could reach from where I
stood` (Track RF18: ores left from away from the portal, no `minedOut`) is one of those 10 minutes and says so
(`NetherTripReport.unreached`: `the last trip, 1 minute ago, reached no more quartz from where it stood (it mined 4
quartz); offered again in 9 minutes`); `no more quartz within 24 blocks of the portal` is `minedOut` (every ore within
24 dug, left for itself or failed from the portal's area, as on a Realm: `34 quartz ores within 24: 34 failed or left`).
The last trip's end and each portal's history are kept by place (`PortalMemory`, tasks/nether-trip.ts: a waypoint
within `SAME_PORTAL_R` 8 on each axis is the same portal): the arrival back records the portal block found near the body
(portal.ts `onArrival`), one of the frame's, so the waypoint moves between trips, and both were kept by its exact cell.
On a Realm the waypoint went from z 31 to z 32 and the chore chose the same portal 1 s after a trip ended `no more
quartz within 24 blocks of the portal`: neither refusal could match.
Track RF18: the mined-out refusal ends after its 30 minutes (it
lasted until a restart) and the portal is offered again at its trips' price (`portalPrice`: an empty trip lowers it),
and it says what the last trip mined, not what is left: `the last trip, 3 minutes ago, found no more quartz near the
portal (it mined 41 quartz); offered again in 27 minutes` (it read `(the last trip: 41 ores)`); a
trip's own mend before a flight (decision 0110, Track XP2) never offers it. The chore hands the body to the trip (it
runs as its own job); a typed `!mend` waits for it
and goes on with its other sources.
Track PF1: the wait grows and outlives a restart. On a Realm the mend chore took 10 trips in one afternoon to a portal
with no quartz left (7 ended `no more quartz within 24 blocks of the portal`, about 112 s each): the memory lived in the
process and five deploys cleared it, and the 30 minutes alone let the chore go back twice an hour. Now a portal's run of
mined-out trips (`outRun`, reset by a trip that brings quartz) sets the wait, `netherMinedOutWait(run)`: 30 minutes,
doubled for each further trip, at most `NETHER_MINED_OUT_MAX_MS` (24 hours); the refusal names it (`offered again in 2
hours`, short `mined out, offered again in 2 h`). A trip that ends with no quartz and no stay (stopped on the way, no
entry) leaves a running wait as it is. The memory (the last end and each portal's history and run) is saved on each end
to `<server>.trips.json` beside the owed note (nether-owed.ts `tripsFileOf`, `loadTripsFile`, `saveTripsFile`: version
1, anything else is warned and dropped) and read when the wiring is built; its times are wall-clock times
(`Date.now()`), so a wait goes on across a restart. Replayed on that afternoon's ends: 3 trips to the portal instead of
11 (336 s instead of 1232 s).

**Priced by its portal's trips** (Track NQ2, `portalPrice`): each trip that reached the Nether adds its stay, the points
it picked up (every Mending piece's uses gained, halved, and the bar's) and those that reached the piece to its
overworld portal's history (`addTrip`, kept by the wiring for the bot's run, by the `portal` waypoint's place: Track
RF22's `PortalMemory`). The next offer
through that portal blends the default as one trip with them: points a minute picked up `(tripPoints + picked) /
(tripPoints / pickedPpm + stay minutes)`, the share to the piece `(tripPoints x share + piece) / (tripPoints + picked)`,
the points a trip `(tripPoints + picked) / (1 + trips)`; the cap and the rate follow. Two trips that brought nothing put
a third of the default on the next; a new portal keeps the default.

### Digging to quartz (Track NQ2)

NQ1's trip mined only the ores a walk reaches with no dig and no drop over 1: 21 of its 40 trips to new portals brought
nothing, 15 of them because no ore with an open face was in reach. With the tunnel planner's view in its deps (the
miner's, skills/mine/wire.ts `minerTunnelWorld`: the navigator's grid and break rules) the stay digs to buried quartz:

- **The ore**: buried ores are candidates as well as those with an open face (an ore no bounded walk reaches is dug to
  as well), under the same rules (no lava two above, no structure near) and `netherDigRule` on the ore itself.
- **The way**: the miner's direct tunnel (skills/mine/tunnel.ts `planTunnel`, `stairs`: a 1-wide staircase, a block of
  height a step at most, ending in reach of the ore and in sight of it, or at another quartz as the next block, mined
  first) from where the body stands, at most `TUNNEL_MAX` 32 blocks dug (the miner's `mineTunnelLen`); a longer one,
  or none, is planned again from a walk to within 3 of the ore, else within 6 (`NEAR_ORE`: an ore in a cavern's wall
  over the floor has no stand within 3; the first build's live trips left 77 ores so in 6 of 10 trips, each with the
  ores within 2 of it); no walk near it at all leaves the ores within 2 of it too. Every cell is planned under the
  trip's dig rules on top of the navigator's. The plan starts in the cell over the block stood on (on soul sand, top
  0.875, or a slab, the cell over it: a soul sand valley's portal had the body's feet in the soul sand's own cell). A
  plan that ends at another quartz the dig rules refuse is no way in (the final stays: that quartz was left instead of
  the ore each time and the ore picked again, 501 times in 48 s until the stay's 512 rounds ran out); and an ore picked
  `ORE_TRIES` 3 times without being mined or left is left, whatever kept it.
- **Each dig** (`safeDig`: a tunnel's block, a block in the eye's line to the ore, the ore): `netherDigRule` on the live
  world right before it: the block and all six of its faces loaded, no liquid in it or on any face (above, below, the
  four sides), nothing above it that could fall into the gap (gravel, sand, red sand, concrete powder, an anvil; soul
  sand too, by the owner's rule, though it does not fall in the game); no open fall under it where a body could be
  (`fallUnder`: the cell over it open, so it is the floor of a cell one stands in, the bot's own or the one beside it,
  or a cell beside it open on a solid floor; then more than `FALL_OPEN` 2 open cells under it, one not loaded, or a
  liquid or fire at the bottom refuse it; a block in a ceiling or a cliff face with nothing to stand by it is dug as
  before: the final build's iron series dug a quartz in the floor beside the stand over an open fall of 44 onto lava,
  and the bot went down the hole and died); then the navigator's break rules (protected, built). After the dig, 2
  ticks later, the opening is looked at again (`lavaOpened`).
- **Each step in** (`stepRule`, before the walk into a dug cell, a walk that digs nothing): the feet and head cells open
  (no box) and dry, nothing burning, the floor a loaded solid block that is no hazard (magma): no open fall below a dug
  cell.
- **Lava opened**: a liquid in the opening or beside it after a dig: a throwaway block goes into the opening at once
  (`place`: the bot's throwaway kinds, cobblestone and netherrack), the body walks back to the trail's newest point 2 or
  more from it, and the ore and those within 4 of it are left. Not closed (no block): the stay ends `a dig opened onto
  lava at x y z and it could not be closed`. Counted in the report (`lava.opened`, `lava.closed`).
- **The way back**: the climb before the portal's walk (item 10 above) and the deeper drops while the blocks cover a
  pillar (item 9). The trail stays the fallback; walked back it cuts its loops (`Trail.back`: from a point the way goes
  on before the oldest point on the same level within `TRAIL_STEP` 3; a stay that walked out and back between ores had
  its trail walk one stretch 3 times). The place skill puts a block into crimson and warped roots and nether sprouts
  as into grass (place.ts `REPLACEABLE`; the navigator's own list had them, so it planned blocks the place skill
  refused): under a portal's platform over a warped forest floor the pillar's place was refused `occupied` on each
  try (the refused cell is not logged; the floor where the climb began had 17 warped roots and nether sprouts, probed
  on the server afterwards), then no staircase (the platform's obsidian is kept) and the trail ran out of time.
- **A block in front of the portal**: an arrival portal with no cell to step in from (entryCells: none) gets a
  throwaway block in the floor cell under an open front cell (`frontFloors`: the cell in front of or behind a column
  and the one over it air, the floor cell air, held by the frame's bottom beside it; nearest first, at most 4 tried),
  and the arrival is checked again; the block is a kept cell, never dug. Before, such a portal sent the bot back at once
  and held it there (`stuck`): the measured series met one whose front fell 2 to a basalt floor. The report's `front`.

The report says the blocks dug, the ores dug to, the openings and the climb; the end line `28 quartz (9 dug to)`. When
no ore is left the log counts the quartz within 24 by what left each (`nether trip: no ore left: 41 quartz ores within
24: 30 failed or left, 6 lava by it, 5 lava beside it`), the one-line answer to why a portal was called mined out.

**Mined out only from the portal's area** (Track RF18). An ore is left for where the body stood when it was picked
(the tunnel from there longer than 32 blocks or crossing a refused block, the walks near it unreachable from there) or
for itself (picked `ORE_TRIES` times, a dig by it that opened onto lava). One picked while the body stood more than
`PORTAL_AREA` (4) blocks along the ground or 2 in height from where the stay began (the step off the portal) is kept
apart (`failedAway`); when no ore is left and some were left that way, the stay goes back to the portal's area (the
climb to the portal's level, then a walk to where it began, `REGROUP_TICKS` 600 at most) and judges them again from
there, `REGROUPS` (2) times at most (`nether trip: 12 ores left from where I stood (23 107 -11, 16 blocks from the
portal): back to the portal to judge them from there`). The portal is `minedOut` only when every ore left was left for
itself or from the portal's area; with ores still left from away (the walk back failed, or the returns ran out) the
stay ends `no more quartz I could reach from where I stood (n ores left away from the portal)` and the next trip goes
on. The log's count says them apart (`left from away from the portal`). On a Realm the first trip mined a vein down
from the portal into a pocket 16 blocks off, judged the 277 other ores within 24 from there (tunnels of 44 to 105
blocks, walks unreachable) and called the portal mined out; the next trip, 25 minutes later, dug 37 of them from the
portal in 2 minutes, among them one the first had left as `a tunnel of 79 blocks`.

### The trip's stays measured

test/e2e/nether-stay.test.ts `NETHER_PROBE=stay STAY_TRIP=1` on the same test server and kits as "Mob hazards measured
in the Nether" (a Mending elytra carried as the piece, a golden helmet carried): at each site the stay is one `!mend
nether` trip from the platform in front of the overworld portal (gold on, through, the stay, back, gold off), a
3-minute bound, and the Nether's mobs summoned 20 s into the stay as before (2 ghasts, 4 piglins, 3 hoglins, 4 magma
cubes or 2 blazes by site; a ghast with no open air round the portal is not summoned, and a stay that ends before 20 s
meets none). Each site is a new portal, 2400 blocks from the last, except the series that went back to the live kit's
first ten (their reachable quartz already mined).

| Series | Kit | Stays | Deaths | Damage: most in a stay (by) | Lowest health | Points (a stay) | Quartz | Stay, trip s (mean) | Back through the portal | Waits of 15 s in vain |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| before: Track N2, no trip (`!mine quartz_ore`) | iron | 8 | **3** | 30.2 (burning 19, fireballs 11.2); lava 19.9; piglins' crossbows 15.1 | 0.8 | 0 to 154 | | 160 to 180 | 3 of 8 (3 deaths, 2 no free cell in front) | |
| before: Track N2 | live | 11 | 0 | 5.1 (hoglins); a fall 4; fireballs 3.4 | 16 | 104 to 303 | 51 to 80 (natural) | 160 to 300 | 6 of 11 (4 by another portal, 1 no way to it) | |
| the trip, first series | iron | 10 | 0 | 0 | 20 | 224 (22.4) | 66 | 23.1, 46.1 | 10 of 10 | 3 |
| the trip, first series | live | 10 | 0 | 0 | 20 | 114 (11.4) | 32 | 11.2, 38.7 | 8 of 10 (2 held in the arrival portal: soul sand, magma in front) | 10 |
| a fresh entry, a low front, magma sneaking; the same portals | live | 10 | 0 | 8 (burning 7.8: the step off onto magma into a fireball's fire) | 13 | 171 (17.1) | 45 | 14.5, 35.6 | 10 of 10 | 0 |
| no step off into fire, the gear back; new portals | iron | 10 | 0 | 9.2 (two hoglins) | 12.8 | 399 (39.9) | 106 | 38.3, 59.1 | 10 of 10 | 0 |
| the same; new portals | live | 10 | 0 | 1.8 (a fireball) | 18.2 | 135 (13.5) | 28 | 8.1, 28.2 | 10 of 10 | 0 |
| NQ2: digging to buried ores, new portals | iron | 10 | 0 | 9 (blazes: burning 4, fireballs 5) | 12 | 912 (91.2) | 272 | 105.1, 133.3 | 9 of 10 (1 portal with no cell in front) | 0 |
| NQ2: the same | live | 10 | 0 | 21.3 (blazes: burning 16.8, fireballs 4.2) | 7.1 | 1258 (125.8) | 338 | 111.9, 142.9 | 10 of 10 | 0 |
| NQ2: tunnels of 32, a walk within 6, a block in front | iron | 10 | **1** (lava: a floor ore dug over an open fall of 44) | 21.1 | 1.8 | 1368 (136.8) | 376 | 144.5, 182.5 | 9 of 10 | 1 |
| NQ2: + the open fall rule | iron | 10 | 0 | 21 (blazes: burning 16) | 3 | 1276 (127.6) | 351 | 133.5, 166.1 | 10 of 10 | 0 |
| NQ2: + blazes end the stay | live | 10 | **1** (fire: a tunnel dug on after a ghast ended the stay) | 26.9 | 0.1 | 1019 (101.9) | 298 | 101.1, 131.5 | 9 of 10 | 0 |
| NQ2: + the stay's end stops the digs, a refused end | iron | 10 | 0 | 13 (a blaze: burning 8, fireball 5) | 10 | 1424 (142.4) | 387 | 144.5, 207.0 | 9 of 10 (the pillar refused `occupied` under its platform) | 0 |
| NQ2: + roots placed into, the trail's loops cut | live | 10 | 0 | 1.8 (a ghast's fireball) | 18.2 | 1650 (165.0) | 462 | 153.0, 188.6 | 10 of 10 | 0 |
| NQ2: the same; the site not back, again | iron | 1 | 0 | 3.1 (a ghast's fireball) | 16.9 | 0 | 0 | 23, 37.2 | 1 of 1 (a ghast ended the stay on the platform) | 0 |

50 trips, no death; the bot came back through the portal 48 times and was held in its arrival portal twice before the
fresh-entry rule. The yield is the trip's price: of 40 trips to new portals 21 brought nothing: 15 found no ore that a
walk with no drop over 1 and no digging reaches within 24 blocks (3 to 62 ores with an open face round the portal, the
walks to them `unreachable` within the 48-block bound), 2 went back at once among fires, 2 were held in the portal
(before the fresh-entry rule), 2 ended at once for a natural ghast aiming from 24 and 27 blocks. The best brought 117
points (22 quartz in 52 s), 22 a trip on average; while ores lasted it picked up 59 to 106 points a minute, and a
median of 0.8 of them reached the piece (0.17 at a site of fights: the sword is held). Unit: test/unit/nq1.test.ts.

Track NQ2's rows (digging to buried ores; the same mobs and bound, each a new portal): 70 trips, 2 deaths, each before
the rule it made (the open fall under a floor ore; the stay's end stopping the digs). The two rows before the last, the
final source: 20 trips, no death, 154 points a trip (iron 142, live 165; NQ1: 22), 1 with nothing, picked up 59 and 65 a
minute of the stay, 0.59 and 0.67 of them to the piece; damage by cause in all 20: fireballs and arrows 12, mobs' hits
11.8, burning 8. The way back: 19 of 20 through the portal, 9 after a climb (pillars of 1 to 4 blocks, stairs of 3 and
55 blocks dug); the one not back is the pillar refused under its platform above (its site again on the final source:
back through the portal, but the stay never left the platform, its reachable ores mined the first time, and a ghast
ended it at 23 s, so the climb was not met again). The trip with nothing stood on a platform in the air over a soul sand
valley (340 ores within 24, no way down it could climb back), and a second soul sand valley left most of its ores under
soul sand (19 quartz). No dig opened onto lava in the 70 trips: the face check refused each block with lava beside it
first (the close is proved by the unit cases). Two blaze sites before the blaze rule (21.3 and 21 damage, lowest health
7.1 and 3) made it; with it the blaze sites took 0 to 13. Unit: test/unit/nq2.test.ts.

## The End dimension

Dimension 2, the void below. `maxDrop` 1 (above); endermen rules unchanged (neutral); no dragon logic (the e2e removes
the dragon with `/kill`). `!nether` / `!overworld` from the End reply that the exit portal is not handled.

### The end credits

Walking (or being pushed) into the End's exit portal makes the server start the credits: `show_credits {
runtime_entity_id, status: 0 }`. A real client plays them and answers `status: 1`; until that answer the server keeps
the player parked in the portal block and kicks it with `invalid_command_request_packet` for any slash command (seen on
a Realm: every `/me` reply kicked the bot, and each rejoin landed in the same portal, so it looped). The server starts
the credits again on every join while the player stands in the portal.

`world/credits.ts` (CreditsWatcher, owned by the World) answers the start at once. The server then moves the player to
the Overworld spawn the way it does after a death (a respawn, then `change_dimension`), so the respawn handler logs a
death with cause unknown and moves the `death` waypoint to the portal. While the credits show (until
`change_dimension` or `start_game`, at most 30 s), `Chat.slashHold` sends replies as plain chat. Whatever triggers it, a
kick whose reason matches `invalid_command_request` turns the slash route off for 10 minutes across the reconnect
(chat.ts `COMMAND_KICK`, `KICK_OFF_MS`). This is measured on the Realm only; there is no BDS e2e (it needs a killed
dragon or a placed exit portal).

## Truth commands (packs/truth/src/nether.ts)

`dimension name`, `dimtp name dim x y z [yaw]`, `dblock dim x y z`, `dset dim x y z typeId`, `dfill dim x1 y1 z1 x2 y2
z2 typeId` (32 768 blocks max), `dfind dim box pattern [max]`, `portal dim x y z x|z [lit]`. `dim` is overworld |
nether | the_end (or 0 | 1 | 2). The core commands keep working in the overworld only.

## Tests

- unit: `test/unit/world/dimension.test.ts` (rules, names, the watcher with the recorded shapes, the World's reset),
  `test/unit/nether.test.ts` (lava costs and a planned detour, LavaIndex, fire escape, BurnWatch, FireProcess, portal
  helpers and a whole trip on a fake world, piglins and gold, the afk registry in the Nether and the End),
  `test/unit/nq1.test.ts` (the quartz trip: each rule, the portal walk's cells, a fresh entry on a fake portal that
  takes one only after 10 ticks off it, magma stepped off onto sneaking, `stuck`, the fire escape's potion first, the
  lava edges in the planner, the trip as one job on a fake world with a portal in both dimensions, the gear back, the
  source in the mend planner with its cap, the registry's dimension rule and `!mend nether`),
  `test/unit/nq2.test.ts` (Track NQ2: each dig rule, the step in, the lava opened and closed or not, the drop allowance
  and the climb by a pillar, the portal's price from its trips, a buried ore dug to on a fake Nether of netherrack with
  the portal's frame and floor kept, and the five faults of Realm check 16: a world round the portal that loads late,
  the very elytra parked fetched back, the golden piece kept, `!mend nether pickaxe`, the uses of the piece alone),
  `test/unit/rf19.test.ts` (Track RF19: the elytra taken back whichever way a trip ends, the note across a restart and
  the return chore, a typed `!mend` that adopts the chore's trip, `!mend stop`'s hold, no source not worth the time),
  `test/unit/rf20.test.ts` (Track RF20: `!mend stop` during the walk to the portal, the trip's result after a stop,
  `!mend status` while held, the end line's needs, the phantom warning's words),
  `test/unit/rf21.test.ts` (Track RF21: the walk home before the take after a stop out of the chests' reach, the return
  chore's walk home and the quiet, the stop's and the typed job's lines),
  `test/unit/np1.test.ts` (Track NP1: the frame's cells and the words, sites on flat ground, slopes, a low and a tall
  cave, inside a build, by water and lava; the arrival's fix over lava and in a wall; a lit frame never dug; the build
  job on a fake world, short, unlit, resumed; the preview lines; pour sites and the lava job; the book and its file);
  the fake worlds of both are in `test/unit/nether-fakes.ts`.
- e2e on bds-nether (`BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nether- --silent=false`, about 1.5 min):
  `nether-portal` (`!nether`, world model, cache, waypoints, `!top`, night, `!overworld`), `nether-portal-build`
  (Track NP1: `!portal build` and `yes`, the portal blocks, `!nether` and back through it, the book, a refusal in a
  build, `!get obsidian 2` from a lava pool), `nether-lava` (lava lake,
  magma, fire), `nether-end` (the void edge, a 2-block ledge); `nether-quartz` (`NETHER_PROBE=quartz`) and
  `nether-stay` (`NETHER_PROBE=stay`, the trip with `STAY_TRIP=1`) are probes, not gates. The shared helpers are in `bot/test/e2e/nether-truth.ts`
  (the files `bot/test/e2e/nether-*.test.ts`).

## The elytra plan as it stood before flight

Elytra flight was built later: [../flight.md](../flight.md) has the packets, the glide model, the landing method and
the measurements; Mending is in [survival.md](survival.md) "Mending". The plan written before it got three things
wrong (the boost comes with no `set_entity_motion`; the glide needs the jump press with `start_gliding`; a voluntary
stop in the air is ignored). What it listed to verify:

- **Glide start**: on BDS 1.26.60 movement is server-authoritative, so the client sets the input flag `start_gliding`
  (and `stop_gliding`) in `player_auth_input.input_data` (both exist in minecraft-data 1.26.60's `InputFlag`);
  `player_action` `start_glide` / `stop_glide` (actions 15 and 16) are the older path; the `gliding` entity flag in
  the bot's own `set_entity_data` confirms it.
- **Physics**: the glide model (pitch-driven lift and drag, about 0.99 drag per tick horizontally, speed from diving)
  for the input loop's prediction, measured against `correct_player_move_prediction` on a flat test area.
- **Fireworks boost**: `inventory_transaction` item use of a firework rocket while gliding; the plan expected the boost
  as `set_entity_motion` (the loop's `applyMotion` handles those) or as server position corrections.
- **Landing**: the server stops the glide on ground contact or water; the planner needs a "glide to" move class with
  its own cost and a landing check (no lava, no void: the End rule above).
- **Durability and mending**: elytra damage is the item's NBT `Damage`; 432 uses, one per second of flight; the bot
  should land at about 10 left (`toolWearLimit`). Mending repairs from experience orbs (`add_entity` of `xp_orb`,
  picked up by walking over them like items).
