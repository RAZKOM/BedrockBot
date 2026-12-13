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
| `bot/src/tasks/nether-trip.ts` | the quartz trip's rules, pure: `ghastCheck`, `arrivalCheck`, `entryCells`, `goldPlan`, `Trail`, `stayCheck`, `strayElytra`, `lavaEdges`, `stayCosts`, `netherOffer` |
| `bot/src/tasks/process/nether-trip.ts` | `NetherTripProcess`: the quartz trip as one job |
| `bot/src/chat/commands-nether-trip.ts` | the trip wired to the bot (`wireNetherTrip`, called from chat/commands-mend.ts): its deps, the source the mend planner prices, the fire escape's potion first, the lava edges and the planner's `maxDrop` 1 while it runs in the Nether |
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
   (`!mend nether elytra`: that piece), health or food under 14 (`NETHER_BELOW`), no pickaxe, no golden armour piece
   (`goldPlan`), an elytra worn that is not the piece.
2. **The elytra stays home** (`strayElytra`, point 7): every elytra carried but the piece being mended goes into the
   chests at home (logistics.ts `park`); with no chest at home in reach the trip is refused. After the trip it is taken
   back (`supply.ensure` from home).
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
6. **The stay**: the hand stages the piece (tasks/mend-hand.ts `stage`: in the hotbar for the whole stay, held at each
   break: `digPredict` preselects it, `afterOre` holds it for the orbs). The quartz within `NETHER_RADIUS` (24) of the
   portal with an open face (skills/mine/seen.ts `isExposed`: a walk reaches it without digging), nearest the body
   first; an ore with lava beside it or above it, gravel or sand on it, or a fortress or bastion block
   (`STRUCTURE_BLOCKS`) within 12 is skipped. Each ore: a walk to it (`getToBlock`, 400 ticks and at most 48 blocks of
   flat walking: decision 0127 `maxWay`), the dig with the right tool, the hold, the pickup. A dig that fails drops
   that ore; a walk that fails drops it and the ores within 2 of it, its vein on the same cliff (`nether trip: quartz at
   x y z left with 4 ores by it (the walk: unreachable)` in the log): unbounded, each unreachable ore of the first stays
   cost a search of the loaded world, 12 to 26 s, 9 of 16 ores at one site.
7. **The stay ends** (checked before each ore and every tick, also while survival has the body): a ghast that aims at
   the bot within 64 or a ghast's fireball within 12 (`ghastCheck`, point 1); the bounds (`stayCheck`, point 6): the
   piece mended, health or food under 14, a flight on foot, a fire escape, more than 32 blocks from the portal (24 and
   8 of slack: a chase, a fall), the time (3 minutes by default, 10 at most). A walk or a dig under way is cancelled.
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
   hops failing for 3 minutes).
10. **Back** (point 5): the portal trip to the overworld; when its walk finds no way (`could not reach the portal`), the
    body walks back along the trail (`Trail`: a point every 3 blocks where it stood, the newest first) and the portal
    trip runs again once. Then the gold off, the walk home (when the trip started within 160 of home), the elytra back.

A death or `!stop` ends the job where it is (the end line says `I am in the Nether at x y z (!overworld takes me
back)` when it is there); `!mend stop` and the end of a `!mend` job's time ask it back (`wrapUp`): before the crossing
it ends, in the Nether the stay ends and it comes back.

**As a source** (tasks/process/mend.ts, tasks/xp-plan.ts): with `mendNether` on, in the overworld and with the
`portal` waypoint known, the mend job's state carries the trip (`MendSourceState.nether`), and `netherOffer` prices it
as the other sources are priced: 34.4 points a minute reaching the piece (40 picked up a minute, the stays' median
less the radius; 0.86 of an ore's points reach the piece held at the break, decision 0110 point 7) after a setup of
the walk to the portal and back (`walkSeconds`) and two crossings of 12 s, at most 103 points (`XP_NETHER.tripPoints` 120 picked up, the most one trip brought: 117 at the best of 40 portals, nothing at 21). The
planner (the chore's and a `!mend` typed) takes it only when it is the fastest; a typed `!mend` keeps its own order for
the rest (the trip is weighed first and taken only when the planner prices it fastest of every source at hand). A trip
that would be refused is offered with why (`sourceRefusal`: no golden piece, no pickaxe, the bounds, the last trip
through this portal ended with no quartz left that a walk reaches, one ended less than 10 minutes ago without mending:
`NETHER_AGAIN_MS`), so it is never chosen (a typed `!mend nether` still goes); a trip's own mend before a flight (decision 0110,
Track XP2) never offers it. The chore hands the body to the trip (it runs as its own job); a typed `!mend` waits for it
and goes on with its other sources.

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

50 trips, no death; the bot came back through the portal 48 times and was held in its arrival portal twice before the
fresh-entry rule. The yield is the trip's price: of 40 trips to new portals 21 brought nothing: 15 found no ore that a
walk with no drop over 1 and no digging reaches within 24 blocks (3 to 62 ores with an open face round the portal, the
walks to them `unreachable` within the 48-block bound), 2 went back at once among fires, 2 were held in the portal
(before the fresh-entry rule), 2 ended at once for a natural ghast aiming from 24 and 27 blocks. The best brought 117
points (22 quartz in 52 s), 22 a trip on average; while ores lasted it picked up 59 to 106 points a minute, and a
median of 0.8 of them reached the piece (0.17 at a site of fights: the sword is held). Unit: test/unit/nq1.test.ts.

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
  source in the mend planner with its cap, the registry's dimension rule and `!mend nether`).
- e2e on bds-nether (`BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e nether- --silent=false`, about 1.5 min):
  `nether-portal` (`!nether`, world model, cache, waypoints, `!top`, night, `!overworld`), `nether-lava` (lava lake,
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
