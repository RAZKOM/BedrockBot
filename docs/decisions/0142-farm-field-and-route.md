# 0142: The farm finds its field, plans one route, keeps its seeds and says what it does (Track E14)

Date: 2026-11-27. Status: accepted. One new setting, `farmRoute` (on). Details: [../farming.md](../farming.md) "The field
and its route", "What the farm says", "Seeds: kept, taken back, counted", "Stands a walk reaches cheaply". Builds on the
farmer's loop and its trampling rules ([0016](0016-farming-and-mining.md), Track Z), following the field (Track U) and
the home logistics' take of loose stacks ([0138](0138-rounds-for-a-furnished-part.md)).

## Context

On the Realm the owner gave the bot many carrots by a large tilled field and said `!farm`. Nothing in chat said why it
first put 1 408 carrots in a chest. The walk to its first stand, 14 blocks off, took 93 s and 189 blocks and dug 6
blocks: the stand was chosen by a plan that came back `partial` (cut by its budget over unloaded world), which the
stand check took for a way, and the goto then searched and dug. That stand was the field's water hole, the feet 2
below the farmland. In two later runs the deposit kept one stack of carrots (the rule: the largest stack of each
seed), the bot planted 64 cells and ended `nothing left to harvest or plant` with about 1 100 cells empty and 1 152
carrots in the chest it had just filled. And it went round in "random circles": each round the best stand for what
was in view, with no plan for the field.

## Decision

1. **The field first** (`skills/farm/route.ts` floodField): from the farmland within the radius, every farmland cell
   joined to it (8 neighbours, 1 up or down), across at most 2 columns of other ground at the field's level (a path, a
   water line, grass, a hole); a block over the field's level (fence, wall, hedge, bank) ends it, as do 3 columns of
   other ground, 128 from the start (twice the greedy loop's follow range, which cut a long field worked from one end) and
   8 192 cells; the end line says when the field goes on past them. Unloaded columns are read from the world cache's surface; unknown
   ones are the frontier, and the field grows into them when they load.
2. **One route** (planRoute): stands cover every cell with work; the field is cut into strips 7 wide along its long
   side and swept in a serpentine from the corner nearest the bot; each stand covers the first uncovered cell, never
   goes back along its strip, and leaves no cell of its strip behind it. A stand on the farmland (walking on it never
   tramples; only falls do) must cover 4 cells more than one on a rim, a path or a water edge, so a narrow field is
   worked from round it and a wide one from a line down each strip. Passes repeat for
   cells that still have work (a crop broken, a stand not reached); three passes with nothing done end the run.
   `farmRoute` off keeps the greedy stand each round. `!farm r wait`, the farm chore and `!farm new` keep the greedy loop.
3. **Stands a walk reaches cheaply**: a stand's walk is planned within 2 x its distance + 16 blocks (then + 64 for a
   few), only a `found` plan counts, and the walk's cost is in the stand's score. The farm never digs a way (its walks
   pass `digWay: false`); a goto that finds no way leaves that stand, says so, and takes the next. A stand whose feet are
   more than 0.5 below the lowest farmland it reaches (a hole) only serves cells no level stand reaches, and only with a
   planned way out that drops onto no farmland.
4. **Seeds**: a deposit stores produce that is no seed, then the seed stacks the known empty farmland does not want
   (smallest first) only until 2 slots more than `minFreeSlots` are free, and wanted ones only below `minFreeSlots`; the
   largest stack of each seed always stays. Out of a seed with empty cells left, `!farm` takes it back from its chest,
   else from the home chests (takeLoose), as much as the cells want and the room allows; the end line says what is left
   empty and why (`farm: out of carrot: 1 128 empty farmland left (none in the chest, none at home)`).
5. **It says what it does**: the field and its route, a deposit before the work with what is kept, a move to another
   field with the distance and the range rule, a refused walk (at most 3 a run), progress once a minute, the end.

6. **No jump onto farmland**: with `avoidFarmlandDrops` (the farmer's walks, and now its pickups) a jump, parkour or
   swim-out landing on farmland costs like a fall onto it (`nav/astar.ts`), and the farmer's route check counts it as a
   fall of 1; walks across a field's water line had swum in and jumped out onto the next row, trampling it.

## Consequences

- Measured on a 100 x 15 field with a water line and a path, partly out of view, inventory full (e2e farm-route,
  [../farming.md](../farming.md) "Measured (Track E14)"): the route planted all 1 386 cells in 470 s, 543 blocks walked,
  294 carrots taken back, nothing trampled or dug; the greedy way stopped at 944 (its follow range) after 439 s,
  684 blocks, 1 trampled.

- The farm's first move follows a plan for the whole field; a large field is no longer a sequence of nearest circles.
- A far separate field (more than 2 columns of other ground away) is not part of the field `!farm` means; farmland of
  it within the radius is (it is filled too). The greedy mode still follows by scan edges.
- `farmRoute` is a fallback switch and the e2e's comparison; it is not expected to be turned off.
