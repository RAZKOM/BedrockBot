# 0149: Cells no walk of the plan reaches, a raw material that cannot be got, a chest changed since the scan (Track B20)

Date: 2026-11-29. Status: accepted. It builds on [0128](0128-builder-at-full-size.md), [0131](0131-fetch-builds-that-run-by-themselves.md),
[0140](0140-every-block-of-a-file.md), [0147](0147-a-round-never-undoes-itself.md) and
[0148](0148-what-changes-under-a-build.md). There is no new setting and no new dependency. Details are in
[../build.md](../build.md) "Cells no walk of the plan reaches" and [../crafting.md](../crafting.md).

## Context

- On the Realm a hands-off rebuild of a house ended `done, 9463 / 9463 placed, 115 skipped`: its pond (98 water cells)
  and 6 bubble columns were skipped `water: no stand that gives its states`, about 6 log cells of one wall's floor
  `pillar: no stand that gives its states`, and 4 snow layers. Offline, the house's sections planned from stands inside
  the house skip none of them; the same sections planned while the bot stands outside the house (where a round's trip
  home brings it back) skip every cell of the pond, the snow, the coral fans, the vines and the observers. A plan holds
  from where it is made, and its walks stay inside the section's area and climb at most one block, so nothing in it
  reached the cells inside the raised, hedged platform. The skipped cells waited for nothing: the job never walked in.
- A round planned andesite stairs' andesite from diorite and the diorite from quartz, and stopped `!get quartz 4
  changed nothing` in the overworld, with andesite and stone in the ground. The chain takes any recipe whose missing
  inputs are all raw, and the catalog knows quartz as a mined item with no dimension.
- A round short of an item a player had put in a home chest after the last scan said it could not get it: the chests
  are read again only when the bill is stuck and the bot is in reach of home.

## Decision

1. **A plan says which cells no walk of it reached.** A cell skipped as `no stand in reach (no walk from where I stood
   gets to one)`, a plain cell out of reach with no reached stand near it, and a cell with no support for that reason
   are listed in `Plan.unreached`, each with a free stand that would place it (any stand in reach of it, walked to by
   the plan or not: `Planner.anyStand`). A reached stand that gives no states is still `no stand that gives its states`.
2. **A job walks there and plans again.** Before a section runs, while its plan has unreached cells, the job walks by
   the navigator to the nearest such stand (`JobDeps.approach` with `r: 1`) and plans the section again from where the
   bot then stands, at most `WALK_IN_TRIES` (3) times and only while each plan reaches more. A walk that does not move
   the bot ends it, and the section runs with the plan from where the bot stands (a plan holds from where it was
   made). A plain build whose plan has unreached cells runs as a job.
3. **A block got as it is is not crafted from raw materials that must be got too** (`ChainOptions.got`): the bill
   names the blocks `!get` mines that drop themselves, the obtain planner the blocks the mine digs as they are. A
   recipe whose inputs the pool holds is still used.
4. **A block of another dimension is no raw material** (catalog.ts `minedOnlyIn`, `notGotIn`; `BillInput.dimension`).
   The blocks the game generates in one dimension only are listed (nether quartz ore, nether gold ore, ancient debris,
   netherrack, soul sand and soil, basalt, blackstone, glowstone; end stone). A short one is a cannot that says why.
5. **A get that brought none is no raw of a craft for the rest of the fetch** (`BillInput.failed`), nor is any item
   got the same way (the catalog's strategy and block: a gather of any log kind is one way). The item itself is still
   got for the build, so the fetch's own checks stop a get that brings none again. Without the same-way rule a snow
   round whose table's oak log found no tree asked for acacia, birch, cherry and mangrove logs in turn, 20 s each.
   A failed get only steers the choice: where every recipe needs what failed, the bill is the one made as if no get had
   failed, so nothing becomes a cannot by it (the snow round's craft went ahead without the oak log).
6. **A take or a get that brings none reads the home containers again, once a fetch, before a cannot.** The forced scan
   reads the nearest containers first; when home is out of reach the bot goes home to read them
   (`BuildController.readHomeAgain`). The stuck bill's read-again of Track B6 goes home too, and so does a resume's.

## Consequences

- A section planned from a place cut off from its cells walks in before it skips them. A cell the navigator cannot get
  to either is skipped as before, after one walk that did not move the bot (and its sweep tries once more).
- Each walk is a navigator trip of up to 6 000 ticks; a plan made again costs as much as the first (the house's pond
  section: 3.5 s from outside, 0.4 s from inside). The search for a stand is a few milliseconds a section.
- A build of andesite blocks mines andesite instead of making it from diorite. A build whose items need quartz says in
  the overworld that quartz is mined in the nether only.
- A get that fails costs one read of the home chests a fetch, and a trip home when they are out of reach.
- A block missing from the dimension list is taken as found anywhere, as before.
