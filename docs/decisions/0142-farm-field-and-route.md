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

## Measured

e2e `farm-route` (gate `FARM_ROUTE=1`), a flat test world, crops' random ticks off, the real afk task. Times from
`!farm` to its end line; blocks walked sampled every 100 ms; trampled = farmland turned to dirt, read by the truth pack;
dug = a hash of the strips round the field before and after. The rules: docs/dev/farming.md "The field and its route".

| Case | Result |
|---|---|
| rim: 9 x 9 round a 2-deep water hole, a fence on two sides, inventory full (30 stacks of carrots, 6 of cobblestone), chest 3 off | the field line, then `inventory full, storing 256 carrot ... first (keeping 1 664 carrot to plant)`, then `route of 2 stands, about 30 s`; first planting 4.9 s after the command, 80 of 80 planted in 25 s, 19 blocks walked, 2 stands (both on the farmland beside the hole), none in the hole, 0 trampled, nothing dug (every run) |
| take: 9 x 9, 16 carrots carried, 128 in the chest | 16 planted, `out of carrot with 64 empty farmland left: taking up to 64 from the chest`, `took 64 carrot`, 80 of 80 planted in 27 s |
| none: 9 x 9, 10 carrots, none in the chest, no home | `farm: out of carrot: 70 empty farmland left (none in the chest, no home set)` in 7 s |

The large field: 100 x 15 with a water line along it (one row) and a path across (one column), 1 386 cells; the bot by
the chest at its west end, the server's chunk radius 5 (asked 3), so 270 of its 1 500 columns are out of view at the
start; 18 stacks of carrots carried and 18 of cobblestone (inventory full), 6 stacks in the chest. The same field is
built again for each mode:

| | route (`farmRoute` on) | greedy (off) |
|---|---|---|
| planted | 1 386 of 1 386 | 944 (the follow range, 64 from the start, ends it) |
| time | 470 s (0.34 s a cell) | 439 s (0.47 s a cell) |
| blocks walked | 543 (0.39 a cell) | 684 (0.72 a cell) |
| stands | 44 (64 planned in 2 passes: the field grew by 252 cells as its far end loaded) | 28 (31 walks refused by the jump rule: across the water line) |
| deposits and takes | 60 carrot stored (inventory full), 294 taken back from the chest in 1 trip | 183 stored |
| trampled / dug | 0 / 0 | 1 (in a pickup walk) / 0 |

Earlier runs of the same case on the way to the final code: the route first trampled 2 cells (walks across the water
line, `swimOut`: fixed by the jump rule) and then 5 (pickups walking across the line: the farmer's collect now passes
`avoidFarmlandDrops`); the greedy way trampled 2 or 3 cells in each run before those fixes and 1 after (the previous run
of the final code: route 476 s, 569 blocks, 0 trampled; greedy 423 s, 952 planted, 1 trampled). A 56 x 21 field fully
in view: route 323 to 354 s, 201 to 328 blocks walked, 32 or 33 stands; greedy 455 to 460 s, 588 to 663 blocks, 28 or
29 stands, 2 or 3 trampled; both planted every cell.

## Open points

- The route's time estimate held on the large field (`about 8 min` for the part in view, 476 s for all of it) but is
  not measured on others.
- The deposit's wants count only the field read so far (a field that grows past them may need a take-back).
- The remembered surface of an unloaded column counts only when the cache's map layer names farmland or a crop there.

## Addendum (2026-12-18): no drop onto farmland at all (Track RF37)

A farm run on the owner's terraced carrot field trampled 2 cells by planned drops of one terrace: the drop was priced
(200 ticks), but the planner tests the goal before the walk's bound, so a walk to a cell one terrace down took it.
Track FM1's last resort also stepped down a terrace when every route fell onto farmland, and tilled the cells again.
Now a fall of more than 0.75 onto farmland, or a jump landing on it from higher than that, is no move in any farm
walk (the stands, pickups and sweeps, the till step, the chest and the trip home). A stand or chest whose only way
down drops onto farmland is left and said (`the only way to the stand at x y z drops onto farmland (it would trample
it)`), the chest's case stops the run in those words. The end check counts farmland that turned to dirt or grass
during the run, tills and plants it again with a hoe, and says it either way.

## Addendum (2026-12-18): a prepared step down, and a price on every other walk (Track RF38)

With no drop onto farmland at all, `!farm 8` on the owner's terraced field worked 1 terrace of 7 (`1 086 farmland
left`): on the upper terraces every way down is a one-block drop onto the next terrace's farmland. Measured on BDS
1.26.60, such a fall tramples 1 in 4 whatever the pace (walk 8/32, sprint 9/32, the navigator's goto 3/16), and the bot
standing on the trampled cell tills it with the hoe and plants the seed back into it at once (4 of 4 each). So a drop
onto farmland is allowed again when no other way exists, made safe: only with a hoe carried, the landing chosen along
the terrace's edge (a ripe crop first, a young one last), a ripe crop on it harvested first, and a trampled landing
tilled and planted again where it lies (the farmland watch, `skills/farm/trample.ts`). The farm's other walks keep the
no-drop rule; without a hoe the cells are left and said as before. A young crop on the landing is not harvested first:
that would always lose its growth, against 1 in 4 on the landing.

The other walks (`!goto`, `!home go`, the chores) had no farmland rule since Track RF37, and a `!home go` from the
field's top trampled a cell. They price such a landing again (200 ticks, out of the bound, so a goal on the landing
cell weighs it as one past it), and the same watch tills and plants a cell they trampled when a hoe and the seed of
the crop that stood there are carried, else notes it once in the log.

## Addendum (2026-12-19): a step down is judged by the body, and creeps (Track RF40)

On the Realm (check 38) a step down whose landing trampled its cell ended its goto `unreachable` (the trampled cell is
a full block, the body a block over the goal's node), and the farm gave the stand up with the hoe-less words while the
watch tilled the landing. A step is now judged by where the body touched down (the farmland watch keeps the
touchdowns): a landing is a step made, trampled or not, and the walk to the stand goes on. Its goto creeps off the ledge
(`creepDrops`): a step at walking pace touched down 1.11 past the edge on BDS, every time the cell past the one chosen;
creeping, 0.33 past it, the chosen cell, for 9 to 16 ticks more. The trample rate is the same either way (about 3 in
10), and the same with air or dirt under the landing farmland, dry or wet.
