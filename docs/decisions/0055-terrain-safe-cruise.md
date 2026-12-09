# 0055: Terrain-safe cruise, dive descent, takeoff sites and the walk re-check

Date: 2026-10-31. Status: accepted (Phase 7, wave 11 Track BL; builds on [0042](0042-elytra-flight.md),
[0047](0047-flight-landing-v3.md) and [0054](0054-glide-down-and-ledge-takeoff.md)). Server: BDS 1.26.60.6
(`bds-fly`, udp/19204, strict movement) and the Realm. Details: [../flight.md](../flight.md) "Terrain-safe
cruise", "High cruise", "Dive descent", "Takeoff sites", "Flight re-check on long walks".

## Context

The Realm flights out of home (123 54 -49) kept ending 250 to 340 blocks out at y 98 to 140. They ended as
`roof`, `landed_off` or `lost`, with the body against a mountainside. The logs of 2026-10-30/31 show two
causes:

- **The economy sank into known mountains.** The cruise rule lets the body sink along the glide line to
  the approach entry. The line ignored the terrain between, so the body slid down into a ridge the cache
  knew (`0 unknown` columns on the line). `steerClear` saw the wall 20 ticks ahead, too late to climb.
- **Unknown was air.** The cruise height counted unknown columns as the highest known one. The brain's
  obstacle check made unloaded cells air. At chunk edges the server holds the body (z 656.30 and 832.30,
  both chunk borders). It had not loaded the next chunk, and the local model ran about 9 blocks ahead for
  about 9 s.

The Realm flights that went above y 320 (00:04Z, max y 389, 4 corrections) show BDS accepts flight over
the build limit.

The owner also asked for three more changes:

- a faster descent than the 0.15 to 0.2 b/t circle;
- walks that keep looking for a takeoff while they walk;
- a real search for a takeoff site, in place of walking towards the goal until the sky opens.

## Decisions

1. **The terrain floor** (`fly/terrain.ts`). Every column under the next 200 blocks of the heading is
   classed as live (the model), cache (the world cache) or unknown.
   - A known column needs `top + 1 + clearance + distance / 10` at the body.
   - An unknown column is assumed to stand at `knownMax + 24`, rising a quarter block per block beyond the
     last known column.
   The cruise and the climb never fly under this floor. A floor rising faster than a rocket climb can
   follow makes the brain choose a detour heading. A floor that is lifting the cruise logs one line; its
   end logs another, with the height gained and the rockets spent. The floor is recomputed every 4 ticks
   from a memo that forgets a chunk's columns when the chunk arrives.
2. **Unknown is not air in the cruise height.** `cruiseHeight` adds 24 when any column on the line is
   unknown. `strictObstacle` treats cache-only columns as solid up to their top and unknown columns as
   solid up to the assumed top. The dive and the takeoff simulation use it. The path-ahead check keeps the
   live model, so it does not steer at phantoms.
3. **The high cruise** (`flyHighCruise auto|always|off`). The cruise flies at y 328 or higher, above
   everything.
   - `always`: on every flight.
   - `auto`: only on trips of 1500 blocks or more over unknown terrain whose glide needs within 40 blocks
     of that height anyway.
   The economy with the terrain floor stays the default because the high cruise costs more rockets.
   Offline: 2300 blocks from y 70 took 19 rockets high against 6 on the economy, and 1200 flat took 24
   against 7.
4. **The dive descent** (`flyDescent auto|dive|spiral`, `fly/dive.ts`).
   - The brain dives at 55 to 85 degrees, pulls out at -15 to -45, and bleeds speed at pitch -6. It hands
     over to the existing approach 48 to 72 blocks out, 3 below to 5 above the approach entry, at 1.05 b/t
     or slower.
   - The whole profile is simulated before it commits, and it pulls out at least 6 blocks over known or
     assumed terrain.
   - It aborts to the circle if the re-simulation fails or the path ahead meets a solid before the pull.
   - Corridor and overhang landings keep their approach, and so does a target with known columns more than 3 above it within 20 blocks (walls, trees).
   Offline, the time to touchdown fell by 3.7 to 5.5 times (100 above: 213 against 801 ticks, 300 above:
   372 against 2056).
5. **Crash notes.** When the server holds the body, the log names the cell ahead and what the model
   believed about it: live, unknown with the cache's view, or a chunk edge. A glide ended by contact
   mid-route is logged the same way.
6. **Takeoff sites** (`fly/sites.ts`, `flySiteSearch` 48, `flyPreferRatio` 1.5). When the takeoff here is
   refused, the search ranks open-sky cells within the radius in any direction by walk plus flight time.
   - Cells on a thin roof or a canopy are left out.
   - The takeoff from each candidate is simulated, up to 12. The walk to the ones that clear is probed, up
     to 6, all within 3 s. A cell next to one with no path is skipped.
   - The first candidate whose walk plus flight beats the whole walk by the ratio wins. The owner hears
     `walking N blocks to take off from X Y Z, then flying`.
   - The Track AU2 legs remain the fallback.
   - Every takeoff simulation of a flight with rockets carries the terrain columns. The climbing turn back
     towards the goal counts a hit when it enters cache-only terrain or an unknown column's assumed top.
     The jump tries every heading, 30 degrees apart.
7. **The re-check on long walks** (`flyRecheckBlocks` 24). A walk that did not fly looks again in three
   cases: every 24 blocks walked, when the kit becomes ready, and when it comes out from under a roof.
   - The cheap gates come first: the kit, the rockets, the walk process in control, no combat target,
     still over `flyMin`.
   - There is at most one search per 20 s, and none within 16 blocks of a refused takeoff for 5 min.
   - When a takeoff is found, the walk is stopped at a safe spot (on the ground, dry, not on a ladder, vine
     or scaffolding). The takeoff is checked again from there and the flight goes. If the check fails, the
     walk resumes.

## Consequences

- Flights over known ridges spend one to three more rockets and lose no flights to a mountainside.
  Offline: a ridge 100 high halfway along 1200 blocks took 9 rockets with a landing, where the old code
  ended `roof`.
- On trips over unknown terrain the cruise flies 24 blocks higher.
- The fly-descent e2e accepts a dive where it asked for the circle.
- The panel payload cap goes from 33 000 to 35 000 bytes (five settings with their descriptions).

## Not done

- No lateral dodge round a single tower. The detour picks a heading only when no climb clears in time.
- Unknown columns that stay unknown up to the body (a server that never sends the chunk) are not covered by
  the 24-block slack against a mountain over 24 high. The held-by-the-server note shows them.
- The walk re-check does not run during `follow`, only `walk` (`!goto`) and `come`.

## Measured

How it works: [../dev/flight.md](../dev/flight.md) "Terrain-safe cruise", "Dive descent", "Takeoff sites", "Flight
re-check on long walks". Offline, the whole-trip simulator (`fly-terrain.test.ts`):

| trip | before: end, rockets, steered ticks | after: end, rockets, steered ticks |
|---|---|---|
| ridge 100 high at 560..710 of 1200 | `roof` at 566 ticks, 8, 34 | landed, 9, 0 |
| ridge 80 high at 860..1010 of 1200 | landed, 9, 116 | landed, 11, 0 |
| the same ridge 100 unknown until 96 blocks away | `roof`, 8, 34 | landed, 10, 0 |
| the same ridge 100 known only to the cache | `roof`, 8, 34 | landed, 9, 0 |
| tower 90 high at 200 of 300 | landed, 6, 0 | landed, 8, 0 |
| flat 300 / 1200 | 2 / 7 | 2 / 7 |

The dive against the circle offline (ticks to touchdown, 0 hits, 0 go-arounds) and the high cruise's cost are tables in
the developer guide.

e2e (`fly-terrain`, bds-fly, each case twice, the final code):

| case | rockets | s | damage | crashes (held / contact notes) |
|---|---|---|---|---|
| wall 80 high, 81 wide, 180 out of 300, built after the takeoff | 3, 3 | 19, 22 | 0, 0 | 0, 0 |
| tower 9x9, 100 high, 220 out of 300 | 8, 9 | 50, 49 | 0, 0 | 0, 0 |
| mountain profile up to 100 high, 300..420 out of 700 | 8, 9 | 32, 55 | 0, 0 | 0, 0 |
| dive from a 3x3 platform 100 up, 250 out | 1, 1 | 42, 42 | 0, 0 | 0, 0 |
| circle, the same | 1, 1 | 40, 40 | 0, 0 | 0, 0 |
| dive from a 3x3 platform 200 up, 350 out | 1, 1 | 71, 74 | 0, 0 | 0, 0 |
| circle, the same | 1, 1 | 74, 72 | 0, 0 | 0, 0 |

- **Dive timing.** In the final run the "dive" rows fell back to the circle (Open points). Two earlier runs that did
  dive from 100 up landed in 15 to 17 s, against 40 to 49 s for the circle, with 1 to 2 rockets and 0 damage. In
  `fly-descent` (60 above, 100 out) the open platform dives 10 of 10 (9 to 11 s, every landing on the platform, 0
  damage). The walled platform keeps the circle 10 of 10 (23 s, 0 damage).
- **site** (2 of 2). The roof is 91 x 86, 3 up; the only open sky is 27 or more blocks behind the start. The owner hears
  `walking 28 blocks to take off from X -60 Z, then flying (400 blocks; ...)`. The search took 83 to 90 ms (289 cells,
  1 takeoff simulated, 1 walk probed). The takeoff went away from the goal (heading 90 off), turned back, and arrived
  with 2 rockets and 0 damage. Since the route takeoff (decision 0064) comes before the site search, the case flies out
  from under the roof by the route takeoff instead (0 damage); it accepts either way out.
- **nosite** (2 of 2). Roof 121 x 121: `0 open-sky cells within 48`. The fallback walk-out legs ran, then the flight,
  then the arrival, 0 damage.
- **recheck** (2 of 2). The walk started with 2 rockets; 64 were given after 6 s. The log says
  `fly: the walk to ... stopped at ... for a flight (the flight kit is ready)`, then the flight and the arrival, 0 damage.
- **Regressions:** `fly-land` 5/5, `fly-walk` 2/2, `fly-overhang` 5/5, `fly-roof` 3/3, `fly-glide-down` 5/5,
  `fly-economy` 3/3 (300 / 600 / 1200: 2 / 5 / 8 rockets), `fly-descent` 2/2 (20 landings).
- **Changed expectations.** `fly-roof` accepts the site line, because the room's door and the tunnel's stair top are
  found as takeoff sites (`walking 16 / 23 blocks to take off from ...`). `fly-descent` accepts a dive on the open
  platform.

On the Realm the high cruise was accepted over 320 (a flight reached y 389 with 4 corrections); the flights that ended
`roof` / `landed_off` / `lost` 250 to 340 blocks out against mountains, and the server holding the body at two chunk
edges while the model ran on, are what this decision answers.

## Open points

- A column that stays unknown until the body reaches it (a server that never sends the chunk) is assumed only 24
  blocks over the highest known top. A taller mountain there is met by `steerClear` and logged as a held / contact
  note.
- No lateral dodge round a single tower; the detour heading only when no climb clears in time.
- The walk re-check covers `!goto` and `!come`, not `follow`. The takeoff-site search runs only when the takeoff here
  is refused, not for every walk over `flyMin`. The walk-out legs (the fallback) still stop and start every
  `flyRetryBlocks`.
- The dive from a 3x3 platform 100 / 200 up in `fly-terrain` engaged in earlier runs but fell back to the circle in the
  final one. The flights start with the target held (its ground not loaded), and after the retarget the 200-up flight
  never logged a dive attempt. Not analysed further; the fallback is the safe circle (0 damage).
- `flyHighCruise auto` is conservative (offline the high cruise cost 2 to 3 times the rockets). Whether the Realm's
  chunk-edge holds go away at y 328 is not measured.

## Addendum (2026-12-09, Track FR7): room under the build limit

A part flight on the Realm planned its cruise at y 302.8 (1 716 blocks from y 183) and climbed to 319.8, under a
block of the build limit (320). The climb's momentum overshoots the cruise by 6 to 27 (Realm and test-server
flights), so `cruiseHeight` caps the planned cruise at `CRUISE_CEILING` (300: the limit less `CRUISE_TOP_ROOM` 20)
unless the start is already higher; the terrain floor (the clearance over the highest column) and the high cruise
still win over it. A trip that wanted more than 300 flies the rest of its glide line on rockets in the cruise.
