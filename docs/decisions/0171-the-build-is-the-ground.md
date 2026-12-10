# 0171: The build is the ground: its ladders, its doors and a rising column

Date: 2026-12-10. Status: accepted. It changes the planner's walk graph of [0128](0128-builder-at-full-size.md) (a
stand is one a walk of the plan gets to: steps of one up or down) and of [0149](0149-cells-no-walk-of-the-plan-reaches.md)
(cells no walk of the plan reaches), and adds to the column rules of [0128](0128-builder-at-full-size.md) and
[0140](0140-every-block-of-a-file.md) (the last resort's column). One new setting (`buildRise`, 0: off), no new
dependency. Details are in [../build.md](../build.md) "Tall builds".

## Context

A player builds a tower or a house of many storeys from inside it, going up with it: the stairs and ladders it has
placed, its floors and its doors are the way up. The planner's walks (sim.ts `reachableStands`, the stands a plan may
use) stepped one block up or down over full and half tops only. A ladder has a box and no top, a closed door has a box:
neither was a way. A design whose storeys were joined by their own ladders (a pagoda keep of 13 x 25 x 13 drawn by
`!design`) had every stand of its upper floors cut off: their cells were placed from 225 scaffold columns outside (2 121
blocks, about 68 minutes at the Realm's rates) and the floors' middles, out of every column's reach, were skipped `no
stand in reach (no walk from where I stood gets to one)` with the cells resting on them (194 of 1 448). A keep whose door
went in at its first layer was shut to the plan from then on (B33's castle: its upper floors' middles skipped). The
navigator climbs ladders and opens doors; only the plan did not know.

A room 6 x 6 and 50 high had no stand over the ground at all: each stand of its upper walls was a column of its own
(117 columns of 1 334 blocks, `buildColumnMax` 6 and the last resort's 16), and the layers over the last resort's reach
were skipped (540 of 998). With `buildColumnMax` at 60 the planner builds it from one column in the room that grows as
the walls do (47 blocks), but that setting lets every column of every build be that high.

## Decision

1. **Climbers are a way up and down.** A cell holding a ladder or a vine (the navigator's climbers), the head cell free
   or a climber too, neither a cell the build fills later, is a cell the body holds: the planner's walks go up and down
   a column of them, onto one from a stand beside it at its level or from over its top, and off one onto a stand beside
   at its level or one up (off the top rung onto the floor round a ladder's hole). A climber's cell is never a stand.
2. **Doors a hand opens are a way through.** A door that is not iron (or a fence gate) in a feet cell, over a floor,
   its upper half or air over it, is passed at its level. An iron door is a wall.
3. **The same in every walk of the builder's**: the planner's stands (`reachableStands`), the way out of a stand
   (`wayOut`: a storey's way out is down its ladder), the dug way out of a pocket (`digWayOut`: a ladder or a door is
   never dug), and the runner's reach proof (`walkReach`, which already climbed and passed doors).
4. **A rising column** (`buildRise`, blocks, 0 = off, default 0): the column the bot stands on may grow with the build
   up to that height, at most 3 blocks a time as the next cells need, a block of scaffold a layer; a new column is
   still at most `buildColumnMax`, and the last resort's column (decision 0140) may be as high as the rise. It is
   planned only with a water bucket carried (the setting's description says so; a job checks it at each section, a
   fetch round brings one while the setting is on), and the bucket is put in the hotbar again each time the column
   grows past 3 so the fall guard's clutch has it. The rules of every column stay: up and down its own column, never
   walked to or from, dug down at the end.

## Consequences

- The pagoda keep plans with every cell placed and one scaffold block (1 448 of 1 448, about 10 minutes at the Realm's
  rates); a keep shut by its own door has its upper floor placed from inside. B33's castle (no stair or ladder to its
  upper floors) goes from 72 cells skipped to 36: the floor over a storey with no way up is still out of reach.
- A ladder whose cell the build fills later is no way until placed; the planner places a ladder in its layer, so a
  storey above a ladder's top is joined once the ladder is in.
- The rising column is a new way of standing high that can kill (a knock off a column 40 up), so it ships off; the
  coordinator turns it on after a check on the Realm. Off, every plan is the plan before it.
- A tall build with no rise and no stairs of its own (the 6 x 6 x 50 room) still skips what the last resort's column
  does not reach; a planned stair tower or walkway ring is not built (docs/build.md "Tall builds", Still missing).
