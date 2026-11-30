# 0148: What changes under a build: liquid in its cells, cells undone since placed, an end line that keeps its counts (Track B19)

Date: 2026-11-29. Status: accepted. It builds on [0124](0124-block-states.md), [0130](0130-build-replies-that-fit.md),
[0131](0131-fetch-builds-that-run-by-themselves.md), [0140](0140-every-block-of-a-file.md) and
[0146](0146-layered-blocks.md). There is no new setting and no new dependency. Details are in [../build.md](../build.md)
"What changes under a build".

## Context

- A build cell that held water or lava, a source or flowing, was left out of the plan as `occupied`: the plan's and the
  runner's test for a cell a block goes into (`replaceable`) leaves liquids out, while the place skill clicks into
  them. A cell the file leaves empty kept the liquid it held.
- On the Realm a creeper blew away cells of a house after they were placed. The job read its cells only at a resume,
  so the running build ended `done` with holes, and a round that could not get their items said nothing of them.
- In build-layers a snow cell found melted by a section's last check was topped up by the melt round, melted again and
  was still listed `with other states` beside the snow note. The end line put its lists before the layer counts, and
  the chat's cut took the melt count.
- A resume said `1 another block (left): x y z air`: the survey kept one list of examples for all three kinds of
  change, and the line printed it after the last count.
- On the Realm 6 cells of a wall were skipped `pillar: no stand that gives its states`. Offline plans of the house from
  stands round it skip none; from a start no walk joins to the wall every cell with states there is skipped with that
  reason. The reason was the same for a cell no stand reaches at all.

## Decision

1. **A block goes into a liquid.** `placeInto` (sim.ts) is `replaceable` or a liquid. The plan's classification, the
   second cells of a two-cell block, the runner's occupied checks, bursts and state placements use it. A water cell of
   the file over lava stays `occupied`.
2. **The liquid in the file's empty cells is drained.** Before the build's own water sections, or at the end, a job of a
   structure file looks through its box for liquid in cells the file leaves empty (drain.ts `drainCells`). A body
   (6-connected) is drained when it touches no liquid outside it and has at most `DRAIN_MAX` (256) cells: a section of
   scaffold steps fills each cell with a throwaway block, the lowest first, then digs them, the highest first
   (`planDrain`). A body the liquid flows into from outside the build, or a larger one, is left. The end line says how
   many were drained and left, and why. A file build with such liquid runs as a job (`hasDrain`).
3. **The job reads its done cells again.** After each section, and before `done` at most `UNDONE_END_ROUNDS` (2) times,
   the job reads each cell the progress marks done (`findUndone`): air, a liquid or a block without a box where the
   build's block was, or a layered cell with fewer than the file. Snow is left to the melt rounds. Another block is
   left too, because a resume names it. The cells found are unmarked and placed again by a section of their own, next,
   with what is carried or fetched. The check is one read for each done cell, so a 100 000-cell build is checked in
   well under a second. No check runs right after such a section, so a cell broken again each time cannot loop.
4. **A stop names them.** A round that cannot get an item adds `12 quartz_block cells undone since placed (a blast or a
   player?)` for its kinds. The end line says `N cells undone since placed, M placed again` and what was found gone
   again after the end's rounds. A cell placed again counts once in the placed total.
5. **The end line's counts come first.** The done line is the counts (placed, skipped, sections, scaffolds, plain
   banners, the layer and snow notes, the changes above), then the lists (missing kinds, skipped cells, other states,
   refused). When it does not fit `REPLY_LINES`, the lists are cut from the last, each leaving its count (`; 3 with
   other states`), and the line ends `(all: !build more)` (reply.ts `endLine`). An entry that a later section's
   runner placed is dropped, and a snow cell with fewer layers is counted as melted, not listed with other states.
6. **Each resume count has its own examples** (`resumeChanges`): `2 air again (placed again): ..., 1 another block
   (left): ...`. A liquid in a done cell is named as the liquid.
7. **A cell no stand reaches says so.** A block with states that no reachable stand reaches is skipped with `no stand
   in reach (no walk from where I stood gets to one)` (`NO_STAND_REACHED`). `no stand that gives its states` now means
   a stand was reached and none gave the states.

## Consequences

- A build in a flooded site places its blocks and empties the cells it closes in. A pier over the sea or a house
  across a river keeps the water that flows in.
- A build that is griefed or blown up while it runs ends with its cells back, or with a stop that says what is
  missing and why. A cell broken again and again is placed at most twice more and then said.
- A job's draining digs only throwaway blocks it placed, and the cells it fills are never the build's.
- The end line no longer loses a count to the chat's cut. Its full text is kept for `!build more` as before.
- Left open: a plain (not job) run does not read its cells again. A body of liquid fed through a block the build
  places later is drained only when that block is in by the end. The Realm wall's exact cells and start are not known.
