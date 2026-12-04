# 0169: Walkways: the build's own blocks at height as stands

Date: 2026-12-04. Status: accepted. It changes the edge rule of [0128](0128-builder-at-full-size.md) (Track B3: no
stand beside a drop deeper than the safe edge) for builds with the new setting `buildWalkways` on, and adds to
[0154](0154-tall-valley-builds.md) (the water drop) and [0160](0160-scaffold-the-build-hides.md) (the scaffold the build
hides). One new setting (`buildWalkways`, off), no new dependency. Details are in [../build.md](../build.md) "Walkways"
and "The drop's air keys and its end".

## Context

A player builds a staircase map art standing on what is already placed. The bot stood on the build's own blocks only
where no drop deeper than 3 is beside the stand, and a map art's strip has such a drop at both sides, so every high cell
was reached from a column that was climbed, used and dug down (or kept and dropped off by water). Columns are most of a
tall art's time (Track B27: pillar jumps, scaffold digs and the walks to their bases about 2 of 4.8 hours).

The sneak key holds a body on the edge of the block it stands on (the edge rule the water drop's step to the edge
already uses). A body that sneaks on a 1-wide strip cannot walk off it, so the strip is a floor.

## Decision

1. **A walkway cell** is a stand on a full block of the build (a placed cell, or a kept scaffold cell the finished
   build hides; a full cube, the floor the edge rule was measured on) beside a drop deeper than the safe edge. The body
   holds the sneak key there and moves with whole keys only:
   level steps sneaking, steps down of 1 or 2 by the water drop's step without the water, a step up (a jump) only where
   neither end is beside a deep drop; never a sprint, never a jump beside a deep drop. A walkway is used only with a
   water bucket carried; without one the build's blocks are stands only where a fall costs no health, as before. A
   scaffold block still to dig is never a walkway floor (a column's top is never walked off).
2. **The navigator never walks a walkway.** Before any of its walks the runner comes off by the build's own ways: a walk
   along the build to the ground, a step down onto a landing no fall hurts, or the water drop; the cheapest by time.
3. **Planned by time, not by rule.** The planner prices a stand reached along the build (its steps sneaking, its steps
   down and up) against a column (the walk to its base, up, dug down or kept and dropped off) with one table of times
   (walkway.ts `WALKWAY_S`), each value with where it was measured, and takes the cheaper. A kept column's top stays the
   bot's stand when a walk along the build goes on from it to a cell the top does not reach. Up on a walkway the
   nearest cell comes next, as the walk goes; a plan that comes off a walkway looks for its columns from where it lands.
4. **The rules that stay**: no stand with the head in a block; a walkway counts as a column for `onScaffold()`, a stop,
   a resume, a pre-emption and a death; the cells, the bill and the fetch rounds are unchanged.
5. **One setting, `buildWalkways`, off by default**: a body behaviour that can kill ships off until it is tried on real
   terrain. Off, every plan is the plan before it.

## Consequences

- The sneak's edge rule is relied on only where it was measured (the probe e2e build-walkway: level steps, pushes
  against a strip's end and sides, turns, steps down of 1 and 2, placing and digging, a knock), at the e2e area and
  at x 9 600.
- A walkway only comes into a plan when the bot is up on the build already: from a kept column's top, or a build started
  up there. From the ground no walk along the build leads up a strip 20 high, so a map art from the ground still climbs
  a column to each strip's first cell.
- Walkways pay where the next cell at height is reached from a block the bot walks to level or downhill, as a strip
  placed beside a strip already up (127 -> 27 s in the build-height case). A staircase map art on the valley rule
  (decision 0133) does not use them: its strips step 1 or 2 by the column's parity and are built uphill from their low
  end, while a walk along one goes downhill only. The tall e2e art's plans priced a walkway against a column 173 times
  and the column won each time, with no walkway stand in reach of the cell (docs/build.md "Walkways", Measured). A
  strip placed from the top down while walking down it is not built (Still missing there).
- The time model's values for a column come from the e2e runs and the live time lines; a stand that is much slower on
  another server is priced wrong until measured there.

## Addendum 1 (2026-12-04): the water bucket is build gear

On a live server an unload at home stored the build's water bucket in a chest, and the build's columns came down by
walks and digs for 9 hours with no water drop. While a build runs or can be resumed and comes down by water
(`buildScaffoldKeep` on, or `map` for a map art, or walkways on), its water bucket (or an empty bucket) is build gear:
the home unload and the build's park never store it, and a fetch round, a start or a resume with none carried takes one
from the home chests (a full one first, else an empty one); the runner fills an empty one at water near the site before
columns a fall off would hurt.

## Addendum 2 (2026-12-04): the drop keeps off the column's face, and its end is the server's

On a live server a water drop of 15 beside the column the bot had come up came to rest against that column's face (the
box 0.0002 into it, the server's float32 position in steps of 1/1024 there). The bot's movement model stood the body on
the column's side 7 blocks over the landing, the drop ended `landed elsewhere` while the server still had the body
falling, the fall guard no longer wanted the clutch, and the landing cost 2.4 HP. The movement model's handling of a
face is its own matter; the drop is made robust to it:

1. In the air whole keys aim the body's rest point at the landing's middle (within 0.06) and keep the box at least 0.08
   off the top's face (descent.ts `airKey`); the walkway's step down uses the same keys.
2. The fall never ends on a stand the model reports more than 1.2 over the landing, nor while the server's last
   correction has the body falling higher than that; it ends in the water, the server's landing, or the clutch.
3. The fall guard is told where the wanted fall started (`FallGuard.wantedFrom`) and counts the fall from there; the
   drop waits for the clutch while the server's corrections still have the body falling.

## Addendum 3 (2026-12-04): any fall off a walkway is the clutch's

The sneak's edge rule does not hold against a knock. In the probe a husk's hit knocked the bot off a strip 12 up (its
middle 1.97 from the cell's middle), and the fall guard's own rule let the fall go by because it left `fallMargin`: 20
-> 7.5 HP, no clutch. While the body stands on a walkway the runner wants the clutch for any fall (runner.ts
`walkwayClutch`, `FallGuard.wanted`), the water bucket in the hotbar first; the wish is let go once the body is down off
the walkway (a fall under way keeps it until the body is on the ground, at most `CLUTCH_SETTLE` ticks), and at the
runner's end. The same knock with the clutch wanted: 20 -> 18.5 HP (the hit only), the clutch's water under the
body, 0 HP from the fall.
