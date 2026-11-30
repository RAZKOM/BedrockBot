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
| `bot/src/chat/commands-portal.ts` | `!nether`, `!overworld`, `!portal` and every per-dimension rule of the afk task (one registration line in tasks/registry.ts) |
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
- **Stepping in**: `PortalProcess` walks to the cell in front of or behind the portal's lowest block with the planner,
  then steps in by hand (forward until the body centre is within 0.3 of the portal cell's centre) and stands still.
- BDS moves the player after about 4 s in the portal (3.8 s from the end of the step in, every trip; 4.7 s from
  starting to walk 3 blocks to it in the probe). The process waits up to 15 s (`PORTAL_WAIT_MS`), then steps out and in
  once more, then gives up with the reason.
- **Arriving**: it waits for the ack (movement is ignored before it), 10 ticks, the chunks within 1, then records the
  portal it arrived in (the lowest portal block of the nearest column) as the new dimension's `portal` waypoint and the
  one it left through as the old one's, and steps out of the portal (by hand: its own cell is a hazard to the planner).
- The Nether side: BDS links to a portal within range of (x / 8, z / 8) or builds one with an obsidian platform; back
  through it, the player arrives in the original portal (e2e: within 1 block of it). The bot builds no portals.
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
with the iron kit, two of them in stays that ran a trip's own bounds. **The trip is not built.**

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

What a trip would need before it is built: decision 0041 "Open points: a Nether trip for experience". The trip's code
as it was measured (the job, its 23 unit tests, an e2e that was never run) is not in the tree; the harness keeps the
stays (`NETHER_PROBE=stay` with `STAY_KIT`, `STAY_SUMMON`, `STAY_GOLD`, `STAY_BACK`).

## Quartz for experience

Nether quartz ore pays 2 to 5 points (4 to 10 uses) an ore with any pickaxe, the most of any common ore after diamond,
and the Nether is full of it. What the bot does there today: it goes through a portal with `!nether` and back with
`!overworld` (the trip records both portals as waypoints), walks with the Nether's costs, escapes fire and lava burns,
and treats ghasts, blazes, piglins and hoglins as above. The miner works there as anywhere (`!mine quartz_ore 5`), and
`!mend`'s ore source looks at the loaded blocks within 24 of the bot (quartz counted at 3.5 points an ore), so a
`!mend` typed in the Nether near quartz mines it already. Quartz paid 3.3 to 3.9 points an ore in the stays, 195 to 303
points in a 5-minute stay with the live kit (about 400 to 600 uses). The counts near sites: decision 0110 "Measured:
Nether quartz".

A `!mend` quartz source would dispatch `!nether`, a bounded `!mine quartz_ore` and `!overworld`, with the stay's rules:
the way there and back as one job (from home to the `portal` waypoint, a bounded stay with a time and a uses bound,
back at the first flight on foot, at health or food under 14, at a ghast's line; the walk home), carrying the piece
only when it is the one being mended and never flying there (a death in the Nether loses it); the Nether's own threats
as rules (ghast fireballs: no dodge or deflection; a fall into a lava sea from an edge: `maxDrop` is the Overworld's;
wither skeletons and blazes near a fortress; a bastion's piglins); a golden piece worn. It was not built: the stays
above found those hazards unsolved.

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
  helpers and a whole trip on a fake world, piglins and gold, the afk registry in the Nether and the End).
- e2e on bds-nether (`BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nether- --silent=false`, about 1.5 min):
  `nether-portal` (`!nether`, world model, cache, waypoints, `!top`, night, `!overworld`), `nether-lava` (lava lake,
  magma, fire), `nether-end` (the void edge, a 2-block ledge); `nether-quartz` (`NETHER_PROBE=quartz`) and
  `nether-stay` (`NETHER_PROBE=stay`) are probes, not gates. The shared helpers are in `bot/test/e2e/nether-truth.ts`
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
