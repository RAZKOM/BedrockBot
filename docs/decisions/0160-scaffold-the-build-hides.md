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

## Addendum 2 (2026-12-04): pixels by map colour, dirt pixels as coarse dirt

On a live 2 x 2 map art the owner saw grass in the art on the panel's map. Three cells the file wants as `dirt` held
`grass`. The ground's grass spreads onto exposed dirt tops on random ticks, then on to the dirt beside them. The end
check reported `169 blocks over or in an art top to dig, 0 tops to place again`. It could not see the grass, because it
took grass for the dirt placed (decision 0135, a house's rule). Details are in [../build.md](../build.md) "Pixels by map
colour". No new setting.

13. **A map art's pixel is checked by its map colour.** A column top is right when it is the wanted block, or another
    block with the same Bedrock map colour. Grass on a dirt pixel is wrong. A block the game turns into another (dirt)
    is never right for another block's pixel. Builds that are not map arts keep decision 0135's rule.
14. **A pixel of a block the game changes is built as a stable block of the same colour.** For now that means dirt
    pixels become coarse dirt. The plan swaps it in; the art file is not changed. The hidden cells and the supports keep
    their blocks. The start line, the materials reply and the status say it once.
15. **Coarse dirt is crafted** from 2 dirt and 2 gravel, which make 4. Gravel is a raw material like any other: it comes
    from `!get` or the home chests. The owner gives the file's own materials, and the bot crafts the ones derived from
    them.
16. **An art built before is fixed by its end check.** On a resume, a dirt pixel marked done that holds dirt or grass
    stays done, and the resume line counts it. The pixel rounds dig it and place coarse dirt. The end line counts them
    (`(K dirt pixels made coarse_dirt)`).
17. **The pixel round works part by part.** Each part of 32 x 32 columns gets one section that digs the listed cells
    (the blocks over or in its tops) and then one section that places its tops. Before, every column had a dig section
    of its own. The digs also take tops that a resume left as another block, which were skipped before.

Measured on BDS 1.26.60.6 with e2e build-dirt:

- On a map, coarse dirt and dirt show the same colour, 130,94,66 level.
- With random ticks at 200 for 60 s, grass took 16 of 16 dirt cells beside it and 0 of 16 coarse dirt cells.
- A flat art of 16 x 8 with 86 dirt pixels was measured before and after this addendum:
  - Before, it was built with dirt and the end line said `map pixels: 128 checked, 0 fixed`. After the 60 s, all 86
    pixels were grass. Six were then set back to dirt and the art was resumed. The resume said `128 checked, 0 fixed`,
    and 86 cells still differed from the file with coarse dirt for dirt.
  - After, the start line said `dirt pixels built as coarse_dirt (...)`. One fetch round took dirt and gravel from
    the home chest and crafted 86 coarse dirt. The build ended with 0 cells different from the file and `128 checked,
    0 fixed`. After the 60 s, 0 pixels were green. Six pixels were then set to grass and 6 to dirt, and the art was
    resumed. The resume said `12 dirt pixels to build again as coarse_dirt`. One part needed one dig section and one
    place section, and the end line said `map pixels: 128 checked, 12 fixed (12 dirt pixels made coarse_dirt)`.
    Afterwards 0 cells differed from the file.

## Addendum 3 (2026-12-05): repair rounds that bring enough, true counts, no scaffold left

The pass that made a live map art's dirt pixels coarse dirt (addendum 2, point 16) showed four faults. Its repair rounds
brought 18 to 60 coarse dirt each with 26 to 28 slots free: 14 rounds for 1 806 pixels. Its end line said `51 still
wrong after 2 rounds` of blocks the last round had dug. A resume of the stopped pass said `117877 / 117718 placed`, then
`119021 / 117718`. And scaffold stood over the art after `done`: 32 blocks the end check's own sections had left out,
and on an earlier day a pillar staircase of 169 blocks found by the end check. Details in [../build.md](../build.md)
"What a fetch round gathers" and "The end check". No new setting.

18. **A round brings the rest of the build's need of the kinds it brings.** When the running section needs more of a
    kind than is had, the round asks, of that kind, what every section after it places too (the end check's repair and
    pixel sections included), as far as the room holds and as far as it can be had without a gather: carried, boxed,
    loose at home, or crafted from those. Kinds the round does not bring keep decision 0134's rule (their own section's
    round), so nothing is crafted ahead that the round would not craft anyway.
19. **`still wrong` is the world after the last round.** A round's dig sections make the next round read their parts
    again, as its place sections do, and so does every loaded part; the last round reads the wrong tops and the blocks
    over tops once more and says only those the world still shows. A column read wrong again is not counted fixed.
20. **Placed never past the total.** A cell the plan finds holding another block is no work of its section; a later
    round that places it counts it in the total as it does.
21. **No scaffold outlives the build.** The scaffold a run leaves out is dug when the sections are done and again after
    each end-check round that adds sections. A climb keeps every throwaway block that appears near the body while it
    walks (the world's block updates), not only those in the box it scans. A scaffold block still out at the end is
    said in the end line.

Measured (e2e build-repair, BDS 1.26.60.6, flat, peaceful): an art of 128 x 8 (384 dirt pixels in three parts, 12
cobblestone blocks over the tops of a fourth) built, its dirt pixels set back to dirt, resumed, stopped as its pixel
round started and resumed again. Before: 3 fetch rounds of 128 coarse dirt each, `done, 1024 / 640 placed ... 393
fixed ..., 9 still wrong` with 0 cells wrong in the world (blocksdiff). After: 1 round of 384 coarse dirt, `done, 1024 /
1024 placed ... 393 fixed`, nothing said still wrong, 0 cells wrong. Both runs took about 860 s (the home chests 10
blocks from the art: a round there costs little; at a far home each round saved is a trip) and left no block over the
art (6 scaffolds placed, 6 removed); the scaffold an end-check round leaves out and a climb above its scanned box are
shown by unit tests (build-b32).

## Addendum 4 (2026-12-07): wrong blocks are said, a done build is read again

Round 4's Realm check ran a file build of 264 cells (a box of cobblestone and oak planks). After it was done, 5 of its
cells were set to air and 3 to stone. `!build resume` answered `is done (nothing to resume)` without reading anything.
A new `!build file` of the same box planned `5 to place, 256 there already, 3 occupied (left)` and ended `done, 5 / 5`.
After a stop and a resume the job ended `done, 261 / 261 placed`. The total had lost the 3 cells of stone, and no line
named them. Details in [../build.md](../build.md) "The end check" ("Cells holding another block are said", "A resume
of a done build reads it"). No new setting.

22. **A cell holding another block stays in the total.** The cells a section's plan finds occupied are in its work, so
    the total is every cell of the build. Such a cell is held: never counted placed, and never dug.
23. **Placed counts only what is right.** A cell counted done that the end check, or a resume's survey, reads holding
    another block comes off the placed count and is held. The end check reads the held cells too: one holding its
    block now is done, and an empty one is placed.
24. **The end line says the held cells:** `N cells hold another block (left as they are): x y z block, ...`, the first
    3 and then a count, with all of them in `!build more`. A plain run says the cells its plan found occupied that
    still hold another block. The progress keeps how many there are, and a build done but for them is done.
25. **A resume of a done place build reads it.** When every cell is known and in place, or holding another block, it
    answers done with its count and the held cells. Otherwise it goes on like any resume, and its end check reads every
    cell. A done clear or replace answers as before. Replacing a held cell (a setting or argument, only with
    `allowBreak`) is not made: a build never digs what it did not place.

Measured: unit file build-b33, 10 tests, 9 of them fail on the source before (the 10th guards the pillar's own kind when
nothing else is carried). A floor of 25 with 5 cells set to air and 3 to oak planks: before, the resume answered `is
done (nothing to resume)`. After, it said `17 of 25 done; 8 changed since, 5 air again (placed again): ..., 3 another
block (left as they are): ...; done before: every cell is read again`, placed the 5, and ended `done, 22 / 25 placed
...; 3 cells hold another block (left as they are): ...`. A second resume answered `is done (nothing to resume): its 25
cells read, 22 in place; 3 cells hold another block ...`. A job over 3 cells of dirt: `22 / 22` -> `22 / 25 placed`. A
cell swapped after its section ran: `25 / 25` -> `24 / 25`. No Realm run.

## Addendum 5 (2026-12-08): held cells are never billed, one total, walks to stands

Round 5's Realm check ran a file build of 218 cells (a 7-wide box of cobblestone with an oak roof) with 3 cells of stone
in it. After it was done, 5 of its cells were set to air and 3 to andesite. The resume billed `8 cobblestone, 3
oak_planks` for 5 cells that needed 3 and 2, and with 4 and 2 carried it refused `need 4 more cobblestone, 1 more
oak_planks`. Given the whole bill it placed exactly 5. During the first run, `!build status` said `/ 215` while the
resume and the end said 218. The 5-cell repair took 86 s, 79 of them walking. Details in [../build.md](../build.md)
("Held cells are never billed", "Stands no walk gets to are no goal", "Cells holding another block are said"). No new
setting.

26. **A held cell is never billed.** The bill counts only the cells the build will place. A job leaves out of its bill
    and its sections' items every cell its plan will leave holding another block, by the plan's own rule (plan.ts
    `cellFill`). That covers the start, the resume, the fetch rounds before a section is planned and the status's need.
    It still bills a cell holding a scaffold block of the build (dug, then placed), a cell not loaded, and every wrong
    top of a map art (its pixel rounds dig and place them). The held cells stay in the total.
27. **One total.** A plain run's total holds the cells holding another block, as a job's does, in `!build status`, the
    stop line and the end line alike. Cells already holding their block when a build begins stay no work of it, in a
    plain run as in a new job. A clear and a replace keep their work as the total.
28. **A walk to a stand.** The stands that no walk from the bot gets to are no goal of the walk. These are stands shut
    in by the build's own blocks, such as the inside of a box whose walls and roof are up. The reach proof's whole flood
    (sim.ts `walkReach`, `all`, at most 20 000 cells) tells which they are. A walk from the ground goes the short way
    first, bounded by the nearest stand (`nearWay`), and then the walk of any length, as a walk from the build's top
    already did. From a cell where the short way found none while the world did not change, it is not tried again (a
    bot stuck in one spot: decision 0136's count of walks that found no way stays what it was, plus one short way per
    plan).

Measured: unit file build-b34, 10 tests. 8 of them fail on the source before; the other 2 guard the dig's tool for a
scaffold block (the fastest carried, else the hand: a shovel when carried). A resume of a floor of 25 with 5 cells set
to air and 3 to oak planks, 5 stone carried: before, it billed 8 stone and refused `need 3 more stone`. After, it placed
the 5 and ended `22 / 25`. A job over 17 cells in place, 3 of oak planks and 5 empty: billed `stone 8` -> `stone 5`. A
plain floor over 1 cell of oak planks: status `/ 24` and end `24 / 24` -> `/ 25` and `24 / 25`. A hole in a closed box
with the bot outside: walk goals inside the box -> none. A walk from the ground: unbounded at once -> bounded, then
unbounded. e2e build-endcheck `box` on bds-build (105 cells, 3 of them set to stone and 5 to air, then resumed with 3
cobblestone and 2 oak planks carried): before, the resume billed `6 cobblestone, 2 oak_planks` and refused `need 3 more
cobblestone`; after, it placed the 5 and ended `102 / 105` with the 3 held cells said, blocksdiff 0. No Realm run.

The repair's walks (from the raw log) were slow because of mobs inside the box. 4 zombies, a spider and a creeper had
spawned in its dark inside at night. The guard ignored them (`no path within 4000 nodes`), and the moment the box was
cleared they came out and were killed. The navigator's mob avoidance (nav/avoidance.ts: up to 80 ticks a feet cell
for each mob within 5 blocks across and 3 up or down) priced every stand round the box. The first walk went to 12
stands, 11 of them inside the box, and planned 8 times (113 000 to 651 000 nodes) over 31 s. A walk of 8.8 blocks to
the north side searched 610 000 nodes in 7.8 s. A walk round the box to its west side took 47 blocks. Point 28 drops
the stands inside. The price of a mob shut in where no walk joins it to the bot is the navigator's own rule, and it is
not changed here (see the track's hand-back).

