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

## Addendum (Track B39): ways the plan makes, columns that pay

1. **A storey no walk reaches gets a way up of its own.** When a cell's only stands lie in a storey that no stair,
   ladder or door of the build joins, the plan digs a cell of that storey's floor from below as a hatch (a plain full
   block of the build that drops itself, beside a full block running down to a reached stand) and puts a ladder up the
   wall under it into the hatch cell, bottom up; its walks then climb it by rule 1. When the plan ends the ladders are
   dug top down and the hatch placed again, all from stands under the storey, so the bot is never left over the hatch
   with no way down. The ladders are scaffold: no cell of the build, never counted placed. At most 6 ladders a way and
   4 ways a plan. It is on: a fall through a hatch lands in its ladder or on the floor at most 6 below, the ladders are
   the navigator's own climbers, and without it the cells it serves were skipped.
2. **A dig-out's cells out of reach are tried again after the rest** (a clear or replace plan), so a cellar's top is
   dug from its own floor once the layers under it are out.
3. **The build's own door, trapdoor or fence gate is its own open or shut** at a resume, in the plan's "already there"
   and the job's held cells (the bot's walks open them). The end check stays strict.
4. **With `buildRise`, a column over `buildColumnMax` is taken when it pays**: its top reaches enough more cells to pay
   1.5 for each block over the limit, besides the 0.75 every block costs (decision 0128), up to the rise. Without the
   rise, `buildColumnMax` holds as before. B33's castle with a rise of 16: 82 columns of 607 blocks (before: 516 of 4 156
   without the rise, 332 of 2 782 with a rise of 24), 36 of them over 6 high.

## Addendum 2 (Track B40): a doorway of its own, a step aside, steps out of a pit

1. **A ring no walk gets into has a doorway of its own while it is built with `buildRise`.** With the build as it will
   be, the stands no walk from the area's edge reaches are an inside; when the build rises 4 or more over an inside's
   floor, one or two cells of its wall at that floor (a plain block still to place, a stand inside and one outside
   beside it in a line, the cell over it still to place or open) wait until the plan's end. The bot walks in, rises on
   a column inside (with nothing left in its top's reach, the column grows to the next cells first), and the doorway
   is placed last from stands outside, the lower cell first. No scaffold block or column goes into a doorway. Without
   the rise every plan is the plan before it; the rise itself stays off by default. A column inside was chosen over a
   walk on the ring's top: the top of a wall is 1 wide beside a drop of its height on both sides (decision 0169).
2. **A cell the body reaches into is placed after a step aside.** A walk ends up to 0.3 off its cell's middle, so the
   body can be in a cell beside its stand: the runner centres on its stand first, else walks to another stand; a burst
   leaves such a cell to the single click. It is never tried three times from where the body is in it.
3. **A pit no walk leaves is climbed out of by steps cut up its side.** When no walk gets from the bot's feet to the
   stands it needs and the feet lie in a pocket (at most 4 096 cells) lower than those stands, the runner digs a stair
   out of it (at most 16 cells, a side up to 6 high) that the goto's strict walk climbs. On the first failed walk it
   digs no block of the build's; after a second, as any dig-out does (the build's blocks placed again later). The
   bridge planner builds pillars in pits whose sides are 6 high or less.

## Addendum 3 (Track DR2): the way up made from inside, nothing of it left lying

1. **A way up is made from the room it climbs from.** Its hatch is dug from a stand under it and its ladders placed
   from stands on the ladder's side of the wall, when such a stand does it; any reached stand only when none does. From
   the nearest stand, outside the house, the ladders went up through the wall and the walk in to them was the long one.
2. **The top ladder, in the hatch, is dug from the rung under it** and the body held there until its drop is picked
   up: dug from the floor below, the drop popped up onto the storey's floor and stayed there under the closed hatch.
   A goto ends on no ladder cell (a climb node is never a goal), so the bot walks to the ladder's foot and climbs as the
   follower does (jump held, sneak to hold), and digs at the off-ground speed (a fifth); a rung not reached, or a dig
   there that fails, leaves the ladder to its planned stand.
3. **A block on the column that no step booked is dug with the column**: a place can land after its step was cut, and
   left in the air over the dug column it refused the next climb's jump.
4. **A descend dig that times out is dug again at once** (after a bite under way); the hotbar's wait of decision 0154
   comes only after a second timeout.

## Addendum 4 (Track B41): the last ring and pit gaps

1. **A ring's doorway is any opening a walk of the plan takes in and out.** Addendum 2 took only a wall cell at the
   inside's floor, a plain block that does not fall, with level ground on both sides; a ring of sand, a tower with a
   floor, a ring on a plinth or on a slope had none and was built from columns outside. Now the doorway's lowest cell
   may be level with an inside stand or a step up or down from it, with a floor under it; the cell over it is open too,
   and the one over that when a step into or out of it needs the head room. Outside, a stand beside it level or a step
   up or down, or a step of scaffold on the ground (placed first, dug last from outside). Its cells may be sand or
   gravel; sand or gravel over it, which would fall into the opening, waits with it and is placed after it from
   outside. Among doorways the one built over already comes first, then the fewest blocks (a step counts 2), then the
   nearest. A ring with none is built from columns outside as before, and the plan's log line says why.
2. **A way up may hang on scaffold of its own, and its hatch may be a block that drops nothing.** Where no wall runs
   down beside the ladder's cells (a room hung under a roof), a scaffold block goes beside each such cell first (placed
   from under the storey, dug top down after the hatch is placed again). A hatch of glass, stone or another block whose
   dig drops nothing of it (or another item) is dug when no hatch that drops itself has a way; one more of its item is
   in the plan's bill. B39's ways come first: a hatch that drops itself, a wall all the way down.
3. **A pit is climbed out of past 6 deep and when its sides may not be dug.** The stair cut up a pit's side digs up to
   32 cells (a side up to 10 high); when no stair can be cut (sand over it: a dig under sand is refused; a side deeper
   than that), the runner climbs out on a column of scaffold in two cells of the pit's floor side by side against its
   wall, a block a level by turns: the block beside the feet at their level, a step up onto it, the block it came from
   dug from there. Never more than two blocks stand, none is left; their drops fall into the pit, so the column uses a
   block a level, and it is not started with fewer carried (the log says so). Up to 16 deep, the last resort's column
   height. The bridge planner builds pillars in pits up to 16 deep.

## Addendum 5 (Track RF16): the pit's way first, the doorway note for rings only

1. **Shut in at the floor of a pit, the pit's way is asked first.** A pit under the build's footprint grown by 3 is
   also "shut in" to the rule of decision 0135 (no walk leaves that footprint), and its dig out cut a niche of 2 into
   the pit's wall on a Realm before the pit's column took over. When the walk's stands lie higher than the pocket, the
   stair or the column of addendum 4 goes first; the dig out follows only when neither is found or the climb fails.
2. **The note `no doorway into the ring` is for a ring with no way in.** A storey whose floor is a block of the build
   over a room under it is entered by its way up (B39), so the plan notes nothing for it.

## Addendum 6 (Track B42): pits of any depth, slab floors

1. **A pit of any depth is climbed out of.** The column of addendum 4 goes as deep as the world (PIT_DEEP, its build
   height) when the bot carries a block a level; there are no rest landings: each block is dug from the next one up,
   and the fall guard's bucket is held from a column of STEP_DROP. The bridge planner keeps its limit (PIT_CLIMB, 16).
2. **A clear that digs a pit keeps its own way out.** One cell of the box's edge at each level, round the edge a cell a
   level, is left as a stair while the rest goes down (no step on a block that falls or beside a liquid, the top one
   beside a stand on the ground); once the rest is dug the bot climbs it and digs it from the bottom up, each step from
   the one over it, the top one from the ground. Its drops fall into the pit and are not walked to. Only a clear of one
   section, of a box at least STAIR_KEEP (6) levels under the ground beside it with both sides 2 or more; a box 1 wide
   or a lower section of a large clear is left by the column.
3. **A bottom slab in the feet's own cell is a stand for a step.** The eye is half a block higher and the head reaches
   into the cell two up; the planner and the runner take such stands for placing and digging, never as a column's base.
   B9's rule (no stand on a half top) stays for walks and columns.
4. **A slab is never clicked on the half face of a slab of its kind** (that makes the double slab), and the end check
   reads a slab's half and a double slab's second slab: a wrong half is placed again, a double slab's cell holding one
   slab is topped up. Both were read done by the block's name.

## Addendum 7 (Track B43): shafts 1 wide, the stair's blocks, one stair for a large clear

1. **A shaft 1 wide is climbed out of.** Where neither steps cut up its side (addendum 2) nor the column of two cells
   (addendum 4) get the bot out, it pillars up the shaft with throwaway blocks (a block a level, when the shaft is open
   over the jumps), or, without enough of them, puts up ladders on a wall that carries them to the rim, carried or
   crafted from sticks. Neither can be taken back: a body in a cell 1 wide stands only on the block under it, and what is
   dug under the body falls to the shaft's floor. They are left in the shaft and the end line says how many.
2. **What a clear's stair loses is said.** Each step is dug from the one over it, so its drop falls past the body to
   the pit's floor, which no walk reaches once the stair is gone: no way up out of a pit leaves it empty and brings
   every block back. The floor is picked up before the climb (the last digs' drops), and the end line counts the
   stair's blocks that fell and the drops a pickup gave up on.
3. **A clear in several sections keeps one stair.** The stair is found for the whole box when the first section is
   planned; each section leaves and holds the steps in its layers, and the last (the lowest) digs the whole stair from
   the bottom up. A sweep, a cleanup or a resumed clear with cells left keeps none.
