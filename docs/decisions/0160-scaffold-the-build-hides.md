# 0160: The scaffold a finished build hides stays, and the bot never stays up on the build

Date: 2026-12-01. Status: accepted. It builds on [0154](0154-tall-valley-builds.md) (tall valley builds),
[0133](0133-valley-map-art.md) (valley map art) and the fall guard's water clutch. One new setting
(`buildScaffoldKeep`), no new dependency. Details are in [../build.md](../build.md) "Scaffold the build hides".

## Context

A tall valley map art spends about two thirds of its time on scaffold columns: each is put up block by block and dug
down again block by block, though most of it stands under the art's own blocks, where no map ever shows it. On a live
server the art also stopped twice the same way: a walk planned from a strip top with only drops down failed in 0 s,
the job tried again, and the build sat still (`Stranded at height`). And the map itself was never read back: a block
left above a pixel, or a wrong top, stayed until someone looked.

## Decision

1. **A scaffold cell the finished build hides is not dug** when its column ends: for a map art any cell below its
   column's highest art block; for any build (`buildScaffoldKeep on`) a cell below a build cell and walled in at its
   height by build cells on all four sides. A cell in a build cell or one that shows is dug as before. The setting is
   `map` by default (map art only), `on` or `off`.
2. **The bot comes off a kept column without digging it**: a step of at most 3 always; with a water bucket (the clutch
   on, health 12 or more, no hostile near, not at home) a water drop of up to 48 onto a block that takes water. The
   planner keeps as much of the column as it has a way down for, and only lands where the bot is no higher over the
   ground than the column's base (a landing up on a strip left the next walks out of reach) and from where a walk gets
   out of a small pocket. A kept block never costs a cell: a section's plan that leaves a cell the plan without kept
   blocks places is planned again with the columns those cells need dug as before, else without kept blocks (the
   offline measure of an art left its 4 highest cells, a base grown again was kept on). The runner checks the way
   again and digs what is left when it is gone. The elytra glide is not used for this (it needs 16 blocks and more of
   run and its own landing checks). A climb over 3 starts with the bucket in the hotbar, so a fall off the column is
   clutched too.
3. **A walk the build starts from up on the build comes down first**: a water drop to the ground, or else the blocks
   under the feet dug one at a time (never into a liquid or over a drop of more than 3), only when the bot stands more
   than 3 over the ground on build or kept blocks and no walk gets off them. A walk that fails at once from the same
   cell to the same goal twice comes down and tries once more; with no way down the job stops and says how to go on.
4. **Kept blocks are counted and remembered**: the bill and the fetch rounds count them (the scaffold the rounds
   bring), the end line says how many are left hidden, and the progress keeps them as column runs so a resume never
   digs them and knows they are part of the build when it looks for a way down.
5. **A map art ends with a check of its pixels**: each column's top block is read against the file; anything above it
   is dug and a missing or wrong top is placed again (two rounds at most), also on `!build resume` of a done art. The
   end line counts the pixels checked, fixed and not read.
6. **Small faults**: a section with nothing left is passed without the walk to it; a stand whose walk touched unloaded
   world is given up after one try; the status total stays the cells to place (cells found in place count as done, a
   cell tried again counts once, a column's pillar or descend skipped is no skip once every cell it was for is placed
   and its scaffold is gone); the eta waits for 200 cells (or a tenth of the build) and a minute of work; a fetch line
   names each kind once; a trip line says when the server moved the bot.

Walkways at height (standing on the build instead of a column) are not part of this decision.

## Consequences

Kept columns use up their scaffold blocks: the rounds bring more of them, and a column whose cells wait for their
item is still dug whole (it is climbed again). A water drop is a fall the clutch has to catch; it is taken only
under the checks above, and a failed one leaves the bot where it fell with the column dug as before. A done map art
gets its pixel check only when it is resumed.
