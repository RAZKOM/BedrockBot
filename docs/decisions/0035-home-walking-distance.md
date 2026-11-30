# 0035: Home containers by walking distance, an unreachable memory, a read cap per scan

Date: 2026-10-29. Status: accepted (PLAN.md Phase 7 wave 9, Track AN; follow-up to 0028).
Server: BDS 1.26.60.6 (`bds-home`). Details and numbers: [../home.md](../home.md) "Walking distance".

## Context

On the owner's Realm the first session scan found 181 containers within `homeChestRadius` 16 of home
and walked to each one; every chest above floor level ended `goto: unreachable` after several plans,
and the next session tried them all again. The owner asked for walking distance as the measure, or a toggleable
setting.

## Decisions

1. **Radius as the filter, the planner's path length as the distance.** Every candidate gets a bounded
   probe plan (4 000 nodes / 300 ms, sliced on the main thread like the miner's probes, no digging or
   pillaring) from home, or from the bot when it stands at home. No path, or a path longer than the new
   setting `homeChestWalk` (32 path blocks), makes the container unreachable. `homeChestWalk 0` is the
   toggle: no probes, the radius alone, as before.
2. **Unreachable is remembered.** The chest record keeps the reason and the time (`chests.json`); scans
   skip it for an hour, `!chests scan` retries at once, a read clears it, `!chests clear` forgets it.
   Unreachable containers are never unload targets. `!chests unreachable` lists them (3 messages at most).
3. **Probe all, then read at most 64.** Probes are cheap (8 to 9 ms per candidate on bds-home); walks are
   not. The nearest 64 by path length are read per scan, the rest is pending for the chore's next idle
   moment at home.
4. **One goal for the probe and the walk**: `getToBlock`, reach 4, `face: false` (main's container
   rule), and a new option `low: 3`: from a side column the feet may be up to 3 blocks below the
   container (3-high stacks, pillars, shelves), reach still decides.

## Consequences

- 181 candidates cost about 2 s of probing and at most 64 walks per scan; the 41-odd unreachable ones
  cost nothing for an hour.
- A container reachable only by digging or pillaring counts as unreachable (the owner's base is not
  dug into); a probe from home with no standable start falls back to the radius alone.
- The scan line changed: `chests: 181 within 16 blocks, 140 reachable within 32 path blocks, read 64
  (76 pending), 41 unreachable, in 95 s`.
- Later: the default `homeChestWalk` is 64 (a multi-floor house's upper-floor chests are 40 to 45 path blocks from a
  basement home), and a probe from the bot's spot that finds no path while the bot stands off home's block is made
  again from home ([docs/dev/home.md](../dev/home.md) "Walking distance probes").

## Measured

Probe cost on bds-home (home-reach e2e, flat world, final code): 6 candidates in 46 to 58 ms of wall clock, 7.7 to 9.7
ms per candidate (4 runs, 2 on the final code); the 2 walled-in ones run to the 4 000-node budget, the 4 others finish
in a few hundred nodes. A unit test on a generated world with the same layout gives the same verdicts. So 181
candidates cost about 2 s of probing (at most 181 x 300 ms if every one hit the time budget), instead of 181 walks.

The `home-reach` e2e (2 floor chests, one with 5 coal; a chest on a 3-high stone pillar; 2 chests walled in by 3 x 3 x
3 stone; 1 chest 12 blocks away in a walled room whose door is on the far side), with `homeChestWalk` 32:

| What | Result |
|---|---|
| `!chests scan` | `chests: 6 within 16 blocks, 3 reachable within 32 path blocks, read 3, 3 unreachable, in 4.9 to 5.1 s` (walled: `no path within 4000 nodes`, far: `path 38 blocks`); `!chests unreachable` lists the 3, `!chests` counts them apart |
| `!set homeChestWalk 0` + `!chests scan` | the far chest is read, the walled ones fail their walks (`goto: unreachable`): `read 1, 2 unreachable, 3 read less than 10 min ago, in 48 to 52 s` |
| final code | 2 runs of all three home e2e files in parallel, 8/8 green each (141 to 147 s); 2 earlier runs (before `face: false`) green too |
