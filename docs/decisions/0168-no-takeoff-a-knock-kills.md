# 0168: No takeoff that a knock kills, and no walk home from a far respawn

Date: 2026-12-02. Status: accepted. It adds to [0042](0042-elytra-flight.md) (elytra flight: the brain's landing for
health) and to [0154](0154-tall-valley-builds.md) (its addendum: a build never starves). No new setting, no new
dependency. Details are in [../flight.md](../flight.md) "A walk instead of a flight is always explained",
[../dev/flight.md](../dev/flight.md) "No takeoff that a knock kills" and [../survival.md](../survival.md) "After a
respawn".

## Context

On a live server a map art's fetch round took off with the elytra at 0.78 health of 20. The ledge takeoff took 0.4 at
once and the bot died flying into a wall. Nothing checked the health before a takeoff: the brain lands at once under
`fleeHealth` (8 by default), but not in the takeoff phase, so a takeoff under it was a takeoff and a forced landing
together, two of the knocks a flight takes (the step off a ledge, a wall, the landing's fall) for no way gained.

The bot then respawned at the world spawn about 9 500 blocks from home with keepInventory on. The world model kept the
dead body's health until the server said the new one, so a flight that started at once read 0 and landed (`flight:
ended (health)`), and the trip home after the death walked: a corridor of 9 500 blocks.

## Decision

1. **The takeoff floor is `fleeHealth`, never under the danger line's critical health (6).** An automatic flight (a
   build's trip, `!goto`, `!come`, the trip home) under it is refused like any other refusal: the trip walks and says
   `walking to <goal> (N blocks), not flying: health 3.0 is under 8: no takeoff (...)`, and the walk's re-checks fly
   once the health is back over it. `!fly` ends before anything is moved with the same reason. A flight to flee keeps
   its own rule (it is the way out of a fight). `fleeHealth` is the owner's word for when a hurt bot stops what it does;
   the clutch's 12 (the corridor's health minimum) is the bar for a long corridor in the dark and would refuse most
   trips of a bot that heals slowly. `fleeHealth` 0 (never flee) still keeps the floor at 6: three hearts, one hard
   knock.
2. **At a respawn the world model takes full health** (only after a death: the same packet comes at the join) and marks
   it unknown until the server says the real one. The trip home after a death waits up to 5 s for the server's health.
3. **A respawn farther from home than 1 000 blocks flies home with the kit or stays.** The walk home after a death is
   bounded by its 6 000-tick timeout (about 1 290 blocks of walking) and the coarse layer only covers chunks seen, so a
   farther walk is hours of corridor. Farther than 1 000 blocks the trip home is an automatic flight; when it cannot
   fly the bot stays where it is and says `I respawned N blocks from home and cannot fly: <why>; I stay here (bring me
   an elytra and rockets, or !home go to walk)` as an alert. `!home go` still walks when asked.
4. **A build's resume after a death waits for the bot to be home**: `!build resume` farther than 1 000 blocks from home
   after the death says so and resumes nothing.

## Consequences

A hurt bot walks trips it flew before, until it heals (natural regeneration with the food bar at 18 or more, or what it
eats). A bot that respawns far away with no elytra stands at the spawn until the owner acts; the line
says how. The world model's health between the respawn and the server's word is a guess (20), so the danger line and
the fall rules read full health for up to a few ticks.
