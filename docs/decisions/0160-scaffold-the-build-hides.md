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

## Addendum (2026-12-04): `done` is true, the end check

Asked whether anything makes sure no block is missing once a build says done: on a live 2 x 2 valley map art nothing
did. Its done line had no `map pixels:` part: the pixel check's walk to a part not loaded paused the build (a trip of
its own), and the check was not taken up again, so the art ended `done` unchecked. A restart's resume said `118934 of
118730 done` with `51427 not loaded yet (kept done)`: more cells marked than the build had, and cells kept done that
nothing read again; the job's total then grew by 156 supports the resume chose anew from the ground it saw, in sections
done long before. A section of 5 cells cut off was planned again the same and its walk failed the same way again
(about 45 s) before a climb got there. A `!repair` typed during a fetch round was paused by each step the round added
after it (`repair: busy already` for the next one), and the round's upkeep step was not stopped by it. A strip of 384
cells said `384 / 336 placed`. Details in [../build.md](../build.md) "The end check". No new setting.

7. **The end check.** Before a job (a large build, one fetched in rounds, any resume) says done, every cell its progress
   marks done is read, part by part (32 x 32 columns), with a map art's column tops (point 5): a cell gone is placed
   again, a block over a top dug, a wrong top placed again, another block left and said. The parts loaded are read
   first, then the nearest part not read is walked near and read; what each part gave is kept across the pauses its
   walks make and across the rounds, so a part read before a walk counts after it drops out of view (no spot sees all of
   a 2 x 2 art on a server with a chunk radius of 10). A later round reads only the parts a section changed since and
   those it could not read; the cells gone share the section check's end rounds, the tops have the pixel rounds. The
   end line says it on a map art and whenever the check walked, found another block or could not read a cell.
8. **No `done` over cells nobody read.** A cell counted done whose part did not load where the bot walked stops the
   job (`the end check could not read N cells ...: !build resume reads them`). A map art, and a build whose plan skips
   cells not loaded, run as a job whatever their size (a plain run has no end check, and left those cells out of its
   count: `done, 192 / 192 placed` for an art of 512).
9. **The build's own cells at a resume.** The total is the cells of the build as resolved now; a cell marked done that is
   no cell of the build is unmarked and said. A valley art's supports are chosen when it starts and kept in the
   progress, so a resume builds the same ones; a progress from before keeps, once, the cells it marks that are no art
   cell and the supports computed under art not placed yet.
10. **A plan made again that is the one cut off climbs at once.** When a section cut off is planned again from where the
    bot stands and the plan is the one cut off (the same steps and stands), its runner climbs to the first stand
    before walking.
11. **A command given during a build is waited for.** While a user command given after the build began holds a
    process (its own scope: not a step the round dispatched), the build's next step waits for it (its next process,
    the round's box, food and upkeep steps), said once a command; the time waited is not counted against the round. A
    round's upkeep step stops at once when such a command takes control from the round.
12. **A section's plan skips are in its work** (the status total of point 6): cells a plan skips (out of the loaded
    world, out of reach) stay in the total until they are placed or skipped; an [again] section of the skips of a
    section in no total (the sweep's) is in none either.

Measured (e2e build-endcheck, BDS 1.26.60.6, a flat art of 512 cells two map squares wide, chunk radius 4): before, a
plain run, `done, 192 / 192 placed` with no end check and 320 cells never placed; after, `done, 512 / 512 placed ...;
end check: 512 cells read (2 walks to parts not loaded); map pixels: 512 checked, 1 fixed`, a cell broken out of the
bot's view found and placed again. Across a restart with 6 cells broken out of view, the resume kept 320 cells done
unread, the check walked 3 times and placed the 6 (`6 fixed`). 0 cells differ from the file after both. A strip of 384 cells fetched in 4 rounds: `384 / 336 placed` -> `384 / 384
placed`.
