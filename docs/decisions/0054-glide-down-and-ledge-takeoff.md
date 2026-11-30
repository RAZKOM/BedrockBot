# 0054: Glide down when the walk has no way on; take off by stepping off a ledge

Date: 2026-10-31. Status: accepted (Phase 7, wave 11 Track BH; builds on [0042](0042-elytra-flight.md) and
[0047](0047-flight-landing-v3.md)). Server: BDS 1.26.60.6 (`bds-fly`, udp/19204, strict movement).
Details: [../flight.md](../flight.md) "Glide down and ledge takeoff".

## Context

Before this track, a walk to a goal far below could fail with nothing more tried. A pillar, a cliff top, or
the owner's farm platform 135 above home all ended `unreachable` or `no path (exhaustive search)`, even
though the bot carried an elytra. Short goals under `flyMin` never asked autoFly at all. A flight with no
rockets was refused outright, although a glide down needs none.

The takeoff always jumped. The Realm logs of 2026-10-31 showed what went wrong:

- 04:34Z, the farm platform under the spawning box. The sky check refused the jump (correctly: the box
  overhangs the platform). walkOut then picked an "open-sky cell" on top of the box (y 176) that no walk
  reaches, and the walk failed.
- 04:46Z, a `roof` end came down into a tree canopy and left the body in the crawl pose. Every goto
  failed with `no standable node`.

## Decisions

1. **Glide-down fallback.** A `pve.walk` / `pve.come` result of `unreachable`, `no progress` or `no path`
   triggers a look for a glide down, under these conditions:
   - the goal is `glideDownMinDrop` (10) or more below and `glideDownMinDistance` (16) or more away;
   - the elytra is ready (rockets optional);
   - the bot is in the Overworld, on the ground, and not fleeing, guarding, fighting a fire, surfacing or
     holding a combat target.

   The landing is findLanding's (a dry cell with a confirmed walking path). The **whole flight is simulated**
   from each candidate ledge with the brain on stepBody over the live world model. The first one that lands
   on the landing's cells, dry and with no collision, is flown, and the walk finishes the command. If none
   works, the owner is told why and the walk failure stands. The planner's own reason (`GotoReport.why`)
   goes into the log line. Goals above the bot never glide.
2. **Ledge takeoff.** An edge counts when:
   - the drop is 12 or more;
   - a corridor 3 wide and 3 high is free for 10 blocks along the heading (no wall, no overhang);
   - nothing under the first 4 blocks of the fall is closer than the drop.

   The FlyProcess walks to the edge cell. The brain sneaks to the rim, releases the sneak, requests the
   glide as the fall begins, dives at pitch 20 until 0.7 blocks a tick, then climbs or cruises. It is used
   for every glide down. It is also used for flights when the jump takeoff is refused or the start is a
   small platform (`flyLedgeTakeoff`), after a 300-tick simulation of the ledge.
3. **The jump takeoff is simulated** on candidate headings. A heading that needs no steering through its
   climb is preferred, so a canopy across the sky's heading picks another way. When every heading meets a
   solid, the bot walks outside first.
4. **walkOut legs are probed** (`probePath`) before they are walked, at most 6 per leg, so a roof top is
   never a leg.
5. **Prone recovery.** The InputLoop tracks the server's crawl pose (`crawling` / `swimming` flags,
   `boundingbox_height` under 1). An unreachable goto while prone works through these steps:
   - break the cells over the body, leaves first, under the navigator's break rules;
   - wait for the stand;
   - replan once;
   - if still boxed in, replan once more with `allowBreak`.

   FlyProcess runs the same recovery after a landing.
6. **No foliage under an emergency or `roof` landing.** `groundAt` skips leaf, azalea and vine tops.

## Rejected

- **Gliding without a full simulation (a glide-ratio estimate only).** The cliff case showed that the
  brain's own phases decide the reach. Before this track, climb() entered the approach 25 blocks high
  within 62 blocks and landed 13 short. A fixed ratio would have accepted that glide. The simulation
  caught the bug, which is now fixed: a body too high for the approach cruises into the descent geometry,
  and a hopeless approach with no rockets circles down again, at most twice.
- **A crawl move in the planner.** That would mean a whole new body height in astar / grid, which are out
  of bounds for this track. Breaking the head cells, under the same break rules as any dig, covers the
  observed cases.
- **A steep ledge dive** (pitch 40). It costs 17.7 blocks of drop to reach speed, against 8.7 at pitch 20.

## Consequences

- A small platform (3 x 3 pillar) start now always steps off an edge, also for `!fly`. fly-descent's pillar
  starts take the ledge takeoff.
- `GotoReport` has a `why` (the navigator's reason for a failed goto). This is the one additive navigator
  line of this track.
- `BotSkills.goto` has a third retry after the swim-up: `unproneAndRetry`.
- With Track BI ([0049](0049-long-falls-and-clutch.md)): the ledge step-off is flight input, not a
  navigator move, so `Navigator.dropCheck` never sees it. The walk to the edge cell is a goto on the
  platform with no drop. The water-bucket clutch never arms while a flight runs: `FallGuard.intended` is a
  new hook, wired to `controller.active`. The goto chain is swim-up, then unprone, then Track BI's fall
  note. The glide-down fallback wraps `pve.walk` / `pve.come` outside that chain, so it sees the noted result.
- Four settings: `flyLedgeTakeoff`, `glideDown`, `glideDownMinDrop`, `glideDownMinDistance`.

## Measured

How it works: [../dev/flight.md](../dev/flight.md) "Glide down (a walk with no way on)", "Ledge takeoff". On the Realm,
before: from a farm platform 9 x 7, 135 above the goal under the spawning box that overhangs it, `!goto home`: the sky
check refused the jump takeoff (the box), walkOut's first leg went to an "open-sky cell" at the top of the box, which no
walk reaches, then the plain walk ended `no path (exhaustive search)`; a flight that ended `roof` came down in a tree
canopy and left the bot in the crawl pose: every goto said `no standable node ... on oak_leaves`.

`fly-glide-down` on bds-fly (BDS 1.26.60.6): five green runs of 5 cases each (two before merging main, one after the
long falls of decision 0049, two after the temporary scaffold of decision 0051). Typical values; they varied little
between runs.

| Case | Result |
|---|---|
| pillar (bedrock 3 x 3, 40 up, goal 60 away, 0 rockets) | walk `no path (exhaustive search, 9 nodes)`; 16 ledges on 9 cells, the simulation took 533 ms and landed 0.4 from the centre in 283 ticks; real flight: landed 0.32 from the centre, 279 ticks, 0 rockets, 3 corrections, gliding 9.2 under the edge after 18 ticks of walk; arrived, 0 damage, 19 s in all |
| ledge (the same pillar, `!fly` 150 away, 64 rockets) | `ledge takeoff (a small platform)`; landed 0.10 from the centre, 2 rockets, 0 go-arounds, 410 ticks, 0 damage, 24 s |
| noreach (bedrock pillar 12 up, goal 150 away, 0 rockets, `longFalls` off) | every ledge's simulation is down 123 to 132 blocks short; the owner hears `fly: no glide down ...: no simulated glide lands there (...)`, then `goto: unreachable (the way down is a 12-block drop (8 HP); long falls are off ...)`; the bot stays on the pillar, 0 damage, 2 s |
| farm (the platform under the box, `!goto` 400 away and 130 lower) | `ledge takeoff (a roof 12 up)`: 32 ledges on 47 cells, the +x edge; landed 0.03 to 0.07 from the centre, 2 rockets, 0 go-arounds, 732 to 860 ticks; arrived, 0 damage, 41 to 48 s |
| prone (teleported into a 1-high gap under persistent leaves) | BDS sets the crawl pose at once (`box height 0.60`); the goto breaks the leaves over the head (one block, 6 ticks), stands up (`box height 1.80`), and with `allowBreak` digs out 3 more leaves; arrived 12 blocks away |

With `longFalls` on, the noreach pillar is walked down instead (a 12-block drop, 8 HP), so the case turns it off.

Regressions: `fly-land`, `fly-walk`, `fly-overhang` and `fly-roof` passed 15/15 three times (before the merges, after
the long falls with the landing probes fixed, after the scaffold). After merging the long falls `fly-overhang`'s roof
case landed on the roof once, 3 fall damage: the landing probe had confirmed a walk from the roof with a planned 6-block
long fall; landing probes now plan without long falls (`probePath(..., { noLongFalls: true })`).

## Open points

- There is no crawl move. A prone body under blocks it may not break stays where it is and asks for help. Digging out
  of a gap uses `allowBreak` for one walk, under the navigator's break rules.
- A glide down is tried only when the walk finds no way. When the long falls make a hurting drop walkable, the walk
  takes the drop (8 HP for 12 blocks) even with an elytra on.
- During a glide with 0 rockets the low-supply line (`fireworks low: 0 rockets left ...`) still goes out once, although
  the glide needed none.
- The pose log says `prone` while gliding (BDS gives the gliding body a 0.6 box). `state.prone` ignores gliding, but
  the log line is noise.
- The ledge takeoff is sought only when the jump takeoff is refused or the start is a small platform; a wide plateau
  with an open sky still jumps even if a cliff edge is nearer the target.
- The glide-down check (`planGlideDown`'s `simulateFlight`) always simulates the brain in `auto`, while the glide down
  itself flies the setting's style. On a plain floor the two fly the same flare; with `flyLandStyle brake` the check
  may accept or refuse a glide that the brake would fly differently. A glide down that brakes is not measured on the
  server.
