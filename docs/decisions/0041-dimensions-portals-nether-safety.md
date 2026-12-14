# 0041: Dimension changes, portal travel and Nether safety

Date: 2026-10-30. Status: accepted (Phase 7, wave 10 Track AT; the first half of "Elytra, Nether and End").
Server: BDS 1.26.60.6 (`bds-nether`, udp/19202). Details: [../nether.md](../nether.md).

## Context

The world model already switched dimensions on `change_dimension` (chunks and entities cleared,
the cache keyed by dimension), but nothing had been verified on a real dimension change, the bot
had no way to travel through a portal, and the behaviours assumed the overworld: night shelter and
beds, home, the surface goal, the waypoints. The Nether adds lava lakes, fire and magma; the End adds
the void. Elytra flight is a later physics track.

## Decisions

1. **The client answers the server's `dimension_change_ack`.** Recorded on bds-nether: after
   `change_dimension` the server sends `player_action dimension_change_ack` (0.4 to 3.3 s later) and
   ignores every `player_auth_input` until the client sends the same action back; nothing else is
   needed (no `respawn`, no loading-screen packets). `DimensionWatcher` (world/dimension.ts) is
   created by the World before its own handlers, answers the ack and reports `start` (old dimension
   still readable) and `arrived`. `change_dimension.position` is taken as feet (it is for teleports;
   approximate after portals until the `move_player`).
2. **The planner's grid is cleared on every change.** `NavGrid` caches classified cells by
   coordinates only; the overworld's would answer for the Nether at the same x y z. The lava and
   spawner indexes forget their positions when the dimension changes. Every user process except the
   portal trip is stopped (a walk to overworld coordinates means nothing in the Nether).
3. **The planner never walks into a portal; the portal trip steps in by hand.** `portal` stays a
   hazard in classify.ts, so no ordinary walk travels by accident; `PortalProcess` walks to the cell
   in front of the portal, steps in, stands still (the server moves the player after about 4 s,
   measured 3.8 s), waits for the ack, records both ends as waypoints and steps out. No portal
   building in this track: `!nether` with nothing known says what is missing.
4. **Waypoints are per dimension by name prefix.** One flat store per server (waypoints/store.ts)
   stays; overworld names are plain, the Nether's carry `nether_`, the End's `end_`. `portal` /
   `nether_portal` pair the two ends. `!goto` and `!wp set` resolve and prefix by the current
   dimension; an overworld waypoint is refused in the Nether. Home is an overworld point.
5. **Overworld-only behaviours are switched off by dimension, in one registration.** Night shelter
   and sleeping (no day cycle, beds explode), home and the shelter for flee, guard and the home
   return; the surface goal and `!top` refuse in the Nether. The wiring wraps the existing instances
   (`NightProcess.wants`, `requestSleep`, `PveDeps.home / shelter`, `task.home.go`) from
   `chat/commands-portal.ts`, so the other tracks' files only got small named edits.
6. **Lava is a planner cost, not a wall.** Lava cells near the bot are avoidance sources (the
   snapshot the planner worker already rebuilds): 60 ticks next to lava, 8 at 2 blocks. A path keeps
   a free block between the body and a lava lake when there is room and still goes through when it
   is the only way (a wall would make goals beside lava unreachable).
7. **Fire is escaped by a process above flee.** `FireProcess` (priority 101) walks to the nearest
   cell clear of fire and lava when burning hurts and eats afterwards; on a clear cell it lets the
   flames go out. No water bucket.
8. **The End: no irreversible drop.** `Navigator.costsOverride` sets `maxDrop` 1 there; together
   with the planner's rule of a floor within `maxDrop` this keeps the bot off the void edge.
9. **Piglins are never fought while the bot wears gold.** They stay neutral (a threat only after
   they target or hit the bot); with any golden armour piece worn, never. Brutes are hostile.

## Consequences

- Any code that caches by block coordinates must listen to `world.dimensions` (or compare
  `self.dimension`); the planner grid, lava and spawner indexes do.
- A trip not made with `!nether` / `!overworld` records no portal waypoints.
- The truth pack can now teleport across dimensions and edit blocks in any dimension
  (packs/truth/src/nether.ts), so later tracks (Elytra, fortresses) can build their test areas there.

## Measured

bds-nether, BDS 1.26.60.6 (probe runs and the nether- e2e):

| What | Value |
|---|---|
| `change_dimension` -> the server's ack | 445 ms (teleport into the Nether), 2 668 ms (teleport back), 739 ms (portal), e2e 750 to 1 202 ms out, 1 202 to 3 267 ms back |
| ack -> first correction | 60 to 120 ms |
| in the portal until `change_dimension` | 3.8 s (e2e, both ways) |
| `!nether` end to end (walk 3 blocks, wait, arrive, step out) | 6.8 to 7.0 s; `!overworld` 6.3 to 8.8 s |
| columns dropped per change | 369 to 393 |
| columns loaded after the change | 20 in 0.3 to 0.5 s, 80 in 0.75 s, the full view (381) within 5 s |

## Measured: stays with mobs

test/e2e/nether-stay.test.ts `NETHER_PROBE=stay` (the set-up: docs/dev/nether.md "Mob hazards measured in the
Nether"). Points are experience points picked up; "Out to" is the farthest the miner took the bot from the arrival.

Natural spawning, the live kit, 5-minute stays:

| Site | Arrival | Deaths | Damage (by) | Lowest health | Points | Quartz | Out to | Mobs within 32 (nearest) | Back |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | nether wastes | 0 | 0 | 20 | 215 | 65 | 19.8 | a magma cube (28.5), 2 zombified piglins (22.9) | through the portal |
| 1 | nether wastes | 0 | 4 (a fall) | 16 | 195 | 56 | 18.7 | 5 piglins (16.3), 4 hoglins (28.3), 3 zombified piglins | through the portal |
| 2 | nether wastes | 0 | 0 | 20 | 302 | 80 | 50.5 | a ghast (29.7), 4 piglins (25.6), a zombified piglin | through the portal |
| 3 | nether wastes | 0 | 0 | 20 | 276 | 77 | 21.7 | a zombified piglin (18.7) | another portal |
| 4 | nether wastes | 0 | 5.1 (hoglins) | 16.9 | 196 | 51 | 22.4 | 6 hoglins (1), 5 zombified piglins (1), 2 piglins (2.3), a magma cube (5.7); 5 fights | through the portal |
| 5 | nether wastes | 0 | 0 | 20 | 303 | 70 | 50.6 | 69 magma cubes (1.1; splits), 2 ghasts (22.2), a zombified piglin; 17 fights | another portal |

Summoned mobs, 160-second stays:

| Kit, site | Summoned | Arrival | Deaths | Damage (by) | Lowest health | Points | Back |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live 0 | 2 ghasts | basalt deltas | 0 | 3.4 (fireballs) | 17.6 | 187 | another portal |
| live 1 | 4 piglins | basalt deltas | 0 | 0 (no piglin targeted the bot) | 20 | 153 | **no way to the portal** |
| live 2 | 3 hoglins | nether wastes | 0 | 1.9 (a hoglin) | 18.1 | 178 | through the portal |
| live 3 | 4 magma cubes | nether wastes | 0 | 0 (15 cubes, 5 fights) | 20 | 189 | through the portal |
| live 4 | 2 blazes | nether wastes | 0 | 0 | 20 | 104 | another portal |
| iron 5 | 2 ghasts | soul sand valley | **1** (on fire, from a ghast) | 30.2: burning 19, fireballs 11.2 | 1.9 | 18 | died |
| iron 6 | 3 hoglins | nether wastes | 0 | 11.8: piglins' crossbows 9, hoglins 2.7 | 13.2 | 124 | **no free cell in front of the portal** |
| iron 7 | 3 piglins, 3 magma cubes | nether wastes | 0 | 18.2: piglins' crossbows 15.1, magma cubes 3.1 | 6.8 | 151 | through the portal |

The same three iron sites again, a second visit to each portal, with the bounds a trip would have (written as `!mend
nether`, run here, then taken out of the tree: the stay ends and the bot goes back through the portal at the first fire
escape, at health or food under 14, at the first flight on foot or after 3 minutes; `!mine quartz_ore` in steps of at
most 5; a carried Mending elytra held at each break; when the portal's walk finds no way, back along a trail of the
cells it stood on):

| Site | Deaths | Damage (by) | Lowest health | What happened |
| --- | --- | --- | --- | --- |
| iron 5 | **1** (on fire) | 23.2: burning 17, fireballs 6.2 | 0.8 | a ghast was at the portal on arrival (the first visit's, most likely: summoned mobs carry a name and never despawn, and that stay's kill ran after the bot had died there); two fireballs in 5 s set it alight on a ledge 6 above the arrival, in the place the first visit died; the fire escape chose the same cell two blocks down five times and never reached it; the bound sent it back at health 13.8, but the portal's walk found no way and the trail's first hop failed; it burned to death 8 s after arriving |
| iron 6 | **1** (lava) | 21.1: lava 19.9 | 1.8 | lava round the arrival had grown since the first visit (lava within 16: 75 cells, then 175; the nearest 3.3, then 1); two mine steps mined nothing in 180 s and the body never moved more than 0.5 from the arrival; after the 3-minute bound `!overworld` found no free cell in front of the portal, as on the first visit; standing there it caught fire and died in lava 6 s later without moving (after the trip had ended) |
| iron 7 | 0 | 11.5: magma cubes 7.6, a piglin 3.8 | 9.5 | back through the portal at health 13 after 27 s in the Nether, +39 points, the elytra 132 -> 160 |

The two piglin sites a third time, with the plain stay (no trip) and a golden helmet in place of the iron one:

| Site | Deaths | Damage (by) | Lowest health | Points | Piglins within 32 / targeting the bot | What happened |
| --- | --- | --- | --- | --- | --- | --- |
| iron 6 | 0 | 0 | 20 | 0 | 8 / 0 | one `!mine` that never ended: the body did not move more than 0.3 from the arrival in 160 s; `!overworld`: no free cell in front of the portal, a third time |
| iron 7 | 0 | 3.1 (magma cubes) | 16.9 | 154 | 8 / 0 | 7 mine steps, 35 quartz; back through the portal |

With iron and no gold, piglins targeted the bot at both sites on both visits (2 and 3, then 2 and 7) and did 9 and
15.1, then 0 and 3.8; with the golden helmet none of 8 did at either site, and no piglin damage. Quartz paid 3.3 to 3.9
points an ore, 195 to 303 points in a 5-minute stay with the live kit (about 400 to 600 uses).

## Open points

- No portal building, no flint and steel; the exit portal of the End is not used.
- A trip by other means (the owner pushes the bot through a portal) records no waypoints.
- Magma is never walked even when sneaking would be safe; soul sand's slowness is a cost only.
- Fortress and bastion awareness (wither skeletons, blazes in spawners), gold bartering, ghast fireball dodging and
  deflection: none.
- The lava cost uses lava within 20 blocks of where the plan starts; a long walk across a Nether plain re-plans in
  segments, so lava farther out is seen when the bot gets there.
- The end credits are handled from a Realm observation only; no BDS e2e (it needs a killed dragon or a placed exit
  portal).

## Open points: a Nether trip for experience

A `!mend` quartz source (dispatching `!nether`, a bounded `!mine quartz_ore`, `!overworld`) is not built. Before it is:

1. A ghast rule: back through the portal (or under cover) when a ghast targets the bot or a fireball lands near; or
   fire resistance carried and drunk at the first burn.
2. A fire escape that reaches its cell: when the walk to it fails, another cell (or the portal) instead of the same
   cell again while the bot stands in the fire. Built since (decision 0126: the ledge's rebuilt case went from 10
   deaths in 10 to none).
3. An arrival check: back at once when the bot arrives burning, among fires, or at a portal with no standable cell in
   front of it; and the portal's walk able to step in from the frame's own side when the front has no floor.
4. A golden piece worn for the stay (the measured fix for piglins; or the trip refused without one).
5. The way back along a trail of where the bot stood, when the portal's walk finds none (measured on one shaft).
6. The bounds the trip was written with: a time bound, health and food 14, the first flight, a radius round the portal
   (the miner takes the nearest ore it sees: the stays went out to 50), the hold for the piece (decision 0110).
7. The way there and back as one job: carry the piece only when it is the one being mended and never fly there (a
   death in the Nether loses it); a fall into a lava sea from an edge (`maxDrop` is the Overworld's) has no rule.

None of the Nether's hazards near a fortress or a bastion has been measured with mobs.

## Addendum (2026-12-13): the quartz trip (Track NQ1)

The trip of "Open points: a Nether trip for experience" is built, off by default (`mendNether`). Points 1 and 3 to 7
are closed as rules (tasks/nether-trip.ts; the job tasks/process/nether-trip.ts; docs/dev/nether.md "The quartz
trip"); point 2 was closed by decision 0126. Decided:

1. **Ghasts (point 1).** A ghast that aims at the bot (its `target_eid`) within 64, or a ghast's fireball within 12,
   ends the stay and the bot goes back through the portal; no dodge and no deflection (`ghastCheck`). A carried fire
   resistance potion is drunk at the first burn: the stay drinks it before its next ore, and the fire escape drinks it
   before its first way out while the trip is in the Nether (`FireProcess.drinkFirst`).
2. **The arrival (point 3).** Back at once when the bot arrives burning, with fire within 3 of its feet, or at a portal
   with no cell to step in from (`arrivalCheck`). The portal's walk steps in from any cell that leads into the portal
   (`entryCells`): in front of or behind any of its columns, one block up in front (a step down in), one down on a floor
   with a low top (soul sand), or beside the frame's side on a slant; the arrival's step out takes the same cells. BDS
   sends a body on only after a fresh entry, so a body in the portal (back at once) first takes its whole box off it for
   20 ticks (`stepOff`, `PORTAL_OFF_TICKS`), onto magma sneaking where nothing else in front stands (`stepOffCells`);
   with nowhere to step off it is `stuck` and the player is told to put a block in front of the portal.
3. **Gold (point 4).** A golden piece is worn for the stay: one already worn, else the carried golden piece that costs
   the least armour, pinned, and the replaced piece back on after (`goldPlan`). Without one the trip is refused, with
   what to bring. The bot puts the piece on by itself only on this trip (the owner's choice below).
4. **The way back (point 5).** When the portal's walk finds no way, the bot walks back along the trail of where it stood
   (a point every 3 blocks, newest first) and the portal's walk runs again (`Trail`).
5. **The bounds (point 6).** The stay ends at the time bound (3 minutes by default, 10 at most), health or food under
   14, the first flight on foot, the first fire escape, 32 blocks from the portal, or the piece mended; only quartz
   within 24 of the portal and with an open face is mined, none with lava beside it and none within 12 of a fortress's
   or a bastion's blocks (`stayCheck`, `NETHER_RADIUS`, `STRUCTURE_BLOCKS`). The piece is held at each break (the Mending hand staged for the
   stay, decision 0110).
6. **One job (point 7).** From the first step to the walk home the trip is one user process (`NetherTripProcess`): the
   crossings are its own steps, the dimension change keeps it, survival pre-empts it and it goes on. The walk to the
   portal is a walk (no flight). An elytra carried that is not the piece being mended goes into the chests at home
   first and comes back after (no chest in reach: refused); an elytra worn that is not the piece: refused. The air over
   a lava sea beside an edge is priced as lava while the trip is in the Nether (`lavaEdges`, `Avoidance.edges`): the
   walk keeps a block off such an edge as it does off a lava lake. And no drop it cannot climb back there (`stayCosts`:
   `maxDrop` 1, the End's rule): every place the stay walks to has a walk back up to the portal.
7. **A source of experience.** With `mendNether` on and the overworld's `portal` waypoint known, `!mend` and the mending
   by itself price the trip with the other sources (decision 0110 addendum, Track XP1): 34.4 points a minute reaching
   the piece after the walk to the portal and back and two 12 s crossings, at most 103 points (what one trip brings); it wins only when it is the fastest. A trip
   ended without mending is not chosen again by the planner for 10 minutes, and a portal whose quartz a walk reaches
   the last trip mined out not again. `!mend nether [<piece>] [minutes]` goes now.
   A trip's own mend before a flight never takes it.

Not in scope and still open: fortresses and bastions (the trip keeps away from their blocks only), building or
lighting portals, a fall into lava from a knockback (the edge rule keeps the walk off the edge; a blast or a hit can
still push the body over).

Measured (test/e2e/nether-stay.test.ts `STAY_TRIP=1`, the set-up of "Measured: stays with mobs", each stay one `!mend
nether` trip with a 3-minute bound and the same summoned mobs; the table in docs/dev/nether.md "The trip's stays
measured"): 50 trips, 20 with the iron kit and 30 with the live one, **no death** (before: 3 deaths in 8 iron stays,
none in 11 live ones). Damage: at most 9.2 in a trip (two hoglins; health 12.8), then 8 (burning, a step off onto magma
into a fireball's fire, fixed since), 1.8 (a fireball), 0.8 (a magma cube); 46 trips took none (before: up to 30.2 with iron, 5.1 live).
Back through the portal 48 of 50; the two others were held in their arrival portal (soul sand and magma in front), the
fault behind 13 waits of 15 s in vain in the first 20: BDS takes an entry only after the body was off the portal a
moment. With the fresh-entry rule 30 of 30 came back with no wait in vain. Points: 22 a trip on average at new portals,
the best 117; 21 of 40 brought nothing (15 had no ore a walk reaches without a drop over 1 or a dig); before, `!mine`
dug 104 to 303 in a stay. The trip is safe and slow: a source that wins only where the others are far.

The owner's choices: turning `mendNether` on, and whether the bot may put on a golden piece by itself (it does so only
on this trip, and takes it off after).

## Addendum (2026-12-13): digging to quartz, and Realm check 16 (Track NQ2)

NQ1's trip was safe and paid little: 22 points a trip at new portals, 21 of 40 trips with nothing, 15 of them because
no ore was in reach without a dig or a drop over 1. The owner (2026-12-13): in the Nether the bot may dig as deep as it
wants, careful of drops, mobs and lava. The Realm's first trips (Realm check 16) showed five faults. Decided
(tasks/nether-trip.ts, tasks/process/nether-trip.ts; docs/dev/nether.md "Digging to quartz"):

1. **Dig to quartz.** A buried ore within 24 of the portal is dug to as the miner digs to one in the overworld: its
   direct tunnel, a staircase a block wide, 32 blocks at most for one ore (the miner's own bound), else from a walk
   within 3 of it, then within 6, first. Every block is looked at on the live world right before its dig: not loaded, a
   liquid in it or on any of its six faces, or a block above it that could fall (gravel, sand, red sand, concrete
   powder, an anvil, and soul sand, which does not fall but is the owner's word) refuses it (`netherDigRule`), and so
   does an open fall the dig would leave where a body could be: a block that is the floor of an open cell, or beside an
   open cell on a floor, with more than 2 open cells under it or lava or fire at their bottom (`fallUnder`; a ceiling or
   a cliff face with nothing to stand by is dug). Before each step into a dug cell the cell and its head must be open
   and dry and its floor solid (`stepRule`). The portal's obsidian and the floor in front of it are never dug. A tunnel
   that ends at another quartz the rules refuse is no way in, and an ore picked 3 times and never mined is left.
2. **The way back.** The stay's walks take a drop of up to 3 (no fall damage) while the throwaway blocks carried cover a
   pillar back to the portal's level and 4 to spare (`dropAllowance`), else 1 as before. The way back first climbs to
   the portal's level (the miner's `climbTo`: a walk, a pillar of the blocks, a staircase dug under the same rules),
   then the portal's walk, then the trail. An arrival portal with no cell to step in from gets a throwaway block in
   the floor in front of it (`frontFloors`) before the arrival is judged; before, the bot went back at once and was held
   in the portal until a player put the block there. A block goes into Nether roots and sprouts as into grass: the
   navigator plans blocks into them and the place skill refused them (under a portal's platform over a warped forest
   floor with roots and sprouts the pillar's place was refused `occupied` on each try, and the bot stood there until
   the trip's time ran out; the refused cell was not logged). The trail walked back cuts its loops: from a
   point it goes on before the oldest point on the same level within 3 (the trail walked one stretch out and back 3
   times).
3. **Lava opened.** A dig after which a liquid is in the opening or beside it gets a block in the opening at once, the
   body steps back along its trail, and the ore and those within 4 of it are left; with no block to close it the stay
   ends (`lavaOpened`). NQ1's edge rule over lava seas stays.
4. **A price from real trips.** Each overworld portal keeps its trips (the stays, the points picked up, the points to
   the piece) for the bot's run, and the offer through it blends the default as one trip with them (`portalPrice`): two
   empty trips put a third of the default on the next. A new portal keeps the default, set from the measured trips:
   100 points picked up a trip (the digging trips: 108; the walking ones of NQ1: 22), 50 a minute (measured 60), 0.67 of
   them to the piece (NQ1 0.65, NQ2 0.67; before 0.86, the overworld mine's); 33.5 a minute to the piece, at most 67 a
   trip (before 34.4 and 103).
5. **Realm check 16.** (a) The ground within 24 of the portal is waited for (at most 20 s) before the first search; a
   search over columns not loaded never calls a portal mined out (both Realm trips ended 1.2 s after the arrival with
   `no more quartz` and the portal was dropped as mined out). (b) The very items parked at home (name, wear,
   enchantments, prior work, given name) are fetched back, every one (the Realm: the spare at 58 of 432 came back, the
   Mending one at 432 stayed; of two parked one came back). (c) One golden armour piece is never junk while the bot has
   no other (`!unload` threw the trip's helmet away, and the next trip was refused). (d) `!mend nether pickaxe` names
   the netherite pickaxe (a piece's kind matches its name), and a refusal is said alone before any job starts (it said
   it went, then refused, and left a failed job as an away note). (e) The end line counts the piece's own uses, never
   below 0 (`netherite_pickaxe +-432 uses` after an elytra was parked).
6. **Blazes end the stay as ghasts do.** A blaze that aims at the bot within 48, or a blaze's small fireball within 12
   (`ghastCheck`): the stays with blazes aiming mined on under their volleys until health fell under 14, and the way
   back went under fire (21 damage at two sites, lowest health 3 and 7.1). NQ1 had left blazes out on Track N2's
   measurement (two summoned, no damage).
7. **The stay's end stops the digging.** A dig to an ore under way goes no further once the stay ends: no nearer walk,
   no tunnel dig or step (a ghast aimed while a walk near an ore was under way; the walk was cancelled, the next radius
   walked, and the tunnel dug down into the ghast's fire, where the bot died).

Measured on the Nether test server (test/e2e/nether-stay.test.ts, the trip at new portals with the Nether's mobs
summoned; docs/dev/nether.md "The trip's stays measured"): before, NQ1's 40 trips brought 22 points a trip and 21 of
them nothing; the final source, 20 trips with the iron and the live kits, brought 154 a trip (iron 142, live 165), 1
with nothing, no death, damage at most 13 in a stay, 19 of 20 back through the portal (9 after a climb: pillars of 1 to
4 blocks, stairs of 3 and 55 blocks dug). The one not back stood under its portal's platform with its pillar refused
`occupied` (point 2); its site again on the final source came back, but did not leave the platform. The two deaths on
the way, of 70 trips, each made a rule (points 1 and 7). No dig opened onto lava in the 70 trips (the face check refuses
the block first); the close is proved by the unit cases (test/unit/nq2.test.ts).

Still missing: a portal on a platform in the air (the game's own, opened over a void) has no way down that the bot
could climb back, so its ores are left (340 within 24 at one site); in a soul sand valley most ores are under soul sand
and left; a natural blaze within 48 that aims ends a stay near a fortress at once; a ghast that sees the bot but has no
target is no reason to end it; the trail's points can be dug away by ores mined under them (the hop is then skipped);
`!overworld` outside a trip puts no block in front of a portal; the place skill's refusal is not logged with the block
it found.

`mendNether` stays off by default.

## Addendum (2026-12-13): the trip's golden piece (Track RF17)

Realm check 17: `!unload` threw the carried golden helmet away twice as mob gear, since the chests at home held six
golden helmets; the trip does not look in them, so the next trip had none. Decided: golden armour at home or in a box no
longer makes the one carried spare (only a golden piece worn or a second carried one does), and a trip with no golden
piece carried takes the one at home that costs the least armour where it goes before it is refused.

Measured: unit rf17.test.ts (fails on the base source). Details in [../dev/nether.md](../dev/nether.md) "The quartz
trip" and [../dev/inventory.md](../dev/inventory.md).

## Addendum (2026-12-13): mined out only from the portal's area (Track RF18)

Realm check 18: a trip mined a vein down into a pocket 16 blocks from the portal, judged the 277 other ores within 24
from there (tunnels too long, walks unreachable), called the portal mined out, and plain `!mend` refused the portal
until a restart, saying `(the last trip: 41 ores)` for the quartz mined; the next trip, 25 minutes later, dug 37 there
in 2 minutes. Decided: an ore left while picked away from the portal's area (4 blocks along the ground, 2 in height
from where the stay began) is judged again from the portal's area (at most twice a stay) before the portal is called
mined out; with such ores still left the stay ends without it. The planner leaves a mined-out portal for 30 minutes,
then offers it at its trips' price; the refusal says what the last trip mined and when it is offered again.

Measured: unit rf18.test.ts (F1, fails on the base source). Details in [../dev/nether.md](../dev/nether.md) "Mined
out only from the portal's area".

## Addendum (2026-12-13): what a trip parks comes back (Track RF19)

Realm check 19: a trip parked the real elytra, was cut short before its fetch step, and the bot had no elytra for 46
minutes. Decided: what a trip parks is owed back from the moment it leaves the inventory, on a note kept in a file
beside the queue's; every end in the overworld with the body still the trip's takes it back first, and what a stop, a
death, an end in the Nether or a restart leaves at home a return chore (always on: the bot's own kit) takes back the next
time the bot is home and idle. An owed item carried again settles the note; five takes that find nothing give it up.

Measured: unit rf19.test.ts (F1, fails on the base source). Details in [../dev/nether.md](../dev/nether.md) "The quartz
trip".

## Addendum (2026-12-14): a portal's trips kept by place (Track RF22)

Realm check 22: the mend chore chose the same portal 1 s after a trip ended `no more quartz within 24 blocks of the
portal`. That end is mined out (the addendum of Track RF18 above: refused for 30 minutes), but the last trip's end and each
portal's history were kept by the `portal` waypoint's exact cell, and the arrival back records the portal block found
near the body, one of the frame's (the waypoint moved from z 31 to z 32). Decided: a trip's end and its history are kept
by place (`PortalMemory`: a waypoint within 8 on each axis is the same portal), and the end `no more quartz I could
reach from where I stood` (ores left from away from the portal's area) is one of the 10 minutes after a trip that did
not mend, with its own words. Rejected: pinning the waypoint to the first cell (a portal rebuilt nearby, or found by
another frame block, would still miss).

Measured: unit rf22.test.ts (F7, fails on the base source). Details in [../dev/nether.md](../dev/nether.md) "The quartz
trip".
