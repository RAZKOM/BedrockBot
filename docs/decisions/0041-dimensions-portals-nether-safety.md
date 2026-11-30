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
