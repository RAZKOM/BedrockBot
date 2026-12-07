# 0167: A build never loses what it carries

Date: 2026-12-02. Status: accepted. It adds to [0129](0129-builds-from-shulker-boxes.md) (where a box goes, no box
left in the world), [0134](0134-fetch-rounds-that-fit.md) (the park) and [0144](0144-room-near-home.md) (the round for
room). No new setting, no new dependency. Details are in [../build.md](../build.md) "Shulker boxes", "Room at home"
and "Short of a kind".

## Context

On a live map art 81 blocks up a shulker box of 26 stacks was set down on a cell of a 1-wide art strip beside the bot.
Dug, its drop fell off the strip to the ground. The pickups round its cell gained nothing, yet the log said `picked up
on the second try`: the check took any inventory slot that was not in the list before as the box, and a carried box
had only changed slots. The box despawned and nothing said so. The same build later stopped a fetch round at home with
2 free slots: the kit, 11 stacks of rockets, 7 pickaxes (two worn to 9 and 10 uses, no Mending) and full boxes filled
the inventory, the park had nothing it may put away, and the chests beside it had room. The build learned it was short
of a terracotta only at a resume, after a flight home to read the chests again.

## Decision

1. **A box only where its drop stays in reach.** A box is set down only on a cell whose 8 neighbours each stop the drop
   (a block with a collision box) or have a floor at most 3 below the box's floor, with no liquid and nothing unloaded
   on the way (`boxDropSafe`). It holds for every box job (a build's, the home chores', `!bring`'s). A column top or a
   strip at height has no such cell; a wide floor at height has them in its middle. With none near, the runner walks
   down to a stand on the ground (a flood of steps up of 1 and drops of 3), or, with no walk, comes down by the job's
   way down, and tries once more.
2. **A pickup is the box gained.** A box counts as picked up only when the number of boxes carried rose and a box of
   that identity (kind, custom name, contents) is carried more often than before. A box that changed slots is no
   pickup.
3. **A box not picked up is looked for where it fell.** The item entity of a shulker box within 8 blocks sideways of
   the cell and not above it is where the pickup and the later walk go. Right after the box work the runner walks to
   a box left within 32 blocks (down first when it stands up on the build) before it places anything else.
4. **A box given up is an alert with what it held** (decision [0164](0164-which-line-goes-first.md)): the contents are
   read when the box is set down and each time it is closed. The next bill counts what is carried, and a shortage it
   leaves is said (point 6).
5. **A round at home short of room makes room before it stops**, in this order, each kind of step only while fewer
   than 5 slots are free: the park as before; the stacks of a full carried box that the next sections do not place,
   out of the box and into the home chests (then the loose build items the stretch does not place go into the room
   that made); a whole carried box that holds nothing the next sections place (never a box the build places, never
   the bot's named box), the fullest first; last, a tool carried twice or more that is worse than the best one of the
   same item and has no Mending (never the best of a kind, never a Mending item, armour, the elytra, buckets or the
   flight kit). The round says what it put away. It stops only when none of that leaves 3 slots free. The order puts
   what the build may still need last.
6. **A shortage is said once when it is known**: at the start or a resume, after each fetch round and when a box is
   lost, a kind whose need is more than the inventory, the carried boxes and the home chests hold together, and that
   the bill cannot get, is said once a job as an alert (`the build needs 260 more blue_terracotta than home and I hold:
   it will stop when those run out`). The build goes on.
7. **The scaffold still standing is the build's.** The cells no other walk, mine or direct dig breaks (decision
   [0144](0144-room-near-home.md)) are the placed cells and also the build's scaffold blocks still out and the runs it
   left hidden. The runner's own walks never dig and it takes its scaffold down with the digger, so its own work is
   not held back.

## Consequences

A build at height spends a walk down and back for its box work where it set the box beside itself before. A round
short of room puts boxes and worn tools away where it stopped before; they are in the home chests, not carried.

## Addendum (2026-12-02): a fetch round never runs empty

On a live map art 150 blocks from home with 1 or 2 free slots, 45 rounds in 2.5 h ended `done in 0 commands` and went
on without the kind the runner was out of while home held over a thousand of it; the build placed 800 cells in that
time and stopped after 100 rounds. The rounds also asked for 2 to 7 stone pickaxes each (9 carried at the stop, two
worn out), and every trip back landed by home, a few blocks off the art's edge, 130 blocks from the section. The cause
of the empty rounds: the round's first take, the kind the runner ran out of, kept as many slots free as the round's
other steps (5 while a bill kind sits in a full carried box, else 1); with fewer it took nothing, no stow or park was
planned, and the bill's round rule ("what fits came") ended it with nothing done. Point 5 is extended and four points
are added; details in [../build.md](../build.md) "A fetch round never runs empty". No new setting.

8. **The asked kind always gets a slot**, while one stays free. With none, the round stows, parks, or stops for room;
   a round for a kind home holds with fewer than 3 free slots makes room at home (point 5) before its take, a round
   that stopped for room and made it goes round once more, and a round that did nothing while short of room and out
   of a kind home holds is a stop for room, never `went on without` it.
9. **Three rounds in a row with nothing placed after any of them stop the build**, as an alert, before a fourth.
10. **The tools a build carries are bounded.** The scaffold tool ask ends once a tool the wear rule lets dig the
    scaffold kind is carried; at home every round puts the tools worn to the wear limit with no Mending into the home
    chests (point 5's tool step takes them first).
11. **The trip back lands by the next stand**: on the side the bot comes from only when that is at most 12 blocks
    farther from the stand than the ring's point nearest it.

Two changes outside the builder go with it: a refused item stack request asks the server for the whole inventory (the
model was left wrong after a refused hotbar pull, and the digger chose a pickaxe the server did not hold), and no
walk's pillar places a block the running build places that is no scaffold kind of the build.

## Addendum 2 (2026-12-03): a column under an overhang, drops out of reach, the status of a start

Two runs of a tall map art on a test server stopped short on one column: the jump of its pillar was refused three times
(`in_body`), the column was dug each time with its cobblestone falling 14 blocks below (1 of 14 came back), its cells
were skipped and home ran out of cobblestone. The cause: a walk ends up to 0.3 off a cell's middle and the body is 0.6
wide, so it stood partly under the art's strip beside the column, whose block 2 over the feet stopped the jump; the
plan and the place skill check the head room in the column's own cells only, and the runner retried the step the same
way. On the Realm a resume answered `!build status` with `build: idle` all through its trip home to read the chests,
then stopped on `cannot get 63 light_gray_terracotta (no recipe and !get does not know it)` with the chests empty of
it; a round asked for the scaffold pickaxe took back the worn ones the build had parked at home and went on without one.
Details in [../build.md](../build.md) "A column under an overhang". No new setting.

12. **A jump has room over the whole body.** Before each jump of a column the runner checks the cells 2 and 3 over the
    feet in every column the body overlaps; a block beside the column there is first left by centring on the column,
    and a refusal is centred and tried once more. A second refusal gives the column up at once: its base is kept out
    of the job's later plans.
13. **Drops that fall out of reach are walked to.** A cell the runner digs that the bot does not stand on is noted
    where its drop lands when that is 2 or more below it; with the bot on the ground the pickup walks there (3 walks a
    time, within 32 blocks), as for a box that fell (point 3).
14. **A start and a resume say their step.** From the command until the job runs `!build status` names the start or
    the resume and its step (the bill, a box pickup, the home chests read again, a trip home to read them).
15. **A kind the home chests are out of stops its round at once**, with the count the build still needs and the words
    `the home chests are out of it`. The worn tools the build parks at home are not counted as home's; a round for the
    scaffold pickaxe with none fresh makes one, or says once that it cannot and how the scaffold is dug instead.

One change outside the builder goes with it: the Mending pieces set aside at once (a spawn) are said in one line.

Measured on the test server (details in the guide): the column under an overhang placed 1 of 1 where it skipped
before; a resume's status read `idle` 0 of 202 times through its trip home (48 before); the tall map art was done, 4 484
of 4 484 with 0 skipped in 77.3 min, where the base had stopped at 4 461, and round 10 crafted the scaffold pickaxes it
had run out of.

## Addendum 3 (2026-12-03): where a map art's hours went

A live map art's log of 4.8 hours, cut by what the bot was doing, and 53 minutes of the same art after addendum 2:
walks, placing, pillar jumps and box work were most of the time, and inside them time no cell gained. Columns were
climbed whose cells all waited for cells left open (17 minutes); a pillar used the cobblestone its own column's cell
needed; shulker boxes were dug by hand beside a usable pickaxe (about 22 minutes); walks to a box stand searched 50 s
for no way; water drops came down a cell past their landing; every take's trip ended at the home point, 43 blocks from
its chest; `!build status` said `(paused)` all through the build's own trips; rounds for the cobblestone a kept column
had used up ended `done in 0 commands` until the loop guard stopped the build; and a stand beside the bot was a walk of
129 blocks round the art's terraces. Later the art lost 1 hour 40 minutes to a body its world model held in the wrong
place: 765 walks failed from where it stood and 1 816 cells were skipped; after it rounds ran `!get` at home for
scaffold blocks and for dirt, a colour of the art, where the base's protection covers every block (0 mined, the build
stopped each time), and a box left standing over the feet was never walked to. Details in [../build.md](../build.md)
"Where a map art's hours went". No new setting.

16. **A column whose cells all wait is not climbed.** The runner looks at the column's cells as its top would; when
    none can be clicked or waits only for the column itself, its cells wait at once and its steps pass.
17. **The pillar keeps its column's own kind.** A throwaway kind the column's cells still place ranks after every other
    kind the pillar may climb on.
18. **A walk to a box stand is bounded** by decision 0127's near bound; a bounded none starts no dig-out.
19. **A water drop comes down in its landing cell**: the body walks to the top's edge sneaking, steps off with the
    sneak let go, and in the air holds the back key while it still moves away from the top or is past the landing's
    middle; whole keys only (the server corrects a fraction of one). The log says how far from the middle it came
    down.
20. **A shulker box is dug by the digger's tool rule**: a tool set aside to be mended is none, and a tool at its last 64
    uses gives way to another the rule allows before the hand.
21. **`!build status` says the build's own work** while a trip or a box step of the build holds the body (`walking to
    section 7 of 72 (120 blocks to go, 34 s)`); `(paused)` is kept for a real hold (`!pause`, another command).
22. **A take's trip goes to its chest**: the nearest read home container that holds a loose stack of what the round
    takes, instead of the home point; a park's trip to the chest the park puts its stacks in first.
23. **A round for the scaffold's blocks gets them**: a round asked for a throwaway kind is not done while the bill is
    short of scaffold blocks; its scaffold need covers the blocks the next 2 sections' columns leave standing (at most
    128).
24. **A stand only a long walk reaches is climbed to**: in a job, from a cell of the build, with scaffold blocks within
    the near bound before any walk of any length; the job digs them at the end (decision 0138). From the ground beside
    the build and in a plain build, as before.
25. **No `!get` runs in the base**, where every block the miner scans round the bot is protected (`protectRadius`).
    Out of it a round runs first, before its trip home, the get of the scaffold's blocks (the bot's own to get: the
    owner gives the build's materials) or of a kind the runner ran out of that home holds none of. In the base the
    scaffold's share waits for the next round at the site; a build material stops the fetch with the words `the home
    chests are out of it` and what the build still needs, after the chests are read once more.
26. **A build stops when the bot seems stuck.** Walks that found no way from one spot (within 1.5 blocks; a walk the
    server kept moving back, `corrected`, is one), with no walk that got somewhere and no step done between them,
    are counted over a job's runners; once the runner has found itself cut off there with 8 or more counted, the
    next one stops the build (16 do in any case) with an alert that says where, and its cells stay to do instead of
    being skipped.
27. **A box left standing over the bot is walked to**: the recover measures its distance in three dimensions.

One change outside the builder goes with it: chat/commands-home.ts hands the digger's tool rule to the supply's box
operations (point 20).

Measured on BDS 1.26.60 (bds-build), before -> after: a stand on a terrace 2 over the bot's, its stair on the far side,
96.1 blocks walked and 20 s -> one climb of 8.8 blocks with 1 block placed and dug at the end, 6 s; a round's take from
a chest 30 blocks from the home point, 3 trips to the home point, 346 blocks walked while fetching in 69 s, 142 status
lines `(paused)` -> each trip to its chest, 238 blocks in 52 s, 0 `(paused)`; the tall map art (water drops, 21 extra
columns), done 4 484 of 4 484 with 0 skipped as before, 77.3 -> 76.9 min, 10 -> 9 fetch rounds, its 125 water drops all
in their landing cell (0.02 to 0.21 from the middle, 0 HP lost). The stuck stop, the gets in and out of the base and the
box walk are shown by unit tests only. No Realm run. Details and what is still missing: [../build.md](../build.md)
"Where a map art's hours went".

## Addendum 4 (2026-12-04): room for what runs out next

A live map art with a fixed load of 13 slots stopped three times in 20 minutes on `my inventory is full (1 free slot):
no slot for the dirt the build is out of`, each after about 60 cells. Its pillars went up on the dirt the art places
(the column's own kind, cobblestone, ranked last by point 17, while 5 454 cobblestone at home lay beyond the art's
need), so every round after one was `out of dirt`; each round asked as much as filled the inventory (the throwaway
kinds it places counted free and had at once, the scaffold's stacks not counted, the take down to one free slot); and
a round with no slot stopped, though the inventory held the art's own blocks placed much later. While the build was
stopped the idle room chore threw 473 of the art's cobblestone. Details in [../build.md](../build.md) "Room for what
runs out next". No new setting.

28. **The scaffold never eats the build's own blocks.** In a job that takes from the home chests, a throwaway kind the
    rest of the build places is no scaffold (pillar, support, climb, refill) while what is had of it and at home does
    not cover the build's need of it and the scaffold's use. A kind the build does not place comes first, then the
    build's kinds by the largest surplus; point 17 holds only while the column's own kind carried is fewer than its
    cells and the column's height. A round asks its scaffold as cobblestone, or, when the build is short of
    cobblestone, as the kind the home chests hold most of beyond the build's need, and counts none of a short kind's
    blocks as scaffold. The keeper's throwaway reserve is held by the kinds the build is not short of too, so a short
    kind's carried blocks count whole for the build. When nothing but a short kind can be had, as before.
29. **A round leaves room for what runs out next.** Its slots are the free slots as they are; its asks, in build order,
    grow only while the inventory after the take keeps a slot for each kind the next sections need that the asks leave
    short and the take's slot (at least 4, at most half the round's slots: with more kinds open the asks, the kinds
    that run out soonest, keep the other half), and the scaffold's new stacks. A kind carried in plenty for the next
    sections is not topped up for the ones after them. The round's line says once what it left out.
30. **No dead end on a full inventory.** A round with fewer than 3 free slots and no box that takes anything parks the
    build's own blocks placed latest (never the round's kinds, the next cell's, the kit or a box; a throwaway kind only
    beyond the reserve and the scaffold) as far as 3 slots free, and asks for those kinds that much less. It stops only
    when nothing of the build's own can go.
31. **A resumable build keeps its blocks.** While a build runs or is stopped with cells left, its items and its scaffold
    kinds are kept by the home chores and the room chore's `dropStone` does not throw them; once it is done or replaced,
    as before.

Changes outside the builder that go with it: skills/inventory/room.ts (`dropStone` skips the kinds the chore keeps),
chat/commands-home.ts (the build's stock among the kept kinds), tasks/process/build.ts (`setBuildStock`,
`buildStockOf`).

Measured on BDS 1.26.60 (bds-reg), before -> after: an art of 6 kinds and 1 568 cells with 13 slots of fixed load and
the art's dirt exactly at hand: done both, 4 -> 3 fetch rounds, free slots after each round 1, 3, 20, 20 -> 8, 9, 17,
an empty round and a `!get dirt` for the dirt the pillar and the reserve kept -> none, scaffold 39 cobblestone and 1
dirt -> 34 cobblestone, 1 273 -> 1 253 s; the old rules did not fill the inventory in this case (0 stops both), the
stop on a full inventory and the park that ends it are shown by unit tests. A stopped build with 574 cobblestone
carried and `dropStone` 64: 510 dropped -> none. No Realm run. Details and what is still missing:
[../build.md](../build.md) "Room for what runs out next".

## Addendum 5 (2026-12-07): the build's kind after a kind it never places

Round 4's Realm check: a resumed box of cobblestone and oak planks pillared on cobblestone while it carried 62 dirt.
Its last cobblestone cell was already placed, so neither kind was used by the steps left. They tied, and the first kind
listed (cobblestone) won. Details in [../build.md](../build.md) "The pillar keeps its column's own kind". No new
setting.

32. **A kind the build places anywhere ranks after a kind it never places.** This applies whenever both are
    harvested and neither is used by the steps left. "Places anywhere" means this plan's cells (those done before
    too), a job's other sections and its repairs. Point 28's order (the kinds the steps left use, the column's own kind,
    the surplus) is otherwise unchanged. With only the build's kind carried, the pillar still takes it.

Measured (unit build-b33): the last cobblestone cell placed, 62 dirt and 20 cobblestone carried. Before, the pillar of 4
went up on cobblestone; after, on dirt. The same holds when only a job's other sections place cobblestone.
