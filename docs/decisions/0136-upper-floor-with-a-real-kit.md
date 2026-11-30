# 0136: The upper floor of a large build with a real kit (Track B11)

Date: 2026-11-26. Status: accepted. No new setting. Details: [../build.md](../build.md) "The upper floor with a real kit
(Track B11)"; the rounds are [0134](0134-fetch-rounds-that-fit.md) and [0135](0135-never-stranded.md) items 8 and 9, the
boxes [0129](0129-builds-from-shulker-boxes.md).

## Context

A house of 46 x 18 x 51 (9 406 blocks to place, 125 kinds) fed from 9 shulker boxes built its ground floor with a kit
like a far build's (4 tools, a bow and arrows, an elytra, food, rockets, a throwaway stack, 17 boxes: 27 of 36 slots)
and stalled on its upper floor at 7 818 placed and 1 136 skipped, 6 h after a restart.

- **A column's load did not fit.** A scaffold column's top reaches cells of many kinds. With 9 free slots the load
  before the pillar brought some of them; on the top the others were `out of ... on the column`, tried three times and
  skipped (64 cells, 110 with the ground floor's).
- **A skip took the floor away.** The cells over a skipped floor cell had no stand and no click: 652 `no stand in
  reach`, 210 `walk: unreachable`, each tried three times, each failed walk a search of about 125 000 nodes (28 s).
- **Rounds that only stowed.** Out of a block that a carried box held, with a full inventory, the runner asked a fetch
  round; the round's bill counted the boxes as had and its one step put the loose build items into the boxes; the next
  load took them out again. 57 of 60 rounds before the restart.
- **Three load rules.** A refill took everything left of one kind, a load of the stretch ahead put all but its share
  back, and a stretch's take was exact (5 of a kind for a whole slot).
- **The plan itself gave up cells.** Planned offline with the block registry's shapes, a perfect run still left 48 cells: 16
  out of reach (a floor's second layer under furniture; high walls of a room two floors high over furniture), 20 with
  nothing to hang on (signs on cauldrons, end rods on hooks and on each other, floor buttons mapped as wall buttons),
  7 on or beside blocks the builder never clicks or that had no stand that gives their states. The upper floor's rooms
  are carpeted: once the carpet was down the planner had no stand in them.
- **`!get copper_ore`** ran 30 times in one round on the Realm: the ore drops raw copper.
- **Cut off after a trip.** A plan's stands are joined to where the bot stood when it was made. Back from a fetch
  round on the ground beside a house whose floor lies 2 over it, every walk to a stand of the upper floor's plan was
  `unreachable` after a search of 28 s, cell after cell (8 cells in 4 minutes with 3 218 to go). The reach proof did
  not see it: its box, cut round the upper floor's cells, had its faces over the floor below. A real world
  showed a stall of that shape (nothing placed for 15 minutes while the skips rose by 4).
- **Smooth quartz that went missing.** Two things. The count itself: taken while the bot placed 2 blocks a second, a
  block placed between the read of the world and the read of the inventory was in neither (2 297, 2 293 and 2 296 in
  three counts a minute apart); with the build held for the count it adds up. And one real loss: a click on the front
  of a shelf puts the stack in the hand into the shelf (14 smooth quartz in one click, `rejected` for the block).
- **A craft and the survival kit's keeper in the same ticks.** Both send item stack requests and predict their slots;
  one's rollback wiped the other's prediction. 2 of 6 starts of the house ended in their first round: the craft's
  output on the server and not in the model, or every later move refused.

## Decision

1. **One load rule** (`BuildRunner.restock`): the stretch ahead that fits the build's slots, each kind as the stretch
   places it, room made by putting away the loose build items the plan places last (`evict`: whole kinds, only as many
   as needed, never a kind of the stretch; the whole build's items count, `RunnerDeps.buildItems`), the kinds used
   first taken first. The single-kind refill is the fallback for a load that brought none of the block (one stack,
   room made the same way).
2. **A round only for what a round can do.** `nextFetchStep` stows below 8 free slots only when the bill still brings,
   gets, makes or takes out something. `roundNeed` leaves out the blocks no box takes (a shulker box the build places)
   until the runner is out of one at its cell, then brings all the section places of that kind; a section's start does
   not ask a round for them.
3. **A column's load is sized to the room, the rest waits.** `prepareColumn` runs the load rule from the pillar's
   step. On a top, a cell whose block is not carried returns `wait:` when a box holds it or a round can get it; after
   the descend `columnAgain` loads on the ground and climbs the column again for what waited, at most `COLUMN_CLIMBS`
   (4) times, with a fetch round first when none of it is carried or boxed.
4. **Cells wait for the cells they stand on or click.** The runner keeps what it left open (`missing`); a later step
   with only such a cell to click, or with such a cell under its planned stand and no other stand, waits untried
   (`waitsFor`); `no stand in reach` with cells missing, a walk the proof rules out and a walk the goto found no way for
   from the same cell wait too. What still waits at the end is skipped as `waited: ...`.
5. **Skips are planned again while a round places something.** An `[again]` section and the sweep try their own run
   skips and their plans' skips again, at most `AGAIN_ROUNDS` (3) deep. A section whose cells lie inside the build (a
   retried one, the last blocks, a scaffold block left) is planned over the whole build's area (`insideArea`), so the
   stands the planner takes as reachable from outside are outside.
6. **A proof instead of a walk search** (`sim.ts walkReach`): a flood over everything a goto could do and more; none
   of the stands reached means no walk, and the cell waits. Capped at `REACH_NODES` (80 000, then: reachable). A body
   the proof finds shut in digs out first (0135's `unstick`), then the proof runs again.
6a. **A build's walks never dig.** `GotoOptions.digWay: false` turns the navigator's dig way and its shut-in dig-out
   off for one goto; the runner's walks and the build's short trips set it. The dig way took the build's own stone for
   terrain (a block of the house's floor dug at every restart, a stone smelted to replace it).
7. **A body stands on a carpet** (`feetFree`, `LOW_TOP` 0.13) in `canStand`, the way-out walks and the dig-out's
   search; never a column's base. A column's blocks go only into cells a block replaces (not a button's, a torch's).
8. **The planner's last tries**: a column's base up to `COLUMN_FAR` (4) from the cell when none within 2 serves; a
   stand in cells the build fills in a later layer (`SimWorld.standOver`, the step's `over`, honoured by the runner),
   for plain blocks and blocks with states; a block with states with no stand at its turn waits for the rest of its
   layer as a plain one does.
9. **Blocks nothing holds are refused before planning** (`hang.ts unheld`, `withoutUnheld` in `parseSpec` for a
   structure file): a holder the builder never clicks, a holder the file leaves out inside its own box or a refused
   one for a block that falls without it, two blocks that hold each other.
10. **A Java button's `face`** maps before its `facing` (floor: up, ceiling: down).
11. **A get must bring the item itself** (`getHow`: a mined block whose drop is something else is no get without a
    Silk Touch tool carried, `carriesSilkTouch`), and a fetch step that left the bot with no more of its item
    `FETCH_NOTHING_MAX` (2) times is not run again (`stepTarget`).
12. **A dig-out's pickup reaches every block it dug** (`outRadius`).
13. **One stream of stack requests at a time** (`world/inventory.ts` `own` / `owned`, a counter, no setting): the
    survival kit's own operations and a craft own the slots while they run; the kit starts no background pass while
    they are owned (`handsBusy`), a craft waits up to `OWN_WAIT_TICKS` (40) for a pass to end, and a craft's output
    slot that is empty in the model when the answer comes is filled as the server says (`Crafter.keepOut`). This is
    outside the build module (skills/craft, skills/survival, world): it is what stopped the house's first round.

14. **Cut off: the section is planned again from where the bot stands.** After a fetch round the bot walks back to
    the cell it left (`BuildRunner.backTo`); no walk there, or `CUT_WALKS` (2) walks in a row that find no way while
    building (a walk the proof rules out counts), and the job ends the section's runner and plans the section again
    from the bot's feet over the whole build's area (`RunnerEnd` `again`, `BuildJob.planAgain`, `insideArea`: a
    section's own area can end over the floor below, where the planner takes stands as reached from outside): once,
    and again only after something was placed since. The runner's work stays counted, its scaffold blocks out are dug first; one of them still in a target cell
    is a skip with its reason (`PlanOptions.ours`) and is dug before the sweep (`addLeftOut`). Where nobody plans
    again, after `CUT_PROBE` (4) such walks up to `CUT_PROBES` (2) stands farther on (`PROBE_FAR` 8) are walked to:
    one reached means a pocket, none means the bot is cut off, and every cell that needs a walk waits at once.
15. **The reach proof looks over the whole build's box** (`RunnerDeps.buildBox` from the job; not a sparse build's).
16. **A dig-out after two failed walks (not shut in) never digs a block of the build that drops nothing**
    (`BuildRunner.digCost` with `strict`); shut in, such a block stays the last resort at `DIG_COST.lost`.
17. **A shelf is never clicked** (`skills/place/place.ts isInteractive`: `*_shelf`), as a chest or a pot is not. This
    is the place skill's rule, so it holds for every skill that places a block.

## Alternatives

- **Whole stacks in a load** (a stack takes its slot whatever it holds). Built offline (the real job and runner, a
  fake bot, 15 free slots) the house took 89 loads and 63 stows with whole stacks and 94 loads and no stow with what
  the stretch places; with 9 free slots 376 and 277 against 387 and 3. Dropped.
- **Planning each column's cells by the kit's free slots.** The planner does not know the inventory when a section is
  planned (a round or a refill comes between), and a column that needs 12 kinds with 5 slots must be climbed more than
  once whatever the plan says. Waiting and climbing again uses the room there is at that moment.
- **A scaffold block for a block that hangs on nothing** (an end rod stays without support). The holder's cell is
  taken by the other rod of a pair or by a hook; left for a later track.
- **Sneaking to click a crafter, a cauldron or a shelf.** Not measured; the builder never clicks them.
- **Skipping the rest of a section when the bot is cut off** (no plan made again). The job's `[again]` section would
  plan the cells from the bot's feet anyway, but only after every cell had waited, and a pocket of a few cells would
  take the whole section with it. Planning again at once, with the probes for the pocket, keeps both cases short.
- **A walk search bounded to the build's surroundings in the navigator** (so an impossible walk costs 2 s, not 28).
  It would bound every such walk, but it changes the shared navigator; left for a later track.
- **A lower `LOAD_MARGIN`.** The box layer itself keeps 2 slots; 4 leaves room for a box's pickup and a drop. Kept.

## Consequences

The house builds to the end with that kit through a stop, a resume and a restart: `done`, 0 skipped, blocksdiff 0 of
42 228, 6 566 s from the command (5 151 blocks an hour), 4 fetch rounds of 35 commands, the upper floor's 3 218 cells
in 2 480 s; smooth quartz 2 297 at the start, the restart and the end. See docs/build.md "Measured (Track B11, e2e build-house, 2026-11-27, BDS 1.26.60.6, flat, peaceful)" and,
for what is still open, its "Limits" (a walk that does not begin from one cell of a furnished room, a section's first
plan over its own area, the pickup's own walks). Unit guards: `build-b11.test.ts` (the proof, the waits, the column climbed
again, the load rule, the round's rules, the job's rounds of skips, the planner's last tries, the carpet, the
refusals, the button, the ore rule, cut off and planned again, a scaffold block left in a target cell, the shelf, the
dig-out's cost),
`build-commands.test.ts` "Track B11" (a step that brought nothing twice), `nav-digway.test.ts` "Track B11" (a goto
that says `digWay: false`) and `craft-crafter.test.ts` "Track B11" (one stream of stack requests, the output slot).
